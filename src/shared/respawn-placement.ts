import { barrierContact, clampStageMove, groundHeight, stageEdgeContact } from './stages.js';
import type { StageDefinition, StagePoint, TerrainVertex } from './stages.js';

type Occupant = TerrainVertex & { radius: number };
type Hazard = StagePoint & { r: number };

/** Deterministic, body-width-clear ground for an immediate first step, including ramps and ledges. */
export function chooseRespawnPoint(
  stage: StageDefinition, spawnIndex: number, playerCount: number, radius: number,
  foes: readonly Occupant[], hazards: readonly Hazard[] = [],
): TerrainVertex {
  const authored = playerCount > 2 ? stage.spawns.trio : stage.spawns.duel;
  const origin = authored[spawnIndex % authored.length] ?? { x: 0, z: 0 };
  const options: StagePoint[] = [origin, ...authored.filter(p => p !== origin), { x: 0, z: 0 }];
  for (const r of [3.4, 6.5, 9.5]) {
    for (let i = 0; i < 12; i += 1) {
      const theta = (i + spawnIndex * 0.37) * Math.PI / 6;
      options.push({ x: Math.sin(theta) * r, z: Math.cos(theta) * r });
    }
  }

  let best: TerrainVertex | null = null;
  let bestScore = -Infinity;
  const margin = radius + .20;
  for (const { x, z } of options) {
    if (stageEdgeContact(stage, x, z, margin + .35)
        || stage.barriers.some(b => barrierContact(x, z, margin, b))) continue;
    const y = groundHeight(stage, x, z);
    if (!Number.isFinite(y)) continue;
    const step = Math.min(.57, Math.max(.34, radius));
    const rise = Math.max(
      Math.abs(groundHeight(stage, x + step, z) - y), Math.abs(groundHeight(stage, x - step, z) - y),
      Math.abs(groundHeight(stage, x, z + step) - y), Math.abs(groundHeight(stage, x, z - step) - y),
    );
    const hostileSpace = Math.min(10, ...foes.map(f => Math.hypot(x - f.x, z - f.z) - radius - f.radius));
    const hazardSpace = Math.min(1, ...hazards.map(h => Math.hypot(x - h.x, z - h.z) - h.r - radius));
    const score = hostileSpace + .8 * hazardSpace - rise * 4.1
      - Math.hypot(x - origin.x, z - origin.z) * .10
      - (hostileSpace < .45 ? 20 : 0) - (hazardSpace < .15 ? 9 : 0) - (rise > .42 ? 8 : 0);
    if (score > bestScore) { bestScore = score; best = { x, y, z }; }
  }
  if (best) return best;
  // Authored spawn is the fallback if a future very small map rejects the extra clearance margin.
  const fallback = clampStageMove(stage, origin.x, origin.z, radius);
  return { ...fallback, y: groundHeight(stage, fallback.x, fallback.z) };
}
