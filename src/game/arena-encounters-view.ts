import * as THREE from 'three';
import { getArenaLayout } from '../shared/arena-encounters.js';
import type { ArenaWorldSnapshot } from '../shared/arena-encounters.js';
import { groundHeight } from '../shared/stages.js';
import type { StageDefinition, TerrainTriangle } from '../shared/stages.js';

type Spot = { id:string; x:number; z:number; r:number };
type ItemKind = ArenaWorldSnapshot['items'][number]['kind'];
type PatchKind = 'grass' | 'heal' | 'camp' | 'cache' | 'warning' | 'lava';
type Patch = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
type TerrainStrip = { triangles: readonly TerrainTriangle[]; minX: number; maxX: number };

const PATCH_TINT: Record<PatchKind, number> = {
  grass: 0x348282, heal: 0x66ffbe, camp: 0xd7a77b, cache:0x6aaacb, warning: 0xffba55, lava: 0xff532c,
};
const PATCH_MODE: Record<PatchKind, number> = { grass:0, heal:1, camp:2, cache:2, warning:3, lava:4 };

// Use a subset of the actual deck triangles. The circle is cut in the shader,
// not a floating disc that would intersect slopes or leave ground gaps.
function markGround(strips: readonly TerrainStrip[], s: Spot, kind: PatchKind): Patch {
  const vertices: number[] = [];
  const left = s.x - s.r, right = s.x + s.r, near = s.z - s.r, far = s.z + s.r;
  for (const strip of strips) {
    if (strip.maxX < left || strip.minX > right) continue;
    for (const t of strip.triangles) {
      if (t.every(p=>p.x<left) || t.every(p=>p.x>right) || t.every(p=>p.z<near) || t.every(p=>p.z>far)) continue;
      for (const p of t) vertices.push(p.x,p.y+.026,p.z);
    }
  }
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(vertices,3));
  const mat = new THREE.ShaderMaterial({
    transparent:true, depthWrite:false, polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1,
    uniforms:{ center:{ value:new THREE.Vector2(s.x,s.z) }, radius:{ value:s.r }, mode:{ value:PATCH_MODE[kind] },
      tint:{ value:new THREE.Color(PATCH_TINT[kind]) }, clock:{value:0} },
    vertexShader:`varying vec2 groundPos;
      void main(){ groundPos=position.xz; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
    fragmentShader:`varying vec2 groundPos;
      uniform vec2 center; uniform vec3 tint; uniform float radius, mode, clock;
      void main(){
        vec2 q=(groundPos-center)/radius; float d=length(q); if(d>1.0)discard;
        float rim=smoothstep(.89,.92,d)*(1.-smoothstep(.97,1.,d));
        float a=atan(q.y,q.x); float dash=step(.39,fract(a*2.55));
        vec3 c=tint; float opacity=0.;
        if(mode<.5){ opacity=.20+.35*rim*dash; c=mix(tint*.55,tint,rim); }
        else if(mode<1.5){
          vec2 h=abs(q); float plus=max((1.-step(.085,h.x))*(1.-step(.42,h.y)),(1.-step(.42,h.x))*(1.-step(.085,h.y)));
          opacity=.22+.55*rim+.59*plus;
        } else if(mode<2.5){
          float diamond=1.-smoothstep(.036,.061,abs(abs(q.x)+abs(q.y)-.59));
          opacity=.07+.36*rim*dash+.45*diamond;
        } else if(mode<3.5){
          float hashLine=step(.75,fract((q.x+q.y)*9.));
          opacity=.15+.64*rim+.27*hashLine*(1.-smoothstep(.76,.9,d));
        } else {
          float wave=sin(q.x*13.+sin(q.y*14.)+clock*1.4)*sin(q.y*12.-clock*1.1);
          float veins=pow(max(0.,wave),5.);
          c=mix(tint*.56,tint*1.28,veins+rim*.34);
          opacity=.84+.12*rim;
        }
        gl_FragColor=vec4(c,clamp(opacity,0.,1.));
        #include <colorspace_fragment>
      }`,
  });
  const out = new THREE.Mesh(geo,mat);
  out.name=`resource/${kind}/${s.id}`;
  out.renderOrder=2;
  return out;
}

function rand(seed:number) {
  return () => { seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296; };
}

function vegetation(stage: StageDefinition, sites:readonly Spot[]) {
  // Three folded leaves per tuft, one batch for the whole map.
  const xyz:number[]=[];
  for (let j=0;j<3;j++){
    const a=j*2.0944, sx=Math.cos(a), sz=Math.sin(a), sideX=-sz*.12, sideZ=sx*.12;
    xyz.push(-sideX,0,-sideZ, sideX,0,sideZ, sx*.13,.48,sz*.13,
      sideX,0,sideZ,sx*.13,.48,sz*.13,sx*.29,.81,sz*.29);
  }
  const g=new THREE.BufferGeometry().setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
  g.computeVertexNormals();
  const n=21;
  const m=new THREE.InstancedMesh(g,new THREE.MeshStandardMaterial({roughness:1,side:THREE.DoubleSide}),sites.length*n);
  const colors = stage.id==='forge' ? [0x335653,0x5d9871,0x83b589]
    : stage.id==='canyon' ? [0x566737,0x738849,0xc4bc66]
    : stage.id==='rail' ? [0x305f59,0x438974,0x7cb696] : [0x32675d,0x528d73,0x96be89];
  const tmp=new THREE.Object3D(), hue=new THREE.Color(), r=rand(811+stage.boundary.length);
  let i=0;
  for(const b of sites) for(let j=0;j<n;j++){
    const angle=j*2.399963, spread=(b.r-.26)*Math.sqrt((j+.34)/n);
    const x=b.x+Math.cos(angle)*spread,z=b.z+Math.sin(angle)*spread;
    tmp.position.set(x,groundHeight(stage,x,z)+.011,z);
    tmp.rotation.set((r()-.5)*.30,r()*Math.PI*2,(r()-.5)*.22);
    const h=.28+r()*.67;
    tmp.scale.set(.68+r()*.42,h,.70+r()*.41);
    tmp.updateMatrix();m.setMatrixAt(i,tmp.matrix);m.setColorAt(i++,hue.setHex(colors[j%colors.length]));
  }
  m.instanceMatrix.needsUpdate=true;
  if(m.instanceColor)m.instanceColor.needsUpdate=true;
  m.computeBoundingSphere();m.name='resource/grass-blades';
  return m;
}

interface Part { g:THREE.BufferGeometry; at:[number,number,number]; s:[number,number,number]; c:number; yaw?:number; roll?:number; }
function sculpture(parts: Part[]) {
  const pos:number[]=[], rgb:number[]=[], tmp=new THREE.Object3D(), v=new THREE.Vector3(), c=new THREE.Color();
  for(const p of parts){
    const geom=p.g.index?p.g.toNonIndexed():p.g;
    const attr=geom.getAttribute('position');
    tmp.position.set(...p.at);tmp.rotation.set(0,p.yaw??0,p.roll??0);tmp.scale.set(...p.s);tmp.updateMatrix();c.setHex(p.c);
    for(let i=0;i<attr.count;i++){
      v.fromBufferAttribute(attr,i).applyMatrix4(tmp.matrix);pos.push(v.x,v.y,v.z);rgb.push(c.r,c.g,c.b);
    }
    if(geom!==p.g)geom.dispose();
    p.g.dispose();
  }
  const out=new THREE.BufferGeometry();out.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  out.setAttribute('color',new THREE.Float32BufferAttribute(rgb,3));out.computeVertexNormals();return out;
}

function sentinelGeometry() {
  const shell=(at:Part['at'],s:Part['s'],c:number,yaw=0):Part=>({g:new THREE.DodecahedronGeometry(1,0),at,s,c,yaw});
  const cube=(at:Part['at'],s:Part['s'],c:number,roll=0):Part=>({g:new THREE.BoxGeometry(1,1,1),at,s,c,roll});
  return sculpture([
    shell([0,.45,0],[.53,.44,.45],0x526472,.3),
    shell([-.43,.25,.05],[.26,.25,.29],0x63768a,.6), shell([.43,.25,.05],[.26,.25,.29],0x63768a,-.3),
    shell([-.22,.13,.22],[.22,.16,.27],0x344958,.9),shell([.22,.13,.22],[.22,.16,.27],0x344958,.7),
    shell([0,.69,.15],[.33,.22,.30],0x6a8297,.3),
    {g:new THREE.OctahedronGeometry(1,0),at:[0,.77,-.13],s:[.16,.43,.16],c:0xbab0ff,roll:.15},
    cube([-.13,.71,.433],[.105,.055,.03],0xffce9a,-.14),cube([.13,.71,.433],[.105,.055,.03],0xffce9a,.14),
  ]);
}

function itemGeometry(kind: ItemKind) {
  const box=(at:Part['at'],s:Part['s'],c:number,roll=0):Part=>({g:new THREE.BoxGeometry(1,1,1),at,s,c,roll});
  const jewel=(s:Part['s'],c:number):Part=>({g:new THREE.OctahedronGeometry(1,0),at:[0,0,0],s,c});
  const cylinder=(at:Part['at'],size:Part['s'],c:number):Part=>({g:new THREE.CylinderGeometry(1,1,1,8),at,s:size,c});
  switch(kind){
    case 'revive': return sculpture([
      {...jewel([.27,.48,.12],0xe5ad52),at:[.035,.06,0],roll:-.36},
      box([-.034,-.04,.05],[.065,.70,.10],0xfff2b7,-.36),
      box([.096,.016,.081],[.06,.31,.055],0xffde91, .73),box([.15,.18,.067],[.051,.26,.05],0xffde91,.76),
      box([-.103,.005,.079],[.055,.30,.055],0xffde91,-.78),box([-.054,.17,.065],[.051,.23,.05],0xffde91,-.73),
    ]);
    case 'ward': return sculpture([jewel([.41,.35,.23],0x4b8ce4),jewel([.25,.20,.285],0x92e6ff)]);
    case 'tonic': return sculpture([cylinder([0,-.05,0],[.25,.52,.25],0x48bd87),
      cylinder([0,.253,0],[.147,.12,.147],0xc0ffe8),box([0,-.05,.239],[.30,.07,.055],0xe1ffe5),box([0,-.05,.239],[.07,.30,.055],0xe1ffe5)]);
  }
}

interface MonsterView { root:THREE.Group; body:THREE.Mesh; fill:THREE.Sprite; attackIn:number; warning?:Patch; }
interface ItemView { root:THREE.Group; figure:THREE.Mesh; kind: ItemKind; }

export class ArenaEncountersView {
  readonly group=new THREE.Group();
  private readonly rocks=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.8,metalness:.12,flatShading:true});
  private readonly alertRocks=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.8,emissive:0xf85832,emissiveIntensity:.32,flatShading:true});
  private readonly drops=new THREE.MeshStandardMaterial({vertexColors:true,roughness:.38,metalness:.23,flatShading:true});
  private readonly hpBack=new THREE.SpriteMaterial({color:0x1c2431,depthTest:false,depthWrite:false,fog:false});
  private readonly hpOn=new THREE.SpriteMaterial({color:0xe3b9ff,depthTest:false,depthWrite:false,fog:false});
  private readonly monsterShape=sentinelGeometry();
  private readonly itemShapes=new Map<ItemKind,THREE.BufferGeometry>();
  private readonly monsters=new Map<string,MonsterView>();
  private readonly items=new Map<string,ItemView>();
  private readonly vents=new Map<string,{ patch:Patch; site:Spot }>();
  private latest: ArenaWorldSnapshot|undefined;
  private neutralWarmupStep = 0;
  private readonly readySamples: THREE.Object3D[] = [];
  private disposed = false;
  private fogTarget=0;
  fogMix=0;

  private readonly strips: TerrainStrip[] = [];

  constructor(stage:StageDefinition, triangles:readonly TerrainTriangle[]){
    // The deck is emitted column by column. Keep its original triangle order within each patch.
    for (let i = 0; i < triangles.length; i += 64) {
      const batch = triangles.slice(i, i + 64);
      let minX = Infinity, maxX = -Infinity;
      for (const [a,b,c] of batch) {
        minX = Math.min(minX, a.x, b.x, c.x);
        maxX = Math.max(maxX, a.x, b.x, c.x);
      }
      this.strips.push({ triangles: batch, minX, maxX });
    }
    const layout=getArenaLayout(stage);
    this.group.name='arena-encounters';
    this.group.visible=false;
    if(layout.bushes.length)this.group.add(vegetation(stage,layout.bushes));
    for(const b of layout.bushes)this.group.add(markGround(this.strips,b,'grass'));
    for(const h of layout.healing)this.group.add(markGround(this.strips,h,'heal'));
    for(const c of layout.camps)this.group.add(markGround(this.strips,c,'camp'));
    for(const i of layout.items)this.group.add(markGround(this.strips,i,'cache'));
  }

  warmNeutralGraphics(renderer: Pick<THREE.WebGLRenderer, 'compileAsync'>, camera: THREE.Camera, scene: THREE.Scene) {
    if (this.neutralWarmupStep >= 2) return false;
    // Exact first-visible sentinel variants, without adding a renderable to the arena.
    const sample = this.neutralWarmupStep++ === 0
      ? new THREE.Mesh(this.monsterShape, this.rocks) : new THREE.Sprite(this.hpBack);
    try {
      void renderer.compileAsync(sample, camera, scene).then(() => {
        if (!this.disposed) this.readySamples.push(sample);
      }).catch(() => {});
    } catch { /* The first ordinary draw remains the fallback. */ }
    return true;
  }

  takeReadySample() {
    const sample = this.readySamples.shift();
    if (sample) {
      // Submit the real vertex buffers and initialize uniforms, with every vertex outside the arena camera.
      sample.frustumCulled = false;
      sample.position.y = -10000;
    }
    return sample;
  }

  private monster(id:string) {
    let v=this.monsters.get(id);
    if(v)return v;
    const root=new THREE.Group();root.name='neutral/'+id;
    const body=new THREE.Mesh(this.monsterShape,this.rocks);root.add(body);
    const back=new THREE.Sprite(this.hpBack),fill=new THREE.Sprite(this.hpOn);
    back.position.set(0,1.20,0);back.scale.set(.81,.112,1);back.renderOrder=8;
    fill.center.set(0,.5);fill.position.set(-.377,1.20,.004);fill.scale.set(.754,.064,1);fill.renderOrder=9;
    root.add(back,fill);this.group.add(root);v={root,body,fill,attackIn:-1};this.monsters.set(id,v);
    return v;
  }

  private item(id:string, kind:ItemKind){
    let item=this.items.get(id);
    if(item && item.kind===kind)return item;
    if(item)this.group.remove(item.root);
    let g=this.itemShapes.get(kind);
    if(!g){g=itemGeometry(kind);this.itemShapes.set(kind,g);}
    const root=new THREE.Group(),figure=new THREE.Mesh(g,this.drops);
    root.name='arena-item/'+kind+'/'+id;root.add(figure);this.group.add(root);
    item={root,figure,kind};this.items.set(id,item);return item;
  }

  setWorld(world?:ArenaWorldSnapshot){
    if(world===this.latest)return;
    this.latest=world;this.group.visible=Boolean(world);
    const event=world?.event;
    this.fogTarget=event?.kind==='fog'?(event.phase==='active'?1:.27):0;
    for(const v of this.monsters.values()){ v.root.visible=false; if(v.warning)v.warning.visible=false; }
    for(const v of this.items.values())v.root.visible=false;
    for(const v of this.vents.values())v.patch.visible=false;
    for(const mob of world?.monsters??[]){
      if(!mob.active)continue;
      const v=this.monster(mob.id);
      const k=Math.max(.8,Math.min(1.3,mob.r/.73));
      v.root.position.set(mob.x,mob.y,mob.z);v.root.scale.setScalar(k);v.root.visible=true;
      v.fill.scale.x=.754*Math.max(0,Math.min(1,mob.hp/Math.max(1,mob.maxHp)));
      v.attackIn=mob.attackIn??-1;
      v.body.material=v.attackIn>0?this.alertRocks:this.rocks;
      if(v.attackIn>0 && mob.attackR>0){
        if(!v.warning){
          v.warning=markGround(this.strips,{...mob,id:'sentinel-'+mob.id,r:mob.attackR},'warning');
          v.warning.renderOrder=3;this.group.add(v.warning);
        }
        v.warning.visible=true;
      }
    }
    for(const pos of world?.items??[]){
      if(!pos.active)continue;
      const v=this.item(pos.id,pos.kind);v.root.position.set(pos.x,pos.y,pos.z);v.root.visible=true;
    }
    if(event?.kind!=='lava')return;
    for(const area of event.areas){
      let v=this.vents.get(area.id);
      if(!v || v.site.x!==area.x || v.site.z!==area.z || v.site.r!==area.r){
        if(v){this.group.remove(v.patch);v.patch.geometry.dispose();v.patch.material.dispose();}
        const patch=markGround(this.strips,area,'warning');this.group.add(patch);
        v={patch,site:area};this.vents.set(area.id,v);
      }
      const k=event.phase==='warning'?'warning':'lava';
      v.patch.material.uniforms.mode.value=PATCH_MODE[k];v.patch.material.uniforms.tint.value.setHex(PATCH_TINT[k]);
      v.patch.name='resource/'+k+'/'+area.id;v.patch.visible=true;
    }
  }

  update(dt:number, now:number){
    this.fogMix+=(this.fogTarget-this.fogMix)*Math.min(1,3.2*dt);
    if(Math.abs(this.fogMix-this.fogTarget)<.001)this.fogMix=this.fogTarget;
    for(const [id,v] of this.monsters){
      if(!v.root.visible)continue;
      const pulse=now*2.2+id.length;
      v.body.position.y=.022*(1+Math.sin(pulse));
      const tilt=v.attackIn>0?.17:.0;
      v.body.rotation.set(tilt+Math.sin(pulse)*.025,Math.sin(pulse*.47)*.23,0);
    }
    for(const [id,v] of this.items){
      if(!v.root.visible)continue;
      v.figure.rotation.y=now*1.8+id.length;
      v.figure.position.y=.67+Math.sin(now*3+id.length)*.10;
    }
    for(const v of this.vents.values())if(v.patch.visible)v.patch.material.uniforms.clock.value=now;
  }

  dispose(){
    this.disposed = true;
    this.strips.length = 0;
    this.readySamples.length = 0;
    const geometries=new Set<THREE.BufferGeometry>([this.monsterShape,...this.itemShapes.values()]);
    const materials=new Set<THREE.Material>([this.rocks,this.alertRocks,this.drops,this.hpBack,this.hpOn]);
    this.group.traverse(o=>{
      if(o instanceof THREE.InstancedMesh)o.dispose();
      if(!(o instanceof THREE.Mesh))return;
      geometries.add(o.geometry);
      for(const mat of [o.material].flat())materials.add(mat);
    });
    for(const g of geometries)g.dispose();
    for(const mat of materials)mat.dispose();
    this.group.removeFromParent();this.group.clear();
    this.monsters.clear();this.items.clear();this.vents.clear();this.itemShapes.clear();
  }
}
