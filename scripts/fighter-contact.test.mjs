import assert from 'node:assert/strict';
import { test } from 'node:test';
import { separateFighters } from '../dist-server/src/shared/fighter-contact.js';
import { barrierContact, getStage, groundHeight, nearStageEdge } from '../dist-server/src/shared/stages.js';

const body=(x,z, y=0.1, radius=.48, height=1.66)=>({pos:{x,z,y},radius,height});
const distance=(a,b)=>Math.hypot(a.pos.x-b.pos.x,a.pos.z-b.pos.z);
const stage=getStage('harbor');

test('contacts stop visual and physical body overlap even when two fighters share one point',()=>{
 const a=body(4,0),b=body(4,0);
 separateFighters(stage,[a,b]);
 assert.ok(distance(a,b)>.98);
 assert.ok((a.pos.x+b.pos.x)/2>3.99 && (a.pos.x+b.pos.x)/2<4.01);
});

test('against a wall a pinned fighter stays on that side; free fighter takes remaining separation',()=>{
 const w=stage.barriers[0], x=(w.ax+w.bx)/2, z=(w.az+w.bz)/2;
 const a=body(x,z+w.r+.48),b=body(x,z+w.r+.48+.31);
 separateFighters(stage,[a,b]);
 assert.ok(distance(a,b)>.98);
 assert.equal(barrierContact(a.pos.x,a.pos.z,a.radius,w),null);
 assert.equal(barrierContact(b.pos.x,b.pos.z,b.radius,w),null);
 assert.ok(a.pos.z>z&&b.pos.z>z);
});

test('near the arena edge a push does not trigger an artificial fall but a real jump may pass above',()=>{
 const a=body(0,-8.4), b=body(0,-8.1);
 separateFighters(stage,[a,b]); assert.ok(distance(a,b)>.98);
 assert.ok(nearStageEdge(stage,a.pos.x,a.pos.z).clearance>=a.radius+.11);
 const c=body(0,0,groundHeight(stage,0,0)),d=body(0,0,2.5);
 separateFighters(stage,[c,d]); assert.equal(distance(c,d),0);
});
