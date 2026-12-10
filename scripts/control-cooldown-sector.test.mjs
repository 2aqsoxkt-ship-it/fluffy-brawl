import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';

const s=readFileSync(new URL('../src/game/input.ts',import.meta.url),'utf8');
const start=s.indexOf('export function cooldownMaskPath');
assert.notEqual(start,-1);
const end=s.indexOf('export class TouchInput',start);
assert.ok(end>start);
const wedge=runInNewContext(stripTypeScriptTypes(s.slice(start,end).replace('export ',''))+'\ncooldownMaskPath');

test('cooldown sector starts at twelve o clock and progresses clockwise with no arc at zero',()=>{
  assert.equal(wedge(0),'');
  assert.equal(wedge(NaN),'');
  assert.match(wedge(90),/^M50 50 L50 0 A50 50 0 0 1 100\.000 50\.000 Z$/);
  assert.match(wedge(180),/ A50 50 0 0 1 50\.000 100\.000 Z$/);
  assert.match(wedge(270),/ A50 50 0 1 1 0\.000 50\.000 Z$/);
  assert.match(wedge(358),/ A50 50 0 1 1 48\.255 0\.030 Z$/);
  assert.equal(wedge(360),'M50 0 A50 50 0 1 1 50 100 A50 50 0 1 1 50 0 Z');
});

test('the prebuilt mask does not take focus and reuses its path until the visible angle changes',()=>{
  assert.match(s,/class="cd".*aria-hidden="true" focusable="false"><path\/>/);
  assert.match(s,/if \(this\.cdDegrees\?\.get\(kind\) !== degrees\) \{[^}]+firstElementChild\?\.setAttribute\('d', cooldownMaskPath\(degrees\)\)/s);
  const css=readFileSync(new URL('../src/style/controls.css',import.meta.url),'utf8');
  assert.match(css,/\.cd \{[^}]+pointer-events: none;/s);
});
