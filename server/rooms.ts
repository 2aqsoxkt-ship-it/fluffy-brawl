import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { CHARS, getChar } from '../src/shared/characters.js';
import { BOT_NAMES, MAX_PLAYERS } from '../src/shared/constants.js';
import { BotBrain } from '../src/shared/bot.js';
import type { CharId, InputFrame, MatchStartMsg, PlayerBrief, PlayerSnapshot, RoomModelPreparation, RoomPhase, RoomStateMsg, Snapshot } from '../src/shared/types.js';
import { createMatch, getPlayer, setPlayerInput, stepMatch, snapshotForArenaViewer, upgradePlayerSkill } from '../src/shared/sim.js';
import { gzipSnapshot, hasSnapshotGzip } from './snapshot-codec.js';
import type { MatchState } from '../src/shared/sim.js';
import type { ClientMsg, PlayerResult, ServerMsg } from '../src/shared/protocol.js';
import { DEFAULT_STAGE } from '../src/shared/stages.js';
import type { StageId } from '../src/shared/stages.js';
import { normalizeMatchRules } from '../src/shared/rules.js';
import type { MatchRules } from '../src/shared/rules.js';
import type { SkillLoadout } from '../src/shared/loadouts.js';
import type { SkillUpgradeSlot } from '../src/shared/upgrades.js';
import { normalizeUtilityId } from '../src/shared/utility.js';
import type { UtilityId } from '../src/shared/utility.js';

export interface Member {
  id: string;
  token: string;
  name: string;
  charId: CharId;
  loadout?: SkillLoadout;
  utilityId?: UtilityId;
  ready: boolean;
  bot: boolean;
  ws: WebSocket | null;
  connected: boolean;
  botTemp: BotBrain | null;
  lastSeen: number;
  modelPreparation?: 'report' | 'refresh';
}

let uid = 0;
const nextPlayerId = () => `p${(++uid).toString(36)}${Math.floor(Math.random() * 999).toString(36)}`;

const pickChar = (): CharId => CHARS[Math.floor(Math.random() * CHARS.length)].id;

export class Room {
  code: string;
  maxPlayers: number;
  stageId: StageId;
  hostId = '';
  phase: RoomPhase = 'select';
  members: Member[] = [];
  match: MatchState | null = null;
  seed = 0;
  private matchStartedAt = 0;
  private rules: MatchRules;
  isPublic = false;
  createdAt = Date.now();
  emptySince: number | null = null;
  resultAt = 0;
  lastSnapshot: Snapshot | null = null;
  private tickCount = 0;
  private modelGate = false;
  private modelPlan: { roster: string; ticket: string; prepared: Set<string> } | null = null;

  constructor(code: string, maxPlayers: number, stageId: StageId = DEFAULT_STAGE.id, rules?: MatchRules) {
    this.code = code;
    this.maxPlayers = maxPlayers;
    this.stageId = stageId;
    this.rules = normalizeMatchRules(rules);
  }

  get humanCount() {
    return this.members.filter((m) => !m.bot).length;
  }

  get connectedCount() {
    return this.members.filter((m) => !m.bot && m.connected).length;
  }

  addHuman(token: string, name: string, charId: CharId, ws: WebSocket): Member {
    const existing = this.members.find((m) => !m.bot && m.token === token);
    if (existing) {
      this.resetMemberInput(existing.id);
      existing.ws = ws;
      existing.connected = true;
      existing.lastSeen = Date.now();
      return existing;
    }
    const m: Member = {
      id: nextPlayerId(),
      token,
      name,
      charId,
      ready: false,
      bot: false,
      ws,
      connected: true,
      botTemp: null,
      lastSeen: Date.now(),
    };
    this.members.push(m);
    if (!this.hostId) this.hostId = m.id;
    return m;
  }

  addBot(): Member | null {
    if (this.members.length >= this.maxPlayers) return null;
    const used = new Set(this.members.map((m) => m.name.replace(/·AI$/, '')));
    const name = BOT_NAMES.find((n) => !used.has(n)) ?? `野生毛球${this.members.length}`;
    const m: Member = {
      id: `b${Math.random().toString(36).slice(2, 7)}`,
      token: 'bot',
      name: name + '·AI',
      charId: pickChar(),
      ready: true,
      bot: true,
      ws: null,
      connected: true,
      botTemp: null,
      lastSeen: Date.now(),
    };
    this.members.push(m);
    return m;
  }

  fillBots() {
    while (this.members.length < this.maxPlayers) {
      if (!this.addBot()) break;
    }
  }

  briefs(): PlayerBrief[] {
    return this.members.map((m) => ({
      id: m.id,
      name: m.name,
      charId: m.charId,
      loadout: m.loadout,
      utilityId: normalizeUtilityId(m.utilityId),
      bot: m.bot,
      ready: m.ready,
      online: m.bot ? true : m.connected,
    }));
  }

  state(): RoomStateMsg {
    return {
      code: this.code,
      stageId: this.stageId,
      rules: normalizeMatchRules(this.match?.rules ?? (this.isPublic ? undefined : this.rules)),
      maxPlayers: this.maxPlayers,
      phase: this.phase,
      hostId: this.hostId,
      players: this.briefs(),
      selfId: '',
      invite: '',
      modelPreparation: this.modelPreparation(),
    };
  }

  sendState() {
    for (const m of this.members) {
      if (!m.ws) continue;
      const st = this.state();
      st.selfId = m.id;
      st.invite = `/index.html?room=${this.code}`;
      send(m.ws, { t: 'room', room: st });
    }
  }

  aliveHumans(): Member[] {
    return this.members.filter((m) => !m.bot && m.connected);
  }

  canStart(): boolean {
    return this.phase === 'select' && this.humanCount > 0 && this.members.every((m) => m.ready || m.bot);
  }

  private modelParticipants(): Member[] {
    return this.members.filter(m => !m.bot && m.connected && m.ws?.readyState === 1);
  }

  invalidateModelPreparation() { this.modelPlan = null; }

  modelPreparation(): RoomModelPreparation | undefined {
    if (this.isPublic || this.phase !== 'select') return undefined;
    // Keep a browser room strict even if its first browser leaves. Old script-only rooms are compatible.
    this.modelGate ||= this.members.some(m => m.modelPreparation !== undefined);
    if (!this.modelGate) return undefined;
    const players = this.modelParticipants();
    const online = new Set(players.map(m => m.id));
    const roster = JSON.stringify([this.maxPlayers, this.hostId,
      this.members.map(m => [m.id, m.charId, m.bot, online.has(m.id), m.modelPreparation])]);
    if (!this.modelPlan || this.modelPlan.roster !== roster) {
      this.modelPlan = { roster, ticket: randomUUID(), prepared: new Set() };
    }
    // startMatch can still randomly fill an empty seat. Once full, the chosen roster is exact.
    const characters = [...new Set(this.members.length < this.maxPlayers ? CHARS.map(c => c.id) : this.members.map(m => m.charId))];
    return {
      ticket: this.modelPlan.ticket,
      characters,
      waiting: players.filter(m => !this.modelPlan!.prepared.has(m.id)).map(m => m.id),
      refresh: players.filter(m => m.modelPreparation !== 'report').map(m => m.id),
    };
  }

  reportOriginalModels(member: Member, ticket: unknown, characters: unknown): boolean {
    const preparation = this.modelPreparation();
    if (!preparation || ticket !== preparation.ticket || member.modelPreparation !== 'report' ||
        !this.modelParticipants().includes(member) || !Array.isArray(characters) || characters.length > CHARS.length ||
        !characters.every(id => CHARS.some(c => c.id === id))) return false;
    const ready = preparation.characters.every(c => characters.includes(c));
    const prepared = this.modelPlan!.prepared;
    if (ready === prepared.has(member.id)) return false;
    if (ready) prepared.add(member.id);
    else prepared.delete(member.id);
    return true;
  }

  setRules(rules: MatchRules): boolean {
    if (this.isPublic || this.phase !== 'select') return false;
    this.rules = normalizeMatchRules(rules);
    this.sendState();
    return true;
  }

  startMatch() {
    this.match = null;
    this.seed = Math.floor(Math.random() * 1e9);
    this.phase = 'countdown';
    this.tickCount = 0;
    this.fillBots();
    const setup = this.members.map((m) => ({ id: m.id, charId: m.charId, name: m.name, bot: m.bot, loadout: m.loadout, utilityId: normalizeUtilityId(m.utilityId) }));
    const m = createMatch(setup, this.seed, this.stageId, this.isPublic ? undefined : this.rules);
    this.match = m;
    this.matchStartedAt = Date.now();
    this.lastSnapshot = null;
    for (const mem of this.members) {
      mem.botTemp = null;
      if (mem.bot || !mem.connected) {
        mem.botTemp = new BotBrain(mem.id, mem.bot ? 0.72 : 0.7);
      }
      if (mem.ws) {
        send(mem.ws, {
          t: 'matchStart',
          start: this.matchStart()!,
        });
      }
    }
    this.phase = 'playing';
    this.sendState();
  }

  matchStart(): MatchStartMsg | null {
    const match = this.match;
    return match ? { seed: this.seed, stageId: match.stage.id, startAt: this.matchStartedAt,
      players: this.briefs(), arenaR: match.arenaR, rules: normalizeMatchRules(match.rules) } : null;
  }

  receiveInput(id: string, frame: InputFrame) {
    if (this.phase === 'playing' && this.match) setPlayerInput(this.match, id, frame);
  }

  upgradeSkill(id: string, slot: SkillUpgradeSlot): boolean {
    return this.phase === 'playing' && !!this.match && upgradePlayerSkill(this.match, id, slot);
  }

  resetMemberInput(id: string) {
    if (this.match) setPlayerInput(this.match, id, null);
  }

  snapshotFor(id: string): Snapshot | null {
    return this.match && this.lastSnapshot ? snapshotForArenaViewer(this.match,this.lastSnapshot,id) : null;
  }

  tick() {
    if (this.phase !== 'playing' || !this.match) return;
    const m = this.match;
    for (const mem of this.members) {
      if (mem.bot || !mem.connected || !mem.ws) {
        if (!mem.botTemp) mem.botTemp = new BotBrain(mem.id, mem.bot ? 0.72 : 0.7);
        setPlayerInput(m, mem.id, mem.botTemp.update(m));
      }
    }
    const snap = stepMatch(m);
    this.tickCount += 1;
    this.lastSnapshot = snap;
    // 全 30Hz 推送快照（从 15Hz 翻倍），彻底消除移动与动作的阶梯顿挫感
    const serverTime = Date.now();
    for (const mem of this.members) {
      if (mem.ws) send(mem.ws, {t:'snap',snap:snapshotForArenaViewer(m,snap,mem.id),serverTime});
    }
    if (m.phase === 'ended' && this.phase === 'playing') {
      this.phase = 'result';
      this.resultAt = Date.now();
      const results: PlayerResult[] = this.members.map((mem) => {
        const p = getPlayer(m, mem.id);
        return {
          id: mem.id,
          name: mem.name,
          charId: mem.charId,
          dmgDealt: p ? Math.round(p.dmgDealt) : 0,
          comboMax: p ? p.comboMax : 0,
          lives: p ? p.lives : 0,
          bot: mem.bot,
        };
      });
      for (const mem of this.members) {
        if (mem.ws) send(mem.ws, { t: 'matchEnd', winner: m.winner, players: results });
      }
      this.sendState();
    }
  }

  resetToSelect() {
    this.phase = 'select';
    this.match = null;
    this.lastSnapshot = null;
    this.invalidateModelPreparation();
    for (const mem of this.members) {
      mem.ready = mem.bot;
      mem.botTemp = null;
    }
    this.members = this.members.filter((m) => !m.bot);
    this.sendState();
  }

  /** 房主切换 2 人 / 3 人：只在准备阶段生效；缩容优先踢人机，真人不会被静默踢出 */
  resize(n: 2 | 3): { ok: boolean; reason?: string } {
    if (this.phase !== 'select') return { ok: false, reason: '对局进行中，无法切换人数' };
    if (this.maxPlayers === n) return { ok: true };
    if (n < this.members.length) {
      const overflow = this.members.length - n;
      const bots = this.members.filter((m) => m.bot);
      if (bots.length < overflow) {
        return { ok: false, reason: `房内已有 ${this.members.length} 人，先请真人离开再切到 ${n === 2 ? '1v1' : '三人乱斗'}` };
      }
      const drop = new Set(bots.slice(bots.length - overflow).map((m) => m.id));
      this.members = this.members.filter((m) => !drop.has(m.id));
    }
    this.maxPlayers = n;
    this.ensureHost();
    this.sendState();
    return { ok: true };
  }

  detach(member: Member) {
    this.resetMemberInput(member.id);
    member.connected = false;
    member.ws = null;
    member.lastSeen = Date.now();
    if (this.phase === 'playing' && !member.botTemp) {
      member.botTemp = new BotBrain(member.id, 0.9);
    }
  }

  /** 房主离开时把房主身份传给下一位真人（没有真人就给第一个成员） */
  ensureHost(): boolean {
    if (this.members.some((m) => m.id === this.hostId)) return false;
    const next = this.members.find((m) => !m.bot && m.connected) ?? this.members.find((m) => !m.bot) ?? this.members[0];
    this.hostId = next ? next.id : '';
    return true;
  }

  isEmpty() {
    return this.members.every((m) => m.bot || !m.connected);
  }
}

export class RoomManager {
  rooms = new Map<string, Room>();
  tokens = new Map<string, { id: string; name: string; room: string | null }>();
  sockets = new Map<WebSocket, Member>();

  newCode(): string {
    for (let i = 0; i < 500; i += 1) {
      const code = String(1000 + Math.floor(Math.random() * 9000));
      if (!this.rooms.has(code)) return code;
    }
    return String(1000 + this.rooms.size);
  }

  roomOf(member: Member): Room | null {
    for (const r of this.rooms.values()) if (r.members.includes(member)) return r;
    return null;
  }

  create(maxPlayers: number, pub = false, stageId: StageId = DEFAULT_STAGE.id, rules?: MatchRules): Room {
    const room = new Room(this.newCode(), maxPlayers, stageId, pub ? undefined : rules);
    room.isPublic = pub;
    this.rooms.set(room.code, room);
    return room;
  }

  findPublic(maxPlayers: number, stageId: StageId = DEFAULT_STAGE.id): Room | null {
    for (const r of this.rooms.values()) {
      if (r.isPublic && r.stageId === stageId && r.maxPlayers === maxPlayers && r.phase === 'select' && r.members.length < r.maxPlayers) return r;
    }
    return null;
  }

  remove(room: Room) {
    this.rooms.delete(room.code);
  }
}

export function send(ws: WebSocket, msg: ServerMsg) {
  if (ws.readyState !== 1) return;
  const json = JSON.stringify(msg);
  if (msg.t === 'snap' && hasSnapshotGzip(ws)) {
    const binary = gzipSnapshot(json);
    if (binary) {
      ws.send(binary, { binary: true, compress: false });
      return;
    }
  }
  ws.send(json, { compress: msg.t === 'snap' });
}

export const manager = new RoomManager();
export { getChar };
