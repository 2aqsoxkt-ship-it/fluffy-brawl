import * as THREE from 'three';
import type { InputFrame, PlayerSnapshot, Snapshot } from '../shared/types.js';
import { getChar } from '../shared/characters.js';
import { DEFAULT_SKILL_LOADOUT, resolveLoadout } from '../shared/loadouts.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import type { SkillUpgradeSlot } from '../shared/upgrades.js';

import { DODGE_MAX_CHARGES, DODGE_RECHARGE_SEC } from '../shared/constants.js';
import { DEFAULT_STAGE, groundHeight, stageEdgeContact, stageGroundRay } from '../shared/stages.js';
import type { StageDefinition } from '../shared/stages.js';
import type { ActionInput } from '../shared/input-stream.js';
import { getUtility } from '../shared/utility.js';
import type { UtilityId } from '../shared/utility.js';
import { castBlock, CAST_BLOCK_TEXT, hasActiveStatus } from './cast-readiness.js';
import type { CastBlock } from './cast-readiness.js';

export type ActionKind = 'attack' | 's1' | 's2' | 's3' | 'dodge' | 'ult' | 'swap' | 'utility';

const UTILITY_ICON: Record<UtilityId, string> = { blink: '↗', cleanse: '◇', heal: '✚' };

const SKILL_CONTROLS = [
  { kind: 's1', slot: 'skill1', index: 0 },
  { kind: 's2', slot: 'skill2', index: 1 },
  { kind: 's3', slot: 'skill3', index: 2 },
  { kind: 'ult', slot: 'ult', index: 3 },
] as const;
type SkillControlKind = typeof SKILL_CONTROLS[number]['kind'];

interface PendingPress {
  kind: ActionInput;
  mx: number;
  mz: number;
  aimX: number | null;
  aimZ: number | null;
}

const STICK_RADIUS = 56;

export function stickVector(dx: number, dy: number) {
  const radius = Math.hypot(dx, dy);
  const mag = Math.min(1, radius / STICK_RADIUS);
  if (mag < 0.08) return { x: 0, z: 0, mag: 0, dash: false };
  const gain = Math.min(1, mag / 0.35) / radius;
  return { x: dx * gain, z: dy * gain, mag, dash: mag > 0.84 };
}

export class TouchInput {
  enabled = true;
  dirX = 0;
  dirZ = 0;
  mag = 0;
  dash = false;
  private pending: PendingPress[] = [];
  private aimRay = new THREE.Raycaster();
  private projectedAim = new THREE.Vector3();
  guardHeld = false;
  camera: THREE.Camera | null = null;
  stage: StageDefinition = DEFAULT_STAGE;
  private root: HTMLDivElement;
  private stickZone: HTMLDivElement;
  private stick: HTMLDivElement;
  private knob: HTMLDivElement;
  private pad: HTMLDivElement;
  private reticle: HTMLDivElement;
  private stickId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private buttons = new Map<ActionKind, HTMLButtonElement>();
  private activePointers = new Map<ActionKind, number>();
  private skillMeta = new Map<SkillControlKind, HTMLElement>();
  private upgradeButtons = new Map<SkillControlKind, HTMLButtonElement>();
  private skillBlocks = new Map<ActionInput, CastBlock>();
  private inputLocked = false;
  private disarmed = false;
  private onUpgrade?: (slot: SkillUpgradeSlot) => void;
  private skillKit?: ReturnType<typeof resolveLoadout>;
  private skillKitKey = '';
  private utilityId: UtilityId | null = null;
  private utilityReady = false;
  private cdMaps = new Map<ActionKind, HTMLDivElement>();
  private cdTexts = new Map<ActionKind, HTMLSpanElement>();
  private holdAttack: number | null = null;
  private atkDownAt = 0;
  private atkCharged = false;
  private dodgeDownAt = 0;
  private dodgeTimer: number | null = null;
  private dodgeGuardActive = false;
  private dodgeDotsEl!: HTMLDivElement;
  private aim: { kind: ActionKind; id: number; startX: number; startY: number; moved: boolean; point: THREE.Vector3 | null; cx: number; cy: number } | null = null;
  private keys = new Set<string>();
  private charId: 'duo' | 'office' | 'girl' = 'girl';
  private keyHandler: (e: KeyboardEvent) => void;
  private keyUpHandler: (e: KeyboardEvent) => void;
  private releaseStickHandler: (e: PointerEvent) => void;
  private onFocusLost?: () => void;
  private blurHandler = () => {
    this.clearHeldControls();
    this.onFocusLost?.();
  };
  private visibilityHandler = () => { if (document.hidden) this.blurHandler(); };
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
        <button class="btn btn-atk" data-a="attack"><span class="ico">✊</span><em class="label">普攻/蓄</em><div class="cd" aria-hidden="true"></div><span class="cdt" aria-hidden="true"></span></button>
        <button type="button" class="btn btn-utility" data-a="utility" aria-label="闪步，战术技，快捷键 F" aria-keyshortcuts="F" aria-disabled="true"><span class="utility-hint" aria-hidden="true">F</span><span class="ico" aria-hidden="true">↗</span><em class="label">闪步</em><div class="cd" aria-hidden="true"></div><span class="cdt" aria-hidden="true"></span></button>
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
    this.buttons.get('utility')!.addEventListener('click', e => {
      // Enter / 空格 / 辅助技术的 click；指针输入已在 pointerdown 记录。
      if (e.detail !== 0 || !this.enabled || !this.utilityReady) return;
      this.onGesture();
      this.fire('utility');
    });
    for (const { kind, slot } of SKILL_CONTROLS) {
      const cast = this.buttons.get(kind)!;
      const meta = document.createElement('span');
      meta.className = 'skill-meta';
      meta.setAttribute('aria-hidden', 'true');
      cast.append(meta);
      this.skillMeta.set(kind, meta);
      const upgrade = document.createElement('button');
      upgrade.type = 'button';
      upgrade.className = 'skill-upgrade upgrade-' + kind;
      upgrade.dataset.upgrade = slot;
      upgrade.hidden = true;
      upgrade.textContent = '＋';
      upgrade.addEventListener('pointerdown', e => e.stopPropagation());
      upgrade.addEventListener('pointerup', e => e.stopPropagation());
      upgrade.addEventListener('click', e => {
        e.stopPropagation();
        if (this.enabled && !upgrade.hidden && !upgrade.disabled) this.onUpgrade?.(slot);
      });
      this.pad.append(upgrade);
      this.upgradeButtons.set(kind, upgrade);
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
    window.addEventListener('blur', this.blurHandler);
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  setUpgradeHandler(handler: (slot: SkillUpgradeSlot) => void) { this.onUpgrade = handler; }
  setFocusLostHandler(handler: () => void) { this.onFocusLost = handler; }

  setUtility(raw?: UtilityId) {
    const utility = getUtility(raw);
    if (this.utilityId === utility.id) return;
    this.utilityId = utility.id;
    const button = this.buttons.get('utility');
    if (!button) return;
    button.dataset.utilityId = utility.id;
    button.querySelector('.ico')!.textContent = UTILITY_ICON[utility.id];
    button.querySelector('.label')!.textContent = utility.name;
    button.setAttribute('aria-label', utility.name + '，战术技，快捷键 F');
  }

  private kitKey(charId: typeof this.charId, value?: SkillLoadout) {
    return charId + ':' + (value ?? DEFAULT_SKILL_LOADOUT).join(',');
  }

  setChar(charId: 'duo' | 'office' | 'girl', loadout?: SkillLoadout) {
    this.charId = charId;
    const ch = getChar(charId);
    this.skillKit = resolveLoadout(charId, loadout);
    this.skillKitKey = this.kitKey(charId, loadout);
    const slots: [ActionKind, number][] = [
      ['s1', 0],
      ['s2', 1],
      ['s3', 2],
    ];
    for (const [k, idx] of slots) {
      const btn = this.buttons.get(k);
      const s = this.skillKit.skills[idx];
      if (!btn || !s) continue;
      btn.querySelector('.ico')!.textContent = s.icon;
      btn.querySelector('.label')!.textContent = s.name.slice(0, 6);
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
      if (!this.enabled || this.inputLocked) return;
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
    zone.addEventListener('lostpointercapture', end);
  }

  private resetStick() {
    const id = this.stickId;
    this.stickId = null;
    if (id !== null && this.stickZone.hasPointerCapture(id)) this.stickZone.releasePointerCapture(id);
    this.dirX = 0;
    this.dirZ = 0;
    this.mag = 0;
    this.dash = false;
    this.stick.classList.remove('active', 'dash');
    this.knob.style.transform = 'translate(-50%,-50%)';
  }

  private moveStick(px: number, py: number) {
    const max = STICK_RADIUS;
    let dx = px - this.stickOrigin.x;
    let dy = py - this.stickOrigin.y;
    const input = stickVector(dx, dy);
    const len = Math.hypot(dx, dy);
    if (len > max) {
      dx = (dx / len) * max;
      dy = (dy / len) * max;
    }
    this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
    this.dirX = input.x;
    this.dirZ = input.z;
    this.mag = input.mag;
    this.dash = input.dash;
    this.stick.classList.toggle('dash', this.dash);
  }

  private bindButton(el: HTMLButtonElement, kind: ActionKind) {
    const aimable = kind === 's1' || kind === 's2' || kind === 's3';
    el.addEventListener('pointerdown', (e) => {
      if (!this.canPress(kind) || this.activePointers.has(kind) || (aimable && this.aim)) return;
      this.activePointers.set(kind, e.pointerId);
      e.preventDefault();
      this.onGesture();
      el.classList.add('press');
      el.setPointerCapture(e.pointerId);
      if (kind === 'attack') {
        this.atkDownAt = performance.now();
        this.atkCharged = false;
        this.fire('attack');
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
        this.aim = { kind, id: e.pointerId, startX: pt.x, startY: pt.y, moved: false, point: null, cx: e.clientX, cy: e.clientY };
      } else {
        this.fire(kind);
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (!this.aim || this.aim.id !== e.pointerId) return;
      if (!this.canPress(this.aim.kind)) { this.cancelAim(); return; }
      const pt = this.toAppPoint(e.clientX, e.clientY);
      if (!this.aim.moved && Math.hypot(pt.x - this.aim.startX, pt.y - this.aim.startY) > 16) this.aim.moved = true;
      this.aim.cx = e.clientX;
      this.aim.cy = e.clientY;
    });
    const up = (e: PointerEvent) => {
      if (this.activePointers.get(kind) !== e.pointerId) return;
      this.activePointers.delete(kind);
      el.classList.remove('press', 'charged', 'guarding');
      if (kind === 'attack') {
        this.stopHoldAttack();
        if (this.atkCharged || performance.now() - this.atkDownAt >= 340) {
          this.fire('charge');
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
        if (this.aim.moved) {
          this.aim.cx = e.clientX;
          this.aim.cy = e.clientY;
          this.refreshAim();
        }
        const p = this.aim.moved ? this.aim.point : null;
        this.aim = null;
        this.reticle.classList.remove('show');
        this.fire(kind, p);
      }
    };
    el.addEventListener('pointerup', up);
    const cancel = (e: PointerEvent) => {
      if (this.activePointers.get(kind) !== e.pointerId) return;
      this.activePointers.delete(kind);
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
      if (kind === 'attack') this.stopHoldAttack();
    };
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('lostpointercapture', cancel);
  }

  private stopHoldAttack() {
    if (this.holdAttack !== null) {
      clearTimeout(this.holdAttack);
      this.holdAttack = null;
    }
  }

  private fire(kind: ActionInput, aim?: THREE.Vector3 | null) {
    if (!this.canPress(kind) || this.pending.length >= 12) return;
    if (kind === 'utility' && this.pending.some(press => press.kind === 'utility')) return;
    const mv = this.moveVector();
    this.pending.push({ kind, mx: mv.x, mz: mv.z, aimX: aim?.x ?? null, aimZ: aim?.z ?? null });
  }

  private canPress(kind: ActionInput) {
    if (!this.enabled) return false;
    if (kind === 'utility') return this.utilityReady;
    if (this.inputLocked || ((kind === 'attack' || kind === 'charge') && this.disarmed)) return false;
    return !this.skillBlocks?.has(kind);
  }

  private cancelAim() {
    const aim = this.aim;
    if (!aim) return;
    this.aim = null;
    this.reticle.classList.remove('show');
    if (this.activePointers.get(aim.kind) !== aim.id) return;
    this.activePointers.delete(aim.kind);
    const button = this.buttons.get(aim.kind);
    button?.classList.remove('press');
    if (button?.hasPointerCapture(aim.id)) button.releasePointerCapture(aim.id);
  }

  get hasPendingPress() { return this.pending.length > 0; }

  /** Use the presented camera, including when a held aim finger is still but the player moves. */
  refreshAim() {
    const aim = this.aim;
    if (!this.camera || !aim?.moved) return;
    const pt = this.toAppPoint(aim.cx, aim.cy);
    const p = this.screenToGround(pt.x, pt.y, pt.w, pt.h);
    if (!p) return;
    aim.point = p;
    const v = this.projectedAim.copy(p).project(this.camera);
    const x = ((v.x * .5 + .5) * pt.w).toFixed(1);
    const y = ((.5 - v.y * .5) * pt.h).toFixed(1);
    const transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
    if (this.reticle.style.transform !== transform) this.reticle.style.transform = transform;
    this.reticle.classList.add('show');
  }

  screenToGround(cx: number, cy: number, w = window.innerWidth, h = window.innerHeight): THREE.Vector3 | null {
    if (!this.camera) return null;
    const ndc = new THREE.Vector2((cx / w) * 2 - 1, -(cy / h) * 2 + 1);
    this.camera.updateMatrixWorld();
    this.aimRay.setFromCamera(ndc, this.camera);
    const ray = this.aimRay.ray;
    if (ray.direction.y >= -0.01) return null;
    const ground = stageGroundRay(this.stage, ray.origin, ray.direction, 240);
    // 拖出擂台时仍然允许瞄到边缘；擂台内始终取射线遇到的第一块地面。
    const t = -ray.origin.y / ray.direction.y;
    if (!ground && (t < 0 || t > 240)) return null;
    const hit = ground ? new THREE.Vector3(ground.x, ground.y, ground.z) : ray.at(t, new THREE.Vector3());
    const edge = stageEdgeContact(this.stage, hit.x, hit.z, 0);
    if (!ground && !edge) return null;
    if (edge) { hit.x = edge.x; hit.z = edge.z; }
    hit.y = groundHeight(this.stage, hit.x, hit.z) + 0.06;
    return hit;
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (!this.enabled) return;
    const k = e.key.toLowerCase();
    if (k === ' ' && e.target === this.buttons?.get('utility') && e.target != null) return;
    if (k === 'f') {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented
          || (e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)))) return;
      if (down && !e.repeat) { e.preventDefault(); this.onGesture(); this.fire('utility'); }
      return;
    }
    if (down && !this.inputLocked) this.keys.add(k);
    else this.keys.delete(k);
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
    if (!down || e.repeat) return;
    if (k === 'j') this.fire('attack');
    if (k === 'o') this.fire('charge');
    if (k === 'k') this.fire('s1');
    if (k === 'l') this.fire('s2');
    if (k === 'i') this.fire('s3');
    if (k === ' ') this.fire('dodge');
    if (k === 'u') this.fire('ult');
    if (k === 'e') this.fire('swap');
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
    if (this.inputLocked) return { x: 0, z: 0, mag: 0, dash: false };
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
    let p = this.pending.shift();
    while (p && !this.canPress(p.kind)) p = this.pending.shift();
    const f: InputFrame = {
      seq,
      mx: mag > 0.08 ? mx : 0,
      mz: mag > 0.08 ? mz : 0,
      dash,
      attack: false, s1: false, s2: false, s3: false, dodge: false, ult: false, swap: false, charge: false, utility: false,
      guard: !this.inputLocked && (this.guardHeld || this.keys.has('h')),
      aimX: p?.aimX ?? null,
      aimZ: p?.aimZ ?? null,
      actionMx: p?.mx,
      actionMz: p?.mz,
    };
    if (p) f[p.kind] = true;
    return f;
  }

  update(snap: Snapshot, localId: string) {
    const me: PlayerSnapshot | undefined = snap.players.find((p) => p.id === localId);
    if (!me) return;
    if (!this.skillKit || this.skillKitKey !== this.kitKey(me.charId, me.loadout)) this.setChar(me.charId, me.loadout);
    const kit = this.skillKit!;
    this.setCd('s1', me.cd1, kit.skills[0].cd);
    this.setCd('s2', me.cd2, kit.skills[1].cd);
    this.setCd('s3', me.cd3, kit.skills[2].cd);
    this.setCd('dodge', me.dodgeCharges === 0 ? me.cdDodge : 0, DODGE_RECHARGE_SEC);
    if (this.dodgeDotsEl) {
      const dots = this.dodgeDotsEl.querySelectorAll('i');
      dots.forEach((d, idx) => d.classList.toggle('on', idx < me.dodgeCharges));
    }
    const linkOn = me.link > 0.05;
    const counterOn = me.counter > 0.05;
    const fighting = snap.phase === 'fight' && me.alive;
    const locked = !fighting || me.falling || Boolean(snap.cinematic) || hasActiveStatus(me, 'frozen');
    if (locked && !this.inputLocked) this.clearHeldControls();
    this.inputLocked = locked;
    this.disarmed = hasActiveStatus(me, 'disarmed');
    this.updateUtility(me, fighting && !snap.cinematic);
    const special = fighting && !snap.cinematic && (me.mechanicReady?.remainingSec ?? 0) > 0
      ? me.mechanicReady?.id : undefined;
    const canReturn = special === 'landing-perch';
    if (canReturn) this.setCd('s3', 0, 1);
    this.buttons.get('dodge')?.classList.toggle('mechanic-ready', special === 'air-brake' && me.dodgeCharges > 0);
    const cooldowns = [me.cd1, me.cd2, me.cd3] as const;
    for (const { kind, index } of SKILL_CONTROLS) {
      const definition = index === 3 ? kit.ult : kit.skills[index];
      const cost = index === 3 ? me.ultStaminaCost ?? definition.staminaCost
        : me.skillCosts?.[index] ?? definition.staminaCost;
      const actionReady = index === 2 && canReturn;
      const block = castBlock(me, fighting, Boolean(snap.cinematic), index, cost, index === 3 ? 0 : cooldowns[index]);
      if (block) this.skillBlocks.set(kind, block);
      else this.skillBlocks.delete(kind);
      const level = me.skillLevels?.[index] ?? 1;
      const meta = this.skillMeta.get(kind)!;
      const text = actionReady && !block ? '再点返跳' : block === 'stamina' ? '体力不足'
        : '体 ' + cost + (level === 2 ? ' · Lv2' : '');
      if (meta.textContent !== text) meta.textContent = text;
      const button = this.buttons.get(kind)!;
      button.classList.toggle('mechanic-ready', actionReady && !block);
      const label = actionReady && !block ? '再按技能三返回起点' :
        definition.name + '，体力 ' + cost + (level === 2 ? '，已强化' : '') + (block ? '，' + CAST_BLOCK_TEXT[block] : '');
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      this.syncSkillAvailability(kind, button);
      button.classList.toggle('skill-no-stamina', block === 'stamina');
      button.classList.toggle('skill-level-two', level === 2);
      if (index !== 3) button.classList.toggle('link-ready', !block && linkOn);
      const upgrade = this.upgradeButtons.get(kind)!;
      upgrade.hidden = locked || !this.onUpgrade || level !== 1 || (me.upgradeTokens ?? 0) <= 0;
      upgrade.disabled = !this.enabled;
      const title = '强化' + definition.name;
      if (upgrade.getAttribute('aria-label') !== title) upgrade.setAttribute('aria-label', title);
    }
    if (this.aim && !this.canPress(this.aim.kind)) this.cancelAim();
    for (let i = this.pending.length - 1; i >= 0; i -= 1) {
      if (!this.canPress(this.pending[i].kind)) this.pending.splice(i, 1);
    }
    const ultBtn = this.buttons.get('ult')!;
    ultBtn.classList.toggle('ready', this.canPress('ult'));
    ultBtn.style.setProperty('--ep', `${Math.min(100, me.energy)}%`);
    const atk = this.buttons.get('attack')!;
    const attackLeft = me.attackCooldown ?? 0;
    this.setCd('attack', attackLeft, me.attackCooldownTotal ?? 0);
    const attackLabel = attackLeft > 0 ? '普攻冷却中，按住可准备蓄力' : '普攻，长按蓄力';
    if (atk.getAttribute('aria-label') !== attackLabel) atk.setAttribute('aria-label', attackLabel);
    atk.classList.toggle('combo', me.combo > 0 && me.action === 'attack');
    atk.classList.toggle('counter-ready', counterOn);
    atk.classList.toggle('mechanic-ready', special === 'fetch-tag' || special === 'air-bridge');
    this.root.classList.toggle('dim', !me.alive);
    this.charId = me.charId;
    void DODGE_MAX_CHARGES;
  }

  private syncSkillAvailability(kind: SkillControlKind, button = this.buttons?.get(kind)) {
    if (!button) return;
    const disabled = !this.canPress(kind);
    button.classList.toggle('skill-unavailable', disabled);
    if (button.getAttribute('aria-disabled') !== String(disabled)) button.setAttribute('aria-disabled', String(disabled));
  }

  resetForLifeChange() { this.clearHeldControls(); }

  private updateUtility(me: PlayerSnapshot, fighting: boolean) {
    const button = this.buttons.get('utility');
    if (!button) return;
    const definition = getUtility(me.utilityId);
    this.setUtility(definition.id);
    const available = me.utilityReady !== undefined;
    const left = Math.max(0, me.utilityCooldown ?? 0);
    this.utilityReady = fighting && available && me.utilityReady === true && left <= .001;
    this.setCd('utility', left, me.utilityCooldownTotal ?? definition.cooldownSec);
    this.syncUtilityAvailability(button);
    const state = !available ? '本局未启用' : !fighting ? '当前不可用'
      : left > 0 ? '冷却 ' + Math.ceil(left) + ' 秒' : this.utilityReady ? '可以使用' : '当前条件不可用';
    const label = definition.name + '，战术技，' + state + '，快捷键 F';
    if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
  }

  private syncUtilityAvailability(button: HTMLButtonElement | undefined = this.buttons?.get('utility')) {
    if (!button) return;
    const ready = this.utilityReady && this.enabled;
    button.classList.toggle('utility-ready', ready);
    const disabled = String(!ready);
    if (button.getAttribute('aria-disabled') !== disabled) button.setAttribute('aria-disabled', disabled);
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
    for (const upgrade of this.upgradeButtons?.values() ?? []) upgrade.disabled = !v;
    this.syncUtilityAvailability();
    for (const { kind } of SKILL_CONTROLS) this.syncSkillAvailability(kind);
    if (!v) this.clearHeldControls();
  }

  private clearHeldControls() {
    this.stopHoldAttack();
    if (this.dodgeTimer !== null) { clearTimeout(this.dodgeTimer); this.dodgeTimer = null; }
    this.atkCharged = this.guardHeld = this.dodgeGuardActive = false;
    this.pending.length = 0;
    this.keys.clear();
    this.resetStick();
    this.aim = null;
    this.reticle.classList.remove('show');
    for (const [kind, id] of this.activePointers) {
      const button = this.buttons.get(kind)!;
      this.activePointers.delete(kind);
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
      button.classList.remove('press', 'charged', 'guarding');
    }
  }

  destroy() {
    this.setEnabled(false);
    window.removeEventListener('keydown', this.keyHandler);
    window.removeEventListener('keyup', this.keyUpHandler);
    window.removeEventListener('pointerup', this.releaseStickHandler);
    window.removeEventListener('pointercancel', this.releaseStickHandler);
    window.removeEventListener('blur', this.blurHandler);
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.root.remove();
    void this.pad;
    void this.onGesture;
  }
}
