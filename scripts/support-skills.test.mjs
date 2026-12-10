import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import { createMatch, emergencySkillSlot, setPlayerInput, stepMatch, upgradePlayerSkill } from '../dist-server/src/shared/sim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { DEFAULT_SKILL_LOADOUT, normalizeSkillLoadout, resolveLoadout, skillOptions, skillPicks } from '../dist-server/src/shared/loadouts.js';
import { activeStatus, applyStatusEffect } from '../dist-server/src/shared/status-effects.js';
import { BotBrain } from '../dist-server/src/shared/bot.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';

const slotFor = { duo: 0, office: 1, girl: 0 };
const benefits = [
  ['duo', 'relay-shield', 'relayShield', 21, 8.5],
  ['office', 'desk-cleanse', 'controlWard', 24, 12],
  ['girl', 'light-step', 'lightStep', 18, 9.5],
];

function fixture(charId, equipped = true) {
  const loadout = [...DEFAULT_SKILL_LOADOUT];
  if (equipped) loadout[slotFor[charId]] = 'support';
  const m = createMatch([
    { id: 'p', charId, name: 'Player', loadout },
    { id: 'f', charId: 'office', name: 'Foe' },
  ], 41, 'harbor', { healthMultiplier: 2, lives: 3, durationSec: 90 });
  m.phase = 'fight';
  for (const p of m.players) p.invuln = 0;
  place(m, 0, 0, 0, -Math.PI / 2);
  place(m, 1, 1.6, 0, -Math.PI / 2);
  return m;
}
function place(m, i, x, z, face = 0) {
  const p = m.players[i];
  p.pos = { x, y: groundHeight(m.stage, x, z), z };
  p.velX = p.velZ = p.vy = 0;
  p.face = face;
}
function press(m, keys, id = 'p') {
  const p = m.players.find(p => p.id === id);
  setPlayerInput(m, id, makeInput((p.input.latest?.seq ?? 0) + 1, keys));
}
function cast(m, options = {}) {
  press(m, { [slotFor[m.players[0].charId] === 1 ? 's2' : 's1']: true, ...options });
}
function run(m, ticks) { return Array.from({ length:ticks }, () => stepMatch(m)); }
function allEvents(rows) { return rows.flatMap(f => f.events); }
function event(rows, kind, src = 'p') { return allEvents(rows).find(e => e.t === kind && e.src === src); }
function upgrade(m) {
  const p = m.players[0];
  p.upgradeTokens = 1;
  assert.ok(upgradePlayerSkill(m, 'p', slotFor[p.charId] === 1 ? 'skill2' : 'skill1'));
  stepMatch(m);
}

test('each actor gets one optional self-only variant without losing either existing skill', () => {
  for (const [id, effect, _status, manaCost, cd] of benefits) {
    const slot = slotFor[id];
    const valid = normalizeSkillLoadout(['support', 'support', 'support'], id);
    assert.deepEqual(valid, [0,1,2].map(i => i === slot ? 'support' : 'base'));
    assert.deepEqual(normalizeSkillLoadout(['base', 'alt', 'alt'], id), ['base', 'alt', 'alt']);
    for (const i of [0,1,2]) {
      const opts = skillPicks(id, i);
      assert.deepEqual(opts.map(o => o.variant), i === slot ? ['base','alt','support'] : ['base','alt']);
      assert.equal(opts[0].skill.id, opts[1].skill.id);
      assert.deepEqual(opts.map(o => o.skill), skillOptions(id, i));
    }
    const s = resolveLoadout(id, valid).skills[slot];
    assert.equal(s.support, effect);
    assert.equal(s.kind, 'support');
    assert.deepEqual([s.dmg, s.range, s.lunge, s.kb, s.hits, s.aim, s.manaCost, s.cd], [0,0,0,0,0,false,manaCost,cd]);
  }
});

test('committing each support skill touches only the caster and never reveals a fake offensive hit', () => {
  for (const [id, effect, status, manaCost, cd] of benefits) {
    const m = fixture(id);
    const [p,f] = m.players;
    p.energy = 35;
    p.linkT = 20;
    const hp = f.hp, face = p.face, fpos = { ...f.pos };
    // An arbitrary enemy/wall position in a stale aim packet must be ignored.
    cast(m, { aimX: 50, aimZ: 20, actionMx:1, actionMz:1 });
    const first = stepMatch(m);
    const rows = [first,...run(m, 19)];
    const view = first.players[0];
    assert.equal(view.mana, view.maxMana-manaCost, id);
    assert.equal(slotFor[id]===1 ? view.cd2 : view.cd1, cd, id);
    assert.equal(view.stamina, 100);
    assert.equal(p.face, face);
    assert.equal(p.energy, 35);
    assert.equal(p.dmgDealt, 0);
    assert.equal(f.hp, hp);
    assert.deepEqual(f.pos, fpos);
    assert.equal(f.hitstun, 0);
    assert.deepEqual(f.statuses.entries, {});
    assert.equal(m.pendingCasts.size, 0);
    assert.equal(m.projs.length, 0);
    assert.equal(m.zones.length, 0);
    const published = event(rows, 'support');
    assert.equal(published.kind, effect, id);
    assert.equal(published.x, 0);
    assert.equal(published.z, 0);
    assert.ok(rows.some(f => f.players[0].statuses?.some(s => s.id === status)));
    assert.equal(allEvents(rows).filter(e=>e.t==='support').length, 1);
    assert.ok(!allEvents(rows).some(e => ['hit','outcome','mechanic','link','counter','arena'].includes(e.t) && e.src==='p'));
  }
});

test('temporary protection absorbs finite direct damage; Lv2 preserves action on a fully absorbed non-ultimate skill', () => {
  for (const level of [1,2]) {
    const m=fixture('duo');
    const [p,f] = m.players;
    if (level===2) upgrade(m);
    cast(m); const rows=run(m, 12);
    const castResult = event(rows, 'support');
    assert.equal(castResult.amount, 18);
    assert.equal(castResult.durationSec, 2.3);
    assert.equal(activeStatus(p.statuses,'relayShield',m.worldTick).strength,18);
    const hp=p.hp;
    place(m, 0, 0, 0, Math.PI/2);
    place(m, 1, 1.6, 0, -Math.PI/2);
    press(m,{attack:true,actionMx:-1,actionMz:0},'f');
    const reports=run(m, 8);
    const incoming=event(reports,'hit','f');
    assert.ok(incoming,'authority received opponent hit');
    assert.equal(incoming.dmg,0);
    assert.equal(incoming.absorbed,8);
    assert.equal(p.hp,hp);
    assert.equal(activeStatus(p.statuses,'relayShield', m.worldTick).strength, 10);
    assert.equal(f.energy, 0);
    const afterHit = reports.find(row => row.events.some(e=>e.t==='hit' && e.src==='f')).players[0];
    assert.equal(afterHit.hitstun, 0, 'normally absorbed basics never interrupt, at either level');
    const remaining = activeStatus(p.statuses,'relayShield',m.worldTick);
    assert.equal(remaining.strength,10);
    place(m, 0, 0, 0, Math.PI/2);
    place(m, 1, 1.6, 0, -Math.PI/2);
    press(m,{s1:true,actionMx:-1,actionMz:0},'f');
    const skillReports=run(m,16);
    const skillSnap=skillReports.find(row => row.events.some(e=>e.t==='hit' && e.src==='f' && e.skill==='office_s1'));
    const skillHit=skillSnap?.events.find(e=>e.t==='hit' && e.src==='f' && e.skill==='office_s1');
    assert.equal(skillHit?.dmg,0);
    assert.equal(skillHit?.absorbed,10);
    assert.ok(Math.abs(skillHit.kbx) > 0, 'ward does not cancel knockback');
    assert.equal(skillSnap.players[0].hitstun===0, level===2);
    run(m, 75);
    assert.equal(activeStatus(p.statuses,'relayShield',m.worldTick),undefined);
  }
});

test('desk cleanse works out of real control, and only a successful Lv2 break refunds a dodge', () => {
  for (const scenario of ['normal','upgrade','preemptive']) {
    const m = fixture('office');
    const [p] = m.players;
    if (scenario !== 'normal') upgrade(m);
    const inControl = scenario !== 'preemptive';
    p.dodgeCharges = 0;
    p.dodgeRecharge = 60;
    if (inControl) {
      p.action = 'hit';
      p.hitstun = 11;
      p.slowT = 50;
      p.slowMul = .42;
      applyStatusEffect(p.statuses, 'frozen', m.worldTick, 'f');
      applyStatusEffect(p.statuses, 'poisoned', m.worldTick, 'f');
      assert.equal(emergencySkillSlot(m, p), 1);
      assert.equal(stepMatch(m).players[0].emergencySkillSlot, 1);
    }
    cast(m);
    const first = stepMatch(m);
    const applied = event([first], 'support');
    assert.equal(applied.kind, 'desk-cleanse');
    assert.equal(applied.durationSec, .70);
    assert.equal(applied.amount, scenario==='upgrade' ? 1 : undefined);
    assert.equal(p.dodgeCharges, scenario==='upgrade'?1:0);
    assert.equal(p.hitstun, 0);
    assert.equal(p.slowMul, 0);
    assert.deepEqual(p.statuses.entries,{});
    assert.ok(p.statuses.controlWardUntil > m.worldTick);
    assert.equal(first.players[0].emergencySkillSlot,undefined);
  }
});

test('cleanse cannot escape an ultimate, bypass cooldown or use missing mana, even with stale input', () => {
  for (const reason of ['locked','cooldown','mana']) {
    const m=fixture('office');
    const [p]=m.players;
    p.action='stun'; p.stunT=35;
    if(reason==='locked')p.ultimateControlUntil=m.worldTick+15;
    if(reason==='cooldown')p.cd[1]=75;
    if(reason==='mana')p.mana=0;
    const old=p.mana;
    cast(m);
    const now=stepMatch(m);
    assert.equal(now.players[0].emergencySkillSlot,undefined);
    assert.equal(event([now],'support'),undefined);
    assert.ok(p.stunT>0);
    assert.ok(p.mana>=old);
    p.ultimateControlUntil=m.worldTick;
    p.cd[1]=0;
    if(reason==='mana')p.mana=100;
    assert.equal(event(run(m,12),'support'),undefined,'blocked input must not fire later');
  }
});

test('light-step actually changes travel by the advertised factor without changing sprint consumption', () => {
  const buffed=fixture('girl');
  const plain=fixture('girl',false);
  for(const m of [buffed,plain]) place(m,1,-4,0,Math.PI/2);
  cast(buffed);
  const start=run(buffed,14); run(plain,14);
  assert.equal(event(start,'support').amount,.28);
  assert.equal(event(start,'support').durationSec,2.2);
  for(const m of [buffed,plain]) press(m,{mx:1,dash:true});
  run(buffed,12); run(plain,12);
  assert.ok(Math.abs(buffed.players[0].pos.x/ plain.players[0].pos.x-1.28)<1e-9);
  assert.equal(buffed.players[0].stamina,plain.players[0].stamina);
  assert.ok(buffed.players[0].stamina<100);
  press(buffed,{});
  run(buffed,80);
  assert.equal(activeStatus(buffed.players[0].statuses,'lightStep', buffed.worldTick),undefined);
});

test('Lv2 movement breaks an existing sprint snare without cleansing other statuses', () => {
  const m=fixture('girl'); upgrade(m);
  const [p]=m.players;
  p.sprintSnareUntil=m.worldTick+55;
  p.slowT=45; p.slowMul=.41;
  cast(m);
  const times=run(m,10);
  assert.equal(event(times,'support').kind,'light-step');
  assert.equal(p.sprintSnareUntil,0);
  assert.ok(p.slowT>0 && p.slowMul===.41);
});

test('equipped bot knows its emergency support and does not rely on seeing an enemy', () => {
  const m=fixture('office');
  const [p]=m.players;
  place(m,1,100,100,0);
  p.stunT=12;
  assert.equal(new BotBrain('p').update(m).s2,true);
  p.ultimateControlUntil=m.worldTick+10;
  assert.equal(new BotBrain('p').update(m).s2,false);
});


async function loopbackServer(t) {
  const listener = createServer();
  await new Promise((yes, no) => {
    listener.once('error', no);
    listener.listen(0, '127.0.0.1', yes);
  });
  const { port } = listener.address();
  await new Promise(yes => listener.close(yes));
  const child = spawn(process.execPath, ['dist-server/server/index.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    stdio: ['ignore','ignore','pipe'], windowsHide: true,
  });
  t.after(() => child.kill());
  let log = '';
  child.stderr.on('data', b => { log = (log+b).slice(-2000); });
  for (let i=0;i<120;i++) {
    try {
      const r=await fetch('http://127.0.0.1:'+port+'/health', { signal:AbortSignal.timeout(300) });
      if(r.ok)return 'ws://127.0.0.1:'+port+'/ws';
    } catch {}
    if(child.exitCode!==null)break;
    await sleep(25);
  }
  throw Error('local support WS server failed: '+log);
}

async function wsConnect(t, url, name, token = null) {
  const socket=new WebSocket(url), messages=[];
  socket.on('message', msg=>messages.push(JSON.parse(String(msg))));
  t.after(()=>socket.terminate());
  await once(socket,'open');
  const send = m=>socket.send(JSON.stringify(m));
  const wait = async (pred, label, from=0) => {
    for (const due=performance.now()+6500; performance.now()<due;) {
      for (;from<messages.length;from++) if (pred(messages[from])) return messages[from];
      await sleep(12);
    }
    throw Error(label+' '+JSON.stringify(messages.slice(-2)).slice(-1000));
  };
  send({t:'hello',name,token});
  const welcome=await wait(m=>m.t==='welcome','welcome');
  return {socket,send,wait,messages,id:welcome.id,token:welcome.token};
}

test('two actual room clients equip support and see one authoritative self buff, even across reconnect', { timeout:16000 }, async t => {
  const url=await loopbackServer(t);
  const a=await wsConnect(t,url,'Host');
  const b=await wsConnect(t,url,'Guest');
  a.send({t:'create',maxPlayers:2,charId:'duo',stageId:'harbor'});
  const first=(await a.wait(m=>m.t==='room','new room')).room;
  b.send({t:'join',code:first.code,charId:'office'});
  await a.wait(m=>m.t==='room'&&m.room.players.length===2,'two players');
  const loadout = ['support','base','base'];
  const guestLoadout = ['base','support','alt'];
  a.send({t:'setLoadout',loadout:['support','support','support']});
  b.send({t:'setLoadout',loadout:guestLoadout});
  const picked = m => m.t==='room' && m.room.players.some(p=>p.id===a.id&&p.loadout?.join()===loadout.join())
    && m.room.players.some(p=>p.id===b.id&&p.loadout?.join()===guestLoadout.join());
  await Promise.all([a.wait(picked,'seen by host'),b.wait(picked,'seen by guest')]);
  a.send({t:'start'});
  const started = await a.wait(m=>m.t==='matchStart','round starts');
  assert.deepEqual(started.start.players.find(p=>p.id===a.id).loadout,loadout);
  const fighting = m=>m.t==='snap'&&m.snap.phase==='fight';
  await Promise.all([a.wait(fighting,'host fights'),b.wait(fighting,'guest fights')]);
  a.send({t:'input',frame:{...makeInput(1,{s1:true,aimX:17,aimZ:-11}),support:'light-step'}});
  const isShield=m=>m.t==='snap'&&m.snap.events.some(e=>e.t==='support'&&e.src===a.id&&e.kind==='relay-shield');
  const [x,y]=await Promise.all([a.wait(isShield,'host sees shield'),b.wait(isShield,'guest sees shield')]);
  assert.equal(x.snap.tick,y.snap.tick);
  assert.deepEqual(x.snap.events.find(e=>e.t==='support'),y.snap.events.find(e=>e.t==='support'));
  assert.ok(x.snap.players.find(p=>p.id===a.id).statuses.some(s=>s.id==='relayShield'&&s.strength===18));
  assert.ok(!y.snap.players.find(p=>p.id===b.id).statuses?.some(s=>s.id==='relayShield'||s.id==='lightStep'));
  const closed=once(a.socket,'close');a.socket.close();await closed;
  const newA=await wsConnect(t,url,'Host',a.token);
  assert.equal(newA.id,a.id);
  const resumed=await newA.wait(m=>m.t==='matchStart','reconnect start');
  assert.deepEqual(resumed.start.players.find(p=>p.id===newA.id).loadout,loadout);
  const state=(await newA.wait(fighting,'reconnect state')).snap.players.find(p=>p.id===newA.id);
  assert.ok(state.cd1>6&&state.cd1<=8.5);
  const before=newA.messages.length;
  newA.send({t:'input',frame:makeInput(2,{s1:true})});
  await sleep(120);
  assert.ok(!newA.messages.slice(before).some(isShield));
});
