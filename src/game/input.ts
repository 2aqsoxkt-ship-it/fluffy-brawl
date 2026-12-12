import * as THREE from 'three';
import type { InputFrame, PlayerSnapshot, SkillDef, Snapshot } from '../shared/types.js';
import { getChar } from '../shared/characters.js';
import { getSkillTargeting, skillAftershockRadius } from '../shared/skill-mechanics.js';
import { resolveSkillAim } from '../shared/skill-targeting.js';
import { DEFAULT_SKILL_LOADOUT, resolveLoadout } from '../shared/loadouts.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import type { SkillUpgradeSlot } from '../shared/upgrades.js';

import { DODGE_RECHARGE_SEC, TICK_RATE } from '../shared/constants.js';
import { DEFAULT_STAGE, groundHeight, stageEdgeContact, stageGroundRay } from '../shared/stages.js';
import type { StageDefinition } from '../shared/stages.js';
import { ACTION_BUFFER_TICKS } from '../shared/input-stream.js';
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
type AimMode = 'ground' | 'ranged-direction';
interface AimGesture {
  kind: ActionKind; id: number;
  startX: number; startY: number; moved: boolean; cx: number; cy: number;
  mode: AimMode; range: number; radius: number;
}

interface PendingPress {
  kind: ActionInput;
  mx: number;
  mz: number;
  aimX: number | null;
  aimZ: number | null;
}

interface AppPoint { x: number; y: number; w: number; h: number }

function viewportSize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  return { width, height, rotated: height > width };
}

const STICK_RADIUS = 56;
const AIM_DRAG_PX = 16;
const GUARD_HOLD_MS = 170;
const CHARGE_HOLD_MS = 340;

export function stickVector(dx: number, dy: number) {
  const radius = Math.hypot(dx, dy);
  const mag = Math.min(1, radius / STICK_RADIUS);
  if (mag < 0.08) return { x: 0, z: 0, mag: 0, dash: false };
  const gain = Math.min(1, mag / 0.35) / radius;
  return { x: dx * gain, z: dy * gain, mag, dash: mag > 0.84 };
}

const COOLDOWN_MASK = '<svg class="cd" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><path/></svg>';

/** The same filled circle sector as the cooldown conic mask, without its paint program. */
export function cooldownMaskPath(degrees: number): string {
  if (!Number.isFinite(degrees) || degrees <= 0) return '';
  if (degrees >= 360) return 'M50 0 A50 50 0 1 1 50 100 A50 50 0 1 1 50 0 Z';
  const angle = degrees * Math.PI / 180;
  const x = (50 + 50 * Math.sin(angle)).toFixed(3);
  const y = (50 - 50 * Math.cos(angle)).toFixed(3);
  return `M50 50 L50 0 A50 50 0 ${degrees > 180 ? 1 : 0} 1 ${x} ${y} Z`;
}

export class TouchInput {
  enabled = true;
  dirX = 0;
  dirZ = 0;
  mag = 0;
  dash = false;
  private pending: PendingPress[] = [];
  private aimRay = new THREE.Raycaster();
  private aimNdc = new THREE.Vector2();
  private aimHit = new THREE.Vector3();
  private projectedAim = new THREE.Vector3();
  private projectedGuide = new THREE.Vector3();
  private casterPosition: THREE.Vector3 | null = null;
  guardHeld = false;
  camera: THREE.Camera | null = null;
  stage: StageDefinition = DEFAULT_STAGE;
  private root: HTMLDivElement;
  private stickZone: HTMLDivElement;
  private stick: HTMLDivElement;
  private knob: HTMLDivElement;
  private pad: HTMLDivElement;
  private reticle: HTMLDivElement;
  private aimLine: HTMLDivElement;
  private aimLabel: HTMLSpanElement;
  private aimCancel: HTMLDivElement;
  private inputTip: HTMLDivElement;
  private tipTimer: number | null = null;
  private pressedTimers = new Map<HTMLButtonElement, number>();
  private stickId: number | null = null;
  private stickOrigin = { x: 0, y: 0 };
  private buttons = new Map<ActionKind, HTMLButtonElement>();
  private activePointers = new Map<ActionKind, number>();
  private skillMeta = new Map<SkillControlKind, HTMLElement>();
  private upgradeButtons = new Map<SkillControlKind, HTMLButtonElement>();
  private skillBlocks = new Map<ActionInput, CastBlock>();
  private bufferableSkills = new Set<ActionInput>();
  private dodgeBlock: CastBlock | null = null;
  private inputLocked = false;
  private basicTargetCue: 'none' | 'target' | 'follow' = 'none';
  private emergencySkill: SkillControlKind | undefined;
  private disarmed = false;
  private hitStunned = false;
  private onUpgrade?: (slot: SkillUpgradeSlot) => void;
  private skillKit?: ReturnType<typeof resolveLoadout>;
  private skillKitKey = '';
  private utilityId: UtilityId | null = null;
  private utilityReady = false;
  private cdMaps = new Map<ActionKind, SVGSVGElement>();
  private cdTexts = new Map<ActionKind, HTMLSpanElement>();
  private cdDegrees = new Map<ActionKind, number>();
  private holdAttack: number | null = null;
  private atkDownAt = 0;
  private dodgeDownAt = 0;
  private dodgeTimer: number | null = null;
  private dodgeDotsEl!: HTMLDivElement;
  private aim: AimGesture | null = null;
  private keys = new Set<string>();
  private charId: 'duo' | 'office' | 'girl' = 'girl';
  private keyHandler: (e: KeyboardEvent) => void;
  private keyUpHandler: (e: KeyboardEvent) => void;
  private onFocusLost?: (mode: 'reset' | 'release') => void;
  private onImmediatePress?: () => void;
  // Size reads can flush layout after the HUD writes. Keep them off continuous movement and rendering.
  private viewport = viewportSize();
  private viewportChangeHandler = () => { this.syncViewport(true); };
  private blurHandler = () => {
    this.clearHeldControls();
    this.onFocusLost?.('reset');
  };
  private visibilityHandler = () => {
    if (document.hidden) this.blurHandler();
    else this.viewportChangeHandler();
  };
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
        <button class="btn btn-ult" data-a="ult"><span class="ico">✦</span><em class="label">大招</em>${COOLDOWN_MASK}<span class="cdt"></span><div class="gold-ring"></div></button>
        <button class="btn btn-swap" data-a="swap"><span class="ico">⇄</span><em class="label">换位</em></button>
        <button class="btn btn-s3" data-a="s3"><span class="tag"></span><span class="ico">③</span><em class="label">技能3</em>${COOLDOWN_MASK}<span class="cdt"></span></button>
        <button class="btn btn-s2" data-a="s2"><span class="tag"></span><span class="ico">②</span><em class="label">技能2</em>${COOLDOWN_MASK}<span class="cdt"></span></button>
        <button class="btn btn-s1" data-a="s1"><span class="tag"></span><span class="ico">①</span><em class="label">技能1</em>${COOLDOWN_MASK}<span class="cdt"></span></button>
        <button class="btn btn-dodge" data-a="dodge"><span class="ico">↯</span><em class="label">闪/挡</em><div class="charges"><i></i><i></i></div>${COOLDOWN_MASK}<span class="cdt"></span></button>
        <button class="btn btn-atk" data-a="attack"><span class="ico">✊</span><em class="label">普攻/蓄</em><span class="basic-target-pip" aria-hidden="true">◈</span>${COOLDOWN_MASK}<span class="cdt" aria-hidden="true"></span></button>
        <button type="button" class="btn btn-utility" data-a="utility" aria-label="闪步，战术技，快捷键 F" aria-keyshortcuts="F" aria-disabled="true"><span class="utility-hint" aria-hidden="true">F</span><span class="ico" aria-hidden="true">↗</span><em class="label">闪步</em>${COOLDOWN_MASK}<span class="cdt" aria-hidden="true"></span></button>
      </div>
      <div class="aim-line" aria-hidden="true"></div>
      <div class="aim-reticle" aria-hidden="true"><div class="r-ring"></div><div class="r-aftershock"></div><div class="r-dot"></div><span class="aim-mode-label"></span></div>
      <div class="aim-cancel" aria-hidden="true">拖到这里取消</div>
      <div class="control-input-tip" role="status" aria-live="polite"></div>
    `;
    host.appendChild(this.root);
    this.stickZone = this.root.querySelector('.stick-zone')!;
    this.stick = this.root.querySelector('.stick')!;
    this.knob = this.root.querySelector('.stick-knob')!;
    this.pad = this.root.querySelector('.pad')!;
    this.reticle = this.root.querySelector('.aim-reticle')!;
    this.aimLine = this.root.querySelector('.aim-line')!;
    this.aimLabel = this.root.querySelector('.aim-mode-label')!;
    this.aimCancel = this.root.querySelector('.aim-cancel')!;
    this.inputTip = this.root.querySelector('.control-input-tip')!;
    this.dodgeDotsEl = this.root.querySelector('.btn-dodge .charges') as HTMLDivElement;

    for (const el of Array.from(this.root.querySelectorAll<HTMLButtonElement>('.btn'))) {
      const kind = el.dataset.a as ActionKind;
      this.buttons.set(kind, el);
      const cooldown = el.querySelector<SVGSVGElement>('.cd');
      if (cooldown) this.cdMaps.set(kind, cooldown);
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
    // Use the originating pointer, not its final hit target. Capture-phase handlers
    // also work when a webview can't capture a pointer or an overlay stops bubbling.
    window.addEventListener('pointermove', this.movePointer, true);
    window.addEventListener('pointerup', this.releasePointer, true);
    window.addEventListener('pointercancel', this.cancelPointer, true);
    window.addEventListener('resize', this.viewportChangeHandler);
    window.visualViewport?.addEventListener('resize', this.viewportChangeHandler);
    window.addEventListener('orientationchange', this.viewportChangeHandler);
    window.addEventListener('blur', this.blurHandler);
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  setUpgradeHandler(handler: (slot: SkillUpgradeSlot) => void) { this.onUpgrade = handler; }
  setFocusLostHandler(handler: (mode: 'reset' | 'release') => void) { this.onFocusLost = handler; }
  setImmediatePressHandler(handler: () => void) { this.onImmediatePress = handler; }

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
    const key = this.kitKey(charId, loadout);
    if (this.skillKitKey !== key) this.cancelAim();
    this.charId = charId;
    const ch = getChar(charId);
    this.skillKit = resolveLoadout(charId, loadout);
    this.skillKitKey = key;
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
      const target = getSkillTargeting(s.id);
      btn.dataset.targetMode = target.mode;
      btn.title = target.controls;
      const tag = btn.querySelector('.tag') as HTMLElement | null;
      if (tag) {
        tag.textContent = s.aim ? (target.mode === 'ranged-direction' ? '拖动定向' : '拖动选点') : s.tags[0] || '';
        tag.classList.toggle('breaker', !!s.breaker);
      }
    }
    const ultBtn = this.buttons.get('ult')!;
    ultBtn.querySelector('.label')!.textContent = '大招';
    const ultTarget = getSkillTargeting(this.skillKit.ult.id);
    ultBtn.dataset.targetMode = ultTarget.mode;
    ultBtn.title = ultTarget.controls;
    ultBtn.style.setProperty('--c', ch.color2);
    const swap = this.buttons.get('swap')!;
    swap.classList.toggle('hidden', charId !== 'duo');
    this.root.style.setProperty('--accent', ch.color2);
  }

  /** 将屏幕触控坐标映射为（可能已 CSS 旋转 90° 的）横屏逻辑坐标 */
  private toAppPoint(clientX: number, clientY: number): AppPoint {
    const { width, height, rotated } = this.viewport;
    if (rotated) {
      return { x: clientY, y: width - clientX, w: height, h: width };
    }
    return { x: clientX, y: clientY, w: width, h: height };
  }

  private syncViewport(invalidateRect = false) {
    const before = this.viewport;
    const next = viewportSize();
    this.viewport = next;
    if (invalidateRect || before.width !== next.width || before.height !== next.height) this.cancelAimRect = null;
    if (before.rotated === next.rotated) return false;
    this.blurHandler();
    return true;
  }

  private bindStick() {
    const zone = this.stickZone;
    zone.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.enabled || this.inputLocked || this.stickId !== null) return;
      // A few webviews can deliver the first/last pointer event before resize.
      this.syncViewport();
      e.preventDefault();
      this.stickId = e.pointerId;
      const pt = this.toAppPoint(e.clientX, e.clientY);
      this.stickOrigin = { x: pt.x, y: pt.y };
      this.stick.style.left = `${pt.x}px`;
      this.stick.style.top = `${pt.y}px`;
      this.stick.classList.add('active');
      this.knob.style.transform = 'translate(-50%,-50%)';
      this.moveStick(pt.x, pt.y);
      this.capture(zone, e.pointerId);
      this.onGesture();
    });
    zone.addEventListener('lostpointercapture', this.cancelPointer);
  }

  private capture(el: HTMLElement, id: number) {
    // Input remains owned by id through our window listeners if capture fails.
    try { el.setPointerCapture(id); } catch {}
  }

  private movePointer = (e: PointerEvent) => {
    const aim = this.aim?.id === e.pointerId ? this.aim : null;
    if (this.stickId !== e.pointerId && !aim) return;
    if (aim) {
      this.trackAim(aim, e);
    } else {
      const pt = this.toAppPoint(e.clientX, e.clientY);
      this.moveStick(pt.x, pt.y);
    }
  };

  private releasePointer = (e: PointerEvent) => { this.endPointer(e, true); };
  private cancelPointer = (e: PointerEvent) => { this.endPointer(e, false); };

  private endPointer(e: PointerEvent, commit: boolean) {
    const id = e.pointerId;
    if (this.stickId !== id && !Array.from(this.activePointers.values()).includes(id)) return;
    if (this.syncViewport()) return;
    if (this.stickId === id) {
      const moving = this.mag > 0;
      this.resetStick();
      if (moving) this.onFocusLost?.('release');
    }
    for (const [kind, pointer] of this.activePointers) {
      if (pointer !== id) continue;
      this.activePointers.delete(kind);
      const button = this.buttons.get(kind)!;
      button.classList.remove('press', 'charged', 'guarding');
      if (kind === 'attack') {
        this.stopHoldAttack();
        if (commit && e.timeStamp - this.atkDownAt >= CHARGE_HOLD_MS) this.fire('charge');
      } else if (kind === 'dodge') {
        const wasGuarding = this.guardHeld;
        this.stopDodgeHold();
        if (commit && e.timeStamp - this.dodgeDownAt < GUARD_HOLD_MS) this.fire('dodge');
        if (wasGuarding) this.onFocusLost?.('release');
      } else if (this.aim?.id === id) {
        const aim = this.aim;
        if (commit) this.trackAim(aim, e);
        const manual = commit && aim.moved;
        const point = manual ? this.aimPoint(aim) : null;
        this.clearAimVisuals();
        if (commit && (!manual || point)) this.fire(kind, point);
        else if (commit) this.showTip('已取消');
      }
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
      break;
    }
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
    this.knob.style.transform = `translate3d(${dx}px, ${dy}px, 0) translate(-50%, -50%)`;
    this.dirX = input.x;
    this.dirZ = input.z;
    this.mag = input.mag;
    this.dash = input.dash;
    this.stick.classList.toggle('dash', this.dash);
  }

  private aimableSkill(kind: ActionKind): SkillDef | undefined {
    if (kind !== 's1' && kind !== 's2' && kind !== 's3') return undefined;
    const kit = this.skillKit ?? resolveLoadout(this.charId);
    const skill = kit.skills[kind === 's1' ? 0 : kind === 's2' ? 1 : 2];
    return skill.aim && this.canPress(kind) ? skill : undefined;
  }

  private bindButton(el: HTMLButtonElement, kind: ActionKind) {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.enabled) return;
      this.syncViewport();
      const aimingSkill = this.aimableSkill(kind);
      if (this.activePointers.has(kind) || (aimingSkill && this.aim)) return;
      if (!this.canPress(kind, true)) {
        this.showBlocked(kind);
        return;
      }
      this.activePointers.set(kind, e.pointerId);
      e.preventDefault();
      this.capture(el, e.pointerId);
      el.classList.add('press');
      this.onGesture();
      if (kind === 'attack') {
        this.atkDownAt = e.timeStamp;
        this.stopHoldAttack();
        this.holdAttack = window.setTimeout(() => {
          this.holdAttack = null;
          if (this.activePointers.get(kind) === e.pointerId && this.canPress('charge')) {
            el.classList.add('charged');
          }
        }, CHARGE_HOLD_MS);
        this.fire('attack');
      } else if (kind === 'dodge') {
        this.dodgeDownAt = e.timeStamp;
        this.stopDodgeHold();
        this.dodgeTimer = window.setTimeout(() => {
          this.dodgeTimer = null;
          if (this.activePointers.get(kind) === e.pointerId && !this.inputLocked) {
            this.guardHeld = true;
            el.classList.add('guarding');
          }
        }, GUARD_HOLD_MS);
      } else if (aimingSkill) {
        const mode = getSkillTargeting(aimingSkill.id).mode === 'ranged-direction' ? 'ranged-direction' : 'ground';
        this.reticle.dataset.aimMode = mode;
        const aftershock = skillAftershockRadius(aimingSkill.mechanic, aimingSkill.radius);
        this.reticle.classList.toggle('aim-aftershock', aftershock !== undefined);
        if (aftershock !== undefined) this.reticle.style.setProperty('--aftershock-scale', String(aftershock / aimingSkill.radius));
        this.aimLabel.textContent = mode === 'ranged-direction' ? '投掷方向' : aftershock ? '落点 · 二次脉冲' : '落点';
        this.aim = {
          kind, id: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false,
          cx: e.clientX, cy: e.clientY, mode, range: aimingSkill.range, radius: aimingSkill.radius,
        };
      } else {
        this.fire(kind);
      }
    });
    el.addEventListener('lostpointercapture', this.cancelPointer);
  }

  private stopHoldAttack() {
    if (this.holdAttack !== null) {
      clearTimeout(this.holdAttack);
      this.holdAttack = null;
    }
  }

  private stopDodgeHold() {
    if (this.dodgeTimer !== null) {
      clearTimeout(this.dodgeTimer);
      this.dodgeTimer = null;
    }
    this.guardHeld = false;
  }

  private fire(kind: ActionInput, aim?: THREE.Vector3 | null) {
    if (!this.canPress(kind)) { this.showBlocked(kind); return; }
    if (this.pending.length >= 12) return;
    const buffered = this.bufferableSkills?.has(kind);
    if ((kind === 'utility' || buffered) && this.pending.some(press => press.kind === kind)) return;
    const mv = this.moveVector();
    this.pending.push({ kind, mx: mv.x, mz: mv.z, aimX: aim?.x ?? null, aimZ: aim?.z ?? null });
    const button = this.buttons?.get(kind === 'charge' ? 'attack' : kind);
    if (button && this.pressedTimers) {
      const prior = this.pressedTimers.get(button);
      if (prior !== undefined) clearTimeout(prior);
      button.classList.add('input-received');
      this.pressedTimers.set(button, window.setTimeout(() => {
        button.classList.remove('input-received');
        this.pressedTimers.delete(button);
      }, 125));
    }
    if (buffered) this.showTip('待出招');
    this.onImmediatePress?.();
  }

  private canPress(kind: ActionInput, holding = false) {
    if (!this.enabled) return false;
    if (kind === 'utility') return this.utilityReady;
    if (this.inputLocked && kind !== this.emergencySkill) return false;
    // Keep the finger captured for a possible charge after recovery. A tap during
    // hitstun must not flash as accepted or queue a delayed counterattack.
    if ((kind === 'attack' || kind === 'charge') && (this.disarmed || (this.hitStunned && !holding))) return false;
    if (kind === 'dodge') return holding || !this.dodgeBlock;
    return !this.skillBlocks?.has(kind) || this.bufferableSkills?.has(kind) === true;
  }

  private showBlocked(kind: ActionInput) {
    if (!this.enabled) return;
    if ((kind === 'attack' || kind === 'charge') && this.disarmed) { this.showTip('已被缴械'); return; }
    if ((kind === 'attack' || kind === 'charge') && this.hitStunned) { this.showTip('受击硬直'); return; }
    const block = this.skillBlocks?.get(kind) ?? (kind === 'dodge' ? this.dodgeBlock : null);
    const reason = block ? CAST_BLOCK_TEXT[block] : kind === 'utility' ? '战术技未就绪' : '当前不可用';
    this.showTip(reason);
  }

  private showTip(value: string) {
    if (!this.inputTip) return;
    if (this.inputTip.textContent !== value) this.inputTip.textContent = value;
    if (this.tipTimer !== null) clearTimeout(this.tipTimer);
    this.inputTip.classList.add('show');
    this.tipTimer = window.setTimeout(() => {
      this.inputTip.classList.remove('show');
      this.inputTip.textContent = '';
      this.tipTimer = null;
    }, 650);
  }

  private cancelAim() {
    const aim = this.aim;
    if (!aim) return;
    this.clearAimVisuals();
    if (this.activePointers.get(aim.kind) !== aim.id) return;
    this.activePointers.delete(aim.kind);
    const button = this.buttons.get(aim.kind);
    button?.classList.remove('press');
    if (button?.hasPointerCapture(aim.id)) button.releasePointerCapture(aim.id);
  }

  private clearAimVisuals() {
    this.aim = null;
    this.hideAimPreview();
    this.aimCancel?.classList.remove('show', 'active');
    this.cancelAimRect = null;
  }

  private hideAimPreview() {
    this.reticle.classList.remove('show');
    this.aimLine.classList.remove('show');
  }

  private trackAim(aim: AimGesture, e: PointerEvent) {
    if (!aim.moved && Math.hypot(e.clientX - aim.startX, e.clientY - aim.startY) >= AIM_DRAG_PX) {
      aim.moved = true;
      this.aimCancel.classList.add('show');
    }
    aim.cx = e.clientX;
    aim.cy = e.clientY;
    if (aim.moved) this.aimCancel.classList.toggle('active', this.overCancel(aim));
  }

  private cancelAimRect: DOMRect | null = null;

  private overCancel(aim: AimGesture) {
    const rect = this.cancelAimRect ??= this.aimCancel.getBoundingClientRect();
    return aim.cx >= rect.left && aim.cx <= rect.right && aim.cy >= rect.top && aim.cy <= rect.bottom;
  }

  private aimPoint(aim: AimGesture, pt = this.toAppPoint(aim.cx, aim.cy)) {
    if (this.overCancel(aim)) return null;
    if (pt.x < 0 || pt.y < 0 || pt.x > pt.w || pt.y > pt.h) return null;
    const raw = this.screenToGround(pt.x, pt.y, pt.w, pt.h, this.aimHit);
    const origin = this.casterPosition;
    if (!raw || !origin) return null;
    const { x, z } = resolveSkillAim(this.stage, origin, aim.range, raw);
    if (aim.mode === 'ranged-direction' && Math.hypot(x - origin.x, z - origin.z) < .15) return null;
    return this.aimHit.set(x, groundHeight(this.stage, x, z) + .06, z);
  }

  get hasPendingPress() { return this.pending.length > 0; }

  /** Use the presented camera, including when a held aim finger is still but the player moves. */
  refreshAim() {
    const aim = this.aim;
    if (!this.camera || !aim?.moved) return;
    const pt = this.toAppPoint(aim.cx, aim.cy);
    const p = this.aimPoint(aim, pt);
    if (!p) { this.hideAimPreview(); return; }
    const camera = this.camera;
    const v = this.projectedAim.copy(p).project(camera);
    const x = (v.x * .5 + .5) * pt.w;
    const y = (.5 - v.y * .5) * pt.h;
    const transform = 'translate3d(' + x.toFixed(1) + 'px, ' + y.toFixed(1) + 'px, 0) translate(-50%, -50%)';
    if (this.reticle.style.transform !== transform) this.reticle.style.transform = transform;
    const guide = this.projectedGuide;
    if (aim.mode === 'ranged-direction' && this.casterPosition) {
      guide.copy(this.casterPosition).project(camera);
      const ox = (guide.x * .5 + .5) * pt.w, oy = (.5 - guide.y * .5) * pt.h;
      const dx = x - ox, dy = y - oy;
      const lineTransform = 'translate3d(' + ox.toFixed(1) + 'px, ' + oy.toFixed(1) + 'px, 0) rotate(' +
        Math.atan2(dy, dx).toFixed(4) + 'rad) scaleX(' + Math.max(0, Math.hypot(dx, dy) - 9).toFixed(1) + ')';
      if (this.aimLine.style.transform !== lineTransform) this.aimLine.style.transform = lineTransform;
      this.aimLine.classList.add('show');
    } else {
      this.aimLine.classList.remove('show');
      guide.copy(p); guide.x += aim.radius; guide.project(camera);
      const wx = (guide.x - v.x) * pt.w * .5, wy = (guide.y - v.y) * pt.h * .5;
      guide.copy(p); guide.z += aim.radius; guide.project(camera);
      const zx = (guide.x - v.x) * pt.w * .5, zy = (guide.y - v.y) * pt.h * .5;
      const w = Math.max(24, Math.min(230, 2 * Math.hypot(wx, zx))).toFixed(1) + 'px';
      const h = Math.max(16, Math.min(135, 2 * Math.hypot(wy, zy))).toFixed(1) + 'px';
      if (this.reticle.style.getPropertyValue('--aim-w') !== w) this.reticle.style.setProperty('--aim-w', w);
      if (this.reticle.style.getPropertyValue('--aim-h') !== h) this.reticle.style.setProperty('--aim-h', h);
    }
    this.reticle.classList.add('show');
  }

  screenToGround(cx: number, cy: number, w = this.viewport.width, h = this.viewport.height, out = new THREE.Vector3()): THREE.Vector3 | null {
    if (!this.camera) return null;
    const ndc = (this.aimNdc ??= new THREE.Vector2()).set((cx / w) * 2 - 1, -(cy / h) * 2 + 1);
    this.camera.updateMatrixWorld();
    this.aimRay.setFromCamera(ndc, this.camera);
    const ray = this.aimRay.ray;
    if (ray.direction.y >= -0.01) return null;
    const ground = stageGroundRay(this.stage, ray.origin, ray.direction, 240);
    // 拖出擂台时仍然允许瞄到边缘；擂台内始终取射线遇到的第一块地面。
    const t = -ray.origin.y / ray.direction.y;
    if (!ground && (t < 0 || t > 240)) return null;
    const hit = ground ? out.set(ground.x, ground.y, ground.z) : ray.at(t, out);
    const edge = stageEdgeContact(this.stage, hit.x, hit.z, 0);
    if (!ground && !edge) return null;
    if (edge) { hit.x = edge.x; hit.z = edge.z; }
    hit.y = groundHeight(this.stage, hit.x, hit.z) + 0.06;
    return hit;
  }

  private onKey(e: KeyboardEvent, down: boolean) {
    if (!this.enabled) return;
    const k = e.key.toLowerCase();
    if (down && k === 'escape' && this.aim) {
      this.cancelAim();
      this.showTip('已取消');
      e.preventDefault();
      return;
    }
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
    if (Number.isFinite(me.x) && Number.isFinite(me.y) && Number.isFinite(me.z)) {
      (this.casterPosition ??= new THREE.Vector3()).set(me.x, me.y + .06, me.z);
    }
    if (!this.skillKit || this.skillKitKey !== this.kitKey(me.charId, me.loadout)) this.setChar(me.charId, me.loadout);
    const kit = this.skillKit!;
    this.setCd('s1', me.cd1, kit.skills[0].cd);
    this.setCd('s2', me.cd2, kit.skills[1].cd);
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
    this.emergencySkill = fighting && !snap.cinematic && me.emergencySkillSlot !== undefined
      ? SKILL_CONTROLS[me.emergencySkillSlot]?.kind : undefined;
    this.disarmed = hasActiveStatus(me, 'disarmed');
    this.hitStunned = me.hitstun > 0 || me.action === 'stun';
    this.dodgeBlock = me.dodgeCharges <= 0 ? 'cooldown'
      : me.canDodgeCancel === false ? 'control' : null;
    this.updateUtility(me, fighting && !snap.cinematic);
    const special = fighting && !snap.cinematic && (me.mechanicReady?.remainingSec ?? 0) > 0
      ? me.mechanicReady?.id : undefined;
    const canReturn = special === 'landing-perch';
    this.setCd('s3', canReturn ? 0 : me.cd3, kit.skills[2].cd);
    this.buttons.get('dodge')?.classList.toggle('mechanic-ready', special === 'air-brake' && me.dodgeCharges > 0);
    const cooldowns = [me.cd1, me.cd2, me.cd3] as const;
    for (const { kind, index } of SKILL_CONTROLS) {
      const definition = index === 3 ? kit.ult : kit.skills[index];
      const cost = index === 3 ? me.ultManaCost ?? definition.manaCost
        : me.skillManaCosts?.[index] ?? definition.manaCost;
      const actionReady = index === 2 && canReturn;
      const cd = index === 3 ? 0 : cooldowns[index];
      let block = castBlock(me, fighting, Boolean(snap.cinematic), index, cost, cd);
      const ordinaryWait = me.skillWaitTicks;
      // A legacy snapshot can only advertise immediate casts. Modern servers
      // report the exact window; do not buffer a second ultimate or a hard block.
      if (index < 3 && index !== me.emergencySkillSlot && !actionReady && ordinaryWait !== undefined && ordinaryWait > 0 && !block) block = 'busy';
      if (index < 3 && (block === 'busy' || block === 'cooldown') && ordinaryWait !== undefined &&
          Math.max(ordinaryWait, Math.ceil(cd * TICK_RATE - 1e-6)) <= ACTION_BUFFER_TICKS) {
        this.bufferableSkills.add(kind);
      } else {
        this.bufferableSkills.delete(kind);
      }
      if (block) this.skillBlocks.set(kind, block);
      else this.skillBlocks.delete(kind);
      const level = me.skillLevels?.[index] ?? 1;
      const meta = this.skillMeta.get(kind)!;
      const text = actionReady && !block ? '免费返跳' : block === 'mana' ? CAST_BLOCK_TEXT.mana
        : '蓝 ' + cost + (level === 2 ? ' · Lv2' : '');
      if (meta.textContent !== text) meta.textContent = text;
      const button = this.buttons.get(kind)!;
      const targeting = getSkillTargeting(definition.id);
      button.classList.toggle('mechanic-ready', (actionReady || index === me.emergencySkillSlot) && !block);
      const label = actionReady && !block ? '再按技能三返回起点' :
        definition.name + '，' + targeting.label + ('aim' in definition && definition.aim ? '，可拖动瞄准' : '') +
        '，蓝量 ' + cost + (level === 2 ? '，已强化' : '') +
        (this.bufferableSkills.has(kind) ? '，可预输入' : block ? '，' + CAST_BLOCK_TEXT[block] : '');
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      this.syncSkillAvailability(kind, button);
      button.classList.toggle('skill-no-mana', block === 'mana');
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
    const ep = `${Math.min(100, Math.floor(me.energy))}%`;
    if (ultBtn.style.getPropertyValue('--ep') !== ep) ultBtn.style.setProperty('--ep', ep);
    const atk = this.buttons.get('attack')!;
    const attackLeft = me.attackCooldown ?? 0;
    this.setCd('attack', attackLeft, me.attackCooldownTotal ?? 0);
    const attackLabel = this.hitStunned ? '受击硬直，按住可准备蓄力'
      : attackLeft > 0 ? '普攻冷却中，按住可准备蓄力'
      : '普攻，圈内自动索敌并转向；长按为蓄力重击';
    if (atk.getAttribute('aria-label') !== attackLabel) atk.setAttribute('aria-label', attackLabel);
    atk.classList.toggle('combo', me.combo > 0 && me.action === 'attack');
    atk.classList.toggle('counter-ready', counterOn);
    atk.classList.toggle('mechanic-ready', special === 'fetch-tag' || special === 'air-bridge');
    this.root.classList.toggle('dim', !me.alive);
    this.charId = me.charId;
  }

  get skillAiming() { return !!this.aim?.moved; }

  setBasicTargetCue(cue: 'none' | 'target' | 'follow') {
    if (this.basicTargetCue === cue) return;
    this.basicTargetCue = cue;
    const button = this.buttons.get('attack');
    if (button) button.dataset.basicTarget = cue;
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
    const degrees = Math.round(k * 180) * 2;
    if (this.cdDegrees?.get(kind) !== degrees) {
      this.cdDegrees?.set(kind, degrees);
      el.firstElementChild?.setAttribute('d', cooldownMaskPath(degrees));
      el.classList.toggle('on', degrees > 3);
    }
    const text = remain > 0.15 ? (remain >= 1 ? String(Math.ceil(remain)) : remain.toFixed(1)) : '';
    if (txt.textContent !== text) txt.textContent = text;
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
    this.stopDodgeHold();
    this.pending.length = 0;
    this.keys.clear();
    this.resetStick();
    this.clearAimVisuals();
    for (const [kind, id] of this.activePointers) {
      const button = this.buttons.get(kind)!;
      this.activePointers.delete(kind);
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
      button.classList.remove('press', 'charged', 'guarding');
    }
    for (const [button, timer] of this.pressedTimers ?? []) {
      clearTimeout(timer);
      button.classList.remove('input-received');
    }
    this.pressedTimers?.clear();
    if (this.tipTimer != null) clearTimeout(this.tipTimer);
    this.tipTimer = null;
    this.inputTip?.classList.remove('show');
    if (this.inputTip) this.inputTip.textContent = '';
  }

  destroy() {
    this.setEnabled(false);
    window.removeEventListener('keydown', this.keyHandler);
    window.removeEventListener('keyup', this.keyUpHandler);
    window.removeEventListener('pointermove', this.movePointer, true);
    window.removeEventListener('pointerup', this.releasePointer, true);
    window.removeEventListener('pointercancel', this.cancelPointer, true);
    window.removeEventListener('resize', this.viewportChangeHandler);
    window.visualViewport?.removeEventListener('resize', this.viewportChangeHandler);
    window.removeEventListener('orientationchange', this.viewportChangeHandler);
    window.removeEventListener('blur', this.blurHandler);
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.root.remove();
    void this.pad;
    void this.onGesture;
  }
}
