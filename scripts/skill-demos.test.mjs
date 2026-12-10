import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

registerHooks({ resolve(name, context, next) {
  return next(name.startsWith('.') && name.endsWith('.js') &&
    (context.parentURL?.includes('/src/') || name.startsWith('../src/')) ? name.slice(0, -3) + '.ts' : name, context);
} });
const { demoCases, planDemo, clipId } = await import('./skill-demo-cases.ts');
const demos = new Map(demoCases.map(c => [clipId(c), planDemo(c)]));
const events = shot => shot.frames.flatMap(f => f.events);
const folder = new URL('../public/assets/skill-demos/', import.meta.url);

test('all 21 instructional replays cast their real skill and separately verify the shown defense', () => {
  const damage = [...demos.values()].filter(d => !d.support);
  assert.equal(damage.length, 21);
  assert.equal(new Set(damage.map(d => d.mechanicId)).size, 21);
  for (const d of damage) {
    const castsOfPlayer = shot => events(shot).filter(e => e.src === 'p' && (e.t === 'cast' || e.t === 'ult'));
    assert.ok(castsOfPlayer(d.hit).length, d.id);
    assert.ok(castsOfPlayer(d.defense).length, d.id);
    const skill = castsOfPlayer(d.hit)[0].skill;
    assert.equal(skill, castsOfPlayer(d.defense)[0].skill, d.id);
    assert.ok(events(d.hit).some(e => e.src === 'p' && (
      e.t === 'hit' || e.t === 'guardbreak' || e.t === 'mechanic' && e.cue === 'trigger')), d.id);
    assert.ok(!events(d.defense).some(e => e.src === 'p' && e.t === 'hit' && e.skill === skill), d.id);
    if (d.defense.court === 'roll') assert.ok(events(d.defense).some(e => e.t === 'dodge' && e.src === 'f'), d.id);
    if (d.defense.court === 'block') assert.ok(events(d.defense).some(e => e.t === 'block' && e.src === 'p'), d.id);
  }
});

test('new status and variant examples show their recorded outcome, not a generic hit', () => {
  for (const [id, status] of [
    ['duo-1-alt', 'recovering'], ['duo-2-base', 'tracked'], ['duo-2-alt', 'silenced'],
    ['office-1-alt', 'disarmed'], ['office-2-base', 'poisoned'], ['office-3-alt', 'frozen'],
  ]) {
    assert.ok(demos.get(id).hit.frames.some(s => s.players.some(p => p.statuses?.some(t => t.id === status))), id);
  }
  assert.ok(events(demos.get('duo-2-alt').hit).some(e => e.t === 'hit' && e.skill === 'duo_s2' && e.dst === 'second'));
  assert.ok(demos.get('girl-3-base').hit.frames.some(s => s.players[0].skill === 'combo1' && s.players[0].y > .2));
  assert.ok(events(demos.get('girl-3-alt').hit).some(e => e.t === 'mechanic' && e.mechanic === 'air-brake' && e.cue === 'trigger'));
});

test('three support videos record the real buff and never deal damage', () => {
  const supporters = [...demos.values()].filter(d => d.support);
  assert.equal(supporters.length, 3);
  for (const d of supporters) {
    for (const shot of [d.hit, d.defense]) {
      assert.ok(events(shot).some(e => e.src === 'p' && e.t === 'support' && e.kind === d.mechanicId), d.id);
      assert.ok(!events(shot).some(e => e.src === 'p' && e.t === 'hit'), d.id);
    }
  }
});
test('all 24 mobile MP4 assets are verified, lightweight, and stored at their lazy URLs', () => {
  const filenames = readdirSync(folder).filter(f => f.endsWith('.mp4')).sort();
  const ids = [...demos.keys()].sort();
  assert.deepEqual(filenames, ids.map(id => id + '.mp4'));
  const proof = JSON.parse(readFileSync(new URL('recording-verification.json', folder), 'utf8'));
  assert.deepEqual(Object.keys(proof).sort(), ids);
  let total = 0;
  for (const id of ids) {
    const data = readFileSync(new URL(id + '.mp4', folder));
    assert.equal(data.subarray(4, 8).toString(), 'ftyp', id);
    assert.ok(data.indexOf('moov') < data.indexOf('mdat') && data.indexOf('moov') >= 0, 'faststart header: ' + id);
    assert.equal(data.length, proof[id].bytes, id);
    assert.equal(proof[id].title, demos.get(id).label, id);
    assert.ok(proof[id].duration > 4 && proof[id].duration < 12, id);
    assert.ok(data.length < 600_000, id);
    total += data.length;
  }
  assert.ok(total < 9_100_000, 'keep the complete set under 9.1 MB');
});
