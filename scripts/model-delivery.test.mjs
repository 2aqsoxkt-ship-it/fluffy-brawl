import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const ROOT = new URL('../', import.meta.url);
const ASSETS = ['rigged_white_cat', 'rigged_yellow_dog', 'rigged_office_cat', 'rigged_street_girl'];

function get(port, name, encoding = 'identity') {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: name, headers: { 'accept-encoding': encoding } }, res => {
      const chunks = [];
      res.on('data', part => chunks.push(part));
      res.on('error', reject);
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(5000, () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
  });
}

test('production sends bit-identical original GLBs in compressed and raw responses', async () => {
  const reserve = createServer();
  await new Promise((resolve, reject) => { reserve.on('error', reject); reserve.listen(0, '127.0.0.1', resolve); });
  const { port } = reserve.address();
  await new Promise(resolve => reserve.close(resolve));
  const server = spawn(process.execPath, ['dist-server/server/index.js'], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore',
  });
  try {
    let up = false;
    for (let i = 0; i < 100; i += 1) {
      try { if ((await get(port, '/health')).code === 200) { up = true; break; } } catch { /* launching */ }
      await delay(30);
    }
    assert.ok(up, 'run npm run build before the production test');
    let zipped = 0, raw = 0;
    await Promise.all(ASSETS.map(async name => {
      const path = '/assets/models/' + name + '.glb';
      const expected = await readFile(new URL('../public' + path, import.meta.url));
      const a = await get(port, path + '?v=111', 'gzip');
      assert.equal(a.code, 200);
      assert.equal(a.headers['content-type'], 'model/gltf-binary');
      assert.equal(a.headers['content-encoding'], 'gzip');
      assert.match(a.headers.vary, /accept-encoding/i);
      assert.deepEqual(gunzipSync(a.body), expected);
      const b = await get(port, path, 'gzip;q=0, br;q=0, *;q=1');
      assert.equal(b.code, 200);
      assert.equal(b.headers['content-encoding'], undefined);
      assert.match(b.headers.vary, /accept-encoding/i);
      assert.deepEqual(b.body, expected);
      const c = await get(port, path, 'gzip;q=0, *;q=1');
      assert.equal(c.code, 200);
      assert.equal(c.headers['content-encoding'], 'br');
      assert.match(c.headers.vary, /accept-encoding/i);
      assert.deepEqual(brotliDecompressSync(c.body), expected);
      zipped += a.body.length;
      raw += expected.length;
    }));
    assert.ok(zipped / raw < .5);
    const missing = await get(port, '/assets/models/missing-preview.glb');
    assert.equal(missing.code, 404);
    assert.equal(missing.headers['cache-control'], 'no-store');
    assert.equal((await get(port, '/?room=1234')).code, 200);
    console.log('GLB transfer bytes: ' + zipped + ' gzip, ' + raw + ' raw');
  } finally {
    server.kill();
  }
});
