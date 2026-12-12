import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StrikeRead } from '../src/game/combat-presentation.ts';

const lead = { id: 'local', action: 'skill1', skill: 'duo_s1', castId: 4, frame: 0, releaseAt: 5 };
test('the first cast id can confirm a sequence without replaying its release', () => {
  const beats = new StrikeRead();
  assert.equal(beats.sample({ ...lead, seq: 13, castId: undefined, frame: 5 }), 'release');
  assert.equal(beats.sample({ ...lead, seq: 13, castId: 8, frame: 6 }), null);
  assert.equal(beats.sample({ ...lead, seq: 13, castId: 9, frame: 0 }), 'windup');
});
test('an authoritative attack cue plays its own preparation and contact exactly once', () => {
  const beats = new StrikeRead();
  assert.equal(beats.sample(lead), 'windup');
  assert.equal(beats.sample(lead), null);
  assert.equal(beats.sample({ ...lead, frame: 4 }), null);
  assert.equal(beats.sample({ ...lead, frame: 5 }), 'release');
  assert.equal(beats.sample({ ...lead, frame: 6 }), null);
  assert.equal(beats.sample({ ...lead, frame: 2 }), null, 'late previous visual frame cannot retrigger cue');
  assert.equal(beats.sample({ ...lead, castId: 5 }), 'windup');
});
test('joining late during a strike does not stack old preparation audio with its current release', () => {
  const beats = new StrikeRead();
  assert.equal(beats.sample({ ...lead, frame: 15 }), 'release');
  assert.equal(beats.sample({ ...lead, frame: 16 }), null);
  assert.equal(beats.sample({ ...lead, castId: undefined, seq: undefined, action: 'idle', skill: '' }), null);
  assert.equal(beats.sample({ ...lead, castId: undefined, seq: undefined }), 'windup');
  assert.equal(beats.sample({ ...lead, castId: undefined, seq: undefined, frame: 8 }), 'release');
  assert.equal(beats.sample({ ...lead, castId: undefined, seq: undefined, frame: 0 }), 'windup');
  beats.clear();
  assert.equal(beats.sample(lead), 'windup');
});
