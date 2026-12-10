import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ManualAimDrill, MANUAL_AIM_DRILL_MIN_DISTANCE } from '../dist-server/src/shared/drill-manual-aim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';

const shooter = 'local', target = 'drill-target', skill = 'office_s3';
const roster = [{id:shooter,charId:'office',name:'Office'},
  {id:target,charId:'girl',name:'Target',bot:true}];
function pin(m, player, x, z, face=0) {
  player.pos={ x,y:groundHeight(m.stage,x,z),z };
  player.face=face;
  player.invuln=0;
  player.velX=player.velZ=player.vy=0;
}
function setup({distance=6.4,variant='base'}={}) {
  const players=[{...roster[0],loadout:['base','base',variant]},roster[1]];
  const m=createMatch(players,20261210,'harbor',undefined,false);
  m.phase='fight';
  pin(m,m.players[0],3.2-distance,0,Math.PI/2);
  pin(m,m.players[1],3.2,0,-Math.PI/2);
  const drill=new ManualAimDrill(shooter);
  const ctx={ m,drill,seen:[] };
  tick(ctx);
  return ctx;
}
function tick(ctx, n=1) {
  let last;
  for (let i=0; i<n; i++) {
    last=stepMatch(ctx.m);
    ctx.drill.update(last);
    ctx.seen.push(...last.events);
  }
  return last;
}
function frame(ctx,seq,opts,{observe=true,send=true}={}) {
  const f=makeInput(seq,opts);
  if (observe) ctx.drill.observeInput(f);
  if (send) setPlayerInput(ctx.m,shooter,f);
}
const aimed=(x=3.2,z=0)=>({s3:true,aimX:x,aimZ:z});
const hits=(ctx, dst=target)=>ctx.seen.filter(e=>e.t==='hit'&&e.skill===skill&&e.dst===dst&&e.src===shooter&&e.dmg>0);
const casts=(ctx)=>ctx.seen.filter(e=>e.t==='cast'&&e.skill===skill&&e.src===shooter);

test('true dragged S3 commits the original sequence, takes real flight, and passes only after positive HP damage',()=>{
  const c=setup(), p=c.m.players[0], hp=c.m.players[1].hp;
  assert.equal(c.drill.stage,0);
  frame(c,11,aimed());
  frame(c,12,{});
  const cast=tick(c);
  assert.equal(cast.players[0].actionSeq,11);
  assert.equal(c.drill.stage,1);
  assert.equal(casts(c)[0].castId,cast.players[0].actionCastId);
  assert.deepEqual([casts(c)[0].aimX,casts(c)[0].aimZ],[3.2,0]);
  assert.equal(c.m.players[1].hp,hp);
  for(let i=0;i<18;i++){
    tick(c);
    assert.equal(c.drill.stage,1);
  }
  assert.ok(c.m.projs.some(proj=>proj.owner===p.id&&proj.lob));
  tick(c,35);
  assert.equal(c.drill.stage,2);
  assert.equal(hits(c).length,1);
  assert.equal(c.m.players[1].hp,hp-hits(c)[0].dmg);
  const result=c.seen.find(e=>e.t==='outcome'&&e.skill===skill);
  assert.equal(result.castId,casts(c)[0].castId);
  assert.equal(result.result,'hit');
  assert.match(c.drill.hint,/已完成/);
});

test('ordinary tap can genuinely hit but is not evidence of dragged aiming',()=>{
  const c=setup();
  frame(c,1,{s3:true});
  tick(c,50);
  assert.equal(hits(c).length,1,'tap really hit via existing assistance');
  assert.equal(c.drill.stage,0);
  assert.match(c.drill.hint,/点按/);
});

test('cancelled/neutral frames and other skills cannot arm the drill',()=>{
  const c=setup();
  frame(c,1,{aimX:3.2,aimZ:0}); // Cancelling leaves no s3 press.
  tick(c,8);
  assert.equal(casts(c).length,0);
  assert.equal(c.drill.stage,0);
  frame(c,2,{s2:true,aimX:3.2,aimZ:0});
  tick(c,68);
  assert.ok(c.seen.some(e=>e.t==='hit'&&e.skill==='office_s2'));
  assert.equal(c.drill.stage,0);
});

test('a genuine miss gives actionable retry instructions and the next valid throw can pass in the same drill',()=>{
  const c=setup();
  frame(c,1,aimed(3.2,3.4));
  tick(c);
  assert.equal(c.drill.stage,1);
  tick(c,65);
  assert.equal(c.drill.stage,0);
  assert.match(c.drill.hint,/没打中/);
  assert.ok(c.seen.some(e=>e.t==='outcome'&&e.skill===skill&&e.result==='whiff'));
  while(c.m.players[0].cd[2]>0) tick(c);
  frame(c,2,aimed());
  tick(c);
  assert.equal(c.drill.stage,1);
  tick(c,70);
  assert.equal(c.drill.stage,2);
});

test('damage from a cast made under the minimum distance does not pass the drill',()=>{
  const c=setup({distance:MANUAL_AIM_DRILL_MIN_DISTANCE-.45});
  frame(c,1,aimed());
  tick(c,60);
  assert.equal(hits(c).length,1);
  assert.equal(c.drill.stage,0);
  assert.match(c.drill.hint,/太近/);
});

test('a true positive outcome on a later-added unassigned fighter does not pass',()=>{
  const c=setup();
  const extra=createMatch([{ id:'unassigned',charId:'girl',name:'Wrong target',bot:true }],3,'harbor').players[0];
  pin(c.m,extra,.15,2.45);
  frame(c,1,aimed(extra.pos.x,extra.pos.z));
  tick(c);
  assert.equal(c.drill.stage,1);
  c.m.players.push(extra);
  tick(c,70);
  assert.equal(hits(c,'unassigned').length,1);
  assert.equal(hits(c).length,0);
  assert.equal(c.drill.stage,0);
  assert.match(c.drill.hint,/指定目标/);
});

test('input sequences are not interchangeable even if an untracked actual cast hits the same target',()=>{
  const c=setup();
  frame(c,1,aimed(),{send:false});
  frame(c,2,aimed(),{observe:false});
  tick(c,55);
  assert.equal(hits(c).length,1);
  assert.equal(c.drill.stage,0);
});

test('a guard collision produces blocked feedback and no completion',()=>{
  const c=setup();
  setPlayerInput(c.m,target,makeInput(1,{guard:true}));
  frame(c,1,aimed());
  tick(c,65);
  assert.equal(hits(c).length,0);
  assert.ok(c.seen.some(e=>e.t==='outcome'&&e.skill===skill&&e.result==='blocked'));
  assert.equal(c.drill.stage,0);
  assert.match(c.drill.hint,/挡住/);
});

test('an unconfigured skill version is rejected, even if an alternate has a real hit',()=>{
  const c=setup({variant:'alt'});
  frame(c,1,aimed());
  tick(c,75);
  assert.ok(hits(c).length>=1);
  assert.equal(c.drill.stage,0);
});
