
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
registerHooks({ resolve(name, context, next) {
  return next(name.startsWith('.') && name.endsWith('.js') && context.parentURL?.includes('/src/') ? name.slice(0, -3) + '.ts' : name, context);
} });
const { BasicAttackGuide } = await import('../src/game/basic-attack-guide.ts');
const { groundHeight, getStage } = await import('../src/shared/stages.ts');

test('reticle follows the terrain at its declared reach and draws only a visible chosen target', () => {
  const g = new BasicAttackGuide();
  const stage = getStage('canyon');
  const origin = { x: 1.23, z: 5.14 };
  g.update(stage, { origin, range: 1.85, mode: 'empty' });
  const [ring, target, heading] = g.group.children;
  const a = ring.geometry.attributes.position;
  assert.equal(a.count, 96);
  assert.equal(ring.geometry.index.count, 288);
  assert.equal(ring.userData.radius, 1.85);
  assert.equal(target.visible, false);
  assert.equal(heading.visible, false);
  for (let i = 0; i < a.count; i += 2) {
    const inner = Math.hypot(a.getX(i) - origin.x, a.getZ(i) - origin.z);
    const outer = Math.hypot(a.getX(i + 1) - origin.x, a.getZ(i + 1) - origin.z);
    assert.ok(Math.abs((inner + outer) / 2 - 1.85) < 2e-6);
    for (const j of [i, i + 1]) {
      const floor = groundHeight(stage, a.getX(j), a.getZ(j));
      assert.ok(Math.abs(a.getY(j) - floor - .057) < 2e-6);
    }
  }
  g.update(stage, { origin, range: 1.85, mode: 'ready', face: Math.PI, target: { x: origin.x, z: origin.z - 2, radius: .6 } });
  assert.equal(target.visible, true);
  assert.equal(heading.visible, true);
  const tip = heading.geometry.attributes.position;
  assert.ok(tip.getZ(5) < origin.z - 1.5);
  assert.ok(Math.abs(tip.getX(5) - origin.x) < 1e-6);
  g.update(stage, { origin, range: 1.85, mode: 'empty' });
  assert.equal(target.visible, false);
  assert.equal(heading.visible, false);
  g.update(stage, null);
  assert.equal(g.group.visible, false);
  g.dispose();
});

test('reuses the same three meshes without per-frame position uploads at rest', () => {
  const g = new BasicAttackGuide();
  const stage = getStage('harbor');
  const c = {origin:{x:0,z:0}, range:1.85, mode:'ready', face:0, target:{x:0,z:1,radius:.6}};
  g.update(stage,c);
  const meshes=[...g.group.children];
  const attrs=meshes.map(m=>m.geometry.attributes.position);
  const versions=attrs.map(a=>a.version);
  for (let i=0;i<90;i++) g.update(stage,c);
  assert.deepEqual(attrs.map(a=>a.version),versions);
  g.update(stage,{...c,origin:{x:.12,z:.04}});
  assert.equal(attrs[0].version,versions[0]+1);
  assert.equal(attrs[1].version,versions[1]);
  assert.equal(attrs[2].version,versions[2]+1);
  assert.deepEqual(g.group.children,meshes);
  g.dispose();
});
