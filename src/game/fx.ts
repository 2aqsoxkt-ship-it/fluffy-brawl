import * as THREE from 'three';
import { radialTexture, glowSprite } from './assets.js';
import type { CharId } from '../shared/types.js';
import { DECOR, DecorParticles } from './decor-particles.js';

export type CombatTraceKind = 'swing' | 'hit' | 'guard' | 'whiff' | 'damage' | 'ultimate';

export interface CombatTrace {
  charId: CharId;
  kind: CombatTraceKind;
  position: THREE.Vector3;
  /** atan2(x, z), matching a fighter's +Z-facing model. */
  face: number;
  heavy?: boolean;
}

interface Item {
  obj: THREE.Object3D;
  t: number;
  dur: number;
  tick: (obj: THREE.Object3D, k: number, dt: number) => void;
  onEnd?: () => void;
}

const shared = {
  quad: new THREE.PlaneGeometry(1, 1),
  ring: new THREE.RingGeometry(0.4, 0.62, 32, 1),
  sphere: new THREE.SphereGeometry(0.22, 8, 6),
};

type TracePoint = readonly [x: number, y: number, z: number];
interface Ribbon { path: TracePoint[]; width: number; tapered?: boolean; dashed?: boolean }

const traceGeometry = new Map<string, THREE.BufferGeometry>();
const traceColours: Record<CharId, number> = { duo: 0xffdc80, office: 0xffa761, girl: 0x9af5ff };
type EffectSurface = 'flat' | 'additive' | 'beam';
const MATERIAL_IDLE_LIMIT: Record<EffectSurface, number> = { flat: 12, additive: 10, beam: 4 };
const WARM_SURFACES = ['trace', 'flat', 'additive', 'beam'] as const;
const TRACE_SPEC: Record<CombatTraceKind, { seconds: number; opacity: number; scale: number }> = {
  swing: { seconds: .17, opacity: .42, scale: .84 },
  hit: { seconds: .30, opacity: .91, scale: 1.02 },
  guard: { seconds: .32, opacity: .83, scale: .95 },
  whiff: { seconds: .23, opacity: .60, scale: .96 },
  damage: { seconds: .30, opacity: .82, scale: .92 },
  ultimate: { seconds: .50, opacity: .91, scale: 1.95 },
};

function arcPoints(x: number, z: number, r: number, from: number, to: number, count: number, lift = .08): TracePoint[] {
  return Array.from({ length: count + 1 }, (_, i) => {
    const k = i / count;
    const a = from + (to - from) * k;
    return [x + Math.cos(a) * r, .025 + Math.sin(k * Math.PI) * lift, z + Math.sin(a) * r];
  });
}

function stroke(path: TracePoint[], width: number, tapered = false): Ribbon { return { path, width, tapered }; }

function combatRibbons(charId: CharId, kind: CombatTraceKind): Ribbon[] {
  const officeLead = () => stroke([[-1.02,.03,.16],[-.56,.12,.66],[-.20,.16,.59],[.17,.12,.99],[.72,.05,.77],[1.04,.02,.42]], .096);
  let motif: Ribbon[];
  if (charId === 'duo') {
    // Offset loops and short claw ends: reads as two paws, rather than one generic swipe.
    motif = [
      stroke(arcPoints(-.43,.03,.62,.18,2.87,12,.09),.129,true),
      stroke(arcPoints(.43,-.08,.62,.27,3.07,12,.12),.119,true),
      stroke(arcPoints(-.48,.11,.46,.53,2.61,8,.18),.042,true),
      stroke(arcPoints(.46,.01,.45,.41,2.68,8,.20),.040,true),
    ];
  } else if (charId === 'office') {
    motif = [
      officeLead(),
      stroke([[-.82,.025,.06],[-.48,.08,.42],[-.11,.11,.34],[.25,.09,.77],[.68,.025,.58]], .047),
      stroke([[-.79,.13,.44],[-.50,.15,.77],[-.22,.16,.71]], .063),
    ];
  } else {
    motif = [
      stroke(arcPoints(0,-.12,1.17,.06,3.04,21,.12),.186,true),
      stroke(arcPoints(.09,-.14,.92,.22,2.58,15,.185),.068,true),
      stroke(arcPoints(.04,-.05,.72,.26,2.02,10,.25),.028,true),
    ];
  }
  if (kind === 'swing') return motif.slice(0, 2).map(r => ({ ...r, width: r.width * .41 }));
  if (kind === 'whiff') return motif.slice(0, 3).map(r => ({ ...r, dashed: true, width: r.width * .73 }));
  if (kind === 'guard') {
    const shield: TracePoint[] = [
      [-.52,.05,.37],[-.67,.18,.65],[-.34,.28,.88],[0,.34,.99],[.34,.28,.88],[.67,.18,.65],[.52,.05,.37],
    ];
    return [stroke(shield,.096), ...motif.slice(0, 2).map(r => ({ ...r, width: r.width * .57 }))];
  }
  if (kind === 'damage' || kind === 'hit') {
    motif.push(
      stroke([[-.13,.06,.33],[-.49,.20,.74]],.052,true),
      stroke([[.16,.04,.40],[.45,.22,.91]],.059,true),
    );
  }
  if (kind === 'ultimate') {
    motif.push(stroke(arcPoints(0,-.05,1.26,.11,3.06,19,.16),.061,true));
  }
  return motif;
}

function geometryForTrace(charId: CharId, kind: CombatTraceKind) {
  const key = charId + ':' + kind;
  const existing = traceGeometry.get(key);
  if (existing) return existing;
  const positions: number[] = [];
  for (const { path, width, tapered, dashed } of combatRibbons(charId, kind)) {
    for (let i = 0; i + 1 < path.length; i += 1) {
      if (dashed && i % 4 === 2) continue;
      const a = path[i], b = path[i + 1];
      const dx = b[0] - a[0], dz = b[2] - a[2];
      const len = Math.hypot(dx, dz);
      if (len < 1e-5) continue;
      const nx = -dz / len, nz = dx / len;
      const aw = width * (tapered ? .18 + .82 * Math.sin(Math.PI * i / (path.length - 1)) : 1) * .5;
      const bw = width * (tapered ? .18 + .82 * Math.sin(Math.PI * (i + 1) / (path.length - 1)) : 1) * .5;
      const l = [a[0] + nx * aw, a[1], a[2] + nz * aw];
      const r = [a[0] - nx * aw, a[1], a[2] - nz * aw];
      const lt = [b[0] + nx * bw, b[1], b[2] + nz * bw];
      const rt = [b[0] - nx * bw, b[1], b[2] - nz * bw];
      positions.push(...l, ...r, ...lt, ...r, ...rt, ...lt);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  // Match the arena's existing unlit ribbon program. The basic shader does not
  // read these normals without an env map or skinning, so the traces look the same.
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  traceGeometry.set(key, geo);
  return geo;
}

export class Fx {
  group = new THREE.Group();
  private items: Item[] = [];
  private readonly idleGlows: THREE.Sprite[] = [];
  private readonly idleMaterials: Record<EffectSurface, THREE.MeshBasicMaterial[]> = { flat: [], additive: [], beam: [] };
  private warmStep = 0;
  private readonly warningDisposers = new Set<() => void>();
  private trailTimer = 0;
  private density = 1;
  private decor: DecorParticles | null = null;

  private get particleBatch() {
    if (!this.decor) {
      this.decor = new DecorParticles(radialTexture());
      this.group.add(this.decor.mesh);
    }
    return this.decor;
  }

  private borrowMaterial(kind: EffectSurface, color: number, opacity: number): THREE.MeshBasicMaterial {
    const material = this.idleMaterials[kind].pop() ?? new THREE.MeshBasicMaterial({
      transparent: true,
      side: THREE.DoubleSide,
      forceSinglePass: kind !== 'beam',
      depthWrite: false,
      blending: kind === 'flat' ? THREE.NormalBlending : THREE.AdditiveBlending,
    });
    material.color.setHex(color);
    material.opacity = opacity;
    return material;
  }

  private returnMaterial(kind: EffectSurface, material: THREE.MeshBasicMaterial) {
    const idle = this.idleMaterials[kind];
    if (idle.length < MATERIAL_IDLE_LIMIT[kind]) idle.push(material);
    else material.dispose();
  }

  /**
   * One existing effect program per countdown draw. Detached renderable
   * prototypes warm the real material pools, without showing anything.
   */
  warmNext(renderer: Pick<THREE.WebGLRenderer, 'compileAsync' | 'initTexture'>, camera: THREE.Camera, scene: THREE.Scene) {
    if (this.warmStep > WARM_SURFACES.length) return false;
    const kind = WARM_SURFACES[this.warmStep++];
    let object: THREE.Object3D;
    try {
      if (kind) {
        // Warm the authored ribbon geometry as well as a planar warning ring.
        const surface = kind === 'trace' ? 'flat' : kind;
        const material = this.borrowMaterial(surface, 0xffffff, 1);
        object = new THREE.Mesh(kind === 'trace' ? geometryForTrace('office', 'swing') : shared.ring, material);
        this.returnMaterial(surface, material);
      } else {
        renderer.initTexture(radialTexture());
        object = this.particleBatch.mesh;
      }
      void renderer.compileAsync(object, camera, scene).catch(() => { /* Normal drawing still works. */ });
    } catch {
      // Rendering remains the fallback if a driver rejects early preparation.
    }
    return true;
  }

  /** Decorative particles only. Hit traces, warnings, rings and objectives remain visible. */
  setParticleDensity(value: number) {
    this.density = Math.max(.2, Math.min(1, value));
  }

  private particles(n: number) {
    return Math.max(1, Math.round(n * this.density));
  }

  add(obj: THREE.Object3D, dur: number, tick: Item['tick'], onEnd?: () => void) {
    this.group.add(obj);
    this.items.push({ obj, t: 0, dur, tick, onEnd });
    if (this.items.length > 90) {
      const old = this.items.shift();
      if (old) this.kill(old);
    }
  }

  private kill(it: Item) {
    it.obj.removeFromParent();
    it.onEnd?.();
  }

  update(dt: number) {
    this.decor?.update(dt);
    for (let i = this.items.length - 1; i >= 0; i -= 1) {
      const it = this.items[i];
      it.t += dt;
      const k = Math.min(1, it.t / it.dur);
      it.tick(it.obj, k, dt);
      if (k >= 1) {
        this.kill(it);
        this.items.splice(i, 1);
      }
      void i;
    }
  }

  clear() {
    for (const it of this.items) this.kill(it);
    this.items.length = 0;
    this.decor?.clear();
  }

  dispose() {
    for (const dispose of this.warningDisposers) dispose();
    this.clear();
    for (const glow of this.idleGlows) glow.material.dispose();
    this.idleGlows.length = 0;
    for (const idle of Object.values(this.idleMaterials)) {
      for (const material of idle) material.dispose();
      idle.length = 0;
    }
    this.decor?.dispose();
    this.decor = null;
  }

  /** Keeps the supplied world height on ramps, ledges, jump hits and launches. */
  combatTrace({ charId, kind, position, face, heavy = false }: CombatTrace): THREE.Group {
    const look = TRACE_SPEC[kind];
    const color = kind === 'swing' ? 0xd3e1e9 : kind === 'guard' ? 0xa6e3ff
      : kind === 'whiff' ? 0xbcc8da : kind === 'damage' ? 0xff8e72 : traceColours[charId];
    const mat = this.borrowMaterial('flat', color, look.opacity);
    const mesh = new THREE.Mesh(geometryForTrace(charId, kind), mat);
    mesh.renderOrder = 4;
    const group = new THREE.Group();
    group.name = `combat-trace/${charId}/${kind}`;
    group.position.copy(position);
    group.rotation.y = Number.isFinite(face) ? face : 0;
    const baseScale = look.scale * (heavy ? 1.13 : 1);
    group.scale.setScalar(baseScale);
    group.add(mesh);
    this.add(group, look.seconds + (heavy ? .04 : 0), (o, k) => {
      o.scale.setScalar(baseScale * (1 + k * .19));
      mat.opacity = look.opacity * (1 - Math.max(0, (k - .21) / .79));
    }, () => this.returnMaterial('flat', mat));
    return group;
  }

  groundWarning(
    x: number, z: number, radius: number, color: number,
    floor: (x: number, z: number) => number, inside: (x: number, z: number) => boolean,
  ) {
    const group = new THREE.Group();
    group.name = 'office-s3/landing-warning';
    const make = (inner: number, outer: number, height: number, rows: number) => {
      const geo = new THREE.RingGeometry(inner, outer, 40, rows);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i += 1) {
        const px = p.getX(i) + x, pz = p.getY(i) + z;
        p.setXYZ(i, px, floor(px, pz) + height, pz);
      }
      const index = geo.index!;
      const keep: number[] = [];
      for (let i = 0; i < index.count; i += 3) {
        const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
        if (inside(p.getX(a), p.getZ(a)) && inside(p.getX(b), p.getZ(b)) && inside(p.getX(c), p.getZ(c))) {
          keep.push(a, b, c);
        }
      }
      geo.setIndex(keep);
      const mat = this.borrowMaterial('flat', color, 1);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.renderOrder = 3;
      group.add(mesh);
      return { geo, mat };
    };
    const fill = make(.015, radius, .035, 5);
    const edge = make(radius - .105, radius, .055, 1);
    this.group.add(group);
    const dispose = () => {
      if (!this.warningDisposers.delete(dispose)) return;
      group.removeFromParent();
      fill.geo.dispose();
      edge.geo.dispose();
      this.returnMaterial('flat', fill.mat);
      this.returnMaterial('flat', edge.mat);
    };
    this.warningDisposers.add(dispose);
    return {
      update: (progress: number) => {
        if (!this.warningDisposers.has(dispose)) return;
        const k = Math.max(0, Math.min(1, progress));
        fill.mat.opacity = .07 + k * .14;
        edge.mat.opacity = .60 + k * .31;
      },
      dispose,
    };
  }

  glow(pos: THREE.Vector3, color: number, size: number, dur = 0.25) {
    const s = this.idleGlows.pop() ?? glowSprite(color, size, 0.9);
    s.material.color.setHex(color);
    s.material.opacity = .9;
    s.scale.set(size, size, 1);
    s.position.copy(pos);
    this.add(s, dur, (o, k) => {
      const m = (o as THREE.Sprite).material as THREE.SpriteMaterial;
      m.opacity = (1 - k) * 0.9;
      o.scale.setScalar(size * (0.7 + k * 1.3));
    }, () => {
      if (this.idleGlows.length < 12) this.idleGlows.push(s);
      else s.material.dispose();
    });
  }

  hitSpark(pos: THREE.Vector3, color: number, heavy = false) {
    const n = this.particles(heavy ? 12 : 7);
    const batch = this.particleBatch;
    const kind = heavy ? DECOR.strongSpark : DECOR.spark;
    for (let i = 0; i < n; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const sp = (heavy ? 5 : 3.4) + Math.random() * 3;
      batch.emit(kind, pos.x, pos.y, pos.z, Math.cos(a) * sp, 1 + Math.random() * 4, Math.sin(a) * sp * 0.6,
        i % 3 === 0 ? 0xffffff : color);
    }
    this.glow(pos, 0xffffff, heavy ? 2.4 : 1.5, 0.16);
    this.ringShock(pos, heavy ? 1.5 : 0.9, 0xffffff, 0.22);
  }

  ringShock(pos: THREE.Vector3, size: number, color: number, dur = 0.36) {
    const mat = this.borrowMaterial('additive', color, .8);
    const m = new THREE.Mesh(shared.ring, mat);
    m.position.copy(pos);
    m.position.y = pos.y + .012; // Keep contact and terrain rings at their actual world level.
    m.rotation.x = -Math.PI / 2;
    m.scale.setScalar(size);
    this.add(
      m,
      dur,
      (o, k) => {
        (o as THREE.Mesh).scale.setScalar(size * (0.5 + k * 2.4));
        mat.opacity = (1 - k) * 0.7;
      },
      () => this.returnMaterial('additive', mat),
    );
  }

  slash(pos: THREE.Vector3, angle: number, color: number, radius = 1.5, dur = 0.2, wide = 100) {
    const geo = new THREE.RingGeometry(radius * 0.45, radius, 24, 1, -Math.PI / 2 - (wide * Math.PI) / 360, (wide * Math.PI) / 180);
    const mat = this.borrowMaterial('additive', color, .95);
    const m = new THREE.Mesh(geo, mat);
    m.position.copy(pos);
    m.position.y = 0.35;
    m.rotation.x = -Math.PI / 2 + 0.35;
    m.rotation.z = -angle;
    this.add(
      m,
      dur,
      (o, k) => {
        (o as THREE.Mesh).scale.setScalar(0.85 + k * 0.5);
        mat.opacity = (1 - k) * 0.9;
      },
      () => {
        geo.dispose();
        this.returnMaterial('additive', mat);
      },
    );
  }

  dust(pos: THREE.Vector3, color = 0xbfeaff, count = 6) {
    const batch = this.particleBatch;
    for (let i = 0, n = this.particles(count); i < n; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const sp = 1.2 + Math.random() * 1.8;
      batch.emit(DECOR.dust, pos.x, .06, pos.z, Math.cos(a) * sp, .5, Math.sin(a) * sp, color);
    }
  }

  auraBurst(pos: THREE.Vector3, color: number, radius = 2.4) {
    this.ringShock(pos, radius, color, 0.5);
    const batch = this.particleBatch;
    for (let i = 0, n = this.particles(16); i < n; i += 1) {
      const a = (i / n) * Math.PI * 2;
      const up = 1.5 + Math.random() * 3;
      batch.emit(DECOR.aura, pos.x, pos.y, pos.z, Math.cos(a) * 5, up, Math.sin(a) * 5, color);
    }
  }

  /** 冲刺残影 */
  trail(pos: THREE.Vector3, color: number) {
    this.particleBatch.emit(DECOR.trail, pos.x, pos.y + .35, pos.z, 0, 0, 0, color);
  }

  beam(from: THREE.Vector3, to: THREE.Vector3, color: number, dur = 0.4, width = 1.1) {
    const len = from.distanceTo(to);
    const geo = new THREE.CylinderGeometry(width * 0.4, width, len, 10, 1, true);
    const mat = this.borrowMaterial('beam', color, .9);
    const m = new THREE.Mesh(geo, mat);
    const mid = from.clone().add(to).multiplyScalar(0.5);
    m.position.copy(mid);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    this.add(m, dur, (o, k) => {
      mat.opacity = (1 - k) * 0.85;
      (o as THREE.Mesh).scale.set(1 + k * 0.6, 1, 1 + k * 0.6);
    }, () => {
      geo.dispose();
      this.returnMaterial('beam', mat);
    });
    this.glow(mid, color, width * 2.4, dur * 0.7);
  }

  coffeeZone(pos: THREE.Vector3, radius: number, dur: number) {
    const g = new THREE.CircleGeometry(radius, 40);
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    grad.addColorStop(0, 'rgba(96,52,22,0.95)');
    grad.addColorStop(0.7, 'rgba(70,36,14,0.8)');
    grad.addColorStop(1, 'rgba(50,24,8,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.8, depthWrite: false });
    const m = new THREE.Mesh(g, mat);
    m.rotation.x = -Math.PI / 2;
    m.position.set(pos.x, 0.05, pos.z);
    this.add(m, dur, (o, k) => {
      mat.opacity = k > 0.85 ? (1 - k) / 0.15 * 0.8 : 0.8;
      o.rotation.z += 0.002;
    }, () => {
      g.dispose();
      mat.map?.dispose();
      mat.dispose();
    });
    for (let i = 0, n = this.particles(10); i < n; i += 1) {
      const s = glowSprite(0xd8a06a, 0.5, 0.5);
      s.position.copy(pos).setY(0.1);
      s.position.x += (Math.random() - 0.5) * radius;
      s.position.z += (Math.random() - 0.5) * radius;
      this.add(s, 1.2 + Math.random(), (o, k) => {
        o.position.y = 0.1 + k * 1.1;
        (o as THREE.Sprite).material.opacity = (1 - k) * 0.35;
        o.scale.setScalar(0.5 * (1 + k));
      }, () => (s.material as THREE.SpriteMaterial).dispose());
    }
    void radialTexture;
  }
}
