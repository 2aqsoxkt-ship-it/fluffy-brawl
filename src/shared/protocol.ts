import type {
  CharId,
  InputFrame,
  MatchStartMsg,
  PlayerBrief,
  RoomStateMsg,
  Snapshot,
} from './types.js';

export type ClientMsg =
  | { t: 'hello'; token: string | null; name: string }
  | { t: 'quick'; maxPlayers: 2 | 3; charId: CharId }
  | { t: 'create'; maxPlayers: 2 | 3; charId: CharId }
  | { t: 'join'; code: string; charId: CharId }
  | { t: 'leave' }
  | { t: 'pick'; charId: CharId }
  | { t: 'setSize'; maxPlayers: 2 | 3 }
  | { t: 'ready'; ready: boolean }
  | { t: 'addBot' }
  | { t: 'start' }
  | { t: 'rematch' }
  | { t: 'input'; frame: InputFrame }
  | { t: 'ping'; ts: number };

export interface PlayerResult {
  id: string;
  name: string;
  charId: CharId;
  dmgDealt: number;
  comboMax: number;
  lives: number;
  bot: boolean;
}

export type ServerMsg =
  | { t: 'welcome'; id: string; token: string; name: string }
  | { t: 'room'; room: RoomStateMsg }
  | { t: 'left' }
  | { t: 'matchStart'; start: MatchStartMsg }
  | { t: 'snap'; snap: Snapshot; serverTime: number }
  | { t: 'matchEnd'; winner: string | null; players: PlayerResult[] }
  | { t: 'pong'; ts: number; serverTime: number }
  | { t: 'toast'; msg: string }
  | { t: 'error'; code: string; msg: string };

export interface NetEvents {
  welcome: { id: string; token: string; name: string };
  room: RoomStateMsg;
  left: undefined;
  matchStart: MatchStartMsg;
  snap: { snap: Snapshot; serverTime: number };
  matchEnd: { winner: string | null; players: PlayerResult[] };
  pong: { ts: number; serverTime: number };
  toast: string;
  error: { code: string; msg: string };
  status: 'connecting' | 'online' | 'offline';
}

export interface SessionLike {
  id: string | null;
  name: string;
  sendInput(frame: InputFrame): void;
  quickMatch(n: 2 | 3, charId: CharId): void;
  createRoom(n: 2 | 3, charId: CharId): void;
  joinRoom(code: string, charId: CharId): void;
  pickChar(charId: CharId): void;
  setSize(n: 2 | 3): void;
  ready(ready: boolean): void;
  addBot(): void;
  startMatch(): void;
  rematch(): void;
  leave(): void;
  dispose(): void;
}

export function makeInput(seq: number, partial: Partial<InputFrame> = {}): InputFrame {
  return {
    seq,
    mx: 0,
    mz: 0,
    dash: false,
    attack: false,
    s1: false,
    s2: false,
    s3: false,
    dodge: false,
    ult: false,
    swap: false,
    guard: false,
    charge: false,
    aimX: null,
    aimZ: null,
    ...partial,
  };
}

export function roomPlayersBrief(list: PlayerBrief[]): PlayerBrief[] {
  return list.map((p) => ({ ...p }));
}

export const ROOM_CODE_LEN = 4;
