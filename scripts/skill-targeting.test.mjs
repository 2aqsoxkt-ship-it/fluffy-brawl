import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHARS } from '../dist-server/src/shared/characters.js';
import { resolveLoadout } from '../dist-server/src/shared/loadouts.js';
import { getSkillTargeting, canDragSkill, skillAftershockRadius } from '../dist-server/src/shared/skill-mechanics.js';
import { resolveSkillAim } from '../dist-server/src/shared/skill-targeting.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { groundHeight, STAGES, nearStageEdge } from '../dist-server/src/shared/stages.js';

const modes = {
  duo:['close','ranged-direction','close','self'],
  office:['self','ground','ground','movement'],
  girl:['movement','close','close','lock'],
};
const near = (x,y) => assert.ok(Math.abs(x-y)<1e-8, x+' versus '+y);
function ready(charId, slot, variant, range=5, which='harbor') {
  const loadout = ['base','base','base'];
  loadout[slot-1]=variant;
  const m = createMatch([{id:'p',charId,loadout,name:'Player'},{id:'q',charId:'girl',name:'Rival'}],743,which,undefined,false);
  m.phase='fight';
  const [p,q]=m.players;
  for (const [a,x] of [[p,0],[q,range]]) {
    a.invuln=0;
    a.pos={x,y:groundHeight(m.stage,x,0),z:0};
    a.face=a===p ? Math.PI/2 : -Math.PI/2;
  }
  return {m,p,q};
}
function cast(m, slot, ext) {
  setPlayerInput(m,'p',makeInput(1,{['s'+slot]:true,...ext}));
  const snap=stepMatch(m);
  return snap.events.find(e=>e.t==='cast'&&e.src==='p');
}

test('原版、变招和大招共用唯一目标合同，只允许三种真远程拖动', () => {
  assert.deepEqual(CHARS.map(ch=>ch.id),['duo','office','girl']);
  for(const ch of CHARS) for(const variant of ['base','alt']) {
    const kit=resolveLoadout(ch.id,[variant,variant,variant]);
    const all=[...kit.skills,kit.ult];
    assert.deepEqual(all.map(s=>getSkillTargeting(s.id).mode),modes[ch.id]);
    for(const s of all) {
      assert.equal(canDragSkill(s.id),s.kind==='projectile'||s.kind==='zone',s.id);
      if ('aim' in s) assert.equal(s.aim,canDragSkill(s.id),s.id);
      assert.ok(getSkillTargeting(s.id).controls.length>4);
    }
  }
  assert.equal(canDragSkill('unknown'),false);
});

test('六种点按小技能不接收旧客户端发来的伪远程朝向或落点', () => {
  for(const ch of CHARS) for(const variant of ['base','alt']) for(let slot=1;slot<=3;slot++) {
    if (canDragSkill(ch.skills[slot-1].id)) continue;
    const a=ready(ch.id,slot,variant,1.6), b=ready(ch.id,slot,variant,1.6);
    const base=cast(a.m,slot,{actionMx:1,actionMz:0});
    const old=cast(b.m,slot,{actionMx:1,actionMz:0,aimX:-8,aimZ:8});
    assert.ok(base && old,ch.id+' '+slot);
    assert.deepEqual([old.aimX,old.aimZ],[base.aimX,base.aimZ]);
    assert.equal(b.p.act.aim,null);
    const history = m => Array.from({length:25},()=>stepMatch(m)).flatMap(s=>s.events).filter(e=>e.t==='hit');
    assert.deepEqual(history(a.m),history(b.m));
    assert.equal(a.q.hp,b.q.hp);
  }
});

test('Duo直线与橘总两种落点在原版/变招均真正生成对象并命中落点对手', () => {
  for(const [who,slot] of [['duo',2],['office',2],['office',3]]) for(const version of ['base','alt']) {
    const f=ready(who,slot,version);
    const {m,p,q}=f,initial=q.hp;
    const e=cast(m,slot,{aimX:5,aimZ:0,actionMx:-1,actionMz:0});
    assert.ok(e);
    assert.deepEqual([e.aimX,e.aimZ],[5,0]);
    const def=p.kit.skills[slot-1];
    let release, hit, aftershock;
    for(let i=0;i<62;i++) {
      const snap=stepMatch(m);
      if (!release) {
        release = def.kind==='zone'
          ? m.zones.find(z=>z.owner==='p')
          : m.projs.find(pr=>pr.owner==='p');
        if (release) {
          near(def.kind==='zone'?release.x:release.tx,e.aimX);
          near(def.kind==='zone'?release.z:release.tz,e.aimZ);
          near(def.kind==='zone'?release.r:release.radius,def.radius);
        }
      }
      hit ??= snap.events.find(v=>v.t==='hit'&&v.src==='p'&&v.dst==='q'&&v.skill===def.id);
      aftershock ??= m.zones.find(z=>z.mechanic==='lob-aftershock');

    }
    assert.ok(release && hit && q.hp < initial,def.id+' '+version);
    const followup=skillAftershockRadius(def.mechanic,def.radius);
    if (followup!==undefined) { assert.ok(aftershock);near(aftershock.r,followup); }
    else assert.equal(aftershock,undefined);
  }
});

test('真实射程、地图边界与快照目标一致；夹紧完成的预览重新提交不会偏移', () => {
  for(const stage of Object.values(STAGES)) for(const [who,slot] of [['duo',2],['office',2],['office',3]]) {
    for(const version of ['base','alt']) {
      // 强制远处请求指向斜上方，另测靠边缘请求，覆盖贴边投射。
      const {m,p}=ready(who,slot,version,5,stage.id);
      const k=p.kit.skills[slot-1];
      const from = {...p.pos};
      const raw={x:250,z:201};
      const preview=resolveSkillAim(stage,from,k.range,raw);
      const verdict=cast(m,slot,{aimX:raw.x,aimZ:raw.z});
      assert.ok(verdict);
      near(verdict.aimX,preview.x); near(verdict.aimZ,preview.z);
      assert.ok(Math.hypot(preview.x-from.x,preview.z-from.z)<=k.range+1e-9);
      assert.ok(nearStageEdge(stage,preview.x,preview.z).clearance>=.039999);
      const again=resolveSkillAim(stage,from,k.range,preview);
      near(again.x,preview.x);near(again.z,preview.z);
      const rim={x:0,z:40};
      const limit=resolveSkillAim(stage,from,40,rim);
      assert.ok(nearStageEdge(stage,limit.x,limit.z).clearance>=.039999);
    }
  }
});
