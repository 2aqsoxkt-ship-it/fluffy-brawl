import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { WebSocket } from 'ws';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const all = ['duo', 'office', 'girl'];

async function fixture(run) {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const backend = spawn(process.execPath, ['dist-server/server/index.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) }, stdio: 'ignore', windowsHide: true,
  });
  const clients = [];
  const until = async (fn, label) => {
    for (let i = 0; i < 230; i++) {
      const result = await fn();
      if (result) return result;
      await sleep(15);
    }
    throw Error('Timed out: ' + label);
  };
  const peer = async (name, { capability = true, browser = true, token = null } = {}) => {
    const ws = new WebSocket(url.replace('http:', 'ws:') + '/ws', browser ? { origin: url } : undefined);
    clients.push(ws);
    const rows = [];
    ws.on('message', b => rows.push(JSON.parse(String(b))));
    const write = m => ws.send(JSON.stringify(m));
    const state = () => rows.findLast(r => r.t === 'room')?.room;
    const wait = (pred, label) => until(() => rows.findLast(pred), label);
    const room = (test, label) => until(() => state() && test(state()) && state(), label);
    await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    write({ t: 'hello', name, token, ...(capability && { prepareOriginalModels: true }) });
    const welcome = await wait(r => r.t === 'welcome', 'welcome');
    return { ws, rows, write, welcome, wait, state, room, mark: () => rows.length,
      report: (ticket, characters) => write({ t: 'roomModels', ticket, characters }),
      start: modelTicket => write({ t: 'start', modelTicket }) };
  };
  const waitError = async (p, from, code) => {
    await until(() => p.rows.slice(from).find(m => m.t === 'error' && m.code === code), code);
    assert.ok(!p.rows.slice(from).some(m => m.t === 'matchStart'));
  };
  try {
    await until(async () => {
      try { return (await fetch(url + '/health')).ok; } catch { return false; }
    }, 'room server');
    await run({ peer, waitError });
  } finally {
    clients.forEach(ws => ws.terminate());
    backend.kill();
  }
}

async function create(host, maxPlayers = 2) {
  host.write({ t: 'create', charId: 'duo', maxPlayers });
  return host.room(r => r.players.length === 1, 'one-host room');
}

async function join(host, guest, code, charId = 'office') {
  guest.write({ t: 'join', code, charId });
  return host.room(r => r.players.length === 2 && r.players.some(p => p.id === guest.welcome.id), 'guest in roster');
}

test('actual friend roster, not manual ready or unused originals, gates every online human and every start', async () => fixture(async ({ peer, waitError }) => {
  const H = await peer('host'), G = await peer('guest');
  const solo = await create(H);
  assert.deepEqual(solo.modelPreparation.characters, all);
  const both = await join(H, G, solo.code);
  const old = both.modelPreparation.ticket;
  assert.notEqual(old, solo.modelPreparation.ticket);
  assert.deepEqual(both.modelPreparation.characters, ['duo', 'office']);
  H.report(old, ['duo', 'office']);
  await H.room(r => r.modelPreparation.waiting.length === 1, 'host prepared');
  G.write({ t:'ready', ready:true });
  G.report(old, ['office']);
  await H.room(r => r.players[1].ready, 'manual ready does not count');
  for (let i = 0; i < 2; i++) {
    const mark = H.mark(); H.start(old);
    await waitError(H, mark, 'ROOM_MODELS_PENDING');
  }
  G.report(old, ['duo', 'office']);
  await H.room(r => r.modelPreparation.waiting.length === 0, 'original duo and office loaded on both');
  G.write({ t:'pick', charId:'girl' });
  const now = await H.room(r => r.players[1].charId === 'girl', 'selected role changed');
  const next = now.modelPreparation.ticket;
  assert.notEqual(next, old);
  H.report(old, all); G.report(old, all);
  let mark = H.mark(); H.start(old);
  await waitError(H, mark, 'ROOM_ROSTER_CHANGED');
  mark = H.mark(); H.start(next);
  await waitError(H, mark, 'ROOM_MODELS_PENDING');
  H.report(next, ['duo', 'girl']); G.report(next, ['duo', 'girl']);
  await H.room(r => r.modelPreparation.waiting.length === 0, 'new real roster prepared');
  H.start(next); H.start(next);
  const started = await G.wait(x => x.t === 'matchStart', 'one authoritative start');
  assert.deepEqual(started.start.players.map(x => x.charId), ['duo', 'girl']);
  await H.wait(x => x.t === 'snap', 'authority running');
  assert.equal(H.rows.filter(x => x.t === 'matchStart').length, 1);
  assert.equal(G.rows.filter(x => x.t === 'matchStart').length, 1);
}));

test('disconnect, rejoin, same-token socket replacement, leave and vacant seats all issue fresh tickets', async () => fixture(async ({ peer, waitError }) => {
  const H = await peer('host'), G = await peer('guest');
  const solo = await create(H);
  const both = await join(H, G, solo.code);
  const first = both.modelPreparation.ticket;
  H.report(first, ['duo', 'office']); G.report(first, ['duo', 'office']);
  await H.room(r => r.modelPreparation.waiting.length === 0, 'pre-drop OK');
  G.ws.close();
  const offline = await H.room(r => !r.players[1].online, 'actual guest disconnected');
  assert.deepEqual(offline.modelPreparation.waiting, [H.welcome.id]);
  assert.deepEqual(offline.modelPreparation.characters, ['duo', 'office']);
  assert.notEqual(offline.modelPreparation.ticket, first);
  const returned = await peer('guest', { token: G.welcome.token });
  const rejoined = await H.room(r => r.players[1].online, 'old identity back online');
  assert.equal(returned.welcome.id, G.welcome.id);
  assert.ok(rejoined.modelPreparation.waiting.includes(returned.welcome.id));
  returned.report(first, all);
  H.report(rejoined.modelPreparation.ticket, all);
  let mark = H.mark(); H.start(rejoined.modelPreparation.ticket);
  await waitError(H, mark, 'ROOM_MODELS_PENDING');
  returned.report(rejoined.modelPreparation.ticket, all);
  await H.room(r => !r.modelPreparation.waiting.length, 'returned browser acknowledged');
  const replacement = await peer('guest', { token: returned.welcome.token });
  const newSocket = await H.room(r => r.modelPreparation.ticket !== rejoined.modelPreparation.ticket, 'socket replaced even without an offline edge');
  returned.report(newSocket.modelPreparation.ticket, all); // old socket cannot acknowledge for its replacement
  H.report(newSocket.modelPreparation.ticket, all);
  mark = H.mark(); H.start(newSocket.modelPreparation.ticket);
  await waitError(H, mark, 'ROOM_MODELS_PENDING');
  replacement.write({t:'leave'});
  const vacant = await H.room(r => r.players.length === 1, 'guest left');
  assert.deepEqual(vacant.modelPreparation.characters, all);
  H.report(vacant.modelPreparation.ticket, ['duo']);
  mark = H.mark(); H.start(vacant.modelPreparation.ticket);
  await waitError(H, mark, 'ROOM_MODELS_PENDING');
  H.write({t:'setSize',maxPlayers:3});
  const three = await H.room(r => r.maxPlayers === 3, 'expanded to three seats');
  assert.notEqual(three.modelPreparation.ticket, vacant.modelPreparation.ticket);
  H.write({t:'addBot'}); H.write({t:'addBot'});
  const fixedBots = await H.room(r => r.players.length === 3, 'explicit bots fixed');
  assert.deepEqual(fixedBots.modelPreparation.characters, [...new Set(fixedBots.players.map(p=>p.charId))]);
  H.write({t:'setSize',maxPlayers:2});
  const fixedTwo = await H.room(r => r.maxPlayers === 2 && r.players.length === 2, 'resize removes a bot');
  assert.notEqual(fixedTwo.modelPreparation.ticket, fixedBots.modelPreparation.ticket);
  H.report(fixedTwo.modelPreparation.ticket, fixedTwo.modelPreparation.characters);
  await H.room(r=>r.modelPreparation.waiting.length===0, 'single host and an exact bot are ready');
  H.start(fixedTwo.modelPreparation.ticket);
  const start = await H.wait(r => r.t === 'matchStart', 'solo host with bot');
  assert.deepEqual(start.start.players.map(p=>p.charId), fixedTwo.players.map(p=>p.charId));
}));

test('older browser gets a refresh prompt, but only all-legacy no-Origin probes may omit reports', async () => fixture(async ({ peer, waitError }) => {
  const browser = await peer('cached', { capability:false });
  const strict = await create(browser);
  assert.deepEqual(strict.modelPreparation.refresh, [browser.welcome.id]);
  assert.match((await browser.wait(x=>x.t==='toast','old browser refresh instruction')).msg,/刷新/);
  const from = browser.mark(); browser.start();
  await waitError(browser, from, 'ROOM_CLIENT_REFRESH');
  const L = await peer('probe', { capability:false,browser:false });
  const legacy = await create(L);
  assert.equal(legacy.modelPreparation,undefined);
  const oldGuest = await peer('probe2', { capability:false,browser:false });
  const joined = await join(L, oldGuest, legacy.code);
  assert.equal(joined.modelPreparation,undefined);
  L.start(); await oldGuest.wait(r=>r.t==='matchStart','legacy-only route');
  const M = await peer('modern');
  const strict2 = await create(M);
  const probe = await peer('old-client', { capability:false,browser:false });
  const mixed = await join(M, probe, strict2.code);
  M.report(mixed.modelPreparation.ticket, all);
  const mark = M.mark(); M.start(mixed.modelPreparation.ticket);
  await waitError(M, mark, 'ROOM_CLIENT_REFRESH');
}));

test('a genuinely offline guest may be temporarily AI, but only after the host loads and re-acknowledges the occupied roster', async () => fixture(async ({ peer, waitError }) => {
  const H = await peer('host'), G = await peer('guest');
  const one = await create(H);
  const both = await join(H, G, one.code);
  G.ws.close();
  const offline = await H.room(r => !r.players[1].online, 'offline roster');
  const from = H.mark(); H.start(both.modelPreparation.ticket);
  await waitError(H,from,'ROOM_ROSTER_CHANGED');
  H.report(offline.modelPreparation.ticket,offline.modelPreparation.characters);
  await H.room(r=>r.modelPreparation.waiting.length===0,'host covered occupied roster');
  H.start(offline.modelPreparation.ticket);
  const start=await H.wait(r=>r.t==='matchStart','temporary substitution start');
  assert.equal(start.start.players[1].online,false);
  assert.equal(start.start.players[1].id,G.welcome.id);
  const again=await peer('guest',{token:G.welcome.token});
  const resumed=await again.wait(m=>m.t==='matchStart','active round reconnect');
  assert.equal(resumed.start.seed,start.start.seed);
  assert.equal(resumed.start.startAt,start.start.startAt);
  assert.equal(again.state().modelPreparation,undefined);
}));
