import type { CharId, InputFrame, MatchStartMsg, PlayerBrief, RoomStateMsg, Snapshot } from '../shared/types.js';
import type { NetEvents, ServerMsg, SessionLike } from '../shared/protocol.js';
import { SNAPSHOT_GZIP_V1 } from '../shared/protocol.js';
import { decodeSnapshot } from './snapshot-codec.js';
import { browserStorage } from '../browser-storage.js';
import { BotBrain } from '../shared/bot.js';
import { createMatch, setPlayerInput, stepMatch, snapshotForArenaViewer, upgradePlayerSkill } from '../shared/sim.js';
import type { MatchState } from '../shared/sim.js';
import { getChar } from '../shared/characters.js';
import { DEFAULT_STAGE, groundHeight } from '../shared/stages.js';
import type { StageId } from '../shared/stages.js';
import { normalizeMatchRules } from '../shared/rules.js';
import type { MatchRules } from '../shared/rules.js';
import { normalizeSkillLoadout } from '../shared/loadouts.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import type { SkillUpgradeSlot } from '../shared/upgrades.js';
import { normalizeUtilityId } from '../shared/utility.js';
import type { UtilityId } from '../shared/utility.js';

type Handler<K extends keyof NetEvents> = (payload: NetEvents[K]) => void;

class Emitter {
  private map = new Map<string, Set<(p: unknown) => void>>();
  on<K extends keyof NetEvents>(k: K, fn: Handler<K>) {
    let set = this.map.get(k);
    if (!set) {
      set = new Set();
      this.map.set(k, set);
    }
    set.add(fn as (p: unknown) => void);
  }
  emit<K extends keyof NetEvents>(k: K, payload: NetEvents[K]) {
    this.map.get(k)?.forEach((fn) => fn(payload));
  }
}

const TOKEN_KEY = 'fb_token';
const NAME_KEY = 'fb_name';

function pickName(): string {
  const saved = browserStorage.getItem(NAME_KEY);
  if (saved) return saved;
  const names = ['摸鱼选手', '码头常客', '毛球收集者', '夜宵战士', '拆家小队长'];
  const n = names[Math.floor(Math.random() * names.length)] + Math.floor(Math.random() * 90 + 10);
  browserStorage.setItem(NAME_KEY, n);
  return n;
}

export class NetSession extends Emitter implements SessionLike {
  id: string | null = null;
  name = pickName();
  token: string | null = browserStorage.getItem(TOKEN_KEY);
  latency = 0;
  status: 'connecting' | 'online' | 'offline' = 'connecting';
  private ws: WebSocket | null = null;
  private retry = 0;
  private disposed = false;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private leaving = false;
  private lastReceived = 0;
  private forcePlainSnapshots = false;

  constructor(private url: string) {
    super();
    window.addEventListener?.('online', this.resume);
    globalThis.document?.addEventListener('visibilitychange', this.resume);
    this.connect();
  }

  private readonly resume = () => {
    if (this.disposed || globalThis.document?.hidden) return;
    if (!this.ws) {
      if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.connect();
    } else if (this.ws.readyState === 1) {
      // Background throttling can leave a healthy socket overdue. Probe it first.
      this.lastReceived = Math.max(this.lastReceived, Date.now() - 5000);
      this.raw({ t: 'ping', ts: Date.now() });
    }
  };

  private disconnected(ws: WebSocket) {
    if (this.ws !== ws || this.disposed) return;
    this.ws = null;
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.latency = 0;
    this.setStatus('offline');
    this.scheduleReconnect();
  }

  private connect() {
    if (this.disposed) return;
    this.setStatus('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.lastReceived = Date.now();
    this.pingTimer = window.setInterval(() => {
      if (this.ws !== ws || globalThis.document?.hidden) return;
      const now = Date.now();
      // Allow cold starts. An established connection should receive pongs or snapshots.
      if (now - this.lastReceived >= (ws.readyState === 0 ? 45000 : 10000)) {
        this.disconnected(ws); // A dead transport may never finish the close handshake.
        ws.close(4100, 'Connection timeout');
      } else if (this.status === 'online') this.raw({ t: 'ping', ts: now });
    }, 2500);
    let offeredGzip = false;
    let acceptedGzip = false;
    if (!this.forcePlainSnapshots) {
      try {
        ws.binaryType = 'arraybuffer';
        offeredGzip = ws.binaryType === 'arraybuffer' && typeof ArrayBuffer !== 'undefined';
      } catch { /* Older browsers keep receiving JSON text. */ }
    }
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastReceived = Date.now();
      this.raw({ t: 'hello', token: this.token, name: this.name, prepareOriginalModels: true,
        snapshotCodec: offeredGzip ? SNAPSHOT_GZIP_V1 : undefined });
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      if (typeof ev.data !== 'string') {
        if (!acceptedGzip) return;
        let snapshot;
        try {
          if (!(ev.data instanceof ArrayBuffer)) throw new Error('Unsupported binary snapshot event');
          // Synchronous bounded decode: a following text message cannot overtake this tick.
          snapshot = decodeSnapshot(ev.data);
        } catch {
          acceptedGzip = false;
          this.forcePlainSnapshots = true;
          ws.close(4101, 'Snapshot format');
          return;
        }
        this.lastReceived = Date.now();
        this.handle(snapshot);
        return;
      }
      let msg: ServerMsg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      this.lastReceived = Date.now();
      if (msg.t === 'welcome') acceptedGzip = offeredGzip && msg.snapshotCodec === SNAPSHOT_GZIP_V1;
      this.handle(msg);
    };
    ws.onclose = () => this.disconnected(ws);
    ws.onerror = () => {
      ws.close();
    };
  }

  private scheduleReconnect() {
    if (this.disposed) return;
    if (this.reconnectTimer) return;
    const delay = Math.min(6000, 700 * Math.pow(1.6, this.retry));
    this.retry += 1;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private setStatus(s: 'connecting' | 'online' | 'offline') {
    this.status = s;
    this.emit('status', s);
  }

  private raw(msg: unknown) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  private handle(msg: ServerMsg) {
    // A restored room is replayed immediately after welcome, before leave is acknowledged.
    if (this.leaving && (msg.t === 'room' || msg.t === 'matchStart' || msg.t === 'snap' || msg.t === 'matchEnd')) return;
    switch (msg.t) {
      case 'welcome':
        this.id = msg.id;
        this.token = msg.token;
        browserStorage.setItem(TOKEN_KEY, msg.token);
        this.name = msg.name;
        this.retry = 0;
        if (this.leaving) this.raw({ t: 'leave' });
        this.raw({ t: 'ping', ts: Date.now() });
        this.setStatus('online');
        this.emit('welcome', { id: msg.id, token: msg.token, name: msg.name });
        break;
      case 'room':
        this.emit('room', msg.room as RoomStateMsg);
        break;
      case 'left':
        this.leaving = false;
        this.emit('left', undefined);
        break;
      case 'matchStart':
        this.emit('matchStart', msg.start);
        break;
      case 'snap':
        this.emit('snap', { snap: msg.snap, serverTime: msg.serverTime });
        break;
      case 'matchEnd':
        this.emit('matchEnd', { winner: msg.winner, players: msg.players });
        break;
      case 'pong': {
        const rtt = Date.now() - msg.ts;
        this.latency = this.latency ? this.latency * 0.7 + rtt * 0.3 : rtt;
        this.emit('pong', { ts: msg.ts, serverTime: msg.serverTime });
        break;
      }
      case 'toast':
        this.emit('toast', msg.msg);
        break;
      case 'error':
        this.emit('error', { code: msg.code, msg: msg.msg });
        break;
      default:
        break;
    }
  }

  sendInput(frame: InputFrame) {
    // The server resets held input on resume. Never replay an old gesture.
    if (this.status === 'online' && !this.leaving) this.raw({ t: 'input', frame });
  }

  quickMatch(n: 2 | 3, charId: CharId, stageId?: StageId, loadout?: SkillLoadout, utilityId?: UtilityId) {
    this.raw({ t: 'quick', maxPlayers: n, charId, stageId, loadout, utilityId });
  }
  createRoom(n: 2 | 3, charId: CharId, stageId?: StageId, rules?: MatchRules, loadout?: SkillLoadout, utilityId?: UtilityId) {
    this.raw({ t: 'create', maxPlayers: n, charId, stageId, rules, loadout, utilityId });
  }
  joinRoom(code: string, charId: CharId, loadout?: SkillLoadout, utilityId?: UtilityId) {
    this.raw({ t: 'join', code, charId, loadout, utilityId });
  }
  pickChar(charId: CharId, loadout?: SkillLoadout) {
    this.raw({ t: 'pick', charId, loadout });
  }
  setLoadout(loadout: SkillLoadout) {
    this.raw({ t: 'setLoadout', loadout });
  }
  setUtility(utilityId: UtilityId) {
    this.raw({ t: 'setUtility', utilityId });
  }
  upgradeSkill(slot: SkillUpgradeSlot) {
    this.raw({ t: 'upgradeSkill', slot });
  }
  setSize(n: 2 | 3) {
    this.raw({ t: 'setSize', maxPlayers: n });
  }
  setStage(stageId: StageId) {
    this.raw({ t: 'setStage', stageId });
  }
  setRules(rules: MatchRules) {
    this.raw({ t: 'setRules', rules });
  }
  ready(ready: boolean) {
    this.raw({ t: 'ready', ready });
  }
  reportOriginalModels(ticket: string, characters: CharId[]) {
    this.raw({ t: 'roomModels', ticket, characters });
  }
  addBot() {
    this.raw({ t: 'addBot' });
  }
  startMatch(modelTicket?: string) {
    this.raw({ t: 'start', modelTicket });
  }
  rematch() {
    this.raw({ t: 'rematch' });
  }
  leave() {
    this.leaving = true;
    if (this.status === 'online') this.raw({ t: 'leave' });
  }
  dispose() {
    this.disposed = true;
    window.removeEventListener?.('online', this.resume);
    globalThis.document?.removeEventListener('visibilitychange', this.resume);
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }
}

/** 单机练习：浏览器内跑同一套 30Hz 权威模拟 + AI */
export type PracticeBotMode = 'active' | 'stationary';

export function localRosterCharacters(n: 2 | 3, charId: CharId, trialOpponent?: CharId): CharId[] {
  const choices: readonly CharId[] = ['duo', 'office', 'girl'];
  const roster = [charId];
  while (roster.length < n) {
    roster.push((n === 2 ? trialOpponent : undefined) ?? choices.find(c => !roster.includes(c)) ?? 'girl');
  }
  return roster;
}

/** Explicit offline lesson setup; never used by the normal lobby or network session. */
export interface LocalLesson {
  readonly spawn: readonly [{ x: number; z: number }, { x: number; z: number }];
  readonly observeInput: (frame: InputFrame) => void;
  readonly resetInput: () => void;
  readonly botFrame?: (match: MatchState, botId: string, seq: number) => InputFrame;
}

export class LocalSession extends Emitter implements SessionLike {
  private stageId: StageId = DEFAULT_STAGE.id;
  private playerCount: 2 | 3 = 2;
  id = 'local';
  name = pickName();
  latency = 0;
  status: 'online' = 'online';
  private match: MatchState | null = null;
  private timer: number | null = null;
  private last = 0;
  private acc = 0;
  private brains = new Map<string, BotBrain>();
  private appClock = false;
  charId: CharId = 'girl';

  private rules: MatchRules;
  private paused = false;
  private loadout?: SkillLoadout;
  private pendingLoadout?: SkillLoadout;
  private utilityId: UtilityId;

  constructor(
    private readonly practiceBotMode: PracticeBotMode = 'active',
    rules?: MatchRules, loadout?: SkillLoadout, private readonly trialOpponent?: CharId, utilityId?: UtilityId,
    private readonly lesson?: LocalLesson,
  ) {
    super();
    this.rules = normalizeMatchRules(rules);
    this.pendingLoadout = loadout;
    this.utilityId = normalizeUtilityId(utilityId);
  }

  sendInput(frame: InputFrame) {
    if (!this.match || this.paused) return;
    if (this.match.phase === 'fight') this.lesson?.observeInput(frame);
    setPlayerInput(this.match, this.id, frame);
  }

  clearInput() {
    this.lesson?.resetInput();
    if (this.match) setPlayerInput(this.match, this.id, null);
  }

  quickMatch(n: 2 | 3, charId: CharId, stageId?: StageId, loadout?: SkillLoadout, utilityId?: UtilityId) {
    this.startLocal(n, charId, stageId, loadout, utilityId);
  }
  createRoom(n: 2 | 3, charId: CharId, stageId?: StageId, rules?: MatchRules, loadout?: SkillLoadout, utilityId?: UtilityId) {
    if (rules !== undefined && !this.match) this.setRules(rules);
    this.startLocal(n, charId, stageId, loadout, utilityId);
  }
  joinRoom(_code: string, charId: CharId, loadout?: SkillLoadout, utilityId?: UtilityId) {
    this.startLocal(2, charId, undefined, loadout, utilityId);
  }
  pickChar(c: CharId, loadout?: SkillLoadout) {
    if (this.match) return;
    this.loadout = normalizeSkillLoadout(loadout ?? this.pendingLoadout ?? (c === this.charId ? this.loadout : undefined), c);
    this.pendingLoadout = undefined;
    this.charId = c;
  }
  setLoadout(loadout: SkillLoadout) {
    if (!this.match) this.pendingLoadout = loadout;
  }
  setUtility(utilityId: UtilityId) {
    if (!this.match) this.utilityId = normalizeUtilityId(utilityId);
  }
  upgradeSkill(slot: SkillUpgradeSlot) {
    if (this.match?.phase !== 'fight') {
      this.emit('error', { code: 'UPGRADE_LOCKED', msg: '只能在战斗中升级招式' });
    } else if (!upgradePlayerSkill(this.match, this.id, slot)) {
      this.emit('error', { code: 'UPGRADE_UNAVAILABLE', msg: '没有可用升级芯片，或招式已升满' });
    }
  }
  driveFromAppFrame() {
    if (this.match) throw new Error('Bind the app frame clock before starting a local match.');
    this.appClock = true;
  }

  setPaused(paused: boolean) {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) this.clearInput();
    this.acc = 0;
    this.last = performance.now();
  }

  setSize() {}
  setStage(stageId: StageId) { this.stageId = stageId; }
  setRules(rules: MatchRules) {
    if (!this.match) this.rules = normalizeMatchRules(rules);
  }
  ready() {}
  addBot() {}
  startMatch() {}
  rematch() {
    this.startLocal(this.playerCount, this.charId, this.stageId);
  }
  leave() {
    this.stop();
    this.emit('left', undefined);
  }

  private stop() {
    if (this.timer) cancelAnimationFrame(this.timer);
    this.timer = null;
    this.match = null;
  }

  startLocal(n: 2 | 3, charId: CharId, stageId: StageId = this.stageId, loadout?: SkillLoadout, utilityId?: UtilityId) {
    this.stop();
    this.playerCount = n;
    this.pickChar(charId, loadout);
    if (utilityId !== undefined) this.setUtility(utilityId);
    this.stageId = stageId;
    const characters = localRosterCharacters(n, charId, this.trialOpponent);
    const roster: PlayerBrief[] = [
      { id: 'local', name: this.name, charId, loadout: this.loadout, utilityId: this.utilityId, bot: false, ready: true, online: true },
    ];
    for (let i = 1; i < characters.length; i += 1) {
      const other = characters[i];
      const label = this.lesson ? '陪练' : this.practiceBotMode === 'stationary' ? '站桩' : 'AI';
      roster.push({ id: `bot${i}`, name: `${getChar(other).name}·${label}`, charId: other, utilityId: normalizeUtilityId(), bot: true, ready: true, online: true });
    }
    this.match = createMatch(
      roster.map((p) => ({ id: p.id, charId: p.charId!, name: p.name, bot: !!p.bot, loadout: p.loadout, utilityId: p.utilityId })),
      Math.floor(Math.random() * 1e9),
      stageId,
      this.rules,
      !this.trialOpponent,
    );
    if (this.lesson && n === 2) {
      const match = this.match;
      match.observePerfectSource = Boolean(this.lesson.botFrame);
      match.upgradePickups = [];
      match.boosts = [];
      match.players.forEach((player, i) => {
        const { x, z } = this.lesson!.spawn[i];
        const other = this.lesson!.spawn[1 - i];
        player.pos = { x, y: groundHeight(match.stage, x, z), z };
        player.face = Math.atan2(other.x - x, other.z - z);
        player.invuln = 0;
      });
    }
    this.brains.clear();
    // 站桩人机不提交操作，受击、击退和重生仍走原有模拟。
    if (this.practiceBotMode === 'active') {
      for (const p of roster) if (p.bot) this.brains.set(p.id, new BotBrain(p.id, 0.62));
    }
    const start: MatchStartMsg = {
      seed: this.match.seed,
      stageId,
      startAt: Date.now(),
      players: roster,
      arenaR: this.match.arenaR,
      rules: normalizeMatchRules(this.rules),
    };
    this.emit('matchStart', start);
    this.emit('room', {
      code: 'SOLO',
      rules: normalizeMatchRules(this.rules),
      stageId,
      maxPlayers: n,
      phase: 'playing',
      hostId: 'local',
      players: roster,
      selfId: 'local',
      invite: '',
    });
    this.last = performance.now();
    this.acc = 0;
    if (!this.appClock) this.timer = requestAnimationFrame(this.standaloneFrame);
  }

  private readonly standaloneFrame = () => {
    this.timer = null;
    const current = this.match;
    this.advanceFrame(performance.now());
    if (current && this.match === current) this.timer = requestAnimationFrame(this.standaloneFrame);
  };

  /** In the app: ready input, fixed simulation ticks, then one presentation, in that order. */
  advanceFrame(now: number, beforeTick?: (nowMs: number) => void) {
    const current = this.match;
    if (!current || this.paused || now <= this.last) return;
    const tickMs = 1000 / 30;
    this.acc += Math.min(now - this.last, tickMs * 3);
    this.last = now;
    if (this.acc < tickMs) return;
    beforeTick?.(now);
    if (this.match !== current) return;
    for (let i = 0; i < 3 && !this.paused && this.acc >= tickMs; i += 1) {
      this.acc -= tickMs;
      for (const [id, brain] of this.brains) setPlayerInput(current, id, brain.update(current));
      if (this.lesson?.botFrame) setPlayerInput(current, 'bot1', this.lesson.botFrame(current, 'bot1', current.tick + 1));
      const snap: Snapshot = stepMatch(current);
      // Several catch-up ticks share a frame, not a timestamp.
      this.emit('snap', { snap: snapshotForArenaViewer(current, snap, 'local'), serverTime: Date.now(), sampleTime: (now - this.acc) / 1000 });
      if (this.match !== current) return; // A practice objective may end or restart the session in its listener.
      if (snap.phase === 'ended') {
        this.stop();
        return;
      }
    }
  }

  dispose() {
    this.stop();
  }
}
