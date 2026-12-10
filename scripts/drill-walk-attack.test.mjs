import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';
import { getChar } from '../dist-server/src/shared/characters.js';
import { basicAttackProfile } from '../dist-server/src/shared/basic-attack-targeting.js';
import { TECHNIQUE_DRILLS } from '../dist-server/src/shared/technique-drills.js';
import { WalkAttackDrill } from '../dist-server/src/shared/drill-walk-attack.js';

const rules = TECHNIQUE_DRILLS.find(d => d.id === 'walk-attack').rules;

function run(charId, variant) {
  const m = createMatch([
    { id: 'local', charId, name: '我' },
    { id: 'bot1', charId: 'office', name: '陪练', bot: true },
  ], 73, 'harbor', rules, false);
  const [me, bot] = m.players;
  for (const [p, x] of [[me, -2], [bot, 2]]) {
    p.pos = { x, y: groundHeight(m.stage, x, 0), z: 0 };
    p.face = x < 0 ? Math.PI / 2 : -Math.PI / 2;
    p.invuln = 0;
  }
  const drill = new WalkAttackDrill(me.id);
  const reach = basicAttackProfile(charId, 1).range + getChar(bot.charId).radius;
  let attackAt = 0, hold = 0, basicHits = 0, hitAt = 0, turned = false, farthestAfterHit = 0;
  const stages = [0];
  for (let seq = 1; seq <= 480; seq++) {
    const dx = bot.pos.x - me.pos.x, dz = bot.pos.z - me.pos.z, distance = Math.hypot(dx, dz) || 1;
    let dir = 0, attack = false;
    if (m.phase === 'fight') {
      if (hitAt || turned) dir = variant === 'stay-near' ? 0 : -1;
      else if (attackAt) dir = variant === 'stop-and-tap' ? 0 : 1;
      else if (distance > reach - .45 && !hold) dir = 1;
      else {
        hold++;
        if (variant === 'success' || variant === 'stay-near') { dir = 1; attack = true; }
        else if (variant === 'leave-without-hit' && hold >= 15) { dir = -1; turned = true; }
        else if (variant !== 'leave-without-hit' && hold >= 15) attack = true;
      }
    }
    if (attack) attackAt = seq;
    const frame = { seq, mx: dir * dx / distance, mz: dir * dz / distance, actionMx: dir * dx / distance, actionMz: dir * dz / distance,
      attack, dash: false, dodge: false, s1: false, s2: false, s3: false, ult: false, swap: false, aimX: null, aimZ: null };
    setPlayerInput(m, me.id, frame);
    if (m.phase === 'fight') drill.observeInput(frame);
    const s = stepMatch(m);
    drill.update(s);
    if (drill.stage !== stages.at(-1)) stages.push(drill.stage);
    if (s.events.some(e => e.t === 'hit' && e.basic && e.src === me.id && e.dst === bot.id && e.dmg > 0)) {
      basicHits++;
      hitAt ||= seq;
    }
    if (hitAt) farthestAfterHit = Math.max(distance, farthestAfterHit);
    if (drill.stage === 3) {
      drill.update(s);
      break;
    }
  }
  return { stages, basicHits, farthestAfterHit, reach, ending: drill.stage };
}

for (const charId of ['duo', 'office', 'girl']) {
  test(`${charId}: real stick, basic hit and physically leaving the ring passes in order`, () => {
    const r = run(charId, 'success');
    assert.deepEqual(r.stages, [0, 1, 2, 3]);
    assert.ok(r.basicHits > 0);
    assert.ok(r.farthestAfterHit > r.reach);
  });
  test(`${charId}: standstill or stick first pushed after attack can hit but do not pass`, () => {
    for (const variant of ['stop-and-tap', 'late-stick']) {
      const r = run(charId, variant);
      assert.ok(r.basicHits > 0, variant + ' control must actually hit');
      assert.ok(!r.stages.includes(2));
    }
  });
}
test('neither the real hit alone nor movement alone passes', () => {
  const close = run('duo', 'stay-near');
  assert.deepEqual(close.stages, [0, 1, 2]);
  assert.ok(close.basicHits > 0);
  const walk = run('duo', 'leave-without-hit');
  assert.equal(walk.basicHits, 0);
  assert.ok(!walk.stages.includes(2));
});
