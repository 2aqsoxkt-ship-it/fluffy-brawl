import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';

async function harness(waapi = true) {
  const counts = { transforms: 0, classToggles: 0, textWrites: 0, layoutReads: 0, animations: 0, cancelled: 0 };
  const frames = new Map();
  let frameId = 0;
  class Element {
    children = [];
    cached = new Map();
    parentElement = null;
    classes = new Set();
    attrs = new Map();
    classList = {
      add: (...tokens) => tokens.forEach(t => this.classes.add(t)),
      remove: (...tokens) => tokens.forEach(t => this.classes.delete(t)),
      toggle: (key, state) => {
        counts.classToggles++;
        if (state) this.classes.add(key); else this.classes.delete(key);
      },
    };
    style = new Proxy({ setProperty() {} }, {
      set(target, key, value) {
        if (key === 'transform') counts.transforms++;
        return Reflect.set(target, key, value);
      },
    });
    text = '';
    get offsetWidth() { counts.layoutReads++; return 100; }
    set textContent(value) { this.text = value; counts.textWrites++; }
    get textContent() { return this.text; }
    set innerHTML(_) { this.children.length = 0; }
    querySelector(key) {
      if (!this.cached.has(key)) {
        const el = new Element();
        el.parentElement = new Element();
        if (key === '.stamina-meter' || key === '.mana-meter') el.parentElement.hidden = true;
        this.cached.set(key, el);
      }
      return this.cached.get(key);
    }
    setAttribute(key, value) { this.attrs.set(key, value); }
    appendChild(el) { el.parentElement = this; this.children.push(el); }
    remove() { this.parentElement?.children.splice(this.parentElement.children.indexOf(this), 1); }
    addEventListener() {}
  }
  if (waapi) Element.prototype.animate = () => {
    counts.animations++;
    return { cancel() { counts.cancelled++; } };
  };
  const context = vm.createContext({
    document: { createElement: () => new Element() },
    requestAnimationFrame: (f) => { frames.set(++frameId, f); return frameId; },
    cancelAnimationFrame: (id) => frames.delete(id),
  });
  const imports = {
    three: THREE,
    '../shared/characters.js': { getChar: () => ({ hp: 100, color: '#fff', ult: { manaCost: 32 } }) },
    '../shared/constants.js': { MANA_MAX: 100, STAMINA_MAX: 100, ULT_COST: 100 },
  };
  const source = stripTypeScriptTypes(readFileSync(new URL('../src/ui/hud.ts', import.meta.url), 'utf8'), { mode: 'transform' });
  const mod = new vm.SourceTextModule(source, { context });
  await mod.link(name => {
    const exports = imports[name];
    return new vm.SyntheticModule(Object.keys(exports), function() {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await mod.evaluate();
  const hud = new mod.namespace.Hud(new Element(), new Element());
  const roster = ['a', 'b', 'c'].map(id => ({ id, name: id, charId: 'girl' }));
  hud.setRoster(roster, 'a');
  const clearCounts = () => { for (const key of Object.keys(counts)) counts[key] = 0; };
  const advance = () => {
    const scheduled = [...frames.values()]; frames.clear();
    for (const f of scheduled) f();
  };
  const snap = () => ({ timeLeft: 89.8, phase: 'fight', rules: { lives: 2, durationSec: 90 },
    players: roster.map(({ id }) => ({ id, hp: 100, maxHp: 100, lives: 2, alive: true, energy: 0, shield: 100, mana: 100, maxMana: 100, stamina: 100 })) });
  return { hud, counts, clearCounts, snap, advance };
}

test('a 3-player HUD makes no render mutations across 90 unchanged snapshots', async () => {
  const { hud, counts, clearCounts, snap } = await harness();
  hud.update(snap(), 'a');
  clearCounts();
  for (let i = 0; i < 90; i++) hud.update(snap(), 'a');
  assert.deepEqual(counts, { transforms: 0, classToggles: 0, textWrites: 0, layoutReads: 0, animations: 0, cancelled: 0 });
});

test('meter, KO, round, stamina support and ghost trail still update, and the trail stops settling', async () => {
  const { hud, counts, clearCounts, snap } = await harness();
  const base = snap();
  hud.update(base, 'a');
  const changed = snap();
  changed.timeLeft = 9.1;
  changed.rules = { lives: 3, durationSec: 60 };
  Object.assign(changed.players[0], { hp: 48, maxHp: 120, lives: 2, energy: 100, stamina: 8, shield: 50, sprintLocked: true });
  Object.assign(changed.players[1], { hp: 0, lives: 0, alive: false });
  hud.update(changed, 'a');
  const own = hud.cards.get('a'), foe = hud.cards.get('b');
  assert.equal(own.hp.style.transform, 'scaleX(0.4)');
  assert.equal(own.energyText.textContent, '大招就绪');
  assert.equal(own.manaText.textContent, '蓝量 100/100');
  changed.players[0].mana = 27;
  hud.update(changed, 'a');
  assert.equal(own.manaText.textContent, '蓝量 27/100');
  assert.equal(own.manaFill.style.transform, 'scaleX(0.27)');
  assert.equal(own.energyText.textContent, '大招缺蓝');
  changed.players[0].mana = 32;
  hud.update(changed, 'a');
  assert.equal(own.energyText.textContent, '大招就绪');
  assert.equal(own.shield.style.transform, 'scaleX(0.5)');
  assert.equal(own.staminaText.textContent, '松开冲刺');
  assert.equal(own.livesEl.textContent, '●●○');
  assert.ok(foe.el.classes.has('dead'));
  assert.equal(foe.livesEl.textContent, '○○○');
  assert.ok(hud.timerBox.classes.has('urgent'));
  assert.equal(hud.timerEl.textContent, '10');
  assert.equal(hud.roundLabel.textContent, '3 命 · 60 秒');
  assert.notEqual(own.ghost.style.transform, own.hp.style.transform);

  for (let i = 0; i < 150; i++) hud.update(changed, 'a');
  assert.equal(own.ghost.style.transform, own.hp.style.transform);
  clearCounts();
  hud.update(changed, 'a');
  assert.equal(counts.transforms, 0);

  delete changed.players[0].stamina;
  hud.update(changed, 'a');
  assert.equal(own.staminaMeter.parentElement.hidden, true);
  changed.players[0].stamina = 8;
  hud.update(changed, 'a');
  assert.equal(own.staminaMeter.parentElement.hidden, false);

  changed.phase = 'ended'; // Same displayed second, but timer pulse must stop.
  hud.update(changed, 'a');
  assert.equal(hud.timerBox.classes.has('urgent'), false);
  hud.setRoster([{id:'z', name:'New round', charId:'girl'}], 'z');
  hud.update({ ...base, players: [{ ...base.players[0], id:'z' }] }, 'z');
  assert.equal(hud.cards.size, 1);
  assert.equal(hud.cards.get('z').energyText.textContent, '大招 0%');
  assert.equal(hud.timerEl.textContent, '90');
});

test('combat combo retriggers without a synchronous layout read, including fallback and reset', async () => {
  const animated = await harness(true);
  animated.hud.combo(2);
  animated.hud.combo(3);
  assert.equal(animated.counts.layoutReads, 0);
  assert.equal(animated.counts.animations, 2);
  assert.equal(animated.counts.cancelled, 1);
  assert.equal(animated.hud.comboVal.textContent, '3');
  animated.hud.reset();
  assert.equal(animated.hud.comboEl.classes.has('pop'), false);
  assert.equal(animated.counts.cancelled, 2);

  const fallback = await harness(false);
  fallback.hud.combo(2);
  fallback.advance();
  fallback.advance();
  assert.ok(fallback.hud.comboEl.classes.has('pop'));
  fallback.hud.combo(3);
  fallback.advance();
  fallback.hud.reset();
  fallback.advance();
  assert.equal(fallback.hud.comboEl.classes.has('pop'), false);
  assert.equal(fallback.counts.layoutReads, 0);
});
