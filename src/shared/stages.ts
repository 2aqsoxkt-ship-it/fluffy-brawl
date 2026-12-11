/** Shared map contract. Coordinates are metres; the deck is one continuous surface in X/Z. */
export type StageId = 'harbor' | 'rail' | 'forge' | 'canyon';
export interface StagePoint { x: number; z: number }
export interface TerrainVertex extends StagePoint { y: number }
export type TerrainTriangle = readonly [TerrainVertex, TerrainVertex, TerrainVertex];
export interface StageBarrier { id: string; ax: number; az: number; bx: number; bz: number; r: number; height?: number }
interface StageMarker extends StagePoint { id: string; r: number }
export interface StageDefinition {
  id: StageId;
  name: string;
  subtitle: string;
  boundary: readonly StagePoint[];
  barriers: readonly StageBarrier[];
  pads: readonly StageMarker[];
  boosts: readonly StageMarker[];
  spawns: { duel: readonly StagePoint[]; trio: readonly StagePoint[] };
}

const p = (x: number, z: number): StagePoint => ({ x, z });
const nodes = (...points: [number, number][]) => points.map(([x, z]) => p(x, z));
const wall = (id: string, ax: number, az: number, bx: number, bz: number, r = 0.50, height?: number): StageBarrier => ({ id, ax, az, bx, bz, r, height });
const marker = (id: string, x: number, z: number, r: number): StageMarker => ({ id, x, z, r });
const pad = (id: string, x: number, z: number) => marker(id, x, z, 1.25);
const boost = (id: string, x: number, z: number) => marker(id, x, z, 1);
const apron = (scale: number, ...points: [number, number][]) =>
  nodes(...points.map(([x,z]): [number,number] => [+(x*scale).toFixed(2), +(z*scale).toFixed(2)]));
const standardSpawns = { duel: nodes([7.0, 0], [-7.0, 0]), trio: nodes([-7.65, 0], [3.82, -6.6], [3.82, 6.6]) };

const CORE_STAGES: Record<StageId, StageDefinition> = {
  harbor: {
    id: 'harbor',
    name: '潮汐货运港',
    subtitle: 'TIDAL FREIGHT YARD',
    boundary: apron(1.18, [-10.5,-9], [10.5,-9], [13.3,-5.7], [13.3,5.7], [10.5,9], [-10.5,9], [-13.3,5.7], [-13.3,-5.7]),
    barriers: [wall('cargo_n',-3.4,-2.65,3.4,-2.65), wall('cargo_s',-3.4,2.65,3.4,2.65)],
    pads: [pad('pad_a',-8,-4.5), pad('pad_b',8,4.5), pad('pad_c',-5.2,6.6)],
    boosts: [boost('boost_n',0,-6.1), boost('boost_s',0,6.1)],
    spawns: standardSpawns,
  },
  rail: {
    id: 'rail',
    name: '山谷车站',
    subtitle: 'VALLEY TERMINAL',
    boundary: apron(1.18, [-8.2,-10.0],[8.2,-10.0],[13,-5.4],[13,5.4],[8.2,10.0],[-8.2,10.0],[-13,5.4],[-13,-5.4]),
    barriers: [wall('platform_w',-4.0,-4.1,-4.0,-1.75,0.55), wall('platform_e',4.0,1.75,4.0,4.1,0.55)],
    pads: [pad('pad_a',-8,-3.8), pad('pad_b',8,3.8), pad('pad_c',0,6.1)],
    boosts: [boost('boost_n',2.7,-6.5), boost('boost_s',-2.7,6.5)],
    spawns: { duel: nodes([6.75,-1.6],[-6.75,1.6]), trio: nodes([-7.65,0],[3.55,-6.85],[3.45,6.9]) },
  },
  forge: {
    id: 'forge',
    name: '熔光工坊',
    subtitle: 'EMBER FOUNDRY',
    boundary: apron(1.18, [-7.5,-9.4],[7.5,-9.4],[11.8,-6.3],[13.0,0],[11.8,6.3],[7.5,9.4],[-7.5,9.4],[-11.8,6.3],[-13.0,0],[-11.8,-6.3]),
    barriers: [wall('rivet_ne',1.8,-4.0,4.0,-2.9,0.55), wall('rivet_sw',-4.0,2.9,-1.8,4.0,0.55)],
    pads: [pad('pad_a',-7.75,-3.75), pad('pad_b',7.75,3.75), pad('pad_c',0,-7.05)],
    boosts: [boost('boost_n',-4.5,-6.0), boost('boost_s',4.5,6.0)],
    spawns: { duel: standardSpawns.duel, trio: nodes([-7.65,0],[5.6,-7.5],[5.6,7.5]) },
  },
  canyon: {
    id: 'canyon',
    name: '裂谷哨站',
    subtitle: 'RIFT WATCH',
    boundary: apron(1.16, [-10.5,-11.1],[10.5,-11.1],[15.2,-6.25],[15.2,6.25],[10.5,11.1],[-10.5,11.1],[-15.2,6.25],[-15.2,-6.25]),
    barriers: [
      wall('north_retaining',-5.4,-3.6,5.7,-3.6,0.37,1.35),
      wall('south_retaining',-5.7,3.6,5.4,3.6,0.37,1.35),
    ],
    pads: [],
    boosts: [],
    spawns: { duel: nodes([-10.25,0.1],[10.25,-0.1]), trio: nodes([-9.95,-1.45],[6.8,-7.0],[6.12,7.15]) },
  },
};

export const STAGE_IDS = ['harbor', 'rail', 'forge', 'canyon'] as const;
/** Scale both the ground grid and its clip polygon so twice the area costs the same terrain triangles. */
export const STAGE_HORIZONTAL_SCALE = 1.45;
const FIELD_SITE_SCALE = 1.36;
const widePoint = ({ x, z }: StagePoint): StagePoint => p(x * STAGE_HORIZONTAL_SCALE, z * STAGE_HORIZONTAL_SCALE);
function enlargeStage(stage: StageDefinition): StageDefinition {
  const feature = (m: StageMarker): StageMarker => ({ ...m, x: m.x * FIELD_SITE_SCALE, z: m.z * FIELD_SITE_SCALE });
  return {
    ...stage,
    boundary: stage.boundary.map(widePoint),
    barriers: stage.barriers.map(b => ({ ...b, ax:b.ax * STAGE_HORIZONTAL_SCALE, az:b.az * STAGE_HORIZONTAL_SCALE,
      bx:b.bx * STAGE_HORIZONTAL_SCALE, bz:b.bz * STAGE_HORIZONTAL_SCALE })),
    pads: stage.pads.map(feature),
    boosts: stage.boosts.map(feature),
    // Players still open near the fight; the flanks are optional, not a run to the first encounter.
  };
}
export const STAGES = Object.fromEntries(STAGE_IDS.map(id => [id,enlargeStage(CORE_STAGES[id])])) as Record<StageId, StageDefinition>;
export const DEFAULT_STAGE = STAGES.harbor;
export const isStageId = (value: unknown): value is StageId =>
  typeof value === 'string' && (STAGE_IDS as readonly string[]).includes(value);
export const getStage = (id?: unknown): StageDefinition => isStageId(id) ? STAGES[id] : DEFAULT_STAGE;

const saturate = (v: number) => Math.max(0, Math.min(1, v));
const GRID = 0.5 * STAGE_HORIZONTAL_SCALE;
function elevationNode(stage: StageDefinition, worldX: number, worldZ: number): number {
  const x = worldX / STAGE_HORIZONTAL_SCALE, z = worldZ / STAGE_HORIZONTAL_SCALE;
  if (stage.id === 'harbor') return 0.10 + 1.00 * saturate((Math.abs(z) - 3.3) / 2.8);
  if (stage.id === 'rail') return -0.30 + 1.65 * saturate((Math.abs(z) - 1.55) / 3.1);
  if (stage.id === 'canyon') {
    const offsetZ = Math.abs(z - 0.65 * Math.sin(x * 0.25));
    const ramp = saturate((offsetZ - 1.85) / 5.25);
    const ledgeCrest = saturate((6.0 - Math.abs(x)) / 4.2) * saturate((offsetZ - 4.6) / 2.7);
    const spawnLanding = 0.36 * saturate((Math.abs(x) - 7.5) / 4.0);
    return -1.1 + spawnLanding + ramp * (3.67 + 0.28 * Math.cos(x * 0.22)) + 0.80 * ledgeCrest;
  }
  return 0.16 + 1.47 * saturate((6.9 - Math.max(Math.abs(x) * 0.74, Math.abs(z))) / 3.2);
}

/** Same piecewise-planar grid used by server movement, client prediction and render triangles. */
export function groundHeight(stage: StageDefinition, x: number, z: number): number {
  const x0 = Math.floor(x / GRID) * GRID;
  const z0 = Math.floor(z / GRID) * GRID;
  const u = (x - x0) / GRID;
  const v = (z - z0) / GRID;
  const a = elevationNode(stage, x0, z0);
  const c = elevationNode(stage, x0 + GRID, z0 + GRID);
  return u >= v
    ? (1 - u) * a + (u - v) * elevationNode(stage, x0 + GRID, z0) + v * c
    : (1 - v) * a + (v - u) * elevationNode(stage, x0, z0 + GRID) + u * c;
}

/** A line can cross x-grid, z-grid, or the common x−z triangle diagonal. */
function terrainLineCuts(from: StagePoint, to: StagePoint): number[] {
  const result = [0, 1];
  const cut = (a: number, b: number) => {
    if (Math.abs(a - b) < 1e-10) return;
    const lo = Math.min(a, b), hi = Math.max(a, b);
    for (let v = (Math.floor(lo / GRID) + 1) * GRID; v < hi; v += GRID) {
      result.push((v - a) / (b - a));
    }
  };
  cut(from.x, to.x);
  cut(from.z, to.z);
  cut(from.x - from.z, to.x - to.z);
  return result;
}

/** First forward ray contact with the same piecewise planes used to render the stage. */
export function stageGroundRay(stage: StageDefinition, origin: TerrainVertex, direction: TerrainVertex, far: number): TerrainVertex | null {
  let enter = 0, leave = far;
  for (const e of edges(stage)) {
    const rate = e.nx * direction.x + e.nz * direction.z;
    const gap = e.limit - e.nx * origin.x - e.nz * origin.z;
    if (rate > 1e-10) leave = Math.min(leave, gap / rate);
    else if (rate < -1e-10) enter = Math.max(enter, gap / rate);
    else if (gap < -1e-8) return null;
  }
  if (enter > leave) return null;
  const point = (t: number) => ({ x: origin.x + direction.x * t, y: origin.y + direction.y * t, z: origin.z + direction.z * t });
  const from = point(enter), to = point(leave);
  const cuts = terrainLineCuts(from, to).sort((a, b) => a - b);
  let prev = 0, prevGap = terrainLineGap(stage, from, to, 0);
  if (Math.abs(prevGap) <= 1e-8) return from;
  for (const t of cuts) {
    if (t <= prev) continue;
    const gap = terrainLineGap(stage, from, to, t);
    if (Math.abs(gap) <= 1e-8 || gap * prevGap < 0) {
      const s = Math.abs(gap) <= 1e-8 ? t : prev + (t - prev) * prevGap / (prevGap - gap);
      return point(enter + (leave - enter) * s);
    }
    prev = t;
    prevGap = gap;
  }
  return null;
}

/** The height difference is linear between the grid/diagonal crossings. */
export function clearTerrainLine(stage: StageDefinition, from: TerrainVertex, to: TerrainVertex): boolean {
  return terrainLineCuts(from, to).every(t => terrainLineGap(stage, from, to, t) >= -0.01);
}

function terrainLineGap(stage: StageDefinition, from: TerrainVertex, to: TerrainVertex, t: number) {
  const x = from.x + (to.x - from.x) * t;
  const z = from.z + (to.z - from.z) * t;
  return from.y + (to.y - from.y) * t - groundHeight(stage, x, z);
}

/** Same capsule as player collision, with the barrier's rendered height. */
export function barrierHeight(b: StageBarrier): number { return b.height ?? 0.42; }

function slabSpan(start: number, delta: number, lo: number, hi: number): [number, number] | null {
  if (Math.abs(delta) < 1e-10) return start >= lo && start <= hi ? [0, 1] : null;
  const a = (lo - start) / delta, b = (hi - start) / delta;
  const first = Math.max(0, Math.min(a, b)), last = Math.min(1, Math.max(a, b));
  return first <= last ? [first, last] : null;
}

function circleSpan(from: StagePoint, to: StagePoint, x: number, z: number, r: number): [number, number] | null {
  const dx = to.x - from.x, dz = to.z - from.z;
  const ox = from.x - x, oz = from.z - z;
  const a = dx * dx + dz * dz, b = ox * dx + oz * dz, c = ox * ox + oz * oz - r * r;
  if (a < 1e-16) return c <= 0 ? [0, 1] : null;
  const det = b * b - a * c;
  if (det < 0) return null;
  const h = Math.sqrt(det), lo = Math.max(0, (-b - h) / a), hi = Math.min(1, (-b + h) / a);
  return lo <= hi ? [lo, hi] : null;
}

/** Segment obstruction for a bolt/line of effect, including protruding rails. */
export function stageShotBlocked(stage: StageDefinition, from: TerrainVertex, to: TerrainVertex): boolean {
  const cuts = terrainLineCuts(from, to);
  const minClearance = -0.01;
  if (cuts.some(t => terrainLineGap(stage, from, to, t) < minClearance)) return true;
  for (const barrier of stage.barriers) {
    const {ax, az, bx, bz, r} = barrier;
    // Cheap reject before the exact capsule interval.
    if (Math.max(from.x, to.x) < Math.min(ax,bx) - r || Math.min(from.x, to.x) > Math.max(ax,bx) + r ||
        Math.max(from.z, to.z) < Math.min(az,bz) - r || Math.min(from.z, to.z) > Math.max(az,bz) + r) continue;
    const len = Math.hypot(bx - ax, bz - az);
    const spans = [circleSpan(from, to, ax, az, r), circleSpan(from, to, bx, bz, r)];
    if (len > 1e-10) {
      const ux = (bx - ax) / len, uz = (bz - az) / len;
      const dx = to.x - from.x, dz = to.z - from.z, px = from.x - ax, pz = from.z - az;
      const along = slabSpan(px * ux + pz * uz, dx * ux + dz * uz, 0, len);
      const across = slabSpan(pz * ux - px * uz, dz * ux - dx * uz, -r, r);
      if (along && across) {
        const lo = Math.max(along[0], across[0]), hi = Math.min(along[1], across[1]);
        if (lo <= hi) spans.push([lo, hi]);
      }
    }
    for (const span of spans) {
      if (!span) continue;
      const [lo, hi] = span;
      const height = barrierHeight(barrier) - 0.004;
      const below = (t: number) => terrainLineGap(stage, from, to, t) < height;
      if (below(lo) || below(hi) || cuts.some(t => t > lo && t < hi && below(t))) return true;
    }
  }
  return false;
}

function closest(x: number, z: number, ax: number, az: number, bx: number, bz: number): StagePoint {
  const dx = bx - ax;
  const dz = bz - az;
  const t = saturate(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1));
  return p(ax + t * dx, az + t * dz);
}

export function barrierContact(x: number, z: number, r: number, b: StageBarrier) {
  const q = closest(x, z, b.ax, b.az, b.bx, b.bz);
  const dx = x - q.x;
  const dz = z - q.z;
  const len = Math.hypot(dx, dz);
  const reach = r + b.r;
  if (len >= reach) return null;
  const axis = Math.hypot(b.bx - b.ax, b.bz - b.az);
  const nx = len > 1e-5 ? dx / len : axis > 0 ? (b.az - b.bz) / axis : 1;
  const nz = len > 1e-5 ? dz / len : axis > 0 ? (b.bx - b.ax) / axis : 0;
  return { x: q.x + nx * reach, z: q.z + nz * reach, nx, nz };
}

interface Edge { nx: number; nz: number; limit: number; a: StagePoint; b: StagePoint }
const edgeCache = new WeakMap<StageDefinition, Edge[]>();
function edges(stage: StageDefinition): Edge[] {
  const saved = edgeCache.get(stage);
  if (saved) return saved;
  const result = stage.boundary.map((a, i) => {
    const b = stage.boundary[(i + 1) % stage.boundary.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const nx = (b.z - a.z) / len;
    const nz = (a.x - b.x) / len;
    return { a, b, nx, nz, limit: nx * a.x + nz * a.z };
  });
  edgeCache.set(stage, result);
  return result;
}

export function nearStageEdge(stage: StageDefinition, x: number, z: number) {
  let clearance = Infinity;
  let nx = 0;
  let nz = 0;
  for (const e of edges(stage)) {
    const v = e.limit - e.nx * x - e.nz * z;
    if (v < clearance) { clearance = v; nx = e.nx; nz = e.nz; }
  }
  return { clearance, nx, nz };
}

function insetCorner(prev: Edge, next: Edge, margin: number): StagePoint {
  const det = prev.nx * next.nz - next.nx * prev.nz;
  const ap = prev.limit - margin;
  const bp = next.limit - margin;
  return p((ap * next.nz - bp * prev.nz) / det, (prev.nx * bp - next.nx * ap) / det);
}
const insetCache = new WeakMap<StageDefinition, Map<number, StagePoint[]>>();

export function stageEdgeContact(stage: StageDefinition, x: number, z: number, margin: number) {
  if (nearStageEdge(stage, x, z).clearance >= margin - 1e-8) return null;
  const sides = edges(stage);
  let cache = insetCache.get(stage);
  if (!cache) { cache = new Map(); insetCache.set(stage, cache); }
  let inset = cache.get(margin);
  if (!inset) {
    inset = sides.map((e, i) => insetCorner(sides[(i + sides.length - 1) % sides.length], e, margin));
    cache.set(margin, inset);
  }
  let point = inset[0], actual = sides[0].a, best = Infinity;
  for (let i = 0; i < inset.length; i += 1) {
    const a = inset[i];
    const b = inset[(i + 1) % inset.length];
    const q = closest(x, z, a.x, a.z, b.x, b.z);
    const dist = (x - q.x) ** 2 + (z - q.z) ** 2;
    if (dist < best) {
      const e = sides[i];
      actual = closest(q.x + e.nx * margin, q.z + e.nz * margin, e.a.x, e.a.z, e.b.x, e.b.z);
      point = q;
      best = dist;
    }
  }
  const len = Math.sqrt(best) || 1;
  return { ...point, nx: (x - point.x) / len, nz: (z - point.z) / len, edgeX: actual.x, edgeZ: actual.z };
}

export function stageBarrierWaypoint(stage: StageDefinition, x: number, z: number, tx: number, tz: number, radius: number): StagePoint | null {
  let result: StagePoint | null = null;
  let first = Infinity;
  for (const w of stage.barriers) {
    const len = Math.hypot(w.bx - w.ax, w.bz - w.az);
    const dx = (w.bx - w.ax) / len;
    const dz = (w.bz - w.az) / len;
    const a = (x - w.ax) * -dz + (z - w.az) * dx;
    const b = (tx - w.ax) * -dz + (tz - w.az) * dx;
    if (a * b >= 0) continue;
    const t = a / (a - b);
    const along = (x + (tx - x) * t - w.ax) * dx + (z + (tz - z) * t - w.az) * dz;
    const clear = w.r + radius + 0.34;
    if (along <= -clear || along >= len + clear || t >= first) continue;
    const left = p(w.ax - dx * clear, w.az - dz * clear);
    const right = p(w.bx + dx * clear, w.bz + dz * clear);
    const cost = (q: StagePoint) => Math.hypot(q.x - x, q.z - z) + Math.hypot(q.x - tx, q.z - tz);
    const waypoint = cost(left) <= cost(right) ? left : right;
    if (nearStageEdge(stage, waypoint.x, waypoint.z).clearance > radius + 0.3) {
      first = t;
      result = waypoint;
    }
  }
  return result;
}

export function clampStageMove(stage: StageDefinition, x: number, z: number, radius: number): StagePoint {
  for (const wall of stage.barriers) {
    const hit = barrierContact(x, z, radius, wall);
    if (hit) { x = hit.x; z = hit.z; }
  }
  return stageEdgeContact(stage, x, z, radius + 0.12) ?? p(x, z);
}

export function stageEdgeIndex(stage: StageDefinition, angle: number): number {
  const x = Math.sin(angle);
  const z = Math.cos(angle);
  let reach = Infinity;
  let result = 0;
  for (const [i, e] of edges(stage).entries()) {
    const rate = x * e.nx + z * e.nz;
    if (rate > 0 && e.limit / rate < reach) { result = i; reach = e.limit / rate; }
  }
  return result;
}

function clip(triangle: TerrainTriangle, boundaries: Edge[]): TerrainTriangle[] {
  let vertices: readonly TerrainVertex[] = triangle;
  for (const e of boundaries) {
    if (!vertices.length) return [];
    const kept: TerrainVertex[] = [];
    for (let j = 0; j < vertices.length; j += 1) {
      const a = vertices[j], b = vertices[(j + 1) % vertices.length];
      const da = e.limit - e.nx * a.x - e.nz * a.z;
      const db = e.limit - e.nx * b.x - e.nz * b.z;
      if (da >= -1e-8) kept.push(a);
      if ((da > 1e-8 && db < -1e-8) || (da < -1e-8 && db > 1e-8)) {
        const t = da / (da - db);
        kept.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, y: a.y + (b.y - a.y) * t });
      }
    }
    vertices = kept;
  }
  const triangles: TerrainTriangle[] = [];
  for (let i = 1; i < vertices.length - 1; i += 1) {
    const [a, b, c] = [vertices[0], vertices[i], vertices[i + 1]];
    if (Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) > 1e-9) triangles.push([a, b, c]);
  }
  return triangles;
}

/** Optionally collect triangles from boundary cells while the grid is already being clipped. */
export function terrainTriangles(stage: StageDefinition, boundaryCells?: TerrainTriangle[]): readonly TerrainTriangle[] {
  const xs = stage.boundary.map((v) => v.x);
  const zs = stage.boundary.map((v) => v.z);
  const startX = Math.floor(Math.min(...xs) / GRID);
  const startZ = Math.floor(Math.min(...zs) / GRID);
  const endX = Math.ceil(Math.max(...xs) / GRID);
  const endZ = Math.ceil(Math.max(...zs) / GRID);
  const result: TerrainTriangle[] = [];
  const node = (x: number, z: number) => ({ x, y: elevationNode(stage, x, z), z });
  const shape = edges(stage).map(e => ({ ...e, extent: (Math.abs(e.nx) + Math.abs(e.nz)) * GRID * .5 }));
  for (let i = startX; i < endX; i++) {
    const x = i * GRID;
    row: for (let j = startZ; j < endZ; j++) {
      const z = j * GRID;
      let cut = false;
      const cx = x + GRID*.5, cz = z + GRID*.5;
      for (const e of shape) {
        const center = e.limit - e.nx*cx - e.nz*cz;
        if (center < -e.extent-1e-8) continue row;
        if (center < e.extent+1e-8) cut = true;
      }
      const x1 = (i + 1) * GRID, z1 = (j + 1) * GRID;
      const a = node(x, z), b = node(x1, z), c = node(x1, z1), d = node(x, z1);
      if (cut) {
        const first = result.length;
        result.push(...clip([a, c, b], shape), ...clip([a, d, c], shape));
        if (boundaryCells) {
          for (let k = first; k < result.length; k++) boundaryCells.push(result[k]);
        }
      } else result.push([a,c,b], [a,d,c]);
    }
  }
  return result;
}

/** Harbor and rail elevations only vary along Z. One clipped strip per grid row spans the same plane. */
export function deckSurface(stage: StageDefinition, detailed: readonly TerrainTriangle[]): readonly TerrainTriangle[] {
  if (stage.id !== 'harbor' && stage.id !== 'rail') return detailed;
  const bounds = edges(stage);
  const xs = stage.boundary.map(p => p.x), zs = stage.boundary.map(p => p.z);
  const left = Math.min(...xs), right = Math.max(...xs);
  const start = Math.floor(Math.min(...zs) / GRID), end = Math.ceil(Math.max(...zs) / GRID);
  const result: TerrainTriangle[] = [];
  for (let row = start; row < end; row++) {
    const z = row * GRID, next = (row + 1) * GRID;
    const low = elevationNode(stage, 0, z), high = elevationNode(stage, 0, next);
    const a = { x: left, y: low, z }, b = { x: right, y: low, z };
    const c = { x: right, y: high, z: next }, d = { x: left, y: high, z: next };
    result.push(...clip([a,c,b], bounds), ...clip([a,d,c], bounds));
  }
  return result;
}
