import { arenaCanSee, arenaStaminaFactor, createArenaWorld, hitArenaMonster, monsterSweep,
  playableArenaMonsters, revealArenaPlayer, snapshotArena, snapshotArenaPlayer, stepArenaWorld } from './arena-encounters.js';
import type { ArenaCue, ArenaMonsterSnapshot, ArenaWorld } from './arena-encounters.js';
import {
  BOOST_RESPAWN_SEC,
  COUNTDOWN,
  COUNTER_WINDOW_SEC,
  DODGE_MAX_CHARGES,
  DODGE_RECHARGE_SEC,
  DT,
  GRAVITY,
  GUARD_BREAK_STUN,
  LINK_WINDOW_SEC,
  RESPAWN_DELAY,
  RESPAWN_INVULN,
  RINGOUT_KB,
  SHIELD_MAX,
  TICK_RATE,
  ULT_COST,
  ULT_DAMAGE_GAIN,
  ULT_ACTION_GAIN_CAP,
  ULT_COUNTER_HIT_GAIN,
  MANA_MAX,
  MANA_REGEN_PER_SEC,
  MANA_REGEN_DELAY_SEC,
  STAMINA_MAX,
  STAMINA_SPRINT_PER_SEC,
  STAMINA_MOVING_REGEN,
  STAMINA_REST_REGEN,
  STAMINA_REGEN_DELAY_SEC,
  STAMINA_REARM,
} from './constants.js';
import { COUNTER_REPLIES, counterReplyFor, getChar } from './characters.js';
import { DEFAULT_MATCH_RULES, normalizeMatchRules } from './rules.js';
import type { MatchRules } from './rules.js';
import { normalizeSkillLoadout, resolveLoadout } from './loadouts.js';
import { resolveSkillAim } from './skill-targeting.js';
import { basicAttackPlayerVisible, basicAttackProfile, findBasicAttackTarget, withinBasicAttackReach } from './basic-attack-targeting.js';
import type { BasicAttackFighter, BasicAttackLock } from './basic-attack-targeting.js';
import { skillAftershockRadius } from './skill-mechanics.js';
import type { SkillLoadout } from './loadouts.js';
import { BLINK_RANGE, CLEANSE_CONTROL_IMMUNITY_SEC, CLEANSE_SLOW_IMMUNITY_SEC, getUtility, normalizeUtilityId, UTILITY_HEAL_FRACTION } from './utility.js';
import { absorbRelayShield, activeStatus, applyStatusEffect, cleanseStatusEffects, TIMED_STATUSES, createStatusState, removeStatusEffect, statusSnapshots, tickStatusEffects } from './status-effects.js';
import type { StatusState, TimedStatusId } from './status-effects.js';
import type { UtilityId } from './utility.js';
import type { SkillMechanicCue, SkillMechanicId } from './skill-mechanics.js';
import { SKILL_UPGRADE_SLOTS, stageUpgradeChipPositions, UPGRADE_CHIP_FIRST_SECONDS,
  UPGRADE_CHIP_RESPAWN_SECONDS, canCollectUpgradeChip } from './upgrades.js';
import type { SkillUpgradeSlot } from './upgrades.js';
import { barrierContact, clampStageMove, DEFAULT_STAGE, getStage, groundHeight, stageEdgeContact, stageShotBlocked } from './stages.js';
import type { StageDefinition, StageId } from './stages.js';
import { separateFighters } from './fighter-contact.js';
import { chooseRespawnPoint } from './respawn-placement.js';
import { useReviveAtKo } from './arena-encounters.js';
import { ACTION_BUFFER_TICKS, ACTION_INPUTS, InputStream } from './input-stream.js';
import type { ActionPress } from './input-stream.js';
import type {
  ActionKind,
  AttackStep,
  CastOutcome,
  CharId,
  CounterVariant,
  InputFrame,
  PlayerSnapshot,
  SimEvent,
  SkillDef,
  Snapshot,
  UltDef,
  UltimateCinematic,
  Vec3,
} from './types.js';

const sec = (s: number) => Math.max(1, Math.round(s * TICK_RATE));

export const ULTIMATE_CINEMATIC_FRAMES = 15;

interface CastResolution {
  readonly id: number;
  readonly src: string;
  readonly skill: string;
  released: boolean;
  lastPoint: Vec3;
  blocked?: { dst: string; point: Vec3 };
}

interface ChargeBudget {
  cast: CastResolution;
  mechanic?: SkillMechanicId;
  origin: Vec3;
  lead: number;
  mechanicSpent?: boolean;
  counter?: { variant: CounterVariant; serial: number };
  remaining: number;
  allowed: boolean;
  level: 1 | 2;
  connected: boolean;
}

export interface ActiveAction {
  kind: ActionKind;
  comboIndex: number;
  windup: number;
  active: number;
  recovery: number;
  dmg: number;
  range: number;
  arc: number;
  radius: number;
  kb: number;
  hitstun: number;
  launch: number;
  lunge: number;
  hits: number;
  interval: number;
  phase: 'windup' | 'active' | 'recover';
  t: number;
  hitCount: number;
  hitIds: Set<string>;
  skillId: string;
  aim: { x: number; z: number } | null;
  lockedTarget?: string;
  basicAttackLock?: BasicAttackLock;
  heavy: boolean;
  breaker: boolean;
  armor: boolean;
  linked: boolean;
  skill?: SkillDef;
  delivery: 'melee' | 'projectile' | 'zone' | 'support';
  charge: ChargeBudget;
}

export interface Proj {
  id: number;
  kind: string;
  owner: string;
  sx: number;
  sz: number;
  sy: number;
  tx: number;
  tz: number;
  ty: number;
  lob: boolean;
  x: number;
  y: number;
  z: number;
  t: number;
  dur: number;
  radius: number;
  dmg: number;
  kb: number;
  hitstun: number;
  skillId: string;
  charge: ChargeBudget;
  done: boolean;
  returnTo?: Vec3;
  returning?: boolean;
  ignoreTarget?: string;
  ignoreMonster?: string;
}

export interface Zone {
  id: number;
  kind: string;
  owner: string;
  x: number;
  z: number;
  y: number;
  r: number;
  t: number;
  dur: number;
  dmg: number;
  kb: number;
  hitstun: number;
  skillId: string;
  charge: ChargeBudget;
  slow: number;
  mechanic?: SkillMechanicId;
  pulseAt?: number;
  hitIds: Set<string>;
}

export interface SimPlayer {
  id: string;
  charId: CharId;
  name: string;
  bot: boolean;
  lead: number;
  loadout: SkillLoadout;
  kit: ReturnType<typeof resolveLoadout>;
  utilityId: UtilityId;
  utilityReadyTick: number;
  statuses: StatusState;
  ultimateControlUntil: number;
  relayTarget: { id: string; until: number } | null;
  returnAnchor: { point: Vec3; until: number } | null;
  airBrakeUntil: number;
  sprintSnareUntil: number;
  upgradeTokens: number;
  skillLevels: [1 | 2, 1 | 2, 1 | 2, 1 | 2];
  marked: { by: string; until: number } | null;
  braceUntil: number;
  slowImmunityUntil: number;
  pos: Vec3;
  velX: number;
  velZ: number;
  vy: number;
  face: number;
  hp: number;
  maxHp: number;
  lives: number;
  energy: number;
  action: ActionKind;
  actT: number;
  actDur: number;
  act: ActiveAction | null;
  hitstun: number;
  invuln: number;
  slowT: number;
  slowMul: number;
  cd: [number, number, number];
  dodgeCharges: number;
  dodgeRecharge: number;
  shield: number;
  guarding: boolean;
  stunT: number;
  linkT: number;
  airFollow: { target: string; until: number } | null;
  counterT: number;
  counterSerial: number;
  comboIndex: number;
  comboWindow: number;
  attackReadyTick: number;
  attackCadenceTicks: number;
  comboCount: number;
  comboT: number;
  comboMax: number;
  dmgDealt: number;
  score: number;
  falling: boolean;
  respawnT: number;
  revivePending?: boolean;
  spawnTick?: number;
  alive: boolean;
  perfectT: number;
  drifting: boolean;
  bouncedCd: number;
  padCd: number;
  lastSkill: string;
  moveX: number;
  moveZ: number;
  dashing: boolean;
  stamina: number;
  mana: number;
  maxMana: number;
  manaDelay: number;
  sprintLock: boolean;
  sprintReleased: boolean;
  staminaDelay: number;
  spawnIndex: number;
  lastHitTick: number;
  lastHitBy: string;
  hitDir: { x: number; z: number };
  trailT: number;
  input: InputStream;
  actionSeq: number | undefined;
  believeAction: ActionKind;
}

export interface BoostState {
  id: string;
  x: number;
  z: number;
  r: number;
  active: boolean;
  cd: number;
}

export interface MatchState {
  /** Offline teaching records the exact attacker for the defensive lesson. */
  observePerfectSource?: boolean;
  world: ArenaWorld;
  /** Monotonic transport clock. World time does not advance during a cut-in. */
  tick: number;
  worldTick: number;
  cinematic: UltimateCinematic | null;
  pendingCasts: Map<number, CastResolution>;
  phase: 'countdown' | 'fight' | 'ended';
  timeLeftTicks: number;
  players: SimPlayer[];
  projs: Proj[];
  zones: Zone[];
  boosts: BoostState[];
  upgradePickups: Array<{ id: string; x: number; y: number; z: number; active: boolean }>;
  nextUpgradeChip: number;
  upgradeChipDelay: number;
  pendingUpgrades: Array<{ playerId: string; slot: SkillUpgradeSlot }>;
  events: SimEvent[];
  eventSeq: number;
  nextId: number;
  winner: string | null;
  arenaR: number;
  stage: StageDefinition;
  rules: MatchRules;
  seed: number;
}

function mkPlayer(setup: MatchSetupPlayer, idx: number, total: number, stage: StageDefinition, rules: MatchRules): SimPlayer {
  const { id, charId, name, bot = false } = setup;
  const ch = getChar(charId);
  const loadout = normalizeSkillLoadout(setup.loadout, charId);
  const hp = Math.max(1, Math.round(ch.hp * rules.healthMultiplier));
  const { x, z } = (total === 3 ? stage.spawns.trio : stage.spawns.duel)[idx];
  return {
    id,
    charId,
    name,
    bot,
    lead: 0,
    loadout,
    kit: resolveLoadout(charId, loadout),
    utilityId: normalizeUtilityId(setup.utilityId),
    utilityReadyTick: 0,
    statuses: createStatusState(),
    ultimateControlUntil: 0,
    relayTarget: null,
    returnAnchor: null,
    airBrakeUntil: 0,
    sprintSnareUntil: 0,
    upgradeTokens: 0,
    skillLevels: [1, 1, 1, 1],
    marked: null,
    braceUntil: 0,
    slowImmunityUntil: 0,
    pos: { x, y: groundHeight(stage, x, z), z },
    velX: 0,
    velZ: 0,
    vy: 0,
    face: Math.atan2(-x, -z),
    hp,
    maxHp: hp,
    lives: rules.lives,
    energy: 0,
    action: 'idle',
    actT: 0,
    actDur: 0,
    act: null,
    hitstun: 0,
    invuln: TICK_RATE,
    slowT: 0,
    slowMul: 0,
    cd: [0, 0, 0],
    dodgeCharges: DODGE_MAX_CHARGES,
    dodgeRecharge: 0,
    shield: SHIELD_MAX,
    guarding: false,
    stunT: 0,
    linkT: 0,
    airFollow: null,
    counterT: 0,
    counterSerial: 0,
    comboIndex: 0,
    comboWindow: 0,
    attackReadyTick: 0,
    attackCadenceTicks: 0,
    comboCount: 0,
    comboT: 0,
    comboMax: 0,
    dmgDealt: 0,
    score: 0,
    falling: false,
    respawnT: 0,
    alive: true,
    perfectT: 0,
    drifting: false,
    bouncedCd: 0,
    padCd: 0,
    lastSkill: '',
    moveX: 0,
    moveZ: 0,
    dashing: false,
    stamina: STAMINA_MAX,
    mana: MANA_MAX,
    maxMana: MANA_MAX,
    manaDelay: 0,
    sprintLock: false,
    sprintReleased: true,
    staminaDelay: 0,
    spawnIndex: idx,
    lastHitTick: -999,
    lastHitBy: '',
    hitDir: { x: 0, z: 1 },
    trailT: 0,
    input: new InputStream(),
    actionSeq: undefined,
    believeAction: 'idle',
  };
}

export interface MatchSetupPlayer {
  id: string;
  charId: CharId;
  name: string;
  bot?: boolean;
  loadout?: SkillLoadout;
  utilityId?: UtilityId;
}

export function createMatch(setup: MatchSetupPlayer[], seed = Date.now(), stageId: StageId = DEFAULT_STAGE.id,
                           matchRules: MatchRules = DEFAULT_MATCH_RULES, arenaEncounters = true): MatchState {
  const stage = getStage(stageId);
  const rules = normalizeMatchRules(matchRules);
  const players = setup.map((p, i) => mkPlayer(p, i, setup.length, stage, rules));
  return {
    tick: 0,
    worldTick: 0,
    cinematic: null,
    pendingCasts: new Map(),
    world: createArenaWorld(stage,seed,arenaEncounters),
    phase: 'countdown',
    timeLeftTicks: sec(rules.durationSec),
    players,
    projs: [],
    zones: [],
    boosts: stage.boosts.map((b) => ({ id: b.id, x: b.x, z: b.z, r: b.r, active: true, cd: 0 })),
    upgradePickups: stageUpgradeChipPositions(stage, setup.length).map((b, i) =>
      ({ id: 'chip' + i, ...b, active: false })),
    nextUpgradeChip: 0,
    upgradeChipDelay: sec(UPGRADE_CHIP_FIRST_SECONDS),
    pendingUpgrades: [],
    events: [],
    eventSeq: 0,
    nextId: 1,
    winner: null,
    arenaR: Math.max(...stage.boundary.map((v) => Math.hypot(v.x, v.z))),
    stage,
    rules,
    seed,
  };
}

const SKILL_INPUTS = ['s1', 's2', 's3'] as const;
const COMBAT_INPUTS = ['attack','charge',...SKILL_INPUTS,'ult','dodge','swap'] as const;

export function setPlayerInput(m: MatchState, id: string, inp: InputFrame | null) {
  const p = m.players.find((x) => x.id === id);
  if (!p) return;
  if (!inp) p.input.reset();
  else {
    // Action frames sent during a global pause cannot leave a delayed utility.
    const frozen = !!activeStatus(p.statuses, 'frozen', m.worldTick);
    const silenced = !!activeStatus(p.statuses, 'silenced', m.worldTick);
    const disarmed = !!activeStatus(p.statuses, 'disarmed', m.worldTick);
    const controlled = p.hitstun > 0 || p.stunT > 0 || p.falling;
    const emergency = emergencySkillSlot(m, p);
    const keepUtility = inp.utility === true && !m.cinematic && p.utilityReadyTick <= m.worldTick + ACTION_BUFFER_TICKS &&
      (!frozen || p.utilityId === 'cleanse');
    let frame = frozen || controlled
      ? { ...inp, attack: false, charge: false, s1: false, s2: false, s3: false, ult: false, dodge: false, swap: false, utility: keepUtility }
      : silenced || disarmed || (inp.utility && !keepUtility)
        ? { ...inp, utility: keepUtility, attack: !disarmed && inp.attack, charge: !disarmed && inp.charge,
          s1: !silenced && inp.s1, s2: !silenced && inp.s2, s3: !silenced && inp.s3, ult: !silenced && inp.ult }
        : inp;
    if (emergency !== undefined && inp[SKILL_INPUTS[emergency]]) {
      frame = { ...frame, [SKILL_INPUTS[emergency]]: true };
    }
    if (frame.s1 || frame.s2 || frame.s3) {
      const wait = skillWaitTicks(m,p);
      const badAim = (frame.aimX !== null || frame.aimZ !== null) &&
        (!Number.isFinite(frame.aimX) || !Number.isFinite(frame.aimZ));
      const admissible = (slot: 0 | 1 | 2) => {
        if (slot === emergency) return true;
        const skill = p.kit.skills[slot];
        if (wait === undefined || (badAim && !skill.support)) return false;
        if (skill.support === 'desk-cleanse' && !deskCleanseAllowed(m, p)) return false;
        if (slot === 2 && eligiblePerch(m,p)) return true;
        return Math.max(wait,p.cd[slot]) <= ACTION_BUFFER_TICKS && hasMana(p, skill.manaCost);
      };
      frame = { ...frame, s1: frame.s1 && admissible(0), s2: frame.s2 && admissible(1), s3: frame.s3 && admissible(2) };
    }
    if (frame.ult && (p.energy < ULT_COST || !hasMana(p, p.kit.ult.manaCost))) {
      frame = { ...frame, ult: false };
    }
    p.input.receive(frame, m.worldTick, m.phase === 'fight' && p.alive);
  }
}

export function getPlayer(m: MatchState, id: string) {
  return m.players.find((p) => p.id === id) ?? null;
}

/** Queue the purchase at a tick boundary, for both rooms and local practice. */
export function upgradePlayerSkill(m: MatchState, playerId: string, slot: SkillUpgradeSlot): boolean {
  if (m.phase !== 'fight') return false;
  const p = getPlayer(m, playerId);
  const i = SKILL_UPGRADE_SLOTS.indexOf(slot);
  if (!p?.alive || i < 0 || p.skillLevels[i] !== 1) return false;
  const own = m.pendingUpgrades.filter(x => x.playerId === playerId);
  if (own.length >= p.upgradeTokens || own.some(x => x.slot === slot)) return false;
  m.pendingUpgrades.push({ playerId, slot });
  return true;
}

type EvInput = SimEvent extends infer U ? (U extends SimEvent ? Omit<U, 'id'> : never) : never;

function ev(m: MatchState, e: EvInput): void {
  m.events.push({ ...e, id: ++m.eventSeq } as SimEvent);
}

function stepUpgrades(m: MatchState) {
  for (const { playerId, slot } of m.pendingUpgrades.splice(0)) {
    const p = getPlayer(m, playerId);
    const i = SKILL_UPGRADE_SLOTS.indexOf(slot);
    if (p?.alive && p.upgradeTokens > 0 && p.skillLevels[i] === 1) {
      p.upgradeTokens -= 1;
      p.skillLevels[i] = 2;
      ev(m, { t: 'upgrade', src: p.id, slot, level: 2 });
    }
  }
}

function stepUpgradePickups(m: MatchState) {
  const chip = m.upgradePickups[m.nextUpgradeChip];
  if (!chip) return;
  if (!chip.active) {
    if (--m.upgradeChipDelay > 0) return;
    chip.active = true;
  }
  let winner: SimPlayer | null = null;
  let nearest = Infinity;
  for (const p of m.players) {
    const capacity = p.skillLevels.filter(level => level === 1).length;
    if (!p.alive || p.upgradeTokens >= capacity || !canCollectUpgradeChip(m.stage, p.pos, chip)) continue;
    const distance = dist(chip.x, chip.z, p.pos.x, p.pos.z);
    if (distance < nearest) { winner = p; nearest = distance; }
  }
  if (winner) {
    winner.upgradeTokens += 1;
    chip.active = false;
    m.nextUpgradeChip = (m.nextUpgradeChip + 1) % m.upgradePickups.length;
    m.upgradeChipDelay = sec(UPGRADE_CHIP_RESPAWN_SECONDS);
    ev(m, { t: 'upgradeChip', src: winner.id, x: chip.x, y: chip.y, z: chip.z });
  }
}

function dist(ax: number, az: number, bx: number, bz: number) {
  const dx = ax - bx;
  const dz = az - bz;
  return Math.sqrt(dx * dx + dz * dz);
}

function wrapAngle(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function arenaOpponentVisible(m: MatchState, viewer: SimPlayer, target: SimPlayer) {
  return arenaCanSee(m.world, viewer, target, m.worldTick);
}

/** Send concealed positions neither on live updates nor after reconnect. */
export function snapshotForArenaViewer(m: MatchState, snap: Snapshot, viewerId: string): Snapshot {
  if (!snap.world || snap.phase !== 'fight') return snap;
  const viewer = getPlayer(m, viewerId);
  if (!viewer) return snap;
  const hidden = new Set(m.players.filter(p => !arenaOpponentVisible(m, viewer, p)).map(p => p.id));
  if (!hidden.size) return snap;
  return { ...snap, players:snap.players.filter(p=>!hidden.has(p.id)).map(p => {
    const hideLock = p.basicAttackLock?.kind === 'player' && hidden.has(p.basicAttackLock.id);
    const hideFollow = !!p.basicAttackFollow && hidden.has(p.basicAttackFollow.targetId);
    return !hideLock && !hideFollow ? p : { ...p,
      basicAttackLock: hideLock ? undefined : p.basicAttackLock,
      basicAttackFollow: hideFollow ? undefined : p.basicAttackFollow,
      airChaseReady: hideFollow && p.basicAttackFollow?.kind === 'air-bridge' ? false : p.airChaseReady,
      mechanicReady: hideFollow && p.mechanicReady?.id === 'fetch-tag' ? undefined : p.mechanicReady,
    };
  }),
    events:snap.events.filter(e=>{
      const src = 'src' in e ? e.src : undefined, dst = 'dst' in e ? e.dst : undefined;
      return src === viewerId || dst === viewerId || ((!src || !hidden.has(src)) && (!dst || !hidden.has(dst)));
    }) };
}

export function nearestEnemy(m: MatchState, p: SimPlayer, maxDist = 999): SimPlayer | null {
  let best: SimPlayer | null = null;
  let bd = maxDist;
  for (const o of m.players) {
    if (o.id === p.id || !o.alive || !arenaOpponentVisible(m,p,o)) continue;
    const d = dist(p.pos.x, p.pos.z, o.pos.x, o.pos.z);
    if (d < bd) {
      bd = d;
      best = o;
    }
  }
  return best;
}

function canAct(p: SimPlayer) {
  return p.hitstun <= 0 && p.stunT <= 0 && (p.action === 'idle' || p.action === 'run' || p.action === 'dash' || p.action === 'guard');
}

function canLinkSkill(p: SimPlayer) {
  return p.action === 'attack' && p.linkT > 0 && !!p.act?.charge.connected;
}

function skillWaitTicks(m: MatchState, p: SimPlayer): number | undefined {
  if (m.phase !== 'fight' || !p.alive || p.falling || p.hitstun > 0 || p.stunT > 0 || m.cinematic ||
      activeStatus(p.statuses,'frozen',m.worldTick) || activeStatus(p.statuses,'silenced',m.worldTick)) return undefined;
  // The ordinary-skill dispatcher runs after the link timer is decremented.
  if (canAct(p) || (canLinkSkill(p) && p.linkT > 1)) return 0;
  const a = p.act;
  if (a) {
    const rest = a.phase === 'windup' ? a.windup - a.t + a.active + a.recovery
      : a.phase === 'active' ? a.active - a.t + a.recovery : a.recovery - a.t;
    return Math.max(1,rest + 1);
  }
  if (p.action === 'dodge') return Math.max(1,p.actDur-p.actT+1);
  return undefined;
}

function deskCleanseAllowed(m: MatchState, p: SimPlayer) {
  return m.phase === 'fight' && !m.cinematic && p.alive && p.hp > 0 && !p.falling &&
    p.action !== 'respawn' && p.action !== 'ult' && m.worldTick >= p.ultimateControlUntil;
}

/** Ordinary effects can be broken; the freeze/lock belonging to an ultimate cannot. */
export function emergencySkillSlot(m: MatchState, p: SimPlayer): 0 | 1 | 2 | undefined {
  const skill = p.kit.skills[1];
  if (skill.support !== 'desk-cleanse' || p.cd[1] > 0 || !hasMana(p, skill.manaCost) || !deskCleanseAllowed(m, p)) return undefined;
  return p.hitstun > 0 || p.stunT > 0 || activeStatus(p.statuses, 'frozen', m.worldTick) || activeStatus(p.statuses, 'silenced', m.worldTick)
    ? 1 : undefined;
}

interface ActionData {
  windup: number;
  active: number;
  recovery: number;
  dmg: number;
  range: number;
  arc: number;
  radius: number;
  kb: number;
  hitstun: number;
  launch: number;
  lunge: number;
  hits: number;
  interval: number;
  skillId: string;
  aim: { x: number; z: number } | null;
  heavy: boolean;
  breaker?: boolean;
  armor?: boolean;
  linked?: boolean;
  skill?: SkillDef;
  mechanic?: SkillMechanicId;
  lockedTarget?: string;
  basicAttackLock?: BasicAttackLock;
  delivery?: ActiveAction['delivery'];
}

function startAction(m: MatchState, p: SimPlayer, kind: ActionKind, d: ActionData, comboIndex = 0) {
  const cast: CastResolution = { id: m.nextId++, src: p.id, skill: d.skillId, released: false, lastPoint: { ...p.pos } };
  if (d.delivery !== 'support') m.pendingCasts.set(cast.id, cast);
  const eligible = p.counterT > 0 && kind !== 'ult' && (d.delivery === undefined || d.delivery === 'melee');
  p.action = kind;
  p.actT = 0;
  p.actDur = d.windup + d.active + d.recovery;
  p.act = {
    kind,
    comboIndex,
    windup: d.windup,
    active: d.active,
    recovery: d.recovery,
    dmg: d.dmg,
    range: d.range,
    arc: d.arc,
    radius: d.radius,
    kb: d.kb,
    hitstun: d.hitstun,
    launch: d.launch,
    lunge: d.lunge,
    hits: d.hits,
    interval: d.interval,
    phase: 'windup',
    t: 0,
    hitCount: 0,
    hitIds: new Set(),
    skillId: d.skillId,
    aim: d.aim,
    lockedTarget: d.lockedTarget,
    basicAttackLock: d.basicAttackLock,
    heavy: d.heavy,
    breaker: !!d.breaker,
    armor: !!d.armor,
    linked: !!d.linked,
    skill: d.skill,
    delivery: d.delivery ?? 'melee',
    charge: { cast, mechanic: d.mechanic ?? d.skill?.mechanic, origin: { ...p.pos }, lead: p.lead, counter: eligible ? { variant: counterReplyFor(p.charId, p.lead), serial: p.counterSerial } : undefined,
      remaining: ULT_ACTION_GAIN_CAP, allowed: kind !== 'ult' && d.delivery !== 'support', connected: false,
      level: kind === 'skill1' ? p.skillLevels[0] : kind === 'skill2' ? p.skillLevels[1]
        : kind === 'skill3' ? p.skillLevels[2] : kind === 'ult' ? p.skillLevels[3] : 1 },
  };
}

function skillData(s: SkillDef, chRadius: number, linked: boolean): ActionData {
  const windupMul = linked ? 0.65 : 1;
  const dmgMul = linked ? 1.2 : 1;
  return {
    windup: Math.max(2, Math.round(sec(s.windup) * windupMul)),
    active: sec(s.active),
    recovery: sec(s.recovery),
    dmg: Math.round(s.dmg * dmgMul),
    range: s.kind === 'dashStrike' ? s.range : s.radius,
    arc: s.kind === 'spin' || s.kind === 'zone' ? 360 : 165,
    radius: s.radius || chRadius,
    kb: s.kb,
    hitstun: sec(s.hitstun),
    launch: s.launch,
    lunge: s.lunge,
    hits: s.hits,
    interval: s.interval,
    skillId: s.id,
    aim: null,
    heavy: true,
    breaker: !!s.breaker,
    armor: !!s.armor,
    linked,
    skill: s,
    delivery: s.kind === 'projectile' || s.kind === 'zone' || s.kind === 'support' ? s.kind : 'melee',
  };
}

function ultData(u: UltDef): ActionData {
  return {
    windup: 8,
    active: Math.max(20, sec(u.dur) - 8),
    recovery: 10,
    dmg: u.dmg,
    range: u.radius,
    arc: u.mechanic === 'rocket-lane' ? 105 : 360,
    radius: u.radius,
    kb: u.kb,
    hitstun: 12,
    launch: 0,
    lunge: u.lunge,
    hits: u.hits,
    interval: u.interval,
    skillId: u.id,
    mechanic: u.mechanic,
    aim: null,
    heavy: true,
    breaker: true,
    armor: true,
    linked: false,
  };
}

function lungeStep(p: SimPlayer) {
  const a = p.act;
  if (!a) return;
  if (a.phase === 'windup' || a.phase === 'active') {
    const speed = a.lunge * (a.phase === 'active' ? 1 : 0.1);
    if (speed > 0) {
      p.pos.x += Math.sin(p.face) * speed * DT;
      p.pos.z += Math.cos(p.face) * speed * DT;
    }
  }
}

function reportOutcome(m: MatchState, cast: CastResolution, result: CastOutcome, dst?: string, point = cast.lastPoint) {
  if (!m.pendingCasts.delete(cast.id)) return;
  ev(m, { t: 'outcome', src: cast.src, skill: cast.skill, castId: cast.id, result, dst,
    x: point.x, y: point.y, z: point.z });
}

/** Ranged casts resolve at effect expiry, even when their caster recovered or was KO'd. */
function flushCastOutcomes(m: MatchState) {
  if (m.pendingCasts.size === 0) return;
  const live = new Set<number>();
  for (const p of m.players) if (p.act?.phase === 'windup' || p.act?.phase === 'active') live.add(p.act.charge.cast.id);
  for (const p of m.projs) live.add(p.charge.cast.id);
  for (const z of m.zones) live.add(z.charge.cast.id);
  for (const cast of m.pendingCasts.values()) {
    const unfinished = live.has(cast.id);
    if (unfinished && m.phase !== 'ended') continue;
    if (cast.blocked) reportOutcome(m, cast, 'blocked', cast.blocked.dst, cast.blocked.point);
    else reportOutcome(m, cast, cast.released && !unfinished ? 'whiff' : 'interrupted');
  }
}

function sidestepCounter(m: MatchState, p: SimPlayer, dirX: number, dirZ: number) {
  const floor = groundHeight(m.stage, p.pos.x, p.pos.z);
  const r = getChar(p.charId).radius;
  if (p.pos.y - floor > 0.35) return;
  for (const s of [1, -1]) {
    const target = clampStageMove(m.stage, p.pos.x - dirZ * 0.94 * s, p.pos.z + dirX * 0.94 * s, r);
    const y = groundHeight(m.stage, target.x, target.z);
    if (dist(p.pos.x, p.pos.z, target.x, target.z) < 0.55 || Math.abs(y - floor) > 0.55 ||
        stageShotBlocked(m.stage, chest(p), { ...target, y: y + getChar(p.charId).height * 0.62 }) ||
        m.players.some(o => o !== p && o.alive && Math.abs(o.pos.y - y) < 0.8 &&
          dist(o.pos.x, o.pos.z, target.x, target.z) < r + getChar(o.charId).radius)) continue;
    p.pos = { ...target, y };
    break;
  }
  p.invuln = Math.max(p.invuln, sec(0.13));
}

function mechanicCue(m: MatchState, src: SimPlayer, mechanic: SkillMechanicId, cue: SkillMechanicCue,
    point: Vec3 = src.pos, dst?: string, radius?: number, durationSec?: number) {
  ev(m, { t: 'mechanic', src: src.id, mechanic, cue, dst, ...point, radius, durationSec });
}

/** Small skill displacements use a swept grounded path, independent of renderer interpolation. */
function mechanicTravel(m: MatchState, p: SimPlayer, dx: number, dz: number, length: number, avoidBodies = false) {
  if (length < 0.01) return { point: { ...p.pos }, moved: 0 };
  const n = Math.ceil(length / 0.13), ds = length / n, radius = getChar(p.charId).radius;
  let point = { ...p.pos }, moved = 0;
  const startFloor = groundHeight(m.stage, p.pos.x, p.pos.z);
  const air = Math.max(0, p.pos.y - startFloor);
  for (let i = 1; i <= n; i++) {
    const x = p.pos.x + dx * ds * i, z = p.pos.z + dz * ds * i;
    const y = groundHeight(m.stage, x, z) + air;
    if (stageEdgeContact(m.stage, x, z, radius + 0.12) ||
        m.stage.barriers.some(b => barrierContact(x, z, radius + ds * 0.51, b)) ||
        Math.abs(y - point.y) > 0.22 ||
        stageShotBlocked(m.stage, { ...point, y: point.y + 0.32 }, { x, y: y + 0.32, z }) ||
        (avoidBodies && m.players.some(o => o !== p && o.alive && Math.abs(o.pos.y - y) < 1.1 &&
          dist(x, z, o.pos.x, o.pos.z) < radius + getChar(o.charId).radius + ds * 0.51))) break;
    point = { x, y, z }; moved = ds * i;
  }
  return { point, moved };
}

/** Reset harmful and beneficial effects together on KO, not on ordinary cancel. */
export function clearPlayerStatuses(p: SimPlayer): void {
  p.statuses = createStatusState();
  p.slowT = p.slowMul = 0;
  p.relayTarget = null;
}

function applyCombatStatus(m: MatchState, p: SimPlayer, id: TimedStatusId, sourceId?: string, strength?: number) {
  if (!p.alive || p.hp <= 0 || !applyStatusEffect(p.statuses, id, m.worldTick, sourceId, strength)) return false;
  if (id === 'frozen') {
    p.input.discard('attack', 'charge', 's1', 's2', 's3', 'ult', 'dodge', 'swap');
    if (p.utilityId !== 'cleanse') p.input.discard('utility');
    p.moveX = p.moveZ = 0;
    p.dashing = false;
  } else if (id === 'silenced') {
    p.input.discard('s1', 's2', 's3', 'ult');
  } else if (id === 'disarmed') {
    p.input.discard('attack', 'charge');
  }
  return true;
}

function stepPlayerStatuses(m: MatchState, p: SimPlayer) {
  tickStatusEffects(p.statuses, m.worldTick, (id, amount, sourceId) => {
    if (id === 'poisoned') {
      const drain = Math.max(0, Math.min(amount, p.hp - 1));
      p.hp -= drain;
      const source = sourceId ? getPlayer(m, sourceId) : null;
      if (source && source !== p) source.dmgDealt += drain; // Never feed the ultimate meter or reset hit reactions.
    } else {
      p.hp = Math.min(p.maxHp, p.hp + amount);
    }
  });
}

function isBasicAttack(skillId: string) {
  return /^combo[1-4]$/.test(skillId);
}

function applyHit(
  m: MatchState,
  src: SimPlayer,
  dst: SimPlayer,
  dmg: number,
  kb: number,
  hitstun: number,
  launch: number,
  heavy: boolean,
  skillId: string,
  dirX: number,
  dirZ: number,
  charge: ChargeBudget,
  breaker = false,
  projectile = false,
  effectLayer?: 'returning' | 'aftershock',
) {
  if (!dst.alive) return;
  const basic = isBasicAttack(skillId);
  if (dst.invuln > 0) {
    if (dst.perfectT > 0 && dst.action === 'dodge') {
      dst.perfectT = 0;
      dst.counterT = sec(COUNTER_WINDOW_SEC);
      dst.counterSerial += 1;
      ev(m, m.observePerfectSource
        ? { t: 'perfect', src: dst.id, attacker: src.id, castId: charge.cast.id }
        : { t: 'perfect', src: dst.id });
      if (!basic && src.act) src.act.t = Math.max(0, src.act.t - 8);
    }
    return;
  }
  if (dst.action === 'dodge') return;
  if (projectile && dst.act?.charge.mechanic === 'slide-slip' && dst.act.phase === 'active' && dst.act.t <= 3) {
    mechanicCue(m, dst, 'slide-slip', 'trigger', dst.pos, src.id);
    return;
  }

  const counter = src.counterT > 0 && charge.counter?.serial === src.counterSerial
    ? charge.counter.variant : undefined;
  const reply = counter ? COUNTER_REPLIES[counter] : undefined;
  const castId = charge.cast.id;
  breaker = !basic && (breaker || !!reply?.breaker);
  let brokeGuard = false;

  // 普攻能耗尽格挡值并造成擦伤，但耗尽本身不会造成击退或破防眩晕。
  if (dst.action === 'guard' && dst.shield > 0) {
    const shieldCost = breaker ? SHIELD_MAX : Math.round(dmg * 1.9 + 6);
    dst.shield = Math.max(0, dst.shield - shieldCost);
    if (!basic && (breaker || dst.shield <= 0)) {
      brokeGuard = true;
      dst.shield = 0;
      dst.guarding = false;
      dst.stunT = sec(GUARD_BREAK_STUN);
      dst.hitstun = dst.stunT;
      dst.action = 'stun';
      dst.act = null;
      dst.actT = 0;
      dst.actDur = dst.stunT;
      dst.input.discard(...COMBAT_INPUTS);
      dst.velX += dirX * 5.2;
      dst.velZ += dirZ * 5.2;
      ev(m, { t: 'guardbreak', src: src.id, dst: dst.id, x: dst.pos.x, y: dst.pos.y + 0.9, z: dst.pos.z, castId, skill: skillId });
      dmg = Math.max(1, Math.round(dmg * 0.6));
    } else {
      const chip = absorbRelayShield(dst.statuses, m.worldTick, Math.max(1, Math.round(dmg * 0.2)));
      dst.hp = Math.max(1, dst.hp - chip);
      if (!basic) {
        dst.velX += dirX * 2.2;
        dst.velZ += dirZ * 2.2;
      }
      const point = { x: dst.pos.x, y: dst.pos.y + 0.8, z: dst.pos.z };
      charge.cast.blocked ??= { dst: dst.id, point };
      ev(m, { t: 'block', src: src.id, dst: dst.id, ...point, castId, skill: skillId });
      return;
    }
  }

  // A dodge arms a newly committed close-range reply. Misses and regular
  // blocks do not spend the window; a confirmed reply changes the fight once.
  if (counter && reply) {
    src.counterT = 0;
    dmg = Math.round(dmg * reply.damageMul);
    if (!basic) {
      kb *= reply.knockbackMul;
      launch = Math.max(launch, reply.launch);
      hitstun = Math.max(hitstun, sec(reply.hitstunSec));
      heavy = true;
    }
    if (counter === 'duo-switch' || counter === 'duo-sling') {
      const nextLead = counter === 'duo-switch' ? 1 : 0;
      if (src.lead !== nextLead) {
        src.lead = nextLead;
        ev(m, { t: 'swap', src: src.id, lead: nextLead });
      }
      if (!basic && counter === 'duo-sling') {
        [dirX, dirZ] = [dirX * 0.56 - dirZ * 0.83, dirZ * 0.56 + dirX * 0.83];
      }
    } else if (!basic && counter === 'office-reverse' && m.worldTick >= dst.slowImmunityUntil) {
      dst.slowT = Math.max(dst.slowT, sec(0.85));
      dst.slowMul = Math.max(dst.slowMul, 0.32);
    } else if (counter === 'girl-step') {
      sidestepCounter(m, src, dirX, dirZ);
    }
    ev(m, { t: 'counter', src: src.id, dst: dst.id, castId, variant: counter, basic: basic || undefined });
  }

  const marked = basic && dst.marked?.by === src.id && dst.marked.until >= m.worldTick;
  if (marked) {
    dst.marked = null;
    dmg = Math.round(dmg * 1.25);
  }
  const braced = !basic && dst.braceUntil > m.worldTick && !skillId.endsWith('_ult');
  if (braced) dst.braceUntil = 0;
  const cover = dst.act?.charge.mechanic === 'bodyguard' && !dst.act.charge.mechanicSpent &&
    (dst.act.phase === 'windup' || (dst.act.phase === 'active' && dst.act.t <= 2)) &&
    /^combo[1-3]$/.test(skillId) && !breaker;
  if (cover && dst.act) {
    dst.act.charge.mechanicSpent = true;
    applyCombatStatus(m, dst, 'recovering', dst.id);
    mechanicCue(m, dst, 'bodyguard', 'trigger', dst.pos, src.id);
  }
  const armor = cover || braced || !!dst.act?.armor;
  const scale = Math.max(0.55, 1 - src.comboCount * 0.05);
  const real = Math.max(1, Math.round(dmg * scale * (armor ? 0.7 : 1)));

  const firstHit = !charge.connected;
  charge.connected = true;
  const healthDamage = absorbRelayShield(dst.statuses, m.worldTick, real);
  const shieldKeptAction = healthDamage === 0 && !brokeGuard && !skillId.endsWith('_ult')
    && dst.kit.skills[0].support === 'relay-shield' && dst.skillLevels[0] === 2;
  const healthRemoved = Math.min(dst.hp, healthDamage);
  dst.hp = Math.max(0, dst.hp - healthDamage);
  if (!basic) {
    if (healthRemoved > 0) removeStatusEffect(dst.statuses, 'frozen');
    if (!armor && effectLayer === 'aftershock') applyCombatStatus(m, dst, 'frozen', src.id);
    if (effectLayer === 'returning') applyCombatStatus(m, dst, 'silenced', src.id);
    if (firstHit && !armor && charge.mechanic === 'boundary-sweep') applyCombatStatus(m, dst, 'disarmed', src.id);
    if (charge.mechanic === 'coffee-field') applyCombatStatus(m, dst, 'poisoned', src.id);
  }
  src.dmgDealt += healthDamage;
  src.comboCount += 1;
  src.comboT = 44;
  src.comboMax = Math.max(src.comboMax, src.comboCount);
  if (charge.allowed && healthDamage > 0) {
    const gain = Math.min(charge.remaining, Math.max(1, Math.round(healthDamage * ULT_DAMAGE_GAIN)));
    charge.remaining -= gain;
    src.energy = Math.min(ULT_COST, src.energy + gain + (counter ? ULT_COUNTER_HIT_GAIN : 0));
  }
  const mechanic = basic ? undefined : charge.mechanic;
  switch (mechanic) {
    case 'relay-shoulder':
      if (firstHit && src.alive && src.lead === charge.lead) {
        src.lead = src.lead === 0 ? 1 : 0;
        ev(m, { t: 'swap', src: src.id, lead: src.lead });
        mechanicCue(m, src, 'relay-shoulder', 'trigger', src.pos, dst.id);
      }
      break;
    case 'fetch-tag':
      if (firstHit && src.alive && arenaOpponentVisible(m, src, dst) && applyCombatStatus(m, dst, 'tracked', src.id)) {
        src.relayTarget = { id: dst.id, until: m.worldTick + sec(2.1) };
        mechanicCue(m, src, 'fetch-tag', 'armed', dst.pos, dst.id, undefined, 2.1);
      }
      break;
    case 'relay-pounce':
      if (firstHit && src.alive) {
        const gain = Math.min(6, Math.floor(healthRemoved * .24), src.maxHp - src.hp);
        if (gain > 0) {
          src.hp += gain;
          applyCombatStatus(m, src, 'lifesteal', src.id, gain);
        }
        const kick = mechanicTravel(m, src, dirX, dirZ, 0.62, true);
        src.pos = kick.point;
        mechanicCue(m, src, 'relay-pounce', 'trigger', dst.pos, dst.id);
      }
      break;
    case 'switchback':
      if (firstHit && src.alive) {
        const back = mechanicTravel(m, src, -dirX, -dirZ, 1.25, true);
        if (back.moved > 0.25) {
          src.pos = back.point;
          src.velX = src.velZ = 0;
          // Connecting is what earns release from the forward slide.
          if (src.act?.charge === charge) src.act.lunge = 0;
          mechanicCue(m, src, 'switchback', 'trigger', src.pos, dst.id);
        }
      }
      break;
    case 'trip-band':
      if (dst.dashing) {
        dst.sprintSnareUntil = Math.max(dst.sprintSnareUntil, m.worldTick + sec(0.95));
        dst.dashing = false;
        mechanicCue(m, src, 'trip-band', 'trigger', dst.pos, dst.id, undefined, .95);
      }
      break;
    case 'air-bridge':
      if (launch > 0) {
        src.airFollow = { target: dst.id, until: m.worldTick + sec(0.75) };
        if (firstHit) mechanicCue(m, src, 'air-bridge', 'armed', src.pos, dst.id, undefined, .75);
      }
      break;
    case 'air-brake':
      if (firstHit && src.alive) {
        src.airBrakeUntil = m.worldTick + sec(0.74);
        mechanicCue(m, src, 'air-brake', 'armed', src.pos, dst.id, undefined, .74);
      }
      break;
    case 'break-hook':
    case 'boundary-sweep':
    case 'rocket-lane':
    case 'crowd-vortex':
    case 'lob-warning':
      if (firstHit) mechanicCue(m, src, mechanic, 'trigger', dst.pos, dst.id);
      break;
  }
  if (charge.level === 2 && skillId.endsWith('_s2')) dst.marked = { by: src.id, until: m.worldTick + sec(3.25) };
  if (charge.level === 2 && skillId.endsWith('_s3') && src.alive) src.braceUntil = m.worldTick + sec(3);
  if (src.action === 'attack' && src.act?.charge.cast.id === charge.cast.id) {
    src.linkT = sec(LINK_WINDOW_SEC);
  }
  dst.lastHitTick = m.worldTick;
  revealArenaPlayer(m.world, dst.id, m.worldTick);
  dst.lastHitBy = src.id;
  if (!basic) dst.hitDir = { x: dirX, z: dirZ };

  if (!basic && !armor && !shieldKeptAction && dst.stunT <= 0) {
    dst.hitstun = Math.max(dst.hitstun, hitstun);
    dst.action = 'hit';
    dst.actT = 0;
    dst.actDur = hitstun;
    dst.act = null;
    dst.comboIndex = 0;
    dst.comboWindow = 0;
    dst.input.discard(...COMBAT_INPUTS);
  }

  if (skillId.endsWith('_ult') && (dst.hitstun > 0 || dst.stunT > 0)) {
    dst.ultimateControlUntil = Math.max(dst.ultimateControlUntil, m.worldTick + Math.max(dst.hitstun, dst.stunT));
  }

  const impulse = basic ? 0 : (kb / getChar(dst.charId).weight) * (heavy ? 1.05 : 0.9);
  if (!basic) {
    dst.velX += dirX * impulse;
    dst.velZ += dirZ * impulse;
    if (launch > 0) {
      dst.vy = launch;
      dst.pos.y = Math.max(dst.pos.y, groundHeight(m.stage, dst.pos.x, dst.pos.z) + 0.02);
    }
    dst.face = Math.atan2(-dirX, -dirZ);
  }

  ev(m, {
    t: 'hit',
    src: src.id,
    dst: dst.id,
    dmg: healthDamage,
    absorbed: real > healthDamage ? real - healthDamage : undefined,
    combo: src.comboCount,
    heavy,
    basic: basic || undefined,
    x: dst.pos.x,
    y: dst.pos.y + getChar(dst.charId).height * 0.62,
    z: dst.pos.z,
    kbx: basic ? 0 : dirX * impulse,
    kbz: basic ? 0 : dirZ * impulse,
    skill: skillId,
    castId,
  });
  reportOutcome(m, charge.cast, 'hit', dst.id, {
    x: dst.pos.x, y: dst.pos.y + getChar(dst.charId).height * 0.62, z: dst.pos.z,
  });

  if (dst.hp <= 0) knockOut(m, dst, src.id, false);
}

function knockOut(m: MatchState, p: SimPlayer, by: string, ringout: boolean) {
  if (!p.alive) return;
  const revived = p.lives > 0 && useReviveAtKo(m.world, p.id);
  p.alive = false;
  if (!revived) p.lives -= 1;
  p.revivePending = revived;
  p.action = 'ko';
  p.act = null;
  p.actT = 0;
  p.actDur = 0;
  p.hitstun = 0;
  p.hp = 0;
  clearPlayerStatuses(p);
  p.comboIndex = 0;
  p.airFollow = null;
  p.braceUntil = 0;
  p.marked = null;
  p.slowImmunityUntil = 0;
  p.input.discard(...ACTION_INPUTS);
  p.velX *= 0.35;
  p.velZ *= 0.35;
  p.vy = 0;
  p.score = p.dmgDealt;
  ev(m, { t: 'ko', src: p.id, by, ringout });
  if (p.lives > 0) {
    p.respawnT = sec(revived ? .73 : RESPAWN_DELAY);
    p.falling = ringout;
  } else {
    p.falling = ringout;
    p.respawnT = 0;
  }
}

function respawn(m: MatchState, p: SimPlayer) {
  const ch = getChar(p.charId);
  const feather = p.revivePending === true;
  const adjacent = m.players.filter(o => o !== p && o.alive).map(o => ({
    ...o.pos, radius: getChar(o.charId).radius,
  }));
  const activeLava = m.world.event?.kind === 'lava' && m.world.event.end > m.worldTick ? m.world.event.areas : [];
  const hazards = [
    ...m.zones.filter(z => z.owner !== p.id), ...activeLava,
    ...m.world.monsters.filter(c => c.active && c.hitAt >= m.worldTick).map(c => ({ x: c.x, z: c.z, r: c.attackR })),
  ];
  const spawn = chooseRespawnPoint(m.stage, p.spawnIndex, m.players.length, ch.radius,
    adjacent, hazards);
  p.pos.x = spawn.x;
  p.pos.z = spawn.z;
  p.pos.y = spawn.y;
  p.velX = 0;
  p.velZ = 0;
  p.vy = 0;
  p.maxHp = Math.max(1, Math.round(ch.hp * m.rules.healthMultiplier));
  p.hp = feather ? Math.max(1, Math.round(p.maxHp * .38)) : p.maxHp;
  p.alive = true;
  p.falling = false;
  p.action = 'idle';
  p.actT = p.actDur = 0;
  p.act = null;
  p.actionSeq = undefined;
  p.believeAction = 'idle';
  p.spawnTick = m.tick;
  p.revivePending = false;
  p.hitstun = 0;
  p.invuln = sec(RESPAWN_INVULN);
  p.comboIndex = 0;
  p.comboCount = 0;
  p.comboWindow = p.comboT = 0;
  p.respawnT = 0;
  if (!feather) {
    p.cd = [0, 0, 0];
    p.dodgeCharges = DODGE_MAX_CHARGES;
    p.dodgeRecharge = 0;
    p.shield = SHIELD_MAX;
    p.stamina = STAMINA_MAX;
    p.mana = p.maxMana;
    p.manaDelay = 0;
  }
  p.sprintLock = false;
  p.sprintReleased = true;
  p.staminaDelay = 0;
  p.guarding = false;
  p.stunT = 0;
  p.slowT = p.slowMul = 0;
  p.perfectT = p.padCd = p.bouncedCd = p.trailT = 0;
  p.lastHitBy = p.lastSkill = '';
  p.moveX = p.moveZ = 0;
  p.dashing = p.drifting = false;
  // Keep the input sequence high-water mark; neither an old queued button nor
  // a direction sent while KO'd can run the fighter away on the first live tick.
  const last = p.input.latest;
  p.input.discard(...ACTION_INPUTS);
  if (last) p.input.latest = {
    seq: last.seq, mx: 0, mz: 0, dash: false, attack: false, charge: false, s1: false, s2: false, s3: false,
    dodge: false, ult: false, swap: false, utility: false, guard: false, aimX: null, aimZ: null,
  };
  p.ultimateControlUntil = 0;
  p.relayTarget = null;
  p.returnAnchor = null;
  p.airBrakeUntil = 0;
  p.sprintSnareUntil = 0;
  p.linkT = 0;
  p.airFollow = null;
  p.counterT = 0;
  p.attackReadyTick = m.worldTick;
  p.attackCadenceTicks = 0;
  p.face = Math.atan2(-p.pos.x, -p.pos.z);
  ev(m, { t: 'respawn', src: p.id });
}

function readInput(p: SimPlayer) {
  const inp = p.input.latest;
  if (!inp) {
    p.moveX = 0;
    p.moveZ = 0;
    p.dashing = false;
    p.guarding = false;
    return;
  }
  let mx = inp.mx;
  let mz = inp.mz;
  const len = Math.hypot(mx, mz);
  if (len > 1) {
    mx /= len;
    mz /= len;
  }
  p.moveX = mx;
  p.moveZ = mz;
  p.dashing = inp.dash && len > 0.88;
  p.guarding = !!inp.guard;
}

function freeToSprint(p: SimPlayer): boolean {
  return p.hitstun <= 0 && p.stunT <= 0 && (p.action === 'idle' || p.action === 'run' || p.action === 'dash');
}

function prepareSprint(m: MatchState, p: SimPlayer) {
  const requested = p.dashing && m.worldTick >= p.sprintSnareUntil;
  if (!requested) p.sprintReleased = true;
  if (p.sprintLock && p.sprintReleased && p.stamina >= STAMINA_REARM) p.sprintLock = false;
  p.dashing = requested && !p.sprintLock && !p.guarding && p.stamina > 0 && freeToSprint(p);
}

function settleSprint(m: MatchState, p: SimPlayer) {
  if (!p.dashing) return;
  // Debit after input arbitration: an attack, skill or dodge can replace this frame's sprint.
  if (freeToSprint(p)) {
    p.stamina = Math.max(0, p.stamina - STAMINA_SPRINT_PER_SEC * DT);
    p.staminaDelay = sec(STAMINA_REGEN_DELAY_SEC);
    if (p.stamina > 0) return;
    p.sprintLock = true;
    p.sprintReleased = false;
  }
  p.dashing = false;
  recoverStamina(m, p);
}

function recoverStamina(m: MatchState, p: SimPlayer) {
  if (p.staminaDelay > 0) p.staminaDelay -= 1;
  else {
    const moving = Math.hypot(p.moveX, p.moveZ, p.velX, p.velZ) > 0.12 || !freeToSprint(p);
    p.stamina = Math.min(STAMINA_MAX, p.stamina + (moving ? STAMINA_MOVING_REGEN : STAMINA_REST_REGEN) * DT * arenaStaminaFactor(m.world,p.id,m.worldTick));
  }
}

function stepMana(p: SimPlayer) {
  if (p.manaDelay > 0) p.manaDelay -= 1;
  else if (p.mana < p.maxMana) p.mana = Math.min(p.maxMana, p.mana + MANA_REGEN_PER_SEC * DT);
}

export function hasMana(p: SimPlayer, cost: number): boolean {
  return p.mana + 1e-8 >= cost;
}

function spendMana(p: SimPlayer, cost: number): boolean {
  if (!hasMana(p, cost)) return false;
  p.mana = Math.max(0, p.mana - cost);
  p.manaDelay = sec(MANA_REGEN_DELAY_SEC);
  return true;
}

function facePress(p: SimPlayer, press: ActionPress) {
  if (Math.hypot(press.mx, press.mz) > 0.15) p.face = Math.atan2(press.mx, press.mz);
}

/** 收紧自动锁敌：仅在前方扇形与近距离内微调朝向，不再 360° 全图乱吸 */
function bodyOverlap(a: SimPlayer, b: SimPlayer) {
  return a.pos.y <= b.pos.y + getChar(b.charId).height * 0.84 + 0.38
    && b.pos.y <= a.pos.y + getChar(a.charId).height * 0.84 + 0.38;
}

function chest(p: SimPlayer) {
  return { x: p.pos.x, y: p.pos.y + getChar(p.charId).height * 0.62, z: p.pos.z };
}

function assistTarget(m: MatchState, p: SimPlayer, maxDist: number, maxConeRad: number, melee = false): SimPlayer | null {
  let best: SimPlayer | null = null;
  let bd = maxDist;
  for (const o of m.players) {
    if (o.id === p.id || !o.alive || !arenaOpponentVisible(m,p,o)) continue;
    const d = dist(p.pos.x, p.pos.z, o.pos.x, o.pos.z);
    if (d > bd) continue;
    const ang = Math.atan2(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
    const diff = Math.abs(wrapAngle(ang - p.face));
    if (d > 0.95 && diff > maxConeRad) continue;
    if (melee && (!bodyOverlap(p, o) || stageShotBlocked(m.stage, chest(p), chest(o)))) continue;
    bd = d;
    best = o;
  }
  return best;
}

function commitAttackCadence(m: MatchState, p: SimPlayer, step: AttackStep) {
  p.attackCadenceTicks = step.cadenceTicks;
  p.attackReadyTick = m.worldTick + step.cadenceTicks;
}

function tryStartCharge(m: MatchState, p: SimPlayer) {
  const ch = getChar(p.charId);
  const step = ch.charge;
  commitAttackCadence(m, p, step);
  const target = assistTarget(m, p, 3.0, Math.PI * 0.30, true);
  if (target) p.face = Math.atan2(target.pos.x - p.pos.x, target.pos.z - p.pos.z);
  startAction(
    m,
    p,
    'attack',
    {
      windup: sec(step.windup),
      active: sec(step.active),
      recovery: sec(step.recovery),
      dmg: step.dmg,
      range: step.range,
      arc: step.arc,
      radius: 0,
      kb: step.kb,
      hitstun: sec(step.hitstun),
      launch: step.launch,
      lunge: step.lunge,
      hits: 1,
      interval: 0,
      skillId: 'charge',
      aim: null,
      heavy: true,
      breaker: true,
      armor: p.charId === 'office',
    },
    4,
  );
  p.comboIndex = 0;
  p.comboWindow = 0;
}

function airChaseTarget(m: MatchState, p: SimPlayer): SimPlayer | null {
  if (!p.airFollow || m.worldTick > p.airFollow.until) return null;
  const o = m.players.find(o => o.id === p.airFollow?.target);
  if (!o?.alive || o.falling || o.invuln > 0 || !arenaOpponentVisible(m, p, o) ||
      dist(p.pos.x, p.pos.z, o.pos.x, o.pos.z) > 3.9
      || o.pos.y - groundHeight(m.stage, o.pos.x, o.pos.z) < 0.45
      || Math.abs(groundHeight(m.stage, o.pos.x, o.pos.z) - groundHeight(m.stage, p.pos.x, p.pos.z)) > 0.9
      || stageShotBlocked(m.stage, chest(p), chest(o))) return null;
  return o;
}

function trackedOpponent(m: MatchState, p: SimPlayer): SimPlayer | null {
  const mark = p.relayTarget;
  if (!mark || mark.until <= m.worldTick) return null;
  const o = getPlayer(m, mark.id);
  if (!o?.alive || o.falling || o.invuln > 0 || activeStatus(o.statuses, 'tracked', m.worldTick)?.sourceId !== p.id ||
      !bodyOverlap(p, o) || !arenaOpponentVisible(m, p, o) || stageShotBlocked(m.stage, chest(p), chest(o))) return null;
  const dx = o.pos.x - p.pos.x, dz = o.pos.z - p.pos.z;
  const distance = Math.hypot(dx, dz);
  if (distance > 4.0) return null;
  // The torso line can clear a low rail, but a chasing fighter still cannot cross it.
  const length = Math.max(0, distance - .55);
  if (length > 0 && mechanicTravel(m, p, dx / distance, dz / distance, length).moved < length - .02) return null;
  return o;
}

function basicAttackFighter(p: SimPlayer): BasicAttackFighter {
  return { id: p.id, charId: p.charId, ...p.pos, alive: p.alive, falling: p.falling, invuln: p.invuln };
}

function visibleBasicAttackLock(m: MatchState, p: SimPlayer): BasicAttackLock | undefined {
  const lock = p.alive && p.action === 'attack' ? p.act?.basicAttackLock : undefined;
  if (!lock) return undefined;
  if (lock.kind === 'monster') return playableArenaMonsters(m.world).some(mob => mob.id === lock.id && mob.active) ? lock : undefined;
  const foe = getPlayer(m, lock.id);
  return foe && arenaOpponentVisible(m, p, foe) &&
    basicAttackPlayerVisible(m.stage, basicAttackFighter(p), basicAttackFighter(foe)) ? lock : undefined;
}

function trackedAttackFollow(m: MatchState, p: SimPlayer): { target: SimPlayer; point: Vec3 } | null {
  const target = trackedOpponent(m, p);
  if (!target) return null;
  const dx = target.pos.x - p.pos.x, dz = target.pos.z - p.pos.z;
  const d = Math.hypot(dx, dz) || 1;
  const length = Math.max(0, Math.min(1.32, d - 1.32));
  const hop = mechanicTravel(m, p, dx / d, dz / d, length, true);
  return hop.moved >= length - .03 || (hop.moved > .24 && d - hop.moved < 1.72)
    ? { target, point: hop.point } : null;
}

function nextBasicAttackFollow(m: MatchState, p: SimPlayer): PlayerSnapshot['basicAttackFollow'] {
  if (!p.alive || p.falling) return undefined;
  const air = airChaseTarget(m, p);
  if (air) return { kind: 'air-bridge', targetId: air.id };
  const tracked = trackedAttackFollow(m, p);
  return tracked ? { kind: 'fetch-tag', targetId: tracked.target.id } : undefined;
}

function tryStartAttack(m: MatchState, p: SimPlayer) {
  const ch = getChar(p.charId);
  const chase = airChaseTarget(m, p);
  p.airFollow = null;
  const inChain = p.comboWindow > 0 && p.comboIndex > 0;
  const idx = inChain ? Math.min(p.comboIndex, ch.combo.length - 1) : 0;
  const step = basicAttackProfile(p.charId, idx + 1);
  commitAttackCadence(m, p, step);
  const tracked = chase ? null : trackedAttackFollow(m, p);
  const assist = tracked?.target ?? null;
  if (tracked) {
    p.pos = tracked.point;
    p.relayTarget = null;
    mechanicCue(m, p, 'fetch-tag', 'trigger', p.pos, tracked.target.id);
  }
  // Marked follow-ups are explicit skill mechanics. A plain swing selects once from its real ring.
  const selected = chase || assist ? null : findBasicAttackTarget(m.stage, basicAttackFighter(p),
    m.players.filter(o => o !== p && arenaOpponentVisible(m, p, o)).map(basicAttackFighter),
    playableArenaMonsters(m.world), step.range);
  const target = chase ?? assist ?? (selected?.kind === 'player' ? getPlayer(m, selected.id) : null);
  const point = target?.pos ?? selected;
  if (point && dist(p.pos.x, p.pos.z, point.x, point.z) > 1e-6) {
    p.face = Math.atan2(point.x - p.pos.x, point.z - p.pos.z);
  }

  const airborne = target && target.pos.y - groundHeight(m.stage, target.pos.x, target.pos.z) > 0.65
    && dist(p.pos.x, p.pos.z, target.pos.x, target.pos.z) < 3.6;
  const floor = groundHeight(m.stage, p.pos.x, p.pos.z);
  if (airborne && p.charId === 'girl' && p.pos.y - floor < 0.3) {
    p.vy = 8.4;
    p.pos.y = floor + 0.32;
  }
  if (chase) {
    p.vy = Math.max(p.vy, 8.4);
    p.pos.y = Math.max(p.pos.y, floor + 0.32);
    const dx = chase.pos.x - p.pos.x, dz = chase.pos.z - p.pos.z;
    const separation = Math.hypot(dx, dz) || 1;
    const push = Math.min(5.0, Math.max(0, (separation - 1.6) * 3.5));
    p.velX += push * dx / separation;
    p.velZ += push * dz / separation;
    ev(m, { t: 'link', src: p.id, skill: 'girl_s3' });
  }

  startAction(
    m,
    p,
    'attack',
    {
      windup: sec(step.windup),
      active: sec(step.active),
      recovery: sec(step.recovery),
      dmg: step.dmg,
      range: step.range + (chase ? 0.45 : assist ? 0.50 : 0),
      arc: step.arc,
      radius: 0,
      kb: 0,
      hitstun: 0,
      launch: 0,
      lunge: step.lunge * (chase ? 1 : 0.65),
      hits: 1,
      interval: 0,
      skillId: 'combo' + (idx + 1),
      aim: null,
      basicAttackLock: selected ? { kind: selected.kind, id: selected.id } : undefined,
      heavy: !!step.heavy,
      armor: p.charId === 'office' && p.dashing,
    },
    idx + 1,
  );
  p.comboIndex = idx + 1 >= ch.combo.length ? 0 : idx + 1;
  p.comboWindow = 0;
}

const CLEANSE_WARD_SEC = .70;
const RELAY_SHIELD_HP = 18;
const LIGHT_STEP_BOOST = .28;

function applySupportSkill(m: MatchState, p: SimPlayer, s: SkillDef, level: number) {
  if (!s.support) return;
  let amount: number | undefined;
  let durationSec: number;
  if (s.support === 'relay-shield') {
    amount = RELAY_SHIELD_HP;
    durationSec = TIMED_STATUSES.relayShield.durationSec;
    applyStatusEffect(p.statuses, 'relayShield', m.worldTick, p.id, amount);
  } else if (s.support === 'light-step') {
    amount = LIGHT_STEP_BOOST;
    durationSec = TIMED_STATUSES.lightStep.durationSec;
    applyStatusEffect(p.statuses, 'lightStep', m.worldTick, p.id, amount);
    if (level === 2) p.sprintSnareUntil = 0;
  } else {
    durationSec = CLEANSE_WARD_SEC;
    const freed = p.hitstun > 0 || p.stunT > 0 || activeStatus(p.statuses, 'frozen', m.worldTick) ||
      activeStatus(p.statuses, 'silenced', m.worldTick) || activeStatus(p.statuses, 'disarmed', m.worldTick);
    cleanseStatusEffects(p.statuses, m.worldTick, durationSec);
    p.marked = null;
    p.sprintSnareUntil = p.stunT = p.hitstun = p.slowT = p.slowMul = 0;
    p.slowImmunityUntil = Math.max(p.slowImmunityUntil, m.worldTick + sec(durationSec));
    if (level === 2 && freed && p.dodgeCharges < DODGE_MAX_CHARGES) {
      p.dodgeCharges += 1;
      if (p.dodgeCharges >= DODGE_MAX_CHARGES) p.dodgeRecharge = 0;
      amount = 1;
    }
  }
  ev(m, { t: 'support', src: p.id, kind: s.support, ...p.pos, amount, durationSec });
}

function tryStartSkill(m: MatchState, p: SimPlayer, which: 0 | 1 | 2, press: ActionPress): boolean {
  const ch = getChar(p.charId);
  const s = p.kit.skills[which];
  if (!s || p.cd[which] > 0 || (s.support === 'desk-cleanse' && !deskCleanseAllowed(m, p)) ||
      !spendMana(p, s.manaCost)) return false;
  if (!s.support) facePress(p, press);
  const linked = !s.support && p.linkT > 0;
  if (linked) {
    p.linkT = 0;
    ev(m, { t: 'link', src: p.id, skill: s.id });
  }
  const target = s.support ? null : assistTarget(m, p, s.aim ? s.range : Math.min(3.0, s.range + 0.45),
    s.aim ? Math.PI * 0.45 : Math.PI * 0.25, !s.aim);
  const data = skillData(s, ch.radius, linked);
  if (s.id === 'duo_s1') {
    // 白团先手更灵活，阿黄近身换来霸体和破防。
    const yellowLeads = p.lead === 1;
    data.breaker = s.mechanic === 'relay-shoulder' && yellowLeads;
    data.armor = s.mechanic === 'relay-shoulder' && yellowLeads;
    data.lunge *= yellowLeads ? 0.82 : 1.10;
    data.kb *= yellowLeads ? 1.20 : 0.85;
  } else if (s.id === 'duo_s3' && p.lead === 0) {
    data.lunge *= 1.30;
    data.kb *= 0.78;
  }

  if (s.aim) {
    const manual = press.aimX !== null && press.aimZ !== null
      && Number.isFinite(press.aimX) && Number.isFinite(press.aimZ);
    const desired = manual ? { x: press.aimX!, z: press.aimZ! } : target
      ? target.pos : { x: p.pos.x + Math.sin(p.face) * 5, z: p.pos.z + Math.cos(p.face) * 5 };
    data.aim = resolveSkillAim(m.stage, p.pos, s.range, desired);
    const dx = data.aim.x - p.pos.x, dz = data.aim.z - p.pos.z;
    if (Math.hypot(dx, dz) > .01) p.face = Math.atan2(dx, dz);
  } else if (s.id === 'girl_s1' && Math.hypot(press.mx, press.mz) > 0.15) {
    p.face = Math.atan2(press.mx, press.mz);
  } else if (target) {
    p.face = Math.atan2(target.pos.x - p.pos.x, target.pos.z - p.pos.z);
  }

  const kind: ActionKind = which === 0 ? 'skill1' : which === 1 ? 'skill2' : 'skill3';
  startAction(m, p, kind, data);
  p.cd[which] = sec(s.cd);
  p.lastSkill = s.id;
  ev(m, {
    t: 'cast',
    src: p.id,
    skill: s.id,
    castId: p.act?.charge.cast.id,
    mechanic: p.act?.charge.mechanic,
    aimX: s.support ? p.pos.x : data.aim ? data.aim.x : p.pos.x + Math.sin(p.face) * 3,
    aimZ: s.support ? p.pos.z : data.aim ? data.aim.z : p.pos.z + Math.cos(p.face) * 3,
    warningSec: s.id === 'office_s3' && data.aim ? (data.windup + projectileTicks(s, dist(p.pos.x, p.pos.z, data.aim.x, data.aim.z))) * DT : undefined,
    warningRadius: s.id === 'office_s3' ? s.radius : undefined,
  });
  if (s.support === 'desk-cleanse') applySupportSkill(m, p, s, p.skillLevels[which]);
  if (!s.support) {
    p.comboIndex = 0;
    p.comboWindow = 0;
  }
  return true;
}

function utilityUsable(m: MatchState, p: SimPlayer): boolean {
  if (m.phase !== 'fight' || m.cinematic || !p.alive || p.hp <= 0 || p.falling ||
      p.action === 'ult' || p.action === 'respawn' || m.worldTick < p.utilityReadyTick) return false;
  if (p.utilityId === 'cleanse') return m.worldTick >= p.ultimateControlUntil;
  if (activeStatus(p.statuses, 'frozen', m.worldTick)) return false;
  if (p.utilityId === 'heal') return p.hp < p.maxHp;
  return canAct(p) && Math.abs(p.vy) < 0.1 &&
    p.pos.y - groundHeight(m.stage, p.pos.x, p.pos.z) < 0.14;
}

/** Sweep the full travel path, not just the destination. The fighter's
 * radius plus half a sample protects against grazing a thin wall between probes. */
function blinkDestination(m: MatchState, p: SimPlayer, press: ActionPress): Vec3 | null {
  let dx = Number.isFinite(press.mx) ? press.mx : 0;
  let dz = Number.isFinite(press.mz) ? press.mz : 0;
  if (Math.hypot(dx, dz) < 0.16) {
    dx = Math.sin(p.face);
    dz = Math.cos(p.face);
  }
  const length = Math.hypot(dx, dz) || 1;
  dx /= length; dz /= length;
  const count = Math.ceil(BLINK_RANGE / 0.12);
  const step = BLINK_RANGE / count;
  const r = getChar(p.charId).radius;
  const sweepR = r + step * 0.51;
  let candidate: Vec3 | null = null;
  let previous = { ...p.pos };
  for (let i = 1; i <= count; i++) {
    const x = p.pos.x + dx * step * i, z = p.pos.z + dz * step * i;
    const y = groundHeight(m.stage, x, z);
    if (stageEdgeContact(m.stage, x, z, r + 0.12) ||
        m.stage.barriers.some(b => barrierContact(x, z, sweepR, b)) ||
        Math.abs(y - previous.y) > 0.22 ||
        stageShotBlocked(m.stage, { ...previous, y: previous.y + 0.26 }, { x, y: y + 0.26, z }) ||
        m.players.some(o => o !== p && o.alive && Math.abs(o.pos.y - y) < 1.1 &&
          dist(x, z, o.pos.x, o.pos.z) <= sweepR + getChar(o.charId).radius)) break;
    previous = { x, y, z };
    if (i * step >= 0.35) candidate = previous;
  }
  return candidate;
}

function tryUtility(m: MatchState, p: SimPlayer, press: ActionPress): boolean {
  if (!utilityUsable(m, p)) return false;
  const from = { ...p.pos };
  let amount: number | undefined;
  if (p.utilityId === 'blink') {
    const dest = blinkDestination(m, p, press);
    if (!dest) return false;
    p.pos = dest;
    p.face = Math.atan2(p.pos.x - from.x, p.pos.z - from.z);
    p.velX = p.velZ = p.vy = 0;
    p.moveX = p.moveZ = 0;
    p.action = 'idle';
    p.dashing = p.guarding = false;
  } else if (p.utilityId === 'cleanse') {
    cleanseStatusEffects(p.statuses, m.worldTick, CLEANSE_CONTROL_IMMUNITY_SEC);
    p.marked = null;
    p.sprintSnareUntil = 0;
    p.stunT = 0;
    p.hitstun = 0;
    p.slowT = 0;
    p.slowMul = 0;
    p.slowImmunityUntil = Math.max(p.slowImmunityUntil, m.worldTick + sec(CLEANSE_SLOW_IMMUNITY_SEC));
    if (p.action === 'hit' || p.action === 'stun') {
      p.action = 'idle';
      p.actT = 0;
      p.actDur = 0;
    }
  } else {
    amount = Math.min(p.maxHp - p.hp, Math.max(1, Math.round(p.maxHp * UTILITY_HEAL_FRACTION)));
    p.hp += amount;
  }
  p.utilityReadyTick = m.worldTick + sec(getUtility(p.utilityId).cooldownSec);
  p.input.discard('utility');
  ev(m, { t: 'utility', src: p.id, utilityId: p.utilityId, fromX: from.x, fromY: from.y, fromZ: from.z,
    x: p.pos.x, y: p.pos.y, z: p.pos.z, amount });
  return true;
}

function tryStartDodge(m: MatchState, p: SimPlayer, press: ActionPress) {
  if (p.dodgeCharges <= 0) return;
  let dx = press.mx;
  let dz = press.mz;
  if (Math.hypot(dx, dz) < 0.2) {
    dx = -Math.sin(p.face);
    dz = -Math.cos(p.face);
  }
  const len = Math.hypot(dx, dz) || 1;
  p.dodgeCharges -= 1;
  if (p.dodgeRecharge <= 0) p.dodgeRecharge = sec(DODGE_RECHARGE_SEC);
  p.action = 'dodge';
  p.actT = 0;
  p.actDur = sec(0.28);
  p.act = null;
  p.face = Math.atan2(dx / len, dz / len);
  p.velX = (dx / len) * 15.8;
  p.velZ = (dz / len) * 15.8;
  p.invuln = sec(0.26);
  p.perfectT = 8;
  if (p.airBrakeUntil > m.worldTick) {
    const floor = groundHeight(m.stage, p.pos.x, p.pos.z);
    if (p.pos.y > floor + .08) {
      p.pos.y = floor;
      p.vy = 0;
      mechanicCue(m, p, 'air-brake', 'trigger');
    }
    p.airBrakeUntil = 0;
  }
  p.hitstun = 0;
  p.comboIndex = 0;
  ev(m, { t: 'dodge', src: p.id, perfect: false });
}

function tryStartUlt(m: MatchState, p: SimPlayer): boolean {
  const ult = p.kit.ult;
  if (p.energy < ULT_COST || !spendMana(p, ult.manaCost)) return false;
  if (p.skillLevels[3] === 2) {
    p.slowT = 0;
    p.slowMul = 0;
    p.slowImmunityUntil = m.worldTick + sec(0.65);
  }
  const target = nearestEnemy(m, p, 14);
  if (target) p.face = Math.atan2(target.pos.x - p.pos.x, target.pos.z - p.pos.z);
  startAction(m, p, 'ult', { ...ultData(ult), lockedTarget: target?.id });
  p.energy = 0;
  p.comboIndex = 0;
  p.comboWindow = 0;
  p.invuln = sec(0.55);
  p.falling = false;
  m.cinematic = { ownerId: p.id, charId: p.charId, skill: ult.id,
    framesLeft: ULTIMATE_CINEMATIC_FRAMES, totalFrames: ULTIMATE_CINEMATIC_FRAMES };
  ev(m, { t: 'ult', src: p.id, castId: p.act?.charge.cast.id, skill: ult.id });
  return true;
}

/** Commit at the tick boundary before anyone moves, ages a clock or resolves a hit. */
function beginUltimateCinematic(m: MatchState): boolean {
  if (m.players.some(p => p.action === 'ult')) return false;
  const inputTick = m.worldTick + 1; // Same expiry boundary as other actions.
  for (let offset = 0; offset < m.players.length; offset++) {
    const p = m.players[(m.worldTick + offset) % m.players.length];
    if (!p.alive || p.hitstun > 0 || p.stunT > 0 || p.energy < ULT_COST || !hasMana(p, p.kit.ult.manaCost) ||
        activeStatus(p.statuses, 'frozen', inputTick) || activeStatus(p.statuses, 'silenced', inputTick)) continue;
    if (p.dodgeCharges > 0 && canDodgeCancel(p) && p.input.ready('dodge', inputTick)) continue;
    if (!canAct(p) && !canLinkSkill(p)) continue;
    const press = p.input.take('ult', inputTick);
    if (!press || !tryStartUlt(m, p)) continue;
    p.actionSeq = press.seq;
    return true;
  }
  return false;
}

function meleeCheck(m: MatchState, p: SimPlayer, a: ActiveAction) {
  const basic = isBasicAttack(a.skillId);
  a.charge.cast.released = true;
  a.charge.cast.lastPoint = { ...p.pos };
  revealArenaPlayer(m.world,p.id,m.worldTick);
  for (const o of m.players) {
    if (o.id === p.id || !o.alive || (a.charge.mechanic === 'chaser-bounds' && o.id !== a.lockedTarget)) continue;
    const d = dist(p.pos.x, p.pos.z, o.pos.x, o.pos.z);
    const radius = getChar(o.charId).radius;
    if (basic ? !withinBasicAttackReach(p.pos, o.pos, a.range, radius) : d > a.range + radius) continue;
    const ang = Math.atan2(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
    const diff = Math.abs(wrapAngle(ang - p.face));
    if (a.arc < 360 && diff > (a.arc * Math.PI) / 360) continue;
    if (!bodyOverlap(p, o) || stageShotBlocked(m.stage, chest(p), chest(o))) continue;
    if (a.hits === 1) {
      if (a.hitIds.has(o.id)) continue;
      a.hitIds.add(o.id);
    }
    const dirX = d < 0.01 ? Math.sin(p.face) : (o.pos.x - p.pos.x) / d;
    const dirZ = d < 0.01 ? Math.cos(p.face) : (o.pos.z - p.pos.z) / d;
    const coffeeBreaker = a.charge.mechanic === 'pool-grinder' &&
      m.zones.some(z => z.owner === p.id && z.mechanic === 'coffee-field' && inZone(m, z, o));
    const vortex = a.charge.mechanic === 'crowd-vortex';
    const lastVortex = vortex && a.hitCount >= a.hits;
    const pull = !lastVortex && (vortex || a.charge.mechanic === 'boundary-sweep') && d > 0.72;
    const knockback = lastVortex ? a.kb * 1.65 : pull ? a.kb * .72 : a.kb;
    const beforeHp = o.hp;
    const wasGuarding = o.action === 'guard';
    applyHit(m, p, o, a.dmg, knockback, a.hitstun, lastVortex ? 6.1 : a.launch, a.heavy, a.skillId,
      pull ? -dirX : dirX, pull ? -dirZ : dirZ, a.charge, a.breaker || coffeeBreaker);
    if (lastVortex && o.hp < beforeHp) mechanicCue(m, p, 'crowd-vortex', 'trigger', o.pos, o.id);
    if (coffeeBreaker && wasGuarding && o.stunT > 0) mechanicCue(m, p, 'pool-grinder', 'trigger', o.pos, o.id);
  }
  for (const mob of playableArenaMonsters(m.world)) {
    const key=':arena:'+mob.id;
    if (!mob.active || (a.hits===1 && a.hitIds.has(key)) || a.charge.mechanic==='chaser-bounds') continue;
    const d=dist(p.pos.x,p.pos.z,mob.x,mob.z), ang=Math.atan2(mob.x-p.pos.x,mob.z-p.pos.z);
    if ((basic ? !withinBasicAttackReach(p.pos, mob, a.range, mob.r) : d > a.range + mob.r) ||
        (a.arc<360 && Math.abs(wrapAngle(ang-p.face))>a.arc*Math.PI/360) ||
        Math.abs(p.pos.y-mob.y)>1.0 || stageShotBlocked(m.stage,chest(p),{x:mob.x,y:mob.y+.8,z:mob.z})) continue;
    if (hitMatchMonster(m,p,mob,a.dmg,a.charge)) a.hitIds.add(key);
  }
}

function feedArenaCue(m: MatchState, cue: ArenaCue) {
  ev(m,{t:'arena',...cue});
}

function hitMatchMonster(m: MatchState, src: SimPlayer, mob: ArenaMonsterSnapshot, dmg: number, charge: ChargeBudget) {
  const hit=hitArenaMonster(m.world,m.worldTick,src,mob,dmg,cue=>feedArenaCue(m,cue));
  if (hit) reportOutcome(m,charge.cast,'hit',':arena:'+mob.id,{x:mob.x,y:mob.y,z:mob.z});
  return hit;
}

function projectileTicks(s: SkillDef, distance: number) {
  return sec(Math.max(s.id === 'office_s3' ? 0.66 : 0.22, distance / s.projSpeed));
}

function strikeProjectile(m: MatchState, pr: Proj, o: SimPlayer, launch: number) {
  const owner = m.players.find((p) => p.id === pr.owner);
  if (!owner) return;
  const dx = o.pos.x - pr.x, dz = o.pos.z - pr.z;
  const length = Math.hypot(dx, dz);
  const flightLength = Math.hypot(pr.tx - pr.sx, pr.tz - pr.sz) || 1;
  applyHit(m, owner, o, pr.dmg, pr.kb, pr.hitstun, launch, true, pr.skillId,
    length < 0.06 ? (pr.tx - pr.sx) / flightLength : dx / length,
    length < 0.06 ? (pr.tz - pr.sz) / flightLength : dz / length, pr.charge, false, true, pr.returning ? 'returning' : undefined);
}

function spawnSkill(m: MatchState, p: SimPlayer, a: ActiveAction) {
  const s = a.skill;
  if (!s) return;
  if (s.support) {
    // Desk cleanse must release at commit so it can break the blocking status.
    if (s.support !== 'desk-cleanse') applySupportSkill(m, p, s, a.charge.level);
    return;
  }
  a.charge.cast.released = true;
  revealArenaPlayer(m.world,p.id,m.worldTick);
  if (s.kind === 'projectile') {
    const tx = a.aim ? a.aim.x : p.pos.x + Math.sin(p.face) * 6;
    const tz = a.aim ? a.aim.z : p.pos.z + Math.cos(p.face) * 6;
    const d = dist(p.pos.x, p.pos.z, tx, tz);
    const kind = s.fxKind ?? (p.charId === 'duo' ? (p.lead === 0 ? 'cat' : 'dog') : p.charId === 'office' ? 'coffee' : 'bag');
    const start = chest(p);
    m.projs.push({
      id: m.nextId++,
      kind,
      owner: p.id,
      sx: start.x,
      sz: start.z,
      sy: start.y,
      tx,
      tz,
      ty: groundHeight(m.stage, tx, tz) + 0.55,
      lob: s.id === 'office_s3',
      returnTo: a.charge.mechanic === 'returning-pet' ? { ...start } : undefined,
      x: start.x,
      y: start.y,
      z: start.z,
      t: 0,
      dur: projectileTicks(s, d),
      radius: s.radius,
      dmg: a.dmg,
      kb: a.kb,
      hitstun: a.hitstun,
      skillId: a.skillId,
      charge: a.charge,
      done: false,
    });
  } else if (s.kind === 'zone') {
    const tx = a.aim ? a.aim.x : p.pos.x + Math.sin(p.face) * 3.5;
    const tz = a.aim ? a.aim.z : p.pos.z + Math.cos(p.face) * 3.5;
    a.charge.cast.lastPoint = { x: tx, y: groundHeight(m.stage, tx, tz) + 0.30, z: tz };
    const vacuum = a.charge.mechanic === 'coffee-vacuum';
    const delay = vacuum ? .43 : undefined;
    mechanicCue(m, p, vacuum ? 'coffee-vacuum' : 'coffee-field', 'field', a.charge.cast.lastPoint,
      undefined, s.radius, delay ?? s.slowDur);
    m.zones.push({
      id: m.nextId++,
      kind: 'coffee',
      owner: p.id,
      x: tx,
      z: tz,
      y: groundHeight(m.stage, tx, tz),
      r: s.radius,
      t: 0,
      dur: sec(vacuum ? .76 : (s.slowDur || 3.2)),
      mechanic: a.charge.mechanic,
      pulseAt: delay !== undefined ? sec(delay) : undefined,
      dmg: a.dmg,
      kb: a.kb,
      hitstun: a.hitstun,
      skillId: a.skillId,
      charge: a.charge,
      slow: vacuum ? 0 : s.slow,
      hitIds: new Set(),
    });
  }
}

function stepProjectiles(m: MatchState) {
  for (const pr of m.projs) {
    if (pr.done) continue;
    pr.t += 1;
    const k = Math.min(1, pr.t / pr.dur);
    const from = { x: pr.x, z: pr.z, y: pr.y };
    const to = { x: pr.sx + (pr.tx - pr.sx) * k, z: pr.sz + (pr.tz - pr.sz) * k,
      y: pr.sy + (pr.ty - pr.sy) * k + (pr.lob ? Math.sin(Math.PI * k) * 2.5 : 0) };
    let direct: SimPlayer | null = null;
    let first = Infinity;
    if (!pr.lob) {
      const dx = to.x - from.x, dz = to.z - from.z;
      const denom = dx * dx + dz * dz || 1;
      for (const o of m.players) {
        if (o.id === pr.owner || !o.alive || o.id === pr.ignoreTarget) continue;
        const f = Math.max(0, Math.min(1, ((o.pos.x - from.x) * dx + (o.pos.z - from.z) * dz) / denom));
        if (f >= first) continue;
        const at = { x: from.x + dx * f, z: from.z + dz * f, y: from.y + (to.y - from.y) * f };
        const def = getChar(o.charId);
        if (dist(at.x, at.z, o.pos.x, o.pos.z) > pr.radius + def.radius
            || at.y < o.pos.y - 0.12 || at.y > o.pos.y + def.height + 0.17
            || stageShotBlocked(m.stage, from, at)) continue;
        first = f;
        direct = o;
      }
    }
    const mobHit=pr.lob ? undefined : monsterSweep(m.world,from,to,pr.radius,first,pr.ignoreMonster);
    if (mobHit) { first=mobHit.time; direct=null; }
    const blocked = !direct && !mobHit && stageShotBlocked(m.stage, from, to);
    const f = direct || mobHit ? first : blocked ? 0 : 1;
    pr.x = from.x + (to.x - from.x) * f;
    pr.y = from.y + (to.y - from.y) * f;
    pr.z = from.z + (to.z - from.z) * f;
    if (direct) strikeProjectile(m, pr, direct, 1.4);
    if (pr.lob && !blocked && k >= 1) {
      const center = { x: pr.x, y: pr.ty - 0.18, z: pr.z };
      for (const o of m.players) {
        if (o.id === pr.owner || !o.alive || dist(pr.x, pr.z, o.pos.x, o.pos.z) > pr.radius + getChar(o.charId).radius
            || Math.abs(o.pos.y - (pr.ty - 0.55)) > 0.95 || stageShotBlocked(m.stage, center, chest(o))) continue;
        strikeProjectile(m, pr, o, 2.6);
      }
    }
    const owner=getPlayer(m,pr.owner);
    if (owner && mobHit) hitMatchMonster(m,owner,mobHit.monster,pr.dmg,pr.charge);
    if (owner && pr.lob && !blocked && k>=1) {
      const center={x:pr.x,y:pr.ty-.18,z:pr.z};
      for (const mob of playableArenaMonsters(m.world)) {
        if (mob.active && dist(pr.x,pr.z,mob.x,mob.z)<=pr.radius+mob.r &&
            Math.abs(mob.y-(pr.ty-.55))<=.95 && !stageShotBlocked(m.stage,center,{x:mob.x,y:mob.y+.6,z:mob.z})) {
          hitMatchMonster(m,owner,mob,pr.dmg,pr.charge);
        }
      }
    }
    if (direct || mobHit || blocked || k >= 1) {
      if (owner && pr.returnTo && !pr.returning && !blocked) {
        const distance = dist(pr.x, pr.z, pr.returnTo.x, pr.returnTo.z);
        if (distance > 0.38) {
          pr.returning = true;
          pr.ignoreTarget = direct?.id;
          pr.ignoreMonster = mobHit?.monster.id;
          pr.sx = pr.x; pr.sy = pr.y; pr.sz = pr.z;
          pr.tx = pr.returnTo.x; pr.ty = pr.returnTo.y; pr.tz = pr.returnTo.z;
          pr.dur = sec(Math.max(.18, distance / 16));
          pr.t = 0;
          mechanicCue(m, owner, 'returning-pet', 'trigger', { x: pr.x, y: pr.y, z: pr.z });
          continue;
        }
      }
      pr.done = true;
      pr.charge.cast.lastPoint = { x: pr.x, y: pr.y, z: pr.z };
      const aftershockRadius = pr.lob && !blocked ? skillAftershockRadius(pr.charge.mechanic, pr.radius) : undefined;
      if (owner && aftershockRadius !== undefined) {
        const y = groundHeight(m.stage, pr.x, pr.z), r = aftershockRadius;
        m.zones.push({ id: m.nextId++, kind: 'coffee', owner: owner.id, x: pr.x, y, z: pr.z, r,
          t: 0, dur: sec(.83), pulseAt: sec(.60), mechanic: 'lob-aftershock', dmg: Math.max(2, Math.round(pr.dmg * .43)),
          kb: 4, hitstun: sec(.22), skillId: pr.skillId, charge: pr.charge, slow: 0, hitIds: new Set() });
        mechanicCue(m, owner, 'lob-aftershock', 'field', { x: pr.x, y, z: pr.z }, undefined, r, .60);
      }
      ev(m, { t: 'boom', x: pr.x, y: pr.y, z: pr.z, r: blocked ? 0.45 : pr.radius, kind: pr.kind });
    }
  }
  m.projs = m.projs.filter((p) => !p.done);
  for (const z of m.zones) z.t += 1;
  m.zones = m.zones.filter((z) => z.t < z.dur);
}

function inZone(m: MatchState, z: Zone, p: SimPlayer) {
  return Math.abs(p.pos.y - z.y) <= 0.8 && dist(z.x, z.z, p.pos.x, p.pos.z) <= z.r + getChar(p.charId).radius
    && !stageShotBlocked(m.stage, { x: z.x, y: z.y + 0.30, z: z.z }, chest(p));
}

function stepZones(m: MatchState) {
  for (const z of m.zones) {
    const owner = m.players.find((p) => p.id === z.owner);
    if (z.pulseAt !== undefined) {
      if (z.t !== z.pulseAt) continue;
      if (owner && z.mechanic) mechanicCue(m, owner, z.mechanic, 'trigger', { x: z.x, y: z.y, z: z.z }, undefined, z.r);
    }
    if (owner) for (const mob of playableArenaMonsters(m.world)) {
      const key=':arena:'+mob.id;
      if (mob.active && !z.hitIds.has(key) && dist(z.x,z.z,mob.x,mob.z)<=z.r+mob.r &&
          Math.abs(mob.y-z.y)<=.8 && !stageShotBlocked(m.stage,{x:z.x,y:z.y+.3,z:z.z},{x:mob.x,y:mob.y+.6,z:mob.z})) {
        z.hitIds.add(key);
        hitMatchMonster(m,owner,mob,z.dmg,z.charge);
      }
    }
    for (const o of m.players) {
      if (o.id === z.owner || !o.alive) continue;
      if (!inZone(m, z, o)) continue;
      const d = dist(z.x, z.z, o.pos.x, o.pos.z);
      if (z.slow > 0 && m.worldTick >= o.slowImmunityUntil) {
        o.slowT = Math.max(o.slowT, sec(0.35));
        o.slowMul = z.slow;
      }
      if (owner && !z.hitIds.has(o.id)) {
        z.hitIds.add(o.id);
        const dirX = d < 0.01 ? 0 : (o.pos.x - z.x) / d;
        const dirZ = d < 0.01 ? 1 : (o.pos.z - z.z) / d;
        const pull = z.mechanic === 'coffee-vacuum' && d > .27;
        applyHit(m, owner, o, z.dmg, z.kb, z.hitstun, 0, false, z.skillId,
          pull ? -dirX : dirX, pull ? -dirZ : dirZ, z.charge, false, false, z.mechanic === 'lob-aftershock' ? 'aftershock' : undefined);
      }
    }
  }
}

/**
 * 统一的「边动边打」移速系数（客户端预测与服务端权威模拟共用，彻底杜绝拉回与冲突）：
 * - 常规移动：1.0
 * - 普攻：0.68（可顺滑走A，不僵直）
 * - 持续旋转类技能（转椅大风车、拆家龙卷风）：0.78；火箭只沿朝向冲刺
 * - 重型前摇/抛掷/突进技能（铁山靠、抛猫、泼咖啡、滑铲、甩包）：前摇与释放期 0（专注技能位移，不与摇杆抢控），进入后摇推摇杆立刻取消后摇
 */
export function moveSpeedFactor(action: ActionKind, skill: string): number {
  if (action === 'idle' || action === 'run' || action === 'dash') return 1;
  if (action === 'attack') return 0.68;
  if (skill === 'support_light_step') return 0.90;
  if (skill === 'office_s1' || skill === 'duo_ult') return 0.78;
  return 0;
}

export function dashSpeedMultiplier(charId: CharId): number {
  return charId === 'office' ? 1.55 : 1.38;
}

function physics(m: MatchState, p: SimPlayer) {
  const previousFloor = groundHeight(m.stage, p.pos.x, p.pos.z);
  const grounded = p.pos.y <= previousFloor + 0.02 && p.vy === 0;
  const slow = p.slowT > 0 ? 1 - p.slowMul : 1;
  if (p.hitstun <= 0 && p.alive) {
    const ch = getChar(p.charId);
    const hasMove = Math.abs(p.moveX) > 0.05 || Math.abs(p.moveZ) > 0.05;
    const isFree = p.action === 'idle' || p.action === 'run' || p.action === 'dash';
    const moveFactor = moveSpeedFactor(p.action, p.act?.skillId ?? '');

    if (moveFactor > 0 && hasMove) {
      const boost = activeStatus(p.statuses, 'lightStep', m.worldTick)?.strength ?? 0;
      let speed = ch.speed * slow * moveFactor * (1 + boost);
      if (isFree && p.dashing) speed *= dashSpeedMultiplier(p.charId);
      p.pos.x += p.moveX * speed * DT;
      p.pos.z += p.moveZ * speed * DT;
      if (isFree) {
        p.action = p.dashing ? 'dash' : 'run';
        p.drifting = p.dashing && p.charId === 'office';
        const want = Math.atan2(p.moveX, p.moveZ);
        p.face = p.face + wrapAngle(want - p.face) * 0.55;
        p.trailT += 1;
      }
    } else if (isFree) {
      p.action = 'idle';
      p.drifting = false;
      p.trailT = Math.max(0, p.trailT - 2);
    }
  } else if (p.action === 'dodge') {
    p.pos.x += p.velX * DT;
    p.pos.z += p.velZ * DT;
    p.velX *= 0.84;
    p.velZ *= 0.84;
    p.trailT += 2;
  }

  p.pos.x += p.velX * DT;
  p.pos.z += p.velZ * DT;
  const decay = Math.exp(-7 * DT);
  p.velX *= decay;
  p.velZ *= decay;
  if (Math.abs(p.velX) < 0.02) p.velX = 0;
  if (Math.abs(p.velZ) < 0.02) p.velZ = 0;

  const chBound = getChar(p.charId);
  const edge = stageEdgeContact(m.stage, p.pos.x, p.pos.z, chBound.radius + 0.12);
  if (edge && p.alive) {
    const kbMag = Math.hypot(p.velX, p.velZ);
    if (kbMag >= RINGOUT_KB && p.bouncedCd <= 0) {
      ev(m, { t: 'fence', x: edge.edgeX, z: edge.edgeZ, angle: Math.atan2(edge.edgeX, edge.edgeZ) });
      knockOut(m, p, p.lastHitBy, true);
      return;
    }
    p.pos.x = edge.x;
    p.pos.z = edge.z;
    const { nx, nz } = edge;
    const vn = p.velX * nx + p.velZ * nz;
    if (vn > 1.2 && p.bouncedCd <= 0) {
      p.velX -= 1.7 * vn * nx;
      p.velZ -= 1.7 * vn * nz;
      p.bouncedCd = 9;
      ev(m, { t: 'bounce', src: p.id, x: p.pos.x, z: p.pos.z });
    } else if (vn > 0) {
      p.velX -= vn * nx;
      p.velZ -= vn * nz;
    }
  }
  const floor = groundHeight(m.stage, p.pos.x, p.pos.z);
  if (grounded) {
    p.pos.y = floor;
  } else {
    p.vy += GRAVITY * DT;
    p.pos.y += p.vy * DT;
    if (p.pos.y <= floor) {
      p.pos.y = floor;
      if (p.vy < -8 && p.action !== 'ult') p.hitstun = Math.max(p.hitstun, sec(0.14));
      p.vy = 0;
    }
  }
}

/** 角色之间硬碰撞推开（防止互相穿进对方身体） */
function resolvePlayerCollisions(m: MatchState) {
  const ps = m.players;
  separateFighters(m.stage, ps.filter(p => p.alive && !p.falling).map(p => {
    const d = getChar(p.charId);
    return { pos: p.pos, radius: d.radius, height: d.height };
  }));
  for (let iter = 0; iter < 2; iter += 1) {
    // 推开后处理场地实体掩体障碍物（可绕柱拉扯，高速撞击触发反弹）
    for (const p of ps) {
      if (!p.alive) continue;
      const pr = getChar(p.charId).radius;
      for (const ob of m.stage.barriers) {
        const hit = barrierContact(p.pos.x, p.pos.z, pr, ob);
        if (hit) {
          const { nx, nz } = hit;
          p.pos.x = hit.x;
          p.pos.z = hit.z;
          const vn = p.velX * nx + p.velZ * nz;
          if (vn < -3.5 && p.bouncedCd <= 0) {
            p.velX -= 1.65 * vn * nx;
            p.velZ -= 1.65 * vn * nz;
            p.bouncedCd = 10;
            ev(m, { t: 'bounce', src: p.id, x: p.pos.x, z: p.pos.z });
          } else if (vn < 0) {
            p.velX -= vn * nx;
            p.velZ -= vn * nz;
          }
        }
      }
      const edge = stageEdgeContact(m.stage, p.pos.x, p.pos.z, pr + 0.12);
      if (edge) { p.pos.x = edge.x; p.pos.z = edge.z; }
      const floor = groundHeight(m.stage, p.pos.x, p.pos.z);
      if (p.vy === 0 || p.pos.y < floor) p.pos.y = floor;
    }
  }
}

/** 场地机关：弹簧跳板 + 能量回血咖啡球 */
function stepArenaInteractives(m: MatchState) {
  // 弹簧跳板：落地踩上立刻高跳 + 向前加速，可打空中连招或极限拉扯
  for (const p of m.players) {
    const floor = groundHeight(m.stage, p.pos.x, p.pos.z);
    if (!p.alive || p.pos.y > floor + 0.35 || p.padCd > 0) continue;
    for (const pad of m.stage.pads) {
      if (dist(p.pos.x, p.pos.z, pad.x, pad.z) <= pad.r) {
        p.vy = 11.4;
        p.pos.y = floor + 0.08;
        const hasMove = Math.hypot(p.moveX, p.moveZ) > 0.15;
        const dx = hasMove ? p.moveX : Math.sin(p.face);
        const dz = hasMove ? p.moveZ : Math.cos(p.face);
        const dl = Math.hypot(dx, dz) || 1;
        p.velX += (dx / dl) * 5.6;
        p.velZ += (dz / dl) * 5.6;
        p.padCd = sec(0.9);
        ev(m, { t: 'pad', src: p.id, x: pad.x, z: pad.z });
        break;
      }
    }
  }

  // 能量咖啡补给球：抢到立刻回血 +22 & 充能 +25
  for (const b of m.boosts) {
    if (!b.active) {
      b.cd -= 1;
      if (b.cd <= 0) b.active = true;
      continue;
    }
    for (const p of m.players) {
      if (!p.alive) continue;
      if (dist(p.pos.x, p.pos.z, b.x, b.z) <= b.r + getChar(p.charId).radius * 0.7) {
        b.active = false;
        b.cd = sec(BOOST_RESPAWN_SEC);
        p.hp = Math.min(p.maxHp, p.hp + 22);
        p.shield = Math.min(SHIELD_MAX, p.shield + 35);
        ev(m, { t: 'boost', src: p.id, x: b.x, z: b.z });
        break;
      }
    }
  }
}

function eligiblePerch(m: MatchState, p: SimPlayer) {
  const a = p.returnAnchor;
  if (!a || a.until <= m.worldTick || !p.alive || p.falling || p.hitstun > 0 || p.stunT > 0 ||
      activeStatus(p.statuses, 'frozen', m.worldTick) || activeStatus(p.statuses, 'silenced', m.worldTick) ||
      !(canAct(p) || (p.act?.charge.mechanic === 'landing-perch' && p.act.phase === 'recover'))) return null;
  const dx = a.point.x - p.pos.x, dz = a.point.z - p.pos.z;
  const d = Math.hypot(dx, dz);
  const fromFloor = groundHeight(m.stage, p.pos.x, p.pos.z);
  return d >= .32 && d <= 4.7 && p.pos.y - fromFloor <= .22 ? { a, dx, dz, d } : null;
}

function tryPerchReturn(m: MatchState, p: SimPlayer): boolean {
  const candidate = eligiblePerch(m, p);
  if (!candidate || !p.input.take('s3', m.worldTick)) return false;
  const { dx, dz, d } = candidate;
  const travel = mechanicTravel(m, p, dx / d, dz / d, d, true);
  if (travel.moved < d - .01) return false;
  p.pos = travel.point;
  p.returnAnchor = null;
  p.velX = p.velZ = p.vy = 0;
  p.moveX = p.moveZ = 0;
  p.dashing = false;
  p.act = null;
  p.action = 'idle';
  p.actT = p.actDur = 0;
  mechanicCue(m, p, 'landing-perch', 'trigger');
  return true;
}

function mechanicOpportunity(
  m: MatchState, p: SimPlayer, follow: PlayerSnapshot['basicAttackFollow'],
): PlayerSnapshot['mechanicReady'] {
  if (!p.alive || p.falling) return undefined;
  const perch = eligiblePerch(m, p);
  if (perch) {
    return { id: 'landing-perch', remainingSec: (perch.a.until - m.worldTick) / TICK_RATE, ...perch.a.point };
  }
  if (p.airBrakeUntil > m.worldTick) return { id: 'air-brake', remainingSec: (p.airBrakeUntil - m.worldTick) / TICK_RATE };
  if (p.airFollow && p.airFollow.until > m.worldTick) {
    return { id: 'air-bridge', remainingSec: (p.airFollow.until - m.worldTick) / TICK_RATE };
  }
  const tracked = follow?.kind === 'fetch-tag' ? getPlayer(m, follow.targetId) : null;
  if (tracked && p.relayTarget) {
    return { id: 'fetch-tag', remainingSec: (p.relayTarget.until - m.worldTick) / TICK_RATE, ...tracked.pos };
  }
  return undefined;
}

function canDodgeCancel(p: SimPlayer) {
  if (p.action === 'dodge' || p.action === 'ult') return false;
  return p.action !== 'skill1' || p.act?.phase !== 'recover'
    || (p.act.charge.level === 2 && p.act.charge.connected);
}

function stepAction(m: MatchState, p: SimPlayer) {
  if (!p.act) {
    if (p.action === 'dodge' || p.action === 'respawn') {
      p.actT += 1;
      if (p.actT >= p.actDur) {
        p.action = 'idle';
        p.actT = 0;
        p.actDur = 0;
      }
    }
    return;
  }
  const a = p.act;
  p.actT += 1;
  a.t += 1;

  if (a.phase === 'windup') {
    lungeStep(p);
    if (a.t >= a.windup) {
      a.phase = 'active';
      a.t = 0;
    }
    return;
  }

  if (a.phase === 'active') {
    const id = a.charge.mechanic;
    if (id === 'rocket-lane') {
      if (Math.hypot(p.moveX, p.moveZ) > .3) {
        const steer = wrapAngle(Math.atan2(p.moveX, p.moveZ) - p.face);
        p.face += Math.max(-.06, Math.min(.06, steer));
      }
      const step = a.lunge * DT;
      const move = mechanicTravel(m, p, Math.sin(p.face), Math.cos(p.face), step);
      p.pos = move.point;
      if (move.moved < step - .02) {
        p.velX = p.velZ = 0;
        p.actT = a.windup + a.active;
        a.phase = 'recover'; a.t = 0;
        mechanicCue(m, p, 'rocket-lane', 'trigger');
        return;
      }
    } else if (id !== 'chaser-bounds') {
      lungeStep(p);
    }
    if (id === 'air-brake' && a.t === 1) {
      p.vy = Math.max(p.vy, 6.4);
      p.pos.y = Math.max(p.pos.y, groundHeight(m.stage, p.pos.x, p.pos.z) + .05);
    }
    if (a.delivery !== 'melee') {
      if (a.t === 1) spawnSkill(m, p, a);
      if (a.t >= a.active) { a.phase = 'recover'; a.t = 0; }
      return;
    }
    if (a.kind === 'ult') {
      if (a.t >= 6 && (a.t - 6) % Math.max(1, a.interval) === 0 && a.hitCount < a.hits) {
        a.hitCount += 1;
        if (id === 'chaser-bounds') {
          const target = a.lockedTarget && getPlayer(m, a.lockedTarget);
          if (!target || !target.alive || dist(p.pos.x, p.pos.z, target.pos.x, target.pos.z) > 5.5 ||
              stageShotBlocked(m.stage, chest(p), chest(target))) {
            a.lockedTarget = undefined;
          } else {
            const dx = target.pos.x - p.pos.x, dz = target.pos.z - p.pos.z;
            const d = Math.hypot(dx, dz) || 1;
            const move = mechanicTravel(m, p, dx / d, dz / d, Math.min(Math.max(d - 1.18, 0), 1.6), true);
            p.pos = move.point;
            p.face = Math.atan2(dx, dz);
            if (move.moved > .22) mechanicCue(m, p, 'chaser-bounds', 'trigger', p.pos, target.id);
          }
        }
        meleeCheck(m, p, a);
      }
    } else if (a.hits > 1 && a.interval > 0) {
      if (a.t % a.interval === 0 && a.hitCount < a.hits) {
        a.hitCount += 1;
        meleeCheck(m, p, a);
      }
    } else {
      meleeCheck(m, p, a);
    }

    if (a.t >= a.active) {
      a.phase = 'recover';
      a.t = 0;
      if (id === 'landing-perch') {
        const point = a.charge.origin;
        p.returnAnchor = { point, until: m.worldTick + sec(.9) };
        mechanicCue(m, p, 'landing-perch', 'armed', point, undefined, undefined, .9);
      }
    }
    return;
  }

  if (a.kind === 'attack' && a.t >= Math.max(2, a.recovery * 0.35)) {
    p.comboWindow = 12;
  }
  // 后摇阶段推摇杆可直接「移动取消后摇」，手感丝滑不卡顿
  const moveCancel = a.phase === 'recover' && a.t >= 2 && (Math.abs(p.moveX) > 0.15 || Math.abs(p.moveZ) > 0.15);
  if (a.t >= a.recovery || moveCancel) {
    p.action = 'idle';
    p.act = null;
    p.actT = 0;
    p.actDur = 0;
    if (a.kind === 'attack') p.comboWindow = 14;
  }
}

export function stepMatch(m: MatchState): Snapshot {
  m.tick += 1;
  const eventsStart = m.events.length;

  if (m.phase === 'countdown') {
    if (m.tick >= COUNTDOWN * TICK_RATE + 4) m.phase = 'fight';
    for (const p of m.players) {
      const foe = nearestEnemy(m, p);
      if (foe) {
        const want = Math.atan2(foe.pos.x - p.pos.x, foe.pos.z - p.pos.z);
        p.face += wrapAngle(want - p.face) * 0.12;
      }
    }
    m.timeLeftTicks = sec(m.rules.durationSec);
    return buildSnapshot(m, eventsStart);
  }

  if (m.phase === 'ended') return buildSnapshot(m, eventsStart);
  if (m.cinematic) {
    const left = m.cinematic.framesLeft - 1;
    m.cinematic = left > 0 ? { ...m.cinematic, framesLeft: left } : null;
    if (m.cinematic) return buildSnapshot(m, eventsStart);
  }
  if (beginUltimateCinematic(m)) {
    flushCastOutcomes(m);
    return buildSnapshot(m, eventsStart);
  }
  m.worldTick += 1;
  m.timeLeftTicks = Math.max(0, m.timeLeftTicks - 1);
  stepUpgrades(m);

  for (const p of m.players) {
    if (p.cd[0] > 0) p.cd[0] -= 1;
    if (p.cd[1] > 0) p.cd[1] -= 1;
    if (p.cd[2] > 0) p.cd[2] -= 1;
    if (p.dodgeCharges < DODGE_MAX_CHARGES) {
      p.dodgeRecharge -= 1;
      if (p.dodgeRecharge <= 0) {
        p.dodgeCharges += 1;
        p.dodgeRecharge = p.dodgeCharges < DODGE_MAX_CHARGES ? sec(DODGE_RECHARGE_SEC) : 0;
      }
    }
    if (p.hitstun > 0) p.hitstun -= 1;
    if (p.stunT > 0) p.stunT -= 1;
    if (p.linkT > 0) p.linkT -= 1;
    if (p.counterT > 0) p.counterT -= 1;
    if (p.invuln > 0) p.invuln -= 1;
    if (p.perfectT > 0) p.perfectT -= 1;
    if (p.slowT > 0) p.slowT -= 1;
    else p.slowMul = 0;
    if (p.bouncedCd > 0) p.bouncedCd -= 1;
    if (p.padCd > 0) p.padCd -= 1;
    if (p.comboWindow > 0) p.comboWindow -= 1;
    if (p.comboT > 0) {
      p.comboT -= 1;
      if (p.comboT === 0) {
        p.comboCount = 0;
        p.comboIndex = 0;
      }
    }
    if (!p.alive) {
      if (p.lives > 0) {
        p.respawnT -= 1;
        if (p.respawnT <= 0) respawn(m, p);
      }
      continue;
    }
    stepMana(p);
    stepPlayerStatuses(m, p);
    if (p.stunT > 0) {
      p.action = 'stun';
    } else if (p.hitstun > 0) {
      p.action = 'hit';
    } else if (p.action === 'hit' || p.action === 'stun') {
      p.action = 'idle';
    }
    if (p.action === 'guard') {
      p.shield = Math.max(0, p.shield - 6 * DT);
      if (p.shield <= 0) p.action = 'idle';
    } else if (p.stunT <= 0) {
      p.shield = Math.min(SHIELD_MAX, p.shield + 16 * DT);
    }
  }

  for (const p of m.players) {
    if (!p.alive) continue;
    readInput(p);
    prepareSprint(m, p);
    const utility = p.input.take('utility', m.worldTick);
    if (utility && tryUtility(m, p, utility)) continue;
    const emergency = emergencySkillSlot(m, p);
    if (emergency !== undefined) {
      const press = p.input.take(SKILL_INPUTS[emergency], m.worldTick);
      if (press && tryStartSkill(m, p, emergency, press)) {
        p.actionSeq = press.seq;
        p.input.discard(...SKILL_INPUTS);
        continue;
      }
    }
    if (activeStatus(p.statuses, 'frozen', m.worldTick)) {
      p.moveX = p.moveZ = 0;
      p.dashing = false;
      continue;
    }
    const silenced = !!activeStatus(p.statuses, 'silenced', m.worldTick);
    if (!p.dashing) recoverStamina(m, p);
    if (p.hitstun > 0 || p.stunT > 0) {
      p.moveX = 0;
      p.moveZ = 0;
      continue;
    }

    if (p.charId === 'duo' && canAct(p) && p.input.take('swap', m.worldTick)) {
      p.lead = p.lead === 0 ? 1 : 0;
      ev(m, { t: 'swap', src: p.id, lead: p.lead });
    }

    // 闪避最高优先级：普攻或技能期间随时可以闪避取消（只要还有闪避格数）
    const dodge = p.dodgeCharges > 0 && canDodgeCancel(p) ? p.input.take('dodge', m.worldTick) : undefined;
    if (dodge) {
      p.actionSeq = dodge.seq;
      p.act = null;
      tryStartDodge(m, p, dodge);
      continue;
    }

    if (tryPerchReturn(m, p)) continue;

    // Cooldown survives movement/skill/dodge cancels and is independent of the pose timeline.
    const basicReady = m.worldTick >= p.attackReadyTick && !activeStatus(p.statuses, 'disarmed', m.worldTick);
    if (basicReady && p.action === 'skill3' && p.act?.phase === 'recover' && p.input.ready('attack', m.worldTick) && airChaseTarget(m, p)) {
      const press = p.input.take('attack', m.worldTick)!;
      p.actionSeq = press.seq;
      tryStartAttack(m, p);
      continue;
    }

    const chainAttack = basicReady && p.action === 'attack' && p.comboWindow > 0
      && (p.input.ready('attack', m.worldTick) || p.input.ready('charge', m.worldTick));
    const free = canAct(p);
    if ((free || canLinkSkill(p)) && !silenced) {
      let slot: 0 | 1 | 2 | undefined;
      let sequence = Infinity;
      for (const which of [0,1,2] as const) {
        if (p.cd[which] > 0) continue;
        if (!hasMana(p, p.kit.skills[which].manaCost)) {
          p.input.discard(SKILL_INPUTS[which]);
          continue;
        }
        const ready = p.input.peek(SKILL_INPUTS[which], m.worldTick);
        if (ready && ready.seq < sequence) { slot = which; sequence = ready.seq; }
      }
      if (slot !== undefined) {
        const press = p.input.take(SKILL_INPUTS[slot], m.worldTick)!;
        if (tryStartSkill(m, p, slot, press)) {
          p.actionSeq = press.seq;
          // Do not fire another ordinary skill from the same input burst later.
          p.input.discard(...SKILL_INPUTS);
          continue;
        }
      }
    }
    if (free || chainAttack) {
      if (basicReady && (free || chainAttack)) {
        const charge = p.input.take('charge', m.worldTick);
        if (charge) {
          p.actionSeq = charge.seq;
          facePress(p, charge);
          tryStartCharge(m, p);
          continue;
        }
        const attack = p.input.take('attack', m.worldTick);
        if (attack) {
          p.actionSeq = attack.seq;
          facePress(p, attack);
          tryStartAttack(m, p);
          continue;
        }
      }
      if (p.guarding && p.shield > 8 && (p.action === 'idle' || p.action === 'run' || p.action === 'dash' || p.action === 'guard')) {
        p.action = 'guard';
        p.moveX = 0;
        p.moveZ = 0;
        const foe = nearestEnemy(m, p, 6);
        if (foe) p.face = Math.atan2(foe.pos.x - p.pos.x, foe.pos.z - p.pos.z);
        continue;
      } else if (p.action === 'guard' && !p.guarding) {
        p.action = 'idle';
      }
    }
  }

  for (const p of m.players) {
    if (!p.alive) continue;
    if (!activeStatus(p.statuses, 'frozen', m.worldTick)) {
      stepAction(m, p);
      settleSprint(m, p);
    }
    physics(m, p);
  }

  resolvePlayerCollisions(m);
  stepArenaInteractives(m);
  stepUpgradePickups(m);

  stepProjectiles(m);
  stepZones(m);
  stepArenaWorld(m.world,m.worldTick,m.players,(p,dmg,kind)=>{
    const target=getPlayer(m,p.id);
    if (!target?.alive || target.invuln) return;
    target.hp=Math.max(0,target.hp-dmg);
    target.lastHitTick=m.worldTick;
    revealArenaPlayer(m.world,target.id,m.worldTick);
    feedArenaCue(m,{kind,src:target.id,...target.pos,amount:dmg});
    if (target.hp<=0) knockOut(m,target,'arena',false);
  },cue=>feedArenaCue(m,cue));

  const aliveList = m.players.filter((p) => p.lives > 0);
  if (aliveList.length <= 1) {
    m.phase = 'ended';
    m.winner = aliveList[0]?.id ?? null;
  } else if (m.timeLeftTicks <= 0) {
    m.phase = 'ended';
    const sorted = [...m.players].sort((a, b) => b.lives - a.lives || b.hp - a.hp || b.dmgDealt - a.dmgDealt);
    m.winner = sorted[0].id;
  }

  flushCastOutcomes(m);
  return buildSnapshot(m, eventsStart);
}

function buildSnapshot(m: MatchState, eventsStart: number): Snapshot {
  return {
    tick: m.tick,
    cinematic: m.cinematic ? { ...m.cinematic } : undefined,
    phase: m.phase,
    timeLeft: m.timeLeftTicks / TICK_RATE,
    countdown: Math.max(0, COUNTDOWN - Math.floor(m.tick / TICK_RATE)),
    players: m.players.map((p) => {
      const ch = getChar(p.charId);
      const basicAttackFollow = nextBasicAttackFollow(m, p);
      return {
        id: p.id,
        charId: p.charId,
        name: p.name,
        bot: p.bot,
        arena: snapshotArenaPlayer(m.world,p,m.worldTick),
        x: p.pos.x,
        y: p.pos.y,
        z: p.pos.z,
        face: p.face,
        hp: p.hp,
        maxHp: p.maxHp,
        lives: p.lives,
        maxLives: m.rules.lives,
        energy: p.energy,
        action: p.action,
        actT: p.actT,
        actDur: p.act ? p.act.windup + p.act.active + p.act.recovery : p.actDur,
        actionSeq: p.act || p.action === 'dodge' ? p.actionSeq : undefined,
        actionCastId: p.act?.charge.cast.id,
        actionTiming: p.act ? {
          windup: p.act.windup, active: p.act.active, recovery: p.act.recovery,
          firstHit: p.act.kind === 'ult' ? 6 : p.act.delivery === 'melee' && p.act.hits > 1 && p.act.interval > 0 ? p.act.interval : 1,
          repeat: p.act.kind === 'ult' ? Math.max(1, p.act.interval)
            : p.act.delivery === 'melee' && p.act.hits > 1 ? p.act.interval : 0,
          hits: p.act.delivery === 'melee' ? p.act.hits : 1,
        } : undefined,
        nextCombo: p.comboWindow > 0 && p.comboIndex > 0 ? Math.min(p.comboIndex + 1, ch.combo.length) : 1,
        basicAttackLock: visibleBasicAttackLock(m, p),
        basicAttackFollow,
        attackCooldown: Math.max(0, p.attackReadyTick - m.worldTick) / TICK_RATE,
        attackCooldownTotal: p.attackCadenceTicks / TICK_RATE,
        skillMechanic: p.act?.charge.mechanic,
        mechanicReady: mechanicOpportunity(m, p, basicAttackFollow),
        utilityId: p.utilityId,
        utilityCooldown: Math.max(0, p.utilityReadyTick - m.worldTick) / TICK_RATE,
        utilityCooldownTotal: getUtility(p.utilityId).cooldownSec,
        utilityReady: utilityUsable(m, p),
        airChaseReady: p.action === 'skill3' && p.act?.phase === 'recover' && basicAttackFollow?.kind === 'air-bridge',
        skillWaitTicks: skillWaitTicks(m,p),
        emergencySkillSlot: emergencySkillSlot(m, p),
        moveBoost: activeStatus(p.statuses, 'lightStep', m.worldTick)?.strength,
        stamina: p.stamina,
        mana: p.mana,
        maxMana: p.maxMana,
        sprintLocked: p.sprintLock || p.sprintSnareUntil > m.worldTick,
        loadout: p.loadout,
        skillManaCosts: p.kit.skills.map(s => s.manaCost) as [number, number, number],
        ultManaCost: p.kit.ult.manaCost,
        upgradeTokens: p.upgradeTokens,
        skillLevels: [...p.skillLevels],
        canDodgeCancel: !activeStatus(p.statuses, 'frozen', m.worldTick) && canDodgeCancel(p),
        statuses: p.alive ? statusSnapshots(p.statuses, m.worldTick, p.slowT, p.slowMul) : undefined,
        braced: p.braceUntil > m.worldTick,
        hitstun: p.hitstun,
        invuln: p.invuln,
        slow: p.slowT > 0 ? p.slowMul : 0,
        cd1: Math.max(0, p.cd[0]) / TICK_RATE,
        cd2: Math.max(0, p.cd[1]) / TICK_RATE,
        cd3: Math.max(0, p.cd[2]) / TICK_RATE,
        cdDodge: Math.max(0, p.dodgeRecharge) / TICK_RATE,
        dodgeCharges: p.dodgeCharges,
        shield: Math.round(p.shield),
        link: Math.max(0, p.linkT) / TICK_RATE,
        counter: Math.max(0, p.counterT) / TICK_RATE,
        comboIndex: p.comboIndex,
        combo: p.comboCount,
        skill: p.act ? p.act.skillId : '',
        lead: p.lead,
        alive: p.alive,
        spawnTick: p.spawnTick,
        respawnIn: !p.alive && p.lives > 0 ? Math.max(0, p.respawnT) / TICK_RATE : undefined,
        falling: p.falling,
        score: p.score,
        comboMax: p.comboMax,
        dmgDealt: p.dmgDealt,
      };
    }),
    projs: m.projs.map((p) => ({ id: p.id, kind: p.kind, x: p.x, y: p.y, z: p.z, t: p.t, dur: p.dur, owner: p.owner,
      landingX: p.lob ? p.tx : undefined, landingZ: p.lob ? p.tz : undefined, impactRadius: p.lob ? p.radius : undefined,
      mechanic: p.charge.mechanic, returning: p.returning })),
    zones: m.zones.map((z) => ({ id: z.id, kind: z.kind, x: z.x, z: z.z, r: z.r, t: z.t, dur: z.dur, owner: z.owner,
      mechanic: z.mechanic, impactIn: z.pulseAt !== undefined ? Math.max(0, z.pulseAt - z.t) / TICK_RATE : undefined })),
    boosts: m.boosts.map((b) => ({ id: b.id, x: b.x, z: b.z, active: b.active })),
    upgradePickups: m.upgradePickups.map(chip => ({ ...chip })),
    world: snapshotArena(m.world,m.worldTick),
    events: m.events.slice(eventsStart),
    winner: m.winner,
    arenaR: m.arenaR,
    rules: m.rules,
  };
}

export function drainEvents(m: MatchState): SimEvent[] {
  const out = m.events;
  m.events = [];
  return out;
}

export { TICK_RATE };
