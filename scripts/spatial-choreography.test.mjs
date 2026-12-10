import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

async function load(file, deps = {}) {
  const identifier = new URL('../src/' + file, import.meta.url);
  const context = vm.createContext({});
  const source = stripTypeScriptTypes(readFileSync(identifier, 'utf8'), { mode: 'transform' });
  const m = new vm.SourceTextModule(source, { context, identifier: identifier.href });
  await m.link(id => {
    const exports = deps[id];
    assert.ok(exports, id);
    return new vm.SyntheticModule(Object.keys(exports), function () {
      for (const name of Object.keys(exports)) this.setExport(name, exports[name]);
    }, { context });
  });
  await m.evaluate();
  return m.namespace;
}

const mechanics = await load('shared/skill-mechanics.ts');
const chars = await load('shared/characters.ts', { './skill-mechanics.js': mechanics });
const loadouts = await load('shared/loadouts.ts', { './characters.js': chars, './skill-mechanics.js': mechanics });
const motion = await load('game/choreography.ts', {
  '../shared/characters.js': chars, '../shared/loadouts.js': loadouts,
  './moves-duo.js': await load('game/moves-duo.ts'),
  './moves-office.js': await load('game/moves-office.ts'),
  './moves-girl.js': await load('game/moves-girl.ts'),
  './utility-moves.js': await load('game/utility-moves.ts'),
});
const anim = await load('game/anim.ts', { './choreography.js': motion });

function cue(charId, action, skill, lead = 0, loadout = undefined) {
  const a = { charId, action, skill, loadout, lead, actT: 0, actDur: 0, alive: true, comboIndex: 1, time: 1 };
  const timing = motion.combatMotionTiming(a);
  a.actDur = timing.windup + timing.active + timing.recovery;
  return { a, timing, at(t) { return motion.sampleCombatMotion({ ...a, actT: t }); } };
}

const horizontal = p => Math.hypot(p.x, p.z);
const rxyz = p => [p.rotX, p.rotY, p.rotZ];
function localAt(a, tick) { return anim.computePose({ ...a, actT: tick }); }
function degrees(rad) { return Number((rad * 180 / Math.PI).toFixed(2)); }

test('3D delivery arcs are bounded, keep proportions, and do not move any authority contact', () => {
  let localReach = 0, localRise = 0, curvature = 0, cases = 0;
  for (const ch of chars.CHARS) {
    for (const lead of ch.id === 'duo' ? [0,1] : [0]) {
      const actions = [
        ...ch.combo.map((_, i) => ['attack','combo' + (i + 1),undefined]), ['attack','charge',undefined],
        ...ch.skills.flatMap((s,i) => [['skill' + (i + 1),s.id,undefined], ['skill' + (i + 1),s.id,['alt','alt','alt']]]),
        ['ult',ch.ult.id,undefined],
      ];
      for (const [action,id,kit] of actions) {
        cases++;
        const { a, timing, at } = cue(ch.id,action,id,lead,kit);
        const exact = timing.windup + timing.firstHit;
        const contact = at(exact);
        assert.equal(contact.phase,'contact',id);
        assert.equal(contact.beat,0,id);
        assert.equal(contact.from,contact.to,id);
        const end = localAt(a,a.actDur);
        assert.ok(horizontal(end) < .00001 && Math.abs(end.y) < .00001,id);
        for (let i=0; i<=120; i++) {
          const t = a.actDur*i/120;
          const state = at(t), pose = localAt(a,t);
          const chord = {...pose};
          motion.combatBody({...state,route:undefined},chord);
          localReach = Math.max(localReach,horizontal(pose));
          localRise = Math.max(localRise,pose.y);
          curvature = Math.max(curvature,Math.hypot(pose.x-chord.x,pose.y-chord.y,pose.z-chord.z));
          assert.deepEqual([pose.sx,pose.sy,pose.sz],[1,1,1],id);
          assert.ok(horizontal(pose)<.27 && pose.y<.25 && pose.y>-.25,id);
          if (ch.id==='office') assert.ok(pose.y < .075 && pose.y > -.010,id+' caster body');
        }
      }
    }
  }
  assert.equal(cases,48);
  assert.ok(curvature>.07);
  console.log('local pose offset max m:',localReach.toFixed(4),'upward:',localRise.toFixed(4),'departure from chord:',curvature.toFixed(4));
});

test('each character retains discrete authoritative contact indices and continuous pose in between', () => {
  const timing = { windup: 5, active: 22, recovery: 7, firstHit: 2, repeat: 6, hits: 3 };
  for (const ch of chars.CHARS) {
    const a = {...cue(ch.id,'ult',ch.ult.id).a, actionTiming:timing, actDur:34};
    for (const [i,tick] of [7,13,19].entries()) {
      const state = motion.sampleCombatMotion({...a,actT:tick});
      assert.equal(state.beat,i);
      assert.equal(state.phase,'contact');
      assert.equal(state.from,state.to);
    }
    const samples = [...Array(68).keys()].map(i=>i*.5);
    for (const t of samples) {
      const p = localAt(a,t-.00001), q = localAt(a,t+.00001);
      assert.ok(Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z)<.0001);
      assert.ok(Math.hypot(...rxyz(q).map((v,i)=>v-rxyz(p)[i]))<.00015);
    }
    assert.equal(motion.sampleCombatMotion({...a,actT:26}).beat,2);
  }
});

test('physical cues transfer through rear paws, seated banks, and hip/shoulder opposition', () => {
  const cat = cue('duo','skill2','duo_s2',0), dog = cue('duo','skill2','duo_s2',1);
  const atStrike = q => (q.timing.windup+q.timing.firstHit);
  const c = cat.at(atStrike(cat)), d = dog.at(atStrike(dog));
  const white = motion.combatQuad(c,false), cPrep = motion.combatQuad(cat.at(cat.timing.windup*.71),false);
  const rearPush = white.paws[2] - cPrep.paws[2];
  assert.ok(rearPush > .9 && white.haunch[1] * white.spine[1] < 0);
  assert.ok(Math.hypot(...white.tail) > .36);
  assert.ok(localAt(cat.a,atStrike(cat)).subZ < -.19, 'dog remains a grounded brace');
  assert.ok(localAt(dog.a,atStrike(dog)).subZ > .18 && localAt(dog.a,atStrike(dog)).subY > .20, 'cat advances from the side when dog leads');

  const seat = cue('office','skill1','office_s1');
  let minBank=Infinity,maxBank=-Infinity;
  for(let i=0;i<=100;i++){
    const t = seat.a.actDur*i/100, s = seat.at(t), p = localAt(seat.a,t), q = motion.combatBiped(s);
    minBank=Math.min(minBank,p.rotZ);maxBank=Math.max(maxBank,p.rotZ);
    assert.ok(q.legL[0] < -1.2 && q.legR[0] < -1.2 && q.legL[1] > 1.4 && q.legR[1] > 1.4);
  }
  assert.ok(maxBank-minBank > .36);
  assert.ok(Math.abs(seat.at(seat.timing.windup+seat.timing.active).yaw-2*Math.PI)<.0001);

  const low = cue('girl','skill1','girl_s1'), mid = cue('girl','attack','combo1'), high = cue('girl','attack','combo4');
  const p = localAt(low.a,atStrike(low)), q = localAt(mid.a,atStrike(mid)), r = localAt(high.a,atStrike(high));
  assert.ok(p.y < -.16 && Math.abs(q.y) < .06 && r.y > .07);
  const girl = motion.combatBiped(mid.at(atStrike(mid)));
  assert.ok(girl.spine[1] * girl.hip[1]<0 && Math.abs(girl.spine[1]-girl.hip[1]) > .45);
  console.log('rear push:',degrees(rearPush),'deg; chair bank span:',degrees(maxBank-minBank),'deg; Qinglan low→high:',(r.y-p.y).toFixed(3),'m');
});

test('internal pose keys carry real speed through the join rather than pausing the entire rig', () => {
  const values = (state, disableFlow = false) => {
    const s = disableFlow ? {...state, flow:undefined} : state;
    const p = anim.restPose();
    motion.combatBody(s, p);
    const rig = s.actor === 'duo'
      ? [...Object.values(motion.combatQuad(s, false)).flat(), ...Object.values(motion.combatQuad(s, true)).flat()]
      : Object.values(motion.combatBiped(s)).flat();
    return [p.x, p.y, p.z, p.rotX, p.rotZ, p.subX, p.subY, p.subZ, ...rig];
  };
  const same = (a,b) => a.from === b.from && a.to === b.to;
  let transfer = 0, boundaries = 0, maxDelta = 0;
  for (const ch of chars.CHARS) {
    const actions = [...ch.skills.flatMap((s,i)=>[['skill'+(i+1),s.id,undefined],['skill'+(i+1),s.id,['alt','alt','alt']]]),
      ['attack','combo1',undefined], ['attack','combo2',undefined], ['ult',ch.ult.id,undefined]];
    for (const [action,id,kit] of actions) {
      const {a,timing,at} = cue(ch.id,action,id,0,kit);
      const impact = at(timing.windup + timing.firstHit);
      assert.deepEqual(values(impact), values(impact,true),id+' exact contact');
      let old = at(0);
      for (let i=1;i<=512;i++) {
        const x = a.actDur * i / 512;
        const next = at(x);
        if (!same(old,next) && old.from !== old.to && next.from !== next.to && old.to === next.from) {
          let lo = x - a.actDur/512, hi = x;
          for (let j=0;j<35;j++) {
            const mid = (lo+hi)/2;
            if (same(at(mid),old)) lo=mid; else hi=mid;
          }
          const t = (lo+hi)/2, e = .00005, center = at(t);
          const left = at(t-e), right = at(t+e);
          const plc=values(left), pc=values(center), prc=values(right);
          const orig = values(right,true), origC = values(center,true);
          for (let c=0;c<pc.length;c++) {
            const v1=(pc[c]-plc[c])/e, v2=(prc[c]-pc[c])/e;
            const oldSpeed=(orig[c]-origC[c])/e;
            maxDelta=Math.max(maxDelta,Math.abs(v1-v2));
            if (Math.abs(v1)>.020 && Math.abs(oldSpeed)<.003) transfer++;
          }
          boundaries++;
        }
        old=next;
      }
    }
  }
  assert.ok(boundaries>60, String(boundaries));
  assert.ok(transfer>80, String(transfer));
  assert.ok(maxDelta<.003, String(maxDelta));
  console.log('continuous joins:', boundaries, 'channels that no longer stop at the pose key:', transfer, 'worst speed mismatch:',maxDelta.toFixed(5));
});

test('travelling clips preserve gait at action joins and keep grounded contact pose fixed', () => {
  for(const ch of chars.CHARS) {
    const {a,timing,at}=cue(ch.id,'attack','combo1');
    const x={...a,travelAttack:true,stridePhase:.97,strideSpeed:4.5,airborne:false,dashing:false};
    const pose = (p,t) => anim.computePose({...p,actT:t});
    const difference = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z,a.rotX-b.rotX,a.rotZ-b.rotZ);
    assert.equal(at(0).gaitCarry,1);
    assert.equal(at(a.actDur).gaitCarry,1);
    assert.equal(at(timing.windup+timing.firstHit).gaitCarry,0);
    for (const t of [0,a.actDur-.02]) {
      assert.ok(difference(pose(x,t),pose(a,t))>.025, ch.id);
      assert.equal(difference(pose({...x,strideSpeed:0},t),pose(a,t)),0,ch.id);
      assert.equal(difference(pose({...x,airborne:true},t),pose(a,t)),0,ch.id);
    }
    assert.equal(difference(pose(x,timing.windup+timing.firstHit),pose(a,timing.windup+timing.firstHit)),0,ch.id);
  }
  const duo=cue('duo','attack','combo3').a;
  for(let i=0;i<=48;i++) for(let j=0;j<12;j++) {
    const p=anim.computePose({...duo,actT:duo.actDur*i/48,travelAttack:true,stridePhase:j*Math.PI/6,strideSpeed:6,airborne:false});
    assert.ok(p.subX<=-.47,'gait carry cannot push the partner into the lead');
  }
});


test('every actor and lead has a separately authored five-key offensive set, defensive poses and locomotion', () => {
  let sets=0, authoredBeats=0;
  const slots=['first','second','third','finish','charge','s1','s2','s3','ult'];
  for(const ch of chars.CHARS) {
    const m=motion.CHARACTER_MOVES[ch.id];
    assert.deepEqual(Object.keys(m.reaction).sort(),['brace','dodge','dodgeLand','guard','hit','hitSettle','stun']);
    assert.deepEqual(Object.keys(m.locomotion).sort(),['air','dash','idle','ko','respawn','run']);
    for (const map of [m.reaction,m.locomotion]) {
      const keys=Object.values(map).map(JSON.stringify);
      assert.equal(new Set(keys).size,keys.length);
    }
    const regular=slots.map(slot=>({clip:m.clips[slot],phrase:m.phrases[slot]}));
    regular.push(...Object.values(m.alternate));
    const dog=m.dogLead&&[...slots.map(slot=>m.dogLead.base[slot]),...['s1','s2','s3'].map(slot=>m.dogLead.alternate[slot])];
    if(ch.id==='duo') {
      assert.equal(dog.length,12);
      for(let i=0;i<12;i++) {
        assert.notDeepEqual(dog[i].clip,regular[i].clip,'separate dog lead execution');
        assert.notDeepEqual(dog[i].phrase.tell.key,regular[i].phrase.tell.key,'separate dog lead tell');
      }
    }
    for(const moves of dog?[regular,dog]:[regular]) {
      assert.equal(moves.length,12);
      for(const {clip,phrase} of moves) {
        sets++;
        const keys=[phrase.tell.key,clip.prepare,clip.contact,clip.follow,phrase.land.key].map(JSON.stringify);
        assert.equal(new Set(keys).size,5,'each phase is a genuinely different pose');
        assert.ok(phrase.tell.at>0&&phrase.tell.at<1&&phrase.land.at>0&&phrase.land.at<1);
        if(clip.beatContacts) {
          const beats=clip.beatContacts.map(JSON.stringify);
          assert.equal(new Set(beats).size,beats.length);
          assert.ok(beats.length>=5);
          authoredBeats+=beats.length;
        }
      }
    }
    const input={charId:ch.id,action:'idle',time:1,alive:true,actT:0,actDur:0,strideSpeed:2};
    const effects=['blink','heal','cleanse'].map(id=>motion.sampleMotionLayers({...input,utility:{id,progress:.3}}).at(-1));
    assert.equal(new Set(effects.map(e=>JSON.stringify(e.key))).size,3);
    assert.ok(effects.every(e=>e.weight>.8));
    assert.equal(motion.sampleMotionLayers({...input,action:'skill1',utility:{id:'heal',progress:.3}}).length,0,
      'utility animation cannot overwrite a committed action');
  }
  assert.equal(sets,48);
  assert.ok(authoredBeats>=25,String(authoredBeats));
  console.log('individually authored offensive clips:',sets,'explicit contact poses:',authoredBeats);
});
