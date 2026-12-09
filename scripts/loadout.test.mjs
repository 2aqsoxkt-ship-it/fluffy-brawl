import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getChar } from '../dist-server/src/shared/characters.js';
import {
  DEFAULT_SKILL_LOADOUT, normalizeSkillLoadout, resolveLoadout, SKILL_SLOTS, skillOptions,
  sparingSkillLoadout,
} from '../dist-server/src/shared/loadouts.js';

const charIds = ['duo', 'office', 'girl'];
const shapes = Array.from({ length: 8 }, (_, mask) =>
  SKILL_SLOTS.map((i) => mask & (1 << i) ? 'alt' : 'base'));

test('validated wire picks default cleanly for older clients and select only known slot variants', () => {
  assert.deepEqual(normalizeSkillLoadout(undefined, 'girl'), DEFAULT_SKILL_LOADOUT);
  assert.deepEqual(normalizeSkillLoadout(['alt', 'alt'], 'duo'), DEFAULT_SKILL_LOADOUT);
  assert.deepEqual(normalizeSkillLoadout(['alt', 'foreign_skill', { staminaCost: 0 }], 'office'), ['alt', 'base', 'base']);
  assert.deepEqual(normalizeSkillLoadout({ 0: 'alt', 1: 'alt', 2: 'alt' }, 'girl'), DEFAULT_SKILL_LOADOUT);
  assert.deepEqual(normalizeSkillLoadout(['alt', 'alt', 'alt'], '__proto__'), DEFAULT_SKILL_LOADOUT);
  assert.equal(resolveLoadout('__proto__').skills[0].id, getChar('duo').skills[0].id);
});

for (const charId of charIds) {
  test(`${charId}: all 8 combinations are independently selectable, preserve family IDs and vary effort`, () => {
    const base = getChar(charId);
    assert.deepEqual(resolveLoadout(charId).skills, base.skills);
    const rendered = new Set();
    for (const shape of shapes) {
      const kit = resolveLoadout(charId, shape);
      assert.equal(kit.ult, base.ult);
      assert.equal(new Set([...kit.skills, kit.ult].map((skill) => skill.staminaCost)).size, 4);
      rendered.add(kit.skills.map(({ name }) => name).join('|'));
      for (const i of SKILL_SLOTS) {
        const [original, alternate] = skillOptions(charId, i);
        assert.equal(kit.skills[i].id, base.skills[i].id);
        assert.equal(kit.skills[i].kind, base.skills[i].kind);
        assert.deepEqual(kit.skills[i], shape[i] === 'base' ? original : alternate);
        assert.notEqual(original.name, alternate.name);
        assert.notEqual(original.dmg, alternate.dmg);
        assert.notEqual(original.staminaCost, alternate.staminaCost);
        assert.ok(kit.skills[i].staminaCost > 0 && kit.skills[i].staminaCost < kit.ult.staminaCost);
      }
    }
    assert.equal(rendered.size, 8);
    const savings = resolveLoadout(charId, sparingSkillLoadout(charId));
    assert.ok(savings.skills.reduce((sum, s) => sum + s.staminaCost, 0) <
      base.skills.reduce((sum, s) => sum + s.staminaCost, 0));
    assert.deepEqual(savings.skills.map((skill) => skill.staminaCost),
      SKILL_SLOTS.map((slot) => Math.min(...skillOptions(charId, slot).map((skill) => skill.staminaCost))));
  });
}

test('remote and close alternate skills offer tradeoffs instead of getting free upgrades', () => {
  const [lob, poke] = skillOptions('office', 2);
  assert.ok(poke.range > lob.range && poke.projSpeed > lob.projSpeed);
  assert.ok(poke.radius < lob.radius && poke.dmg < lob.dmg && poke.staminaCost < lob.staminaCost);
  const [guardBreak, quick] = skillOptions('girl', 1);
  assert.equal(guardBreak.breaker, true);
  assert.equal(quick.breaker, false);
  assert.ok(quick.windup < guardBreak.windup && quick.recovery < guardBreak.recovery);
  assert.ok(quick.dmg < guardBreak.dmg && quick.staminaCost < guardBreak.staminaCost);
  const [bolt, pin] = skillOptions('duo', 1);
  assert.ok(pin.hitstun > bolt.hitstun && pin.staminaCost > bolt.staminaCost);
  assert.ok(pin.range < bolt.range && pin.projSpeed < bolt.projSpeed && pin.radius < bolt.radius);
});
