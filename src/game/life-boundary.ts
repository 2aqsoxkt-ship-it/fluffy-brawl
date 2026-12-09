import type { PlayerSnapshot } from '../shared/types.js';

type Life = Pick<PlayerSnapshot, 'alive' | 'lives' | 'spawnTick'>;

/** Same-stock feather respawns still have a new epoch, even after missed KO snapshots. */
export function enteredNewLife(before: Life | undefined, now: Life): boolean {
  if (!now.alive) return false;
  if (!before) return now.spawnTick !== undefined;
  return !before.alive || before.lives !== now.lives
    || (now.spawnTick !== undefined && before.spawnTick !== now.spawnTick);
}
