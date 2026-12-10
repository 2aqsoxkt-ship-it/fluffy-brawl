import type { PracticeChallenge } from './practice-challenges.js';
import type { MatchRules } from './rules.js';
import type { StageId } from './stages.js';
import type { CharId, InputFrame, Snapshot } from './types.js';

export type TechniqueDrillId = 'walk-attack' | 'manual-aim' | 'counter';

export interface TechniqueDrill {
  readonly kind: 'technique';
  readonly id: TechniqueDrillId;
  readonly name: string;
  readonly short: string;
  readonly intro: string;
  readonly steps: readonly string[];
  readonly stageId: StageId;
  readonly botMode: 'stationary';
  readonly opponentCharId: CharId;
  readonly fixedChar?: CharId;
  readonly rules: Readonly<MatchRules>;
}

export type PracticeScenario = PracticeChallenge | TechniqueDrill;

export const isTechniqueDrill = (value: PracticeScenario | null): value is TechniqueDrill =>
  value !== null && 'kind' in value && value.kind === 'technique';

export interface TechniqueGrader {
  readonly stage: number;
  readonly hint: string;
  observeInput(frame: InputFrame): void;
  update(snap: Snapshot): void;
  resetInput?(): void;
}

const LEARNING_RULES = { healthMultiplier: 2, lives: 5, durationSec: 120 } as const;

export const TECHNIQUE_DRILLS: readonly TechniqueDrill[] = [
  {
    kind: 'technique', id: 'walk-attack', name: '走 A 入门', short: '靠近、出手、拉开',
    intro: '左手摇杆别松，右手点一下普攻；命中后马上拉开。',
    steps: ['走进普攻范围', '边走边普攻命中', '命中后拉开'],
    stageId: 'harbor', botMode: 'stationary', opponentCharId: 'office', rules: LEARNING_RULES,
  },
  {
    kind: 'technique', id: 'manual-aim', name: '拖瞄命中', short: '拖出落点，松手命中',
    intro: '本课用橘总。拖动三技能「需求弹窗炮」，把落点圈移到对手脚下，再松手。',
    steps: ['拖拽并松手', '等待技能命中'],
    stageId: 'harbor', botMode: 'stationary', opponentCharId: 'girl', fixedChar: 'office', rules: LEARNING_RULES,
  },
  {
    kind: 'technique', id: 'counter', name: '闪避反制', short: '看前摇，闪后打回去',
    intro: '等对手抬手，摇杆朝侧前方推，快挨打时轻点闪避。出现「完美闪避」后，打回同一个对手。',
    steps: ['完美闪避', '反击命中'],
    stageId: 'harbor', botMode: 'stationary', opponentCharId: 'office', rules: LEARNING_RULES,
  },
];
