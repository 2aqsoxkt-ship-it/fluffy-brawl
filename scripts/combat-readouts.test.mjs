import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const src = readFileSync(new URL('../src/game/combat-overlay.ts', import.meta.url), 'utf8')
  .replace(/^import .*?\.css';\s*/m, '');
class Stub {
  attrs = new Set();
  children = new Map();
  dataset = {};
  hidden = true;
  style = { setProperty() {} };
  classList = { remove() {}, add() {} };
  querySelector(selector) {
    if (!this.children.has(selector)) this.children.set(selector, new Stub());
    return this.children.get(selector);
  }
  setAttribute(k) { this.attrs.add(k); }
  toggleAttribute(k, set) { if (set) this.attrs.add(k); else this.attrs.delete(k); }
  hasAttribute(k) { return this.attrs.has(k); }
  append(node) { this.node = node; }
  remove() { this.removed = true; }
}
const context = vm.createContext({ document: { createElement: () => new Stub() } });
const mod = new vm.SourceTextModule(stripTypeScriptTypes(src, { mode: 'transform' }), { context });
await mod.link(id => assert.fail(id));
await mod.evaluate();
const { CombatOverlay } = mod.namespace;

const read = (root, note) => {
  const e = root.querySelector(`.co-outcome[data-note="${note}"]`);
  return { e, kind: e.dataset.kind, label: e.querySelector('em').textContent,
    role: e.querySelector('small').textContent, hidden: e.hidden };
};
const hit = { party: 'self', kind: 'hit', label: '19', rank: 2 };
const damage = { party: 'self', kind: 'damage', label: '−24', rank: 4 };

for (const order of [[hit, damage], [damage, hit]]) {
  test('an exchanged hit keeps both local results (' + order[0].kind + ' first)', () => {
    const host = new Stub(), overlay = new CombatOverlay(host);
    for (const cue of order) overlay.showOutcome(cue);
    const { root } = overlay;
    const out = read(root, 'self-outgoing'), incoming = read(root, 'self-incoming');
    assert.deepEqual([out.kind, out.label, out.hidden], ['hit', '19', false]);
    assert.deepEqual([incoming.kind, incoming.label, incoming.hidden], ['damage', '−24', false]);
    assert.notEqual(out.role, incoming.role);
    assert.equal(root.querySelector('.co-injury').hidden, false);
    overlay.update(.75);
    assert.equal(out.e.hidden, true);
    assert.equal(incoming.e.hidden, false, 'offense cannot clear the injury cue');
    overlay.update(.1);
    assert.equal(incoming.e.hidden, true);
    assert.equal(root.querySelector('.co-injury').hidden, true);
  });
}

test('priority is bounded within a lane; manual clear and reduced effects do not lose hit details', () => {
  const overlay = new CombatOverlay(new Stub()), { root } = overlay;
  overlay.showOutcome(damage);
  overlay.showOutcome(hit);
  overlay.showOutcome({ party: 'self', kind: 'whiff', rank: 1 });
  overlay.showOutcome({ party: 'self', kind: 'block', lane: 'incoming', label: '格挡成功', rank: 3 });
  assert.equal(read(root, 'self-outgoing').kind, 'hit');
  assert.equal(read(root, 'self-incoming').kind, 'damage');
  overlay.update(.33);
  overlay.showOutcome({ party: 'self', kind: 'block', lane: 'incoming', label: '格挡成功', rank: 3 });
  assert.equal(read(root, 'self-incoming').label, '格挡成功');
  overlay.setReducedMotion(true);
  overlay.showOutcome(damage);
  assert.equal(root.querySelector('.co-injury').hidden, true);
  assert.equal(read(root, 'self-incoming').kind, 'damage');
  assert.equal(read(root, 'self-outgoing').kind, 'hit');
  overlay.clearOutcomes();
  assert.equal(read(root, 'self-incoming').hidden, true);
  assert.equal(read(root, 'self-outgoing').hidden, true);
  overlay.showOutcome({ party: 'self', kind: 'whiff', rank: 1 });
  assert.equal(read(root, 'self-outgoing').kind, 'whiff');
  overlay.dispose();
  assert.equal(root.removed, true);
});
