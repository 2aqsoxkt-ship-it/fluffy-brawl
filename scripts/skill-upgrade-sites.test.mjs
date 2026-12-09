import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getChar } from '../dist-server/src/shared/characters.js';
import { STAGES, barrierContact, groundHeight, nearStageEdge } from '../dist-server/src/shared/stages.js';
import { SKILL_UPGRADE_SLOTS, UPGRADE_CHIP_MAX_AIR_HEIGHT, UPGRADE_CHIP_RADIUS,
  canCollectUpgradeChip, isSkillUpgradeSlot, stageUpgradeChipPositions } from '../dist-server/src/shared/upgrades.js';

const radius = Math.max(...['duo', 'office', 'girl'].map(id => getChar(id).radius));
const step = .35;
const neighbor = [-1, 0, 1].flatMap(dx => [-1, 0, 1].map(dz => [dx, dz])).filter(([dx, dz]) => dx || dz);
const key = (x, z) => x * 128 + z;
const open = (stage, x, z) => nearStageEdge(stage, x, z).clearance >= radius + .12 &&
  stage.barriers.every(b => !barrierContact(x, z, radius, b));

/** Independent navigation check: shortest walk along the deck surface, with body radius and solid rails. */
function walkDistances(stage, spawn) {
  const seen = new Map(), pending = new Map();
  const x0 = Math.round(spawn.x / step), z0 = Math.round(spawn.z / step);
  pending.set(key(x0, z0), [0, x0, z0]);
  while (pending.size) {
    let first = [Infinity, 0, 0];
    for (const next of pending.values()) if (next[0] < first[0]) first = next;
    const [d, x, z] = first;
    pending.delete(key(x, z));
    seen.set(key(x, z), d);
    const y = groundHeight(stage, x * step, z * step);
    for (const [dx, dz] of neighbor) {
      const u = x + dx, v = z + dz, k = key(u, v);
      if (seen.has(k) || !open(stage, u * step, v * step) ||
          !open(stage, (x + dx * .5) * step, (z + dz * .5) * step)) continue;
      const next = d + Math.hypot(dx * step, dz * step, groundHeight(stage, u * step, v * step) - y);
      if (!pending.has(k) || next < pending.get(k)[0]) pending.set(k, [next, u, v]);
    }
  }
  return seen;
}

test('upgrade sites are grounded, reachable, and away from every duel and trio spawn', () => {
  for (const stage of Object.values(STAGES)) for (const spawns of Object.values(stage.spawns)) {
    const positions = stageUpgradeChipPositions(stage, spawns.length);
    assert.ok(positions.length > 0);
    const nav = spawns.map(spawn => walkDistances(stage, spawn));
    for (const chip of positions) {
      const label = stage.id + '/' + spawns.length + ' ' + JSON.stringify(chip);
      assert.equal(chip.y, groundHeight(stage, chip.x, chip.z), label);
      assert.ok(open(stage, chip.x, chip.z), label);
      assert.equal(canCollectUpgradeChip(stage, chip, chip), true, label);
      assert.ok([...stage.pads, ...stage.boosts].every(obj =>
        Math.hypot(obj.x - chip.x, obj.z - chip.z) > obj.r + UPGRADE_CHIP_RADIUS), label);
      const k = key(Math.round(chip.x / step), Math.round(chip.z / step));
      const distances = nav.map(path => path.get(k));
      assert.ok(distances.every(d => Number.isFinite(d) && d > 5.8), label + ': ' + distances);
      assert.ok(Math.max(...distances) - Math.min(...distances) < .8, label + ': ' + distances);
    }
  }
  const [valley, northRim, southRim] = stageUpgradeChipPositions(STAGES.canyon, 2);
  assert.ok(northRim.y - valley.y > 4.7 && southRim.y - valley.y > 4.7);
});

test('upgrade collection rejects wrong range, airborne or blocked reach, and malformed skill slots', () => {
  const stage = STAGES.harbor;
  const [chip] = stageUpgradeChipPositions(stage, 2);
  assert.equal(canCollectUpgradeChip(stage, { ...chip, x: chip.x + .60 }, chip), true);
  assert.equal(canCollectUpgradeChip(stage, { ...chip, x: chip.x + UPGRADE_CHIP_RADIUS + .01 }, chip), false);
  assert.equal(canCollectUpgradeChip(stage, { ...chip, y: chip.y + UPGRADE_CHIP_MAX_AIR_HEIGHT + .01 }, chip), false);
  assert.equal(canCollectUpgradeChip(stage, { ...chip, y: chip.y - .1 }, chip), false);
  const wall = { id:'test-only-rail', ax: chip.x + .3, az: chip.z - 1, bx: chip.x + .3, bz: chip.z + 1, r: .12, height: .8 };
  const divided = { ...stage, barriers: [wall] };
  assert.equal(canCollectUpgradeChip(divided, { ...chip, x: chip.x + .60 }, chip), false);
  for (const slot of SKILL_UPGRADE_SLOTS) assert.equal(isSkillUpgradeSlot(slot), true);
  for (const value of ['__proto__', 'skill4', 'Skill1', 0, null]) assert.equal(isSkillUpgradeSlot(value), false);
});
