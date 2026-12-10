import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

registerHooks({ resolve(id, context, next) {
  return next(id.startsWith('.') && id.endsWith('.js') && context.parentURL?.includes('/src/')
    ? id.slice(0, -3) + '.ts' : id, context);
} });

const { buildTripoRig, completeWhiteCatHindRig, poseTripoRig } = await import('../src/game/tripoRig.ts');

async function originalCat() {
  const source = readFileSync(new URL('../public/assets/models/rigged_white_cat.glb', import.meta.url));
  const jsonSize = source.readUInt32LE(12);
  const gltf = JSON.parse(source.subarray(20, 20 + jsonSize));
  // Texture decoding needs a browser; preserve the original geometry, hierarchy, and skin data.
  gltf.textures = [];
  gltf.images = [];
  for (const material of gltf.materials) delete material.pbrMetallicRoughness.baseColorTexture;
  const metadata = Buffer.from(JSON.stringify(gltf));
  const paddedSize = (metadata.length + 3) & ~3;
  const binary = source.subarray(20 + jsonSize);
  const fixture = Buffer.alloc(20 + paddedSize + binary.length, 0x20);
  source.copy(fixture, 0, 0, 20);
  fixture.writeUInt32LE(fixture.length, 8);
  fixture.writeUInt32LE(paddedSize, 12);
  metadata.copy(fixture, 20);
  binary.copy(fixture, 20 + paddedSize);
  const { scene } = await new GLTFLoader().parseAsync(fixture.buffer.slice(fixture.byteOffset, fixture.byteOffset + fixture.byteLength), '');
  const wrapper = new THREE.Group();
  wrapper.add(scene);
  scene.rotation.y = -Math.PI / 2;
  wrapper.updateMatrixWorld(true);
  const bounds = new THREE.Box3().setFromObject(wrapper);
  const center = bounds.getCenter(new THREE.Vector3());
  const scale = .74 / (bounds.max.y - bounds.min.y);
  scene.scale.multiplyScalar(scale);
  scene.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
  assert.equal(completeWhiteCatHindRig(wrapper, .74), true);
  let mesh;
  wrapper.traverse(node => { if (node.isSkinnedMesh) mesh = node; });
  const rig = buildTripoRig(mesh.skeleton, wrapper);
  assert.equal(rig.kind, 'quad');
  assert.equal(mesh.skeleton.bones.includes(rig.fr0), false, 'front-right driver is an unweighted scene parent');
  assert.equal(rig.fr1.parent, rig.fr0);
  assert.equal(rig.bl1.parent, rig.bl0);
  assert.equal(rig.br1.parent, rig.br0);
  return { wrapper, mesh, rig };
}

function makePawSamples({ mesh, rig }) {
  const joints = mesh.geometry.getAttribute('skinIndex'), weights = mesh.geometry.getAttribute('skinWeight');
  const bones = mesh.skeleton.bones;
  const paths = [rig.fr0, rig.fl0, rig.br0, rig.bl0];
  return paths.map(root => {
    const ids = new Set();
    root.traverse(node => { const j = bones.indexOf(node); if (j >= 0) ids.add(j); });
    const selected = [];
    for (let i = 0; i < joints.count; i++) {
      let w = 0;
      for (let k = 0; k < 4; k++) if (ids.has(joints.getComponent(i, k))) w += weights.getComponent(i, k);
      if (w > .9) selected.push(i);
    }
    assert.ok(selected.length > 100, 'real skinned samples attached to ' + root.name);
    return selected.filter((_, i) => i % Math.max(1, Math.floor(selected.length / 48)) === 0);
  });
}

const stand = { action: 'idle', charId: 'duo', skill: '', comboIndex: 1, alive: true,
  actDur: 8, actT: 2, time: Math.PI / 3.7 };

test('the selected cat’s right forepaw does not accumulate twist when a pose is rendered repeatedly', async () => {
  const f = await originalCat();
  const paws = makePawSamples(f);
  const snapshot = indices => indices.map(i => f.mesh.getVertexPosition(i, new THREE.Vector3()));
  for (const isSub of [false, true]) for (const action of ['idle', 'ko', 'respawn']) {
    // Drawing the same pose 120 times corresponds to no progress on the action clock.
    const pose = () => {
      poseTripoRig(f.rig, { ...stand, isSub, action, alive: action !== 'ko' });
      f.wrapper.updateMatrixWorld(true);
    };
    pose();
    const before = snapshot(paws[0]), q = f.rig.fr0.quaternion.clone();
    for (let i = 0; i < 120; i++) pose();
    const after = snapshot(paws[0]), deg = q.angleTo(f.rig.fr0.quaternion) * 180 / Math.PI;
    const drift = Math.max(...before.map((p, i) => p.distanceTo(after[i])));
    assert.ok(deg < .05 && drift < .00005, `${action} (partner ${isSub}): forepaw changed ${deg}° and ${drift} units without advancing the animation`);
  }
});

test('the cat still moves every original skinned paw and the completed rear legs while running', async () => {
  const f = await originalCat(), paws = makePawSamples(f);
  const stride = phase => {
    poseTripoRig(f.rig, { ...stand, action: 'run', strideSpeed: 5.2, stridePhase: phase });
    f.wrapper.updateMatrixWorld(true);
    return paws.map(indices => indices.map(i => f.mesh.getVertexPosition(i, new THREE.Vector3())));
  };
  const a = stride(Math.PI / 2), b = stride(3 * Math.PI / 2);
  for (let paw = 0; paw < paws.length; paw++) {
    assert.ok(Math.max(...a[paw].map((p, i) => p.distanceTo(b[paw][i]))) > .05, 'walking pose must really move skinned paw ' + paw);
  }
});
