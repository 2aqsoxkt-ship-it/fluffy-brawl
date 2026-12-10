import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import * as utility from '../src/shared/utility.ts';

function load(file, names) {
  const js = stripTypeScriptTypes(readFileSync(new URL(file, import.meta.url), 'utf8'), { mode: 'transform' })
    .replace(/^import .*$/gm, '').replace(/^export /gm, '');
  return new vm.Script(js + '\n({' + names.join(',') + '});').runInNewContext({
    getUtility: utility.getUtility, isUtilityId: utility.isUtilityId, HTMLElement: Element,
  });
}

class Element {
  tagName = 'BUTTON';
  dataset = {};
  attrs = new Map();
  classes = new Set();
  children = new Map();
  properties = {};
  classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) };
  style = { setProperty: (key, val) => { this.properties[key] = val; } };
  querySelector(key) {
    if (!this.children.has(key)) this.children.set(key, new Element());
    return this.children.get(key);
  }
  setAttribute(k, v) { this.attrs.set(k, v); }
  getAttribute(k) { return this.attrs.get(k); }
}

const { TouchInput } = load('../src/game/input.ts', ['TouchInput']);
const { readCombatUtility, saveCombatUtility } = load('../src/ui/combat-utility-panel.ts', ['readCombatUtility', 'saveCombatUtility']);

function controls() {
  const button = new Element(), ring = new Element(), time = new Element();
  ring.firstElementChild = ring.querySelector('path');
  const input = Object.assign(Object.create(TouchInput.prototype), {
    buttons: new Map([['utility', button]]), cdMaps: new Map([['utility', ring]]), cdTexts: new Map([['utility', time]]), cdDegrees: new Map(),
    enabled: true, pending: [], keys: new Set(), dirX: 1, dirZ: 0, mag: 1, dash: false, onGesture: () => {},
  });
  const key = (options = {}) => {
    const e = { key: 'f', target: null, preventDefault() { this.defaultPrevented = true; }, ...options };
    input.onKey(e, true);
    return e.defaultPrevented ?? false;
  };
  return { input, key, button, ring, time };
}

test('stores exactly one utility and defaults safely when browser storage is invalid or denied', () => {
  const values = new Map();
  const storage = { setItem: (...args) => values.set(...args), getItem: key => values.get(key) };
  assert.equal(readCombatUtility(storage), 'blink');
  saveCombatUtility(storage, 'cleanse');
  assert.equal(readCombatUtility(storage), 'cleanse');
  saveCombatUtility(storage, 'heal');
  saveCombatUtility(storage, 'unsupported');
  assert.equal(readCombatUtility(storage), 'heal');
  assert.equal(readCombatUtility({ getItem: () => { throw Error('storage denied'); } }), 'blink');
  assert.doesNotThrow(() => saveCombatUtility({ setItem: () => { throw Error('storage denied'); } }, 'heal'));
});

test('authoritative utility selection replaces its title; seconds, ring and gate come from snapshots', () => {
  const { input, key, button, ring, time } = controls();
  input.setUtility('heal');
  input.updateUtility({ utilityId: 'cleanse', utilityReady: true, utilityCooldown: 0 }, true);
  assert.equal(button.querySelector('.label').textContent, '净化');
  assert.equal(button.getAttribute('aria-disabled'), 'false');
  assert.ok(button.classes.has('utility-ready'));
  input.updateUtility({ utilityId: 'cleanse', utilityReady: false, utilityCooldown: 14, utilityCooldownTotal: 28 }, true);
  assert.equal(ring.firstElementChild.getAttribute('d'), 'M50 50 L50 0 A50 50 0 0 1 50.000 100.000 Z');
  assert.ok(ring.classes.has('on'));
  assert.equal(time.textContent, '14');
  assert.match(button.getAttribute('aria-label'), /冷却 14 秒/);
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  key();
  assert.equal(input.buildFrame(1).utility, false);
  input.updateUtility({}, true);
  assert.equal(button.querySelector('.label').textContent, '闪步');
  assert.match(button.getAttribute('aria-label'), /本局未启用/);
  assert.equal(button.getAttribute('aria-disabled'), 'true');
});

test('F preserves press direction, never repeats a queued cast or interferes with browser/other skills', () => {
  const { input, key, button } = controls();
  input.updateUtility({ utilityId: 'blink', utilityReady: true }, true);
  assert.equal(key({ ctrlKey: true }), false);
  const field = new Element(); field.tagName = 'INPUT';
  assert.equal(key({ target: field }), false);
  assert.equal(key({ repeat: true }), false);
  assert.equal(key({ key: ' ', target: button }), false, 'focused utility button owns its Space activation');
  assert.equal(key(), true);
  key();
  input.dirX = 0; input.dirZ = -1;
  key({ key: 'e' });
  const a = input.buildFrame(1), b = input.buildFrame(2), c = input.buildFrame(3);
  assert.deepEqual([a.utility, a.swap, a.actionMx, a.actionMz, a.mx, a.mz], [true, false, 1, 0, 0, -1]);
  assert.deepEqual([b.utility, b.swap], [false, true]);
  assert.deepEqual([c.utility, c.swap], [false, false]);
  input.updateUtility({ utilityId: 'blink', utilityReady: true }, false);
  key(); assert.equal(input.buildFrame(4).utility, false);
});
