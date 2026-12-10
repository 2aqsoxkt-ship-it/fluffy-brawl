'use strict';
// Private production build, one real Chrome WebView-equivalent client and two server bots.
const assert=require('node:assert/strict'),cp=require('node:child_process'),net=require('node:net');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const rate=48000, latency=120;
const listen=async s=>{await new Promise(r=>s.listen(0,'127.0.0.1',r));return s.address().port};
const idlePort=async()=>{const s=net.createServer(),p=await listen(s);await new Promise(r=>s.close(r));return p};
const dist=(xs)=>{
  const a=xs.filter(Number.isFinite).sort((a,b)=>a-b);
  const at=q=>a.length?+a[Math.ceil(q*a.length)-1].toFixed(2):null;
  return {n:a.length,p50:at(.5),p95:at(.95),max:at(1)};
};
async function throttle(port) {
  const users=[],state={seen:0,pending:0,peak:0};
  const server=net.createServer(client=>{
    const upstream=net.connect(port,'127.0.0.1');
    const queue=[];let last=performance.now(), credit=0, cursor=0, closed=false;
    client.setNoDelay(true);upstream.setNoDelay(true);
    client.pipe(upstream);
    upstream.on('data',bytes=>{queue.push({bytes,after:performance.now()+latency});state.seen+=bytes.length;
      state.pending+=bytes.length;state.peak=Math.max(state.peak,state.pending);});
    const pulse=setInterval(()=>{
      const now=performance.now();credit=Math.min(rate/20,credit+(now-last)*rate/1000);last=now;
      while(queue[0]&&queue[0].after<=now&&credit>=1&&!client.writableNeedDrain){
        const a=queue[0].bytes, n=Math.min(Math.floor(credit),a.length-cursor);
        client.write(a.subarray(cursor,cursor+n));cursor+=n;credit-=n;state.pending-=n;
        if(cursor===a.length){queue.shift();cursor=0;}
      }
    },9);
    const stop=()=>{if(!closed){closed=true;clearInterval(pulse);client.destroy();upstream.destroy();}};
    users.push(stop);client.once('close',stop).once('error',stop);upstream.once('close',stop).once('error',stop);
  });
  return {port:await listen(server),state,close:()=>{for(const s of users)s();server.close();}};
}

function instrument(){
  const app=__fb.app,b=app.battle,n=app.net,ws=n.ws;
  const stats=window.__appWs={snaps:[],commands:[],inputs:[],frame:[],decoded:[],pings:[],on:true};
  const started=n.sendInput.bind(n);
  n.sendInput=f=>{
    const action=['attack','charge','s1','s2','s3','dodge','ult'].find(key=>f[key]);
    if(stats.on&&action)stats.inputs.push({seq:f.seq,t:performance.now(),action,move:Math.hypot(f.mx,f.mz)});
    return started(f);
  };
  let nested=0;
  const install=b.onSnapshot.bind(b);
  b.onSnapshot=(s,...extra)=>{
    const t=performance.now(), r=install(s,...extra);
    const local=s.players.find(p=>p.id===b.localId);
    if(stats.on)stats.snaps.push({tick:s.tick,at:t,seq:local?.actionSeq,hitstun:local?.hitstun,count:s.players.length,events:s.events.length});
    nested+=performance.now()-t;
    return r;
  };
  const message=ws.onmessage;
  ws.onmessage=e=>{
    nested=0;const t=performance.now();message.call(ws,e);
    if(stats.on&&e.data instanceof ArrayBuffer)stats.decoded.push(Math.max(0,performance.now()-t-nested));
  };
  const paint=app.draw.bind(app);
  app.draw=(...args)=>{const r=paint(...args);if(stats.on)stats.frame.push(args.at(-1));return r;};
  n.on('pong',({ts})=>{if(stats.on)stats.pings.push(Date.now()-ts);});
  return {three:b.latest.players.length,mode:app.preferences.renderMode,websocketExtension:ws.extensions,binaryType:ws.binaryType};
}

(async()=>{
 const backendPath=path.resolve(process.env.FB_WS_APP_BACKEND??'dist-server/server/index.js');
 const outDir=path.resolve(process.argv[2]??'dist'), mode=process.argv[3]??'gzip-v1', output=process.argv[4];
 const [backend,vitePort,debug]=await Promise.all([idlePort(),idlePort(),idlePort()]);
 const sock=await throttle(backend), base='http://fluffy.test:'+vitePort;
 const server=cp.spawn(process.execPath,[backendPath],{windowsHide:true,stdio:'ignore',env:{...process.env,
   HOST:'127.0.0.1',PORT:String(backend),FB_WS_COMPRESSION:'off',FB_WS_APP_COMPRESSION:mode==='gzip-v1'?'on':'off'}});
 const profile=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'fluffy-ws-gzip-browser-'));
 const chrome=cp.spawn(process.env.CHROME_PATH??'C:/Program Files/Google/Chrome/Application/chrome.exe',[
   '--headless=new','--disable-background-networking','--disable-extensions','--no-proxy-server',
   '--host-resolver-rules=MAP fluffy.test 127.0.0.1','--remote-debugging-port='+debug,'--user-data-dir='+profile,'about:blank',
 ],{windowsHide:true,stdio:'ignore'});
 let ws,preview;
 try {
   const vite=await import(pathToFileURL(path.resolve('node_modules/vite/dist/node/index.js')));
   preview=await vite.preview({configFile:false,build:{outDir},logLevel:'silent',preview:{host:'127.0.0.1',
     port:vitePort,strictPort:true,allowedHosts:['fluffy.test'],proxy:{'/ws':{target:'ws://127.0.0.1:'+sock.port,ws:true}}}});
   let link,version;
   for(let i=0;i<90&&(!link||!version);i++){
     try{link=(await(await fetch('http://127.0.0.1:'+debug+'/json/version')).json()).webSocketDebuggerUrl;}catch{}
     try{version=await(await fetch('http://127.0.0.1:'+backend+'/version')).json();}catch{}
     if(!link||!version)await sleep(60);
   }
   assert.ok(link&&version);
   ws=new WebSocket(link);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
   const pending=new Map(), packets=[];let number=0;let telemetryActive=false;
   ws.onmessage=e=>{
     const m=JSON.parse(e.data);
     if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}
     if(m.method==='Network.webSocketFrameReceived'){
       const {opcode,payloadData}=m.params.response;
       if(opcode===2||telemetryActive) packets.push({opcode,bytes:opcode===2?Buffer.from(payloadData,'base64').length:Buffer.byteLength(payloadData)});
     }
   };
   const rpc=async (method,params={},sessionId)=>{
     const id=++number,v=await new Promise((r,j)=>{
       const t=setTimeout(()=>j(Error(method)),14000);pending.set(id,x=>{clearTimeout(t);r(x)});
       ws.send(JSON.stringify({id,method,params,sessionId}));
     });
     if(v.error)throw Error(v.error.message);
     return v.result;
   };
   const {targetId}=await rpc('Target.createTarget',{url:'about:blank'});
   const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});
   const call=(m,p)=>rpc(m,p,sessionId);
   await call('Network.enable',{});
   await call('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/128.0 MicroMessenger/8.0.68'});
   await call('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:2,mobile:true});
   await call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
   const run=async q=>{const r=await call('Runtime.evaluate',{expression:q,awaitPromise:true,returnByValue:true});
     if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value};
   const wait=async(q,ms=18000)=>{const end=Date.now()+ms;while(Date.now()<end){try{const r=await run(q);if(r)return r}catch{}await sleep(33)}throw Error('wait '+q);};
   const center=s=>run('(()=>{const r=document.querySelector('+JSON.stringify(s)+').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
   const touch=(t,points)=>call('Input.dispatchTouchEvent',{type:'touch'+t,touchPoints:points});
   const tap=async s=>{await wait('document.querySelector('+JSON.stringify(s)+')?.getClientRects().length');const p=await center(s);await touch('Start',[{...p,id:0}]);await touch('End',[]);};
   await call('Page.navigate',{url:base+'/?debug=1&stage=harbor&char=duo'});
   await wait("__fb.app.net.status==='online'");
   await tap('.lobby [data-a=friend]');await tap('.select [data-a=confirm]');
   await tap('.room-panel [data-size="3"]');await wait("__fb.app.room?.maxPlayers===3");
   await tap('.room-panel [data-a=bot]');await wait("__fb.app.room?.players.length===2");
   await tap('.room-panel [data-a=bot]');await wait("__fb.app.room?.players.filter(x=>x.bot).length===2");
   await wait("__fb.app.room?.modelPreparation?.waiting.length===0");
   const start=performance.now();
   await tap('.room-panel [data-a=start]');
   await wait("__fb.app.battle?.latest?.phase==='fight' && __fb.app.battle.input.enabled",30000);
   const readyIn=performance.now()-start;
   const details=await run('('+instrument.toString()+')()');
   assert.equal(details.three,3);assert.equal(details.websocketExtension,'');
   const startWire=sock.state.seen;
   const baseStick={...await center('.stick-zone'),id:1};
   telemetryActive=true;
   for(const [index,action] of ['attack','s1','attack','s2','attack','s3','attack'].entries()){
     if(await run('__fb.app.battle.input.stickId===null'))await touch('Start',[baseStick]);
     const held={...baseStick,x:baseStick.x+(index%2===0?21:-21)};
     await touch('Move',[held]);
     await sleep(300);
     const right={...await center('#controls-root [data-a='+action+']'),id:2};
     await touch('Start',[held,right]);
     if(await run('!!__fb.app.battle.input.aim')){right.x-=120;right.y-=60;await touch('Move',[held,right]);}
     await sleep(105);
     await touch('End',[right]);
     await sleep(640);
   }
   await touch('End',[]);
   await sleep(1300);
   telemetryActive=false;
   const a=await run('(__appWs.on=false,__appWs)');
   const frames=packets.filter(x=>x.opcode===2);
   assert.ok(a.snaps.length>50&&a.snaps.every(x=>x.count===3));
   assert.ok(a.inputs.some(x=>x.move>.4),'actual movement and ability touched together');
   assert.ok(a.snaps.some(x=>x.events>0),'live authority events arrived');
   if(mode==='gzip-v1'){
     assert.ok(frames.length>150&&a.decoded.length>100,'real browser consumed application binary frames');
     assert.equal(a.snaps.slice(1).filter((x,i)=>x.tick!==a.snaps[i].tick+1).length,0);
   }else assert.equal(frames.length,0);
   const paired=a.inputs.flatMap(f=>{const snap=a.snaps.find(x=>x.seq===f.seq&&x.at>=f.t);return snap?[snap.at-f.t]:[];});
   if(mode==='gzip-v1')assert.ok(paired.length>=3);
   const result={mode,details,readyIn:Math.round(readyIn),received:a.snaps.length,actionSends:a.inputs.length,
     acknowledged:paired.length,authorityReceiptMs:dist(paired),binaryFrames:frames.length,
     dispatchDecodeCpuMs:dist(a.decoded),submitIntervals:dist(a.frame.slice(1).map((x,i)=>x-a.frame[i])),
     pingMs:dist(a.pings),serverBytes:sock.state.seen-startWire,queuedBytes:sock.state.pending};
   if(mode==='gzip-v1'&&process.env.FB_WS_PROBE_FALLBACK==='1'){
     await run("(()=>{const a=__fb.app;window.__wsRecovery={ws:a.net.ws,token:a.net.token,player:a.net.id,battle:a.battle,tick:a.battle.latest.tick};a.net.ws.onmessage({data:new ArrayBuffer(24)});return true})()");
     await wait("(()=>{const a=__fb.app,p=__wsRecovery;return a.net.status==='online'&&a.net.ws!==p.ws&&a.battle?.latest?.tick>p.tick+2&&a.battle.input.enabled})()",12000);
     result.fallbackAfterMalformedBinary=await run("(()=>{const a=__fb.app,p=__wsRecovery;return {sameToken:a.net.token===p.token,samePlayer:a.net.id===p.player,sameBattle:a.battle===p.battle,plain:a.net.ws.binaryType==='blob',tickAdvanced:a.battle.latest.tick>p.tick};})()");
     assert.ok(Object.values(result.fallbackAfterMalformedBinary).every(Boolean));
   }
   console.log(JSON.stringify(result));
   if(output)await fs.writeFile(output,JSON.stringify(result,null,2));
 }finally{
   if(ws?.readyState===1){try{ws.send(JSON.stringify({id:999999,method:'Browser.close'}));await sleep(125)}catch{}}
   try{ws?.close()}catch{}
   if(!chrome.killed)chrome.kill();server.kill();sock.close();await preview?.close();
 }
})().catch(e=>{console.error(e);process.exitCode=1});
