import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, dashSpeedMultiplier, setPlayerInput, stepMatch, upgradePlayerSkill } from '../dist-server/src/shared/sim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { getChar } from '../dist-server/src/shared/characters.js';
import { groundHeight, stageShotBlocked, STAGE_HORIZONTAL_SCALE } from '../dist-server/src/shared/stages.js';

function fixture(charId = 'girl', foes = 1, stage = 'harbor') {
  const players = [{ id: 'p', name: 'P', charId },
    ...Array.from({ length: foes }, (_, i) => ({ id: 'f' + i, name: 'Target', charId: 'duo' }))];
  const match = createMatch(players, 4, stage);
  match.phase = 'fight';
  return match;
}

function pin(match, positions) {
  match.players.forEach((p, i) => {
    const [x, z, air = 0] = positions[i];
    p.pos = { x, y: groundHeight(match.stage, x, z) + air, z };
    p.hp = p.maxHp = 1000;
    p.velX = p.velZ = p.vy = 0;
    p.invuln = 0;
  });
}

function run(match, ticks, positions, inputs = () => {}) {
  const events = [];
  for (let i = 0; i < ticks; i++) {
    if (positions) pin(match, positions);
    inputs(i);
    events.push(...stepMatch(match).events);
  }
  return events;
}

const hit = (ev) => ev.t === 'hit';
const crowd = [[0, 0], [1.4, 0], [-1.4, 0]];

test('ultimate meter is earned by damage; a passive victim, blocking, idling and camping a boost grant none', () => {
  const m = fixture();
  assert.equal(run(m, 460, [[0,0],[1.2,0]], (i) => {
    if (i % 23 === 0) setPlayerInput(m, 'p', { ...makeInput(i + 1), attack: true, actionMx: 1, actionMz: 0 });
  }).filter(hit).length, 20);
  assert.equal(m.players[0].energy, 29); // Combo damage falls off; the meter reflects actual credited damage.
  assert.equal(m.players[1].energy, 0);
  const b = fixture();
  const boost = b.boosts[0];
  const pickups = run(b, 1310, [[boost.x, boost.z],[9,0]]).filter(e => e.t === 'boost');
  assert.equal(pickups.length, 4);
  assert.equal(b.players[0].energy, 0);
  const guard = fixture('office');
  const blocks = run(guard, 26, [[0,0],[1.4,0]], (i) => {
    if (!i) {
      setPlayerInput(guard, 'p', { ...makeInput(1), s1: true });
      setPlayerInput(guard, 'f0', { ...makeInput(1), guard: true });
    }
  }).filter(e => e.t === 'block');
  assert.ok(blocks.length);
  assert.equal(guard.players[1].energy, 0);
});

test('spin gets one metered cast budget across six hits; an ultimate never charges itself', () => {
  const m = fixture('office', 2);
  const hits = run(m, 45, crowd, (i) => {
    if (!i) setPlayerInput(m, 'p', { ...makeInput(1), s1: true });
  }).filter(hit);
  assert.equal(hits.length, 6);
  assert.equal(m.players[0].energy, 6);
  assert.equal(m.players[1].energy, 0);
  const u = fixture('duo', 2);
  u.players[0].energy = 100;
  const events = run(u, 100, crowd, (i) => {
    if (!i) setPlayerInput(u, 'p', { ...makeInput(1), ult: true });
  });
  assert.equal(events.filter(e => e.t === 'ult').length, 1);
  assert.equal(events.filter(hit).length, 14);
  assert.equal(u.players[0].energy, 0);
});

test('precision projectile reaches beyond melee but stops at the first foe; warned coffee lob damages a distant area', () => {
  const precision = fixture('duo', 2);
  const shots = run(precision, 40, [[0,0],[5.5,0],[6.95,0]], (i) => {
    if (!i) setPlayerInput(precision, 'p', { ...makeInput(1), s2: true, aimX: 7.7, aimZ: 0 });
  }).filter(hit);
  assert.deepEqual(shots.map(e => [e.skill, e.dst]), [['duo_s2', 'f0']]);

  const coffee = fixture('office', 2);
  const lob = run(coffee, 58, [[0,0],[1.40,0],[6.0,0]], (i) => {
    if (!i) setPlayerInput(coffee, 'p', { ...makeInput(1), s3: true, aimX: 6, aimZ: 0 });
  });
  assert.deepEqual(lob.filter(hit).map(e => [e.skill, e.dst, e.dmg]), [['office_s3', 'f1', 20]]);
  const warning = lob.find(e => e.t === 'cast');
  assert.equal(warning.aimX, 6);
  assert.ok(warning.warningSec >= 0.75 && warning.warningRadius === 2.15);
  const two = fixture('office', 2);
  const splash = run(two, 58, [[0,0],[6.1,.85],[6.1,-.85]], (i) => {
    if (!i) setPlayerInput(two, 'p', { ...makeInput(1), s3: true, aimX: 6.1, aimZ: 0 });
  });
  assert.deepEqual(splash.filter(hit).map(e => e.dst).sort(), ['f0','f1']);
  assert.equal(two.players[0].energy, 6);
});

test('canyon terrain/rails block low direct projectiles and height separates melee and ground blasts', () => {
  const screen = fixture('duo', 1, 'canyon');
  const rail = screen.stage.barriers.find(b => b.id === 'south_retaining');
  const startZ = rail.az - 3.2, targetZ = rail.az + 2.2;
  const cast = (i) => { if (!i) setPlayerInput(screen, 'p', { ...makeInput(1), s2: true, aimX: 0, aimZ: targetZ }); };
  const events = run(screen, 44, [[0,startZ],[0,targetZ]], cast);
  assert.ok(events.some(e => e.t === 'boom' && e.r === 0.45), 'projectile should strike terrain/rail');
  assert.equal(events.filter(hit).length, 0);
  const melee = fixture('office', 1, 'canyon');
  // Find the same central slope in the scaled deck, but retain real fighter range.
  const lowerZ = 5.1 * STAGE_HORIZONTAL_SCALE;
  const reach = getChar('office').combo[0].range + getChar('duo').radius;
  const span = reach - .015;
  const upperZ = lowerZ + span;
  const low = groundHeight(melee.stage, 0, lowerZ), high = groundHeight(melee.stage, 0, upperZ);
  assert.ok(high - low > 1.8);
  assert.equal(stageShotBlocked(melee.stage, {x:0,y:low+.84,z:lowerZ}, {x:0,y:high+.51,z:upperZ}), false);
  const swing = (m) => (i) => {
    if (!i) setPlayerInput(m, 'p', makeInput(1, { attack:true, actionMx:0, actionMz:1 }));
  };
  assert.equal(run(melee, 16, [[0,lowerZ],[0,upperZ]], swing(melee)).filter(hit).length, 0);
  const flat = fixture('office');
  assert.equal(run(flat, 16, [[0,0],[0,span]], swing(flat)).filter(hit).length, 1,
    'same horizontal distance lands on a common level');
  const lob = fixture('office');
  assert.equal(run(lob, 58, [[0,0],[6,0,2.4]], (i) => {
    if (!i) setPlayerInput(lob, 'p', { ...makeInput(1), s3: true, aimX: 6, aimZ: 0 });
  }).filter(hit).length, 0);
});

test('leader swap decides guardbreaking shoulder; office spin breaks guard only inside its own coffee pool', () => {
  const shoulder = (lead) => {
    const m = fixture('duo');
    return run(m, 28, [[0,0],[1.4,0]], (i) => {
      if (!i) {
        setPlayerInput(m, 'p', { ...makeInput(1), swap: lead === 1, s1: true, actionMx: 1, actionMz: 0 });
        setPlayerInput(m, 'f0', { ...makeInput(1), guard: true });
      }
    });
  };
  assert.equal(shoulder(0).some(e => e.t === 'guardbreak'), false);
  assert.equal(shoulder(1).some(e => e.t === 'guardbreak'), true);
  const combo = (pool) => {
    const m = fixture('office');
    return run(m, 68, [[0,0],[1.4,0]], (i) => {
      if (!i) {
        setPlayerInput(m, 'f0', { ...makeInput(1), guard: true });
        if (pool) setPlayerInput(m, 'p', { ...makeInput(1), s2: true, aimX: 1.4, aimZ: 0 });
      }
      if (i === 31) setPlayerInput(m, 'p', { ...makeInput(2), s1: true });
    });
  };
  assert.equal(combo(false).some(e => e.t === 'guardbreak'), false);
  assert.equal(combo(true).some(e => e.t === 'guardbreak'), true);
});

test('青岚 slide follows held retreat direction; launcher on-hit opens an actual airborne follow-up', () => {
  const retreat = fixture();
  pin(retreat, [[0,0],[1.5,0]]);
  setPlayerInput(retreat, 'p', { ...makeInput(1), s1: true, actionMx: -1, actionMz: 0 });
  const e = run(retreat, 24);
  assert.ok(retreat.players[0].pos.x < -1);
  assert.equal(e.some(hit), false);
  const m = fixture();
  pin(m, [[0,0],[1.35,0]]);
  setPlayerInput(m, 'p', { ...makeInput(1), s3: true, actionMx: 1, actionMz: 0 });
  let followTick, gainedHits = [];
  for (let i = 0; i < 40; i++) {
    const s = stepMatch(m);
    gainedHits.push(...s.events.filter(hit));
    if (s.players[0].airChaseReady && followTick === undefined) {
      followTick = s.tick;
      setPlayerInput(m, 'p', { ...makeInput(2), attack: true });
    }
    if (s.players[0].skill === 'combo1') assert.ok(s.players[0].y > groundHeight(m.stage, s.players[0].x, s.players[0].z));
  }
  assert.ok(followTick > 0 && followTick < 14);
  assert.deepEqual(gainedHits.map(x => x.skill), ['girl_s3','combo1']);
  assert.deepEqual([gainedHits[1].basic, gainedHits[1].kbx, gainedHits[1].kbz], [true,0,0]);
});

test('sprinting exhausts after about 4.5s; holding cannot stutter or restart until a release and recovery', () => {
  const m = fixture();
  const p = m.players[0], pts = [[0,0],[9,0]];
  const speeds = [], states = [];
  setPlayerInput(m, 'p', { ...makeInput(1), mx: 1, dash: true });
  for (let i = 0; i < 300; i++) {
    pin(m, pts);
    const s = stepMatch(m).players[0];
    speeds.push(s.x * 30);
    states.push(s);
  }
  assert.ok(Math.abs(speeds[2] - getChar('girl').speed * dashSpeedMultiplier('girl')) < 1e-7);
  assert.ok(Math.abs(speeds[160] - getChar('girl').speed) < 1e-7);
  const empty = states.findIndex(v => v.sprintLocked);
  assert.ok(empty >= 133 && empty <= 140);
  assert.ok(states.slice(empty).every(v => v.sprintLocked && v.action === 'run'));
  assert.ok(p.stamina > 50);
  setPlayerInput(m, 'p', { ...makeInput(2), mx: 0.4 });
  assert.equal(stepMatch(m).players[0].sprintLocked, false);
  setPlayerInput(m, 'p', { ...makeInput(3), mx: 1, dash: true });
  assert.equal(stepMatch(m).players[0].action, 'dash');
  const recovery = (mx) => {
    const a = fixture(); a.players[0].stamina = 0; a.players[0].staminaDelay = 24;
    setPlayerInput(a, 'p', { ...makeInput(1), mx });
    run(a, 54, pts);
    return a.players[0].stamina;
  };
  assert.ok(recovery(0) > recovery(.6) * 2);
});

test('skills and ult spend explicit mana once; unaffordable taps consume no cooldown or meter', () => {
  const m = fixture('office'), p = m.players[0];
  pin(m, [[0,0],[6,0]]);
  p.mana = 23; p.manaDelay = 24;
  setPlayerInput(m, 'p', { ...makeInput(1), s3: true, aimX: 6, aimZ: 0 });
  const denied = stepMatch(m);
  assert.equal(p.mana, 23);
  assert.equal(p.cd[2], 0);
  assert.equal(denied.events.some(e => e.t === 'cast'), false);
  p.mana = 28;
  assert.equal(stepMatch(m).events.some(e => e.t === 'cast'), false, 'unaffordable tap must not fire later');
  setPlayerInput(m, 'p', { ...makeInput(2), s3: true, aimX: 6, aimZ: 0 });
  const cast = stepMatch(m);
  assert.ok(cast.events.some(e => e.t === 'cast' && e.skill === 'office_s3'));
  assert.equal(p.mana, 0);
  assert.equal(p.stamina, 100);
  assert.ok(p.cd[2] > 0);

  const u = fixture(), player = u.players[0];
  player.energy = 100; player.mana = 31; player.manaDelay = 24;
  setPlayerInput(u, 'p', { ...makeInput(1), ult: true });
  assert.equal(stepMatch(u).events.some(e => e.t === 'ult'), false);
  assert.equal(player.energy, 100);
  assert.equal(player.mana, 31);
  player.mana = 32;
  setPlayerInput(u, 'p', { ...makeInput(2), ult: true });
  assert.equal(stepMatch(u).events.some(e => e.t === 'ult'), true);
  assert.equal(player.energy, 0);
  assert.equal(player.mana, 0);
  assert.equal(player.stamina, 100);

  const dodge = fixture();
  dodge.players[0].stamina = 0;
  dodge.players[0].staminaDelay = 24;
  setPlayerInput(dodge, 'p', { ...makeInput(1), dodge: true });
  assert.equal(stepMatch(dodge).players[0].action, 'dodge');
  assert.equal(dodge.players[0].stamina, 0);
});

test('loadout variants change actual projectile cost, range, damage and effect, not just labels', () => {
  const setup = [{ id: 'p', name: 'P', charId: 'office', loadout: ['base','base','alt'] },
    { id: 'f0', name: 'Target', charId: 'duo' }];
  const m = createMatch(setup, 1, 'harbor'); m.phase = 'fight';
  const p = m.players[0]; p.mana = 24; p.manaDelay = 24;
  const events = run(m, 48, [[0,0],[10.6,0]], i => {
    if (!i) setPlayerInput(m, 'p', { ...makeInput(1), s3: true, aimX: 10.6, aimZ: 0 });
  });
  assert.equal(events.find(e => e.t === 'cast').warningRadius, 1.24);
  const contacts = events.filter(hit);
  assert.deepEqual(contacts.map(e => [e.skill,e.dmg]), [['office_s3',15], ['office_s3',6]]);
  const warned = events.find(e => e.t === 'mechanic' && e.mechanic === 'lob-aftershock' && e.cue === 'field');
  const pulse = events.find(e => e.t === 'mechanic' && e.mechanic === 'lob-aftershock' && e.cue === 'trigger');
  assert.ok(warned.durationSec >= .6 && contacts[0].id < warned.id && warned.id < pulse.id && pulse.id < contacts[1].id);
  assert.equal(contacts[0].castId, contacts[1].castId);
  assert.deepEqual(stepMatch(m).players[0].skillManaCosts, [22,16,24]);
  assert.deepEqual(stepMatch(m).players[0].loadout, ['base','base','alt']);
});

test('custom rules affect actual initial and restored HP, remaining lives, and duration', () => {
  const setup = [{ id: 'p', name: 'P', charId: 'office' }, { id: 'f0', name: 'Target', charId: 'duo' }];
  const rules = { healthMultiplier: 1.5, lives: 3, durationSec: 60 };
  const m = createMatch(setup, 9, 'harbor', rules);
  let s = stepMatch(m);
  assert.deepEqual(s.rules, rules);
  assert.equal(s.timeLeft, 60);
  assert.equal(s.players[0].maxHp, Math.round(getChar('office').hp * 1.5));
  assert.deepEqual([s.players[0].lives, s.players[0].maxLives], [3,3]);
  m.phase = 'fight';
  pin(m, [[0,0],[1.4,0]]);
  m.players[1].hp = 1;
  m.players[1].energy = 27;
  setPlayerInput(m, 'p', { ...makeInput(1), attack: true, actionMx: 1, actionMz: 0 });
  assert.ok(run(m, 85).some(e => e.t === 'respawn' && e.src === 'f0'));
  s = stepMatch(m);
  assert.equal(s.players[1].hp, Math.round(getChar('duo').hp * 1.5));
  assert.deepEqual([s.players[1].lives, s.players[1].maxLives, s.players[1].energy], [2,3,27]);
  assert.equal(createMatch(setup).timeLeftTicks, 90 * 30);
});

test('grounded chips arrive after 8s, rotate after pickup, can be spent once and reset next round', () => {
  const m = fixture('girl', 1, 'canyon');
  const chip = m.upgradePickups[0];
  run(m, 239, [[8,0],[-8,0]]);
  assert.equal(chip.active, false);
  const active = stepMatch(m);
  assert.equal(active.upgradePickups.filter(c => c.active).length, 1);
  pin(m, [[chip.x,chip.z,1.5],[-8,0]]);
  assert.equal(stepMatch(m).players[0].upgradeTokens, 0);
  pin(m, [[chip.x,chip.z],[-8,0]]);
  const pickup = stepMatch(m);
  assert.equal(pickup.players[0].upgradeTokens, 1);
  assert.ok(pickup.events.some(e => e.t === 'upgradeChip' && e.src === 'p'));
  assert.equal(upgradePlayerSkill(m, 'p', 'skill1'), true);
  assert.equal(upgradePlayerSkill(m, 'p', 'skill1'), false);
  assert.equal(upgradePlayerSkill(m, 'p', 'ult'), false);
  const upgraded = stepMatch(m);
  assert.deepEqual(upgraded.players[0].skillLevels, [2,1,1,1]);
  assert.equal(upgraded.players[0].upgradeTokens, 0);
  assert.ok(upgraded.events.some(e => e.t === 'upgrade' && e.slot === 'skill1'));
  run(m, 539, [[8,0],[-8,0]]);
  const rotated = m.upgradePickups.filter(c => c.active);
  assert.equal(rotated.length, 1);
  assert.notEqual(rotated[0].id, chip.id);
  assert.deepEqual(stepMatch(fixture()).players[0].skillLevels, [1,1,1,1]);
});

test('upgrade perks change confirmed-hit follow-ups, mark damage, guard timing and cleanses', () => {
  function slide(level, connected) {
    const m = fixture();
    m.players[0].skillLevels[0] = level;
    const pts = [[0,0],[connected ? 1.35 : 7,0]];
    pin(m, pts);
    setPlayerInput(m, 'p', { ...makeInput(1), s1: true, actionMx: 1, actionMz: 0 });
    run(m, 7, pts);
    assert.equal(m.players[0].act.phase, 'recover');
    setPlayerInput(m, 'p', { ...makeInput(2), dodge: true });
    return stepMatch(m).players[0].action;
  }
  assert.deepEqual([slide(1, true), slide(2, false), slide(2, true)], ['skill1','skill1','dodge']);

  const pts = [[0,0],[1.45,0]];
  const mark = fixture(); mark.players[0].skillLevels[1] = 2;
  setPlayerInput(mark, 'p', { ...makeInput(1), s2: true, actionMx: 1, actionMz: 0 });
  run(mark, 32, pts);
  assert.equal(mark.players[1].marked?.by, 'p');
  setPlayerInput(mark, 'p', { ...makeInput(2), attack: true, actionMx: 1, actionMz: 0 });
  const follow = run(mark, 3, pts).find(hit);
  assert.equal(mark.players[1].marked, null);
  assert.equal(follow.dmg, Math.round(getChar('girl').combo[0].dmg * 1.25));
  assert.equal(mark.players[1].hitstun, 0);

  const brace = fixture(); brace.players[0].skillLevels[2] = 2;
  setPlayerInput(brace, 'p', { ...makeInput(1), s3: true, actionMx: 1, actionMz: 0 });
  run(brace, 29, pts);
  assert.equal(stepMatch(brace).players[0].braced, true);
  setPlayerInput(brace, 'f0', { ...makeInput(1), attack: true, actionMx: -1, actionMz: 0 });
  run(brace, 6, pts);
  assert.equal(stepMatch(brace).players[0].braced, true, 'a basic cannot waste the brace');
  assert.equal(brace.players[0].hitstun, 0);
  setPlayerInput(brace, 'f0', { ...makeInput(2), s3: true, actionMx: -1, actionMz: 0 });
  const bracedHit = run(brace, 10, pts).find(e => e.t === 'hit' && e.src === 'f0');
  assert.ok(bracedHit, 'a genuine skill strike should consume brace');
  assert.equal(stepMatch(brace).players[0].braced, false);
  assert.equal(brace.players[0].hitstun, 0);

  const slow = (level) => {
    const m = fixture();
    const p = m.players[0];
    p.skillLevels[3] = level; p.energy = 100; p.slowT = 30; p.slowMul = 0.45;
    setPlayerInput(m, 'p', { ...makeInput(1), ult: true });
    return stepMatch(m).players[0].slow;
  };
  assert.deepEqual([slow(1), slow(2)], [0.45, 0]);
});
