'use strict';
// Run after npm run build. Open normal lobby/character screens, then observe real match frames.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const free=async()=>{const s=net.createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const n=s.address().port;await new Promise(r=>s.close(r));return n;};
(async()=>{
  const port=await free(), debug=await free(), base='http://127.0.0.1:'+port;
  const srv=cp.spawn(process.execPath,['dist-server/server/index.js'],{windowsHide:true,stdio:'ignore',env:{...process.env,HOST:'127.0.0.1',PORT:String(port)}});
  const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'fb-skill-target-audit-'));
  const chrome=cp.spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new','--disable-extensions','--disable-background-networking','--window-size=844,390',
     '--remote-debugging-port='+debug,'--user-data-dir='+dir,'about:blank'],{windowsHide:true,stdio:'ignore'});
  let ws;
  try {
    let url;
    for (let i=0;i<175&&!url;i++) {
      try {url=(await(await fetch('http://127.0.0.1:'+debug+'/json/version',{signal:AbortSignal.timeout(900)})).json()).webSocketDebuggerUrl;}
      catch {await sleep(80);}
    }
    assert.ok(url,'local headless Chrome');
    let i=0; const pending=new Map();
    ws=new WebSocket(url);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
    ws.onmessage=event=>{const packet=JSON.parse(event.data), cb=pending.get(packet.id);if(cb){pending.delete(packet.id);cb(packet);}};
    const rpc=async(method,params={},sessionId)=>{
      const id=++i;
      const ret=await new Promise((r,j)=>{const t=setTimeout(()=>j(Error(method+' timed out')),18000);
        pending.set(id,result=>{clearTimeout(t);r(result);});ws.send(JSON.stringify({id,method,params,sessionId}));});
      if(ret.error)throw Error(JSON.stringify(ret.error));return ret.result;
    };
    let healthy=false;
    for(let i=0;i<80&&!healthy;i++){try{healthy=(await fetch(base+'/health',{signal:AbortSignal.timeout(900)})).ok;}catch{}if(!healthy)await sleep(90);}
    assert.ok(healthy,'local authority server healthy');
    const calibrate = async () => {
      const {browserContextId}=await rpc('Target.createBrowserContext');
      const {targetId}=await rpc('Target.createTarget',{url:'about:blank',browserContextId});
      const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});
      const call=(method,params={})=>rpc(method,params,sessionId);
      await call('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/128.0 MicroMessenger/8.0.68'});
      await call('Emulation.setDeviceMetricsOverride',{width:844,height:390,mobile:true,deviceScaleFactor:2});
      await call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
      const run=async expression=>{const q=await call('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
        if(q.exceptionDetails)throw Error(q.exceptionDetails.exception?.description||q.exceptionDetails.text);return q.result.value;};
      const wait=async (q,ms=22000)=>{const end=Date.now()+ms;
        while(Date.now()<end){const v=await run(q).catch(()=>null);if(v)return v;await sleep(35);}throw Error('waiting for '+q);};
      const coord=async sel=>{
        const q=JSON.stringify(sel);
        await wait('document.querySelector('+q+')?.getClientRects().length');
        return run('(()=>{let q=document.querySelector('+q+').getBoundingClientRect();return {x:q.x+q.width/2,y:q.y+q.height/2};})()');
      };
      const touch=(type,points)=>call('Input.dispatchTouchEvent',{type,touchPoints:points});
      const tap=async(sel)=>{const pt=await coord(sel);await touch('touchStart',[{...pt,id:1}]);await touch('touchEnd',[]);};
      return {call,run,wait,coord,tap,touch,close:()=>rpc('Target.disposeBrowserContext',{browserContextId})};
    };
    const result=[];
    for(const [charId,slots,alt] of [['duo',[2],false],['office',[2,3],true],['girl',[1],false]]) {
      const tab=await calibrate();
      const {call,run,wait,coord,tap,touch}=tab;
      const [width,height]={duo:[320,568],office:[667,320],girl:[568,320]}[charId];
      await call('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
      if(charId!=='girl') {
        await call('Page.enable');
        await call('Page.addScriptToEvaluateOnNewDocument',{source:charId==='duo'
          ? "Object.defineProperty(window,'localStorage',{get(){throw new DOMException('blocked','SecurityError')}})"
          : "Storage.prototype.setItem=function(){throw new DOMException('full','QuotaExceededError')}"});
      }
      await call('Page.navigate',{url:base+'/?debug=1&stage=harbor'});
      await wait("document.querySelector('.lobby [data-a=solo]')");
      await tap('.lobby [data-a=solo]');
      await wait("document.querySelector('.select [data-a=confirm]')");
      await run("Promise.all(document.querySelector('.select').getAnimations().map(a=>a.finished)).then(()=>true)");
      const unreachable=await run(`[...document.querySelectorAll('.select button,.select select')].filter(el=>{
        const r=el.getBoundingClientRect();
        return r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight ||
          !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }).map(el=>el.dataset.id||el.dataset.a||el.tagName)`);
      assert.deepEqual(unreachable,[], 'touch targets at '+width+'x'+height);
      await tap('.select .c-card[data-id='+charId+']');
      await wait("__fb.app.charId==='"+charId+"' && !__fb.app.battle");
      await call('Emulation.setDeviceMetricsOverride',{width:844,height:390,mobile:true,deviceScaleFactor:2});
      await wait("innerWidth===844 && !document.body.classList.contains('force-landscape')");
      await tap('.select [data-a=skill-guide]');
      const guides=await run("[...document.querySelectorAll('.skill-guide-grid article')].map(x=>x.textContent)");
      assert.equal(guides.length,4);
      assert.ok(guides.every(g=>g.includes('点按')));
      assert.equal(guides.filter(g=>g.includes('拖动选择')||g.includes('拖动定方向')).length, charId==='duo'?1:charId==='office'?2:0);
      await tap('.skill-guide-card > header button');
      if(alt) {
        await tap('.select [data-a=loadout]');
        await tap('[data-loadout-slot="3"]');
        await tap('.loadout-option input[value=alt]');
        assert.ok(await run("(()=>{const b=document.querySelector('.loadout-apply'),r=b.getBoundingClientRect();return r.bottom<=innerHeight && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===b;})()"),
          'the apply button must fit on a landscape phone and receive touches');
        await tap('[data-loadout-action=apply]');
        await wait("!document.querySelector('.loadout-panel')");
      }
      await run("(()=>{const e=document.querySelector('.practice-bot-picker select');e.value='stationary';e.dispatchEvent(new Event('change',{bubbles:true}));return true;})()");
      await tap('.select [data-a=confirm]');
      await wait("__fb.app.battle?.latest?.phase==='fight' && __fb.app.battle.input.enabled",50000);
      await run("(()=>{const b=__fb.app.battle, i=b.input;window.__skillTrace={frames:[],events:[],snapshots:[]};"
        +"const frame=i.buildFrame.bind(i);i.buildFrame=(n)=>{const f=frame(n);if(f.s1||f.s2||f.s3)__skillTrace.frames.push(f);return f;};"
        +"const events=b.consumeEvents.bind(b);b.consumeEvents=e=>{__skillTrace.events.push(...e.map(a=>({...a})));return events(e);};"
        +"let seen=0;const collect=()=>{const s=b.latest;if(s&&s.tick!==seen){seen=s.tick;if(s.projs.length||s.zones.length)__skillTrace.snapshots.push({p:s.projs,z:s.zones});}requestAnimationFrame(collect);};"
        +"requestAnimationFrame(collect);return true;})()");
      for (const slot of slots) {
        const key='s'+slot;
        const button=await coord('#controls-root [data-a='+key+']');
        await wait("document.querySelector('#controls-root [data-a="+key+"]')?.getAttribute('aria-disabled')==='false'");
        const previewExpected=charId!=='girl';
        const seek=await run("(()=>{const i=__fb.app.battle.input,o=i.casterPosition;const opts=[];for(let x=220;x<=530;x+=36)for(let y=116;y<=263;y+=23){const p=i.screenToGround(x,y);if(p){const d=Math.hypot(p.x-o.x,p.z-o.z);opts.push({x,y,d});}}return opts.filter(p=>p.y>120&&p.y<250).sort((a,b)=>Math.abs(5.3-a.d)-Math.abs(5.3-b.d))[0];})()");
        assert.ok(seek && seek.d>.5);
        const saved=await run('__skillTrace.frames.length');
        await touch('touchStart',[{...button,id:2}]);
        await touch('touchMove',[{x:seek.x,y:seek.y,id:2}]);
        if(previewExpected) await wait("document.querySelector('.aim-reticle').classList.contains('show')");
        else await sleep(140);
        const preview=await run("(()=>{const i=__fb.app.battle.input, marker=document.querySelector('.aim-reticle'),hit=i.aim&&i.aimPoint(i.aim);return {show:marker.classList.contains('show'),line:document.querySelector('.aim-line').classList.contains('show'),mode:marker.dataset.aimMode,aftershock:marker.classList.contains(\"aim-aftershock\"),ratio:marker.style.getPropertyValue(\"--aftershock-scale\"),center:hit&&[hit.x,hit.z]};})()");
        assert.equal(preview.show,previewExpected);
        assert.equal(preview.line,charId==='duo');
        assert.equal(preview.aftershock,charId==='office'&&slot===3);
        if(preview.aftershock) assert.ok(Math.abs(Number(preview.ratio)-1.46/1.24)<1e-8);
        await touch('touchEnd',[]);
        await wait('__skillTrace.frames.length>='+String(saved+1));
        const cast=await wait("(()=>{const b=__fb.app.battle;return __skillTrace.events.find(e=>e.t==='cast'&&e.src===b.localId&&e.skill==='"+
          charId+'_s'+slot+"');})()");
        const f=await run('__skillTrace.frames['+saved+']');
        assert.equal(f[key],true);
        if(!previewExpected) assert.deepEqual([f.aimX,f.aimZ],[null,null]);
        else {
          assert.ok(Math.hypot(f.aimX-preview.center[0],f.aimZ-preview.center[1])<.30,'visual was cast at same point');
          assert.ok(Math.hypot(f.aimX-cast.aimX,f.aimZ-cast.aimZ)<.02,'server endpoint is the shown input');
        }
        let effect=null;
        if(charId==='office'&&slot===2) {
          effect=await wait("(()=>{const id=__fb.app.battle.localId;return __skillTrace.snapshots.flatMap(s=>s.z).find(z=>z.owner===id);})()");
          assert.ok(Math.hypot(effect.x-cast.aimX,effect.z-cast.aimZ)<.02);
        }
        if(charId==='office'&&slot===3) {
          const flight=await wait("(()=>{const id=__fb.app.battle.localId;return __skillTrace.snapshots.flatMap(s=>s.p).find(p=>p.owner===id&&p.landingX!==undefined);})()");
          assert.equal(flight.mechanic,'lob-aftershock');
          assert.ok(Math.hypot(flight.landingX-cast.aimX,flight.landingZ-cast.aimZ)<.02);
          effect=await wait("(()=>{const b=__fb.app.battle;return __skillTrace.events.find(e=>e.t==='boom'&&e.kind==='coffee');})()");
          assert.ok(Math.hypot(effect.x-cast.aimX,effect.z-cast.aimZ)<.02,'lob arrives at its telegraph instead of faking a ground hit');
        }
        if(charId==='duo') effect=await wait("(()=>{const id=__fb.app.battle.localId;return __skillTrace.snapshots.flatMap(s=>s.p).find(p=>p.owner===id&&p.kind==='cat');})()");
        result.push({charId,slot,variant:alt&&slot===3?'alt':'base',preview,received:[f.aimX,f.aimZ],cast:[cast.aimX,cast.aimZ],effectType:effect?.kind??null});
        await sleep(600);
      }
      await tab.close();
    }
    await fs.writeFile(path.join(os.tmpdir(),'fb-skill-targeting-normal-browser.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result,null,2));
  } finally {
    try{ws?.close();}catch{}
    chrome.kill();srv.kill();
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
