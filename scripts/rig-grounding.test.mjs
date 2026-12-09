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
