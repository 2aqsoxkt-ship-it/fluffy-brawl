export type RenderMode = 'auto' | 'smooth';
export type HealthBars = 'all' | 'self' | 'hidden';

export interface GamePreferences {
  sound: boolean;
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
  return { sound: true, haptics: true, cameraEffects: !reducedMotion, renderMode: 'auto', healthBars: 'all' };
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
    if (typeof data.haptics === 'boolean') value.haptics = data.haptics;
    if (typeof data.cameraEffects === 'boolean') value.cameraEffects = data.cameraEffects;
    if (data.renderMode === 'auto' || data.renderMode === 'smooth') value.renderMode = data.renderMode;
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
  const cap = mode === 'smooth' ? (mobile ? 1 : 1.15) : (mobile ? 1.25 : 1.75);
  return { pixelRatio: Math.min(dpr, cap), shadows: mode === 'auto' && !mobile };
}
