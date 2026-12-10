import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import WebSocket from 'ws';

const endpoint = process.argv[2] ?? 'ws://127.0.0.1:8787/ws';
const url = new URL(endpoint);
assert.ok(['ws:', 'wss:'].includes(url.protocol) && url.pathname === '/ws' && !url.username && !url.password);
const privateRoom = process.argv.includes('--private-room');
const useNative = process.argv.includes('--native');
const delay = ms => new Promise(r => setTimeout(r, ms));
const members = [];

async function requireSoon(done, label) {
  const end = Date.now() + 7000;
  while (Date.now() < end) {
    for (const p of members) if (p.error) throw p.error;
    const value = done();
    if (value) return value;
    await delay(30);
  }
  throw new Error('Timed out: ' + label);
}

async function anonymousClient(offersAppCodec) {
  const ws = new WebSocket(url, { perMessageDeflate: useNative, handshakeTimeout: 5000 });
  const p = { ws, ticks: new Map(), pendingPing: false, receivedPong: false, binarySnaps: 0, textSnaps: 0, started: false };
  members.push(p);
  p.send = value => ws.send(JSON.stringify(value));
  ws.on('error', error => { p.error = error; });
  ws.on('open', () => p.send({ t:'hello', name:'QA 链路灯', ...(offersAppCodec ? { snapshotCodec:'gzip-v1' } : {}) }));
  ws.on('message', (frame, binary) => {
    try {
      const json = (binary ? gunzipSync(frame) : frame).toString('utf8');
      const m = JSON.parse(json);
      if (binary) {
        assert.equal(m.t, 'snap', 'binary envelopes must never carry identity, chat or commands');
        assert.equal(p.codec,'gzip-v1','binary cannot negotiate itself');
      }
      if (m.t === 'welcome') {
        p.welcomed = true;
        p.codec = m.snapshotCodec;
      } else if (m.t === 'room') p.room = m.room;
      else if (m.t === 'matchStart') p.started = true;
      else if (m.t === 'pong' && p.pendingPing) p.receivedPong = true;
      else if (m.t === 'snap') {
        assert.ok(p.started,'snapshots may only follow the match start');
        assert.ok(m.snap.tick > (p.lastTick ?? -1));
        p.lastTick = m.snap.tick;
        if (binary) p.binarySnaps++;
        else p.textSnaps++;
        p.ticks.set(m.snap.tick,json);
      } else if (m.t === 'error') {
        throw new Error('Room protocol rejected '+m.code);
      }
    } catch (error) { p.error = error; }
  });
  await requireSoon(() => p.welcomed,'welcome');
  p.pendingPing = true;
  p.send({t:'ping',ts:Date.now()});
  await requireSoon(() => p.receivedPong,'pong');
  return p;
}

try {
  const modern = await anonymousClient(true), legacy = await anonymousClient(false);
  assert.equal(modern.ws.extensions,useNative?'permessage-deflate':'');
  assert.equal(legacy.ws.extensions,useNative?'permessage-deflate':'');
  assert.equal(modern.codec,useNative?undefined:'gzip-v1');
  assert.equal(legacy.codec,undefined);
  const result={handshake:true, mode:modern.codec ?? 'native deflate', legacyTextEnvelopes:true, roomCreated:false};
  if (privateRoom) {
    // Only one new private room, only these two synthetic clients, and stop during the short countdown.
    modern.send({t:'create',maxPlayers:2,charId:'duo',stageId:'harbor'});
    const code=await requireSoon(()=>modern.room?.code,'private room');
    legacy.send({t:'join',code,charId:'office'});
    await requireSoon(()=>modern.room?.players.length===2&&legacy.room?.players.length===2,'same private room');
    modern.send({t:'start'});
    await requireSoon(()=>{
      const common=[...modern.ticks.keys()].filter(t=>legacy.ticks.has(t)).slice(0,4);
      if(common.length<4)return false;
      for(const tick of common)assert.equal(modern.ticks.get(tick),legacy.ticks.get(tick),'same authority snapshot differs by wire mode');
      return true;
    },'four equal decoded snapshots');
    assert.ok(legacy.textSnaps>=4&&legacy.binarySnaps===0);
    assert.ok((useNative?modern.textSnaps:modern.binarySnaps)>=4);
    Object.assign(result,{roomCreated:true, equalSnapshots:4, modernBinaryFrames:modern.binarySnaps, legacyTextFrames:legacy.textSnaps});
  }
  console.log(JSON.stringify(result));
} finally {
  for(const p of members){
    if(p.ws.readyState===WebSocket.OPEN){
      if(p.room)p.send({t:'leave'});
      p.ws.close();
    }else if(p.ws.readyState===WebSocket.CONNECTING)p.ws.terminate();
  }
}
