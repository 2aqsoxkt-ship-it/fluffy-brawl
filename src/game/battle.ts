import * as THREE from 'three';
import { Arena } from './arena.js';
import { BattleCamera } from './camera.js';
import { BasicAttackGuide } from './basic-attack-guide.js';
import { basicAttackProfile, findBasicAttackTarget } from '../shared/basic-attack-targeting.js';
import type { BasicAttackTarget } from '../shared/basic-attack-targeting.js';
import { Fx } from './fx.js';
import { FighterView } from './fighter.js';
import type { ViewSnap } from './fighter.js';
import { TouchInput } from './input.js';
import type { ActionKind as InputAction } from './input.js';
import { Hud } from '../ui/hud.js';
import { Sfx } from './sfx.js';
import { assets, disposeModelInstance, glowSprite } from './assets.js';
import { MANA_MAX, ULT_COST } from '../shared/constants.js';
import { getChar } from '../shared/characters.js';
import { resolveLoadout } from '../shared/loadouts.js';
import { dashSpeedMultiplier, moveSpeedFactor } from '../shared/sim.js';
import type { CharId, InputFrame, MatchStartMsg, PlayerBrief, PlayerSnapshot, SimEvent, Snapshot } from '../shared/types.js';
import type { SessionLike } from '../shared/protocol.js';
import { clampStageMove, DEFAULT_STAGE, groundHeight, stageEdgeContact } from '../shared/stages.js';
import type { StageDefinition } from '../shared/stages.js';
import { separateFighters } from '../shared/fighter-contact.js';
import type { ContactBody } from '../shared/fighter-contact.js';
import { SKILL_MECHANICS } from '../shared/skill-mechanics.js';
import { continueActionTime, previewActionTime, previewTimeoutSeconds, sameAction, sampleAction, turnStep } from './motion.js';
import { combatMotionTiming } from './choreography.js';
import { CombatOverlay } from './combat-overlay.js';
import type { CombatOutcomeKind, CombatOutcomeLane } from './combat-overlay.js';
import { ArenaRadar } from '../ui/arena-radar.js';
import { FighterStatusStrip, STATUS_WORLD_CUES } from '../ui/fighter-status.js';
import { STATUS_EFFECTS } from '../shared/status-effects.js';
import type { StatusEffectId } from '../shared/status-effects.js';
import { COUNTER_NAMES, StrikeRead } from './combat-presentation.js';
import type { ActionTime } from './motion.js';
import { enteredNewLife } from './life-boundary.js';
import { hasActiveStatus } from './cast-readiness.js';
import { REMOTE_RESERVE_SEC, RemotePlaybackClock, remotePoseCut, remoteSnapshotSpan } from './remote-playback.js';
import { predictLocalFloor } from '../net/local-move-prediction.js';

type BattlePose = ViewSnap & Pick<PlayerSnapshot, 'actionTiming' | 'actionCastId' | 'braced'>;

const INTERP_LOCAL = 0.045;
const TICK = 1 / 30;
const shortAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const ticks = (seconds: number) => Math.max(1, Math.round(seconds * 30));

export interface BattleCallbacks {
  onEnd: (winner: string | null, snap: Snapshot) => void;
  onToast: (msg: string) => void;
  onExit: () => void;
  onSettings: (trigger: HTMLElement) => void;
  trial?: boolean;
  getHaptics: () => boolean;
  getCameraEffects: () => boolean;
  advanceSession?: (nowMs: number, beforeTick: (nowMs: number) => void) => void;
  clearLocalInput?: () => void;
  perfInput?: (frame: InputFrame) => void;
  perfSnapshot?: (tick: number, actionSeq: number | undefined) => void;
}

export class Battle {
  scene = new THREE.Scene();
  perfPoseSequence: number | undefined;
  camera: THREE.PerspectiveCamera;
  readonly arena: Arena;
  fx = new Fx();
  views = new Map<string, FighterView>();
  hud: Hud;
  input: TouchInput;
  camCtl: BattleCamera;
  localId: string;
  private session: SessionLike;
  private cb: BattleCallbacks;
  private sfx: Sfx;
  private combatOverlay: CombatOverlay;
  private readonly statusStrip: FighterStatusStrip;
  private readonly visibleStatuses = new Map<string, Set<StatusEffectId>>();
  private readonly arenaRadar: ArenaRadar;
  private strikeRead = new StrikeRead();
  private readonly basicGuide = new BasicAttackGuide();
  private basicPreviewAt: Snapshot | null = null;
  private basicPreview: BasicAttackTarget | null = null;
  private basicInputLock: { seq: number; target: BasicAttackTarget | null } | null = null;
  private cutin: { key: string; charId: CharId; ownerId: string } | null = null;
  private poseHeld = false;
  private poseClock = 0;
  private pendingPresentationTime = 0;
  private poseKey: string | null = null;
  private roster: PlayerBrief[] = [];
  private buffer: { recv: number; snap: Snapshot }[] = [];
  private readonly remotePlayback = new RemotePlaybackClock();
  private readonly remoteCuts = new Map<string, number>();
  private remoteCinematicFloor = -Infinity;
  private latest: Snapshot | null = null;
  private paintedSnapshot: Snapshot | null = null;
  private disposed = false;
  private pred = { x: 0, z: 0, face: 0, init: false };
  private seq = 0;
  private inputAcc = 0;
  private slowmo = 0;
  private shake = 0;
  private fovKick = 0;
  private override: (ActionTime & {
    comboIndex: number; startsAt: number; expiresAt: number; face: number | null; contact: number | null;
  }) | null = null;
  private localAction: ActionTime | null = null;
  private projViews = new Map<number, THREE.Group>();
  private readonly idleProjectiles = new Map<string, THREE.Group>();
  private zoneViews = new Map<number, THREE.Mesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>>();
  private readonly idleZones = { ground: [] as THREE.MeshBasicMaterial[], delayed: [] as THREE.MeshBasicMaterial[] };
  private zoneWarmStep = 0;
  private trailWarmed = false;
  private healthyCountdownDraws = 0;
  private neutralWarmDrawTarget = 12;
  private waitForProgramsUntil = 0;
  private readonly canSpawnZones: boolean;
  private lobWarnings = new Map<string, {
    x: number; z: number; born: number; until: number; proj: number | null;
    marker: ReturnType<Fx['groundWarning']>;
  }>();
  private ended = false;
  private time = 0;
  private countShown = -1;
  private fightShownAt = -1;
  private fallViews = new Map<string, number>();
  private lifeReceipts = new Map<string, number>();
  private freshLives = new Set<string>();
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
    public readonly stage: StageDefinition = DEFAULT_STAGE,
    simpleDeck = false,
  ) {
    this.localId = localId;
    this.roster = roster;
    this.canSpawnZones = roster.some(p => p.charId === 'office');
    this.session = session;
    this.sfx = sfx;
    this.cb = cb;
    this.combatOverlay = new CombatOverlay(fxHost.parentElement ?? fxHost);
    this.combatOverlay.setReducedMotion(!this.cb.getCameraEffects());
    this.input = input;
    this.input.stage = stage;
    this.input.setFocusLostHandler((mode) => this.sendReleasedInput(mode === 'reset'));
    this.input.setImmediatePressHandler(() => this.sendPendingInput());
    this.input.setUpgradeHandler((slot) => this.session.upgradeSkill?.(slot));
    this.arena = new Arena(stage, simpleDeck);

    this.scene.fog = this.arena.fog;
    this.camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 220);
    this.camera.position.set(0, 8, 14);
    this.camCtl = new BattleCamera(this.camera);

    const key = new THREE.DirectionalLight(this.arena.lighting.key, 2.1);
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

    const hemi = new THREE.HemisphereLight(this.arena.lighting.sky, this.arena.lighting.ground, 1.15);
    const fill = new THREE.DirectionalLight(this.arena.lighting.fill, 0.55);
    fill.position.set(-9, 6, -7);
    const rimA = new THREE.PointLight(this.arena.lighting.rimA, 14, 22, 2);
    rimA.position.set(-8, 3.4, -6);
    const rimB = new THREE.PointLight(this.arena.lighting.rimB, 14, 22, 2);
    rimB.position.set(8, 3.4, 6);
    this.scene.add(hemi, fill, rimA, rimB);
    this.lights = { key, rimA, rimB };

    this.scene.add(this.arena.group);
    this.scene.add(this.fx.group, this.basicGuide.group);

    this.hud = new Hud(hudHost, fxHost, {
      onExit: cb.onExit,
      exitDetail: cb.trial ? '结束本次挑战，未完成的挑战不记录成绩。' : undefined,
      onSettings: cb.onSettings,
    });
    this.hud.setRoster(roster, localId);
    this.statusStrip = new FighterStatusStrip(hudHost);
    this.arenaRadar = new ArenaRadar(hudHost, stage);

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
    if (me?.charId) this.input.setChar(me.charId, me.loadout);
  }

  previewView(charId: 'duo' | 'office' | 'girl') {
    const me = this.roster.find((p) => p.id === this.localId);
    if (!me) return;
    const old = this.views.get(this.localId);
    old?.dispose();
    const v = new FighterView(this.localId, charId, true);
    this.views.set(this.localId, v);
    this.scene.add(v.root);
    me.charId = charId;
    this.input.setChar(charId);
  }

  setParticleDensity(density: number) { this.fx.setParticleDensity(density); }

  resize(w: number, h: number) {
    this.viewW = w;
    this.viewH = h;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  prepareOriginalFighters(): boolean {
    let ready = true;
    for (const view of this.views.values()) {
      if (!view.prepareOriginalModels()) ready = false;
    }
    return ready;
  }

  suspendInputForSettings() {
    this.input.setEnabled(false);
    this.sendReleasedInput(true);
  }

  private sendPendingInput(periodic = false, now = performance.now() / 1000) {
    if (this.disposed || !this.input.enabled || (!periodic && !this.input.hasPendingPress)) return;
    do {
      const frame = this.input.buildFrame(++this.seq);
      this.cb.perfInput?.(frame);
      if (!this.cutin) this.predictAction(frame, now);
      this.session.sendInput(frame);
    } while (this.input.hasPendingPress);
  }

  private readonly sampleLocalTick = (nowMs: number) => this.sendPendingInput(true, nowMs / 1000);

  private sendReleasedInput(reset = false) {
    if (this.disposed) return;
    if (reset) this.override = null;
    // A normal stick/guard release only updates the held values, even if another
    // finger just submitted a skill. A deliberate session reset drops queued input.
    if (reset && this.cb.clearLocalInput) this.cb.clearLocalInput();
    else {
      const frame = this.input.buildFrame(++this.seq);
      this.cb.perfInput?.(frame);
      this.session.sendInput(frame);
    }
  }

  get hasEnded(): boolean { return this.ended; }
  get inFight(): boolean { return !this.ended && this.latest?.phase === 'fight'; }

  prepareSceneGraphics(renderer: THREE.WebGLRenderer, software: boolean) {
    if (!renderer.extensions.has('KHR_parallel_shader_compile')) return;
    if (software) this.neutralWarmDrawTarget = 3;
    this.waitForProgramsUntil = performance.now() + 250;
    try {
      void renderer.compileAsync(this.scene, this.camera).catch(() => {}).finally(() => {
        this.waitForProgramsUntil = 0;
      });
    } catch {
      this.waitForProgramsUntil = 0;
    }
  }

  get canDrawScene() {
    // A reconnect can arrive in combat. Only the opening countdown can lend compilation time.
    return !!this.latest && (this.latest.phase !== 'countdown' || performance.now() >= this.waitForProgramsUntil);
  }

  takeCountdownSample() {
    if (this.latest?.phase === 'countdown' && this.latest.countdown > .2 && this.healthyCountdownDraws >= this.neutralWarmDrawTarget) {
      return this.arena.takeReadyNeutralSample();
    }
  }

  warmCountdownGraphics(renderer: THREE.WebGLRenderer, neutralBudget = false) {
    if (this.latest?.phase !== 'countdown') return;
    this.healthyCountdownDraws = neutralBudget ? Math.min(this.neutralWarmDrawTarget, this.healthyCountdownDraws + 1) : 0;
    if (this.healthyCountdownDraws >= this.neutralWarmDrawTarget && this.latest.countdown > .65 &&
      this.latest.world?.monsters.length && this.arena.warmNeutralGraphics(renderer, this.camera, this.scene)) return;
    if (this.basicGuide.warm(renderer, this.camera, this.scene)) return;
    if (this.fx.warmNext(renderer, this.camera, this.scene)) return;
    if (!this.trailWarmed) {
      const trail = this.views.get(this.localId)?.trail.mesh;
      if (trail) {
        this.trailWarmed = true;
        try {
          void renderer.compileAsync(trail, this.camera, this.scene).catch(() => {});
        } catch { /* Drivers can fall back to compiling on first use. */ }
        return;
      }
    }
    if (!this.canSpawnZones || this.zoneWarmStep >= 2) return;
    const delayed = this.zoneWarmStep++ > 0;
    // Zone materials depend on the presence of the coffee texture, not on radius or opacity.
    const material = this.borrowZone(delayed, 0xffffff);
    this.recycleZone(material);
    const geometry = new THREE.CircleGeometry(1, 40);
    const sample = new THREE.Mesh(geometry, material);
    try {
      if (material.map) renderer.initTexture(material.map);
      void renderer.compileAsync(sample, this.camera, this.scene).catch(() => {}).finally(() => geometry.dispose());
    } catch {
      geometry.dispose();
    }
  }

  onMatchStart(start: MatchStartMsg) {
    if (start.players.length) {
      this.roster = start.players;
      this.hud.setRoster(this.roster, this.localId);
    }
    if (this.localId !== 'local') {
      this.remotePlayback.reanchorOnNextSnapshot();
      this.override = this.localAction = null;
      this.pred.init = false;
    }
  }

  onSnapshot(snap: Snapshot, sampleTime?: number) {
    if (this.latest && snap.tick <= this.latest.tick) return;
    const before = this.latest;
    const recv = sampleTime ?? performance.now() / 1000;
    const online = this.localId !== 'local';
    if (online && !this.remotePlayback.receive(snap.tick, recv)) return;
    if (online && before?.cinematic && !snap.cinematic) this.remoteCinematicFloor = snap.tick;
    this.buffer.push({ recv, snap });
    while (this.buffer.length > 12) this.buffer.shift();
    this.latest = snap;
    for (const player of snap.players) {
      const previous = before?.players.find(p => p.id === player.id);
      if (online && player.id !== this.localId && remotePoseCut(previous, player, snap.events)) {
        this.remoteCuts.set(player.id, snap.tick);
      }
      const returned = enteredNewLife(previous, player) || (player.alive &&
        snap.events.some(e => e.t === 'respawn' && e.src === player.id));
      if (returned) {
        this.lifeReceipts.set(player.id, recv);
        this.freshLives.add(player.id);
        this.fallViews.delete(player.id);
        this.views.get(player.id)?.resetLifePose();
      }
      if (player.id === this.localId && (returned || (previous?.alive && !player.alive))) {
        if (returned) this.combatOverlay.clearOutcomes();
        this.pred = { x: player.x, z: player.z, face: player.face, init: true };
        this.override = this.localAction = null;
        this.input.resetForLifeChange();
        this.inputAcc = this.slowmo = this.shake = this.fovKick = 0;
      }
    }
    this.readStatusCues(snap);
    // Hidden opponents are omitted before transport. Stop showing an old interpolated pose immediately.
    for (const [id,view] of this.views) {
      if (!snap.players.some(p=>p.id===id)) view.root.visible=false;
    }
    this.syncCinematic(snap);
    this.readStrikeBeats(snap);
    this.input.update(snap, this.localId);
    this.consumeEvents(snap.events);

    const me = snap.players.find((p) => p.id === this.localId);
    this.cb.perfSnapshot?.(snap.tick, me?.actionSeq);
    if (me && !this.pred.init) {
      this.pred = { x: me.x, z: me.z, face: me.face, init: true };
    }
    if (me && !me.alive) {
      this.pred.x = me.x;
      this.pred.z = me.z;
    }

    if (snap.phase === 'ended' && !this.ended) {
      this.ended = true;
      if (!this.cb.trial) {
        const result = snap.winner === null ? '平局' : snap.winner === this.localId ? '胜利' : '对局结束';
        this.hud.banner(result, '', 2.4);
      }
      this.endTimer = window.setTimeout(() => {
        this.endTimer = null;
        this.cb.onEnd(snap.winner, snap);
      }, 1500);
    }
  }

  private present(kind: CombatOutcomeKind, label: string, rank: number, lane?: CombatOutcomeLane) {
    this.combatOverlay.showOutcome({ kind, party: 'self', label, rank, lane });
  }

  private resolveAudioSkill(p: PlayerSnapshot, skill: string) {
    const index = getChar(p.charId).skills.findIndex(entry => entry.id === skill);
    return index >= 0 && p.loadout?.[index] === 'alt' ? skill + ':alt' : skill;
  }

  private syncCinematic(snap: Snapshot) {
    const cinema = snap.cinematic;
    if (cinema && cinema.framesLeft > 0) {
      const actor = snap.players.find(p => p.id === cinema.ownerId);
      const key = cinema.ownerId + ':' + cinema.skill;
      if (this.cutin?.key !== key) {
        if (this.cutin) this.sfx.endUltimate(this.cutin.key);
        this.cutin = { key, charId: cinema.charId, ownerId: cinema.ownerId };
        this.override = null;
        this.localAction = null;
        const me = this.getLocalPlayer();
        if (me) this.pred = { x: me.x, z: me.z, face: me.face, init: true };
        this.sfx.ultimate(cinema.charId, 'freeze', cinema.ownerId === this.localId, key);
        if (this.cb.getCameraEffects()) this.camCtl.cinematic(cinema.ownerId, Math.min(.9, cinema.totalFrames * TICK + .15));
      }
      this.combatOverlay.showCinematic({
        party: cinema.ownerId === this.localId ? 'self' : 'opponent',
        charId: cinema.charId,
        skill: resolveLoadout(cinema.charId, actor?.loadout).ult.name,
        actor: getChar(cinema.charId).name,
        progress: 1 - cinema.framesLeft / Math.max(1, cinema.totalFrames),
      });
      return;
    }
    const done = this.cutin;
    if (!done) return;
    this.cutin = null;
    this.combatOverlay.hideCinematic(true);
    const own = done.ownerId === this.localId;
    this.sfx.ultimate(done.charId, 'release', own, done.key);
    const actor = snap.players.find(player => player.id === done.ownerId);
    if (actor) this.fx.combatTrace({
      charId: done.charId, kind: 'ultimate', position: new THREE.Vector3(actor.x, actor.y + .42, actor.z), face: actor.face, heavy: true,
    });
    if (own) this.vibrate([24, 35, 35]);
  }

  private readStrikeBeats(snap: Snapshot) {
    if (snap.phase !== 'fight' || this.cutin) return;
    for (const p of snap.players) {
      if (p.skill.startsWith('support_')) continue;
      const timing = p.actionTiming ?? combatMotionTiming({
        charId: p.charId, skill: p.skill, action: p.action,
        comboIndex: this.comboPoseIndex(p), loadout: p.loadout, actT: p.actT, actDur: p.actDur, alive: p.alive,
      });
      const phase = this.strikeRead.sample({
        id: p.id, skill: p.skill, action: p.action, seq: p.actionSeq, castId: p.actionCastId,
        frame: p.actT, releaseAt: (timing?.windup ?? 0) + (timing?.firstHit ?? 0),
      });
      if (!phase) continue;
      this.sfx.skill(p.charId, this.resolveAudioSkill(p, p.skill), phase, p.id === this.localId);
      if (phase === 'release' && p.action === 'attack') {
        const reach = .55;
        const pos = new THREE.Vector3(p.x + Math.sin(p.face) * reach, p.y + .55, p.z + Math.cos(p.face) * reach);
        this.fx.combatTrace({ charId: p.charId, kind: 'swing', position: pos, face: p.face, heavy: p.skill === 'charge' });
      }
    }
  }

  private readStatusCues(snap: Snapshot) {
    if (snap.phase!=='fight' || snap.cinematic) return;
    const live=new Set<string>();
    for (const p of snap.players) {
      if (!p.alive) continue;
      live.add(p.id);
      const previous=this.visibleStatuses.get(p.id);
      const current=new Set(p.statuses?.map(s=>s.id) ?? []);
      this.visibleStatuses.set(p.id,current);
      if (!previous || !current.size && !previous.has('frozen')) continue;
      for (const id of ['frozen','silenced','disarmed','poisoned','tracked','lifesteal','recovering'] as const) {
        if (!current.has(id) || previous.has(id)) continue;
        const own=p.id===this.localId;
        if (!own && snap.players.length>2 && p.statuses?.find(s=>s.id===id)?.sourceId!==this.localId) continue;
        const color=id==='frozen'?0x9be5ff:id==='poisoned'?0xb28aff:STATUS_EFFECTS[id].harmful?0xffae92:0x9bea9c;
        this.hud.float(new THREE.Vector3(p.x,p.y+getChar(p.charId).height+.75,p.z),STATUS_EFFECTS[id].name,'info');
        if (id==='frozen' || id==='silenced' || id==='disarmed') {
          this.fx.ringShock(new THREE.Vector3(p.x,p.y+.08,p.z),.72,color,.31);
        }
        break;
      }
      if (previous.has('frozen') && !current.has('frozen')) {
        this.hud.float(new THREE.Vector3(p.x,p.y+getChar(p.charId).height+.65,p.z),'解冻','info');
      }
    }
    for (const id of this.visibleStatuses.keys()) if (!live.has(id)) this.visibleStatuses.delete(id);
  }

  private consumeEvents(events: SimEvent[]) {
    const v3 = new THREE.Vector3();
    const ground = (x: number, z: number) => groundHeight(this.stage, x, z);
    for (const e of events) {
      switch (e.t) {
        case 'arena': {
          const cue = STATUS_WORLD_CUES[e.kind];
          const own = e.src === this.localId;
          if (own && cue.label) this.hud.float(v3.set(e.x,e.y+.85,e.z), e.amount && e.kind !== 'campHit' ? cue.label+' −'+e.amount : e.kind === 'campHit' ? String(e.amount ?? '') : cue.label,
            cue.danger ? 'dmg' : 'info');
          if (e.kind!=='campHit') this.fx.ringShock(v3.set(e.x,e.y+.08,e.z),cue.radius,cue.color,.28);
          if (own && cue.danger) this.vibrate(14);
          break;
        }
        case 'hit': {
          const source = this.latest?.players.find(p => p.id === e.src);
          const charId = source?.charId ?? 'girl';
          const localIsDst = e.dst === this.localId;
          const localIsSrc = e.src === this.localId;
          v3.set(e.x, e.y, e.z);
          if (e.absorbed && e.dmg === 0) {
            this.fx.ringShock(v3.set(e.x, e.y - .34, e.z), .68, 0xffd892, .23);
            this.hud.float(v3.set(e.x, e.y, e.z), '护盾吸收 ' + e.absorbed, 'info');
            this.sfx.impact('block', { charId, skill: e.skill, local: localIsDst || localIsSrc });
            if (localIsDst || localIsSrc) this.present('block', localIsDst ? '护盾接住' : '对手护盾吸收', 2,
              localIsDst ? 'incoming' : 'outgoing');
            break;
          }
          const basic = e.basic === true;
          this.views.get(e.dst)?.hitFlash(basic ? (localIsDst ? .49 : .42) : localIsDst ? .92 : .72);
          this.fx.combatTrace({
            charId, kind: localIsDst ? 'damage' : 'hit', position: v3,
            face: Math.hypot(e.kbx, e.kbz) > .01 ? Math.atan2(e.kbx, e.kbz) : (source?.face ?? 0),
            heavy: e.heavy && !basic,
          });
          this.hud.float(v3, (localIsDst ? '−' : '') + e.dmg, e.heavy && !localIsDst ? 'crit' : 'dmg');
          this.sfx.impact(localIsDst ? 'take' : localIsSrc ? 'deal' : 'other', {
            charId, skill: source ? this.resolveAudioSkill(source, e.skill) : e.skill,
            heavy: e.heavy, combo: e.combo, local: localIsDst || localIsSrc,
          });
          if (localIsDst) {
            this.present('damage', '−' + e.dmg, 4);
            if (!basic) {
              this.shake = Math.max(this.shake, e.heavy ? 0.66 : 0.33);
              if (this.cb.getCameraEffects()) this.hud.damageVignette();
            }
            this.vibrate(basic ? 8 : e.heavy ? [24, 18, 28] : 20);
          } else if (localIsSrc) {
            this.present('hit', (e.heavy ? '重击 · ' : '') + e.dmg, 2);
            if (!basic) {
              this.shake = Math.max(this.shake, e.heavy ? .36 : .16);
              if (e.heavy) this.fovKick = Math.max(this.fovKick, 1.35);
            }
            this.vibrate(basic ? 6 : e.heavy ? 26 : 10);
            this.hud.combo(e.combo);
          }
          break;
        }
        case 'ko': {
          const view = this.views.get(e.src);
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st) {
            v3.set(st.x, st.y + 0.5, st.z);
            this.fx.auraBurst(v3, 0xff4d6d, 2.2);
            if (e.ringout) {
              this.arena.breakFence(Math.atan2(st.x, st.z));
              this.fallViews.set(e.src, 0);
              this.hud.banner('RING OUT!', '被击落擂台', 1.2);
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
          const sk = resolveLoadout(st.charId, st.loadout).skills.find((x) => x.id === e.skill);
          v3.set(st.x, ground(st.x, st.z) + .25, st.z);
          if (sk?.breaker) this.fx.glow(v3, new THREE.Color(color).getHex(), .9, .18);
          if (sk && !sk.support) {
            this.hud.float(new THREE.Vector3(st.x, st.y + ch.height + 0.55, st.z), `${sk.icon} ${sk.name}`, 'info');
          }
          if (st.charId === 'office' && e.skill === 'office_s2') {
            this.fx.glow(new THREE.Vector3(e.aimX, ground(e.aimX, e.aimZ) + 0.24, e.aimZ), 0xffb066, 1.4, 0.25);
          }
          if (e.skill === 'office_s3' && e.warningSec && e.warningRadius) {
            this.placeLobWarning(e.src, e.aimX, e.aimZ, e.warningRadius, performance.now() / 1000, e.warningSec);
          }
          if (e.skill === 'girl_s2' || e.skill === 'duo_s1' || e.skill === 'girl_s3' || e.skill === 'duo_s3') {
            this.shake = Math.max(this.shake, 0.18);
          }
          break;
        }
        case 'block': {
          const source = this.latest?.players.find(p => p.id === e.src);
          const guard = this.latest?.players.find(p => p.id === e.dst);
          const local = e.dst === this.localId || e.src === this.localId;
          v3.set(e.x, e.y, e.z);
          this.fx.combatTrace({ charId: guard?.charId ?? 'girl', kind: 'guard', position: v3, face: guard?.face ?? 0 });
          this.hud.float(v3, '格挡', 'info');
          this.sfx.impact('block', { charId: guard?.charId, skill: e.skill ?? source?.skill, local });
          if (e.dst === this.localId) {
            this.present('block', '格挡成功', 3, 'incoming');
            this.vibrate(13);
          } else if (e.src === this.localId) this.present('block', '对手挡住', 2);
          break;
        }
        case 'guardbreak': {
          const source = this.latest?.players.find(p => p.id === e.src);
          const local = e.dst === this.localId || e.src === this.localId;
          v3.set(e.x, e.y, e.z);
          this.fx.combatTrace({ charId: source?.charId ?? 'office', kind: 'guard', position: v3, face: source?.face ?? 0, heavy: true });
          this.hud.float(v3, '破防', 'crit');
          this.sfx.impact('guardbreak', { charId: source?.charId, skill: e.skill ?? source?.skill, local, heavy: true });
          if (local) {
            const self = e.dst === this.localId;
            this.present(self ? 'damage' : 'hit', self ? '护盾被击破' : '击破护盾', 5);
            this.shake = Math.max(this.shake, 0.46);
            this.vibrate([17, 22, 26]);
          }
          break;
        }
        case 'outcome': {
          if (e.result !== 'whiff' && e.result !== 'interrupted') break;
          const source = this.latest?.players.find(p => p.id === e.src);
          const local = e.src === this.localId;
          if (e.result === 'interrupted') {
            if (local) this.present('damage', '出招被打断', 3);
            break;
          }
          if (source) {
            this.sfx.skill(source.charId, this.resolveAudioSkill(source, e.skill), 'whiff', local);
            const angle = source.face;
            const resultPosition = e.x === undefined || e.y === undefined || e.z === undefined
              ? new THREE.Vector3(source.x + Math.sin(angle) * .85, source.y + .49, source.z + Math.cos(angle) * .85)
              : new THREE.Vector3(e.x, e.y + .18, e.z);
            this.fx.combatTrace({ charId: source.charId, kind: 'whiff', position: resultPosition, face: angle });
          }
          if (local) this.present('whiff', '', 1);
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
          const st = this.latest?.players.find(p => p.id === e.src);
          if (!st) break;
          const own = e.src === this.localId;
          const label = e.variant ? COUNTER_NAMES[e.variant] : '反制成功';
          this.hud.float(new THREE.Vector3(st.x, st.y + 1.65, st.z), label, 'crit');
          this.sfx.impact('counter', { charId: st.charId, skill: st.skill, local: own || e.dst === this.localId, heavy: true });
          if (own) {
            this.present('counter', label, 3);
            this.vibrate(e.basic ? 10 : [10, 28, 20]);
          }
          break;
        }
        case 'mechanic': {
          const own = e.src === this.localId;
          const nearby = own || e.dst === this.localId;
          if (nearby) this.sfx.mechanic(e.mechanic, e.cue, own);
          const rule = SKILL_MECHANICS[e.mechanic];
          const x = e.x, z = e.z, y = e.y;
          const color = e.mechanic === 'landing-perch' ? 0xfdd37e : own ? 0x7ee7ff : 0xff987b;
          if (e.cue === 'armed' && e.mechanic === 'landing-perch') {
            this.fx.ringShock(v3.set(x, y + .05, z), .75, color, Math.min(1.3, e.durationSec ?? 1));
            if (own) this.hud.float(v3.set(x, y + .95, z), '再点技能三返跳', 'info');
          } else if (e.cue === 'field') {
            if (nearby && rule) this.hud.float(v3.set(x, y + .78, z), rule.label, 'info');
          } else if (e.cue === 'trigger') {
            if (e.mechanic === 'landing-perch') {
              this.views.get(e.src)?.showMotionAccent('perch-return');
              if (own) {
                this.pred = { x, z, face: this.getLocalPlayer()?.face ?? this.pred.face, init: true };
                this.override = null;
              }
            } else if (e.mechanic === 'returning-pet') {
              this.views.get(e.src)?.showMotionAccent('pet-reverse');
            }
            if (nearby && rule) this.hud.float(v3.set(x, y + .88, z), rule.label, 'info');
            this.fx.ringShock(v3.set(x, y + .08, z), Math.min(1.35, (e.radius ?? 1) * .74), color, .23);
          }
          break;
        }
        case 'support': {
          const actor = this.latest?.players.find(p => p.id === e.src);
          if (!actor) break;
          const own = e.src === this.localId;
          const cues = {
            'relay-shield': { id: 'support_relay_shield', label: '接力护阵', color: 0xffd892, radius: 1.18 },
            'desk-cleanse': { id: 'support_desk_cleanse', label: '净化', color: 0xaef9df, radius: .93 },
            'light-step': { id: 'support_light_step', label: '移速提升', color: 0x9bdcff, radius: 1.02 },
          } as const;
          const cue = cues[e.kind];
          if (!cue) break;
          this.views.get(e.src)?.showSupport(cue.id);
          if (e.kind === 'desk-cleanse' && !actor.skill.startsWith('support_'))
            this.views.get(e.src)?.showMotionAccent('cleanse');
          this.fx.ringShock(v3.set(e.x, e.y + .07, e.z), cue.radius, cue.color, .31);
          this.fx.glow(new THREE.Vector3(e.x, e.y + .58, e.z), cue.color, 1.28, .24);
          this.hud.float(v3.set(e.x, e.y + getChar(actor.charId).height + .43, e.z),
            e.kind === 'relay-shield' && e.amount ? '护盾 +' + e.amount : cue.label, 'info');
          this.sfx.skill(actor.charId, cue.id, 'release', own);
          if (own) this.vibrate(12);
          break;
        }
        case 'utility': {
          this.views.get(e.src)?.showMotionAccent(e.utilityId);
          const own = e.src === this.localId;
          const from = new THREE.Vector3(e.fromX, e.fromY, e.fromZ);
          const to = new THREE.Vector3(e.x, e.y, e.z);
          const color = e.utilityId === 'blink' ? 0x92c5ff : e.utilityId === 'cleanse' ? 0xffdeae : 0x72f2a6;
          if (e.utilityId === 'blink') {
            if (own) {
              this.pred = { x: e.x, z: e.z, face: this.getLocalPlayer()?.face ?? this.pred.face, init: true };
              this.override = null;
            }
            // Endpoints and streak use the authoritative height on ramps.
            this.fx.ringShock(from.clone().add(new THREE.Vector3(0, .06, 0)), .72, color, .22);
            if (from.distanceToSquared(to) > .05) this.fx.beam(from.clone().add(new THREE.Vector3(0, .5, 0)), to.clone().add(new THREE.Vector3(0, .5, 0)), color, .15, .20);
          } else {
            this.fx.glow(to.clone().add(new THREE.Vector3(0, .70, 0)), color, 1.66, .30);
          }
          this.sfx.utility(e.utilityId, own);
          this.fx.ringShock(to.clone().add(new THREE.Vector3(0, .07, 0)), 1.05, color, .33);
          const label = e.utilityId === 'blink' ? '闪步' : e.utilityId === 'cleanse' ? '净化' : '急救 +' + Math.round(e.amount ?? 0);
          this.hud.float(to.add(new THREE.Vector3(0, 1.58, 0)), label, 'info');
          if (own) this.vibrate(15);
          break;
        }
        case 'pad': {
          const floor = ground(e.x, e.z);
          v3.set(e.x, floor + 0.2, e.z);
          this.fx.ringShock(v3, 1.8, 0x6cf5ff, 0.35);
          this.hud.float(new THREE.Vector3(e.x, floor + 1.4, e.z), '弹射起飞!', 'info');
          this.sfx.cast();
          if (e.src === this.localId) this.vibrate(18);
          break;
        }
        case 'boost': {
          const floor = ground(e.x, e.z);
          v3.set(e.x, floor + 0.8, e.z);
          this.fx.auraBurst(v3, 0xffd166, 2.0);
          this.hud.float(new THREE.Vector3(e.x, floor + 1.6, e.z), '+22 HP · +35 护盾', 'crit');
          this.sfx.ready();
          if (e.src === this.localId) this.vibrate(22);
          break;
        }
        case 'ult': {
          // Older room snapshots have no cinematic clock; keep a brief sound/trace as fallback.
          if (this.cutin) break;
          const st = this.latest?.players.find(p => p.id === e.src);
          if (!st) break;
          this.sfx.ultimate(st.charId, 'release', st.id === this.localId);
          this.fx.combatTrace({ charId: st.charId, kind: 'ultimate',
            position: new THREE.Vector3(st.x, st.y + .42, st.z), face: st.face, heavy: true });
          break;
        }
        case 'perfect': {
          if (e.src === this.localId) {
            this.slowmo = .16;
            this.present('counter', '完美闪避 · 可反制', 3, 'incoming');
            this.vibrate(15);
          }
          this.sfx.dodge();
          break;
        }
        case 'bounce': {
          this.arena.flashFence(Math.atan2(e.x, e.z));
          this.fx.glow(new THREE.Vector3(e.x, ground(e.x, e.z) + 0.4, e.z), 0x7bfaff, 1.4, 0.25);
          break;
        }
        case 'fence': {
          this.arena.breakFence(e.angle);
          this.fx.ringShock(new THREE.Vector3(e.x, ground(e.x, e.z) + 0.4, e.z), 1.2, 0xffffff, 0.3);
          this.shake = Math.max(this.shake, 0.4);
          break;
        }
        case 'boom': {
          const color = e.kind === 'coffee' ? 0xc98a4b : 0xffd166;
          v3.set(e.x, e.y, e.z);
          this.fx.glow(v3, color, 1.4, .23);
          this.fx.combatTrace({ charId: 'office', kind: 'swing',
            position: new THREE.Vector3(e.x, ground(e.x, e.z) + .12, e.z), face: 0, heavy: true });
          // 环境落地不是人物命中：伤害音与标记只由 hit 事件触发。
          this.sfx.impactSurface(e.kind);
          break;
        }
        case 'swap': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st) {
            const floor = ground(st.x, st.z);
            this.fx.glow(new THREE.Vector3(st.x, floor + 0.6, st.z), 0xffd166, 1.8, 0.3);
            this.fx.ringShock(new THREE.Vector3(st.x, floor + 0.06, st.z), 1, 0xffd166, 0.3);
          }
          break;
        }
        case 'respawn': {
          const st = this.latest?.players.find((p) => p.id === e.src);
          if (st) {
            this.fx.ringShock(new THREE.Vector3(st.x, ground(st.x, st.z) + 0.08, st.z), 1.2, 0x6cf5ff, 0.4);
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

  update(dtRaw: number, now: number, present = true) {
    this.time += dtRaw;
    const inputDt = Math.min(0.05, dtRaw);

    // 输入按浏览器节拍读取；按键不用等到下一次绘制或定期发送。
    if (this.cb.advanceSession) {
      this.sendPendingInput(false, now);
      this.cb.advanceSession(now * 1000, this.sampleLocalTick);
    } else {
      this.inputAcc += inputDt;
      const periodic = this.inputAcc >= TICK;
      if (periodic) this.inputAcc %= TICK;
      this.sendPendingInput(periodic, now);
    }

    const snap = this.latest;
    if (!snap || this.disposed) return;

    if (!this.cutin) this.updatePrediction(inputDt, now);
    this.pendingPresentationTime = Math.min(.075, this.pendingPresentationTime + inputDt);
    if (!present) return; // No extra skeleton/HUD passes between two displayed frames.
    const dt = this.pendingPresentationTime;
    this.pendingPresentationTime = 0;

    const shot = this.cutin?.key ?? null;
    // Ordinary attacks only confirm damage. Only the ultimate owns a full-pose hold.
    const held = shot !== null;
    const sdt = held ? 0 : this.slowmo > 0 ? dt * .65 : dt;
    this.poseClock += sdt;
    this.combatOverlay.setReducedMotion(!this.cb.getCameraEffects());
    this.combatOverlay.update(dt);
    if (!held || !this.poseHeld || this.poseKey !== shot || this.freshLives.size > 0) {
      // Draw the opening pose once and hold it for the intentional ultimate cut-in.
      this.updateViews(sdt, now, held);
      this.updateProjectiles(sdt, this.poseClock);
    }
    this.poseHeld = held;
    this.poseKey = shot;
    // State that players can only see on a presented frame is painted once. Keep
    // input readiness, reaction cues and each authoritative event on every tick.
    if (this.paintedSnapshot !== snap) {
      this.paintedSnapshot = snap;
      this.arena.setEncounterWorld(snap.world);
      const self = this.getLocalPlayer();
      this.arenaRadar.update(snap.world, self ?? undefined);
      this.statusStrip.update(self ?? undefined, snap.phase === 'fight');
      this.hud.update(snap, this.localId);
      this.arena.setBoosts(snap.boosts);
      this.arena.setUpgradePickups(snap.upgradePickups);
    }
    this.updateBasicAttackGuide(snap, held);
    this.updateLobWarnings(snap, now);
    this.updateZones(sdt);
    this.arena.update(sdt, this.poseClock);
    // Sparks and confirmation text keep moving while bodies are visually held.
    this.fx.update(dt);
    this.slowmo = Math.max(0, this.slowmo - dt);

    for (const [id, t] of this.fallViews) {
      const v = this.views.get(id);
      if (v) {
        const k = t + sdt;
        this.fallViews.set(id, k);
        v.root.position.y = groundHeight(this.stage, v.root.position.x, v.root.position.z) - k * k * 26;
        v.root.rotation.x += sdt * 4;
        if (k > 1.2) {
          v.root.visible = false;
          this.fallViews.delete(id);
        }
      }
    }

    const effects = this.cb.getCameraEffects();
    const targetFov = effects ? 40 + this.fovKick : 40;
    if (Math.abs(this.camera.fov - targetFov) > 0.01) {
      this.camera.fov = effects ? this.camera.fov + (targetFov - this.camera.fov) * (1 - Math.exp(-12 * dt)) : 40;
      this.camera.updateProjectionMatrix();
    }
    // Use this frame's projection and the same displayed positions spectators see.
    this.updateCamera(dt, snap, effects);
    this.input.refreshAim();
    this.shake *= Math.exp(-9 * dt);
    this.fovKick *= Math.exp(-6.5 * dt);
    this.updateHudCountdown(snap);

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

  private predictAction(f: InputFrame, now: number) {
    if (!f.attack && !f.charge && !f.s1 && !f.s2 && !f.s3 && !f.dodge && !f.ult) return;
    const me = this.getLocalPlayer();
    if (!me?.alive || me.falling || this.latest?.phase !== 'fight' || me.hitstun > 0 || me.action === 'stun' ||
        hasActiveStatus(me, 'frozen') || this.override) return;
    const ch = getChar(me.charId);
    const canAct = me.action === 'idle' || me.action === 'run' || me.action === 'dash' || me.action === 'guard';
    const canAirChase = f.attack && me.airChaseReady && me.action === 'skill3';
    const canDodge = f.dodge && me.dodgeCharges > 0 && me.canDodgeCancel !== false
      && me.action !== 'dodge' && me.action !== 'ult';
    const wantsSkill = f.s1 || f.s2 || f.s3 || f.ult;
    const freePerch = f.s3 && me.mechanicReady?.id === 'landing-perch' && me.mechanicReady.remainingSec > 0;
    const canPredictSkill = wantsSkill && !freePerch && !hasActiveStatus(me, 'silenced') &&
      (me.skillWaitTicks ?? (canAct || me.action === 'attack' && me.link > TICK ? 0 : Infinity)) === 0;
    if (!canPredictSkill && !canDodge && !canAirChase && !canAct) return;
    const kit = wantsSkill ? resolveLoadout(me.charId, me.loadout) : ch;
    const mana = me.mana ?? me.maxMana ?? MANA_MAX;
    // A tap near the end still goes to the input buffer. Don't animate a swing
    // that the server cannot accept until the authoritative cadence expires.
    const attackReady = (me.attackCooldown ?? 0) <= 0 && !hasActiveStatus(me, 'disarmed');
    let act: ViewSnap['action'] | null = null;
    let skill = '';
    let dur = 0;
    let comboIndex = 1;
    let basicAim: BasicAttackTarget | null = null;
    if (canPredictSkill && f.ult && me.energy >= ULT_COST && mana + 1e-8 >= (me.ultManaCost ?? kit.ult.manaCost)) {
      act = 'ult';
      dur = Math.max(20, ticks(kit.ult.dur) - 8) + 18;
      skill = kit.ult.id;
    } else if (canDodge) {
      act = 'dodge';
      dur = ticks(0.28);
    } else if (canPredictSkill && f.s1 && me.cd1 <= 0.02 && mana + 1e-8 >= (me.skillManaCosts?.[0] ?? kit.skills[0].manaCost)) {
      act = 'skill1';
      skill = kit.skills[0].id;
      const s = kit.skills[0];
      dur = Math.max(2, Math.round(ticks(s.windup) * (me.link > 0 ? 0.65 : 1))) + ticks(s.active) + ticks(s.recovery);
    } else if (canPredictSkill && f.s2 && me.cd2 <= 0.02 && mana + 1e-8 >= (me.skillManaCosts?.[1] ?? kit.skills[1].manaCost)) {
      act = 'skill2';
      skill = kit.skills[1].id;
      const s = kit.skills[1];
      dur = Math.max(2, Math.round(ticks(s.windup) * (me.link > 0 ? 0.65 : 1))) + ticks(s.active) + ticks(s.recovery);
    } else if (canPredictSkill && f.s3 && me.cd3 <= 0.02 && mana + 1e-8 >= (me.skillManaCosts?.[2] ?? kit.skills[2].manaCost)) {
      act = 'skill3';
      skill = kit.skills[2].id;
      const s = kit.skills[2];
      dur = Math.max(2, Math.round(ticks(s.windup) * (me.link > 0 ? 0.65 : 1))) + ticks(s.active) + ticks(s.recovery);
    } else if (f.charge && canAct && attackReady) {
      act = 'attack';
      comboIndex = 4;
      const step = ch.charge;
      dur = ticks(step.windup) + ticks(step.active) + ticks(step.recovery);
      skill = 'charge';
    } else if (f.attack && attackReady && (canAct || canAirChase)) {
      act = 'attack';
      comboIndex = canAirChase ? 1 : Math.min(ch.combo.length, Math.max(1, me.nextCombo ?? 1));
      const step = basicAttackProfile(me.charId, comboIndex);
      basicAim = this.previewBasicTarget(me);
      this.basicInputLock = { seq: f.seq, target: basicAim };
      dur = ticks(step.windup) + ticks(step.active) + ticks(step.recovery);
      skill = 'combo' + comboIndex;
    }
    if (!act) return;
    let mx = f.actionMx ?? f.mx;
    let mz = f.actionMz ?? f.mz;
    if (basicAim) {
      mx = basicAim.x - me.x;
      mz = basicAim.z - me.z;
    }
    const slot = act === 'skill1' ? 0 : act === 'skill2' ? 1 : act === 'skill3' ? 2 : -1;
    if (slot !== -1 && kit.skills[slot].aim && f.aimX !== null && f.aimZ !== null) {
      mx = f.aimX - me.x;
      mz = f.aimZ - me.z;
    }
    const magnitude = Math.hypot(mx, mz);
    const face = act === 'dodge'
      ? magnitude >= .2 ? Math.atan2(mx, mz) : me.face + Math.PI
      : magnitude > (basicAim ? .001 : .15) ? Math.atan2(mx, mz) : null;
    const preview = { action: act, actionSeq: f.seq, actT: 0, actDur: dur, startsAt: now, skill, comboIndex, face };
    const timing = combatMotionTiming({ ...preview, charId: me.charId, loadout: me.loadout, alive: true });
    this.override = { ...preview, contact: timing ? timing.windup + timing.firstHit : null,
      expiresAt: now + previewTimeoutSeconds(act, dur, this.session.latency) };
  }

  private updatePrediction(dt: number, now: number) {
    const me = this.getLocalPlayer();
    if (!me) return;
    const ch = getChar(me.charId);
    if (this.override && (sameAction(me, this.override) || !me.alive || me.hitstun > 0 || me.action === 'stun' ||
        hasActiveStatus(me, 'frozen') || (me.actionSeq ?? 0) > (this.override.actionSeq ?? 0)
        || me.falling || this.latest?.phase !== 'fight' || now >= this.override.expiresAt)) {
      this.override = null;
    }
    const activeAction = this.override ? this.override.action : me.action;
    const activeSkill = this.override ? this.override.skill : me.skill;
    const factor = this.latest?.phase === 'fight' && me.alive && me.hitstun <= 0 && me.action !== 'stun' ? moveSpeedFactor(activeAction, activeSkill) : 0;
    const speedMul = (1 - (me.slow || 0)) * (1 + (me.moveBoost ?? 0));
    const isFree = activeAction === 'idle' || activeAction === 'run' || activeAction === 'dash';
    const vec = this.input.moveVector();
    const moving = vec.mag > 0.06;
    const dash = vec.dash && (me.stamina ?? 100) > .75 && !me.sprintLocked;

    let speed = factor > 0 && moving ? ch.speed * speedMul * factor : 0;
    if (speed && isFree && dash) speed *= dashSpeedMultiplier(me.charId);
    if (speed && isFree) this.pred.face = Math.atan2(vec.x, vec.z);

    // A local sample carries the precise fixed-tick time, not a receive time.
    // Centre on half a fixed tick: neither extrapolate a whole tick ahead
    // nor pull towards a stepwise old position each display callback.
    // Authored displacement, launches and hard control keep their old path.
    const ordinaryFloor = this.cb.advanceSession && this.input.enabled && factor > 0
      && !me.falling && !hasActiveStatus(me, 'frozen')
      && me.y - groundHeight(this.stage, me.x, me.z) <= .035
      && Math.hypot(me.x - this.pred.x, me.z - this.pred.z) < .25
      && (me.action === 'idle' || me.action === 'run' || me.action === 'dash' || me.action === 'attack');
    if (ordinaryFloor) {
      const age = Math.max(0, Math.min(TICK, now - (this.buffer.at(-1)?.recv ?? now)));
      const pose = predictLocalFloor(this.pred, me, { x: vec.x * speed, z: vec.z * speed }, dt, age - TICK / 2);
      const legal = clampStageMove(this.stage, pose.x, pose.z, ch.radius);
      this.pred.x = legal.x;
      this.pred.z = legal.z;
      if (!isFree) this.pred.face = this.override?.face ?? me.face;
      return;
    }
    this.pred.x += vec.x * speed * dt;
    this.pred.z += vec.z * speed * dt;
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
    const legal = clampStageMove(this.stage, this.pred.x, this.pred.z, ch.radius);
    this.pred.x = legal.x;
    this.pred.z = legal.z;
    if (!isFree) this.pred.face = this.override?.face ?? me.face;
  }

  private previewBasicTarget(me: PlayerSnapshot): BasicAttackTarget | null {
    const snap = this.latest;
    if (!snap) return null;
    if (this.basicPreviewAt !== snap) {
      this.basicPreviewAt = snap;
      const follow = me.basicAttackFollow;
      const tracked = follow ? snap.players.find(p => p.id === follow.targetId && p.alive && !p.falling) : undefined;
      this.basicPreview = tracked ? { kind: 'player', id: tracked.id, x: tracked.x, y: tracked.y, z: tracked.z }
        : findBasicAttackTarget(this.stage, me, snap.players, snap.world?.monsters ?? [], basicAttackProfile(me.charId, me.nextCombo).range);
    }
    return this.basicPreview;
  }

  private updateBasicAttackGuide(snap: Snapshot, held: boolean) {
    const me = this.getLocalPlayer();
    const own = this.views.get(this.localId);
    const show = me && own && snap.phase === 'fight' && this.input.enabled && !held &&
      !this.input.skillAiming && me.alive && !me.falling && me.hitstun <= 0 &&
      me.action !== 'stun' && !hasActiveStatus(me, 'frozen') && !hasActiveStatus(me, 'disarmed');
    const action = this.override?.action ?? me?.action;
    const skill = this.override?.skill ?? me?.skill ?? '';
    const basic = action === 'attack' && /^combo[1-4]$/.test(skill);
    if (!show || !(basic || action === 'idle' || action === 'run' || action === 'dash' || action === 'guard'
        || (action === 'skill3' && me?.airChaseReady))) {
      this.basicGuide.update(this.stage, null);
      this.input.setBasicTargetCue('none');
      return;
    }
    const locked = !basic ? this.previewBasicTarget(me) :
      this.override && this.basicInputLock?.seq === this.override.actionSeq ? this.basicInputLock?.target : me.basicAttackLock;
    const player = locked?.kind === 'player' ? snap.players.find(p => p.id === locked.id && p.alive && !p.falling) : undefined;
    const monster = locked?.kind === 'monster' ? snap.world?.monsters.find(p => p.id === locked.id && p.active) : undefined;
    const visible = player ? this.views.get(player.id) : undefined;
    const focus = player ? (visible?.root.visible ? visible.root.position : player) : monster;
    const origin = own.root.position;
    const range = basicAttackProfile(me.charId, basic ? Number(skill.slice(5)) : me.nextCombo).range;
    const target = focus ? { x: focus.x, z: focus.z, radius: player ? getChar(player.charId).radius : (monster?.r ?? .6) } : undefined;
    const follow = !basic && !!target && me.basicAttackFollow?.targetId === locked?.id;
    const facing = basic ? (this.override?.face ?? me.face)
      : target ? Math.atan2(target.x - origin.x, target.z - origin.z) : undefined;
    this.basicGuide.update(this.stage, { origin, range, target, face: facing,
      mode: basic ? 'swing' : follow ? 'follow' : target ? 'ready' : 'empty' });
    this.input.setBasicTargetCue(target ? (follow ? 'follow' : 'target') : 'none');
  }

  private updateViews(dt: number, now: number, exact = false) {
    const snap = this.latest;
    if (!snap) return;
    const isLocalMode = this.localId === 'local';
    const renderTime = now - (isLocalMode ? INTERP_LOCAL : REMOTE_RESERVE_SEC);
    const renderTick = !isLocalMode && !exact ? this.remotePlayback.frame(now) : undefined;
    const frames: { base: BattlePose; view: FighterView; above: number }[] = [];
    const contact: ContactBody[] = [];
    for (const p of snap.players) {
      const v = this.views.get(p.id);
      if (!v) continue;
      let base: BattlePose;
      if (exact || this.freshLives.has(p.id)) {
        base = { ...p, comboIndex: this.comboPoseIndex(p) };
      } else if (p.id === this.localId && this.pred.init) {
        const elapsedTicks = Math.min(1, Math.max(0, (now - (this.buffer.at(-1)?.recv ?? now)) * 30));
        const preview = this.override;
        const mv = this.input.moveVector();
        const free = p.action === 'idle' || p.action === 'run' || p.action === 'dash';
        const moving = this.latest?.phase === 'fight' && mv.mag > 0.08 && p.alive;
        const dash = mv.dash && (p.stamina ?? 100) > .75 && !p.sprintLocked;
        const freeAction = moving ? (dash ? 'dash' : 'run') : 'idle';
        const action: ActionTime = preview
          ? { ...preview, actT: previewActionTime((now - preview.startsAt) * 30, preview.contact) }
          : { ...p, action: free ? freeAction : p.action, actT: p.actT + elapsedTicks };
        action.actT = continueActionTime(this.localAction, action);
        this.localAction = action;
        const elevation = this.sampleAt(renderTime, p.id) ?? p;
        base = {
          ...p, ...action,
          x: this.pred.x,
          y: groundHeight(this.stage, this.pred.x, this.pred.z) + Math.max(0, elevation.y - groundHeight(this.stage, elevation.x, elevation.z)),
          z: this.pred.z,
          face: this.pred.face,
          comboIndex: preview?.comboIndex ?? this.comboPoseIndex(p),
          actionTiming: preview ? undefined : p.actionTiming,
          actionCastId: preview ? undefined : p.actionCastId,
        };
      } else {
        base = this.sampleAt(renderTime, p.id, p.id !== this.localId ? renderTick : undefined)
          ?? { ...p, comboIndex: this.comboPoseIndex(p) };
      }
      base.relayShield = hasActiveStatus(p, 'relayShield');
      frames.push({ base, view: v, above: Math.max(0, base.y - groundHeight(this.stage, base.x, base.z)) });
      if (base.alive && !p.falling && !this.fallViews.has(p.id)) {
        const ch = getChar(p.charId);
        contact.push({ pos: base, radius: ch.radius, height: ch.height });
      }
    }
    // Predictions and opponents use different interpolation clocks. Correct the
    // rendered pair as a group so client-side poses cannot walk into one another.
    if (!exact && contact.length > 1) separateFighters(this.stage, contact, 2);
    for (const { base, view, above } of frames) {
      const floor = groundHeight(this.stage, base.x, base.z);
      base.groundY = floor;
      if (base.alive) base.y = floor + above;
      view.update(base, dt, this.poseClock, view.id === this.localId && !!this.override && !exact);
      if (this.cb.perfInput && view.id === this.localId) this.perfPoseSequence = base.actionSeq;
      const fall = this.fallViews.get(view.id);
      if (fall !== undefined) view.root.position.y = floor - fall * fall * 26;
    }
    this.freshLives.clear();
  }

  private comboPoseIndex(p: PlayerSnapshot): number {
    if (p.skill === 'charge') return 4;
    if (p.skill.startsWith('combo')) return Number(p.skill.slice(5)) || 1;
    return p.comboIndex || 1;
  }

  private sampleAt(t: number, id: string, renderTick?: number): BattlePose | null {
    const buf = this.buffer;
    if (buf.length === 0) return null;
    let a: typeof buf[number], b: typeof buf[number], k: number;
    if (renderTick !== undefined) {
      const floor = Math.max(this.remotePlayback.floorTick, this.remoteCinematicFloor, this.remoteCuts.get(id) ?? -Infinity);
      const span = remoteSnapshotSpan(buf, renderTick, floor);
      if (!span) return null;
      ({ a, b, fraction: k } = span);
    } else {
      // Preserve the receipt-time sample for local prediction/elevation and the solo fixed clock.
      t = Math.max(t, this.lifeReceipts.get(id) ?? -Infinity);
      let i = -1;
      for (let j = buf.length - 1; j >= 0; j -= 1) {
        if (buf[j].recv <= t) {
          i = j;
          break;
        }
      }
      if (i < 0) i = 0;
      a = buf[i];
      b = buf[Math.min(i + 1, buf.length - 1)];
      const span = Math.max(0.0001, b.recv - a.recv);
      k = Math.max(0, Math.min(1, (t - a.recv) / span));
    }
    const pa = a.snap.players.find((p) => p.id === id);
    const pb = b.snap.players.find((p) => p.id === id);
    if (!pa) return null;
    const q = pb ?? pa;
    const face = pa.face + shortAngle(q.face - pa.face) * k;
    const use = sampleAction(pa, q, k);
    const actionSource = sameAction(use, q) ? q : pa;
    return {
      x: pa.x + (q.x - pa.x) * k,
      y: pa.y + (q.y - pa.y) * k,
      z: pa.z + (q.z - pa.z) * k,
      face,
      action: use.action,
      actT: use.actT,
      actionSeq: use.actionSeq,
      actionTiming: actionSource.actionTiming,
      actionCastId: actionSource.actionCastId,
      braced: q.braced,
      comboIndex: this.comboPoseIndex(use),
      actDur: use.actDur,
      lead: use.lead,
      hitstun: use.hitstun,
      alive: use.alive,
      invuln: use.invuln,
      skill: use.skill,
      loadout: use.loadout,
    };
  }

  private updateProjectiles(dt: number, now: number) {
    const snap = this.latest;
    if (!snap || (!snap.projs.length && !this.projViews.size)) return;
    const seen = new Set<number>();
    for (const pr of snap.projs) {
      seen.add(pr.id);
      let obj = this.projViews.get(pr.id);
      if (!obj) {
        const kind = pr.kind === 'cat' || pr.kind === 'dog' ? pr.kind : 'glow';
        obj = this.idleProjectiles.get(kind);
        if (obj) {
          this.idleProjectiles.delete(kind);
          obj.rotation.set(0, 0, 0);
          obj.userData.hasFlightPosition = false;
          delete obj.userData.flightYaw;
        } else if (kind !== 'glow') {
          // Match the exact selected character. A missing model must not flash a fallback.
          if (!assets.info(kind)) continue;
          obj = assets.instance(kind, { color: 0xffffff, tint: 0.2, animate: false });
          obj.scale.multiplyScalar(.75);
        } else {
          const g = new THREE.Group();
          const s = glowSprite(0xc98a4b, 1.1, 0.9);
          g.add(s);
          const s2 = glowSprite(0xffe0b0, 0.6, 0.9);
          g.add(s2);
          g.userData.materials = [s.material, s2.material];
          obj = g;
        }
        obj.userData.projectileKind = kind;
        this.scene.add(obj);
        this.projViews.set(pr.id, obj);
      }
      if (pr.kind === 'cat' || pr.kind === 'dog') {
        const dx = pr.x - obj.position.x, dz = pr.z - obj.position.z;
        const moved = obj.userData.hasFlightPosition && dx * dx + dz * dz > .0000001;
        if (moved) obj.userData.flightYaw = Math.atan2(dx, dz);
        if (obj.userData.flightYaw !== undefined) obj.rotation.y = turnStep(obj.rotation.y, obj.userData.flightYaw, dt, 18);
        const target = pr.returning ? -.41 : .24;
        obj.rotation.z += (target - obj.rotation.z) * (1 - Math.exp(-dt * 16));
        obj.rotation.x = pr.returning ? -.13 : .08;
        obj.userData.hasFlightPosition = true;
      } else {
        obj.rotation.y = pr.kind === 'coffee' ? now : obj.rotation.y + dt * 9;
        obj.rotation.z += dt * 4;
      }
      obj.position.set(pr.x, pr.y, pr.z);
    }
    for (const [id, obj] of this.projViews) {
      if (!seen.has(id)) {
        const kind: string = obj.userData.projectileKind;
        if (this.idleProjectiles.has(kind)) disposeModelInstance(obj);
        else {
          obj.removeFromParent();
          this.idleProjectiles.set(kind, obj);
        }
        this.projViews.delete(id);
      }
    }
  }

  private placeLobWarning(owner: string, x: number, z: number, r: number, born: number, seconds: number) {
    this.lobWarnings.get(owner)?.marker.dispose();
    const entry = {
      x, z, born, until: born + seconds, proj: null as number | null,
      marker: this.fx.groundWarning(x, z, r, owner === this.localId ? 0xffd492 : 0xff7751,
        (px, pz) => groundHeight(this.stage, px, pz), (px, pz) => !stageEdgeContact(this.stage, px, pz, 0)),
    };
    entry.marker.update(0);
    this.lobWarnings.set(owner, entry);
    return entry;
  }

  private updateLobWarnings(snap: Snapshot, now: number) {
    if (snap.phase === 'fight') {
      for (const p of snap.projs) {
        if (p.landingX === undefined || p.landingZ === undefined || !p.impactRadius) continue;
        const recv = this.buffer.at(-1)?.recv ?? now;
        const end = recv + Math.max(0, p.dur - p.t) * TICK;
        let warn = this.lobWarnings.get(p.owner);
        if (!warn || Math.hypot(warn.x - p.landingX, warn.z - p.landingZ) > .07) {
          const born = warn?.born ?? recv - p.t * TICK;
          warn = this.placeLobWarning(p.owner, p.landingX, p.landingZ, p.impactRadius, born, end - born);
        }
        warn.until = end;
        warn.proj = p.id;
      }
    }
    for (const [owner, warn] of this.lobWarnings) {
      const resolved = warn.proj !== null && !snap.projs.some(p => p.id === warn.proj);
      const cancelled = warn.proj === null && now > warn.born + .13
        && !snap.players.some(p => p.id === owner && p.action === 'skill3' && p.skill === 'office_s3');
      if (snap.phase !== 'fight' || resolved || cancelled || now >= warn.until + .055) {
        warn.marker.dispose();
        this.lobWarnings.delete(owner);
      } else {
        warn.marker.update((now - warn.born) / Math.max(.10, warn.until - warn.born));
      }
    }
  }

  private borrowZone(delayed: boolean, color: number) {
    const idle = delayed ? this.idleZones.delayed : this.idleZones.ground;
    const material = idle.pop() ?? new THREE.MeshBasicMaterial({
      map: delayed ? null : coffeeTexture(), transparent: true, depthWrite: false,
    });
    material.color.setHex(color);
    material.opacity = .34;
    return material;
  }

  private recycleZone(material: THREE.MeshBasicMaterial) {
    const idle = material.map ? this.idleZones.ground : this.idleZones.delayed;
    if (idle.length < 4) idle.push(material);
    else material.dispose();
  }

  private updateZones(dt: number) {
    const snap = this.latest;
    if (!snap || (!snap.zones.length && !this.zoneViews.size)) return;
    const seen = new Set<number>();
    for (const z of snap.zones) {
      seen.add(z.id);
      let m = this.zoneViews.get(z.id);
      if (!m) {
        const geo = new THREE.CircleGeometry(z.r, 40);
        const y = groundHeight(this.stage, z.x, z.z);
        const positions = geo.attributes.position;
        for (let i = 0; i < positions.count; i += 1) {
          positions.setZ(i, groundHeight(this.stage, z.x + positions.getX(i), z.z - positions.getY(i)) - y);
        }
        const delayed = z.mechanic === 'coffee-vacuum' || z.mechanic === 'lob-aftershock';
        const color = z.mechanic === 'lob-aftershock' ? 0xffb35d : delayed ? 0xd483ff : 0xffffff;
        const mat = this.borrowZone(delayed, color);
        m = new THREE.Mesh(geo, mat);
        m.rotation.x = -Math.PI / 2;
        m.position.set(z.x, y + 0.05, z.z);
        this.scene.add(m);
        this.zoneViews.set(z.id, m);
        this.fx.ringShock(new THREE.Vector3(z.x, y + 0.08, z.z), z.r * 0.5, 0xc98a4b, 0.5);
      }
      const life = 1 - z.t / Math.max(1, z.dur);
      m.material.opacity = z.impactIn === undefined ? .24 + life * .14 : .18 + (1 - Math.min(1, z.impactIn / .65)) * .22;
      void dt;
    }
    for (const [id, m] of this.zoneViews) {
      if (!seen.has(id)) {
        m.removeFromParent();
        m.geometry.dispose();
        this.recycleZone(m.material);
        this.zoneViews.delete(id);
      }
    }
  }

  private updateCamera(dt: number, snap: Snapshot, effects: boolean) {
    const alive = snap.players.filter((p) => p.alive);
    const list = alive.length ? alive : snap.players;
    this.camCtl.update(dt, list.map((p) => {
      const ch = getChar(p.charId);
      const local = p.id === this.localId;
      const display = this.views.get(p.id)?.root.position ?? p;
      return { id: p.id, spawnTick: p.spawnTick, x: display.x, y: display.y, z: display.z, height: ch.height, radius: ch.radius, local };
    }), this.shake, this.latest, effects);
  }

  dispose() {
    this.disposed = true;
    if (this.endTimer !== null) {
      clearTimeout(this.endTimer);
      this.endTimer = null;
    }
    this.sfx.endUltimate();
    this.strikeRead.clear();
    this.combatOverlay.dispose();
    this.statusStrip.dispose();
    this.arenaRadar.dispose();
    this.hud.destroy();
    for (const v of this.views.values()) v.dispose();
    this.views.clear();
    for (const o of this.projViews.values()) disposeModelInstance(o);
    this.projViews.clear();
    for (const o of this.idleProjectiles.values()) disposeModelInstance(o);
    this.idleProjectiles.clear();
    for (const [, m] of this.zoneViews) {
      m.geometry.dispose();
      m.material.dispose();
      m.removeFromParent();
    }
    this.zoneViews.clear();
    for (const idle of Object.values(this.idleZones)) {
      for (const material of idle) material.dispose();
      idle.length = 0;
    }
    for (const warn of this.lobWarnings.values()) warn.marker.dispose();
    this.lobWarnings.clear();
    this.basicGuide.dispose();
    this.fx.dispose();
    this.arena.dispose();
    this.lights.key.dispose();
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
