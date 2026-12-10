interface FloorPoint { x: number; z: number }

/** Phase-correct the local, fixed-step rehearsal session. Online clocks are independent. */
export function predictLocalFloor(
  view: FloorPoint, anchor: FloorPoint, velocity: FloorPoint, dt: number, phaseOffset: number,
): FloorPoint {
  const travelX = velocity.x * dt;
  const travelZ = velocity.z * dt;
  const x = view.x + travelX;
  const z = view.z + travelZ;
  const moving = travelX !== 0 || travelZ !== 0;
  const dx = anchor.x + velocity.x * phaseOffset - x;
  const dz = anchor.z + velocity.z * phaseOffset - z;
  const error = Math.hypot(dx, dz);
  if (!moving && error <= .008) return anchor;
  const weight = 1 - Math.exp(-(moving ? 10 : 38) * dt);
  // Normal input must win over correction on the frame the player turns.
  // At rest finish the bounded correction promptly instead of creeping.
  const correction = moving && error > 0 ? Math.min(weight, Math.hypot(travelX, travelZ) * .55 / error) : weight;
  return { x: x + dx * correction, z: z + dz * correction };
}
