import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { getChar } from '../dist-server/src/shared/characters.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';
import { activeStatus, applyStatusEffect } from '../dist-server/src/shared/status-effects.js';

function place(m, p, x, z, air = 0) {
  p.pos = { x, y: groundHeight(m.stage, x, z) + air, z };
  p.velX = p.velZ = p.vy = p.invuln = 0;
}
function fixture(attacker = 'duo', defender = 'office', arena = false) {
  const m = createMatch([{ id: 'a', name: 'A', charId: attacker }, { id: 'b', name: 'B', charId: defender }],
    21, 'harbor', { healthMultiplier: 2, lives: 3, durationSec: 90 }, arena);
  m.phase = 'fight';
  place(m, m.players[0], 0, 0);
  place(m, m.players[1], 1.86, 0);
  m.players[0].face = Math.PI / 2;
  m.players[1].face = .97;
  return m;
}
function press(m, id, keys) {
  const p = m.players.find(p => p.id === id);
  setPlayerInput(m, id, makeInput((p.input.latest?.seq ?? 0) + 1, id === 'a'
    ? { actionMx: 1, actionMz: 0, ...keys }
    : { actionMx: -1, actionMz: 0, ...keys }));
}
function finish(m, predicate, frames = 44, each = () => {}) {
  const events = [];
  for (let i = 0; i < frames; i++) {
    each(i);
    const s = stepMatch(m);
    events.push(...s.events);
    const found = s.events.find(predicate);
    if (found) return { s, found, events };
  }
  assert.fail('No matching event in ' + JSON.stringify(events));
}
function preserveMotion(ctrl, target) {
  for (const key of ['action', 'actT', 'actDur', 'hitstun', 'stunT', 'slowT', 'slowMul', 'face', 'pos',
    'velX', 'velZ', 'vy', 'dashing', 'sprintSnareUntil', 'ultimateControlUntil', 'comboIndex', 'comboWindow', 'hitDir']) {
    assert.deepEqual(target[key], ctrl[key], key);
  }
  assert.equal(target.act?.charge.cast.id == null, ctrl.act?.charge.cast.id == null);
  assert.equal(target.act?.phase, ctrl.act?.phase);
  assert.equal(target.act?.t, ctrl.act?.t);
}
const fromA = type => e => e.t === type && e.src === 'a';

test('each fighter and each normal (including finisher) damages a standing target with no stun, recoil, turn or forced motion', () => {
  for (const hero of ['duo','office','girl']) for (let idx = 0; idx < 4; idx++) {
    const m = fixture(hero), ctrl = fixture(hero);
    const [a, b] = m.players;
    const normal = 'combo' + (idx + 1);
    a.comboIndex = idx; a.comboWindow = 50;
    press(m, 'a', { attack: true });
    const { found, events } = finish(m, fromA('hit'), 17, () => stepMatch(ctrl));
    assert.equal(found.skill, normal);
    const profile = getChar(hero).combo[idx];
    assert.equal(found.dmg, profile.dmg);
    assert.deepEqual([profile.kb, profile.hitstun, profile.launch], [0,0,0]);
    assert.equal(b.maxHp - b.hp, found.dmg);
    assert.equal(found.basic, true);
    assert.deepEqual([found.kbx, found.kbz], [0,0]);
    assert.ok(events.some(e => e.t === 'outcome' && e.result === 'hit' && e.castId === found.castId));
    preserveMotion(ctrl.players[1], b);
    assert.deepEqual(b.statuses, ctrl.players[1].statuses);
    assert.ok(a.linkT > 0, 'a clean confirmed normal still links to the attacker’s next skill');
  }
});

test('normal cannot interrupt an enemy cast or remove their queued combat intent', () => {
  const m = fixture('girl');
  const [a, b] = m.players;
  press(m, 'a', { attack: true });
  press(m, 'b', { s3: true, aimX: 0, aimZ: 0 });
  stepMatch(m);
  const original = b.act;
  assert.equal(original?.skillId, 'office_s3');
  press(m, 'b', { attack: true });
  assert.ok(b.input.ready('attack', m.worldTick));
  const {found} = finish(m, fromA('hit'), 12);
  assert.equal(found.basic, true);
  assert.equal(b.act, original);
  assert.equal(b.action, 'skill3');
  assert.equal(b.hitstun, 0);
  assert.ok(b.input.ready('attack', m.worldTick));
  assert.ok(a.linkT > 0);
});

test('normal can drain guard to zero via chip but never breaks posture, knocks back or stuns', () => {
  const m = fixture('office');
  const [a, b] = m.players;
  a.counterT = 40; a.counterSerial = 8;
  b.shield = 9;
  press(m, 'a', { attack: true });
  press(m, 'b', { guard: true });
  const {found, events} = finish(m, e => (e.t === 'block' || e.t === 'guardbreak') && e.src === 'a', 15);
  assert.equal(found.t, 'block');
  assert.equal(b.shield, 0);
  assert.equal(b.maxHp - b.hp, 2);
  assert.equal(b.velX, 0);
  assert.equal(b.velZ, 0);
  assert.equal(b.stunT, 0);
  assert.equal(b.hitstun, 0);
  assert.ok(!events.some(e => e.t === 'guardbreak' || e.t === 'counter' || e.t === 'hit'));
  assert.ok(a.counterT > 0, 'blocked normal cannot consume a confirmed-only counter');
  press(m, 'b', { s1: true });
  const next = stepMatch(m);
  assert.ok(next.events.some(e => e.t === 'cast' && e.src === 'b'));
});

test('all perfect-dodge reply variants can add damage, never control, to a confirmed normal', () => {
  for (const [hero, lead, type] of [['duo',0,'duo-switch'],['duo',1,'duo-sling'],['office',0,'office-reverse'],['girl',0,'girl-step']]) {
    const m = fixture(hero), ctrl = fixture(hero);
    const [a, b] = m.players;
    a.lead = lead; a.counterT = 45; a.counterSerial = 9;
    press(m, 'a', { attack: true });
    const {found, events} = finish(m, fromA('hit'), 14, () => stepMatch(ctrl));
    assert.ok(found.dmg > getChar(hero).combo[0].dmg, type);
    assert.ok(events.some(e => e.t === 'counter' && e.variant === type && e.basic));
    assert.equal(a.counterT, 0);
    if (hero === 'duo') assert.equal(a.lead, 1-lead);
    preserveMotion(ctrl.players[1], b);
    assert.deepEqual(b.statuses, ctrl.players[1].statuses);
  }
});

test('marked normal is extra damage; poison, freeze and skill-earned brace are not replaced', () => {
  const m = fixture('girl'), ctrl = fixture('girl');
  for (const match of [m,ctrl]) {
    const b = match.players[1];
    b.marked = { by: 'a', until: 150 };
    b.braceUntil = 35;
    for (const id of ['poisoned','frozen']) applyStatusEffect(b.statuses,id,match.worldTick,'a');
  }
  const [a, b] = m.players;
  press(m, 'a', { attack: true });
  const {found} = finish(m, fromA('hit'), 10, () => stepMatch(ctrl));
  assert.ok(found.dmg > getChar('girl').combo[0].dmg);
  assert.equal(b.marked, null);
  assert.equal(b.braceUntil, 35);
  preserveMotion(ctrl.players[1], b);
  assert.deepEqual(b.statuses, ctrl.players[1].statuses);
  assert.ok(activeStatus(b.statuses,'frozen',m.worldTick));
  assert.ok(activeStatus(b.statuses,'poisoned',m.worldTick));
  assert.equal(a.dmgDealt, found.dmg);
});

test('a normal can KO once; explicit charge, a CC skill and ultimate still use their own rules', () => {
  const m = fixture('girl');
  m.players[1].hp = 1;
  press(m, 'a', { attack: true });
  const {found, events} = finish(m, fromA('hit'));
  assert.equal(found.basic, true);
  assert.equal(m.players[1].hp, 0);
  assert.deepEqual(events.filter(e => e.t === 'ko').map(e => e.src), ['b']);
  assert.equal(m.players[1].lives, 2);
  for (const [keys, id] of [[{charge:true},'charge'],[{s3:true},'girl_s3'],[{ult:true},'girl_ult']]) {
    const probe = fixture('girl');
    const b = probe.players[1];
    probe.players[0].energy = 100;
    if (id === 'charge') press(probe, 'b', { guard: true });
    press(probe, 'a', keys);
    const {found, events} = finish(probe, fromA('hit'), 62);
    assert.equal(found.skill, id);
    assert.equal(found.basic, undefined);
    assert.ok(Math.hypot(found.kbx, found.kbz) > 0);
    if (id === 'charge') assert.ok(events.some(e => e.t === 'guardbreak' && e.dst === 'b'));
    if (id === 'girl_s3') assert.ok(b.vy > 0);
    if (id === 'girl_ult') assert.ok(b.ultimateControlUntil > probe.worldTick);
    assert.ok(b.hitstun > 0);
  }
});

test('an ordinary strike damages a live arena camp without changing its positions, attack or warning timer', () => {
  const m = fixture('duo','office',true);
  const [a,b]=m.players;
  const camp=m.world.monsters[0];
  camp.active=true;
  const after=m.worldTick + 99;
  camp.hitAt=after; camp.warnedAt=m.worldTick;
  place(m,a,camp.x-1.9,camp.z);
  place(m,b,camp.x+5,camp.z);
  const hp=camp.hp;
  const p=[camp.x,camp.y,camp.z,camp.hitAt,camp.warnedAt];
  press(m,'a',{attack:true});
  const {found}=finish(m,e=>e.t==='arena'&&e.kind==='campHit',13);
  assert.ok(camp.hp<hp);
  assert.equal(camp.hp+found.amount,hp);
  assert.deepEqual([camp.x,camp.y,camp.z,camp.hitAt,camp.warnedAt],p);
});
