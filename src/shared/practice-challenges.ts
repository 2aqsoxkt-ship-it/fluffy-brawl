import type { MatchRules } from './rules.js';
import type { StageId } from './stages.js';
import type { CharId, SimEvent, Snapshot } from './types.js';

export type PracticeChallengeId = 'damage' | 'chip-route' | 'defense';
export type PracticeMedal = 0 | 1 | 2 | 3;

export interface PracticeChallenge {
  readonly id: PracticeChallengeId;
  readonly name: string;
  readonly stageId: StageId;
  readonly botMode: 'stationary' | 'active';
  readonly opponentCharId?: CharId;
  readonly rules: Readonly<MatchRules>;
  readonly category: string;
  readonly objective: string;
  readonly hint: string;
  readonly unit: string;
  readonly thresholds: readonly [number, number, number];
}

export const PRACTICE_MEDALS = ['未获奖牌', '铜牌', '银牌', '金牌'] as const;

export const PRACTICE_CHALLENGES = [
  {
    id: 'damage', name: '连招试炼', stageId: 'harbor', botMode: 'stationary', opponentCharId: 'office',
    rules: { healthMultiplier: 2, lives: 5, durationSec: 30 },
    category: '进攻', objective: '对站桩人机打出累计伤害。',
    hint: '普攻命中后接技能，技能冷却时继续用普攻衔接。',
    unit: '伤害', thresholds: [80, 140, 200],
  },
  {
    id: 'chip-route', name: '裂谷寻芯', stageId: 'canyon', botMode: 'stationary',
    rules: { healthMultiplier: 1, lives: 5, durationSec: 60 },
    category: '跑图', objective: '收集芯片，把不同的普通技能升到 2 级。',
    hint: '芯片从中央逐个出现，之后沿峡谷两翼轮换。拾取后点相应技能旁的「＋」。',
    unit: '项技能', thresholds: [1, 2, 3],
  },
  {
    id: 'defense', name: '拆招反击', stageId: 'forge', botMode: 'active', opponentCharId: 'office',
    rules: { healthMultiplier: 1.5, lives: 5, durationSec: 60 },
    category: '防守', objective: '在实战人机的进攻下积累防守分。',
    hint: '格挡 +1，完美闪避 +2，随后反击 +3。挡完松手回盾；对方快打中时再闪。',
    unit: '分', thresholds: [3, 6, 9],
  },
] as const satisfies readonly PracticeChallenge[];

export function getPracticeChallenge(id: PracticeChallengeId): PracticeChallenge {
  const challenge = PRACTICE_CHALLENGES.find(c => c.id === id);
  if (!challenge) throw new RangeError('Unknown practice challenge: ' + id);
  return challenge;
}

type ScoringPlayer = Pick<Snapshot['players'][number], 'id' | 'dmgDealt' | 'skillLevels'>;
export type PracticeSnapshot = Pick<Snapshot, 'tick' | 'phase' | 'timeLeft' | 'events'> & {
  readonly players: readonly ScoringPlayer[];
};

export interface PracticeProgress {
  readonly challenge: PracticeChallenge;
  readonly status: 'countdown' | 'fight' | 'finished';
  readonly score: number;
  readonly medal: PracticeMedal;
  readonly remainingSec: number;
  readonly nextGoal: number | null;
}

export interface PracticeResult {
  readonly challenge: PracticeChallenge;
  readonly score: number;
  readonly medal: PracticeMedal;
  /** Seconds after the start of combat when the final medal was first reached. */
  readonly elapsedSec: number;
}

export interface PracticeRecord {
  readonly medal: Exclude<PracticeMedal, 0>;
  readonly score: number;
  readonly elapsedSec: number;
}

export type PracticeRecords = Partial<Record<PracticeChallengeId, PracticeRecord>>;
export const PRACTICE_RECORDS_KEY = 'fb_practice_records_v1';

export function medalForScore(challenge: PracticeChallenge, score: number): PracticeMedal {
  if (score >= challenge.thresholds[2]) return 3;
  if (score >= challenge.thresholds[1]) return 2;
  return score >= challenge.thresholds[0] ? 1 : 0;
}

function scoreDefense(event: SimEvent, localId: string): number {
  if (event.t === 'block') return event.dst === localId ? 1 : 0;
  if (event.t === 'perfect') return event.src === localId ? 2 : 0;
  if (event.t === 'counter') return event.src === localId ? 3 : 0;
  return 0;
}

/**
 * Run from fresh, local 30 Hz simulation snapshots. The score uses cumulative
 * simulation fields for damage and upgrades, and once-only combat events for defense.
 * Rendering can drop frames; feed every LocalSession update rather than render ticks.
 */
export class PracticeAttempt {
  private lastTick = -1;
  private lastEventId = -1;
  private state: PracticeProgress;
  private medalReachedSec = 0;
  result: PracticeResult | null = null;

  constructor(readonly challenge: PracticeChallenge, private readonly localId: string) {
    this.state = {
      challenge, status: 'countdown', score: 0, medal: 0,
      remainingSec: challenge.rules.durationSec, nextGoal: challenge.thresholds[0],
    };
  }

  get progress(): PracticeProgress { return this.state; }

  /** Returns the result only on the transition to finished. */
  update(snap: PracticeSnapshot): PracticeResult | null {
    if (this.result || !Number.isSafeInteger(snap.tick) || snap.tick <= this.lastTick) return null;
    this.lastTick = snap.tick;
    if (snap.phase === 'countdown' || !Number.isFinite(snap.timeLeft)) return null;

    const { challenge } = this;
    let score = this.state.score;
    if (challenge.id === 'defense') {
      let last = this.lastEventId;
      for (const event of snap.events) {
        // The sim generates an increasing event ID once per round. Replayed
        // snapshots or repeated rolling event windows must not score twice.
        if (!Number.isSafeInteger(event.id) || event.id <= last) continue;
        score += scoreDefense(event, this.localId);
        last = event.id;
      }
      this.lastEventId = last;
    } else {
      const player = snap.players.find(p => p.id === this.localId);
      if (challenge.id === 'damage') {
        if (player && Number.isFinite(player.dmgDealt)) score = Math.max(score, Math.floor(player.dmgDealt));
      } else {
        const upgraded = (player?.skillLevels?.slice(0, 3) ?? []).filter(level => level === 2).length;
        score = Math.max(score, upgraded);
      }
    }

    const remainingSec = Math.max(0, Math.min(this.state.remainingSec, snap.timeLeft));
    const elapsedSec = challenge.rules.durationSec - remainingSec;
    const medal = medalForScore(challenge, score);
    if (medal > this.state.medal) this.medalReachedSec = elapsedSec;
    const finished = medal === 3 || snap.phase === 'ended' || remainingSec === 0;
    this.state = {
      challenge, status: finished ? 'finished' : 'fight', score, medal, remainingSec,
      nextGoal: medal === 3 ? null : challenge.thresholds[medal],
    };
    if (!finished) return null;
    this.result = { challenge, score, medal, elapsedSec: medal === 0 ? elapsedSec : this.medalReachedSec };
    return this.result;
  }
}

export function parsePracticeRecords(raw: unknown): PracticeRecords {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const records: PracticeRecords = {};
  for (const challenge of PRACTICE_CHALLENGES) {
    const value = obj[challenge.id];
    if (!value || typeof value !== 'object') continue;
    const { medal, elapsedSec, score } = value as Partial<PracticeRecord>;
    if (typeof score !== 'number' || !Number.isSafeInteger(score) || score < 1 ||
        (medal !== 1 && medal !== 2 && medal !== 3) || medalForScore(challenge, score) !== medal ||
        typeof elapsedSec !== 'number' || !Number.isFinite(elapsedSec) || elapsedSec < 0 ||
        elapsedSec > challenge.rules.durationSec ||
        (challenge.id === 'chip-route' && score > 3)) continue;
    records[challenge.id] = { medal, elapsedSec, score };
  }
  return records;
}

export function withPracticeResult(
  records: PracticeRecords, result: PracticeResult,
): { records: PracticeRecords; improved: boolean } {
  if (result.medal === 0) return { records, improved: false };
  const old = records[result.challenge.id];
  if (old && (old.medal > result.medal ||
      (old.medal === result.medal && (old.elapsedSec < result.elapsedSec ||
        (old.elapsedSec === result.elapsedSec && old.score >= result.score))))) {
    return { records, improved: false };
  }
  return {
    records: { ...records, [result.challenge.id]: { medal: result.medal, score: result.score, elapsedSec: result.elapsedSec } },
    improved: true,
  };
}
