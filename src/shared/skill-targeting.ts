import { stageEdgeContact } from './stages.js';
import type { StageDefinition } from './stages.js';

interface AimPoint { x: number; z: number }

/** Keep the cast and its on-screen preview inside the same reach and stage edge. */
export function resolveSkillAim(stage: StageDefinition, caster: AimPoint, range: number, desired: AimPoint): AimPoint {
  const dx = desired.x - caster.x, dz = desired.z - caster.z;
  const scale = Math.min(1, range / (Math.hypot(dx, dz) || 1));
  const x = caster.x + dx * scale, z = caster.z + dz * scale;
  const edge = stageEdgeContact(stage, x, z, .04);
  return edge ? { x: edge.x, z: edge.z } : { x, z };
}
