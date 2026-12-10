import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { DECOR, DecorParticles } from '../src/game/decor-particles.ts';
import { BattleRenderPacer, RenderPacer } from '../src/game/render-pacing.ts';

test('batches dust, aura and hit satellites in one reused, capped instanced mesh', () => {
  const batch = new DecorParticles(new THREE.Texture());
  const host = new THREE.Group().add(batch.mesh);
  const active = batch.mesh.geometry;
  const center = active.getAttribute('pCenter');
  assert.equal(batch.count, 0);
  assert.equal(batch.mesh.visible, false);
  for (let i = 0; i < 400; i++) batch.emit(i % 2 ? DECOR.dust : DECOR.strongSpark, 3, 5, 2, 4, 1, 0, 0xffbddd);
  assert.equal(host.children.length, 1);
  assert.equal(active.instanceCount, 192);
  assert.deepEqual(center.data.updateRanges, [{ start: 0, count: 192 * 8 }]);
  assert.equal(batch.mesh.visible, true);
  batch.update(.24);
  assert.equal(batch.count, 192);
  batch.update(.20);
  assert.equal(batch.count, 0);
  assert.equal(batch.mesh.visible, false);
  batch.emit(DECOR.aura, -2, 9, 1, 0, 2.5, 0, 0xcaffeb);
  batch.update(.10);
  assert.equal(batch.count, 1);
  assert.deepEqual([center.getX(0), center.getY(0), center.getZ(0)], [-2, 9.25, 1]);
  assert.ok(active.getAttribute('pAlpha').getX(0) < .9);
  batch.clear();
  batch.emit(DECOR.dust, 0, 0, 0, 0, .5, 0, 0xffffff);
  assert.equal(batch.mesh.geometry, active);
  assert.equal(active.getAttribute('pCenter'), center);
  assert.equal(active.instanceCount, 1);
});

test('disposing a battle releases the pool GPU resources without touching a shared radial texture', () => {
  const texture = new THREE.Texture();
  const batch = new DecorParticles(texture);
  const host = new THREE.Group().add(batch.mesh);
  let geometries = 0, materials = 0;
  batch.mesh.geometry.addEventListener('dispose', () => { geometries++; });
  batch.mesh.material.addEventListener('dispose', () => { materials++; });
  texture.addEventListener('dispose', () => assert.fail('radial source is owned by the asset cache'));
  batch.emit(DECOR.trail, 0, 2.2, 0, 0, 0, 0, 0xffffff);
  batch.dispose();
  assert.deepEqual([geometries, materials, host.children.length, batch.count], [1, 1, 0, 0]);
});

test('draw pacing limits 120Hz to 60 draws and desktop shadow passes to 30 without accumulating catch-up jobs', () => {
  const game = new RenderPacer(), shadow = new RenderPacer();
  let updates = 0, rendered = 0, shaded = 0;
  for (let i = 0; i < 120; i++) {
    updates++;
    const t = i * 1000 / 120 + (i % 3 - 1) * .14;
    if (!game.take(t, 60)) continue;
    rendered++;
    if (shadow.take(t, 30)) shaded++;
  }
  assert.equal(updates, 120);
  assert.equal(rendered, 60);
  assert.equal(shaded, 30);
  assert.equal(game.take(15_000, 60), true);
  assert.equal(game.take(15_001, 60), false);
  game.reset();
  assert.equal(game.take(15_002, 60), true);
});

test('battle divides a steady high-refresh callback clock evenly instead of alternating visible intervals', () => {
  for (const [native, expected] of [[60, 60], [90, 45], [100, 50], [120, 60], [144, 48], [165, 55], [240, 60]]) {
    const game = new BattleRenderPacer();
    const drawn = [];
    for (let i = 0; i <= native * 4; i++) {
      const t = i * 1000 / native + Math.sin(i * .47) * .22;
      if (game.take(t) && i > 80) drawn.push(t);
    }
    assert.equal(game.targetHz, expected, String(native));
    const targetMs = 1000 / expected;
    assert.ok(drawn.length > 30);
    assert.ok(drawn.slice(1).every((t, i) => Math.abs(t - drawn[i] - targetMs) < .5), String(native));
  }
});

test('battle rejects inconsistent callbacks, draws once after a stall and re-detects after reset', () => {
  const game = new BattleRenderPacer();
  let t = 0;
  for (let i = 0; i < 140; i++) { t += i % 2 ? 9.3 : 13.4; game.take(t); }
  assert.equal(game.targetHz, 60);
  for (let i = 0; i < 150; i++) { t += 1000 / 90; game.take(t); }
  assert.equal(game.targetHz, 45);
  assert.ok(game.take(t + 490));
  assert.equal(game.targetHz, 60);
  assert.equal(game.take(t + 491), false);
  game.reset();
  assert.ok(game.take(t + 492));
});

test('pacing does not skip a warm 60Hz background or weak 33Hz machine already submitting at its own cadence', () => {
  for (const native of [33, 60]) {
    const game = new RenderPacer();
    const draws = Array.from({ length: native }, (_, i) => game.take(i * 1000 / native, 60));
    assert.equal(draws.every(Boolean), true);
  }
});

test('a 60Hz callback arriving slightly early after a late battle draw does not skip again', () => {
  const game = new RenderPacer();
  const samples = [0, 16.7, 33.4, 66.2, 81.9, 98.8, 115.3, 147.4, 162.6, 179.2];
  assert.ok(samples.every(t => game.take(t, 60)));
});

test('paced battle releases an obsolete 90 Hz lock quickly without treating a short interruption as a new display clock', () => {
  for (let warm = 180; warm < 216; warm++) {
    const p = new BattleRenderPacer();
    let now = 0, i = 0;
    const frame = (hz) => {
      now += 1000 / hz;
      const t = now + Math.sin((i++) * .47) * .22;
      return { t, drew: p.take(t) };
    };
    for (let j = 0; j < warm; j++) frame(90);
    assert.equal(p.targetHz, 45);
    const measured = Array.from({ length: 72 }, () => frame(60)).filter(s => s.drew);
    assert.equal(p.targetHz, 60);
    assert.ok(measured.length >= 69, 'the stale 45 Hz target must not skip for a whole second');
    assert.ok(measured.slice(1).filter((e, i) => e.t - measured[i].t > 24).length <= 2);

    const transient = new BattleRenderPacer();
    for (let j = 0; j < warm; j++) transient.take(j * 1000 / 90);
    let t = (warm - 1) * 1000 / 90;
    for (let j = 0; j < 6; j++) transient.take(t += 1000 / 60);
    assert.equal(transient.targetHz, 60);
    for (let j = 0; j < 4; j++) transient.take(t += 1000 / 90);
    assert.equal(transient.targetHz, 45, 'restore the previous cadence after four consistent callbacks');
    transient.take(t += 2000 / 90);
    assert.equal(transient.targetHz, 45, 'one missed callback is not a new rate');
  }
});

test('compatible 120 to 60 Hz clocks do not skip otherwise usable 60 Hz callbacks', () => {
  const p = new BattleRenderPacer();
  let t = 0;
  for (let i = 0; i < 175; i++) p.take(t += 1000 / 120);
  for (let i = 0; i < 72; i++) assert.ok(p.take(t += 1000 / 60));
});
