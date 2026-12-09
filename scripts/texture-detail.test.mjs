import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

const file = new URL('../src/game/texture-detail.ts', import.meta.url);
const body = readFileSync(file, 'utf8').replace('import.meta.env.BASE_URL', '"/"');
const src = stripTypeScriptTypes(body, { mode: 'transform' });
const { TextureDetail } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

test('sharp textures are opt-in, shared material assets update, and a late response cannot undo auto mode', () => {
  const OriginalImage = globalThis.Image;
  const downloads = [];
  globalThis.Image = class {
    set src(url) { this.url = url; downloads.push(this); }
  };
  try {
    const base = { width: 1024 };
    const map = { image: base, needsUpdate: false };
    const model = { object: { traverse: (visit) => visit({ isMesh: true, material: { map } }) } };
    const assets = { models: new Map([['girl', model]]) };
    const mode = new TextureDetail();
    mode.update(assets, false);
    assert.equal(downloads.length, 0);
    mode.update(assets, true);
    mode.update(assets, true);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].url, '/assets/model-detail/girl.jpg?v=1');
    mode.update(assets, false);
    downloads[0].onload();
    assert.equal(map.image, base);
    mode.update(assets, true);
    assert.equal(downloads.length, 2);
    const high = downloads[1];
    high.width = 2048;
    high.onload();
    assert.equal(map.image, high);
    assert.equal(map.needsUpdate, true);
    mode.update(assets, false);
    assert.equal(map.image, base);
  } finally {
    if (OriginalImage) globalThis.Image = OriginalImage;
    else delete globalThis.Image;
  }
});
