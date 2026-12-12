'use strict';
// Loopback, not phone FPS. Run against a production bundle after npm run build.
// node scripts/verify-three-player-performance.cjs [dist] [output.json] [--software]
// FB_PERF_LINK_DELAY=230 delays all incoming game messages, including RTT samples.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {pathToFileURL} = require('node:url');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const from = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return from;
}

function instrument(delayIn = 0, skipShaderLogs = false) {
  const app = __fb.app, b = app.battle, n = app.net, r = app.renderer;
  if (skipShaderLogs) r.debug.checkShaderErrors = false;
  const out = window.__threePerf = {rAF:[], draws:[], sends:[], snaps:[], touch:[], slowGL:[], firstResourceCalls:[], shaderQueries:[], ping:[], marks:[], end:false};
  const p = performance;
  const own = () => b.getLocalPlayer();
  const pendingSnapshotTimers = [];
  const snap = b.onSnapshot.bind(b);
  b.onSnapshot = (value, ...rest) => {
    const receiveAt = p.now();
    const self = value.players.find(x => x.id === b.localId);
    const deliver = () => {
      if (!out.end) out.snaps.push({receiveAt, appliedAt:p.now(), tick:value.tick, seq:self?.actionSeq,
        hitstun:self?.hitstun, act:self?.action, x:self?.x, z:self?.z,
        events:value.events.map(e=>[e.t,e.src??null,e.dst??null])});
      snap(value, ...rest);
    };
    if (delayIn && !out.end) pendingSnapshotTimers.push(setTimeout(deliver, delayIn));
    else deliver();
  };
  n.on('pong', () => { if (!out.end) out.ping.push({t:p.now(), rtt:n.latency}); });
  const send = n.sendInput.bind(n);
  n.sendInput = frame => {
    const act=['attack','charge','s1','s2','s3','dodge','ult','utility'].find(key=>frame[key]);
    if (!out.end && (act || frame.mx !== out.lastX || frame.mz !== out.lastZ)) {
      out.sends.push({t:p.now(), seq:frame.seq, act, mx:frame.mx, mz:frame.mz, aimX:frame.aimX, aimZ:frame.aimZ});
      out.lastX=frame.mx; out.lastZ=frame.mz;
    }
    return send(frame);
  };
  let surface;
  const firstResources=new Set();
  const buffer=r.renderBufferDirect.bind(r);
  r.renderBufferDirect=(...args)=>{
    const [,,geometry,material,object]=args;
    surface={object:object.name||object.type,parent:object.parent?.name,material:material.type};
    const t=p.now(), result=buffer(...args), ms=p.now()-t;
    if(ms>4&&!out.end) out.slowGL.push({t,ms,...surface,attributeKeys:Object.keys(geometry.attributes)});
    if(!out.end&&/^(neutral\/|skill-upgrade-chip)/.test(surface.parent??'')&&!firstResources.has(object)){
      firstResources.add(object);
      out.firstResourceCalls.push({t,ms,...surface,phase:b.latest?.phase});
    }
    surface=undefined;
    return result;
  };
  const draw = app.draw.bind(app);
  app.draw = (...args) => {
    const t=p.now(), result=draw(...args), v=b.views.get(b.localId), q=own();
    if (!out.end) out.draws.push({t, rAF:args.at(-1),cpuMs:p.now()-t, phase:b.latest?.phase,
      x:v.root.position.x,z:v.root.position.z,pose:b.localAction?.action,seq:b.localAction?.actionSeq,
      tick:b.latest?.tick,renderCalls:r.info.render.calls,triangles:r.info.render.triangles,
      dpr:r.getPixelRatio(),aim:b.input.aim?.moved??false,stick:b.input.stickId!==null,
      xq:q?.x,zq:q?.z});
    return result;
  };
  const update=b.update.bind(b);
  b.update=(dt,now,present)=>{
    if (!out.end) out.rAF.push({t:p.now(),now:now*1000,present,dt, visible:!document.hidden,targetHz:app.battleDraw.targetHz});
    return update(dt,now,present);
  };
  for(const type of ['pointerdown','pointermove','pointerup','pointercancel']){
    addEventListener(type,e=>{
      if(out.end)return;
      const button=e.target.closest?.('#controls-root [data-a]')?.dataset.a;
      const stick=e.target.closest?.('.stick-zone');
      if(!button&&!stick)return;
      out.touch.push({t:p.now(),source:e.timeStamp,type,button:button??'stick',id:e.pointerId,
        mx:b.input.moveVector().x,mz:b.input.moveVector().z});
    },true);
  }
  const gl=r.getContext(), debug=gl.getExtension('WEBGL_debug_renderer_info');
  for(const method of ['getProgramInfoLog','getShaderInfoLog','linkProgram']){
    const original=gl[method].bind(gl);
    gl[method]=(...args)=>{
      const t=p.now(), result=original(...args), ms=p.now()-t;
      if(!out.end&&surface&&(ms>2||method==='linkProgram'))out.shaderQueries.push({method,ms,t,...surface});
      return result;
    };
  }
  return {gpu:gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL??gl.RENDERER), width:r.domElement.width,height:r.domElement.height,
    latency:n.latency, renderMode:app.preferences.renderMode, roster:[...b.views.values()].map(v=>v.charId), delayIn,
    shaderErrorChecks:r.debug.checkShaderErrors};
}

// Diagnostic-only switch. Use the actual material/geometry and Battle scene
// to test whether an asynchronous request suffices before considering shipping it.
function captureColdStart(install, mode, delay, logsOff) {
  const app=__fb.app, start=app.startBattle.bind(app);
  app.startBattle=(...args)=>{
    const result=start(...args), b=app.battle, a=b.arena, v=a.encounters, T=__fb.THREE;
    window.__threePerfInit=install(delay,logsOff);
    const notes=window.__threeWarm=[];
    if(mode==='gate'){
      const arenaWarm=a.warmNeutralGraphics.bind(a);
      a.warmNeutralGraphics=(...args)=>{
        const t=performance.now(), warmed=arenaWarm(...args);
        if(warmed)notes.push({t,cpuMs:performance.now()-t,phase:b.latest?.phase,
          settledDraws:b.healthyCountdownDraws,hasWorld:Boolean(b.latest?.world),software:app.softwareWebGL,lowPower:app.lowPowerGpuHint});
        return warmed;
      };
    }
    if(mode==='compile'||mode==='compile-early'||mode==='compile-neutral'){
      const warm=b.warmCountdownGraphics.bind(b);
      const chip=a.upgradePickup;
      const variants=[
        ['neutral-body',new T.Mesh(v.monsterShape,v.rocks)],
        ['neutral-hp',new T.Sprite(v.hpBack)],
        ['chip-ring',new T.Mesh(chip.halo.geometry,chip.halo.material)],
        ['chip-beacon',new T.Mesh(chip.beacon.geometry,chip.beacon.material)],
      ];
      if(mode==='compile-neutral')variants.length=2;
      let frames=0;
      b.warmCountdownGraphics=r=>{
        if(b.latest?.phase!=='countdown'||++frames<(mode==='compile-early'?1:12)||!variants.length)return warm(r);
        if(mode==='compile-early')warm(r); // Keep the existing per-frame queue progressing too.
        const [label,obj]=variants.shift();
        const t=performance.now(), notesEntry={label,t,presentation:b.latest.phase};notes.push(notesEntry);
        void r.compileAsync(obj,b.camera,b.scene).then(()=>{notesEntry.done=performance.now();}).catch(()=>{notesEntry.error=true});
        notesEntry.cpuMs=performance.now()-t;
      };
    }
    return result;
  };
  return true;
}

function summary(trace) {
  const percentile=(values,q)=>{
    const a=values.filter(Number.isFinite).sort((x,y)=>x-y);
    return a.length ? +a[Math.floor((a.length-1)*q)].toFixed(2) : null;
  };
  const distribution=a => ({p50:percentile(a,.50),p95:percentile(a,.95),p99:percentile(a,.99),max:percentile(a,1)});
  const [from,to]=trace.marks.filter(m=>m.name==='start'||m.name==='end').map(m=>m.t);
  const frames=trace.draws.filter(x=>x.t>=from&&x.t<=to), raf=trace.rAF.filter(x=>x.t>=from&&x.t<=to);
  const intervals=(a,key)=>a.slice(1).map((x,i)=>x[key]-a[i][key]);
  const commands=trace.sends.filter(x=>x.act&&x.t>=from&&x.t<=to).map(command=>{
    const host=trace.snaps.find(s=>s.seq===command.seq&&s.appliedAt>=command.t);
    const draw=frames.find(d=>d.seq===command.seq&&d.t>=command.t);
    const previewBreaks=host && draw && draw.t<host.appliedAt
      ? frames.filter(d=>d.t>draw.t && d.t<host.appliedAt && d.seq!==command.seq &&
          (d.pose==='run' || d.pose==='idle' || d.pose==='dash')).length : null;
    const intent=trace.touch.findLast(x=>x.button===command.act && x.t<=command.t+2 && x.t>=command.t-300
      && (x.type==='pointerdown'||x.type==='pointerup'));
    const prior=trace.snaps.findLast(x=>x.appliedAt<=command.t);
    const movement=Math.hypot(command.mx,command.mz);
    const diff=(x,y)=>x!=null&&y!=null?+(x-y).toFixed(2):null;
    return {act:command.act,movement,seq:command.seq,ackTick:host?.tick??null,previewBreaks,
      inputEvent:intent?.type??null, priorHitstun:prior?.hitstun??null,
      eventToSend:intent?Math.max(0,diff(command.t,intent.t)):null,eventToListener:diff(intent?.t,intent?.source),
      eventToFirstSubmission:diff(draw?.t,intent?.t),eventToAck:diff(host?.appliedAt,intent?.t),
      sendToActualSnapshotReceipt:diff(host?.receiveAt,command.t),receiptToApply:diff(host?.appliedAt,host?.receiveAt)};
  });
  const hostEvents=trace.snaps.filter(p=>p.appliedAt>=from&&p.appliedAt<=to).flatMap(p=>p.events);
  const activeIds=[...new Set(hostEvents.flatMap(([t,id])=>['hit','cast','outcome','swing','block'].includes(t)&&id?[id]:[]))];
  const render=intervals(frames,'rAF'), callbacks=intervals(raf,'now');
  return {seconds:+((to-from)/1000).toFixed(2), submissions:frames.length, rafCallbacks:raf.length,
    rafMs:distribution(callbacks), submissionMs:distribution(render), cpuRenderMs:distribution(frames.map(d=>d.cpuMs)),
    submissionOver33ms:render.filter(x=>x>33.5).length,submissionOver50ms:render.filter(x=>x>50.2).length,
    renderCalls:distribution(frames.map(d=>d.renderCalls)), triangles:distribution(frames.map(d=>d.triangles)),
    targetSubmissionHz:[...new Set(raf.map(r=>r.targetHz))],
    pixelRatios:[...new Set(frames.map(d=>d.dpr))],loopbackPingMs:distribution(trace.ping.map(x=>x.rtt)),
    mixedSources:activeIds.length, eventKinds:[...new Set(hostEvents.map(x=>x[0]))].sort(), commands,
    countTouchDragWithOtherThumb:frames.filter(d=>d.aim&&d.stick).length,
    slowestGL:trace.slowGL.sort((a,b)=>b.ms-a.ms).slice(0,10),
    shaderQueries:trace.shaderQueries.filter(q=>q.ms>2).sort((a,b)=>b.ms-a.ms).slice(0,10)};
}

(async()=>{
  const [port, backend, debug]=await Promise.all([freePort(),freePort(),freePort()]);
  const base='http://fluffy.test:'+port;
  const outDir=path.resolve(process.argv[2]??'dist');
  const output=process.argv[3]??path.join(os.tmpdir(),'fluffy-three-player-perf.json');
  const delayIn=Number(process.env.FB_PERF_RECEIVE_DELAY||'0');
  const linkDelay=Number(process.env.FB_PERF_LINK_DELAY||'0');
  assert.ok(Number.isFinite(linkDelay) && linkDelay>=0 && linkDelay<=2000 && !(linkDelay && delayIn));
  const skipShaderLogs=process.env.FB_PERF_SHADER_LOGS==='off';
  const testPhoneReport=process.env.FB_PERF_UI==='1';
  const coldMode=process.env.FB_PERF_COLD||'';
  const onSoftware=process.argv.includes('--software');
  const profile=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'fb-three-perf-'));
  const server=cp.spawn(process.execPath,[process.env.FB_PERF_BACKEND||'dist-server/server/index.js'],
    {env:{...process.env,PORT:String(backend),HOST:'127.0.0.1'},windowsHide:true,stdio:'ignore'});
  const chrome=cp.spawn(process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new','--disable-background-networking','--disable-extensions','--disable-renderer-backgrounding',
      '--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--no-proxy-server',
      '--host-resolver-rules=MAP fluffy.test 127.0.0.1','--remote-debugging-port='+debug,'--user-data-dir='+profile,
      ...(onSoftware?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]),'about:blank'],
    {windowsHide:true,stdio:'ignore'});
  let socket, preview;
  try {
    const vite=await import(pathToFileURL(path.resolve('node_modules/vite/dist/node/index.js')));
    preview=await vite.preview({configFile:false,build:{outDir},logLevel:'silent',preview:{host:'127.0.0.1',port,strictPort:true,allowedHosts:['fluffy.test'],
      proxy:{'/ws':{target:'ws://127.0.0.1:'+backend,ws:true},'/health':'http://127.0.0.1:'+backend,'/version':'http://127.0.0.1:'+backend}}});
    let link, version;
    for(let j=0;j<100&&(!link||!version);j++){
      try{link=(await(await fetch('http://127.0.0.1:'+debug+'/json/version')).json()).webSocketDebuggerUrl}catch{}
      try{version=await(await fetch('http://127.0.0.1:'+port+'/version')).json()}catch{}
      if(!link||!version)await pause(60);
    }
    assert.ok(link&&version,'local backend and headless CDP start');
    socket=new WebSocket(link);
    await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
    let i=0;const pending=new Map();
    socket.onmessage=e=>{const x=JSON.parse(e.data);if(pending.has(x.id)){pending.get(x.id)(x);pending.delete(x.id);}};
    const rpc=async(method,params={},sessionId)=>{
      const id=++i,r=await new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error('CDP '+method)),13000);
        pending.set(id,x=>{clearTimeout(timeout);resolve(x)});
        socket.send(JSON.stringify({id,method,params,sessionId}));
      });
      if(r.error)throw Error(r.error.message);
      return r.result;
    };
    async function open(url, width, height, dpr) {
      const {browserContextId}=await rpc('Target.createBrowserContext');
      const {targetId}=await rpc('Target.createTarget',{url:'about:blank',browserContextId});
      const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});
      const call=(method,params)=>rpc(method,params,sessionId);
      await call('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/128.0 MicroMessenger/8.0.68'});
      await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:true});
      await call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:3});
      const run=async expression=>{
        const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
        if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
        return r.result.value;
      };
      const wait=async(q,timeout=18000)=>{
        const end=Date.now()+timeout;
        while(Date.now()<end){try{const v=await run(q);if(v)return v}catch{}await pause(37)}
        throw Error('wait: '+q);
      };
      const center=async selector=>{
        const q=JSON.stringify(selector);await wait('document.querySelector('+q+')?.getClientRects().length');
        return run('(()=>{const r=document.querySelector('+q+').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
      };
      const touch=(type,points)=>call('Input.dispatchTouchEvent',{type:'touch'+type,touchPoints:points});
      const tap=async selector=>{
        const p=await center(selector); await touch('Start',[{...p,id:0}]); await touch('End',[]);
      };
      const key=(type,k)=>call('Input.dispatchKeyEvent',{type,key:k,code:'Key'+k.toUpperCase(),windowsVirtualKeyCode:k.toUpperCase().charCodeAt(0),nativeVirtualKeyCode:k.toUpperCase().charCodeAt(0)});
      await call('Page.navigate',{url});
      const coords=()=>run('(()=>{const p=__fb.app.battle.getLocalPlayer();return {x:p.x,z:p.z};})()');
      return {run,wait,center,touch,tap,key,coords,call};
    }
    const A=await open(base+'/?debug=1&char=duo&stage=harbor'+(testPhoneReport?'&perf=1':''),844,390,2);
    await A.wait("__fb.app.net.status==='online'");
    if (linkDelay) {
      // Let actual pong timing update the client's RTT estimate as it would on a WAN.
      await A.run("(()=>{const n=__fb.app.net,s=n.ws,receive=s.onmessage;n.latency=0;" +
        "s.onmessage=e=>setTimeout(()=>receive.call(s,e)," + linkDelay + ");return true})()");
      await A.wait("__fb.app.net.latency>0");
    }
    await A.tap('.lobby [data-a=friend]');await A.tap('.select [data-a=confirm]');
    await A.tap('.room-panel [data-size="3"]');await A.wait('__fb.app.room?.maxPlayers===3');
    await A.tap('.room-panel [data-a=invite]');
    const invite=await A.wait("document.querySelector('.room-invite-card textarea')?.value");
    const join=invite.split(String.fromCharCode(10)).map(x=>x.trim()).find(v=>v.startsWith(base));
    assert.ok(join,'used the normal copy/QR invite URL with a room code');
    await A.tap('.room-invite-card [data-invite=close]');
    const others=[];
    for(const char of ['office','girl']){
      const page=await open(join+'&debug=1&char='+char,480,224,1);others.push(page);
      await page.wait("__fb.app.net.status==='online'");
      await page.tap('.select [data-a=confirm]');
      await page.wait("__fb.app.room?.phase==='select'");
    }
    const [B,C]=others;
    await A.wait("__fb.app.room.players.length===3 && __fb.app.room.modelPreparation?.waiting.length===0");
    for(const p of [A,B,C])await p.tap('.room-panel [data-a=ready]');
    await A.wait('__fb.app.room.players.every(p=>p.ready)');
    if(coldMode)await A.run('('+captureColdStart.toString()+')('+instrument.toString()+','+JSON.stringify(coldMode)+','+delayIn+','+skipShaderLogs+')');
    await A.tap('.room-panel [data-a=start]');
    const live="__fb.app.battle?.latest?.phase==='fight' && __fb.app.battle.latest.players.length===3 && __fb.app.battle.input.enabled";
    for(const page of [A,B,C])await page.wait(live);
    // Isolate the measured client from the GPU work of the two same-computer peers.
    for(const page of [B,C])await page.run('(__fb.app.battleDraw.take=()=>false,true)');
    await A.call('Page.bringToFront');

    // Use actual commands to move the three humans into Harbor's central lane.
    const loc=await Promise.all([A.coords(),B.coords(),C.coords()]);
    async function axis(page,k,target,axis,sign) {
      const here=await page.coords();
      if(sign*(here[axis]-target)>=0)return;
      await page.key('keyDown',k);
      try{
        // A slow peer may deliver a position beyond the waypoint between polls.
        await page.wait(sign+"*(__fb.app.battle.getLocalPlayer()."+axis+"-("+target+"))>=-.35",5500);
      }finally{await page.key('keyUp',k);}
    }
    await Promise.all([
      axis(A,loc[0].x<0?'d':'a',0,'x',loc[0].x<0?1:-1),
      ...[B,C].map(async(p,i)=>{
        const q=loc[i+1];
        // Stay on the east side of the cargo barrier before approaching centre.
        await axis(p,'d',Math.max(5.45,q.x),'x',1);
        await axis(p,q.z<0?'s':'w',q.z<0?-.75:.75,'z',q.z<0?1:-1);
        await axis(p,'a',i?2.15:1.55,'x',-1);
      }),
    ]);
    const position=await Promise.all([A.coords(),B.coords(),C.coords()]);
    if(testPhoneReport){
      await A.wait("document.querySelector('[data-match-perf] > button')?.textContent==='测 15 秒'");
      await A.tap('[data-match-perf] > button');
      await A.wait("document.querySelector('[data-match-perf] > button')?.textContent.includes('测量中')");
      assert.equal(await B.run("Boolean(document.querySelector('[data-match-perf]'))"),false);
    }
    const init=coldMode ? await A.run('__threePerfInit') : await A.run('('+instrument.toString()+')('+delayIn+','+skipShaderLogs+')');
    if(onSoftware)assert.match(init.gpu,/swiftshader|llvmpipe|softpipe|software raster|\bwarp\b/i,'confirmed software WebGL backend');
    assert.deepEqual(init.roster.sort(),['duo','girl','office']);
    const stick={...await A.center('.stick-zone'),id:1};
    const show=name=>A.run("__threePerf.marks.push({name:"+JSON.stringify(name)+",t:performance.now()});true");
    await show('start');
    await A.touch('Start',[stick]);
    let held={...stick,x:stick.x+19};
    await A.touch('Move',[held]);
    for(const [idx,action] of ['attack','s1','attack','s2','attack','s3','attack'].entries()){
      await pause(idx===0?210:790);
      held={...stick,x:stick.x+(idx%2?19:-19),y:stick.y+(idx%3===0?18:-18)};
      await A.touch('Move',[held]);
      const right={...await A.center('#controls-root [data-a='+action+']'),id:2};
      await A.touch('Start',[held,right]);
      const aiming=await A.run('!!__fb.app.battle.input.aim');
      if(aiming){
        right.x-=125;right.y-=50;
        await A.touch('Move',[held,right]);
        await pause(140);
      }else await pause(70);
      await A.touch('End',[right]); // Release only the right ID in Chromium CDP.
      const isHeld=await A.run('__fb.app.battle.input.stickId!==null');
      assert.ok(isHeld,'right thumb release must not clear left movement');
      // Other clients are real participants, not renderer-side NPC copies.
      const peer=idx%2?B:C, k=idx===2||idx===5?'k':'j';
      await peer.key('keyDown',k);await peer.key('keyUp',k);
    }
    await pause(660);
    await A.touch('End',[]);
    await pause(600);
    await show('end');
    const trace=await A.run('(__threePerf.end=true,__threePerf)');
    const stats=summary(trace);
    const coldStudy=coldMode?{mode:coldMode,warm:await A.run('__threeWarm'),countdown:trace.draws.filter(d=>d.phase==='countdown'),
      firstDraws:trace.firstResourceCalls}:undefined;
    if(coldMode==='gate'){
      if (onSoftware) assert.ok(coldStudy.warm.length <= 2, 'short or heavily loaded countdowns may skip the optional samples');
      else assert.equal(coldStudy.warm.length,2,'healthy hardware countdown prepares both materials');
      assert.ok(coldStudy.warm.every(x=>x.phase==='countdown'&&x.hasWorld&&x.software===onSoftware&&
        (onSoftware ? x.settledDraws>=3 : x.settledDraws>=12 && !x.lowPower)));
      assert.ok(coldStudy.firstDraws.some(x=>x.parent?.startsWith('neutral/')&&x.phase==='fight'));
    }
    let localPhoneReport;
    if(testPhoneReport){
      await A.wait("document.querySelector('[data-match-perf] > button')?.textContent.includes('查看本机报告')",19000);
      await A.tap('[data-match-perf] > button');
      const report=await A.run("document.querySelector('[data-match-perf] textarea').value");
      localPhoneReport=JSON.parse(report);
      assert.doesNotMatch(report,/roomCode|playerId|userAgent|actionSeq|token|\bhttps?:/);
      assert.ok(localPhoneReport.callbackIntervalsMs.count>30 && localPhoneReport.renderSubmissionIntervalsMs.count>30);
      assert.ok(localPhoneReport.action.sent>=3 && localPhoneReport.action.acked>=2 && localPhoneReport.rttMs.count>1);
      await A.tap('[data-match-perf] button:last-child');
      assert.equal(await A.run("Boolean(document.querySelector('[data-match-perf]'))"),false);
    }
    const result={route:'normal 3-person friend room, 3 independent real WebSocket clients, loopback',
      hardwareNote:'Chrome mobile emulation on Windows; these are callback / render-submission times, not phone screen presentation',
      version, positions:position, init, linkDelay, stats, localPhoneReport, coldStudy, trace};
    await fs.writeFile(output,JSON.stringify(result,null,2));
    assert.ok(stats.submissions>=40&&stats.commands.length>=3&&stats.commands.some(c=>c.movement>.4));
    assert.ok(stats.mixedSources===3&&stats.eventKinds.includes('hit'), 'all three players fight, including real contact '+JSON.stringify(stats.eventKinds));
    console.log(JSON.stringify({...result,trace:undefined,coldStudy:coldStudy&&{
      ...coldStudy,countdown:{draws:coldStudy.countdown.length,maxCpuMs:Math.max(0,...coldStudy.countdown.map(d=>d.cpuMs)),
        over33:coldStudy.countdown.filter(d=>d.cpuMs>33).length}}},null,2));
  } finally {
    if(socket?.readyState===1){try{socket.send(JSON.stringify({id:999999,method:'Browser.close'}));await pause(140)}catch{}}
    try{socket?.close()}catch{}
    if(!chrome.killed)chrome.kill();
    server.kill();
    await preview?.close();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
