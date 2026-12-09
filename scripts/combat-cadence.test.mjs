import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getChar } from '../dist-server/src/shared/characters.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';

const cadence = { duo: [12, 14, 17, 22], office: [14, 17, 20, 25], girl: [10, 13, 15, 20] };
const charge = { duo: 26, office: 29, girl: 23 };

function fixture(charId = 'girl', near = false) {
  const m = createMatch([{ id: 'p', charId, name: 'player' }, { id: 'foe', charId: 'office', name: 'test' }], 42);
  m.phase = 'fight';
  m.players[0].pos.x = near ? 0 : -5;
  m.players[1].pos.x = near ? 1.43 : 6;
  for (const p of m.players) {
    p.invuln = 0;
    p.pos.y = groundHeight(m.stage, p.pos.x, p.pos.z);
    p.pos.z = 0;
    p.face = Math.PI / 2;
  }
  return m;
}

function input(m, seq, keys = {}, id = 'p') {
  setPlayerInput(m, id, { ...makeInput(seq), actionMx: 1, actionMz: 0, ...keys });
}

function track(m, inputs, frames) {
  const starts = [];
  let last;
  for (let i = 0; i < frames; i++) {
    inputs?.(i);
    const snap = stepMatch(m);
    const p = snap.players[0];
    if (p.action === 'attack' && p.actionCastId !== last) {
      last = p.actionCastId;
      starts.push({ p, snap, time: m.worldTick });
    }
  }
  return starts;
}

test('30 Hz repeat packets can only start each role’s four whiffed basics at distinct authored intervals', () => {
  for (const id of ['duo', 'office', 'girl']) {
    const m = fixture(id);
    const starts = track(m, i => input(m, i + 1, { attack: true }), 155);
    assert.ok(starts.length >= 7, id);
    assert.deepEqual(starts.slice(0, 5).map(x => x.p.skill), ['combo1', 'combo2', 'combo3', 'combo4', 'combo1']);
    assert.deepEqual(starts.slice(1, 5).map((x, i) => x.time - starts[i].time), cadence[id], id);
    assert.deepEqual(starts.slice(0, 4).map(x => Math.round(x.p.attackCooldown * 30)), cadence[id]);
    assert.deepEqual(starts.slice(0, 4).map(x => Math.round(x.p.attackCooldownTotal * 30)), cadence[id]);
    assert.deepEqual(getChar(id).combo.map(s => s.cadenceTicks), cadence[id]);
    assert.equal(m.players[0].dmgDealt, 0);
    assert.equal(starts[0].time, 1, 'no delayed windup for the first tap');
  }
});

test('charge and standard attack share recovery: alternating commands cannot double-fire', () => {
  for (const id of ['duo', 'office', 'girl']) {
    const m = fixture(id);
    const starts = track(m, i => input(m, i + 1, i === 0 || i >= 36 && i % 2 === 0 ? { charge: true } : { attack: true }), 125);
    assert.equal(starts[0].p.skill, 'charge');
    assert.equal(starts[1].p.skill, 'combo1');
    assert.equal(starts[1].time - starts[0].time, charge[id]);
    for (let i = 1; i < starts.length; i++) {
      const prev = starts[i - 1];
      const min = prev.p.skill === 'charge' ? charge[id] : cadence[id][Number(prev.p.skill.slice(-1)) - 1];
      assert.ok(starts[i].time - prev.time >= min);
    }
  }
});

test('a held attack packet is a single command; an old early tap expires but a recent tap is buffered', () => {
  const m = fixture('office');
  const starts = track(m, i => {
    if (i === 0) input(m, 1, { charge: true });
    if (i === 1) input(m, 2, { attack: true });
    // Right before recharge, a discrete attack should wait and start once.
    if (i === 25) input(m, 3, { attack: true });
  }, 85);
  assert.deepEqual(starts.map(x => [x.time, x.p.actionSeq]), [[1, 1], [30, 3]]);
  // Continuous movement packets don't turn a previous click into auto-repeat.
  const held = fixture('girl');
  assert.equal(track(held, i => input(held, i + 1, { mx: .25, attack: i === 0 }), 80).length, 1);
});

test('dodge cancels the pose and restores mobility, but not the basic cooldown', () => {
  const m = fixture('office');
  let dodgeUsed = false;
  const starts = track(m, i => {
    if (i === 1) input(m, i + 1, { dodge: true, actionMx: 0, actionMz: 1 });
    else input(m, i + 1, { attack: true, mx: .30 });
    if (m.players[0].action === 'dodge') dodgeUsed = true;
  }, 24);
  assert.ok(dodgeUsed, 'dodge still actually fires during the previous attack');
  assert.equal(starts[1].time - starts[0].time, cadence.office[0]);
  assert.ok(m.players[0].pos.x > -4.75, 'fighter continues moving while the attack gate is closed');
});

test('confirmed normals still cancel into skills before the next normal is allowed', () => {
  const m = fixture('duo', true);
  input(m, 1, { attack: true });
  const first = stepMatch(m);
  let tick = 2, snap = first;
  do { snap = stepMatch(m); tick++; } while (!snap.events.some(e => e.t === 'hit') && tick < 10);
  assert.ok(snap.events.some(e => e.t === 'hit'));
  input(m, 2, { s1: true });
  snap = stepMatch(m);
  assert.equal(snap.players[0].action, 'skill1');
  assert.ok(snap.players[0].attackCooldown > 0);
  assert.ok(snap.events.some(e => e.t === 'link'));
});

test('the 15-tick ultimate cut-in does not pay other players’ remaining attack cooldown', () => {
  const m = fixture('girl');
  input(m, 1, { attack: true });
  stepMatch(m);
  for (let i = 0; i < 3; i++) stepMatch(m);
  m.players[1].energy = 100;
  input(m, 1, { ult: true }, 'foe');
  const stopped = stepMatch(m);
  assert.ok(stopped.cinematic);
  assert.equal(Math.round(stopped.players[0].attackCooldown * 30), 7);
  const world = m.worldTick;
  let held = stopped;
  for (let i = 1; i < 15; i++) {
    if (i === 8) input(m, 2, { attack: true });
    held = stepMatch(m);
    assert.equal(held.players[0].attackCooldown, stopped.players[0].attackCooldown);
    assert.equal(m.worldTick, world);
  }
  let next;
  for (let i = 0; i < 9 && next === undefined; i++) {
    const post = stepMatch(m);
    if (post.players[0].actionSeq === 2) next = post;
  }
  assert.ok(next, 'recent input sent during the cut-in is still valid after release');
  assert.equal(next.cinematic, undefined);
  assert.equal(m.worldTick - world, 7);
});
