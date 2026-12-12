import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { normalizeMatchRules } from '../src/shared/rules.ts';
import { getUtility, normalizeUtilityId } from '../src/shared/utility.ts';
import * as stages from '../src/shared/stages.ts';
async function loadTs(file, globals = {}, modules = {}) {
  const source = stripTypeScriptTypes(readFileSync(new URL(file, import.meta.url), 'utf8'), { mode: 'transform' });
  const context = vm.createContext(globals);
  const mod = new vm.SourceTextModule(source, {
    context,
    identifier: file,
    initializeImportMeta: (meta) => { meta.env = { BASE_URL: '/' }; },
  });
  await mod.link((id) => {
    const values = modules[id];
    assert.ok(values, `unexpected import: ${id}`);
    return new vm.SyntheticModule(Object.keys(values), function expose() {
      for (const [name, value] of Object.entries(values)) this.setExport(name, value);
    }, { context });
  });
  await mod.evaluate();
  return mod.namespace;
}

const castReadiness = await loadTs('../src/game/cast-readiness.ts', {}, {
  '../shared/constants.js': { MANA_MAX: 100, ULT_COST: 100 },
});
const skillTargetImports = {
  '../shared/skill-mechanics.js': await loadTs('../src/shared/skill-mechanics.ts'),
  '../shared/skill-targeting.js': await loadTs('../src/shared/skill-targeting.ts', {}, { './stages.js': stages }),
};

async function mockAssets() {
  const attempts = [];
  const timers = new Map();
  let timer = 0, now = 0;
  const deadlines = new Map();
  let streamedFixture;
  class Loader {
    register() { return this; }
    async parseAsync(bytes) { return bytes.fixture ?? streamedFixture; }
  }
  const standby = await loadTs('../src/game/model-standby.ts', {}, { three: THREE });
  const { Assets, disposeModelInstance } = await loadTs('../src/game/assets.ts', {
    AbortController,
    console: { warn() {} },
    fetch: (url, options) => new Promise((resolve, reject) => {
      attempts.push({
        url, options, timer,
        success: (fixture) => {
          const bytes = new ArrayBuffer(20), h = new DataView(bytes);
          h.setUint32(0, 0x46546c67, true);
          h.setUint32(4, 2, true);
          h.setUint32(8, 20, true);
          bytes.fixture = fixture;
          resolve({ ok: true, arrayBuffer: async () => bytes });
        },
        stream: (fixture, status = 200) => {
          streamedFixture = fixture;
          let sender;
          const body = new ReadableStream({ start(c) { sender = c; } });
          resolve({ ok: true, status, body, headers: { get: () => '7' } });
          return sender;
        },
        wrong: () => resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(40) }),
        error: () => reject(new Error('network')),
      });
    }),
    window: { setTimeout: (fn, ms) => { timers.set(++timer, fn); deadlines.set(timer, now + ms); return timer; } },
    clearTimeout: (id) => { deadlines.delete(id); timers.delete(id); },
  }, {
    three: THREE,
    'three/addons/loaders/GLTFLoader.js': { GLTFLoader: Loader },
    'three/addons/utils/SkeletonUtils.js': { clone: cloneSkinned },
    './rig.js': { buildAutoRig: () => {} },
    './humanRig.js': { humanBonesFromSkeleton: () => {} },
    './tripoRig.js': { buildTripoRig: () => {}, completeWhiteCatHindRig: () => false },
    './model-standby.js': standby,
  });
  const advance = async ms => {
    const end = now + ms;
    for (let n = 0; n < 100; n++) {
      const next = [...deadlines].filter(([, time]) => time <= end).sort((a, b) => a[1] - b[1])[0];
      if (!next) { now = end; return; }
      const [id, time] = next;
      const run = timers.get(id);
      timers.delete(id); deadlines.delete(id); now = time;
      run();
      await settle();
    }
    assert.fail('too many timers');
  };
  return { assets: new Assets(), disposeModelInstance, attempts, timers, advance };
}

function loadControls() {
  return loadTs('../src/game/input.ts', {}, {
    three: THREE,
    './cast-readiness.js': castReadiness,
    ...skillTargetImports,
    '../shared/utility.js': { getUtility },
    '../shared/characters.js': { getChar: () => null },
    '../shared/loadouts.js': { DEFAULT_SKILL_LOADOUT: ['base', 'base', 'base'], resolveLoadout: () => null },
    '../shared/constants.js': { DODGE_RECHARGE_SEC: 1, TICK_RATE: 30 },
    '../shared/input-stream.js': { ACTION_BUFFER_TICKS: 8 },
    '../shared/stages.js': stages,
  });
}

test('hitstun rejects a basic tap but preserves movement and charging after recovery', async () => {
  const { TouchInput } = await loadControls();
  const input = Object.create(TouchInput.prototype);
  const tips = [];
  Object.assign(input, { enabled: true, pending: [], keys: new Set(), dirX: 1, dirZ: 0, mag: 1, dash: false,
    hitStunned: true, utilityReady: true, showTip: text => tips.push(text) });
  assert.equal(input.canPress('attack', true), true);
  input.fire('attack');
  input.fire('charge');
  assert.deepEqual(tips, ['受击硬直', '受击硬直']);
  assert.equal(input.hasPendingPress, false);
  assert.equal(input.canPress('utility'), true);
  assert.equal(input.buildFrame(1).mx, 1);
  input.hitStunned = false;
  assert.equal(input.buildFrame(2).attack, false);
  input.fire('charge');
  assert.equal(input.buildFrame(3).charge, true);
});

test('overdrag remains saturated and short button presses retain their own direction and aim', async () => {
  const { TouchInput, stickVector } = await loadControls();
  for (const span of [56, 70, 112, 168]) {
    const drag = stickVector(span, 0);
    assert.equal(drag.dash, true);
    assert.ok(Math.abs(drag.x - 1) < 1e-9);
  }
  assert.ok(stickVector(8, 0).x < stickVector(32, 0).x);
  assert.equal(stickVector(0, 0).x, 0);
  const input = Object.create(TouchInput.prototype);
  Object.assign(input, { enabled: true, pending: [], keys: new Set(), dirX: 1, dirZ: 0, mag: 1, dash: false });
  input.fire('dodge');
  input.dirX = 0; input.dirZ = -1;
  input.fire('s2', new THREE.Vector3(7, 0, 4));
  const first = input.buildFrame(1), second = input.buildFrame(2), third = input.buildFrame(3);
  assert.equal(first.dodge, true);
  assert.deepEqual([first.mx, first.mz, first.actionMx, first.actionMz], [0, -1, 1, 0]);
  assert.deepEqual([second.s2, second.actionMx, second.actionMz, second.aimX, second.aimZ], [true, 0, -1, 7, 4]);
  assert.equal(third.dodge || third.s2 || input.hasPendingPress, false);
});

test('high RTT keeps only unconfirmed windups alive until the next authoritative snapshot', async () => {
  const { previewTimeoutSeconds, previewActionTime } = await loadTs('../src/game/motion.ts');
  for (const latency of [0, undefined, -1, 65, NaN, Infinity]) {
    assert.equal(previewTimeoutSeconds('attack', 10, latency), .24);
  }
  assert.equal(previewTimeoutSeconds('dodge', 9, 300), .24);
  assert.equal(previewTimeoutSeconds('dodge', 4, 300), 4 / 30);
  for (const action of ['attack', 'skill1', 'skill2', 'skill3', 'ult']) {
    const end = previewTimeoutSeconds(action, 7, 230);
    assert.ok(end > .33 && end < .4, action + ' must bridge the observed 330 ms acknowledgement');
    assert.ok(previewActionTime(end * 30, 3) < 3);
    assert.ok(previewTimeoutSeconds(action, 45, 1400) <= .5, 'lost connection must release the preview');
  }
});

test('waiting for an acknowledgement keeps predicted strikes in motion before contact', async () => {
  const { previewActionTime } = await loadTs('../src/game/motion.ts');
  assert.equal(previewActionTime(-1, 3), 0);
  assert.equal(previewActionTime(1, 3), 1);
  assert.equal(previewActionTime(7, null), 7);
  for (const contact of [2, 3, 5, 14]) {
    let previous = 0;
    for (let frame = 1; frame <= 15; frame++) {
      const next = previewActionTime(frame / 2, contact);
      assert.ok(next > previous && next < contact, 'prediction cannot strike or freeze');
      previous = next;
    }
  }
});

test('displayed action timeline keeps skill identity and gait advances only when travelling', async () => {
  const { sameAction, continueActionTime, sampleAction, advanceStride, turnStep, strikePose, travelStride } = await loadTs('../src/game/motion.ts');
  const action = { action: 'skill1', skill: 'girl_s1', actionSeq: 12, actT: 4, actDur: 14 };
  const ack = { ...action, actT: 2 };
  assert.equal(continueActionTime(action, { ...ack, actionCastId: 101 }), 4);
  assert.equal(sameAction({ ...action, actionCastId: 101 }, { ...ack, actionCastId: 102 }), false);
  assert.equal(continueActionTime(action, { ...ack, actionSeq: 13 }), 2);
  assert.equal(sampleAction(action, { ...action, actT: 5 }, 0.75).actT, 4.75);
  assert.equal(sameAction(action, { ...ack, skill: '' }), false);
  const starts = advanceStride({ phase: 0, speed: 0 }, 0.07, 1 / 60, true, false);
  assert.ok(starts.phase > 0 && starts.speed > 0);
  const wall = advanceStride(starts, 0, 1 / 60, true, false);
  assert.equal(wall.phase, starts.phase);
  assert.ok(wall.speed < starts.speed);
  assert.equal(advanceStride(wall, 3, 1 / 60, true, false).phase, wall.phase);
  assert.equal(travelStride(Math.PI / 2, 0).step, 0);
  assert.ok(travelStride(Math.PI / 2, 4.5).step > .99);
  assert.ok(travelStride(Math.PI * 1.5, 4.5).step < -.99);
  assert.ok(turnStep(0, Math.PI, 1 / 60, 36) <= .5, 'a cast facing switch never snaps 180°');
  assert.ok(turnStep(Math.PI - 0.1, -Math.PI + 0.15, 1 / 60) > Math.PI - 0.1);
  assert.equal(strikePose(2, 7, 2, 2).load, 1);
  assert.equal(strikePose(3, 7, 2, 2).strike, 1);
  assert.equal(strikePose(7, 7, 2, 2).strike, 0);
});

async function loadChoreography() {
  const mechanics = await loadTs('../src/shared/skill-mechanics.ts');
  const chars = await loadTs('../src/shared/characters.ts', {}, { './skill-mechanics.js': mechanics });
  const loadouts = await loadTs('../src/shared/loadouts.ts', {}, { './characters.js': chars, './skill-mechanics.js': mechanics });
  const choreography = await loadTs('../src/game/choreography.ts', {}, {
    '../shared/characters.js': chars,
    '../shared/loadouts.js': loadouts,
    './moves-duo.js': await loadTs('../src/game/moves-duo.ts'),
    './moves-office.js': await loadTs('../src/game/moves-office.ts'),
    './moves-girl.js': await loadTs('../src/game/moves-girl.ts'),
    './utility-moves.js': await loadTs('../src/game/utility-moves.ts'),
  });
  return { chars, choreography };
}

test('all 27 authored clips follow active timing and return without a pose jump', async () => {
  const { chars, choreography } = await loadChoreography();
  const { computePose } = await loadTs('../src/game/anim.ts', {}, { './choreography.js': choreography });
  for (const ch of chars.CHARS) {
    const moves = [
      ...ch.combo.map((_, i) => ['attack', 'combo' + (i + 1), i + 1]),
      ['attack', 'charge', 4],
      ...ch.skills.map((s, i) => ['skill' + (i + 1), s.id, 1]),
      ['ult', ch.ult.id, 1],
    ];
    const signatures = new Set();
    for (const [action, skill, comboIndex] of moves) {
      const base = { charId: ch.id, action, skill, comboIndex, time: 0, actT: 0, actDur: 0, alive: true };
      const timing = choreography.combatMotionTiming(base);
      base.actDur = timing.windup + timing.active + timing.recovery;
      const center = (time) => computePose({ ...base, actT: time });
      const atContact = timing.windup + timing.firstHit;
      const reading = center(atContact);
      signatures.add(JSON.stringify([reading.x, reading.y, reading.z, reading.rotX, reading.rotY, reading.rotZ]));
      for (const pivot of [.71 * timing.windup, atContact, timing.windup + .86 * timing.active]) {
        const before = center(pivot - .000001), after = center(pivot + .000001);
        assert.ok(Math.hypot(after.x-before.x, after.y-before.y, after.z-before.z) < .0001, skill);
        assert.ok(Math.hypot(after.rotX-before.rotX, after.rotY-before.rotY, after.rotZ-before.rotZ) < .0001, skill);
      }
      const end = center(base.actDur);
      assert.ok(Math.abs(end.x) + Math.abs(end.y) + Math.abs(end.z) < .0001, skill);
      assert.ok(Math.abs(Math.sin(end.rotY)) < .0001, skill);
      if (ch.id === 'office') assert.ok(Math.max(reading.y, center(atContact + 1).y) < .07, skill);
      if (action.startsWith('skill') && timing.windup > 2) {
        const linked = choreography.combatMotionTiming({ ...base, actDur: base.actDur - 1 });
        assert.equal(linked.windup, timing.windup - 1);
      }
    }
    assert.equal(signatures.size, moves.length, ch.id);
  }
});

test('alternate abilities retain their family motion and use the equipped timing instead of base timing', async () => {
  const { choreography } = await loadChoreography();
  const a = { charId: 'girl', action: 'skill1', skill: 'girl_s1', comboIndex: 1, actT: 0, actDur: 0, alive: true };
  const base = choreography.combatMotionTiming(a);
  const variant = { ...a, loadout: ['alt', 'base', 'base'] };
  const alt = choreography.combatMotionTiming(variant);
  assert.equal(alt.slot, base.slot);
  assert.ok(alt.active < base.active && alt.recovery < base.recovery);
  const frame = choreography.sampleCombatMotion({ ...variant, actT: alt.windup + alt.firstHit, actDur: alt.windup + alt.active + alt.recovery });
  const pose = choreography.combatBiped(frame);
  const original = choreography.sampleCombatMotion({ ...a, actT: base.windup + base.firstHit, actDur: base.windup + base.active + base.recovery });
  const mainLeg = choreography.combatBiped(original);
  const baseLeadsLeft = mainLeg.legL[0] < mainLeg.legR[0];
  const altLeadsLeft = pose.legL[0] < pose.legR[0];
  const body = { sx: 1, sy: 1, sz: 1 };
  choreography.combatBody(frame, body);
  assert.ok(body.y < -.14, 'turnback remains a low slide');
  assert.ok(Math.min(pose.legL[0],pose.legR[0]) < -.80 && (altLeadsLeft ? pose.legR[1] : pose.legL[1]) > 1.10,
    'extended leg and opposite folded knee must both read');
  assert.notEqual(altLeadsLeft,baseLeadsLeft,'the switchback changes the support leg');
});

test('the nine equipped alternatives change the contact silhouette, not just frame speed', async () => {
  const { chars, choreography } = await loadChoreography();
  const { computePose } = await loadTs('../src/game/anim.ts', {}, { './choreography.js': choreography });
  for (const c of chars.CHARS) {
    for (const [i, s] of c.skills.entries()) {
      const loadout = ['base', 'base', 'base'];
      loadout[i] = 'alt';
      const first = { charId: c.id, action: 'skill' + (i + 1), skill: s.id, loadout: undefined,
        comboIndex: 1, actT: 0, actDur: 0, alive: true };
      const sampled = [first, { ...first, loadout }].map(input => {
        const timing = choreography.combatMotionTiming(input);
        const motion = choreography.sampleCombatMotion({ ...input, actT: timing.windup + timing.firstHit });
        assert.equal(motion.phase, 'contact', s.id);
        return [computePose({ ...input, motion }),
          c.id === 'duo' ? choreography.combatQuad(motion, false) : choreography.combatBiped(motion)];
      });
      assert.notDeepEqual(sampled[0][0], sampled[1][0], s.id);
      assert.notDeepEqual(sampled[0][1], sampled[1][1], s.id);
    }
  }
});

test('server contact beats are exact, capped at scheduled hits and stay continuous', async () => {
  const { choreography } = await loadChoreography();
  const a = { action: 'ult', skill: 'girl_ult', charId: 'girl', comboIndex: 1, alive: true,
    actDur: 31, actionTiming: { windup: 4, active: 22, recovery: 5, firstHit: 5, repeat: 6, hits: 2 } };
  const pose = at => choreography.sampleCombatMotion({ ...a, actT: at });
  for (const [tick, beat] of [[9, 0], [15, 1]]) {
    const current = pose(tick);
    assert.equal(current.phase, 'contact');
    assert.equal(current.beat, beat);
    assert.ok(Math.abs(choreography.combatBiped(pose(tick - .00001)).right[0]
      - choreography.combatBiped(current).right[0]) < 0.0001);
  }
  assert.notDeepEqual(choreography.combatBiped(pose(9)), choreography.combatBiped(pose(15)));
  assert.equal(pose(21).beat, 1, 'no third contact after the server hit cap');
  assert.equal(pose(31).phase, 'recovery');
});

test('guard, brace, evade and flinch have separate readable silhouettes on all characters', async () => {
  const { chars, choreography } = await loadChoreography();
  const { computePose } = await loadTs('../src/game/anim.ts', {}, { './choreography.js': choreography });
  for (const c of chars.CHARS) {
    const signatures = ['guard', 'brace', 'dodge', 'hit', 'stun'].map(kind => {
      const input = { action: kind === 'brace' ? 'guard' : kind, braced: kind === 'brace', charId: c.id,
        comboIndex: 1, skill: '', actT: kind === 'hit' ? 1 : 6, actDur: 12, time: 0, alive: true };
      const p = computePose(input);
      return JSON.stringify([p.x, p.y, p.z, p.rotX, p.rotY, p.rotZ]);
    });
    assert.equal(new Set(signatures).size, signatures.length, c.id);
  }
});

test('the office caster base stays upright as the clearly separate seat turns', async () => {
  const { createOfficeChair, keepChairCastersUpright, poseOfficeTablet } = await loadTs('../src/game/model-standby.ts', {},
    { three: THREE });
  const chair = createOfficeChair(1.38, new THREE.Texture());
  const body = new THREE.Group();
  body.add(chair.base, chair.swivel);
  body.position.set(.04, .04, -.12);
  body.rotation.set(.14, 1.17, -.12);
  keepChairCastersUpright(chair, body, true);
  body.updateMatrixWorld(true);
  const ident = new THREE.Quaternion();
  assert.ok(chair.base.getWorldQuaternion(new THREE.Quaternion()).angleTo(ident) < .0001);
  assert.ok(chair.swivel.getWorldQuaternion(new THREE.Quaternion()).angleTo(ident) > 1);
  assert.ok(Math.abs(chair.base.getWorldPosition(new THREE.Vector3()).y) < .0001);
  const lower = new THREE.Box3().setFromObject(chair.base);
  const upper = new THREE.Box3().setFromObject(chair.swivel);
  assert.ok(lower.min.y > -.008 && lower.min.y < .008);
  assert.ok(upper.max.y > 1.05 && lower.max.y > .31 && lower.max.y < .40, 'distinct casters, column and a tall backrest');
  assert.equal(chair.tablet.parent, chair.swivel);
  assert.ok(chair.tablet.position.z > .30, 'tablet held in front at rest');
  poseOfficeTablet(chair, true, .18);
  assert.ok(chair.tablet.position.x < -.39 && Math.abs(chair.tablet.position.z) < .04, 'slate moves into a side sleeve for attacks');
  poseOfficeTablet(chair, false, .35);
  assert.ok(chair.tablet.position.z > .30, 'tablet returns after fighting');
});

test('duo wind-up and follow-through drive actual cat and dog bones without hiding either pet', async () => {
  const { choreography } = await loadChoreography();
  const { buildTripoRig, poseTripoRig } = await loadTs('../src/game/tripoRig.ts', {}, {
    three: THREE, './choreography.js': choreography, './motion.js': await loadTs('../src/game/motion.ts'),
  });
  const { computePose } = await loadTs('../src/game/anim.ts', {}, { './choreography.js': choreography });
  function actualRig(filename) {
    const bytes = readFileSync(new URL('../public/assets/models/' + filename, import.meta.url));
    const data = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
    const nodes = data.nodes.map(n => {
      const b = new THREE.Bone();
      b.name = n.name || '';
      if (n.translation) b.position.fromArray(n.translation);
      if (n.rotation) b.quaternion.fromArray(n.rotation);
      if (n.scale) b.scale.fromArray(n.scale);
      return b;
    });
    data.nodes.forEach((node, i) => { for (const child of node.children ?? []) nodes[i].add(nodes[child]); });
    const wrapper = new THREE.Group();
    for (const i of data.scenes[0].nodes) wrapper.add(nodes[i]);
    return buildTripoRig(new THREE.Skeleton(data.skins[0].joints.map(i => nodes[i])), wrapper);
  }
  const cat = actualRig('rigged_white_cat.glb');
  const dog = actualRig('rigged_yellow_dog.glb');
  const a = { action: 'skill2', charId: 'duo', skill: 'duo_s2', comboIndex: 1, actT: 0, actDur: 0, time: 0, lead: 0, alive: true };
  const timing = choreography.combatMotionTiming(a);
  const prep = { ...a, actT: timing.windup * .64 };
  const strike = { ...a, actT: timing.windup + timing.firstHit };
  poseTripoRig(cat, prep);
  poseTripoRig(dog, { ...prep, isSub: true });
  const cq = cat.fl0.quaternion.clone();
  const dogFore = dog.fl0.quaternion.clone(), dogRear = dog.bl0.quaternion.clone();
  poseTripoRig(cat, strike);
  poseTripoRig(dog, { ...strike, isSub: true });
  const catContact = cq.angleTo(cat.fl0.quaternion);
  const dogBrace = dogRear.angleTo(dog.bl0.quaternion);
  assert.ok(catContact > .70, 'white cat drives the front paw at release');
  assert.ok(dogBrace > .42 && dogBrace > dogFore.angleTo(dog.fl0.quaternion),
    'the assisting dog releases its rear-leg load instead of throwing both paws');
  const pose = computePose(strike);
  assert.ok(pose.subVisible && pose.subScale > .90 && pose.subX <= -.47);
  assert.ok(pose.subZ < computePose(prep).subZ && pose.z > computePose(prep).z + .14,
    'white cat goes forward while the ground assist stays behind it');
});

test('the selected white-cat skin has two independent rear thigh and calf chains while mesh and bind pose are preserved', async () => {
  const { choreography } = await loadChoreography();
  const { buildTripoRig, completeWhiteCatHindRig, poseTripoRig } = await loadTs('../src/game/tripoRig.ts', {}, {
    three: THREE, './choreography.js': choreography, './motion.js': await loadTs('../src/game/motion.ts'),
  });
  const source = readFileSync(new URL('../public/assets/models/rigged_white_cat.glb', import.meta.url));
  const jsonLength = source.readUInt32LE(12);
  const data = JSON.parse(source.subarray(20, 20 + jsonLength));
  // Node has no JPEG DOM decoder. Use the actual GLB skin and mesh with only
  // references to the unchanged embedded JPEG removed in an in-memory fixture.
  data.textures = [];
  data.images = [];
  for (const mat of data.materials) delete mat.pbrMetallicRoughness.baseColorTexture;
  const json = Buffer.from(JSON.stringify(data));
  const size = (json.length + 3) & ~3;
  const binary = source.subarray(20 + jsonLength);
  const fixture = Buffer.alloc(size + 20 + binary.length, 0x20);
  source.copy(fixture, 0, 0, 20);
  fixture.writeUInt32LE(fixture.length, 8);
  fixture.writeUInt32LE(size, 12);
  json.copy(fixture, 20);
  binary.copy(fixture, size + 20);
  const gltf = await new GLTFLoader().parseAsync(fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.byteLength), '');
  const wrapper = new THREE.Group();
  gltf.scene.rotation.y = -Math.PI / 2;
  wrapper.add(gltf.scene);
  wrapper.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(wrapper);
  const scale = .74 / (bounds.max.y - bounds.min.y);
  const center = bounds.getCenter(new THREE.Vector3());
  gltf.scene.scale.multiplyScalar(scale);
  gltf.scene.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  wrapper.updateMatrixWorld(true);
  let mesh; wrapper.traverse(node => { if (node.isSkinnedMesh) mesh = node; });
  const old = mesh.geometry;
  const position = old.getAttribute('position');
  const weight = mesh.geometry.getAttribute('skinWeight');
  const undeformed = Array.from({ length: position.count }, (_, i) => mesh.getVertexPosition(i, new THREE.Vector3()));
  const original = buildTripoRig(mesh.skeleton, wrapper);
  assert.equal(original.bl0.name, 'bone_15');
  assert.equal(original.br0.name, 'bone_16');
  assert.equal(original.br1.parent, original.br0);
  assert.equal(original.bl1, undefined);
  assert.notEqual(original.tail, original.bl0);
  assert.equal(completeWhiteCatHindRig(wrapper, .74), true);
  assert.equal(completeWhiteCatHindRig(wrapper, .74), false, 'idempotent even when assets are inspected again');
  const rig = buildTripoRig(mesh.skeleton, wrapper);
  assert.equal(mesh.skeleton.bones.length, data.skins[0].joints.length + 3);
  assert.equal(rig.bl1.parent, rig.bl0);
  assert.equal(rig.br1.parent, rig.br0);
  assert.deepEqual(mesh.geometry.index.array, old.index.array);
  const indices = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight');
  const leftCalfIndex = mesh.skeleton.bones.indexOf(rig.bl1);
  const leftSamples = [], rightSamples = [], upperSamples = [];
  let changedWeights = 0;
  for (let i = 0; i < position.count; i++) {
    const before = undeformed[i], after = mesh.getVertexPosition(i, new THREE.Vector3());
    const p = mesh.localToWorld(new THREE.Vector3().fromBufferAttribute(position, i));
    assert.ok(before.distanceTo(after) < .0001, `changed bind pose at ${i}`);
    for (const k of ['position', 'normal', 'uv']) {
      const a = old.getAttribute(k), b = mesh.geometry.getAttribute(k);
      for (let j = 0; j < a.itemSize; j++) assert.equal(a.getComponent(i, j), b.getComponent(i, j));
    }
    let wf = 0;
    for (let j = 0; j < 4; j++) {
      if (indices.getComponent(i, j) === leftCalfIndex) wf += weights.getComponent(i, j);
    }
    if (wf > 0) {
      changedWeights++;
      assert.ok(p.x > .02 && p.y < .275 && p.z < -.05, 'new calf is limited to low, rear left vertices');
    }
    if (wf > .8) leftSamples.push(i);
    if (p.x < -.04 && p.y < .11 && p.z < -.20) rightSamples.push(i);
    if (p.y > .42) {
      upperSamples.push(i);
      for (let j = 0; j < 4; j++) assert.equal(weights.getComponent(i, j), weight.getComponent(i, j));
    }
  }
  assert.ok(changedWeights > 200);
  assert.ok(leftSamples.length > 100 && rightSamples.length > 100 && upperSamples.length > 100);
  rig.bl1.rotation.x += .7;
  wrapper.updateMatrixWorld(true);
  const maxMotion = list => Math.max(...list.map(i => undeformed[i].distanceTo(mesh.getVertexPosition(i, new THREE.Vector3()))));
  assert.ok(maxMotion(leftSamples) > .035);
  assert.ok(maxMotion(rightSamples) < .0001 && maxMotion(upperSamples) < .0001,
    'moving the rear-left calf must not move the right foot or upper body');
  rig.bl1.rotation.x -= .7;
  rig.bl0.rotation.x += .50;
  wrapper.updateMatrixWorld(true);
  assert.ok(maxMotion(leftSamples) > .035);
  assert.ok(maxMotion(rightSamples) < .0001 && maxMotion(upperSamples) < .0001,
    'moving the rear-left thigh must not move the right foot or pull the upper fur');
  rig.bl0.rotation.x -= .50;
  rig.br0.rotation.x += .50;
  wrapper.updateMatrixWorld(true);
  assert.ok(maxMotion(rightSamples) > .035);
  assert.ok(maxMotion(leftSamples) < .0001 && maxMotion(upperSamples) < .0001,
    'moving the rear-right thigh must not move the left foot or pull the upper fur');
  const action = { action: 'run', charId: 'duo', skill: '', comboIndex: 0, alive: true, time: 0,
    actDur: 0, actT: 0, strideSpeed: 5.2, stridePhase: Math.PI / 2 };
  poseTripoRig(rig, action);
  wrapper.updateMatrixWorld(true);
  assert.ok(maxMotion(leftSamples) > .035 && maxMotion(rightSamples) > .035);
});

test('the shipped Qinglan rig follows the gait clock and animates punch and slide-kick limbs', async () => {
  const { choreography } = await loadChoreography();
  const { buildTripoRig, poseTripoRig } = await loadTs('../src/game/tripoRig.ts', {}, {
    three: THREE, './choreography.js': choreography, './motion.js': await loadTs('../src/game/motion.ts'),
  });
  const asset = readFileSync(new URL('../public/assets/models/rigged_street_girl.glb', import.meta.url));
  const gltf = JSON.parse(asset.subarray(20, 20 + asset.readUInt32LE(12)));
  const nodes = gltf.nodes.map(node => {
    const o = new THREE.Bone();
    o.name = node.name || '';
    if (node.translation) o.position.fromArray(node.translation);
    if (node.rotation) o.quaternion.fromArray(node.rotation);
    if (node.scale) o.scale.fromArray(node.scale);
    return o;
  });
  gltf.nodes.forEach((node, i) => { for (const child of node.children ?? []) nodes[i].add(nodes[child]); });
  const wrapper = new THREE.Group();
  for (const i of gltf.scenes[0].nodes) wrapper.add(nodes[i]);
  const rig = buildTripoRig(new THREE.Skeleton(gltf.skins[0].joints.map(i => nodes[i])), wrapper);
  assert.equal(rig.kind, 'biped');
  for (const bone of [rig.thighL, rig.calfL, rig.armR, rig.foreArmR, rig.thighR]) assert.ok(bone);
  const run = { action: 'run', charId: 'girl', alive: true, skill: '', comboIndex: 1, actT: 0, actDur: 0,
    time: 1, stridePhase: Math.PI / 2, strideSpeed: 6.2 };
  const angle = (a, b) => a.clone().normalize().angleTo(b.clone().normalize());
  poseTripoRig(rig, run);
  const leg = rig.thighL.quaternion.clone();
  poseTripoRig(rig, { ...run, time: 34 });
  assert.ok(angle(leg, rig.thighL.quaternion) < 1e-6);
  poseTripoRig(rig, { ...run, stridePhase: Math.PI * 1.5 });
  assert.ok(angle(leg, rig.thighL.quaternion) > 0.8);
  const punch = { ...run, action: 'attack', skill: 'combo1' };
  const punchTiming = choreography.combatMotionTiming(punch);
  punch.actDur = punchTiming.windup + punchTiming.active + punchTiming.recovery;
  poseTripoRig(rig, { ...punch, actT: punchTiming.windup * .55 });
  const arm = rig.armR.quaternion.clone();
  poseTripoRig(rig, { ...punch, actT: punchTiming.windup + punchTiming.firstHit });
  assert.ok(angle(arm, rig.armR.quaternion) > 1.0);
  const strike = { ...punch, actT: punchTiming.windup + punchTiming.firstHit };
  const planted = rig.thighL.quaternion.clone(), strikeArm = rig.armR.quaternion.clone();
  poseTripoRig(rig, { ...strike, travelAttack: true });
  assert.ok(angle(planted, rig.thighL.quaternion) > .28, 'walking punch retains a lower-body stride');
  assert.ok(angle(strikeArm, rig.armR.quaternion) < 1e-6, 'the authored hit pose is not replaced by the gait');
  poseTripoRig(rig, { ...strike, travelAttack: true, strideSpeed: 0 });
  assert.ok(angle(planted, rig.thighL.quaternion) < 1e-6);
  const kick = { ...run, action: 'skill1', skill: 'girl_s1' };
  const kickTiming = choreography.combatMotionTiming(kick);
  kick.actDur = kickTiming.windup + kickTiming.active + kickTiming.recovery;
  poseTripoRig(rig, { ...kick, actT: kickTiming.windup + kickTiming.firstHit });
  const thigh = rig.thighR.quaternion.clone();
  poseTripoRig(rig, { ...kick, actT: kick.actDur });
  assert.ok(angle(thigh, rig.thighR.quaternion) > .98);
});

function model(name) {
  const scene = new THREE.Group();
  scene.name = name;
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)));
  return { scene };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('timed-out GLB is aborted and cannot replace a successful reload', async () => {
  const { assets, attempts, timers } = await mockAssets();
  const samples = [];
  const done = assets.loadAll(p => samples.push(p), ['cat']);
  assert.equal(assets.loadAll(), done, 'duplicate preload must reuse the current downloads');
  await settle();
  assert.equal(attempts.length, 4);
  const [old, ...others] = attempts;
  assert.equal(old.options.priority, 'high');
  assert.equal(others[0].options.priority, 'low');
  for (const entry of others) entry.success(model(entry.url));
  timers.get(old.timer)();
  await settle();
  const retry = attempts.at(-1);
  assert.equal(retry.url, old.url, 'reload the canonical URL so future loads can use the recovered response');
  assert.equal(retry.options.cache, 'reload');
  assert.equal(old.options.signal.aborted, true);
  retry.success(model('retry'));
  await done;
  old.success(model('stale'));
  await settle();
  assert.equal(assets.info('cat').object.children[0].name, 'retry');
  assert.ok(samples.every((p, i) => i === 0 || p >= samples[i - 1]));
  assert.equal(samples.at(-1), 1);
  assert.equal(assets.loaded, 4);
  assert.equal(timers.size, 0);
});

test('an HTML response or network failure keeps a distinct lightweight actor instead of a blank view', async () => {
  const { assets, attempts, timers } = await mockAssets();
  const done = assets.loadAll();
  await settle();
  const [first, ...others] = attempts;
  for (const entry of others) entry.success(model(entry.url));
  first.wrong();
  await settle();
  attempts.at(-1).error();
  await done;
  assert.equal(attempts.length, 5);
  assert.equal(timers.size, 0);
  assert.equal(assets.info('cat'), null);
  const fallback = assets.instance('cat');
  assert.equal(fallback.userData.standby, true);
  assert.ok(fallback.children[0].isInstancedMesh && fallback.children[0].count > 5);
  assert.equal(assets.loaded, 3);
  const next = assets.loadAll();
  await settle();
  assert.equal(attempts.length, 6);
  attempts.at(-1).success(model('recovered'));
  await next;
  assert.equal(assets.info('cat').object.children[0].name, 'recovered');
});

test('slow active GLB streams use the decoded header length and renew the stall timeout', async () => {
  const { assets, attempts, advance, timers } = await mockAssets();
  const loading = assets.loadModels(['office']);
  await settle();
  const source = Buffer.alloc(100);
  source.writeUInt32LE(0x46546c67, 0);
  source.writeUInt32LE(2, 4);
  source.writeUInt32LE(source.length, 8);
  const stream = attempts[0].stream(model('full'));
  await settle();
  // Split the header across chunks. Never use the response Content-Length.
  stream.enqueue(source.subarray(0, 5));
  await advance(12000);
  stream.enqueue(source.subarray(5, 32));
  await settle();
  assert.equal(assets.status('office').total, 100);
  assert.equal(assets.status('office').received, 32);
  await advance(12000);
  stream.enqueue(source.subarray(32, 68));
  await settle();
  await advance(12000);
  assert.equal(attempts.length, 1, '36 seconds has passed but the stream never stalled');
  assert.equal(assets.status('office').received, 68);
  stream.enqueue(source.subarray(68));
  stream.close();
  await loading;
  assert.equal(assets.info('office').object.children[0].name, 'full');
  assert.equal(assets.status('office').phase, 'ready');
  assert.equal(timers.size, 0);
});

test('a stalled transfer retries once even while another original is loading', async () => {
  const { assets, attempts, advance, timers } = await mockAssets();
  const warming = assets.loadModels(['office'], { priority: 'low' });
  const other = assets.loadModels(['girl'], { priority: 'low' });
  await settle();
  const first = attempts[0];
  assert.equal(first.options.priority, 'low');
  const work = assets.loadModels(['office']);
  await settle();
  assert.equal(attempts.length, 2, 'selecting a prefetch does not restart the active transfer');
  const stalled = first.stream(model('stalled'));
  stalled.enqueue(new Uint8Array([0x67, 0x6c]));
  const girl = attempts[1].stream(model('girl-stalled'));
  girl.enqueue(new Uint8Array([0x67, 0x6c]));
  await settle();
  await advance(15000);
  assert.equal(first.options.signal.aborted, true);
  const retry = attempts.find(a => a.url === first.url && a.options.cache === 'reload');
  assert.ok(retry);
  assert.equal(retry.options.priority, 'high');
  retry.error();
  await Promise.all([work, warming]);
  assert.equal(assets.status('office').phase, 'failed');
  assert.notEqual(assets.status('girl').phase, 'failed');
  const once = assets.loadModels(['office'], { retry: true });
  const twice = assets.loadModels(['office'], { retry: true });
  await settle();
  assert.equal(attempts.filter(a => a.url === first.url).length, 3);
  attempts.findLast(a => a.url === first.url).success(model('manual'));
  await Promise.all([once, twice]);
  assert.equal(assets.info('office').object.children[0].name, 'manual');
  attempts.findLast(a => a.url.includes('street_girl')).success(model('unrelated'));
  await other;
  assert.equal(timers.size, 0);
});

test('room URL keeps the reachable host and strips debug options', async () => {
  const { roomInviteUrl } = await loadTs('../src/net/invite.ts', { URL });
  assert.equal(roomInviteUrl('https://game.example/demo/index.html?debug&auto=demo#x', '1234'), 'https://game.example/demo/?room=1234');
  assert.equal(roomInviteUrl('http://192.168.1.5:5174/', '0123'), 'http://192.168.1.5:5174/?room=0123');
  assert.equal(roomInviteUrl('https://game.example/', '12345'), null);
  for (const origin of ['http://localhost:5173/', 'http://127.0.0.1:5173/', 'http://[::1]:5173/', 'http://0.0.0.0:5173/']) {
    assert.equal(roomInviteUrl(origin, '1234'), null);
  }
});

test('copy produces a manual fallback when clipboard is absent or denied', async () => {
  const { copyRoomInvite } = await loadTs('../src/net/invite.ts', { URL });
  const url = 'https://game.example/?room=1234';
  assert.equal(await copyRoomInvite(url), 'manual');
  assert.equal(await copyRoomInvite(url, { writeText: async () => { throw new Error('denied'); } }), 'manual');
  let copied;
  assert.equal(await copyRoomInvite(url, { writeText: async (text) => { copied = text; } }), 'copied');
  assert.equal(copied, url);
  assert.equal(await copyRoomInvite(null, { writeText: async () => assert.fail('must not copy') }), 'local-only');
});

async function mockLocalPractice(step = () => ({ phase: 'fight' })) {
  const botFrames = [];
  let now = 0;
  let queued;
  class BotBrain {
    constructor(id) { this.id = id; }
    update() { return { requestedBy: this.id }; }
  }
  const { LocalSession } = await loadTs('../src/net/session.ts', {
    localStorage: { getItem: () => '练习测试' },
    performance: { now: () => now },
    requestAnimationFrame: (frame) => { queued = frame; return 1; },
    cancelAnimationFrame: () => { queued = undefined; },
  }, {
    '../shared/protocol.js': { SNAPSHOT_GZIP_V1: 'gzip-v1' },
    '../browser-storage.js': { browserStorage: { getItem: () => '练习测试' } },
    './snapshot-codec.js': { decodeSnapshot: () => assert.fail('local play does not receive a socket frame') },
    '../shared/bot.js': { BotBrain },
    '../shared/characters.js': { getChar: (name) => ({ name }) },
    '../shared/sim.js': {
      createMatch: (players, _seed, _stage, rules) => ({ players, rules, seed: 1, arenaR: 12 }),
      setPlayerInput: (_match, id, frame) => botFrames.push({ id, frame }),
      stepMatch: step,
      snapshotForArenaViewer: (_match, snap) => snap,
      upgradePlayerSkill: () => false,
    },
    '../shared/stages.js': { DEFAULT_STAGE: { id: 'harbor' }, groundHeight: () => 0 },
    '../shared/rules.js': { normalizeMatchRules },
    '../shared/utility.js': { normalizeUtilityId },
    '../shared/loadouts.js': { normalizeSkillLoadout: (raw) => raw ?? ['base', 'base', 'base'] },
  });
  const nextFrame = (elapsed = 34) => { now += elapsed; const frame = queued; queued = undefined; assert.ok(frame); frame(); };
  return { LocalSession, botFrames, nextFrame, advanceNow: elapsed => (now += elapsed), pendingFrame: () => queued };
}

test('stationary practice opponent still spawns but never sends AI input, including rematches', async () => {
  const { LocalSession, botFrames, nextFrame } = await mockLocalPractice();
  const local = new LocalSession('stationary');
  const rosters = [];
  local.on('matchStart', ({ players }) => rosters.push(players));
  local.quickMatch(2, 'duo', 'rail');
  nextFrame();
  local.rematch();
  nextFrame();
  local.dispose();
  assert.equal(rosters.length, 2);
  assert.equal(rosters.every((r) => r.length === 2 && r[1].bot), true);
  assert.equal(botFrames.length, 0);
});

test('default local opponent still sends normal AI input', async () => {
  const { LocalSession, botFrames, nextFrame } = await mockLocalPractice();
  const local = new LocalSession();
  local.quickMatch(2, 'duo', 'forge');
  nextFrame();
  local.dispose();
  assert.equal(botFrames[0]?.id, 'bot1');
});


test('offline pause freezes the countdown and simulation with no burst after a hidden tab', async () => {
  let ticks = 0;
  const { LocalSession, botFrames, nextFrame } = await mockLocalPractice(() => ({ phase: 'fight', tick: ++ticks }));
  const local = new LocalSession();
  local.quickMatch(2, 'duo', 'rail');
  nextFrame();
  assert.equal(ticks, 1);
  local.setPaused(true);
  nextFrame(5400);
  nextFrame(3600);
  assert.equal(ticks, 1);
  assert.equal(botFrames.filter(f => f.id === 'bot1').length, 1);
  assert.equal(botFrames.at(-1)?.frame, null, 'pause clears commands already queued locally');
  local.sendInput({ seq: 100, s1: true });
  assert.equal(botFrames.at(-1)?.frame, null, 'paused controls cannot leave a queued skill');
  local.setPaused(false);
  nextFrame();
  assert.equal(ticks, 2);
  assert.equal(botFrames.filter(f => f.id === 'bot1').length, 2);
  local.dispose();
});

test('a challenge may end synchronously inside a snapshot without another simulation step', async () => {
  let ticks = 0;
  const { LocalSession, nextFrame } = await mockLocalPractice(() => ({ phase: 'fight', tick: ++ticks }));
  const local = new LocalSession();
  local.on('snap', () => local.dispose());
  local.quickMatch(2, 'duo', 'rail');
  nextFrame(110);
  assert.equal(ticks, 1);
  assert.equal(local.match, null);
  assert.equal(local.timer, null);
});

test('an ended offline three-player match replays with the same map, fighter, loadout, utility and match rules', async () => {
  const { LocalSession, nextFrame } = await mockLocalPractice(() => ({ phase: 'ended' }));
  const rules = { healthMultiplier: 1.5, lives: 3, durationSec: 60 };
  const loadout = ['alt', 'base', 'alt'];
  const local = new LocalSession('active', rules, loadout, undefined, 'heal');
  const starts = [];
  local.on('matchStart', (start) => starts.push(start));
  local.quickMatch(3, 'girl', 'forge');
  assert.deepEqual(local.match.rules, rules);
  assert.deepEqual(local.match.players[0].loadout, loadout);
  assert.equal(local.match.players[0].utilityId, 'heal');
  local.setRules({ healthMultiplier: 2, lives: 5, durationSec: 30 });
  local.setLoadout(['base', 'alt', 'base']);
  local.setUtility('cleanse');
  assert.deepEqual(local.match.rules, rules, 'match rules are fixed once the game starts');
  nextFrame();
  assert.equal(local.match, null);
  local.rematch();
  assert.deepEqual(starts.map(s => [s.players.length, s.players[0].charId, s.stageId, s.rules, s.players[0].loadout, s.players[0].utilityId]), [
    [3, 'girl', 'forge', rules, loadout, 'heal'], [3, 'girl', 'forge', rules, loadout, 'heal'],
  ]);
  assert.deepEqual(local.match.rules, rules);
  assert.deepEqual(local.match.players[0].loadout, loadout);
  assert.equal(local.match.players[0].utilityId, 'heal');
  local.dispose();
});

test('drag aiming hits the actual crest and valley even outside the old height bracket', async () => {
  const { TouchInput } = await loadTs('../src/game/input.ts', {}, {
    three: THREE,
    './cast-readiness.js': castReadiness,
    ...skillTargetImports,
    '../shared/utility.js': { getUtility },
    '../shared/characters.js': { getChar: () => null },
    '../shared/loadouts.js': { DEFAULT_SKILL_LOADOUT: ['base', 'base', 'base'], resolveLoadout: () => null },
    '../shared/constants.js': { DODGE_RECHARGE_SEC: 1, TICK_RATE: 30 },
    '../shared/input-stream.js': { ACTION_BUFFER_TICKS: 8 },
    '../shared/stages.js': stages,
  });
  const stage = stages.STAGES.canyon;
  for (const [x, z] of [[0, -8 * stages.STAGE_HORIZONTAL_SCALE], [0, 0]]) {
    const y = stages.groundHeight(stage, x, z);
    const camera = new THREE.PerspectiveCamera(40, 16 / 9, .1, 220);
    camera.position.set(x + (z === 0 ? .25 : 2), z === 0 ? 3.6 : 9, z + (z === 0 ? .4 : 1.4));
    camera.lookAt(x, y, z);
    const input = Object.assign(Object.create(TouchInput.prototype), { camera, stage, aimRay: new THREE.Raycaster() });
    const hit = input.screenToGround(400, 225, 800, 450);
    assert.ok(hit);
    assert.ok(Math.hypot(hit.x - x, hit.z - z) < 1e-6, JSON.stringify({ x, z, y, hit }));
    assert.ok(Math.abs(hit.y - (y + 0.06)) < 1e-8);
    assert.ok(z === 0 ? y < -1 : y > 2.8);
  }
});

test('stage aim first intersection agrees with the rendered triangles in all maps', () => {
  for (const stage of Object.values(stages.STAGES)) {
    const mesh = stages.terrainTriangles(stage).map(face => face.map(v => new THREE.Vector3(v.x, v.y, v.z)));
    for (const [x, z] of [[0, 0], [0, -8], [0, 9], [-12, 1], [5, -5], [8, 2], [-6, -9], [13, 7], [-20, 0]]) {
      const origin = new THREE.Vector3(3.7, 8.4, 16);
      const direction = new THREE.Vector3(x, stages.groundHeight(stage, x, z), z).sub(origin).normalize();
      const ray = new THREE.Ray(origin, direction), scratch = new THREE.Vector3();
      let best = Infinity;
      for (const face of mesh) {
        if (ray.intersectTriangle(face[0], face[1], face[2], false, scratch)) best = Math.min(best, scratch.distanceTo(origin));
      }
      const result = stages.stageGroundRay(stage, origin, direction, 240);
      if (best === Infinity) assert.equal(result, null);
      else {
        assert.ok(result, stage.id + ': ' + [x, z]);
        assert.ok(Math.abs(origin.distanceTo(result) - best) < 1e-6, stage.id + ': ' + [x, z]);
      }
    }
  }
});

test('releasing held controls drops queued skills, cancels hold timers and frees only owned pointers', async () => {
  const cancelled = [];
  const { TouchInput } = await loadTs('../src/game/input.ts', { clearTimeout: id => cancelled.push(id) }, {
    three: THREE,
    './cast-readiness.js': castReadiness,
    ...skillTargetImports,
    '../shared/utility.js': { getUtility },
    '../shared/characters.js': { getChar: () => null },
    '../shared/loadouts.js': { DEFAULT_SKILL_LOADOUT: ['base', 'base', 'base'], resolveLoadout: () => null },
    '../shared/constants.js': { DODGE_RECHARGE_SEC: 1, TICK_RATE: 30 },
    '../shared/input-stream.js': { ACTION_BUFFER_TICKS: 8 },
    '../shared/stages.js': stages,
  });
  const grabbed = [];
  const cls = () => ({ remove() {} });
  const captor = owned => ({
    hasPointerCapture: id => id === owned,
    releasePointerCapture: id => grabbed.push(id),
    classList: cls(),
  });
  const input = Object.assign(Object.create(TouchInput.prototype), {
    enabled: true, pending: [{ kind: 's1' }], keys: new Set(['w', 'h']),
    stick: { classList: cls() }, knob: { style: {} }, reticle: { classList: cls() }, aimLine: { classList: cls() },
    dirX: 1, dirZ: 0, mag: 1, dash: true, guardHeld: true, atkCharged: true,
    holdAttack: 31, dodgeTimer: 32, dodgeGuardActive: true, aim: { kind: 's1', id: 6 },
    stickId: 4, stickZone: captor(4), activePointers: new Map([['attack', 5], ['s1', 6]]),
    buttons: new Map([['attack', captor(5)], ['s1', captor(999)]]),
  });
  input.clearHeldControls();
  assert.deepEqual(grabbed, [4, 5]);
  assert.deepEqual(cancelled, [31, 32]);
  assert.equal(input.activePointers.size, 0);
  assert.equal(input.enabled, true);
  const frame = input.buildFrame(1);
  assert.deepEqual([frame.mx, frame.mz, frame.dash, frame.guard, frame.s1, frame.charge], [0, 0, false, false, false, false]);
});

test('disposing a standby or live character instance leaves the imported mesh shared by other views', async () => {
  const { assets, disposeModelInstance, attempts } = await mockAssets();
  const ready = assets.loadAll();
  await settle();
  const gltf = model('shared');
  for (const a of attempts) a.success(a.url.includes('white_cat') ? gltf : model(a.url));
  await ready;
  const a = assets.instance('cat'), b = assets.instance('cat');
  const geometry = gltf.scene.children[0].geometry;
  let sharedDisposed = 0, materialDisposed = 0;
  geometry.addEventListener('dispose', () => sharedDisposed++);
  a.userData.materials[0].addEventListener('dispose', () => materialDisposed++);
  disposeModelInstance(a);
  assert.equal(sharedDisposed, 0);
  assert.equal(materialDisposed, 1);
  assert.ok(b.userData.materials.length);
  assets.models.delete('cat');
  const fallback = assets.instance('cat');
  let released = 0;
  fallback.children[0].geometry.addEventListener('dispose', () => released++);
  disposeModelInstance(fallback);
  assert.equal(released, 1);
});

test('local catch-up gives each simulated snapshot its fixed-step time even in one display callback', async () => {
  let tick = 0;
  const { LocalSession, nextFrame } = await mockLocalPractice(() => ({ phase: 'fight', tick: ++tick }));
  const local = new LocalSession('stationary');
  const receipts = [];
  local.on('snap', snap => receipts.push(snap.sampleTime));
  local.quickMatch(2, 'duo', 'rail');
  nextFrame(105);
  nextFrame(35);
  local.dispose();
  assert.equal(receipts.length, 4);
  for (let i = 1; i < receipts.length; i++) assert.ok(Math.abs(receipts[i] - receipts[i - 1] - 1 / 30) < .006);
  assert.ok(Math.abs(receipts[2] - receipts[0] - 2 / 30) < .00001);
});

test('app-driven practice samples controls before the first tick, with one clock and no sync-pause burst', async () => {
  let ticks = 0;
  const order = [], seconds = [];
  const { LocalSession, botFrames, advanceNow, pendingFrame } = await mockLocalPractice(() => {
    order.push('sim');
    assert.equal(botFrames.at(-1)?.id, 'local');
    return { phase: 'fight', tick: ++ticks };
  });
  const local = new LocalSession('stationary');
  local.driveFromAppFrame();
  local.on('snap', ({ sampleTime }) => { order.push('snap'); seconds.push(sampleTime); });
  local.quickMatch(2, 'office');
  assert.equal(pendingFrame(), undefined);
  const sample = now => { order.push('input'); local.sendInput({ seq: now, mx: 1 }); };
  local.advanceFrame(advanceNow(17), sample);
  assert.equal(ticks, 0);
  local.advanceFrame(advanceNow(17), sample);
  assert.deepEqual(order, ['input', 'sim', 'snap']);
  order.length = 0;
  local.advanceFrame(advanceNow(101), sample);
  assert.deepEqual(order, ['input', 'sim', 'snap', 'sim', 'snap', 'sim', 'snap']);
  assert.ok(Math.abs(seconds[3] - seconds[2] - 1 / 30) < 1e-9);
  local.setPaused(true);
  local.advanceFrame(advanceNow(9000), sample);
  local.setPaused(false);
  local.advanceFrame(advanceNow(34), sample);
  assert.equal(ticks, 5);
  local.dispose();
  local.advanceFrame(advanceNow(9000), sample);
  assert.equal(ticks, 5);
});


test('dual-actor poses retain the original cast lead and change side lanes between casts', async () => {
  const {visualCastLead,roleSwitchArc}=await loadTs('../src/game/motion.ts');
  const cast={action:'skill3',skill:'duo_s3',actT:1,actDur:19,actionSeq:8,actionCastId:12};
  assert.equal(visualCastLead(null,0,cast,1),1);
  assert.equal(visualCastLead(cast,1,{...cast,actT:9},0),1,'auto-swap at contact does not change current choreography');
  assert.equal(visualCastLead(cast,1,{...cast,actionSeq:9,actionCastId:13},0),0);
  assert.equal(visualCastLead(cast,1,{...cast,action:'idle'},0),0);
  assert.equal(roleSwitchArc(0,.18).progress,0);
  assert.equal(roleSwitchArc(0,.18).lane,0);
  assert.equal(roleSwitchArc(.18,.18).progress,1);
  assert.equal(roleSwitchArc(.18,.18).lane,0);
  let min=Infinity;
  for(let i=0;i<=100;i++){
    const {progress:k,lane}=roleSwitchArc(.18*i/100,.18);
    const dx=(.24-(-.47))*(1-2*k);
    const dz=(.08-(-.16))*(1-2*k)-lane*2;
    min=Math.min(min,Math.hypot(dx,dz));
  }
  assert.ok(min>.57,'both role paths have different depths even while they cross in x: '+min);
});
