import * as THREE from 'three';
import type { Snapshot } from '../shared/types.js';

export interface CameraSubject {
  id?: string;
  spawnTick?: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  height: number;
  local?: boolean;
}

const ELEVATION = THREE.MathUtils.degToRad(43);
const CLOSE_ELEVATION = THREE.MathUtils.degToRad(40);
const LEFT = 0.82;
const RIGHT = 0.72;
const TOP = 0.68;
const BOTTOM = 0.48;
const RESPAWN_FRAMING_SECONDS = .59;

/** Fit padded bodies using their actual X/Y view angles and near/far sides. */
export function cameraFitDistance(subjects: readonly CameraSubject[], look: { x: number; y: number; z: number }, aspect: number, fov: number, elevation = ELEVATION): number {
  const sin = Math.sin(elevation), cos = Math.cos(elevation);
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
        const depthOffset = -sin * y - cos * zz;
        const up = cos * y - sin * zz;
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

export function cameraPose(look: THREE.Vector3, distance: number, output = new THREE.Vector3(), elevation = ELEVATION): THREE.Vector3 {
  return output.set(look.x, look.y + Math.sin(elevation) * distance, look.z + Math.cos(elevation) * distance);
}

export class BattleCamera {
  private pos = new THREE.Vector3();
  private look = new THREE.Vector3(0, 0.9, 0);
  private target = new THREE.Vector3();
  private drift = new THREE.Vector3();
  private distance = 12;
  private elevation = ELEVATION;
  private pulse = 0;
  private cameraClock = 0;
  private shakeLevel = 0;
  private focusId: string | null = null;
  private ready = false;
  private lives = new Map<string, number | undefined>();
  private arriving = new Map<string, { from: THREE.Vector3; elapsed: number }>();

  constructor(public camera: THREE.PerspectiveCamera) {}

  cinematic(id: string, dur: number) {
    this.focusId = id;
    this.pulse = dur;
  }

  private framingSubjects(subjects: readonly CameraSubject[], dt: number): readonly CameraSubject[] {
    const self = subjects.find(s => s.local);
    for (const s of subjects) {
      if (s.id === undefined) continue;
      const previous = this.lives.get(s.id);
      if (self && !s.local && this.lives.has(s.id) && s.spawnTick !== undefined && s.spawnTick !== previous) {
        // The fighter is already at the authoritative spawn. Only ease its influence
        // on the camera so a remote respawn can't yank the survivor's view back.
        this.arriving.set(s.id, { from: new THREE.Vector3(this.look.x, self.y, this.look.z), elapsed: 0 });
      }
      this.lives.set(s.id, s.spawnTick);
    }
    if (!this.arriving.size) return subjects;
    return subjects.map(s => {
      if (s.id === undefined) return s;
      const incoming = this.arriving.get(s.id);
      if (!incoming) return s;
      const t = Math.min(1, incoming.elapsed / RESPAWN_FRAMING_SECONDS);
      // Dolly distance is approximately proportional to the admitted spread, but
      // on-screen scale responds to its reciprocal. Expand the envelope slowly
      // when the view is tight, then faster as the camera has moved back.
      const w = (Math.pow(6, t) - 1) / 5;
      incoming.elapsed += dt;
      if (w === 1) { this.arriving.delete(s.id); return s; }
      return { ...s, x: THREE.MathUtils.lerp(incoming.from.x, s.x, w),
        y: THREE.MathUtils.lerp(incoming.from.y, s.y, w), z: THREE.MathUtils.lerp(incoming.from.z, s.z, w) };
    });
  }

  update(dt: number, subjects: readonly CameraSubject[], shake: number, snap: Snapshot | null, cameraEffects = true) {
    this.pulse = Math.max(0, this.pulse - dt);
    this.cameraClock += dt;
    if (!subjects.length) return;
    const framing = this.framingSubjects(subjects, dt);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const s of framing) {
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
    const caster = cameraEffects && this.pulse > 0
      ? subjects.find((p) => p.id === this.focusId) ?? snap?.players.find((p) => p.id === this.focusId)
      : undefined;
    if (caster) this.target.lerp(this.drift.set(caster.x, caster.y + 0.8, caster.z), Math.min(0.16, this.pulse * 0.12));
    this.look.lerp(this.target, this.ready ? 1 - Math.exp(-5 * dt) : 1);
    const spread = Math.hypot(maxX - minX, maxZ - minZ);
    const closeness = cameraEffects ? 1 - THREE.MathUtils.smoothstep(spread, 3.2, 9) : 0;
    const angle = THREE.MathUtils.lerp(ELEVATION, CLOSE_ELEVATION, closeness);
    this.elevation += (angle - this.elevation) * (1 - Math.exp(-2.4 * dt));
    // Fit and place at the same pitch. Do not rotate the stick axes around the arena.
    const fit = cameraFitDistance(framing, this.look, this.camera.aspect, this.camera.fov, this.elevation);
    // Leave a little headroom so normal strafing eases out before the safe-fit floor intervenes.
    const desired = Math.max(fit + 0.48, 9 + spread * 0.27);
    this.distance += (desired - this.distance) * (this.ready ? 1 - Math.exp(-(desired > this.distance ? 7 : 3.2) * dt) : 1);
    this.ready = true;
    this.distance = Math.max(this.distance, fit + 0.10);
    cameraPose(this.look, this.distance, this.pos, this.elevation);

    this.camera.position.copy(this.pos);
    this.shakeLevel = cameraEffects
      ? THREE.MathUtils.lerp(this.shakeLevel, Math.min(1, shake), 1 - Math.exp(-30 * dt))
      : 0;
    if (this.shakeLevel > .001) {
      // A decaying, continuous impulse instead of choosing a new camera position at random every frame.
      const s = this.shakeLevel * .055;
      this.camera.position.x += Math.sin(this.cameraClock * 38) * s;
      this.camera.position.y += Math.sin(this.cameraClock * 51 + .7) * s * .58;
    }
    this.camera.lookAt(this.look);
    this.camera.updateMatrixWorld();
  }
}
