export const UTILITY_IDS = ['blink', 'cleanse', 'heal'] as const;
export type UtilityId = typeof UTILITY_IDS[number];

export interface UtilityDef {
  readonly id: UtilityId;
  readonly name: string;
  readonly description: string;
  readonly cooldownSec: number;
}

export const DEFAULT_UTILITY: UtilityId = 'blink';
export const BLINK_RANGE = 2.65;
export const CLEANSE_SLOW_IMMUNITY_SEC = 0.8;
export const CLEANSE_CONTROL_IMMUNITY_SEC = 0.65;
export const UTILITY_HEAL_FRACTION = 0.20;

export const UTILITIES: Readonly<Record<UtilityId, UtilityDef>> = {
  blink: { id: 'blink', name: '闪步', description: '沿当前方向短移，遇墙、边缘或对手停下。不提供无敌。', cooldownSec: 24 },
  cleanse: { id: 'cleanse', name: '净化', description: '解除普通硬直、冰冻、沉默、缴械、减速、中毒和标记，短暂免受额外控制。不能解除大招控制。', cooldownSec: 28 },
  heal: { id: 'heal', name: '急救', description: '恢复约 20% 最大生命值。满血时不会消耗。', cooldownSec: 30 },
};

export function isUtilityId(value: unknown): value is UtilityId {
  return typeof value === 'string' && UTILITY_IDS.some(id => id === value);
}

export function normalizeUtilityId(raw?: unknown): UtilityId {
  return isUtilityId(raw) ? raw : DEFAULT_UTILITY;
}

export function getUtility(id?: unknown): UtilityDef {
  return UTILITIES[normalizeUtilityId(id)];
}
