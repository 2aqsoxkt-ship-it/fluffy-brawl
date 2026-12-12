import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { test } from 'node:test';
import * as THREE from 'three';
import { DECOR, DecorParticles } from '../src/game/decor-particles.ts';
import { SkillTrail } from '../src/game/skill-trail.ts';

test('each skill uses one cached trail and follows its own release window', () => {
  const shapes = new Set();
  for (const actor of ['duo','office','girl']) {
    const a = new SkillTrail(actor), b = new SkillTrail(actor);
    assert.notEqual(a.mesh.material, b.mesh.material);
    for (const slot of ['s1','s2','s3','ult']) {
      const skill = actor + '_' + slot;
      for (const alt of slot === 'ult' ? [false] : [false, true]) {
        a.update(skill, alt, -.01, 0, 1);
        assert.equal(a.mesh.visible, false);
        a.update(skill, alt, 0, 0, 1);
        b.update(skill, alt, 2, 1, 1);
        assert.ok(a.mesh.visible && b.mesh.visible && a.mesh.scale.x * b.mesh.scale.x < 0);
        const geo = a.mesh.geometry;
        assert.equal(geo, b.mesh.geometry);
        assert.equal(geo.attributes.position.count, geo.attributes.color.count);
        assert.ok(geo.attributes.position.array.every(Number.isFinite));
        assert.ok(geo.index.array.every(i => i < geo.attributes.position.count));
        assert.ok(geo.boundingSphere.radius > 0 && geo.boundingSphere.radius < 4);
        assert.equal(a.mesh.children.length, 0);
        shapes.add(geo);
        a.update(skill, alt, slot === 'ult' ? 7 : 6, 0, 1);
        assert.equal(a.mesh.visible, false);
      }
    }
    a.dispose();
    b.dispose();
  }
  const support = new SkillTrail('duo');
  for (const id of ['relay_shield','desk_cleanse','light_step']) {
    support.update('support_' + id, false, 1, 0, 1);
    assert.ok(support.mesh.visible && support.mesh.geometry.attributes.position.array.every(Number.isFinite));
    shapes.add(support.mesh.geometry);
  }
  support.dispose();
  assert.equal(shapes.size, 24);
});

async function loadFx(assets = {}) {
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
      this.setExport('radialTexture', assets.radialTexture ?? (() => { throw new Error('combatTrace does not use any texture'); }));
      this.setExport('glowSprite', assets.glowSprite ?? (() => { throw new Error('combatTrace does not use sprites'); }));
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

test('warms real effect shaders one at a time without adding visible effects', async () => {
  const radial = new THREE.Texture();
  const Fx = await loadFx({ radialTexture: () => radial });
  const fx = new Fx();
  const scene = new THREE.Scene().add(fx.group), camera = new THREE.PerspectiveCamera();
  const warm = [], textures = [];
  const renderer = {
    compileAsync(object, actualCamera, target) {
      assert.equal(actualCamera, camera);
      assert.equal(target, scene);
      warm.push(object);
      return Promise.resolve(object);
    },
    initTexture(texture) { textures.push(texture); },
  };
  for (let i = 0; i < 10; i++) {
    fx.warmNext(renderer, camera, scene);
    assert.equal(warm.length, Math.min(i + 1, 5));
  }
  assert.deepEqual(textures, [radial]);
  assert.deepEqual(fx.group.children, [warm[4]]);
  assert.equal(warm[4].visible, false);
  const trace = fx.combatTrace({ charId: 'duo', kind: 'swing', position: new THREE.Vector3(), face: 0 });
  assert.equal(trace.children[0].material, warm[0].material);
  assert.equal(warm[0].material, warm[1].material);
  assert.equal(warm[0].geometry.getAttribute('normal').count, warm[0].geometry.getAttribute('position').count);
  assert.equal(warm[1].geometry.hasAttribute('normal'), true);
  fx.ringShock(new THREE.Vector3(), 1.2, 0x00caff);
  assert.equal(fx.group.children[2].material, warm[2].material);
  fx.dispose();
  assert.equal(fx.group.children.length, 0);
});

test('successive impact rings and two-part warnings reuse materials with no double return or shared active opacity', async () => {
  const Fx = await loadFx();
  const fx = new Fx();
  const center = new THREE.Vector3(-2, 1.4, 4);
  const testRing = (color, time) => {
    fx.ringShock(center, 1.4, color, time);
    return fx.group.children.at(-1);
  };
  const one = testRing(0xff4411, .15);
  const two = testRing(0x2222ff, .45);
  assert.notEqual(one.material, two.material);
  assert.equal(one.material.blending, THREE.AdditiveBlending);
  fx.update(.2);
  const three = testRing(0x24feca, .17);
  assert.equal(three.material, one.material);
  assert.equal(three.material.color.getHex(), 0x24feca);
  assert.equal(three.material.opacity, .8);
  assert.equal(two.material.color.getHex(), 0x2222ff);

  const make = () => fx.groundWarning(2, 4, 1.8, 0xff9143, (x,z) => .3*x-.05*z, () => true);
  const first = make();
  const group = fx.group.children.at(-1);
  const firstMats = group.children.map(o => o.material);
  let freed = 0;
  for (const mesh of group.children) mesh.geometry.addEventListener('dispose', () => freed++);
  first.dispose();
  first.dispose();
  assert.equal(freed, 2);
  const next = make();
  const newest = fx.group.children.at(-1);
  const [fill, edge] = newest.children.map(o => o.material);
  assert.ok(firstMats.includes(fill) && firstMats.includes(edge));
  assert.notEqual(fill, edge);
  next.update(.5);
  first.update(0); // A retired warning cannot write to another warning's opacity.
  assert.equal(fill.opacity, .14);
  assert.equal(edge.opacity, .755);
  let materialsFreed = 0;
  for (const material of [...firstMats, one.material, two.material]) material.addEventListener('dispose', () => materialsFreed++);
  fx.dispose();
  assert.equal(fx.group.children.length, 0);
  assert.equal(materialsFreed, 4);
});

test('impact glows reset on reuse and release materials at teardown', async () => {
  let freed = 0;
  const Fx = await loadFx({ glowSprite: () => {
    const s = new THREE.Sprite();
    s.material.addEventListener('dispose', () => freed++);
    return s;
  }});
  const fx = new Fx(), p = new THREE.Vector3(1, 2, 3);
  fx.glow(p, 0xff0000, 2);
  const first = fx.group.children[0];
  fx.update(.3);
  fx.glow(p, 0x123456, 1.5);
  assert.equal(first, fx.group.children[0]);
  assert.equal(first.material.color.getHex(), 0x123456);
  assert.equal(first.material.opacity, .9);
  assert.equal(first.scale.x, 1.5);
  for (let i = 0; i < 19; i++) fx.glow(p, 0, 1);
  fx.clear();
  assert.equal(freed, 8);
  fx.dispose();
  assert.equal(freed, 20);
});

test('beam materials keep original two-sided blending and do not expire additive ring programs', async () => {
  const Fx = await loadFx({ glowSprite: () => new THREE.Sprite(new THREE.SpriteMaterial()) });
  const fx = new Fx();
  const from = new THREE.Vector3(0, 1.25, 0);
  const to = new THREE.Vector3(-1.25, 1.75, 3);
  fx.beam(from, to, 0x112233, .12, .22);
  const first = fx.group.children[0];
  fx.ringShock(from, 1, 0xffffff, .4);
  const ring = fx.group.children[2].material;
  assert.equal(first.material.forceSinglePass, false);
  assert.equal(ring.forceSinglePass, true);
  fx.update(.2);
  fx.beam(from, to, 0x3344ff, .12, .22);
  const second = fx.group.children[1];
  assert.equal(first.material, second.material);
  assert.notEqual(second.material, ring);
  assert.equal(second.material.opacity, .9);
  fx.dispose();
});
