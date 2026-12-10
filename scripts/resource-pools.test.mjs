import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const dist = process.env.FB_TEST_DIST
  ? pathToFileURL(join(process.env.FB_TEST_DIST, 'src', 'shared') + '/')
  : new URL('../dist-server/src/shared/', import.meta.url);
const { MANA_MAX, MANA_REGEN_DELAY_SEC, MANA_REGEN_PER_SEC, STAMINA_MAX,
  STAMINA_REARM, TICK_RATE, ULT_COST } = await import(new URL('constants.js', dist));
const { BotBrain } = await import(new URL('bot.js', dist));
const { createMatch, setPlayerInput, stepMatch, snapshotForArenaViewer } = await import(new URL('sim.js', dist));
const { makeInput } = await import(new URL('protocol.js', dist));
const { groundHeight } = await import(new URL('stages.js', dist));

function fixture(charId = 'office', loadout = ['base', 'base', 'base'], stage = 'harbor') {
  const m = createMatch([{ id: 'p', charId, name: 'Player', loadout, bot: true },
    { id: 'q', charId: 'girl', name: 'Rival' }], 43, stage, undefined, false);
  m.phase = 'fight';
  for (const [i,p] of m.players.entries()) {
    const x = i ? 4 : 0;
    p.pos = { x, z: 0, y: groundHeight(m.stage, x, 0) };
    p.face = i ? -Math.PI / 2 : Math.PI / 2;
    p.invuln = 0;
  }
  return m;
}

const press = (m, seq, buttons) => setPlayerInput(m, 'p', makeInput(seq, buttons));
const cast = snap => snap.events.find(e => e.t === 'cast' && e.src === 'p');
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

test('initial and JSON-wire snapshots carry capped mana, separate sprint stamina and the equipped blue costs', () => {
  const m = fixture('office', ['alt', 'base', 'alt']);
  const snap = stepMatch(m);
  const p = JSON.parse(JSON.stringify(snapshotForArenaViewer(m, snap, 'p'))).players[0];
  assert.equal(p.mana, MANA_MAX);
  assert.equal(p.maxMana, MANA_MAX);
  assert.equal(p.stamina, STAMINA_MAX);
  assert.deepEqual(p.skillManaCosts, [15,16,24]);
  assert.equal(p.ultManaCost, 32);
  assert.equal(p.energy, 0, 'ult rage is distinct from blue');
});

test('full stamina cannot pay for a skill, and a missed blue-cost tap is not queued for later', () => {
  const m = fixture('office', ['base', 'alt', 'base']), p = m.players[0];
  const cost = p.kit.skills[1].manaCost;
  p.mana = cost - .1;
  press(m, 1, { s2: true, aimX: 2, aimZ: .4 });
  assert.equal(p.input.ready('s2', m.worldTick), false);
  // Deliberately cross the threshold on this tick before the dispatch; the old tap must not execute.
  const denied = stepMatch(m);
  assert.equal(cast(denied), undefined);
  assert.ok(p.mana > cost);
  assert.equal(p.cd[1], 0);
  assert.equal(p.stamina, STAMINA_MAX);

  // Cost equality including floating-point roundoff: no negative mana or double spend.
  p.mana = cost - 5e-10;
  p.manaDelay = 2;
  p.stamina = 0;
  p.staminaDelay = 60;
  press(m, 2, { s2: true, aimX: 2, aimZ: .4 });
  const allowed = stepMatch(m);
  assert.equal(cast(allowed)?.skill, 'office_s2');
  assert.equal(allowed.players[0].mana, 0);
  assert.equal(p.stamina, 0, 'out of sprint stamina is not out of blue');
  assert.ok(p.cd[1] > 0);
});

test('mana regeneration has its own world timer and is unchanged by sprinting or walking', () => {
  const modes = [{}, { mx: .65 }, { mx: 1, dash: true }];
  for (const movement of modes) {
    const m = fixture(), p = m.players[0];
    p.mana = 40;
    press(m, 1, { s2: true, aimX: 2, aimZ: 0 });
    assert.ok(cast(stepMatch(m)));
    const afterCast = p.mana;
    press(m, 2, movement);
    for (let i = 0; i < Math.round(MANA_REGEN_DELAY_SEC*TICK_RATE); i++) stepMatch(m);
    assert.equal(p.mana, afterCast);
    stepMatch(m);
    close(p.mana, afterCast + MANA_REGEN_PER_SEC/TICK_RATE);
    p.mana = p.maxMana - .1;
    stepMatch(m);
    assert.equal(p.mana, p.maxMana);
  }
  const m = fixture(), p = m.players[0];
  p.mana = 0;
  press(m, 1, { mx: -1, dash: true });
  const sprint = stepMatch(m).players[0];
  assert.equal(sprint.action, 'dash');
  assert.ok(sprint.stamina < STAMINA_MAX);
  close(sprint.mana, MANA_REGEN_PER_SEC/TICK_RATE);
});

test('empty sprint meter walks with a held stick; walking and regeneration cannot drain blue', () => {
  const m = fixture(), p = m.players[0];
  p.stamina = .2;
  p.mana = 45;
  p.manaDelay = 100;
  press(m, 1, { mx: -1, dash: true });
  const exhausted = stepMatch(m).players[0];
  assert.equal(exhausted.stamina, 0);
  assert.equal(exhausted.sprintLocked, true);
  assert.equal(exhausted.action, 'run');
  assert.equal(exhausted.mana, 45);
  assert.ok(exhausted.x < -.04);
  p.stamina = STAMINA_REARM + .1;
  assert.equal(stepMatch(m).players[0].sprintLocked, true, 'holding does not retrigger');
  press(m, 2, { mx: -.5, dash: false });
  assert.equal(stepMatch(m).players[0].sprintLocked, false);
  press(m, 3, { mx: -1, dash: true });
  assert.equal(stepMatch(m).players[0].action, 'dash');
  assert.equal(p.mana, 45);
});

test('ultimate needs both rage and blue, does not drain sprint stamina, and cannot fire from an unaffordable input', () => {
  const m = fixture(), p = m.players[0], cost = p.kit.ult.manaCost;
  p.energy = ULT_COST;
  p.mana = cost - .1;
  press(m, 1, { ult: true });
  assert.equal(p.input.ready('ult', m.worldTick), false);
  assert.equal(stepMatch(m).cinematic, undefined);
  assert.equal(p.energy, ULT_COST);
  assert.equal(stepMatch(m).cinematic, undefined, 'regen did not turn rejected intent into a delayed ult');
  p.energy = ULT_COST - 1;
  p.mana = cost;
  p.manaDelay = 2;
  press(m, 2, { ult: true });
  assert.equal(stepMatch(m).cinematic, undefined);
  assert.equal(p.mana, cost);
  p.energy = ULT_COST;
  press(m, 3, { ult: true });
  const snap = stepMatch(m);
  assert.equal(snap.cinematic?.ownerId, 'p');
  assert.equal(snap.players[0].mana, 0);
  assert.equal(snap.players[0].stamina, STAMINA_MAX);
  assert.equal(p.energy, 0);
});

test('bot consults exactly the same blue pool even when its sprint stamina is empty', t => {
  t.mock.method(Math, 'random', () => .1);
  const m = fixture(), p = m.players[0];
  p.cd = [100, 0, 100];
  p.mana = .5;
  assert.equal(new BotBrain('p').update(m).s2, false);
  p.mana = p.kit.skills[1].manaCost;
  p.manaDelay = 2;
  p.stamina = 0;
  p.staminaDelay = 50;
  const frame = new BotBrain('p').update(m);
  assert.equal(frame.s2, true);
  setPlayerInput(m, 'p', frame);
  assert.equal(cast(stepMatch(m))?.skill, 'office_s2');
  assert.equal(p.mana, 0);
  assert.equal(p.stamina, 0);
});

test('regular stock restores both pools; a feather revive keeps mana and its delayed regen', () => {
  for (const feather of [false,true]) {
    const m = fixture('office', undefined, 'canyon'), p = m.players[0];
    p.mana = 27;
    p.manaDelay = 12;
    p.stamina = 21;
    p.staminaDelay = 40;
    m.world.players.set(p.id, { revive: feather, buffUntil: 0, wardUntil: 0, revealUntil: 0, lavaSince: 0, lavaNextHit: 0, healing: false });
    p.pos.x = Math.max(...m.stage.boundary.map(q => q.x)) + 2;
    p.velX = 50;
    let snap = stepMatch(m);
    assert.equal(snap.players[0].alive, false);
    assert.equal(p.mana, 27);
    for (let i = 0; i < 80 && !snap.players[0].alive; i++) snap = stepMatch(m);
    assert.ok(snap.players[0].alive);
    assert.equal(snap.players[0].mana, feather ? 27 : MANA_MAX);
    assert.equal(p.manaDelay, feather ? 11 : 0);
    if (feather) assert.ok(p.stamina >= 21 && p.stamina < 22);
    else assert.equal(p.stamina, STAMINA_MAX);
  }
});


test('a sprint input spends stamina only on the frame actual sprinting occurs, not while a skill owns motion', () => {
  const m = fixture(), p = m.players[0];
  press(m, 1, { mx: -1, dash: true });
  const initial = stepMatch(m).players[0];
  assert.equal(initial.action, 'dash');
  const before = p.stamina;
  press(m, 2, { mx: -1, dash: true, s2: true, aimX: -2, aimZ: 0 });
  const skill = stepMatch(m);
  assert.equal(cast(skill)?.skill, 'office_s2');
  assert.equal(skill.players[0].action, 'skill2');
  assert.equal(skill.players[0].stamina, before, 'the cast frame was not a sprint frame');
  assert.equal(skill.players[0].mana, MANA_MAX - p.kit.skills[1].manaCost);
  let resumed;
  for (let i = 0; i < 30; i++) {
    const s = stepMatch(m).players[0];
    if (s.action === 'dash') {
      resumed = s;
      break;
    }
    assert.ok(s.stamina >= before, 'non-sprint frames never debit stamina');
  }
  assert.ok(resumed?.stamina < before, 'continued sprint input resumes the true sprint debit');
});
