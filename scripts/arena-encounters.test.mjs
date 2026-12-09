import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arenaStaminaFactor, getArenaLayout, monsterSweep } from '../dist-server/src/shared/arena-encounters.js';
import { arenaOpponentVisible, createMatch, nearestEnemy, setPlayerInput, snapshotForArenaViewer, stepMatch } from '../dist-server/src/shared/sim.js';
import { clampStageMove, getStage, groundHeight, nearStageEdge, STAGE_IDS } from '../dist-server/src/shared/stages.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';

const fixture=(stage='harbor',seed=17,encounters=true)=>{
  const m=createMatch([{id:'a',name:'A',charId:'girl'},{id:'b',name:'B',charId:'office'}],
    seed,stage,{healthMultiplier:1,lives:2,durationSec:90},encounters);
  m.phase='fight';
  for(const p of m.players) {p.invuln=0;p.velX=p.velZ=p.vy=0;}
  return m;
};
function put(m,p,x,z,dy=0) {
  p.pos={x,y:groundHeight(m.stage,x,z)+dy,z};
  p.velX=p.velZ=p.vy=0;
}
function run(m,n) {return Array.from({length:n},()=>stepMatch(m));}
const event=(frames,kind)=>frames.flatMap(s=>s.events).find(e=>e.t==='arena'&&e.kind===kind);
const precision=(a,b)=>Math.abs(a-b)<1e-5;

test('new stage objectives lie on legal terrain, do not replace upgrade chips and remain off spawn positions',()=>{
  for(const id of STAGE_IDS) {
    const stage=getStage(id), l=getArenaLayout(stage);
    for(const site of [...l.bushes,...l.healing,...l.camps,...l.items,...l.lava]) {
      const p=clampStageMove(stage,site.x,site.z,site.r);
      assert.ok(precision(p.x,site.x) && precision(p.z,site.z),id+' '+site.id);
      assert.ok(nearStageEdge(stage,site.x,site.z).clearance>=site.r,id+' '+site.id);
    }
    for(const p of [...stage.spawns.duel,...stage.spawns.trio]) {
      assert.ok([...l.bushes,...l.healing,...l.camps].every(s=>Math.hypot(p.x-s.x,p.z-s.z)>s.r-.12),id+' spawn overlap');
    }
    assert.equal(fixture(id).upgradePickups[0].id,'chip0');
  }
});

test('concealed opponent is absent in transport; close range, casting, and a ward reveal them',()=>{
  const m=fixture(), [a,b]=m.players, bush=m.world.layout.bushes[0];
  put(m,a,bush.x,bush.z); put(m,b,0,0);
  let full=stepMatch(m);
  assert.equal(full.players.find(p=>p.id==='a').arena.bushId,bush.id);
  assert.equal(arenaOpponentVisible(m,b,a),false);
  assert.equal(nearestEnemy(m,b),null);
  let snap=snapshotForArenaViewer(m,full,'b');
  assert.deepEqual(snap.players.map(p=>p.id),['b']);
  assert.equal(snap.events.some(e=>e.src==='a'),false);
  put(m,b,bush.x+1.40,bush.z);
  assert.equal(snapshotForArenaViewer(m,stepMatch(m),'b').players.length,2);
  put(m,b,0,0);
  setPlayerInput(m,'a',makeInput(1,{attack:true,actionMx:1,actionMz:0}));
  assert.ok(run(m,29).some(s=>snapshotForArenaViewer(m,s,'b').players.length===2) || arenaOpponentVisible(m,b,a));
  m.worldTick=460;
  put(m,a,bush.x,bush.z);
  const ward=m.world.items.find(i=>i.kind==='ward');
  put(m,b,ward.x,ward.z);
  full=stepMatch(m);
  assert.ok(full.players.find(p=>p.id==='b').arena.wardSec>9);
  assert.equal(snapshotForArenaViewer(m,full,'b').players.length,2);
  assert.ok(event([full],'ward'));
});

test('healing spring requires disengagement and touching the ground, then heals steadily',()=>{
  const m=fixture(), [p]=m.players, site=m.world.layout.healing[0];
  put(m,p,site.x,site.z);
  p.hp=60;p.lastHitTick=0;
  m.worldTick=40;
  run(m,16);
  assert.equal(p.hp,60,'heal does not start mid-combat');
  m.worldTick=200;
  put(m,p,site.x,site.z,2);
  assert.equal(stepMatch(m).players[0].arena?.healing,undefined);
  put(m,p,site.x,site.z);
  let snaps=run(m,30);
  assert.ok(snaps.at(-1).players[0].arena.healing);
  assert.ok(precision(p.hp,60+p.maxHp*.052));
});

test('melee damage reaches the neutral camp, only the finishing fighter gets its buff and the monster respawns',()=>{
  const m=fixture(),[a,b]=m.players,camp=m.world.monsters[0];
  m.worldTick=300;
  put(m,a,camp.x+.81,camp.z); put(m,b,0,0);
  stepMatch(m);
  assert.ok(camp.active);
  camp.hp=1;
  setPlayerInput(m,a.id,makeInput(1,{attack:true,actionMx:-1,actionMz:0}));
  const out=run(m,24);
  assert.ok(event(out,'campHit'));
  assert.ok(event(out,'buff'));
  assert.equal(camp.active,false);
  assert.ok(out.at(-1).players[0].arena.buffSec>14);
  assert.equal(arenaStaminaFactor(m.world,'a',m.worldTick),1.38);
  assert.equal(arenaStaminaFactor(m.world,'b',m.worldTick),1);
  m.worldTick=camp.readyAt;
  stepMatch(m);
  assert.equal(camp.hp,camp.maxHp);
  assert.equal(camp.active,true);
});

test('wild camp telegraphs its slam and leaving the ring avoids damage',()=>{
  const m=fixture(),[p]=m.players,c=m.world.monsters[0];
  m.worldTick=300;put(m,p,c.x+1.4,c.z);
  run(m,26);
  assert.ok(c.hitAt>m.worldTick);
  assert.equal(p.hp,p.maxHp);
  put(m,p,0,0);
  assert.equal(event(run(m,25),'campSlam'),undefined);
  put(m,p,c.x+1.4,c.z);
  const e=event(run(m,105),'campSlam');
  assert.equal(e.src,p.id);
  assert.ok(p.hp<=p.maxHp-9);
});

test('finite projectile sweep hits a neutral monster only at legal height',()=>{
  const m=fixture(), c=m.world.monsters[0];
  m.worldTick=300;stepMatch(m);
  const from={x:c.x-1.5,z:c.z,y:c.y+.6},to={...from,x:c.x+1.5};
  assert.equal(monsterSweep(m.world,from,to,.1)?.monster.id,c.id);
  const high={...from,y:c.y+1.9};
  assert.equal(monsterSweep(m.world,high,{...to,y:high.y},.1),undefined);
  assert.equal(monsterSweep(m.world,from,to,.1,.2),undefined);
});

test('seeded weather warns before activation, fog filters distance and lava can be escaped',()=>{
  const f=fixture(), g=fixture(), [a,b]=f.players;
  f.worldTick=g.worldTick=f.world.nextEvent-1;
  assert.deepEqual(stepMatch(f).world.event,stepMatch(g).world.event);
  assert.equal(f.world.event.start-f.worldTick,93);
  f.world.event={kind:'fog',start:1,end:f.worldTick+200,areas:[]};
  put(f,a,-7,0);put(f,b,7,0);
  assert.equal(snapshotForArenaViewer(f,stepMatch(f),'a').players.length,1);
  put(f,b,-2,0);
  assert.equal(snapshotForArenaViewer(f,stepMatch(f),'a').players.length,2);
  const s=f.world.layout.lava[0];
  f.world.event={kind:'lava',start:f.worldTick+15,end:f.worldTick+210,areas:[s]};
  put(f,a,s.x,s.z);
  const hp=a.hp;
  assert.equal(event(run(f,14),'lava'),undefined);
  assert.equal(a.hp,hp);
  assert.equal(event(run(f,25),'lava').amount,7);
  const after=a.hp;
  put(f,a,-12,0);
  assert.equal(event(run(f,31),'lava'),undefined);
  assert.equal(a.hp,after);
});

test('once-per-match feather saves one life, restores 38% HP and retains no second-use feather',()=>{
  const m=fixture(), [p]=m.players, feather=m.world.items.find(i=>i.kind==='revive');
  m.worldTick=feather.nextAt;
  put(m,p,feather.x,feather.z);
  let snap=stepMatch(m);
  assert.ok(snap.players[0].arena.revive);
  assert.equal(snap.world.items.find(i=>i.kind==='revive').active,false);
  const lives=p.lives;
  const lava=m.world.layout.lava[0];
  m.world.event={kind:'lava',start:1,end:m.worldTick+220,areas:[lava]};
  put(m,p,lava.x,lava.z);
  p.hp=3;
  assert.ok(event(run(m,7),'lava'));
  assert.equal(p.alive,false);
  assert.equal(p.lives,lives);
  assert.ok(run(m,27).flatMap(s=>s.events).some(e=>e.t==='respawn'&&e.src===p.id));
  assert.equal(p.alive,true);
  assert.equal(p.lives,lives);
  assert.ok(Math.abs(p.hp-p.maxHp*.38)<1);
  m.worldTick+=1500;
  put(m,p,feather.x,feather.z);
  snap=stepMatch(m);
  assert.equal(snap.players[0].arena?.revive,undefined);
  assert.equal(snap.world.items.find(i=>i.kind==='revive').active,false);
});

test('scored practice can opt out of weather, healing, and visibility effects',()=>{
  const m=fixture('canyon',50,false), [a,b]=m.players, bush=m.world.layout.bushes[0];
  m.worldTick=m.world.nextEvent+60;
  put(m,a,bush.x,bush.z);put(m,b,0,0);
  assert.equal(stepMatch(m).world,undefined);
  assert.equal(arenaOpponentVisible(m,b,a),true);
});
