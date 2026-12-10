import type { ArenaCue, ArenaPlayerSnapshot, ArenaWorldSnapshot } from './arena-encounters.js';
import type { StageId } from './stages.js';
import type { MatchRules } from './rules.js';
import type { SkillLoadout } from './loadouts.js';
import type { SkillUpgradeSlot } from './upgrades.js';
import type { UtilityId } from './utility.js';
import type { SkillMechanicCue, SkillMechanicId } from './skill-mechanics.js';

export type CharId = 'duo' | 'office' | 'girl';
export type CounterVariant = 'duo-switch' | 'duo-sling' | 'office-reverse' | 'girl-step';
export type CastOutcome = 'hit' | 'blocked' | 'whiff' | 'interrupted';

export interface UltimateCinematic {
  ownerId: string;
  charId: CharId;
  skill: string;
  framesLeft: number;
  totalFrames: number;
}

export interface ActionTiming {
  windup: number;
  active: number;
  recovery: number;
  /** Active-phase ticks; for ranged skills this is dispatch, not impact. */
  firstHit: number;
  repeat: number;
  hits?: number;
}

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
  | 'skill3'
  | 'guard'
  | 'stun'
  | 'dodge'
  | 'hit'
  | 'air'
  | 'ult'
  | 'ko'
  | 'respawn';

export type SupportSkillId = 'relay-shield' | 'desk-cleanse' | 'light-step';
export type SkillKind = 'dashStrike' | 'projectile' | 'zone' | 'spin' | 'rush' | 'support';

/** 普通攻击的连招派生段 */
export interface AttackStep {
  /** Minimum interval to the next normal/charge, measured from cast acceptance in 30 Hz world ticks. */
  cadenceTicks: number;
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
  mechanic?: SkillMechanicId;
  support?: SupportSkillId;
  name: string;
  icon: string;
  cd: number;
  manaCost: number;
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
  /** 命中格挡时直接破盾 */
  breaker?: boolean;
  /** 带霸体：释放期间普攻打不断 */
  armor?: boolean;
  /** 飞行物 / 区域的表现类型 */
  fxKind?: string;
  /** 技能标签（按钮与选人页展示） */
  tags: string[];
}

/** 选人页展示的推荐连招 */
export interface ComboRoute {
  name: string;
  seq: string;
}

export interface UltDef {
  mechanic?: SkillMechanicId;
  manaCost: number;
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
  /** 长按普攻释放的蓄力重击（必定破防） */
  charge: AttackStep;
  skills: [SkillDef, SkillDef, SkillDef];
  ult: UltDef;
  routes: ComboRoute[];
  passive: string;
  stats: { power: number; speed: number; tough: number; tech: number };
}

export interface InputFrame {
  seq: number;
  mx: number;
  mz: number;
  /** Direction at the instant the button was committed, independent of held movement. */
  actionMx?: number;
  actionMz?: number;
  dash: boolean;
  attack: boolean;
  s1: boolean;
  s2: boolean;
  s3?: boolean;
  dodge: boolean;
  ult: boolean;
  swap: boolean;
  /** 按住格挡（持续状态，不是单次触发） */
  guard?: boolean;
  /** 蓄力重击（长按普攻后松手触发一次） */
  charge?: boolean;
  /** One press of the selected utility; direction uses actionMx/actionMz. */
  utility?: boolean;
  /** 瞄准世界坐标（技能拖拽落点），可为空 */
  aimX: number | null;
  aimZ: number | null;
}

export type SimPhase = 'countdown' | 'fight' | 'ended';

export interface PlayerSnapshot {
  statuses?: import('./status-effects.js').PlayerStatusSnapshot[];
  arena?: ArenaPlayerSnapshot;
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
  maxLives?: number;
  energy: number;
  action: ActionKind;
  actT: number;
  actDur: number;
  /** Input command that started this action; absent on older servers. */
  actionSeq?: number;
  actionCastId?: number;
  actionTiming?: ActionTiming;
  nextCombo?: number;
  /** One committed ordinary-swing focus; absent when none is visible. */
  basicAttackLock?: import('./basic-attack-targeting.js').BasicAttackLock;
  /** Explicit, validated skill follow-up; its reach does not enlarge the normal ring. */
  basicAttackFollow?: { kind: 'air-bridge' | 'fetch-tag'; targetId: string };
  /** Seconds left in the current normal/charge interval; a cut-in freezes this clock. */
  attackCooldown?: number;
  attackCooldownTotal?: number;
  skillMechanic?: SkillMechanicId;
  mechanicReady?: { id: SkillMechanicId; remainingSec: number; x?: number; y?: number; z?: number };
  utilityId?: UtilityId;
  utilityCooldown?: number;
  utilityCooldownTotal?: number;
  utilityReady?: boolean;
  /** 青岚的风刃回旋命中后，当前可接一次空中普攻。 */
  airChaseReady?: boolean;
  /** 0: ordinary skill can begin on next tick; positive: active ticks until its first legal tick. */
  skillWaitTicks?: number;
  /** The ready cleanse slot can be activated during ordinary control. */
  emergencySkillSlot?: 0 | 1 | 2;
  /** Non-negative fraction added to walking and sprint speed. */
  moveBoost?: number;
  /** Authoritative sprint meter, 0–100. Optional for older rooms. */
  stamina?: number;
  sprintLocked?: boolean;
  /** Authoritative skill resource. Older room snapshots may lack it. */
  mana?: number;
  maxMana?: number;
  loadout?: SkillLoadout;
  skillManaCosts?: [number, number, number];
  ultManaCost?: number;
  upgradeTokens?: number;
  skillLevels?: [1 | 2, 1 | 2, 1 | 2, 1 | 2];
  canDodgeCancel?: boolean;
  braced?: boolean;
  hitstun: number;
  invuln: number;
  slow: number;
  cd1: number;
  cd2: number;
  cd3: number;
  /** 距离下一格闪避恢复的秒数（满格时为 0） */
  cdDodge: number;
  dodgeCharges: number;
  /** 格挡护盾值 0-100 */
  shield: number;
  /** 普攻命中后的技能连携窗口（秒） */
  link: number;
  /** 完美闪避后的反击窗口（秒） */
  counter: number;
  comboIndex: number;
  combo: number;
  skill: string;
  lead: number;
  alive: boolean;
  /** Snapshot tick identifying a new life, even if a room missed the KO packets. */
  spawnTick?: number;
  /** Seconds until an eligible KO'd fighter returns. */
  respawnIn?: number;
  falling: boolean;
  score: number;
  comboMax: number;
  dmgDealt: number;
}

export interface ProjectileSnapshot {
  id: number;
  mechanic?: SkillMechanicId;
  returning?: boolean;
  kind: string;
  x: number;
  y: number;
  z: number;
  t: number;
  dur: number;
  owner: string;
  landingX?: number;
  landingZ?: number;
  impactRadius?: number;
}

export interface ZoneSnapshot {
  id: number;
  mechanic?: SkillMechanicId;
  impactIn?: number;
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
      /** Direct damage stopped by a temporary personal shield. */
      absorbed?: number;
      /** Damage-only ordinary strike (including a combo finisher or follow-up). */
      basic?: true;
      combo: number;
      heavy: boolean;
      x: number;
      y: number;
      z: number;
      kbx: number;
      kbz: number;
      skill: string;
      castId?: number;
    }
  | { id: number; t: 'cast'; src: string; skill: string; castId?: number; mechanic?: SkillMechanicId; aimX: number; aimZ: number; warningSec?: number; warningRadius?: number }
  | { id: number; t: 'support'; src: string; kind: SupportSkillId; x: number; y: number; z: number;
      amount?: number; durationSec: number }
  | { id: number; t: 'dodge'; src: string; perfect: boolean }
  | { id: number; t: 'mechanic'; src: string; mechanic: SkillMechanicId; cue: SkillMechanicCue; dst?: string;
      x: number; y: number; z: number; radius?: number; durationSec?: number }
  | { id: number; t: 'ult'; src: string; castId?: number; skill?: string }
  | { id: number; t: 'utility'; src: string; utilityId: UtilityId; fromX: number; fromY: number; fromZ: number;
      x: number; y: number; z: number; amount?: number }
  | { id: number; t: 'ko'; src: string; by: string; ringout: boolean }
  | { id: number; t: 'respawn'; src: string }
  | { id: number; t: 'bounce'; src: string; x: number; z: number }
  | { id: number; t: 'boom'; x: number; y: number; z: number; r: number; kind: string }
  | { id: number; t: 'fence'; x: number; z: number; angle: number }
  | { id: number; t: 'swap'; src: string; lead: number }
  | { id: number; t: 'perfect'; src: string; attacker?: string; castId?: number }
  | { id: number; t: 'block'; src: string; dst: string; x: number; y: number; z: number; castId?: number; skill?: string }
  | { id: number; t: 'guardbreak'; src: string; dst: string; x: number; y: number; z: number; castId?: number; skill?: string }
  | { id: number; t: 'link'; src: string; skill: string }
  | { id: number; t: 'counter'; src: string; dst?: string; castId?: number; variant?: CounterVariant; basic?: true }
  | { id: number; t: 'outcome'; src: string; castId: number; skill: string; result: CastOutcome; dst?: string; x?: number; y?: number; z?: number }
  | { id: number; t: 'upgradeChip'; src: string; x: number; y: number; z: number }
  | { id: number; t: 'upgrade'; src: string; slot: SkillUpgradeSlot; level: 2 }
  | { id: number; t: 'pad'; src: string; x: number; z: number }
  | { id: number; t: 'boost'; src: string; x: number; z: number }
  | ({ id: number; t: 'arena' } & ArenaCue);

export interface BoostSnapshot {
  id: string;
  x: number;
  z: number;
  active: boolean;
}

export interface Snapshot {
  world?: ArenaWorldSnapshot;
  tick: number;
  cinematic?: UltimateCinematic;
  phase: SimPhase;
  timeLeft: number;
  countdown: number;
  players: PlayerSnapshot[];
  projs: ProjectileSnapshot[];
  zones: ZoneSnapshot[];
  boosts?: BoostSnapshot[];
  upgradePickups?: Array<{ id: string; x: number; y: number; z: number; active: boolean }>;
  events: SimEvent[];
  winner: string | null;
  arenaR: number;
  rules?: MatchRules;
}

export interface PlayerBrief {
  id: string;
  name: string;
  charId: CharId | null;
  loadout?: SkillLoadout;
  utilityId?: UtilityId;
  bot: boolean;
  ready: boolean;
  online: boolean;
}

export type RoomPhase = 'waiting' | 'select' | 'countdown' | 'playing' | 'result';

export interface RoomModelPreparation {
  ticket: string;
  characters: CharId[];
  waiting: string[];
  refresh: string[];
}

export interface RoomStateMsg {
  code: string;
  stageId: StageId;
  maxPlayers: number;
  rules?: MatchRules;
  phase: RoomPhase;
  hostId: string;
  players: PlayerBrief[];
  selfId: string;
  invite: string;
  modelPreparation?: RoomModelPreparation;
}

export interface MatchStartMsg {
  seed: number;
  stageId: StageId;
  rules?: MatchRules;
  startAt: number;
  players: PlayerBrief[];
  arenaR: number;
}
