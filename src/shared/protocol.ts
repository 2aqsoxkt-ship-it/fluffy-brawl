import type {
  CharId,
  InputFrame,
  MatchStartMsg,
  PlayerBrief,
  RoomStateMsg,
  Snapshot,
} from './types.js';
import type { StageId } from './stages.js';
import type { MatchRules } from './rules.js';
import type { SkillLoadout } from './loadouts.js';
import type { SkillUpgradeSlot } from './upgrades.js';
import type { UtilityId } from './utility.js';

export const SNAPSHOT_GZIP_V1 = 'gzip-v1' as const;
export type SnapshotWireCodec = typeof SNAPSHOT_GZIP_V1;
export const MAX_SNAPSHOT_GZIP_BYTES = 16 * 1024;
export const MAX_SNAPSHOT_JSON_BYTES = 64 * 1024;

export type ClientMsg =
  | { t: 'hello'; token: string | null; name: string; prepareOriginalModels?: true; snapshotCodec?: SnapshotWireCodec }
  | { t: 'quick'; maxPlayers: 2 | 3; charId: CharId; stageId?: StageId; loadout?: SkillLoadout; utilityId?: UtilityId }
  | { t: 'create'; maxPlayers: 2 | 3; charId: CharId; stageId?: StageId; rules?: MatchRules; loadout?: SkillLoadout; utilityId?: UtilityId }
  | { t: 'join'; code: string; charId: CharId; loadout?: SkillLoadout; utilityId?: UtilityId }
  | { t: 'leave' }
  | { t: 'pick'; charId: CharId; loadout?: SkillLoadout }
  | { t: 'setLoadout'; loadout: SkillLoadout }
  | { t: 'setUtility'; utilityId: UtilityId }
  | { t: 'upgradeSkill'; slot: SkillUpgradeSlot }
  | { t: 'setSize'; maxPlayers: 2 | 3 }
  | { t: 'setStage'; stageId: StageId }
  | { t: 'setRules'; rules: MatchRules }
  | { t: 'ready'; ready: boolean }
  | { t: 'roomModels'; ticket: string; characters: CharId[] }
  | { t: 'addBot' }
  | { t: 'start'; modelTicket?: string }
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
  | { t: 'welcome'; id: string; token: string; name: string; snapshotCodec?: SnapshotWireCodec }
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
  snap: { snap: Snapshot; serverTime: number; sampleTime?: number };
  matchEnd: { winner: string | null; players: PlayerResult[] };
  pong: { ts: number; serverTime: number };
  toast: string;
  error: { code: string; msg: string };
  status: 'connecting' | 'online' | 'offline';
}

export interface SessionLike {
  readonly latency?: number;
  id: string | null;
  name: string;
  sendInput(frame: InputFrame): void;
  quickMatch(n: 2 | 3, charId: CharId, stageId?: StageId, loadout?: SkillLoadout, utilityId?: UtilityId): void;
  createRoom(n: 2 | 3, charId: CharId, stageId?: StageId, rules?: MatchRules, loadout?: SkillLoadout, utilityId?: UtilityId): void;
  joinRoom(code: string, charId: CharId, loadout?: SkillLoadout, utilityId?: UtilityId): void;
  pickChar(charId: CharId, loadout?: SkillLoadout): void;
  setLoadout(loadout: SkillLoadout): void;
  setUtility(utilityId: UtilityId): void;
  upgradeSkill(slot: SkillUpgradeSlot): void;
  setSize(n: 2 | 3): void;
  setStage(stageId: StageId): void;
  setRules(rules: MatchRules): void;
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
    utility: false,
    aimX: null,
    aimZ: null,
    ...partial,
  };
}

export function roomPlayersBrief(list: PlayerBrief[]): PlayerBrief[] {
  return list.map((p) => ({ ...p }));
}

export const ROOM_CODE_LEN = 4;
