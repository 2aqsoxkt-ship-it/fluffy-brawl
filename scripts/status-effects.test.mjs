import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const compiled = name => import(pathToFileURL(resolve(process.env.FB_STATUS_OUT || 'dist-server', 'src/shared/' + name + '.js')).href);
const { createMatch, stepMatch, setPlayerInput, arenaOpponentVisible } = await compiled('sim');
const { makeInput } = await compiled('protocol');
const { groundHeight } = await compiled('stages');
const { applyStatusEffect, activeStatus, createStatusState, tickStatusEffects, statusSnapshots } = await compiled('status-effects');

function fixture(c = 'office', loadout, setup = [{ charId: 'girl' }], arena = false) {
  const m=createMatch([{id:'p',name:'P',charId:c,loadout},...setup.map((s,i)=>
    ({id:'f'+i,name:'Opponent',...s}))],14,'harbor',{healthMultiplier:2,lives:5,durationSec:90},arena);
  m.phase='fight';
  for(const p of m.players) {p.invuln=0; p.maxHp=p.hp=600;}
  position(m,0,0,0);
  m.players.slice(1).forEach((_p,i)=>position(m,i+1,i===0?1.46:-2,0));
  return m;
}
function position(m,i,x,z) {
  const p=m.players[i];p.pos={x,y:groundHeight(m.stage,x,z),z};p.velX=p.velZ=p.vy=0;
  p.face=(i===0?1:-1)*Math.PI/2;
}
function send(m,keys,id='p') {
  const p=m.players.find(x=>x.id===id);
  setPlayerInput(m,id,makeInput((p.input.latest?.seq??0)+1,{actionMx:id==='p'?1:-1,actionMz:0,...keys}));
}
function until(m,condition,max=180,before=()=>{}) {
  let s;
  for(let i=0;i<max;i++) {
    before();
    s=stepMatch(m);
    if(condition(s)) return s;
  }
  assert.fail('condition not reached; state '+JSON.stringify(s?.players.map(p=>[p.action,p.skill,p.statuses])));
}
const actor=(s,id='p')=>s.players.find(p=>p.id===id);
const st=(s,id,p='f0')=>actor(s,p).statuses?.find(x=>x.id===id);
const effect=(s,id,cue)=>s.events.some(e=>e.t==='mechanic'&&e.mechanic===id&&e.cue===cue);

test('absolute active-world timing prevents hard control chaining, and poison never stacks or refreshes',()=>{
  const s=createStatusState();
  assert.equal(applyStatusEffect(s,'frozen',0,'a'),true);
  assert.equal(applyStatusEffect(s,'disarmed',12,'b'),false);
  assert.equal(activeStatus(s,'frozen',13),undefined);
  assert.equal(applyStatusEffect(s,'silenced',52,'b'),false);
  assert.equal(applyStatusEffect(s,'disarmed',53,'c'),true);
  assert.ok(statusSnapshots(s,53)?.some(x=>x.id==='controlWard'));
  assert.equal(applyStatusEffect(s,'poisoned',55,'a'),true);
  assert.equal(applyStatusEffect(s,'poisoned',70,'b'),false);
  const observed=[];
  for(let tick=55;tick<150;tick++) tickStatusEffects(s,tick,(kind,amount,src)=>observed.push([tick,kind,amount,src]));
  assert.deepEqual(observed,[[73,'poisoned',2,'a'],[91,'poisoned',2,'a'],[109,'poisoned',2,'a'],[127,'poisoned',2,'a']]);
  assert.equal(statusSnapshots(s,150),undefined);
});

function freezeAftershock(extra = []) {
  const m=fixture('office',['base','base','alt'],[{charId:'girl'},...extra]);
  send(m,{s3:true,aimX:6,aimZ:0});
  const froze=until(m,s=>!!st(s,'frozen'),60,()=>position(m,1,6.10,0));
  return {m,froze};
}

test('only the delayed Office blast freezes; movement and commands stop until natural thaw, with no stale cast',()=>{
  const m=fixture('office',['base','base','alt']);
  send(m,{s3:true,aimX:6,aimZ:0});
  const initial=until(m,s=>effect(s,'lob-aftershock','field'),40,()=>position(m,1,6.1,0));
  assert.ok(initial.events.some(e=>e.t==='hit'));
  assert.equal(st(initial,'frozen'),undefined);
  const frozen=until(m,s=>!!st(s,'frozen'),40,()=>position(m,1,6.1,0));
  assert.ok(effect(frozen,'lob-aftershock','trigger'));
  assert.equal(st(frozen,'frozen')?.remainingSec,13/30);
  const p=m.players[1];p.velX=p.velZ=0;
  const x=p.pos.x, z=p.pos.z, energy=p.energy, dodge=p.dodgeCharges;
  send(m,{attack:true,s1:true,dodge:true,utility:true,mx:1,mz:0},'f0');
  for(let i=0;i<12;i++){
    const s=stepMatch(m);assert.ok(st(s,'frozen'));
    assert.deepEqual([actor(s,'f0').x,actor(s,'f0').z],[x,z]);
    assert.equal(actor(s,'f0').canDodgeCancel,false);
  }
  const thaw=stepMatch(m);
  assert.equal(st(thaw,'frozen'),undefined);
  assert.ok(st(thaw,'controlWard'));
  assert.equal(p.energy,energy);
  assert.equal(p.dodgeCharges,dodge);
  assert.equal(p.cd[0],0);
  assert.notEqual(p.action,'attack');
});

test('a normal leaves the ice timer intact; a damaging skill shatters it without removing anti-chain protection',()=>{
  const m=fixture('office',['base','base','alt'],[{charId:'girl'},{charId:'duo'}]);
  position(m,2,3.45,0);
  send(m,{s3:true,aimX:6,aimZ:0});
  until(m,s=>!!st(s,'frozen'),60,()=>position(m,1,6.10,0));
  assert.ok(activeStatus(m.players[1].statuses,'frozen',m.worldTick));
  assert.ok(!activeStatus(m.players[2].statuses,'frozen',m.worldTick), "third fighter wasn't in pulse");
  position(m,2,4.0,0);position(m,1,6.02,0);
  const expiry=activeStatus(m.players[1].statuses,'frozen',m.worldTick).until;
  send(m,{attack:true,actionMx:1},'f1');
  const still=until(m,s=>s.events.some(e=>e.t==='hit'&&e.src==='f1'&&e.dst==='f0'),10);
  assert.ok(st(still,'frozen')?.remainingSec > 0);
  assert.equal(activeStatus(m.players[1].statuses,'frozen',m.worldTick).until,expiry);
  const skill=fixture('office',['base','base','alt'],[{charId:'girl'},{charId:'duo'}]);
  position(skill,2,3.45,0);
  send(skill,{s3:true,aimX:6,aimZ:0});
  until(skill,s=>!!st(s,'frozen'),60,()=>position(skill,1,6.10,0));
  position(skill,2,4.0,0);position(skill,1,6.02,0);
  send(skill,{s3:true,actionMx:1},'f1');
  const broken=until(skill,s=>s.events.some(e=>e.t==='hit'&&e.src==='f1'&&e.dst==='f0'),10);
  assert.equal(st(broken,'frozen'),undefined);
  assert.ok(st(broken,'controlWard'));
});

test('cleanse works under ice, clears other harmful effects and preserves beneficial recovery',()=>{
  const m=fixture('duo',undefined,[{charId:'girl',utilityId:'cleanse'}]);
  const p=m.players[1];
  p.hp=500; p.hitstun=11;p.slowT=24;p.slowMul=.42;
  for(const id of ['frozen','poisoned','tracked','recovering']) applyStatusEffect(p.statuses,id,m.worldTick,'p');
  send(m,{utility:true},'f0');
  const clean=stepMatch(m);
  assert.ok(clean.events.some(e=>e.t==='utility'&&e.src==='f0'&&e.utilityId==='cleanse'));
  for(const id of ['frozen','poisoned','tracked','slowed']) assert.equal(st(clean,id),undefined,id);
  assert.ok(st(clean,'recovering'));
  assert.ok(st(clean,'controlWard'));
  assert.equal(actor(clean,'f0').hitstun,0);
  assert.equal(actor(clean,'f0').utilityCooldown,28);
});

test('returning pet silences its new target, preventing skills and ultimate but not a normal strike',()=>{
  const m=fixture('duo',['base','alt','base'],[{charId:'office'}]);
  position(m,1,4,3.1);
  send(m,{s2:true,aimX:7.9,aimZ:0});
  until(m,s=>s.projs.some(p=>p.returning));
  position(m,1,4.5,0);
  const returned=until(m,s=>!!st(s,'silenced'));
  assert.equal(st(returned,'silenced')?.sourceId,'p');
  assert.ok(st(returned,'silenced')?.remainingSec>=.8);
  const me=m.players[1]; me.hitstun=0; me.energy=100;
  const stamina=me.stamina;
  send(m,{s1:true,ult:true},'f0');
  const stopped=stepMatch(m);
  assert.equal(stopped.cinematic,undefined);
  assert.equal(me.energy,100);
  assert.equal(me.cd[0],0);
  assert.equal(me.stamina,stamina);
  send(m,{attack:true},'f0');
  assert.equal(actor(stepMatch(m),'f0').action,'attack');
});

test('alternate Office sweep disarms on actual contact, still allowing a skill',()=>{
  const m=fixture('office',['alt','base','base']);
  send(m,{s1:true});
  const hit=until(m,s=>!!st(s,'disarmed'));
  assert.ok(hit.events.some(e=>e.t==='hit'&&e.dst==='f0'));
  const p=m.players[1];p.hitstun=0;p.stunT=0;
  send(m,{attack:true,charge:true},'f0');
  assert.notEqual(actor(stepMatch(m),'f0').action,'attack');
  send(m,{s1:true},'f0');
  const cast=stepMatch(m);
  assert.equal(actor(cast,'f0').action,'skill1');
  assert.ok(st(cast,'disarmed'));
});

test('poison can reduce low health to one without taking the last stock or charging ultimate',()=>{
  const m=fixture();position(m,1,4,0);
  send(m,{s2:true,aimX:4,aimZ:0});
  const applied=until(m,s=>!!st(s,'poisoned'));
  assert.ok(applied.events.some(e=>e.t==='hit'));
  assert.equal(st(applied,'slowed')?.strength,.42);
  const p=m.players[1],s=m.players[0],e0=s.energy,d0=s.dmgDealt;
  position(m,1,9,2);p.hp=3;p.lives=1;
  const hp=[];
  for(let i=0;i<80;i++){
    stepMatch(m);
    hp.push(p.hp);
  }
  assert.ok(hp.includes(1));
  assert.ok(p.alive);
  assert.equal(p.lives,1);
  assert.equal(s.energy,e0);
  assert.equal(s.dmgDealt-d0,2);
  assert.equal(activeStatus(p.statuses,'poisoned',m.worldTick),undefined);
});

test('the confirmed bodyguard restores in two pulses; direct pounce lifesteal is actual-damage based and never overkills',()=>{
  const recovering=fixture('duo',['alt','base','base']);
  recovering.players[0].hp=100;
  send(recovering,{s1:true});
  send(recovering,{attack:true},'f0');
  const blocked=until(recovering,s=>!!st(s,'recovering','p'));
  assert.ok(effect(blocked,'bodyguard','trigger'));
  const guarded=blocked.events.find(e=>e.t==='hit'&&e.src==='f0'&&e.dst==='p');
  assert.ok(guarded.basic);
  assert.equal(guarded.dmg,4,'the incoming Girl hit deals 6 before short-shoulder 30% mitigation');
  const harmed=actor(blocked).hp;
  for(let i=0;i<37;i++) stepMatch(recovering);
  assert.equal(recovering.players[0].hp-harmed,4);

  const drain=(hp) => {
    const m=fixture('duo');position(m,1,2.83,0);
    m.players[0].hp=100;m.players[1].hp=hp;
    send(m,{s3:true});
    return until(m,s=>s.events.some(e=>e.t==='hit'&&e.src==='p'));
  };
  const initial=drain(300);
  assert.equal(actor(initial).hp,103);
  assert.equal(st(initial,'lifesteal','p')?.strength,3);
  const lethal=drain(2);
  assert.equal(actor(lethal).hp,100);
  assert.equal(st(lethal,'lifesteal','p'),undefined);
  assert.equal(actor(lethal,'f0').statuses,undefined);
});

function acquireTracking(arena = false, utilityId) {
  const m=fixture('duo',undefined,[{charId:'office',utilityId}],arena);
  position(m,1,3.7,0);
  send(m,{s2:true,aimX:5,aimZ:0});
  const warm=until(m,s=>!!st(s,'tracked'));
  assert.ok(warm.players[0].mechanicReady?.id==='fetch-tag');
  return m;
}

test('tracking respects distance, brush visibility and walls, and cleanse breaks a legal chase',()=>{
  const far=acquireTracking();position(far,1,6.5,0);
  assert.equal(actor(stepMatch(far)).mechanicReady,undefined);
  const wall=acquireTracking(), rail=wall.stage.barriers.find(b=>b.id==='cargo_s');
  position(wall,0,0,rail.az-1.55);position(wall,1,0,rail.az+1.45);
  assert.equal(actor(stepMatch(wall)).mechanicReady,undefined);

  const bush=acquireTracking(true), grass=bush.world.layout.bushes[0];
  position(bush,0,grass.x+grass.r+.95,grass.z);position(bush,1,grass.x,grass.z);
  bush.world.players.get('f0').revealUntil=0;
  assert.equal(arenaOpponentVisible(bush,bush.players[0],bush.players[1]),false);
  assert.equal(actor(stepMatch(bush)).mechanicReady,undefined);

  const cleared=acquireTracking(false,'cleanse');
  send(cleared,{utility:true},'f0');const s=stepMatch(cleared);
  assert.ok(s.events.some(e=>e.t==='utility'));
  assert.equal(st(s,'tracked'),undefined);
  assert.equal(actor(s).mechanicReady,undefined);
});

test('global ultimate freeze holds status timers and periodic damage, then resumes',()=>{
  const m=fixture('duo');
  const victim=m.players[1];victim.hp=400;
  m.players[0].energy=100;
  applyStatusEffect(victim.statuses,'poisoned',m.worldTick,'p');
  for(let i=0;i<8;i++)stepMatch(m);
  send(m,{ult:true});const s=stepMatch(m);
  assert.ok(s.cinematic);
  for(let i=1;i<15;i++){
    const current=stepMatch(m);
    assert.equal(st(current,'poisoned')?.remainingSec,st(s,'poisoned')?.remainingSec);
    assert.equal(victim.hp,400);
  }
  const resume=stepMatch(m);
  assert.equal(resume.cinematic,undefined);
  assert.ok(st(resume,'poisoned')?.remainingSec<st(s,'poisoned')?.remainingSec);
});
