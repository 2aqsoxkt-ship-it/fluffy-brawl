export type CharId = 'duo' | 'office' | 'girl';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type ActionKind =
  | 'idle'
  | 'run'
  | 'dash'
  | 'attack'
  | 'skill1'
  | 'skill2'
  | 'dodge'
  | 'hit'
  | 'air'
  | 'ult'
  | 'ko'
  | 'respawn';

export type SkillKind = 'dashStrike' | 'projectile' | 'zone' | 'spin' | 'rush';

/** 普通攻击的连招派生段 */
export interface AttackStep {
  dmg: number;
  range: number;
  /** 扇形判定张角（度） */
  arc: number;
  windup: number;
  active: number;
  recovery: number;
  kb: number;
  hitstun: number;
  launch: number;
  /** 出招时向前的位移速度（米/秒） */
  lunge: number;
  heavy?: boolean;
}

export interface SkillDef {
  id: string;
  name: string;
  icon: string;
  cd: number;
  kind: SkillKind;
  windup: number;
  active: number;
  recovery: number;
  dmg: number;
  range: number;
  radius: number;
  kb: number;
  hitstun: number;
  launch: number;
  lunge: number;
  /** 需要拖拽瞄准落点或方向 */
  aim: boolean;
  /** 多段命中的次数与间隔 tick */
  hits: number;
  interval: number;
  /** 飞行物速度（米/秒），仅 projectile 使用 */
  projSpeed: number;
  /** 减速比例，0 表示无减速 */
  slow: number;
  /** 减速持续时间（秒） */
  slowDur: number;
  desc: string;
}

export interface UltDef {
  id: string;
  name: string;
  dur: number;
  hits: number;
  interval: number;
  dmg: number;
  radius: number;
  kb: number;
  lunge: number;
  desc: string;
}

export interface CharacterDef {
  id: CharId;
  name: string;
  short: string;
  tagline: string;
  color: string;
  color2: string;
  hp: number;
  speed: number;
  weight: number;
  radius: number;
  height: number;
  models: { role: string; file: string }[];
  combo: AttackStep[];
  skills: [SkillDef, SkillDef];
  ult: UltDef;
  passive: string;
  stats: { power: number; speed: number; tough: number; tech: number };
}

export interface InputFrame {
  seq: number;
  mx: number;
  mz: number;
  dash: boolean;
  attack: boolean;
  s1: boolean;
  s2: boolean;
  dodge: boolean;
  ult: boolean;
  swap: boolean;
  /** 瞄准世界坐标（技能拖拽落点），可为空 */
  aimX: number | null;
  aimZ: number | null;
}

export type SimPhase = 'countdown' | 'fight' | 'ended';

export interface PlayerSnapshot {
  id: string;
  charId: CharId;
  name: string;
  bot: boolean;
  x: number;
  y: number;
  z: number;
  face: number;
  hp: number;
  maxHp: number;
  lives: number;
  energy: number;
  action: ActionKind;
  actT: number;
  actDur: number;
  hitstun: number;
  invuln: number;
  slow: number;
  cd1: number;
  cd2: number;
  cdDodge: number;
  comboIndex: number;
  combo: number;
  skill: string;
  lead: number;
  alive: boolean;
  falling: boolean;
  score: number;
  comboMax: number;
  dmgDealt: number;
}

export interface ProjectileSnapshot {
  id: number;
  kind: string;
  x: number;
  y: number;
  z: number;
  t: number;
  dur: number;
  owner: string;
}

export interface ZoneSnapshot {
  id: number;
  kind: string;
  x: number;
  z: number;
  r: number;
  t: number;
  dur: number;
  owner: string;
}

export type SimEvent =
  | {
      id: number;
      t: 'hit';
      src: string;
      dst: string;
      dmg: number;
      combo: number;
      heavy: boolean;
      x: number;
      y: number;
      z: number;
      kbx: number;
      kbz: number;
      skill: string;
    }
  | { id: number; t: 'cast'; src: string; skill: string; aimX: number; aimZ: number }
  | { id: number; t: 'dodge'; src: string; perfect: boolean }
  | { id: number; t: 'ult'; src: string }
  | { id: number; t: 'ko'; src: string; by: string; ringout: boolean }
  | { id: number; t: 'respawn'; src: string }
  | { id: number; t: 'bounce'; src: string; x: number; z: number }
  | { id: number; t: 'boom'; x: number; y: number; z: number; r: number; kind: string }
  | { id: number; t: 'fence'; x: number; z: number; angle: number }
  | { id: number; t: 'swap'; src: string; lead: number }
  | { id: number; t: 'perfect'; src: string };

export interface Snapshot {
  tick: number;
  phase: SimPhase;
  timeLeft: number;
  countdown: number;
  players: PlayerSnapshot[];
  projs: ProjectileSnapshot[];
  zones: ZoneSnapshot[];
  events: SimEvent[];
  winner: string | null;
  arenaR: number;
}

export interface PlayerBrief {
  id: string;
  name: string;
  charId: CharId | null;
  bot: boolean;
  ready: boolean;
  online: boolean;
}

export type RoomPhase = 'waiting' | 'select' | 'countdown' | 'playing' | 'result';

export interface RoomStateMsg {
  code: string;
  maxPlayers: number;
  phase: RoomPhase;
  hostId: string;
  players: PlayerBrief[];
  selfId: string;
  invite: string;
}

export interface MatchStartMsg {
  seed: number;
  startAt: number;
  players: PlayerBrief[];
  arenaR: number;
}
