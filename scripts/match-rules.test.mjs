import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import WebSocket from 'ws';
import { DEFAULT_MATCH_RULES, normalizeMatchRules, parseMatchRules } from '../src/shared/rules.ts';

test('rules preserve legacy defaults and reject unrecognized remote choices', () => {
  assert.deepEqual(normalizeMatchRules(undefined), DEFAULT_MATCH_RULES);
  assert.deepEqual(normalizeMatchRules({ healthMultiplier: 2, lives: 99 }), { healthMultiplier: 2, lives: 2, durationSec: 90 });
  assert.equal(parseMatchRules({ healthMultiplier: '2', lives: 3, durationSec: 60 }), null);
  assert.equal(parseMatchRules({ healthMultiplier: 1, lives: 3, durationSec: Infinity }), null);
  assert.deepEqual(parseMatchRules({ healthMultiplier: .75, lives: 5, durationSec: 120 }), { healthMultiplier: .75, lives: 5, durationSec: 120 });
});

async function loopbackServer(t) {
  const reserver = createServer();
  await new Promise((ok, bad) => {
    reserver.once('error', bad);
    reserver.listen(0, '127.0.0.1', ok);
  });
  const port = reserver.address().port;
  await new Promise(ok => reserver.close(ok));
  const path = resolve(process.env.FB_TEST_SERVER || 'dist-server/server/index.js');
  const child = spawn(process.execPath, [path], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    windowsHide: true,
  });
  t.after(() => { child.kill(); });
  let stderr = '';
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
  const base = 'http://127.0.0.1:' + port;
  for (let tries = 0; tries < 80 && child.exitCode === null; tries++) {
    try {
      const res = await fetch(base + '/health', { signal: AbortSignal.timeout(250) });
      if (res.ok) return 'ws://127.0.0.1:' + port + '/ws';
    } catch { /* local server is starting */ }
    await sleep(40);
  }
  assert.fail('房间服未启动: ' + stderr);
}

async function connect(t, url, name, token = null) {
  const ws = new WebSocket(url);
  const history = [];
  ws.on('message', value => history.push(JSON.parse(String(value))));
  t.after(() => { ws.terminate(); });
  await new Promise((ok, bad) => {
    ws.once('open', ok);
    ws.once('error', bad);
  });
  const send = obj => ws.send(JSON.stringify(obj));
  async function wait(predicate, from = 0, timeout = 6000) {
    const until = performance.now() + timeout;
    for (let read = from; performance.now() < until; ) {
      for (; read < history.length; read++) {
        if (predicate(history[read])) return history[read];
      }
      await sleep(22);
    }
    assert.fail('等待服务器消息超时：' + JSON.stringify(history.slice(-4)).slice(-1600));
  }
  send({ t: 'hello', token, name });
  const hello = await wait(m => m.t === 'welcome');
  return { ws, send, wait, history, id: hello.id, token: hello.token };
}

test('host rules, personal loadouts, live upgrade ownership, and default quick rules on an actual WebSocket server', { timeout: 25000 }, async t => {
  const url = await loopbackServer(t);
  const a = await connect(t, url, '规则房主');
  const b = await connect(t, url, '规则访客');
  const initial = { healthMultiplier: 1.5, lives: 3, durationSec: 60 };
  const changed = { healthMultiplier: 2, lives: 5, durationSec: 30 };
  const aLoadout = ['alt', 'base', 'alt'];
  const bLoadout = ['base', 'alt', 'base'];
  a.send({ t: 'create', maxPlayers: 2, charId: 'duo', stageId: 'harbor', rules: initial, loadout: aLoadout });
  const firstRoom = (await a.wait(m => m.t === 'room' && m.room.phase === 'select')).room;
  assert.deepEqual(firstRoom.rules, initial);

  b.send({ t: 'join', code: firstRoom.code, charId: 'girl', loadout: ['base', 'alt', 'unsupported'] });
  const joined = (await b.wait(m => m.t === 'room' && m.room.players.length === 2)).room;
  assert.deepEqual(joined.rules, initial);
  assert.deepEqual(joined.players.find(p => p.id === b.id).loadout, bLoadout);

  b.send({ t: 'setRules', rules: changed });
  await b.wait(m => m.t === 'error' && m.code === 'NOT_HOST');
  a.send({ t: 'setRules', rules: { ...changed, lives: 99 } });
  await a.wait(m => m.t === 'error' && m.code === 'INVALID_RULES');

  const seeingChanged = m => m.t === 'room' && m.room.rules?.durationSec === 30;
  a.send({ t: 'setRules', rules: changed });
  const [ar, br] = await Promise.all([a.wait(seeingChanged), b.wait(seeingChanged)]);
  assert.deepEqual(ar.room.rules, changed);
  assert.deepEqual(br.room.rules, changed);

  b.send({ t: 'upgradeSkill', slot: 'skill1' });
  await b.wait(m => m.t === 'error' && m.code === 'UPGRADE_LOCKED');
  const bLocal = ['alt', 'alt', 'base'];
  b.send({ t: 'setLoadout', loadout: bLocal });
  await a.wait(m => m.t === 'room' && m.room.players.some(p => p.id === b.id && p.loadout?.[0] === 'alt'));
  a.send({ t: 'start' });
  const starts = await Promise.all([a.wait(m => m.t === 'matchStart'), b.wait(m => m.t === 'matchStart')]);
  for (const { start } of starts) {
    assert.deepEqual(start.rules, changed);
    assert.deepEqual(start.players.find(p => p.id === a.id).loadout, aLoadout);
    assert.deepEqual(start.players.find(p => p.id === b.id).loadout, bLocal);
  }

  const countdown = (await a.wait(m => m.t === 'snap' && m.snap.phase === 'countdown')).snap;
  assert.equal(countdown.timeLeft, 30);
  assert.equal(countdown.players.find(p => p.id === a.id).hp, 330);
  assert.equal(countdown.players.find(p => p.id === b.id).hp, 290);
  for (const p of countdown.players) {
    assert.equal(p.hp, p.maxHp);
    assert.equal(p.lives, 5);
    assert.equal(p.maxLives, 5);
  }

  a.send({ t: 'setRules', rules: initial });
  await a.wait(m => m.t === 'error' && m.code === 'RULES_LOCKED');
  b.send({ t: 'setLoadout', loadout: ['base', 'base', 'base'] });
  await b.wait(m => m.t === 'error' && m.code === 'LOADOUT_LOCKED');
  a.send({ t: 'pick', charId: 'girl', loadout: ['base', 'base', 'base'] });
  await a.wait(m => m.t === 'error' && m.code === 'LOADOUT_LOCKED');

  const quick = await connect(t, url, '公开对局');
  quick.send({ t: 'quick', maxPlayers: 2, charId: 'girl', rules: changed });
  const quickStart = await quick.wait(m => m.t === 'matchStart');
  assert.deepEqual(quickStart.start.rules, DEFAULT_MATCH_RULES);

  const initialFight = (await a.wait(m => m.t === 'snap' && m.snap.phase === 'fight')).snap;
  assert.deepEqual(initialFight.rules, changed);
  assert.equal(initialFight.players.find(p => p.id === a.id).upgradeTokens, 0);
  a.send({ t: 'upgradeSkill', slot: 'skill1' });
  await a.wait(m => m.t === 'error' && m.code === 'UPGRADE_UNAVAILABLE');

  const activeChip = (await a.wait(m => m.t === 'snap' && m.snap.upgradePickups?.some(p => p.active), 0, 12000))
    .snap.upgradePickups.find(p => p.active);
  let seq = 0;
  let picked = false;
  for (let i = 0; i < 180 && !picked; i++) {
    const latest = a.history.findLast(m => m.t === 'snap').snap;
    const my = latest.players.find(p => p.id === a.id);
    picked = my.upgradeTokens > 0;
    const dx = activeChip.x - my.x, dz = activeChip.z - my.z;
    const length = Math.hypot(dx, dz) || 1;
    a.send({ t: 'input', frame: { seq: ++seq, mx: picked ? 0 : dx / length, mz: picked ? 0 : dz / length } });
    if (!picked) await sleep(34);
  }
  assert.equal(picked, true, 'from normal duel spawn the player can walk to and collect a chip');

  const excluded = a.history.length;
  // Additional fields in a packet never select a different player's authoritative ID.
  a.send({ t: 'upgradeSkill', slot: 'skill1', playerId: b.id });
  a.send({ t: 'upgradeSkill', slot: 'skill1' });
  const upgraded = (await a.wait(m => m.t === 'snap' && m.snap.events.some(e => e.t === 'upgrade' && e.src === a.id), excluded)).snap;
  const mine = upgraded.players.find(p => p.id === a.id);
  const other = upgraded.players.find(p => p.id === b.id);
  assert.equal(mine.upgradeTokens, 0);
  assert.deepEqual(mine.skillLevels, [2, 1, 1, 1]);
  assert.deepEqual(other.skillLevels, [1, 1, 1, 1]);
  await a.wait(m => m.t === 'error' && m.code === 'UPGRADE_UNAVAILABLE', excluded);
});
