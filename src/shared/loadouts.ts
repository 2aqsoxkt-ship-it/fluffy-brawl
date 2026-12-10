import { getChar } from './characters.js';
import type { CharId, SkillDef, SupportSkillId, UltDef } from './types.js';
import { getSkillMechanic } from './skill-mechanics.js';

export type SkillVariant = 'base' | 'alt' | 'support';
export type SkillSlot = 0 | 1 | 2;
export type SkillLoadout = readonly [SkillVariant, SkillVariant, SkillVariant];

export const SKILL_SLOTS = [0, 1, 2] as const;
export const DEFAULT_SKILL_LOADOUT: SkillLoadout = Object.freeze(['base', 'base', 'base']);
type Alternate = Partial<Omit<SkillDef, 'id' | 'kind' | 'icon'>> &
  Pick<SkillDef, 'name' | 'desc' | 'manaCost' | 'tags'>;

const alternates: Record<CharId, readonly [Alternate, Alternate, Alternate]> = {
  duo: [
    {
      name: '护主短撞', desc: '少蓄力、快收招，撞得较短较轻。起手时减少一次前 3 段普攻的伤害并分次回血；不能破防。',
      manaCost: 12, cd: 4.3, dmg: 10, windup: 0.09, recovery: 0.23,
      lunge: 6.4, range: 1.9, kb: 6.6, tags: ['短撞', '扛一次普攻'],
    },
    {
      name: '白团回旋钉刺', desc: '更窄、更慢的单发飞扑，射程也更短。瞄准后可打出更长硬直，适合接后招。',
      manaCost: 20, cd: 7.2, dmg: 16, range: 8.4, radius: 0.39,
      projSpeed: 17, kb: 5.5, hitstun: 0.62, windup: 0.20, tags: ['折返', '双路线'],
    },
    {
      name: '接力跃击', desc: '起跳前停一拍，扑的距离更短。近身命中可把对手挑得更高，但空招后不易脱身。',
      manaCost: 26, cd: 6.4, dmg: 16, range: 2.03, radius: 1.4,
      windup: 0.17, recovery: 0.34, lunge: 6.2, launch: 9.1, tags: ['留锚点', '返跳'],
    },
  ],
  office: [
    {
      name: '快转清场', desc: '少打一段、转完更快。首次命中把人拉近并短暂缴械；没有霸体，也不能破防。',
      manaCost: 15, cd: 5, dmg: 7, range: 2.26, radius: 2.26,
      windup: 0.08, active: 0.49, recovery: 0.17, hits: 2, armor: false, tags: ['快收招', '聚拢'],
    },
    {
      name: '浓缩聚拢圈', desc: '落点更小，预警后只爆发一次并拉向中心，不留下持续减速。',
      manaCost: 21, cd: 8.4, dmg: 11, range: 6.6, radius: 1.37,
      windup: 0.22, recovery: 0.35, slow: 0.62, slowDur: 2.55, tags: ['延时警示', '单次拉拽'],
    },
    {
      name: '弹窗脉冲炮', desc: '更快、更远的抛射。爆炸圈缩小、伤害下降，保留可躲避的落点预警。',
      manaCost: 24, cd: 6.8, dmg: 15, radius: 1.24, range: 11,
      windup: 0.11, recovery: 0.23, projSpeed: 16, kb: 6.5, tags: ['预警', '二次脉冲'],
    },
  ],
  girl: [
    {
      name: '急停回身铲', desc: '沿摇杆快速挪一步，比疾风滑铲更省体力、收招更快；距离和伤害都较低。',
      manaCost: 10, cd: 3.5, dmg: 8, range: 1.83, radius: 1.31,
      windup: 0.07, active: 0.13, recovery: 0.16, lunge: 8.2, kb: 4.5, tags: ['短位移', '命中回撤'],
    },
    {
      name: '包带横扫', desc: '更快甩包，适合接普攻或抢回合；没有破防，范围更窄、击退也更轻。',
      manaCost: 17, cd: 5.4, dmg: 13, range: 2.21, radius: 1.73,
      windup: 0.12, recovery: 0.23, lunge: 3.3, kb: 7.3, breaker: false, tags: ['快出手', '截停冲刺'],
    },
    {
      name: '重升龙旋风踢', desc: '蓄力后踢得更高，自己也会腾空。命中后能消耗一次闪避快速落地，空招没有急落。',
      manaCost: 26, cd: 6.4, dmg: 17, range: 1.96, radius: 1.56,
      windup: 0.17, recovery: 0.35, lunge: 4.2, launch: 10.9, tags: ['腾空', '闪避急落'],
    },
  ],
};

const support = (s: Pick<SkillDef, 'id' | 'name' | 'icon' | 'cd' | 'manaCost' | 'desc' | 'tags' | 'windup' | 'recovery'>,
  effect: SupportSkillId): SkillDef => ({
  kind: 'support', support: effect,
  active: .04, dmg: 0, range: 0, radius: 0, kb: 0, hitstun: 0, launch: 0, lunge: 0,
  aim: false, hits: 0, interval: 0, projSpeed: 0, slow: 0, slowDur: 0,
  ...s,
});

const supports: Readonly<Record<CharId, { slot: SkillSlot; skill: SkillDef }>> = {
  duo: { slot: 0, skill: support({
    id: 'support_relay_shield', name: '接力护阵', icon: '🛡️', manaCost: 21, cd: 8.5, windup: .09, recovery: .18,
    tags: ['自身', '护盾', '无伤害'],
    desc: '展开 18 点自身护盾，持续 2.3 秒。只吸收直接攻击伤害；升级后，完全挡住非大招技能的伤害时保住当前动作，破防和附带效果仍然生效。',
  }, 'relay-shield') },
  office: { slot: 1, skill: support({
    id: 'support_desk_cleanse', name: '清空工单', icon: '✨', manaCost: 24, cd: 12, windup: .07, recovery: .13,
    tags: ['自身', '净化', '无伤害'],
    desc: '立刻解除常规硬直、冰冻、沉默、缴械及其他有害状态，获得 0.7 秒短保护；不能解除大招控制。升级后真正解控才恢复 1 格闪避。',
  }, 'desk-cleanse') },
  girl: { slot: 0, skill: support({
    id: 'support_light_step', name: '轻装疾行', icon: '👟', manaCost: 18, cd: 9.5, windup: .08, recovery: .10,
    tags: ['自身', '加速', '无伤害'],
    desc: '移动速度提升 28%，持续 2.2 秒。冲刺仍消耗体力；升级时可一并解除已有的封跑限制。',
  }, 'light-step') },
};

export function normalizeSkillLoadout(raw: unknown, charId: CharId): SkillLoadout {
  if (!Object.hasOwn(alternates, charId) || !Array.isArray(raw) || raw.length !== 3) return DEFAULT_SKILL_LOADOUT;
  const pick = (slot: SkillSlot): SkillVariant => raw[slot] === 'alt' ? 'alt'
    : raw[slot] === 'support' && supports[charId].slot === slot ? 'support' : 'base';
  return [pick(0), pick(1), pick(2)];
}

export function skillOptions(charId: CharId, slot: SkillSlot): readonly [SkillDef, SkillDef] | readonly [SkillDef, SkillDef, SkillDef] {
  const ch = getChar(Object.hasOwn(alternates, charId) ? charId : 'duo');
  const base = ch.skills[slot];
  const alt = alternates[ch.id][slot];
  const mechanic = getSkillMechanic(base.id, 'alt');
  const equipped = { ...base, ...alt, tags: [...alt.tags], mechanic: mechanic?.id, desc: mechanic?.description ?? alt.desc };
  const support = supports[ch.id];
  return support.slot === slot ? [base, equipped, support.skill] : [base, equipped];
}

export function skillPicks(charId: CharId, slot: SkillSlot): readonly { variant: SkillVariant; skill: SkillDef }[] {
  const [base, alt, support] = skillOptions(charId, slot);
  const choices: { variant: SkillVariant; skill: SkillDef }[] = [{ variant: 'base', skill: base }, { variant: 'alt', skill: alt }];
  if (support) choices.push({ variant: 'support', skill: support });
  return choices;
}

export function resolveLoadout(charId: CharId, loadout?: SkillLoadout): { skills: [SkillDef, SkillDef, SkillDef]; ult: UltDef } {
  const picks = normalizeSkillLoadout(loadout, charId);
  const ch = getChar(Object.hasOwn(alternates, charId) ? charId : 'duo');
  const skill = (slot: SkillSlot) => picks[slot] === 'base' ? ch.skills[slot]
    : picks[slot] === 'support' ? supports[ch.id].skill : skillOptions(ch.id, slot)[1];
  return { skills: [skill(0), skill(1), skill(2)], ult: ch.ult };
}

export function sparingSkillLoadout(charId: CharId): SkillLoadout {
  const pick = (slot: SkillSlot): SkillVariant => {
    const [base, alt] = skillOptions(charId, slot);
    return alt.manaCost < base.manaCost ? 'alt' : 'base';
  };
  return [pick(0), pick(1), pick(2)];
}
