import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { get } from 'node:http';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

const root = process.env.FLUFFY_RELEASE_ROOT ?? fileURLToPath(new URL('../', import.meta.url));
const originals = ['rigged_white_cat.glb', 'rigged_yellow_dog.glb', 'rigged_office_cat.glb', 'rigged_street_girl.glb'];
const ephemeralPort = async () => {
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
};

function request(url, accept) {
  return new Promise((resolve, reject) => {
    const req = get(url, { headers: accept === undefined ? {} : { 'accept-encoding': accept } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(4000, () => req.destroy(new Error('model request timed out')));
  });
}

test('production negotiates lossless original model transport and preserves legacy decoding', async (t) => {
  const port = await ephemeralPort();
  const base = 'http://127.0.0.1:' + port;
  const child = spawn(process.execPath, [join(root, 'dist-server', 'server', 'index.js')], {
    cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) }, stdio: 'ignore', windowsHide: true,
  });
  t.after(() => child.kill());
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { ready = (await request(base + '/health')).status === 200; } catch {}
    if (ready) break;
    await setTimeout(60);
  }
  assert.ok(ready, 'local production server started');
  const source = name => readFile(join(root, 'dist', 'assets', 'models', name));
  let brBytes = 0, gzipBytes = 0;
  for (const name of originals) {
    const url = base + '/assets/models/' + name + '?v=111';
    const raw = await source(name);
    const br = await request(url, 'gzip, deflate, br');
    const gz = await request(url, 'gzip');
    for (const response of [br, gz]) {
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-type'], 'model/gltf-binary');
      assert.equal(response.headers.vary, 'Accept-Encoding');
      assert.equal(Number(response.headers['content-length']), response.body.length);
    }
    assert.equal(br.headers['content-encoding'], 'br');
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.deepEqual(brotliDecompressSync(br.body), raw);
    assert.deepEqual(gunzipSync(gz.body), raw);
    brBytes += br.body.length;
    gzipBytes += gz.body.length;
  }
  // Deduplicated meshes leave less redundancy for either compressor. Guard the
  // actual combined transfer size and the byte-for-byte round trips above.
  assert.ok(brBytes < 800_000 && brBytes < gzipBytes, 'Brotli model transfer budget');
  assert.ok(gzipBytes < 900_000, 'gzip model transfer budget');

  const url = base + '/assets/models/' + originals[0];
  const raw = await source(originals[0]);
  for (const accept of ['br;q=0, gzip', 'br;q=0.4, gzip;q=0.8']) {
    const gz = await request(url, accept);
    assert.equal(gz.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(gz.body), raw);
  }
  for (const accept of [undefined, 'identity', 'br;q=0, gzip;q=0']) {
    const identity = await request(url, accept);
    assert.equal(identity.headers['content-encoding'], undefined);
    assert.deepEqual(identity.body, raw);
  }
  const unchanged = 'mobile_white_cat.glb';
  const fallback = await request(base + '/assets/models/' + unchanged, 'gzip, br');
  assert.equal(fallback.headers['content-encoding'], 'gzip');
  assert.deepEqual(gunzipSync(fallback.body), await source(unchanged));
});
