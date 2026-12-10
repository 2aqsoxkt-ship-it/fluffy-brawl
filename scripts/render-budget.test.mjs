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
  assert.deepEqual(budget.quality, { pixelRatio: 0.66, shadows: false, effects: 0.58 });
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
  assert.equal(budget.quality.pixelRatio, 1.25);
  assert.equal(budget.quality.effects, .58);
  assert.equal(sample(budget, 49, 15), 1);
  assert.equal(budget.quality.pixelRatio, 1.1);
  assert.equal(budget.quality.effects, .36);
  assert.equal(sample(budget, 16.7, 80), 0);
  assert.equal(sample(budget, 16.7, 160), 1);
  assert.equal(sample(budget, 16.7, 235), 1);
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
  assert.ok(budget.quality.pixelRatio >= 0.65);
  assert.equal(budget.quality.shadows, false);
});

test('sharp mode preserves the drawing buffer under sustained pressure but trims decorative work', () => {
  const budget = new RenderBudget();
  budget.configure({ ...layout, mode: 'sharp', software: true });
  const start = budget.quality;
  assert.ok(start.pixelRatio > .8);
  assert.ok(sample(budget, 58, 120) >= 2);
  assert.equal(budget.quality.pixelRatio, start.pixelRatio);
  assert.ok(budget.quality.effects < start.effects);
  assert.equal(budget.quality.shadows, false);
});

test('ordinary sustained 25ms frames already trigger smoothing before the match drops under 30fps', () => {
  const budget = new RenderBudget();
  budget.configure(layout);
  const origin = budget.quality;
  assert.equal(sample(budget, 25, 29), 1);
  assert.equal(budget.quality.effects, .58);
  assert.equal(sample(budget, 25, 29), 1);
  assert.ok(budget.quality.pixelRatio < origin.pixelRatio);
  assert.equal(sample(budget, 16.7, 160), 0, 'do not undo a good adjustment after one short burst');
});

test('software Auto lowers pixel work without affecting the Sharp override or shadow rules', () => {
  const budget = new RenderBudget();
  budget.configure({ ...layout, software: true });
  assert.equal(budget.quality.pixelRatio, .66);
  assert.ok(budget.quality.effects <= .58);
  sample(budget, 42, 110);
  assert.equal(budget.quality.pixelRatio, .52);
  assert.equal(budget.quality.shadows, false);
  budget.configure({ ...layout, mode: 'sharp', software: true });
  const selected = budget.quality.pixelRatio;
  assert.ok(selected >= .9);
  sample(budget, 42, 110);
  assert.equal(budget.quality.pixelRatio, selected);
});
