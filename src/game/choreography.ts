import type { SupportSkillId } from '../shared/types.js';
import { getChar } from '../shared/characters.js';
import { resolveLoadout } from '../shared/loadouts.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import type { ActionKind, ActionTiming, CharId } from '../shared/types.js';

import { duoMoves } from './moves-duo.js';
import { officeMoves } from './moves-office.js';
import { girlMoves } from './moves-girl.js';
import { DUO_MECHANIC_ACCENT, UTILITY_ACCENT } from './utility-moves.js';
import type { EventAccentId } from './utility-moves.js';
import type {
  CharacterMoves, MoveVec as V3, MoveBody as Body, MovePartner as Companion, MoveArm as Arm,
  MoveLeg as Leg, MovePaws as Paws, MoveBiped as Biped, MoveQuad as Quad, MoveKey as Key,
  MoveSlot as Slot, SkillSlot, LocomotionSlot,
} from './move-authoring.js';

export const CHARACTER_MOVES: Readonly<Record<CharId, CharacterMoves>> = { duo: duoMoves, office: officeMoves, girl: girlMoves };

export interface MotionLayer { readonly key: Key; readonly weight: number }
export interface UtilityMotion { readonly id: EventAccentId; readonly progress: number }
const EMPTY_LAYERS: readonly MotionLayer[] = [];

export function sampleMotionLayers(a: {
  charId: CharId; action: ActionKind; actT: number; actDur: number; time: number; alive: boolean;
  strideSpeed?: number; utility?: UtilityMotion;
}): readonly MotionLayer[] {
  let locomotion: LocomotionSlot | undefined;
  switch (a.action) {
    case 'idle': case 'run': case 'dash': case 'air': case 'respawn': case 'ko':
      locomotion = a.action; break;
  }
  if (!a.alive && a.action !== 'ko') return EMPTY_LAYERS;
  const u = a.utility;
  const utility = a.alive && u && u.progress < 1 &&
    (a.action === 'idle' || a.action === 'run' || a.action === 'dash' || a.action === 'guard');
  if (!locomotion && !utility) return EMPTY_LAYERS;
  const layers: MotionLayer[] = [];
  if (locomotion) {
    const q = bounded(a.actDur > 0 ? a.actT / a.actDur : .5);
    const strength = locomotion === 'run' || locomotion === 'dash' ? bounded((a.strideSpeed ?? 4.5) / 4.5)
      : locomotion === 'idle' ? .65 + .22 * Math.sin(a.time * 1.85)
      : locomotion === 'ko' ? smooth(q / .65)
      : .50 + .50 * Math.sin(Math.PI * q);
    layers.push({ key: CHARACTER_MOVES[a.charId].locomotion[locomotion], weight: strength });
  }
  if (utility) {
    const special = u.id === 'perch-return' || u.id === 'pet-reverse';
    const key = special ? (a.charId === 'duo' ? DUO_MECHANIC_ACCENT[u.id] : null) : UTILITY_ACCENT[a.charId][u.id];
    if (key) {
      const weight = smooth((u.progress + (u.id === 'perch-return' ? .14 : .035)) / .24) *
        (1 - smooth((u.progress - .38) / .62));
      layers.push({ key, weight });
    }
  }
  return layers;
}

export interface CombatMotionInput {
  charId: CharId;
  action: ActionKind;
  skill: string;
  loadout?: SkillLoadout;
  comboIndex: number;
  actT: number;
  actDur: number;
  alive: boolean;
  lead?: number;
  braced?: boolean;
  actionTiming?: ActionTiming;
}

interface PoseFlow {
  readonly before?: Key;
  readonly after?: Key;
  /** Cubic endpoint influences and ratios converting adjacent deltas to this segment. */
  readonly enter: number;
  readonly leave: number;
  readonly prevRate: number;
  readonly nextRate: number;
}

type TimedKey = readonly [Key, tick: number];

export interface CombatMotion {
  readonly from: Key;
  readonly to: Key;
  readonly amount: number;
  readonly yaw: number;
  readonly stance: Biped;
  readonly actor: CharId;
  readonly route?: Body;
  readonly flow?: PoseFlow;
  readonly gaitCarry?: number;
  readonly phase: 'anticipation' | 'contact' | 'follow' | 'recovery' | 'hold';
  readonly beat: number;
  /** Signed ticks from the last release, independent of the pose preparing the next beat. */
  readonly releaseAge?: number;
  readonly releaseIndex?: number;
}

const ZERO: V3 = [0, 0, 0];
const BODY_REST: Body = [0, 0, 0, 0, 0, 0];
const SUB_REST: Companion = [-0.61, 0, -0.16, 0.10, 0.96];
const PAWS_REST: Paws = [0, 0, 0, 0];
const ARM_REST: Arm = [0, 0, 0];
const LEG_REST: Leg = [0, 0];
const REST: Key = {};
const TAU = Math.PI * 2;

const stance: Record<CharId, Biped> = {
  girl: {
    left: [-0.49, -0.24, -0.77], right: [-0.39, -0.24, -0.63],
    legL: [-0.14, 0.19, 0.05], legR: [0.13, 0.14, 0.07],
  },
  office: {
    left: [-0.14, -0.21, -0.30], right: [-0.18, -0.23, -0.35],
    legL: [-1.42, 1.55, 0.12], legR: [-1.35, 1.50, 0.10],
  },
  duo: {},
};

// Anticipation and recoil differ even for equally fast moves: a jab snaps back,
// the second hit sweeps wider and the ender leaves weight over the front foot.
const RHYTHM: Record<Slot, { load: number; follow: number }> = {
  first: { load: .55, follow: .50 }, second: { load: .65, follow: .65 },
  third: { load: .62, follow: .69 }, finish: { load: .77, follow: .80 },
  charge: { load: .78, follow: .77 }, s1: { load: .59, follow: .65 },
  s2: { load: .71, follow: .64 }, s3: { load: .75, follow: .79 },
  ult: { load: .78, follow: .83 },
};

// Local pose arcs, not world motion. Each is zero at its two keyframes, so the
// silhouette can dip or bank through true depth without moving a contact beat.
// x / y / z; pitch / yaw / roll.
const CURVE: Record<CharId, Record<Slot, Body>> = {
  duo: {
    first: [-.046,.007,.017, .07,.065,-.11], second: [.060,.013,.021, .08,-.11,.13],
    third: [-.056,.034,-.014, -.08,.12,-.11], finish: [.035,.036,.016, -.12,.08,.08],
    charge: [.042,-.018,.021, -.09,-.13,.17], s1: [-.075,-.016,.025, .08,.13,-.16],
    s2: [.056,.013,-.008, -.08,-.09,.12], s3: [-.057,.058,-.014, -.16,.08,-.12],
    ult: [.082,.036,-.022, .13,.13,-.19],
  },
  office: {
    first: [.047,.001,.013, -.10,.07,-.09], second: [-.054,.001,.017, -.06,-.13,.10],
    third: [-.078,.006,-.021, -.12,.15,-.14], finish: [.029,.003,.017, .09,-.10,.09],
    charge: [-.039,.004,-.013, -.12,.07,-.11], s1: [.081,.004,-.061, -.10,.20,-.22],
    s2: [-.052,.001,.010, -.07,-.077,.15], s3: [.037,.004,-.047, -.13,.08,-.07],
    ult: [-.070,.008,-.029, -.12,.13,.20],
  },
  girl: {
    first: [-.033,-.014,-.006, -.07,.08,-.07], second: [.061,-.024,-.022, -.08,-.20,.13],
    third: [-.087,-.017,-.025, -.12,.19,.16], finish: [.053,.048,-.021, -.15,-.17,-.14],
    charge: [.055,-.021,.012, -.07,-.19,-.11], s1: [-.058,-.025,-.012, .07,.20,.18],
    s2: [.070,-.022,-.033, -.08,-.25,-.17], s3: [-.058,.057,-.035, -.13,.13,.17],
    ult: [.074,.045,-.030, -.15,.18,-.16],
  },
};

type Segment = 'gather' | 'deliver' | 'catch' | 'recover';
const SEGMENT_SCALE: Record<Segment, Body> = {
  gather: [-.56, -.46, -.62, -.55, -.57, -.49], deliver: [1, 1, 1, 1, 1, 1],
  catch: [.82, -.52, -.55, .73, .61, .76], recover: [-.40, -.27, -.36, -.35, -.46, -.32],
};
function routeFor(a: CombatMotionInput, slot: Slot, segment: Segment, beat: number, equipped: boolean): Body {
  const q = CURVE[a.charId][slot];
  const steps = SEGMENT_SCALE[segment];
  const mirror = (beat % 2 && (slot === 'ult' || a.charId === 'office' && slot === 's1') ? -1 : 1)
    * (a.charId === 'office' && equipped && slot === 's1' || a.charId === 'girl' && equipped && slot === 's3' ? -1 : 1);
  return [q[0] * steps[0] * mirror, q[1] * steps[1], q[2] * steps[2],
    q[3] * steps[3], q[4] * steps[4] * mirror, q[5] * steps[5] * mirror];
}

const COMBOS: Slot[] = ['first', 'second', 'third', 'finish'];
const SKILLS = ['s1', 's2', 's3'] as const;
const KITS = new Map<string, ReturnType<typeof resolveLoadout>>();
const ticks = (seconds: number) => Math.max(1, Math.round(seconds * 30));
const bounded = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => { const q = bounded(x); return q * q * (3 - 2 * q); };

export function combatMotionTiming(a: CombatMotionInput) {
  const skill = a.action === 'skill1' ? 0 : a.action === 'skill2' ? 1 : a.action === 'skill3' ? 2 : undefined;
  if (skill === undefined && a.action !== 'ult' && a.action !== 'attack') return null;
  const char = getChar(a.charId);
  let kit: Pick<typeof char, 'skills' | 'ult'> = char;
  if (skill !== undefined && a.loadout?.some(pick => pick !== 'base')) {
    const key = a.charId + ':' + a.loadout.join(',');
    let cached = KITS.get(key);
    if (!cached) {
      cached = resolveLoadout(a.charId, a.loadout);
      KITS.set(key, cached);
    }
    kit = cached;
  }
  let nominal: { slot: Slot; windup: number; active: number; recovery: number; interval: number; firstHit: number; hits: number };
  if (a.action === 'ult') {
    const windup = 8;
    nominal = { slot: 'ult', windup, active: Math.max(20, ticks(kit.ult.dur) - windup), recovery: 10,
      interval: kit.ult.interval, firstHit: 6, hits: kit.ult.hits };
  } else if (skill !== undefined) {
    const s = kit.skills[skill];
    const active = ticks(s.active), recovery = ticks(s.recovery);
    // 联动缩短的部分来自起手段；保持生效与收招时刻与权威时长一致。
    const nominalWindup = Math.max(2, ticks(s.windup));
    const windup = a.actDur > 0
      ? Math.min(nominalWindup, Math.max(2, a.actDur - active - recovery))
      : nominalWindup;
    const interval = s.hits > 1 && s.interval > 0 && s.kind !== 'zone' && s.kind !== 'projectile' ? s.interval : 0;
    nominal = { slot: SKILLS[skill], windup, active, recovery, interval, firstHit: interval || 1, hits: interval ? s.hits : 1 };
  } else {
    const fromSkill = /^combo([1-4])$/.exec(a.skill);
    const index = Math.max(0, Math.min(3, (fromSkill ? Number(fromSkill[1]) : a.comboIndex || 1) - 1));
    const charged = a.skill === 'charge';
    const d = charged ? char.charge : char.combo[index];
    nominal = { slot: charged ? 'charge' : COMBOS[index], windup: ticks(d.windup), active: ticks(d.active),
      recovery: ticks(d.recovery), interval: 0, firstHit: 1, hits: 1 };
  }
  const actual = a.actionTiming;
  if (!actual || ![actual.windup, actual.active, actual.recovery, actual.firstHit, actual.repeat].every(Number.isFinite)
    || actual.windup < 0 || actual.active < 1 || actual.recovery < 0 || actual.firstHit < 1 || actual.firstHit > actual.active) return nominal;
  return { ...nominal, ...actual, interval: Math.max(0, actual.repeat), hits: actual.hits ?? nominal.hits };
}

function reaction(a: CombatMotionInput): CombatMotion | null {
  const poses = CHARACTER_MOVES[a.charId].reaction;
  const result = (from: Key, to: Key, amount: number, phase: CombatMotion['phase']): CombatMotion =>
    ({ from, to, amount, phase, yaw: 0, beat: -1, actor: a.charId, stance: stance[a.charId] });
  if (a.action === 'guard') return result(REST, a.braced ? poses.brace : poses.guard, 1, 'hold');
  if (a.action === 'stun') return result(REST, poses.stun, .85 + .15 * Math.sin(a.actT * .55), 'hold');
  const t = a.actDur > 0 ? bounded(a.actT / a.actDur) : 0;
  if (a.action === 'hit') {
    // Immediate recoil; the attacker has already connected. Keep the first
    // silhouette long enough to read, then visibly catch the fall on a foot/caster.
    return t < .60
      ? result(poses.hit, poses.hitSettle, smooth((t - .16) / .44), t <= .16 ? 'contact' : 'recovery')
      : result(poses.hitSettle, REST, smooth((t - .60) / .40), 'recovery');
  }
  if (a.action === 'dodge') {
    const deepest = a.charId === 'office' ? .62 : a.charId === 'duo' ? .38 : .48;
    const settle = deepest + (1 - deepest) * .57;
    return t < deepest ? result(REST, poses.dodge, smooth(t / deepest), 'anticipation')
      : t < settle ? result(poses.dodge, poses.dodgeLand, smooth((t - deepest) / (settle - deepest)), 'recovery')
      : result(poses.dodgeLand, REST, smooth((t - settle) / (1 - settle)), 'recovery');
  }
  return null;
}

const SUPPORT_CASTS: Record<string, SupportSkillId> = {
  support_relay_shield: 'relay-shield', support_desk_cleanse: 'desk-cleanse', support_light_step: 'light-step',
};
const SUPPORT_POSES: Record<SupportSkillId, readonly [Key, Key]> = {
  'relay-shield': [
    { body: [0,-.08,-.062,.15,0,0], quad: { spine:[.13,0,-.12], head:[-.18,0,.08], paws:[.14,.13,.24,.25] },
      partner:{ head:[-.28,.16,0], paws:[.15,.16,.23,.24] } },
    { body: [0,.033,-.025,-.17,0,.08], quad: { spine:[-.1,0,.16], head:[-.24,-.12,0], tail:[-.18,.27,.14] },
      partner:{ head:[-.22,-.22,0], spine:[-.17,.12,0], tail:[-.18,-.25,.13] } },
  ],
  'desk-cleanse': [
    { body: [0,.005,-.029,.14,-.12,-.06], biped:{ spine:[.18,-.14,-.09], left:[-.43,-.14,-.35], right:[-.48,.04,-.25], head:[.11,-.12,0] } },
    { body: [0,.019,0,-.09,.13,.055], biped:{ spine:[-.12,.11,.07], left:[-.34,-.27,-.28], right:[-.39,.28,-.21], head:[-.13,.08,0] } },
  ],
  'light-step': [
    { body: [.024,-.105,-.03,.09,.12,-.11], biped:{ hip:[.16,.12,-.08], spine:[.16,-.12,.08], left:[-.46,-.17,-.37], right:[.32,-.03,-.20], legL:[-.31,.46,.08], legR:[.16,.30,.03] } },
    { body: [-.02,.02,.03,.11,-.10,.08], biped:{ hip:[.12,-.12,.05], spine:[.16,.18,-.09], left:[.28,-.05,-.23], right:[-.47,.06,-.36], legL:[-.13,.24,.07], legR:[.09,.25,.03] } },
  ],
};

export function sampleCombatMotion(a: CombatMotionInput): CombatMotion | null {
  if (!a.alive) return null;
  const timing = combatMotionTiming(a);
  if (!timing) return reaction(a);
  const support = SUPPORT_CASTS[a.skill];
  if (support) {
    const [prepare, release] = SUPPORT_POSES[support];
    const windup = Math.max(1, timing.windup);
    const active = Math.max(1, timing.active);
    const span = Math.max(windup + active + 1, a.actDur);
    const t = Math.max(0, Math.min(span, a.actT));
    const peak = windup + active;
    const result = (from: Key, to: Key, amount: number, phase: CombatMotion['phase']): CombatMotion =>
      ({ from, to, amount: smooth(amount), phase, yaw: 0, beat: -1, actor: a.charId, stance: stance[a.charId] });
    if (t < windup) return result(REST, prepare, t / windup, 'anticipation');
    if (t < peak) return result(prepare, release, (t - windup) / active, 'contact');
    return result(release, REST, (t - peak) / (span - peak), 'recovery');
  }
  const idx = SKILLS.indexOf(timing.slot as SkillSlot);
  const equipped = idx >= 0 && a.loadout?.[idx] === 'alt';
  const moves = CHARACTER_MOVES[a.charId];
  const dog = a.charId === 'duo' && a.lead === 1 ? moves.dogLead : undefined;
  const variant = equipped ? dog?.alternate[SKILLS[idx]] ?? moves.alternate[SKILLS[idx]] : dog?.base[timing.slot];
  const clip = variant?.clip ?? moves.clips[timing.slot];
  const phrase = variant?.phrase ?? moves.phrases[timing.slot];
  const weight = RHYTHM[timing.slot];
  const total = a.actionTiming ? timing.windup + timing.active + timing.recovery
    : a.actDur || timing.windup + timing.active + timing.recovery;
  const activeEnd = Math.min(total, timing.windup + timing.active);
  const prepAt = timing.windup * (phrase.load ?? weight.load);
  const contactAt = Math.min(activeEnd, timing.windup + timing.firstHit);
  const t = Math.max(0, Math.min(total, a.actT));
  const yaw = TAU * (clip.turns ?? 0) * smooth((t - timing.windup) / Math.max(1, timing.active));
  const maxBeat = timing.interval > 0 ? Math.max(0, Math.min(timing.hits - 1, Math.floor((activeEnd - contactAt) / timing.interval))) : 0;
  const beat = maxBeat ? Math.min(maxBeat, Math.floor(Math.max(0, t - contactAt) / timing.interval)) : 0;
  const last = contactAt + beat * timing.interval;
  const first = clip.beatContacts?.[0] ?? clip.contact;
  const second = clip.alternateContact ?? (timing.slot === 'ult' && a.charId !== 'office' ? clip.follow : first);
  const atBeat = (n: number) => clip.beatContacts?.[n] ??
    (n === maxBeat && n > 1 && phrase.ender ? phrase.ender : n % 2 ? second : first);
  // Transfer walk momentum at the first and last part of travelling moves,
  // without advancing their planted contact poses.
  const gaitCarry = t < prepAt ? 1 - smooth(t / Math.max(.001, prepAt))
    : t > activeEnd ? smooth((t - activeEnd) / Math.max(.001, total - activeEnd)) : 0;
  const out = (from: Key, to: Key, start: number, end: number, phase: CombatMotion['phase'],
    poseBeat = -1, segment?: Segment, before?: TimedKey, after?: TimedKey): CombatMotion => {
    const duration = Math.max(.001, end - start);
    const p = bounded((t - start) / duration);
    const q = 1 - p;
    return { from, to, amount: phase === 'contact' ? 1 : smooth(p), yaw, phase, beat: poseBeat, actor: a.charId,
      releaseAge: t - last, releaseIndex: beat,
      stance: stance[a.charId], gaitCarry, route: segment ? routeFor(a, timing.slot, segment, Math.max(0, poseBeat), equipped) : undefined,
      flow: before || after ? { before: before?.[0], after: after?.[0], enter: p * q * q, leave: -p * p * q,
        prevRate: before && start > before[1] ? duration / (start - before[1]) : 0,
        nextRate: after && after[1] > end ? duration / (after[1] - end) : 0 } : undefined };
  };
  const tell = phrase.tell;
  const tellAt = tell ? prepAt * tell.at : 0;
  if (t < prepAt) {
    if (tell && t < tellAt) return out(REST, tell.key, 0, tellAt, 'anticipation', -1, 'gather', undefined, [clip.prepare, prepAt]);
    return out(tell?.key ?? REST, clip.prepare, tellAt, prepAt, 'anticipation', -1, 'gather',
      tell ? [REST, 0] : undefined, [first, contactAt]);
  }
  if (t < contactAt) {
    return out(clip.prepare, first, prepAt, contactAt, 'anticipation', -1, 'deliver', [tell?.key ?? REST, tellAt]);
  }
  const hold = Math.min(phrase.hold ?? .8, (maxBeat ? timing.interval : total - contactAt) * .26);
  const heldUntil = last + hold;
  const current = atBeat(beat);
  if (t <= heldUntil) return out(current, current, last, heldUntil, 'contact', beat);
  if (beat < maxBeat) {
    const reset = last + timing.interval * .52;
    const nextTick = last + timing.interval;
    const next = atBeat(beat + 1);
    const coil = phrase.reset ?? clip.prepare;
    return t < reset
      ? out(current, coil, heldUntil, reset, 'follow', beat, 'catch', undefined, [next, nextTick])
      : out(coil, next, reset, nextTick, 'anticipation', beat + 1, 'deliver', [current, heldUntil]);
  }
  const followAt = last + Math.max(hold, (total - last) * (phrase.follow ?? weight.follow) * .56);
  const land = phrase.land;
  const landAt = land ? followAt + (total - followAt) * land.at : total;
  if (t < followAt) return out(current, clip.follow, heldUntil, followAt, 'follow', beat, 'catch',
    undefined, [land?.key ?? REST, landAt]);
  if (!land || t < landAt) return out(clip.follow, land?.key ?? REST, followAt, landAt, 'recovery', beat, 'recover',
    [current, heldUntil], land ? [REST, total] : undefined);
  return out(land.key, REST, landAt, total, 'recovery', beat, 'recover', [clip.follow, followAt]);
}

// A through-key keeps velocity only for channels continuing in the same
// direction. A real reversal or a held hit keeps the existing deliberate stop.
function slope(step: number, adjacent: number): number {
  if (step > 0 && adjacent > 0) return Math.min(step, adjacent);
  if (step < 0 && adjacent < 0) return Math.max(step, adjacent);
  return 0;
}

function channel(s: CombatMotion, a: number, b: number, before: number, after: number): number {
  const flow = s.flow;
  const step = b - a;
  const value = a + step * s.amount;
  if (!flow || step === 0) return value;
  return value + flow.enter * slope(step, (a - before) * flow.prevRate)
    + flow.leave * slope(step, (after - b) * flow.nextRate);
}

export function combatBody(s: CombatMotion, out: {
  x: number; y: number; z: number; rotX: number; rotY: number; rotZ: number;
  subX: number; subY: number; subZ: number; subRotY: number; subScale: number;
}) {
  const a = s.from.body ?? BODY_REST, b = s.to.body ?? BODY_REST, k = s.amount;
  const prev = s.flow?.before?.body ?? BODY_REST, next = s.flow?.after?.body ?? BODY_REST;
  const u = s.from.sub ?? SUB_REST, v = s.to.sub ?? SUB_REST;
  const p = s.flow?.before?.sub ?? SUB_REST, q = s.flow?.after?.sub ?? SUB_REST;
  const curve = s.route ?? BODY_REST, through = 4 * k * (1 - k);
  out.x = channel(s, a[0], b[0], prev[0], next[0]) + curve[0] * through;
  out.y = channel(s, a[1], b[1], prev[1], next[1]) + curve[1] * through;
  out.z = channel(s, a[2], b[2], prev[2], next[2]) + curve[2] * through;
  out.rotX = channel(s, a[3], b[3], prev[3], next[3]) + curve[3] * through;
  out.rotY = channel(s, a[4], b[4], prev[4], next[4]) + s.yaw + curve[4] * through;
  out.rotZ = channel(s, a[5], b[5], prev[5], next[5]) + curve[5] * through;
  // Preserve the partner silhouette and lateral separation during throws.
  out.subX = Math.min(-.47, channel(s, u[0], v[0], p[0], q[0]) - .41 * curve[0] * through);
  out.subY = channel(s, u[1], v[1], p[1], q[1]) - .22 * curve[1] * through;
  out.subZ = channel(s, u[2], v[2], p[2], q[2]) - .78 * curve[2] * through;
  out.subRotY = channel(s, u[3], v[3], p[3], q[3]) - .59 * curve[4] * through;
  out.subScale = Math.max(.94, channel(s, u[4], v[4], p[4], q[4]));
}

const blend3 = (s: CombatMotion, a: V3, b: V3, p: V3, q: V3): V3 =>
  [channel(s, a[0], b[0], p[0], q[0]), channel(s, a[1], b[1], p[1], q[1]), channel(s, a[2], b[2], p[2], q[2])];
const blendArm = (s: CombatMotion, a: Arm, b: Arm, p: Arm, q: Arm): Required<Arm> =>
  [channel(s, a[0], b[0], p[0], q[0]), channel(s, a[1], b[1], p[1], q[1]), channel(s, a[2], b[2], p[2], q[2]),
    channel(s, a[3] ?? 0, b[3] ?? 0, p[3] ?? 0, q[3] ?? 0)];
const blendLeg = (s: CombatMotion, a: Leg, b: Leg, p: Leg, q: Leg): Required<Leg> =>
  [channel(s, a[0], b[0], p[0], q[0]), channel(s, a[1], b[1], p[1], q[1]), channel(s, a[2] ?? 0, b[2] ?? 0, p[2] ?? 0, q[2] ?? 0)];

export function combatBiped(s: CombatMotion) {
  const prev = s.flow?.before ?? REST, next = s.flow?.after ?? REST;
  const a = s.from.biped, b = s.to.biped, p = prev.biped, q = next.biped, r = s.stance;
  const hip = (key: Key, frame?: Biped): V3 => {
    if (s.actor !== 'girl') return ZERO;
    if (frame?.hip) return frame.hip;
    const body = key.body ?? BODY_REST, spine = frame?.spine ?? ZERO;
    return [.17 * body[3], -.48 * spine[1] + .18 * body[4], -.31 * body[5]];
  };
  const wrist = (frame: Biped | undefined, side: 'left' | 'right'): V3 => {
    const authored = side === 'left' ? frame?.handL : frame?.handR;
    if (authored) return authored;
    const arm = frame?.[side] ?? r[side] ?? ARM_REST;
    const extension = bounded((-arm[0] - .30) * .78), seated = s.actor === 'office', sign = side === 'left' ? 1 : -1;
    return [(seated ? -.12 : -.18) * extension + .052 * arm[2],
      sign * (.36 * (arm[3] ?? 0) + (seated ? .19 : .09) * extension),
      sign * (.22 * arm[1] - .10 * extension)];
  };
  return {
    hip: blend3(s, hip(s.from, a), hip(s.to, b), hip(prev, p), hip(next, q)),
    spine: blend3(s, a?.spine ?? ZERO, b?.spine ?? ZERO, p?.spine ?? ZERO, q?.spine ?? ZERO),
    head: blend3(s, a?.head ?? ZERO, b?.head ?? ZERO, p?.head ?? ZERO, q?.head ?? ZERO),
    left: blendArm(s, a?.left ?? r.left ?? ARM_REST, b?.left ?? r.left ?? ARM_REST, p?.left ?? r.left ?? ARM_REST, q?.left ?? r.left ?? ARM_REST),
    right: blendArm(s, a?.right ?? r.right ?? ARM_REST, b?.right ?? r.right ?? ARM_REST, p?.right ?? r.right ?? ARM_REST, q?.right ?? r.right ?? ARM_REST),
    handL: blend3(s, wrist(a, 'left'), wrist(b, 'left'), wrist(p, 'left'), wrist(q, 'left')),
    handR: blend3(s, wrist(a, 'right'), wrist(b, 'right'), wrist(p, 'right'), wrist(q, 'right')),
    sling: blend3(s, a?.sling ?? ZERO, b?.sling ?? ZERO, p?.sling ?? ZERO, q?.sling ?? ZERO),
    legL: blendLeg(s, a?.legL ?? r.legL ?? LEG_REST, b?.legL ?? r.legL ?? LEG_REST, p?.legL ?? r.legL ?? LEG_REST, q?.legL ?? r.legL ?? LEG_REST),
    legR: blendLeg(s, a?.legR ?? r.legR ?? LEG_REST, b?.legR ?? r.legR ?? LEG_REST, p?.legR ?? r.legR ?? LEG_REST, q?.legR ?? r.legR ?? LEG_REST),
  };
}

export function combatQuad(s: CombatMotion, partner: boolean) {
  const motion = (k: Key) => partner ? k.partner : k.quad;
  const prev = s.flow?.before ?? REST, next = s.flow?.after ?? REST;
  const a = motion(s.from), b = motion(s.to), c = motion(prev), d = motion(next);
  const l = a?.paws ?? PAWS_REST, r = b?.paws ?? PAWS_REST, p = c?.paws ?? PAWS_REST, q = d?.paws ?? PAWS_REST;
  const paws: Paws = [channel(s, l[0], r[0], p[0], q[0]), channel(s, l[1], r[1], p[1], q[1]),
    channel(s, l[2], r[2], p[2], q[2]), channel(s, l[3], r[3], p[3], q[3])];
  const tail = (key: Key, q?: Quad): V3 => q?.tail ?? [-(q?.paws?.[2] ?? 0) * .23,
    -.74 * (q?.head?.[1] ?? 0) - .34 * (partner ? key.sub?.[3] ?? 0 : key.body?.[4] ?? 0),
    -.56 * (q?.spine?.[2] ?? 0) - .27 * (key.body?.[5] ?? 0)];
  const haunch = (key: Key, q?: Quad): V3 => q?.haunch ?? [
    -.38 * (q?.spine?.[0] ?? 0) + .15 * ((q?.paws?.[2] ?? 0) + (q?.paws?.[3] ?? 0)),
    -.42 * (q?.head?.[1] ?? 0) + .39 * (partner ? key.sub?.[3] ?? 0 : key.body?.[4] ?? 0),
    -.46 * (q?.spine?.[2] ?? 0) + .14 * ((q?.paws?.[2] ?? 0) - (q?.paws?.[3] ?? 0)),
  ];
  return { paws, spine: blend3(s, a?.spine ?? ZERO, b?.spine ?? ZERO, c?.spine ?? ZERO, d?.spine ?? ZERO),
    head: blend3(s, a?.head ?? ZERO, b?.head ?? ZERO, c?.head ?? ZERO, d?.head ?? ZERO),
    tail: blend3(s, tail(s.from, a), tail(s.to, b), tail(prev, c), tail(next, d)),
    haunch: blend3(s, haunch(s.from, a), haunch(s.to, b), haunch(prev, c), haunch(next, d)) };
}
