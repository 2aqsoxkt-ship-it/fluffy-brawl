import { clampStageMove } from './stages.js';
import type { StageDefinition } from './stages.js';

export interface ContactBody {
  readonly radius: number;
  readonly height: number;
  readonly pos: { x: number; y: number; z: number };
}

/** Resolve only fighter/arena contact, leaving velocity, hit stun and dodge immunity untouched. */
export function separateFighters(stage: StageDefinition, bodies: readonly ContactBody[], passes = 3) {
  for (let k = 0; k < passes; k += 1) {
    let changed = false;
    for (let i = 0; i < bodies.length; i += 1) {
      for (let j = i + 1; j < bodies.length; j += 1) {
        const a = bodies[i], b = bodies[j];
        const vertical = Math.min(a.pos.y + .87 * a.height, b.pos.y + .87 * b.height)
          - Math.max(a.pos.y + .12, b.pos.y + .12);
        if (vertical <= .08) continue; // An actual jump above the other body is still legal.
        const min = a.radius + b.radius + .025;
        const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
        const squared = dx * dx + dz * dz;
        if (squared >= (min - .0005) * (min - .0005)) continue;
        const d = Math.sqrt(squared);
        const nx = d > 1e-5 ? dx / d : Math.cos(i * 2.1 + j);
        const nz = d > 1e-5 ? dz / d : Math.sin(i * 2.1 + j);
        const overlap = min - d;
        const ax = a.pos.x, az = a.pos.z, bx = b.pos.x, bz = b.pos.z;
        // Pass each displacement through arena contacts. If one fighter is pinned by
        // a wall, give the unused part of the split to the one with space.
        const halfA = slide(stage, a, ax, az, -nx, -nz, overlap * .5);
        const leftA = Math.max(0, (ax - halfA.x) * nx + (az - halfA.z) * nz);
        const fullB = slide(stage, b, bx, bz, nx, nz, Math.max(0, overlap - leftA));
        const leftB = Math.max(0, (fullB.x - bx) * nx + (fullB.z - bz) * nz);
        const fullA = slide(stage, a, ax, az, -nx, -nz, Math.max(overlap * .5, overlap - leftB));
        const after = Math.hypot(fullB.x - fullA.x, fullB.z - fullA.z);
        if (after > d + 1e-5) {
          a.pos.x = fullA.x; a.pos.z = fullA.z;
          b.pos.x = fullB.x; b.pos.z = fullB.z;
          changed = true;
        }
      }
    }
    if (!changed) return;
  }
}

function slide(stage: StageDefinition, body: ContactBody, x0: number, z0: number, nx: number, nz: number, distance: number) {
  const steps = Math.max(1, Math.ceil(distance / .14));
  const step = distance / steps;
  let x = x0, z = z0;
  for (let i = 0; i < steps; i += 1) {
    const q = clampStageMove(stage, x + nx * step, z + nz * step, body.radius);
    if ((q.x - x0) * nx + (q.z - z0) * nz < -.0002) break;
    x = q.x;
    z = q.z;
  }
  return { x, z };
}
