import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basicAttackProfile, findBasicAttackTarget, withinBasicAttackReach } from '../dist-server/src/shared/basic-attack-targeting.js';
import { getChar } from '../dist-server/src/shared/characters.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { arenaOpponentVisible, createMatch, setPlayerInput, snapshotForArenaViewer, stepMatch } from '../dist-server/src/shared/sim.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';
import { applyStatusEffect } from '../dist-server/src/shared/status-effects.js';

const actor = (p) => ({ id:p.id, charId:p.charId, ...p.pos, alive:p.alive, falling:p.falling, invuln:p.invuln });
function pin(m, i, x, z, face = 0, y = groundHeight(m.stage, x, z)) {
  const p = m.players[i];
  p.pos = { x,y,z };
  p.face = face;
  p.velX = p.velZ = p.vy = 0;
  p.invuln = 0;
  return p;
}
function fixture({ world=false, three=false, charId='office' }={}) {
  const roster = [{id:'self',charId,name:'Player'}, {id:'a',charId:'girl',name:'Opponent'}];
  if (three) roster.push({id:'b',charId:'girl',name:'Third'});
  const m = createMatch(roster, 3312, 'harbor', undefined, world);
  m.phase = 'fight';
  pin(m, 0, 0, 0, Math.PI/2);
  pin(m, 1, -1.9, 0, Math.PI/2);
  if (three) pin(m, 2, 1.9, 0, Math.PI/2);
  return m;
}
const attack = (m, seq=1, patch={}) => setPlayerInput(m,'self',makeInput(seq,{attack:true, ...patch}));
const events = (m, ticks) => Array.from({length:ticks},()=>stepMatch(m)).flatMap(s=>s.events);
const normalHit = e => e.t==='hit' && e.src==='self' && e.skill?.startsWith('combo');

test('rear fighter touching the ring by their hull is acquired and hit after one authoritative turn', () => {
  const m=fixture(), src=m.players[0], foe=m.players[1];
  const range=basicAttackProfile(src.charId,1).range;
  const radius=getChar(foe.charId).radius;
  pin(m,1,-(range+radius),0);
  assert.ok(Math.abs(foe.pos.x)>range,'the center is outside even though the hurtbox touches');
  assert.equal(withinBasicAttackReach(src.pos,foe.pos,range,radius),true);
  assert.equal(findBasicAttackTarget(m.stage,actor(src),[actor(foe)],[],range)?.id,'a');
  attack(m,21,{actionMx:1,actionMz:0});
  setPlayerInput(m,'self',makeInput(22,{mx:0,mz:0}));
  const first=stepMatch(m).players[0];
  assert.equal(first.actionSeq,21);
  assert.deepEqual(first.basicAttackLock,{kind:'player',id:'a'});
  assert.ok(Math.abs(first.face+Math.PI/2)<1e-8,'the real committed swing turns towards the target behind');
  const hit=events(m,14).find(normalHit);
  assert.equal(hit?.dst,'a');
});

test('centimetres beyond the ring cannot auto-turn, pounce or create a focus marker', () => {
  const m=fixture(), src=m.players[0], foe=m.players[1];
  const range=basicAttackProfile(src.charId).range;
  const radius=getChar(foe.charId).radius;
  pin(m,1,-(range+radius+.015),0);
  assert.equal(findBasicAttackTarget(m.stage,actor(src),[actor(foe)],[],range),null);
  attack(m,5,{actionMx:0,actionMz:1});
  const first=stepMatch(m).players[0];
  assert.equal(first.basicAttackLock,undefined);
  assert.equal(first.face,0,'empty swing follows the committed joystick, not the previous target');
  assert.ok(Math.hypot(first.x,first.z)<.1,'native swing movement only');
  assert.equal(events(m,16).some(normalHit),false);
  assert.ok(src.pos.z>=0);
});

test('selects the nearest vulnerable visible hurtbox, prefers fighters over monsters, and ties stably', () => {
  const m=fixture({three:true}), [src,a,b]=m.players;
  const range=basicAttackProfile(src.charId).range;
  const mob={id:'camp',x:1.1,y:src.pos.y,z:0,r:.6,active:true,hp:20,maxHp:20,attackR:3};
  for (const order of [[a,b],[b,a]]) {
    assert.equal(findBasicAttackTarget(m.stage,actor(src),order.map(actor),[mob],range)?.id,'a');
  }
  b.pos.x=1.6;
  assert.equal(findBasicAttackTarget(m.stage,actor(src),[actor(a),actor(b)],[mob],range)?.id,'b');
  b.invuln=3;
  a.falling=true;
  assert.equal(findBasicAttackTarget(m.stage,actor(src),[actor(a),actor(b)],[mob],range)?.kind,'monster');
  assert.equal(findBasicAttackTarget(m.stage,actor(src),[actor(a),actor(b)],[{...mob,active:false}],range),null);
});

test('opponents across cover, beyond vertical overlap, invulnerable or KO are not auto-targets', () => {
  const m=fixture({three:true}), [src,foe,spare]=m.players;
  m.stage={...m.stage,barriers:[{id:'test-wall',ax:-.95,bx:-.95,az:-1,bz:1,r:.05,height:2.1}]};
  const range=basicAttackProfile(src.charId).range;
  pin(m,2,0,-1.5,0,3);
  function preview() { return findBasicAttackTarget(m.stage,actor(src),[actor(foe),actor(spare)],[],range); }
  assert.equal(preview(),null);
  pin(m,2,0,-1.5);
  spare.invuln=20;
  assert.equal(preview(),null);
  spare.invuln=0;
  spare.alive=false;
  assert.equal(preview(),null);
  attack(m);
  assert.equal(stepMatch(m).players[0].basicAttackLock,undefined);
});

test('a committed target leaving the swing never transfers the facing to a second opponent', () => {
  const m=fixture({three:true}), [src,foe,rival]=m.players;
  pin(m,1,1.65,0);
  pin(m,2,-1.9,0);
  attack(m,7);
  const start=stepMatch(m).players[0];
  assert.equal(start.basicAttackLock.id,'a');
  assert.equal(start.face,Math.PI/2);
  pin(m,1,7.5,0);
  setPlayerInput(m,'self',makeInput(8,{actionMx:-1,actionMz:0,mx:-.2,mz:0}));
  for (let i=0;i<4;i++) {
    const snap=stepMatch(m);
    assert.notEqual(snap.players[0].basicAttackLock?.id,rival.id);
    assert.equal(snap.players[0].face,start.face);
    assert.equal(snap.events.some(normalHit),false);
  }
  assert.equal(src.act.basicAttackLock.id,foe.id,'only one fixed acquisition is stored in the cast');
  assert.ok(src.pos.x<.35,'no chase translation toward the escaping opponent');
});

test('visible phase range follows the selected combo; both Duo leaders use the documented shared reach', () => {
  for (const lead of [0,1]) {
    const m=fixture({charId:'duo'}), p=m.players[0], foe=m.players[1];
    p.lead=lead;
    p.comboIndex=3;
    p.comboWindow=50;
    pin(m,1,-(basicAttackProfile('duo',1).range+getChar(foe.charId).radius+.10),0);
    const pre=stepMatch(m).players[0];
    assert.equal(pre.nextCombo,4);
    const current=basicAttackProfile(pre.charId,pre.nextCombo).range;
    assert.ok(current>basicAttackProfile(pre.charId,1).range);
    assert.equal(findBasicAttackTarget(m.stage,actor(p),[actor(foe)],[],current)?.id,foe.id);
    attack(m,3);
    assert.equal(stepMatch(m).players[0].basicAttackLock.id,foe.id);
    assert.equal(p.act.range,current);
    assert.equal(p.act.skillId,'combo4');
  }
});

test('bush concealment prevents auto-acquisition, and the committed lock does not reveal another fighter to a viewer', () => {
  const m=fixture({three:true,world:true}), [src,foe,viewer]=m.players;
  const bush=m.world.layout.bushes[0];
  pin(m,1,bush.x,bush.z);
  pin(m,0,bush.x+2.1,bush.z);
  assert.equal(arenaOpponentVisible(m,src,foe),false);
  attack(m,1);
  const hidden=stepMatch(m);
  assert.equal(hidden.players[0].basicAttackLock,undefined);
  assert.ok(!snapshotForArenaViewer(m,hidden,src.id).players.some(x=>x.id===foe.id));
  events(m,35);

  // One fighter is close enough to see in, but its focus must not name that hidden foe to a third viewer.
  pin(m,1,bush.x+bush.r-.62,bush.z);
  pin(m,0,bush.x+bush.r+.65,bush.z);
  pin(m,2,bush.x+bush.r+4.0,bush.z);
  assert.equal(arenaOpponentVisible(m,src,foe),true);
  assert.equal(arenaOpponentVisible(m,viewer,foe),false);
  assert.equal(arenaOpponentVisible(m,viewer,src),true);
  // Positions only are reset; let the previous action/cadence naturally finish.
  attack(m,2);
  const snap=stepMatch(m);
  assert.equal(snap.players[0].basicAttackLock?.id,'a');
  const viewerSnap=snapshotForArenaViewer(m,snap,viewer.id);
  assert.ok(!viewerSnap.players.some(x=>x.id===foe.id));
  assert.equal(viewerSnap.players.find(x=>x.id===src.id).basicAttackLock,undefined);
});


test('real nearby active camp is selected if no fighter is eligible and takes the configured normal damage', () => {
  const m=fixture({world:true}), [src,foe]=m.players;
  const mob=m.world.monsters[0];
  mob.active=true;
  pin(m,0,mob.x+1.7,mob.z,Math.PI/2);
  pin(m,1,6,0);
  const range=basicAttackProfile(src.charId).range;
  assert.equal(findBasicAttackTarget(m.stage,actor(src),[actor(foe)],[mob],range)?.id,mob.id);
  attack(m);
  const start=stepMatch(m);
  assert.deepEqual(start.players[0].basicAttackLock,{kind:'monster',id:mob.id});
  assert.ok(start.players[0].face < -1,'turns back toward the camp');
  assert.ok(events(m,12).some(e=>e.t==='arena'&&e.kind==='campHit'&&e.src===src.id));
  assert.equal(mob.hp,mob.maxHp-basicAttackProfile(src.charId).dmg);
});

test('explicit fetch route is distinct from the plain ring, and consumes only the attacker follow-up', () => {
  const m=fixture({charId:'duo'}), [src,foe]=m.players;
  pin(m,1,3.12,0);
  src.relayTarget={id:foe.id,until:100};
  applyStatusEffect(foe.statuses,'tracked',m.worldTick,src.id);
  const before=stepMatch(m).players[0];
  assert.equal(findBasicAttackTarget(m.stage,actor(src),[actor(foe)],[],basicAttackProfile(src.charId).range),null);
  assert.deepEqual(before.basicAttackFollow,{kind:'fetch-tag',targetId:foe.id});
  attack(m);
  const after=stepMatch(m);
  assert.equal(after.players[0].basicAttackLock,undefined);
  assert.equal(after.players[0].basicAttackFollow,undefined);
  assert.ok(after.events.some(e=>e.t==='mechanic'&&e.mechanic==='fetch-tag'&&e.cue==='trigger'));
  assert.ok(after.players[0].x>1.1,'this is the skill-authored follow only');
  assert.ok(after.players[1].statuses.some(s=>s.id==='tracked'),'ordinary follow does not mutate opponent timed statuses');
});

test('authored air bridge exposes the exact eligible fighter and suppresses targets in invulnerability', () => {
  const m=fixture({charId:'girl'}), [src,foe]=m.players;
  pin(m,1,1.8,0,0,groundHeight(m.stage,1.8,0)+.9);
  src.airFollow={target:foe.id,until:30};
  let snap=stepMatch(m);
  assert.deepEqual(snap.players[0].basicAttackFollow,{kind:'air-bridge',targetId:foe.id});
  foe.invuln=20;
  snap=stepMatch(m);
  assert.equal(snap.players[0].basicAttackFollow,undefined);
});
