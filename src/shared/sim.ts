import {
  ARENA_BOOSTS,
  ARENA_OBSTACLES,
  ARENA_PADS,
  ARENA_R,
  BOOST_RESPAWN_SEC,
  COUNTDOWN,
  COUNTER_WINDOW_SEC,
  DODGE_MAX_CHARGES,
  DODGE_RECHARGE_SEC,
  DT,
  GRAVITY,
  GUARD_BREAK_STUN,
  LINK_WINDOW_SEC,
  LIVES,
  MATCH_TIME,
  RESPAWN_DELAY,
  RESPAWN_INVULN,
  RINGOUT_KB,
  SHIELD_MAX,
  TICK_RATE,
  ULT_COST,
} from './constants.js';
import { getChar } from './characters.js';
import type {
  ActionKind,
  AttackStep,
  CharId,
  InputFrame,
  SimEvent,
  SkillDef,
  Snapshot,
  UltDef,
  Vec3,
} from './types.js';

const sec = (s: number) => Math.max(1, Math.round(s * TICK_RATE));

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
  heavy: boolean;
  breaker: boolean;
  armor: boolean;
  linked: boolean;
}

export interface Proj {
  id: number;
  kind: string;
  owner: string;
  sx: number;
  sz: number;
  tx: number;
  tz: number;
  x: number;
  y: number;
  z: number;
  t: number;
  dur: number;
  radius: number;
  dmg: number;
  kb: number;
  hitstun: number;
  done: boolean;
}

export interface Zone {
  id: number;
  kind: string;
  owner: string;
  x: number;
  z: number;
  r: number;
  t: number;
  dur: number;
  dmg: number;
  slow: number;
  hitIds: Set<string>;
}

export interface SimPlayer {
  id: string;
  charId: CharId;
  name: string;
  bot: boolean;
  lead: number;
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
  counterT: number;
  comboIndex: number;
  comboWindow: number;
  comboCount: number;
  comboT: number;
  comboMax: number;
  dmgDealt: number;
  score: number;
  falling: boolean;
  respawnT: number;
  alive: boolean;
  buf: { attack: number; charge: number; s1: number; s2: number; s3: number; dodge: number; ult: number; swap: number };
  perfectT: number;
  drifting: boolean;
  bouncedCd: number;
  padCd: number;
  lastSkill: string;
  moveX: number;
  moveZ: number;
  dashing: boolean;
  spawnIndex: number;
  lastHitTick: number;
  lastHitBy: string;
  hitDir: { x: number; z: number };
  trailT: number;
  input: InputFrame | null;
  aim: { x: number; z: number } | null;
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
  tick: number;
  phase: 'countdown' | 'fight' | 'ended';
  timeLeftTicks: number;
  players: SimPlayer[];
  projs: Proj[];
  zones: Zone[];
  boosts: BoostState[];
  events: SimEvent[];
  eventSeq: number;
  nextId: number;
  winner: string | null;
  arenaR: number;
  seed: number;
}

// 3 人局按 120° 均匀分布，否则三人全挤在 +x 半场，镜头质心偏到一侧、擂台会被推出画面
const SPAWN_ANGLE = [Math.PI * 0.5, Math.PI * 1.1667, Math.PI * 1.8333];

function mkPlayer(id: string, charId: CharId, name: string, bot: boolean, idx: number, total: number): SimPlayer {
  const ch = getChar(charId);
  const angle = total === 3 ? SPAWN_ANGLE[idx] : idx === 0 ? Math.PI * 0.5 : Math.PI * 1.5;
  const r = total === 3 ? ARENA_R * 0.48 : ARENA_R * 0.42;
  return {
    id,
    charId,
    name,
    bot,
    lead: 0,
    pos: { x: Math.sin(angle) * r, y: 0, z: Math.cos(angle) * r },
    velX: 0,
    velZ: 0,
    vy: 0,
    face: Math.atan2(-Math.sin(angle), -Math.cos(angle)),
    hp: ch.hp,
    maxHp: ch.hp,
    lives: LIVES,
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
    counterT: 0,
    comboIndex: 0,
    comboWindow: 0,
    comboCount: 0,
    comboT: 0,
    comboMax: 0,
    dmgDealt: 0,
    score: 0,
    falling: false,
    respawnT: 0,
    alive: true,
    buf: { attack: 0, charge: 0, s1: 0, s2: 0, s3: 0, dodge: 0, ult: 0, swap: 0 },
    perfectT: 0,
    drifting: false,
    bouncedCd: 0,
    padCd: 0,
    lastSkill: '',
    moveX: 0,
    moveZ: 0,
    dashing: false,
    spawnIndex: idx,
    lastHitTick: -999,
    lastHitBy: '',
    hitDir: { x: 0, z: 1 },
    trailT: 0,
    input: null,
    aim: null,
    believeAction: 'idle',
  };
}

export interface MatchSetupPlayer {
  id: string;
  charId: CharId;
  name: string;
  bot?: boolean;
}

export function createMatch(setup: MatchSetupPlayer[], seed = Date.now()): MatchState {
  const players = setup.map((p, i) => mkPlayer(p.id, p.charId, p.name, !!p.bot, i, setup.length));
  return {
    tick: 0,
    phase: 'countdown',
    timeLeftTicks: MATCH_TIME * TICK_RATE,
    players,
    projs: [],
    zones: [],
    boosts: ARENA_BOOSTS.map((b) => ({ id: b.id, x: b.x, z: b.z, r: b.r, active: true, cd: 0 })),
    events: [],
    eventSeq: 0,
    nextId: 1,
    winner: null,
    arenaR: ARENA_R,
    seed,
  };
}

export function setPlayerInput(m: MatchState, id: string, inp: InputFrame | null) {
  const p = m.players.find((x) => x.id === id);
  if (p) p.input = inp;
}

export function getPlayer(m: MatchState, id: string) {
  return m.players.find((p) => p.id === id) ?? null;
}

type EvInput = SimEvent extends infer U ? (U extends SimEvent ? Omit<U, 'id'> : never) : never;

function ev(m: MatchState, e: EvInput): void {
  m.events.push({ ...e, id: ++m.eventSeq } as SimEvent);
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

export function nearestEnemy(m: MatchState, p: SimPlayer, maxDist = 999): SimPlayer | null {
  let best: SimPlayer | null = null;
  let bd = maxDist;
  for (const o of m.players) {
    if (o.id === p.id || !o.alive) continue;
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
}

function startAction(m: MatchState, p: SimPlayer, kind: ActionKind, d: ActionData, comboIndex = 0) {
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
    heavy: d.heavy,
    breaker: !!d.breaker,
    armor: !!d.armor,
    linked: !!d.linked,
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
  };
}

function ultData(u: UltDef): ActionData {
  return {
    windup: 8,
    active: Math.max(20, sec(u.dur) - 8),
    recovery: 10,
    dmg: u.dmg,
    range: u.radius,
    arc: 360,
    radius: u.radius,
    kb: u.kb,
    hitstun: 12,
    launch: 0,
    lunge: u.lunge,
    hits: u.hits,
    interval: u.interval,
    skillId: u.id,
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
  breaker = false,
) {
  if (!dst.alive) return;
  if (dst.invuln > 0) {
    if (dst.perfectT > 0 && dst.action === 'dodge') {
      dst.perfectT = 0;
      dst.energy = Math.min(ULT_COST, dst.energy + 18);
      dst.counterT = sec(COUNTER_WINDOW_SEC);
      ev(m, { t: 'perfect', src: dst.id });
      if (src.act) src.act.t = Math.max(0, src.act.t - 8);
    }
    return;
  }
  if (dst.action === 'dodge') return;

  // 完美闪避反击强化：伤害 +35% 且必带破防与重击
  const isCounter = src.counterT > 0;
  if (isCounter) {
    src.counterT = 0;
    dmg = Math.round(dmg * 1.35);
    heavy = true;
    breaker = true;
    ev(m, { t: 'counter', src: src.id });
  }

  // 格挡判定：非破防技命中格挡时减伤 80% 并消耗护盾；破防技或护盾归零直接破盾眩晕
  if (dst.action === 'guard' && dst.shield > 0) {
    const shieldCost = breaker ? SHIELD_MAX : Math.round(dmg * 1.9 + 6);
    dst.shield = Math.max(0, dst.shield - shieldCost);
    if (breaker || dst.shield <= 0) {
      dst.shield = 0;
      dst.guarding = false;
      dst.stunT = sec(GUARD_BREAK_STUN);
      dst.hitstun = dst.stunT;
      dst.action = 'stun';
      dst.act = null;
      dst.actT = 0;
      dst.actDur = dst.stunT;
      dst.velX += dirX * 5.2;
      dst.velZ += dirZ * 5.2;
      ev(m, { t: 'guardbreak', src: src.id, dst: dst.id, x: dst.pos.x, y: dst.pos.y + 0.9, z: dst.pos.z });
      dmg = Math.max(1, Math.round(dmg * 0.6));
    } else {
      const chip = Math.max(1, Math.round(dmg * 0.2));
      dst.hp = Math.max(1, dst.hp - chip);
      dst.velX += dirX * 2.2;
      dst.velZ += dirZ * 2.2;
      dst.energy = Math.min(ULT_COST, dst.energy + 4);
      ev(m, { t: 'block', src: src.id, dst: dst.id, x: dst.pos.x, y: dst.pos.y + 0.8, z: dst.pos.z });
      return;
    }
  }

  const armor = (dst.charId === 'office' && dst.action === 'attack' && dst.dashing) || !!dst.act?.armor;
  const scale = Math.max(0.55, 1 - src.comboCount * 0.05);
  const real = Math.max(1, Math.round(dmg * scale * (armor ? 0.7 : 1)));

  dst.hp = Math.max(0, dst.hp - real);
  src.dmgDealt += real;
  src.comboCount += 1;
  src.comboT = 44;
  src.comboMax = Math.max(src.comboMax, src.comboCount);
  src.energy = Math.min(ULT_COST, src.energy + 7);
  dst.energy = Math.min(ULT_COST, dst.energy + 5);
  if (src.action === 'attack') {
    src.linkT = sec(LINK_WINDOW_SEC);
  }
  dst.lastHitTick = m.tick;
  dst.lastHitBy = src.id;
  dst.hitDir = { x: dirX, z: dirZ };

  if (!armor && dst.stunT <= 0) {
    dst.hitstun = Math.max(dst.hitstun, hitstun);
    dst.action = 'hit';
    dst.actT = 0;
    dst.actDur = hitstun;
    dst.act = null;
    dst.comboIndex = 0;
    dst.comboWindow = 0;
    dst.buf.attack = 0;
    dst.buf.charge = 0;
    dst.buf.s1 = 0;
    dst.buf.s2 = 0;
    dst.buf.s3 = 0;
  }

  const weight = getChar(dst.charId).weight;
  const impulse = (kb / weight) * (heavy ? 1.05 : 0.9);
  dst.velX += dirX * impulse;
  dst.velZ += dirZ * impulse;
  if (launch > 0) {
    dst.vy = launch;
    dst.pos.y = Math.max(dst.pos.y, 0.02);
  }
  dst.face = Math.atan2(-dirX, -dirZ);

  ev(m, {
    t: 'hit',
    src: src.id,
    dst: dst.id,
    dmg: real,
    combo: src.comboCount,
    heavy,
    x: dst.pos.x,
    y: dst.pos.y + getChar(dst.charId).height * 0.62,
    z: dst.pos.z,
    kbx: dirX * impulse,
    kbz: dirZ * impulse,
    skill: skillId,
  });

  if (dst.hp <= 0) knockOut(m, dst, src.id, false);
}

function knockOut(m: MatchState, p: SimPlayer, by: string, ringout: boolean) {
  if (!p.alive) return;
  p.alive = false;
  p.lives -= 1;
  p.action = 'ko';
  p.act = null;
  p.actT = 0;
  p.actDur = 0;
  p.hitstun = 0;
  p.hp = 0;
  p.comboIndex = 0;
  p.buf.attack = 0;
  p.velX *= 0.35;
  p.velZ *= 0.35;
  p.vy = 0;
  p.score = p.dmgDealt;
  ev(m, { t: 'ko', src: p.id, by, ringout });
  if (p.lives > 0) {
    p.respawnT = sec(RESPAWN_DELAY);
    p.falling = ringout;
  } else {
    p.falling = ringout;
    p.respawnT = 0;
  }
}

function respawn(m: MatchState, p: SimPlayer) {
  const ch = getChar(p.charId);
  let px = Math.sin(p.spawnIndex * 2.1 + 1.2) * 3.1;
  let pz = Math.cos(p.spawnIndex * 2.1 + 1.2) * 3.1;
  const foe = nearestEnemy(m, p);
  if (foe) {
    const away = Math.atan2(p.pos.x - foe.pos.x, p.pos.z - foe.pos.z);
    px = Math.sin(away) * 3.1;
    pz = Math.cos(away) * 3.1;
  }
  p.pos.x = px;
  p.pos.z = pz;
  p.pos.y = 0;
  p.velX = 0;
  p.velZ = 0;
  p.vy = 0;
  p.hp = ch.hp;
  p.maxHp = ch.hp;
  p.alive = true;
  p.falling = false;
  p.action = 'respawn';
  p.actT = 0;
  p.actDur = sec(0.45);
  p.act = null;
  p.hitstun = 0;
  p.invuln = sec(RESPAWN_INVULN);
  p.comboIndex = 0;
  p.comboCount = 0;
  p.respawnT = 0;
  p.cd = [0, 0, 0];
  p.dodgeCharges = DODGE_MAX_CHARGES;
  p.dodgeRecharge = 0;
  p.shield = SHIELD_MAX;
  p.guarding = false;
  p.stunT = 0;
  p.linkT = 0;
  p.counterT = 0;
  p.face = Math.atan2(-px, -pz);
  ev(m, { t: 'respawn', src: p.id });
}

function readInput(p: SimPlayer) {
  const inp = p.input;
  if (!inp) {
    p.moveX = 0;
    p.moveZ = 0;
    p.dashing = false;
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
  const B = 8;
  if (inp.attack) p.buf.attack = B;
  if (inp.charge) p.buf.charge = B;
  if (inp.s1) p.buf.s1 = B;
  if (inp.s2) p.buf.s2 = B;
  if (inp.s3) p.buf.s3 = B;
  if (inp.dodge) p.buf.dodge = B;
  if (inp.ult) p.buf.ult = B;
  if (inp.swap) p.buf.swap = B;
  if (inp.aimX !== null && inp.aimZ !== null) {
    p.aim = { x: inp.aimX, z: inp.aimZ };
    inp.aimX = null;
    inp.aimZ = null;
  }
}

/** 收紧自动锁敌：仅在前方扇形与近距离内微调朝向，不再 360° 全图乱吸 */
function assistTarget(m: MatchState, p: SimPlayer, maxDist: number, maxConeRad: number): SimPlayer | null {
  let best: SimPlayer | null = null;
  let bd = maxDist;
  for (const o of m.players) {
    if (o.id === p.id || !o.alive) continue;
    const d = dist(p.pos.x, p.pos.z, o.pos.x, o.pos.z);
    if (d > bd) continue;
    const ang = Math.atan2(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
    const diff = Math.abs(wrapAngle(ang - p.face));
    if (d > 1.6 && diff > maxConeRad) continue;
    bd = d;
    best = o;
  }
  return best;
}

function tryStartCharge(m: MatchState, p: SimPlayer) {
  const ch = getChar(p.charId);
  const step = ch.charge;
  const target = assistTarget(m, p, 3.8, Math.PI * 0.55);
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

function tryStartAttack(m: MatchState, p: SimPlayer) {
  const ch = getChar(p.charId);
  const inChain = p.comboWindow > 0 && p.comboIndex > 0;
  const idx = inChain ? Math.min(p.comboIndex, ch.combo.length - 1) : 0;
  const step: AttackStep = ch.combo[idx];
  const target = assistTarget(m, p, 3.2, Math.PI * 0.45);
  if (target) p.face = Math.atan2(target.pos.x - p.pos.x, target.pos.z - p.pos.z);

  const airborne = target && target.pos.y > 0.65 && dist(p.pos.x, p.pos.z, target.pos.x, target.pos.z) < 3.6;
  if (airborne && p.charId === 'girl' && p.pos.y < 0.3) {
    p.vy = 8.4;
    p.pos.y = 0.32;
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
      range: step.range,
      arc: step.arc,
      radius: 0,
      kb: step.kb,
      hitstun: sec(step.hitstun),
      launch: step.launch,
      lunge: step.lunge,
      hits: 1,
      interval: 0,
      skillId: 'combo' + (idx + 1),
      aim: null,
      heavy: !!step.heavy,
    },
    idx + 1,
  );
  p.comboIndex = idx + 1 >= ch.combo.length ? 0 : idx + 1;
  p.comboWindow = 0;
}

function tryStartSkill(m: MatchState, p: SimPlayer, which: 0 | 1 | 2): boolean {
  const ch = getChar(p.charId);
  const s = ch.skills[which];
  if (!s || p.cd[which] > 0) return false;
  const linked = p.linkT > 0;
  if (linked) {
    p.linkT = 0;
    ev(m, { t: 'link', src: p.id, skill: s.id });
  }
  const target = assistTarget(m, p, 6.8, Math.PI * 0.65);
  const aim = p.aim;
  p.aim = null;
  const data = skillData(s, ch.radius, linked);
  let dirX = p.moveX;
  let dirZ = p.moveZ;

  if (s.aim) {
    if (aim) {
      const dx = aim.x - p.pos.x;
      const dz = aim.z - p.pos.z;
      const d = Math.hypot(dx, dz) || 1;
      dirX = dx / d;
      dirZ = dz / d;
      const maxRange = s.kind === 'projectile' ? 10 : 8;
      const dd = Math.min(d, maxRange);
      data.aim = { x: p.pos.x + dirX * dd, z: p.pos.z + dirZ * dd };
      p.face = Math.atan2(dirX, dirZ);
    } else if (target) {
      p.face = Math.atan2(target.pos.x - p.pos.x, target.pos.z - p.pos.z);
      data.aim = { x: target.pos.x, z: target.pos.z };
    } else {
      data.aim = { x: p.pos.x + Math.sin(p.face) * 5, z: p.pos.z + Math.cos(p.face) * 5 };
    }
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
    aimX: data.aim ? data.aim.x : p.pos.x + Math.sin(p.face) * 3,
    aimZ: data.aim ? data.aim.z : p.pos.z + Math.cos(p.face) * 3,
  });
  p.comboIndex = 0;
  p.comboWindow = 0;
  return true;
}

function tryStartDodge(m: MatchState, p: SimPlayer) {
  if (p.dodgeCharges <= 0) return;
  let dx = p.moveX;
  let dz = p.moveZ;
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
  p.hitstun = 0;
  p.comboIndex = 0;
  ev(m, { t: 'dodge', src: p.id, perfect: false });
}

function tryStartUlt(m: MatchState, p: SimPlayer) {
  const ch = getChar(p.charId);
  const target = nearestEnemy(m, p, 14);
  if (target) p.face = Math.atan2(target.pos.x - p.pos.x, target.pos.z - p.pos.z);
  startAction(m, p, 'ult', ultData(ch.ult));
  p.energy = 0;
  p.comboIndex = 0;
  p.comboWindow = 0;
  p.invuln = sec(0.55);
  p.falling = false;
  ev(m, { t: 'ult', src: p.id });
}

function meleeCheck(m: MatchState, p: SimPlayer, a: ActiveAction) {
  for (const o of m.players) {
    if (o.id === p.id || !o.alive) continue;
    const d = dist(p.pos.x, p.pos.z, o.pos.x, o.pos.z);
    const reach = a.range + getChar(o.charId).radius;
    if (d > reach) continue;
    const ang = Math.atan2(o.pos.x - p.pos.x, o.pos.z - p.pos.z);
    const diff = Math.abs(wrapAngle(ang - p.face));
    if (a.arc < 360 && diff > (a.arc * Math.PI) / 360) continue;
    if (a.hits === 1) {
      if (a.hitIds.has(o.id)) continue;
      a.hitIds.add(o.id);
    }
    const dirX = d < 0.01 ? Math.sin(p.face) : (o.pos.x - p.pos.x) / d;
    const dirZ = d < 0.01 ? Math.cos(p.face) : (o.pos.z - p.pos.z) / d;
    applyHit(m, p, o, a.dmg, a.kb, a.hitstun, a.launch, a.heavy, a.skillId, dirX, dirZ, a.breaker);
  }
}

function spawnSkill(m: MatchState, p: SimPlayer, a: ActiveAction) {
  const ch = getChar(p.charId);
  const s = ch.skills.find((x) => x.id === a.skillId);
  if (!s) return;
  if (s.kind === 'projectile') {
    const tx = a.aim ? a.aim.x : p.pos.x + Math.sin(p.face) * 6;
    const tz = a.aim ? a.aim.z : p.pos.z + Math.cos(p.face) * 6;
    const d = dist(p.pos.x, p.pos.z, tx, tz);
    const kind = s.fxKind ?? (p.charId === 'duo' ? (p.lead === 0 ? 'cat' : 'dog') : p.charId === 'office' ? 'coffee' : 'bag');
    m.projs.push({
      id: m.nextId++,
      kind,
      owner: p.id,
      sx: p.pos.x + Math.sin(p.face) * 0.5,
      sz: p.pos.z + Math.cos(p.face) * 0.5,
      tx,
      tz,
      x: p.pos.x,
      y: 1,
      z: p.pos.z,
      t: 0,
      dur: Math.round(Math.max(0.35, d / s.projSpeed) * TICK_RATE),
      radius: s.radius,
      dmg: s.dmg,
      kb: s.kb,
      hitstun: sec(s.hitstun),
      done: false,
    });
  } else if (s.kind === 'zone') {
    const tx = a.aim ? a.aim.x : p.pos.x + Math.sin(p.face) * 3.5;
    const tz = a.aim ? a.aim.z : p.pos.z + Math.cos(p.face) * 3.5;
    m.zones.push({
      id: m.nextId++,
      kind: 'coffee',
      owner: p.id,
      x: tx,
      z: tz,
      r: s.radius,
      t: 0,
      dur: sec(4),
      dmg: s.dmg,
      slow: s.slow,
      hitIds: new Set(),
    });
  }
}

function stepProjectiles(m: MatchState) {
  for (const pr of m.projs) {
    if (pr.done) continue;
    pr.t += 1;
    const k = Math.min(1, pr.t / pr.dur);
    pr.x = pr.sx + (pr.tx - pr.sx) * k;
    pr.z = pr.sz + (pr.tz - pr.sz) * k;
    pr.y = 1.1 + Math.sin(Math.PI * k) * 1.7;
    if (k >= 1) {
      pr.done = true;
      const owner = m.players.find((p) => p.id === pr.owner);
      for (const o of m.players) {
        if (o.id === pr.owner || !o.alive) continue;
        const d = dist(pr.x, pr.z, o.pos.x, o.pos.z);
        if (d > pr.radius + getChar(o.charId).radius) continue;
        const dirX = d < 0.01 ? 0 : (o.pos.x - pr.x) / d;
        const dirZ = d < 0.01 ? 1 : (o.pos.z - pr.z) / d;
        if (owner) applyHit(m, owner, o, pr.dmg, pr.kb, pr.hitstun, 3.2, true, 'duo_s2', dirX, dirZ);
      }
      ev(m, { t: 'boom', x: pr.x, y: pr.y, z: pr.z, r: pr.radius, kind: pr.kind });
    }
  }
  m.projs = m.projs.filter((p) => !p.done);
  for (const z of m.zones) z.t += 1;
  m.zones = m.zones.filter((z) => z.t < z.dur);
}

function stepZones(m: MatchState) {
  for (const z of m.zones) {
    const owner = m.players.find((p) => p.id === z.owner);
    for (const o of m.players) {
      if (o.id === z.owner || !o.alive) continue;
      const d = dist(z.x, z.z, o.pos.x, o.pos.z);
      if (d > z.r + getChar(o.charId).radius) continue;
      o.slowT = Math.max(o.slowT, sec(0.7));
      o.slowMul = z.slow;
      if (owner && !z.hitIds.has(o.id)) {
        z.hitIds.add(o.id);
        const dirX = d < 0.01 ? 0 : (o.pos.x - z.x) / d;
        const dirZ = d < 0.01 ? 1 : (o.pos.z - z.z) / d;
        applyHit(m, owner, o, z.dmg, 2.5, sec(0.2), 0, false, 'office_s2', dirX, dirZ);
      }
    }
  }
}

/**
 * 统一的「边动边打」移速系数（客户端预测与服务端权威模拟共用，彻底杜绝拉回与冲突）：
 * - 常规移动：1.0
 * - 普攻：0.68（可顺滑走A，不僵直）
 * - 持续旋转/冲锋类技能（转椅大风车、拆家龙卷风、火箭冲刺）：0.78（边转边追人）
 * - 重型前摇/抛掷/突进技能（铁山靠、抛猫、泼咖啡、滑铲、甩包）：前摇与释放期 0（专注技能位移，不与摇杆抢控），进入后摇推摇杆立刻取消后摇
 */
export function moveSpeedFactor(action: ActionKind, skill: string): number {
  if (action === 'idle' || action === 'run' || action === 'dash') return 1;
  if (action === 'attack') return 0.68;
  if (skill === 'office_s1' || skill === 'duo_ult' || skill === 'office_ult') return 0.78;
  return 0;
}

function physics(m: MatchState, p: SimPlayer) {
  const slow = p.slowT > 0 ? 1 - p.slowMul : 1;
  if (p.hitstun <= 0 && p.alive) {
    const ch = getChar(p.charId);
    const hasMove = Math.abs(p.moveX) > 0.05 || Math.abs(p.moveZ) > 0.05;
    const isFree = p.action === 'idle' || p.action === 'run' || p.action === 'dash';
    const moveFactor = moveSpeedFactor(p.action, p.act?.skillId ?? '');

    if (moveFactor > 0 && hasMove) {
      let speed = ch.speed * slow * moveFactor;
      if (isFree && p.dashing) speed *= p.charId === 'office' ? 1.65 : 1.38;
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

  if (p.pos.y > 0 || p.vy !== 0) {
    p.vy += GRAVITY * DT;
    p.pos.y += p.vy * DT;
    if (p.pos.y <= 0) {
      p.pos.y = 0;
      if (p.vy < -8) {
        if (p.action !== 'ult') p.hitstun = Math.max(p.hitstun, sec(0.14));
      }
      p.vy = 0;
    }
  }

  const chBound = getChar(p.charId);
  const maxR = Math.max(1, m.arenaR - chBound.radius - 0.12);
  const r = Math.hypot(p.pos.x, p.pos.z);
  if (r > maxR && p.alive) {
    const kbMag = Math.hypot(p.velX, p.velZ);
    if (kbMag >= RINGOUT_KB && p.bouncedCd <= 0) {
      ev(m, { t: 'fence', x: (p.pos.x / r) * m.arenaR, z: (p.pos.z / r) * m.arenaR, angle: Math.atan2(p.pos.x, p.pos.z) });
      knockOut(m, p, p.lastHitBy, true);
      return;
    }
    const inv = maxR / r;
    p.pos.x *= inv;
    p.pos.z *= inv;
    const nx = p.pos.x / maxR;
    const nz = p.pos.z / maxR;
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
}

/** 角色之间硬碰撞推开（防止互相穿进对方身体） */
function resolvePlayerCollisions(m: MatchState) {
  const ps = m.players;
  for (let iter = 0; iter < 2; iter += 1) {
    for (let i = 0; i < ps.length; i += 1) {
      const a = ps[i];
      if (!a.alive) continue;
      const ra = getChar(a.charId).radius;
      for (let j = i + 1; j < ps.length; j += 1) {
        const b = ps[j];
        if (!b.alive) continue;
        // 闪避无敌帧允许短暂错身穿过；高度差大（空中越过）时不互相阻挡
        if (a.action === 'dodge' || b.action === 'dodge') continue;
        if (Math.abs(a.pos.y - b.pos.y) > 1.1) continue;
        const rb = getChar(b.charId).radius;
        const minDist = ra + rb;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < minDist) {
          const nx = d > 1e-4 ? dx / d : Math.cos(i * 2.1 + j);
          const nz = d > 1e-4 ? dz / d : Math.sin(i * 2.1 + j);
          const overlap = (minDist - d) * 0.52;
          a.pos.x -= nx * overlap;
          a.pos.z -= nz * overlap;
          b.pos.x += nx * overlap;
          b.pos.z += nz * overlap;
        }
      }
    }
    // 推开后处理场地实体掩体障碍物（可绕柱拉扯，高速撞击触发反弹）
    for (const p of ps) {
      if (!p.alive) continue;
      const pr = getChar(p.charId).radius;
      for (const ob of ARENA_OBSTACLES) {
        const dx = p.pos.x - ob.x;
        const dz = p.pos.z - ob.z;
        const d = Math.hypot(dx, dz);
        const minD = pr + ob.r;
        if (d < minD) {
          const nx = d > 1e-4 ? dx / d : 1;
          const nz = d > 1e-4 ? dz / d : 0;
          p.pos.x = ob.x + nx * minD;
          p.pos.z = ob.z + nz * minD;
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
      const maxR = Math.max(1, m.arenaR - pr - 0.12);
      const r = Math.hypot(p.pos.x, p.pos.z);
      if (r > maxR) {
        const inv = maxR / r;
        p.pos.x *= inv;
        p.pos.z *= inv;
      }
    }
  }
}

/** 场地机关：弹簧跳板 + 能量回血咖啡球 */
function stepArenaInteractives(m: MatchState) {
  // 弹簧跳板：落地踩上立刻高跳 + 向前加速，可打空中连招或极限拉扯
  for (const p of m.players) {
    if (!p.alive || p.pos.y > 0.35 || p.padCd > 0) continue;
    for (const pad of ARENA_PADS) {
      if (dist(p.pos.x, p.pos.z, pad.x, pad.z) <= pad.r) {
        p.vy = 11.4;
        p.pos.y = 0.08;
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
        p.energy = Math.min(ULT_COST, p.energy + 25);
        p.shield = Math.min(SHIELD_MAX, p.shield + 35);
        ev(m, { t: 'boost', src: p.id, x: b.x, z: b.z });
        break;
      }
    }
  }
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
    lungeStep(p);
    if (a.t === 1 && (a.skillId === 'duo_s2' || a.skillId === 'office_s2' || a.skillId === 'office_s3')) {
      spawnSkill(m, p, a);
    }
    if (a.kind === 'ult' && a.skillId === 'girl_ult') {
      const target = nearestEnemy(m, p, 6);
      if (target && a.t % a.interval === 0) {
        const dx = target.pos.x - p.pos.x;
        const dz = target.pos.z - p.pos.z;
        const d = Math.hypot(dx, dz) || 1;
        p.pos.x += (dx / d) * Math.min(Math.max(d - 1.2, 0), 1.6);
        p.pos.z += (dz / d) * Math.min(Math.max(d - 1.2, 0), 1.6);
        p.face = Math.atan2(dx, dz);
      }
    }

    if (a.kind === 'ult') {
      if (a.t >= 6 && (a.t - 6) % Math.max(1, a.interval) === 0 && a.hitCount < a.hits) {
        a.hitCount += 1;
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
    m.timeLeftTicks = MATCH_TIME * TICK_RATE;
    return buildSnapshot(m, eventsStart);
  }

  if (m.phase === 'ended') return buildSnapshot(m, eventsStart);

  m.timeLeftTicks = Math.max(0, m.timeLeftTicks - 1);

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
    for (const k of Object.keys(p.buf) as (keyof SimPlayer['buf'])[]) {
      if (p.buf[k] > 0) p.buf[k] -= 1;
    }
    if (!p.alive) {
      if (p.lives > 0) {
        p.respawnT -= 1;
        if (p.respawnT <= 0) respawn(m, p);
      }
      continue;
    }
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
    if (p.hitstun > 0 || p.stunT > 0) {
      p.moveX = 0;
      p.moveZ = 0;
      continue;
    }

    if (p.charId === 'duo' && p.buf.swap > 0 && canAct(p)) {
      p.buf.swap = 0;
      p.lead = p.lead === 0 ? 1 : 0;
      ev(m, { t: 'swap', src: p.id, lead: p.lead });
    }

    // 闪避最高优先级：普攻或技能期间随时可以闪避取消（只要还有闪避格数）
    if (p.buf.dodge > 0 && p.dodgeCharges > 0 && p.action !== 'dodge' && p.action !== 'ult') {
      p.buf.dodge = 0;
      p.act = null;
      tryStartDodge(m, p);
      continue;
    }

    const linkSkill = p.action === 'attack' && p.linkT > 0 && (p.buf.s1 > 0 || p.buf.s2 > 0 || p.buf.s3 > 0 || (p.buf.ult > 0 && p.energy >= ULT_COST));
    const chainAttack = p.action === 'attack' && p.comboWindow > 0 && (p.buf.attack > 0 || p.buf.charge > 0);
    if (canAct(p) || chainAttack || linkSkill) {
      if (p.buf.ult > 0 && p.energy >= ULT_COST) {
        p.buf.ult = 0;
        tryStartUlt(m, p);
        continue;
      }
      if (p.buf.s1 > 0 && p.cd[0] <= 0) {
        p.buf.s1 = 0;
        if (tryStartSkill(m, p, 0)) continue;
      }
      if (p.buf.s2 > 0 && p.cd[1] <= 0) {
        p.buf.s2 = 0;
        if (tryStartSkill(m, p, 1)) continue;
      }
      if (p.buf.s3 > 0 && p.cd[2] <= 0) {
        p.buf.s3 = 0;
        if (tryStartSkill(m, p, 2)) continue;
      }
      if (p.buf.charge > 0) {
        p.buf.charge = 0;
        tryStartCharge(m, p);
        continue;
      }
      if (p.buf.attack > 0) {
        p.buf.attack = 0;
        tryStartAttack(m, p);
        continue;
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
    stepAction(m, p);
    physics(m, p);
  }

  resolvePlayerCollisions(m);
  stepArenaInteractives(m);

  stepProjectiles(m);
  stepZones(m);

  const aliveList = m.players.filter((p) => p.lives > 0);
  if (aliveList.length <= 1) {
    m.phase = 'ended';
    m.winner = aliveList[0]?.id ?? null;
  } else if (m.timeLeftTicks <= 0) {
    m.phase = 'ended';
    const sorted = [...m.players].sort((a, b) => b.lives - a.lives || b.hp - a.hp || b.dmgDealt - a.dmgDealt);
    m.winner = sorted[0].id;
  }

  return buildSnapshot(m, eventsStart);
}

function buildSnapshot(m: MatchState, eventsStart: number): Snapshot {
  return {
    tick: m.tick,
    phase: m.phase,
    timeLeft: m.timeLeftTicks / TICK_RATE,
    countdown: Math.max(0, COUNTDOWN - Math.floor(m.tick / TICK_RATE)),
    players: m.players.map((p) => {
      const ch = getChar(p.charId);
      return {
        id: p.id,
        charId: p.charId,
        name: p.name,
        bot: p.bot,
        x: p.pos.x,
        y: p.pos.y,
        z: p.pos.z,
        face: p.face,
        hp: p.hp,
        maxHp: p.maxHp,
        lives: p.lives,
        energy: p.energy,
        action: p.action,
        actT: p.act ? p.act.t + (p.act.phase === 'active' ? p.act.windup : 0) : p.actT,
        actDur: p.act ? p.act.windup + p.act.active + p.act.recovery : p.actDur,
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
        falling: p.falling,
        score: p.score,
        comboMax: p.comboMax,
        dmgDealt: p.dmgDealt,
      };
    }),
    projs: m.projs.map((p) => ({ id: p.id, kind: p.kind, x: p.x, y: p.y, z: p.z, t: p.t, dur: p.dur, owner: p.owner })),
    zones: m.zones.map((z) => ({ id: z.id, kind: z.kind, x: z.x, z: z.z, r: z.r, t: z.t, dur: z.dur, owner: z.owner })),
    boosts: m.boosts.map((b) => ({ id: b.id, x: b.x, z: b.z, active: b.active })),
    events: m.events.slice(eventsStart),
    winner: m.winner,
    arenaR: m.arenaR,
  };
}

export function drainEvents(m: MatchState): SimEvent[] {
  const out = m.events;
  m.events = [];
  return out;
}

export { TICK_RATE };
