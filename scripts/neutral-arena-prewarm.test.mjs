import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import * as THREE from 'three';

const context=vm.createContext({});
const mod=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(
  new URL('../src/game/arena-encounters-view.ts',import.meta.url),'utf8'),{mode:'transform'}),{context});
const deps={
  three:THREE,
  '../shared/arena-encounters.js':{getArenaLayout:()=>({bushes:[],healing:[],camps:[],items:[]})},
  '../shared/stages.js':{groundHeight:()=>0},
};
await mod.link(id=>new vm.SyntheticModule(Object.keys(deps[id]),function(){
  for(const [name,val] of Object.entries(deps[id]))this.setExport(name,val);
},{context}));
await mod.evaluate();
const {ArenaEncountersView}=mod.namespace;
const create=()=>new ArenaEncountersView({id:'harbor',boundary:[]},[]);
const makeWorld=()=>({monsters:[{id:'camp-0',active:true,r:.73,x:1,y:0,z:1,hp:70,maxHp:100,attackR:0}],items:[]});

test('neutral countdown requests only the real unused body and HP program, one per call, in the target scene',()=>{
  const view=create(), calls=[];
  const scene=new THREE.Scene(), cam=new THREE.PerspectiveCamera();
  const renderer={compileAsync:(...args)=>{calls.push(args);return Promise.resolve();}};
  assert.equal(view.group.children.length,0);
  assert.equal(view.warmNeutralGraphics(renderer,cam,scene),true);
  assert.equal(calls.length,1);
  assert.equal(view.warmNeutralGraphics(renderer,cam,scene),true);
  assert.equal(calls.length,2);
  assert.equal(view.warmNeutralGraphics(renderer,cam,scene),false);
  assert.ok(calls.every(([object,c,s])=>object.parent===null&&c===cam&&s===scene));
  assert.equal(view.group.children.length,0,'never set visibility or add a sample to the rendered arena');
  view.setWorld(makeWorld());
  const root=view.group.getObjectByName('neutral/camp-0');
  assert.ok(root.children[0].isMesh&&root.children[1].isSprite);
  assert.equal(calls[0][0].geometry,root.children[0].geometry);
  assert.equal(calls[0][0].material,root.children[0].material);
  assert.equal(calls[1][0].material,root.children[1].material);
  assert.equal(root.children[2].material.fog,root.children[1].material.fog);
  assert.equal(root.children[2].material.depthTest,root.children[1].material.depthTest);
  view.dispose();
});

test('a driver rejecting both asynchronous requests neither retries nor prevents real world rendering',async()=>{
  const view=create(),c=new THREE.PerspectiveCamera(),s=new THREE.Scene();let n=0;
  const renderer={compileAsync:()=>{if(++n===1)throw Error('unsupported');return Promise.reject(Error('rejected'));}};
  assert.equal(view.warmNeutralGraphics(renderer,c,s),true);
  assert.equal(view.warmNeutralGraphics(renderer,c,s),true);
  assert.equal(view.warmNeutralGraphics(renderer,c,s),false);
  await new Promise(resolve=>setImmediate(resolve));
  view.setWorld(makeWorld());
  assert.equal(view.group.getObjectByName('neutral/camp-0').visible,true);
  assert.equal(n,2);
  view.dispose();
});

test('only completed programs get one clipped draw and late completion cannot resurrect a disposed scene', async () => {
  const view=create(), camera=new THREE.PerspectiveCamera(), scene=new THREE.Scene();
  const finish=[];
  const renderer={compileAsync:()=>new Promise(resolve=>finish.push(resolve))};
  view.warmNeutralGraphics(renderer,camera,scene);
  view.warmNeutralGraphics(renderer,camera,scene);
  assert.equal(view.takeReadySample(),undefined);
  finish[0]();
  await new Promise(resolve=>setImmediate(resolve));
  const sample=view.takeReadySample();
  assert.ok(sample.isMesh && sample.position.y < -camera.far && !sample.frustumCulled);
  assert.equal(view.takeReadySample(),undefined);
  view.dispose();
  finish[1]();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(view.takeReadySample(),undefined);
});
