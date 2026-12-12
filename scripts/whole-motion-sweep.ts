/** Browser-side, test-only sweep. Uses the shipped actor assets and live FighterView animation path. */
import * as THREE from 'three';
import { assets } from '../src/game/assets.js';
import { FighterView } from '../src/game/fighter.js';
import type { ViewSnap } from '../src/game/fighter.js';
import { combatMotionTiming, sampleCombatMotion } from '../src/game/choreography.js';
import { moveSpeedFactor } from '../src/shared/sim.js';
import { getChar } from '../src/shared/characters.js';
import type { CharId } from '../src/shared/types.js';
import type { SkillLoadout } from '../src/shared/loadouts.js';
import type { EventAccentId } from '../src/game/utility-moves.js';

const DT = 1 / 60;
const repo = assets;
const names = { duo: '猫狗搭档', office: '转椅战神', girl: '街头疾风' };
type Scenario = {
  name: string; kind: 'offense' | 'state' | 'accent'; charId: CharId; lead: number;
  action: ViewSnap['action']; duration: number; braced?: boolean; combo?: number;
  skill?: string; loadout?: SkillLoadout; accent?: EventAccentId;
};
const leaders: [CharId, number, string][] = [
  ['duo', 0, '白团领队'], ['duo', 1, '阿黄领队'], ['office', 0, names.office], ['girl', 0, names.girl],
];
const attacks: Scenario[] = leaders.flatMap(([charId, lead, label]) => {
  const ch = getChar(charId);
  const base = { kind: 'offense' as const, charId, lead, duration: 0 };
  const rows: Scenario[] = [1, 2, 3, 4].map(combo => ({
    ...base, name: label + ' / 普攻 ' + combo, action: 'attack', skill: 'combo' + combo, combo,
  }));
  rows.push({ ...base, name: label + ' / 蓄力重击', action: 'attack', skill: 'charge' });
  for (const idx of [0, 1, 2] as const) {
    const action = 'skill' + (idx + 1) as 'skill1' | 'skill2' | 'skill3';
    const skill = ch.skills[idx].id;
    rows.push({ ...base, name: label + ' / 技能' + (idx + 1) + ' ' + ch.skills[idx].name, action, skill });
    const loadout: ['base'|'alt','base'|'alt','base'|'alt'] = ['base', 'base', 'base'];
    loadout[idx] = 'alt';
    rows.push({ ...base, name: label + ' / 技能' + (idx + 1) + '变体', action, skill, loadout });
  }
  rows.push({ ...base, name: label + ' / 大招 ' + ch.ult.name, action: 'ult', skill: ch.ult.id });
  return rows;
});
const states: Scenario[] = leaders.flatMap(([charId, lead, label]) => [
  ['待机','idle',30], ['跑步','run',30], ['冲刺','dash',26], ['腾空','air',18], ['重生','respawn',21],
  ['倒地','ko',22], ['格挡','guard',14], ['强化格挡','guard',14,true], ['闪避','dodge',9],
  ['受击','hit',12], ['眩晕','stun',19],
].map(([name, action, duration, braced]) => ({
  kind: 'state', charId, lead, name: label + ' / ' + name, action: action as ViewSnap['action'],
  duration: duration as number, braced: !!braced,
})));
const accents: Scenario[] = leaders.flatMap(([charId, lead, label]) => {
  const keys: [string, EventAccentId][] = [['闪步','blink'], ['净化','cleanse'], ['急救','heal']];
  if (charId === 'duo') keys.push(['返跳落地','perch-return'], ['回旋折返提示','pet-reverse']);
  return keys.map(([name, accent]) => ({
    kind: 'accent', charId, lead, name: label + ' / ' + name, action: 'idle', duration: 18, accent,
  }));
});
const scenarios = [...attacks, ...states, ...accents];
let drawAll = false;

const gl = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
gl.setSize(240, 144, false);
gl.setClearColor(0x29303c);
document.body.append(gl.domElement);
const scene = new THREE.Scene();
scene.add(new THREE.HemisphereLight(0xf8eddf, 0x333b51, 2.3));
const light = new THREE.DirectionalLight(0xffefdb, 2.6);
light.position.set(-3, 5, 5);
scene.add(light);
const camera = new THREE.PerspectiveCamera(30, 240 / 144, .1, 30);
camera.position.set(2.6, 2.1, 4.8);
camera.lookAt(0, .72, 0);

const f = (n: number, prec = 5) => +n.toFixed(prec);
type Max = { value: number; bone: string; frame: number; segment: string };
function swing(a: THREE.Quaternion, b: THREE.Quaternion) {
  return 2 * Math.acos(Math.min(1, Math.abs(a.dot(b))));
}
function valid(...values: number[]) { return values.every(Number.isFinite); }

function inspect(c: Scenario) {
  const view = new FighterView('whole-motion', c.charId, true);
  scene.add(view.root);
  const modelNodes: {node:THREE.Object3D; id:string; isGroup:boolean}[] = [
    {node:view.body, id:'body', isGroup:true},
  ];
  const models = (view as unknown as { models: { group: THREE.Group }[] }).models.map(r=>r.group);
  models.forEach((model, i) => {
    modelNodes.push({node:model,id:'model-'+i,isGroup:true});
    const bones = new Set<THREE.Bone>();
    model.traverse(o => {
      if ((o as THREE.Bone).isBone) bones.add(o as THREE.Bone);
      const s = o as THREE.SkinnedMesh;
      if (s.isSkinnedMesh) for (const b of s.skeleton.bones) bones.add(b);
    });
    for (const [j,b] of [...bones].entries()) modelNodes.push({node:b,id:i+'/'+(b.name || 'bone-'+j),isGroup:false});
  });
  if (models.length !== (c.charId === 'duo' ? 2 : 1) || modelNodes.every(o=>o.isGroup)) {
    throw Error(c.name+' missing real original rig');
  }

  // A KO hides the floor ring and shadow. Count the actual skins, not unrelated draw calls.
  const drawn = new Set<number>();
  models.forEach((model, index) => model.traverse(node => {
    if ((node as THREE.SkinnedMesh).isSkinnedMesh) node.onAfterRender = () => { drawn.add(index); };
  }));
  const info = { x:0, y:0, z:0, face:0, groundY:0, skill:c.skill ?? '', actT:0, actDur:c.duration,
    action:c.action, braced:c.braced, lead:c.lead, comboIndex:c.combo ?? 1, loadout:c.loadout,
    hitstun:0, alive: true, invuln:0, actionSeq:2, actionCastId:2 };
  const timing = c.kind === 'offense' ? combatMotionTiming({ ...info, charId:c.charId }) : null;
  if(c.kind === 'offense' && !timing) throw Error(c.name+' missing authority timing');
  const duration = timing ? timing.windup + timing.active + timing.recovery : c.duration;
  const contactTicks: {tick:number; beat:number; phase:string}[] = [];
  if (timing) {
    const last = timing.windup + timing.active;
    for(let t=timing.windup+timing.firstHit, n=0; t<=last && n<timing.hits; t+=timing.interval||Infinity, n++) {
      const motion = sampleCombatMotion({...info,charId:c.charId,actDur:duration,actT:t});
      contactTicks.push({tick:t,beat:motion?.beat ?? -1,phase:motion?.phase ?? '<none>'});
    }
  }

  const joints = modelNodes.map(n=>({...n, q:n.node.quaternion.clone()}));
  const position = new THREE.Vector3(), rootPos = new THREE.Vector3();
  const gapA = new THREE.Vector3(), gapB = new THREE.Vector3();
  let elapsed = 0, x = 0, fnum = -12, draws = 0, finite = true, contactFrames = 0;
  let maxJoint: Max = {value:0,bone:'-',frame:0,segment:'-'};
  let maxBody: Max = {...maxJoint}, maxPosition: Max = {...maxJoint}, maxJointOutsideImpact: Max = {...maxJoint};
  const prevRelative = new Map<string, THREE.Vector3>(), independent = new Map<string, THREE.Vector3>(), partial = new Map<string, THREE.Vector3>();
  const inverse = new THREE.Quaternion(), partialQ = new THREE.Quaternion(), stable = new THREE.Vector3();
  let maxIndependent = {...maxJoint}, maxPartial = {...maxJoint};
  let minDuoGap = Infinity;
  function step(snap: ViewSnap, segment: string, draw = false) {
    view.update(snap, DT, 1+elapsed);
    view.root.updateMatrixWorld(true);
    rootPos.setFromMatrixPosition(view.root.matrixWorld);
    const frameHasPrior = elapsed > 0;
    inverse.copy(view.body.quaternion).invert(); partialQ.identity().slerp(inverse,.70);
    for (const n of joints) {
      const cur = n.node.quaternion;
      position.setFromMatrixPosition(n.node.matrixWorld).sub(rootPos);
      finite &&= valid(cur.x,cur.y,cur.z,cur.w,position.x,position.y,position.z);
      if (frameHasPrior) {
        const angle = swing(n.q, cur);
        if (!n.isGroup && angle>maxJoint.value) maxJoint={value:angle,bone:n.id,frame:fnum,segment};
        if (!n.isGroup && segment!=='impact' && angle>maxJointOutsideImpact.value)
          maxJointOutsideImpact={value:angle,bone:n.id,frame:fnum,segment};
        if (n.isGroup && angle>maxBody.value) maxBody={value:angle,bone:n.id,frame:fnum,segment};
        if (n.isGroup) {
          const prev = prevRelative.get(n.id);
          const step = prev?.distanceTo(position) ?? 0;
          if (step>maxPosition.value) maxPosition={value:step,bone:n.id,frame:fnum,segment};
        }
      }
      n.q.copy(cur);
      if (n.isGroup) {
        if(!prevRelative.has(n.id)) prevRelative.set(n.id,new THREE.Vector3());
        prevRelative.get(n.id)!.copy(position);
        if (c.charId === 'duo' && n.id.startsWith('model-') && n.node.parent === view.body) {
          stable.copy(n.node.position).applyQuaternion(inverse).applyMatrix4(view.body.matrixWorld).sub(rootPos);
          if (independent.has(n.id)) {
            const delta=independent.get(n.id)!.distanceTo(stable);
            if(delta>maxIndependent.value)maxIndependent={value:delta,bone:n.id,frame:fnum,segment};
          } else independent.set(n.id,new THREE.Vector3());
          independent.get(n.id)!.copy(stable);
          stable.copy(n.node.position).applyQuaternion(partialQ).applyMatrix4(view.body.matrixWorld).sub(rootPos);
          if (partial.has(n.id)) {
            const delta=partial.get(n.id)!.distanceTo(stable);
            if(delta>maxPartial.value)maxPartial={value:delta,bone:n.id,frame:fnum,segment};
          } else partial.set(n.id,new THREE.Vector3());
          partial.get(n.id)!.copy(stable);
        }
      }
    }
    if (c.charId==='duo') {
      minDuoGap=Math.min(minDuoGap, gapA.setFromMatrixPosition(models[0].matrixWorld).distanceTo(gapB.setFromMatrixPosition(models[1].matrixWorld)));
    }
    if (segment==='impact') contactFrames++;
    if (draw || drawAll) {
      camera.position.x=2.6+snap.x;
      camera.lookAt(snap.x,.72,0);
      drawn.clear();
      gl.render(scene,camera);
      if (drawn.size !== models.length) throw Error(c.name+' failed to draw skinned models');
      draws++;
    }
    elapsed+=DT; fnum++;
  }

  try {
    const neutral = (action: 'run'|'idle'|'guard', seq:number): ViewSnap => ({
      ...info, x, action, skill:'', actDur:0, actT:0, actionSeq:seq, actionCastId:seq, braced:false,
    });
    const entry = c.action === 'respawn' || c.kind==='accent' || c.action==='idle' || c.action==='run' ? 'idle' :
      c.lead === 1 || (c.combo ?? 0) % 2 === 0 ? 'run' : 'guard';
    for (let i=0;i<12;i++) {
      if(entry==='run') x+=2.3*DT;
      step(neutral(entry,1),'entry');
    }
    if (c.accent) view.showMotionAccent(c.accent);
    const probes = new Set([0, 1, Math.floor(duration), Math.floor(duration*1.7), ...contactTicks.map(x=>x.tick*2)]);
    for (let i=0;i<=2*duration;i++) {
      const t=i*.5;
      let speed=0, y=0;
      if(c.action==='run') speed=2.8;
      else if(c.action==='dash') speed=5.9;
      else if(c.kind==='offense') speed=4*moveSpeedFactor(c.action,c.skill ?? '');
      else if(c.action==='dodge') speed=4.8*Math.sin(Math.PI*t/duration);
      if(c.action==='air') {y=.82*Math.sin(Math.PI*t/duration);speed=2.8;}
      x+=speed*DT;
      const frame = {...info, x, y, actT:t, actDur:duration, alive:c.action!=='ko'};
      const segment=timing ? (contactTicks.some(q=>Math.abs(q.tick-t)<=.5) ? 'impact' :
        t<timing.windup ? 'windup' : t>=timing.windup+timing.active ? 'followthrough' : 'active') :
        c.action==='hit' && i<=2 ? 'impact' : 'motion';
      step(frame,segment,probes.has(i));
    }
    if(c.action !== 'ko') {
      for(let i=0;i<18;i++) {x+=2.3*DT;step(neutral('run',3),'return-to-run',i===17);}
    } else {
      // Stay down through the loop end; resurrection is covered separately.
      for(let i=0;i<8;i++)step({...info,x,actDur:duration,actT:duration,alive:false},'ko-settle',i===7);
    }
    const round = (m: Max) => ({...m, value:f(m.value)});
    return {
      name:c.name, kind:c.kind, charId:c.charId, lead:c.lead,
      frames:fnum+12, draws, joints:joints.filter(n=>!n.isGroup).length, finite,
      timing, contactTicks, contactFrames, maxJoint:round(maxJoint), maxJointOutsideImpact:round(maxJointOutsideImpact),
      maxBody:round(maxBody), maxPosition:round(maxPosition), detachedPivotPosition:round(maxIndependent),  dampedPivotPosition:round(maxPartial), minDuoGap:Number.isFinite(minDuoGap)?f(minDuoGap):null,
      flags:[
        ...(!finite?['非有限姿势']:[]),
        ...(contactTicks.some((q,j)=>q.beat!==j || q.phase!=='contact')?['命中转拍异常']:[]),
        ...(maxJointOutsideImpact.value>=1?['非命中骨骼跳动']:[]),
        ...(maxPosition.value>=.25?['模型偏移突跳']:[]),
        ...(c.charId==='duo' && minDuoGap<.64?['双角色中心过近']:[]),
      ],
    };
  } finally { view.dispose(); }
}


function verifyRoleHandoffs() {
  // The same role change receives independent fixtures from both directions,
  // both while running and while the visual lead is pinned during a cast.
  return [0,1].flatMap(from => [false,true].map(pinned => {
    const view = new FighterView('role-path', 'duo', true);
    scene.add(view.root);
    const internals = view as unknown as { lastLead:number; models: { group: THREE.Group }[] };
    const models = internals.models.map(x => x.group);
    const a=new THREE.Vector3(), b=new THREE.Vector3(), p=new THREE.Vector3(), q=new THREE.Vector3();
    const info: ViewSnap = {
      x:0, y:0, z:0, face:0, groundY:0, skill:'', actT:0, actDur:0, action:'run', lead:from,
      comboIndex:1, hitstun:0, alive:true, invuln:0, actionSeq:1, actionCastId:1,
    };
    let count=0, rolls=0, prev=false, lockGood=true, gap=Infinity, step=0;
    const frame = (action:ViewSnap, watch=false) => {
      view.update(action, DT, 1+count*DT);
      view.root.updateMatrixWorld(true);
      a.setFromMatrixPosition(models[0].matrixWorld); b.setFromMatrixPosition(models[1].matrixWorld);
      if (watch) {
        gap=Math.min(gap,a.distanceTo(b));
        if(prev) step=Math.max(step,a.distanceTo(p),b.distanceTo(q));
      }
      p.copy(a);q.copy(b);prev=true; count++;
      if(drawAll) {gl.render(scene,camera);rolls++;}
    };
    try {
      for(let i=0;i<12;i++)frame(info);
      if(pinned) {
        const cast={...info,action:'skill3' as const,skill:'duo_s3',actDur:19,actionSeq:2,actionCastId:2};
        for(let i=0;i<=25;i++) {
          frame({...cast,actT:i*.5,lead:i>=10?1-from:from});
          lockGood&&=internals.lastLead===from;
        }
      }
      for(let i=0;i<20;i++) frame({...info,action: 'run',actionSeq:3,actionCastId:3,lead:1-from},true);
      const actuallySwapped=internals.lastLead===1-from && (from===0 ? b.x>a.x : a.x>b.x);
      return { from:from===0?'白团':'阿黄', to:from===0?'阿黄':'白团', pinned, lockGood, actuallySwapped,
        frames:count, draws:rolls, minWorldGap:f(gap), maxWorldStep:f(step),
        flags:[...(!lockGood||!actuallySwapped?['领队动作断档']:[]),
          ...(gap<.64?['换位中心过近']:[]), ...(step>=.25?['换位位置突跳']:[])],
      };
    } finally {view.dispose();}
  }));
}

(window as unknown as {motionSweep:unknown}).motionSweep={
  async prepare(full = false) {
    drawAll = full;
    await repo.loadAll();
    const keys=['cat','dog','office','girl'] as const;
    if(keys.some(k=>!repo.info(k))) throw Error('Not all shipped GLBs loaded');
    const webgl=gl.getContext();
    const debug=webgl.getExtension('WEBGL_debug_renderer_info');
    return { count:scenarios.length, glbs:keys, fps:60, fullRendering:drawAll,
      renderer:debug ? webgl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : webgl.getParameter(webgl.RENDERER),
    };
  },
  batch(start:number,count:number) { return scenarios.slice(start,start+count).map(inspect); },
  roles: verifyRoleHandoffs,
};
