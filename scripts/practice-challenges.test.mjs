import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
const compiled = name => import(pathToFileURL(resolve(process.env.FB_PRACTICE_TEST_DIST || 'dist-server', 'src/shared/' + name + '.js')).href);

const {
  getPracticeChallenge, parsePracticeRecords, PRACTICE_CHALLENGES, PracticeAttempt, withPracticeResult,
} = await compiled('practice-challenges');

const player = (id, dmgDealt = 0, skillLevels = [1, 1, 1, 1]) => ({ id, dmgDealt, skillLevels });
const snap = (tick, phase, timeLeft, players = [player('local')], events = []) =>
  ({ tick, phase, timeLeft, players, events });

test('damage progress is cumulative, the countdown never scores, and gold completes only once', () => {
  const def = getPracticeChallenge('damage');
  const attempt = new PracticeAttempt(def, 'local');
  assert.equal(attempt.update(snap(10, 'countdown', 30, [player('local', 900)])), null);
  assert.equal(attempt.progress.score, 0);
  assert.equal(attempt.progress.remainingSec, 30);
  assert.equal(attempt.update(snap(100, 'fight', 27, [player('local', 82), player('opp', 900)])), null);
  assert.equal(attempt.progress.medal, 1);
  assert.equal(attempt.progress.nextGoal, 140);
  // The cumulative damage field is valid even when the HUD misses an event.
  assert.equal(attempt.update(snap(150, 'fight', 23, [player('opp', 1300), player('local', 142)])), null);
  assert.equal(attempt.progress.medal, 2);
  assert.equal(attempt.update(snap(145, 'fight', 26, [player('local', 280)])), null);
  assert.equal(attempt.progress.medal, 2);
  assert.deepEqual(attempt.update(snap(185, 'fight', 21, [player('local', 203)])),
    { challenge: def, score: 203, medal: 3, elapsedSec: 9 });
  assert.equal(attempt.update(snap(190, 'ended', 0, [player('local', 230)])), null);
  assert.equal(new PracticeAttempt(def, 'local').progress.score, 0);
});

test('chip route counts only the three distinct ordinary skill levels and times a silver finish', () => {
  const def = getPracticeChallenge('chip-route');
  const attempt = new PracticeAttempt(def, 'local');
  assert.equal(attempt.update(snap(101, 'fight', 53, [player('local', 0, [1, 1, 1, 2])])),
    null, 'upgrading ultimate alone is not a route objective');
  assert.equal(attempt.progress.score, 0);
  attempt.update(snap(500, 'fight', 48, [player('local', 0, [2, 1, 1, 2])]));
  attempt.update(snap(1000, 'fight', 29, [player('local', 0, [2, 1, 2, 2])]));
  assert.deepEqual(attempt.update(snap(1940, 'ended', 0, [player('local', 0, [2, 1, 2, 2])])),
    { challenge: def, score: 2, medal: 2, elapsedSec: 31 });
});

test('defense awards only the local player, never double-counts repeated events, and includes the last tick', () => {
  const def = getPracticeChallenge('defense');
  const attempt = new PracticeAttempt(def, 'local');
  const initial = [
    { id: 1, t: 'block', src: 'opp', dst: 'local' },
    { id: 2, t: 'block', src: 'local', dst: 'opp' },
    { id: 3, t: 'perfect', src: 'opp' },
    { id: 4, t: 'perfect', src: 'local' },
  ];
  assert.equal(attempt.update(snap(110, 'fight', 54, [], initial)), null);
  assert.equal(attempt.progress.score, 3);
  assert.equal(attempt.update(snap(110, 'fight', 54, [], [...initial, { id: 5, t: 'counter', src: 'local' }])), null);
  assert.equal(attempt.update(snap(130, 'fight', 53, [], [...initial, { id: 6, t: 'counter', src: 'opp' }])), null);
  assert.equal(attempt.progress.score, 3);
  const result = attempt.update(snap(1940, 'ended', 0, [], [
    { id: 7, t: 'counter', src: 'local' },
    { id: 8, t: 'guardbreak', src: 'opp', dst: 'local' },
  ]));
  assert.deepEqual(result, { challenge: def, score: 6, medal: 2, elapsedSec: 60 });
});

test('personal records prefer medals, then threshold time, and retain independent valid results', () => {
  const damage = getPracticeChallenge('damage');
  const route = getPracticeChallenge('chip-route');
  let records = withPracticeResult({}, { challenge: damage, score: 0, medal: 0, elapsedSec: 30 }).records;
  assert.deepEqual(records, {});
  const apply = (challenge, score, medal, elapsedSec) => {
    const update = withPracticeResult(records, { challenge, score, medal, elapsedSec });
    records = update.records;
    return update.improved;
  };
  assert.equal(apply(damage, 83, 1, 5), true);
  assert.equal(apply(damage, 145, 2, 16), true);
  assert.equal(apply(damage, 90, 1, 4), false);
  assert.equal(apply(damage, 150, 2, 20), false);
  assert.equal(apply(damage, 145, 2, 15), true);
  assert.equal(apply(route, 1, 1, 8.1), true);
  assert.deepEqual(parsePracticeRecords(JSON.parse(JSON.stringify(records))), records);
  assert.deepEqual(parsePracticeRecords({
    damage: { score: 20, medal: 3, elapsedSec: 5 },
    'chip-route': { score: 5, medal: 3, elapsedSec: 50 },
    defense: { score: 9, medal: 3, elapsedSec: Infinity },
    fabricated: { score: 800, medal: 3, elapsedSec: 1 },
  }), {});
});


function input(seq, mx = 0, mz = 0, extra = {}) {
  return { seq, mx, mz, attack: false, dash: false, dodge: false, s1: false, s2: false, s3: false,
    ult: false, swap: false, guard: false, aimX: null, aimZ: null, ...extra };
}

const pair = (fighter = 'duo', opponent = 'office') =>
  [{ id: 'local', name: 'me', charId: fighter }, { id: 'opp', name: 'target', charId: opponent, bot: true }];

test('the three rules presets stay within the existing accepted match settings', async () => {
  const { parseMatchRules } = await compiled('rules');
  for (const c of PRACTICE_CHALLENGES) assert.deepEqual(parseMatchRules(c.rules), c.rules);
});

test('each fighter can physically walk up and earn damage gold against the preset practice dummy', async () => {
  const { createMatch, stepMatch, setPlayerInput } = await compiled('sim');
  const def = getPracticeChallenge('damage');
  for (const fighter of ['duo', 'girl', 'office']) {
    const sim = createMatch(pair(fighter, def.opponentCharId), 73, def.stageId, def.rules);
    const attempt = new PracticeAttempt(def, 'local');
    let result;
    for (let i = 0; i < 1100 && !result; i++) {
      const [me, other] = sim.players;
      const dx = other.pos.x - me.pos.x, dz = other.pos.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
      const mx = d > 1.25 ? dx / d : 0, mz = d > 1.25 ? dz / d : 0;
      setPlayerInput(sim, 'local', input(i + 1, mx, mz, {
        attack: d <= 2.1 && i % 9 === 0,
        aimX: other.pos.x, aimZ: other.pos.z,
      }));
      result = attempt.update(stepMatch(sim));
    }
    assert.equal(result?.medal, 3, fighter + ' actual simulated damage: ' + attempt.progress.score);
    assert.ok(result.elapsedSec < def.rules.durationSec);
  }
});

test('starting from normal Canyon spawn, routing around the valley walls and using three real chips fits gold', async () => {
  const { createMatch, stepMatch, setPlayerInput, upgradePlayerSkill } = await compiled('sim');
  const def = getPracticeChallenge('chip-route');
  const sim = createMatch(pair(), 81, def.stageId, def.rules);
  const attempt = new PracticeAttempt(def, 'local');
  const { stageUpgradeChipPositions } = await compiled('upgrades');
  const { getChar } = await compiled('characters');
  const [valley,north,south] = stageUpgradeChipPositions(sim.stage, 2);
  const detourX = Math.min(...sim.stage.barriers.map(rail => Math.min(rail.ax, rail.bx)-rail.r))
    - getChar(sim.players[0].charId).radius - .30;
  const routes = [[[valley.x,valley.z]],
    [[detourX,valley.z],[detourX,north.z],[north.x,north.z]],
    [[detourX,north.z],[detourX,south.z],[south.x,south.z]]];
  const slots = ['skill1', 'skill2', 'skill3'];
  const chips = [];
  let score = 0, waypoint = 0, result;
  for (let i = 0; i < 1980 && !result; i++) {
    const me = sim.players[0];
    if (me.upgradeTokens > 0 && score < 3 && upgradePlayerSkill(sim, 'local', slots[score])) {
      score++;
      waypoint = 0;
    }
    const route = routes[score] ?? routes[2];
    let [x, z] = route[waypoint];
    let dx = x - me.pos.x, dz = z - me.pos.z, d = Math.hypot(dx, dz);
    if (d < .45 && waypoint < route.length - 1) {
      [x, z] = route[++waypoint];
      dx = x - me.pos.x; dz = z - me.pos.z; d = Math.hypot(dx, dz);
    }
    setPlayerInput(sim, 'local', input(i + 1, d > .2 ? dx / d : 0, d > .2 ? dz / d : 0));
    const next = stepMatch(sim);
    if (next.events.some(e => e.t === 'upgradeChip' && e.src === 'local')) chips.push(def.rules.durationSec - next.timeLeft);
    result = attempt.update(next);
  }
  assert.equal(chips.length, 3, 'actual pickup times: ' + chips.join(', '));
  assert.equal(result?.medal, 3);
  assert.ok(result.elapsedSec > 43.9 && result.elapsedSec < 60);
});

test('switching between guard and a timed dodge against the real practice bot earns defense gold', async () => {
  const { createMatch, stepMatch, setPlayerInput } = await compiled('sim');
  const { BotBrain } = await compiled('bot');
  const def = getPracticeChallenge('defense');
  const realRandom = Math.random;
  try {
    // BotBrain uses Math.random; keep this local verification replay deterministic.
    let seed = 91547;
    Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    assert.equal(def.opponentCharId, 'office');
    const sim = createMatch(pair('duo', def.opponentCharId), 22, def.stageId, def.rules);
    const bot = new BotBrain('opp', .62);
    const attempt = new PracticeAttempt(def, 'local');
    let result;
    for (let i = 0; i < 1980 && !result; i++) {
      const me = sim.players[0], foe = sim.players[1];
      const dx = foe.pos.x - me.pos.x, dz = foe.pos.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
      const attack = foe.act;
      const dodge = !!attack && attack.phase === 'windup' && attack.delivery === 'melee' &&
        attack.windup - attack.t === 1 && d < attack.range + .55 && me.dodgeCharges > 0 &&
        (me.action === 'guard' || me.action === 'idle' || me.action === 'run');
      const guard = !dodge && d < 3.5 && me.shield > 24;
      setPlayerInput(sim, 'local', input(i + 1, guard ? 0 : dx / d * .34, guard ? 0 : dz / d * .34,
        { guard, dodge, actionMx: dx / d, actionMz: dz / d }));
      setPlayerInput(sim, 'opp', bot.update(sim));
      result = attempt.update(stepMatch(sim));
    }
    assert.equal(result?.medal, 3, 'actual defense score: ' + attempt.progress.score);
  } finally {
    Math.random = realRandom;
  }
});
