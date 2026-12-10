import type { PlayerSnapshot } from '../shared/types.js';
import { MANA_MAX, ULT_COST } from '../shared/constants.js';

export type CastBlock = 'mana' | 'cooldown' | 'energy' | 'control' | 'silenced' | 'busy' | 'outside-fight';

export const CAST_BLOCK_TEXT: Record<CastBlock, string> = {
  mana: '蓝量不足', cooldown: '冷却中', energy: '能量未满', control: '受控中',
  silenced: '沉默中', busy: '当前招式未结束', 'outside-fight': '当前不可用',
};

export const hasActiveStatus = (p: PlayerSnapshot, id: string): boolean =>
  p.statuses?.some(s => s.id === id && s.remainingSec > 0) ?? false;

/** UI preview of authority. Free return and the explicit link window remain usable. */
export function castBlock(
  p: PlayerSnapshot, inFight: boolean, cutin: boolean, slot: number, cost: number, remaining: number,
): CastBlock | null {
  if (!inFight || cutin || !p.alive || p.falling || p.action === 'ko') return 'outside-fight';
  if (slot === p.emergencySkillSlot) return null;
  if (p.hitstun > 0 || p.action === 'hit' || p.action === 'stun' || hasActiveStatus(p, 'frozen')) return 'control';
  if (hasActiveStatus(p, 'silenced')) return 'silenced';
  if (slot === 2 && p.mechanicReady?.id === 'landing-perch' && p.mechanicReady.remainingSec > 0) return null;
  if ((p.mana ?? p.maxMana ?? MANA_MAX) + 1e-8 < cost) return 'mana';
  if (remaining > .001) return 'cooldown';
  if (slot === 3 && p.energy < ULT_COST) return 'energy';
  const canStart = p.action === 'idle' || p.action === 'run' || p.action === 'dash' || p.action === 'guard'
    || (p.action === 'attack' && p.link > 0);
  return canStart ? null : 'busy';
}
