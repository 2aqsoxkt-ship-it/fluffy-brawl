import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const script = new vm.Script(['combat-foley', 'combat-voice', 'sfx'].map(file =>
  stripTypeScriptTypes(readFileSync(new URL('../src/game/' + file + '.ts', import.meta.url), 'utf8'))
    .replace(/^import .*$/gm, '').replace(/^export /gm, '')).join('\n') + '\nSfx;');

function harness(initial = 'running', webkit = false, withSpeech = false, requiredGesture = false) {
  class Param {
    value = 1;
    events = [];
    setValueAtTime(...args) { this.events.push(['value', ...args]); }
    linearRampToValueAtTime(...args) { this.events.push(['linear', ...args]); }
    exponentialRampToValueAtTime(...args) { this.events.push(['exp', ...args]); }
    setTargetAtTime(...args) { this.events.push(['target', ...args]); }
    cancelScheduledValues(...args) { this.events.push(['cancel', ...args]); }
  }
  class Node {
    to = null;
    detached = false;
    connect(to) { this.to = to; return to; }
    disconnect() { this.detached = true; }
  }
  let ctx;
  let contexts = 0;
  const requestedClips = [];
  const listeners = new Map();
  let activated = false;
  class AudioContext {
    currentTime = 1;
    state = initial;
    destination = new Node();
    gains = [];
    sources = [];
    buffers = [];
    resumeCalls = 0;
    constructor() { ctx = this; contexts++; }
    createGain() { const n = Object.assign(new Node(), { gain: new Param() }); this.gains.push(n); return n; }
    createDynamicsCompressor() {
      return Object.assign(new Node(), { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() });
    }
    createBuffer(_channels, len, rate) {
      const data = new Float32Array(len);
      const n = { data, rate, getChannelData: () => data };
      this.buffers.push(n);
      return n;
    }
    decodeAudioData(bytes, ok) {
      const voiceKey = new TextDecoder().decode(bytes);
      const out = { voiceKey, duration: .40 };
      queueMicrotask(() => ok(out));
      return Promise.resolve(out);
    }
    createOscillator() { throw new Error('pitched oscillator in dry foley'); }
    createBufferSource() {
      const n = Object.assign(new Node(), {
        playbackRate: new Param(),
        start(t) { this.begin = t; },
        stop(t) { this.end = t; },
      });
      this.sources.push(n);
      return n;
    }
    resume() {
      this.resumeCalls++;
      if (requiredGesture && !activated) return new Promise(() => {});
      return Promise.resolve().then(() => { this.state = 'running'; });
    }
  }
  const window = webkit ? { webkitAudioContext: AudioContext } : { AudioContext };
  if (requiredGesture) {
    if (!webkit) window.navigator = { userActivation: { get isActive() { return activated; } } };
    window.addEventListener = (t, f) => listeners.set(t, f);
    window.removeEventListener = (t, f) => { if (listeners.get(t) === f) listeners.delete(t); };
  }
  if (withSpeech) window.fetch = async (url, options) => {
    assert.match(url, /^assets\/combat-voice\/[a-z]+-(skill|ult)\.mp3\?v=1$/);
    assert.equal(options.credentials, 'same-origin');
    const voiceKey = url.slice(url.lastIndexOf('/') + 1, -8);
    requestedClips.push(voiceKey);
    return { ok:true, async arrayBuffer() { return new TextEncoder().encode(voiceKey).buffer; } };
  };
  const Sfx = script.runInNewContext({ window });
  const sfx = new Sfx();
  return {
    sfx, requestedClips, get ctx() { return ctx; }, get contexts() { return contexts; },
    get activationListeners() { return listeners.size; },
    gesture(type, isTrusted) {
      if (isTrusted) activated = true;
      listeners.get(type)?.({isTrusted});
    },
    advance(s) {
      ctx.currentTime += s;
      for (const n of ctx.sources) if (n.end <= ctx.currentTime) n.onended?.();
    },
    cue(fn) {
      const i = ctx.sources.length;
      fn(sfx);
      return ctx.sources.slice(i);
    },
  };
}
const heroes = ['duo', 'office', 'girl'];
const at = (sec) => Math.round(sec * 1000);
// Distinct fingerprints from the real waveform; independent of loading order or rate jitter.
const fingerprint = n => [8, 21, 61, 120, 511, 1024].map(i => Math.round(n.buffer.data[i] * 100000)).join(',');
function shape(cue, now, loud = false) {
  return JSON.stringify(cue.map(s => [fingerprint(s), at(s.begin - now), at(s.end - s.begin),
    ...(loud ? [s.to.gain.events.find(e => e[0] === 'linear')[1]] : [])]));
}

test('preserves explicit WebAudio unlock, Safari fallback, mute and volume, without queued old cues', async () => {
  const a = harness('suspended', true);
  a.sfx.skill('girl', 'girl_s2');
  assert.equal(a.contexts, 0);
  a.sfx.unlock(); a.sfx.unlock();
  assert.equal(a.cue(s => s.skill('girl', 'girl_s2')).length, 0);
  await Promise.resolve();
  assert.equal(a.ctx.resumeCalls, 1);
  a.sfx.enabled = false;
  assert.equal(a.cue(s => s.ready()).length, 0);
  a.sfx.enabled = true;
  a.sfx.volume = 10;
  assert.equal(a.sfx.volume, 1);
  a.sfx.volume = NaN;
  assert.equal(a.sfx.volume, 1);
  assert.equal(a.cue(s => s.ready()).length, 2);
  a.sfx.volume = -1;
  assert.equal(a.sfx.volume, 0);
  assert.ok(a.ctx.sources.every(n => n.end <= a.ctx.currentTime + .017));
});

test('short deterministic material samples are lazy, peak limited, decaying and reused', () => {
  const a = harness(); a.sfx.unlock();
  assert.equal(a.ctx.buffers.length, 0);
  const first = a.cue(s => s.skill('duo', 'duo_s1', 'release'))[0];
  a.advance(.3);
  const repeat = a.cue(s => s.skill('duo', 'duo_s1', 'release'))[0];
  assert.equal(first.buffer, repeat.buffer);
  assert.notEqual(first.playbackRate.value, repeat.playbackRate.value);
  assert.ok(first.detached && first.to.detached);
  for (const hero of heroes) for (const i of [1, 2, 3]) {
    a.advance(.4);
    a.sfx.skill(hero, hero + '_s' + i, 'release');
    a.advance(.4);
    a.sfx.impact('deal', { charId: hero, skill: hero + '_s' + i });
  }
  assert.ok(a.ctx.buffers.length >= 8 && a.ctx.buffers.length <= 13);
  for (const b of a.ctx.buffers) {
    let max = 0, endEnergy = 0, early = 0;
    assert.equal(b.data.length / b.rate, .29);
    for (let i = 0; i < b.data.length; i++) {
      const u = b.data[i] ** 2;
      max = Math.max(max, Math.abs(b.data[i]));
      if (i < .10 * b.rate) early += u;
      if (i > .23 * b.rate) endEnergy += u;
    }
    assert.ok(max > .89 && max < .94);
    assert.ok(early > 1 && endEnergy / early < .04);
    assert.equal(Math.abs(b.data[b.data.length - 1]), 0);
  }
});

test('9 skills preserve unique base release signatures, and alternate loadouts change the actual rhythm', () => {
  const a = harness(); a.sfx.unlock();
  const cues = new Set();
  for (const hero of heroes) for (const i of [1, 2, 3]) {
    const id = hero + '_s' + i;
    const windup = shape(a.cue(s => s.skill(hero, id, 'windup')), a.ctx.currentTime);
    a.advance(.4);
    const base = shape(a.cue(s => s.skill(hero, id, 'release')), a.ctx.currentTime);
    assert.notEqual(base, windup);
    cues.add(base);
    a.advance(.4);
    assert.notEqual(shape(a.cue(s => s.skill(hero, id + ':alt', 'release')), a.ctx.currentTime), base, id);
    a.advance(.4);
    const air = a.cue(s => s.skill(hero, id, 'whiff'));
    assert.equal(air.length, 1, 'whiff never adds a contact texture');
    assert.ok(air[0].to.gain.events.find(e => e[0] === 'linear')[1] < .14);
    a.advance(.4);
  }
  assert.equal(cues.size, 9);
});

test('four basic combo beats and charge use distinct material rhythms per hero, with separate contact accents', () => {
  const a = harness(); a.sfx.unlock();
  const opening = [];
  for (const hero of heroes) {
    const swings = new Set(), contacts = new Set();
    for (const id of ['combo1', 'combo2', 'combo3', 'combo4', 'charge']) {
      const release = shape(a.cue(s => s.skill(hero, id, 'release')), a.ctx.currentTime);
      swings.add(release);
      if (id === 'combo1') opening.push(shape(a.ctx.sources.slice(-1), a.ctx.currentTime, true));
      a.advance(.4);
      const cue = a.cue(s => s.impact('deal', { charId: hero, skill: id, heavy: id === 'combo4' || id === 'charge' }));
      contacts.add(shape(cue.slice(-1), a.ctx.currentTime, true));
      a.advance(.4);
    }
    assert.equal(swings.size, 5, hero + ' air');
    assert.equal(contacts.size, 5, hero + ' contact');
  }
  assert.equal(new Set(opening).size, 3);
});

test('contrasts felt local damage, sharp local contact, quiet background, blocks, break and counter', () => {
  const a = harness(); a.sfx.unlock();
  const sounds = [], levels = [];
  for (const kind of ['deal', 'take', 'other', 'block', 'guardbreak', 'counter']) {
    const cue = a.cue(s => s.impact(kind, { charId: 'girl', skill: 'girl_s2' }));
    levels.push(cue[0].to.gain.events.find(e => e[0] === 'linear')[1]);
    sounds.push(shape(cue, a.ctx.currentTime, true));
    a.advance(.4);
  }
  assert.equal(new Set(sounds).size, 6);
  assert.ok(levels[2] < levels[0] / 2);
  const x = a.cue(s => s.impact('deal', { charId: 'office', skill: 'office_s3' }));
  a.advance(.4);
  const y = a.cue(s => s.impact('deal', { charId: 'girl', skill: 'girl_s2' }));
  assert.notEqual(fingerprint(x[2]), fingerprint(y[2]), 'actual contact still carries skill material');
});

test('merges rapid multihits and reserves incoming/guard voices without a growing node graph', () => {
  const a = harness(); a.sfx.unlock();
  for (let i = 0; i < 100; i++) a.sfx.impact('deal');
  assert.equal(a.ctx.sources.length, 3);
  a.advance(.015); assert.equal(a.cue(s => s.impact('deal')).length, 0);
  a.advance(.03); assert.equal(a.cue(s => s.impact('deal')).length, 3);
  for (let i = 0; i < 100; i++) a.sfx.skill('office', 'office_s1', 'release');
  assert.equal(a.ctx.sources.length, 10);
  assert.ok(a.cue(s => s.impact('take')).length > 0);
  assert.ok(a.cue(s => s.impact('guardbreak')).length > 0);
  assert.equal(a.ctx.sources.length, 15);
  a.advance(.4); assert.equal(a.cue(s => s.impact('deal')).length, 3);
});

test('three short cinematic cues around a half-second hold; simultaneous freezes, mute and battle disposal stay correct', () => {
  const a = harness(); a.sfx.unlock();
  const starts = new Set(), ends = new Set();
  for (const hero of heroes) {
    const world = a.cue(s => s.skill('girl', 'girl_s3', 'release'));
    const freeze = a.cue(s => s.ultimate(hero, 'freeze'));
    assert.ok(world.every(v => v.end <= a.ctx.currentTime + .017));
    assert.equal(a.ctx.gains[1].gain.events.at(-1)[1], 0);
    assert.ok(freeze.every(v => v.end - a.ctx.currentTime < .135), 'stinger decays before the held beat');
    starts.add(shape(freeze, a.ctx.currentTime));
    assert.equal(a.cue(s => s.ultimate(hero, 'freeze')).length, 0);
    a.advance(.45);
    assert.equal(a.cue(s => { s.impact('take'); s.dodge(); s.skill(hero, hero + '_s2'); }).length, 0);
    a.advance(.05);
    const release = a.cue(s => s.ultimate(hero, 'release'));
    assert.equal(release.length, 4);
    assert.equal(a.ctx.gains[1].gain.events.at(-1)[1], 1);
    ends.add(shape(release, a.ctx.currentTime));
    a.advance(.4);
  }
  assert.equal(starts.size, 3);
  assert.equal(ends.size, 3);
  a.sfx.ultimate('girl', 'freeze', true, 'one');
  a.sfx.ultimate('girl', 'freeze', false, 'two');
  a.sfx.ultimate('girl', 'release', true, 'one');
  a.sfx.enabled = false; a.sfx.enabled = true;
  assert.equal(a.cue(s => s.impact('take')).length, 0);
  assert.equal(a.cue(s => s.endUltimate()).length, 0, 'reset never plays a release');
  a.advance(.025);
  assert.ok(a.cue(s => s.impact('take')).length > 0);
});


test('support, utility and specific mechanic confirmations use restrained distinct one-shot timbres', () => {
  const a = harness(); a.sfx.unlock();
  const sounds = new Set();
  const add = use => {
    const nodes = a.cue(use);
    assert.ok(nodes.length >= 2 && nodes.length <= 3);
    sounds.add(shape(nodes, a.ctx.currentTime));
    a.advance(.4);
  };
  add(s => s.skill('duo','support_relay_shield','release'));
  add(s => s.skill('office','support_desk_cleanse','release'));
  add(s => s.skill('girl','support_light_step','release'));
  for (const id of ['blink','cleanse','heal']) add(s => s.utility(id));
  for (const id of ['landing-perch','coffee-vacuum','lob-aftershock','switchback']) add(s => s.mechanic(id,'trigger'));
  add(s => s.impactSurface('coffee'));
  add(s => s.impactSurface('lob'));
  assert.equal(sounds.size,12);
  assert.equal(a.cue(s => s.mechanic('break-hook','trigger')).length, 0, 'the guard-break already sounds');
  assert.ok(a.cue(s => s.mechanic('air-brake','trigger')).length>0);
  assert.equal(a.cue(s => s.mechanic('landing-perch','trigger')).length,0,'do not stack two mechanic cues on one tick');
});

test('battle speech is gesture-loaded, local, rate-limited, optional and canceled by mute', async () => {
  const a = harness('running', false, true);
  const words = nodes => nodes.filter(n => n.buffer.voiceKey);
  a.sfx.voiceEnabled = false;
  a.sfx.unlock();
  assert.equal(a.requestedClips.length,0,'disabled speech does not request assets');
  a.sfx.voiceEnabled = true;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.requestedClips.length,6);
  assert.equal(new Set(a.requestedClips).size,6);
  a.sfx.unlock();
  const outs = [];
  for (let i=0;i<4;i++) { outs.push(...words(a.cue(s => s.skill('girl','girl_s3','release',i !== 0)))); a.advance(.4); }
  assert.deepEqual(outs.map(v=>v.buffer.voiceKey),['girl-skill']);
  assert.equal(words(a.cue(s=>s.ultimate('girl','freeze',true,'high'))).length,0,'short cooldown protects the mix');
  a.sfx.endUltimate(); a.advance(14.2);
  const official = words(a.cue(s=>s.ultimate('office','freeze',true,'launch')));
  assert.equal(official.length,1);
  assert.equal(official[0].buffer.voiceKey,'office-ult');
  assert.ok(official[0].begin > a.ctx.currentTime);
  a.sfx.voiceEnabled=false;
  assert.ok(official[0].end <= a.ctx.currentTime+.017,'stop even before a delayed voice starts');
  a.sfx.voiceEnabled=true;
  a.sfx.endUltimate(); a.advance(14.25);
  assert.equal(words(a.cue(s => s.ultimate('office','freeze',false,'remote'))).length,0);
  a.sfx.endUltimate(); a.sfx.enabled=false; a.advance(.4);
  assert.equal(a.cue(s => s.ultimate('office','freeze',true,'mute')).length,0,'master mute overrides speech');
  assert.equal(a.requestedClips.length,6,'toggling an already loaded voice does not fetch again');
});


test('trusted touchend resumes an initially suspended context even if Safari already left a resume pending', async () => {
  for (const webkit of [false,true]) {
    const a = harness('suspended', webkit, false, true);
    a.sfx.unlock();
    assert.equal(a.ctx.state,'suspended');
    assert.equal(a.ctx.resumeCalls,webkit?1:0);
    assert.ok(a.activationListeners>0);
    a.gesture('touchend',false);
    assert.equal(a.ctx.resumeCalls,webkit?1:0,'untrusted event cannot start audio');
    a.gesture('touchend',true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(a.ctx.state,'running');
    assert.equal(a.ctx.resumeCalls,webkit?2:1);
    assert.equal(a.activationListeners,0,'listeners removed once native audio is running');
    assert.ok(a.cue(s=>s.skill('duo','duo_s1','release')).length>0);
  }
});
