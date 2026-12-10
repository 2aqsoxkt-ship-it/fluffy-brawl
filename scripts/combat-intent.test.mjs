
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTION_BUFFER_TICKS } from '../dist-server/src/shared/input-stream.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';

function setup({ near = false, charId = 'office' } = {}) {
  const m = createMatch([{id:'p',charId,name:'Player'},{id:'q',charId:'girl',name:'Rival'}],77,'harbor',undefined,false);
  m.phase = 'fight';
  for (const [i,p] of m.players.entries()) {
    const x = i === 0 ? 0 : near ? 1.48 : 9, z = 0;
    p.pos = { x, z, y: groundHeight(m.stage,x,z) };
    p.face = i === 0 ? Math.PI/2 : -Math.PI/2;
    p.invuln = 0;
  }
  return m;
}
const send = (m,seq,keys,id='p') => setPlayerInput(m,id,makeInput(seq,keys));
const casts = (snap,id='p') => snap.events.filter(e=>e.t==='cast'&&e.src===id);

test('first legal aimed release starts on the very next authority tick, before a later low-slot tap', () => {
  const m=setup();
  send(m,1,{s3:true,aimX:5.2,aimZ:1.1});
  send(m,2,{s1:true});
  send(m,3,{mx:.23});
  const snap=stepMatch(m);
  assert.equal(snap.players[0].actionSeq,1);
  assert.equal(snap.players[0].action,'skill3');
  assert.deepEqual(casts(snap).map(e=>[e.skill,e.aimX,e.aimZ]),[['office_s3',5.2,1.1]]);
  assert.equal(m.worldTick,1);
  for(let i=0;i<60;i++) assert.equal(casts(stepMatch(m)).length,0);
});

test('short recovery buffer executes once at the advertised tick; an early tap does not linger', () => {
  const m=setup(), p=m.players[0];
  send(m,1,{s1:true});
  let snap=stepMatch(m);
  assert.ok(snap.players[0].skillWaitTicks > ACTION_BUFFER_TICKS);
  send(m,2,{s2:true,aimX:3,aimZ:0});
  assert.equal(p.input.peek('s2',m.worldTick),undefined);
  while (snap.players[0].skillWaitTicks > ACTION_BUFFER_TICKS) {
    snap=stepMatch(m);
    assert.equal(casts(snap).length,0);
  }
  assert.equal(snap.players[0].skillWaitTicks,ACTION_BUFFER_TICKS);
  const expected=m.worldTick+ACTION_BUFFER_TICKS;
  send(m,3,{s3:true,aimX:4.4,aimZ:0});
  send(m,4,{mx:0});
  while(m.worldTick+1<expected) assert.equal(casts(stepMatch(m)).length,0);
  snap=stepMatch(m);
  assert.equal(m.worldTick,expected);
  assert.equal(snap.players[0].actionSeq,3);
  assert.deepEqual(casts(snap).map(e=>e.skill),['office_s3']);
  for(let i=0;i<60;i++) assert.equal(casts(stepMatch(m)).length,0);
});

test('ordinary-skill admission keeps real cooldown, stamina and finite aim as hard bounds', () => {
  const m=setup(), p=m.players[0], cost=p.kit.skills[1].staminaCost;
  p.stamina=cost-.35;
  send(m,1,{s2:true,aimX:3,aimZ:0});
  assert.equal(p.input.peek('s2',m.worldTick),undefined);
  p.stamina=100;
  p.cd[1]=ACTION_BUFFER_TICKS+1;
  send(m,2,{s2:true,aimX:3,aimZ:0});
  assert.equal(p.input.peek('s2',m.worldTick),undefined);
  p.cd[1]=ACTION_BUFFER_TICKS;
  send(m,3,{s2:true,aimX:NaN,aimZ:0});
  assert.equal(p.input.peek('s2',m.worldTick),undefined);
  send(m,4,{s2:true,aimX:3,aimZ:0});
  for(let i=0;i<ACTION_BUFFER_TICKS-1;i++) assert.equal(casts(stepMatch(m)).length,0);
  const snap=stepMatch(m);
  assert.equal(snap.players[0].actionSeq,4);
  assert.ok(Math.abs(p.stamina - (100-cost))<1e-8);
  assert.equal(casts(snap)[0].skill,'office_s2');
});

test('a tap during actual hitstun does not counter by itself after control ends', () => {
  const m=setup({near:true});
  const p=m.players[0];
  send(m,1,{attack:true,actionMx:-1},'q');
  let received;
  for(let i=0;i<15&&!received;i++) {
    const next=stepMatch(m);
    if(next.events.some(e=>e.t==='hit'&&e.dst==='p')) received=next;
  }
  assert.ok(received?.players[0].hitstun>0);
  assert.equal(received.players[0].skillWaitTicks,undefined);
  send(m,1,{s1:true,s3:true,attack:true,ult:true,mx:-1});
  assert.equal(p.input.latest.mx,-1,'held movement is still remembered');
  assert.ok(['s1','s3','attack','ult'].every(k=>!p.input.ready(k,m.worldTick)));
  for(let i=0;i<26;i++) assert.equal(casts(stepMatch(m)).length,0);
  assert.equal(p.action,'run','movement resumes, no ghost sequence');
});



test('a delayed projectile does not wrongly make the normal attack on screen hit-confirmed', () => {
  const m=setup({charId:'duo'}), p=m.players[0];
  let n=1;
  send(m,n++,{s2:true,aimX:9,aimZ:0,mx:.2,actionMx:1});
  stepMatch(m);
  let started=false, caught;
  for(let i=0;i<28&&!caught;i++) {
    if (!started && (p.action==='idle'||p.action==='run')) {
      send(m,n++,{attack:true,actionMx:1}); started=true;
    }
    const next=stepMatch(m);
    if(next.events.some(e=>e.t==='hit'&&e.src==='p'&&e.skill==='duo_s2')) caught=next;
  }
  assert.ok(caught,'fixture lands the older projectile');
  assert.equal(caught.players[0].action,'attack','a distinct whiffing normal is on screen');
  assert.equal(caught.players[0].link,0,'only the currently committed normal may open an attack link');
});
