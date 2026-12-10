import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, setPlayerInput, stepMatch, ULTIMATE_CINEMATIC_FRAMES } from '../dist-server/src/shared/sim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';

function fixture(charId = 'girl', others = ['duo'], stage = 'harbor') {
  const m = createMatch([{ id: 'p', name: 'P', charId }, ...others.map((c, i) =>
    ({ id: 'f' + i, name: 'Opponent', charId: c }))], 15, stage, { healthMultiplier: 2, lives: 5, durationSec: 90 });
  m.phase = 'fight';
  for (const p of m.players) p.invuln = 0; // Fixture enters after normal spawn protection.
  return m;
}

function position(m, i, x, z, face = 0) {
  const p = m.players[i];
  p.pos = { x, y: groundHeight(m.stage, x, z), z };
  p.face = face;
  p.velX = p.velZ = p.vy = 0;
}

function press(m, id, seq, keys) {
  setPlayerInput(m, id, { ...makeInput(seq), ...keys });
}

function run(m, frames) {
  return Array.from({ length: frames }, () => stepMatch(m));
}

const events = frames => frames.flatMap(s => s.events);
const outcomes = (frames, src = 'p') => events(frames).filter(e => e.t === 'outcome' && e.src === src);

test('ultimate freezes exactly fifteen world frames, preserves timers and an in-flight projectile, and buffers defense', () => {
  const m = fixture('duo', ['office', 'girl']);
  position(m, 0, 0, 0, Math.PI / 2);
  position(m, 1, 6, 0, -Math.PI / 2);
  position(m, 2, 3, -6, 0);
  press(m, 'p', 1, { s2: true, aimX: 7, aimZ: 0 });
  while (!m.projs.length && m.worldTick < 20) stepMatch(m);
  assert.equal(m.projs.length, 1);
  const p = m.players[0], ult = m.players[1], other = m.players[2];
  p.braceUntil = m.worldTick + 4;
  other.counterT = 5;
  ult.energy = 100;
  const before = { tick: m.tick, worldTick: m.worldTick, time: m.timeLeftTicks, flight: m.projs[0].t,
    chip: m.upgradeChipDelay, cd: p.cd[1], mana: ult.mana, stamina: ult.stamina, act: p.actT,
    otherMana: p.mana, otherManaDelay: p.manaDelay, pos: m.players.map(x => ({ ...x.pos })) };
  press(m, 'f0', 1, { ult: true });
  // This command was already queued before the cinematic and must survive its full duration.
  press(m, 'p', 2, { dodge: true, actionMx: 0, actionMz: 1 });
  const frozen = [stepMatch(m)];
  assert.equal(frozen[0].events.filter(e => e.t === 'ult').length, 1);
  assert.equal(frozen[0].players[1].actT, 0);
  assert.equal(ult.energy, 0);
  assert.equal(ult.mana, before.mana - ult.kit.ult.manaCost);
  assert.equal(ult.stamina, before.stamina);
  while (frozen.length < ULTIMATE_CINEMATIC_FRAMES) {
    if (frozen.length === 4) press(m, 'f1', 1, { guard: true });
    frozen.push(stepMatch(m));
    assert.equal(m.worldTick, before.worldTick);
    assert.equal(m.timeLeftTicks, before.time);
    assert.equal(m.upgradeChipDelay, before.chip);
    assert.equal(m.projs[0].t, before.flight);
    assert.equal(p.cd[1], before.cd);
    assert.equal(p.actT, before.act);
    assert.equal(other.counterT, 5);
    assert.equal(p.mana, before.otherMana);
    assert.equal(p.manaDelay, before.otherManaDelay);
    assert.equal(ult.mana, before.mana - ult.kit.ult.manaCost);
    assert.deepEqual(m.players.map(x => x.pos), before.pos);
  }
  assert.deepEqual(frozen.map(s => s.cinematic.framesLeft), Array.from({ length: 15 }, (_, i) => 15 - i));
  assert.deepEqual(frozen.map(s => s.tick), Array.from({ length: 15 }, (_, i) => before.tick + i + 1));
  // Same payload a reconnecting client receives as the room's last authoritative snapshot.
  const wire = JSON.parse(JSON.stringify(frozen[7]));
  assert.deepEqual(wire.cinematic, { ownerId: 'f0', charId: 'office', skill: 'office_ult', framesLeft: 8, totalFrames: 15 });
  assert.equal(wire.events.some(e => e.t === 'ult'), false, 'mid-cut-in snapshots do not rely on the original ult event');
  assert.equal(frozen[0].cinematic.framesLeft, 15, 'older snapshots are not mutated by later state');
  const resume = stepMatch(m);
  assert.equal(resume.cinematic, undefined);
  assert.equal(m.worldTick, before.worldTick + 1);
  assert.equal(m.timeLeftTicks, before.time - 1);
  assert.equal(resume.players[0].action, 'dodge');
  assert.equal(resume.players[0].actionSeq, 2);
  assert.equal(resume.players[2].action, 'guard');
  assert.equal(resume.players[2].counter, 4 / 30);
  assert.equal(resume.players[0].braced, true);
});

test('insufficient resource and simultaneous queued ultimates do not spend or stack cut-ins', () => {
  const m = fixture('duo', ['office']);
  position(m, 0, 0, 0, Math.PI / 2);
  position(m, 1, 7, 0, -Math.PI / 2);
  m.players[0].energy = 99;
  const { mana, stamina } = m.players[0];
  press(m, 'p', 1, { ult: true });
  assert.equal(stepMatch(m).cinematic, undefined);
  assert.equal(m.players[0].stamina, stamina);
  assert.equal(m.players[0].mana, mana);
  m.players[0].energy = 100;
  m.players[1].energy = 100;
  press(m, 'p', 2, { ult: true });
  press(m, 'f0', 1, { ult: true });
  const frames = run(m, 140);
  assert.equal(frames.filter(s => s.cinematic).length, 15);
  const e = events(frames).filter(x => x.t === 'ult');
  assert.equal(e.length, 1);
  const didNotCast = m.players.find(p => p.id !== e[0].src);
  assert.equal(didNotCast.energy, 100);
  assert.equal(didNotCast.stamina, 100);
  assert.equal(didNotCast.mana, 100);
});

test('ultimate has a real post-stop defense window: precise dodge avoids the first impact', () => {
  const m = fixture('office', ['girl']);
  position(m, 0, 0, 0, Math.PI / 2);
  position(m, 1, 1.5, 0, -Math.PI / 2);
  m.players[0].energy = 100;
  const hp = m.players[1].hp;
  press(m, 'p', 1, { ult: true });
  run(m, 15);
  let frame;
  do { frame = stepMatch(m); } while (m.players[0].act?.phase !== 'active' || m.players[0].act.t < 5);
  assert.equal(frame.cinematic, undefined);
  assert.equal(frame.players[0].actionTiming.firstHit, 6);
  press(m, 'f0', 1, { dodge: true, actionMx: 1, actionMz: 0 });
  frame = stepMatch(m);
  assert.ok(frame.events.some(e => e.t === 'perfect' && e.src === 'f0'));
  assert.equal(frame.events.some(e => e.t === 'outcome' && e.src === 'p'), false);
  assert.equal(m.players[1].hp, hp);
});

test('each basic cast reports a single accurate hit, block, whiff or pre-release interruption', () => {
  for (const expectation of ['hit', 'blocked', 'whiff', 'interrupted', 'evaded']) {
    const m = fixture();
    position(m, 0, 0, 0, Math.PI / 2);
    position(m, 1, expectation === 'whiff' ? 6 : 1.39, 0, -Math.PI / 2);
    if (expectation === 'blocked') press(m, 'f0', 1, { guard: true });
    if (expectation === 'evaded') m.players[1].invuln = 45;
    press(m, 'p', 1, { attack: true, actionMx: 1, actionMz: 0 });
    const start = stepMatch(m);
    const castId = start.players[0].actionCastId;
    assert.ok(castId > 0);
    if (expectation === 'interrupted') press(m, 'p', 2, { dodge: true, actionMx: -1, actionMz: 0 });
    const frames = [start, ...run(m, 50)];
    const resolved = outcomes(frames);
    assert.equal(resolved.length, 1, expectation);
    assert.equal(resolved[0].castId, castId, expectation);
    assert.equal(resolved[0].result, expectation === 'evaded' ? 'whiff' : expectation);
    assert.equal(events(frames).some(e => e.t === 'hit' && e.castId === castId), expectation === 'hit');
  }
});

test('a lob waits through windup, flight and actual impact before confirming hit or miss', () => {
  for (const shouldHit of [true, false]) {
    const m = fixture('office');
    position(m, 0, 0, 0, Math.PI / 2);
    position(m, 1, shouldHit ? 7.2 : -7, 0, -Math.PI / 2);
    press(m, 'p', 1, { s3: true, aimX: 7.2, aimZ: 0 });
    const frames = run(m, 59);
    const cast = events(frames).find(e => e.t === 'cast' && e.src === 'p');
    const match = outcomes(frames);
    assert.equal(match.length, 1);
    assert.equal(match[0].castId, cast.castId);
    assert.equal(match[0].result, shouldHit ? 'hit' : 'whiff');
    const resolved = frames.find(s => s.events.includes(match[0]));
    assert.ok(frames.some(s => s.tick < resolved.tick && s.projs.length > 0));
    assert.ok(resolved.events.some(e => e.t === 'boom'));
    assert.ok(Number.isFinite(match[0].x) && Number.isFinite(match[0].z));
  }
});

function earnCounter(m, lead = 0) {
  position(m, 0, 0, 0, Math.PI / 2);
  position(m, 1, 1.5, 0, -Math.PI / 2);
  if (lead) {
    press(m, 'p', 1, { swap: true });
    assert.ok(stepMatch(m).events.some(e => e.t === 'swap' && e.lead === 1));
  }
  press(m, 'f0', 1, { attack: true, actionMx: -1, actionMz: 0 });
  for (let i = 0; i < 15 && (m.players[1].act?.phase !== 'active'); i++) stepMatch(m);
  assert.equal(m.players[1].act?.phase, 'active');
  press(m, 'p', 2, { dodge: true, actionMx: 0, actionMz: -1 });
  assert.ok(stepMatch(m).events.some(e => e.t === 'perfect' && e.src === 'p'), 'first dodge must be a genuine perfect dodge');
  for (let i = 0; i < 12 && m.players[0].action === 'dodge'; i++) stepMatch(m);
  assert.ok(m.players[0].counterT > 0);
  assert.equal(m.players[0].action, 'idle');
  position(m, 0, 0, 0, Math.PI / 2);
  position(m, 1, 1.42, 0, -Math.PI / 2);
  m.players[1].act = null;
  m.players[1].action = 'idle';
}

test('a charged strike retains real perfect-dodge retaliation: lift, redirection, guardbreak and sidestep', () => {
  const cases = [
    ['duo', 0, 'duo-switch'], ['duo', 1, 'duo-sling'], ['office', 0, 'office-reverse'], ['girl', 0, 'girl-step'],
  ];
  for (const [charId, lead, variant] of cases) {
    const m = fixture(charId);
    earnCounter(m, lead);
    if (charId === 'office') press(m, 'f0', 2, { guard: true });
    press(m, 'p', 3, { charge: true, actionMx: 1, actionMz: 0 });
    const frames = run(m, 18);
    const actual = events(frames).find(e => e.t === 'counter' && e.src === 'p');
    const hit = events(frames).find(e => e.t === 'hit' && e.src === 'p');
    assert.equal(actual?.variant, variant, charId);
    assert.equal(actual?.castId, hit?.castId);
    assert.equal(actual?.basic, undefined);
    assert.equal(hit?.skill, 'charge');
    assert.equal(m.players[0].counterT, 0);
    assert.equal(events(frames).filter(e => e.t === 'counter' && e.src === 'p').length, 1);
    if (variant === 'duo-switch') {
      assert.equal(m.players[0].lead, 1);
      assert.ok(frames.some(s => s.players[1].y > .35), 'the assisting role creates a real launch');
      assert.ok(Math.abs(hit.kbz) < .2);
    } else if (variant === 'duo-sling') {
      assert.equal(m.players[0].lead, 0);
      assert.ok(Math.abs(hit.kbz) > Math.abs(hit.kbx), 'the sling redirects target momentum laterally');
    } else if (variant === 'office-reverse') {
      assert.ok(events(frames).some(e => e.t === 'guardbreak' && e.castId === actual.castId));
      assert.ok(m.players[1].slowT > 0 && m.players[1].slowMul >= .30);
    } else {
      assert.ok(Math.abs(m.players[0].pos.z) > .65, 'Qinglan actually sidesteps, not a cosmetic label');
    }
  }
});

test('a projectile committed before a perfect-dodge window cannot spend it when it lands', () => {
  const m = fixture('duo');
  position(m, 0, 0, 0, Math.PI / 2);
  position(m, 1, 6.5, 0, -Math.PI / 2);
  press(m, 'p', 1, { s2: true, aimX: 7.1, aimZ: 0 });
  while (!m.projs.length && m.worldTick < 25) stepMatch(m);
  assert.equal(m.projs.length, 1);
  m.players[0].counterT = 100;
  m.players[0].counterSerial += 1;
  const f = run(m, 35);
  assert.ok(events(f).some(e => e.t === 'hit' && e.src === 'p'));
  assert.equal(events(f).some(e => e.t === 'counter' && e.src === 'p'), false);
  assert.ok(m.players[0].counterT > 0);
});
