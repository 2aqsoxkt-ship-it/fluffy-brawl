import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { SourceTextModule, SyntheticModule, createContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import * as THREE from 'three';

test('missing cast assets are not instantiated and both pets appear ready as a pair', async () => {
  const context = createContext({});
  const instances=[];
  const models=new Map();
  function stageModel(key) { return {key,height:1}; }
  const assets={
    models,
    info:key=>models.get(key)??null,
    instance(key) {
      assert.ok(models.has(key), 'Do not instantiate a missing or standby model: '+key);
      const g=new THREE.Group();g.userData.key=key;instances.push(key);
      g.add(new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshBasicMaterial()));
      return g;
    },
  };
  const deps={
    three: THREE,
    './assets.js': { assets, disposeModelInstance:g=>g.removeFromParent(), glowSprite:()=>new THREE.Sprite(new THREE.SpriteMaterial()), toonGradient:()=>{} },
    './rig.js': { updateRigBones:()=>{} },
    '../shared/characters.js': { getChar:()=>({color:0x66ddff}) },
  };
  const src=fs.readFileSync(new URL('../src/game/showcase.ts',import.meta.url),'utf8');
  const module=new SourceTextModule(stripTypeScriptTypes(src,{mode:'transform'}),{context});
  await module.link(name=>{
    const table=deps[name]; assert.ok(table, 'unexpected dependency '+name);
    return new SyntheticModule(Object.keys(table),function(){for(const [k,v] of Object.entries(table)) this.setExport(k,v);},{context});
  });
  await module.evaluate();
  const view=new module.namespace.Showcase();
  assert.equal(instances.length,0);
  models.set('cat',stageModel('cat'));view.refreshAssets();
  assert.equal(instances.length,0,'a lone pet does not reveal a half-formed fighter');
  models.set('girl',stageModel('girl'));view.refreshAssets();
  assert.deepEqual(instances,['girl']);
  models.set('dog',stageModel('dog'));view.refreshAssets();
  assert.deepEqual(instances,['girl','cat','dog']);
  view.setMode('select');
  assert.equal(view.solo.userData.model.children.length,2);
  assert.deepEqual(instances,['girl','cat','dog','cat','dog']);
  view.refreshAssets();
  models.set('office',stageModel('office'));view.refreshAssets();
  assert.deepEqual(instances,['girl','cat','dog','cat','dog'],'hidden cast waits for the lobby');
  view.setMode('lobby');
  assert.deepEqual(instances,['girl','cat','dog','cat','dog','office'],'late model never reclones attached casts');
});
