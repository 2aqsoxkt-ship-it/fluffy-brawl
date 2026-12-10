import assert from 'node:assert/strict';
import test from 'node:test';
import { predictLocalFloor } from '../src/net/local-move-prediction.ts';

const tick = 1 / 30;
const normalSpeed = 4.45;
const xx = x => ({ x, z: 0 });
const round = n => +n.toFixed(4);

// Replay a set of intent changes at every phase of the local 30 Hz simulation.
// The digital walk is authoritative and identical on both presentation paths.
function run(step, displayHz, stopAtPhase) {
  let anchor = 0, view = 0, latestTick = 0, trend = 0, stoppedAt = 0, previous = 0;
  const dt = 1 / displayHz;
  const rows = [];
  for (let n = 1; n <= Math.round(displayHz * 1.9); n++) {
    const t = n * dt, phase = t < .10 + stopAtPhase ? 'ready'
      : t < .58 + stopAtPhase ? 'positive' : t < 1.19 + stopAtPhase ? 'reverse' : 'stop';
    trend = phase === 'positive' ? 1 : phase === 'reverse' ? -1 : 0;
    const newTick = Math.floor(t / tick + 1e-8);
    anchor += (newTick - latestTick) * tick * normalSpeed * trend;
    latestTick = newTick;
    view = step(view, anchor, trend * normalSpeed, dt, Math.min(tick, Math.max(0, t - latestTick * tick)));
    if (phase === 'stop' && !stoppedAt) stoppedAt = t;
    rows.push({ n, phase, anchor, view, elapsed: phase === 'stop' ? t - stoppedAt : 0,
      frameTravel: view - previous, speed: trend, t });
    previous = view;
  }
  return rows;
}
function old(view, anchor, v, dt) {
  const next = view + v * dt;
  const error = anchor - next;
  const weight = Math.abs(error) > 2.4 ? 1 : v && Math.abs(error) < .45 ? dt * 1.5 : dt * 7;
  return next + error * Math.min(1, weight);
}
const revised = (view, anchor, v, dt, age) => predictLocalFloor(xx(view), xx(anchor), xx(v), dt, age - tick / 2).x;
const phaseOffsets = [0, 1, 5, 11, 17, 23, 31].map(ms => ms / 1000);

test('the local position stops following a stale sample across tick and display phases', () => {
  const evidence = [];
  for (const hz of [30, 55, 60, 120, 165]) {
    for (const offset of phaseOffsets) {
      const baseline = run(old, hz, offset);
      const candidate = run(revised, hz, offset);
      assert.deepEqual(candidate.map(row => row.anchor), baseline.map(row => row.anchor));
      const settle = rows => rows.findIndex(r => r.phase === 'stop' && Math.abs(r.anchor - r.view) < .008)
        - rows.findIndex(r => r.phase === 'stop');
      const before = settle(baseline), after = settle(candidate);
      assert.ok(after <= Math.ceil(.100 * hz), JSON.stringify({ hz, offset, before, after }));
      assert.ok(candidate.find(x => x.phase === 'positive').frameTravel > .004);
      assert.ok(candidate.find(x => x.phase === 'reverse').frameTravel < -.004);
      const span = rows => {
        const stopped = rows.filter(x => x.phase === 'stop');
        return Math.max(...stopped.map(x => Math.abs(x.view - stopped[0].view)));
      };
      evidence.push({ hz, offset, before, after, priorSlide: span(baseline), slide: span(candidate) });
    }
  }
  const late = evidence.filter(({ before, after }) => before > after);
  assert.ok(late.length >= 22, JSON.stringify(evidence));
  const peak = k => Math.max(...evidence.map(row => row[k]));
  assert.ok(peak('slide') < peak('priorSlide') * .76, JSON.stringify(evidence));
});

test('at steady speed the simulation tick boundary produces no backwards or sawtooth correction', () => {
  const anchor = xx(2.1), dt = 1 / 165, age = .019, velocity = xx(normalSpeed);
  const idealPrevious = xx(anchor.x + velocity.x * (age - dt));
  const out = predictLocalFloor(idealPrevious, anchor, velocity, dt, age);
  assert.ok(Math.abs(out.x - (anchor.x + velocity.x * age)) < 1e-12);
  assert.ok(Math.abs((out.x - idealPrevious.x) / dt - normalSpeed) < 1e-12);
  const opposed = predictLocalFloor(xx(0), xx(0.14), xx(-normalSpeed), dt, age);
  assert.ok(opposed.x < -.008, String(round(opposed.x)));
  assert.equal(opposed.z, 0);
});

test('a small correction eases before settling at the exact stop', () => {
  const original = xx(1), desired = xx(1.065);
  const p = predictLocalFloor(original, desired, xx(0), 1 / 55, .033);
  assert.ok(p.x > original.x && p.x < desired.x);
  const q = predictLocalFloor(xx(1.062), desired, xx(0), 1 / 165, .033);
  assert.deepEqual(q, desired);
});
