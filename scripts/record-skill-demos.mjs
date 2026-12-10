/**
 * Capture the real offline simulator and 3D Battle renderer as 24 fps MP4s.
 * From the repo root: node scripts/record-skill-demos.mjs [clip-id ...]
 * Optional environment overrides: CHROME_PATH, FFMPEG_PATH, FFPROBE_PATH.
 * The private Vite/DevTools servers listen on loopback only.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function unusedPort() {
  const port = net.createServer();
  port.listen(0, '127.0.0.1');
  await once(port, 'listening');
  const selected = port.address().port;
  port.close();
  await once(port, 'close');
  return selected;
}
const localWindows = process.platform === 'win32';
const chromePath = process.env.CHROME_PATH ?? (localWindows ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' : 'chromium');
const toolsDir = path.join(os.homedir(), '.codex', 'tools', 'video-use-media', 'bin');
const ffmpeg = process.env.FFMPEG_PATH ?? (localWindows ? path.join(toolsDir, 'ffmpeg.exe') : 'ffmpeg');
const ffprobe = process.env.FFPROBE_PATH ?? (localWindows ? path.join(toolsDir, 'ffprobe.exe') : 'ffprobe');
const out = path.resolve('public/assets/skill-demos');
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'fluffy-skill-demo-'));
const staging = path.join(temp, 'encoded');
const port = await unusedPort();
const routine = '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>技能实录工作台</title><style>body{margin:0;background:#111827;color:#eef;font-family:sans-serif}canvas{display:block}</style><script type=module src="/scripts/skill-demo-render.ts"></script>';
const source = await createServer({
  configFile: false, logLevel: 'error',
  plugins: [{ name: 'skill-capture-local', configureServer(server) {
    server.middlewares.use('/__skill_capture__', (_req, res) => {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(routine);
    });
  } }],
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false,
    watch: { ignored: ['**/public/assets/skill-demos/**'] } },
});
let chrome, ws, encoder;
const queued = new Map();
try {
  await source.listen();
  await fs.mkdir(staging, { recursive: true });
  await fs.mkdir(out, { recursive: true });
  chrome = spawn(chromePath, [
    '--headless=new', '--no-proxy-server', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--remote-debugging-port=0', '--no-first-run', '--disable-extensions', '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disk-cache-size=1048576', '--window-size=680,400',
    '--user-data-dir=' + temp, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  let browserError;
  chrome.on('error', e => browserError = e);
  let info;
  for (let i = 0; i < 180; i++) {
    if (browserError) throw browserError;
    try { info = (await fs.readFile(path.join(temp, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/); break; } catch {}
    await sleep(40);
  }
  assert.ok(info, 'Browser debugging port never opened');
  ws = new WebSocket('ws://127.0.0.1:' + info[0] + info[1]);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let id = 0;
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && queued.has(message.id)) {
      queued.get(message.id)(message);
      queued.delete(message.id);
    }
  };
  const rpc = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const n = ++id, timeout = setTimeout(() => { queued.delete(n); reject(Error('DevTools timeout: ' + method)); }, 25000);
    queued.set(n, msg => { clearTimeout(timeout); msg.error ? reject(Error(msg.error.message)) : resolve(msg.result); });
    ws.send(JSON.stringify({ id: n, method, params, sessionId }));
  });
  const { targetId } = await rpc('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await rpc('Target.attachToTarget', { targetId, flatten: true });
  const tab = (method, params) => rpc(method, params, sessionId);
  await tab('Page.navigate', { url: 'http://127.0.0.1:' + port + '/__skill_capture__' });
  const evalPage = async expression => {
    const response = await tab('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
    return response.result.value;
  };
  let prepared = false;
  for (let i = 0; i < 200; i++) {
    if (await evalPage('typeof skillCapture !== "undefined"')) { prepared = true; break; }
    await sleep(50);
  }
  assert.ok(prepared, 'The capture page failed to load');
  const valid = await evalPage('skillCapture.prepare()');
  const desired = process.argv.slice(2);
  const clips = desired.length ? desired : valid;
  clips.forEach(c => assert.ok(valid.includes(c), 'Unknown clip: ' + c));
  let report = {};
  try { report = JSON.parse(await fs.readFile(path.join(out, 'recording-verification.json'), 'utf8')); } catch {}
  // Disallow paths in clip IDs even if a caller modifies the local recording page.
  for (const id of clips) {
    assert.match(id, /^(duo|office|girl)-(ult|[123]-(base|alt|support))$/);
    const begin = Date.now();
    const meta = await evalPage('skillCapture.begin(' + JSON.stringify(id) + ')');
    const partial = path.join(staging, id + '.mp4');
    encoder = spawn(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-y', '-threads', '2', '-f', 'image2pipe', '-framerate', String(meta.fps), '-c:v', 'mjpeg', '-i', 'pipe:0',
      '-an', '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '26', '-profile:v', 'main', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart', partial,
    ], { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    let errors = '', inputError;
    encoder.stderr.on('data', b => errors += b);
    encoder.stdin.on('error', e => inputError = e);
    const closed = once(encoder, 'close');
    closed.catch(() => {});
    for (let i = 0; i < meta.frames; i += 12) {
      const frames = await evalPage(`skillCapture.batch(${i},${Math.min(12, meta.frames - i)})`);
      for (const img of frames) {
        if (inputError) throw inputError;
        if (!encoder.stdin.write(Buffer.from(img, 'base64'))) await once(encoder.stdin, 'drain');
      }
    }
    encoder.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0, errors);
    encoder = null;
    const check = spawn(ffprobe, ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,nb_frames,pix_fmt:format=duration,size', '-of', 'json', partial],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let probe = '';
    check.stdout.on('data', b => probe += b);
    const [probeCode] = await once(check, 'close');
    assert.equal(probeCode, 0);
    const verified = JSON.parse(probe), track = verified.streams[0];
    assert.equal(track.codec_name, 'h264');
    assert.equal(Number(track.nb_frames), meta.frames, id);
    assert.equal(track.width, 640); assert.equal(track.height, 360);
    assert.equal(track.pix_fmt, 'yuv420p');
    const destination = path.join(out, id + '.mp4');
    try { await fs.rename(partial, destination); }
    catch (error) {
      if (error?.code !== 'EXDEV') throw error;
      await fs.copyFile(partial, destination);
    }
    report[id] = { ...meta, duration: Number(verified.format.duration), bytes: Number(verified.format.size) };
    const order = Object.fromEntries(Object.keys(report).sort().map(key => [key, report[key]]));
    await fs.writeFile(path.join(out, 'recording-verification.json'), JSON.stringify(order, null, 2) + '\n');
    console.log(id, meta.title, meta.frames, verified.format.size + 'B', Date.now() - begin + 'ms');
    await evalPage('skillCapture.end()');
  }
} finally {
  encoder?.kill();
  ws?.close();
  chrome?.kill();
  await source.close();
  // Only the uniquely created browser profile is disposable.
  const profile = path.resolve(temp);
  if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('fluffy-skill-demo-')) {
    try { await fs.rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch {}
  }
}
