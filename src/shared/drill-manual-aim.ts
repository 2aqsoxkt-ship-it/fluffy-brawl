import { TICK_RATE } from './constants.js';
import { ACTION_BUFFER_TICKS } from './input-stream.js';
import type { InputFrame, Snapshot } from './types.js';

export const MANUAL_AIM_DRILL_SKILL = 'office_s3';
export const MANUAL_AIM_DRILL_MIN_DISTANCE = 2.8;

const AIM_PROMPT = '按住 3 技能拖动准星，瞄准站桩目标脚下，再松手。';
const ARM_PROMPT = '已投出，等咖啡炮落地命中目标。';
const MAX_OUTCOME_WAIT = 4 * TICK_RATE;

type Pending = { castId: number; targetId: string; started: number; positiveHit: boolean };

/** Local drill only. Feed the actual outgoing frame and every simulation snapshot, not rendered frames. */
export class ManualAimDrill {
  private step: 0 | 1 | 2 = 0;
  private message = AIM_PROMPT;
  private lastTick = -1;
  private lastInput = -1;
  private targetId: string | undefined;
  // A newer movement packet may arrive before the queued cast. Keep the original press sequence.
  private readonly intents = new Map<number, { seenAt: number }>();
  private pending: Pending | undefined;

  constructor(private readonly localId: string) {}

  get stage(): number { return this.step; }
  get hint(): string { return this.message; }

  observeInput(frame: InputFrame): void {
    if (!Number.isSafeInteger(frame.seq) || frame.seq <= this.lastInput) return;
    this.lastInput = frame.seq;
    if (this.step !== 0 || frame.s3 !== true) return;
    if (!Number.isFinite(frame.aimX) || !Number.isFinite(frame.aimZ)) {
      this.message = '点按是自动瞄准，不计入练习。按住 3 技能拖动准星再松手。';
      return;
    }
    // TouchInput only emits a finite aim point for a deliberately dragged and released skill.
    this.intents.set(frame.seq, { seenAt: this.lastTick });
    if (this.intents.size > 2 * ACTION_BUFFER_TICKS) {
      const oldest = this.intents.keys().next().value;
      if (oldest !== undefined) this.intents.delete(oldest);
    }
  }

  update(snap: Snapshot): void {
    if (this.step === 2 || !Number.isSafeInteger(snap.tick) || snap.tick <= this.lastTick) return;
    this.lastTick = snap.tick;
    if (snap.phase === 'countdown') {
      this.intents.clear();
      this.message = AIM_PROMPT;
      return;
    }
    for (const [seq, intent] of this.intents) {
      if (intent.seenAt >= 0 && snap.tick - intent.seenAt > ACTION_BUFFER_TICKS + 2) this.intents.delete(seq);
    }

    if (this.step === 0 && snap.phase === 'fight') {
      const self = snap.players.find(p => p.id === this.localId);
      const others = snap.players.filter(p => p.id !== this.localId);
      const target = others.length === 1 && others[0].bot ? others[0] : undefined;
      this.targetId ??= target?.id;
      const seq = self?.actionSeq;
      const castId = self?.actionCastId;
      if (self?.action === 'skill3' && seq !== undefined && this.intents.has(seq)
          && castId !== undefined && Number.isSafeInteger(castId)) {
        const cast = snap.events.find(e => e.t === 'cast' && e.src === this.localId
          && e.skill === MANUAL_AIM_DRILL_SKILL && e.castId === castId);
        if (cast && cast.t === 'cast') {
          this.intents.clear();
          if (!self.alive || self.charId !== 'office' || !target?.alive || target.falling
              || target.id !== this.targetId || (self.loadout?.[2] ?? 'base') !== 'base') {
            this.retry('用橘总的 3 技能瞄准当前站桩目标。');
            return;
          }
          if (Math.hypot(target.x - self.x, target.z - self.z) < MANUAL_AIM_DRILL_MIN_DISTANCE) {
            this.retry('离目标太近。退开一点，再拖动准星瞄准它的脚下。');
            return;
          }
          if (!Number.isFinite(cast.aimX) || !Number.isFinite(cast.aimZ)) {
            this.retry('这次没有有效落点。把准星拖到场地内再松开。');
            return;
          }
          this.pending = { castId, targetId: target.id, started: snap.tick, positiveHit: false };
          this.step = 1;
          this.message = ARM_PROMPT;
        }
      }
    }

    const pending = this.pending;
    if (!pending) return;
    for (const e of snap.events) {
      if (e.t === 'hit' && e.src === this.localId && e.dst === pending.targetId
          && e.skill === MANUAL_AIM_DRILL_SKILL && e.castId === pending.castId
          && Number.isFinite(e.dmg) && e.dmg > 0) pending.positiveHit = true;
    }

    for (const e of snap.events) {
      if (e.t !== 'outcome' || e.src !== this.localId || e.castId !== pending.castId || e.skill !== MANUAL_AIM_DRILL_SKILL) continue;
      if (e.result === 'hit' && e.dst === pending.targetId && pending.positiveHit) {
        this.pending = undefined;
        this.step = 2;
        this.message = '命中！已完成拖动瞄准练习。';
      } else if (e.result === 'blocked') {
        this.retry('目标挡住了，这次不计。等技能冷却后再试。');
      } else if (e.result === 'interrupted') {
        this.retry('出招被打断了。等技能可用，再把准星拖到目标脚下。');
      } else if (e.result === 'hit') {
        this.retry('没有对指定目标造成伤害。把准星拖到站桩目标脚下。');
      } else {
        this.retry('没打中。等 3 技能冷却，把准星放到目标脚下再松手。');
      }
      return;
    }
    if (snap.phase === 'ended' || snap.tick - pending.started > MAX_OUTCOME_WAIT) {
      this.retry('这次没有命中记录。再试一次，把准星放到目标脚下。');
    }
  }

  private retry(message: string): void {
    this.pending = undefined;
    this.intents.clear();
    this.step = 0;
    this.message = message;
  }
}
