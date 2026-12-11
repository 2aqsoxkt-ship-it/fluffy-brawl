import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// Match Vite's relative TS source resolution within this test process.
registerHooks({ resolve(id, context, next) {
  return next(id.startsWith('.') && id.endsWith('.js') && context.parentURL?.includes('/src/')
    ? id.slice(0, -3) + '.ts' : id, context);
} });

const { buildTripoRig, plantTripoFeet, poseTripoRig } = await import('../src/game/tripoRig.ts');
const { combatMotionTiming } = await import('../src/game/choreography.ts');
const { computePose } = await import('../src/game/anim.ts');
const { Assets, disposeModelInstance } = await import('../src/game/assets.ts');

async function selectedHuman() {
  const file = readFileSync(new URL('../public/assets/models/rigged_street_girl.glb', import.meta.url));
  const length = file.readUInt32LE(12);
  const spec = JSON.parse(file.subarray(20, 20 + length));
  // Use the official mesh, bone hierarchy and weights, but omit JPEG decoding
  // in the Node fixture (only Chromium has a DOM image API).
  spec.textures = [];
  spec.images = [];
  for (const m of spec.materials) delete m.pbrMetallicRoughness.baseColorTexture;
  const bytes = Buffer.from(JSON.stringify(spec));
  const padded = (bytes.length + 3) & ~3;
  const bin = file.subarray(20 + length);
  const fixture = Buffer.alloc(padded + 20 + bin.length, 32);
  file.copy(fixture, 0, 0, 20);
  fixture.writeUInt32LE(fixture.length, 8);
  fixture.writeUInt32LE(padded, 12);
  bytes.copy(fixture, 20);
  bin.copy(fixture, padded + 20);
  const { scene } = await new GLTFLoader().parseAsync(fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.byteLength), '');
  scene.rotation.y = -Math.PI / 2;
  const wrapper = new THREE.Group();
  wrapper.add(scene);
  wrapper.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(wrapper);
  const midpoint = bounds.getCenter(new THREE.Vector3());
  const scale = 1.66 / (bounds.max.y - bounds.min.y);
  scene.scale.multiplyScalar(scale);
  scene.position.set(-midpoint.x * scale, -bounds.min.y * scale, -midpoint.z * scale);
  let mesh;
  wrapper.traverse(node => { if (node.isSkinnedMesh) mesh = node; });
  const rig = buildTripoRig(mesh.skeleton, wrapper, true);
  assert.equal(rig.kind, 'biped');
  const body = new THREE.Group(), actor = new THREE.Group();
  body.add(wrapper);
  actor.add(body);
  actor.scale.setScalar(1.18);
  actor.rotation.y = .63;
  const si = mesh.geometry.getAttribute('skinIndex'), sw = mesh.geometry.getAttribute('skinWeight');
  const boot = [];
  for (let i = 0; i < si.count; i++) {
    let w = 0;
    for (let j = 0; j < 4; j++) if (/Foot|ToeBase/.test(mesh.skeleton.bones[si.getComponent(i, j)].name)) w += sw.getComponent(i, j);
    if (w > .9) boot.push(i);
  }
  const p = new THREE.Vector3();
  const sole = () => boot.reduce((min, i) => Math.min(min, mesh.localToWorld(mesh.getVertexPosition(i, p)).y), Infinity);
  return { rig, actor, body, boot, sole };
}

test('instances of the same fighter reuse measured soles but plant and animate independently', async () => {
  const fixture = await selectedHuman();
  const assets = new Assets(), original = { object: fixture.body.children[0], height: 1.66, radius: .4 };
  assets.models.set('girl', original);
  const first = assets.instance('girl'), second = assets.instance('girl');
  try {
    const a = first.userData.rigs[0].tripo.support, b = second.userData.rigs[0].tripo.support;
    for (let i = 0; i < 2; i++) {
      assert.equal(a[i].points, b[i].points);
      assert.notEqual(a[i].foot, b[i].foot);
      assert.notEqual(a[i].anchor, b[i].anchor);
      assert.notEqual(a[i].chain, b[i].chain);
      assert.deepEqual(a[i].points.map(p => p.toArray()), fixture.rig.support[i].points.map(p => p.toArray()));
    }
  } finally {
    disposeModelInstance(first);
    disposeModelInstance(second);
  }
});

function pose(f, input) {
  const p = computePose(input);
  f.body.position.set(p.x, p.y, p.z);
  f.body.rotation.set(p.rotX, p.rotY, p.rotZ);
  poseTripoRig(f.rig, input);
  f.actor.updateMatrixWorld(true);
}

const common = { charId: 'girl', alive: true, action: 'idle', skill: '', lead: 0, comboIndex: 1,
  actT: 0, actDur: 12, time: 3, strideSpeed: 6.2, stridePhase: 0 };

test('the selected Qinglan boots stay on the floor through every clip without lifting her hips', async () => {
  const f = await selectedHuman();
  assert.ok(f.boot.length > 1000);
  assert.ok(f.rig.support.every(s => s.points.length > 8 && s.points.length <= 26));
  const floor = .43;
  f.actor.position.set(2, floor, -3);
  const moves = ['idle', 'run', 'dash', 'guard', 'dodge', 'hit', 'stun'].map(action => [action, '']);
  for (const skill of ['combo1', 'combo2', 'combo3', 'combo4', 'charge']) moves.push(['attack', skill]);
  for (const i of [0, 1, 2]) {
    const alt = ['base', 'base', 'base']; alt[i] = 'alt';
    moves.push(['skill' + (i + 1), 'girl_s' + (i + 1)]);
    moves.push(['skill' + (i + 1), 'girl_s' + (i + 1), alt]);
  }
  moves.push(['ult', 'girl_ult']);
  let originalWorst = Infinity, solvedWorst = Infinity, maxLift = 0;
  const oldHip = new THREE.Vector3(), newHip = new THREE.Vector3();
  for (const [action, skill, loadout] of moves) {
    const base = { ...common, action, skill, loadout, actDur: 0 };
    const t = combatMotionTiming(base);
    base.actDur = t ? t.windup + t.active + t.recovery : 12;
    for (let i = 0; i <= base.actDur * 2; i++) {
      pose(f, { ...base, actT: i / 2, stridePhase: i * .23, time: 3 + i / 60 });
      originalWorst = Math.min(originalWorst, f.sole() - floor);
      f.rig.hip.getWorldPosition(oldHip);
      const lift = plantTripoFeet(f.rig, floor);
      f.rig.hip.getWorldPosition(newHip);
      assert.ok(oldHip.distanceTo(newHip) < .000001, 'IK rotates the legs, not the hips');
      f.body.position.y += lift / f.actor.scale.y;
      f.actor.updateMatrixWorld(true);
      maxLift = Math.max(maxLift, lift);
      const residual = f.sole() - floor;
      solvedWorst = Math.min(solvedWorst, residual);
      assert.ok(residual >= -.002, `${action} ${skill} tick ${i / 2} penetrated floor by ${-residual}`);
    }
  }
  assert.ok(originalWorst < -.10, 'fixture reproduces the original floor clipping');
  assert.ok(maxLift < .003, 'normal reactions/skills should not depend on lifting the whole body');
  assert.ok(solvedWorst > -.002);
});

test('the raised dodge/air poses retain visible leg action and are not snapped to the ground', async () => {
  const f = await selectedHuman();
  f.actor.position.y = .7;
  pose(f, { ...common, action: 'air', actT: 3, actDur: 9 });
  const before = f.rig.thighL.quaternion.clone();
  const later = f.rig.calfR.quaternion.clone();
  assert.ok(plantTripoFeet(f.rig, 0) === 0 && f.sole() > .40);
  pose(f, { ...common, action: 'idle' });
  assert.ok(before.angleTo(f.rig.thighL.quaternion) > .14);
  assert.ok(later.angleTo(f.rig.calfR.quaternion) > .12);
});

test('boot chain propagation preserves the entire solved pose and cuts matrix work on the selected rig', async () => {
  const f = await selectedHuman();
  assert.ok(f.rig.support.every(s => s.chain?.length > 2));
  const chains = f.rig.support.map(s => s.chain);
  const oldMultiply = THREE.Matrix4.prototype.multiplyMatrices;
  const floor = 2.7;
  f.actor.position.set(3.23, floor, -9.6);
  let oldWork = 0, chainWork = 0, corrected = 0;
  function measure(input, useChain) {
    f.rig.support.forEach((s, i) => { s.chain = useChain ? chains[i] : undefined; });
    pose(f, input);
    const before = f.rig.thighL.quaternion.clone();
    let matrices = 0, lift;
    THREE.Matrix4.prototype.multiplyMatrices = function (...args) {
      matrices++;
      return oldMultiply.apply(this, args);
    };
    try { lift = plantTripoFeet(f.rig, floor); }
    finally { THREE.Matrix4.prototype.multiplyMatrices = oldMultiply; }
    const local = f.rig.all.flatMap(b => b.quaternion.toArray());
    f.actor.updateMatrixWorld(true);
    const world = f.rig.all.flatMap(b => b.matrixWorld.toArray());
    return { lift, local, world, matrices, changed: before.angleTo(f.rig.thighL.quaternion) > .0001 };
  }
  for (const [action, skill] of [['idle', ''], ['run', ''], ['guard', ''], ['attack', 'combo2'], ['skill1', 'girl_s1'], ['ult', 'girl_ult']]) {
    for (let i = 0; i < 15; i++) {
      const input = { ...common, action, skill, actT: i * .83, time: 9 + i * .035, stridePhase: i * .31 };
      const old = measure(input, false);
      const next = measure(input, true);
      if (next.changed) corrected++;
      const near = (a, b) => a.every((value, at) => Math.abs(value - b[at]) < 1e-10);
      assert.ok(near(old.local, next.local), action + ': local bone result');
      assert.ok(near(old.world, next.world), action + ': complete rendered bone hierarchy');
      assert.ok(Math.abs(old.lift - next.lift) < 1e-10);
      oldWork += old.matrices;
      chainWork += next.matrices;
    }
  }
  assert.ok(corrected > 0, 'test exercises corrective IK, not only empty work');
  assert.ok(chainWork < oldWork * .7, 'recalculation is limited to joint chains');
});
