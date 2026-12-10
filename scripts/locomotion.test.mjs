import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import * as THREE from 'three';

registerHooks({ resolve(id, context, next) {
  return next(id.startsWith('.') && id.endsWith('.js') && context.parentURL?.includes('/src/')
    ? id.slice(0, -3) + '.ts' : id, context);
} });

const { advanceStride, groundStep, turnStep, visualStrideScale } = await import('../src/game/motion.ts');
const { createOfficeChair, keepChairCastersUpright, rollOfficeCasters } = await import('../src/game/model-standby.ts');
const angle = 2 * Math.PI;
const close = (x, y, tolerance = 1e-7) => assert.ok(Math.abs(x - y) < tolerance, `${x} vs ${y}`);

test('walking spends a continuous sweep grounded, then lifts the returning foot', () => {
  let supporting = 0, returning = 0;
  for (let i = 0; i < 500; i++) {
    const u = i / 500, step = groundStep(angle * u), opposite = groundStep(angle * u, .5);
    assert.ok(step.lift === 0 || opposite.lift === 0, 'one of the two steps is still in its stance phase');
    if (u > .1 && u < .42) {
      close(step.plant, 1);
      close(step.lift, 0);
      close(step.forward, 1 - 2 * u / .55);
      supporting++;
    }
    if (u > .67 && u < .87) {
      assert.ok(step.lift > .45);
      close(step.plant, 0);
      returning++;
    }
  }
  assert.ok(supporting > 100 && returning > 90);
  for (const u of [0, .55, 1]) {
    const a = groundStep(angle * (u - .000001)), b = groundStep(angle * (u + .000001));
    close(a.forward, b.forward, .00001);
    close(a.lift, b.lift, .00001);
    close(a.plant, b.plant, .00001);
  }
});

test('the visual stride counts ground travel rather than leaving a planted character running in place', () => {
  assert.ok(visualStrideScale('duo', false) < visualStrideScale('girl', false));
  const start = { phase: 0, speed: 0 }, dt = 1 / 60;
  const moving = advanceStride(start, .068, dt, true, false, visualStrideScale('girl', false));
  const wall = advanceStride(moving, 0, dt, true, false);
  const warp = advanceStride(moving, 4, dt, true, false);
  assert.ok(moving.phase > 0 && moving.speed > 0);
  close(wall.phase, moving.phase); close(warp.phase, moving.phase);
  assert.ok(wall.speed < moving.speed && warp.speed < moving.speed);
  let face = 0;
  for (let i = 0; i < 8; i++) face = turnStep(face, Math.PI / 2, dt, 37);
  assert.ok(face > 1.51 && face <= Math.PI / 2, 'eight frames into a turn the visual torso faces the intended side');
});

test('chair tread follows real displacement without extra object, leaning base, or idle motion', () => {
  const chair = createOfficeChair(1.38, new THREE.Texture());
  const originalBase = chair.base.children.length;
  const old = new THREE.Matrix4(), moving = new THREE.Matrix4(), stopped = new THREE.Matrix4();
  chair.rollMarks.getMatrixAt(chair.firstRollMark, old);
  rollOfficeCasters(chair, .061);
  chair.rollMarks.getMatrixAt(chair.firstRollMark, moving);
  assert.ok(!moving.equals(old));
  assert.equal(chair.base.children.length, originalBase);
  rollOfficeCasters(chair, 0);
  chair.rollMarks.getMatrixAt(chair.firstRollMark, stopped);
  assert.ok(stopped.equals(moving));
  const body = new THREE.Group();
  body.rotation.set(.4, -.1, .22);
  body.position.y = .12;
  body.add(chair.base);
  keepChairCastersUpright(chair, body, true);
  body.updateMatrixWorld(true);
  close(chair.base.getWorldPosition(new THREE.Vector3()).y, 0);
  assert.ok(chair.base.getWorldQuaternion(new THREE.Quaternion()).angleTo(new THREE.Quaternion()) < 1e-5);
  for (const geometry of chair.geometries) geometry.dispose();
  for (const material of chair.materials) material.dispose();
});
