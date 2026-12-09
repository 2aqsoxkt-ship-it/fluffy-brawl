import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSoftwareWebGL, RenderBudget } from '../src/game/preferences.ts';

const layout = { mode: 'auto', mobile: true, dpr: 2.5, width: 844, height: 390, software: false, lowPower: false };
const sample = (budget, ms, intervals) => {
  let changes = 0;
  for (let i = 0; i < intervals; i++) if (budget.observe(ms)) changes++;
  return changes;
};

test('software and weak WebGL avoid the expensive first draw, without enabling desktop shadows', () => {
  for (const renderer of ['ANGLE (Google, Vulkan, SwiftShader driver)', 'Microsoft Basic Render Driver', 'llvmpipe']) {
    assert.equal(isSoftwareWebGL({ getExtension: () => null, getParameter: () => renderer }), true);
  }
  assert.equal(isSoftwareWebGL({ getExtension: () => null, getParameter: () => 'ANGLE Intel Graphics Direct3D11' }), false);
  assert.equal(isSoftwareWebGL({ getExtension: () => { throw new Error(); } }), false);
  const budget = new RenderBudget();
  budget.configure({ ...layout, mobile: false, software: true });
  assert.deepEqual(budget.quality, { pixelRatio: 0.8, shadows: false });
  budget.configure({ ...layout, mobile: false, lowPower: true });
  assert.ok(budget.quality.pixelRatio < 1.25 && !budget.quality.shadows);
  budget.configure({ ...layout, mobile: false, width: 1920, height: 1080 });
  assert.ok(budget.quality.pixelRatio < 1 && budget.quality.shadows);
});

test('slower combat drops quality, sustained healthy frames can recover, and single spikes have no effect', () => {
  const budget = new RenderBudget();
  budget.configure(layout);
  assert.equal(budget.quality.pixelRatio, 1.25);
  assert.equal(budget.observe(110), false);
  assert.equal(sample(budget, 16.7, 47), 0);
  assert.equal(sample(budget, 49, 15), 1);
  assert.equal(budget.quality.pixelRatio, 1.0875.toFixed(3) * 1);
  assert.equal(sample(budget, 16.7, 80), 0);
  assert.equal(sample(budget, 16.7, 150), 1);
  assert.equal(budget.quality.pixelRatio, 1.25);
});

test('quality respects smooth mode cap, removes expensive shadows under load, and ignores tab-sized gaps', () => {
  const budget = new RenderBudget();
  budget.configure({ ...layout, mobile: false });
  assert.equal(budget.quality.shadows, true);
  assert.equal(sample(budget, 999, 30), 0);
  assert.equal(sample(budget, 45, 17), 1);
  assert.equal(budget.quality.shadows, false);
  budget.configure({ ...layout, mode: 'smooth', mobile: false });
  assert.equal(budget.quality.pixelRatio, 1.15);
  sample(budget, 110, 150);
  assert.ok(budget.quality.pixelRatio >= 0.54);
  assert.equal(budget.quality.shadows, false);
});
