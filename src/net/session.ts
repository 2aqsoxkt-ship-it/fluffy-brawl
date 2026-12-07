import type { CharId, InputFrame, MatchStartMsg, PlayerBrief, RoomStateMsg, Snapshot } from '../shared/types.js';
import type { NetEvents, ServerMsg, SessionLike } from '../shared/protocol.js';
import { BotBrain } from '../shared/bot.js';
import { createMatch, setPlayerInput, stepMatch } from '../shared/sim.js';
import type { MatchState } from '../shared/sim.js';
import { getChar } from '../shared/characters.js';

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
  const saved = localStorage.getItem(NAME_KEY);
  if (saved) return saved;
  const names = ['摸鱼选手', '天台常客', '毛球收集者', '夜宵战士', '拆家小队长'];
  const n = names[Math.floor(Math.random() * names.length)] + Math.floor(Math.random() * 90 + 10);
  localStorage.setItem(NAME_KEY, n);
  return n;
}

export class NetSession extends Emitter implements SessionLike {
  id: string | null = null;
  name = pickName();
  token: string | null = localStorage.getItem(TOKEN_KEY);
  latency = 0;
  status: 'connecting' | 'online' | 'offline' = 'connecting';
  private ws: WebSocket | null = null;
  private retry = 0;
  private disposed = false;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private queue: InputFrame | null = null;

  constructor(private url: string) {
    super();
    this.connect();
  }

  private connect() {
    if (this.disposed) return;
    this.setStatus('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setStatus('online');
      this.raw({ t: 'hello', token: this.token, name: this.name });
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = window.setInterval(() => this.raw({ t: 'ping', ts: Date.now() }), 2500);
      this.raw({ t: 'ping', ts: Date.now() });
    };
    ws.onmessage = (ev) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      this.handle(msg);
    };
    ws.onclose = () => {
      if (this.disposed) return;
      this.setStatus('offline');
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.scheduleReconnect();
    };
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
    switch (msg.t) {
      case 'welcome':
        this.id = msg.id;
        this.token = msg.token;
        localStorage.setItem(TOKEN_KEY, msg.token);
        this.name = msg.name;
        this.emit('welcome', { id: msg.id, token: msg.token, name: msg.name });
        if (this.queue) {
          this.sendInput(this.queue);
          this.queue = null;
        }
        break;
      case 'room':
        this.emit('room', msg.room as RoomStateMsg);
        break;
      case 'left':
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
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(JSON.stringify({ t: 'input', frame }));
    } else {
      this.queue = frame;
    }
  }

  quickMatch(n: 2 | 3, charId: CharId) {
    this.raw({ t: 'quick', maxPlayers: n, charId });
  }
  createRoom(n: 2 | 3, charId: CharId) {
    this.raw({ t: 'create', maxPlayers: n, charId });
  }
  joinRoom(code: string, charId: CharId) {
    this.raw({ t: 'join', code, charId });
  }
  pickChar(charId: CharId) {
    this.raw({ t: 'pick', charId });
  }
  setSize(n: 2 | 3) {
    this.raw({ t: 'setSize', maxPlayers: n });
  }
  ready(ready: boolean) {
    this.raw({ t: 'ready', ready });
  }
  addBot() {
    this.raw({ t: 'addBot' });
  }
  startMatch() {
    this.raw({ t: 'start' });
  }
  rematch() {
    this.raw({ t: 'rematch' });
  }
  leave() {
    this.raw({ t: 'leave' });
  }
  dispose() {
    this.disposed = true;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
  }
}

/** 单机练习：浏览器内跑同一套 30Hz 权威模拟 + AI */
export class LocalSession extends Emitter implements SessionLike {
  id = 'local';
  name = pickName();
  latency = 0;
  status: 'online' = 'online';
  private match: MatchState | null = null;
  private timer: number | null = null;
  private last = 0;
  private acc = 0;
  private brains = new Map<string, BotBrain>();
  private seq = 0;
  private startAt = 0;
  charId: CharId = 'girl';

  constructor() {
    super();
  }

  sendInput(frame: InputFrame) {
    if (!this.match) return;
    setPlayerInput(this.match, 'local', frame);
  }

  quickMatch(n: 2 | 3, charId: CharId) {
    this.startLocal(n, charId);
  }
  createRoom(n: 2 | 3, charId: CharId) {
    this.startLocal(n, charId);
  }
  joinRoom(_code: string, charId: CharId) {
    this.startLocal(2, charId);
  }
  pickChar(c: CharId) {
    this.charId = c;
  }
  setSize() {}
  ready() {}
  addBot() {}
  startMatch() {}
  rematch() {
    this.startLocal(this.match?.players.length === 3 ? 3 : 2, this.charId);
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

  startLocal(n: 2 | 3, charId: CharId) {
    this.stop();
    this.charId = charId;
    const bots: CharId[] = ['duo', 'office', 'girl', 'duo', 'office'];
    const roster: PlayerBrief[] = [
      { id: 'local', name: this.name, charId, bot: false, ready: true, online: true },
    ];
    const used = new Set<CharId>([charId]);
    for (let i = 1; i < n; i += 1) {
      const other = bots.find((c) => !used.has(c)) ?? 'girl';
      used.add(other);
      roster.push({ id: `bot${i}`, name: `${getChar(other).name}·AI`, charId: other, bot: true, ready: true, online: true });
    }
    this.match = createMatch(
      roster.map((p) => ({ id: p.id, charId: p.charId!, name: p.name, bot: !!p.bot })),
      Math.floor(Math.random() * 1e9),
    );
    this.brains.clear();
    for (const p of roster) if (p.bot) this.brains.set(p.id, new BotBrain(p.id, 0.62));
    this.seq = 0;
    const start: MatchStartMsg = {
      seed: this.match.seed,
      startAt: Date.now(),
      players: roster,
      arenaR: this.match.arenaR,
    };
    this.emit('matchStart', start);
    this.emit('room', {
      code: 'SOLO',
      maxPlayers: n,
      phase: 'playing',
      hostId: 'local',
      players: roster,
      selfId: 'local',
      invite: '',
    });
    this.last = performance.now();
    this.acc = 0;
    this.startAt = performance.now();
    const loop = () => {
      if (!this.match) return;
      const now = performance.now();
      this.acc += now - this.last;
      this.last = now;
      let guard = 0;
      while (this.acc >= 1000 / 30 && guard < 4) {
        this.acc -= 1000 / 30;
        guard += 1;
        for (const [id, brain] of this.brains) setPlayerInput(this.match, id, brain.update(this.match));
        const snap: Snapshot = stepMatch(this.match);
        if (this.match.tick % 2 === 0 || snap.phase === 'ended') {
          this.emit('snap', { snap, serverTime: Date.now() });
        }
        if (snap.phase === 'ended' && this.match) {
          this.stop();
          return;
        }
      }
      this.timer = requestAnimationFrame(loop);
    };
    this.timer = requestAnimationFrame(loop);
    void this.startAt;
    void this.seq;
  }

  dispose() {
    this.stop();
  }
}
