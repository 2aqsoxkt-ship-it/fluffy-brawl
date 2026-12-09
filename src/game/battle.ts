import * as THREE from 'three';
import { Arena } from './arena.js';
import { BattleCamera } from './camera.js';
import { Fx } from './fx.js';
import { FighterView } from './fighter.js';
import type { ViewSnap } from './fighter.js';
import { TouchInput } from './input.js';
import type { ActionKind as InputAction } from './input.js';
import { Hud } from '../ui/hud.js';
import { Sfx } from './sfx.js';
import { assets, glowSprite } from './assets.js';
import { getChar } from '../shared/characters.js';
import { moveSpeedFactor } from '../shared/sim.js';
import type { InputFrame, MatchStartMsg, PlayerBrief, PlayerSnapshot, SimEvent, Snapshot } from '../shared/types.js';
import type { SessionLike } from '../shared/protocol.js';

const INTERP_ONLINE = 0.07;
const INTERP_LOCAL = 0.034;
const TICK = 1 / 30;
const shortAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export interface BattleCallbacks {
  onEnd: (winner: string | null, snap: Snapshot) => void;
  onToast: (msg: string) => void;
  onExit: () => void;
  getSound: () => boolean;
  getHaptics: () => boolean;
  onToggleSound: () => void;
  onToggleHaptics: () => void;
  haptics: boolean;
}

export class Battle {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  arena = new Arena();
  fx = new Fx();
  views = new Map<string, FighterView>();
  hud: Hud;
  input: TouchInput;
  camCtl: BattleCamera;
  localId: string;
  private session: SessionLike;
  private cb: BattleCallbacks;
  private sfx: Sfx;
  private roster: PlayerBrief[] = [];
  private buffer: { recv: number; snap: Snapshot }[] = [];
  private latest: Snapshot | null = null;
  private pred = { x: 0, z: 0, face: 0, init: false };
  private seq = 0;
  private inputAcc = 0;
  private hitstop = 0;
  private slowmo = 0;
  private shake = 0;
  private fovKick = 0;
  private override: { action: ViewSnap['action']; t: number; dur: number; skill: string; comboIndex: number } | null = null;
  private chain = 1;
  private chainT = 0;
  private projViews = new Map<number, THREE.Object3D>();
  private zoneViews = new Map<number, THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>>();
  private ended = false;
  private time = 0;
  private countShown = -1;
  private fightShownAt = -1;
  private fallViews = new Map<string, number>();
  private lights: { key: THREE.DirectionalLight; rimA: THREE.PointLight; rimB: THREE.PointLight };
  private viewW = window.innerWidth;
  private viewH = window.innerHeight;
  private endTimer: number | null = null;

  constructor(
    hudHost: HTMLElement,
    fxHost: HTMLElement,
    localId: string,
    roster: PlayerBrief[],
    session: SessionLike,
    sfx: Sfx,
    cb: BattleCallbacks,
    input: TouchInput,
  ) {
    this.localId = localId;
    this.roster = roster;
    this.session = session;
    this.sfx = sfx;
    this.cb = cb;
    this.input = input;

    this.scene.fog = new THREE.Fog(0x080b1a, 26, 78);
    this.camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 220);
    this.camera.position.set(0, 8, 14);
    this.camCtl = new BattleCamera(this.camera);

    const key = new THREE.DirectionalLight(0xfff2e0, 2.1);
    key.position.set(7, 16, 9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -12;
    key.shadow.camera.right = 12;
    key.shadow.camera.top = 12;
    key.shadow.camera.bottom = -12;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 45;
    key.shadow.bias = -0.0008;
    key.shadow.normalBias = 0.03;
    this.scene.add(key, key.target);

    const hemi = new THREE.HemisphereLight(0x9fd8ff, 0x1b1230, 1.15);
    const fill = new THREE.DirectionalLight(0x6fd8ff, 0.55);
    fill.position.set(-9, 6, -7);
    const rimA = new THREE.PointLight(0xff2e97, 14, 22, 2);
    rimA.position.set(-8, 3.4, -6);
    const rimB = new THREE.PointLight(0x2de2e6, 14, 22, 2);
    rimB.position.set(8, 3.4, 6);
    this.scene.add(hemi, fill, rimA, rimB);
    this.lights = { key, rimA, rimB };

    this.scene.add(this.arena.group);
    this.scene.add(this.fx.group);

    this.hud = new Hud(hudHost, fxHost, {
      onExit: cb.onExit,
      getSound: cb.getSound,
      getHaptics: cb.getHaptics,
      onToggleSound: cb.onToggleSound,
      onToggleHaptics: cb.onToggleHaptics,
    });
    this.hud.setRoster(roster, localId);

    this.buildViews();
    this.input.camera = this.camera;
  }

  private buildViews() {
    for (const p of this.roster) {
      if (!p.charId) continue;
      const v = new FighterView(p.id, p.charId, p.id === this.localId);
      this.views.set(p.id, v);
      this.scene.add(v.root);
    }
    const me = this.roster.find((p) => p.id === this.localId);
    if (me?.charId) this.input.setChar(me.charId);
  }

  previewView(charId: 'duo' | 'office' | 'girl') {
    const me = this.roster.find((p) => p.id === this.localId);
    if (!me) return;
    const old = this.views.get(this.localId);
    old?.root.removeFromParent();
    const v = new FighterView(this.localId, charId, true);
    this.views.set(this.localId, v);
    this.scene.add(v.root);
    me.charId = charId;
    this.input.setChar(charId);
  }

  resize(w: number, h: number) {
    this.viewW = w;
    this.viewH = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  onMatchStart(start: MatchStartMsg) {
    if (start.players.length) {
      this.roster = start.players;
      this.hud.setRoster(this.roster, this.localId);
    }
  }

  onSnapshot(snap: Snapshot) {
    const recv = performance.now() / 1000;
    this.buffer.push({ recv, snap });
    while (this.buffer.length > 12) this.buffer.shift();
    this.latest = snap;
    this.hud.update(snap, this.localId);
    this.input.update(snap, this.localId);
    this.consumeEvents(snap.events);

    const me = snap.players.find((p) => p.id === this.localId);
    if (me && !this.pred.init) {
      this.pred = { x: me.x, z: me.z, face: me.face, init: true };
    }
    if (me && !me.alive) {
      this.pred.x = me.x;
      this.pred.z = me.z;
    }

    if (snap.phase === 'ended' && !this.ended) {
      this.ended = true;
      this.hud.banner(snap.winner === this.localId ? 'WIN' : 'LOSE', snap.winner === this.localId ? '毛茸茸的胜利' : '再来一局找回场子', 2.4);
      this.endTimer = window.setTimeout(() => {
        this.endTimer = null;
        this.cb.onEnd(snap.winner, snap);
      }, 1500);
    }
  }

  private consumeEvents(events: SimEvent[]) {
    const v3 = new THREE.Vector3();
    for (const e of events) {
      switch (e.t) {
        case 'hit': {
          const dst = this.views.get(e.dst);
          const src = this.views.get(e.src);
          const srcChar = this.latest?.players.find((p) => p.id === e.src);
          const color = getChar(srcChar?.charId ?? 'girl').color;
          dst?.hitFlash(1);
          v3.set(e.x, e.y, e.z);
          this.fx.hitSpark(v3, new THREE.Color(color).getHex(), e.heavy);
          this.fx.slash(new THREE.Vector3(e.x, 0.2, e.z), Math.atan2(e.kbx, e.kbz), new THREE.Color(color).getHex(), e.heavy ? 1.9 : 1.4, 0.22);
          this.hud.float(v3, String(e.dmg), e.heavy ? 'crit' : 'dmg');
          this.sfx.hit(e.heavy);
          const localIsDst = e.dst === this.localId;
          const localIsSrc = e.src === this.localId;
          if (localIsDst) {
            this.shake = Math.max(this.shake, e.heavy ? 0.6 : 0.32);
            this.hitstop = Math.max(this.hitstop, 0.085);
            this.hud.damageVignette();
            this.vibrate(e.heavy ? 45 : 22);
            this.hud.flash(0.35);
          } else if (localIsSrc) {
            this.shake = Math.max(this.shake, e.heavy ? 0.38 : 0.18);
            this.hitstop = Math.max(this.hitstop, e.heavy ? 0.075 : 0.045);
            this.vibrate(e.heavy ? 30 : 12);
            this.fovKick = Math.max(this.fovKick, e.heavy ? 3.2 : 1.6);
            this.hud.combo(e.combo);
          }
          break;
        }
        case 'ko': {
          const view = this.views.get(e.src);
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st) {
            v3.set(st.x, 0.5, st.z);
            this.fx.auraBurst(v3, 0xff4d6d, 2.2);
            if (e.ringout) {
              this.arena.breakFence(Math.atan2(st.x, st.z));
              this.fallViews.set(e.src, 0);
              this.hud.banner('RING OUT!', '被击落天台', 1.2);
            } else {
              this.hud.banner('K.O.', '', 1.0);
            }
          }
          this.sfx.ko();
          if (e.src === this.localId) this.vibrate([0, 90, 40, 140]);
          break;
        }
        case 'cast': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (!st) break;
          const ch = getChar(st.charId);
          const color = ch.color;
          const sk = ch.skills.find((x) => x.id === e.skill);
          this.sfx.cast();
          v3.set(st.x, 0.1, st.z);
          this.fx.ringShock(v3, 1.4, new THREE.Color(color).getHex(), 0.3);
          if (sk) {
            this.hud.float(new THREE.Vector3(st.x, st.y + ch.height + 0.55, st.z), `${sk.icon} ${sk.name}`, 'info');
          }
          if (st.charId === 'office' && e.skill === 'office_s2') {
            this.fx.glow(new THREE.Vector3(e.aimX, 0.4, e.aimZ), 0xffb066, 2.4, 0.3);
          }
          if (e.skill === 'girl_s2' || e.skill === 'duo_s1' || e.skill === 'girl_s3' || e.skill === 'duo_s3') {
            this.shake = Math.max(this.shake, 0.18);
          }
          break;
        }
        case 'block': {
          v3.set(e.x, e.y, e.z);
          this.fx.ringShock(v3, 1.1, 0x6cf5ff, 0.22);
          this.hud.float(v3, '格挡', 'info');
          this.sfx.ui();
          if (e.dst === this.localId) this.vibrate(14);
          break;
        }
        case 'guardbreak': {
          v3.set(e.x, e.y, e.z);
          this.fx.auraBurst(v3, 0xffd166, 2.1);
          this.hud.float(v3, '破防!', 'crit');
          this.sfx.hit(true);
          this.shake = Math.max(this.shake, 0.52);
          this.hitstop = Math.max(this.hitstop, 0.09);
          if (e.dst === this.localId || e.src === this.localId) this.vibrate(45);
          break;
        }
        case 'link': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st && e.src === this.localId) {
            this.hud.float(new THREE.Vector3(st.x, st.y + 1.5, st.z), '连携 +20%', 'crit');
          }
          break;
        }
        case 'counter': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st) {
            this.hud.float(new THREE.Vector3(st.x, st.y + 1.7, st.z), '完美反击!', 'crit');
            if (e.src === this.localId) this.hud.flash(0.3);
          }
          break;
        }
        case 'pad': {
          v3.set(e.x, 0.2, e.z);
          this.fx.ringShock(v3, 1.8, 0x6cf5ff, 0.35);
          this.hud.float(new THREE.Vector3(e.x, 1.4, e.z), '弹射起飞!', 'info');
          this.sfx.cast();
          if (e.src === this.localId) this.vibrate(18);
          break;
        }
        case 'boost': {
          v3.set(e.x, 0.8, e.z);
          this.fx.auraBurst(v3, 0xffd166, 2.0);
          this.hud.float(new THREE.Vector3(e.x, 1.6, e.z), '+22 HP · +25 能量', 'crit');
          this.sfx.ready();
          if (e.src === this.localId) this.vibrate(22);
          break;
        }
        case 'ult': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (!st) break;
          const ch = getChar(st.charId);
          this.hud.cinematic(ch.ult.name, ch.color2, 1.6);
          this.hud.flash(0.5);
          this.sfx.ult();
          this.camCtl.cinematic(e.src, 1.5);
          v3.set(st.x, 0.4, st.z);
          this.fx.auraBurst(v3, new THREE.Color(ch.color2).getHex(), 3);
          this.vibrate([0, 40, 30, 80]);
          break;
        }
        case 'perfect': {
          this.slowmo = 0.65;
          if (e.src === this.localId) {
            this.hud.banner('PERFECT DODGE', '子弹时间', 1.0);
            this.hud.flash(0.35);
            this.vibrate(20);
          } else {
            this.hud.float(new THREE.Vector3(0, 0, 0), 'PERFECT', 'crit');
          }
          this.sfx.dodge();
          break;
        }
        case 'bounce': {
          this.arena.flashFence(Math.atan2(e.x, e.z));
          this.fx.glow(new THREE.Vector3(e.x, 0.4, e.z), 0x7bfaff, 1.4, 0.25);
          break;
        }
        case 'fence': {
          this.arena.breakFence(e.angle);
          this.fx.ringShock(new THREE.Vector3(e.x, 0.4, e.z), 1.2, 0xffffff, 0.3);
          this.shake = Math.max(this.shake, 0.4);
          break;
        }
        case 'boom': {
          const color = e.kind === 'coffee' ? 0xc98a4b : 0xffd166;
          v3.set(e.x, e.y, e.z);
          this.fx.hitSpark(v3, color, true);
          this.fx.ringShock(new THREE.Vector3(e.x, 0.06, e.z), e.r, color, 0.45);
          this.hud.flash(0.2);
          this.sfx.hit(true);
          break;
        }
        case 'swap': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st) {
            this.fx.glow(new THREE.Vector3(st.x, 0.6, st.z), 0xffd166, 1.8, 0.3);
            this.fx.ringShock(new THREE.Vector3(st.x, 0.06, st.z), 1, 0xffd166, 0.3);
          }
          break;
        }
        case 'respawn': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st) {
            this.fx.ringShock(new THREE.Vector3(st.x, 0.08, st.z), 1.2, 0x6cf5ff, 0.4);
            this.fallViews.delete(e.src);
          }
          break;
        }
        default:
          break;
      }
    }
  }

  private vibrate(pattern: number | number[]) {
    if (!this.cb.getHaptics()) return;
    if (navigator.vibrate) navigator.vibrate(pattern);
  }

  getLocalPlayer(): PlayerSnapshot | null {
    return this.latest?.players.find((p) => p.id === this.localId) ?? null;
  }

  update(dtRaw: number, now: number) {
    this.time += dtRaw;
    const dt = Math.min(0.05, dtRaw);
    this.hitstop = Math.max(0, this.hitstop - dt);
    this.slowmo = Math.max(0, this.slowmo - dt);
    this.chainT = Math.max(0, this.chainT - dt);
    if (this.chainT <= 0) this.chain = 1;

    const scale = this.hitstop > 0 ? 0 : this.slowmo > 0 ? 0.35 : 1;
    const sdt = dt * scale;

    // 网络输入 30Hz
    this.inputAcc += dt;
    let guard = 0;
    while (this.inputAcc >= TICK && guard < 3) {
      this.inputAcc -= TICK;
      guard += 1;
      const frame = this.input.buildFrame(++this.seq);
      if (this.input.enabled) {
        this.predictAction(frame);
        this.session.sendInput(frame);
      }
    }

    const snap = this.latest;
    if (!snap) return;

    this.updatePrediction(dt);
    this.updateViews(sdt, now);
    this.updateProjectiles(sdt, now);
    this.updateZones(dt);
    this.arena.setBoosts(snap.boosts);
    this.arena.update(sdt, now);
    this.fx.update(sdt);

    for (const [id, t] of this.fallViews) {
      const v = this.views.get(id);
      if (v) {
        const k = t + dt;
        this.fallViews.set(id, k);
        v.root.position.y = -k * k * 26;
        v.root.rotation.x += dt * 4;
        if (k > 1.2) {
          v.root.visible = false;
          this.fallViews.delete(id);
        }
      }
    }

    this.updateCamera(dt, snap);
    this.updateHudCountdown(snap);

    this.shake = Math.max(0, this.shake - dt * 4.5);
    this.fovKick = Math.max(0, this.fovKick - dt * 14);
    const targetFov = 40 + this.fovKick;
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 12);
      this.camera.updateProjectionMatrix();
    }

    this.hud.tick(dt, this.camera, this.viewW, this.viewH);
    this.lights.rimA.intensity = 12 + Math.sin(now * 2.2) * 3;
    this.lights.rimB.intensity = 12 + Math.cos(now * 2.6) * 3;
    void this.arena;
    void this.fx;
  }

  private updateHudCountdown(snap: Snapshot) {
    if (snap.phase === 'countdown') {
      const n = Math.ceil(snap.countdown);
      if (n !== this.countShown) {
        this.countShown = n;
        if (n > 0) {
          this.hud.countdown(n);
          this.sfx.ui();
        }
      }
    } else if (snap.phase === 'fight') {
      if (this.fightShownAt < 0) {
        this.fightShownAt = this.time;
        this.hud.countdown(0);
        this.sfx.ready();
      } else if (this.time - this.fightShownAt > 1.0) {
        this.hud.countdown(null);
      }
    }
  }

  private predictAction(f: InputFrame) {
    const me = this.getLocalPlayer();
    if (!me || !me.alive) return;
    const ch = getChar(me.charId);
    const canAct = me.hitstun <= 0 && (me.action === 'idle' || me.action === 'run' || me.action === 'dash');
    const chainOk = me.action === 'attack' && this.override === null;
    if (!canAct && !chainOk) return;
    let act: ViewSnap['action'] | null = null;
    let skill = '';
    let dur = 0;
    let comboIndex = 1;
    if (f.ult && me.energy >= 100) {
      act = 'ult';
      dur = ch.ult.dur;
      skill = ch.ult.id;
    } else if (f.dodge && me.dodgeCharges > 0) {
      act = 'dodge';
      dur = 0.28;
    } else if (f.s1 && me.cd1 <= 0.02) {
      act = 'skill1';
      skill = ch.skills[0].id;
      const s = ch.skills[0];
      dur = s.windup + s.active + s.recovery;
    } else if (f.s2 && me.cd2 <= 0.02) {
      act = 'skill2';
      skill = ch.skills[1].id;
      const s = ch.skills[1];
      dur = s.windup + s.active + s.recovery;
    } else if (f.s3 && me.cd3 <= 0.02) {
      act = 'skill3';
      skill = ch.skills[2].id;
      const s = ch.skills[2];
      dur = s.windup + s.active + s.recovery;
    } else if (f.charge) {
      act = 'attack';
      comboIndex = 4;
      const step = ch.charge;
      dur = step.windup + step.active + step.recovery;
      skill = 'charge';
    } else if (f.attack) {
      act = 'attack';
      comboIndex = this.chain;
      const step = ch.combo[Math.min(this.chain - 1, ch.combo.length - 1)];
      dur = step.windup + step.active + step.recovery;
      skill = 'combo' + comboIndex;
      this.chain = this.chain >= ch.combo.length ? 1 : this.chain + 1;
      this.chainT = dur + 0.45;
    }
    if (!act) return;
    this.override = { action: act, t: 0, dur, skill, comboIndex };
  }

  private updatePrediction(dt: number) {
    const me = this.getLocalPlayer();
    if (!me) return;
    const ch = getChar(me.charId);
    const activeAction = this.override ? this.override.action : me.action;
    const activeSkill = this.override ? this.override.skill : me.skill;
    const factor = me.alive && me.hitstun <= 0 ? moveSpeedFactor(activeAction, activeSkill) : 0;
    const speedMul = 1 - (me.slow || 0);
    const isFree = activeAction === 'idle' || activeAction === 'run' || activeAction === 'dash';
    const vec = this.input.moveVector();
    const moving = vec.mag > 0.06;

    if (factor > 0 && moving) {
      let sp = ch.speed * speedMul * factor;
      if (isFree && vec.dash) sp *= me.charId === 'office' ? 1.65 : 1.38;
      this.pred.x += vec.x * sp * dt;
      this.pred.z += vec.z * sp * dt;
      if (isFree) {
        const want = Math.atan2(vec.x, vec.z);
        this.pred.face += shortAngle(want - this.pred.face) * Math.min(1, dt * 18);
      }
    }
    const dx = me.x - this.pred.x;
    const dz = me.z - this.pred.z;
    const err = Math.hypot(dx, dz);
    // 主动移动时只在大偏差(>0.45m)下柔和纠偏，避免旧快照把主角往回拽导致不跟手
    const k =
      err > 2.4
        ? 1
        : me.hitstun > 0 || me.action === 'hit' || me.action === 'dodge'
          ? Math.min(1, dt * 16)
          : moving && err < 0.45
            ? Math.min(1, dt * 1.5)
            : Math.min(1, dt * 7);
    this.pred.x += dx * k;
    this.pred.z += dz * k;
    if (!moving || !isFree) {
      this.pred.face += shortAngle(me.face - this.pred.face) * Math.min(1, dt * 12);
    }

    if (me.action === 'hit' || me.action === 'ko' || !me.alive) this.override = null;
    if (this.override) {
      this.override.t += dt;
      if (this.override.t >= this.override.dur) this.override = null;
    }
  }

  private updateViews(dt: number, now: number) {
    const snap = this.latest;
    if (!snap) return;
    const isLocalMode = this.localId === 'local';
    const renderTime = performance.now() / 1000 - (isLocalMode ? INTERP_LOCAL : INTERP_ONLINE);
    for (const p of snap.players) {
      const v = this.views.get(p.id);
      if (!v) continue;
      let base: ViewSnap;
      // 单机模式直接按 30Hz 快照做平滑插值，消除客户端预测与本地权威互相拉扯的抖动
      if (p.id === this.localId && this.pred.init && !isLocalMode) {
        base = {
          x: this.pred.x,
          y: p.y,
          z: this.pred.z,
          face: this.pred.face,
          action: p.action,
          actT: p.actT,
          actDur: p.actDur,
          lead: p.lead,
          hitstun: p.hitstun,
          alive: p.alive,
          invuln: p.invuln,
        };
      } else {
        const s = this.sampleAt(renderTime, p.id);
        base = s ?? {
          x: p.x,
          y: p.y,
          z: p.z,
          face: p.face,
          action: p.action,
          actT: p.actT,
          actDur: p.actDur,
          lead: p.lead,
          hitstun: p.hitstun,
          alive: p.alive,
          invuln: p.invuln,
        };
      }
      // 单机或服务端已进入对应动作时，完全以真实模拟状态为单一数据源，避免动画与逻辑错位
      const useOv = !isLocalMode && p.id === this.localId && this.override && p.action !== this.override.action && (p.action === 'idle' || p.action === 'run' || p.action === 'dash');
      const ov = useOv && this.override
        ? {
            action: this.override.action,
            actT: this.override.t * 30,
            actDur: this.override.dur * 30,
            skill: this.override.skill,
            comboIndex: this.override.comboIndex,
          }
        : undefined;
      v.comboIndex = ov?.comboIndex ?? (p.comboIndex || 1);
      v.update(base, dt, now, ov);
      if (this.fallViews.has(p.id)) v.root.position.y = -(this.fallViews.get(p.id)! ** 2) * 26;
    }
  }

  private sampleAt(t: number, id: string): ViewSnap | null {
    const buf = this.buffer;
    if (buf.length === 0) return null;
    let i = -1;
    for (let k = buf.length - 1; k >= 0; k -= 1) {
      if (buf[k].recv <= t) {
        i = k;
        break;
      }
    }
    if (i < 0) i = 0;
    const a = buf[i];
    const b = buf[Math.min(i + 1, buf.length - 1)];
    const pa = a.snap.players.find((p) => p.id === id);
    const pb = b.snap.players.find((p) => p.id === id);
    if (!pa) return null;
    const span = Math.max(0.0001, b.recv - a.recv);
    const k = Math.max(0, Math.min(1, (t - a.recv) / span));
    const q = pb ?? pa;
    const face = pa.face + shortAngle(q.face - pa.face) * k;
    const use = k < 0.5 ? pa : q;
    return {
      x: pa.x + (q.x - pa.x) * k,
      y: pa.y + (q.y - pa.y) * k,
      z: pa.z + (q.z - pa.z) * k,
      face,
      action: use.action,
      actT: use.actT + (k < 0.5 ? (t - a.recv) : 0) * 30,
      actDur: use.actDur,
      lead: use.lead,
      hitstun: use.hitstun,
      alive: use.alive,
      invuln: use.invuln,
      skill: use.skill,
    } as ViewSnap;
  }

  private updateProjectiles(dt: number, now: number) {
    const snap = this.latest;
    if (!snap) return;
    const seen = new Set<number>();
    for (const pr of snap.projs) {
      seen.add(pr.id);
      let obj = this.projViews.get(pr.id);
      if (!obj) {
        if (pr.kind === 'cat') obj = assets.instance('cat', { color: 0xffffff, tint: 0.2 });
        else if (pr.kind === 'dog') obj = assets.instance('dog', { color: 0xffffff, tint: 0.2 });
        else {
          const g = new THREE.Group();
          const s = glowSprite(0xc98a4b, 1.1, 0.9);
          g.add(s);
          const s2 = glowSprite(0xffe0b0, 0.6, 0.9);
          g.add(s2);
          obj = g;
        }
        obj.scale.multiplyScalar(pr.kind === 'cat' || pr.kind === 'dog' ? 0.75 : 1);
        this.scene.add(obj);
        this.projViews.set(pr.id, obj);
      }
      obj.position.set(pr.x, pr.y, pr.z);
      obj.rotation.y += dt * 9;
      obj.rotation.z += dt * 4;
      if (pr.kind === 'coffee') obj.rotation.y = now;
    }
    for (const [id, obj] of this.projViews) {
      if (!seen.has(id)) {
        obj.removeFromParent();
        this.projViews.delete(id);
      }
    }
  }

  private updateZones(dt: number) {
    const snap = this.latest;
    if (!snap) return;
    const seen = new Set<number>();
    for (const z of snap.zones) {
      seen.add(z.id);
      let m = this.zoneViews.get(z.id);
      if (!m) {
        const geo = new THREE.CircleGeometry(z.r, 40);
        const mat = new THREE.MeshBasicMaterial({ map: coffeeTexture(), color: 0xffffff, transparent: true, opacity: 0.34, depthWrite: false });
        m = new THREE.Mesh(geo, mat);
        m.rotation.x = -Math.PI / 2;
        m.position.set(z.x, 0.05, z.z);
        this.scene.add(m);
        this.zoneViews.set(z.id, m);
        this.fx.ringShock(new THREE.Vector3(z.x, 0.08, z.z), z.r * 0.5, 0xc98a4b, 0.5);
      }
      const life = 1 - z.t / Math.max(1, z.dur);
      m.material.opacity = 0.24 + life * 0.14;
      m.rotation.z += dt * 0.05;
    }
    for (const [id, m] of this.zoneViews) {
      if (!seen.has(id)) {
        m.removeFromParent();
        m.geometry.dispose();
        m.material.dispose();
        this.zoneViews.delete(id);
      }
    }
  }

  private updateCamera(dt: number, snap: Snapshot) {
    const alive = snap.players.filter((p) => p.alive);
    const list = alive.length ? alive : snap.players;
    let cx = 0;
    let cz = 0;
    for (const p of list) {
      cx += p.x;
      cz += p.z;
    }
    cx /= list.length;
    cz /= list.length;
    // 三人分散时纯质心取景会把自己甩到右下角、被技能盘压住 —— 往本地角色偏 28%
    const self = list.find((p) => p.id === this.localId) ?? list[0];
    cx = cx * 0.72 + self.x * 0.28;
    cz = cz * 0.72 + self.z * 0.28;
    let spread = 0;
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        spread = Math.max(spread, Math.hypot(list[i].x - list[j].x, list[i].z - list[j].z));
      }
    }
    // 拉近一版：机位距离与俯角同时收，让手机上的角色更大、更有临场感。
    // 技能盘已在此前收缩 10% 贴边，中下部腾出了空间，不必再靠后仰来避让。
    const base = Math.min(15.2, Math.max(6.8, 6.2 + spread * 0.48));
    // 兜底：按透视反解一个"所有人都不出画"的最小距离，适配 25 米大天台
    const vHalf = Math.tan((this.camera.fov * Math.PI) / 360);
    const hHalf = vHalf * Math.max(1.2, this.camera.aspect);
    const fit = (spread * 0.72 + 2.2) / Math.max(0.5, hHalf);
    const dist = Math.min(16.2, Math.max(base, fit));
    const height = 2.8 + dist * 0.31 + Math.max(0, dist - 8.5) * 0.28;
    const mx = cx * 0.92 + 0.42;
    const mz = cz * 0.92;
    this.camCtl.update(dt, { x: mx, z: mz, dist, height, look: 0.92 }, this.shake, this.latest);
  }

  dispose() {
    if (this.endTimer !== null) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    this.hud.destroy();
    for (const [id, v] of this.views) {
      v.root.removeFromParent();
      void id;
    }
    this.views.clear();
    for (const [, o] of this.projViews) o.removeFromParent();
    this.projViews.clear();
    for (const [, m] of this.zoneViews) {
      m.geometry.dispose();
      m.material.dispose();
      m.removeFromParent();
    }
    this.zoneViews.clear();
    this.fx.clear();
    this.scene.clear();
  }

  bindInputActions() {
    void (this.input as unknown as { onGesture?: () => void });
  }
}


let coffeeTex: THREE.Texture | null = null;
function coffeeTexture(): THREE.Texture {
  if (coffeeTex) return coffeeTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(128, 128, 8, 128, 128, 128);
  g.addColorStop(0, 'rgba(120, 68, 32, 0.95)');
  g.addColorStop(0.55, 'rgba(84, 44, 20, 0.9)');
  g.addColorStop(0.82, 'rgba(52, 26, 12, 0.7)');
  g.addColorStop(1, 'rgba(30, 14, 6, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 6; i += 1) {
    ctx.beginPath();
    ctx.ellipse(70 + Math.random() * 116, 70 + Math.random() * 116, 18 + Math.random() * 26, 8 + Math.random() * 14, Math.random() * 3, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(190, 130, 80, 0.18)';
    ctx.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  coffeeTex = t;
  return t;
}
