import type { CharId } from '../shared/types.js';
import { foleySignature, layer, makeFoleyBuffer, mechanicFoley, ULTIMATE_FOLEY, UTILITY_FOLEY } from './combat-foley.js';
import { COMBAT_VOICES } from './combat-voice.js';
import type { VoiceClip } from './combat-voice.js';
import type { SkillMechanicCue, SkillMechanicId } from '../shared/skill-mechanics.js';
import type { UtilityId } from '../shared/utility.js';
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

type Bus = 'combat' | 'cinematic' | 'voice';
type Voice = { source: AudioBufferSourceNode; gain: GainNode; bus: Bus; end: number };
const FLOOR = 0.0001;
const COMBAT_SOFT_LIMIT = 10;
const COMBAT_LIMIT = 15;
const CINEMATIC_LIMIT = 12;
const VOICE_GAP = 14;
const VOICE_MAX_LENGTH = .70;

/** 原创合成音效。游戏状态决定起手、命中和停顿的时机，音频不驱动战斗。 */
export class Sfx {
  private ctx: AudioContext | null = null;
  private audioEnabled = true;
  private mixVolume = .32;
  private master: GainNode | null = null;
  private combat: GainNode | null = null;
  private cinematic: GainNode | null = null;
  private spoken: GainNode | null = null;
  private speechEnabled = true;
  private readonly speech = new Map<VoiceClip, AudioBuffer>();
  private readonly speechPending = new Map<VoiceClip, Promise<void>>();
  private readonly speechFailures = new Set<VoiceClip>();
  private nextSpeechAt = -Infinity;
  private signatureReleases = 0;
  private lastAccent = -Infinity;
  private readonly foley = new Map<FoleyMaterial, AudioBuffer>();
  private sampleCursor = 0;
  private resuming = false;
  private waitingForGesture = false;
  private readonly onAudioGesture = (event: Event) => {
    if (event.isTrusted) this.resumeAudio(true);
  };
  private readonly holds = new Set<string>();
  private readonly voices = new Set<Voice>();
  private readonly last: Partial<Record<ImpactSound, number>> = {};

  get enabled(): boolean { return this.audioEnabled; }
  set enabled(value: boolean) {
    if (value === this.audioEnabled) return;
    this.audioEnabled = value;
    this.setMaster();
    if (!value) this.stopVoices();
    else this.primeSpeech();
  }

  get voiceEnabled(): boolean { return this.speechEnabled; }
  set voiceEnabled(value: boolean) {
    if (value === this.speechEnabled) return;
    this.speechEnabled = value;
    if (!value) this.stopVoices('voice');
    else this.primeSpeech();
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
        const spoken = ctx.createGain();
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
        spoken.connect(limiter);
        limiter.connect(master).connect(ctx.destination);
        this.ctx = ctx;
        this.master = master;
        this.combat = combat;
        this.cinematic = cinematic;
        this.spoken = spoken;
        this.primeSpeech();
      } catch {
        return; // 无可用音频设备时仍可游玩。
      }
    }
    this.resumeAudio(false);
  }

  private gestureRetry(on: boolean) {
    if (typeof window.addEventListener !== 'function' || this.waitingForGesture === on) return;
    this.waitingForGesture = on;
    for (const event of ['pointerup', 'touchend', 'click', 'keydown']) {
      if (on) window.addEventListener(event, this.onAudioGesture, { capture: true, passive: true });
      else window.removeEventListener(event, this.onAudioGesture, true);
    }
  }

  private resumeAudio(fromGesture: boolean) {
    const ctx = this.ctx;
    if (!ctx || ctx.state === 'closed') return;
    if (ctx.state === 'running') {
      this.gestureRetry(false);
      return;
    }
    // Touch pointerdown may run before activation. Browsers that leave a
    // resume promise pending still get a retry on the real end/click event.
    this.gestureRetry(true);
    if (!fromGesture && (this.resuming || window.navigator?.userActivation?.isActive === false)) return;
    try {
      this.resuming = true;
      void ctx.resume().then(() => {
        if (ctx.state === 'running') this.gestureRetry(false);
      }).catch(() => {}).finally(() => { this.resuming = false; });
    } catch {
      this.resuming = false;
    }
  }

  skill(charId: CharId, skillId: string, phase: SkillSoundPhase = 'windup', local = true) {
    const sig = foleySignature(charId, skillId);
    if (phase === 'whiff') {
      this.play([layer(sig.air, .15, .086, 0, .96)], local ? .74 : .38);
      return;
    }
    const played = this.play(sig[phase], local ? 1 : .46);
    // Only one signature per hero speaks, every third actual local release.
    if (played && local && phase === 'release' && this.voiceEnabled &&
        (skillId === charId + '_s3' || skillId === charId + '_s3:alt') && ++this.signatureReleases % 3 === 0) {
      this.speak(COMBAT_VOICES[charId].signature, .035, .38);
    }
  }

  mechanic(id: SkillMechanicId, phase: SkillMechanicCue, local = true) {
    const now = this.ctx?.currentTime;
    if (now === undefined || now - this.lastAccent < .080) return;
    const cue = mechanicFoley(id, phase);
    if (cue && this.play(cue, local ? .84 : .36)) this.lastAccent = now;
  }

  utility(id: UtilityId, local = true) {
    this.play(UTILITY_FOLEY[id], local ? .86 : .43);
  }

  impactSurface(kind: string) {
    this.play(kind === 'coffee'
      ? [layer('splash', .23, .109, 0, .92), layer('cloth', .10, .080, .022)]
      : [layer('wood', .24, .092, 0, .84), layer('paper', .21, .100, .016), layer('felt', .15, .093, .042)],
    .75);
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
        layers = [layer('wood', .39, .084, 0, .96), layer('strap', .12, .064, .024, .94)];
        break;
      case 'guardbreak':
        critical = true;
        layers = [layer('wood', .39, .084, 0, 1.02), layer('paper', .24, .122, .018, .88), layer('felt', .40, .114, .053, .89)];
        break;
      case 'counter':
        critical = true;
        layers = [layer('strap', .23, .073, 0, 1.04), layer('glove', .32, .069, .048, 1.05), layer('cloth', .17, .090, .021)];
        break;
      default: {
        const incoming = kind === 'take';
        critical = incoming;
        const chain = Math.max(0, Math.min(4, (details.combo ?? 1) - 1));
        const sig = details.charId && details.skill === details.charId + '_ult'
          ? ULTIMATE_FOLEY[details.charId].hit : foleySignature(details.charId, details.skill).hit;
        const contact = incoming
          ? [layer('felt', heavy ? .59 : .47, heavy ? .145 : .113, 0, heavy ? .83 : .93),
            layer('cloth', heavy ? .25 : .18, .096, .014, .85), { ...sig, gain: sig.gain * .35 }]
          : [layer(heavy ? 'felt' : 'glove', (heavy ? .59 : .45) + chain * .018, heavy ? .125 : .081, 0, heavy ? .89 : 1.00),
            layer(heavy ? 'sole' : 'cloth', heavy ? .23 : .13, heavy ? .103 : .071, .017), { ...sig, gain: sig.gain * .84 }];
        layers = contact;
      }
    }
    if (this.play(layers, local ? 1 : 0.44, 'combat', critical)) this.last[kind] = now;
  }

  ultimate(charId: CharId, phase: UltimateSoundPhase, local = true, key = charId as string) {
    const hadHold = this.holds.has(key);
    if (phase === 'freeze') {
      if (this.holds.has(key)) return;
      if (!this.holds.size) {
        this.duckCombat(true);
        this.stopVoices('combat');
      }
      this.holds.add(key);
    } else {
      this.holds.delete(key);
      if (hadHold && !this.holds.size) this.duckCombat(false);
    }
    const played = this.play(ULTIMATE_FOLEY[charId][phase], local ? .96 : .60, 'cinematic');
    if (played && local && !hadHold) this.speak(COMBAT_VOICES[charId].ultimate, phase === 'freeze' ? .052 : .021, .48);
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
    this.lastAccent = -Infinity;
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
    return this.enabled && this.volume > 0 && this.ctx?.state === 'running' && (bus !== 'combat' || !this.holds.size);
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

  private primeSpeech() {
    if (!this.ctx || !this.enabled || !this.voiceEnabled || typeof window.fetch !== 'function') return;
    const names = Object.values(COMBAT_VOICES).flatMap(entry => [entry.signature, entry.ultimate]);
    // These small local assets load asynchronously; first actions never wait for speech.
    for (const name of names) this.loadSpeech(name);
  }

  private loadSpeech(name: VoiceClip) {
    const ctx = this.ctx;
    if (!ctx || this.speech.has(name) || this.speechPending.has(name) || this.speechFailures.has(name)) return;
    const url = 'assets/combat-voice/' + name + '.mp3?v=1';
    const pending = window.fetch(url, { credentials: 'same-origin' }).then(async response => {
      if (!response.ok) throw Error('Voice file unavailable');
      const data = await response.arrayBuffer();
      const sample = await new Promise<AudioBuffer>((resolve, reject) => {
        const decoding = ctx.decodeAudioData(data, resolve, reject);
        if (decoding && typeof decoding.then === 'function') void decoding.then(resolve, reject);
      });
      if (sample.duration > .04 && sample.duration <= VOICE_MAX_LENGTH + .04) this.speech.set(name, sample);
      else this.speechFailures.add(name);
    }).catch(() => { this.speechFailures.add(name); }).finally(() => this.speechPending.delete(name));
    this.speechPending.set(name, pending);
  }

  private speak(name: VoiceClip, delay: number, level: number) {
    const ctx = this.ctx, output = this.spoken, sample = this.speech.get(name);
    if (!ctx || !output || !sample || !this.voiceEnabled || !this.canPlay('voice') || ctx.currentTime < this.nextSpeechAt) return;
    const start = ctx.currentTime + delay;
    const duration = Math.min(sample.duration, VOICE_MAX_LENGTH);
    const end = start + duration;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + .012);
    gain.gain.setValueAtTime(level, end - .028);
    gain.gain.linearRampToValueAtTime(0, end);
    gain.connect(output);
    const source = ctx.createBufferSource();
    source.buffer = sample;
    source.connect(gain);
    const voice: Voice = { source, gain, bus: 'voice', end };
    this.voices.add(voice);
    source.onended = () => this.retire(voice);
    source.start(start);
    source.stop(end);
    this.nextSpeechAt = start + VOICE_GAP;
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
