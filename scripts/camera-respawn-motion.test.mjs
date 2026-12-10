import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import * as THREE from 'three';

const file = new URL('../src/game/camera.ts', import.meta.url);
const three = new URL('../node_modules/three/build/three.module.js', import.meta.url).href;
const js = stripTypeScriptTypes(readFileSync(file, 'utf8').replace("from 'three'", `from '${three}'`), {mode:'transform'});
const {BattleCamera} = await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
const fighter = (id,x,z,local=false,spawnTick=undefined) => ({id,x,y:0,z,local,radius:.68,height:1.4,spawnTick});
const local = fighter('duo',-7,0,true);
const near = fighter('office',-5.5,.2);
const viewport = 844/390;

function fixture(rate, effects=true) {
  const camera = new THREE.PerspectiveCamera(40,viewport,.1,220);
  const control = new BattleCamera(camera);
  const dt=1/rate;
  return {camera,
    step: (subjects) => control.update(dt,subjects,0,null,effects),
    height: () => {
      const feet=new THREE.Vector3(local.x,local.y,local.z).project(camera);
      const head=new THREE.Vector3(local.x,local.y+local.height,local.z).project(camera);
      return 195*Math.hypot((head.x-feet.x)*viewport, head.y-feet.y);
    }};
}

function onScreen(camera,subject) {
  for (const dy of [0,subject.height]) {
    for (const dx of [-subject.radius,subject.radius]) {
      const p=new THREE.Vector3(subject.x+dx,subject.y+dy,subject.z).project(camera);
      assert.ok(p.x>-.83&&p.x<.74&&p.y>-.50&&p.y<.70, `fighter not framed: ${[p.x,p.y]}`);
    }
  }
}

test('a distant opponent respawn eases the perspective without shrinking the stationary Duo in one frame', () => {
  for (const rate of [30,60,120]) {
    for (const [x,z] of [[7,0],[5,8]]) {
      for (const effects of [true,false]) {
        const {camera,step,height}=fixture(rate,effects);
        for(let n=0;n<rate*2;n++)step([local,near]);
        for(let n=0;n<rate;n++)step([local]);
        const again=fighter('office',x,z,false,120);
        let size=height();
        for(let n=0;n<Math.ceil(rate*.64);n++){
          step([local,again]);
          const next=height();
          assert.ok(Math.abs(next/size-1)<.10,`abrupt camera scale at ${rate}fps: ${size} -> ${next}`);
          onScreen(camera,local);
          size=next;
        }
        onScreen(camera,again);
      }
    }
  }
});

test('an actual blink or reappearance in the same life still uses immediate safe framing', () => {
  const {camera,step}=fixture(60);
  for(let n=0;n<90;n++)step([local,near]);
  for(let n=0;n<35;n++)step([local]);
  const sameLife=fighter('office',7,0);
  step([local,sameLife]);
  onScreen(camera,local);
  onScreen(camera,sameLife);
});

test('the local player is immediately visible on their own respawn', () => {
  const {camera,step}=fixture(60);
  for(let n=0;n<90;n++)step([local,near]);
  for(let n=0;n<35;n++)step([near]);
  const selfAgain=fighter('duo',5,8,true,120);
  step([selfAgain,near]);
  onScreen(camera,selfAgain);
  onScreen(camera,near);
});
