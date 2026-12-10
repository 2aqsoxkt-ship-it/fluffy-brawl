import { TICK_RATE } from '../shared/constants.js';
import type { PlayerSnapshot, SimEvent } from '../shared/types.js';

// Keep the existing playout reserve. It is measured from the recent, least delayed
// arrival, not independently from each packet's receipt time.
export const REMOTE_RESERVE_SEC = .07;
const OFFSET_WINDOW_TICKS = TICK_RATE;
const REANCHOR_TICKS = 6;
const REANCHOR_SEC = .25;

/** A monotonic clock for remote poses only; simulation and confirmed events stay on arrival. */
export class RemotePlaybackClock {
  private offsets: { tick: number; seconds: number }[] = [];
  private offset = 0;
  private latest = -Infinity;
  private lastArrival = -Infinity;
  private frameAt = -Infinity;
  private cursor = -Infinity;
  private awaitingReanchor = false;
  private historyFloor = -Infinity;

  get floorTick() { return this.historyFloor; }

  /** The first newer snapshot after a same-match reconnect starts a new visible segment. */
  reanchorOnNextSnapshot() { this.awaitingReanchor = true; }

  receive(tick: number, arrival: number): boolean {
    if (!Number.isSafeInteger(tick) || tick < 0 || tick <= this.latest || !Number.isFinite(arrival)) return false;
    const recv = Math.max(arrival, this.lastArrival);
    if (this.awaitingReanchor || tick - this.latest > REANCHOR_TICKS || recv - this.lastArrival > REANCHOR_SEC) {
      this.awaitingReanchor = false;
      this.offsets = [];
      this.historyFloor = tick;
      this.frameAt = this.cursor = -Infinity;
    }
    this.latest = tick;
    this.lastArrival = recv;
    this.offsets.push({ tick, seconds: recv - tick / TICK_RATE });
    while (this.offsets[0].tick < tick - OFFSET_WINDOW_TICKS) this.offsets.shift();
    this.offset = Math.min(...this.offsets.map(s => s.seconds));
    return true;
  }

  frame(now: number): number | undefined {
    if (!Number.isFinite(this.latest) || !Number.isFinite(now)) return undefined;
    const goal = (now - this.offset - REMOTE_RESERVE_SEC) * TICK_RATE;
    const elapsed = Math.max(0, now - this.frameAt);
    const nominal = this.cursor + elapsed * TICK_RATE;
    // If we ran out of samples, hold. When data returns, recover at no more
    // than 1.12x between visible frames instead of replaying a burst at once.
    const corrected = !Number.isFinite(this.cursor) || elapsed > REANCHOR_SEC
      ? Math.max(this.cursor, goal)
      : nominal + Math.max(-elapsed * TICK_RATE * .08, Math.min(elapsed * TICK_RATE * .12, goal - nominal));
    this.cursor = Math.min(corrected, this.latest);
    this.frameAt = Math.max(now, this.frameAt);
    return Math.max(this.historyFloor, this.cursor);
  }
}

/** Select by simulation tick, never by receipt spacing. Keep life/visibility/teleport cuts player-specific. */
export function remoteSnapshotSpan<T extends { snap: { tick: number } }>(buffer: readonly T[], tick: number, floorTick: number) {
  let lo = buffer.length - 1;
  const at = Math.max(tick, floorTick);
  while (lo > 0 && buffer[lo].snap.tick > at && buffer[lo - 1].snap.tick >= floorTick) lo--;
  const a = buffer[lo];
  const b = buffer[Math.min(lo + 1, buffer.length - 1)];
  if (!a || !b || a.snap.tick < floorTick) return null;
  const width = b.snap.tick - a.snap.tick;
  const fraction = width > 0 ? Math.max(0, Math.min(1, (at - a.snap.tick) / width)) : 0;
  return { a, b, fraction };
}

type PoseLife = Pick<PlayerSnapshot, 'id' | 'alive' | 'falling' | 'lives' | 'spawnTick'>;

export function remotePoseCut(previous: PoseLife | undefined, player: PoseLife, events: readonly SimEvent[]) {
  if (!previous || previous.alive !== player.alive || previous.falling !== player.falling ||
      previous.lives !== player.lives || previous.spawnTick !== player.spawnTick) return true;
  return events.some(e => (
    e.t === 'respawn' || e.t === 'ko' ||
    e.t === 'utility' && e.utilityId === 'blink' ||
    e.t === 'mechanic' && e.mechanic === 'landing-perch' && e.cue === 'trigger'
  ) && e.src === player.id);
}
