import { TICK_RATE } from './constants.js';

export const STATUS_EFFECTS = {
  frozen: { name: '冰冻', description: '暂时不能移动或出招。受到技能或蓄力重击伤害、使用净化，或时间结束后解冻。', harmful: true },
  silenced: { name: '沉默', description: '暂时不能用角色技能和大招，仍然可以普攻、闪避或用战术技能。', harmful: true },
  disarmed: { name: '缴械', description: '暂时不能普攻或蓄力重击，其他操作不受影响。', harmful: true },
  slowed: { name: '减速', description: '降低走位速度，净化可以解除。', harmful: true },
  poisoned: { name: '中毒', description: '固定次数的小额掉血，不叠加，不造成击倒。', harmful: true },
  tracked: { name: '追踪', description: '标记者在近处看得见你时才能用普攻追一步，掩体或净化可断追。', harmful: true },
  recovering: { name: '恢复', description: '短时间内分两次少量回血。', harmful: false },
  lifesteal: { name: '吸血', description: '已按这次实际打掉的生命获得少量治疗。', harmful: false },
  relayShield: { name: '接力盾', description: '短时间吸收直接攻击的伤害，不免疫控制和地形。', harmful: false },
  lightStep: { name: '轻装疾行', description: '短时间提高移动速度，冲刺仍然消耗体力。', harmful: false },
  controlWard: { name: '控制保护', description: '短时间不再接受冰冻、沉默或缴械，不免疫伤害。', harmful: false },
} as const;

export type StatusEffectId = keyof typeof STATUS_EFFECTS;
export type TimedStatusId = Exclude<StatusEffectId, 'slowed' | 'controlWard'>;
export interface PlayerStatusSnapshot {
  id: StatusEffectId;
  remainingSec: number;
  sourceId?: string;
  /** Fraction for speed, HP per tick for poison/recovery, or amount for lifesteal/shield. */
  strength?: number;
}

interface EffectDefinition { durationSec: number; periodSec?: number; amount?: number; control?: boolean }
export const TIMED_STATUSES: Readonly<Record<TimedStatusId, EffectDefinition>> = {
  frozen: { durationSec: .43, control: true },
  silenced: { durationSec: .84, control: true },
  disarmed: { durationSec: .68, control: true },
  poisoned: { durationSec: 2.4, periodSec: .6, amount: 2 },
  tracked: { durationSec: 2.1 },
  recovering: { durationSec: 1.2, periodSec: .6, amount: 2 },
  lifesteal: { durationSec: .62 },
  relayShield: { durationSec: 2.3 },
  lightStep: { durationSec: 2.2 },
};

interface ActiveStatus { until: number; sourceId?: string; strength?: number; nextTick?: number }
export interface StatusState {
  entries: Partial<Record<TimedStatusId, ActiveStatus>>;
  controlWardUntil: number;
}

const ORDER = Object.keys(TIMED_STATUSES) as TimedStatusId[];
const ticks = (seconds: number) => Math.max(1, Math.round(seconds * TICK_RATE));
const CONTROL_WARD_SEC = 1.75;

export function createStatusState(): StatusState {
  return { entries: {}, controlWardUntil: 0 };
}

/** All expiry and periodic effects use the active world clock, not transport time. */
export function activeStatus(state: StatusState, id: TimedStatusId, now: number): Readonly<ActiveStatus> | undefined {
  const e = state.entries[id];
  return e && e.until > now ? e : undefined;
}

export function applyStatusEffect(state: StatusState, id: TimedStatusId, now: number, sourceId?: string, strength?: number): boolean {
  const def = TIMED_STATUSES[id];
  if (def.control && now < state.controlWardUntil) return false;
  // A second field or caster cannot refresh/stack an existing periodic effect.
  if (activeStatus(state, id, now) && (def.periodSec !== undefined || def.control)) return false;
  const until = now + ticks(def.durationSec);
  state.entries[id] = { until, sourceId, strength: strength ?? def.amount,
    nextTick: def.periodSec === undefined ? undefined : now + ticks(def.periodSec) };
  if (def.control) state.controlWardUntil = now + ticks(CONTROL_WARD_SEC);
  return true;
}

export function removeStatusEffect(state: StatusState, id: TimedStatusId): void {
  delete state.entries[id];
}

/** Absorb only direct strikes; terrain, poison and other drains never call this. */
export function absorbRelayShield(state: StatusState, now: number, amount: number): number {
  const ward = state.entries.relayShield;
  if (!ward || ward.until <= now || !ward.strength || amount <= 0) return amount;
  const absorbed = Math.min(amount, ward.strength);
  ward.strength -= absorbed;
  if (ward.strength <= 0) delete state.entries.relayShield;
  return amount - absorbed;
}

export function cleanseStatusEffects(state: StatusState, now: number, immunitySec: number): void {
  for (const id of ORDER) if (STATUS_EFFECTS[id].harmful) delete state.entries[id];
  state.controlWardUntil = Math.max(state.controlWardUntil, now + ticks(immunitySec));
}

export function tickStatusEffects(state: StatusState, now: number, pulse: (id: 'poisoned' | 'recovering', amount: number, source?: string) => void): void {
  for (const id of ORDER) {
    const e = state.entries[id];
    if (!e) continue;
    if ((id === 'poisoned' || id === 'recovering') && e.nextTick !== undefined && e.nextTick <= now && e.nextTick <= e.until) {
      const d = TIMED_STATUSES[id];
      pulse(id, d.amount!, e.sourceId);
      e.nextTick += ticks(d.periodSec!);
    }
    if (e.until <= now) delete state.entries[id];
  }
}

export function statusSnapshots(state: StatusState, now: number, slowTicks = 0, slow = 0): PlayerStatusSnapshot[] | undefined {
  let out: PlayerStatusSnapshot[] | undefined;
  for (const id of ORDER) {
    const e = activeStatus(state, id, now);
    if (e) (out ??= []).push({ id, remainingSec: (e.until - now) / TICK_RATE, sourceId: e.sourceId, strength: e.strength });
  }
  if (slowTicks > 0 && slow > 0) (out ??= []).push({ id: 'slowed', remainingSec: slowTicks / TICK_RATE, strength: slow });
  if (state.controlWardUntil > now) (out ??= []).push({ id: 'controlWard', remainingSec: (state.controlWardUntil - now) / TICK_RATE });
  return out;
}
