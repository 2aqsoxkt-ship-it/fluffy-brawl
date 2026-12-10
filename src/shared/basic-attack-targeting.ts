import type { ArenaMonsterSnapshot } from './arena-encounters.js';
import { getChar } from './characters.js';
import { stageShotBlocked } from './stages.js';
import type { StageDefinition } from './stages.js';
import type { AttackStep, CharId, Vec3 } from './types.js';

export interface BasicAttackFighter extends Vec3 {
  id: string;
  charId: CharId;
  alive: boolean;
  falling?: boolean;
  invuln?: number;
}

export interface BasicAttackLock {
  kind: 'player' | 'monster';
  id: string;
}

export interface BasicAttackTarget extends BasicAttackLock, Vec3 {}

const EPS = 1e-8;

export function basicAttackProfile(charId: CharId, nextCombo = 1): AttackStep {
  const combo = getChar(charId).combo;
  const index = Number.isFinite(nextCombo) ? Math.trunc(nextCombo) - 1 : 0;
  return combo[Math.min(combo.length - 1, Math.max(0, index))];
}

/** The visible ring bounds the hitbox, so an enemy hull may touch it while its center is still outside. */
export function withinBasicAttackReach(
  source: Pick<Vec3, 'x' | 'z'>, target: Pick<Vec3, 'x' | 'z'>, range: number, targetRadius: number,
): boolean {
  return Math.hypot(target.x - source.x, target.z - source.z) <= range + targetRadius + EPS;
}

export function basicAttackPlayerVisible(stage: StageDefinition, source: BasicAttackFighter, target: BasicAttackFighter): boolean {
  const a = getChar(source.charId).height;
  const b = getChar(target.charId).height;
  return target.id !== source.id && target.alive && !target.falling && (target.invuln ?? 0) <= 0
    && source.y <= target.y + b * .84 + .38 && target.y <= source.y + a * .84 + .38
    && !stageShotBlocked(stage, { x: source.x, y: source.y + a * .62, z: source.z },
      { x: target.x, y: target.y + b * .62, z: target.z });
}

/** Both training and online clients pass only enemies visible to the attacker, never the unfiltered world. */
export function findBasicAttackTarget(
  stage: StageDefinition,
  source: BasicAttackFighter,
  enemies: readonly BasicAttackFighter[],
  monsters: readonly ArenaMonsterSnapshot[],
  range: number,
): BasicAttackTarget | null {
  if (!source.alive || source.falling) return null;
  let picked: BasicAttackTarget | null = null;
  let min = Infinity;
  const consider = (kind: BasicAttackLock['kind'], target: Vec3 & { id: string }, radius: number) => {
    const distance = Math.max(0, Math.hypot(target.x - source.x, target.z - source.z) - radius);
    if (distance < min - EPS || (Math.abs(distance - min) <= EPS && (!picked || target.id < picked.id))) {
      min = distance;
      picked = { kind, id: target.id, x: target.x, y: target.y, z: target.z };
    }
  };
  for (const enemy of enemies) {
    const radius = getChar(enemy.charId).radius;
    if (withinBasicAttackReach(source, enemy, range, radius) && basicAttackPlayerVisible(stage, source, enemy)) {
      consider('player', enemy, radius);
    }
  }
  if (picked) return picked;
  const chest = { x: source.x, y: source.y + getChar(source.charId).height * .62, z: source.z };
  for (const monster of monsters) {
    if (!monster.active || monster.hp <= 0 || Math.abs(source.y - monster.y) > 1
        || !withinBasicAttackReach(source, monster, range, monster.r)
        || stageShotBlocked(stage, chest, { x: monster.x, y: monster.y + .8, z: monster.z })) continue;
    consider('monster', monster, monster.r);
  }
  return picked;
}
