import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const context = vm.createContext({});
const modules = new Map();
function source(url) {
  if (!modules.has(url.href)) modules.set(url.href, new vm.SourceTextModule(
    stripTypeScriptTypes(readFileSync(url, 'utf8'), { mode: 'transform' }), { context, identifier: url.href }));
  return modules.get(url.href);
}
async function load(file) {
  const module = source(new URL('../src/' + file, import.meta.url));
  if (module.status === 'unlinked') await module.link((id, m) => source(new URL(id.replace(/\.js$/, '.ts'), m.identifier)));
  if (module.status === 'linked') await module.evaluate();
  return module.namespace;
}

const { CHARS } = await load('shared/characters.ts');
const { getSkillMechanic } = await load('shared/skill-mechanics.ts');
const { sampleCombatMotion, combatMotionTiming, combatBiped, combatQuad } = await load('game/choreography.ts');
const { computePose } = await load('game/anim.ts');

function move(charId, action, skill, variant = 'base', lead = 0, actionTiming) {
  const a = { charId, action, skill, lead, comboIndex: 0, actT: 0, actDur: 0, time: 0, alive: true, actionTiming,
    loadout: variant === 'alt' ? ['alt','alt','alt'] : undefined };
  const timing = combatMotionTiming(a);
  a.actDur = timing.windup + timing.active + timing.recovery;
  const contact = timing.windup + timing.firstHit;
  return { a, timing, contact, at: actT => sampleCombatMotion({ ...a, actT }), body: actT => computePose({ ...a, actT }) };
}

const jointTracks = (actor, s) => actor === 'duo'
  ? [...combatQuad(s, false).paws, ...combatQuad(s, true).paws, ...combatQuad(s, false).head, ...combatQuad(s, true).head]
  : Object.values(combatBiped(s)).flat();
const delta = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

test('all 21 mechanic entries have a distinct articulated tell, strike and recovery', () => {
  const covered = new Set();
  let minimumLeadIn = Infinity, minimumContact = Infinity;
  for (const c of CHARS) {
    const actor = c.id;
    for (const [i, skill] of c.skills.entries()) {
      const base = move(actor, 'skill' + (i + 1), skill.id);
      const alt = move(actor, 'skill' + (i + 1), skill.id, 'alt');
      for (const [variant, clip] of [['base', base], ['alt', alt]]) {
        const id = getSkillMechanic(skill.id, variant).id;
        covered.add(id);
        const end = clip.at(clip.a.actDur), at = clip.at(clip.contact);
        const tell = clip.at(clip.timing.windup * .29);
        const recovery = clip.at(clip.a.actDur * .84);
        assert.equal(at.beat, 0, id);
        assert.equal(at.releaseAge, 0, id);
        assert.ok(clip.at(clip.contact - .2).releaseAge < 0, id);
        assert.equal(at.from, at.to, id);
        assert.equal(clip.at(clip.contact - .2).phase, 'anticipation', id + ' no premature contact');
        assert.ok(delta(jointTracks(actor, tell), jointTracks(actor, end)) > .35, id + ' articulated tell');
        assert.ok(delta(jointTracks(actor, recovery), jointTracks(actor, end)) > .13, id + ' active recovery');
      }
      minimumLeadIn = Math.min(minimumLeadIn, delta(jointTracks(actor, base.at(base.timing.windup * .29)), jointTracks(actor, alt.at(alt.timing.windup * .29))));
      minimumContact = Math.min(minimumContact, delta(jointTracks(actor, base.at(base.contact)), jointTracks(actor, alt.at(alt.contact))));
    }
    covered.add(getSkillMechanic(c.ult.id).id);
    const ult = move(c.id, 'ult', c.ult.id, 'base', 0, { windup: 8, active: 22, recovery: 8, firstHit: 3, repeat: 6, hits: 3 });
    const strikes = [ult.contact, ult.contact + 6, ult.contact + 12].map(tick => ult.at(tick));
    for (const [i, st] of strikes.entries()) {
      assert.equal(st.beat, i, c.id);
      assert.equal(st.releaseAge, 0, c.id);
      assert.equal(st.releaseIndex, i, c.id);
      const before = ult.at(ult.contact + 6 * i - .25);
      assert.equal(before.releaseIndex, Math.max(0, i - 1), c.id);
      assert.equal(before.releaseAge, i ? 5.75 : -.25, c.id);
      assert.equal(st.from, st.to, c.id);
      for (const earlier of strikes.slice(0, i))
        assert.ok(delta(jointTracks(actor, st), jointTracks(actor, earlier)) > .50, actor + ' separated ult beat alphabets');
    }
    assert.equal(ult.at(ult.a.actDur).beat, 2, c.id);
  }
  assert.equal(covered.size, 21);
  assert.ok(minimumLeadIn > .43 && minimumContact > .5, `${minimumLeadIn.toFixed(2)} / ${minimumContact.toFixed(2)}`);
});

test('low switchback and rising air brake never borrow each other’s silhouette', () => {
  const [slide, turn, breakHook, trip, kick, airBrake] = [1,2,3].flatMap(slot =>
    ['base','alt'].map(v => move('girl', 'skill'+slot, 'girl_s'+slot, v)));
  const at = m => combatBiped(m.at(m.contact));
  assert.ok(slide.body(slide.contact).y < -.15 && kick.body(kick.contact).y > .12, 'forward crouch vs rising leg');
  assert.ok(at(kick).legR[0] < -1.45 && at(airBrake).legL[0] < -1.25 && at(airBrake).legR[1] > .8);
  assert.ok(trip.body(trip.contact).y - breakHook.body(breakHook.contact).y < -.08, 'trip passes visibly lower than the guard breaker');
  assert.ok(at(trip).right[1] > .5, 'right arm draws a low sweeping arc');
  const settle = turn.body(turn.contact + (turn.a.actDur - turn.contact) * .65);
  assert.ok(settle.rotY - turn.body(turn.contact).rotY > .55, 'alternate slide recovers into a counter-turn, not a replay in reverse');
});

test('office overhand toss and two-paw pulse share no cast silhouette and keep the seat planted', () => {
  const lob = move('office','skill3','office_s3'), pulse = move('office','skill3','office_s3','alt');
  const up = combatBiped(lob.at(lob.contact)), forward = combatBiped(pulse.at(pulse.contact));
  assert.ok(up.right[0] < -1.8 && up.left[0] > -.45 && up.head[0] < -.2);
  assert.ok(Math.abs(forward.left[0] - forward.right[0]) < .22 && forward.head[0] > .2);
  for (const clip of [lob,pulse]) for (let tick = 0; tick <= clip.a.actDur; tick += .2) {
    const s = combatBiped(clip.at(tick));
    assert.ok(s.legL[0] < -1.2 && s.legR[0] < -1.2 && s.legL[1] > 1.4 && s.legR[1] > 1.4);
    assert.ok(clip.body(tick).y < .06);
  }
});

test('a recovered dodge or hit catches weight across the body rather than rewinding', () => {
  const s = { charId:'girl', skill:'', comboIndex:0, actDur:12, alive:true, time:0 };
  const pose = (action, actT) => computePose({ ...s, action, actT });
  assert.ok(pose('hit',0).rotZ > .14 && pose('hit',7.2).rotZ < -.14);
  assert.ok(pose('dodge',5.76).x < -.12 && pose('dodge',9.31).x > .04);
  for (const action of ['hit','dodge']) {
    assert.ok(Math.hypot(pose(action,12).x, pose(action,12).y, pose(action,12).z) < 1e-8);
    for (let tick = 0; tick < 12; tick += .13) {
      const a = pose(action,tick), b = pose(action,tick+1e-6);
      assert.ok(Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z) < .00001);
    }
  }
});
