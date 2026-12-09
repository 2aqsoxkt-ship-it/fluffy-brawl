/** Player-facing descriptions and stable identifiers for confirmed combat cues. */
const defs = {
  'relay-shoulder': ['换手铁山靠', '白团冲得远，阿黄硬冲破防，命中自动换领队。', '看清领队后侧撤；阿黄起冲时别硬挡。'],
  bodyguard: ['护主短撞', '起手扛住一次普通来袭，不会被那一下打断，随后分两次各恢复 2 点生命。', '骗出短撞再出手，或用重招直接打断。'],
  'fetch-tag': ['追踪标记', '抛猫命中会标记 2.1 秒；对手在视野内、4 米以内且没有掩体时，下一次普攻可多追一步。', '横移躲投掷；被标记后拉远、进草、绕掩体或净化。'],
  'returning-pet': ['回旋钉刺', '飞扑碰人或到尽头后折返，两段可各打到不同敌人；只有返程命中会沉默约 0.8 秒。', '错开往返路线；沉默时还能普攻和闪避，也能净化。'],
  'relay-pounce': ['飞扑接力', '挑空命中后向前贴近，并按实际打掉的生命吸血 24%，最多回 6 点。', '侧闪避开正面；扑空时反打。'],
  'landing-perch': ['起点返跳', '扑出时留锚点，提示亮起后再点技能三可安全返回。', '记住锚点，等返跳窗口结束或守住原地。'],
  'pool-grinder': ['转椅破盾', '霸体旋转；只对自己咖啡池内的敌人直接破盾。', '离开池子再格挡，或绕开旋转。'],
  'boundary-sweep': ['快转聚拢', '短促旋转把近处对手拉向椅子，首次命中缴械约 0.7 秒；不破盾。', '留在圈外或格挡；被缴械仍可用技能和闪避。'],
  'coffee-field': ['持续咖啡池', '池中减速 42%；被打中后每 0.6 秒掉 2 点血，最多 4 次且不能毒倒。还能为自己的大风车创造破盾条件。', '离开池子或格挡第一次伤害，用净化解除减速和中毒。'],
  'coffee-vacuum': ['延时聚拢圈', '小圈先预警，随后仅爆发一次并向中心拉拽，不持续减速。', '预警亮起就离圈；也可格挡这一次爆发。'],
  'lob-warning': ['预警大爆点', '慢速抛射落地，预警后打一次宽范围重击。', '看落点先离圈，或站到掩体后。'],
  'lob-aftershock': ['二次脉冲', '小爆点先炸一次，随后原地预警再炸；二次脉冲命中会冰冻约 0.4 秒。', '等第二圈消失再靠近；净化、到时或再次受击可以解冻。'],
  'slide-slip': ['低身避射', '沿摇杆滑铲，滑出最初几帧只避开飞行攻击。', '近战和地面圈照样命中，也可等滑铲避射结束。'],
  switchback: ['命中返步', '短铲打中后往反方向真实退一步，打空不退。', '格挡或先拉开一寸，让她留在正面。'],
  'break-hook': ['正面破防', '重甩会直接破盾并强力击飞正面的目标。', '错身闪到侧面或在前摇时打断。'],
  'trip-band': ['截停冲刺', '横扫打中正在冲刺的人会短暂封跑，但不破格挡。', '到近处先松开冲刺，预判横扫再挡。'],
  'air-bridge': ['空中追击', '踢中挑空后，可用下一次普攻跨步追到空中。', '闪避起脚，不给她开启追击。'],
  'air-brake': ['腾空急落', '出脚时自己也腾空；命中后用一次普通闪避可急落。', '等急落消耗闪避，再抢落地回合。'],
  'crowd-vortex': ['卷入再抛出', '前几段把近处对手卷向中心，最后把人掀飞。', '第一段前撤到圈外，不要向中心走。'],
  'rocket-lane': ['前向火箭道', '只打前方，摇杆可小幅转向，遇实墙立刻收招。', '离开冲锋方向，或往掩体后切。'],
  'chaser-bounds': ['锁定原目标', '只追最初锁定的一个目标，遇掩体或拉开距离就断追。', '先横移，再绕墙或离开追击距离。'],
} as const;

export type SkillMechanicId = keyof typeof defs;
export type SkillMechanicCue = 'armed' | 'trigger' | 'field';
export interface SkillMechanicDef {
  readonly id: SkillMechanicId;
  readonly label: string;
  readonly description: string;
  readonly counterplay: string;
}

export const SKILL_MECHANICS = Object.freeze(Object.fromEntries(Object.entries(defs).map(([id, d]) => [
  id, { id, label: d[0], description: d[1], counterplay: d[2] },
]))) as Readonly<Record<SkillMechanicId, SkillMechanicDef>>;

const skills: Readonly<Record<string, readonly [SkillMechanicId, SkillMechanicId?]>> = {
  duo_s1: ['relay-shoulder', 'bodyguard'], duo_s2: ['fetch-tag', 'returning-pet'],
  duo_s3: ['relay-pounce', 'landing-perch'], duo_ult: ['crowd-vortex'],
  office_s1: ['pool-grinder', 'boundary-sweep'], office_s2: ['coffee-field', 'coffee-vacuum'],
  office_s3: ['lob-warning', 'lob-aftershock'], office_ult: ['rocket-lane'],
  girl_s1: ['slide-slip', 'switchback'], girl_s2: ['break-hook', 'trip-band'],
  girl_s3: ['air-bridge', 'air-brake'], girl_ult: ['chaser-bounds'],
};

export function getSkillMechanic(skill: string, variant: 'base' | 'alt' = 'base'): SkillMechanicDef | undefined {
  if (!Object.hasOwn(skills, skill)) return undefined;
  const ids = skills[skill];
  return SKILL_MECHANICS[(variant === 'alt' ? ids[1] : ids[0]) ?? ids[0]];
}
