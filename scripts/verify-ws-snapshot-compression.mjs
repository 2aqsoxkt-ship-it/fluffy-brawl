import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import WebSocket from 'ws';

const downBytesPerSecond = 48000;
const minDeliveryDelayMs = 120;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rounded = value => Math.round(value * 10) / 10;

function distribution(values) {
  if (!values.length) return { n: 0, medianMs: null, p95Ms: null, maxMs: null };
  const a = [...values].sort((a, b) => a - b);
  return { n: a.length, medianMs: rounded(a[Math.ceil(a.length * .5) - 1]),
    p95Ms: rounded(a[Math.ceil(a.length * .95) - 1]), maxMs: rounded(a.at(-1)) };
}

async function waitFor(check, title, timeMs = 6000) {
  const until = performance.now() + timeMs;
  do { const result = check(); if (result) return result; await sleep(27); }
  while (performance.now() < until);
  throw new Error(title);
}

async function openServer(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

// A real TCP pipe. It delays and meters server bytes in order without altering a
// WebSocket frame, reading its contents, dropping anything, or touching a live endpoint.
async function downstreamLimit(serverPort) {
  const pairs = [];
  const samples = [];
  const server = net.createServer(client => {
    const origin = net.connect(serverPort, '127.0.0.1');
    const state = { seen: 0, delivered: 0, maxQueued: 0, queued: 0 };
    const queue = [];
    let headOffset = 0, prev = performance.now(), tokens = 0, closed = false;
    client.setNoDelay(true); origin.setNoDelay(true);
    client.pipe(origin);
    origin.on('data', bytes => {
      state.seen += bytes.length;
      state.queued += bytes.length;
      state.maxQueued = Math.max(state.maxQueued, state.queued);
      queue.push({ bytes, deliverAfter: performance.now() + minDeliveryDelayMs });
    });
    const timer = setInterval(() => {
      const now = performance.now();
      tokens = Math.min(downBytesPerSecond / 20, tokens + (now - prev) * downBytesPerSecond / 1000);
      prev = now;
      while (queue.length && now >= queue[0].deliverAfter && tokens >= 1 && !client.writableNeedDrain) {
        const bytes = queue[0].bytes;
        const take = Math.min(Math.floor(tokens), bytes.length - headOffset);
        client.write(bytes.subarray(headOffset, headOffset + take));
        state.delivered += take; state.queued -= take; tokens -= take; headOffset += take;
        if (headOffset === bytes.length) { queue.shift(); headOffset = 0; }
      }
    }, 9);
    const close = () => {
      if (closed) return;
      closed = true; clearInterval(timer); client.destroy(); origin.destroy();
    };
    client.once('close', close).once('error', close);
    origin.once('close', close).once('error', close);
    pairs.push(close); samples.push(state);
  });
  const port = await openServer(server);
  return { port, get state() { return samples[0]; }, close() {
    for(const stop of pairs) stop();
    server.close();
  } };
}

async function gameProcess(compression) {
  const take = net.createServer();
  const port = await openServer(take);
  await new Promise(resolve => take.close(resolve));
  const cwd = process.cwd();
  const proc = spawn(process.execPath, [path.join(cwd, 'dist-server/server/index.js')], {
    cwd, windowsHide: true, stdio: 'ignore',
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), FB_WS_COMPRESSION: compression ? 'on' : 'off' },
  });
  const start = Date.now();
  try {
    while (Date.now() - start < 7000) {
      try {
        const r = await fetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(500) });
        if (r.ok) return { port, close: () => proc.kill() };
      } catch {}
      await sleep(65);
    }
    throw new Error('isolated room server did not start');
  } catch (e) { proc.kill(); throw e; }
}

function player(port, offered) {
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { perMessageDeflate: offered, handshakeTimeout: 5000 });
  const received = []; const pingStarted = new Map(); const snapshot = [];
  const pings = [], events = [], errors = [];
  let room, self, startMessage, firstFight, watch = false;
  const send = msg => ws.send(JSON.stringify(msg));
  const welcome = new Promise((resolve, reject) => {
    ws.once('open', () => send({t:'hello',name:'Link test'}));
    ws.on('error', reject);
    ws.on('message', raw => {
      const msg = JSON.parse(raw.toString());
      const at = performance.now();
      received.push(msg.t);
      if (msg.t === 'welcome') { self = msg.id; resolve(); }
      if (msg.t === 'room') room = msg.room;
      if (msg.t === 'matchStart') startMessage = at;
      if (msg.t === 'error') errors.push(msg.code);
      if (msg.t === 'pong' && pingStarted.has(msg.ts)) { pings.push(at - pingStarted.get(msg.ts)); pingStarted.delete(msg.ts); }
      if (msg.t === 'snap') {
        if (msg.snap.phase === 'fight' && firstFight === undefined) firstFight = at;
        if (watch && msg.snap.phase === 'fight') {
          const player = msg.snap.players.find(x => x.id === self);
          snapshot.push({ at, tick: msg.snap.tick, server: msg.serverTime, seq: player?.actionSeq, count: msg.snap.players.length });
          for(const e of msg.snap.events) events.push(e.id);
        }
      }
    });
  });
  return { welcome, send, pings, received, errors, events, snapshot,
    get room() { return room; }, get extension() { return ws.extensions; },
    get hasStart() { return startMessage !== undefined; },
    get hasFight() { return firstFight !== undefined; },
    startDelay() { return rounded(firstFight - startMessage); },
    watch() { watch = true; },
    ping() {const ts=Date.now();pingStarted.set(ts,performance.now());send({t:'ping',ts});},
    close() {if(ws.readyState===WebSocket.OPEN){send({t:'leave'});ws.close();}else if(ws.readyState===WebSocket.CONNECTING)ws.terminate();},
  };
}

async function exercise(compression) {
  const app = await gameProcess(compression);
  const proxy = await downstreamLimit(app.port);
  let client, legacy;
  try {
    // Explicitly verify an older WebView that does not offer the extension.
    legacy = player(app.port, false);
    await legacy.welcome;
    assert.equal(legacy.extension, '');
    legacy.ping();
    await waitFor(() => legacy.pings.length === 1, 'plain WebSocket fallback did not answer');
    legacy.close();
    client = player(proxy.port, true);
    await client.welcome;
    assert.equal(client.extension, compression ? 'permessage-deflate' : '');
    client.send({t:'create',maxPlayers:3,charId:'duo',stageId:'harbor'});
    await waitFor(() => client.room?.phase === 'select', 'three-slot test room missing');
    for (let count = 2; count <= 3; count++) {
      client.send({t:'addBot'});
      await waitFor(() => client.room?.players.length === count, 'bot setup missing');
    }
    assert.equal(client.room.players.filter(p=>p.bot).length,2);
    client.send({t:'start'});
    await waitFor(() => client.hasStart, 'authority did not start the match');
    await waitFor(() => client.hasFight, 'fighting state did not arrive', 20000);
    client.watch();
    const before = { ...proxy.state };
    const sentSeq = new Set();
    for (let i=0;i<24;i++) {
      client.ping();
      const seq=i+1;
      if(i%3===0)sentSeq.add(seq);
      client.send({t:'input',frame:{seq,mx:i%6<3?1:-1,mz:0,
        dash:false,attack:i%3===0,s1:false,s2:false,s3:false,ult:false,dodge:false,swap:false,aimX:null,aimZ:null}});
      await sleep(450);
    }
    await sleep(1800);
    const latest = [...client.snapshot];
    assert.ok(latest.length > 90, 'expected a real long snapshot stream, not only first frame');
    assert.ok(latest.some(s => s.count===3), 'three combatants must have appeared');
    assert.equal(client.errors.length,0);
    const gaps = latest.slice(1).map((s,i)=>s.tick-latest[i].tick);
    const serverIntervals = latest.slice(1).map((s,i)=>s.server-latest[i].server);
    const arrivalIntervals = latest.slice(1).map((s,i)=>s.at-latest[i].at);
    const after = { ...proxy.state };
    return {
      compression, extension:client.extension || 'plain', measuredPlayer:'one client and two server bots',
      legacyFallback:true, firstFightAfterStartMs:client.startDelay(), pingsSent:24, appRtt:distribution(client.pings),
      serverSnapshotInterval:distribution(serverIntervals), deliveredSnapshotInterval:distribution(arrivalIntervals),
      missingTicks:gaps.filter(n=>n!==1).length, uniqueEvents:new Set(client.events).size,
      snapshotWireWindowBytes:after.seen-before.seen, queuedBytesAtEnd:after.queued, peakQueuedBytes:after.maxQueued,
      distinctConfirmedActionInputs:new Set(latest.map(s=>s.seq).filter(s=>sentSeq.has(s))).size,
    };
  } finally {
    client?.close(); legacy?.close();
    await sleep(55);
    proxy.close(); app.close();
  }
}

const plain = await exercise(false);
console.log(JSON.stringify({ phase:'measured', ...plain }));
const compressed = await exercise(true);
console.log(JSON.stringify({ phase:'measured', ...compressed }));
assert.ok(compressed.snapshotWireWindowBytes < plain.snapshotWireWindowBytes * .60, 'meaningful wire savings required');
assert.ok(compressed.missingTicks===0, 'negotiated compression must not omit authority snapshots');
assert.ok(compressed.uniqueEvents>0 && compressed.distinctConfirmedActionInputs>0, 'live combat must still work');
assert.ok(compressed.appRtt.n >= 20 && compressed.queuedBytesAtEnd < plain.queuedBytesAtEnd *.25, 'no queue relief');
assert.ok(compressed.serverSnapshotInterval.p95Ms <= plain.serverSnapshotInterval.p95Ms + 10, 'timer cadence regressed');
if (plain.appRtt.n >= 6) assert.ok(compressed.appRtt.medianMs < plain.appRtt.medianMs, 'no application RTT relief');
const result = { test:'real loopback WebSockets, fixed throttled downstream; not a physical phone or Internet promise', downBytesPerSecond, minDeliveryDelayMs, plain, compressed };
if (process.argv[2]) await fs.writeFile(process.argv[2], JSON.stringify(result,null,2));
