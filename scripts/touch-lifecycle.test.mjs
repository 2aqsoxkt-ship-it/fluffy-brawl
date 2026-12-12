import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';

const source = stripTypeScriptTypes(readFileSync(new URL('../src/game/input.ts', import.meta.url), 'utf8'), { mode: 'transform' })
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const readinessSource = stripTypeScriptTypes(readFileSync(new URL('../src/game/cast-readiness.ts', import.meta.url), 'utf8'), { mode: 'transform' })
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const readiness = new vm.Script(readinessSource + '\n;({castBlock,CAST_BLOCK_TEXT,hasActiveStatus});').runInNewContext({ MANA_MAX: 100, ULT_COST: 100 });
const targetingSource = stripTypeScriptTypes(readFileSync(new URL('../src/shared/skill-mechanics.ts', import.meta.url), 'utf8'), { mode: 'transform' })
  .replace(/^export /gm, '');
const targeting = new vm.Script(targetingSource + '\n;({getSkillTargeting,canDragSkill,skillAftershockRadius});').runInNewContext({});
const targetGeometrySource = stripTypeScriptTypes(readFileSync(new URL('../src/shared/skill-targeting.ts', import.meta.url), 'utf8'), { mode: 'transform' })
  .replace(/^import .*$/gm, '').replace(/^export /gm, '');
const geometry = new vm.Script(targetGeometrySource + '\n;({resolveSkillAim});').runInNewContext({stageEdgeContact: () => null});

class EventTarget {
  listeners = new Map();
  addEventListener(kind, fn) { this.listeners.set(kind, [...(this.listeners.get(kind) ?? []), fn]); }
  removeEventListener(kind, fn) { this.listeners.set(kind, this.listeners.get(kind)?.filter(f => f !== fn) ?? []); }
  emit(kind, event = {}) {
    const e = { button: 0, pointerType: 'touch', pointerId: 1, clientX: 0, clientY: 0, timeStamp: 0,
      preventDefault() {}, stopPropagation() {}, ...event };
    for (const f of this.listeners.get(kind) ?? []) f(e);
  }
}
class Elem extends EventTarget {
  children = new Map();
  captured = new Set();
  attrs = new Map();
  dataset = {};
  textContent = '';
  classes = new Set();
  classList = {
    add: (...names) => names.forEach(n => this.classes.add(n)),
    remove: (...names) => names.forEach(n => this.classes.delete(n)),
    contains: name => this.classes.has(name),
    toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
  };
  styles = new Map();
  style = { setProperty: (key, value) => this.styles.set(key, value), getPropertyValue: key => this.styles.get(key) };
  appendChild() {}
  append() {}
  remove() {}
  querySelector(name) {
    if (!this.children.has(name)) this.children.set(name, new Elem());
    return this.children.get(name);
  }
  querySelectorAll(name) {
    if (name === '.btn') return ['attack','s1','s2','s3','dodge','ult','swap','utility'].map(k => {
      const b = this.querySelector(k); b.dataset.a = k; return b;
    });
    return [];
  }
  getBoundingClientRect() { return { left: 720, right: 800, top: 10, bottom: 78 }; }
  setAttribute(k, v) { this.attrs.set(k, v); }
  getAttribute(k) { return this.attrs.get(k); }
  setPointerCapture(id) { this.captured.add(id); }
  hasPointerCapture(id) { return this.captured.has(id); }
  releasePointerCapture(id) { this.captured.delete(id); }
}
function fixture({range=40, charId='office', stamina=100, mana=100} = {}) {
  const window = Object.assign(new EventTarget(), { innerWidth: 844, innerHeight: 390, visualViewport: new EventTarget() });
  const timers = new Map(); let nextTimer = 0, now = 0;
  window.setTimeout = f => { timers.set(++nextTimer, f); return nextTimer; };
  const document = Object.assign(new EventTarget(), { body: new Elem(), createElement: () => new Elem() });
  const skill = id => ({ id, name: '技能', icon: '✦', tags: [], cd: 4, manaCost: 20,
    aim: targeting.canDragSkill(id), range, radius: 1.8 });
  const ctx = { window, document, HTMLElement: Elem, performance: {now: () => now}, clearTimeout: id => timers.delete(id),
    THREE, DEFAULT_STAGE: {}, DODGE_RECHARGE_SEC: 2, ACTION_BUFFER_TICKS: 8, TICK_RATE: 30,
    DEFAULT_SKILL_LOADOUT: ['base','base','base'],
    resolveLoadout: (id, loadout) => ({ skills: [1,2,3].map(i=>skill(id==='office' && i===2 && loadout?.[1]==='support' ? 'support_desk_cleanse' : id+'_s'+i)), ult: skill(id+'_ult') }), getChar: () => ({ color2:'#fff' }),
    groundHeight: () => 0,
    ...readiness, ...targeting, ...geometry,
    getUtility: () => ({ id: 'blink', name: '闪步', cooldownSec: 20 }),
  };
  const { TouchInput } = new vm.Script(source + '\n;({TouchInput});').runInNewContext(ctx);
  const input = new TouchInput(new Elem(), () => {});
  input.camera = new THREE.PerspectiveCamera();
  input.screenToGround = (x,y) => y >= 100 ? new THREE.Vector3(x/20, 0, y/20) : null;
  input.update({phase:'fight',players:[{id:'self',charId,x:0,y:0,z:0,alive:true,action:'idle',
    energy:100,mana,stamina,dodgeCharges:2,cd1:0,cd2:0,cd3:0}]},'self');
  const user = (el, kind, e = {}) => {
    const record = { timeStamp: now, ...e };
    // Bubble to the shared owner after element-level listeners.
    if (el !== window) el.emit(kind, record);
    window.emit(kind, record);
  };
  const btn = key => input.buttons.get(key);
  return { input, window, document, btn, user, timers, at: time => now = time };
}

test('橘总自旋边走边点按，不能出现远程标记或发送落点', () => {
  const { input, user, btn, window } = fixture();
  input.setChar('office');
  user(input.stickZone,'pointerdown',{pointerId:11,clientX:110,clientY:270});
  user(window,'pointermove',{pointerId:11,clientX:135,clientY:270});
  user(btn('s1'),'pointerdown',{pointerId:12,clientX:750,clientY:270});
  user(window,'pointermove',{pointerId:12,clientX:460,clientY:210});
  input.refreshAim();
  assert.equal(input.reticle.classList.contains('show'), false);
  user(window,'pointerup',{pointerId:12,clientX:460,clientY:210});
  const command=input.buildFrame(1);
  assert.deepEqual([command.s1,command.aimX,command.aimZ],[true,null,null]);
  assert.ok(input.moveVector().x>0.9, 'left thumb still moves');
});

test('提前按住冷却即将结束的技能时，拖动瞄准能跨越状态同步并在松手后生效', () => {
  const { input, user, btn } = fixture();
  const snapshot = cd3 => input.update({phase:'fight',players:[{id:'self',charId:'office',
    x:0,y:0,z:0,alive:true,action:'idle',energy:100,mana:100,stamina:100,
    dodgeCharges:2,cd1:0,cd2:0,cd3,skillWaitTicks:0}]},'self');
  snapshot(.1);
  user(btn('s3'), 'pointerdown', {clientX: 750, clientY: 270});
  assert.equal(input.hasPendingPress, false);
  snapshot(.06);
  user(btn('s3'), 'pointerup', {clientX: 460, clientY: 210});
  const manual = input.buildFrame(1);
  assert.deepEqual([manual.s3, manual.aimX, manual.aimZ], [true, 23, 10.5]);
  assert.equal(input.hasPendingPress, false);
});

test('final flick coordinates determine manual aim even without an intermediate pointermove', () => {
  const { input, user, btn } = fixture();
  user(btn('s3'), 'pointerdown', {clientX: 750, clientY: 270});
  user(btn('s3'), 'pointerup', {clientX: 460, clientY: 210});
  const manual = input.buildFrame(1);
  assert.deepEqual([manual.s3, manual.aimX, manual.aimZ], [true, 23, 10.5]);
});

test('dragging into invalid ground or the explicit cancel target queues no cast, never stale auto-aim', () => {
  const { input, user, btn } = fixture();
  user(btn('s3'), 'pointerdown', {clientX: 750, clientY: 270});
  user(btn('s3'), 'pointermove', {clientX: 450, clientY: 210});
  input.refreshAim();
  user(btn('s3'), 'pointerup', {clientX: 480, clientY: 20});
  assert.equal(input.buildFrame(1).s3, false);
  input.screenToGround = () => new THREE.Vector3(1,0,1);
  user(btn('s3'), 'pointerdown', {clientX: 750, clientY: 270});
  user(btn('s3'), 'pointermove', {clientX: 735, clientY: 40});
  user(btn('s3'), 'pointerup', {clientX: 735, clientY: 40});
  assert.equal(input.buildFrame(2).s3, false);
});

test('two thumbs remain independent when one leaves its element; axis flip drops both and sends neutral once', () => {
  const { input, user, btn, window } = fixture();
  const released = [];
  input.setFocusLostHandler(mode => released.push(mode));
  user(input.stickZone, 'pointerdown', {pointerId: 11, clientX: 110, clientY: 270});
  user(window, 'pointermove', {pointerId: 11, clientX: 475, clientY: 270});
  assert.ok(input.moveVector().x > .99);
  user(btn('s2'), 'pointerdown', {pointerId: 12, clientX: 750, clientY: 270});
  user(window, 'pointerup', {pointerId: 12, clientX: 460, clientY: 210});
  assert.equal(input.buildFrame(1).s2, true);
  assert.ok(input.moveVector().x > .99);
  user(btn('s3'), 'pointerdown', {pointerId: 13, clientX: 755, clientY: 245});
  window.innerWidth = 390; window.innerHeight = 844;
  window.emit('resize');
  window.emit('orientationchange');
  assert.deepEqual(released, ['reset']);
  assert.equal(input.moveVector().mag, 0);
  user(window,'pointerup',{pointerId:13});
  assert.equal(input.buildFrame(2).s3, false);
});

test('turning and aimed frames use the last viewport sample; real resize refreshes coordinates before release', () => {
  const { input, user, btn, window } = fixture();
  let width = 844, height = 390, reads = 0;
  Object.defineProperties(window, {
    innerWidth: { get() { reads++; return width; } },
    innerHeight: { get() { reads++; return height; } },
  });
  const pointSamples = [];
  input.screenToGround = (x, y, w, h) => {
    pointSamples.push([x,y,w,h]);
    return new THREE.Vector3(x / 20, 0, y / 20);
  };
  user(input.stickZone, 'pointerdown', {pointerId: 6, clientX: 122, clientY: 288});
  user(btn('s2'), 'pointerdown', {pointerId: 7, clientX: 748, clientY: 275});
  assert.equal(reads, 4, 'first contact samples size for each thumb');
  for (let x = 0; x < 4; x++) {
    user(window, 'pointermove', {pointerId: 6, clientX: 145+x, clientY: 256});
    user(window, 'pointermove', {pointerId: 7, clientX: 430+x, clientY: 214});
    input.refreshAim();
  }
  assert.equal(reads, 4, 'no layout viewport queries while dragging or drawing');
  assert.deepEqual(pointSamples.at(-1), [433,214,844,390]);
  width = 832; height = 367;
  window.emit('resize');
  assert.equal(reads, 6, 'sample each dimension once on resize');
  assert.ok(input.moveVector().mag > .3, 'same-axis resize does not drop the left touch');
  height = 352;
  window.visualViewport.emit('resize');
  user(window, 'pointerup', {pointerId: 7, clientX: 455, clientY: 204});
  assert.deepEqual(pointSamples.at(-1), [455,204,832,352]);
  assert.equal(input.buildFrame(1).s2, true);
  assert.ok(input.moveVector().mag > .3, 'aim release does not strand the joystick');
  user(window, 'pointercancel', {pointerId: 6, clientX: 148, clientY: 256});
  assert.equal(input.moveVector().mag, 0);
  assert.equal(reads, 12, 'only contact edges and actual resizes read the viewport');
  input.destroy();
  window.visualViewport.emit('resize');
  assert.equal(reads, 12, 'disposed arenas no longer read viewport sizes');
});

test('a release arriving before the rotation resize cannot send a cast from the old axes', () => {
  const { input, user, btn, window } = fixture();
  const seen = [];
  input.setFocusLostHandler(mode => seen.push(mode));
  user(input.stickZone, 'pointerdown', {pointerId: 6, clientX: 122, clientY: 288});
  user(window, 'pointermove', {pointerId: 6, clientX: 159, clientY: 288});
  user(btn('s2'), 'pointerdown', {pointerId: 7, clientX: 748, clientY: 275});
  user(window, 'pointermove', {pointerId: 7, clientX: 433, clientY: 204});
  window.innerWidth = 390; window.innerHeight = 844;
  user(window, 'pointerup', {pointerId: 7, clientX: 180, clientY: 410});
  window.emit('resize');
  assert.deepEqual(seen, ['reset']);
  assert.equal(input.moveVector().mag, 0);
  assert.equal(input.buildFrame(1).s2, false);
});

test('guard-vs-tap timing uses contact timestamps, not ordering of delayed callback and pointerup', () => {
  const { input, user, btn, at, timers } = fixture();
  user(btn('dodge'), 'pointerdown', {timeStamp: 10});
  at(230); [...timers.values()][0]();
  assert.equal(input.buildFrame(1).guard, true);
  // The early up timestamp was already recorded by the browser while its event loop was blocked.
  user(btn('dodge'), 'pointerup', {timeStamp: 95});
  const tap = input.buildFrame(2);
  assert.deepEqual([tap.dodge, tap.guard], [true, false]);
  user(btn('dodge'), 'pointerdown', {timeStamp: 500});
  // If the long-hold timer is starved, releasing still does not invent a roll.
  user(btn('dodge'), 'pointerup', {timeStamp: 700});
  assert.equal(input.buildFrame(3).dodge, false);
});

test('losing capture discards a dragged skill without touching the other thumb; cancelled guard sends release', () => {
  const { input, user, btn, window, timers, at } = fixture();
  const release = [];
  input.setFocusLostHandler(mode => release.push({mode, ...input.buildFrame(release.length+1)}));
  user(input.stickZone,'pointerdown',{pointerId: 11, clientX: 110, clientY: 270});
  user(window,'pointermove',{pointerId: 11, clientX: 475, clientY: 270});
  user(btn('s2'),'pointerdown',{pointerId: 12, clientX: 750, clientY: 270});
  user(window,'pointermove',{pointerId: 12, clientX: 460, clientY: 210});
  user(btn('s2'),'lostpointercapture',{pointerId: 12});
  user(window,'pointerup',{pointerId: 12, clientX: 460, clientY: 210});
  assert.equal(input.buildFrame(7).s2, false);
  assert.ok(input.moveVector().x > .99);
  user(btn('dodge'),'pointerdown',{pointerId: 13});
  at(260); [...timers.values()][0]();
  assert.equal(input.buildFrame(8).guard, true);
  user(window,'pointercancel',{pointerId: 13});
  assert.equal(release.length,1);
  assert.deepEqual([release[0].mode,release[0].mx,release[0].guard,release[0].dodge],['release',1,false,false]);
});

test('busy tail can send one buffered press while real cooldown remains blocked with immediate feedback', () => {
  const { input, user, btn } = fixture();
  const sent = [];
  input.setImmediatePressHandler(() => sent.push(input.buildFrame(sent.length+1)));
  const state = {id:'self',alive:true,charId:'duo',action:'skill2',energy:100,mana:80,stamina:100,dodgeCharges:2,cd1:0,cd2:0,cd3:0};
  const snapshot = values => input.update({phase:'fight', players:[{...state,...values}]}, 'self');
  snapshot({skillWaitTicks:9});
  user(btn('s1'), 'pointerdown');
  user(btn('s1'), 'pointerup');
  assert.equal(sent.length, 0);
  snapshot({skillWaitTicks:8,cd1:8/30});
  user(btn('s1'), 'pointerdown');
  user(btn('s1'), 'pointerup');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].s1, true);
  snapshot({action:'idle',skillWaitTicks:0,cd1:9/30});
  user(btn('s1'), 'pointerdown');
  user(btn('s1'), 'pointerup');
  assert.equal(sent.length, 1);
  assert.equal(input.inputTip.textContent, '冷却中');
  snapshot({skillWaitTicks:4,mana:19,stamina:100});
  user(btn('s1'), 'pointerdown');
  user(btn('s1'), 'pointerup');
  assert.equal(sent.length,1);
  assert.equal(input.inputTip.textContent, '蓝量不足');
  snapshot({skillWaitTicks:2});
  user(btn('ult'), 'pointerdown');
  user(btn('ult'), 'pointerup');
  assert.equal(sent.length,1,'the ultimate must not buffer during busy recovery');
});


test('仅远程直线或真实地面目标可以拖动，其他槽位松手不补发坐标', () => {
  const range=7;
  for (const [charId, expected] of [['duo',[false,true,false]],['office',[false,true,true]],['girl',[false,false,false]]]) {
    for (let slot=1;slot<=3;slot++) {
      const {input,user,window,btn}=fixture({range,charId});
      const key='s'+slot;
      user(btn(key),'pointerdown',{pointerId:12,clientX:750,clientY:270});
      user(window,'pointermove',{pointerId:12,clientX:460,clientY:210});
      input.refreshAim();
      assert.equal(input.reticle.classList.contains('show'),expected[slot-1],charId+key);
      assert.equal(input.aimLine.classList.contains('show'),charId==='duo'&&slot===2);
      user(window,'pointerup',{pointerId:12,clientX:460,clientY:210});
      const frame=input.buildFrame(1);
      assert.equal(frame[key],true);
      if (expected[slot-1]) assert.ok(Math.abs(Math.hypot(frame.aimX,frame.aimZ)-range)<1e-9);
      else assert.deepEqual([frame.aimX,frame.aimZ],[null,null]);
      assert.equal(input.buildFrame(2)[key], false);
    }
  }
});

test('触屏点按远程仍自动选点，桌面快捷键同样不伪造落点', () => {
  const {input,user,window,btn}=fixture({charId:'office'});
  user(btn('s3'),'pointerdown',{pointerId:12,clientX:740,clientY:270});
  user(window,'pointerup',{pointerId:12,clientX:740,clientY:270});
  const tap=input.buildFrame(1);
  assert.deepEqual([tap.s3,tap.aimX,tap.aimZ],[true,null,null]);
  user(window,'keydown',{key:'l'});
  const bp=input.buildFrame(2);
  assert.deepEqual([bp.s2,bp.aimX,bp.aimZ],[true,null,null]);
});

test('真远程的拖动被蓝量、冷却、控制和换招阻断，旧触点不得回弹出招', () => {
  for (const stats of [{mana:10,stamina:100},{cd3:.6},{hitstun:.8},{statuses:[{id:'silenced',remainingSec:.9}]}]) {
    const {input,user,window,btn}=fixture();
    user(btn('s3'),'pointerdown',{pointerId:12,clientX:740,clientY:270});
    user(window,'pointermove',{pointerId:12,clientX:460,clientY:220});
    input.refreshAim();
    assert.equal(input.reticle.classList.contains('show'),true);
    input.update({phase:'fight',players:[{id:'self',charId:'office',alive:true,action:'idle',energy:100,
      mana:100,stamina:100,dodgeCharges:2,cd1:0,cd2:0,cd3:0,...stats}]},'self');
    assert.equal(input.reticle.classList.contains('show'),false);
    user(window,'pointerup',{pointerId:12,clientX:460,clientY:220});
    assert.equal(input.buildFrame(1).s3,false);
  }
  const {input,user,window,btn}=fixture();
  user(btn('s3'),'pointerdown',{pointerId:12,clientX:740,clientY:270});
  user(window,'pointermove',{pointerId:12,clientX:460,clientY:220});
  input.refreshAim();
  input.setChar('office',['base','base','alt']);
  assert.equal(input.reticle.classList.contains('show'),false);
  user(window,'pointerup',{pointerId:12,clientX:460,clientY:220});
  assert.equal(input.buildFrame(1).s3,false);
  user(btn('s3'),'pointerdown',{pointerId:12,clientX:740,clientY:270});
  user(window,'pointermove',{pointerId:12,clientX:460,clientY:220});
  user(window,'keydown',{key:'Escape'});
  assert.equal(input.reticle.classList.contains('show'),false);
  user(window,'pointerup',{pointerId:12,clientX:460,clientY:220});
  assert.equal(input.buildFrame(2).s3,false);
});

test('空体力不妨碍按技能；冰冻中只允许权威放行的净化，且没有伪瞄准', () => {
  const { input, user, window, btn }=fixture({ stamina:0 });
  user(btn('s2'),'pointerdown',{pointerId:91});
  user(window,'pointerup',{pointerId:91});
  assert.equal(input.buildFrame(1).s2,true);
  const base={ id:'self',charId:'office',loadout:['base','support','base'],
    x:0,y:0,z:0,alive:true,action:'stun',hitstun:.2,energy:100,mana:100,stamina:0,
    statuses:[{id:'frozen',remainingSec:.3}],dodgeCharges:2,cd1:0,cd2:0,cd3:0,skillWaitTicks:9 };
  input.update({phase:'fight',players:[{...base,emergencySkillSlot:1}]},'self');
  assert.equal(btn('s2').getAttribute('aria-disabled'),'false');
  user(btn('s1'),'pointerdown',{pointerId:92});
  assert.equal(input.buildFrame(2).s1,false);
  user(btn('s2'),'pointerdown',{pointerId:93});
  assert.equal(input.aim,null);
  const cast=input.buildFrame(3);
  assert.equal(cast.s2,true);
  assert.equal(cast.aimX,null);
  user(window,'pointerup',{pointerId:93});
  input.update({phase:'fight',players:[{...base,mana:0}]},'self');
  assert.equal(btn('s2').getAttribute('aria-disabled'),'true');
  user(btn('s2'),'pointerdown',{pointerId:94});
  assert.equal(input.buildFrame(4).s2,false);
});
