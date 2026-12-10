import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';
import * as THREE from 'three';
import { DECOR, DecorParticles } from '../src/game/decor-particles.ts';

async function loadFx() {
  const source = stripTypeScriptTypes(fs.readFileSync(new URL('../src/game/fx.ts', import.meta.url), 'utf8'), { mode: 'transform' });
  const cx = vm.createContext({});
  const fx = new vm.SourceTextModule(source, { context: cx });
  await fx.link(id => {
    if (id === 'three') return new vm.SyntheticModule(Object.keys(THREE), function () {
      for (const key of Object.keys(THREE)) this.setExport(key, THREE[key]);
    }, { context: cx });
    if (id === './decor-particles.js') return new vm.SyntheticModule(['DECOR', 'DecorParticles'], function () {
      this.setExport('DECOR', DECOR);
      this.setExport('DecorParticles', DecorParticles);
    }, { context: cx });
    assert.equal(id, './assets.js');
    return new vm.SyntheticModule(['radialTexture', 'glowSprite'], function () {
      this.setExport('radialTexture', () => { throw new Error('combatTrace does not use any texture'); });
      this.setExport('glowSprite', () => { throw new Error('combatTrace does not use sprites'); });
    }, { context: cx });
  });
  await fx.evaluate();
  return fx.namespace.Fx;
}

test('fight traces preserve world height, share cached geometry and recycle only finished materials', async () => {
  const Fx = await loadFx();
  const fx = new Fx();
  const position = new THREE.Vector3(-3.2, 4.705, 6.10);
  const first = ['duo', 'office', 'girl'].map(charId => fx.combatTrace({ charId, position, kind: 'hit', face: -0.7 }));
  assert.equal(new Set(first.map(x => x.children[0].geometry.attributes.position.count)).size, 3);
  assert.equal(new Set(first.map(x => x.children[0].material)).size, 3);
  for (const g of first) {
    assert.deepEqual(g.position.toArray(), position.toArray());
    assert.equal(g.rotation.y, -.7);
  }
  const hit = first[0].children[0];
  let materialDisposals = 0, geometryDisposals = 0;
  hit.material.addEventListener('dispose', () => materialDisposals++);
  hit.geometry.addEventListener('dispose', () => geometryDisposals++);
  fx.update(.11);
  assert.ok(first[0].position.equals(position));
  fx.update(.30);
  assert.equal(fx.group.children.length, 0);
  assert.equal(materialDisposals, 0);
  assert.equal(geometryDisposals, 0);
  const again = fx.combatTrace({ charId: 'duo', position, kind: 'hit', face: 0 }).children[0];
  assert.equal(again.geometry, hit.geometry);
  assert.ok(first.some(g => g.children[0].material === again.material));
  assert.equal(again.material.opacity, .91, 'reused material starts at the new trace opacity');
  fx.dispose();
  assert.equal(materialDisposals, 1);
  assert.equal(geometryDisposals, 0);
});

test('release, whiff, hit and guarded traces differ independently of fighter silhouettes', async () => {
  const Fx = await loadFx();
  const fx = new Fx();
  const values = Object.fromEntries(['swing','hit','guard','whiff','damage','ultimate'].map(kind => {
    const g = fx.combatTrace({ charId: 'girl', position: new THREE.Vector3(0, 1.2, 0), kind, face: 0 });
    return [kind, { g, mesh: g.children[0] }];
  }));
  assert.ok(values.swing.mesh.material.opacity < values.whiff.mesh.material.opacity);
  assert.ok(values.whiff.mesh.material.opacity < values.hit.mesh.material.opacity);
  assert.ok(values.whiff.mesh.geometry.attributes.position.count < values.hit.mesh.geometry.attributes.position.count);
  assert.notEqual(values.guard.mesh.geometry, values.hit.mesh.geometry);
  assert.notEqual(values.damage.mesh.material.color.getHex(), values.hit.mesh.material.color.getHex());
  assert.ok(values.ultimate.g.scale.x > values.hit.g.scale.x);
  fx.update(.18);
  assert.equal(values.swing.g.parent, null);
  assert.equal(values.whiff.g.parent, fx.group);
  fx.clear();
});

test('trace material cache is bounded and overlapping traces never share mutable color or opacity', async () => {
  const Fx = await loadFx();
  const fx = new Fx();
  let retired = 0;
  for (let i = 0; i < 21; i++) {
    const material = fx.combatTrace({ charId: 'girl', position: new THREE.Vector3(), kind: 'hit', face: 0 }).children[0].material;
    material.addEventListener('dispose', () => retired++);
  }
  fx.clear();
  assert.equal(retired, 9);
  const a = fx.combatTrace({ charId: 'duo', position: new THREE.Vector3(), kind: 'damage', face: 0 }).children[0].material;
  const b = fx.combatTrace({ charId: 'office', position: new THREE.Vector3(), kind: 'swing', face: 0 }).children[0].material;
  assert.notEqual(a, b);
  assert.notEqual(a.opacity, b.opacity);
  assert.notEqual(a.color.getHex(), b.color.getHex());
  fx.dispose();
  assert.equal(retired, 21);
});
