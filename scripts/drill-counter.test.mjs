import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CounterDrill, counterDrillBotFrame } from '../dist-server/src/shared/drill-counter.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { groundHeight } from '../dist-server/src/shared/stages.js';

function fixture(hero = 'girl', third = false, observeSource = true) {
  const local = 'local';
  const bot = 'bot1';
  const m = createMatch([
    { id: local, name: 'Player', charId: hero },
    { id: bot, name: 'Feeder', charId: 'office', bot: true },
    ...(third ? [{ id: 'wrong', name: 'Wrong target', charId: 'duo' }] : []),
  ], 101, 'harbor', { durationSec: 120, healthMultiplier: 2, lives: 3 }, false);
  if (observeSource) m.observePerfectSource = true;
  m.upgradeChipDelay = 1e5;
  m.boosts.forEach(x => { x.active = false; x.cd = 1e5; });
  const [p, b, wrong] = m.players;
  const drill = new CounterDrill(local);
  let localSeq = 0;
  let botSeq = 0;
  let wrongSeq = 0;
  function place(fighter, x, z = 0) {
    fighter.pos = { x, z, y: groundHeight(m.stage,x,z) };
    fighter.velX = fighter.velZ = fighter.vy = 0;
  }
  place(p, -.82); place(b, .82);
  p.face = Math.PI/2; b.face = -Math.PI/2;
  if (wrong) { place(wrong, 7); wrong.face = -Math.PI/2; }
  const all = [];
  let current;
  const send = (patch) => {
    const input = makeInput(++localSeq, patch);
    drill.observeInput(input);
    setPlayerInput(m, local, input);
    return input;
  };
  const sendWrong = patch => setPlayerInput(m, wrong.id, makeInput(++wrongSeq, patch));
  const step = (feed = true) => {
    const input = feed ? counterDrillBotFrame(m, bot, ++botSeq) : makeInput(++botSeq);
    assert.equal(input.s1 || input.s2 || input.s3 || input.ult || input.dash || input.guard || input.dodge || input.charge || input.utility, false);
    setPlayerInput(m, bot, input);
    current = stepMatch(m);
    all.push(...current.events);
    drill.update(current);
    return current;
  };
  const to = (tick, feed = true) => {
    for (let i = 0; m.worldTick < tick && i < 300; ++i) step(feed);
    assert.equal(m.worldTick, tick);
    return current;
  };
  const until = (predicate, cap = 44, feed = true) => {
    for (let i = 0; i < cap; i++) {
      const snap = step(feed);
      if (predicate(snap)) return snap;
    }
    assert.fail('No matching event: ' + JSON.stringify(all.slice(-15)) + ' ' + JSON.stringify([p.action,b.action,m.worldTick,drill.stage,drill.hint]));
  };
  return { m,p,b,wrong,drill,send,sendWrong,step,to,until,all,place };
}
const perfect = s => s.events.some(e => e.t === 'perfect' && e.src === 'local');
const counter = s => s.events.some(e => e.t === 'counter' && e.src === 'local');

function reply(f, target = f.b, feed = true) {
  for (let n = 0; n < 38; ++n) {
    if (f.p.action === 'dodge') { f.step(feed); continue; }
    const mx = target.pos.x - f.p.pos.x, mz = target.pos.z - f.p.pos.z;
    const distance = Math.hypot(mx,mz) || 1;
    if (distance > 2.03) {
      f.send({ mx: mx/distance, mz: mz/distance });
      f.step(feed);
      continue;
    }
    f.send({ attack: true, actionMx: mx/distance, actionMz: mz/distance });
    return f.until(counter,17,feed);
  }
  assert.fail('The player was unable to make a reply within the actual counter window');
}

function dodgeFeed(f, worldTick = 62) {
  f.to(worldTick);
  f.send({ dodge: true, actionMx: 0, actionMz: 1 });
  return f.until(perfect,8);
}

test('actual single-input perfect against the right attack, then post-dodge hit completes for all three characters', () => {
  for (const hero of ['duo','girl','office']) {
    const f = fixture(hero);
    f.to(41);
    assert.equal(f.drill.stage,0);
    assert.match(f.drill.hint, /准备出拳/);
    f.to(55);
    assert.match(f.drill.hint,/现在闪避/);
    f.to(62);
    assert.equal(f.b.act?.skillId,'combo1');
    const s = dodgeFeed(f);
    const tagged = s.events.find(e => e.t === 'perfect' && e.src === f.p.id);
    assert.equal(tagged.attacker,'bot1');
    assert.equal(tagged.castId,s.players.find(p=>p.id==='bot1').actionCastId);
    assert.equal(f.drill.stage,1,hero);
    assert.match(f.drill.hint,/完美闪避/);
    assert.ok(s.players[0].counter > 0);
    const done = reply(f);
    const confirmed = done.events.find(e => e.t === 'counter' && e.src === f.p.id);
    assert.equal(confirmed.dst,'bot1');
    assert.ok(done.events.some(e => e.t === 'hit' && e.dst === 'bot1' && e.castId === confirmed.castId));
    assert.equal(f.drill.stage,2,hero);
    assert.match(f.drill.hint,/通过/);
    f.to(140);
    assert.equal(f.drill.stage,2,'completed lesson remains complete until replay');
  }
});

test('guard, too-late dodge and a plain hit on the feeder all fail; the next clean attempt remains available', () => {
  const f = fixture();
  f.to(60);
  f.send({guard:true});
  const defended = f.until(s => s.events.some(e=>e.t==='block' && e.src==='bot1'),10);
  assert.ok(!perfect(defended));
  assert.match(f.drill.hint,/格挡不算/);
  f.send({ attack:true,actionMx:1,actionMz:0 });
  f.until(s=>s.events.some(e=>e.t==='hit'&&e.src==='local'),20);
  assert.equal(f.drill.stage,0);
  f.to(168);
  assert.ok(f.all.some(e=>e.t==='hit'&&e.src==='bot1'&&e.dst==='local'));
  f.send({ dodge:true,actionMx:0,actionMz:1 });
  f.to(193);
  assert.ok(!f.all.some(e=>e.t==='perfect'&&e.src==='local'));
  assert.equal(f.drill.stage,0);
  // The same session can teach again after a failure, without replacing the grader.
  dodgeFeed(f,272);
  assert.equal(f.drill.stage,1);
  reply(f);
  assert.equal(f.drill.stage,2);
});

test('real perfect without a reply times out; an eventually late hit is only a normal and does not pass', () => {
  const f = fixture('office');
  dodgeFeed(f);
  assert.equal(f.drill.stage,1);
  f.to(109);
  assert.equal(f.drill.stage,0);
  assert.match(f.drill.hint,/反击窗口已经结束/);
  f.send({ attack:true,actionMx:1,actionMz:0 });
  f.until(s=>s.events.some(e=>e.t==='hit'&&e.src==='local'),20);
  assert.ok(!f.all.some(e=>e.t==='counter'&&e.src==='local'));
  assert.equal(f.drill.stage,0);
});

test('a real perfect produced by repeated dodge presses and its real combat reply cannot pass; clean later input can', () => {
  const f = fixture('duo');
  f.to(62);
  f.send({dodge:true,actionMx:0,actionMz:1});
  f.send({dodge:true,actionMx:0,actionMz:1});
  f.until(perfect,5);
  assert.equal(f.drill.stage,0);
  assert.match(f.drill.hint,/别连按/);
  const used=reply(f);
  assert.ok(used.events.some(e=>e.t==='counter'&&e.dst==='bot1'));
  assert.equal(f.drill.stage,0);
  f.to(92);
  dodgeFeed(f,167);
  assert.equal(f.drill.stage,1);
  reply(f);
  assert.equal(f.drill.stage,2);
});

test('an attack queued before the real perfect cannot masquerade as a deliberate reply after it', () => {
  const f=fixture('duo');
  f.to(61);
  f.send({dodge:true,actionMx:0,actionMz:1});
  f.step();
  assert.equal(f.p.action,'dodge');
  f.send({attack:true,actionMx:1,actionMz:0});
  assert.ok(f.p.input.ready('attack',f.m.worldTick));
  f.until(perfect,6);
  assert.equal(f.drill.stage,1);
  // Keep the feeder at the lateral dodge's landing point. This isolates early input
  // provenance from whether a strike happens to reach after the evade moves the player.
  f.place(f.b,f.p.pos.x+1.64,2.22);
  const s=f.until(counter,12);
  assert.ok(s.events.some(e=>e.t==='counter'&&e.src==='local'&&e.dst==='bot1'));
  assert.equal(f.drill.stage,0);
  assert.match(f.drill.hint,/之后出手/);
});

test('a genuine perfect against a different attacker never opens the lesson', () => {
  const f = fixture('girl',true);
  f.to(20,false);
  f.place(f.wrong,-2.46);
  f.wrong.face=Math.PI/2;
  f.sendWrong({attack:true,actionMx:1,actionMz:0});
  f.until(s=>s.players.find(p=>p.id==='wrong')?.actT===2,4,false);
  f.send({dodge:true,actionMx:0,actionMz:1});
  const s = f.until(perfect,6,false);
  assert.equal(s.events.find(e=>e.t==='perfect'&&e.src==='local').attacker,'wrong');
  assert.equal(f.drill.stage,0);
});

test('a real counter against someone other than the feeder cannot close the drill', () => {
  const f=fixture('girl',true);
  dodgeFeed(f);
  assert.equal(f.drill.stage,1);
  f.to(73,false);
  f.place(f.b,7);
  f.place(f.wrong,f.p.pos.x+1.65,f.p.pos.z);
  const s = reply(f,f.wrong,false);
  assert.ok(s.events.some(e=>e.t==='counter'&&e.src==='local'&&e.dst==='wrong'));
  assert.equal(f.drill.stage,0);
  assert.match(f.drill.hint,/反击出拳的对手/);
});

test('a normal fight never publishes the training-only provenance and cannot score in a drill', () => {
  const f=fixture('girl',false,false);
  const s=dodgeFeed(f);
  const e=s.events.find(e=>e.t==='perfect'&&e.src==='local');
  assert.deepEqual(Object.keys(e).sort(),['id','src','t']);
  assert.equal(f.drill.stage,0);
});
