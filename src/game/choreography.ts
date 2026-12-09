import { getChar } from '../shared/characters.js';
import { resolveLoadout } from '../shared/loadouts.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import type { ActionKind, ActionTiming, CharId } from '../shared/types.js';

type V3 = readonly [number, number, number];
type Body = readonly [x: number, y: number, z: number, pitch: number, yaw: number, roll: number];
type Companion = readonly [x: number, y: number, z: number, yaw: number, scale: number];
type Arm = readonly [pitch: number, flare: number, elbow: number, yaw?: number];
type Leg = readonly [pitch: number, knee: number, flare?: number];
type Paws = readonly [frontL: number, frontR: number, rearL: number, rearR: number];

interface Biped {
  hip?: V3;
  spine?: V3;
  head?: V3;
  left?: Arm;
  right?: Arm;
  legL?: Leg;
  legR?: Leg;
}

interface Quad {
  paws?: Paws;
  spine?: V3;
  head?: V3;
  tail?: V3;
  haunch?: V3;
}

interface Key {
  body?: Body;
  sub?: Companion;
  biped?: Biped;
  quad?: Quad;
  partner?: Quad;
}

interface Clip {
  prepare: Key;
  contact: Key;
  follow: Key;
  /** Active-only revolutions; each completes before returning to the guard pose. */
  turns?: number;
  /** The second contact of a repeating move, e.g. the partner's follow-through. */
  alternateContact?: Key;
}

type Slot = 'first' | 'second' | 'third' | 'finish' | 'charge' | 's1' | 's2' | 's3' | 'ult';
type Table = Record<Slot, Clip>;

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

export interface CombatMotion {
  readonly from: Key;
  readonly to: Key;
  readonly amount: number;
  readonly yaw: number;
  readonly stance: Biped;
  readonly actor: CharId;
  readonly route?: Body;
  readonly phase: 'anticipation' | 'contact' | 'follow' | 'recovery' | 'hold';
  readonly beat: number;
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

// The keyframes are offsets from the GLB bind pose, in game-world metres and radians.
// The four contacts are read from the silhouettes, not from body squash or global spins.
const girlWall: Clip = {
  prepare: { body: [-.065,-.046,-.073,-.08,.19,.09], biped: { hip: [.08,-.17,-.075], spine: [.04,.28,.17], right: [-.16,-.24,-1.08], left: [-.54,-.19,-.80], legL: [-.14,.46,.11], legR: [.20,.28,.14] } },
  contact: { body: [ .035,-.013,.145,.15,-.24,-.06], biped: { hip: [-.02,.21,.095], spine: [.04,-.29,-.10], head: [-.04,.17,0], right: [-1.24,-.08,-.08], left: [-.49,-.22,-.89], legL: [-.26,.29,.07], legR: [.25,.15,.07] } },
  follow:  { body: [ .026,-.036,.096,.106,-.11,-.02], biped: { hip: [.015,.082,.04], spine: [.06,-.17,-.05], right: [-.82,-.14,-.46], left: [-.41,-.24,-.71], legL: [-.20,.29,.08], legR: [.18,.24,.08] } },
};

const girl: Table = {
  first: girlWall,
  second: {
    prepare: { body: [.06,-.045,-.055,-.06,-.27,-.09], biped: { spine: [.02,-.26,-.07], left: [-.24,.20,-1.22,-.16], right: [-.46,-.22,-.69], legL: [-.12,.32,.11], legR: [.14,.30,.08] } },
    contact: { body: [-.07,-.025,.12,.13,.36,.10], biped: { spine: [.09,.30,.09], left: [-.93,.11,-.44,.56], right: [-.42,-.28,-.93], legL: [-.22,.28,.07], legR: [.16,.19,.08] } },
    follow:  { body: [-.04,-.025,.085,.07,.24,.04], biped: { spine: [.04,.20,.04], left: [-.66,-.09,-.61,.28], right: [-.42,-.25,-.73] } },
  },
  third: {
    prepare: { body: [.07,-.064,-.028,-.04,-.28,-.10], biped: { hip: [-.04,.18,.07], spine: [-.04,-.32,-.12], head: [0,.22,.04], legR: [-.68,1.17,.13], legL: [.13,.42,.08], right: [-.20,.18,-.74] } },
    contact: { body: [-.08,.035,.075,-.22,.29,.19], biped: { hip: [-.08,-.28,-.15], spine: [-.15,.35,.10], head: [.12,-.20,-.09], legR: [-1.33,.18,.34], legL: [.19,.30,.12], left: [-.44,.31,-.53], right: [.27,.19,-.60] } },
    follow:  { body: [-.03,-.061,.036,-.045,.11,.065], biped: { hip: [.06,-.13,-.08], spine: [.12,.20,.04], legR: [-.63,.94,.10], legL: [.08,.51,.10], left: [-.37,-.15,-.70], right: [-.31,-.08,-.68] } },
  },
  finish: {
    // 两段高低差：压后脚，斜向上提肩出手，再由前膝接住重量。
    prepare: { body: [-.063,-.115,-.079,-.12,-.25,.09], biped: { hip: [.09,.23,-.06], spine: [-.18,-.34,.12], left: [-1.08,.07,-1.12], right: [-1.71,.19,-.69,-.19], legL: [-.40,.78,.11], legR: [-.01,.67,.15] } },
    contact: { body: [.062,.085,.135,.14,.27,-.13], biped: { hip: [-.13,-.20,.11], spine: [.15,.28,-.13], head: [-.19,-.16,.05], left: [-.86,-.09,-.26], right: [-1.43,.12,-.24,.29], legL: [-.49,.42,.16], legR: [.33,.58,.15] } },
    follow:  { body: [.039,-.098,.086,.185,.13,-.065], biped: { hip: [.16,-.12,.07], spine: [.18,.15,-.06], left: [-.61,-.20,-.52], right: [-.72,-.15,-.58], legL: [-.31,.68,.12], legR: [.12,.63,.14] } },
  },
  charge: {
    prepare: { body: [0,-.075,-.10,-.13,-.25,0], biped: { spine: [-.07,-.25,.04], left: [-.65,-.15,-.79], right: [ .21,.06,-1.15], legL: [-.32,.42,.10], legR: [.20,.51,.06] } },
    contact: { body: [0,-.05,.22,.22,.31,-.06], biped: { spine: [.17,.26,-.04], left: [-.61,-.15,-.71], right: [-1.25,-.07,-.05,.16], legL: [-.43,.48,.09], legR: [.25,.23,.07] } },
    follow:  { body: [0,-.07,.15,.12,.18,-.02], biped: { spine: [.08,.14,0], left: [-.55,-.18,-.70], right: [-.98,-.16,-.43], legL: [-.29,.46,.11], legR: [.16,.38,.07] } },
  },
  // 滑铲由模拟负责实际位移。上身低，两腿一伸一收，不再原地弹跳。
  s1: {
    prepare: { body: [.04,-.067,-.081,.11,-.14,-.065], biped: { hip: [.09,.15,.075], spine: [.15,-.21,-.15], left: [-.44,-.08,-.67], right: [-.52,-.17,-.82], legL: [-.26,.73,.13], legR: [.11,.54,.14] } },
    contact: { body: [-.066,-.178,.107,-.14,.126,.28], biped: { hip: [-.08,-.23,-.16], spine: [-.09,.31,.13], head: [.13,-.14,-.12], left: [-.23,.33,-.69], right: [.27,.23,-.54], legL: [.23,1.27,.20], legR: [-1.04,.09,.13] } },
    follow:  { body: [-.031,-.097,.064,.06,.05,.11], biped: { hip: [.06,-.13,-.085], spine: [.13,.15,.04], left: [-.38,.05,-.66], right: [-.05,.15,-.64], legL: [-.05,.84,.09], legR: [-.46,.48,.12] } },
  },
  // 延迟破防：先明显把出手侧往后拉，前脚支撑；命中时才跨中线扫出。
  s2: {
    prepare: { body: [.055,-.075,-.10,-.13,-.54,-.12], biped: { spine: [-.18,-.38,.06], left: [-1.05,.12,-.89,-.19], right: [-.85,.10,-1.0,-.17], legL: [-.21,.50,.13], legR: [.25,.46,.11] } },
    contact: { body: [-.06,-.04,.19,.16,.56,.11], biped: { spine: [.19,.42,.08], head: [.06,-.30,-.04], left: [-1.01,.17,-.35,.58], right: [-.91,.12,-.41,.36], legL: [-.44,.42,.11], legR: [.19,.23,.08] } },
    follow:  { body: [-.03,-.06,.10,.11,.34,.08], biped: { spine: [.08,.27,.05], left: [-.73,.05,-.59,.12], right: [-.64,-.05,-.65], legL: [-.28,.38,.09], legR: [.12,.31,.08] } },
  },
  // 挑空：收膝、支撑脚蹬地、右腿上挑；最后收膝接下一手。
  s3: {
    prepare: { body: [-.045,-.095,-.05,-.06,-.20,.09], biped: { spine: [.12,-.20,.02], legL: [-.05,.61,.09], legR: [-.52,1.23,.23], left: [-.44,-.04,-.83], right: [ .17,.17,-.72] } },
    contact: { body: [-.04,.135,.14,-.17,.20,.13], biped: { spine: [-.16,.22,-.09], head: [.09,0,-.05], legL: [.27,.51,.10], legR: [-1.48,.14,.26], left: [-.99,.20,-.61], right: [.19,.18,-.46] } },
    follow:  { body: [0,.025,.075,-.09,.12,.07], biped: { spine: [-.11,.14,-.04], legL: [.10,.32,.11], legR: [-.84,1.04,.12], left: [-.55,-.05,-.73], right: [-.30,.06,-.65] } },
  },
  ult: {
    prepare: { body: [-.052,-.094,-.053,-.09,-.39,.14], biped: { hip: [.09,.28,-.12], spine: [-.08,-.34,.13], left: [-.96,.20,-1.30], right: [.18,.29,-1.15], legL: [-.30,.68,.18], legR: [.14,.45,.13] } },
    contact: { body: [.09,-.057,.124,.12,.43,-.19], biped: { hip: [-.04,-.27,.14], spine: [.12,.36,-.12], head: [-.15,-.21,.12], left: [-1.19,.27,-.18,.33], right: [-.21,.34,-.88], legL: [-.42,.53,.18], legR: [.22,.66,.15] } },
    alternateContact: { body: [-.086,.145,.138,-.24,-.43,.26], biped: { hip: [-.18,.28,-.15], spine: [-.20,-.38,.15], head: [.09,.21,-.11],
      left: [-.37,.35,-.86], right: [-1.35,.24,-.16,-.29], legL: [.27,.50,.14], legR: [-1.34,.29,.25] } },
    follow: { body: [-.029,-.096,.075,.19,-.25,.105], biped: { hip: [.14,.18,-.11], spine: [.22,-.23,.08], left: [-.32,.24,-.90], right: [-.88,.14,-.43,-.18], legL: [-.31,.59,.12], legR: [.09,.57,.14] } },
  },
};

const office: Table = {
  first: {
    prepare: { body: [0,.005,-.045,-.05,-.13,.07], biped: { spine: [-.05,-.17,.06], right: [.11,-.05,-.81] } },
    contact: { body: [.015,.01,.09,.10,.16,-.045], biped: { spine: [.15,.25,-.06], right: [-.92,-.12,-.02], left: [-.24,-.18,-.51] } },
    follow:  { body: [0,.005,.045,.06,.10,-.02], biped: { spine: [.10,.16,0], right: [-.53,-.18,-.41] } },
  },
  second: {
    prepare: { body: [-.02,.006,-.05,-.06,.21,-.08], biped: { spine: [-.05,.22,-.08], left: [.01,.20,-.95] } },
    contact: { body: [.035,.01,.07,.10,-.27,.06], biped: { spine: [.07,-.31,.05], left: [-.93,.21,-.38,.38], right: [-.22,-.19,-.54] } },
    follow:  { body: [.015,.008,.04,.06,-.18,.04], biped: { spine: [.08,-.17,.05], left: [-.55,-.05,-.56] } },
  },
  third: {
    prepare: { body: [0,.012,-.07,-.12,-.34,.11], biped: { spine: [-.10,-.15,.08], left: [-.49,-.18,-.71], right: [-.35,-.17,-.60] } },
    contact: { body: [-.04,.025,.12,.12,.44,-.12], biped: { spine: [.11,.16,-.09], head: [-.09,-.18,0], left: [-.72,.06,-.46], right: [-.85,.11,-.27] } },
    follow:  { body: [-.025,.012,.08,.06,.23,-.07], biped: { spine: [.08,.11,-.05], right: [-.52,-.15,-.48] } },
  },
  finish: {
    prepare: { body: [0,.018,-.06,-.22,0,0], biped: { spine: [-.20,0,0], left: [-1.46,.11,-.67], right: [-1.47,.12,-.70] } },
    contact: { body: [0,.02,.14,.20,.09,0], biped: { spine: [.27,.08,0], head: [-.13,0,0], left: [-.78,-.18,-.17], right: [-.84,-.15,-.15] } },
    follow:  { body: [0,.006,.08,.14,.04,0], biped: { spine: [.17,0,0], left: [-.54,-.18,-.45], right: [-.57,-.18,-.49] } },
  },
  charge: {
    prepare: { body: [0,.025,-.10,-.28,-.17,.05], biped: { spine: [-.24,-.16,.05], left: [ .16,.08,-.92], right: [ .14,.07,-.92] } },
    contact: { body: [0,.025,.17,.22,.11,0], biped: { spine: [.22,.12,0], left: [-.97,-.13,-.14], right: [-1.05,-.12,-.09] } },
    follow:  { body: [0,.015,.08,.11,.06,0], biped: { spine: [.13,.06,0], left: [-.70,-.18,-.47], right: [-.73,-.17,-.48] } },
  },
  // 身体留在椅子上，低位环转和伸臂扫，不再凌空多次翻滚。
  s1: {
    turns: 1,
    prepare: { body: [-.071,.006,-.052,-.078,-.43,.16],
      biped: { spine: [-.08,-.31,-.17], head: [.05,.28,.08], left: [-.41,-.17,-.65], right: [-.30,-.21,-.75],
        legL: [-1.39,1.55,.09], legR: [-1.34,1.58,.15] } },
    contact: { body: [.063,.011,.076,.087,.15,-.22],
      biped: { spine: [.11,.27,.15], head: [-.075,-.31,.11], left: [-.91,.43,-.26,.31], right: [-.42,.18,-.61,-.12],
        legL: [-1.46,1.52,.155], legR: [-1.27,1.55,.14] } },
    alternateContact: { body: [-.063,.012,-.039,.074,-.10,.20],
      biped: { spine: [.09,-.24,-.15], head: [-.081,.31,-.08], right: [-.95,.42,-.28,.26], left: [-.43,.17,-.61,-.12],
        legL: [-1.29,1.55,.10], legR: [-1.46,1.49,.15] } },
    follow: { body: [.027,.004,-.023,.05,.23,.079], biped: { spine: [.12,-.23,-.08], head: [-.06,.17,.04],
      left: [-.56,.12,-.43], right: [-.43,.15,-.61], legL: [-1.38,1.53,.14], legR: [-1.36,1.54,.08] } },
  },
  // 单手向瞄准落点甩杯。没有本体前冲或左右横扫。
  s2: {
    prepare: { body: [-.046,0,-.043,-.10,-.27,.08], biped: { spine: [-.12,.18,-.11], head: [.07,-.19,.07], right: [-.32,.29,-1.13,-.29], left: [-.28,-.17,-.51] } },
    contact: { body: [.082,0,.053,.09,.23,-.12], biped: { spine: [.19,-.21,.12], head: [.03,.22,-.04], right: [-1.38,.15,-.18,.45], left: [-.30,-.22,-.49] } },
    follow: { body: [.045,0,.030,.07,.12,-.06], biped: { spine: [.085,-.10,.03], right: [-.84,-.031,-.41,.21], left: [-.31,-.19,-.51] } },
  },
  // 双手推出，再由椅背吃掉后坐；与泼洒的单臂抛物动作区分。
  s3: {
    prepare: { body: [0,.01,-.05,-.17,0,0], biped: { spine: [-.15,0,0], left: [-.65,-.25,-.86], right: [-.65,-.25,-.86] } },
    contact: { body: [0,.02,.07,.06,0,0], biped: { spine: [.16,0,0], left: [-1.11,-.12,-.07], right: [-1.11,-.12,-.07] } },
    follow:  { body: [0,.007,-.05,-.22,0,0], biped: { spine: [-.14,0,0], head: [-.09,0,0], left: [-.68,-.23,-.48], right: [-.68,-.23,-.48] } },
  },
  ult: {
    prepare: { body: [.041,.015,-.079,-.28,-.23,.16], biped: { spine: [-.20,.14,-.13], head: [.08,.17,.08],
      left: [-.48,-.19,-.82], right: [-.42,-.16,-.93], legL: [-1.33,1.50,.13], legR: [-1.45,1.54,.15] } },
    contact: { body: [-.081,.034,.116,.195,.17,-.19], biped: { spine: [.22,-.12,.13], head: [-.18,-.07,.10],
      left: [-1.21,-.13,-.21,.23], right: [-.51,-.21,-.66], legL: [-1.46,1.52,.13], legR: [-1.33,1.50,.11] } },
    alternateContact: { body: [.082,.018,.062,.15,-.32,.18], biped: { spine: [.16,.31,-.11], head: [-.09,.23,-.125],
      left: [-.41,-.18,-.63], right: [-1.26,.23,-.19,.35], legL: [-1.34,1.59,.085], legR: [-1.43,1.47,.16] } },
    follow: { body: [.025,.009,-.040,-.16,.07,-.07], biped: { spine: [-.11,-.07,.05], head: [.12,-.13,0],
      left: [-.55,-.20,-.57], right: [-.66,-.16,-.62], legL: [-1.42,1.52,.11], legR: [-1.37,1.56,.11] } },
  },
};
const duo: Table = {
  first: {
    prepare: { body: [.043,-.073,-.069,-.105,-.13,.095], quad: { paws: [-.27,.19,-.36,-.54], spine: [-.14,-.13,.095], head: [-.15,.14,-.06],
      haunch: [-.17,.15,-.12], tail: [.18,.27,-.11] }, sub: [-.67,0,-.28,.18,.97], partner: { paws: [.08,.09,-.20,-.25], head: [-.10,-.16,0] } },
    contact: { body: [-.047,-.018,.155,.13,.22,-.092], quad: { paws: [-1.03,-.20,.60,.37], spine: [.135,.19,-.08], head: [.20,-.14,.06],
      haunch: [.14,-.25,.10], tail: [-.25,-.39,.11] }, sub: [-.54,.035,-.22,-.16,.97], partner: { paws: [-.32,-.25,.29,.31], head: [.11,.15,0] } },
    follow: { body: [-.016,-.041,.070,.09,.12,.03], quad: { paws: [-.43,-.13,-.07,.14], head: [.09,-.10,-.065],
      haunch: [-.09,-.04,-.07], tail: [-.13,-.27,-.10] }, sub: [-.58,.016,-.13,-.10,.97] },
  },
  second: {
    prepare: { body: [-.071,-.067,-.048,-.052,.29,-.12], quad: { paws: [.17,-.43,-.52,-.34], spine: [-.13,.26,-.12], head: [-.11,-.18,.091],
      haunch: [-.14,-.26,.13], tail: [.16,-.39,.09] }, sub: [-.65,0,-.26,-.21,.97], partner: { paws: [.12,.08,-.24,-.19] } },
    contact: { body: [.059,-.003,.12,.12,-.31,.13], quad: { paws: [-.21,-1.11,.38,.62], spine: [.12,-.32,.13], head: [.16,.24,-.065],
      haunch: [.11,.25,-.13], tail: [-.24,.45,-.10] }, sub: [-.48,.055,-.04,.20,.97], partner: { paws: [-.11,-.41,.24,.38] } },
    follow: { body: [.032,-.043,.051,.065,-.15,.018], quad: { paws: [-.07,-.49,.18,-.05], spine: [.025,-.11,-.01], head: [.09,.10,0],
      tail: [-.15,.27,.08] }, sub: [-.56,.018,-.11,.11,.97] },
  },
  third: {
    prepare: { body: [-.035,-.075,-.06,-.10,.03,-.06], sub: [-.55,.01,-.29,-.10,.84], quad: { paws: [ .29,.28,.23,.30], spine: [-.13,0,0] }, partner: { paws: [-.35,-.13,.37,.23], head: [-.15,.06,.10] } },
    contact: { body: [ .070,.035,.105,.10,-.09,.07], sub: [-.25,.14,.22,.15,.84], quad: { paws: [-.32,-.65,.34,.44], head: [.12,.10,.04] }, partner: { paws: [-.98,-.91,.38,.50], head: [.29,-.14,0] } },
    follow:  { body: [ .020,-.01,.065,.13,-.04,.035], sub: [-.39,.05,.01,.06,.84], quad: { paws: [-.19,-.30,.21,.23] }, partner: { paws: [-.45,-.43,.19,.26], head: [.13,0,0] } },
  },
  finish: {
    prepare: { body: [0,-.09,-.07,-.17,.04,0], sub: [-.47,.015,-.15,.10,.84], quad: { paws: [ .28,.30,.44,.38], spine: [-.20,0,0], head: [-.22,0,0] }, partner: { paws: [.20,.30,.42,.38] } },
    contact: { body: [0,.10,.13,.16,-.02,0], sub: [-.37,.18,.11,-.15,.84], quad: { paws: [-.96,-.94,.49,.60], spine: [.16,0,0], head: [.26,0,.10] }, partner: { paws: [-.92,-.82,.43,.52], head: [.21,.04,0] } },
    follow:  { body: [0,-.035,.08,.21,0,0], sub: [-.48,.05,-.10,.02,.84], quad: { paws: [-.36,-.34,.30,.29], head: [.16,0,0] }, partner: { paws: [-.30,-.28,.25,.28] } },
  },
  charge: {
    prepare: { body: [ .02,-.098,-.087,-.22,-.14,.10], sub: [-.61,0,-.31,-.13,.84], quad: { paws: [.45,.31,.39,.48], spine: [-.21,-.16,.09], head: [-.16,.14,0] } },
    contact: { body: [-.02,-.013,.20,.22,.16,-.12], sub: [-.49,.07,.04,.15,.84], quad: { paws: [-1.06,-.82,.47,.55], head: [.31,.13,-.08] }, partner: { paws: [-.63,-.64,.26,.33] } },
    follow:  { body: [0,-.019,.12,.12,.11,-.05], sub: [-.51,.033,-.06,.03,.84], quad: { paws: [-.49,-.45,.25,.31], head: [.16,.08,0] } },
  },
  // 肩撞：狗头低、向肩侧蓄力，不做偷跑脚步；白团跟进守侧。
  s1: {
    prepare: { body: [.045,-.10,-.09,-.16,-.28,.19], sub: [-.66,0,-.37,.12,.84], quad: { paws: [.26,.33,.35,.37], spine: [-.18,-.18,.12], head: [-.25,.13,-.03] }, partner: { paws: [.16,.18,.22,.24], head: [-.10,.32,0] } },
    contact: { body: [-.04,-.035,.15,.20,.30,-.23], sub: [-.42,.05,-.06,-.09,.84], quad: { paws: [-.66,-.59,.48,.36], spine: [.14,.14,-.12], head: [.24,-.08,.05] }, partner: { paws: [-.52,-.35,.38,.30] } },
    follow:  { body: [-.02,-.053,.09,.14,.17,-.10], sub: [-.55,.017,-.17,-.09,.84], quad: { paws: [-.34,-.30,.24,.23], head: [.12,.08,0] } },
  },
  // 白团领队时自己先收后腿再蹬地，阿黄在更靠后的位置稳住。
  s2: {
    prepare: { body: [-.041,-.063,-.064,-.15,.11,.10], sub: [-.69,.005,-.17,.18,.96], quad: { paws: [.12,.22,-.43,-.49],
      spine: [-.17,.20,.10], head: [-.24,-.12,.035], tail: [.18,-.21,-.09] }, partner: { paws: [.17,.23,-.25,-.27], head: [-.13,-.09,.08] } },
    contact: { body: [.041,.098,.132,.13,-.12,-.12], sub: [-.64,.007,-.28,-.08,.96], quad: { paws: [-1.10,-.77,.59,.46],
      spine: [.14,-.23,-.13], head: [.21,.16,-.09], haunch: [.16,.23,.13], tail: [-.28,.37,.13] }, partner: { paws: [-.15,-.31,.31,.32], head: [.18,.13,.07] } },
    follow: { body: [.018,-.031,.05,.065,-.036,.025], sub: [-.57,.031,-.105,-.04,.96], quad: { paws: [-.49,-.37,-.11,-.19],
      spine: [.11,-.11,.03], head: [.14,.03,0], tail: [-.12,.20,-.09] }, partner: { paws: [-.45,-.37,.19,.23] } },
  },
  // 接力飞扑：领队蹬地挑空，伙伴晚半拍跨出。
  s3: {
    prepare: { body: [-.032,-.09,-.105,-.18,-.17,.12], sub: [-.66,0,-.35,.21,.97], quad: { paws: [.34,.26,-.56,-.62],
      spine: [-.20,-.18,.14], head: [-.20,.16,.08], haunch: [-.18,.25,-.09], tail: [.16,-.22,-.18] }, partner: { paws: [.30,.27,-.36,-.39], spine: [-.13,.23,-.08] } },
    contact: { body: [.066,.147,.120,-.21,.16,-.11], sub: [-.61,.035,-.064,-.21,.97], quad: { paws: [-1.20,-1.08,.74,.60],
      spine: [-.17,.14,-.13], head: [-.23,-.18,.12], haunch: [.17,-.26,.13], tail: [-.32,.32,.15] }, partner: { paws: [-.40,-.48,.35,.36], head: [.23,.19,0] } },
    follow: { body: [.019,.010,.087,.159,.10,.071], sub: [-.49,.145,.205,-.095,.97], quad: { paws: [-.59,-.51,-.13,.06],
      spine: [.13,.09,.06], head: [.17,-.10,-.09], tail: [-.14,-.23,-.13] }, partner: { paws: [-.96,-.85,.56,.61], head: [.22,-.17,0], tail: [-.29,.31,.14] } },
  },
  ult: {
    turns: 2,
    prepare: { body: [0,-.12,-.035,-.14,-.27,.09], sub: [-.40,0,-.16,.28,.84], quad: { paws: [.30,.32,.48,.44], spine: [-.17,.17,0], head: [-.12,.17,.04] }, partner: { paws: [.35,.28,.49,.44] } },
    contact: { body: [0,.035,.045,.15,.05,-.21], sub: [-.73,.14,.04,-.36,.84], quad: { paws: [-.76,-.34,.35,.46], spine: [.12,-.17,0], head: [.26,-.24,0] }, partner: { paws: [-.60,-.91,.56,.33] } },
    alternateContact: { body: [.037,.014,.064,.11,-.10,.19], sub: [-.51,.17,.29,.24,.98],
      quad: { paws: [-.30,-.64,.44,.36], head: [.22,.23,.14] }, partner: { paws: [-1.23,-.74,.50,.50], head: [.32,-.12,-.08] } },
    follow:  { body: [0,-.03,.032,.12,.06,.17], sub: [-.78,.08,-.03,.33,.84], quad: { paws: [-.38,-.79,.51,.41], spine: [.17,.17,0], head: [.20,.26,0] }, partner: { paws: [-.91,-.68,.37,.56] } },
  },
};

const CLIPS: Record<CharId, Table> = { duo, office, girl };
type SkillSlot = 's1' | 's2' | 's3';

// Equipped variants keep the same move family while telegraphing the trade-off.
// These are player-visible silhouettes, not a playback-speed change.
const VARIANTS: Record<CharId, Record<SkillSlot, Clip>> = {
  duo: {
    s1: {
      prepare: { body: [-.01,-.063,-.09,-.24,.14,-.08], quad: { paws: [.23,.43,.24,.40], head: [-.27,-.11,0] },
        sub: [-.75,.01,-.26,.14,.94], partner: { paws: [.18,.23,.18,.23], head: [0,-.42,0] } },
      contact: { body: [.04,-.065,.17,.29,-.13,.10], quad: { paws: [-.98,-.31,.52,.37], head: [.26,-.17,0] },
        sub: [-.53,.02,.00,-.23,.95], partner: { paws: [-.22,-.65,.23,.31], head: [.14,.20,0] } },
      follow: { body: [.035,-.02,.085,.12,-.05,.035], quad: { paws: [-.32,-.18,.26,.22] },
        sub: [-.56,.04,.05,-.11,.96], partner: { paws: [-.16,-.61,.26,.27] } },
    },
    s2: {
      prepare: { body: [.05,-.04,-.08,-.13,.31,.08], quad: { paws: [.11,.32,.18,.31], head: [-.21,.28,0] },
        sub: [-.55,.08,-.17,-.34,.95], partner: { paws: [-.67,.21,.27,.31], head: [.06,.09,.14] } },
      contact: { body: [.025,.01,.10,.12,-.22,-.045], quad: { paws: [-.42,-.31,.18,.27], head: [.21,-.21,0] },
        sub: [-.52,.19,.30,-.03,.94], partner: { paws: [-1.33,-.24,.31,.35], head: [.43,-.09,.03] } },
      follow: { body: [.02,-.025,.04,.06,-.10,0], quad: { paws: [-.18,-.17,.18,.18] },
        sub: [-.54,.06,.19,-.12,.95], partner: { paws: [-.63,-.13,.27,.29] } },
    },
    s3: {
      prepare: { body: [0,-.14,-.09,-.22,.10,-.08], quad: { paws: [.25,.33,.51,.49], head: [-.22,0,0] },
        sub: [-.73,.02,-.08,.31,.96], partner: { paws: [.18,.32,.45,.49], head: [-.13,-.31,0] } },
      contact: { body: [.04,.19,.10,-.31,-.13,.08], quad: { paws: [-1.27,-1.14,.63,.57], head: [-.17,.08,.03] },
        sub: [-.47,.22,.24,-.39,.94], partner: { paws: [-.87,-1.18,.36,.62], head: [.30,.20,.07] } },
      follow: { body: [0,.035,.09,.20,-.06,0], quad: { paws: [-.56,-.44,.24,.30] },
        sub: [-.56,.09,.15,-.12,.96], partner: { paws: [-.78,-.48,.43,.43] } },
    },
  },
  office: {
    s1: {
      turns: -1,
      prepare: { body: [-.025,.005,-.04,-.06,.40,-.10], biped: { spine: [-.03,.23,-.08], left: [-.63,-.12,-.77], right: [-.19,-.05,-.72] } },
      contact: { body: [.01,.017,.06,.12,-.10,.12], biped: { spine: [.07,-.29,.12], head: [-.10,.38,-.14],
        left: [-.98,.45,-.27,.42], right: [-.32,-.09,-.87], legL: [-1.48,1.46,.16], legR: [-1.31,1.57,.08] } },
      alternateContact: { body: [-.014,.006,.04,.05,.08,-.10], biped: { spine: [.08,.21,-.08],
        right: [-.96,.40,-.23,.29], left: [-.33,-.10,-.70] } },
      follow: { body: [.02,.008,.02,.09,-.18,.075], biped: { spine: [.08,-.14,.04], left: [-.49,.05,-.59], right: [-.30,-.13,-.54] } },
    },
    s2: {
      prepare: { body: [0,.00,-.07,-.16,.13,-.07], biped: { spine: [-.13,.15,-.12], head: [.18,-.13,-.02],
        right: [-.84,-.12,-.95], left: [-.84,-.19,-.87] } },
      contact: { body: [0,.025,.07,.19,.06,.04], biped: { spine: [.20,.08,.06], head: [.27,-.09,.06],
        right: [-1.12,-.16,-.42,.28], left: [-1.08,-.11,-.46,.21] } },
      follow: { body: [0,.012,.04,.13,0,0], biped: { spine: [.11,.05,.02],
        right: [-.71,-.12,-.74], left: [-.75,-.12,-.80] } },
    },
    s3: {
      prepare: { body: [-.015,.015,-.055,-.16,.23,.06], biped: { spine: [-.21,.23,.05], head: [-.12,-.17,0],
        left: [-.60,-.18,-.78], right: [-1.55,.22,-.96,-.25] } },
      contact: { body: [.04,.02,.062,.08,-.16,-.07], biped: { spine: [.11,-.17,-.09], head: [-.15,.15,-.04],
        left: [-.53,-.27,-.78], right: [-1.53,.09,-.14,-.20] } },
      follow: { body: [.01,.008,-.032,-.13,-.02,-.03], biped: { spine: [-.07,-.06,-.04], right: [-1.01,.03,-.50] } },
    },
  },
  girl: {
    s1: {
      prepare: { body: [-.04,-.075,-.043,.02,.21,-.14], biped: { spine: [.07,.24,-.11],
        left: [-.61,-.11,-.58], right: [-.48,.03,-.86], legL: [-.28,.68,.13], legR: [-.09,.45,.08] } },
      contact: { body: [-.11,-.16,.13,-.13,-.44,.30], biped: { spine: [-.11,-.25,.17], head: [.14,.27,-.03],
        left: [-.57,.20,-.76], right: [.28,.46,-.38], legL: [.13,1.31,.20], legR: [-.99,.12,.21] } },
      follow: { body: [-.05,-.085,.07,.04,.10,.13], biped: { spine: [.06,-.11,.12],
        left: [-.48,-.09,-.76], right: [-.12,.13,-.72], legL: [-.11,.84,.14], legR: [-.36,.59,.14] } },
    },
    s2: {
      prepare: { body: [.055,-.055,-.055,-.095,-.34,-.10], biped: { spine: [-.10,-.27,-.02],
        right: [-1.22,.29,-1.24,-.22], left: [-.60,-.12,-.95], legL: [-.18,.34,.13], legR: [.24,.31,.08] } },
      contact: { body: [-.055,-.025,.12,.07,.45,.12], biped: { spine: [.12,.33,.07], head: [.07,-.25,0],
        right: [-1.34,.33,-.32,.62], left: [-.57,-.20,-1.06], legL: [-.35,.34,.15], legR: [.19,.20,.08] } },
      follow: { body: [-.025,-.045,.08,.07,.27,.07], biped: { spine: [.06,.20,.08],
        right: [-.85,.13,-.68,.27], left: [-.52,-.17,-.91] } },
    },
    s3: {
      prepare: { body: [.04,-.14,-.075,-.08,.28,-.12], biped: { spine: [.12,.24,-.09],
        legL: [-.38,1.27,.18], legR: [-.06,.59,.10], left: [.07,.13,-.74], right: [-.51,-.12,-.90] } },
      contact: { body: [.06,.175,.11,-.34,-.34,-.20], biped: { spine: [-.22,-.25,.10], head: [.17,.12,.04],
        legL: [-1.66,.23,.31], legR: [.31,.68,.11], left: [.22,.24,-.63], right: [-1.08,.17,-.57] } },
      follow: { body: [.01,.03,.09,-.11,-.14,-.08], biped: { spine: [-.11,-.11,.07],
        legL: [-.76,1.08,.14], legR: [.12,.37,.10], left: [-.27,.03,-.79], right: [-.57,-.11,-.72] } },
    },
  },
};

type Reactions = Record<'guard' | 'brace' | 'hit' | 'stun' | 'dodge', Key>;
const REACT: Record<CharId, Reactions> = {
  girl: {
    guard: { body: [0,-.08,-.035,.16,-.21,.05], biped: { spine: [.17,.11,-.04], head: [-.10,.12,0],
      left: [-.96,-.11,-1.23,.31], right: [-.85,-.12,-1.45,.36], legL: [-.35,.66,.12], legR: [.12,.51,.09] } },
    brace: { body: [.02,-.13,-.04,.20,.06,-.08], biped: { spine: [.22,-.13,-.05], head: [-.18,.06,.07],
      left: [-1.18,-.14,-1.38,.36], right: [-1.11,-.12,-1.32,.24], legL: [-.43,.80,.15], legR: [.08,.70,.10] } },
    hit: { body: [.08,-.028,-.12,-.20,.30,.16], biped: { spine: [-.41,.24,.13], head: [-.27,.24,.12],
      left: [.25,.26,-.60], right: [-.42,.46,-.42], legL: [-.17,.33,.25], legR: [.24,.53,.14] } },
    stun: { body: [-.035,-.13,-.08,.28,-.05,-.18], biped: { spine: [.23,-.13,-.16], head: [.22,.29,.22],
      left: [-.10,.16,-.72], right: [-.19,-.21,-.89], legL: [-.31,.65,.19], legR: [.16,.56,.11] } },
    dodge: { body: [-.13,-.14,.025,.21,.32,.39], biped: { spine: [.14,.30,.26], head: [-.18,-.25,-.14],
      left: [-.84,.09,-1.00,.23], right: [-.03,.26,-.56], legL: [-.43,.90,.23], legR: [.42,.48,.19] } },
  },
  office: {
    guard: { body: [0,.00,-.045,-.11,.12,.02], biped: { spine: [-.17,.05,.01], head: [.22,-.08,.02],
      left: [-.89,-.11,-1.16,.27], right: [-.87,-.14,-1.14,.28] } },
    brace: { body: [0,.00,-.045,.075,-.09,-.08], biped: { spine: [.21,.05,-.06], head: [.25,.08,0],
      left: [-.91,-.24,-1.32,.34], right: [-.92,-.21,-1.29,.36] } },
    hit: { body: [.04,.008,-.08,-.15,.31,.14], biped: { spine: [-.32,.20,.13], head: [-.30,.25,.14],
      left: [.20,.37,-.40], right: [-.72,.18,-.51] } },
    stun: { body: [-.035,0,-.06,.13,-.14,-.12], biped: { spine: [.22,-.12,-.13], head: [.29,.23,.11],
      left: [-.31,-.03,-.45], right: [-.26,-.14,-.37] } },
    dodge: { body: [0,.012,.04,.09,-.71,.12], biped: { spine: [.07,-.26,.13], head: [-.04,.53,-.12],
      left: [-.48,-.09,-.89], right: [-.33,-.15,-.76] } },
  },
  duo: {
    guard: { body: [.015,-.075,-.045,-.10,0,-.03], quad: { paws: [.27,.29,.17,.22], head: [.21,0,0] },
      sub: [-.70,.015,-.04,-.24,.97], partner: { paws: [.19,.31,.22,.29], head: [.18,.30,0] } },
    brace: { body: [0,-.105,-.04,.16,.13,-.045], quad: { paws: [.30,.44,.25,.34], head: [.33,-.12,0] },
      sub: [-.54,0,-.02,.12,.98], partner: { paws: [.34,.32,.23,.31], head: [.30,.14,0] } },
    hit: { body: [.075,.015,-.10,-.36,.26,.24], quad: { paws: [-.64,-.34,.49,.31], head: [-.41,.21,.11] },
      sub: [-.70,.04,-.21,-.36,.96], partner: { paws: [-.17,-.46,.31,.32], head: [-.20,.37,.06] } },
    stun: { body: [.035,-.078,-.015,.23,-.03,-.21], quad: { paws: [.13,.44,.21,.47], head: [.25,.23,-.14] },
      sub: [-.55,.025,-.20,.14,.95], partner: { paws: [.34,.30,.37,.25], head: [.27,-.31,.13] } },
    dodge: { body: [.115,-.09,.055,.22,-.35,.26], quad: { paws: [-.77,-.62,.63,.53], head: [.20,-.18,.09] },
      sub: [-.68,.065,-.02,-.50,.97], partner: { paws: [-.85,-.52,.49,.65], head: [.21,.15,0] } },
  },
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
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;

const dogFirst: Key = { body: [-.070,-.034,.122,.15,.29,-.17],
  quad: { paws: [-.86,-.31,.71,.42], spine: [.18,.19,-.13], head: [.16,-.21,.08],
    haunch: [.14,-.28,.15], tail: [-.21,.34,.17] },
  sub: [-.60,.035,-.24,-.23,.97], partner: { paws: [-.28,-.23,.34,.31], head: [.14,.14,-.04] } };
const dogSecond: Key = { body: [.070,-.028,.139,.18,-.27,.18],
  quad: { paws: [-.34,-.91,.40,.67], spine: [.19,-.23,.12], head: [.17,.18,-.063],
    haunch: [.17,.26,-.14], tail: [-.23,-.35,-.17] },
  sub: [-.55,.046,-.17,.16,.97], partner: { paws: [-.21,-.57,.35,.31], head: [.14,-.21,.07] } };
const dogCharge: Key = { body: [-.059,-.048,.177,.18,.24,-.23],
  quad: { paws: [-.96,-.76,.72,.49], spine: [.20,.23,-.15], head: [.15,-.21,.09],
    haunch: [.22,-.29,.17], tail: [-.28,.31,.16] },
  sub: [-.58,.047,.087,-.22,.97], partner: { paws: [-.63,-.42,.34,.39], head: [.17,.20,0] } };
const dogLift: Key = { body: [.051,.092,.135,-.26,.20,-.09],
  quad: { paws: [-.88,-1.20,.80,.62], spine: [-.23,.19,-.15], head: [-.16,-.17,.08],
    haunch: [.16,-.27,.10], tail: [-.31,.33,.120] },
  sub: [-.50,.19,.20,-.21,.96], partner: { paws: [-1.05,-.93,.35,.52], head: [.26,.15,0] } };

// 阿黄领队时本体跟着后坐，白团才走外侧抛物。白团领队仍使用上面的自推姿态。
const dogThrow: Clip = {
  prepare: { body: [.058,-.073,-.075,-.23,.19,.11], sub: [-.69,.04,-.28,.25,.97],
    quad: { paws: [.21,.36,-.43,-.54], spine: [-.18,.19,.11], head: [-.31,-.18,.05], tail: [.21,-.31,-.16] },
    partner: { paws: [.29,.23,-.44,-.48], spine: [-.19,-.26,.105], head: [-.13,.23,-.05], tail: [.22,.28,-.07] } },
  contact: { body: [-.046,-.029,.077,.20,-.19,-.15], sub: [-.48,.24,.22,-.12,.96],
    quad: { paws: [-.44,-.25,.48,.53], spine: [.16,-.23,-.14], head: [.26,.19,-.07],
      haunch: [.17,.27,.14], tail: [-.24,.31,.13] },
    partner: { paws: [-1.12,-.88,.62,.49], spine: [.13,.19,-.12], head: [.22,-.18,.12], tail: [-.28,-.33,.13] } },
  follow: { body: [-.020,-.053,.022,.12,-.07,-.065], sub: [-.56,.105,.102,-.09,.97],
    quad: { paws: [-.21,-.15,-.11,.14], spine: [.12,-.12,-.08], head: [.15,.07,-.03], tail: [-.15,.19,.09] },
    partner: { paws: [-.57,-.43,.24,.20], spine: [.08,.08,.06], head: [.15,-.13,0], tail: [-.10,-.19,-.08] } },
};
const dogProbe: Clip = {
  ...dogThrow,
  prepare: { body: [-.031,-.051,-.044,-.12,-.18,-.095], sub: [-.62,.035,-.23,-.19,.97],
    quad: { paws: [.27,.08,-.36,-.48], spine: [-.10,-.21,-.08], head: [-.21,.22,.12], tail: [.14,.30,.12] },
    partner: { paws: [-.36,.16,-.39,-.48], spine: [-.11,.18,.12], head: [-.11,-.20,.10], tail: [.16,-.27,-.08] } },
  contact: { body: [.054,-.027,.068,.135,.16,.11], sub: [-.50,.171,.27,.11,.97],
    quad: { paws: [-.25,-.47,.43,.37], spine: [.13,.18,.09], head: [.20,-.18,-.05], tail: [-.21,-.25,-.08] },
    partner: { paws: [-1.25,-.29,.54,.43], spine: [.14,-.21,-.09], head: [.26,.15,-.09], tail: [-.21,.26,.12] } },
};

const DOG_CONTACT: Partial<Record<Slot, Key>> = { first: dogFirst, second: dogSecond, s1: dogCharge, s3: dogLift };

export function combatMotionTiming(a: CombatMotionInput) {
  const skill = a.action === 'skill1' ? 0 : a.action === 'skill2' ? 1 : a.action === 'skill3' ? 2 : undefined;
  if (skill === undefined && a.action !== 'ult' && a.action !== 'attack') return null;
  const char = getChar(a.charId);
  let kit: Pick<typeof char, 'skills' | 'ult'> = char;
  if (skill !== undefined && a.loadout?.includes('alt')) {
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
  const poses = REACT[a.charId];
  const result = (from: Key, to: Key, amount: number, phase: CombatMotion['phase']): CombatMotion =>
    ({ from, to, amount, phase, yaw: 0, beat: -1, actor: a.charId, stance: stance[a.charId] });
  if (a.action === 'guard') return result(REST, a.braced ? poses.brace : poses.guard, 1, 'hold');
  if (a.action === 'stun') return result(REST, poses.stun, .85 + .15 * Math.sin(a.actT * .55), 'hold');
  const t = a.actDur > 0 ? bounded(a.actT / a.actDur) : 0;
  if (a.action === 'hit') {
    // Immediate recoil; the attacker has already connected. Keep the first
    // silhouette long enough to read rather than catch up to it after the hit.
    return result(poses.hit, REST, smooth((t - .20) / .80), t <= .2 ? 'contact' : 'recovery');
  }
  if (a.action === 'dodge') {
    const deepest = a.charId === 'office' ? .62 : a.charId === 'duo' ? .38 : .48;
    return result(REST, poses.dodge, smooth(t < deepest ? t / deepest : (1 - t) / (1 - deepest)),
      t < deepest ? 'anticipation' : 'recovery');
  }
  return null;
}

export function sampleCombatMotion(a: CombatMotionInput): CombatMotion | null {
  if (!a.alive) return null;
  const timing = combatMotionTiming(a);
  if (!timing) return reaction(a);
  const idx = SKILLS.indexOf(timing.slot as SkillSlot);
  const equipped = idx >= 0 && a.loadout?.[idx] === 'alt';
  const dogLeads = a.charId === 'duo' && a.lead === 1;
  const clip = dogLeads && timing.slot === 's2' ? equipped ? dogProbe : dogThrow
    : equipped ? VARIANTS[a.charId][SKILLS[idx]] : CLIPS[a.charId][timing.slot];
  const weight = RHYTHM[timing.slot];
  const total = a.actionTiming ? timing.windup + timing.active + timing.recovery
    : a.actDur || timing.windup + timing.active + timing.recovery;
  const activeEnd = Math.min(total, timing.windup + timing.active);
  const prepAt = timing.windup * weight.load;
  const contactAt = Math.min(activeEnd, timing.windup + timing.firstHit);
  const t = Math.max(0, Math.min(total, a.actT));
  const yaw = TAU * (clip.turns ?? 0) * smooth((t - timing.windup) / Math.max(1, timing.active));
  const maxBeat = timing.interval > 0 ? Math.max(0, Math.min(timing.hits - 1, Math.floor((activeEnd - contactAt) / timing.interval))) : 0;
  const first = dogLeads && !equipped ? DOG_CONTACT[timing.slot] ?? clip.contact : clip.contact;
  const second = clip.alternateContact ?? (timing.slot === 'ult' && a.charId !== 'office' ? clip.follow : first);
  const atBeat = (n: number) => n % 2 ? second : first;
  const out = (from: Key, to: Key, progress: number, phase: CombatMotion['phase'], beat = -1, segment?: Segment): CombatMotion =>
    ({ from, to, amount: smooth(progress), yaw, phase, beat, actor: a.charId, stance: stance[a.charId],
      route: segment ? routeFor(a, timing.slot, segment, Math.max(0, beat), equipped) : undefined });
  if (t < prepAt) return out(REST, clip.prepare, t / Math.max(.001, prepAt), 'anticipation', -1, 'gather');
  if (t < contactAt) {
    return out(clip.prepare, first, (t - prepAt) / Math.max(.001, contactAt - prepAt),
      contactAt - t < .5 ? 'contact' : 'anticipation', contactAt - t < .5 ? 0 : -1, 'deliver');
  }
  const beat = maxBeat ? Math.min(maxBeat, Math.floor((t - contactAt) / timing.interval)) : 0;
  const since = t - contactAt - beat * timing.interval;
  const hold = Math.min(.8, (maxBeat ? timing.interval : total - contactAt) * .26);
  if (since <= hold) return out(atBeat(beat), atBeat(beat), 1, 'contact', beat);
  if (beat < maxBeat) {
    const reset = timing.interval * .52;
    // The between-beat coil is shared by both hands/partners; the side changes
    // at the next actual contact without switching silhouettes between frames.
    return since < reset
      ? out(atBeat(beat), clip.prepare, (since - hold) / Math.max(.001, reset - hold), 'follow', beat, 'catch')
      : out(clip.prepare, atBeat(beat + 1), (since - reset) / (timing.interval - reset), 'anticipation', beat + 1, 'deliver');
  }
  const last = contactAt + beat * timing.interval;
  const followAt = last + Math.max(hold, (total - last) * weight.follow * .56);
  if (t < followAt) return out(atBeat(beat), clip.follow, (since - hold) / Math.max(.001, followAt - last - hold), 'follow', beat, 'catch');
  return out(clip.follow, REST, (t - followAt) / Math.max(.001, total - followAt), 'recovery', beat, 'recover');
}

export function combatBody(s: CombatMotion, out: {
  x: number; y: number; z: number; rotX: number; rotY: number; rotZ: number;
  subX: number; subY: number; subZ: number; subRotY: number; subScale: number;
}) {
  const a = s.from.body ?? BODY_REST, b = s.to.body ?? BODY_REST, k = s.amount;
  const u = s.from.sub ?? SUB_REST, v = s.to.sub ?? SUB_REST;
  const curve = s.route ?? BODY_REST, through = 4 * k * (1 - k);
  out.x = lerp(a[0], b[0], k) + curve[0] * through;
  out.y = lerp(a[1], b[1], k) + curve[1] * through;
  out.z = lerp(a[2], b[2], k) + curve[2] * through;
  out.rotX = lerp(a[3], b[3], k) + curve[3] * through;
  out.rotY = lerp(a[4], b[4], k) + s.yaw + curve[4] * through;
  out.rotZ = lerp(a[5], b[5], k) + curve[5] * through;
  // The partner must stay recognisable even in the projectile animation:
  // never shrink it into the projectile or place it inside the lead model.
  out.subX = Math.min(-.47, lerp(u[0], v[0], k) - .41 * curve[0] * through);
  out.subY = lerp(u[1], v[1], k) - .22 * curve[1] * through;
  out.subZ = lerp(u[2], v[2], k) - .78 * curve[2] * through;
  out.subRotY = lerp(u[3], v[3], k) - .59 * curve[4] * through;
  out.subScale = Math.max(.94, lerp(u[4], v[4], k));
}

const blend3 = (a: V3, b: V3, k: number): V3 => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
const blendArm = (a: Arm, b: Arm, k: number): Required<Arm> =>
  [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k), lerp(a[3] ?? 0, b[3] ?? 0, k)];
const blendLeg = (a: Leg, b: Leg, k: number): Required<Leg> =>
  [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2] ?? 0, b[2] ?? 0, k)];

export function combatBiped(s: CombatMotion) {
  const a = s.from.biped, b = s.to.biped, r = s.stance, k = s.amount;
  const hip = (key: Key, frame?: Biped): V3 => {
    if (s.actor !== 'girl') return ZERO;
    if (frame?.hip) return frame.hip;
    const body = key.body ?? BODY_REST, spine = frame?.spine ?? ZERO;
    return [.17 * body[3], -.48 * spine[1] + .18 * body[4], -.31 * body[5]];
  };
  return {
    hip: blend3(hip(s.from, a), hip(s.to, b), k),
    spine: blend3(a?.spine ?? ZERO, b?.spine ?? ZERO, k),
    head: blend3(a?.head ?? ZERO, b?.head ?? ZERO, k),
    left: blendArm(a?.left ?? r.left ?? ARM_REST, b?.left ?? r.left ?? ARM_REST, k),
    right: blendArm(a?.right ?? r.right ?? ARM_REST, b?.right ?? r.right ?? ARM_REST, k),
    legL: blendLeg(a?.legL ?? r.legL ?? LEG_REST, b?.legL ?? r.legL ?? LEG_REST, k),
    legR: blendLeg(a?.legR ?? r.legR ?? LEG_REST, b?.legR ?? r.legR ?? LEG_REST, k),
  };
}

export function combatQuad(s: CombatMotion, partner: boolean) {
  const a = partner ? s.from.partner : s.from.quad, b = partner ? s.to.partner : s.to.quad;
  const l = a?.paws ?? PAWS_REST, r = b?.paws ?? PAWS_REST, k = s.amount;
  const paws: Paws = [lerp(l[0], r[0], k), lerp(l[1], r[1], k), lerp(l[2], r[2], k), lerp(l[3], r[3], k)];
  const tail = (key: Key, q?: Quad): V3 => q?.tail ?? [-(q?.paws?.[2] ?? 0) * .23,
    -.74 * (q?.head?.[1] ?? 0) - .34 * (partner ? key.sub?.[3] ?? 0 : key.body?.[4] ?? 0),
    -.56 * (q?.spine?.[2] ?? 0) - .27 * (key.body?.[5] ?? 0)];
  const haunch = (key: Key, q?: Quad): V3 => q?.haunch ?? [
    -.38 * (q?.spine?.[0] ?? 0) + .15 * ((q?.paws?.[2] ?? 0) + (q?.paws?.[3] ?? 0)),
    -.42 * (q?.head?.[1] ?? 0) + .39 * (partner ? key.sub?.[3] ?? 0 : key.body?.[4] ?? 0),
    -.46 * (q?.spine?.[2] ?? 0) + .14 * ((q?.paws?.[2] ?? 0) - (q?.paws?.[3] ?? 0)),
  ];
  return { paws, spine: blend3(a?.spine ?? ZERO, b?.spine ?? ZERO, k), head: blend3(a?.head ?? ZERO, b?.head ?? ZERO, k),
    tail: blend3(tail(s.from, a), tail(s.to, b), k), haunch: blend3(haunch(s.from, a), haunch(s.to, b), k) };
}
