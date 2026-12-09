import type { CharId } from '../shared/types.js';

export type SkillSoundPhase = 'windup' | 'release' | 'whiff';
export type ImpactSound = 'deal' | 'take' | 'other' | 'block' | 'guardbreak' | 'counter';
export type UltimateSoundPhase = 'freeze' | 'release';

export interface ImpactSoundDetails {
  charId?: CharId;
  skill?: string;
  heavy?: boolean;
  combo?: number;
  local?: boolean;
}

type Tone = { wave: OscillatorType; start: number; end: number; length: number; gain: number; delay: number };
type Grain = { filter: BiquadFilterType; hz: number; length: number; gain: number; delay: number; q: number };
type Layer = Tone | Grain;
type Cue = readonly Layer[];
type Bus = 'combat' | 'cinematic';
type Voice = { source: AudioScheduledSourceNode; gain: GainNode; filter?: BiquadFilterNode; bus: Bus; end: number };

const note = (wave: OscillatorType, start: number, end: number, length: number, gain: number, delay = 0): Tone =>
  ({ wave, start, end, length, gain, delay });
const grain = (filter: BiquadFilterType, hz: number, length: number, gain: number, delay = 0, q = 0.65): Grain =>
  ({ filter, hz, length, gain, delay, q });

const SKILLS: Record<string, { windup: Cue; release: Cue; hit: Layer; air: number }> = {
  // 白团和阿黄：爪垫闷响、两拍弹跳、起飞时的风声。
  duo_s1: {
    windup: [note('triangle', 230, 141, 0.086, 0.16), grain('lowpass', 670, 0.07, 0.12, 0.028)],
    release: [grain('bandpass', 410, 0.16, 0.35), note('sine', 158, 71, 0.12, 0.20)],
    hit: note('triangle', 270, 124, 0.085, 0.15), air: 820,
  },
  duo_s2: {
    windup: [note('sine', 450, 715, 0.065, 0.14), note('triangle', 698, 1035, 0.068, 0.13, 0.043)],
    release: [note('triangle', 760, 2020, 0.14, 0.15), grain('highpass', 2700, 0.115, 0.16, 0.029)],
    hit: note('sine', 950, 450, 0.068, 0.16), air: 3600,
  },
  duo_s3: {
    windup: [grain('bandpass', 1080, 0.103, 0.24), note('triangle', 180, 345, 0.132, 0.12, 0.022)],
    release: [grain('highpass', 950, 0.19, 0.27), note('sine', 390, 126, 0.16, 0.17, 0.034)],
    hit: note('triangle', 520, 195, 0.11, 0.13, 0.016), air: 1450,
  },
  // 摸鱼橘总：转椅齿轮、咖啡液滴、两段弹窗提醒。
  office_s1: {
    windup: [note('sawtooth', 98, 226, 0.145, 0.074), grain('bandpass', 680, 0.095, 0.24, 0.034, 1.6)],
    release: [note('square', 155, 262, 0.10, 0.064), note('triangle', 362, 207, 0.13, 0.12, 0.063), grain('bandpass', 900, 0.19, 0.19)],
    hit: grain('bandpass', 820, 0.11, 0.31, 0.014, 2.2), air: 1110,
  },
  office_s2: {
    windup: [note('sine', 550, 260, 0.095, 0.13), note('sine', 730, 470, 0.065, 0.11, 0.034)],
    release: [grain('lowpass', 2070, 0.165, 0.26), note('sine', 463, 190, 0.087, 0.14, 0.041)],
    hit: note('sine', 320, 270, 0.11, 0.15, 0.024), air: 1900,
  },
  office_s3: {
    windup: [note('square', 623, 623, 0.07, 0.087), note('triangle', 879, 879, 0.115, 0.15, 0.092)],
    release: [note('sawtooth', 285, 105, 0.16, 0.15), grain('bandpass', 1200, 0.14, 0.19, 0.034)],
    hit: note('square', 398, 79, 0.125, 0.15), air: 2450,
  },
  // 青岚：滑铲擦地、背包扣重拍、旋踢向上的两段音。
  girl_s1: {
    windup: [grain('highpass', 2920, 0.082, 0.24), note('sine', 315, 209, 0.076, 0.11, 0.031)],
    release: [grain('bandpass', 2550, 0.18, 0.39, 0, 1), note('triangle', 356, 136, 0.14, 0.14)],
    hit: grain('highpass', 2520, 0.065, 0.22), air: 2780,
  },
  girl_s2: {
    windup: [note('triangle', 1280, 670, 0.055, 0.15), grain('bandpass', 3230, 0.056, 0.16, 0.028, 1.8)],
    release: [grain('bandpass', 1340, 0.13, 0.36), note('triangle', 245, 97, 0.115, 0.19, 0.016)],
    hit: note('triangle', 1590, 741, 0.11, 0.13, 0.022), air: 3200,
  },
  girl_s3: {
    windup: [note('sine', 265, 510, 0.082, 0.15), note('triangle', 511, 1000, 0.092, 0.13, 0.041)],
    release: [grain('bandpass', 2180, 0.142, 0.27), note('triangle', 458, 1300, 0.11, 0.18, 0.033)],
    hit: note('sine', 565, 1170, 0.095, 0.17, 0.019), air: 2290,
  },
};

// 同一动作家族保留音色，但变招的快慢、重量和方向用另一组节拍表达。
const ALTERNATES: typeof SKILLS = {
  duo_s1: {
    windup: [note('triangle', 281, 193, 0.052, 0.16)],
    release: [grain('bandpass', 680, 0.10, 0.27), note('sine', 166, 110, 0.074, 0.16, 0.019)],
    hit: note('triangle', 284, 205, 0.065, 0.135), air: 1350,
  },
  duo_s2: {
    windup: [note('sine', 430, 985, 0.155, 0.16), note('triangle', 985, 770, 0.057, 0.15, 0.10)],
    release: [note('triangle', 1080, 1650, 0.165, 0.13), grain('bandpass', 3050, 0.08, 0.25, 0.015, 1.7)],
    hit: note('sine', 1150, 210, 0.118, 0.16), air: 3900,
  },
  duo_s3: {
    windup: [grain('bandpass', 970, 0.06, 0.20), note('triangle', 202, 468, 0.101, 0.16, 0.079)],
    release: [grain('highpass', 1110, 0.157, 0.27), note('triangle', 218, 780, 0.16, 0.18)],
    hit: note('triangle', 276, 680, 0.118, 0.17, 0.016), air: 1710,
  },
  office_s1: {
    windup: [note('sawtooth', 148, 362, 0.085, 0.10)],
    release: [note('square', 188, 470, 0.092, 0.095), grain('bandpass', 1120, 0.095, 0.25), note('triangle', 780, 210, 0.046, 0.12, 0.067)],
    hit: grain('bandpass', 1110, 0.075, 0.27, 0, 1.9), air: 1520,
  },
  office_s2: {
    windup: [note('sine', 626, 302, 0.104, 0.16), note('sine', 473, 226, 0.12, 0.12, 0.088)],
    release: [note('sine', 446, 122, 0.133, 0.21), grain('lowpass', 1260, 0.11, 0.32, 0.025)],
    hit: note('sine', 268, 135, 0.152, 0.17), air: 1580,
  },
  office_s3: {
    windup: [note('square', 879, 879, 0.058, 0.093), note('triangle', 1197, 1197, 0.060, 0.14, 0.034)],
    release: [note('square', 541, 160, 0.087, 0.11), grain('bandpass', 2300, 0.105, 0.24)],
    hit: note('square', 635, 118, 0.09, 0.13), air: 3140,
  },
  girl_s1: {
    windup: [grain('highpass', 3430, 0.061, 0.25)],
    release: [grain('bandpass', 2810, 0.11, 0.27), note('sine', 367, 600, 0.07, 0.13, 0.04)],
    hit: grain('highpass', 3360, 0.062, 0.20), air: 3330,
  },
  girl_s2: {
    windup: [note('triangle', 1430, 927, 0.046, 0.16), grain('bandpass', 3570, 0.059, 0.12, 0.02)],
    release: [grain('bandpass', 2380, 0.10, 0.29), note('triangle', 812, 400, 0.073, 0.17, 0.029)],
    hit: note('triangle', 1660, 929, 0.075, 0.15, 0.016), air: 3840,
  },
  girl_s3: {
    windup: [note('sine', 230, 340, 0.125, 0.16), note('triangle', 476, 1063, 0.091, 0.16, 0.078)],
    release: [grain('bandpass', 1790, 0.12, 0.27), note('triangle', 550, 1670, 0.12, 0.20, 0.039)],
    hit: note('triangle', 482, 1170, 0.146, 0.17, 0.027), air: 2090,
  },
};

const ULTIMATES: Record<CharId, { freeze: Cue; release: Cue; hit: Layer }> = {
  duo: {
    freeze: [note('triangle', 330, 150, 0.078, 0.19), note('triangle', 470, 194, 0.087, 0.19, 0.039), grain('bandpass', 560, 0.076, 0.19)],
    release: [grain('bandpass', 1190, 0.32, 0.46), note('sine', 158, 65, 0.32, 0.28), note('triangle', 263, 542, 0.125, 0.15, 0.062), note('triangle', 485, 208, 0.128, 0.15, 0.145)],
    hit: grain('bandpass', 735, 0.11, 0.27),
  },
  office: {
    freeze: [note('square', 441, 441, 0.065, 0.11), note('square', 550, 550, 0.069, 0.11, 0.054), note('sine', 265, 118, 0.082, 0.16, 0.022)],
    release: [note('sawtooth', 650, 118, 0.235, 0.20), note('square', 174, 60, 0.25, 0.13, 0.058), grain('lowpass', 735, 0.285, 0.38, 0.038), note('sine', 1100, 520, 0.105, 0.13, 0.116)],
    hit: note('square', 460, 117, 0.16, 0.13),
  },
  girl: {
    freeze: [note('sine', 1630, 1010, 0.094, 0.19), note('triangle', 1020, 242, 0.105, 0.125, 0.018), grain('highpass', 3750, 0.072, 0.12)],
    release: [grain('highpass', 2660, 0.223, 0.37), note('triangle', 370, 780, 0.10, 0.21), note('triangle', 555, 1120, 0.10, 0.17, 0.054), note('sine', 825, 265, 0.17, 0.18, 0.115)],
    hit: note('triangle', 1390, 530, 0.12, 0.15),
  },
};

const BASIC = {
  windup: [grain('highpass', 1800, 0.043, 0.08)],
  release: [grain('bandpass', 1900, 0.092, 0.16), note('triangle', 248, 148, 0.064, 0.055)],
  hit: note('triangle', 252, 156, 0.072, 0.09),
  air: 2800,
} satisfies { windup: Cue; release: Cue; hit: Layer; air: number };

const FLOOR = 0.0001;
const COMBAT_SOFT_LIMIT = 10;
const COMBAT_LIMIT = 15;
const CINEMATIC_LIMIT = 12;

function signature(charId: CharId | undefined, skillId: string | undefined) {
  if (!charId || !skillId || !skillId.startsWith(charId + '_')) return BASIC;
  const alt = skillId.endsWith(':alt');
  const profiles = alt ? ALTERNATES : SKILLS;
  const key = alt ? skillId.slice(0, -4) : skillId;
  return Object.hasOwn(profiles, key) ? profiles[key] : BASIC;
}

/** 原创合成音效。游戏状态决定起手、命中和停顿的时机，音频不驱动战斗。 */
export class Sfx {
  private ctx: AudioContext | null = null;
  private audioEnabled = true;
  private mixVolume = 0.45;
  private master: GainNode | null = null;
  private combat: GainNode | null = null;
  private cinematic: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private noiseCursor = 0;
  private resuming = false;
  private readonly holds = new Set<string>();
  private readonly voices = new Set<Voice>();
  private readonly last: Partial<Record<ImpactSound, number>> = {};

  get enabled(): boolean { return this.audioEnabled; }
  set enabled(value: boolean) {
    if (value === this.audioEnabled) return;
    this.audioEnabled = value;
    this.setMaster();
    if (!value) this.stopVoices();
  }

  get volume(): number { return this.mixVolume; }
  set volume(value: number) {
    if (!Number.isFinite(value)) return;
    this.mixVolume = Math.max(0, Math.min(1, value));
    this.setMaster();
    if (this.mixVolume === 0) this.stopVoices();
  }

  unlock() {
    if (!this.ctx) {
      if (typeof window === 'undefined') return;
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        const ctx = new AC();
        const master = ctx.createGain();
        const combat = ctx.createGain();
        const cinematic = ctx.createGain();
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 8;
        limiter.ratio.value = 8;
        limiter.attack.value = 0.004;
        limiter.release.value = 0.09;
        master.gain.value = this.enabled ? this.volume : 0;
        combat.gain.value = this.holds.size ? 0 : 1;
        combat.connect(limiter);
        cinematic.connect(limiter);
        limiter.connect(master).connect(ctx.destination);
        this.ctx = ctx;
        this.master = master;
        this.combat = combat;
        this.cinematic = cinematic;
      } catch {
        return; // 无可用音频设备时仍可游玩。
      }
    }
    if (this.ctx.state === 'running' || this.ctx.state === 'closed' || this.resuming) return;
    this.resuming = true;
    void this.ctx.resume().catch(() => {}).finally(() => { this.resuming = false; });
  }

  skill(charId: CharId, skillId: string, phase: SkillSoundPhase = 'windup', local = true) {
    const sig = signature(charId, skillId);
    if (phase === 'whiff') {
      this.play([grain('highpass', sig.air, 0.105, 0.18), grain('bandpass', sig.air * 0.69, 0.048, 0.10, 0.028)], local ? 0.85 : 0.43);
    } else {
      this.play(sig[phase], local ? 1 : 0.50);
    }
  }

  impact(kind: ImpactSound, details: ImpactSoundDetails = {}) {
    const now = this.ctx?.currentTime;
    if (now === undefined || !this.canPlay('combat')) return;
    // 合并同一瞬间的群伤，同一击的伤害与格挡/破防反馈仍能分别发声。
    const interval = kind === 'other' ? 0.066 : kind === 'guardbreak' || kind === 'counter' ? 0.085 : 0.034;
    if (now < (this.last[kind] ?? -Infinity) + interval - 1e-6) return;
    const heavy = details.heavy ?? false;
    const local = details.local ?? (kind !== 'other');
    let layers: Cue;
    let critical = false;
    switch (kind) {
      case 'block':
        layers = [note('triangle', 1180, 735, 0.092, 0.21), grain('bandpass', 2510, 0.06, 0.25, 0, 2.1)];
        break;
      case 'guardbreak':
        critical = true;
        layers = [grain('bandpass', 1290, 0.16, 0.41), note('triangle', 430, 72, 0.185, 0.25), grain('highpass', 2800, 0.078, 0.20, 0.035)];
        break;
      case 'counter':
        critical = true;
        layers = [note('triangle', 740, 865, 0.085, 0.22), note('sine', 1210, 1640, 0.135, 0.21, 0.050), grain('bandpass', 2210, 0.084, 0.18)];
        break;
      default: {
        const incoming = kind === 'take';
        critical = incoming;
        const pitch = incoming ? 1 : 1 + 0.045 * Math.max(0, Math.min(5, (details.combo ?? 1) - 1));
        const sig = details.charId && details.skill === details.charId + '_ult'
          ? ULTIMATES[details.charId].hit : signature(details.charId, details.skill).hit;
        const contact = incoming
          ? [note('sine', heavy ? 112 : 138, 57, 0.14, 0.31), grain('lowpass', heavy ? 930 : 1500, 0.10, 0.31)]
          : [note('triangle', (heavy ? 155 : 244) * pitch, heavy ? 61 : 127, heavy ? 0.13 : 0.072, heavy ? 0.22 : 0.16),
            grain('bandpass', heavy ? 1060 : 1980, heavy ? 0.14 : 0.076, heavy ? 0.35 : 0.25)];
        layers = [...contact, sig];
      }
    }
    if (this.play(layers, local ? 1 : 0.44, 'combat', critical)) this.last[kind] = now;
  }

  ultimate(charId: CharId, phase: UltimateSoundPhase, local = true, key = charId as string) {
    if (phase === 'freeze') {
      if (this.holds.has(key)) return;
      if (!this.holds.size) {
        this.duckCombat(true);
        this.stopVoices('combat');
      }
      this.holds.add(key);
    } else {
      const hadHold = this.holds.delete(key);
      if (hadHold && !this.holds.size) this.duckCombat(false);
    }
    this.play(ULTIMATES[charId][phase], local ? 1 : 0.66, 'cinematic');
  }

  /** 回合退出时静默清理。传入键可中止单个尚未释放的大招。 */
  endUltimate(key?: string) {
    if (key !== undefined) {
      if (this.holds.delete(key) && !this.holds.size) this.duckCombat(false);
      return;
    }
    this.holds.clear();
    this.stopVoices();
    this.duckCombat(false);
    for (const k of Object.keys(this.last) as ImpactSound[]) delete this.last[k];
  }

  hit(heavy = false) { this.impact('deal', { heavy }); }
  swing() { this.play([grain('highpass', 4800, 0.065, 0.12)]); }
  dodge() { this.play([note('triangle', 680, 1500, 0.105, 0.11), grain('highpass', 2860, 0.09, 0.10)]); }
  cast() { this.play([note('triangle', 300, 720, 0.115, 0.13)]); }
  ult() { this.play(ULTIMATES.duo.release, 1, 'cinematic'); }
  ko() { this.play([note('triangle', 220, 58, 0.36, 0.22), grain('lowpass', 745, 0.23, 0.34)], 1, 'combat', true); }
  ui() { this.play([note('triangle', 520, 700, 0.055, 0.09)]); }
  ready() { this.play([note('triangle', 440, 440, 0.085, 0.12), note('triangle', 660, 660, 0.125, 0.12, 0.092)]); }

  private canPlay(bus: Bus) {
    return this.enabled && this.volume > 0 && this.ctx?.state === 'running' && (bus === 'cinematic' || !this.holds.size);
  }

  private moveGain(node: GainNode | null, value: number, span: number) {
    if (!node || !this.ctx) return;
    const t = this.ctx.currentTime;
    node.gain.cancelScheduledValues(t);
    node.gain.setTargetAtTime(value, t, span);
  }

  private setMaster() { this.moveGain(this.master, this.enabled ? this.volume : 0, 0.006); }
  private duckCombat(held: boolean) { this.moveGain(this.combat, held ? 0 : 1, 0.007); }

  private stopVoices(bus?: Bus) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const voice of this.voices) {
      if (bus && voice.bus !== bus) continue;
      voice.gain.gain.cancelScheduledValues(t);
      voice.gain.gain.setTargetAtTime(0, t, 0.004);
      if (voice.end > t + 0.016) {
        voice.end = t + 0.016;
        voice.source.stop(voice.end);
      }
    }
  }

  private retire(voice: Voice) {
    if (!this.voices.delete(voice)) return;
    voice.source.onended = null;
    voice.source.disconnect();
    voice.filter?.disconnect();
    voice.gain.disconnect();
  }

  private play(layers: Cue, level = 1, bus: Bus = 'combat', critical = false): boolean {
    const ctx = this.ctx;
    const output = bus === 'combat' ? this.combat : this.cinematic;
    if (!ctx || !output || !this.canPlay(bus)) return false;
    const now = ctx.currentTime;
    let count = 0;
    for (const voice of this.voices) {
      if (voice.end <= now) this.retire(voice);
      else if (voice.bus === bus) count += 1;
    }
    const limit = bus === 'combat' ? (critical ? COMBAT_LIMIT : COMBAT_SOFT_LIMIT) : CINEMATIC_LIMIT;
    if (count >= limit) return false;
    for (let i = 0; i < layers.length && count + i < limit; i += 1) {
      const layer = layers[i];
      const begin = now + layer.delay;
      const end = begin + layer.length;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(FLOOR, begin);
      gain.gain.linearRampToValueAtTime(layer.gain * level, begin + Math.min(0.007, layer.length * 0.26));
      gain.gain.exponentialRampToValueAtTime(FLOOR, end);
      gain.connect(output);
      let source: AudioScheduledSourceNode;
      let filter: BiquadFilterNode | undefined;
      if ('wave' in layer) {
        const osc = ctx.createOscillator();
        osc.type = layer.wave;
        osc.frequency.setValueAtTime(layer.start, begin);
        if (layer.start !== layer.end) osc.frequency.exponentialRampToValueAtTime(layer.end, end);
        osc.connect(gain);
        osc.start(begin);
        source = osc;
      } else {
        const src = ctx.createBufferSource();
        src.buffer = this.noise(ctx);
        filter = ctx.createBiquadFilter();
        filter.type = layer.filter;
        filter.frequency.value = layer.hz;
        filter.Q.value = layer.q;
        src.connect(filter).connect(gain);
        // 错开共享白噪声的采样起点，叠音时不会把同一段波形加倍。
        this.noiseCursor = (this.noiseCursor + 313) % 580;
        src.start(begin, this.noiseCursor / 1000);
        source = src;
      }
      const voice = { source, gain, filter, bus, end: end + 0.009 };
      this.voices.add(voice);
      source.onended = () => this.retire(voice);
      source.stop(voice.end);
    }
    return true;
  }

  private noise(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 1.05), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let state = 0xb3d5a239;
    for (let i = 0; i < data.length; i += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      data[i] = (state >>> 0) / 2147483648 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }
}
