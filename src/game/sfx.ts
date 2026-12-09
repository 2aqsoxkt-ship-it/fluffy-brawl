import type { CharId } from '../shared/types.js';
import { foleySignature, layer, makeFoleyBuffer, ULTIMATE_FOLEY } from './combat-foley.js';
import type { FoleyCue, FoleyMaterial } from './combat-foley.js';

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

type Bus = 'combat' | 'cinematic';
type Voice = { source: AudioBufferSourceNode; gain: GainNode; bus: Bus; end: number };
const FLOOR = 0.0001;
const COMBAT_SOFT_LIMIT = 10;
const COMBAT_LIMIT = 15;
const CINEMATIC_LIMIT = 12;

/** 原创合成音效。游戏状态决定起手、命中和停顿的时机，音频不驱动战斗。 */
export class Sfx {
  private ctx: AudioContext | null = null;
  private audioEnabled = true;
  private mixVolume = .32;
  private master: GainNode | null = null;
  private combat: GainNode | null = null;
  private cinematic: GainNode | null = null;
  private readonly foley = new Map<FoleyMaterial, AudioBuffer>();
  private sampleCursor = 0;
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
    const sig = foleySignature(charId, skillId);
    if (phase === 'whiff') {
      this.play([layer(sig.air, .18, .104)], local ? .74 : .38);
    } else {
      this.play(sig[phase], local ? 1 : .48);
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
    let layers: FoleyCue;
    let critical = false;
    switch (kind) {
      case 'block':
        layers = [layer('wood', .36, .081, 0, 1.20), layer('strap', .18, .070, .016)];
        break;
      case 'guardbreak':
        critical = true;
        layers = [layer('wood', .42, .096), layer('paper', .38, .13, .014, .88), layer('felt', .32, .105, .051)];
        break;
      case 'counter':
        critical = true;
        layers = [layer('strap', .28, .075), layer('glove', .35, .077, .048, 1.12), layer('cloth', .14, .084, .024)];
        break;
      default: {
        const incoming = kind === 'take';
        critical = incoming;
        const chain = Math.max(0, Math.min(4, (details.combo ?? 1) - 1));
        const sig = details.charId && details.skill === details.charId + '_ult'
          ? ULTIMATE_FOLEY[details.charId].hit : foleySignature(details.charId, details.skill).hit;
        const contact = incoming
          ? [layer('felt', heavy ? .65 : .54, heavy ? .142 : .108, 0, heavy ? .85 : .97),
            layer('cloth', heavy ? .29 : .21, .092, .013, .88), { ...sig, gain: sig.gain * .44 }]
          : [layer(heavy ? 'felt' : 'glove', (heavy ? .64 : .51) + chain * .025, heavy ? .122 : .080, 0, heavy ? .94 : 1.06),
            layer(heavy ? 'sole' : 'cloth', heavy ? .24 : .14, heavy ? .101 : .074, .016), sig];
        layers = contact;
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
    this.play(ULTIMATE_FOLEY[charId][phase], local ? 1 : .64, 'cinematic');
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
  swing() { this.play([layer('cloth', .18, .077)]); }
  dodge() { this.play([layer('sole', .21, .089), layer('cloth', .23, .104, .024)]); }
  cast() { this.play([layer('wind', .25, .135)]); }
  ult() { this.play(ULTIMATE_FOLEY.duo.release, 1, 'cinematic'); }
  ko() { this.play([layer('felt', .61, .158, 0, .75), layer('wood', .22, .154, .055, .80)], 1, 'combat', true); }
  ui() { this.play([layer('latch', .13, .051, 0, 1.14)]); }
  ready() { this.play([layer('wood', .16, .075), layer('latch', .17, .072, .092, 1.07)]); }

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
    voice.gain.disconnect();
  }

  private play(layers: FoleyCue, level = 1, bus: Bus = 'combat', critical = false): boolean {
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
      const beat = layers[i];
      const begin = now + beat.delay;
      const end = begin + beat.length;
      const gain = ctx.createGain();
      const levelAtPeak = beat.gain * level;
      gain.gain.setValueAtTime(0, begin);
      gain.gain.linearRampToValueAtTime(levelAtPeak, begin + .0018);
      gain.gain.setValueAtTime(levelAtPeak, end - Math.min(.018, beat.length * .22));
      gain.gain.exponentialRampToValueAtTime(FLOOR, end);
      gain.connect(output);
      const source = ctx.createBufferSource();
      let sample = this.foley.get(beat.material);
      if (!sample) {
        sample = makeFoleyBuffer(ctx, beat.material);
        this.foley.set(beat.material, sample);
      }
      // 很小的录速变化让连续击打不机械，编排的快慢主要由动作节拍决定。
      this.sampleCursor = (this.sampleCursor + 17) % 31;
      source.playbackRate.value = beat.rate * (.973 + this.sampleCursor * .0018);
      source.buffer = sample;
      source.connect(gain);
      const voice = { source, gain, bus, end: end + .005 };
      this.voices.add(voice);
      source.onended = () => this.retire(voice);
      source.start(begin);
      source.stop(voice.end);
    }
    return true;
  }

}
