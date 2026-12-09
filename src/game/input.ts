import * as THREE from 'three';
import type { InputFrame, PlayerSnapshot, Snapshot } from '../shared/types.js';
import { getChar } from '../shared/characters.js';

import { DODGE_MAX_CHARGES, DODGE_RECHARGE_SEC } from '../shared/constants.js';

export type ActionKind = 'attack' | 's1' | 's2' | 's3' | 'dodge' | 'ult' | 'swap';

interface Pending {
  attack: boolean;
  charge: boolean;
  s1: boolean;
  s2: boolean;
  s3: boolean;
  dodge: boolean;
  ult: boolean;
  swap: boolean;
  aimX: number | null;
  aimZ: number | null;
}

export class TouchInput {
  enabled = true;
  dirX = 0;
  dirZ = 0;
  mag = 0;
  dash = false;
  pending: Pending = { attack: false, charge: false, s1: false, s2: false, s3: false, dodge: false, ult: false, swap: false, aimX: null, aimZ: null };
  guardHeld = false;
  camera: THREE.Camera | null = null;
  private root: HTMLDivElement;
  private stickZone: HTMLDivElement;
  private stick: HTMLDivElement;
  private knob: HTMLDivElement;
  private pad: HTMLDivElement;
  private reticle: HTMLDivElement;
  private stickId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private buttons = new Map<ActionKind, HTMLButtonElement>();
  private cdMaps = new Map<ActionKind, HTMLDivElement>();
  private cdTexts = new Map<ActionKind, HTMLSpanElement>();
  private holdAttack: number | null = null;
  private atkDownAt = 0;
  private atkCharged = false;
  private dodgeDownAt = 0;
  private dodgeTimer: number | null = null;
  private dodgeGuardActive = false;
  private dodgeDotsEl!: HTMLDivElement;
  private aim: { kind: ActionKind; id: number; startX: number; startY: number; moved: boolean; point: THREE.Vector3 | null } | null = null;
  private keys = new Set<string>();
  private charId: 'duo' | 'office' | 'girl' = 'girl';
  private keyHandler: (e: KeyboardEvent) => void;
  private keyUpHandler: (e: KeyboardEvent) => void;
  private releaseStickHandler: (e: PointerEvent) => void;
  private onGesture: () => void;

  constructor(host: HTMLElement, onGesture: () => void) {
    this.onGesture = onGesture;
    this.root = document.createElement('div');
    this.root.className = 'controls';
    this.root.innerHTML = `
      <div class="stick-zone"></div>
      <div class="stick">
        <div class="stick-base"></div>
        <div class="stick-knob"></div>
        <div class="stick-hint">冲刺</div>
      </div>
      <div class="pad">
        <button class="btn btn-ult" data-a="ult"><span class="ico">✦</span><em class="label">大招</em><div class="cd"></div><span class="cdt"></span><div class="gold-ring"></div></button>
        <button class="btn btn-swap" data-a="swap"><span class="ico">⇄</span><em class="label">换位</em></button>
        <button class="btn btn-s3" data-a="s3"><span class="tag"></span><span class="ico">③</span><em class="label">技能3</em><div class="cd"></div><span class="cdt"></span></button>
        <button class="btn btn-s2" data-a="s2"><span class="tag"></span><span class="ico">②</span><em class="label">技能2</em><div class="cd"></div><span class="cdt"></span></button>
        <button class="btn btn-s1" data-a="s1"><span class="tag"></span><span class="ico">①</span><em class="label">技能1</em><div class="cd"></div><span class="cdt"></span></button>
        <button class="btn btn-dodge" data-a="dodge"><span class="ico">↯</span><em class="label">闪/挡</em><div class="charges"><i></i><i></i></div><div class="cd"></div><span class="cdt"></span></button>
        <button class="btn btn-atk" data-a="attack"><span class="ico">✊</span><em class="label">普攻/蓄</em></button>
      </div>
      <div class="aim-reticle"><div class="r-ring"></div><div class="r-dot"></div></div>
    `;
    host.appendChild(this.root);
    this.stickZone = this.root.querySelector('.stick-zone')!;
    this.stick = this.root.querySelector('.stick')!;
    this.knob = this.root.querySelector('.stick-knob')!;
    this.pad = this.root.querySelector('.pad')!;
    this.reticle = this.root.querySelector('.aim-reticle')!;
    this.dodgeDotsEl = this.root.querySelector('.btn-dodge .charges') as HTMLDivElement;

    for (const el of Array.from(this.root.querySelectorAll<HTMLButtonElement>('.btn'))) {
      const kind = el.dataset.a as ActionKind;
      this.buttons.set(kind, el);
      this.cdMaps.set(kind, el.querySelector('.cd') as HTMLDivElement);
      this.cdTexts.set(kind, el.querySelector('.cdt') as HTMLSpanElement);
      this.bindButton(el, kind);
    }

    this.bindStick();
    this.keyHandler = (e) => this.onKey(e, true);
    this.keyUpHandler = (e) => this.onKey(e, false);
    window.addEventListener('keydown', this.keyHandler);
    window.addEventListener('keyup', this.keyUpHandler);
    // 多点触控修复：仅当抬起的是操控摇杆的那根手指时才重置摇杆，避免右手点普攻/技能打断左手摇杆
    this.releaseStickHandler = (e: PointerEvent) => {
      if (this.stickId !== null && e.pointerId === this.stickId) this.resetStick();
    };
    window.addEventListener('pointerup', this.releaseStickHandler);
    window.addEventListener('pointercancel', this.releaseStickHandler);
  }

  setChar(charId: 'duo' | 'office' | 'girl') {
    this.charId = charId;
    const ch = getChar(charId);
    const slots: [ActionKind, number][] = [
      ['s1', 0],
      ['s2', 1],
      ['s3', 2],
    ];
    for (const [k, idx] of slots) {
      const btn = this.buttons.get(k);
      const s = ch.skills[idx];
      if (!btn || !s) continue;
      btn.querySelector('.ico')!.textContent = s.icon;
      btn.querySelector('.label')!.textContent = s.name.slice(0, 5);
      const tag = btn.querySelector('.tag') as HTMLElement | null;
      if (tag) {
        tag.textContent = s.tags[0] || '';
        tag.classList.toggle('breaker', !!s.breaker);
      }
    }
    const ultBtn = this.buttons.get('ult')!;
    ultBtn.querySelector('.label')!.textContent = '大招';
    ultBtn.style.setProperty('--c', ch.color2);
    const swap = this.buttons.get('swap')!;
    swap.classList.toggle('hidden', charId !== 'duo');
    this.root.style.setProperty('--accent', ch.color2);
  }

  /** 将屏幕触控坐标映射为（可能已 CSS 旋转 90° 的）横屏逻辑坐标 */
  private toAppPoint(clientX: number, clientY: number) {
    if (document.body.classList.contains('force-landscape')) {
      return { x: clientY, y: window.innerWidth - clientX, w: window.innerHeight, h: window.innerWidth };
    }
    return { x: clientX, y: clientY, w: window.innerWidth, h: window.innerHeight };
  }

  private bindStick() {
    const zone = this.stickZone;
    zone.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      if (this.stickId !== null) return;
      this.stickId = e.pointerId;
      const pt = this.toAppPoint(e.clientX, e.clientY);
      this.stickOrigin = { x: pt.x, y: pt.y };
      this.stick.style.left = `${pt.x}px`;
      this.stick.style.top = `${pt.y}px`;
      this.stick.classList.add('active');
      this.knob.style.transform = 'translate(-50%,-50%)';
      this.moveStick(pt.x, pt.y);
      zone.setPointerCapture(e.pointerId);
      this.onGesture();
    });
    zone.addEventListener('pointermove', (e) => {
      if (this.stickId !== e.pointerId) return;
      const pt = this.toAppPoint(e.clientX, e.clientY);
      this.moveStick(pt.x, pt.y);
    });
    const end = (e: PointerEvent) => {
      if (this.stickId !== e.pointerId) return;
      this.resetStick();
    };
    zone.addEventListener('pointerup', end);
    zone.addEventListener('pointercancel', end);
  }

  private resetStick() {
    this.stickId = null;
    this.dirX = 0;
    this.dirZ = 0;
    this.mag = 0;
    this.dash = false;
    this.stick.classList.remove('active', 'dash');
    this.knob.style.transform = 'translate(-50%,-50%)';
  }

  private moveStick(px: number, py: number) {
    const max = 56;
    let dx = px - this.stickOrigin.x;
    let dy = py - this.stickOrigin.y;
    const len = Math.hypot(dx, dy);
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    const rawMag = Math.min(1, len / max);
    if (rawMag < 0.08) {
      this.dirX = 0;
      this.dirZ = 0;
      this.mag = 0;
      this.dash = false;
      this.stick.classList.remove('dash');
      return;
    }
    // 响应曲线加速：轻推过 30% 即可达到满额常规移速，极速跟手；推过 84% 触发冲刺
    const norm = len > 0.001 ? 1 / len : 0;
    const gain = Math.min(1, rawMag / 0.35);
    this.dirX = dx * norm * gain;
    this.dirZ = dy * norm * gain;
    this.mag = rawMag;
    this.dash = rawMag > 0.84;
    this.stick.classList.toggle('dash', this.dash);
  }

  private bindButton(el: HTMLButtonElement, kind: ActionKind) {
    const aimable = kind === 's1' || kind === 's2' || kind === 's3';
    el.addEventListener('pointerdown', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      this.onGesture();
      el.classList.add('press');
      el.setPointerCapture(e.pointerId);
      if (kind === 'attack') {
        this.atkDownAt = performance.now();
        this.atkCharged = false;
        this.pending.attack = true;
        this.stopHoldAttack();
        this.holdAttack = window.setTimeout(() => {
          this.atkCharged = true;
          el.classList.add('charged');
        }, 340);
      } else if (kind === 'dodge') {
        this.dodgeDownAt = performance.now();
        this.dodgeGuardActive = false;
        if (this.dodgeTimer) clearTimeout(this.dodgeTimer);
        this.dodgeTimer = window.setTimeout(() => {
          this.dodgeGuardActive = true;
          this.guardHeld = true;
          el.classList.add('guarding');
        }, 170);
      } else if (aimable) {
        const pt = this.toAppPoint(e.clientX, e.clientY);
        this.aim = { kind, id: e.pointerId, startX: pt.x, startY: pt.y, moved: false, point: null };
      } else {
        this.fire(kind);
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.aim || this.aim.id !== e.pointerId) return;
      const pt = this.toAppPoint(e.clientX, e.clientY);
      if (!this.aim.moved && Math.hypot(pt.x - this.aim.startX, pt.y - this.aim.startY) > 16) {
        this.aim.moved = true;
        this.reticle.classList.add('show');
      }
      if (this.aim.moved) this.updateAim(e.clientX, e.clientY);
    });
    const up = (e: PointerEvent) => {
      el.classList.remove('press', 'charged', 'guarding');
      if (kind === 'attack') {
        this.stopHoldAttack();
        if (this.atkCharged || performance.now() - this.atkDownAt >= 340) {
          this.pending.charge = true;
        }
        this.atkCharged = false;
      }
      if (kind === 'dodge') {
        if (this.dodgeTimer) {
          clearTimeout(this.dodgeTimer);
          this.dodgeTimer = null;
        }
        if (this.dodgeGuardActive) {
          this.guardHeld = false;
          this.dodgeGuardActive = false;
        } else if (performance.now() - this.dodgeDownAt < 260) {
          this.fire('dodge');
        }
      }
      if (this.aim && this.aim.id === e.pointerId) {
        const p = this.aim.moved ? this.aim.point : null;
        this.aim = null;
        this.reticle.classList.remove('show');
        if (p) {
          this.pending.aimX = p.x;
          this.pending.aimZ = p.z;
        }
        this.fire(kind);
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', () => {
      el.classList.remove('press', 'charged', 'guarding');
      if (kind === 'dodge') {
        if (this.dodgeTimer) clearTimeout(this.dodgeTimer);
        this.dodgeTimer = null;
        this.guardHeld = false;
        this.dodgeGuardActive = false;
      }
      if (this.aim?.kind === kind) {
        this.aim = null;
        this.reticle.classList.remove('show');
      }
      this.stopHoldAttack();
    });
  }

  private stopHoldAttack() {
    if (this.holdAttack !== null) {
      clearTimeout(this.holdAttack);
      this.holdAttack = null;
    }
  }

  private fire(kind: ActionKind) {
    if (kind === 'attack') this.pending.attack = true;
    else if (kind === 's1') this.pending.s1 = true;
    else if (kind === 's2') this.pending.s2 = true;
    else if (kind === 's3') this.pending.s3 = true;
    else if (kind === 'dodge') this.pending.dodge = true;
    else if (kind === 'ult') this.pending.ult = true;
    else if (kind === 'swap') this.pending.swap = true;
  }

  private updateAim(cx: number, cy: number) {
    if (!this.camera) return;
    const pt = this.toAppPoint(cx, cy);
    const p = this.screenToGround(pt.x, pt.y, pt.w, pt.h);
    if (!p) return;
    if (this.aim) this.aim.point = p;
    const v = p.clone().project(this.camera);
    this.reticle.style.left = `${(v.x * 0.5 + 0.5) * pt.w}px`;
    this.reticle.style.top = `${(-v.y * 0.5 + 0.5) * pt.h}px`;
  }

  screenToGround(cx: number, cy: number, w = window.innerWidth, h = window.innerHeight): THREE.Vector3 | null {
    if (!this.camera) return null;
    const ndc = new THREE.Vector2((cx / w) * 2 - 1, -(cy / h) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.06);
    const hit = new THREE.Vector3();
    return ray.ray.intersectPlane(plane, hit) ? hit : null;
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (!this.enabled) return;
    const k = e.key.toLowerCase();
    if (down) this.keys.add(k);
    else this.keys.delete(k);
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
    if (!down) return;
    if (k === 'j') this.pending.attack = true;
    if (k === 'o') this.pending.charge = true;
    if (k === 'k') this.pending.s1 = true;
    if (k === 'l') this.pending.s2 = true;
    if (k === 'i') this.pending.s3 = true;
    if (k === ' ') this.pending.dodge = true;
    if (k === 'u') this.pending.ult = true;
    if (k === 'e') this.pending.swap = true;
    this.onGesture();
  }

  private keyVec() {
    let x = 0;
    let z = 0;
    if (this.keys.has('a') || this.keys.has('arrowleft')) x -= 1;
    if (this.keys.has('d') || this.keys.has('arrowright')) x += 1;
    if (this.keys.has('w') || this.keys.has('arrowup')) z -= 1;
    if (this.keys.has('s') || this.keys.has('arrowdown')) z += 1;
    return { x, z };
  }

  /** 返回当前生效的移动向量（兼顾触控摇杆与键盘，供客户端预测与网络发包共用） */
  moveVector(): { x: number; z: number; mag: number; dash: boolean } {
    const kv = this.keyVec();
    if (kv.x || kv.z) {
      const l = Math.hypot(kv.x, kv.z);
      return { x: kv.x / l, z: kv.z / l, mag: 1, dash: this.keys.has('shift') };
    }
    return { x: this.dirX, z: this.dirZ, mag: this.mag, dash: this.dash };
  }

  buildFrame(seq: number): InputFrame {
    const mv = this.moveVector();
    const mx = mv.x;
    const mz = mv.z;
    const mag = mv.mag;
    const dash = mv.dash;
    const p = this.pending;
    const f: InputFrame = {
      seq,
      mx: mag > 0.08 ? mx : 0,
      mz: mag > 0.08 ? mz : 0,
      dash,
      attack: p.attack,
      charge: p.charge,
      s1: p.s1,
      s2: p.s2,
      s3: p.s3,
      dodge: p.dodge,
      ult: p.ult,
      swap: p.swap,
      guard: this.guardHeld || this.keys.has('h'),
      aimX: p.aimX,
      aimZ: p.aimZ,
    };
    p.attack = false;
    p.charge = false;
    p.s1 = false;
    p.s2 = false;
    p.s3 = false;
    p.dodge = false;
    p.ult = false;
    p.swap = false;
    p.aimX = null;
    p.aimZ = null;
    return f;
  }

  update(snap: Snapshot, localId: string) {
    const me: PlayerSnapshot | undefined = snap.players.find((p) => p.id === localId);
    if (!me) return;
    const ch = getChar(me.charId);
    this.setCd('s1', me.cd1, ch.skills[0].cd);
    this.setCd('s2', me.cd2, ch.skills[1].cd);
    this.setCd('s3', me.cd3, ch.skills[2].cd);
    this.setCd('dodge', me.dodgeCharges === 0 ? me.cdDodge : 0, DODGE_RECHARGE_SEC);
    if (this.dodgeDotsEl) {
      const dots = this.dodgeDotsEl.querySelectorAll('i');
      dots.forEach((d, idx) => d.classList.toggle('on', idx < me.dodgeCharges));
    }
    const linkOn = me.link > 0.05;
    const counterOn = me.counter > 0.05;
    this.buttons.get('s1')?.classList.toggle('link-ready', linkOn && me.cd1 <= 0.05);
    this.buttons.get('s2')?.classList.toggle('link-ready', linkOn && me.cd2 <= 0.05);
    this.buttons.get('s3')?.classList.toggle('link-ready', linkOn && me.cd3 <= 0.05);
    const ultBtn = this.buttons.get('ult')!;
    ultBtn.classList.toggle('ready', me.energy >= 100);
    ultBtn.style.setProperty('--ep', `${Math.min(100, me.energy)}%`);
    const atk = this.buttons.get('attack')!;
    atk.classList.toggle('combo', me.combo > 0 && me.action === 'attack');
    atk.classList.toggle('counter-ready', counterOn);
    this.root.classList.toggle('dim', !me.alive);
    this.charId = me.charId;
    void DODGE_MAX_CHARGES;
  }

  private setCd(kind: ActionKind, remain: number, total: number) {
    const el = this.cdMaps.get(kind);
    const txt = this.cdTexts.get(kind);
    if (!el || !txt) return;
    const k = total > 0 ? Math.max(0, Math.min(1, remain / total)) : 0;
    el.style.setProperty('--cd', `${k * 360}deg`);
    el.classList.toggle('on', k > 0.01);
    txt.textContent = remain > 0.15 ? (remain >= 1 ? String(Math.ceil(remain)) : remain.toFixed(1)) : '';
  }

  setEnabled(v: boolean) {
    this.enabled = v;
    this.root.classList.toggle('disabled', !v);
    if (!v) {
      this.stopHoldAttack();
      this.resetStick();
      this.aim = null;
      this.reticle.classList.remove('show');
    }
  }

  destroy() {
    this.stopHoldAttack();
    window.removeEventListener('keydown', this.keyHandler);
    window.removeEventListener('keyup', this.keyUpHandler);
    window.removeEventListener('pointerup', this.releaseStickHandler);
    window.removeEventListener('pointercancel', this.releaseStickHandler);
    this.root.remove();
    void this.pad;
    void this.onGesture;
  }
}
