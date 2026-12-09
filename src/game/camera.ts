import * as THREE from 'three';
import type { Snapshot } from '../shared/types.js';

export interface CameraSubject {
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  local?: boolean;
}

const ELEVATION = THREE.MathUtils.degToRad(43);
const SIN = Math.sin(ELEVATION);
const COS = Math.cos(ELEVATION);
const LEFT = 0.82;
const RIGHT = 0.72;
const TOP = 0.68;
const BOTTOM = 0.48;

/** Fit padded bodies using their actual X/Y view angles and near/far sides. */
export function cameraFitDistance(subjects: readonly CameraSubject[], look: { x: number; y: number; z: number }, aspect: number, fov: number): number {
  const halfY = Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  const halfX = halfY * Math.max(0.1, aspect);
  let distance = 8.2;
  for (const s of subjects) {
    const x = s.x - look.x;
    const bottom = s.y - look.y - 0.12;
    const top = s.y - look.y + s.height + 0.34;
    const z = s.z - look.z;
    const r = s.radius + 0.22;
    // Each limit is linear in the box vertex coordinates; evaluate its extreme.
    for (const y of [bottom, top]) {
      for (const zz of [z - r, z + r]) {
        const depthOffset = -SIN * y - COS * zz;
        const up = COS * y - SIN * zz;
        distance = Math.max(distance, 0.5 - depthOffset,
          (r - x) / (halfX * LEFT) - depthOffset,
          (r + x) / (halfX * (s.local ? 0.59 : RIGHT)) - depthOffset,
          up / (halfY * TOP) - depthOffset,
          -up / (halfY * (s.local ? 0.39 : BOTTOM)) - depthOffset);
      }
    }
  }
  return distance;
}

export function cameraPose(look: THREE.Vector3, distance: number, output = new THREE.Vector3()): THREE.Vector3 {
  return output.set(look.x, look.y + SIN * distance, look.z + COS * distance);
}

export class BattleCamera {
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3(0, 0.9, 0);
  private target = new THREE.Vector3();
  private drift = new THREE.Vector3();
  private distance = 12;
  private pulse = 0;
  private focusId: string | null = null;
  private ready = false;

  constructor(public camera: THREE.PerspectiveCamera) {}

  cinematic(id: string, dur: number) {
    this.focusId = id;
    this.pulse = dur;
  }

  update(dt: number, subjects: readonly CameraSubject[], shake: number, snap: Snapshot | null) {
    this.pulse = Math.max(0, this.pulse - dt);
    if (!subjects.length) return;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of subjects) {
      minX = Math.min(minX, s.x); maxX = Math.max(maxX, s.x);
      minZ = Math.min(minZ, s.z); maxZ = Math.max(maxZ, s.z);
      minY = Math.min(minY, s.y); maxY = Math.max(maxY, s.y + s.height);
    }
    const self = subjects.find((s) => s.local);
    const x = (minX + maxX) * 0.5;
    const z = (minZ + maxZ) * 0.5;
    this.target.set(x + ((self?.x ?? x) - x) * 0.10, (minY + maxY) * 0.5 - 0.12,
      z + ((self?.z ?? z) - z) * 0.08);

    // The ultimate may bias framing a little, but never zooms in past the fit.
    const caster = this.pulse > 0 ? snap?.players.find((p) => p.id === this.focusId) : undefined;
    if (caster) this.target.lerp(this.drift.set(caster.x, caster.y + 0.8, caster.z), Math.min(0.16, this.pulse * 0.12));
    this.look.lerp(this.target, this.ready ? 1 - Math.exp(-5 * dt) : 1);
    this.ready = true;
    const fit = cameraFitDistance(subjects, this.look, this.camera.aspect, this.camera.fov);
    const desired = Math.max(fit + 0.12, 9 + Math.hypot(maxX - minX, maxZ - minZ) * 0.27);
    this.distance += (desired - this.distance) * (1 - Math.exp(-3.2 * dt));
    this.distance = Math.max(this.distance, fit + 0.12);
    cameraPose(this.look, this.distance, this.pos);

    this.camera.position.copy(this.pos);
    if (shake > 0.001) {
      const s = Math.min(1, shake) * 0.15;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s * 0.65;
    }
    this.camera.lookAt(this.look);
    this.camera.updateMatrixWorld();
  }
}
