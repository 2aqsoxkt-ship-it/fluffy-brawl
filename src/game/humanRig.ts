import * as THREE from 'three';
import type { LimbAnimInput } from './rig.js';

/**
 * Mixamo 标准人形骨架（mixamorig:* 命名与层级）+ 真实蒙皮权重求解。
 *
 * 取代原先「按高度 y 切段 + |x| 判左右」的空间近似权重——那种近似在无骨骼模型上
 * 能把四肢大致分对，但一旦子关节旋转就会把区域撕开（右臂被拉成「手垂到膝盖」）。
 *
 * 这里的做法：
 *  1. 骨骼按「比例解剖学」摆放，并可用实测包围盒做校正；
 *  2. 权重 = 顶点到骨段（capsule 轴）的距离，按骨半径归一后取衰减；
 *  3. 用网格拓扑做若干轮拉普拉斯平滑，让关节处的过渡自然、且只沿表面扩散
 *     （袖子和裤腿不连通，就不会把手臂权重糊到裤子上）；
 *  4. 骨架命名/层级与 Mixamo 一致，任何 Mixamo 动捕 clip 可直接 retarget 进来。
 */

export interface HumanBones {
  hips: THREE.Bone;
  spine: THREE.Bone;
  spine1: THREE.Bone;
  spine2: THREE.Bone;
  neck: THREE.Bone;
  head: THREE.Bone;
  shoulderL: THREE.Bone;
  upperArmL: THREE.Bone;
  foreArmL: THREE.Bone;
  handL: THREE.Bone;
  shoulderR: THREE.Bone;
  upperArmR: THREE.Bone;
  foreArmR: THREE.Bone;
  handR: THREE.Bone;
  upLegL: THREE.Bone;
  legL: THREE.Bone;
  footL: THREE.Bone;
  toeL: THREE.Bone;
  upLegR: THREE.Bone;
  legR: THREE.Bone;
  footR: THREE.Bone;
  toeR: THREE.Bone;
  all: THREE.Bone[];
}

interface BoneSpec {
  key: keyof Omit<HumanBones, 'all'>;
  name: string;
  parent: keyof Omit<HumanBones, 'all'> | null;
  /** 相对身高 H 的归一化坐标（x 左正、y 上、z 前正） */
  pos: [number, number, number];
  /** 骨段终点（用于权重计算），同样归一化 */
  tail: [number, number, number];
  /** 蒙皮影响半径（相对身高） */
  radius: number;
  /** 是否为形变骨（参与蒙皮） */
  deform?: boolean;
}

/**
 * 比例取自对 mobile_street_girl.glb 的逐层截面实测（1.65m 高）：
 * 肩 1.30 / 肘 1.02 / 腕 0.78 / 髋 0.86 / 膝 0.45 / 踝 0.085。
 */
const SPEC: BoneSpec[] = [
  { key: 'hips', name: 'Hips', parent: null, pos: [0, 0.5212, 0], tail: [0, 0.5818, 0], radius: 0.105, deform: true },
  { key: 'spine', name: 'Spine', parent: 'hips', pos: [0, 0.5818, 0], tail: [0, 0.6545, 0], radius: 0.1, deform: true },
  { key: 'spine1', name: 'Spine1', parent: 'spine', pos: [0, 0.6545, 0], tail: [0, 0.7273, 0], radius: 0.105, deform: true },
  { key: 'spine2', name: 'Spine2', parent: 'spine1', pos: [0, 0.7273, 0], tail: [0, 0.7879, 0], radius: 0.115, deform: true },
  { key: 'neck', name: 'Neck', parent: 'spine2', pos: [0, 0.7879, 0], tail: [0, 0.8485, 0], radius: 0.052, deform: true },
  { key: 'head', name: 'Head', parent: 'neck', pos: [0, 0.8485, 0], tail: [0, 0.9818, 0], radius: 0.115, deform: true },

  { key: 'shoulderL', name: 'LeftShoulder', parent: 'spine2', pos: [0.0273, 0.7879, 0], tail: [0.0818, 0.7848, 0], radius: 0.055, deform: true },
  { key: 'upperArmL', name: 'LeftArm', parent: 'shoulderL', pos: [0.0818, 0.7848, 0], tail: [0.0939, 0.6182, 0.006], radius: 0.055, deform: true },
  { key: 'foreArmL', name: 'LeftForeArm', parent: 'upperArmL', pos: [0.0939, 0.6182, 0.006], tail: [0.103, 0.4727, 0.012], radius: 0.045, deform: true },
  { key: 'handL', name: 'LeftHand', parent: 'foreArmL', pos: [0.103, 0.4727, 0.012], tail: [0.105, 0.4121, 0.014], radius: 0.029, deform: true },

  { key: 'shoulderR', name: 'RightShoulder', parent: 'spine2', pos: [-0.0273, 0.7879, 0], tail: [-0.0818, 0.7848, 0], radius: 0.055, deform: true },
  { key: 'upperArmR', name: 'RightArm', parent: 'shoulderR', pos: [-0.0818, 0.7848, 0], tail: [-0.0939, 0.6182, 0.006], radius: 0.055, deform: true },
  { key: 'foreArmR', name: 'RightForeArm', parent: 'upperArmR', pos: [-0.0939, 0.6182, 0.006], tail: [-0.103, 0.4727, 0.012], radius: 0.045, deform: true },
  { key: 'handR', name: 'RightHand', parent: 'foreArmR', pos: [-0.103, 0.4727, 0.012], tail: [-0.105, 0.4121, 0.014], radius: 0.029, deform: true },

  { key: 'upLegL', name: 'LeftUpLeg', parent: 'hips', pos: [0.0455, 0.5152, 0], tail: [0.0485, 0.2727, 0.002], radius: 0.075, deform: true },
  { key: 'legL', name: 'LeftLeg', parent: 'upLegL', pos: [0.0485, 0.2727, 0.002], tail: [0.0515, 0.0515, 0.004], radius: 0.062, deform: true },
  { key: 'footL', name: 'LeftFoot', parent: 'legL', pos: [0.0515, 0.0515, 0.004], tail: [0.0515, 0.017, 0.0606], radius: 0.055, deform: true },
  { key: 'toeL', name: 'LeftToeBase', parent: 'footL', pos: [0.0515, 0.017, 0.0606], tail: [0.0515, 0.014, 0.095], radius: 0.04, deform: true },

  { key: 'upLegR', name: 'RightUpLeg', parent: 'hips', pos: [-0.0455, 0.5152, 0], tail: [-0.0485, 0.2727, 0.002], radius: 0.075, deform: true },
  { key: 'legR', name: 'RightLeg', parent: 'upLegR', pos: [-0.0485, 0.2727, 0.002], tail: [-0.0515, 0.0515, 0.004], radius: 0.062, deform: true },
  { key: 'footR', name: 'RightFoot', parent: 'legR', pos: [-0.0515, 0.0515, 0.004], tail: [-0.0515, 0.017, 0.0606], radius: 0.055, deform: true },
  { key: 'toeR', name: 'RightToeBase', parent: 'footR', pos: [-0.0515, 0.017, 0.0606], tail: [-0.0515, 0.014, 0.095], radius: 0.04, deform: true },
];

/** 简化距离：点到线段 */
function distToSegment(px: number, py: number, pz: number, a: number[], b: number[]) {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const abz = b[2] - a[2];
  const apx = px - a[0];
  const apy = py - a[1];
  const apz = pz - a[2];
  const len2 = abx * abx + aby * aby + abz * abz;
  let t = len2 > 1e-9 ? (apx * abx + apy * aby + apz * abz) / len2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = apx - abx * t;
  const dy = apy - aby * t;
  const dz = apz - abz * t;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export interface Welded {
  /** 绑定几何的包围盒信息（归一化坐标用） */
  minY: number;
  s: number;
  cx: number;
  /** 每个原始顶点 -> 其所在「表面单元」编号（位置 + 朝向簇） */
  rep: Uint32Array;
  /** 表面单元总数 */
  uniqCount: number;
  ux: Float32Array;
  uy: Float32Array;
  uz: Float32Array;
  /** 单元 -> 位置编号（同位置、朝向相反的表面是不同单元） */
  posOf: Uint32Array;
  /** 位置 -> 该位置上的单元（CSR） */
  posStart: Uint32Array;
  posUnits: Uint32Array;
}

/**
 * 同位置两个顶点的法线点积低于此值，就判为「两块不同的表面在此贴合」。
 *
 * 取 -0.2（约 101°）而不是更高的阈值，是为了只切开真正背靠背的贴合面
 * （袖子里侧贴裤腿外侧、包体贴衣摆），而保留模型自身的硬边——硬边一旦被切开，
 * 表面就退回「一片片各吸一根骨」的老问题。
 */
const SHEET_DOT = -0.2;

/** 跨表面通道的等效距离（相对身高）。足够大，测地距离不会借此泄漏到别的肢体。 */
export const SHEET_PENALTY = 0.15;

/**
 * 按位置焊接顶点，并把「位置相同但朝向相反」的顶点拆成不同表面单元。
 *
 * 这个模型的 glb 是未焊接导出（17861 顶点只有 6306 个唯一位置，按索引分成 2625 块），
 * 必须先焊接才能沿表面扩散权重。但纯按位置焊接会把贴身的两块表面（袖子/裤腿、
 * 挎包/衣摆）焊成一个节点，测地距离会顺着这些贴合点漏到别的肢体上——
 * 实测「左指尖 → 左脚踝」的表面路径只有 0.425H，手臂骨因此能带动整条裤腿。
 */
function weldPositions(geo: THREE.BufferGeometry): Welded {
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const pos = geo.getAttribute('position');
  const nor = geo.getAttribute('normal');
  const count = pos.count;

  const posMap = new Map<string, number>();
  const clusters = new Map<number, { n: number[]; unit: number }[]>();
  const ux: number[] = [];
  const uy: number[] = [];
  const uz: number[] = [];
  const posOf: number[] = [];
  const rep = new Uint32Array(count);

  for (let i = 0; i < count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
    let pid = posMap.get(key);
    if (pid === undefined) {
      pid = posMap.size;
      posMap.set(key, pid);
      clusters.set(pid, []);
    }
    const list = clusters.get(pid)!;
    let unit = -1;
    if (nor) {
      const nx = nor.getX(i);
      const ny = nor.getY(i);
      const nz = nor.getZ(i);
      for (const c of list) {
        if (c.n[0] * nx + c.n[1] * ny + c.n[2] * nz > SHEET_DOT) {
          unit = c.unit;
          break;
        }
      }
      if (unit < 0) {
        unit = ux.length;
        ux.push(x);
        uy.push(y);
        uz.push(z);
        posOf.push(pid);
        list.push({ n: [nx, ny, nz], unit });
      }
    } else if (list.length) {
      unit = list[0].unit;
    } else {
      unit = ux.length;
      ux.push(x);
      uy.push(y);
      uz.push(z);
      posOf.push(pid);
      list.push({ n: [0, 1, 0], unit });
    }
    rep[i] = unit;
  }

  // 位置 -> 单元（CSR）
  const posCount = posMap.size;
  const posStart = new Uint32Array(posCount + 1);
  for (const u of posOf) posStart[u + 1] += 1;
  for (let i = 0; i < posCount; i += 1) posStart[i + 1] += posStart[i];
  const posUnits = new Uint32Array(posOf.length);
  const cursor = posStart.slice(0, posCount);
  for (let u = 0; u < posOf.length; u += 1) {
    posUnits[cursor[posOf[u]]] = u;
    cursor[posOf[u]] += 1;
  }

  return {
    minY: bb.min.y,
    s: Math.max(0.4, bb.max.y - bb.min.y),
    cx: (bb.min.x + bb.max.x) / 2,
    rep,
    uniqCount: ux.length,
    ux: Float32Array.from(ux),
    uy: Float32Array.from(uy),
    uz: Float32Array.from(uz),
    posOf: Uint32Array.from(posOf),
    posStart,
    posUnits,
  };
}

/**
 * 表面单元的邻接表：三角形边按单元重建；同位置的不同表面之间只留一条
 * 带惩罚的通道（等效距离 SHEET_PENALTY × 身高），测地距离不会借此泄漏。
 */
function buildWeldedAdjacency(
  index: ArrayLike<number> | null,
  weld: Welded,
  penalty: number,
): WeightedAdjacency {
  const { rep, uniqCount, ux, uy, uz, posStart, posUnits } = weld;
  if (!index) {
    return { start: new Uint32Array(uniqCount + 1), list: new Uint32Array(0), weight: new Float32Array(0) };
  }
  const ea: number[] = [];
  const eb: number[] = [];
  const ew: number[] = [];
  const seen = new Set<number>();
  const len = (a: number, b: number) => {
    const dx = ux[a] - ux[b];
    const dy = uy[a] - uy[b];
    const dz = uz[a] - uz[b];
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  };
  for (let i = 0; i < index.length; i += 3) {
    const a = rep[index[i]];
    const b = rep[index[i + 1]];
    const c = rep[index[i + 2]];
    for (const [p0, p1] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      if (p0 === p1) continue;
      const lo = p0 < p1 ? p0 : p1;
      const hi = p0 < p1 ? p1 : p0;
      const key = lo * uniqCount + hi;
      if (seen.has(key)) continue;
      seen.add(key);
      ea.push(lo);
      eb.push(hi);
      ew.push(len(lo, hi));
    }
  }
  // 同位置不同表面之间的惩罚通道
  for (let p = 0; p + 1 < posStart.length; p += 1) {
    const from = posStart[p];
    const to = posStart[p + 1];
    for (let a = from; a < to; a += 1) {
      for (let b = a + 1; b < to; b += 1) {
        const lo = posUnits[a];
        const hi = posUnits[b];
        const key = lo * uniqCount + hi;
        if (seen.has(key)) continue;
        seen.add(key);
        ea.push(lo);
        eb.push(hi);
        ew.push(penalty);
      }
    }
  }

  const deg = new Uint32Array(uniqCount);
  for (let i = 0; i < ea.length; i += 1) {
    deg[ea[i]] += 1;
    deg[eb[i]] += 1;
  }
  const start = new Uint32Array(uniqCount + 1);
  let acc = 0;
  for (let i = 0; i < uniqCount; i += 1) {
    start[i] = acc;
    acc += deg[i];
  }
  start[uniqCount] = acc;
  const list = new Uint32Array(acc);
  const weight = new Float32Array(acc);
  const cur = start.slice(0, uniqCount);
  for (let i = 0; i < ea.length; i += 1) {
    const a = ea[i];
    const b = eb[i];
    list[cur[a]] = b;
    weight[cur[a]] = ew[i];
    cur[a] += 1;
    list[cur[b]] = a;
    weight[cur[b]] = ew[i];
    cur[b] += 1;
  }
  return { start, list, weight };
}

interface Components {
  count: number;
  /** 每个唯一位置所属组件编号 */
  id: Int32Array;
  members: number[][];
}

/** 在焊接后的图上做连通块标记 */
function labelComponents(adj: WeightedAdjacency, uniqCount: number): Components {
  const id = new Int32Array(uniqCount).fill(-1);
  const members: number[][] = [];
  const stack: number[] = [];
  for (let i = 0; i < uniqCount; i += 1) {
    if (id[i] !== -1) continue;
    const cid = members.length;
    const list: number[] = [];
    stack.length = 0;
    stack.push(i);
    id[i] = cid;
    while (stack.length) {
      const v = stack.pop()!;
      list.push(v);
      for (let k = adj.start[v]; k < adj.start[v + 1]; k += 1) {
        const n = adj.list[k];
        if (id[n] !== -1) continue;
        id[n] = cid;
        stack.push(n);
      }
    }
    members.push(list);
  }
  return { count: members.length, id, members };
}

/**
 * 把所有骨骼权重都为 0 的点，按「邻居平均」向外扩散填充。
 * 只在这些点真的够不到任何骨骼时才会用到（模型缝隙里的补面、内衬）。
 */
function fillUnweighted(raw: Float32Array, adj: WeightedAdjacency, uniqCount: number, nb: number) {
  const sumOf = (i: number) => {
    let t = 0;
    for (let b = 0; b < nb; b += 1) t += raw[i * nb + b];
    return t;
  };
  const pending: number[] = [];
  for (let i = 0; i < uniqCount; i += 1) if (sumOf(i) <= 1e-8) pending.push(i);
  for (let round = 0; round < 24 && pending.length; round += 1) {
    const still: number[] = [];
    for (const i of pending) {
      const from = adj.start[i];
      const to = adj.start[i + 1];
      let sum = 0;
      for (let b = 0; b < nb; b += 1) raw[i * nb + b] = 0;
      for (let k = from; k < to; k += 1) {
        const n = adj.list[k];
        sum += sumOf(n);
      }
      if (sum <= 1e-8) {
        still.push(i);
        continue;
      }
      for (let k = from; k < to; k += 1) {
        const n = adj.list[k];
        const w = sumOf(n);
        if (w <= 1e-8) continue;
        for (let b = 0; b < nb; b += 1) raw[i * nb + b] += raw[n * nb + b] / w;
      }
      const norm = sumOf(i);
      for (let b = 0; b < nb; b += 1) raw[i * nb + b] /= norm;
    }
    pending.length = 0;
    pending.push(...still);
  }
}

export interface WeightedAdjacency {
  start: Uint32Array;
  list: Uint32Array;
  /** 每条边的实际长度（测地距离用） */
  weight: Float32Array;
}

/** 测地距离用的二叉小顶堆（复用同一块内存，避免每次 new） */
class MinHeap {
  d: Float32Array;
  v: Int32Array;
  size = 0;

  constructor(cap: number) {
    this.d = new Float32Array(cap);
    this.v = new Int32Array(cap);
  }

  clear() {
    this.size = 0;
  }

  push(dist: number, vert: number) {
    if (this.size >= this.d.length) return;
    let i = this.size;
    this.d[i] = dist;
    this.v[i] = vert;
    this.size += 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.d[parent] <= this.d[i]) break;
      const td = this.d[parent];
      const tv = this.v[parent];
      this.d[parent] = this.d[i];
      this.v[parent] = this.v[i];
      this.d[i] = td;
      this.v[i] = tv;
      i = parent;
    }
  }

  pop(): { d: number; v: number } {
    const d = this.d[0];
    const v = this.v[0];
    this.size -= 1;
    if (this.size > 0) {
      this.d[0] = this.d[this.size];
      this.v[0] = this.v[this.size];
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < this.size && this.d[l] < this.d[m]) m = l;
        if (r < this.size && this.d[r] < this.d[m]) m = r;
        if (m === i) break;
        const td = this.d[m];
        const tv = this.v[m];
        this.d[m] = this.d[i];
        this.v[m] = this.v[i];
        this.d[i] = td;
        this.v[i] = tv;
        i = m;
      }
    }
    return { d, v };
  }
}

export interface HumanRigResult {
  skinned: THREE.SkinnedMesh;
  bones: HumanBones;
}

/**
 * 把无骨骼静态网格绑到 Mixamo 标准人形骨架上。
 * @param sourceMesh 原始网格（几何、材质、变换都会沿用）
 * @param material 替换用的卡通材质
 * @param smoothIter 权重平滑轮数（越多过渡越软，但越小半径的骨会被糊掉）
 */
/** 权重求解的中间量，仅供开发期探针页做量化验收 */

/** RGB(0-255) -> HSV（h 0-360, s/v 0-1） */
function rgb2hsv(r0: number, g0: number, b0: number): [number, number, number] {
  const r = r0 / 255;
  const g = g0 / 255;
  const b = b0 / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const v = mx;
  const dl = mx - mn;
  const sat = mx === 0 ? 0 : dl / mx;
  let h = 0;
  if (dl > 0) {
    if (mx === r) h = ((g - b) / dl) % 6;
    else if (mx === g) h = (b - r) / dl + 2;
    else h = (r - g) / dl + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, sat, v];
}

/** 贴图取色：返回每个表面单元的 RGB（0-255）；拿不到贴图/UV 时返回 null */
function sampleUnitColors(
  geo: THREE.BufferGeometry,
  sourceMesh: THREE.Mesh,
  weld: Welded,
): Float32Array | null {
  if (typeof document === 'undefined') return null;
  const uv = geo.getAttribute('uv');
  if (!uv) return null;
  const mat = sourceMesh.material as THREE.MeshStandardMaterial | THREE.Material[];
  const map = Array.isArray(mat) ? null : (mat as THREE.MeshStandardMaterial).map;
  const img = map?.image as HTMLImageElement | undefined;
  if (!img || !img.width || !img.height) return null;

  const cv = document.createElement('canvas');
  cv.width = img.width;
  cv.height = img.height;
  const ctx = cv.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, cv.width, cv.height).data;

  const out = new Float32Array(weld.uniqCount * 3);
  const filled = new Uint8Array(weld.uniqCount);
  for (let i = 0; i < weld.rep.length; i += 1) {
    const u = weld.rep[i];
    if (filled[u]) continue;
    filled[u] = 1;
    const x = Math.min(cv.width - 1, Math.max(0, Math.round(uv.getX(i) * cv.width)));
    const y = Math.min(cv.height - 1, Math.max(0, Math.round(uv.getY(i) * cv.height)));
    const o = (y * cv.width + x) * 4;
    out[u * 3] = px[o];
    out[u * 3 + 1] = px[o + 1];
    out[u * 3 + 2] = px[o + 2];
  }
  return out;
}


/**
 * 语义分割：找出「挎包 + 背带」。
 *
 * 为什么必须靠贴图：绑定姿态下手垂在挎包旁边，两者相距 1~3cm 且贴合处朝向相同，
 * 任何距离/测地权重都分不开——实测手骨会带走整只包。资产自带语义就是颜色：
 * 挎包是酒红，卫衣黄绿，手是肤色。
 *
 * 做法：先按颜色粗筛「酒红」，再从最外凸的那块出发只在酒红单元上生长，
 * 得到连通的包体 + 背带；最后只保留膝盖以上，避免把裤子上的暗红花纹算进来。
 */
export function classifyBagUnits(
  geo: THREE.BufferGeometry,
  sourceMesh: THREE.Mesh,
  weld: Welded,
  adj: WeightedAdjacency,
): Uint8Array {
  const { uniqCount, ux, uy, uz, posStart, posUnits } = weld;
  const bag = new Uint8Array(uniqCount);
  const colors = sampleUnitColors(geo, sourceMesh, weld);
  if (!colors) return bag;

  const maroon = new Uint8Array(uniqCount);
  let seed = -1;
  let best = -Infinity;
  for (let u = 0; u < uniqCount; u += 1) {
    const [h, sat, v] = rgb2hsv(colors[u * 3], colors[u * 3 + 1], colors[u * 3 + 2]);
    const isMaroon = (h >= 320 || h <= 15) && sat > 0.5 && v < 0.4;
    if (!isMaroon) continue;
    maroon[u] = 1;
    const ny = (uy[u] - weld.minY) / weld.s;
    const lx = Math.abs(ux[u] - weld.cx);
    if (ny > 0.34 && ny < 0.64 && lx > best) {
      best = lx;
      seed = u;
    }
  }
  if (seed < 0) return bag;

  // 只在酒红单元上做带距离上限的泛洪
  const dist = new Float32Array(uniqCount).fill(Infinity);
  const heapD: number[] = [0];
  const heapV: number[] = [seed];
  dist[seed] = 0;
  const maxDist = 1.15 * weld.s;
  while (heapD.length) {
    let mi = 0;
    for (let i = 1; i < heapD.length; i += 1) if (heapD[i] < heapD[mi]) mi = i;
    const dv = heapD[mi];
    const v = heapV[mi];
    heapD[mi] = heapD[heapD.length - 1];
    heapV[mi] = heapV[heapV.length - 1];
    heapD.pop();
    heapV.pop();
    if (dv > dist[v] || dv > maxDist) continue;
    for (let k = adj.start[v]; k < adj.start[v + 1]; k += 1) {
      const n = adj.list[k];
      if (!maroon[n]) continue;
      const nd = dv + adj.weight[k];
      if (nd < dist[n] && nd <= maxDist) {
        dist[n] = nd;
        heapD.push(nd);
        heapV.push(n);
      }
    }
  }
  for (let u = 0; u < uniqCount; u += 1) {
    if (dist[u] === Infinity) continue;
    const ny = (uy[u] - weld.minY) / weld.s;
    if (ny > 0.28) bag[u] = 1;
  }
  // 同位置的其他表面单元一并算作包，避免同位置两套权重互相拉扯
  for (let p = 0; p + 1 < posStart.length; p += 1) {
    let any = 0;
    for (let k = posStart[p]; k < posStart[p + 1]; k += 1) if (bag[posUnits[k]]) any = 1;
    if (!any) continue;
    for (let k = posStart[p]; k < posStart[p + 1]; k += 1) bag[posUnits[k]] = 1;
  }
  return bag;
}

/**
 * 语义分割：找出「裸露的手」。
 *
 * 为什么需要：绑定姿态下手垂在裤腿/衣摆旁边，相距只有 1~3cm。纯几何（欧氏或测地）
 * 完全分不开——实测腰胯一带的点会同时拿到「手骨 0.47 + 大腿骨 0.47」，护架姿态下
 * 手一抬起，裤腿和衣摆就被撕成 74 倍长的边。
 *
 * 资产自带的语义是贴图颜色：手是肤色（高明度、中低饱和、暖色相），裤子是深色，
 * 卫衣是黄绿。脸也是肤色，但脸在 y>0.75H，用高度即可排除。
 *
 * 返回的掩码只覆盖肘以下（y<0.62H）且在体侧（|x|>0.05H）的肤色单元。
 */
export function classifyHandUnits(
  geo: THREE.BufferGeometry,
  sourceMesh: THREE.Mesh,
  weld: Welded,
): Uint8Array {
  const { uniqCount, ux, uy, uz, posStart, posUnits } = weld;
  const hand = new Uint8Array(uniqCount);
  const colors = sampleUnitColors(geo, sourceMesh, weld);
  if (!colors) return hand;
  for (let u = 0; u < uniqCount; u += 1) {
    const [h, sat, v] = rgb2hsv(colors[u * 3], colors[u * 3 + 1], colors[u * 3 + 2]);
    const isSkin = v > 0.62 && sat > 0.12 && sat < 0.6 && (h < 45 || h > 340);
    if (!isSkin) continue;
    const ny = (uy[u] - weld.minY) / weld.s;
    const lx = Math.abs(ux[u] - weld.cx) / weld.s;
    if (ny < 0.62 && lx > 0.05) hand[u] = 1;
  }
  // 同位置的其他表面单元一并算作手
  for (let p = 0; p + 1 < posStart.length; p += 1) {
    let any = 0;
    for (let k = posStart[p]; k < posStart[p + 1]; k += 1) if (hand[posUnits[k]]) any = 1;
    if (!any) continue;
    for (let k = posStart[p]; k < posStart[p + 1]; k += 1) hand[posUnits[k]] = 1;
  }
  return hand;
}

export interface RigDebugInfo {
  uniqCount: number;
  rep: Uint32Array;
  ux: Float32Array;
  uy: Float32Array;
  uz: Float32Array;
  adj: WeightedAdjacency;
  keys: string[];
  /** 归一化之前的原始权重（uniqCount × keys.length） */
  raw: Float32Array;
  /** 逐骨测地距离 */
  geoAll: Float32Array;
  /** 挎包 + 背带（语义分割结果） */
  bag: Uint8Array;
  segs: { key: string; a: number[]; b: number[]; r: number }[];
  s: number;
  minY: number;
  cx: number;
  cz: number;
  /** 连通块总数（3b 刚体绑定的候选池） */
  compCount: number;
  /** 真正被 3b 判为「小配件」并刚体绑定的块数 */
  rigidCount: number;
  /** 每个唯一位置是否被 3b 刚体绑定 */
  rigid: Uint8Array;
}

let debugSink: ((d: RigDebugInfo) => void) | null = null;

/** 链竞争指数（ratio 的多少次方）。开发期可用 ?chainpow= 覆盖做 A/B。 */
let CHAIN_POW = 3;
export function setChainPow(p: number) {
  CHAIN_POW = p;
}

/** 实验开关：卫衣整片锁躯干（手臂骨不驱动卫衣）。开发期可用 ?lockhoodie= 覆盖。 */
let LOCK_HOODIE = false;
export function setLockHoodie(v: boolean) {
  LOCK_HOODIE = v;
}

/** 注册调试接收器（传 null 关闭）。不注册时求解器不产生任何额外开销。 */
export function setRigDebugSink(f: ((d: RigDebugInfo) => void) | null) {
  debugSink = f;
}

function buildHumanRigOnce(
  sourceMesh: THREE.Mesh,
  material: THREE.Material,
  smoothIter: number,
): HumanRigResult {
  const geo = sourceMesh.geometry.clone();
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const minY = bb.min.y;
  const height = Math.max(0.4, bb.max.y - minY);
  const s = height; // 归一化坐标 × 身高
  const cx = (bb.min.x + bb.max.x) / 2;
  const cz = (bb.min.z + bb.max.z) / 2;

  const specList = SPEC;

  // ---- 1. 建骨（位置为世界目标，再换算成父局部） ----
  const bones = {} as HumanBones;
  const all: THREE.Bone[] = [];
  const worldPos = new Map<string, THREE.Vector3>();
  const root = new THREE.Bone();
  root.name = 'Armature';
  all.push(root);

  for (const spec of specList) {
    const wp = new THREE.Vector3(cx + spec.pos[0] * s, minY + spec.pos[1] * s, cz + spec.pos[2] * s);
    worldPos.set(spec.key, wp);
    const bone = new THREE.Bone();
    bone.name = `mixamorig:${spec.name}`;
    const parentKey = spec.parent;
    const parentObj: THREE.Object3D = parentKey ? bones[parentKey] : root;
    const parentWorld = parentKey ? worldPos.get(parentKey)! : new THREE.Vector3(0, 0, 0);
    bone.position.copy(wp).sub(parentWorld);
    bones[spec.key] = bone;
    all.push(bone);
    parentObj.add(bone);
  }
  bones.all = all;

  // ---- 2. 位置焊接 ----
  // 该模型的 glb 是「无焊接」导出：17861 个顶点只有 6306 个唯一位置，按索引分成
  // 2625 个互不相连的块（每块≤90 顶点）。直接按索引做权重，同位置的多份顶点会
  // 各自吸到不同骨骼，表面就碎成一片片。所以先按位置焊接成一张真实表面，
  // 权重只在唯一位置上计算，再复制给所有同位置顶点——同位置必然同权重，不会裂缝。
  const pos = geo.getAttribute('position');
  const count = pos.count;
  const weld = weldPositions(geo);
  const { rep, uniqCount, ux, uy, uz } = weld;

  const deform = specList.filter((sp) => sp.deform);
  const segs = deform.map((sp) => ({
    key: sp.key,
    a: [cx + sp.pos[0] * s, minY + sp.pos[1] * s, cz + sp.pos[2] * s] as number[],
    b: [cx + sp.tail[0] * s, minY + sp.tail[1] * s, cz + sp.tail[2] * s] as number[],
    r: sp.radius * s,
  }));
  // Skeleton 的骨骼下标 = all 数组下标（root 占 0），不是 deform 数组下标
  const boneIndex = new Map<string, number>();
  specList.forEach((sp, i) => boneIndex.set(sp.key as string, i + 1));
  const spine1Index = boneIndex.get('spine1')!;

  const MAX_INF = 4;
  const nb = deform.length;
  /** 每根形变骨在 deform 数组中的下标 */
  const segIndexOfKey = new Map<string, number>();
  deform.forEach((sp, i) => segIndexOfKey.set(sp.key as string, i));
  /** 运动链分组：同一链内可以自由混合，跨链要软性压制 */
  const chainOfKey: Record<string, number> = {
    hips: 0, spine: 0, spine1: 0, spine2: 0, neck: 0, head: 0,
    shoulderL: 1, upperArmL: 1, foreArmL: 1, handL: 1,
    shoulderR: 2, upperArmR: 2, foreArmR: 2, handR: 2,
    upLegL: 3, legL: 3, footL: 3, toeL: 3,
    upLegR: 4, legR: 4, footR: 4, toeR: 4,
  };
  const chainOf = deform.map((sp) => chainOfKey[sp.key as string] ?? 0);

  const adj = buildWeldedAdjacency(geo.getIndex()?.array ?? null, weld, SHEET_PENALTY * s);
  // 挎包：刚体绑躯干，且不当作手臂骨的测地通道（否则手臂权重会顺着包传到裤腿）
  const bag = classifyBagUnits(geo, sourceMesh, weld, adj);
  const handMask = classifyHandUnits(geo, sourceMesh, weld);
  const isArmBone = deform.map((_, b) => chainOf[b] === 1 || chainOf[b] === 2);

  const geoAll = new Float32Array(uniqCount * nb).fill(Infinity);
  const visited = new Uint8Array(uniqCount);
  const heap = new MinHeap(uniqCount * 6);

  // ---- 2a. 种子资格：只有「按半径归一后最近的骨」才能当种子 ----
  // 原先种子只按欧氏距离取（离骨 0.7r 以内），结果贴着前臂骨的衣摆、腰肋也被圈成种子，
  // 测地距离直接为 0、权重为 1——出拳时整片侧片被前臂拽走。加上「必须是归一化最近骨」
  // 这一条，衣摆离 Spine1 更近（按半径归一），就不会被前臂认领。
  const nearBone = new Uint16Array(uniqCount);
  const nearDn = new Float32Array(uniqCount);
  {
    const dn = new Float32Array(nb);
    for (let i = 0; i < uniqCount; i += 1) {
      let best = 0;
      let bestDn = Infinity;
      for (let b = 0; b < nb; b += 1) {
        const d = distToSegment(ux[i], uy[i], uz[i], segs[b].a, segs[b].b) / segs[b].r;
        dn[b] = d;
        if (d < bestDn) {
          bestDn = d;
          best = b;
        }
      }
      nearBone[i] = best;
      nearDn[i] = bestDn;
    }
  }

  // ---- 2b. 逐骨测地距离 ----
  for (let b = 0; b < nb; b += 1) {
    const seg = segs[b];
    const maxDist = seg.r * 4.2;
    const dist = geoAll;
    const base = b;
    for (let i = 0; i < uniqCount; i += 1) dist[i * nb + base] = Infinity;
    visited.fill(0);
    heap.clear();

    let seeds = 0;
    let nearestIdx = -1;
    let nearestD = Infinity;
    for (let i = 0; i < uniqCount; i += 1) {
      const d = distToSegment(ux[i], uy[i], uz[i], seg.a, seg.b);
      if (d < nearestD) {
        nearestD = d;
        nearestIdx = i;
      }
      if (d < seg.r * 0.7) {
        if (isArmBone[b] && bag[i]) continue;
        // 种子资格：这一根必须是该点按半径归一后的最近骨（容差 15%）
        if (nearBone[i] !== b) {
          const dnB = d / seg.r;
          if (dnB > nearDn[i] * 1.15) continue;
        }
        dist[i * nb + base] = 0;
        heap.push(0, i);
        seeds += 1;
      }
    }
    if (seeds === 0 && nearestIdx >= 0) {
      dist[nearestIdx * nb + base] = 0;
      heap.push(0, nearestIdx);
    }

    while (heap.size > 0) {
      const { d: cur, v } = heap.pop();
      if (visited[v]) continue;
      visited[v] = 1;
      if (cur > maxDist) continue;
      for (let k = adj.start[v]; k < adj.start[v + 1]; k += 1) {
        const n = adj.list[k];
        if (visited[n]) continue;
        if (isArmBone[b] && bag[n]) continue;
        const nd = cur + adj.weight[k];
        if (nd < dist[n * nb + base] && nd <= maxDist) {
          dist[n * nb + base] = nd;
          heap.push(nd, n);
        }
      }
    }
  }

  // ---- 2c. 最近骨 + 局部链候选 ----
  // 只允许「最近的骨」及其父/子共同影响：手臂与裤腿在贴身姿态下只隔 1~3cm，
  // 一旦让它们同时持有权重，裤缝必然被撕开。这个约束从机制上杜绝跨链混合。
  // 骨盆带先验：胯部这一段是「宽衣摆 + 裤腰 + 垂在旁边的袖口」三者重叠区，
  // 纯测地距离会把衣摆判给大腿，腿一转整片布就被拖走。这里在骨盆带里抬升 Hips，
  // 但对贴近袖口的位置豁免（否则袖子会被胯骨拽住）。
  const hipsY = minY + 0.5212 * s;
  const kneeY = minY + 0.2727 * s;
  const bandTop = hipsY + 0.05 * s;
  const bandBottom = kneeY + 0.5 * (hipsY - kneeY);
  const armSegs = segs.filter((sg) => sg.key === 'foreArmL' || sg.key === 'foreArmR' || sg.key === 'handL' || sg.key === 'handR');
  const hipsIdx = segIndexOfKey.get('hips')!;

  const raw = new Float32Array(uniqCount * nb);
  for (let i = 0; i < uniqCount; i += 1) {
    const base = i * nb;
    for (let b = 0; b < nb; b += 1) {
      const d = geoAll[base + b];
      if (d === Infinity) continue;
      // 欧氏远场闸门：离骨超过 3.2 倍半径的表面一律不受该骨影响。
      // 这一条专门堵「测地距离沿着贴身贴合点漏到别的肢体」——比如手垂在裤腿旁边，
      // 表面路径很近，但裤腿在欧氏意义上离手臂骨很远，不该被手臂带动。
      const de = distToSegment(ux[i], uy[i], uz[i], segs[b].a, segs[b].b);
      const gate = 1 - smoothstep(1.6, 3.2, de / segs[b].r);
      if (gate <= 0) continue;
      const t = d / (segs[b].r * 1.15);
      raw[base + b] = gate / (1 + t * t * t * t);
    }

    const band = smoothstep(bandBottom - 0.04 * s, bandBottom + 0.04 * s, uy[i]) *
      (1 - smoothstep(bandTop - 0.03 * s, bandTop + 0.03 * s, uy[i]));
    if (band > 0.001) {
      let dArm = Infinity;
      for (const sg of armSegs) {
        const d = distToSegment(ux[i], uy[i], uz[i], sg.a, sg.b);
        if (d < dArm) dArm = d;
      }
      const armGuard = smoothstep(0.075 * s, 0.15 * s, dArm);
      raw[base + hipsIdx] *= 1 + 7 * band * armGuard;
    }
  }

  fillUnweighted(raw, adj, uniqCount, nb);

  // ---- 3. 表面平滑（平滑后再按候选集裁剪，避免又糊成跨链） ----
  const tmp = new Float32Array(nb);
  for (let iter = 0; iter < smoothIter; iter += 1) {
    for (let i = 0; i < uniqCount; i += 1) {
      const from = adj.start[i];
      const to = adj.start[i + 1];
      const b0 = i * nb;
      if (from === to) continue;
      for (let b = 0; b < nb; b += 1) tmp[b] = 0;
      for (let k = from; k < to; k += 1) {
        const nbase = adj.list[k] * nb;
        for (let b = 0; b < nb; b += 1) tmp[b] += raw[nbase + b];
      }
      const inv = 1 / (to - from);
      for (let b = 0; b < nb; b += 1) raw[b0 + b] = raw[b0 + b] * 0.45 + tmp[b] * inv * 0.55;
    }
  }


  // ---- 3.1 手臂横向闸门 ----
  // 绑定姿态下手臂垂在体侧：肘以下，手臂只可能出现在躯干轮廓之外（|x| > 0.08H）。
  // 贴在手臂骨旁边的腰肋、衣摆虽然距离上很近，但它们在躯干轮廓以内，绝不该被手臂带动。
  // 肘以上不设限（肩部本来就与躯干相连）。
  for (let i = 0; i < uniqCount; i += 1) {
    const ly = (uy[i] - minY) / s;
    if (ly >= 0.66) continue;
    const lx = Math.abs(ux[i] - cx) / s;
    const below = 1 - smoothstep(0.6, 0.66, ly);
    const lateral = smoothstep(0.068, 0.085, lx);
    const keep = 1 - below * (1 - lateral);
    if (keep >= 1) continue;
    const base = i * nb;
    for (let b = 0; b < nb; b += 1) {
      if (chainOf[b] === 1 || chainOf[b] === 2) raw[base + b] *= keep;
    }
  }

  // ---- 3a. 链竞争（必须在平滑之后）----
  // 放在平滑之前会被抹平：表面平滑会把袖子上的手臂权重一路扩散到腰肋，
  // 实测腰肋处前臂权重从 0.27 涨到 0.41，出拳时整片侧片被拽走。
  // 跨链权重按「本链总量 / 最强链总量」的比例压制，用连续函数而不是布尔掩码，
  // 交界处不会出现一条缝。
  const chainSum = new Float32Array(5);
  for (let i = 0; i < uniqCount; i += 1) {
    const base = i * nb;
    chainSum.fill(0);
    for (let c = 0; c < 5; c += 1) {
      for (let b = 0; b < nb; b += 1) if (chainOf[b] === c) chainSum[c] += raw[base + b];
    }
    let peakChain = 0;
    for (let c = 0; c < 5; c += 1) if (chainSum[c] > peakChain) peakChain = chainSum[c];
    if (peakChain > 1e-8) {
      for (let b = 0; b < nb; b += 1) {
        const ratio = chainSum[chainOf[b]] / peakChain;
        // 远场必须压干净：残余 0.2 的手臂权重在手臂大幅摆动时仍会拉出 3 倍长的边
        const r2 = ratio * ratio;
        raw[base + b] *= Math.pow(r2, CHAIN_POW);
      }
    }
  }

  // ---- 3b. 小配件刚体绑定 ----
  // 挎包、眼镜、发束、鞋这类「挂在身上的小件」如果跟着软组织一样做权重混合，
  // 就会被手/胯同时拉扯，摊成一张布。它们本来就不该形变：整块绑到最贴近的那根骨。
  const comp = labelComponents(adj, uniqCount);
  const rigidBone = new Int16Array(comp.count).fill(-1);
  let rigidCount = 0;
  for (let c = 0; c < comp.count; c += 1) {
    const verts = comp.members[c];
    if (verts.length > uniqCount * 0.2) continue;
    let minX = Infinity, minY2 = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY2 = -Infinity, maxZ = -Infinity;
    for (const v of verts) {
      if (ux[v] < minX) minX = ux[v];
      if (ux[v] > maxX) maxX = ux[v];
      if (uy[v] < minY2) minY2 = uy[v];
      if (uy[v] > maxY2) maxY2 = uy[v];
      if (uz[v] < minZ) minZ = uz[v];
      if (uz[v] > maxZ) maxZ = uz[v];
    }
    const diag = Math.sqrt((maxX - minX) ** 2 + (maxY2 - minY2) ** 2 + (maxZ - minZ) ** 2);
    if (diag > 0.34 * s) continue;
    // 该块总权重最强的骨
    const acc = new Float32Array(nb);
    for (const v of verts) {
      const base = v * nb;
      for (let b = 0; b < nb; b += 1) acc[b] += raw[base + b];
    }
    let best = 0;
    for (let b = 1; b < nb; b += 1) if (acc[b] > acc[best]) best = b;
    if (acc[best] <= 0) continue;
    rigidBone[c] = best;
    rigidCount += 1;
    // 单骨权重必须全为该骨（刚体）
    for (const v of verts) {
      const base = v * nb;
      for (let b = 0; b < nb; b += 1) raw[base + b] = b === best ? 1 : 0;
    }
  }

  // ---- 3c. 挎包刚体绑定 ----
  // 挎包与背带本来就不该形变，整块绑到躯干；背带越过胸口的那段跟 Spine2，
  // 包体跟 Spine1。这样手怎么动都不会把包拽成一片布。
  const spine1Seg = segIndexOfKey.get('spine1')!;
  const spine2Seg = segIndexOfKey.get('spine2')!;
  for (let u = 0; u < uniqCount; u += 1) {
    if (!bag[u]) continue;
    const ny = (uy[u] - minY) / s;
    const target = ny > 0.66 ? spine2Seg : spine1Seg;
    for (let b = 0; b < nb; b += 1) raw[u * nb + b] = b === target ? 1 : 0;
  }

  // ---- 3d. 手部刚体绑定（贴图语义）----
  // 绑定姿态下手垂在裤腿/衣摆旁 1~3cm，纯几何分不开：实测腰胯一带的点同时拿到
  // 「手骨 0.47 + 大腿骨 0.47」，护架姿态下手一抬起就撕出 74 倍长的边。
  // 贴图里手是肤色，与深色裤子、黄绿卫衣区分明显（见 classifyHandUnits）。
  // 手是不该形变的刚体：整块绑到同侧手骨。
  const handLSeg = segIndexOfKey.get('handL')!;
  const handRSeg = segIndexOfKey.get('handR')!;
  for (let u = 0; u < uniqCount; u += 1) {
    if (!handMask[u]) continue;
    const target = ux[u] - cx > 0 ? handLSeg : handRSeg;
    for (let b = 0; b < nb; b += 1) raw[u * nb + b] = b === target ? 1 : 0;
  }

  // ---- 3f. 卫衣整片锁躯干（实验开关）----
  // 实测结论：所有 >3x 的拉伸边都在卫衣上，且都是「手臂骨 vs 躯干骨」。
  // 卫衣是一整张连续壳，袖子与衣身同色、同 UV 岛、同朝向——没有任何自动判据
  // （欧氏 / 测地 / 颜色 / UV / 连通块 / 刚体块）能定位腋下在哪。
  // 折中方案：手臂骨完全不驱动卫衣，卫衣整片跟躯干链，手臂只带动裸露的手。
  // 代价是手臂不能真正弯曲（袖子不会跟着动），但画面不再撕裂。
  if (LOCK_HOODIE) {
    const hoodieCols = sampleUnitColors(geo, sourceMesh, weld);
    if (hoodieCols) {
      for (let u = 0; u < uniqCount; u += 1) {
        if (bag[u] || handMask[u]) continue;
        const [h, sat] = rgb2hsv(hoodieCols[u * 3], hoodieCols[u * 3 + 1], hoodieCols[u * 3 + 2]);
        const isHoodie = h >= 40 && h <= 80 && sat > 0.4;
        if (!isHoodie) continue;
        const base = u * nb;
        let torsoSum = 0;
        for (let b = 0; b < nb; b += 1) {
          if (chainOf[b] === 0) torsoSum += raw[base + b];
          else raw[base + b] = 0;
        }
        if (torsoSum <= 1e-8) raw[base + spine1Seg] = 1;
      }
    }
  }

  // ---- 4. 取前 4 影响并归一（按唯一位置算，再铺给同位置的所有顶点） ----
  const skinIndices = new Uint16Array(count * MAX_INF);
  const skinWeights = new Float32Array(count * MAX_INF);
  const order = new Uint16Array(nb);
  const uniIdx = new Uint16Array(MAX_INF);
  const uniW = new Float32Array(MAX_INF);
  for (let u = 0; u < uniqCount; u += 1) {
    const base = u * nb;
    for (let b = 0; b < nb; b += 1) order[b] = b;
    for (let k = 0; k < MAX_INF; k += 1) {
      let best = k;
      for (let b = k + 1; b < nb; b += 1) {
        if (raw[base + order[b]] > raw[base + order[best]]) best = b;
      }
      const t = order[k];
      order[k] = order[best];
      order[best] = t;
    }
    const peakW = raw[base + order[0]];
    let sum = 0;
    for (let k = 0; k < MAX_INF; k += 1) {
      const w = raw[base + order[k]];
      const keep = peakW > 0 && w >= peakW * 0.06;
      uniW[k] = keep ? w : 0;
      uniIdx[k] = keep ? boneIndex.get(deform[order[k]].key as string)! : spine1Index;
      sum += uniW[k];
    }
    if (sum <= 1e-8) {
      uniIdx[0] = spine1Index;
      uniW[0] = 1;
      uniW[1] = uniW[2] = uniW[3] = 0;
      sum = 1;
    }
    for (let k = 0; k < MAX_INF; k += 1) uniW[k] /= sum;
    for (let i = 0; i < count; i += 1) {
      if (rep[i] !== u) continue;
      for (let k = 0; k < MAX_INF; k += 1) {
        skinIndices[i * MAX_INF + k] = uniIdx[k];
        skinWeights[i * MAX_INF + k] = uniW[k];
      }
    }
  }

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, MAX_INF));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, MAX_INF));

  const skinned = new THREE.SkinnedMesh(geo, material);
  skinned.castShadow = true;
  skinned.receiveShadow = false;
  skinned.frustumCulled = false;
  skinned.add(root);
  skinned.bind(new THREE.Skeleton(all));
  skinned.updateMatrixWorld(true);
  captureRest(bones);

  if (debugSink) {
    const rigid = new Uint8Array(uniqCount);
    for (let u = 0; u < uniqCount; u += 1) rigid[u] = rigidBone[comp.id[u]] >= 0 ? 1 : 0;
    debugSink({
      uniqCount,
      rep,
      ux,
      uy,
      uz,
      adj,
      keys: deform.map((sp) => sp.key as string),
      raw,
      geoAll,
      bag,
      segs,
      s,
      minY,
      cx,
      cz,
      compCount: comp.count,
      rigidCount,
      rigid,
    });
  }
  return { skinned, bones };
}

/**
 * 对外入口。
 *
 * 试过「先摆 A-pose 再烘焙重绑」（手工绑定的标准流程），但失败：烘焙用的正是这套
 * 「手垂在挎包旁边」的权重，结果连包和衣摆一起被提上去，静止形态就被改坏了。
 * 属于循环依赖，故此路径不采用，保持手臂下垂姿态直接绑定。
 */
export function buildHumanRig(
  sourceMesh: THREE.Mesh,
  material: THREE.Material,
  smoothIter = 7,
): HumanRigResult {
  return buildHumanRigOnce(sourceMesh, material, smoothIter);
}

// ---------------------------------------------------------------------------
// 姿态驱动：两段式四肢（肩/肘、髋/膝），躯干走 Hips→Spine2 链
// ---------------------------------------------------------------------------

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease = (t: number) => t * t * (3 - 2 * t);

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();

/**
 * 记录绑定姿态（rest）数据。
 *
 * 姿态表里的欧拉角是**模型空间**语义：对程序骨架（rest 朝向为单位阵）来说，
 * 骨骼局部轴恰好等于模型轴，所以 `rotation.set()` 直接可用；
 * 但 Blender 导出的骨骼带有固有朝向（骨骼沿自身 +Y 指向 tail），
 * 同样的欧拉角会转到别的方向。这里把 rest 的世界朝向记下来，
 * 之后 apply() 按「模型空间旋转」换算，两种骨架共用同一套姿态表。
 */
function captureRest(b: HumanBones) {
  b.hips.updateWorldMatrix(true, true);
  for (const bone of b.all) {
    bone.userData.restY = bone.position.y;
    bone.userData.restQ = bone.quaternion.clone();
    bone.userData.restP = bone.position.clone();
    bone.userData.restWorldQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const pq = new THREE.Quaternion();
    if (bone.parent) bone.parent.getWorldQuaternion(pq);
    bone.userData.parentRestWorldQ = pq;
  }
}

function resetAll(b: HumanBones) {
  for (const bone of b.all) {
    bone.quaternion.copy(bone.userData.restQ as THREE.Quaternion);
    bone.position.copy(bone.userData.restP as THREE.Vector3);
  }
}

/** 髋部在模型空间的竖直偏移（相对绑定高度） */
function hipsOffset(b: HumanBones, dy: number) {
  _v.set(0, dy, 0);
  const pq = b.hips.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  if (pq) _v.applyQuaternion(_q.copy(pq).invert());
  b.hips.position.copy(b.hips.userData.restP as THREE.Vector3).add(_v);
}

type Rot = [number, number, number];

/**
 * 按模型空间欧拉角旋转骨骼。
 *
 * 推导：设骨骼 rest 世界朝向 P、父骨骼 rest 世界朝向 PP、当前父骨骼相对 rest 的
 * 增量 Δ（则 parentWorld = Δ·PP）。希望骨骼世界朝向 = Δ·D·P（D 为模型空间旋转），
 * 于是 local = parentWorld⁻¹·Δ·D·P = PP⁻¹·D·P。
 * 程序骨架 P = PP = 单位阵，退化为 local = D，与旧行为完全一致。
 */
function apply(b: THREE.Bone | undefined, r: Rot | undefined) {
  if (!b || !r) return;
  const D = _q.setFromEuler(_e.set(r[0], r[1], r[2], 'XYZ'));
  const PP = b.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  const P = b.userData.restWorldQ as THREE.Quaternion | undefined;
  if (!PP || !P) {
    b.rotation.set(r[0], r[1], r[2]);
    return;
  }
  b.quaternion.copy(_q2.copy(PP).invert()).multiply(D).multiply(P);
}

/** 把「手臂方向」翻译成肩+肘的可读参数：swing 前后、out 外展、bend 屈肘 */
function armPose(b: HumanBones, side: 'L' | 'R', swing: number, out: number, bend: number) {
  const sign = side === 'L' ? 1 : -1;
  const upper = side === 'L' ? b.upperArmL : b.upperArmR;
  const fore = side === 'L' ? b.foreArmL : b.foreArmR;
  const hand = side === 'L' ? b.handL : b.handR;
  apply(upper, [swing, 0, out * sign]);
  apply(fore, [bend, 0, 0]);
  apply(hand, [bend * 0.12, 0, 0]);
}

/** 腿：hip 前后、knee 屈膝（正为向后弯）、foot 补偿 */
function legPose(b: HumanBones, side: 'L' | 'R', hip: number, knee: number, out = 0) {
  const sign = side === 'L' ? 1 : -1;
  apply(side === 'L' ? b.upLegL : b.upLegR, [hip, 0, out * sign]);
  apply(side === 'L' ? b.legL : b.legR, [Math.max(0, knee), 0, 0]);
  apply(side === 'L' ? b.footL : b.footR, [-hip * 0.35 - knee * 0.5, 0, 0]);
}

/**
 * 从 glb 自带的 Mixamo 骨架构建 HumanBones（Blender Bone Heat 绑好的权重直接用）。
 * 骨骼名与 SPEC 的 name 字段一致；缺失即抛错，避免静默退化成残缺骨架。
 */
export function humanBonesFromSkeleton(skeleton: THREE.Skeleton): HumanBones {
  const byName = new Map<string, THREE.Bone>();
  for (const b of skeleton.bones) byName.set(b.name, b);
  const pick = (n: string) => {
    const b = byName.get(n);
    if (!b) throw new Error(`[humanRig] 骨架缺少骨骼 ${n}`);
    return b;
  };
  const bones: HumanBones = {
    hips: pick('Hips'),
    spine: pick('Spine'),
    spine1: pick('Spine1'),
    spine2: pick('Spine2'),
    neck: pick('Neck'),
    head: pick('Head'),
    shoulderL: pick('LeftShoulder'),
    upperArmL: pick('LeftArm'),
    foreArmL: pick('LeftForeArm'),
    handL: pick('LeftHand'),
    shoulderR: pick('RightShoulder'),
    upperArmR: pick('RightArm'),
    foreArmR: pick('RightForeArm'),
    handR: pick('RightHand'),
    upLegL: pick('LeftUpLeg'),
    legL: pick('LeftLeg'),
    footL: pick('LeftFoot'),
    toeL: pick('LeftToeBase'),
    upLegR: pick('RightUpLeg'),
    legR: pick('RightLeg'),
    footR: pick('RightFoot'),
    toeR: pick('RightToeBase'),
    all: skeleton.bones,
  };
  captureRest(bones);
  return bones;
}

export function poseHumanRig(b: HumanBones, a: LimbAnimInput) {
  resetAll(b);

  const t = a.time + (a.isSub ? 1.4 : 0);
  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;
  const breathe = Math.sin(t * 3.1) * 0.5 + 0.5;

  if (!a.alive) {
    hipsOffset(b, - 0.42);
    apply(b.spine, [0.42, 0, 0]);
    apply(b.spine1, [0.3, 0, 0]);
    apply(b.neck, [0.2, 0, 0]);
    apply(b.head, [0.25, 0.5, 0.1]);
    armPose(b, 'L', -0.5, 0.55, 0.35);
    armPose(b, 'R', -0.5, 0.55, 0.35);
    legPose(b, 'L', 0.12, 1.5, 0.12);
    legPose(b, 'R', -0.05, 1.7, 0.2);
    return;
  }

  switch (a.action) {
    case 'idle':
    case 'respawn': {
      const sway = Math.sin(t * 1.9);
      hipsOffset(b, - 0.012 - breathe * 0.008);
      apply(b.spine, [0.06 + breathe * 0.015, sway * 0.03, 0]);
      apply(b.spine1, [0.04, sway * 0.02, 0]);
      apply(b.spine2, [0.02, 0, sway * 0.015]);
      apply(b.neck, [-0.04, Math.sin(t * 1.5) * 0.1, 0]);
      apply(b.head, [-0.03, Math.sin(t * 1.3) * 0.12, 0]);
      // 格斗护架：双手抬到胸前
      armPose(b, 'L', -0.68 + sway * 0.03, 0.1, -1.16 + Math.sin(t * 2.3) * 0.05);
      armPose(b, 'R', -0.6 - sway * 0.03, 0.12, -1.05 - Math.sin(t * 2.3) * 0.05);
      // 前后开步站架
      legPose(b, 'L', -0.22, 0.16, 0.06);
      legPose(b, 'R', 0.18, 0.1, 0.1);
      break;
    }
    case 'run':
    case 'dash': {
      const dash = a.action === 'dash';
      const freq = dash ? 15 : 11.5;
      const amp = dash ? 0.95 : 0.72;
      const ph = t * freq;
      const sw = Math.sin(ph);
      hipsOffset(b, + Math.abs(Math.cos(ph)) * 0.035 - 0.03);
      apply(b.spine, [dash ? 0.34 : 0.2, -sw * 0.1, 0]);
      apply(b.spine1, [dash ? 0.18 : 0.1, -sw * 0.06, 0]);
      apply(b.spine2, [0.05, -sw * 0.04, 0]);
      apply(b.neck, [-0.22, 0, 0]);
      apply(b.head, [-0.16, sw * 0.06, 0]);
      legPose(b, 'L', sw * amp - 0.12, 0.3 + Math.max(0, -sw) * amp * 1.1);
      legPose(b, 'R', -sw * amp - 0.12, 0.3 + Math.max(0, sw) * amp * 1.1);
      // 摆臂：与同侧腿反相，肘保持固定屈曲
      armPose(b, 'L', -sw * amp * 1.15 - 0.1, 0.08, -1.35 - Math.max(0, sw) * 0.35);
      armPose(b, 'R', sw * amp * 1.15 - 0.1, 0.08, -1.35 - Math.max(0, -sw) * 0.35);
      break;
    }
    case 'attack': {
      const hit = ease(Math.sin(prog * Math.PI));
      const combo = ((Math.max(1, a.comboIndex || 1) - 1) % 4) + 1;
      if (combo === 1) {
        // 右直拳：转髋转肩 → 伸肘 → 收臂
        const wind = ease(Math.sin(Math.min(1, prog * 1.6) * Math.PI * 0.5)) * (1 - hit);
        hipsOffset(b, - 0.02);
        apply(b.spine, [0.08, -0.3 * hit + 0.16 * wind, 0]);
        apply(b.spine1, [0.04, -0.22 * hit, 0]);
        apply(b.spine2, [0, -0.18 * hit, 0]);
        apply(b.neck, [0, 0.12 * hit, 0]);
        armPose(b, 'R', -1.5 * hit - 0.55 * wind, 0.06, -1.5 + 1.44 * hit);
        armPose(b, 'L', 0.5 * hit - 0.5 * wind, 0.12, -1.35 + 0.3 * hit);
        legPose(b, 'L', -0.16 - 0.2 * hit, 0.18 + 0.2 * hit, 0.07);
        legPose(b, 'R', 0.14 + 0.24 * hit, 0.12, 0.1);
      } else if (combo === 2) {
        // 左摆拳：重心下沉、手臂横扫、腰转反向
        const sweep = ease(Math.sin(Math.min(1, prog * 1.4) * Math.PI * 0.5)) * (1 - hit * 0.6);
        hipsOffset(b, - 0.05 * hit);
        apply(b.spine, [0.12, 0.42 * hit - 0.2 * sweep, 0]);
        apply(b.spine1, [0.05, 0.3 * hit, 0]);
        apply(b.spine2, [0, 0.2 * hit, 0]);
        apply(b.head, [0, -0.14 * hit, 0]);
        armPose(b, 'L', -1.35 * hit + 0.55 * sweep, 0.75 * hit + 0.1, -1.5 + 1.1 * hit);
        armPose(b, 'R', 0.35 * hit - 0.55 * sweep, 0.18, -1.2 + 0.15 * hit);
        legPose(b, 'L', -0.3 * hit, 0.2, 0.08);
        legPose(b, 'R', 0.3 * hit, 0.16, 0.12);
      } else if (combo === 3) {
        // 回旋高踢：支撑腿微屈、踢腿直膝上摆、上身反向倾斜
        hipsOffset(b, + 0.04 * hit);
        apply(b.spine, [-0.2 * hit, -0.3 * hit, 0.14 * hit]);
        apply(b.spine1, [-0.1 * hit, -0.18 * hit, 0.08 * hit]);
        apply(b.neck, [0.16 * hit, 0.1 * hit, 0]);
        apply(b.head, [0.1 * hit, 0.16 * hit, 0]);
        legPose(b, 'R', -1.35 * hit, 0.12 + 0.25 * (1 - hit), -0.35 * hit);
        legPose(b, 'L', 0.16 * hit, 0.2 + 0.3 * (1 - hit), 0.06);
        armPose(b, 'L', -0.4 * hit, 0.9 * hit, -1.1 - 0.4 * hit);
        armPose(b, 'R', -0.2 * hit, 0.85 * hit, -1.0 - 0.4 * hit);
      } else {
        // 跃起双手重砸：先下蹲蓄力再双臂上举下砸
        const up = ease(clamp01(prog * 2.4));
        const down = ease(clamp01((prog - 0.42) / 0.58));
        hipsOffset(b, - 0.06 + 0.16 * up - 0.14 * down);
        apply(b.spine, [0.1 - 0.5 * up + 0.7 * down, 0, 0]);
        apply(b.spine1, [0.05 - 0.24 * up + 0.34 * down, 0, 0]);
        apply(b.spine2, [-0.16 * up + 0.2 * down, 0, 0]);
        apply(b.neck, [0.2 * up - 0.3 * down, 0, 0]);
        armPose(b, 'L', -0.35 - 2.3 * up + 2.9 * down, 0.16, -1.3 + 0.9 * up - 1.2 * down);
        armPose(b, 'R', -0.35 - 2.3 * up + 2.9 * down, 0.16, -1.3 + 0.9 * up - 1.2 * down);
        legPose(b, 'L', -0.35 * up + 0.5 * down, 0.5 + 0.6 * up, 0.12);
        legPose(b, 'R', -0.25 * up + 0.35 * down, 0.4 + 0.9 * up, 0.16);
      }
      break;
    }
    case 'skill1': {
      if (a.skill === 'girl_s1') {
        // 滑铲踢：单腿前伸直膝、另一腿屈膝收在身下、上身压低
        const k = ease(Math.sin(prog * Math.PI));
        hipsOffset(b, - 0.34 * k);
        apply(b.spine, [0.45 * k, 0, 0]);
        apply(b.spine1, [0.2 * k, 0, 0]);
        apply(b.neck, [-0.3 * k, 0, 0]);
        apply(b.head, [-0.2 * k, 0, 0]);
        legPose(b, 'R', -1.15 * k - 0.15, 0.05 + 0.1 * (1 - k), -0.1 * k);
        legPose(b, 'L', 0.5 * k, 1.75 * k, 0.2);
        armPose(b, 'L', 0.5 * k, 0.85 * k, -0.9 * k);
        armPose(b, 'R', -0.6 * k, 0.4 * k, -1.6 * k);
      } else {
        // 抡包重甩：双手提起挎包横扫
        const wind = ease(clamp01(prog * 2.2));
        const hit = ease(clamp01((prog - 0.35) / 0.65));
        apply(b.spine, [0.1, -0.45 * wind + 0.75 * hit, 0]);
        apply(b.spine1, [0.05, -0.25 * wind + 0.4 * hit, 0]);
        apply(b.spine2, [0, -0.15 * wind + 0.2 * hit, 0]);
        apply(b.head, [0, -0.2 * wind + 0.3 * hit, 0]);
        armPose(b, 'L', -1.1 * wind - 0.5 * hit, 0.5, -1.1 + 0.3 * wind);
        armPose(b, 'R', -0.8 * wind - 1.2 * hit, 0.35, -1.2 + 0.4 * hit);
        legPose(b, 'L', -0.2 * hit, 0.18, 0.08);
        legPose(b, 'R', 0.22 * hit, 0.3, 0.12);
      }
      break;
    }
    case 'skill2': {
      // 连续侧闪 + 反手挑
      const hit = ease(Math.sin(prog * Math.PI));
      apply(b.spine, [0.06, 0.3 * hit, -0.2 * hit]);
      apply(b.spine1, [0.03, 0.2 * hit, -0.12 * hit]);
      apply(b.neck, [0, -0.1 * hit, 0.1 * hit]);
      armPose(b, 'L', -1.2 * hit, 0.3 * hit, -1.4 + 0.9 * hit);
      armPose(b, 'R', -1.1 * hit, 0.4 * hit, -1.5 + 1.2 * hit);
      legPose(b, 'L', -0.3 * hit, 0.24, 0.1);
      legPose(b, 'R', 0.3 * hit, 0.4 * hit, 0.14);
      break;
    }
    case 'ult': {
      const spin = t * 15;
      const pump = Math.sin(t * 20) * 0.5 + 0.5;
      hipsOffset(b, + 0.05 + pump * 0.05);
      apply(b.spine, [-0.24 - pump * 0.1, Math.sin(spin) * 0.3, 0]);
      apply(b.spine1, [-0.14, Math.sin(spin) * 0.2, 0]);
      apply(b.spine2, [-0.08, Math.sin(spin) * 0.15, 0]);
      apply(b.neck, [0.3, 0, 0]);
      apply(b.head, [0.24, Math.sin(t * 6) * 0.2, 0]);
      armPose(b, 'L', -2.5 + pump * 0.35, 0.35, -0.25 - pump * 0.3);
      armPose(b, 'R', -2.5 - pump * 0.35, 0.35, -0.25 - pump * 0.3);
      legPose(b, 'L', -0.4 - pump * 0.35, 0.3 + pump * 0.5, 0.1);
      legPose(b, 'R', 0.3, 0.55 + pump * 0.3, 0.14);
      break;
    }
    case 'hit': {
      const k = 1 - prog;
      hipsOffset(b, - 0.03 * k);
      apply(b.spine, [-0.32 * k, Math.sin(t * 8) * 0.1 * k, 0.1 * k]);
      apply(b.spine1, [-0.24 * k, 0, 0.06 * k]);
      apply(b.spine2, [-0.12 * k, 0, 0]);
      apply(b.neck, [0.3 * k, 0, 0]);
      apply(b.head, [0.34 * k, Math.sin(t * 12) * 0.16 * k, 0.12 * k]);
      armPose(b, 'L', 0.35 * k, 0.75 * k, -0.75 * k);
      armPose(b, 'R', 0.3 * k, 0.7 * k, -0.7 * k);
      legPose(b, 'L', 0.16 * k, 0.24 * k, 0.08);
      legPose(b, 'R', -0.14 * k, 0.16 * k, 0.12);
      break;
    }
    case 'dodge': {
      const hit = ease(Math.sin(prog * Math.PI));
      hipsOffset(b, - 0.12 * hit);
      apply(b.spine, [0.28 * hit, 0, -0.22 * hit]);
      apply(b.spine1, [0.16 * hit, 0, -0.12 * hit]);
      apply(b.neck, [-0.2 * hit, 0, 0.1 * hit]);
      armPose(b, 'L', -1.0 * hit, 0.35 * hit, -1.3 - 0.3 * hit);
      armPose(b, 'R', -0.95 * hit, 0.4 * hit, -1.25 - 0.3 * hit);
      legPose(b, 'L', -0.5 * hit, 0.9 * hit, 0.12);
      legPose(b, 'R', 0.35 * hit, 0.5 * hit, 0.16);
      break;
    }
  }
}
