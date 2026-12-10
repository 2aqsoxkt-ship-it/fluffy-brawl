import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

const dist = process.env.FB_TEST_DIST
  ? pathToFileURL(join(process.env.FB_TEST_DIST, 'src', 'shared') + '/')
  : new URL('../dist-server/src/shared/', import.meta.url);
const { createMatch, setPlayerInput, stepMatch } = await import(new URL('sim.js', dist));
const { getChar } = await import(new URL('characters.js', dist));
const { STAGES, groundHeight, stageEdgeContact, barrierContact } = await import(new URL('stages.js', dist));
const { chooseRespawnPoint } = await import(new URL('respawn-placement.js', dist));
const { makeInput } = await import(new URL('protocol.js', dist));
const { ULT_COST } = await import(new URL('constants.js', dist));
const { enteredNewLife } = await import('../src/game/life-boundary.ts');
const castSource = stripTypeScriptTypes(readFileSync(new URL('../src/game/cast-readiness.ts', import.meta.url), 'utf8'))
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const { castBlock } = new vm.Script(castSource + '\n({castBlock});').runInNewContext({ ULT_COST });

const setup = [{ id: 'a', name: 'A', charId: 'office' }, { id: 'b', name: 'B', charId: 'girl' }];
const fixture = () => {
  const m = createMatch(setup, 4421, 'canyon');
  m.phase = 'fight';
  return m;
};

function forceRingOut(m, p) {
  p.pos.x = Math.max(...m.stage.boundary.map(q => q.x)) + 2;
  p.velX = 50;
  p.bouncedCd = 0;
  const snap = stepMatch(m);
  assert.ok(snap.events.some(e => e.t === 'ko' && e.src === p.id && e.ringout));
  return snap;
}

function awaitRespawn(m, p) {
  for (let i = 0; i < 90; i += 1) {
    const s = stepMatch(m);
    if (s.events.some(e => e.t === 'respawn' && e.src === p.id)) return s;
  }
  assert.fail('did not respawn');
}

test('KO clears late/stale input and normal respawn walks, guards or casts without a lockout', () => {
  const m = fixture(), p = m.players[0];
  const dead = forceRingOut(m, p);
  assert.equal(p.lives, 1);
  assert.ok(dead.players[0].respawnIn > 1.3);
  setPlayerInput(m, p.id, { ...makeInput(117), s3: true, mx: 1, guard: true });
  const back = awaitRespawn(m, p);
  assert.ok(back.tick - dead.tick <= 42);
  assert.equal(back.players[0].spawnTick, back.tick);
  assert.equal(back.players[0].respawnIn, undefined);
  assert.equal(back.players[0].action, 'idle');
  assert.equal(back.players[0].alive, true);
  assert.ok(p.invuln > 0 && p.invuln <= 18);
  assert.equal(p.pos.y, groundHeight(m.stage, p.pos.x, p.pos.z));
  assert.equal(p.input.latest.seq, 117);
  assert.equal(p.input.latest.mx, 0);
  setPlayerInput(m, p.id, { ...makeInput(116), s3: true, mx: 1 });
  assert.equal(stepMatch(m).events.some(e => e.t === 'cast'), false);
  const before = { ...p.pos };
  const mov = () => {
    // The chosen authored/radial point may face the edge, so head towards center.
    const length = Math.hypot(before.x, before.z) || 1;
    return { mx: -before.x / length || 1, mz: -before.z / length };
  };
  setPlayerInput(m, p.id, { ...makeInput(118), ...mov() });
  assert.equal(stepMatch(m).players[0].action, 'run');
  assert.ok(Math.hypot(p.pos.x - before.x, p.pos.z - before.z) > .04);
  setPlayerInput(m, p.id, { ...makeInput(119), s3: true, aimX: 0, aimZ: 0 });
  assert.ok(stepMatch(m).events.some(e => e.t === 'cast' && e.src === p.id && e.skill === 'office_s3'));
});

test('feather is consumed once, avoids a stock loss, and returns partial HP with a distinct life boundary', () => {
  const m = fixture(), p = m.players[0];
  m.world.players.set(p.id, { revive: true, buffUntil: 0, wardUntil: 0, revealUntil: 0, lavaSince: 0, lavaNextHit: 0, healing: false });
  p.stamina = 43;
  p.cd[1] = 100;
  const dead = forceRingOut(m, p);
  assert.equal(p.lives, 2);
  assert.equal(m.world.players.get(p.id).revive, false);
  assert.ok(dead.players[0].respawnIn <= .8);
  const alive = awaitRespawn(m, p).players[0];
  assert.ok(alive.alive);
  assert.equal(alive.hp, Math.round(alive.maxHp * .38));
  // Natural regeneration on the first alive tick is legal; a stock refill is not.
  assert.ok(alive.stamina >= dead.players[0].stamina && alive.stamina - dead.players[0].stamina < 1.0);
  assert.ok(alive.cd2 > 0);
  assert.equal(enteredNewLife({ alive: true, lives: 2, spawnTick: undefined }, alive), true, 'old alive packets never bridge the revive');
  assert.equal(enteredNewLife(alive, { ...alive, x: alive.x + 1 }), false);
  const deadAgain = forceRingOut(m, p);
  assert.equal(p.lives, 1);
  assert.ok(deadAgain.players[0].respawnIn > 1);
});

test('marked spawn is on actual terrain, outside barriers and away from occupied or active danger', () => {
  for (const stage of Object.values(STAGES)) {
    const radius = getChar('office').radius;
    const [one, two] = stage.spawns.trio;
    const foes = [one, two].map(p => ({ ...p, y: groundHeight(stage, p.x, p.z), radius: .71 }));
    const danger = { x: 0, z: 0, r: 2.0 };
    const spawn = chooseRespawnPoint(stage, 0, 3, radius, foes, [danger]);
    assert.equal(spawn.y, groundHeight(stage, spawn.x, spawn.z));
    assert.ok(!stageEdgeContact(stage, spawn.x, spawn.z, radius + .15), stage.id);
    assert.ok(!stage.barriers.some(b => barrierContact(spawn.x, spawn.z, radius + .12, b)), stage.id);
    assert.ok(foes.every(f => Math.hypot(spawn.x - f.x, spawn.z - f.z) > f.radius + radius + .25), stage.id);
    assert.ok(Math.hypot(spawn.x, spawn.z) > danger.r + radius, stage.id);
  }
});

test('authority avoids telegraphed lava near the normal safe spawn before the lava deals damage', () => {
  const probe = fixture(), q = probe.players[0];
  forceRingOut(probe, q);
  const defaultSpot = awaitRespawn(probe, q).players[0];
  const m = fixture(), p = m.players[0];
  forceRingOut(m, p);
  const danger = { id: 'warning', x: defaultSpot.x, z: defaultSpot.z, r: 3.4 };
  m.world.event = { kind: 'lava', start: m.worldTick + 60, end: m.worldTick + 240, areas: [danger] };
  const safe = awaitRespawn(m, p).players[0];
  assert.ok(Math.hypot(safe.x - danger.x, safe.z - danger.z) > danger.r + getChar(p.charId).radius);
});

test('cast aim gates selected cost, cooldown, pending round and crowd control while retaining legal free return and link', () => {
  const p = { ...stepMatch(fixture()).players[0], mana: 17, stamina: 0, action: 'idle' };
  assert.equal(castBlock(p, true, false, 2, 18, 0), 'mana');
  assert.equal(castBlock(p, true, false, 2, 17, 0), null);
  assert.equal(castBlock(p, true, false, 2, 17, .3), 'cooldown');
  assert.equal(castBlock(p, true, false, 3, 17, 0), 'energy');
  assert.equal(castBlock({ ...p, alive: false }, true, false, 2, 17, 0), 'outside-fight');
  assert.equal(castBlock(p, false, false, 2, 17, 0), 'outside-fight');
  assert.equal(castBlock(p, true, true, 2, 17, 0), 'outside-fight');
  assert.equal(castBlock({ ...p, hitstun: 2 }, true, false, 2, 17, 0), 'control');
  assert.equal(castBlock({ ...p, statuses: [{ id: 'frozen', remainingSec: .2 }] }, true, false, 2, 17, 0), 'control');
  assert.equal(castBlock({ ...p, statuses: [{ id: 'silenced', remainingSec: .2 }] }, true, false, 2, 17, 0), 'silenced');
  assert.equal(castBlock({ ...p, action: 'attack', link: .2 }, true, false, 2, 17, 0), null);
  assert.equal(castBlock({ ...p, mana: 0, mechanicReady: { id: 'landing-perch', remainingSec: 1 } }, true, false, 2, 17, 8), null);
});
