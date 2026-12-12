import * as THREE from 'three';
import type { CharId } from '../shared/types.js';

type Point = readonly [number, number, number];
type Curve = (t: number) => Point;
type Palette = readonly [number, number, number];
const GOLD: Palette = [0xff5255, 0xffad28, 0xfff6af];
const SKY: Palette = [0x1975e3, 0x34dcff, 0xe2ffff];
const COFFEE: Palette = [0x8a371e, 0xff8d37, 0xffecab];
const GALE: Palette = [0x0879bd, 0x19efc9, 0xdffff8];
const NEON: Palette = [0xb327bb, 0xff63be, 0xffedf5];
const TAU = Math.PI * 2;
const cache = new Map<string, THREE.BufferGeometry>();

/** Ribbons share one indexed, vertex-coloured surface per move. Local +Z is forward. */
function skillGeometry(skill: string, alt: boolean) {
  const key = alt ? skill + ':alt' : skill;
  const existing = cache.get(key);
  if (existing) return existing;
  const points: number[] = [], colors: number[] = [], indices: number[] = [];
  function ribbon(path: Curve, width: number, palette: Palette, vertical = false, steps = 16) {
    const start = points.length / 3;
    const [tail, middle, edge] = palette.map(c => new THREE.Color(c));
    const tint = new THREE.Color();
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const [x,y,z] = path(t);
      const [ax,,az] = path(Math.max(0, t - .01));
      const [bx,,bz] = path(Math.min(1, t + .01));
      const length = Math.hypot(bx - ax, bz - az) || 1;
      const w = width * Math.sin(t * Math.PI) ** .7;
      const nx = vertical ? 0 : (bz - az) / length;
      const nz = vertical ? 0 : (ax - bx) / length;
      tint.copy(tail).lerp(middle, t);
      for (let side = 0; side < 3; side++) {
        const offset = w * (side === 0 ? -.5 : side === 1 ? .22 : .5);
        points.push(x + nx * offset, y + (vertical ? offset : 0), z + nz * offset);
        const c = side === 2 ? edge : tint;
        colors.push(c.r, c.g, c.b, side === 0 ? .16 : .98);
        if (i && side) {
          const n = start + i * 3 + side;
          indices.push(n-4, n-3, n, n-4, n, n-1);
        }
      }
    }
  }

  switch (skill) {
    case 'support_relay_shield':
      // The two halves close around the partners, leaving their faces clear.
      for (const side of [-1,1]) {
        ribbon(t => [side*1.27*Math.sin(t*Math.PI), .31+.54*Math.sin(t*Math.PI),
          .91*Math.cos(t*Math.PI)], .27, side < 0 ? SKY : GOLD, true, 24);
      }
      break;
    case 'support_desk_cleanse':
      for (let i = 0; i < 3; i++) {
        const angle = i*TAU/3;
        ribbon(t => [(.52+.33*t)*Math.cos(angle+t*2), .09+1.25*t,
          (.52+.33*t)*Math.sin(angle+t*2)], .16, GALE);
      }
      break;
    case 'support_light_step':
      for (const side of [-1,1]) for (const row of [0,1]) {
        ribbon(t => [side*(.23+.24*t), .09+.13*row+.23*t*t, .36-.55*row-t],
          .13, row ? SKY : GALE, true);
      }
      break;
    case 'duo_s1': // Forward shoulder rush, or a braced guard in front of the pair.
      for (const side of [-1, 1]) {
        ribbon(t => [side * (.74 - .48 * t), .19 + .54 * t, -.76 + 1.76 * t], .19, side < 0 ? GOLD : SKY);
        ribbon(t => [side * (.86 - .53 * t), .20 + .23 * t, -.42 + 1.3 * t], .063, GOLD);
      }
      if (alt) ribbon(t => [1.5*t-.75, .59, 1.02-.42*(2*t-1)**2], .48, SKY, true);
      break;
    case 'duo_s2':
      for (const side of [-1,1]) {
        ribbon(t => [side * (.16 + .38 * Math.sin(Math.PI*t)), .59 + .35*t, .15 + 1.37*t], .125, alt ? SKY : GOLD);
      }
      if (alt) ribbon(t => [.59 * Math.cos(t*Math.PI), .8, .58 + .64*Math.sin(t*Math.PI)], .09, GOLD);
      break;
    case 'duo_s3':
      for (const side of [-1,1]) for (let claw = 0; claw < 3; claw++) {
        ribbon(t => [side*(.18+.145*claw+.22*t), .1 + (alt ? 1.1 : .87)*t*t, -.58 + 1.74*t],
          claw === 1 ? .135 : .078, side < 0 ? SKY : GOLD);
      }
      break;
    case 'duo_ult':
      for (const side of [-1,1]) {
        ribbon(t => [side * (.63 + t) * Math.cos(TAU*t), .09 + t*1.58,
          side * (.63 + t) * Math.sin(TAU*t)], .32, side < 0 ? SKY : GOLD, false, 32);
      }
      break;
    case 'office_s1':
      for (let i = 0; i < 3; i++) {
        const angle = i * TAU / 3;
        const r = alt ? 1.19 : 1.44;
        ribbon(t => [r*Math.cos(angle+1.94*t), .34+.27*t, r*Math.sin(angle+1.94*t)], .27, COFFEE);
        ribbon(t => [(r-.21)*Math.cos(angle+1.7*t), .48, (r-.21)*Math.sin(angle+1.7*t)], .066, GOLD);
      }
      break;
    case 'office_s2':
      for (let lane = -2; lane <= 2; lane++) {
        ribbon(t => [lane*(.045+.31*t), .77+.34*Math.sin(t*Math.PI)-.52*t, .32+t*(1.29-.17*Math.abs(lane))],
          lane === 0 ? .26 : .14, alt ? GOLD : COFFEE);
      }
      break;
    case 'office_s3':
      for (const side of [-1,1]) {
        ribbon(t => [side*(.16+.39*t), .67+.78*t, .28+.69*t], .17, alt ? GOLD : COFFEE);
        ribbon(t => [side*(.13+.16*t), .76+.82*t, .36+.69*t], .085, COFFEE);
      }
      break;
    case 'office_ult':
      for (const side of [-1,1]) {
        ribbon(t => [side*(.24+.38*t), .56+.14*t, -2.36+2.7*t], .52, GOLD, true);
        ribbon(t => [side*(.43+.38*t), .23, -1.9+2.52*t], .21, COFFEE);
      }
      break;
    case 'girl_s1':
      for (const side of [-1,1]) {
        ribbon(t => [side*(.52-.38*t)+ (alt ? .51*Math.sin(t*Math.PI) : 0), .095+.14*t, -1.38+2.3*t], .2, GALE);
      }
      break;
    case 'girl_s2':
      for (const r of [1.12, 1.37]) {
        ribbon(t => [r*Math.cos(.11+2.92*t), alt ? .3+.14*t : 1.64-1.28*t,
          .17+r*Math.sin(.11+2.92*t)], r > 1.2 ? .28 : .088, alt ? NEON : GALE, !alt, 24);
      }
      break;
    case 'girl_s3':
      for (const side of [-1,1]) {
        ribbon(t => [side*.49*Math.sin(t*3.95), .12+1.79*t, .31+.88*Math.sin(t*2.65)],
          side < 0 ? .21 : .13, alt && side > 0 ? NEON : GALE, false, 22);
      }
      break;
    case 'girl_ult':
      for (const side of [-1,1]) {
        ribbon(t => [side*(2*t-1)*1.14, .25+1.12*t, .1+1.13*Math.sin(t*Math.PI)], .22, side < 0 ? NEON : GALE, true);
      }
      break;
    default: return;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  cache.set(key, geometry);
  return geometry;
}

/** One reusable mesh per actor. Sampling the displayed cast clock also handles pauses and missed frames. */
export class SkillTrail {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;

  constructor(charId: CharId) {
    this.mesh = new THREE.Mesh(skillGeometry(charId + '_s1', false), new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    }));
    this.mesh.name = 'skill-trail';
    this.mesh.renderOrder = 3;
    this.mesh.visible = false;
  }

  update(skill: string, alt: boolean, age: number, beat: number, scale: number) {
    const ultimate = skill.endsWith('_ult');
    const time = age / (ultimate ? 7 : 6);
    const shape = time >= 0 && time < 1 ? skillGeometry(skill, alt) : undefined;
    this.mesh.visible = !!shape;
    if (!shape) return;
    this.mesh.geometry = shape;
    const size = (.86 + .23 * (1 - (1-time)**3)) / scale;
    this.mesh.scale.set((beat % 2 ? -1 : 1)*size, size, size);
    this.mesh.rotation.y = skill === 'duo_ult' || skill === 'office_s1' ? -time * 1.85 - beat * .74 : 0;
    if (skill === 'support_desk_cleanse') this.mesh.rotation.y = time * 1.25;
    this.mesh.material.opacity = .96 * (1 - time*time);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.material.dispose();
  }
}
