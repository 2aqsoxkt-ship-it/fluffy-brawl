import type { InputFrame } from './types.js';

export const ACTION_INPUTS = ['attack', 'charge', 's1', 's2', 's3', 'dodge', 'ult', 'swap', 'utility'] as const;
export type ActionInput = (typeof ACTION_INPUTS)[number];
export const ACTION_BUFFER_TICKS = 8;

export interface ActionPress {
  seq: number;
  mx: number;
  mz: number;
  aimX: number | null;
  aimZ: number | null;
  expiresAt: number;
}

// Movement is replaceable. Button presses are ordered, short-lived commands.
export class InputStream {
  latest: InputFrame | null = null;
  private presses: Partial<Record<ActionInput, ActionPress[]>> = {};

  receive(frame: InputFrame, now: number, acceptPresses: boolean) {
    if (!Number.isSafeInteger(frame.seq) || frame.seq <= (this.latest?.seq ?? -1)) return;
    this.latest = frame;
    if (!acceptPresses) return;
    for (const kind of ACTION_INPUTS) {
      if (!frame[kind]) continue;
      this.ready(kind, now);
      const queue = this.presses[kind] ??= [];
      if (queue.length >= 8) continue;
      const aims = kind === 's1' || kind === 's2' || kind === 's3';
      queue.push({ seq: frame.seq, mx: frame.actionMx ?? frame.mx, mz: frame.actionMz ?? frame.mz,
        aimX: aims ? frame.aimX : null, aimZ: aims ? frame.aimZ : null, expiresAt: now + ACTION_BUFFER_TICKS });
    }
  }

  ready(kind: ActionInput, now: number): boolean {
    const queue = this.presses[kind];
    while (queue?.length && queue[0].expiresAt < now) queue.shift();
    return !!queue?.length;
  }

  peek(kind: ActionInput, now: number): ActionPress | undefined {
    return this.ready(kind, now) ? this.presses[kind]![0] : undefined;
  }

  take(kind: ActionInput, now: number): ActionPress | undefined {
    return this.ready(kind, now) ? this.presses[kind]!.shift() : undefined;
  }

  discard(...kinds: ActionInput[]) {
    for (const kind of kinds) delete this.presses[kind];
  }

  reset() {
    this.latest = null;
    this.presses = {};
  }
}
