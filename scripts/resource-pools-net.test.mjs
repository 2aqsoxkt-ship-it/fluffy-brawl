import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import WebSocket from 'ws';

async function start(t) {
  const reserve = createServer();
  await new Promise(r => reserve.listen(0, '127.0.0.1', r));
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));
  const child = spawn(process.execPath, ['dist-server/server/index.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    windowsHide: true, stdio: ['ignore','ignore','pipe'],
  });
  t.after(() => child.kill());
  let logs = '';
  child.stderr.on('data', data => { logs = (logs + data).slice(-1000); });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100 && child.exitCode === null; ++i) {
    try {
      if ((await fetch(base+'/health', { signal: AbortSignal.timeout(200) })).ok) return 'ws://127.0.0.1:' + port + '/ws';
    } catch {}
    await sleep(25);
  }
  assert.fail('local production server did not start: ' + logs);
}

async function connect(t, url, name, token = null) {
  const ws = new WebSocket(url);
  const msgs = [];
  ws.on('message', bytes => msgs.push(JSON.parse(bytes.toString())));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const send = obj => ws.send(JSON.stringify(obj));
  const wait = async (predicate, startAt = 0) => {
    for (let i = startAt, end = performance.now() + 7000; performance.now() < end;) {
      for (; i < msgs.length; i++) if (predicate(msgs[i])) return msgs[i];
      await sleep(12);
    }
    assert.fail('no matching game message: ' + JSON.stringify(msgs.slice(-2)).slice(-1800));
  };
  send({ t:'hello', name, token });
  const welcome = await wait(m => m.t === 'welcome');
  return { ws, send, wait, msgs, id:welcome.id, token:welcome.token };
}

const p = (msg, id) => msg.snap.players.find(player => player.id === id);
const event = (msg, id, kind, detail) => msg.t === 'snap' && msg.snap.events
  .find(e => e.t === kind && e.src === id && (e.skill ?? e.kind) === detail);
const fight = msg => msg.t === 'snap' && msg.snap.phase === 'fight';
const input = (c, seq, patch) => c.send({ t:'input', frame:{
  seq, mx:0, mz:0, attack:false, s1:false, s2:false, s3:false, dash:false, dodge:false, ult:false,
  swap:false, aimX:null, aimZ:null, ...patch,
} });

test('live friend room and reconnect agree on blue expenses, sprint stamina, and non-damaging support', {timeout:18000}, async t => {
  const url = await start(t);
  const a = await connect(t, url, 'Blue host');
  const b = await connect(t, url, 'Stamina guest');
  const loadout = ['support', 'base', 'base'];
  a.send({ t:'create', maxPlayers:2, charId:'duo', stageId:'harbor', loadout });
  const {room} = await a.wait(m => m.t === 'room' && m.room.phase === 'select');
  b.send({ t:'join', code:room.code, charId:'girl', loadout });
  const joined = await a.wait(m => m.t === 'room' && m.room.players.length === 2);
  assert.deepEqual(joined.room.players.map(x => x.loadout), [loadout,loadout]);
  a.send({ t:'start' });
  const [a0,b0] = await Promise.all([a.wait(fight), b.wait(fight)]);
  const ap0 = p(a0, a.id), bp0 = p(b0, b.id);
  assert.deepEqual([ap0.mana, ap0.maxMana, ap0.stamina, ap0.skillManaCosts[0]], [100,100,100,21]);
  assert.deepEqual([bp0.mana, bp0.maxMana, bp0.stamina, bp0.skillManaCosts[0]], [100,100,100,18]);
  const d = Math.hypot(ap0.x, ap0.z);
  input(a, 1, { s1:true, dash:true, mx:-ap0.x/d, mz:-ap0.z/d, aimX:500, aimZ:500, mana:99999 });
  input(b, 1, { s1:true });
  const castA = m => event(m,a.id,'cast','support_relay_shield');
  const castB = m => event(m,b.id,'cast','support_light_step');
  const [ac, aOnB, bc, bOnA] = await Promise.all([
    a.wait(castA), b.wait(castA), b.wait(castB), a.wait(castB),
  ]);
  assert.equal(ac.snap.tick, aOnB.snap.tick);
  assert.equal(bc.snap.tick, bOnA.snap.tick);
  assert.deepEqual(p(ac,a.id), p(aOnB,a.id));
  assert.deepEqual(p(bc,b.id), p(bOnA,b.id));
  assert.deepEqual([p(ac,a.id).mana,p(ac,a.id).stamina], [79,100], 'cast frame did not sprint or honor forged mana');
  assert.deepEqual([p(bc,b.id).mana,p(bc,b.id).stamina], [82,100]);
  assert.ok(Math.abs(castA(ac).aimX-ap0.x)<.02 && Math.abs(castA(ac).aimZ-ap0.z)<.02, 'the shield resolves on self');
  const acue = await a.wait(m => event(m,a.id,'support','relay-shield'));
  const bcue = await a.wait(m => event(m,b.id,'support','light-step'));
  assert.equal(event(acue,a.id,'support','relay-shield').amount,18);
  assert.equal(event(bcue,b.id,'support','light-step').amount,.28);
  assert.equal(p(bcue,b.id).moveBoost,.28);
  assert.equal(p(acue,a.id).hp,ap0.hp);
  assert.equal(p(bcue,b.id).hp,bp0.hp);

  const run = await b.wait(m => fight(m) && p(m,a.id)?.action === 'dash' && p(m,a.id).stamina < 98 && p(m,a.id).mana > 79);
  assert.ok(p(run,a.id).mana < 100, 'mana regenerated independently while sprinting');
  assert.equal(p(run,b.id).stamina, 100, 'the speed buff itself never spends stamina');
  assert.equal(a.msgs.filter(castA).length,1);
  assert.equal(b.msgs.filter(castB).length,1);
  const closed = once(a.ws,'close');
  a.ws.close();
  await closed;
  const again = await connect(t, url, 'Blue host', a.token);
  assert.equal(again.id,a.id);
  await again.wait(m => m.t==='matchStart');
  const recovered = await again.wait(fight);
  const ap = p(recovered,again.id);
  assert.ok(ap.mana >= 79 && ap.mana < 100);
  assert.ok(ap.stamina >= 0 && ap.stamina < 100);
  assert.equal(ap.maxMana,100);
  assert.equal(ap.skillManaCosts[0],21);
  assert.equal(recovered.snap.events.some(e => e.t==='hit'), false);
});
