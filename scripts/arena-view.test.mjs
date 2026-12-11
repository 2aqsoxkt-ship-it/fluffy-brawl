import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';
import * as THREE from 'three';

const paint = Object.fromEntries('arc beginPath closePath fill fillRect fillText lineTo moveTo setLineDash stroke'
  .split(' ').map(method => [method, () => {}]));
const context=vm.createContext({ document: { createElement: () => ({ getContext: () => paint }) } });
const three=new vm.SyntheticModule(Object.keys(THREE),function(){
  for(const [name,value] of Object.entries(THREE))this.setExport(name,value);
},{context});
const modules=new Map();
function source(url){
  if(!modules.has(url.href))modules.set(url.href,new vm.SourceTextModule(
    stripTypeScriptTypes(readFileSync(url,'utf8'),{mode:'transform'}),{context,identifier:url.href}));
  return modules.get(url.href);
}
async function load(path){
  const m=source(new URL('../src/'+path,import.meta.url));
  if(m.status==='unlinked')await m.link((id,file)=>id==='three'?three:source(new URL(id.replace(/\.js$/,'.ts'),file.identifier)));
  if(m.status==='linked')await m.evaluate();return m.namespace;
}

const { STAGES, groundHeight, terrainTriangles, deckSurface, nearStageEdge, barrierContact }=await load('shared/stages.ts');
const { getArenaLayout }=await load('shared/arena-encounters.ts');
const { ArenaEncountersView }=await load('game/arena-encounters-view.ts');
const { Arena }=await load('game/arena.ts');
const extents={harbor:[13.3,9],rail:[13,10],forge:[13,9.4],canyon:[15.2,11.1]};
const area=points=>Math.abs(points.reduce((a,p,i)=>{const k=points[(i+1)%points.length];return a+p.x*k.z-k.x*p.z;},0))*.5;

test('all four terrain aprons extend physical extents and keep spawns and resource circles on deck',()=>{
  for(const s of Object.values(STAGES)){
    const [x,z]=extents[s.id];
    const priorApron = s.id === 'canyon' ? 1.16 : 1.18;
    const spanX=Math.max(...s.boundary.map(p=>p.x)),spanZ=Math.max(...s.boundary.map(p=>p.z));
    assert.ok(spanX/(x*priorApron)>1.44&&spanX/(x*priorApron)<1.46&&spanZ/(z*priorApron)>1.44&&spanZ/(z*priorApron)<1.46,s.id);
    const layout=getArenaLayout(s);
    for(const sites of Object.values(layout))for(const p of sites){
      assert.ok(nearStageEdge(s,p.x,p.z).clearance>=p.r+.10,s.id+' '+p.id);
      assert.ok(s.barriers.every(b=>!barrierContact(p.x,p.z,p.r,b)),s.id+' '+p.id+' overlap barrier');
    }
    for(const group of [s.spawns.duel,s.spawns.trio])for(const [i,p] of group.entries()){
      assert.ok(nearStageEdge(s,p.x,p.z).clearance>3,s.id+' spawn edge');
      for(const other of group.slice(i+1))assert.ok(Math.hypot(p.x-other.x,p.z-other.z)>10);
      assert.ok(s.barriers.every(b=>!barrierContact(p.x,p.z,.9,b)),s.id+' spawn barrier');
    }
    const t=terrainTriangles(s);
    assert.ok(Math.abs(t.reduce((sum,p)=>sum+area(p),0)-area(s.boundary))<1e-6,s.id+' deck union');
    for(const [a,b,c] of t){
      const px=(a.x+b.x+c.x)/3,pz=(a.z+b.z+c.z)/3;
      assert.ok(Math.abs(groundHeight(s,px,pz)-(a.y+b.y+c.y)/3)<1e-5,s.id+' render floor continuity');
    }
  }
});

test('actual terrain hazard marker and battle resources follow snapshot visibility, fog and draw budget',()=>{
  const s=STAGES.canyon,layout=getArenaLayout(s),view=new ArenaEncountersView(s,terrainTriangles(s));
  assert.equal(view.group.visible,false,'old rooms get no encounter markers');
  const monsters=layout.camps.map(p=>({...p,y:groundHeight(s,p.x,p.z),active:true,hp:20,maxHp:48,attackIn:.5,attackR:2.12}));
  const items=layout.items.map(p=>({...p,y:groundHeight(s,p.x,p.z),active:true}));
  const areas=layout.lava.slice(0,2);
  const w={ monsters,items,event:{kind:'lava',phase:'warning',areas,remainingSec:2},nextEventSec:0 };
  view.setWorld(w);view.update(.016,.44);
  assert.equal(view.group.visible,true);
  const neighbors=kind=>view.group.children.filter(c=>c.visible&&c.name.startsWith(kind));
  assert.equal(neighbors('resource/warning/').length,4);
  assert.equal(neighbors('arena-item/').length,3);
  assert.equal(neighbors('neutral/').length,2);
  let calls=0;
  view.group.traverseVisible(o=>{if(o instanceof THREE.Mesh||o instanceof THREE.Sprite)calls++;});
  assert.ok(calls<=23,'encounter submissions per frame: '+calls);
  for(const p of areas){
    const patch=view.group.getObjectByName('resource/warning/'+p.id);
    assert.deepEqual(patch.material.uniforms.center.value.toArray(),[p.x,p.z]);
    assert.equal(patch.material.uniforms.radius.value,p.r);
    const pos=patch.geometry.getAttribute('position');
    assert.ok(pos.count>9);
    for(let i=0;i<pos.count;i++)assert.ok(Math.abs(pos.getY(i)-.026-groundHeight(s,pos.getX(i),pos.getZ(i)))<1e-6);
  }
  view.setWorld({...w,event:{...w.event,phase:'active'}});
  assert.equal(neighbors('resource/lava/').length,2);
  assert.equal(neighbors('resource/warning/').length,2,'sentinels keep independent amber warning');
  view.setWorld({...w,monsters:monsters.map(m=>({...m,active:false})),items:items.map(b=>({...b,active:false})),event:{...w.event,kind:'fog',areas:[],phase:'active'}});
  for(let i=0;i<30;i++)view.update(.1,i*.1);
  assert.equal(neighbors('neutral/').length,0);
  assert.equal(neighbors('arena-item/').length,0);
  assert.equal(neighbors('resource/lava/').length,0);
  assert.ok(view.fogMix>.995);
  view.setWorld(undefined);
  for(let i=0;i<30;i++)view.update(.1,i*.1);
  assert.equal(view.group.visible,false);assert.ok(view.fogMix<.005);
  view.dispose();assert.equal(view.group.children.length,0);
});

test('the upgrade chip outline and plus marks reuse the backdrop light layout in one draw', () => {
  const arena = new Arena(STAGES.harbor);
  const pickup = arena.group.getObjectByName('skill-upgrade-chip');
  const backdrop = arena.group.getObjectByName('arena-backdrop');
  const lights = backdrop.children.find(x => x.isInstancedMesh && x.material.isMeshBasicMaterial);
  const icon = pickup.children.find(x => x.isGroup);
  const marks = icon.children.find(x => x.isInstancedMesh);
  assert.equal(icon.children.length, 2, 'one draw for body, one for all marks');
  assert.equal(marks.count, 5);
  assert.equal(marks.material.toneMapped, lights.material.toneMapped);
  assert.equal(marks.material.transparent, lights.material.transparent);
  assert.deepEqual(Object.keys(marks.geometry.attributes), Object.keys(lights.geometry.attributes));
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), scale = new THREE.Vector3(), colour = new THREE.Color();
  marks.getMatrixAt(0, matrix);
  matrix.decompose(position, new THREE.Quaternion(), scale);
  assert.deepEqual(position.toArray(), [0, 0, 0]);
  assert.deepEqual(scale.toArray().map(n => +n.toFixed(2)), [.64, .64, .16]);
  marks.getColorAt(0, colour);
  assert.equal(colour.getHex(), 0xffdc85);
  assert.equal(pickup.visible, false);
  arena.setUpgradePickups([{id:'actual',x:1,y:2,z:3,active:true}]);
  assert.equal(pickup.visible, true);
  assert.deepEqual(pickup.position.toArray(), [1, 2, 3]);
  arena.dispose();
});

test('only boundary cells are needed to reproduce every fence segment', () => {
  for (const stage of Object.values(STAGES)) {
    const rim = [];
    const deck = terrainTriangles(stage, rim);
    assert.ok(rim.length > 0 && rim.length < deck.length / 5, stage.id);
    function border(triangles) {
      const segments = [];
      for (const t of triangles) for (let i = 0; i < 3; i++) {
        const p = t[i], q = t[(i + 1) % 3];
        if (stage.boundary.some((a, j) => {
          const b = stage.boundary[(j + 1) % stage.boundary.length];
          const onLine = v => Math.abs((v.x - a.x) * (b.z - a.z) - (v.z - a.z) * (b.x - a.x)) < 1e-6;
          return onLine(p) && onLine(q);
        })) segments.push([p, q]);
      }
      return segments;
    }
    assert.deepEqual(border(rim), border(deck), stage.id);
  }
});

test('row strips cover the precise playable deck at the original elevation', () => {
  for (const stage of Object.values(STAGES)) {
    const detailed = terrainTriangles(stage), surface = deckSurface(stage, detailed);
    if (stage.id === 'forge' || stage.id === 'canyon') {
      assert.equal(surface, detailed);
      continue;
    }
    assert.ok(surface.length < detailed.length / 20);
    assert.ok(Math.abs(surface.reduce((sum, t) => sum + area(t), 0) - area(stage.boundary)) < 1e-6);
    for (const t of surface) {
      for (const weights of [[.2,.3,.5], [.82,.11,.07], [0,.5,.5], [1,0,0]]) {
        const at = axis => t.reduce((sum,p,i) => sum+p[axis]*weights[i],0);
        assert.ok(Math.abs(at('y') - groundHeight(stage,at('x'),at('z'))) < 1e-7);
      }
    }
  }
});

test('opaque foreground occludes the basin and sky before shading, and flat pickup rings use one pass', () => {
  const arena = new Arena(STAGES.harbor);
  try {
    const deck = arena.group.getObjectByName('terrain/harbor');
    const sky = arena.group.children.find(o => o.geometry?.type === 'SphereGeometry');
    const basin = arena.group.children.find(o => o.geometry?.type === 'PlaneGeometry');
    assert.ok(deck.renderOrder < basin.renderOrder && basin.renderOrder < sky.renderOrder);
    assert.equal(sky.material.depthWrite, false);
    const rings = arena.group.children.filter(o => o.geometry?.type === 'RingGeometry');
    rings.push(arena.group.getObjectByName('skill-upgrade-chip').children.find(o => o.geometry?.type === 'RingGeometry'));
    assert.equal(rings.length, 6);
    assert.ok(rings.every(o => o.material.forceSinglePass && o.material.side === THREE.DoubleSide));
  } finally {
    arena.dispose();
  }
});
