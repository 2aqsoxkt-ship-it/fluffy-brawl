import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

// The normal test command runs after build:server. Keep the same shared tick rate as the server.
const constants = pathToFileURL(path.resolve('dist-server/src/shared/constants.js'));
const source = readFileSync(new URL('../src/game/remote-playback.ts', import.meta.url),'utf8')
  .replace('../shared/constants.js', String(constants));
const { REMOTE_RESERVE_SEC, RemotePlaybackClock, remotePoseCut, remoteSnapshotSpan } =
  await import('data:text/javascript,'+encodeURIComponent(stripTypeScriptTypes(source)));

const pulses = {
  steady: [0],
  jitter: [0,.013,.004,.029,.001,.019],
  burst: [0,.004,.078,.049,.017,0,.003,.014,.002],
  loss: [0,.017,.006,null,.021,.001,.015,null,.009],
};

function trace(pulse) {
  const arrivals = [];
  let last = 0;
  for (let tick = 1; tick <= 480; tick++) {
    const delta = pulse[tick % pulse.length];
    if (delta === null) continue;
    last = Math.max(last + .0003, .09 + tick/30 + delta);
    arrivals.push({ recv: last, snap: { tick, x: tick / 30 } }); // exactly one metre per second
  }
  return arrivals;
}

function replay(arrivals) {
  const clock = new RemotePlaybackClock();
  const buffer = [], legacy = [], candidate = [];
  let next = 0;
  for (let f = 1; f <= 900; f++) {
    const now = f/60;
    while (next < arrivals.length && arrivals[next].recv <= now) {
      const entry = arrivals[next++];
      assert.ok(clock.receive(entry.snap.tick, entry.recv));
      buffer.push(entry);
      if (buffer.length > 12) buffer.shift();
    }
    const simulated = clock.frame(now);
    if (now < 2 || simulated === undefined) continue;
    const t = now - REMOTE_RESERVE_SEC;
    let lo = buffer.length-1;
    while (lo > 0 && buffer[lo].recv > t) lo--;
    const a = buffer[lo], b = buffer[Math.min(lo+1,buffer.length-1)];
    const k = Math.max(0,Math.min(1,(t-a.recv)/Math.max(.0001,b.recv-a.recv)));
    legacy.push({ now, x: a.snap.x + (b.snap.x-a.snap.x)*k });
    const s = remoteSnapshotSpan(buffer, simulated, clock.floorTick);
    assert.ok(s && s.a.snap.tick <= s.b.snap.tick && simulated <= buffer.at(-1).snap.tick);
    const x = s.a.snap.x+(s.b.snap.x-s.a.snap.x)*s.fraction;
    assert.ok(x >= (candidate.at(-1)?.x ?? 0));
    candidate.push({ now, x });
  }
  return { legacy, candidate };
}

function stats(frames) {
  const speed = frames.slice(1).map((f,i) => 60*(f.x-frames[i].x));
  const rms = Math.sqrt(speed.reduce((sum,x)=>sum+(x-1)**2,0)/speed.length);
  const delay = frames.map(({now,x}) => (now - .09 - x)*1000);
  return { rms, hold: speed.filter(v=>v<.05).length, fast: speed.filter(v=>v>1.6).length,
    peak: Math.max(...speed), meanDelay: delay.reduce((s,x)=>s+x,0)/delay.length, peakDelay: Math.max(...delay) };
}

test('same ordered positions: preserve steady speed and reserve, de-jitter motion and bound burst recovery', () => {
  const out = {};
  for (const [key,pulse] of Object.entries(pulses)) {
    const { legacy,candidate } = replay(trace(pulse));
    const a = stats(legacy), b = stats(candidate);
    assert.ok(b.peak <= 1.120001 && b.fast === 0);
    if (key === 'steady') {
      assert.ok(Math.abs(a.meanDelay-70)<1e-8 && Math.abs(b.meanDelay-70)<1e-8);
      assert.ok(b.rms<1e-10 && b.hold===0);
    } else {
      assert.ok(b.rms<a.rms*.5, JSON.stringify({ key,a,b }));
      assert.ok(b.meanDelay<=a.meanDelay+5,JSON.stringify({ key,a,b }));
    }
    if (key === 'burst') assert.ok(b.hold > 0 && b.hold < a.hold, 'genuinely missing states should still cause a hold');
    out[key] = { receive:a, tick:b };
  }
  console.log('remote constant-flow evidence:', JSON.stringify(out));
});

test('disconnection, newest packet loss and duplicate or reordered snapshots never extrapolate or rewind', () => {
  const clock = new RemotePlaybackClock();
  assert.equal(clock.frame(0),undefined);
  assert.equal(clock.receive(30,1),true);
  assert.ok(clock.frame(1)>=30);
  for (let tick=31;tick<=36;tick++) clock.receive(tick,tick/30);
  const last=clock.frame(1.2);
  assert.equal(clock.receive(36,1.201),false);
  assert.equal(clock.receive(35,1.202),false);
  assert.equal(clock.receive(36.5,1.203),false);
  assert.equal(clock.receive(0,1.204),false,'a lower tick does not implicitly reset a round');
  assert.equal(clock.receive(NaN,1.205),false);
  assert.equal(clock.frame(1.199),last,'older render callback does not rewind the display');
  assert.equal(clock.frame(1.5),36);
  assert.equal(clock.frame(2.5),36,'no invented motion while offline');
  assert.equal(clock.receive(100,3.5),true);
  assert.equal(clock.floorTick,100);
  assert.equal(clock.frame(3.5),100);
  assert.equal(clock.frame(3.54),100);
  assert.equal(clock.receive(101,3.54),true);
  clock.reanchorOnNextSnapshot();
  assert.equal(clock.receive(101,3.55),false);
  assert.equal(clock.receive(102,3.57),true);
  assert.equal(clock.floorTick,102,'same-match reconnect uses the first newer tick');
  assert.equal(clock.frame(3.57),102);
  const nextRound=new RemotePlaybackClock();
  assert.ok(nextRound.receive(0,3.6),'a new match has an independent zero-based clock');
  assert.equal(nextRound.frame(3.6),0);
});

test('remote discontinuities never use the hidden, dead, frozen or pre-teleport bracket', () => {
  const base = { id:'r', alive:true, falling:false, lives:3, spawnTick:1 };
  assert.ok(remotePoseCut(undefined,base,[]),'revealed after being omitted');
  assert.ok(remotePoseCut(base,{...base,spawnTick:12},[]),'same-stock respawn past missing KO');
  assert.ok(remotePoseCut(base,{...base,falling:true},[]));
  assert.ok(remotePoseCut(base,{...base,alive:false},[]));
  assert.ok(remotePoseCut(base,base,[{t:'utility',src:'r',utilityId:'blink'}]));
  assert.ok(remotePoseCut(base,base,[{t:'mechanic',src:'r',mechanic:'landing-perch',cue:'trigger'}]));
  assert.ok(!remotePoseCut(base,base,[{t:'hit',dst:'r'}]),'knockback keeps its real successive samples');
  assert.ok(!remotePoseCut(base,base,[{t:'utility',src:'other',utilityId:'blink'}]),'remote cut is player-specific');
  const b = [85,86,87,88].map(tick=>({snap:{tick}}));
  const span = remoteSnapshotSpan(b,85.7,87); // a blink, reappearance or cut-in exit at tick 87
  assert.equal(span.a.snap.tick,87);
  assert.equal(span.fraction,0);
  assert.equal(remoteSnapshotSpan(b,87.5,87).fraction,.5);
  assert.equal(remoteSnapshotSpan(b,110,87).a.snap.tick,88);
  assert.equal(remoteSnapshotSpan(b,85.7,89),null);
});
