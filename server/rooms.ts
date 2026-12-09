import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { CHARS, getChar } from '../src/shared/characters.js';
import { BOT_NAMES, MAX_PLAYERS } from '../src/shared/constants.js';
import { BotBrain } from '../src/shared/bot.js';
import type { CharId, InputFrame, PlayerBrief, PlayerSnapshot, RoomPhase, RoomStateMsg, Snapshot } from '../src/shared/types.js';
import { createMatch, getPlayer, setPlayerInput, stepMatch } from '../src/shared/sim.js';
import type { MatchState } from '../src/shared/sim.js';
import type { ClientMsg, PlayerResult, ServerMsg } from '../src/shared/protocol.js';

export interface Member {
  id: string;
  token: string;
  name: string;
  charId: CharId;
  ready: boolean;
  bot: boolean;
  ws: WebSocket | null;
  connected: boolean;
  latest: InputFrame | null;
  botTemp: BotBrain | null;
  lastSeen: number;
}

let uid = 0;
const nextPlayerId = () => `p${(++uid).toString(36)}${Math.floor(Math.random() * 999).toString(36)}`;

const pickChar = (): CharId => CHARS[Math.floor(Math.random() * CHARS.length)].id;

export class Room {
  code: string;
  maxPlayers: number;
  hostId = '';
  phase: RoomPhase = 'select';
  members: Member[] = [];
  match: MatchState | null = null;
  seed = 0;
  isPublic = false;
  createdAt = Date.now();
  emptySince: number | null = null;
  resultAt = 0;
  lastSnapshot: Snapshot | null = null;
  private tickCount = 0;

  constructor(code: string, maxPlayers: number) {
    this.code = code;
    this.maxPlayers = maxPlayers;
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
      latest: null,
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
      latest: null,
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
      bot: m.bot,
      ready: m.ready,
      online: m.bot ? true : m.connected,
    }));
  }

  state(): RoomStateMsg {
    return {
      code: this.code,
      maxPlayers: this.maxPlayers,
      phase: this.phase,
      hostId: this.hostId,
      players: this.briefs(),
      selfId: '',
      invite: '',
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

  startMatch() {
    this.match = null;
    this.seed = Math.floor(Math.random() * 1e9);
    this.phase = 'countdown';
    this.tickCount = 0;
    this.fillBots();
    const setup = this.members.map((m) => ({ id: m.id, charId: m.charId, name: m.name, bot: m.bot }));
    const m = createMatch(setup, this.seed);
    this.match = m;
    this.lastSnapshot = null;
    for (const mem of this.members) {
      mem.latest = null;
      mem.botTemp = null;
      if (mem.bot || !mem.connected) {
        mem.botTemp = new BotBrain(mem.id, mem.bot ? 0.72 : 0.7);
      }
      if (mem.ws) {
        send(mem.ws, {
          t: 'matchStart',
          start: { seed: this.seed, startAt: Date.now(), players: this.briefs(), arenaR: m.arenaR },
        });
      }
    }
    this.phase = 'playing';
    this.sendState();
  }

  tick() {
    if (this.phase !== 'playing' || !this.match) return;
    const m = this.match;
    for (const mem of this.members) {
      const human = !mem.bot && mem.connected && mem.ws;
      if (human) {
        setPlayerInput(m, mem.id, mem.latest);
        if (mem.latest) {
          mem.latest = {
            ...mem.latest,
            attack: false,
            s1: false,
            s2: false,
            s3: false,
            dodge: false,
            ult: false,
            swap: false,
            charge: false,
            aimX: null,
            aimZ: null,
          };
        }
      } else {
        if (!mem.botTemp) mem.botTemp = new BotBrain(mem.id, mem.bot ? 0.72 : 0.7);
        setPlayerInput(m, mem.id, mem.botTemp.update(m));
      }
    }
    const snap = stepMatch(m);
    this.tickCount += 1;
    this.lastSnapshot = snap;
    // 全 30Hz 推送快照（从 15Hz 翻倍），彻底消除移动与动作的阶梯顿挫感
    const payload = { t: 'snap' as const, snap, serverTime: Date.now() };
    for (const mem of this.members) {
      if (mem.ws) send(mem.ws, payload);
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
    for (const mem of this.members) {
      mem.ready = mem.bot;
      mem.latest = null;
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

  create(maxPlayers: number, pub = false): Room {
    const room = new Room(this.newCode(), maxPlayers);
    room.isPublic = pub;
    this.rooms.set(room.code, room);
    return room;
  }

  findPublic(maxPlayers: number): Room | null {
    for (const r of this.rooms.values()) {
      if (r.isPublic && r.maxPlayers === maxPlayers && r.phase === 'select' && r.members.length < r.maxPlayers) return r;
    }
    return null;
  }

  remove(room: Room) {
    this.rooms.delete(room.code);
  }
}

export function send(ws: WebSocket, msg: ServerMsg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

export const manager = new RoomManager();
export { getChar };
