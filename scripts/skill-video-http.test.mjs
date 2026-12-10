// Uses a fresh local instance of the production server. Run after npm run build.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import { test } from 'node:test';

test('production serves inline skill demos and short voice assets with the correct MIME types', async () => {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  listener.close();
  await once(listener, 'close');
  const listing = await readFile(new URL('../dist/assets/skill-demos/duo-1-base.mp4', import.meta.url));
  const proc = spawn(process.execPath, ['dist-server/server/index.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) }, windowsHide: true, stdio: 'ignore',
  });
  const base = 'http://127.0.0.1:' + port;
  const video = base + '/assets/skill-demos/duo-1-base.mp4?v=160';
  const inspect = async (range) => {
    const response = await fetch(video, { headers: { range, 'accept-encoding': 'gzip' } });
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-encoding'), null);
    return response;
  };
  try {
    let ready = false;
    for (let i = 0; i < 120; i++) {
      try { if ((await fetch(base + '/health')).ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 45));
    }
    assert.ok(ready, 'local production server failed to start');
    const voiceClips = ['duo', 'office', 'girl'].flatMap(char => ['skill', 'ult'].map(kind => char + '-' + kind));
    let voiceBytes = 0;
    for (const clip of voiceClips) {
      const relative = '/assets/combat-voice/' + clip + '.mp3';
      const voice = await fetch(base + relative + '?v=1');
      assert.equal(voice.status, 200, clip);
      assert.equal(voice.headers.get('content-type'), 'audio/mpeg', clip);
      const actual = Buffer.from(await voice.arrayBuffer());
      const asset = await readFile(new URL('../public' + relative, import.meta.url));
      assert.deepEqual(actual, asset, clip);
      assert.ok(actual.length > 1000 && actual.length < 16_000, clip);
      voiceBytes += actual.length;
    }
    assert.ok(voiceBytes < 60_000);
    for (const demo of ['duo-1', 'office-2', 'girl-1']) {
      const media = await fetch(base + '/assets/skill-demos/' + demo + '-support.mp4', { headers: { range: 'bytes=0-7' } });
      assert.equal(media.status, 206, demo);
      assert.equal(media.headers.get('content-type'), 'video/mp4', demo);
      assert.equal(Buffer.from(await media.arrayBuffer()).subarray(4,8).toString(),'ftyp',demo);
    }
    const prefix = await inspect('bytes=0-1');
    assert.equal(prefix.status, 206);
    assert.equal(prefix.headers.get('content-range'), 'bytes 0-1/' + listing.length);
    assert.equal(prefix.headers.get('content-length'), '2');
    assert.deepEqual(Buffer.from(await prefix.arrayBuffer()), listing.subarray(0, 2));
    const suffix = await inspect('bytes=-8');
    assert.equal(suffix.status, 206);
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), listing.subarray(-8));
    const open = await inspect('bytes=' + (listing.length - 4) + '-');
    assert.equal(open.status, 206);
    assert.deepEqual(Buffer.from(await open.arrayBuffer()), listing.subarray(-4));
    const outside = await inspect('bytes=' + listing.length + '-');
    assert.equal(outside.status, 416);
    assert.equal(outside.headers.get('content-range'), 'bytes */' + listing.length);
    assert.equal((await outside.arrayBuffer()).byteLength, 0);
    const head = await fetch(video, { method: 'HEAD', headers: { range: 'bytes=0-1' } });
    assert.equal(head.status, 200, 'HEAD ignores Range');
    assert.equal(head.headers.get('content-type'), 'video/mp4');
    assert.equal(head.headers.get('content-length'), String(listing.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    const whole = await fetch(video);
    assert.equal(whole.status, 200);
    assert.deepEqual(Buffer.from(await whole.arrayBuffer()), listing);
    const missing = await fetch(base + '/assets/skill-demos/not-a-clip.mp4');
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /^text\/plain/);
    assert.doesNotMatch(await missing.text(), /<html|<!doctype/i);
  } finally {
    const ended = once(proc, 'exit');
    proc.kill();
    await ended;
  }
});
