import * as THREE from 'three';
import { DEFAULT_STAGE, STAGE_HORIZONTAL_SCALE, barrierHeight, deckSurface, groundHeight, stageEdgeIndex, terrainTriangles } from '../shared/stages.js';
import type { StageDefinition, StageId, StagePoint, TerrainTriangle, TerrainVertex } from '../shared/stages.js';
import type { BoostSnapshot } from '../shared/types.js';
import { UPGRADE_CHIP_RADIUS } from '../shared/upgrades.js';
import type { ArenaWorldSnapshot } from '../shared/arena-encounters.js';
import { ArenaEncountersView } from './arena-encounters-view.js';

type Vec3 = [number, number, number];
type Box = { x: number; y: number; z: number; w: number; h: number; d: number; color: number; yaw?: number };

interface Theme {
  floor: string; dust: string; lane: string; pale: string;
  edge: number; secondary: number; hull: number; buffer: number; below: number;
  highSky: number; horizon: number; glow: number; near: number; deep: number;
  lighting: { key: number; sky: number; ground: number; fill: number; rimA: number; rimB: number };
}

const THEMES: Record<StageId, Theme> = {
  harbor: {
    floor: '#4b5b67', dust: '#73909b', lane: '#ffd481', pale: '#b2cbd0',
    edge: 0xffce79, secondary: 0x79ede9, hull: 0x30434a, buffer: 0x8c683c, below: -2.8,
    highSky: 0x184664, horizon: 0xb19f90, glow: 0xffbd80, near: 0x1b5266, deep: 0x152637,
    lighting: { key: 0xffe0bc, sky: 0xc3eaff, ground: 0x2c3c49, fill: 0x8ddfe0, rimA: 0xffa56a, rimB: 0x8ff8da },
  },
  rail: {
    floor: '#4e6878', dust: '#9eb0b8', lane: '#8fe5f5', pale: '#e2e9df',
    edge: 0x85e6f5, secondary: 0xf5bf77, hull: 0x294154, buffer: 0x556977, below: -3.05,
    highSky: 0x365373, horizon: 0x9caeae, glow: 0xffdab6, near: 0x425755, deep: 0x232f49,
    lighting: { key: 0xe6f1ff, sky: 0xb2ecff, ground: 0x253c51, fill: 0xc5def7, rimA: 0xffce87, rimB: 0x9ef8ff },
  },
  forge: {
    floor: '#473e49', dust: '#736374', lane: '#ffc185', pale: '#b7a7a2',
    edge: 0xffa75a, secondary: 0xffe1a4, hull: 0x3a291f, buffer: 0x70484b, below: -2.65,
    highSky: 0x23172f, horizon: 0x8f4a38, glow: 0xffa648, near: 0xff6435, deep: 0x6e2429,
    lighting: { key: 0xffd4af, sky: 0xaeacc8, ground: 0x482322, fill: 0xf6be98, rimA: 0xff843e, rimB: 0x9bc0ff },
  },
  canyon: {
    floor: '#566068', dust: '#d1c5ab', lane: '#f2ba71', pale: '#eff4e7',
    edge: 0xffb575, secondary: 0x79dbcf, hull: 0x354052, buffer: 0x695848, below: -4.3,
    highSky: 0x324454, horizon: 0xb9896f, glow: 0xffc290, near: 0x875c53, deep: 0x3d374c,
    lighting: { key: 0xffe3bf, sky: 0xcdeeff, ground: 0x3e343e, fill: 0xcbdcea, rimA: 0xff9f62, rimB: 0x90ead4 },
  },
};

const MAP_SPAN = 39;
const FIELD_MAP_SPAN = MAP_SPAN * STAGE_HORIZONTAL_SCALE;
const ROTATE_RING = new THREE.Vector3(0,0,1);

function rng(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** 地面引导图与圆形交互点按同一世界坐标投影，不再画一个另设半径的圆台。 */
function paintSurface(stage: StageDefinition, theme: Theme): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const ctx = c.getContext('2d')!;
  const u = (x: number) => c.width * (0.5 + x / MAP_SPAN);
  // 摄像机从 +Z 看向场内，贴图的画布行向下对应 +Z。
  const v = (z: number) => c.height * (0.5 + z / MAP_SPAN);
  const unit = c.width / MAP_SPAN;
  const random = rng(58 + stage.boundary.length);
  const fill = (x0: number, z0: number, x1: number, z1: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(u(Math.min(x0,x1)), v(Math.min(z0,z1)), Math.abs(x1-x0)*unit, Math.abs(z1-z0)*unit);
  };
  const path = (points: readonly StagePoint[], color: string, width = 0.06, dash: number[] = [], closed = false) => {
    ctx.beginPath();
    points.forEach(({ x, z }, i) => i === 0 ? ctx.moveTo(u(x),v(z)) : ctx.lineTo(u(x),v(z)));
    if (closed) ctx.closePath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width * unit;
    ctx.setLineDash(dash.map(d => d*unit));
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const polygon = (points: number[][], color: string) => {
    ctx.beginPath();
    points.forEach(([x,z],i)=>i === 0 ? ctx.moveTo(u(x),v(z)) : ctx.lineTo(u(x),v(z)));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  };
  const label = (x: number, z: number, s: string, size: number, alpha = 0.68) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = theme.pale;
    ctx.font = 'bold ' + Math.round(size * unit) + 'px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(s,u(x),v(z));
    ctx.globalAlpha = 1;
  };

  ctx.fillStyle = theme.floor;
  ctx.fillRect(0,0,c.width,c.height);
  for (let j=0; j<4400; j++) {
    ctx.fillStyle = random() > 0.48 ? theme.dust : '#18252e';
    ctx.globalAlpha = 0.014 + random()*0.062;
    ctx.fillRect(random()*1024,random()*1024,1+random()*22,1+random()*2.4);
  }
  ctx.globalAlpha = 1;
  if (stage.id === 'harbor') {
    fill(-17,-3.3,17,3.3,'#3d545e');
    for (const s of [-1,1]) {
      fill(-17,s*3.3,17,s*6.1,'#556b73');
      fill(-17,s*6.1,17,s*11.3,'#606871');
      path([{x:-16,z:s*3.3},{x:16,z:s*3.3}],theme.lane,0.11,[0.43,0.25]);
      path([{x:-16,z:s*6.1},{x:16,z:s*6.1}],'#a3b5ba',0.072,[0.2,0.3]);
      for (let x=-12.5; x<=12.5; x+=2.5) {
        polygon([[x-0.33,s*4.16],[x+0.33,s*4.16],[x,s*4.7]],'#bdc5b2');
      }
      label(-7.1,s*7.7,s===-1?'DOCK A':'DOCK B',0.51);
      label(6.8,s*7.7,'LOAD / RAMP',0.37,0.55);
    }
    path([{x:-15,z:0},{x:15,z:0}],theme.lane,0.11,[0.78,0.42]);
    label(0,1.1,'07',0.88,0.48);
  } else if (stage.id === 'rail') {
    fill(-17,-1.6,17,1.6,'#38495e');
    for (const s of [-1,1]) {
      fill(-17,s*1.55,17,s*4.65,'#577182');
      fill(-17,s*4.65,17,s*12.2,'#678593');
      path([{x:-16,z:s*4.65},{x:16,z:s*4.65}],theme.lane,0.12,[0.59,0.18]);
      path([{x:-16,z:s*.72},{x:16,z:s*.72}],'#9ca6a2',0.13);
      path([{x:-16,z:s*.72+.045},{x:16,z:s*.72+.045}],'#d8dfd0',0.045);
      for (let x=-10; x<=10; x+=2.2) {
        polygon([[x-.17,s*3.8],[x+.16,s*3.8],[x+.36,s*3.32],[x+.03,s*3.32]],'#b9cbd4');
      }
      label(0,s*7.7,s===-1?'PLATFORM 01':'PLATFORM 02',0.55);
    }
    for (let x=-15; x<15; x+=0.51) fill(x,-1.05,x+0.12,1.05,'#4d5356');
    label(-8.1,-2.45,'↑ RIDGE',0.36);
    label(8.1,2.45,'VALLEY ↑',0.36);
  } else if (stage.id === 'canyon') {
    // Derive terrain bands from the playable heights; the flanks aren't decals on a level plane.
    const contour = ['#38434d','#434b50','#4a555a','#555f64','#646b69','#73756e','#807d70','#8b8272','#9a8c76'];
    for (let x=-18; x<18; x+=0.25) for (let z=-13.25; z<13.25; z+=0.25) {
      const y = groundHeight(stage,(x+0.125)*STAGE_HORIZONTAL_SCALE,(z+0.125)*STAGE_HORIZONTAL_SCALE);
      const band = Math.max(0,Math.min(contour.length-1,Math.floor((y+1.18)*1.78)));
      fill(x,z,x+0.25,z+0.25,contour[band]);
    }
    const lower = Array.from({length:69}, (_,i) => {
      const x=(i-34)*0.5;
      return {x,z:Math.sin(x*.25)*.65};
    });
    path(lower,'#77bbb5',0.12,[0.34,0.36]);
    for (const side of [-1,1]) {
      path([{x:-11.2,z:side*7.65},{x:11.2,z:side*7.65}],theme.lane,0.11,[0.44,0.36]);
      path([{x:-6.1,z:side*4.45},{x:6.1,z:side*4.45}],'#cfb189',0.072,[0.11,0.25]);
      for (const a of [-1,1]) for (const i of [0,1,2]) {
        const x=a*(8.5+i*.62), z=side*(4.14+i*.64);
        polygon([[x-.20,z-side*.14],[x+.20,z-side*.14],[x,z+side*.23]],'#cbb499');
      }
      label(0,side*8.64,side===-1?'RIM 01':'RIM 02',0.52,0.88);
      label(side*9.1,side*5.82,'RAMP',0.4,0.85);
    }
    label(-6.3,1.05,'VALLEY',0.46,0.73);
    label(6.8,-0.95,'RIFT / 04',0.43,0.73);
  } else {
    fill(-7.4,-5.5,7.4,5.5,'#524851');
    fill(-4.5,-3.7,4.5,3.7,'#62545c');
    for (let x=-16; x<16; x+=0.8) path([{x,z:-11.5},{x,z:11.5}],'#50424a',0.04);
    for (let z=-11.6; z<12; z+=1.25) path([{x:-16,z},{x:16,z}],'#877477',0.055,[0.33,0.23]);
    path([{x:-4.5,z:-3.7},{x:4.5,z:-3.7},{x:4.5,z:3.7},{x:-4.5,z:3.7}],theme.lane,0.11,[0.7,0.22],true);
    path([{x:-7.4,z:-5.5},{x:7.4,z:-5.5},{x:7.4,z:5.5},{x:-7.4,z:5.5}],'#b38970',0.09,[0.45,0.12],true);
    polygon([[-1.48,0],[-.63,-1.15],[1.02,-1.15],[1.48,0],[.63,1.15],[-1.02,1.15]],'#816b65');
    label(0,0.11,'12',1.14,0.82);
    label(0,-6.9,'HEAT BAY',0.48);
    label(0,6.8,'RETURN LINE',0.48);
  }
  const designBoundary = stage.boundary.map(({ x, z }) => ({ x: x / STAGE_HORIZONTAL_SCALE, z: z / STAGE_HORIZONTAL_SCALE }));
  const inset = designBoundary.map(({ x, z }) => ({ x: x * 0.945, z: z * 0.945 }));
  path(designBoundary.map(({x,z})=>({x:x*.865,z:z*.865})),theme.pale,0.055,[.19,.44],true);
  path(inset,'#21252b',0.27,[],true);
  path(inset,theme.lane,0.15,[0.31,0.28],true);
  for (const m of [...stage.pads, ...stage.boosts]) {
    ctx.beginPath();
    ctx.arc(u(m.x / STAGE_HORIZONTAL_SCALE),v(m.z / STAGE_HORIZONTAL_SCALE),m.r*unit / STAGE_HORIZONTAL_SCALE,0,Math.PI*2);
    ctx.lineWidth = 0.075 * unit;
    ctx.strokeStyle = '#d2ddd7';
    ctx.setLineDash([0.3*unit,0.21*unit]);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  return c;
}

// Rematches can reuse the immutable painted deck. Each arena still owns and frees its GPU texture.
let lastSurface: { stage: StageDefinition; canvas: HTMLCanvasElement } | undefined;
function surfaceTexture(stage: StageDefinition, theme: Theme, simple: boolean): THREE.Texture {
  if (lastSurface?.stage !== stage) lastSurface = { stage, canvas: paintSurface(stage, theme) };
  const tex = new THREE.CanvasTexture(lastSurface.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = simple ? 1 : 4;
  return tex;
}

function addQuad(target: number[], a: Vec3, b: Vec3, c: Vec3, d: Vec3) {
  target.push(...a,...b,...c,...a,...c,...d);
}

function meshOf(points: number[], material: THREE.Material): THREE.Mesh {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

function boxBatch(boxes: readonly Box[], material: THREE.Material): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, boxes.length);
  const point = new THREE.Object3D();
  const col = new THREE.Color();
  for (const [i,b] of boxes.entries()) {
    point.position.set(b.x,b.y,b.z);
    point.scale.set(b.w,b.h,b.d);
    point.rotation.y = b.yaw ?? 0;
    point.updateMatrix();
    mesh.setMatrixAt(i,point.matrix);
    mesh.setColorAt(i,col.setHex(b.color));
  }
  mesh.computeBoundingSphere();
  return mesh;
}

function terrainMesh(stage: StageDefinition, triangles: readonly TerrainTriangle[], theme: Theme, simple: boolean): THREE.Mesh {
  const points = [], uvs = [], colors = [];
  for (const triangle of triangles) {
    const [a,b,c]=triangle;
    const dx1=b.x-a.x, dz1=b.z-a.z, dx2=c.x-a.x, dz2=c.z-a.z;
    if (Math.abs(dz1*dx2-dx1*dz2)<1e-9) continue;
    const slope = Math.abs((b.y-a.y)*dz2-(c.y-a.y)*dz1) + Math.abs((c.y-a.y)*dx1-(b.y-a.y)*dx2);
    const ramp = Math.min(1,slope/(Math.abs(dz1*dx2-dx1*dz2)));
    for (const p of triangle) {
      points.push(p.x,p.y,p.z);
      uvs.push(0.5+p.x/FIELD_MAP_SPAN,0.5-p.z/FIELD_MAP_SPAN);
      // 给台地和斜坡不同的明度；在低画质下也不能把坡看成平纹理。
      const exposure = THREE.MathUtils.clamp(0.81+0.08*p.y-0.13*ramp,0.59,1);
      colors.push(exposure,exposure,exposure);
    }
  }
  // The deck covers most of the frame. Its painted markings and per-vertex
  // slope shading suffice when WebGL rasterizes on the CPU.
  const map = surfaceTexture(stage, theme, simple);
  const mat = simple ? new THREE.MeshBasicMaterial({ map, vertexColors: true, toneMapped: false }) : new THREE.MeshStandardMaterial({
    map, vertexColors: true, roughness: 0.79, metalness: stage.id === 'forge' ? 0.34 : 0.16,
    emissive: stage.id === 'forge' ? 0x5a4141 : 0x445963, emissiveIntensity: stage.id === 'forge' ? 0.26 : 0.18,
  });
  const mesh = meshOf(points,mat);
  mesh.geometry.setAttribute('uv',new THREE.Float32BufferAttribute(uvs,2));
  mesh.geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  mesh.receiveShadow = true;
  mesh.name = 'terrain/' + stage.id;
  return mesh;
}

type EdgePair = [TerrainVertex,TerrainVertex];

function borderEdges(stage: StageDefinition, triangles: readonly TerrainTriangle[]): EdgePair[][] {
  const buckets: EdgePair[][] = stage.boundary.map(() => []);
  const boundary = stage.boundary.map((p,i)=>{
    const b=stage.boundary[(i+1)%stage.boundary.length];
    const l=Math.hypot(b.x-p.x,b.z-p.z);
    return { x:p.x,z:p.z,dx:(b.x-p.x)/l,dz:(b.z-p.z)/l,l };
  });
  const observed = new Set<string>();
  for (const t of triangles) {
    for (let k=0;k<3;k++) {
      const a=t[k], b=t[(k+1)%3];
      if (Math.hypot(a.x-b.x,a.z-b.z)<1e-6) continue;
      const side = boundary.findIndex(e => [a,b].every(p => {
        const x=p.x-e.x,z=p.z-e.z;
        const along=x*e.dx+z*e.dz;
        return Math.abs(x*e.dz-z*e.dx)<1e-6 && along>=-1e-6 && along<=e.l+1e-6;
      }));
      if (side<0) continue;
      const sig = [a,b].map(p => p.x.toFixed(6)+'/'+p.z.toFixed(6)).sort().join('_');
      if (observed.has(sig)) continue;
      observed.add(sig);
      buckets[side].push([a,b]);
    }
  }
  return buckets;
}

function capsule(ax:number,az:number,bx:number,bz:number,r:number,segments=8) {
  const dir=Math.atan2(bz-az,bx-ax), end=[];
  for (let k=0;k<=segments;k++) {
    const a=dir-Math.PI/2+k*Math.PI/segments;
    end.push({x:bx+Math.cos(a)*r,z:bz+Math.sin(a)*r});
  }
  for (let k=0;k<=segments;k++) {
    const a=dir+Math.PI/2+k*Math.PI/segments;
    end.push({x:ax+Math.cos(a)*r,z:az+Math.sin(a)*r});
  }
  return end;
}

function sampleSegments(points: StagePoint[], gap: number) {
  return points.flatMap((a,i) => {
    const b=points[(i+1)%points.length], n=Math.max(1,Math.ceil(Math.hypot(b.x-a.x,b.z-a.z)/gap));
    return Array.from({length:n},(_,j)=>({x:a.x+(b.x-a.x)*j/n,z:a.z+(b.z-a.z)*j/n}));
  });
}

export class Arena {
  readonly group = new THREE.Group();
  readonly floorRadius: number;
  readonly fog: THREE.Fog;
  readonly lighting: Theme['lighting'];
  private readonly theme: Theme;
  private fence: { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial; flash: number; broken: number }[] = [];
  private padRings: THREE.Mesh[] = [];
  private boostOrbs = new Map<string, { orb: THREE.Mesh; ring: THREE.Mesh; baseY: number }>();
  private readonly upgradePickup = this.buildUpgradePickup();
  private upgradePickupId: string | null = null;
  private animatedSurface: THREE.ShaderMaterial;
  private ringSpin = new THREE.Quaternion();
  private readonly encounters: ArenaEncountersView;
  private readonly clearHorizon: THREE.Color;
  private readonly mistHorizon = new THREE.Color(0x889eac);

  constructor(readonly stage: StageDefinition = DEFAULT_STAGE, simpleDeck = false) {
    this.theme = THEMES[stage.id];
    this.lighting = this.theme.lighting;
    this.fog = new THREE.Fog(this.theme.horizon, 24*STAGE_HORIZONTAL_SCALE, 100*STAGE_HORIZONTAL_SCALE);
    this.clearHorizon = this.fog.color.clone();
    this.floorRadius = Math.max(...stage.boundary.map(p=>Math.hypot(p.x,p.z)));
    this.group.name = 'arena/' + stage.id;
    const boundaryCells: TerrainTriangle[] = [];
    const terrain = terrainTriangles(stage, boundaryCells);
    this.group.add(terrainMesh(stage,deckSurface(stage, terrain),this.theme,simpleDeck));
    this.encounters = new ArenaEncountersView(stage,terrain);
    this.group.add(this.encounters.group);
    this.buildBorder(borderEdges(stage, boundaryCells));
    this.buildBarriers();
    this.buildInteraction();
    this.group.add(this.upgradePickup.root);
    this.addSky();
    this.animatedSurface = this.addBasin();
    this.addBackdrop();
  }

  private at(p: StagePoint, lift=0): Vec3 {
    return [p.x,groundHeight(this.stage,p.x,p.z)+lift,p.z];
  }

  private buildUpgradePickup() {
    const root = new THREE.Group();
    root.name = 'skill-upgrade-chip';
    root.visible = false;
    const icon = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(0.58, 0.58, 0.23),
      new THREE.MeshStandardMaterial({ color:0x10383f, emissive:0x2696a3, emissiveIntensity:0.42, metalness:0.43, roughness:0.32 }),
    );
    // Draw the outline with the same shader as the existing plus marks and backdrop lights.
    const marks: Box[] = [{ x:0, y:0, z:0, w:0.64, h:0.64, d:0.16, color:0xffdc85 }];
    for (const z of [-0.126, 0.126]) {
      marks.push(
        { x:0, y:0, z, w:0.36, h:0.087, d:0.028, color:0xaaffed },
        { x:0, y:0, z, w:0.087, h:0.36, d:0.028, color:0xaaffed },
      );
    }
    icon.add(body, boxBatch(marks, new THREE.MeshBasicMaterial({ toneMapped:false })));
    const radius = UPGRADE_CHIP_RADIUS;
    const halo = new THREE.Mesh(
      new THREE.RingGeometry(radius*0.82, radius, 32, 1),
      new THREE.MeshBasicMaterial({ color:0x76f7d9, transparent:true, opacity:0.62, depthWrite:false, side:THREE.DoubleSide, forceSinglePass:true, toneMapped:false }),
    );
    const beacon = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.46, 1.8, 10, 1, true),
      new THREE.MeshBasicMaterial({ color:0x65e5d2, transparent:true, opacity:0.12, depthWrite:false, toneMapped:false }),
    );
    beacon.position.y = 0.96;
    root.add(halo, beacon, icon);
    return {root, halo, beacon, icon};
  }

  private buildBorder(edges: readonly EdgePair[][]) {
    const sides: number[] = [];
    const skirt: number[] = [];
    const to = (p: TerrainVertex, f: number) => ({ x:p.x*f,z:p.z*f });
    for (const pairs of edges) {
      const highlights: number[]=[];
      for (const [a,b] of pairs) {
        addQuad(sides,[a.x,a.y,a.z],[b.x,b.y,b.z],[b.x,this.theme.below+0.09,b.z],[a.x,this.theme.below+0.09,a.z]);
        addQuad(skirt,[a.x,a.y-0.15,a.z],[b.x,b.y-0.15,b.z],[b.x,b.y-0.36,b.z],[a.x,a.y-0.36,a.z]);
        addQuad(highlights,[a.x,a.y+0.025,a.z],[b.x,b.y+0.025,b.z],this.at(to(b,0.987),0.025),this.at(to(a,0.987),0.025));
      }
      // These are thin, non-overlapping strips, not closed transparent volumes.
      const material = new THREE.MeshBasicMaterial({
        color:this.theme.edge, side:THREE.DoubleSide, transparent:true, opacity:0.88, depthWrite:false, forceSinglePass:true,
      });
      const mesh=meshOf(highlights,material);
      this.fence.push({mesh,material,flash:0,broken:0});
      this.group.add(mesh);
    }
    this.group.add(meshOf(sides,new THREE.MeshStandardMaterial({color:this.theme.hull,roughness:0.71,metalness:0.23,side:THREE.DoubleSide})));
    this.group.add(meshOf(skirt,new THREE.MeshBasicMaterial({color:0x121d23,side:THREE.DoubleSide,polygonOffset:true,polygonOffsetFactor:-1})));
  }

  private buildBarriers() {
    const top: number[] = [], side: number[] = [];
    for (const b of this.stage.barriers) {
      const height=barrierHeight(b);
      const outline=sampleSegments(capsule(b.ax,b.az,b.bx,b.bz,b.r,this.stage.id==='canyon' ? 16 : 8),0.32);
      const hub={x:(b.ax+b.bx)*0.5,z:(b.az+b.bz)*0.5};
      for (let i=0;i<outline.length;i++) {
        const a=outline[i], z=outline[(i+1)%outline.length];
        addQuad(side,this.at(a,0.015),this.at(z,0.015),this.at(z,height),this.at(a,height));
        top.push(...this.at(hub,height),...this.at(z,height),...this.at(a,height));
      }
    }
    this.group.add(meshOf(top,new THREE.MeshStandardMaterial({
      color:this.theme.buffer, roughness:0.6,side:THREE.DoubleSide,
      emissive:this.theme.edge,emissiveIntensity:0.045,
    })));
    this.group.add(meshOf(side,new THREE.MeshStandardMaterial({color:this.theme.hull,roughness:0.64,side:THREE.DoubleSide})));
  }

  private buildInteraction() {
    const padMaterial = new THREE.MeshStandardMaterial({color:0x283941,emissive:this.theme.secondary,emissiveIntensity:0.16,metalness:0.58,roughness:0.48});
    const plateMaterial = new THREE.MeshStandardMaterial({color:this.theme.hull,roughness:0.5,metalness:0.48});
    const plates = [
      { values: this.stage.pads, fraction:0.92, color:this.theme.secondary, mat:padMaterial, depth:0.1 },
      { values: this.stage.boosts, fraction:0.66, color:this.theme.edge, mat:plateMaterial, depth:0.14 },
    ];
    for (const spec of plates) {
      if (!spec.values.length) continue;
      const geometry=new THREE.CylinderGeometry(1,1,spec.depth,18);
      const mesh=new THREE.InstancedMesh(geometry,spec.mat,spec.values.length);
      const o = new THREE.Object3D();
      for (const [i,v] of spec.values.entries()) {
        const y=groundHeight(this.stage,v.x,v.z);
        const ax=(groundHeight(this.stage,v.x+0.1,v.z)-groundHeight(this.stage,v.x-0.1,v.z))/0.2;
        const az=(groundHeight(this.stage,v.x,v.z+0.1)-groundHeight(this.stage,v.x,v.z-0.1))/0.2;
        const norm=new THREE.Vector3(-ax,1,-az).normalize();
        o.position.set(v.x,y+spec.depth*0.46,v.z);
        o.quaternion.setFromUnitVectors(new THREE.Vector3(0,1,0),norm);
        o.scale.set(v.r*spec.fraction,1,v.r*spec.fraction);
        o.updateMatrix();
        mesh.setMatrixAt(i,o.matrix);
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(v.r*0.51,v.r*0.77,24,1,0,Math.PI*1.74),
          new THREE.MeshBasicMaterial({color:spec.color,side:THREE.DoubleSide,forceSinglePass:true,transparent:true,opacity:0.82,depthWrite:false}),
        );
        ring.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),norm);
        ring.position.set(v.x,y+spec.depth+0.035,v.z);
        ring.userData.rotationRest=ring.quaternion.clone();
        this.group.add(ring);
        if (spec.color === this.theme.secondary) this.padRings.push(ring);
        else {
          const orb = new THREE.Mesh(new THREE.OctahedronGeometry(0.35,0),
            new THREE.MeshStandardMaterial({color:spec.color,emissive:spec.color,emissiveIntensity:1.07,roughness:0.28,metalness:0.4}));
          orb.position.set(v.x,y+0.93,v.z);
          this.group.add(orb);
          this.boostOrbs.set(v.id,{orb,ring,baseY:orb.position.y});
        }
      }
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    }
  }

  private addSky() {
    const shader = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms:{
        sky:{value:new THREE.Color(this.theme.highSky)}, horizon:{value:new THREE.Color(this.theme.horizon)},
        glow:{value:new THREE.Color(this.theme.glow)},
      },
      vertexShader:'varying vec3 vSky; void main(){ vSky=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader:[
        'varying vec3 vSky; uniform vec3 sky,horizon,glow;',
        'void main(){ vec3 d=normalize(vSky); float y=smoothstep(-.12,.60,d.y);',
        'float sun=pow(max(0.0,dot(d,normalize(vec3(-.43,.19,-.88)))),18.0);',
        'gl_FragColor=vec4(mix(horizon,sky,y)+glow*sun*.22,1.0);',
        '#include <tonemapping_fragment>',
        '#include <colorspace_fragment>',
        '}',
      ].join('\n'),
    });
    const sky=new THREE.Mesh(new THREE.SphereGeometry(128,22,14),shader);
    // Opaque pass: shade only pixels still visible behind the deck and basin.
    sky.renderOrder = 2;
    this.group.add(sky);
  }

  private addBasin() {
    const mode = this.stage.id==='harbor' ? 0 : this.stage.id==='rail' ? 1 : this.stage.id==='forge' ? 2 : 3;
    const shader = new THREE.ShaderMaterial({
      uniforms:{ tick:{value:0}, near:{value:new THREE.Color(this.theme.near)}, deep:{value:new THREE.Color(this.theme.deep)}, mode:{value:mode} },
      vertexShader:'varying vec2 vWorld; void main(){ vWorld=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader:[
        'varying vec2 vWorld; uniform vec3 near,deep; uniform float tick,mode;',
        'void main(){ vec2 p=vWorld; vec3 c;',
        'if(mode<0.5){float w=sin(p.y*1.4+sin(p.x*.33+tick*.37)*1.14+tick*.75)*.17+sin(p.y*.79-p.x*.21-tick*.48)*.13;',
        'c=mix(deep,near,.45+w)+vec3(.13,.22,.24)*pow(max(0.,w),1.3);}',
        'else if(mode<1.5){float r=sin(p.x*.12+sin(p.y*.09))*sin(p.y*.15); c=mix(deep,near,.34+.18*r);}',
        'else if(mode<2.5){float w=sin(p.x*.82+sin(p.y*.41-tick*.25)+tick*.36)*sin(p.y*.55-p.x*.13); c=mix(deep,near,.39+.24*w);}',
        'else {float bands=sin(p.y*.57+sin(p.x*.19)*1.20)*sin(p.x*.51-p.y*.25);c=mix(deep,near,.34+.15*bands);}',
        'float haze=smoothstep(24.,88.,length(p)); gl_FragColor=vec4(mix(c,deep,haze*.63),1.0);',
        '#include <tonemapping_fragment>',
        '#include <colorspace_fragment>',
        '}',
      ].join('\n'),
    });
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(150,150),shader);
    plane.renderOrder = 1;
    plane.position.y=this.theme.below;
    plane.rotation.x=-Math.PI*0.5;
    this.group.add(plane);
    return shader;
  }

  private addBackdrop() {
    const backdrop = new THREE.Group();
    backdrop.name = 'arena-backdrop';
    backdrop.scale.set(STAGE_HORIZONTAL_SCALE,1,STAGE_HORIZONTAL_SCALE);
    const items:Box[]=[];
    const glows:Box[]=[];
    const box=(x:number,y:number,z:number,w:number,h:number,d:number,color:number,yaw=0)=>items.push({x,y,z,w,h,d,color,yaw});
    const glow=(x:number,y:number,z:number,w:number,h:number,d:number,color:number,yaw=0)=>glows.push({x,y,z,w,h,d,color,yaw});
    const random=rng(502+this.stage.boundary.length);
    if (this.stage.id==='harbor') {
      // 浅水基座、装卸桥吊和被桥吊围住的堆场，形成明显的港口天际线。
      box(0,-1.42,-23.4,53,1.9,13.1,0x32475c);
      const cargo=[0x547b82,0xa15f47,0xa9936c,0x466983,0x8a5b50];
      for (let i=0;i<16;i++) {
        const x=(i%8-3.5)*4.9,z=-29+Math.floor(i/8)*4.2;
        const stack=1+Math.floor(random()*3);
        for(let j=0;j<stack;j++){
          const y=0.58+j*1.58;
          box(x,y,z,4.53,1.48,2.69,cargo[(i+j)%cargo.length]);
          for(let k=0;k<7;k++) box(x-1.87+k*.62,y,z+1.36,0.053,1.34,0.055,0xc2b5a0);
        }
      }
      for(const x of [-18.3,17.4]) {
        for(const d of [-2.7,2.7]) {
          box(x+d,4.2,-19.5,.56,9.3,.57,0xce9062);
          box(x+d,8.98,-23,.52,.47,8.6,0xaa755b);
        }
        box(x,9.18,-19.5,6.7,.49,.58,0xd09b74);
        box(x,8.9,-16,1.0,.62,13.2,0xbf7452);
        box(x,7.49,-12.4,.06,3.03,.06,0x4f544f);
        glow(x,7.8,-14,2.2,.13,.13,0xffc98e);
      }
      for (const x of [-19.5,19.5]) {
        box(x,-1.63,6.5,4.2,.91,16.2,0x37546a);
        box(x,-.72,6.2,3.45,1.36,12,0x54757e);
        box(x,.39,9.3,3,1.18,3.5,0xa6b3aa);
        glow(x,0.59,11.04,2.6,.26,.05,0x78c9d2);
      }
    } else if (this.stage.id==='rail') {
      // 谷底层错山脊，月台、铁路与站棚沿同一条山谷方向展开。
      const ridge: number[]=[];
      const mountains = [[-48,43,21,-67,0x3e5773],[-39,43,18,-54,0x577181],[-33,43,13.7,-44,0x6d8187]];
      for(const [a,b,h,z,color] of mountains){
        ridge.length=0;
        let last:Vec3=[a,0,z];
        for(let x=a+4; x<b+4; x+=4){
          const next:Vec3=[x,2+h*(0.19+random()*0.81)*(0.64+0.36*Math.abs(x)/45),z];
          addQuad(ridge,[last[0],-4,last[2]],last,next,[next[0],-4,next[2]]);
          last=next;
        }
        backdrop.add(meshOf(ridge,new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide})));
      }
      for(const x of [-11.8,10.9]) {
        box(x,-1.25,-18,8.9,1.22,11.7,0x415063);
        box(x,.65,-21,8.4,4.5,5.5,0x60768a);
        box(x,3.04,-20.4,9.2,.24,6.85,0x92a9ad);
        for(let i=0;i<4;i++){
          const px=x-3+2*i;
          box(px,1.15,-17.6,.23,4.36,.26,0x384d65);
          glow(px,1.51,-18.24,1.1,0.83,.05,0xadc5c6);
        }
        glow(x,2.93,-17.25,8.4,.083,.05,0x8fd9dc);
      }
      for (const z of [-14.8,-12.48]) {
        box(0,-2.22,z,63,.08,.13,0xbac1bb);
      }
      for(let x=-30;x<=30;x+=1.0) box(x,-2.29,-13.64,.28,.08,2.8,0x3c484a);
      for (const s of [-1,1]) {
        box(s*23,-.59,-13.62,8.1,2.55,2.09,0xb6bec2);
        box(s*23,-.01,-12.53,7.9,.57,.08,0x293e52);
        glow(s*23,-.1,-12.484,6.98,.37,.035,0x9fcbca);
      }
      const trees: number[] = [];
      for (let i=0;i<30;i++){
        const x=(random()-0.5)*70,z=-31+random()*11;
        const peak=1.6+random()*4.2,r=peak*.25;
        trees.push(x-r,-.3,z,x+r,-.3,z,x,peak,z);
      }
      backdrop.add(meshOf(trees,new THREE.MeshBasicMaterial({color:0x394e58,side:THREE.DoubleSide})));
    } else if (this.stage.id==='canyon') {
      // The large rock masses and watch posts sit outside the walkable arena.
      for (const cliff of [
        { depth:-47, left:-54, right:54, height:19, tint:0x555567 },
        { depth:-33, left:-44, right:44, height:13, tint:0x716475 },
        { depth:-22, left:-38, right:38, height:8.5, tint:0x8d706e },
      ]) {
        const face:number[] = [], layers:number[] = [];
        let high:Vec3 = [cliff.left,cliff.height*(0.46+0.35*random()),cliff.depth];
        let low:Vec3 = [cliff.left,-4.8,cliff.depth+2.8];
        for (let x=cliff.left+3; x<=cliff.right; x+=3) {
          const h = cliff.height*(0.34+0.39*random()+0.35*Math.pow(Math.abs(x)/cliff.right,0.82));
          const nextH:Vec3=[x,h,cliff.depth-0.50*random()];
          const nextL:Vec3=[x,-4.8,cliff.depth+2.8];
          addQuad(face,low,nextL,nextH,high);
          const layer=(a:Vec3,b:Vec3,k:number):Vec3=>[
            THREE.MathUtils.lerp(a[0],b[0],k),THREE.MathUtils.lerp(a[1],b[1],k),THREE.MathUtils.lerp(a[2],b[2],k)+0.035,
          ];
          for (const t of [.34,.61]) addQuad(layers,layer(low,high,t),layer(nextL,nextH,t),layer(nextL,nextH,t+.028),layer(low,high,t+.028));
          high=nextH;low=nextL;
        }
        backdrop.add(meshOf(face,new THREE.MeshBasicMaterial({color:cliff.tint,side:THREE.DoubleSide})));
        backdrop.add(meshOf(layers,new THREE.MeshBasicMaterial({color:0xd4a28b,transparent:true,opacity:.24,side:THREE.DoubleSide})));
      }
      for(const x of [-21.4,20.7]){
        box(x,-1.4,-4.4,7.3,3.9,6.2,0x544952);
        box(x,2.3,-4.7,3.7,4.7,3.5,0x55616b);
        box(x,4.7,-4.7,4.3,.30,4.1,0x81918f);
        for(const dx of [-1.25,1.25]) box(x+dx,5.8,-4.7,.16,2.2,.16,0x948174);
        glow(x,3.22,-2.93,2.7,.22,.05,0xa8ecd9);
      }
    } else {
      // 可辨认的铸造炉、出料线和吊梁。热流在实战边界外，场内的暖色线只是导向。
      box(0,-1.05,-24.3,57,3.0,18.1,0x473839);
      for(const x of [-16.7,0,16.7]){
        box(x,2.35,-23.3,9.7,6.1,7.05,0x5f4a4a);
        box(x,5.5,-22.3,10.3,.55,6.9,0x72605a);
        box(x,6.79,-23.9,4.3,2.4,2.26,0x463d47);
        glow(x,1.0,-19.65,4.52,2.04,.08,0xff6538);
        glow(x,3.19,-19.68,8.62,.12,.09,0xffbe6e);
        for(const d of [-3.42,3.42]) box(x+d,1.65,-19.63,.39,3.72,.48,0x3f343d);
      }
      for(const x of [-25,25]) {
        box(x,6.22,-18.5,.67,13.7,.67,0x967367);
        box(x,6.22,0,.61,13.7,.61,0x866576);
        box(x,12.8,-9.2,.67,.71,19.1,0x866576);
      }
      box(0,12.25,-17.4,52,1.44,.95,0x907367);
      for(let x=-23;x<24;x+=4.1) glow(x,11.7,-16.88,2.33,.12,.06,0xffba69);
      for(let s of [-1,1]){
        box(s*17.25,-1.34,1.6,1.85,.76,16.4,0x74463e);
        glow(s*17.25,-.95,1.6,.67,.038,14.6,0xff7f41);
      }
    }
    if(items.length) backdrop.add(boxBatch(items,new THREE.MeshStandardMaterial({roughness:0.74,metalness:0.18})));
    if(glows.length) backdrop.add(boxBatch(glows,new THREE.MeshBasicMaterial({toneMapped:false})));
    this.group.add(backdrop);
  }

  flashFence(angle: number) {
    const fence=this.fence[stageEdgeIndex(this.stage,angle)];
    if (fence) fence.flash=1;
  }

  breakFence(angle: number) {
    const fence=this.fence[stageEdgeIndex(this.stage,angle)];
    if (fence) {fence.broken=1.6; fence.mesh.visible=false;}
  }

  resetFence() {
    for(const f of this.fence) {f.mesh.visible=true; f.broken=0; f.flash=0;}
  }

  update(dt: number, now: number) {
    this.encounters.update(dt,now);
    const mist=this.encounters.fogMix;
    this.fog.near=(24-mist*14)*STAGE_HORIZONTAL_SCALE;
    this.fog.far=(100-mist*36)*STAGE_HORIZONTAL_SCALE;
    this.fog.color.lerpColors(this.clearHorizon,this.mistHorizon,mist*.72);
    for(const [i,f] of this.fence.entries()){
      f.flash=Math.max(0,f.flash-dt*3);
      if(f.broken>0){
        f.broken=Math.max(0,f.broken-dt);
        if(f.broken===0) f.mesh.visible=true;
      }
      f.material.opacity=0.76+Math.sin(now*1.7+i*.81)*0.13+f.flash*.1;
      f.material.color.setHex(f.flash>.08?0xffffff:this.theme.edge);
    }
    this.animatedSurface.uniforms.tick.value=now;
    for(const [i,r] of this.padRings.entries()){
      r.quaternion.copy(r.userData.rotationRest).multiply(this.ringSpin.setFromAxisAngle(ROTATE_RING,now*1.5+i));
      const scale=0.96+Math.sin(now*3.8+i)*0.068;
      r.scale.set(scale,scale,1);
    }
    for(const b of this.boostOrbs.values()){
      if(!b.orb.visible) continue;
      b.orb.position.y=b.baseY+Math.sin(now*3.4)*0.11;
      b.orb.rotation.set(now*1.2,now*2.1,0);
      b.ring.quaternion.copy(b.ring.userData.rotationRest).multiply(this.ringSpin.setFromAxisAngle(ROTATE_RING,-now*1.22));
    }
    const {root, icon, halo, beacon} = this.upgradePickup;
    if (root.visible) {
      icon.position.y = 0.87 + Math.sin(now * 3.2) * 0.10;
      icon.rotation.set(0.08, now * 1.2, 0);
      halo.material.opacity = 0.61 + Math.sin(now * 3.2) * 0.14;
      beacon.material.opacity = 0.11 + Math.sin(now * 3.2) * 0.04;
    }
  }

  setBoosts(boosts?: BoostSnapshot[]) {
    if (!boosts) return;
    for (const b of boosts) {
      const item=this.boostOrbs.get(b.id);
      if(item){item.orb.visible=b.active;item.ring.visible=b.active;}
    }
  }

  setEncounterWorld(world?:ArenaWorldSnapshot) { this.encounters.setWorld(world); }

  warmNeutralGraphics(renderer: Pick<THREE.WebGLRenderer, 'compileAsync'>, camera: THREE.Camera, scene: THREE.Scene) {
    return this.encounters.warmNeutralGraphics(renderer, camera, scene);
  }

  takeReadyNeutralSample() { return this.encounters.takeReadySample(); }

  setUpgradePickups(pickups?: ReadonlyArray<TerrainVertex & { id: string; active: boolean }>) {
    // The authoritative simulation makes only one chip active at a time.
    const pickup = pickups?.find(p => p.active);
    const {root, halo} = this.upgradePickup;
    root.visible = Boolean(pickup);
    if (!pickup || pickup.id === this.upgradePickupId) return;
    this.upgradePickupId = pickup.id;
    const {x, y, z} = pickup;
    root.position.set(x, y, z);
    const dx = (groundHeight(this.stage,x+0.1,z)-groundHeight(this.stage,x-0.1,z))/0.2;
    const dz = (groundHeight(this.stage,x,z+0.1)-groundHeight(this.stage,x,z-0.1))/0.2;
    halo.position.y = 0.045;
    halo.quaternion.setFromUnitVectors(ROTATE_RING, new THREE.Vector3(-dx,1,-dz).normalize());
  }

  dispose() {
    this.encounters.dispose();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    this.group.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      geometries.add(object.geometry);
      for (const m of [object.material].flat()) {
        materials.add(m);
        if ('map' in m && m.map instanceof THREE.Texture) textures.add(m.map);
      }
      if (object instanceof THREE.InstancedMesh) object.dispose();
    });
    for (const tex of textures) tex.dispose();
    for (const mat of materials) mat.dispose();
    for (const geo of geometries) geo.dispose();
    this.group.clear();
    this.fence.length = 0;
    this.padRings.length = 0;
    this.boostOrbs.clear();
  }
}
