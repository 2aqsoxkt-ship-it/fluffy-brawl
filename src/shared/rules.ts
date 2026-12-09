/** Player-selected setup options. A live round owns a validated copy. */
export interface MatchRules {
  healthMultiplier: number;
  lives: number;
  durationSec: number;
}

export const HEALTH_MULTIPLIERS = [0.75, 1, 1.5, 2] as const;
export const MATCH_LIVES = [1, 2, 3, 5] as const;
export const MATCH_DURATIONS = [30, 60, 90, 120] as const;

export const DEFAULT_MATCH_RULES: Readonly<MatchRules> = Object.freeze({
  healthMultiplier: 1,
  lives: 2,
  durationSec: 90,
});

function allowed(value: unknown, choices: readonly number[]): value is number {
  return typeof value === 'number' && choices.includes(value);
}

function asRecord(value: unknown): Partial<Record<keyof MatchRules, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Partial<Record<keyof MatchRules, unknown>>
    : {};
}

/** Strict command validation. Invalid remote requests must not change a room. */
export function parseMatchRules(value: unknown): MatchRules | null {
  const { healthMultiplier, lives, durationSec } = asRecord(value);
  return allowed(healthMultiplier, HEALTH_MULTIPLIERS) && allowed(lives, MATCH_LIVES) && allowed(durationSec, MATCH_DURATIONS)
    ? { healthMultiplier, lives, durationSec }
    : null;
}

/** Tolerant read for old rooms, damaged storage and optional local setup. */
export function normalizeMatchRules(value: unknown): MatchRules {
  const { healthMultiplier, lives, durationSec } = asRecord(value);
  return {
    healthMultiplier: allowed(healthMultiplier, HEALTH_MULTIPLIERS) ? healthMultiplier : DEFAULT_MATCH_RULES.healthMultiplier,
    lives: allowed(lives, MATCH_LIVES) ? lives : DEFAULT_MATCH_RULES.lives,
    durationSec: allowed(durationSec, MATCH_DURATIONS) ? durationSec : DEFAULT_MATCH_RULES.durationSec,
  };
}
