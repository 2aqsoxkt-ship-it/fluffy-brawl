
import * as THREE from 'three';
import { groundHeight } from '../shared/stages.js';
import type { StageDefinition } from '../shared/stages.js';

type Point = { x: number; z: number };
export type AttackCueMode = 'empty' | 'ready' | 'swing' | 'follow';
export interface AttackCue {
  origin: Point;
  range: number;
  target?: Point & { radius: number };
  face?: number;
  mode: AttackCueMode;
}

const SIDES = 48;
const UNIT_X = Float32Array.from({ length: SIDES }, (_, i) => Math.sin(i * 2 * Math.PI / SIDES));
const UNIT_Z = Float32Array.from({ length: SIDES }, (_, i) => Math.cos(i * 2 * Math.PI / SIDES));
const ELEVATION = .057;

function material(color: number, opacity: number) {
  return new THREE.MeshBasicMaterial({ color, opacity, transparent: true, depthWrite: false,
    toneMapped: false, side: THREE.DoubleSide, forceSinglePass: true });
}

class RangeStripe {
  readonly geometry = new THREE.BufferGeometry();
  readonly points = new THREE.BufferAttribute(new Float32Array(SIDES * 6), 3).setUsage(THREE.DynamicDrawUsage);
  readonly view: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private x = Infinity;
  private z = Infinity;
  private r = -1;

  private readonly width: number;
  private readonly elevation: number;

  constructor(color: number, opacity: number, width: number, elevation: number) {
    this.width = width;
    this.elevation = elevation;
    this.geometry.setAttribute('position', this.points);
    const indices = new Uint16Array(SIDES * 6);
    for (let i = 0; i < SIDES; i++) {
      const a = 2 * i, b = 2 * ((i + 1) % SIDES), j = 6 * i;
      indices[j] = a; indices[j + 1] = a + 1; indices[j + 2] = b;
      indices[j + 3] = b; indices[j + 4] = a + 1; indices[j + 5] = b + 1;
    }
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.view = new THREE.Mesh(this.geometry, material(color, opacity));
    this.view.frustumCulled = false;
  }

  place(stage: StageDefinition, x: number, z: number, radius: number) {
    if (radius === this.r && Math.abs(this.x - x) < .018 && Math.abs(this.z - z) < .018) return;
    this.x = x; this.z = z; this.r = radius;
    const inner = Math.max(.02, radius - this.width / 2);
    const outer = radius + this.width / 2;
    for (let i = 0; i < SIDES; i++) {
      const dx = UNIT_X[i], dz = UNIT_Z[i];
      const a = x + inner * dx, b = z + inner * dz;
      const c = x + outer * dx, d = z + outer * dz;
      this.points.setXYZ(i * 2, a, groundHeight(stage, a, b) + this.elevation, b);
      this.points.setXYZ(i * 2 + 1, c, groundHeight(stage, c, d) + this.elevation, d);
    }
    this.points.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.view.material.dispose();
  }
}

// Reticles are local and use three pooled meshes at most. An idle frame never
// allocates geometry, and the outlines follow the same terrain surface as feet.
export class BasicAttackGuide {
  readonly group = new THREE.Group();
  private readonly range = new RangeStripe(0xb2cee5, .27, .060, ELEVATION);
  private readonly focus = new RangeStripe(0x8ff9df, .66, .077, ELEVATION + .015);
  private readonly headingGeometry = new THREE.BufferGeometry();
  private readonly headingPoints = new THREE.BufferAttribute(new Float32Array(21), 3).setUsage(THREE.DynamicDrawUsage);
  private readonly heading = new THREE.Mesh(this.headingGeometry, material(0x92f0e1, .57));
  private oldMode: AttackCueMode | null = null;
  private warmed = false;
  private hx = Infinity;
  private hz = Infinity;
  private hface = Infinity;
  private hr = -1;

  constructor() {
    this.group.name = 'basic-attack-guide';
    this.range.view.name = 'basic-attack-range';
    this.focus.view.name = 'basic-attack-focus';
    this.heading.name = 'basic-attack-heading';
    this.heading.frustumCulled = false;
    this.headingGeometry.setAttribute('position', this.headingPoints);
    this.headingGeometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6]);
    this.group.add(this.range.view, this.focus.view, this.heading);
    this.group.visible = false;
  }

  warm(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, scene: THREE.Scene): boolean {
    if (this.warmed) return false;
    this.warmed = true;
    // All three guides share the same program, including the flags that affect
    // compilation. Warm a sample during countdown, not on the first strike.
    const sample = new THREE.Mesh(this.range.geometry, this.range.view.material);
    try {
      void renderer.compileAsync(sample, camera, scene).catch(() => {});
    } catch { /* A device without compileAsync renders the guide normally. */ }
    return true;
  }

  update(stage: StageDefinition, cue: AttackCue | null) {
    this.group.visible = !!cue;
    if (!cue) return;
    this.group.userData.mode = cue.mode;
    this.range.view.userData.radius = cue.range;
    this.range.place(stage, cue.origin.x, cue.origin.z, cue.range);
    if (this.oldMode !== cue.mode) {
      this.oldMode = cue.mode;
      const committed = cue.mode === 'swing';
      const follow = cue.mode === 'follow';
      const ready = cue.mode === 'ready';
      this.range.view.material.color.setHex(committed ? 0xaee9ff : 0xb2cfdf);
      this.range.view.material.opacity = committed ? .62 : ready ? .48 : .27;
      const color = committed || follow ? 0xffd77f : 0x8ff9df;
      this.focus.view.material.color.setHex(color);
      this.focus.view.material.opacity = committed || follow ? .91 : .66;
      this.heading.material.color.setHex(color);
      this.heading.material.opacity = committed || follow ? .86 : .54;
    }
    this.focus.view.visible = !!cue.target;
    if (cue.target) this.focus.place(stage, cue.target.x, cue.target.z, cue.target.radius + .11);
    const angle = cue.face;
    this.heading.visible = angle !== undefined;
    if (angle === undefined) return;
    const { x, z } = cue.origin;
    if (this.hr === cue.range && Math.abs(this.hx - x) < .021 && Math.abs(this.hz - z) < .021 &&
        Math.abs(Math.sin((this.hface - angle) * .5)) < .024) return;
    this.hx = x; this.hz = z; this.hface = angle; this.hr = cue.range;
    const dx = Math.sin(angle), dz = Math.cos(angle);
    const p = cue.range;
    this.point(stage,0,x,z,dx,dz,p*.48,-.025);
    this.point(stage,1,x,z,dx,dz,p*.48,.025);
    this.point(stage,2,x,z,dx,dz,p*.70,.031);
    this.point(stage,3,x,z,dx,dz,p*.70,-.031);
    this.point(stage,4,x,z,dx,dz,p*.69,-.107);
    this.point(stage,5,x,z,dx,dz,p*.89,0);
    this.point(stage,6,x,z,dx,dz,p*.69,.107);
    this.headingPoints.needsUpdate = true;
  }

  private point(stage: StageDefinition, i: number, x: number, z: number, dx: number, dz: number, len: number, width: number) {
    const px = x + dx * len + dz * width;
    const pz = z + dz * len - dx * width;
    this.headingPoints.setXYZ(i, px, groundHeight(stage, px, pz) + ELEVATION + .019, pz);
  }

  dispose() {
    this.group.removeFromParent();
    this.range.dispose();
    this.focus.dispose();
    this.headingGeometry.dispose();
    this.heading.material.dispose();
  }
}
