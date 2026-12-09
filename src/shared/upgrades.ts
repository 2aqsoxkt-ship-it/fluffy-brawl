import { groundHeight, stageShotBlocked } from './stages.js';
import type { StageDefinition, StageId, TerrainVertex } from './stages.js';

export const SKILL_UPGRADE_SLOTS = ['skill1', 'skill2', 'skill3', 'ult'] as const;
export type SkillUpgradeSlot = typeof SKILL_UPGRADE_SLOTS[number];
export const UPGRADE_CHIP_FIRST_SECONDS = 8;
export const UPGRADE_CHIP_RESPAWN_SECONDS = 18;
export const UPGRADE_CHIP_RADIUS = 1.05;
export const UPGRADE_CHIP_MAX_AIR_HEIGHT = 0.9;

type Location = readonly [x: number, z: number];
const CHIP_LOCATIONS: Record<StageId, { duel: readonly Location[]; trio: readonly Location[] }> = {
  harbor: { duel: [[0, 0]], trio: [[1.75, 0]] },
  rail: { duel: [[0, 0], [-0.7, -3.5], [0.7, 3.5]], trio: [[1.05, 0]] },
  forge: { duel: [[0, 0], [0, -1.4], [0, 1.4]], trio: [[0.7, -0.7]] },
  // Duel flanks are equally reachable from either side; trio spawns on the flanks, so it contests the valley.
  canyon: { duel: [[0, 0], [0, -8.75], [0, 8.75]], trio: [[1.4, -0.35]] },
};

export function isSkillUpgradeSlot(value: unknown): value is SkillUpgradeSlot {
  return typeof value === 'string' && SKILL_UPGRADE_SLOTS.some(slot => slot === value);
}

/** Each position is a legal walkable pickup center; y is the shared floor, not the item's bobbing height. */
export function stageUpgradeChipPositions(stage: StageDefinition, playerCount: number): readonly TerrainVertex[] {
  const sites = CHIP_LOCATIONS[stage.id][playerCount >= 3 ? 'trio' : 'duel'];
  return sites.map(([x, z]) => ({ x, y: groundHeight(stage, x, z), z }));
}

export function canCollectUpgradeChip(stage: StageDefinition, player: TerrainVertex, chip: TerrainVertex): boolean {
  if ((player.x - chip.x) ** 2 + (player.z - chip.z) ** 2 > UPGRADE_CHIP_RADIUS ** 2) return false;
  const airHeight = player.y - groundHeight(stage, player.x, player.z);
  if (airHeight > UPGRADE_CHIP_MAX_AIR_HEIGHT || airHeight < -0.04 ||
      Math.abs(chip.y - player.y) > UPGRADE_CHIP_MAX_AIR_HEIGHT) return false;
  // Compare from torso to the floating chip, to prevent claiming across a ridge or retaining rail.
  return !stageShotBlocked(stage, { ...player, y: player.y + 0.45 }, { ...chip, y: chip.y + 0.45 });
}
