import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import WebSocket from 'ws';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { groundHeight, nearStageEdge } from '../dist-server/src/shared/stages.js';
import { DEFAULT_UTILITY, getUtility, normalizeUtilityId, UTILITY_IDS } from '../dist-server/src/shared/utility.js';

function fixture(utility, stage = 'harbor') {
  const m = createMatch([{ id: 'p', charId: 'duo', name: 'player', utilityId: utility },
    { id: 'foe', charId: 'office', name: 'opponent' }], 26, stage, { healthMultiplier: 2, lives: 3, durationSec: 90 });
  m.phase = 'fight';
  for (const p of m.players) p.invuln = 0;
  return m;
}
const actor = (snap, id = 'p') => snap.players.find(p => p.id === id);
const ev = snap => snap.events.find(e => e.t === 'utility');
function place(m, index, x, z, face = 0) {
  const p = m.players[index];
  p.pos = { x, y: groundHeight(m.stage, x, z), z };
  p.face = face;
}
function press(m, seq, extra = {}, id = 'p') {
  setPlayerInput(m, id, makeInput(seq, extra));
}
function act(m, seq, extra = {}) {
  press(m, seq, { ...extra, utility: true });
  return stepMatch(m);
}

test('utility catalog safely defaults unknown or omitted IDs', () => {
  assert.equal(normalizeUtilityId(), DEFAULT_UTILITY);
  assert.equal(normalizeUtilityId('__proto__'), DEFAULT_UTILITY);
  assert.deepEqual(UTILITY_IDS.map(id => getUtility(id).cooldownSec), [24, 28, 30]);
  const match = fixture();
  assert.equal(actor(stepMatch(match)).utilityId, 'blink');
});

test('blink uses committed input direction, has no invulnerability and spends only its own recharge', () => {
  const m = fixture('blink');
  place(m, 0, 0, 0);
  place(m, 1, 8, 0);
  m.players[0].energy = 71;
  m.players[0].stamina = 63;
  const snap = act(m, 1, { actionMx: -4, actionMz: 0 });
  const p = actor(snap), result = ev(snap);
  assert.equal(result?.utilityId, 'blink');
  assert.ok(Math.abs(result.x + 2.65) < 1e-6 && Math.abs(result.z) < 1e-6);
  assert.deepEqual([result.fromX, result.fromY, result.fromZ], [0, groundHeight(m.stage, 0, 0), 0]);
  assert.equal(p.x, result.x);
  assert.equal(p.invuln, 0);
  assert.equal(p.energy, 71);
  assert.equal(p.stamina, 63);
  assert.equal(p.utilityCooldown, 24);
  assert.equal(p.utilityCooldownTotal, 24);
  assert.equal(p.utilityReady, false);
  assert.equal(ev(act(m, 2, { actionMx: -1 })), undefined);
  assert.equal(m.players[0].pos.x, result.x);
});

test('blink sweeps the full path, stops at walls/players/edges and does not charge if blocked at source', () => {
  const wall = fixture('blink');
  const rail = wall.stage.barriers.find(b=>b.id==='cargo_s');
  place(wall, 0, 0, rail.az-2);
  place(wall, 1, 8, 1);
  const wallSnap = act(wall, 1, { actionMx: 0, actionMz: 1 });
  assert.ok(ev(wallSnap)?.z > rail.az-1.70 && ev(wallSnap)?.z < rail.az-.96,
    'harbor cargo rail stops the entire body before its far side');
  const blocked = fixture('blink');
  place(blocked, 0, 0, rail.az-1.11);
  place(blocked, 1, 8, 1);
  const noMove = act(blocked, 1, { actionMx: 0, actionMz: 1 });
  assert.equal(ev(noMove), undefined);
  assert.equal(actor(noMove).utilityCooldown, 0);
  assert.equal(actor(noMove).utilityReady, true);

  const body = fixture('blink');
  place(body, 0, 0, 0);
  place(body, 1, 2.06, 0);
  const nearest = ev(act(body, 1, { actionMx: 1, actionMz: 0 }));
  assert.ok(nearest?.x > .35 && nearest?.x < 1.05, 'standing opponent is not passed through');
  const edge = fixture('blink');
  const edgeX = Math.max(...edge.stage.boundary.map(p=>p.x));
  place(edge, 0, edgeX-1.4, 0);
  place(edge, 1, 0, 0);
  const after = ev(act(edge, 1, { actionMx: 1, actionMz: 0 }));
  assert.ok(after?.x > edgeX-1.05 && after?.x < edgeX-.3);
  assert.ok(nearStageEdge(edge.stage, after.x, after.z).clearance > .5);
});

test('heal is self-only, restores 20% of adjusted maximum or less, and does not consume at full health', () => {
  const m = fixture('heal');
  let snap = act(m, 1);
  assert.equal(ev(snap), undefined);
  assert.equal(actor(snap).utilityReady, false, 'full health prevents spending');
  assert.equal(actor(snap).utilityCooldown, 0);
  const p = m.players[0], foe = m.players[1];
  p.hp = 101;
  foe.hp = 87;
  snap = act(m, 2);
  assert.equal(actor(snap).maxHp, 330);
  assert.equal(actor(snap).hp, 167);
  assert.equal(ev(snap)?.amount, 66);
  assert.equal(foe.hp, 87);
  assert.equal(actor(snap).utilityCooldown, 30);

  for (let i = 0; i < 899; i++) assert.equal(ev(act(m, i + 3)), undefined, 'no repeated cast before the exact cooldown');
  const next = act(m, 902);
  assert.equal(ev(next)?.utilityId, 'heal');
  assert.equal(m.worldTick, 902, 'next use was exactly 900 active ticks after cooldown began');

  const almostFull = fixture('heal');
  almostFull.players[0].hp = almostFull.players[0].maxHp - 2;
  const clipped = act(almostFull, 1);
  assert.equal(ev(clipped)?.amount, 2);
  assert.equal(actor(clipped).hp, actor(clipped).maxHp);
  almostFull.players[0].alive = false;
  almostFull.players[0].hp = 0;
  almostFull.players[0].respawnT = 3;
  const before = almostFull.players[0].utilityReadyTick;
  assert.equal(ev(act(almostFull, 2)), undefined);
  assert.equal(stepMatch(almostFull).players[0].utilityReady, false);
  const respawn = stepMatch(almostFull);
  assert.ok(actor(respawn).alive && actor(respawn).utilityCooldown > 29, 'KO and same-round respawn do not refill the utility');
  assert.equal(almostFull.players[0].utilityReadyTick, before);
  assert.equal(actor(stepMatch(fixture('heal'))).utilityCooldown, 0, 'new rounds start fully recharged');
});

test('cleanse removes ordinary stun and slow and briefly rejects new reductions', () => {
  const m = fixture('cleanse');
  place(m, 0, 0, 0, Math.PI / 2);
  place(m, 1, 1.41, 0, -Math.PI / 2);
  press(m, 1, { charge: true, actionMx: -1, actionMz: 0 }, 'foe');
  press(m, 1, { guard: true });
  for (let i = 0; i < 15 && m.players[0].action !== 'stun'; i++) stepMatch(m);
  assert.equal(m.players[0].action, 'stun', 'ordinary heavy attack really breaks guard');
  const me = m.players[0];
  me.slowT = 30;
  me.slowMul = .45;
  const snap = act(m, 2);
  assert.equal(ev(snap)?.utilityId, 'cleanse');
  assert.equal(me.hitstun, 0);
  assert.equal(me.stunT, 0);
  assert.equal(me.slowT, 0);
  assert.equal(actor(snap).slow, 0);
  assert.equal(me.slowImmunityUntil - m.worldTick, 24);
  assert.equal(actor(snap).utilityCooldown, 28);
  // Opponent's coffee zone logic cannot reapply its reduction during immunity.
  m.zones.push({ id: 55, kind: 'coffee', owner: 'foe', x: me.pos.x, z: me.pos.z, y: me.pos.y,
    r: 2, t: 0, dur: 60, slow: .45, hitIds: new Set(['p']) });
  assert.equal(actor(stepMatch(m)).slow, 0);
});

test('utility cannot fire during an ultimate time stop or remove its actual follow-through stun', () => {
  const m = fixture('cleanse');
  place(m, 0, 0, 0, Math.PI / 2);
  place(m, 1, 1.4, 0, -Math.PI / 2);
  m.players[1].energy = 100;
  press(m, 1, { ult: true }, 'foe');
  let frozen = stepMatch(m);
  assert.ok(frozen.cinematic);
  assert.equal(actor(frozen).utilityReady, false);
  for (let i = 0; i < 14; i++) {
    frozen = act(m, i + 2);
    assert.ok(frozen.cinematic);
    assert.equal(ev(frozen), undefined);
    assert.equal(actor(frozen).utilityCooldown, 0);
  }
  const first = stepMatch(m);
  assert.equal(first.cinematic, undefined);
  assert.equal(ev(first), undefined, 'utility taps during the cut-in do not cast on release');
  let hit;
  for (let i = 0; i < 27 && !hit; i++) {
    const s = stepMatch(m);
    hit = s.events.find(e => e.t === 'hit' && e.dst === 'p' && e.skill === 'office_ult');
  }
  assert.ok(hit, 'post-cut-in ultimate really hits');
  assert.ok(m.players[0].hitstun > 0);
  assert.ok(m.players[0].ultimateControlUntil > m.worldTick);
  const rejected = act(m, 20);
  assert.equal(ev(rejected), undefined);
  assert.ok(actor(rejected).hitstun > 0);
  assert.equal(actor(rejected).utilityCooldown, 0, 'rejected cleanse never consumes charge');

  const held = fixture('blink');
  place(held, 0, 0, 0, Math.PI / 2);
  place(held, 1, 8, 0, -Math.PI / 2);
  const used = act(held, 1, { actionMx: -1 });
  assert.equal(actor(used).utilityCooldown, 24);
  held.players[1].energy = 100;
  press(held, 1, { ult: true }, 'foe');
  for (let i = 0; i < 15; i++) assert.equal(actor(stepMatch(held)).utilityCooldown, 24);
  assert.equal(actor(stepMatch(held)).utilityCooldown, 24 - 1 / 30);
});

async function openServer(t) {
  const sock = createServer();
  await new Promise((ok,bad) => { sock.once('error',bad); sock.listen(0,'127.0.0.1',ok); });
  const port = sock.address().port;
  await new Promise(ok => sock.close(ok));
  const child = spawn(process.execPath, [resolve('dist-server/server/index.js')], {
    stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) }, windowsHide: true,
  });
  t.after(() => child.kill());
  let logs = '';
  child.stderr.on('data', x => { logs = (logs + x).slice(-2000); });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base + '/health', { signal: AbortSignal.timeout(200) })).ok) return 'ws://127.0.0.1:' + port + '/ws';
    } catch {}
    if (child.exitCode !== null) break;
    await sleep(35);
  }
  assert.fail('local server did not start: ' + logs);
}

async function connect(t, url, name, token = null) {
  const ws = new WebSocket(url);
  const messages = [];
  ws.on('message', raw => messages.push(JSON.parse(String(raw))));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const send = msg => ws.send(JSON.stringify(msg));
  const wait = async (predicate, from = 0, timeout = 6500) => {
    let index = from;
    for (const due = performance.now() + timeout; performance.now() < due;) {
      for (; index < messages.length; index++) {
        if (predicate(messages[index])) return messages[index];
      }
      await sleep(20);
    }
    throw new Error('expected message missing; recent: ' + JSON.stringify(messages.slice(-3)).slice(-1200));
  };
  send({ t: 'hello', token, name });
  const welcome = await wait(m => m.t === 'welcome');
  return { ws, messages, send, wait, id: welcome.id, token: welcome.token };
}

test('actual friend-room utility choices replicate, lock on start, spend once and survive token reconnect', { timeout: 17000 }, async t => {
  const url = await openServer(t);
  const a = await connect(t, url, 'Host');
  const b = await connect(t, url, 'Guest');
  a.send({ t: 'create', maxPlayers: 2, charId: 'duo', stageId: 'harbor', utilityId: 'heal' });
  const initial = (await a.wait(m => m.t === 'room' && m.room.phase === 'select')).room;
  assert.equal(initial.players[0].utilityId, 'heal');
  b.send({ t: 'join', code: initial.code, charId: 'girl' });
  const joined = (await a.wait(m => m.t === 'room' && m.room.players.length === 2)).room;
  assert.equal(joined.players.find(p => p.id === b.id).utilityId, 'blink');
  b.send({ t: 'setUtility', utilityId: 'nope' });
  await b.wait(m => m.t === 'error' && m.code === 'INVALID_UTILITY');
  b.send({ t: 'setUtility', utilityId: 'cleanse', playerId: a.id });
  a.send({ t: 'setUtility', utilityId: 'blink' });
  a.send({ t: 'pick', charId: 'office' });
  const equipped = m => m.t === 'room' && m.room.players.some(p => p.id === a.id && p.charId === 'office' && p.utilityId === 'blink') &&
    m.room.players.some(p => p.id === b.id && p.utilityId === 'cleanse');
  await Promise.all([a.wait(equipped), b.wait(equipped)]);
  a.send({ t: 'start' });
  const started = (await a.wait(m => m.t === 'matchStart')).start;
  assert.deepEqual(started.players.map(p => p.utilityId), ['blink', 'cleanse']);
  a.send({ t: 'setUtility', utilityId: 'heal' });
  await a.wait(m => m.t === 'error' && m.code === 'UTILITY_LOCKED');
  const before = (await a.wait(m => m.t === 'snap' && m.snap.phase === 'fight')).snap;
  assert.equal(actor(before, a.id).utilityCooldown, 0);
  assert.equal(actor(before, a.id).utilityReady, true);
  // The input is only a button press: an extra client-provided ability ID cannot override the chosen one.
  a.send({ t: 'input', frame: { seq: 1, mx: 0, mz: 0, actionMx: -1, actionMz: 0, utility: true, utilityId: 'heal' } });
  const didBlink = m => m.t === 'snap' && m.snap.events.some(e => e.t === 'utility' && e.src === a.id && e.utilityId === 'blink');
  const [as, bs] = await Promise.all([a.wait(didBlink), b.wait(didBlink)]);
  assert.equal(as.snap.tick, bs.snap.tick);
  assert.equal(actor(as.snap, a.id).utilityCooldown, 24);
  assert.equal(actor(bs.snap, b.id).utilityCooldown, 0);
  a.send({ t: 'input', frame: { seq: 2, mx: 0, mz: 0, utility: true } });
  await sleep(120);
  assert.equal(a.messages.filter(didBlink).length, 1);
  const closed = once(a.ws, 'close');
  a.ws.close();
  await closed;
  const next = await connect(t, url, 'Host', a.token);
  assert.equal(next.id, a.id);
  const recovered = (await next.wait(m => m.t === 'matchStart')).start;
  assert.equal(recovered.seed, started.seed);
  assert.equal(recovered.startAt, started.startAt);
  assert.equal(recovered.players.find(p => p.id === next.id).utilityId, 'blink');
  const reSnap = (await next.wait(m => m.t === 'snap')).snap;
  const p = actor(reSnap, next.id);
  assert.ok(p.utilityCooldown < 24 && p.utilityCooldown > 22);
  assert.equal(p.utilityReady, false);
  next.send({ t: 'input', frame: { seq: 3, mx: 0, mz: 0, utility: true } });
  await sleep(100);
  assert.equal(next.messages.filter(didBlink).length, 0);
});
