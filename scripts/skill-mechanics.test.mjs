import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { getSkillMechanic, SKILL_MECHANICS } from '../dist-server/src/shared/skill-mechanics.js';
import { getChar } from '../dist-server/src/shared/characters.js';
import { skillOptions, resolveLoadout } from '../dist-server/src/shared/loadouts.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';

function fixture(charId = 'duo', loadout, foe = ['girl'], stage = 'harbor') {
  const m = createMatch([{ id: 'p', name: 'P', charId, loadout }, ...foe.map((c, i) =>
    ({ id: 'f' + i, name: 'Opponent', charId: c }))], 15, stage, { healthMultiplier: 2, lives: 5, durationSec: 90 });
  m.phase = 'fight';
  for (const p of m.players) { p.invuln = 0; p.hp = p.maxHp = 700; }
  pin(m, 0, 0, 0);
  m.players.slice(1).forEach((_p, i) => pin(m, 1+i, i===0 ? 1.42 : -1.75, 0));
  return m;
}
function pin(m, i, x, z, air = 0) {
  const p = m.players[i];
  p.pos = { x, y: groundHeight(m.stage,x,z)+air, z };
  p.velX = p.velZ = p.vy = 0;
  p.face = i === 0 ? Math.PI / 2 : -Math.PI / 2;
}
function input(m, keys, id = 'p') {
  const p = m.players.find(p=>p.id===id);
  setPlayerInput(m, id, makeInput((p.input.latest?.seq ?? 0)+1, { actionMx:1, actionMz:0, ...keys }));
}
function run(m, frames, before = () => {}) {
  return Array.from({length:frames}, (_,i)=> { before(i); return stepMatch(m); });
}
function findSnap(m, pred, max = 140) {
  let snap;
  for (let i=0;i<max;i++) { snap=stepMatch(m); if (pred(snap)) return snap; }
  throw Error('not reached: '+JSON.stringify(snap?.events));
}
const events = f => f.flatMap(x=>x.events);
const cue = (s,id,type,src='p') => s.events.find(e=>e.t==='mechanic' && e.mechanic===id && e.src===src && (!type || e.cue===type));
const hit = (s,src='p')=>s.events.find(e=>e.t==='hit' && e.src===src);

test('21 independently identified and described mechanics are actually selected and emitted by each equipped action', () => {
  const ids = [];
  for (const c of ['duo','office','girl']) {
    getChar(c).skills.forEach((s,i) => {
      for (const variant of ['base','alt']) {
        const def=getSkillMechanic(s.id,variant);
        assert.ok(def.description && def.counterplay);
        const p=['base','base','base']; p[i]=variant;
        assert.equal(skillOptions(c,i)[variant==='alt'?1:0].mechanic,def.id);
        assert.equal(resolveLoadout(c,p).skills[i].mechanic,def.id);
        const m=fixture(c,p);
        const key=['s1','s2','s3'][i];
        input(m,{[key]:true,aimX:2,aimZ:0});
        const snap=stepMatch(m);
        assert.equal(snap.players[0].skillMechanic,def.id);
        assert.equal(snap.events.find(e=>e.t==='cast')?.mechanic,def.id);
        ids.push(def.id);
      }
    });
    const m=fixture(c); m.players[0].energy=100;
    input(m,{ult:true});
    const id=getSkillMechanic(getChar(c).ult.id).id;
    const s=stepMatch(m);
    assert.ok(s.cinematic);
    assert.equal(s.players[0].skillMechanic,id);
    ids.push(id);
  }
  assert.equal(new Set(ids).size,21);
  assert.deepEqual(ids.slice().sort(),Object.keys(SKILL_MECHANICS).sort());
});

test('Duo shoulder switches exactly on contact; the alternate absorbs one regular hit instead', () => {
  const hitMatch=fixture();
  input(hitMatch,{s1:true});
  const hitFrames=run(hitMatch,20);
  assert.equal(hitMatch.players[0].lead,1);
  assert.equal(events(hitFrames).filter(e=>e.t==='swap').length,1);
  const miss=fixture(); pin(miss,1,8,4); input(miss,{s1:true});
  run(miss,20);
  assert.equal(miss.players[0].lead,0);

  const guard=fixture('duo',['alt','base','base']);
  input(guard,{s1:true}); input(guard,{attack:true,actionMx:-1},'f0');
  const f=findSnap(guard,s=>cue(s,'bodyguard','trigger'));
  assert.ok(hit(f,'f0'));
  assert.equal(f.players[0].action,'skill1');
  assert.equal(f.players[0].lead,0);
  assert.equal(f.players[0].hitstun,0);
});

test('Duo S2 attacks differ: confirmed outbound marks a reachable follow-through, alternate only hits a new target on its return', () => {
  const tagged=fixture(); pin(tagged,1,4,0);
  input(tagged,{s2:true,aimX:5,aimZ:0});
  const marker = findSnap(tagged, s=>cue(s,'fetch-tag','armed'));
  assert.ok(marker.players[0].mechanicReady.remainingSec>1.9);
  // A legal reachable line after the projectile hit and knockback.
  pin(tagged,1,3.4,0);
  for(let i=0;i<12;i++) { pin(tagged,1,3.4,0);stepMatch(tagged); }
  const before = tagged.players[0].pos.x;
  input(tagged,{attack:true});
  const chase=findSnap(tagged,s=>cue(s,'fetch-tag','trigger'),10);
  assert.ok(chase.players[0].x-before > .7);
  assert.equal(chase.players[0].mechanicReady,undefined);
  assert.ok(findSnap(tagged,s=>hit(s),10).players[1].hp<686);

  const returning=fixture('duo',['base','alt','base'],['office','girl']); pin(returning,1,7.1,0); pin(returning,2,4,3.8);
  input(returning,{s2:true,aimX:8,aimZ:0});
  const turn=findSnap(returning,s=>s.projs.some(p=>p.returning));
  assert.ok(cue(turn,'returning-pet','trigger')); assert.equal(hit(turn)?.dst,'f0');
  pin(returning,2,4,0);
  const rear=findSnap(returning,s=>hit(s)?.dst==='f1');
  assert.equal(hit(rear).castId,hit(turn).castId);
});

test('Duo S3 pounce physically closes distance on contact; return anchor is a second-tap path with no extra charge', () => {
  const pounce=fixture(); pin(pounce,1,2.83,0);
  input(pounce,{s3:true});
  const close=findSnap(pounce,s=>cue(s,'relay-pounce','trigger'));
  assert.ok(close.players[0].x > .65);
  assert.ok(close.players[1].y>0 || pounce.players[1].vy>0);
  assert.equal(close.players[0].mechanicReady,undefined);

  const setup=(originZ = 0)=>{
    const m=fixture('duo',['base','base','alt']);
    pin(m,0,0,originZ); pin(m,1,6.5,originZ);
    input(m,{s3:true});
    const s=findSnap(m,s=>cue(s,'landing-perch','armed'));
    assert.equal(s.players[0].mechanicReady.id,'landing-perch');
    assert.ok(s.players[0].x>.65);
    return {m,s};
  };
  const one=setup(); const before=one.m.players[0];
  before.mana = 0;
  before.manaDelay = 2;
  const oldStamina=before.stamina;
  input(one.m,{s3:true});
  const result=stepMatch(one.m);
  assert.ok(cue(result,'landing-perch','trigger'));
  assert.ok(Math.abs(result.players[0].x)<.03);
  assert.equal(one.m.players[0].stamina,oldStamina);
  assert.equal(one.m.players[0].mana,0,'paid first cast gives a free return even at zero mana');
  assert.ok(result.players[0].cd3>0);
  assert.equal(result.players[0].mechanicReady,undefined);

  const wall = one.m.stage.barriers.find(b=>b.id === 'cargo_s');
  const clearance = wall.r + getChar('duo').radius + .12;
  const obstacle=setup(wall.az - clearance);
  pin(obstacle.m,0,0,wall.az + clearance);
  input(obstacle.m,{s3:true});
  const denied=stepMatch(obstacle.m);
  assert.equal(cue(denied,'landing-perch','trigger'),undefined);
  assert.ok(denied.players[0].z > wall.az + wall.r);
  assert.equal(denied.players[0].mechanicReady.id,'landing-perch');
  const hover = setup(); pin(hover.m,0,1.1,0,1.3);
  assert.equal(stepMatch(hover.m).players[0].mechanicReady,undefined, 'do not announce a recast while airborne');
});

test('Office controls in four mechanically different ways: outward grinder, inward sweep, sustained slow pool, delayed one-shot pull', () => {
  const base=fixture('office'); input(base,{s1:true});
  const outward=hit(findSnap(base,s=>hit(s)));
  assert.ok(outward.kbx>0);
  const alt=fixture('office',['alt','base','base']); input(alt,{s1:true});
  const inward=hit(findSnap(alt,s=>hit(s)));
  assert.ok(inward.kbx<0);

  const pool=fixture('office'); pin(pool,1,3.8,0);
  input(pool,{s2:true,aimX:3.8,aimZ:0});
  const wet=findSnap(pool,s=>hit(s));
  assert.equal(wet.zones[0].mechanic,'coffee-field');
  assert.ok(wet.players[1].slow>=.4);
  assert.equal(wet.zones[0].impactIn,undefined);

  const vac=fixture('office',['base','alt','base']); pin(vac,1,4.45,0);
  input(vac,{s2:true,aimX:3.8,aimZ:0});
  const telegraph=findSnap(vac,s=>s.zones.length);
  assert.ok(telegraph.zones[0].impactIn>.28);
  assert.equal(telegraph.players[1].hp,700);
  const wait=run(vac,5);assert.equal(events(wait).some(e=>e.t==='hit'),false);
  const pulse=findSnap(vac,s=>cue(s,'coffee-vacuum','trigger'));
  assert.ok(hit(pulse).kbx<0);
  assert.equal(pulse.players[1].slow,0);
  assert.equal(events(run(vac,40)).filter(e=>e.t==='hit').length,0);
});

test('Office large lob hits once; the alternate shows a readable delay, then pulse can hit a target entering later', () => {
  const large=fixture('office');pin(large,1,6.1,0);
  input(large,{s3:true,aimX:6,aimZ:0});
  const f=run(large,90);
  assert.ok(events(f).some(e=>e.t==='cast'&&e.warningSec>=.75&&e.warningRadius>2));
  assert.equal(events(f).filter(e=>e.t==='hit').length,1);
  assert.equal(f.some(s=>s.zones.some(z=>z.mechanic==='lob-aftershock')),false);

  const alt=fixture('office',['base','base','alt']);pin(alt,1,6.1,3);
  input(alt,{s3:true,aimX:6,aimZ:0});
  const warm=findSnap(alt,s=>cue(s,'lob-aftershock','field'));
  assert.equal(hit(warm),undefined);
  assert.ok(warm.zones.some(z=>z.mechanic==='lob-aftershock'&&z.impactIn>.50));
  pin(alt,1,6.06,.2);
  const second=findSnap(alt,s=>cue(s,'lob-aftershock','trigger'));
  assert.ok(hit(second)?.dmg>0);
});

test('Qinglan projectile-only slide evasion does not grant invulnerability; alternative confirms retreat only on hit', () => {
  const m=fixture('girl',undefined,['duo']); pin(m,1,4.15,0);
  input(m,{s2:true,aimX:-2.2,aimZ:0,actionMx:-1},'f0');
  findSnap(m,s=>s.projs[0]?.x<2.8);
  input(m,{s1:true,actionMx:1,actionMz:0});
  const slip=findSnap(m,s=>cue(s,'slide-slip','trigger'),18);
  assert.equal(hit(slip,'f0'),undefined);
  assert.equal(slip.players[0].invuln,0);
  assert.equal(slip.players[0].hp,700);

  const retract=fixture('girl',['alt','base','base']);pin(retract,1,1.53,0);
  input(retract,{s1:true});
  const returned=findSnap(retract,s=>cue(s,'switchback','trigger'));
  assert.ok(returned.players[0].x<-.45);
  assert.ok(hit(returned));
});

test('Qinglan heavy bag breaks guard; alternate instead interrupts a real sprint and leaves ordinary guard viable', () => {
  const heavy=fixture('girl');input(heavy,{s2:true});input(heavy,{guard:true},'f0');
  const broken=findSnap(heavy,s=>s.events.some(e=>e.t==='guardbreak'));
  assert.ok(cue(broken,'break-hook','trigger'));

  const alt=fixture('girl',['base','alt','base']);
  input(alt,{s2:true});
  input(alt,{dash:true,mx:-1,mz:0},'f0');
  let res;
  for(let i=0;i<16&&!res;i++) {
    pin(alt,1,1.55,0);
    const s=stepMatch(alt);
    if(cue(s,'trip-band','trigger')) res=s;
  }
  assert.ok(res?.players[1].sprintLocked);
  assert.equal(alt.players[1].dashing,false);
  assert.ok(alt.players[1].sprintSnareUntil-alt.worldTick>=27);

  const normal=fixture('girl',['base','alt','base']);
  input(normal,{s2:true});input(normal,{guard:true},'f0');
  const held=findSnap(normal,s=>s.events.some(e=>e.t==='block'));
  assert.equal(held.events.some(e=>e.t==='guardbreak'),false);
});

test('Qinglan air bridge advances a basic in the air, while alternative spends dodge to cut its own jump short', () => {
  const base=fixture('girl');input(base,{s3:true});
  findSnap(base,s=>s.players[0].airChaseReady===true);
  input(base,{attack:true});
  const follow=findSnap(base,s=>s.players[0].skill==='combo1');
  assert.ok(follow.players[0].y>.20);

  const brake=fixture('girl',['base','base','alt']);input(brake,{s3:true});
  const lifted=findSnap(brake,s=>cue(s,'air-brake','armed'));
  assert.ok(lifted.players[0].y>.12);
  assert.equal(lifted.players[0].airChaseReady,false);
  input(brake,{dodge:true,actionMx:-1,actionMz:0});
  const reset=findSnap(brake,s=>cue(s,'air-brake','trigger'),4);
  assert.equal(reset.players[0].action,'dodge');
  assert.ok(reset.players[0].y - groundHeight(brake.stage, reset.players[0].x, reset.players[0].z) < .035);
  assert.equal(reset.players[0].dodgeCharges,lifted.players[0].dodgeCharges-1);
});

test('ultimate mechanics pull then eject, stop a forward charge at cover, and never jump to a second target', () => {
  const vortex=fixture('duo'); vortex.players[0].energy=100;
  input(vortex,{ult:true});
  const v=run(vortex,104,()=>{pin(vortex,0,0,0);pin(vortex,1,2,0);});
  const hits=events(v).filter(e=>e.t==='hit'&&e.skill==='duo_ult');
  assert.equal(hits.length,7);
  assert.ok(hits[0].kbx<0);
  assert.ok(hits.at(-1).kbx>0);

  const lane=fixture('office');lane.players[0].energy=100;
  const cargo = lane.stage.barriers.find(b=>b.id === 'cargo_s');
  pin(lane,1,0,cargo.az + 2.2);
  input(lane,{ult:true});
  const stop=findSnap(lane,s=>cue(s,'rocket-lane','trigger'));
  const nearWall = cargo.az - cargo.r - getChar('office').radius;
  assert.ok(stop.players[0].z > nearWall - .3 && stop.players[0].z < nearWall);
  assert.equal(lane.players[0].act.phase,'recover');
  assert.equal(events(run(lane,15)).some(e=>e.t==='hit'),false);

  const chase=fixture('girl',undefined,['office','duo']);
  chase.players[0].energy=100;
  input(chase,{ult:true});
  run(chase,15);
  pin(chase,1,10,0); // Initial victim ran beyond pursuit range.
  const noRetarget=run(chase,95);
  assert.equal(events(noRetarget).some(e=>e.t==='hit'&&e.skill==='girl_ult'),false);
  const eligible=fixture('girl');eligible.players[0].energy=100;
  input(eligible,{ult:true});
  assert.equal(hit(findSnap(eligible,s=>hit(s))).dst,'f0');
});
