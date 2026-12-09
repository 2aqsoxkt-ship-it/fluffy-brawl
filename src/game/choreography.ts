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
  prepare: { body: [-.045,-.03,-.08,-.05,.17,.07], biped: { spine: [.02,.28,.03], right: [-.18,-.24,-1.04], left: [-.52,-.20,-.80], legL: [-.10,.33,.07], legR: [.18,.22,.08] } },
  contact: { body: [ .03,-.015,.15,.12,-.24,-.05], biped: { spine: [.05,-.27,-.04], head: [-.04,.17,0], right: [-1.21,-.08,-.08], left: [-.47,-.22,-.85], legL: [-.25,.30,.07], legR: [.20,.19,.06] } },
  follow:  { body: [ .02,-.025,.10,.09,-.17,-.02], biped: { spine: [.06,-.20,0], right: [-.87,-.14,-.43], left: [-.41,-.24,-.71], legL: [-.20,.25,.06], legR: [.15,.18,.07] } },
};

const girl: Table = {
  first: girlWall,
  second: {
    prepare: { body: [.06,-.045,-.055,-.06,-.27,-.09], biped: { spine: [.02,-.26,-.07], left: [-.24,.20,-1.22,-.16], right: [-.46,-.22,-.69], legL: [-.12,.32,.11], legR: [.14,.30,.08] } },
    contact: { body: [-.07,-.025,.12,.13,.36,.10], biped: { spine: [.09,.30,.09], left: [-.93,.11,-.44,.56], right: [-.42,-.28,-.93], legL: [-.22,.28,.07], legR: [.16,.19,.08] } },
    follow:  { body: [-.04,-.025,.085,.07,.24,.04], biped: { spine: [.04,.20,.04], left: [-.66,-.09,-.61,.28], right: [-.42,-.25,-.73] } },
  },
  third: {
    prepare: { body: [-.055,-.05,-.03,-.07,-.24,.04], biped: { spine: [-.03,-.16,0], legR: [-.62,1.17,.08], legL: [.13,.34,.11], right: [-.24,.10,-.69] } },
    contact: { body: [-.05,-.005,.07,-.16,.14,.17], biped: { spine: [-.15,.22,-.10], legR: [-1.32,.22,.22], legL: [.14,.37,.08], left: [-.40,.22,-.61], right: [.23,.14,-.57] } },
    follow:  { body: [-.035,-.04,.06,-.04,.16,.08], biped: { legR: [-.68,.94,.10], legL: [.05,.44,.07], left: [-.39,-.15,-.70], right: [-.28,-.08,-.68] } },
  },
  finish: {
    prepare: { body: [0,-.10,-.05,-.13,-.16,0], biped: { spine: [-.14,0,0], left: [-1.36,.08,-.75], right: [-1.42,.10,-.76], legL: [-.37,.68,.09], legR: [-.03,.64,.09] } },
    contact: { body: [0,-.09,.19,.24,.11,0], biped: { spine: [.18,.07,0], head: [-.12,0,0], left: [-.87,-.13,-.12], right: [-.97,-.12,-.18], legL: [-.40,.48,.12], legR: [.18,.55,.09] } },
    follow:  { body: [0,-.11,.12,.15,.04,0], biped: { spine: [.12,0,0], left: [-.65,-.17,-.47], right: [-.72,-.16,-.44], legL: [-.30,.53,.10], legR: [.10,.56,.10] } },
  },
  charge: {
    prepare: { body: [0,-.075,-.10,-.13,-.25,0], biped: { spine: [-.07,-.25,.04], left: [-.65,-.15,-.79], right: [ .21,.06,-1.15], legL: [-.32,.42,.10], legR: [.20,.51,.06] } },
    contact: { body: [0,-.05,.22,.22,.31,-.06], biped: { spine: [.17,.26,-.04], left: [-.61,-.15,-.71], right: [-1.25,-.07,-.05,.16], legL: [-.43,.48,.09], legR: [.25,.23,.07] } },
    follow:  { body: [0,-.07,.15,.12,.18,-.02], biped: { spine: [.08,.14,0], left: [-.55,-.18,-.70], right: [-.98,-.16,-.43], legL: [-.29,.46,.11], legR: [.16,.38,.07] } },
  },
  // 滑铲由模拟负责实际位移。上身低，两腿一伸一收，不再原地弹跳。
  s1: {
    prepare: { body: [0,-.08,-.08,.12,-.10,.05], biped: { spine: [.15,-.12,0], left: [-.40,-.08,-.62], right: [-.54,-.17,-.79], legL: [-.30,.70,.09], legR: [.11,.49,.09] } },
    contact: { body: [-.03,-.21,.12,-.11,.05,.19], biped: { spine: [-.08,.10,.10], head: [.10,0,-.08], left: [-.22,.25,-.69], right: [.24,.23,-.54], legL: [.20,1.23,.15], legR: [-.92,.10,.10] } },
    follow:  { body: [0,-.12,.08,.05,.02,.08], biped: { left: [-.38,.05,-.66], right: [-.05,.15,-.64], legL: [-.05,.82,.09], legR: [-.48,.47,.09] } },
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
    prepare: { body: [-.045,-.07,-.06,-.09,-.42,.09], biped: { spine: [-.08,-.31,.04], left: [-.95,.20,-1.30], right: [ .15,.29,-1.15], legL: [-.26,.52,.16], legR: [.14,.39,.11] } },
    contact: { body: [.05,.05,.13,.11,.22,-.12], biped: { spine: [.09,.32,-.09], left: [-1.19,.22,-.15,.31], right: [-.25,.33,-.90], legL: [-.29,.47,.13], legR: [.24,.62,.14] } },
    alternateContact: { body: [-.09,.105,.16,-.24,-.46,.22], biped: { spine: [-.18,-.30,.14], head: [.09,.18,-.09],
      left: [-.36,.35,-.83], right: [-1.28,.22,-.18,-.24], legL: [.25,.41,.12], legR: [-1.22,.25,.18] } },
    follow:  { body: [-.03,-.04,.11,.15,-.45,.07], biped: { spine: [.11,-.30,.07], left: [-.27,.33,-.91], right: [-1.16,.14,-.18,-.25], legL: [-.31,.38,.08], legR: [.08,.46,.10] } },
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
    prepare: { body: [.017,.015,-.035,-.08,-.34,.13], biped: { spine: [-.06,-.29,.13], head: [.04,.24,0], left: [-.42,-.18,-.71], right: [-.30,-.20,-.81] } },
    contact: { body: [0,.022,.06,.09,.01,-.14], biped: { spine: [.13,.14,-.10], left: [-.63,.31,-.23], right: [-.67,.29,-.22] } },
    follow:  { body: [0,.014,.025,.115,-.04,.16], biped: { spine: [.11,-.12,.10], left: [-.74,.26,-.22], right: [-.64,.20,-.37] } },
  },
  // 单手向瞄准落点甩杯。没有本体前冲或左右横扫。
  s2: {
    prepare: { body: [.015,.00,-.04,-.10,-.25,.05], biped: { spine: [-.09,-.32,.05], head: [.05,.21,0], right: [-.40,.23,-1.04], left: [-.18,-.17,-.52] } },
    contact: { body: [0,.00,.055,.10,.17,-.04], biped: { spine: [.16,.22,-.03], head: [.07,-.15,0], right: [-1.41,.06,-.16,.16], left: [-.24,-.26,-.57] } },
    follow:  { body: [0,0,.035,.06,.08,-.02], biped: { spine: [.08,.13,0], right: [-.94,-.08,-.42], left: [-.23,-.19,-.51] } },
  },
  // 双手推出，再由椅背吃掉后坐；与泼洒的单臂抛物动作区分。
  s3: {
    prepare: { body: [0,.01,-.05,-.17,0,0], biped: { spine: [-.15,0,0], left: [-.65,-.25,-.86], right: [-.65,-.25,-.86] } },
    contact: { body: [0,.02,.07,.06,0,0], biped: { spine: [.16,0,0], left: [-1.11,-.12,-.07], right: [-1.11,-.12,-.07] } },
    follow:  { body: [0,.007,-.05,-.22,0,0], biped: { spine: [-.14,0,0], head: [-.09,0,0], left: [-.68,-.23,-.48], right: [-.68,-.23,-.48] } },
  },
  ult: {
    prepare: { body: [0,.035,-.08,-.31,0,0], biped: { spine: [-.20,0,0], head: [.09,0,0], left: [-.42,-.19,-.89], right: [-.42,-.19,-.89] } },
    contact: { body: [0,.055,.12,.20,0,-.08], biped: { spine: [.16,0,-.05], head: [-.12,0,0], left: [-1.08,-.13,-.26], right: [-1.08,-.13,-.26] } },
    alternateContact: { body: [.028,.021,.07,.12,-.36,.12], biped: { spine: [.16,-.24,.09], head: [-.09,.29,-.11],
      left: [-.34,-.22,-.66], right: [-1.34,.25,-.15,.33] } },
    follow:  { body: [0,.025,.10,.17,0,.12], biped: { spine: [.13,0,.08], left: [-.88,-.17,-.50], right: [-.90,-.17,-.50] } },
  },
};
const duo: Table = {
  first: {
    prepare: { body: [.020,-.055,-.055,-.08,-.09,.05], quad: { paws: [ -.29,.14,.18,.26], head: [-.12,-.13,0] }, partner: { paws: [.05,.08,.19,.16] } },
    contact: { body: [-.030,-.015,.13,.12,.24,-.05], quad: { paws: [-1.00,-.16,.25,.35], head: [.18,.23,0] }, sub: [-.53,.02,-.16,-.16,.84], partner: { paws: [-.29,-.15,.22,.25], head: [.10,.16,0] } },
    follow:  { body: [-.015,-.025,.07,.08,.13,-.02], quad: { paws: [-.47,-.12,.17,.21], head: [.09,.11,0] }, sub: [-.54,.01,-.17,-.07,.84] },
  },
  second: {
    prepare: { body: [-.04,-.045,-.05,-.04,.22,-.07], quad: { paws: [.08,-.48,.22,.30], head: [-.09,.27,.07] }, partner: { paws: [.12,.03,.08,.20] } },
    contact: { body: [.04,-.012,.115,.10,-.26,.08], quad: { paws: [-.13,-1.11,.30,.34], head: [.14,-.28,-.05] }, sub: [-.48,.035,-.12,.18,.84], partner: { paws: [-.08,-.35,.23,.29] } },
    follow:  { body: [.02,-.027,.06,.06,-.16,.04], quad: { paws: [-.09,-.51,.16,.22], head: [.08,-.13,0] }, sub: [-.55,.01,-.18,.10,.84] },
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
  // 阿黄留在台面，白团先把后腿收起来，再沿发射方向蹬出。
  s2: {
    prepare: { body: [0,-.054,-.055,-.22,0,0], sub: [-.31,.10,-.10,-.08,.84], quad: { paws: [.24,.26,.44,.41], head: [-.35,0,0] }, partner: { paws: [.18,.25,.52,.51], head: [-.22,.05,0] } },
    contact: { body: [0,-.025,.065,.23,0,0], sub: [-.08,.29,.26,.04,.72], quad: { paws: [-.35,-.38,.35,.30], head: [.38,0,0] }, partner: { paws: [-1.05,-.96,.53,.52], head: [.20,0,-.09] } },
    follow:  { body: [0,-.030,.03,.11,.04,0], sub: [-.29,.16,.13,.10,.42], quad: { paws: [-.19,-.20,.12,.14], head: [.14,0,0] }, partner: { paws: [-.53,-.50,.26,.25] } },
  },
  // 接力飞扑：领队蹬地挑空，伙伴晚半拍跨出。
  s3: {
    prepare: { body: [0,-.09,-.105,-.20,-.13,.05], sub: [-.62,0,-.37,.10,.84], quad: { paws: [.32,.28,.45,.50], head: [-.22,0,.04] }, partner: { paws: [.26,.30,.37,.37] } },
    contact: { body: [.055,.13,.13,-.20,.12,.11], sub: [-.44,.07,.08,-.16,.84], quad: { paws: [-1.18,-1.04,.70,.58], spine: [-.15,.12,0], head: [-.22,.10,.12] }, partner: { paws: [-.61,-.69,.62,.55], head: [.21,.13,0] } },
    follow:  { body: [.017,.027,.10,.16,.07,.04], sub: [-.35,.15,.18,-.09,.84], quad: { paws: [-.55,-.46,.25,.35], head: [.16,0,0] }, partner: { paws: [-.94,-.86,.47,.42], head: [.18,.05,0] } },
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

const COMBOS: Slot[] = ['first', 'second', 'third', 'finish'];
const SKILLS = ['s1', 's2', 's3'] as const;
const KITS = new Map<string, ReturnType<typeof resolveLoadout>>();
const ticks = (seconds: number) => Math.max(1, Math.round(seconds * 30));
const bounded = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => { const q = bounded(x); return q * q * (3 - 2 * q); };
const lerp = (a: number, b: number, x: number) => a + (b - a) * x;

const dogCharge: Key = { body: [-.015,-.018,.17,.16,.15,-.12],
  quad: { paws: [-.91,-.78,.51,.42], spine: [.16,.16,-.11], head: [.13,.05,.06] },
  sub: [-.56,.06,.17,-.16,.97], partner: { paws: [-.67,-.42,.33,.40], head: [.18,.21,0] } };
const dogLift: Key = { body: [.005,.055,.12,-.24,.15,.06],
  quad: { paws: [-.79,-1.20,.77,.62], spine: [-.22,.12,.05], head: [-.12,.18,0] },
  sub: [-.50,.24,.20,-.21,.96], partner: { paws: [-1.05,-.93,.30,.52], head: [.26,.15,0] } };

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
    ({ from, to, amount, phase, yaw: 0, beat: -1, stance: stance[a.charId] });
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
  const clip = equipped ? VARIANTS[a.charId][SKILLS[idx]] : CLIPS[a.charId][timing.slot];
  const weight = RHYTHM[timing.slot];
  const total = a.actionTiming ? timing.windup + timing.active + timing.recovery
    : a.actDur || timing.windup + timing.active + timing.recovery;
  const activeEnd = Math.min(total, timing.windup + timing.active);
  const prepAt = timing.windup * weight.load;
  const contactAt = Math.min(activeEnd, timing.windup + timing.firstHit);
  const t = Math.max(0, Math.min(total, a.actT));
  const yaw = TAU * (clip.turns ?? 0) * smooth((t - timing.windup) / Math.max(1, timing.active));
  const maxBeat = timing.interval > 0 ? Math.max(0, Math.min(timing.hits - 1, Math.floor((activeEnd - contactAt) / timing.interval))) : 0;
  const first = a.charId === 'duo' && a.lead === 1 && !equipped
    ? timing.slot === 's1' ? dogCharge : timing.slot === 's3' ? dogLift : clip.contact
    : clip.contact;
  const second = clip.alternateContact ?? (timing.slot === 'ult' && a.charId !== 'office' ? clip.follow : first);
  const atBeat = (n: number) => n % 2 ? second : first;
  const out = (from: Key, to: Key, progress: number, phase: CombatMotion['phase'], beat = -1): CombatMotion =>
    ({ from, to, amount: smooth(progress), yaw, phase, beat, stance: stance[a.charId] });
  if (t < prepAt) return out(REST, clip.prepare, t / Math.max(.001, prepAt), 'anticipation');
  if (t < contactAt) {
    return out(clip.prepare, first, (t - prepAt) / Math.max(.001, contactAt - prepAt),
      contactAt - t < .5 ? 'contact' : 'anticipation', contactAt - t < .5 ? 0 : -1);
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
      ? out(atBeat(beat), clip.prepare, (since - hold) / Math.max(.001, reset - hold), 'follow', beat)
      : out(clip.prepare, atBeat(beat + 1), (since - reset) / (timing.interval - reset), 'anticipation', beat + 1);
  }
  const last = contactAt + beat * timing.interval;
  const followAt = last + Math.max(hold, (total - last) * weight.follow * .56);
  if (t < followAt) return out(atBeat(beat), clip.follow, (since - hold) / Math.max(.001, followAt - last - hold), 'follow', beat);
  return out(clip.follow, REST, (t - followAt) / Math.max(.001, total - followAt), 'recovery', beat);
}

export function combatBody(s: CombatMotion, out: {
  x: number; y: number; z: number; rotX: number; rotY: number; rotZ: number;
  subX: number; subY: number; subZ: number; subRotY: number; subScale: number;
}) {
  const a = s.from.body ?? BODY_REST, b = s.to.body ?? BODY_REST, k = s.amount;
  const u = s.from.sub ?? SUB_REST, v = s.to.sub ?? SUB_REST;
  out.x = lerp(a[0], b[0], k); out.y = lerp(a[1], b[1], k); out.z = lerp(a[2], b[2], k);
  out.rotX = lerp(a[3], b[3], k); out.rotY = lerp(a[4], b[4], k) + s.yaw; out.rotZ = lerp(a[5], b[5], k);
  // The partner must stay recognisable even in the projectile animation:
  // never shrink it into the projectile or place it inside the lead model.
  out.subX = Math.min(-.47, lerp(u[0], v[0], k)); out.subY = lerp(u[1], v[1], k); out.subZ = lerp(u[2], v[2], k);
  out.subRotY = lerp(u[3], v[3], k); out.subScale = Math.max(.94, lerp(u[4], v[4], k));
}

const blend3 = (a: V3, b: V3, k: number): V3 => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
const blendArm = (a: Arm, b: Arm, k: number): Required<Arm> =>
  [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k), lerp(a[3] ?? 0, b[3] ?? 0, k)];
const blendLeg = (a: Leg, b: Leg, k: number): Required<Leg> =>
  [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2] ?? 0, b[2] ?? 0, k)];

export function combatBiped(s: CombatMotion) {
  const a = s.from.biped, b = s.to.biped, r = s.stance, k = s.amount;
  return {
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
  return { paws, spine: blend3(a?.spine ?? ZERO, b?.spine ?? ZERO, k), head: blend3(a?.head ?? ZERO, b?.head ?? ZERO, k) };
}
