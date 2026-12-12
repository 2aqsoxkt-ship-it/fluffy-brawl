import * as THREE from 'three';
import { browserStorage } from './browser-storage.js';
import './style/base.css';
import './style/screens.css';
import './style/room-invite.css';
import './style/hud.css';
import './style/controls.css';
import './style/settings.css';
import './style/practice-hub.css';

import { assets, missingOriginalModels, originalModelKeys, ORIGINAL_MODELS } from './game/assets.js';
import type { ModelKey } from './game/assets.js';
import { TextureDetail } from './game/texture-detail.js';
import { Showcase } from './game/showcase.js';
import { Battle } from './game/battle.js';
import { MatchPerfCapture } from './game/render/match-perf-capture.js';
import { Sfx } from './game/sfx.js';
import { TouchInput } from './game/input.js';
import { Screens } from './ui/screens.js';
import { SettingsPanel } from './ui/settings.js';
import { PracticeHub } from './ui/practice-hub.js';
import { isTechniqueDrill } from './shared/technique-drills.js';
import type { PracticeScenario } from './shared/technique-drills.js';
import { WalkAttackDrill } from './shared/drill-walk-attack.js';
import { ManualAimDrill } from './shared/drill-manual-aim.js';
import { CounterDrill, counterDrillBotFrame } from './shared/drill-counter.js';
import { defaultGamePreferences, isSoftwareWebGL, readGamePreferences, RenderBudget, saveGamePreferences } from './game/preferences.js';
import type { GamePreferences } from './game/preferences.js';
import { BattleRenderPacer, RenderPacer } from './game/render-pacing.js';
import { LocalSession, NetSession, localRosterCharacters } from './net/session.js';
import type { LocalLesson, PracticeBotMode } from './net/session.js';
import { codeInInvite, inviteScope, roomInviteUrl, syncRoomShareUrl } from './net/invite.js';
import type { SessionLike } from './shared/protocol.js';
import type { CharId, MatchStartMsg, PlayerBrief, RoomStateMsg, Snapshot } from './shared/types.js';
import { CHARS, getChar } from './shared/characters.js';
import { DEFAULT_MATCH_RULES, normalizeMatchRules } from './shared/rules.js';
import type { MatchRules } from './shared/rules.js';
import { normalizeSkillLoadout } from './shared/loadouts.js';
import type { SkillLoadout } from './shared/loadouts.js';
import { getStage, isStageId } from './shared/stages.js';
import type { StageId } from './shared/stages.js';
import type { UtilityId } from './shared/utility.js';
import { readCombatUtility, saveCombatUtility } from './ui/combat-utility-panel.js';

type Mode = 'quick' | 'brawl' | 'friend' | 'solo' | 'join' | 'challenge';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const MATCH_RULES_KEY = 'fb_match_rules_v1';
const LOADOUTS_KEY = 'fb_skill_loadouts_v1';
const LESSON_LOADOUT: SkillLoadout = ['base', 'base', 'base'];
function readLoadoutPreference(): Record<CharId, SkillLoadout> {
  let raw: Partial<Record<CharId, unknown>> = {};
  try { raw = JSON.parse(browserStorage.getItem(LOADOUTS_KEY) ?? '{}') ?? {}; } catch { /* 载入默认配招 */ }
  return {
    duo: normalizeSkillLoadout(raw.duo, 'duo'),
    office: normalizeSkillLoadout(raw.office, 'office'),
    girl: normalizeSkillLoadout(raw.girl, 'girl'),
  };
}
function readMatchRulePreference(): MatchRules {
  try { return normalizeMatchRules(JSON.parse(browserStorage.getItem(MATCH_RULES_KEY) ?? 'null')); } catch {
    return normalizeMatchRules(DEFAULT_MATCH_RULES);
  }
}

class App {
  private renderer: THREE.WebGLRenderer;
  private showcase = new Showcase();
  private screens: Screens;
  private settings: SettingsPanel;
  private practice: PracticeHub;
  private pendingChallenge: PracticeScenario | null = null;
  private activeChallenge: PracticeScenario | null = null;
  private preferences = readGamePreferences();
  private settingsInput: { input: TouchInput; enabled: boolean } | null = null;
  private sfx = new Sfx();
  private net: NetSession;
  private local: LocalSession | null = null;
  private battle: Battle | null = null;
  private battleStart: MatchStartMsg | null = null;
  private input: TouchInput | null = null;
  private session: SessionLike | null = null;
  private mode: Mode = 'quick';
  private maxPlayers: 2 | 3 = 2;
  private customRules = readMatchRulePreference();
  private skillLoadout = readLoadoutPreference();
  private utilityId = readCombatUtility(browserStorage);
  private charId: CharId = 'duo';
  private stageId: StageId = getStage(browserStorage.getItem('fb_stage')).id;
  private practiceBotMode: PracticeBotMode = browserStorage.getItem('fb_practice_bot') === 'stationary' ? 'stationary' : 'active';
  private joinCode = '';
  private invalidInvite = false;
  private roomRequest: { kind: 'join' | 'create'; code?: string; timer: number } | null = null;
  private room: RoomStateMsg | null = null;
  private reportedRoomModels: string | null = null;
  private last = performance.now();
  private renderBudget = new RenderBudget();
  private readonly battleDraw = new BattleRenderPacer();
  private readonly shadowDraw = new RenderPacer();
  private textureDetail = new TextureDetail();
  private softwareWebGL = false;
  private softwareParallelCompile = false;
  private lowPowerGpuHint = false;
  private renderWidth = 1;
  private renderHeight = 1;
  private lastLobbyDraw = -Infinity;
  private renderedBattle: Battle | null = null;
  private staticBattleDrawn = false;
  private booted = false;
  private modelFocus: readonly ModelKey[] = [];
  private warmingModel: ModelKey | null = null;
  private waitingForMatchModels = false;
  private waitingForSnapshot = false;
  private netId: string | null = null;
  private resultShown = false;
  private readonly perf = MatchPerfCapture.attach(location.search, $('#app'));

  constructor() {
    const canvas = $('#gl') as unknown as HTMLCanvasElement;
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    this.lowPowerGpuHint = (navigator.hardwareConcurrency > 0 && navigator.hardwareConcurrency <= 4)
      || (typeof memory === 'number' && memory > 0 && memory <= 3);
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isMobile && !this.lowPowerGpuHint && this.preferences.renderMode !== 'smooth' && window.devicePixelRatio < 2,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
    });
    this.softwareWebGL = isSoftwareWebGL(this.renderer.getContext());
    this.softwareParallelCompile = this.softwareWebGL && this.renderer.extensions.has('KHR_parallel_shader_compile');
    this.renderer.debug.checkShaderErrors = import.meta.env.DEV || new URLSearchParams(location.search).has('shaderDebug');
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.screens = new Screens($('#screens'), $('#toast'));
    $('#hud-root').dataset.healthBars = this.preferences.healthBars;
    this.settings = new SettingsPanel($('#app'), {
      get: () => this.preferences,
      update: (value) => this.updatePreferences(value),
      reset: () => this.updatePreferences(defaultGamePreferences()),
      onClose: () => this.restoreSettingsControls(),
    });
    this.practice = new PracticeHub({
      onStart: (definition) => this.prepareChallenge(definition),
      onBack: () => {
        if (this.activeChallenge) this.leaveChallenge(true);
        else this.practice.close();
      },
    });
    this.sfx.enabled = this.preferences.sound;
    this.sfx.voiceEnabled = this.preferences.voice;

    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = (import.meta.env.VITE_WS_URL as string | undefined) || `${wsProto}//${location.host}/ws`;
    this.net = new NetSession(wsUrl);
    this.bindNet();

    const q = new URLSearchParams(location.search);
    const requestedStage = q.get('stage');
    if (isStageId(requestedStage)) this.stageId = requestedStage;
    this.joinCode = codeInInvite(q) ?? '';
    this.invalidInvite = q.has('room') && !this.joinCode;
    const auto = q.get('auto');
    const charParam = q.get('char') as CharId | null;
    if (charParam && ['duo', 'office', 'girl'].includes(charParam)) this.charId = charParam;
    this.showcase.setChar(this.charId);

    window.addEventListener('resize', () => this.onResize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.onResize(), 250));
    document.addEventListener('visibilitychange', () => {
      this.last = performance.now();
      this.staticBattleDrawn = false;
      this.lastLobbyDraw = -Infinity;
      this.renderBudget.resetSamples();
      this.battleDraw.reset();
      this.shadowDraw.reset();
      this.refreshLocalPause();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.repeat || e.defaultPrevented || this.settings.opened || !this.battle || this.resultShown) return;
      if (document.querySelector('#hud-root .hud-modal:not(.hidden)')) return;
      const button = document.querySelector<HTMLElement>('#hud-root .hud-actions [data-a=settings]');
      if (button) { e.preventDefault(); this.openSettings(button, true); }
    });
    window.addEventListener('pointerdown', () => this.sfx.unlock(), { once: true });
    window.addEventListener('keydown', () => this.sfx.unlock(), { once: true });

    // 调试挂载只在 dev 或带 ?debug 时暴露，正式访问不污染 window
    if (import.meta.env.DEV || location.search.includes('debug')) {
      (window as unknown as { __fb?: unknown }).__fb = { assets, app: this, THREE };
    }
    this.onResize();
    requestAnimationFrame(this.frame);
    this.boot();
    if (!this.joinCode && auto === 'battle') {
      this.openSelect('solo');
      const preview = document.querySelector('.screen.select');
      void this.loadFocusedModels().then(() => {
        if (preview?.isConnected && this.mode === 'solo' && !this.battle) this.playLocal();
      });
    } else if (!this.joinCode && (auto === 'select' || auto === 'demo')) {
      this.openSelect('quick');
    }
  }

  private boot() {
    assets.onStatus(() => this.syncRealModelStatus());
    this.showLobby();
    if (this.joinCode) {
      this.screens.toast('房间 ' + this.joinCode + ' · 选个角色加入');
      this.openSelect('join');
    } else if (this.invalidInvite) {
      this.screens.toast('邀请链接里的房号无效，请粘贴新的邀请或输入房号');
    }
    $('#boot').classList.add('done');
    this.booted = true;
    window.setTimeout(() => { $('#boot').style.display = 'none'; }, 500);
    $('#model-load-retry').addEventListener('click', () => this.loadFocusedModels(true));
  }

  private syncRealModelStatus() {
    const state = $('#model-load-state');
    const label = $('#model-load-label');
    const retry = $('#model-load-retry');
    const battle = this.battle;
    const previouslyWaiting = this.waitingForMatchModels;
    const inLiveBattle = !!battle && !battle.hasEnded && !this.resultShown;
    this.waitingForMatchModels = inLiveBattle && !battle.prepareOriginalFighters();
    if (this.waitingForMatchModels && !previouslyWaiting) battle?.suspendInputForSettings();
    if (previouslyWaiting && !this.waitingForMatchModels && !this.waitingForSnapshot && inLiveBattle && !this.settings.opened) {
      battle.input.setEnabled(true);
    }
    const missing = !battle || this.waitingForMatchModels
      ? this.modelFocus.filter(key => !assets.models.has(key)) : [];
    const labels: Record<ModelKey, string> = { cat: '白猫', dog: '黄狗', office: '橘总', girl: '青岚' };
    let failed = false;
    const detail = missing.map(key => {
      const status = assets.status(key);
      let progress: string;
      switch (status.phase) {
      case 'idle': progress = '等待加载'; break;
      case 'connect': progress = status.retry ? '正在重试' : '连接中'; break;
      case 'download': progress = status.total
        ? Math.min(99, Math.floor(status.received / status.total * 100)) + '%' : '下载中'; break;
      case 'parse': progress = '正在载入'; break;
      case 'failed': failed = true; progress = '加载失败'; break;
      default: progress = '已载入';
      }
      return labels[key] + ' ' + progress;
    });
    state.hidden = missing.length === 0;
    retry.hidden = !failed;
    const prefix = this.waitingForMatchModels ? '联机仍在进行，载入后可操作 · ' : '原版角色 · ';
    const msg = missing.length ? prefix + detail.join(' / ') : '';
    if (label.textContent !== msg) label.textContent = msg;
    this.reportRoomModels();
  }

  private focusModels(characters: readonly CharId[]) {
    this.modelFocus = originalModelKeys(characters);
    return this.loadFocusedModels();
  }

  private loadFocusedModels(retry = false) {
    const work = assets.loadModels(this.modelFocus, { retry });
    this.syncRealModelStatus();
    return work.then(() => {
      if (this.modelFocus.some(key => !assets.models.has(key))) return;
      this.textureDetail.update(assets, this.preferences.renderMode === 'sharp');
      this.warmOtherModels();
    });
  }

  private warmOtherModels() {
    if (this.battle || this.warmingModel || this.modelFocus.some(key => !assets.models.has(key))) return;
    // Lobby previews still fill in, one at a time after the required fighters.
    const key = originalModelKeys(CHARS.map(c => c.id)).find(k => assets.status(k).phase === 'idle');
    if (!key) return;
    this.warmingModel = key;
    void assets.loadModels([key], { priority: 'low' }).then(() => {
      this.warmingModel = null;
      if (this.modelFocus.every(key => assets.models.has(key))) {
        this.textureDetail.update(assets, this.preferences.renderMode === 'sharp');
      }
      this.warmOtherModels();
    });
  }

  private selectModelCharacters(): readonly CharId[] {
    if (this.mode === 'solo') return localRosterCharacters(2, this.charId);
    if (this.mode === 'challenge' && this.pendingChallenge) {
      const d = this.pendingChallenge;
      return localRosterCharacters(2, (isTechniqueDrill(d) && d.fixedChar) || this.charId, d.opponentCharId);
    }
    return [this.charId];
  }

  private requireOriginalModels(characters: readonly CharId[] = CHARS.map(c => c.id)): boolean {
    if (missingOriginalModels(characters, assets.models).length === 0) return true;
    this.modelFocus = originalModelKeys(characters);
    const failed = this.modelFocus.some(key => assets.status(key).phase === 'failed');
    void this.loadFocusedModels(failed);
    this.screens.toast(failed ? '正在重试原版角色，载入后可开始。' : '角色模型正在加载。');
    return false;
  }

  private reportRoomModels(room = this.room) {
    const plan = room?.phase === 'select' ? room.modelPreparation : undefined;
    if (!plan || this.net.status !== 'online' || plan.ticket === this.reportedRoomModels ||
        missingOriginalModels(plan.characters, assets.models).length !== 0) return;
    const loaded = CHARS.filter(c => ORIGINAL_MODELS[c.id].every(key => assets.models.has(key))).map(c => c.id);
    this.reportedRoomModels = plan.ticket;
    this.net.reportOriginalModels(plan.ticket, loaded);
  }

  private bindNet() {
    const s = this.net;
    s.on('welcome', (w) => {
      const lostRoom = this.netId && this.netId !== w.id && this.room;
      this.netId = w.id;
      if (lostRoom && (!this.battle || this.session === s)) {
        this.clearOnlineRoom();
        this.screens.hideResult();
        this.showLobby();
        this.screens.toast('原房间已失效，请重新加入或开局');
      }
    });
    s.on('status', (st) => {
      this.screens.setStatus(st, this.net.latency);
      if (st !== 'online') this.reportedRoomModels = null;
      if (st === 'offline' && this.roomRequest) {
        this.clearRoomRequest();
        this.screens.toast('连接已断开，请重连后重试');
      }
      if (st === 'offline' && this.battle && this.session === s && !this.resultShown) {
        this.waitingForSnapshot = true;
        this.battle.input.setEnabled(false);
        this.battle.hud.ping(null);
      }
    });
    // A returning server connection must not take over an active offline round.
    s.on('room', (room) => {
      if (!this.pendingChallenge && !this.activeChallenge && !(this.battle && this.session instanceof LocalSession)) this.handleRoom(room);
    });
    s.on('matchStart', (start) => {
      if (!this.pendingChallenge && !this.activeChallenge && !(this.battle && this.session instanceof LocalSession)) this.startBattle(start, s);
    });
    s.on('snap', ({ snap }) => {
      const battle = this.battle;
      if (this.session !== s || !battle) return;
      battle.onSnapshot(snap);
      if (this.waitingForSnapshot && battle === this.battle) {
        this.waitingForSnapshot = false;
        battle.hud.ping(s.latency);
        if (!this.settings.opened && !this.waitingForMatchModels && !battle.hasEnded && !this.resultShown) {
          battle.input.setEnabled(true);
        }
      }
    });
    s.on('matchEnd', ({ winner, players }) => {
      const endedBattle = this.battle;
      if (!endedBattle || this.session !== s || this.resultShown) return;
      // 兜底：若终局 snap 延迟或丢失，1.5s 后仍未弹出结算页则直接由 matchEnd 弹出
      window.setTimeout(() => {
        if (this.battle !== endedBattle || this.session !== s || this.resultShown) return;
        this.resultShown = true;
        this.closeSettingsForTransition();
        const selfId = this.session?.id ?? this.netId ?? 'local';
        this.input?.setEnabled(false);
        this.syncRealModelStatus();
        $('#app').classList.add('match-result-open');
        this.screens.showResult(
          { winner, players, selfId, context: this.resultContext() },
          this.resultActions(),
        );
      }, 1600);
    });
    s.on('error', (e) => {
      this.clearRoomRequest();
      this.screens.toast(e.msg);
    });
    s.on('toast', (msg) => this.screens.toast(msg));
    s.on('pong', ({ ts }) => {
      this.screens.setStatus(s.status, s.latency);
      if (this.battle && this.session === s && !this.waitingForSnapshot) {
        this.battle.hud.ping(s.latency);
        this.perf?.onRtt(Date.now() - ts);
      }
    });
    s.on('left', () => this.clearOnlineRoom());
  }

  private clearOnlineRoom() {
    this.room = null;
    this.reportedRoomModels = null;
    syncRoomShareUrl(null);
    this.screens.hideRoom();
  }

  private bindLocal(s: LocalSession) {
    s.driveFromAppFrame();
    s.on('matchStart', (start) => this.startBattle(start, s));
    s.on('snap', ({ snap, sampleTime }) => {
      if (this.session !== s) return;
      this.battle?.onSnapshot(snap, sampleTime);
      if (this.activeChallenge && !this.resultShown && this.practice.update(snap)) this.finishChallenge();
    });
    s.on('error', ({ msg }) => { if (this.session === s) this.screens.toast(msg); });
    s.on('room', () => {});
    s.on('left', () => {});
  }

  private showLobby() {
    this.disposeBattle();
    this.showcase.setMode('lobby');
    this.showcase.setChar(this.charId);
    $('#scrim')?.classList.remove('battle');
    this.screens.showLobby({
      name: this.net.name,
      status: this.net.status,
      joinDraft: this.joinCode,
      onQuick: () => this.openSelect('quick'),
      onBrawl: () => this.openSelect('brawl'),
      onFriend: () => this.openSelect('friend'),
      onSolo: () => this.openSelect('solo'),
      onChallenge: () => this.practice.open(),
      onJoin: (code) => {
        this.joinCode = code;
        this.openSelect('join');
      },
      onSettings: (trigger) => this.openSettings(trigger, false),
    });
    void this.focusModels([this.charId]);
  }

  private updatePreferences(patch: Partial<GamePreferences>): boolean {
    const previous = this.preferences;
    this.preferences = { ...previous, ...patch };
    this.sfx.enabled = this.preferences.sound;
    this.sfx.voiceEnabled = this.preferences.voice;
    if (previous.haptics && !this.preferences.haptics) {
      try { navigator.vibrate?.(0); } catch { /* 部分浏览器仅允许特定手势触发震动。 */ }
    }
    if (previous.renderMode !== this.preferences.renderMode) {
      this.onResize();
      this.textureDetail.update(assets, this.preferences.renderMode === 'sharp');
    }
    if (previous.healthBars !== this.preferences.healthBars) $('#hud-root').dataset.healthBars = this.preferences.healthBars;
    return saveGamePreferences(this.preferences);
  }

  private openSettings(trigger: HTMLElement, inMatch: boolean) {
    const battle = inMatch ? this.battle : null;
    if (this.settings.opened || (inMatch && (!battle || battle.hasEnded || this.resultShown))) return;
    if (battle) {
      this.settingsInput = { input: battle.input, enabled: battle.input.enabled || this.waitingForMatchModels || this.waitingForSnapshot };
      battle.suspendInputForSettings();
    }
    this.settings.open(inMatch, trigger, Boolean(battle && this.session instanceof LocalSession));
    this.refreshLocalPause();
  }

  private refreshLocalPause() {
    this.local?.setPaused(document.hidden || Boolean(this.battle && this.session === this.local && this.settings.opened));
  }

  private restoreSettingsControls() {
    this.refreshLocalPause();
    const saved = this.settingsInput;
    this.settingsInput = null;
    if (saved && this.battle?.input === saved.input && !this.battle.hasEnded && !this.resultShown) {
      saved.input.setEnabled(saved.enabled && !this.waitingForMatchModels && !this.waitingForSnapshot);
    }
  }

  private closeSettingsForTransition() {
    this.settingsInput = null;
    this.settings.close(false);
  }

  private rememberRules(rules: MatchRules) {
    this.customRules = normalizeMatchRules(rules);
    browserStorage.setItem(MATCH_RULES_KEY, JSON.stringify(this.customRules));
  }

  private rememberLoadout(char: CharId, loadout: SkillLoadout) {
    this.skillLoadout[char] = normalizeSkillLoadout(loadout, char);
    browserStorage.setItem(LOADOUTS_KEY, JSON.stringify(this.skillLoadout));
  }

  private rememberUtility(utilityId: UtilityId) {
    this.utilityId = utilityId;
    saveCombatUtility(browserStorage, utilityId);
  }

  private openSelect(mode: Mode) {
    this.mode = mode;
    this.room = null;
    this.screens.hideRoom();
    const lesson = mode === 'challenge' && isTechniqueDrill(this.pendingChallenge) ? this.pendingChallenge : null;
    this.showcase.setChar(lesson?.fixedChar ?? this.charId);
    this.showcase.setMode('select');
    $('#scrim')?.classList.remove('battle');
    const labels: Record<Mode, [string, string]> = {
      quick: ['快速对战', '1v1'],
      brawl: ['三人乱斗', '3P'],
      friend: ['好友开房', '邀请'],
      solo: ['单机练习', 'AI'],
      join: ['好友房', this.joinCode ? `房号 ${this.joinCode}` : '加入'],
      challenge: [this.pendingChallenge?.name ?? '训练挑战',
        lesson ? '实操教学' : this.pendingChallenge ? getStage(this.pendingChallenge.stageId).name + ' · ' + this.pendingChallenge.rules.durationSec + ' 秒' : '单人'],
    };
    const [m, sub] = labels[mode];
    const confirmLabel = mode === 'friend' ? '创建房间' : mode === 'join' ? '加入房间' : mode === 'solo' ? '开始练习' : mode === 'challenge' ? (lesson ? '开始教学' : '开始挑战') : '开始战斗';
    this.screens.showSelect({
      mode: m,
      sub,
      charId: lesson?.fixedChar ?? this.charId,
      fixedChar: !!lesson?.fixedChar,
      joinCode: mode === 'join' ? this.joinCode : undefined,
      stageId: mode === 'solo' || mode === 'friend' || mode === 'quick' || mode === 'brawl' ? this.stageId : undefined,
      practiceBotMode: mode === 'solo' ? this.practiceBotMode : undefined,
      onPracticeBotMode: (value) => {
        this.practiceBotMode = value;
        browserStorage.setItem('fb_practice_bot', value);
      },
      onStage: (id) => {
        this.stageId = id;
        browserStorage.setItem('fb_stage', id);
      },
      ...(mode === 'solo' || mode === 'friend' ? { rules: this.customRules, rulesScope: mode === 'solo' ? 'solo' : 'prepare', onRules: (rules: MatchRules) => this.rememberRules(rules) } : {}),
      getLoadout: (id) => lesson ? LESSON_LOADOUT : this.skillLoadout[id],
      onLoadout: lesson ? undefined : (id, loadout) => this.rememberLoadout(id, loadout),
      utilityId: this.utilityId,
      onUtility: lesson ? undefined : (utilityId) => this.rememberUtility(utilityId),
      confirmLabel,
      onPick: (id) => {
        if (lesson?.fixedChar) return;
        this.charId = id;
        this.showcase.setChar(id);
        this.screens.selectChar(id);
        if (this.room) this.net.pickChar(id, this.skillLoadout[id]);
        else void this.focusModels(this.selectModelCharacters());
        this.sfx.ui();
      },
      onConfirm: () => this.confirmSelect(),
      onBack: () => {
        syncRoomShareUrl(null);
        if (mode === 'challenge') this.leaveChallenge(true);
        else this.showLobby();
      },
      onRotate: (dx) => this.showcase.rotate(dx),
    });
    void this.focusModels(this.selectModelCharacters());
  }

  private confirmSelect() {
    this.sfx.unlock();
    if (this.mode === 'challenge') {
      if (this.pendingChallenge) this.startChallenge(this.pendingChallenge);
      return;
    }
    if (this.mode === 'solo') {
      this.playLocal();
      return;
    }
    if (this.mode === 'join') {
      if (this.net.status !== 'online') {
        this.screens.toast('还没连上房间服，试试单机练习');
        return;
      }
      this.requestRoom('join', this.joinCode);
      return;
    }
    if (this.net.status !== 'online') {
      if (this.mode === 'friend') {
        this.screens.toast('房间服还没连上。等连接后再开房，或先到单机练习。');
        return;
      }
      this.screens.toast('联机服未连接，已切换单机对战');
      this.playLocal();
      return;
    }
    if (this.mode === 'friend') {
      this.requestRoom('create');
      return;
    }
    // Matchmaking's eventual opponents are not known in this view.
    if (!this.requireOriginalModels()) return;
    if (this.mode === 'brawl') {
      this.maxPlayers = 3;
      this.net.quickMatch(3, this.charId, this.stageId, this.skillLoadout[this.charId], this.utilityId);
      this.screens.toast('正在匹配三人乱斗…');
    } else {
      this.maxPlayers = 2;
      this.net.quickMatch(2, this.charId, this.stageId, this.skillLoadout[this.charId], this.utilityId);
      this.screens.toast('正在匹配对手…');
    }
  }

  private requestRoom(kind: 'join' | 'create', code?: string) {
    if (this.roomRequest || this.room?.phase === 'select' || (kind === 'join' && !code)) return;
    const timer = window.setTimeout(() => {
      if (this.roomRequest?.timer !== timer) return;
      this.clearRoomRequest();
      this.screens.toast('房间还没响应，请重试');
    }, 7000);
    this.roomRequest = { kind, code, timer };
    this.screens.setRoomRequestPending(kind === 'join' ? '正在加入…' : '正在开房…');
    if (kind === 'join' && code) this.net.joinRoom(code, this.charId, this.skillLoadout[this.charId], this.utilityId);
    else this.net.createRoom(2, this.charId, this.stageId, this.customRules, this.skillLoadout[this.charId], this.utilityId);
  }

  private clearRoomRequest() {
    if (!this.roomRequest) return;
    window.clearTimeout(this.roomRequest.timer);
    this.roomRequest = null;
    this.screens.setRoomRequestPending(null);
  }

  private prepareChallenge(definition: PracticeScenario) {
    if (this.activeChallenge?.id === definition.id && this.resultShown) {
      this.startChallenge(definition);
      return;
    }
    this.practice.close();
    this.pendingChallenge = definition;
    this.openSelect('challenge');
  }

  private startChallenge(definition: PracticeScenario) {
    const technique = isTechniqueDrill(definition) ? definition : null;
    const char = technique?.fixedChar ?? this.charId;
    if (!this.requireOriginalModels(localRosterCharacters(2, char, definition.opponentCharId))) return;
    this.practice.close();
    this.pendingChallenge = null;
    this.activeChallenge = definition;
    this.mode = 'challenge';
    this.maxPlayers = 2;
    this.local?.dispose();
    const gap = technique?.id === 'manual-aim' ? 3.2 : technique?.id === 'counter' ? .82 : 2;
    const lesson: LocalLesson | undefined = technique ? {
      spawn: [{ x: -gap, z: 0 }, { x: gap, z: 0 }],
      observeInput: frame => this.practice.observeInput(frame),
      resetInput: () => this.practice.resetTechniqueInput(),
      botFrame: technique.id === 'counter' ? counterDrillBotFrame : undefined,
    } : undefined;
    const local = new LocalSession(definition.botMode, definition.rules,
      lesson ? LESSON_LOADOUT : this.skillLoadout[char], definition.opponentCharId, this.utilityId, lesson);
    this.local = local;
    local.name = this.net.name;
    this.bindLocal(local);
    this.session = local;
    if (isTechniqueDrill(definition)) {
      const grader = definition.id === 'walk-attack' ? new WalkAttackDrill(local.id)
        : definition.id === 'manual-aim' ? new ManualAimDrill(local.id) : new CounterDrill(local.id);
      this.practice.beginTechnique(definition, grader);
    } else this.practice.begin(definition.id, local.id);
    local.quickMatch(2, char, definition.stageId);
    this.refreshLocalPause();
  }

  private finishChallenge() {
    if (this.resultShown || !this.activeChallenge) return;
    this.resultShown = true;
    this.closeSettingsForTransition();
    this.input?.setEnabled(false);
    this.local?.dispose();
    $('#app').classList.add('match-result-open');
  }

  private leaveChallenge(reopen: boolean) {
    this.local?.dispose();
    this.local = null;
    this.session = null;
    this.pendingChallenge = this.activeChallenge = null;
    this.practice.close();
    this.showLobby();
    if (reopen) this.practice.open();
  }

  private playLocal() {
    const n = this.mode === 'brawl' ? 3 : 2;
    if (!this.requireOriginalModels(localRosterCharacters(n, this.charId))) return;
    this.local?.dispose();
    this.local = new LocalSession(this.mode === 'solo' ? this.practiceBotMode : 'active',
      this.mode === 'solo' ? this.customRules : undefined, this.skillLoadout[this.charId], undefined, this.utilityId);
    this.local.name = this.net.name;
    this.bindLocal(this.local);
    this.session = this.local;
    this.maxPlayers = n;
    this.local.quickMatch(this.maxPlayers, this.charId, this.stageId);
    this.refreshLocalPause();
  }

  private handleRoom(room: RoomStateMsg) {
    if (this.roomRequest && room.phase === 'select'
        && (this.roomRequest.kind === 'create' || this.roomRequest.code === room.code)) this.clearRoomRequest();
    this.room = room;
    if (room.phase === 'select') {
      if (this.battle) {
        this.screens.hideResult();
        this.disposeBattle();
      }
      if (!document.querySelector('.screen.select')) this.openSelect(this.mode === 'join' ? 'join' : 'friend');
      this.room = room;
      syncRoomShareUrl(room.code);
      this.screens.showRoom(room, {
        inviteUrl: roomInviteUrl(location.href, room.code),
        inviteScope: inviteScope(location.href),
        rules: normalizeMatchRules(room.rules),
        onRules: room.hostId === room.selfId ? (rules) => {
          this.rememberRules(rules);
          this.net.setRules(rules);
        } : undefined,
        onStage: (id) => this.net.setStage(id),
        onReady: () => {
          const me = room.players.find((p) => p.id === room.selfId);
          if (!me?.ready && !this.requireOriginalModels(room.modelPreparation?.characters)) return;
          this.net.ready(!me?.ready);
          this.sfx.ui();
        },
        onStart: () => {
          if (this.net.status !== 'online') { this.screens.toast('正在重连房间，连接后再开局。'); return; }
          if (!this.requireOriginalModels(room.modelPreparation?.characters)) return;
          this.reportRoomModels(room);
          this.net.startMatch(room.modelPreparation?.ticket);
          this.sfx.ready();
        },
        onAddBot: () => this.net.addBot(),
        onSize: (n) => {
          this.net.setSize(n);
          this.sfx.ui();
        },
        onPick: (c) => {
          this.charId = c;
          this.showcase.setChar(c);
          this.screens.selectChar(c);
          this.net.pickChar(c, this.skillLoadout[c]);
          this.sfx.ui();
        },
        onLoadout: (c, loadout) => {
          this.rememberLoadout(c, loadout);
          this.net.setLoadout(this.skillLoadout[c]);
        },
        onUtility: (utilityId) => {
          this.rememberUtility(utilityId);
          this.net.setUtility(utilityId);
        },
        onLeave: () => {
          this.net.leave();
          this.clearOnlineRoom();
          this.showLobby();
          this.syncRealModelStatus();
        },
      });
      void this.focusModels(room.modelPreparation?.characters ?? [this.charId]);
    } else if (room.phase === 'playing' || room.phase === 'countdown') {
      this.screens.hideRoom();
    }
    this.syncRealModelStatus();
  }

  private startBattle(start: MatchStartMsg, session: SessionLike) {
    if (session instanceof NetSession) syncRoomShareUrl(null);
    const stage = getStage(start.stageId);
    const localId = session.id ?? start.players.find((p) => !p.bot)?.id ?? 'local';
    if (this.battle && this.session === session && this.battle.localId === localId && this.battle.stage.id === stage.id
        && this.battleStart?.seed === start.seed && this.battleStart.startAt === start.startAt) {
      this.battle.onMatchStart(start); // Resuming this round, not a new round on the same map.
      return;
    }
    this.session = session;
    this.resultShown = false;
    this.closeSettingsForTransition();
    $('#app').classList.remove('match-result-open');
    if (this.battle) this.disposeBattle();
    this.screens.hideAll();
    this.screens.hideRoom();
    this.screens.hideResult();
    this.battleStart = start;
    this.input = new TouchInput($('#controls-root'), () => this.sfx.unlock());
    const localFighter = start.players.find(p => p.id === localId);
    this.input.setChar(localFighter?.charId ?? this.charId);
    this.input.setUtility(localFighter?.utilityId);
    $('#scrim')?.classList.add('battle');
    this.battle = new Battle(
      $('#hud-root'),
      $('#fx-layer'),
      localId,
      start.players,
      session,
      this.sfx,
      {
        onEnd: (winner, snap) => this.finishMatch(winner, snap),
        onToast: (msg) => this.screens.toast(msg),
        onExit: () => this.activeChallenge ? this.leaveChallenge(true) : this.backToLobby(),
        onSettings: (trigger) => this.openSettings(trigger, true),
        trial: this.activeChallenge !== null,
        getHaptics: () => this.preferences.haptics,
        getCameraEffects: () => this.preferences.cameraEffects,
        advanceSession: session instanceof LocalSession ? (now, beforeTick) => session.advanceFrame(now, beforeTick) : undefined,
        clearLocalInput: session instanceof LocalSession ? () => session.clearInput() : undefined,
        ...(this.perf ? {
          perfInput: frame => this.perf!.onInput(frame),
          perfSnapshot: (tick, seq) => this.perf!.onSnapshot(tick, seq),
        } : {}),
      },
      this.input,
      stage,
      this.softwareWebGL || (this.lowPowerGpuHint && this.preferences.renderMode !== 'sharp'),
    );
    if (session instanceof NetSession) this.battle.hud.ping(session.latency);
    if (session instanceof LocalSession) {
      const pauseButton = document.querySelector<HTMLElement>('#hud-root .hud-actions [data-a=settings]');
      if (pauseButton) {
        pauseButton.textContent = 'Ⅱ 暂停';
        pauseButton.setAttribute('aria-label', '暂停并打开设置');
      }
    }
    const { w, h } = this.logicalSize();
    this.battle.resize(w, h);
    this.onResize();
    if (this.softwareParallelCompile || (!this.softwareWebGL && !this.lowPowerGpuHint)) {
      this.battle.prepareSceneGraphics(this.renderer, this.softwareWebGL);
    }
    void this.focusModels(start.players.flatMap(player => player.charId ? [player.charId] : []));
  }

  private finishMatch(winner: string | null, snap: Snapshot) {
    if (this.resultShown || this.activeChallenge) return;
    this.resultShown = true;
    this.closeSettingsForTransition();
    const selfId = this.session?.id ?? 'local';
    this.input?.setEnabled(false);
    this.syncRealModelStatus();
    // 结算时让画面干净：隐藏战斗 HUD 与触控按钮，只留 3D 场景做背景
    $('#app').classList.add('match-result-open');
    const players = snap.players.map((p) => ({
      id: p.id,
      name: p.name,
      charId: p.charId,
      dmgDealt: Math.round(p.dmgDealt),
      comboMax: p.comboMax,
      lives: p.lives,
      bot: p.bot,
    }));
    this.screens.showResult(
      { winner, players, selfId, context: this.resultContext() },
      this.resultActions(),
    );
  }

  private resultActions() {
    const chooseAgain = this.mode === 'solo' || this.mode === 'quick' || this.mode === 'brawl';
    return {
      onRematch: () => this.rematch(),
      onLobby: () => this.backToLobby(),
      onReconfigure: chooseAgain ? () => this.reconfigureAfterResult() : undefined,
    };
  }

  private reconfigureAfterResult() {
    const mode = this.mode;
    if (!this.resultShown || (mode !== 'solo' && mode !== 'quick' && mode !== 'brawl')) return;
    const session = this.session;
    this.session = null;
    if (session instanceof NetSession) session.leave();
    this.local?.dispose();
    this.local = null;
    this.screens.hideResult();
    this.disposeBattle();
    this.openSelect(mode);
  }

  private resultContext() {
    const stageId = this.battle?.stage.id;
    const local = this.session instanceof LocalSession;
    const modeLabel = local ? '单机对局' : this.mode === 'friend' || this.mode === 'join' ? '好友房' : this.maxPlayers === 3 ? '三人乱斗' : '快速对战';
    return { stageId, modeLabel, rematchLabel: local ? '再来一局' : this.mode === 'friend' || this.mode === 'join' ? '回房准备' : '再来一局' };
  }

  private rematch() {
    const mode = this.mode;
    const active = this.session;
    if (active instanceof LocalSession) {
      this.screens.hideResult();
      this.disposeBattle();
      active.rematch();
      return;
    }
    if (this.net.status !== 'online') {
      this.screens.toast('等连接恢复后再开一局');
      return;
    }
    if (mode === 'friend' || mode === 'join') {
      this.net.rematch();
      return;
    }
    this.screens.hideResult();
    this.disposeBattle();
    this.net.quickMatch(this.maxPlayers, this.charId, this.stageId, this.skillLoadout[this.charId], this.utilityId);
    this.screens.toast('再来一局，正在匹配…');
  }

  private backToLobby() {
    this.screens.hideResult();
    if (this.session instanceof NetSession) {
      this.session.leave();
      this.clearOnlineRoom();
    }
    if (this.local) {
      this.local.dispose();
      this.local = null;
    }
    this.showLobby();
  }

  private disposeBattle() {
    this.closeSettingsForTransition();
    this.battle?.dispose();
    this.battle = null;
    this.battleStart = null;
    this.waitingForMatchModels = false;
    this.waitingForSnapshot = false;
    this.input?.destroy();
    this.input = null;
    this.screens.hideRoom();
    $('#hud-root').innerHTML = '';
    $('#fx-layer').innerHTML = '';
    $('#app').classList.remove('match-result-open');
  }

  private logicalSize() {
    const portrait = window.innerHeight > window.innerWidth;
    document.body.classList.toggle('force-landscape', portrait);
    return portrait
      ? { w: window.innerHeight, h: window.innerWidth }
      : { w: window.innerWidth, h: window.innerHeight };
  }

  private onResize() {
    this.staticBattleDrawn = false;
    const { w, h } = this.logicalSize();
    // 逻辑视口单位：竖屏强制旋转时，CSS 的 vw/vh 仍按物理竖屏求值，
    // 因此把逻辑横屏尺寸写进变量，全站尺寸统一用 calc(N * var(--vw))。
    const root = document.documentElement.style;
    root.setProperty('--vw', `${w / 100}px`);
    root.setProperty('--vh', `${h / 100}px`);
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;
    this.renderWidth = w;
    this.renderHeight = h;
    this.renderBudget.configure({ mode: this.preferences.renderMode, mobile: isMobile, dpr: window.devicePixelRatio,
      software: this.softwareWebGL, lowPower: this.lowPowerGpuHint, width: w, height: h });
    this.applyRenderBudget();
    this.lastLobbyDraw = -Infinity;
    this.battleDraw.reset();
    this.shadowDraw.reset();
    this.showcase.resize(w, h);
    this.battle?.resize(w, h);
  }

  private applyRenderBudget() {
    const { pixelRatio, shadows, effects } = this.renderBudget.quality;
    document.getElementById('app')?.classList.toggle('light-controls',
      this.softwareWebGL || this.lowPowerGpuHint || this.preferences.renderMode === 'smooth' || effects <= .36);
    const gl = this.renderer.domElement;
    const w = this.renderWidth, h = this.renderHeight;
    if (this.renderer.getPixelRatio() !== pixelRatio || gl.width !== Math.floor(w * pixelRatio) || gl.height !== Math.floor(h * pixelRatio)) {
      this.renderer.setDrawingBufferSize(w, h, pixelRatio);
    }
    if (this.renderer.shadowMap.enabled !== shadows) {
      this.renderer.shadowMap.enabled = shadows;
      this.shadowDraw.reset();
    }
    this.battle?.setParticleDensity(effects);
  }

  private readonly frame = (now: number) => {
    requestAnimationFrame(this.frame);
    const frameMs = Math.max(0, now - this.last);
    const dt = Math.min(0.05, frameMs / 1000);
    this.last = now;
    if (document.hidden || !this.booted) return;
    this.perf?.onFrame(now, this.battle?.inFight === true && !this.resultShown && !this.settings.opened);
    if (this.battle !== this.renderedBattle) {
      this.renderedBattle = this.battle;
      this.staticBattleDrawn = false;
      this.renderBudget.resetSamples();
      this.lastLobbyDraw = -Infinity;
      this.battleDraw.reset();
      this.shadowDraw.reset();
      this.applyRenderBudget(); // Each new Fx starts at full density until the current budget is attached.
    }
    if (this.battle) {
      const battle = this.battle;
      if (this.resultShown || (this.local && this.session === this.local && this.settings.opened)) {
        if (!this.staticBattleDrawn) {
          this.draw(battle.scene, battle.camera, now);
          this.staticBattleDrawn = true;
        }
        return;
      }
      if (this.staticBattleDrawn) {
        this.staticBattleDrawn = false;
        this.battleDraw.reset();
        this.renderBudget.resetSamples();
      }
      if (!battle.hasEnded && this.renderBudget.observe(frameMs)) this.applyRenderBudget();
      // Input and the local fixed-time simulation still run between displayed frames.
      const present = this.battleDraw.take(now);
      battle.update(dt, now / 1000, present);
      if (present && this.battle === battle && battle.canDrawScene) {
        const neutralBudget = this.softwareWebGL ? this.softwareParallelCompile && frameMs <= 100 :
          !this.lowPowerGpuHint && frameMs <= 24;
        const sample = neutralBudget ? battle.takeCountdownSample() : undefined;
        if (sample) battle.scene.add(sample);
        try {
          this.draw(battle.scene, battle.camera, now);
        } finally {
          sample?.removeFromParent();
        }
        this.perf?.onSubmit(now, battle.perfPoseSequence);
        battle.warmCountdownGraphics(this.renderer, neutralBudget);
      }
    } else {
      const lobbyMs = now - this.lastLobbyDraw;
      if (lobbyMs < (1000 / 30) - 1) return;
      this.lastLobbyDraw = now;
      this.showcase.refreshAssets();
      this.showcase.update(Math.min(0.075, lobbyMs / 1000), now / 1000);
      this.draw(this.showcase.scene, this.showcase.camera, now);
    }
  };

  private draw(scene: THREE.Scene, camera: THREE.Camera, now: number) {
    if (this.renderer.shadowMap.enabled && this.shadowDraw.take(now, 30)) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(scene, camera);
  }
}

function fail(msg: string) {
  const el = document.getElementById('unsupported');
  if (!el) return;
  el.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;color:#cfe2ff;font-size:14px;z-index:99;background:#070b18';
  el.textContent = msg;
}

try {
  new App();
  window.addEventListener('error', (e) => {
    console.error(e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
  });
  void getChar;
} catch (e) {
  console.error(e);
  const reason = e instanceof Error ? e.message : String(e);
  fail(reason.includes('WebGL')
    ? '这台设备无法启动 3D 画面，请用支持 WebGL2 的较新浏览器打开。'
    : '启动失败，请刷新重试。');
}
