import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const code = stripTypeScriptTypes(readFileSync(new URL('../src/game/sfx.ts', import.meta.url), 'utf8'))
  .replace('export class Sfx', 'class Sfx');
const moduleScript = new vm.Script(code + '\nSfx;');

function harness(initialState = 'running', webkit = false) {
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
  let constructed = 0;
  class AudioContext {
    currentTime = 20;
    state = initialState;
    sampleRate = 48000;
    destination = new Node();
    gains = [];
    sources = [];
    buffers = [];
    resumeCalls = 0;
    constructor() { ctx = this; constructed += 1; }
    createGain() { const node = Object.assign(new Node(), { gain: new Param() }); this.gains.push(node); return node; }
    createDynamicsCompressor() {
      return Object.assign(new Node(), { threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() });
    }
    createBiquadFilter() { return Object.assign(new Node(), { frequency: new Param(), Q: new Param() }); }
    createOscillator() { return this.source('tone', { frequency: new Param() }); }
    createBufferSource() { return this.source('noise'); }
    createBuffer(_channels, length) {
      const data = new Float32Array(length);
      const buffer = { data, getChannelData: () => data };
      this.buffers.push(buffer); return buffer;
    }
    source(kind, extra = {}) {
      const node = Object.assign(new Node(), {
        kind, ...extra,
        start(time, offset) { this.begin = time; this.offset = offset; },
        stop(time) { this.end = time; },
      });
      this.sources.push(node);
      return node;
    }
    resume() { this.resumeCalls++; return Promise.resolve().then(() => { this.state = 'running'; }); }
  }
  const window = webkit ? { webkitAudioContext: AudioContext } : { AudioContext };
  const Sfx = moduleScript.runInNewContext({ window });
  const sfx = new Sfx();
  return {
    sfx, get ctx() { return ctx; }, get constructed() { return constructed; },
    advance(seconds) {
      ctx.currentTime += seconds;
      for (const source of ctx.sources) if (source.end <= ctx.currentTime) source.onended?.();
    },
    cue(fn) {
      const start = ctx.sources.length;
      fn(sfx);
      return ctx.sources.slice(start);
    },
  };
}

function shape(cue, now) {
  const signed = (seconds) => Math.round(seconds * 1000);
  return cue.map(s => {
    const gain = s.kind === 'tone' ? s.to : s.to.to;
    return [s.kind, s.type ?? s.to.type, signed(s.begin - now), signed(s.end - s.begin),
      s.frequency?.events ?? s.to.frequency.value, gain.gain.events.find(e => e[0] === 'linear')[1]];
  });
}

test('gesture and Safari fallback: no audio context or event backlog before unlock, resumed once, mute/volume honored', async () => {
  const a = harness('suspended', true);
  a.sfx.skill('girl', 'girl_s2');
  a.sfx.impact('take');
  assert.equal(a.constructed, 0);
  a.sfx.unlock();
  a.sfx.unlock();
  a.sfx.skill('girl', 'girl_s2');
  assert.equal(a.ctx.sources.length, 0);
  await Promise.resolve();
  assert.equal(a.ctx.resumeCalls, 1);
  a.sfx.enabled = false;
  a.sfx.ready();
  assert.equal(a.ctx.sources.length, 0);
  a.sfx.enabled = true;
  a.sfx.volume = 9;
  assert.equal(a.sfx.volume, 1);
  a.sfx.volume = NaN;
  assert.equal(a.sfx.volume, 1);
  assert.equal(a.cue(s => s.ready()).length, 2);
  assert.equal(a.ctx.sources[1].begin, a.ctx.currentTime + 0.092);
  a.sfx.volume = -1;
  assert.equal(a.sfx.volume, 0);
  assert.ok(a.ctx.sources.every(s => s.end <= a.ctx.currentTime + 0.017));
  assert.equal(a.cue(s => s.impact('take')).length, 0);
});

test('all 9 abilities have unique wind-up, release, and air-only whiff rhythms; one cached noise buffer per device', () => {
  const a = harness();
  a.sfx.unlock();
  const shapes = { windup: new Set(), release: new Set(), whiff: new Set() };
  for (const hero of ['duo', 'office', 'girl']) {
    for (const slot of [1, 2, 3]) {
      const key = hero + '_s' + slot;
      const patterns = [];
      for (const phase of Object.keys(shapes)) {
        const cue = a.cue(s => s.skill(hero, key, phase));
        assert.ok(cue.length >= 2, key + ':' + phase);
        if (phase === 'whiff') {
          assert.ok(cue.every(s => s.kind === 'noise'));
          assert.notEqual(cue[0].offset, cue[1].offset);
        }
        const pattern = JSON.stringify(shape(cue, a.ctx.currentTime).map(([kind, wave, delay, length, params]) =>
          // Compare rhythm/timbre shape, not wall-clock values.
          [kind, wave, delay, length, Array.isArray(params) ? params.map(p => p.slice(0, 2)) : params]));
        shapes[phase].add(pattern); patterns.push(pattern);
        a.advance(0.5);
      }
      assert.equal(new Set(patterns).size, 3);
    }
  }
  for (const [phase, seen] of Object.entries(shapes)) assert.equal(seen.size, 9, phase);
  assert.equal(a.ctx.buffers.length, 1);
  assert.ok(a.ctx.sources.every(s => s.detached), 'ended nodes disconnect');
});

test('confirmed skill hit, blocked shot, guard break, counter, and damage taken have different shapes', () => {
  const a = harness();
  a.sfx.unlock();
  const signatures = [];
  for (const kind of ['deal', 'take', 'other', 'block', 'guardbreak', 'counter']) {
    const cue = a.cue(s => s.impact(kind, { charId: 'girl', skill: 'girl_s2', heavy: true, combo: 4 }));
    assert.ok(cue.length >= 2);
    signatures.push(JSON.stringify(shape(cue, a.ctx.currentTime).map(([kind, wave, delay, length, params, volume]) =>
      [kind, wave, delay, length, Array.isArray(params) ? params[0][1] : params, volume])));
    a.advance(0.5);
  }
  assert.equal(new Set(signatures).size, 6);
  assert.notEqual(signatures[0], signatures[2], 'background mix is lower');
  const x = a.cue(s => s.impact('deal', { charId: 'office', skill: 'office_s3' }));
  a.advance(0.5);
  const y = a.cue(s => s.impact('deal', { charId: 'girl', skill: 'girl_s2' }));
  assert.notEqual(x[2].frequency.events[0][1], y[2].frequency.events[0][1], 'actual contact has a skill accent');
});

test('optional :alt suffix resolves to different rhythms without losing family-specific material', () => {
  const a = harness();
  a.sfx.unlock();
  const timbre = (cue) => shape(cue, a.ctx.currentTime).map(s => s.slice(0, 4));
  for (const hero of ['duo', 'office', 'girl']) {
    for (const slot of [1, 2, 3]) {
      const id = hero + '_s' + slot;
      const base = timbre(a.cue(s => s.skill(hero, id, 'release')));
      a.advance(0.40);
      const alt = timbre(a.cue(s => s.skill(hero, id + ':alt', 'release')));
      assert.notDeepEqual(alt, base, id);
      a.advance(0.40);
      const invalid = timbre(a.cue(s => s.skill(hero, id + ':missing', 'release')));
      assert.notDeepEqual(alt, invalid, id);
      a.advance(0.40);
    }
  }
});

test('rapid multihit bursts coalesce and retain reserved incoming/guard voices without unbounded nodes', () => {
  const a = harness();
  a.sfx.unlock();
  for (let i = 0; i < 70; i++) a.sfx.impact('deal');
  assert.equal(a.ctx.sources.length, 3);
  a.advance(0.016);
  assert.equal(a.cue(s => s.impact('deal')).length, 0);
  a.advance(0.021);
  assert.equal(a.cue(s => s.impact('deal')).length, 3);
  for (let i = 0; i < 70; i++) a.sfx.skill('office', 'office_s1', 'release');
  assert.equal(a.ctx.sources.length, 10);
  assert.ok(a.cue(s => s.impact('take')).length > 0, 'ordinary cues cannot starve local damage');
  assert.ok(a.cue(s => s.impact('guardbreak')).length > 0);
  for (let i = 0; i < 40; i++) a.sfx.impact('block');
  assert.equal(a.ctx.sources.length, 15);
  a.advance(0.35);
  assert.equal(a.cue(s => s.impact('deal')).length, 3);
});

test('each ultimate uses a distinct finite stinger, true held hush, and distinct release; abort clears a reused mixer', () => {
  const freezes = new Set(), releases = new Set();
  const a = harness();
  a.sfx.unlock();
  const combatBus = a.ctx.gains[1];
  for (const hero of ['duo', 'office', 'girl']) {
    const world = a.cue(s => s.skill('girl', 'girl_s3', 'release'));
    const freeze = a.cue(s => s.ultimate(hero, 'freeze'));
    assert.ok(world.every(v => v.end <= a.ctx.currentTime + 0.017), 'pre-existing combat tails cut on freeze');
    assert.equal(combatBus.gain.events.at(-1)[1], 0);
    assert.ok(freeze.every(v => v.end - a.ctx.currentTime < 0.145), 'held phase has real silence, not a sustained tone');
    freezes.add(JSON.stringify(shape(freeze, a.ctx.currentTime).map(s => s.slice(0, 4))));
    assert.equal(a.cue(s => s.ultimate(hero, 'freeze')).length, 0, 'duplicate freeze has no duplicate sound');
    a.advance(0.23);
    for (const fn of [s => s.skill('girl', 'girl_s1'), s => s.impact('deal'), s => s.dodge()]) {
      assert.equal(a.cue(fn).length, 0, 'no ordinary sound during hold');
    }
    const release = a.cue(s => s.ultimate(hero, 'release'));
    assert.equal(release.length, 4);
    assert.equal(combatBus.gain.events.at(-1)[1], 1);
    releases.add(JSON.stringify(shape(release, a.ctx.currentTime).map(s => s.slice(0, 4))));
    a.advance(0.45);
  }
  assert.equal(freezes.size, 3); assert.equal(releases.size, 3);
  a.sfx.ultimate('girl', 'freeze', true, 'one');
  a.sfx.ultimate('girl', 'freeze', false, 'two');
  a.sfx.ultimate('girl', 'release', true, 'one');
  assert.equal(a.cue(s => s.impact('take')).length, 0, 'simultaneous same-character ult remains held');
  a.sfx.enabled = false;
  a.sfx.enabled = true;
  assert.equal(a.cue(s => s.impact('take')).length, 0, 'toggle does not undo the gameplay hold');
  assert.equal(a.cue(s => s.endUltimate()).length, 0, 'disposing a battle emits no sound');
  a.advance(0.02);
  assert.ok(a.cue(s => s.impact('take')).length > 0);
});
