export type RenderMode = 'auto' | 'sharp' | 'smooth';
export type HealthBars = 'all' | 'self' | 'hidden';

export interface GamePreferences {
  sound: boolean;
  voice: boolean;
  haptics: boolean;
  cameraEffects: boolean;
  renderMode: RenderMode;
  healthBars: HealthBars;
}

type SettingsStorage = Pick<Storage, 'getItem' | 'setItem'>;

export const PREFERENCES_KEY = 'fb_settings_v1';

function storage(): SettingsStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function prefersLessMotion(): boolean {
  return globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function defaultGamePreferences(reducedMotion = prefersLessMotion()): GamePreferences {
  return { sound: true, voice: true, haptics: true, cameraEffects: !reducedMotion, renderMode: 'auto', healthBars: 'all' };
}

export function readGamePreferences(store = storage(), reducedMotion = prefersLessMotion()): GamePreferences {
  const value = defaultGamePreferences(reducedMotion);
  if (!store) return value;
  try {
    value.sound = store.getItem('fb_sound') !== '0';
    value.haptics = store.getItem('fb_haptics') !== '0';
    const raw = store.getItem(PREFERENCES_KEY);
    if (!raw) return value;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return value;
    const data = saved as Record<string, unknown>;
    if (typeof data.sound === 'boolean') value.sound = data.sound;
    if (typeof data.voice === 'boolean') value.voice = data.voice;
    if (typeof data.haptics === 'boolean') value.haptics = data.haptics;
    if (typeof data.cameraEffects === 'boolean') value.cameraEffects = data.cameraEffects;
    if (data.renderMode === 'auto' || data.renderMode === 'sharp' || data.renderMode === 'smooth') value.renderMode = data.renderMode;
    if (data.healthBars === 'all' || data.healthBars === 'self' || data.healthBars === 'hidden') value.healthBars = data.healthBars;
  } catch {
    // 无法读取时保留默认值或已读到的旧偏好，不影响游戏运行。
  }
  return value;
}

export function saveGamePreferences(value: GamePreferences, store = storage()): boolean {
  if (!store) return false;
  try {
    store.setItem(PREFERENCES_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function renderPreferences(mode: RenderMode, mobile: boolean, devicePixelRatio: number) {
  const dpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const cap = mode === 'smooth' ? (mobile ? 1 : 1.15) : mode === 'sharp' ? (mobile ? 1.52 : 1.90) : (mobile ? 1.25 : 1.75);
  return { pixelRatio: Math.min(dpr, cap), shadows: mode !== 'smooth' && !mobile };
}

type GpuContext = Pick<WebGLRenderingContext, 'getExtension' | 'getParameter' | 'RENDERER'>;

export function isSoftwareWebGL(gl: GpuContext): boolean {
  try {
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const label = String(gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
    return /swiftshader|llvmpipe|softpipe|software raster|software adapter|microsoft basic render|\bwarp\b/i.test(label);
  } catch {
    return false;
  }
}

interface RenderBudgetOptions {
  mode: RenderMode;
  mobile: boolean;
  software: boolean;
  lowPower: boolean;
  dpr: number;
  width: number;
  height: number;
}

const SCALE_STEPS = [1, 1, 0.88, 0.77, 0.68] as const;
const EFFECT_STEPS = [1, .58, .36, .32, .28] as const;

/** Drop decorative particles and shadows first. Input and gameplay markers stay unchanged. */
export class RenderBudget {
  private options: RenderBudgetOptions | null = null;
  private tier = 0;
  private samples: number[] = [];
  private sampledMs = 0;
  private stableWindows = 0;

  configure(options: RenderBudgetOptions) {
    const old = this.options;
    this.options = options;
    if (!old || old.mode !== options.mode || old.mobile !== options.mobile || old.software !== options.software
        || old.lowPower !== options.lowPower) {
      this.tier = options.lowPower && !options.software ? 1 : 0;
      this.resetSamples();
    } else if (options.width !== old.width || options.height !== old.height || options.dpr !== old.dpr) {
      this.resetSamples();
    }
  }

  get quality() {
    const o = this.options;
    if (!o) return { pixelRatio: 1, shadows: false, effects: 1 };
    const pref = renderPreferences(o.mode, o.mobile, o.dpr);
    const area = Math.max(1, o.width * o.height);
    const sharp = o.mode === 'sharp';
    const budget = o.software ? (sharp ? 420_000 : 260_000) : o.lowPower ? (sharp ? 950_000 : 630_000)
      : o.mobile ? (sharp ? 950_000 : 770_000) : (sharp ? 2_680_000 : 1_950_000);
    const preferred = Math.min(pref.pixelRatio, Math.sqrt(budget / area), o.software ? (sharp ? 1 : .66) : o.lowPower && !sharp ? 1.20 : Infinity);
    const floor = o.software ? .52 : .65;
    const pixelRatio = sharp ? preferred : Math.min(preferred, Math.max(floor, preferred * SCALE_STEPS[this.tier]));
    const effectTier = Math.max(this.tier, o.software || o.lowPower || o.mode === 'smooth' ? 1 : 0);
    return { pixelRatio: Number(pixelRatio.toFixed(3)), shadows: pref.shadows && !o.software && !o.lowPower && this.tier === 0,
      effects: EFFECT_STEPS[effectTier] };
  }

  resetSamples() {
    this.samples = [];
    this.sampledMs = 0;
    this.stableWindows = 0;
  }

  /** True only on a budget change, never on an isolated loading or GC spike. */
  observe(frameMs: number): boolean {
    if (!Number.isFinite(frameMs) || frameMs < 4 || frameMs > 250) return false;
    this.samples.push(frameMs);
    this.sampledMs += frameMs;
    if (this.samples.length < 9 || this.sampledMs < 720) return false;
    this.samples.sort((a, b) => a - b);
    const p75 = this.samples[Math.floor(this.samples.length * 0.75)];
    this.samples.length = 0;
    this.sampledMs = 0;
    if (p75 > (this.options?.mode === 'sharp' ? 35.5 : 24)) {
      this.stableWindows = 0;
      if (this.tier === SCALE_STEPS.length - 1) return false;
      const before = this.quality;
      this.tier += 1;
      const after = this.quality;
      return before.pixelRatio !== after.pixelRatio || before.shadows !== after.shadows || before.effects !== after.effects;
    }
    if (p75 > 20) {
      this.stableWindows = 0;
      return false;
    }
    if (++this.stableWindows < 5 || this.tier === 0) return false;
    this.stableWindows = 0;
    this.tier -= 1;
    return true;
  }
}
