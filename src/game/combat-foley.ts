import type { CharId } from '../shared/types.js';

type Texture = {
  cut: number; low: number; attack: number; decay: number;
  bodyHz: number; body: number; flutter?: readonly [number, number][];
};

// 材料库与节拍分开；一次合成的单声道短采样会在整局复用。
// cut/low 控制摩擦声频带；body 是接触后迅速衰减的材料振动，不是提示音。
const MATERIALS = {
  felt:  { cut: 920,  low: 120, attack: .0030, decay: .030, bodyHz: 136, body: .90 },
  paw:   { cut: 1450, low: 158, attack: .0018, decay: .025, bodyHz: 175, body: .65 },
  glove: { cut: 2430, low: 310, attack: .0012, decay: .017, bodyHz: 235, body: .45 },
  sole:  { cut: 1590, low: 170, attack: .0020, decay: .023, bodyHz: 147, body: .62, flutter: [[.020, .22], [.034, .13]] },
  cloth: { cut: 1530, low: 420, attack: .0140, decay: .028, bodyHz: 0,   body: 0,   flutter: [[.023, .33], [.041, .18]] },
  wind:  { cut: 1350, low: 280, attack: .0280, decay: .043, bodyHz: 0,   body: 0,   flutter: [[.040, .36], [.075, .23]] },
  strap: { cut: 2350, low: 325, attack: .0040, decay: .019, bodyHz: 240, body: .13, flutter: [[.017, .30]] },
  wheel: { cut: 1160, low: 150, attack: .0090, decay: .024, bodyHz: 128, body: .36, flutter: [[.026, .72], [.049, .52], [.070, .40], [.096, .19]] },
  paper: { cut: 2710, low: 530, attack: .0060, decay: .017, bodyHz: 0,   body: 0,   flutter: [[.019, .80], [.040, .40], [.061, .23]] },
  latch: { cut: 1790, low: 315, attack: .0017, decay: .013, bodyHz: 320, body: .38, flutter: [[.020, .29]] },
  wood:  { cut: 1460, low: 170, attack: .0015, decay: .022, bodyHz: 213, body: .60 },
  splash:{ cut: 2350, low: 520, attack: .0050, decay: .016, bodyHz: 267, body: .22, flutter: [[.014, .62], [.034, .31], [.058, .25]] },
  motor: { cut: 970,  low: 145, attack: .0250, decay: .044, bodyHz: 143, body: .43, flutter: [[.051, .67], [.086, .48], [.117, .34]] },
} satisfies Record<string, Texture>;

export type FoleyMaterial = keyof typeof MATERIALS;
export type FoleyLayer = { material: FoleyMaterial; gain: number; length: number; delay: number; rate: number };
export type FoleyCue = readonly FoleyLayer[];
type Signature = { windup: FoleyCue; release: FoleyCue; hit: FoleyLayer; air: FoleyMaterial };

export const layer = (material: FoleyMaterial, gain: number, length: number, delay = 0, rate = 1): FoleyLayer =>
  ({ material, gain, length, delay, rate });

const sig = (air: FoleyMaterial, windup: FoleyCue, release: FoleyCue, hit: FoleyLayer): Signature =>
  ({ air, windup, release, hit });

const BASE: Record<string, Signature> = {
  duo_s1: sig('cloth', [layer('paw', .18, .076)], [layer('sole', .34, .113), layer('wind', .12, .12, .018)], layer('paw', .29, .099)),
  duo_s2: sig('wind', [layer('cloth', .16, .080), layer('paw', .14, .054, .040)],
    [layer('wind', .28, .134, 0, 1.09), layer('paw', .20, .076, .022, 1.20)], layer('glove', .26, .077)),
  duo_s3: sig('wind', [layer('paw', .17, .069), layer('cloth', .16, .077, .039)],
    [layer('paw', .31, .095), layer('wind', .27, .166, .027)], layer('sole', .30, .105)),
  office_s1: sig('cloth', [layer('wheel', .22, .130)], [layer('wheel', .41, .154), layer('cloth', .18, .104, .049)], layer('wood', .27, .088)),
  office_s2: sig('wind', [layer('splash', .16, .091), layer('latch', .14, .061, .034)],
    [layer('splash', .34, .116), layer('splash', .16, .087, .057, .88)], layer('splash', .34, .090)),
  office_s3: sig('paper', [layer('paper', .22, .103), layer('latch', .17, .065, .061)],
    [layer('latch', .31, .095), layer('paper', .34, .141, .015)], layer('wood', .29, .104)),
  girl_s1: sig('cloth', [layer('sole', .17, .064)], [layer('sole', .29, .118), layer('cloth', .25, .138, .019)], layer('sole', .27, .090, 0, 1.13)),
  girl_s2: sig('cloth', [layer('strap', .23, .071)], [layer('cloth', .20, .102), layer('strap', .35, .083, .034)], layer('felt', .29, .102)),
  girl_s3: sig('wind', [layer('cloth', .21, .087), layer('sole', .16, .063, .034)],
    [layer('wind', .27, .130), layer('sole', .26, .102, .042)], layer('glove', .25, .086, 0, 1.07)),
};

// 变招保留动作家族的材质：短撞比铁山靠短，点射比抛炮利落。
const ALTERNATE: Record<string, Signature> = {
  duo_s1: sig('cloth', [layer('paw', .16, .047, 0, 1.13)], [layer('paw', .28, .073)], layer('sole', .21, .071, 0, 1.16)),
  duo_s2: sig('wind', [layer('cloth', .19, .108, 0, .83), layer('paw', .13, .057, .073)],
    [layer('wind', .31, .142, 0, .92), layer('strap', .16, .064, .021)], layer('glove', .26, .091, .012, .9)),
  duo_s3: sig('wind', [layer('paw', .20, .068), layer('paw', .18, .076, .060)],
    [layer('wind', .22, .157), layer('sole', .37, .114, .025)], layer('paw', .32, .11, .014, .88)),
  office_s1: sig('cloth', [layer('wheel', .22, .064, 0, 1.21)],
    [layer('wheel', .38, .095, 0, 1.18), layer('latch', .22, .059, .049)], layer('wood', .23, .076, 0, 1.11)),
  office_s2: sig('wind', [layer('latch', .16, .069), layer('splash', .19, .092, .047, .83)],
    [layer('splash', .43, .124, 0, .85), layer('felt', .11, .086, .032)], layer('splash', .31, .094, 0, .84)),
  office_s3: sig('paper', [layer('paper', .17, .071, 0, 1.18)],
    [layer('paper', .28, .089, 0, 1.14), layer('latch', .29, .080, .028)], layer('latch', .29, .081)),
  girl_s1: sig('cloth', [layer('sole', .14, .051, 0, 1.18)],
    [layer('cloth', .23, .080), layer('sole', .22, .074, .022, 1.16)], layer('sole', .20, .075, 0, 1.16)),
  girl_s2: sig('cloth', [layer('strap', .19, .056, 0, 1.18)],
    [layer('strap', .28, .071, 0, 1.17), layer('cloth', .22, .072, .028)], layer('glove', .19, .078)),
  girl_s3: sig('wind', [layer('cloth', .20, .10, 0, .86), layer('sole', .19, .075, .057)],
    [layer('wind', .30, .145), layer('sole', .35, .128, .057, .87)], layer('sole', .31, .12, .01, .91)),
};

const STRIKES: Record<CharId, readonly [Signature, Signature, Signature, Signature, Signature]> = {
  duo: [
    sig('cloth', [layer('cloth', .10, .044)], [layer('cloth', .17, .077)], layer('paw', .32, .078)),
    sig('cloth', [layer('paw', .09, .049)], [layer('cloth', .22, .092, 0, 1.06)], layer('glove', .27, .078, .007)),
    sig('wind', [layer('cloth', .13, .065)], [layer('cloth', .26, .105), layer('paw', .14, .070, .032)], layer('sole', .28, .095)),
    sig('wind', [layer('paw', .13, .070)], [layer('wind', .27, .127), layer('paw', .17, .079, .042)], layer('paw', .37, .108, 0, .86)),
    sig('cloth', [layer('sole', .21, .089), layer('cloth', .15, .093, .035)], [layer('wind', .26, .14)], layer('felt', .41, .114)),
  ],
  office: [
    sig('cloth', [layer('latch', .10, .049)], [layer('cloth', .18, .078)], layer('wood', .27, .074)),
    sig('paper', [layer('paper', .13, .058)], [layer('paper', .23, .093)], layer('glove', .26, .083)),
    sig('cloth', [layer('wheel', .15, .081)], [layer('wheel', .28, .114), layer('cloth', .12, .072, .040)], layer('wood', .32, .103, .013)),
    sig('wind', [layer('wheel', .15, .104)], [layer('cloth', .23, .113), layer('wheel', .20, .117, .034)], layer('sole', .36, .114, 0, .86)),
    sig('paper', [layer('latch', .19, .059), layer('wheel', .14, .094, .044)], [layer('paper', .27, .124)], layer('wood', .42, .128, 0, .87)),
  ],
  girl: [
    sig('cloth', [layer('cloth', .10, .044, 0, 1.18)], [layer('cloth', .20, .075, 0, 1.15)], layer('glove', .31, .078)),
    sig('cloth', [layer('strap', .11, .052)], [layer('cloth', .22, .084), layer('strap', .12, .060, .017)], layer('strap', .29, .080)),
    sig('wind', [layer('sole', .13, .062)], [layer('wind', .23, .111), layer('cloth', .14, .075, .031)], layer('glove', .34, .099, 0, .92)),
    sig('wind', [layer('cloth', .17, .071)], [layer('wind', .24, .118), layer('sole', .20, .095, .037)], layer('sole', .37, .111, 0, .92)),
    sig('cloth', [layer('strap', .20, .081), layer('sole', .12, .070, .038)], [layer('cloth', .30, .119)], layer('felt', .39, .114)),
  ],
};

export const ULTIMATE_FOLEY: Record<CharId, { freeze: FoleyCue; release: FoleyCue; hit: FoleyLayer }> = {
  duo: {
    freeze: [layer('paw', .39, .076), layer('cloth', .28, .092, .028)],
    release: [layer('paw', .46, .120), layer('wind', .48, .21, .018, .87),
      layer('paw', .37, .109, .077, 1.19), layer('felt', .32, .115, .149)],
    hit: layer('paw', .42, .110, 0, .90),
  },
  office: {
    freeze: [layer('latch', .36, .073), layer('motor', .28, .096, .019)],
    release: [layer('motor', .48, .221), layer('paper', .32, .113, .033),
      layer('wood', .47, .146, .064, .88), layer('wheel', .25, .13, .121)],
    hit: layer('wood', .40, .113, 0, .88),
  },
  girl: {
    freeze: [layer('strap', .36, .064), layer('sole', .29, .075, .033)],
    release: [layer('wind', .38, .160), layer('glove', .42, .085, .038),
      layer('strap', .33, .079, .088), layer('sole', .45, .128, .148)],
    hit: layer('glove', .35, .086, .011),
  },
};

export function foleySignature(charId: CharId | undefined, id?: string): Signature {
  const char = charId ?? 'duo';
  if (!id) return STRIKES[char][0];
  if (id === 'charge') return STRIKES[char][4];
  if (id === 'airChase') return STRIKES[char][3];
  const n = /^combo([1-4])$/.exec(id);
  if (n) return STRIKES[char][Number(n[1]) - 1];
  const alt = id.endsWith(':alt');
  const bank = alt ? ALTERNATE : BASE;
  const baseId = alt ? id.slice(0, -4) : id;
  return baseId.startsWith(char + '_') && Object.hasOwn(bank, baseId) ? bank[baseId] : STRIKES[char][0];
}

const SAMPLE_RATE = 24_000;
const SAMPLE_SECONDS = .29;

/** 合成干声：两级低通 + 衰减短脉冲。不同材质的脉冲间距和摩擦频带不同。 */
export function makeFoleyBuffer(ctx: BaseAudioContext, material: FoleyMaterial): AudioBuffer {
  const shape: Texture = MATERIALS[material];
  const buffer = ctx.createBuffer(1, Math.round(SAMPLE_RATE * SAMPLE_SECONDS), SAMPLE_RATE);
  const samples = buffer.getChannelData(0);
  const poles = [shape.cut, shape.cut * .8, shape.low].map(f => 1 - Math.exp(-2 * Math.PI * f / SAMPLE_RATE));
  const pulses = [[0, 1], ...(shape.flutter ?? [])];
  const main = Math.PI * 2 * shape.bodyHz;
  let seed = 0x9e3779b9;
  for (const c of material) seed = Math.imul(seed ^ c.charCodeAt(0), 16777619);
  let hi = 0, soft = 0, low = 0, peak = .001;
  for (let i = 0; i < samples.length; i += 1) {
    const time = i / SAMPLE_RATE;
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    const random = (seed >>> 0) / 2147483648 - 1;
    hi += (random - hi) * poles[0];
    soft += (hi - soft) * poles[1];
    low += (soft - low) * poles[2];
    let rub = 0, body = 0;
    for (const [start, mass] of pulses) {
      const t = time - start;
      if (t < 0 || t > .16) continue;
      const swell = Math.min(1, t / shape.attack);
      rub += mass * swell * Math.exp(-t / shape.decay);
      if (shape.body && t < .055) {
        const x = main * t;
        body += mass * shape.body * swell * Math.exp(-t / .0105)
          * (.31 * Math.sin(x) + .17 * Math.sin(x * 1.68) + .078 * Math.sin(x * 2.43));
      }
    }
    const value = (soft - low * .88) * 2.65 * rub + body;
    const tail = Math.min(1, (samples.length - i - 1) / (SAMPLE_RATE * .022));
    samples[i] = value * tail;
    peak = Math.max(peak, Math.abs(samples[i]));
  }
  for (let i = 0; i < samples.length; i += 1) samples[i] *= .92 / peak;
  return buffer;
}
