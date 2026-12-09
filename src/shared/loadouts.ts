import { getChar } from './characters.js';
import type { CharId, SkillDef, UltDef } from './types.js';
import { getSkillMechanic } from './skill-mechanics.js';

export type SkillVariant = 'base' | 'alt';
export type SkillSlot = 0 | 1 | 2;
export type SkillLoadout = readonly [SkillVariant, SkillVariant, SkillVariant];

export const SKILL_SLOTS = [0, 1, 2] as const;
export const DEFAULT_SKILL_LOADOUT: SkillLoadout = Object.freeze(['base', 'base', 'base']);
type Alternate = Partial<Omit<SkillDef, 'id' | 'kind' | 'icon'>> &
  Pick<SkillDef, 'name' | 'desc' | 'staminaCost' | 'tags'>;

const alternates: Record<CharId, readonly [Alternate, Alternate, Alternate]> = {
  duo: [
    {
      name: '护主短撞', desc: '少蓄力、快收招，适合贴近时省体力反击。撞得较短、较轻；阿黄领队仍可破防。',
      staminaCost: 12, cd: 4.3, dmg: 10, windup: 0.09, recovery: 0.23,
      lunge: 6.4, range: 1.9, kb: 6.6, tags: ['短撞', '扛一次普攻'],
    },
    {
      name: '白团回旋钉刺', desc: '更窄、更慢的单发飞扑，射程也更短。瞄准后可打出更长硬直，适合接后招。',
      staminaCost: 20, cd: 7.2, dmg: 16, range: 8.4, radius: 0.39,
      projSpeed: 17, kb: 5.5, hitstun: 0.62, windup: 0.20, tags: ['折返', '双路线'],
    },
    {
      name: '接力跃击', desc: '起跳前停一拍，扑的距离更短。近身命中可把对手挑得更高，但空招后不易脱身。',
      staminaCost: 26, cd: 6.4, dmg: 16, range: 2.03, radius: 1.4,
      windup: 0.17, recovery: 0.34, lunge: 6.2, launch: 9.1, tags: ['留锚点', '返跳'],
    },
  ],
  office: [
    {
      name: '快转清场', desc: '少打一段、转完更快，适合小范围抢先出招；没有霸体，仍能在自己的咖啡池里破防。',
      staminaCost: 15, cd: 5, dmg: 7, range: 2.26, radius: 2.26,
      windup: 0.08, active: 0.49, recovery: 0.17, hits: 2, armor: false, tags: ['快收招', '聚拢'],
    },
    {
      name: '浓缩聚拢圈', desc: '落点更小、维持更短，但池内减速更强。适合预判对方走位后用转椅追打。',
      staminaCost: 21, cd: 8.4, dmg: 11, range: 6.6, radius: 1.37,
      windup: 0.22, recovery: 0.35, slow: 0.62, slowDur: 2.55, tags: ['延时警示', '单次拉拽'],
    },
    {
      name: '弹窗脉冲炮', desc: '更快、更远的抛射。爆炸圈缩小、伤害下降，保留可躲避的落点预警。',
      staminaCost: 24, cd: 6.8, dmg: 15, radius: 1.24, range: 11,
      windup: 0.11, recovery: 0.23, projSpeed: 16, kb: 6.5, tags: ['预警', '二次脉冲'],
    },
  ],
  girl: [
    {
      name: '急停回身铲', desc: '沿摇杆快速挪一步，比疾风滑铲更省体力、收招更快；距离和伤害都较低。',
      staminaCost: 10, cd: 3.5, dmg: 8, range: 1.83, radius: 1.31,
      windup: 0.07, active: 0.13, recovery: 0.16, lunge: 8.2, kb: 4.5, tags: ['短位移', '命中回撤'],
    },
    {
      name: '包带横扫', desc: '更快甩包，适合接普攻或抢回合；没有破防，范围更窄、击退也更轻。',
      staminaCost: 17, cd: 5.4, dmg: 13, range: 2.21, radius: 1.73,
      windup: 0.12, recovery: 0.23, lunge: 3.3, kb: 7.3, breaker: false, tags: ['快出手', '截停冲刺'],
    },
    {
      name: '重升龙旋风踢', desc: '蓄力后踢得更高、伤害更重；冲刺距离短、空招收得慢。命中仍可接一次空中普攻。',
      staminaCost: 26, cd: 6.4, dmg: 17, range: 1.96, radius: 1.56,
      windup: 0.17, recovery: 0.35, lunge: 4.2, launch: 10.9, tags: ['腾空', '闪避急落'],
    },
  ],
};

export function normalizeSkillLoadout(raw: unknown, charId: CharId): SkillLoadout {
  if (!Object.hasOwn(alternates, charId) || !Array.isArray(raw) || raw.length !== 3) return DEFAULT_SKILL_LOADOUT;
  return [raw[0] === 'alt' ? 'alt' : 'base', raw[1] === 'alt' ? 'alt' : 'base', raw[2] === 'alt' ? 'alt' : 'base'];
}

export function skillOptions(charId: CharId, slot: SkillSlot): readonly [SkillDef, SkillDef] {
  const ch = getChar(Object.hasOwn(alternates, charId) ? charId : 'duo');
  const base = ch.skills[slot];
  const alt = alternates[ch.id][slot];
  const mechanic = getSkillMechanic(base.id, 'alt');
  return [base, { ...base, ...alt, tags: [...alt.tags], mechanic: mechanic?.id, desc: mechanic?.description ?? alt.desc }];
}

export function resolveLoadout(charId: CharId, loadout?: SkillLoadout): { skills: [SkillDef, SkillDef, SkillDef]; ult: UltDef } {
  const picks = normalizeSkillLoadout(loadout, charId);
  const ch = getChar(Object.hasOwn(alternates, charId) ? charId : 'duo');
  const skill = (slot: SkillSlot) => picks[slot] === 'alt' ? skillOptions(ch.id, slot)[1] : ch.skills[slot];
  return { skills: [skill(0), skill(1), skill(2)], ult: ch.ult };
}

export function sparingSkillLoadout(charId: CharId): SkillLoadout {
  const pick = (slot: SkillSlot): SkillVariant => {
    const [base, alt] = skillOptions(charId, slot);
    return alt.staminaCost < base.staminaCost ? 'alt' : 'base';
  };
  return [pick(0), pick(1), pick(2)];
}
