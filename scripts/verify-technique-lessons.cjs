'use strict';
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const root = path.resolve(process.argv[2] || '.');
const dest = path.resolve(process.argv[3] || 'technique-browser-proof.json');
const external = process.argv[4] || '';
const smoke = process.argv.includes('--smoke');
const counterOnly = process.env.FB_COUNTER_ONLY === '1';
const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function main() {
  const socket = net.createServer();
  await new Promise(r => socket.listen(0, '127.0.0.1', r));
  const port = socket.address().port;
  await new Promise(r => socket.close(r));
  const origin = external || 'http://127.0.0.1:' + port;
  const server = external ? null : cp.spawn(process.execPath, [path.join(root, 'dist-server/server/index.js')], {
    cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) }, windowsHide: true, stdio: 'ignore',
  });
  const temp = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(temp, 'fb-technique-qa-'));
  const browser = cp.spawn(chromePath, [
    '--headless=new', '--disable-background-networking', '--disable-extensions', '--remote-debugging-port=0',
    '--mute-audio', '--enable-gpu', '--ignore-gpu-blocklist', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore' });
  let ws;
  try {
    let devtools;
    for (let i = 0; i < 130 && !devtools; i++) {
      try { devtools = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/); }
      catch { await sleep(65); }
    }
    assert.ok(devtools);
    ws = new WebSocket('ws://127.0.0.1:' + devtools[0] + devtools[1]);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let nextId = 0;
    const pending = new Map(), errors = [];
    ws.onmessage = event => {
      const m = JSON.parse(event.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method === 'Runtime.exceptionThrown') {
        errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      }
    };
    const rpc = async (method, params = {}, sessionId) => {
      const id = ++nextId;
      const reply = await new Promise((resolve, reject) => {
        const t = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout ' + method)); }, 20000);
        pending.set(id, m => { clearTimeout(t); resolve(m); });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
      if (reply.error) throw Error(reply.error.message);
      return reply.result;
    };
    let version;
    for (let i = 0; i < 40 && !version; i++) {
      try {
        version = external
          ? JSON.parse(cp.execFileSync(process.platform === 'win32' ? 'curl.exe' : 'curl',
            ['-4', '-fsS', '--connect-timeout', '3', '--max-time', '6', origin + '/version'],
            { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }))
          : await (await fetch(origin + '/version', { signal: AbortSignal.timeout(1800) })).json();
      } catch { await sleep(120); }
    }
    assert.ok(version);
    const { targetId } = await rpc('Target.createTarget', { url: 'about:blank' });
    const { sessionId: sid } = await rpc('Target.attachToTarget', { targetId, flatten: true });
    const cmd = (m, p) => rpc(m, p, sid);
    const run = async expression => {
      const r = await cmd('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const wait = async (expr, timeout = 18000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const result = await run(expr).catch(() => null);
        if (result) return result;
        await sleep(17);
      }
      throw Error('timed out ' + expr + ' ' + JSON.stringify(await run(
        "({title:document.querySelector('#practice-title')?.textContent, hint:document.querySelector('[data-v=lesson-hint]')?.textContent, screen:document.querySelector('.screen')?.className, model:document.querySelector('#model-load-label')?.textContent, ticks:window.__fb?.app?.battle?.latest?.tick})"
      )));
    };
    const visible = sel => 'document.querySelector(' + JSON.stringify(sel) + ')?.getClientRects().length';
    const center = async sel => {
      await wait(visible(sel));
      return run('(()=>{const r=document.querySelector(' + JSON.stringify(sel) + ').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
    };
    const touch = (name, touchPoints = []) => cmd('Input.dispatchTouchEvent', { type: 'touch' + name, touchPoints });
    const tap = async selector => {
      await touch('Start', [{ ...(await center(selector)), id: 8 }]);
      await touch('End');
    };
    const lesson = __selector => 'document.querySelector(".technique-live")?.dataset.technique===' + JSON.stringify(__selector);
    const stepAt = n => 'document.querySelectorAll(".technique-live li")[ ' + n + ']?.dataset.step==="current"';
    const currentHint = () => run('document.querySelector("[data-v=lesson-hint]")?.textContent');
    const fight = () => wait(smoke
      ? "document.querySelector('[data-v=lesson-state]')?.textContent.startsWith('1/')"
      : "window.__fb?.app?.battle?.latest?.phase==='fight' && !document.querySelector('.countdown')?.classList.contains('show')", 18000);
    const app = 'window.__fb.app';
    const battle = app + '.battle';
    const snap = battle + '.latest';
    const read = expr => run('(()=>{const b=' + battle + ',s=b.latest,p=s.players.find(i=>i.id===b.localId),q=s.players.find(i=>i.id!==b.localId);return '+expr+';})()');
    const bind = () => run(
      "(()=>{window.__study=[];" + app + ".local.on('snap',({snap})=>{for(const e of snap.events)if(['hit','cast','perfect','counter','outcome','block','dodge'].includes(e.t))__study.push({...e,tick:snap.tick});});return true})()"
    );
    async function enter(id, char = 'duo') {
      await tap('[data-technique=' + id + ']');
      await wait(visible('.select [data-a=confirm]'));
      if (id !== 'manual-aim') await tap('.select .c-card[data-id=' + char + ']');
      else assert.deepEqual(await run("Array.from(document.querySelectorAll('.select .c-card'),c=>c.dataset.id)"), ['office']);
      await wait("document.querySelector('#model-load-state')?.hidden || !document.querySelector('#model-load-retry')?.hidden", 55000);
      if (await run("!document.querySelector('#model-load-retry').hidden")) await tap('#model-load-retry');
      await wait("document.querySelector('#model-load-state')?.hidden", 55000);
      await tap('.select [data-a=confirm]');
      await wait(lesson(id)); await fight(); if (!smoke) await bind();
    }
    const finish = () => wait('document.querySelector("#practice-title")?.textContent==="练习完成"');
    const retry = async id => {
      await tap('[data-practice=retry]');
      await wait(lesson(id)); await fight(); await bind();
      assert.ok(await run(stepAt(0)));
    };
    const leaveActive = async () => {
      await tap('.hud-actions [data-a=exit]');
      await tap('[data-m=confirm]');
      await wait(visible('[data-technique=walk-attack]'));
    };
    const ringReady = async () => await wait("document.querySelector('.btn-atk')?.dataset.basicTarget==='target'", 9000);
    async function startStick(dx, dz) {
      const origin = await center('.stick-zone');
      await touch('Start', [{ ...origin, id: 1 }]);
      const direction = { x: origin.x + dx * 33, y: origin.y + dz * 33, id: 1 };
      await touch('Move', [direction]);
      return { origin, direction };
    }
    const move = (stick, dx, dz) => touch('Move', [{ x: stick.origin.x + dx * 33, y: stick.origin.y + dz * 33, id: 1 }]);
    const note = { version, browser: 'Chrome with touch emulation, not the WeChat app', results: [], errors };
    await cmd('Runtime.enable');
    await cmd('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/128.0 Mobile Safari/537.36 MicroMessenger/8.0.68' });
    await cmd('Emulation.setDeviceMetricsOverride', { width: 844, height: 390, deviceScaleFactor: 2, mobile: true });
    await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await cmd('Page.navigate', { url: origin + (smoke ? '/' : '/?debug=1') });
    await tap('.lobby [data-a=challenge]');
    assert.equal(await run("document.querySelectorAll('.practice-card').length"), 3);
    if (smoke) {
      for (const id of ['walk-attack', 'manual-aim', 'counter']) {
        await enter(id);
        assert.equal(await run("Boolean(window.__fb || document.querySelector('[data-match-perf]'))"), false);
        note.results.push({ drill: id, normalEntry: true });
        await leaveActive();
      }
      await cmd('Page.navigate', { url: origin + '/?perf=1' });
      await wait("document.querySelector('[data-match-perf]')?.hidden === true");
      assert.deepEqual(errors, []);
      note.perfEntry = 'explicit only';
      await fs.writeFile(dest, JSON.stringify(note, null, 2));
      console.log(JSON.stringify(note, null, 2));
      return;
    }
    let stick;
    if (!counterOnly) {
    await enter('walk-attack');
    stick = await startStick(1, 0);
    await wait(stepAt(1));
    await touch('End'); await sleep(350);
    await tap('.btn-atk');
    await wait("__study.some(e=>e.t==='hit'&&e.basic&&e.src==='local')");
    assert.ok(await run(stepAt(1)), 'stationary hit must not clear moving hit');
    await wait("(__fb.app.battle.getLocalPlayer().attackCooldown??1)<.01",6000);
    stick = await startStick(1, 0);
    await touch('Start', [stick.direction, { ...(await center('.btn-atk')), id: 2 }]);
    await wait(stepAt(2));
    assert.ok((await run(battle + '.input.moveVector().x')) > .5);
    await touch('End');
    stick = await startStick(-1, 0);
    await finish();
    await touch('End');
    note.results.push({ drill: 'walk-attack', stoppedHitRejected: true, trustedDualThumbHit: true, travelledOut: true });
    await retry('walk-attack');
    await leaveActive();

    await enter('manual-aim');
    const s3 = '.btn-s3';
    await tap(s3);
    await wait("__study.some(e=>e.t==='hit'&&e.src==='local'&&e.skill==='office_s3')", 10000);
    assert.ok(await run(stepAt(0)), 'auto-aim real hit must not clear manual step');
    await wait("(__fb.app.battle.getLocalPlayer().cd3??1)<.01", 21000);
    // Only read the presented opponent ground coordinate and camera. No position, timing, or UI state is injected.
    const xy = await read("(()=>{const v=b.camera.position.clone().set(q.x,q.y,q.z).project(b.camera),r=document.querySelector('#gl').getBoundingClientRect();return{x:r.left+(v.x*.5+.5)*r.width,y:r.top+(.5-v.y*.5)*r.height}})()");
    await touch('Start', [{ ...(await center(s3)), id: 4 }]);
    await touch('Move', [{ ...xy, id: 4 }]);
    await sleep(80);
    await touch('End');
    await finish();
    note.results.push({ drill: 'manual-aim', realAutoTapHitRejected: true, draggedHit: true });
    await retry('manual-aim');
    await leaveActive();
    }

    await enter('counter', 'girl');
    await run("(()=>{window.__lessonTouch=[];for(const n of ['pointerdown','pointerup','pointercancel'])window.addEventListener(n,e=>{if(window.__lessonTouch.length<80)window.__lessonTouch.push({n,id:e.pointerId,at:__fb.app.local?.match?.worldTick,target:e.target?.className,trusted:e.isTrusted})},{capture:true,passive:true});return true;})()");
    let gotPerfect = false;
    const pos = await center('.btn-dodge');
    const o = await center('.stick-zone');
    for (let i = 0; i < 5 && !gotPerfect; i++) {
      const armAt = i % 2 ? 59 : 58;
      await wait(readableWorldTick(armAt), 23000);
      await touch('Start', [{ ...o, id: 1 }]);
      await touch('Start', [{ ...o, id: 1 }, { ...pos, id: 2 }]);
      const lateral = { x: o.x + 15, y: o.y + 28, id: 1 };
      await wait(readableWorldTick(60 + (i % 3), true), 250).catch(() => {});
      await touch('Move', [lateral, { ...pos, id: 2 }]);
      await touch('End', [{ ...pos, id: 2 }]);
      gotPerfect = !!await wait(stepAt(1), 730).catch(() => false);
      await touch('End');
      if (!gotPerfect) await sleep(110);
    }
    const ev = await run("({events:__study.slice(-18), lastTouches:__lessonTouch.slice(-22), hint:document.querySelector('[data-v=lesson-hint]')?.textContent})");
    assert.ok(gotPerfect, 'must generate a real perfect dodge by touch: ' + JSON.stringify(ev));
    assert.ok(ev.lastTouches.some(e => e.n === 'pointerup' && /btn-dodge/.test(e.target) && e.trusted), 'right thumb actually released');
    assert.equal(await run("__study.find(e=>e.t==='perfect'&&e.src==='local')?.attacker"), 'bot1');
    await wait("['idle','run','dash'].includes(__fb.app.battle.getLocalPlayer().action)", 3200);
    const v = await read("(()=>{const dx=q.x-p.x,dz=q.z-p.z,d=Math.max(.01,Math.hypot(dx,dz));return {x:dx/d,z:dz/d};})()");
    stick = await startStick(v.x, v.z);
    await ringReady();
    await touch('Start', [stick.direction, { ...(await center('.btn-atk')), id: 2 }]);
    await finish();
    await touch('End');
    assert.ok(await run("__study.some(e=>e.t==='counter'&&e.dst==='bot1'&&e.src==='local')"));
    note.results.push({ drill: 'counter', actualPerfect: true, confirmedSameBotCounter: true,
      trustedDodgeTouch: ev.lastTouches.some(e => e.n === 'pointerup' && /btn-dodge/.test(e.target) && e.trusted) });
    await retry('counter');
    await leaveActive();
    await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await wait(visible('[data-technique=walk-attack]'));
    const portrait = await run("(()=>{const p=document.querySelector('.practice-shell'),r=p.getBoundingClientRect();return {innerWidth,innerHeight,scrollable:p.scrollHeight>=p.clientHeight,layoutForPhone:r.left>=-1&&r.right<=innerWidth+1}})()");
    assert.ok(portrait.layoutForPhone, JSON.stringify(portrait));
    assert.deepEqual(errors, []);
    note.portrait = portrait;
    await fs.writeFile(dest, JSON.stringify(note, null, 2));
    console.log(JSON.stringify(note, null, 2));
  } finally {
    try { ws?.close(); } catch {}
    const closed = new Promise(r => browser.once('exit', r));
    browser.kill(); server?.kill();
    await Promise.race([closed, sleep(1400)]);
    if (path.dirname(profile) === temp && path.basename(profile).startsWith('fb-technique-qa-')) {
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 130 }).catch(() => {});
    }
  }
}
function readableWorldTick(tick, next = false) {
  return "(()=>{const m=__fb.app.local.match,w=m.worldTick;return m.phase==='fight'&&w>=" + tick + "&&(w-" + tick + ")%105<=" + (next ? 1 : 0) + ";})()";
}
main().catch(e => { console.error(e); process.exitCode = 1; });
