'use strict';
// Private loopback fixture: production browser bundle, real room server, two browsers with ordered delay only on one receiver.
const cp=require('node:child_process'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net'),assert=require('node:assert/strict');
const {pathToFileURL}=require('node:url');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const free=async()=>{const n=net.createServer();await new Promise(r=>n.listen(0,'127.0.0.1',r));const p=n.address().port;await new Promise(r=>n.close(r));return p};
(async()=>{
const [port,backend,debug]=await Promise.all([free(),free(),free()]);
const base='http://127.0.0.1:'+port;
const outDir=path.resolve(process.argv[2]||'dist');
const sv=cp.spawn(process.execPath,['dist-server/server/index.js'],{env:{...process.env,PORT:String(backend),HOST:'127.0.0.1'},windowsHide:true,stdio:'ignore'});
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'fb-192-two-client-'));
const chrome=cp.spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
 ['--headless=new','--disable-background-networking','--disable-extensions','--disable-renderer-backgrounding','--disable-background-timer-throttling',
 '--disable-backgrounding-occluded-windows','--remote-debugging-port='+debug,'--user-data-dir='+profile,'--window-size=844,390','about:blank'],
 {windowsHide:true,stdio:'ignore'});
let preview,socket;
try{
 const vite=await import(pathToFileURL(path.resolve('node_modules/vite/dist/node/index.js')));
 preview=await vite.preview({configFile:false,build:{outDir},logLevel:'error',preview:{host:'127.0.0.1',port,strictPort:true,
  proxy:{'/ws':{target:'ws://127.0.0.1:'+backend,ws:true},'/health':'http://127.0.0.1:'+backend}}});
 let link;
 for(let j=0;j<130&&!link;j++){try{link=(await (await fetch('http://127.0.0.1:'+debug+'/json/version')).json()).webSocketDebuggerUrl}catch{await sleep(50)}}
 assert.ok(link,'Chrome CDP URL');
 socket=new WebSocket(link);
 await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j});
 let seq=0;const waiting=new Map();
 socket.onmessage=e=>{const a=JSON.parse(e.data);if(a.id&&waiting.has(a.id)){waiting.get(a.id)(a);waiting.delete(a.id)}};
 const rpc=async(method,params={},sessionId)=>{
   const id=++seq;
   const a=await new Promise((r,j)=>{const expire=setTimeout(()=>j(Error('CDP '+method)),12000);
     waiting.set(id,a=>{clearTimeout(expire);r(a)});socket.send(JSON.stringify({id,method,params,sessionId}));});
   if(a.error)throw Error(a.error.message);return a.result;
 };
 const open=async char=>{
   const {browserContextId}=await rpc('Target.createBrowserContext'),{targetId}=await rpc('Target.createTarget',{url:'about:blank',browserContextId});
   const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});
   const send=(method,params)=>rpc(method,params,sessionId);
   await send('Emulation.setDeviceMetricsOverride',{width:844,height:390,mobile:true,deviceScaleFactor:1});
   await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
   await send('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/128.0 MicroMessenger/8.0.68'});
   await send('Page.navigate',{url:base+'/?debug=1&stage=harbor&char='+char});
   const run=async expression=>{const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
     if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;};
   const wait=async expression=>{for(let j=0;j<500;j++){try{const out=await run(expression);if(out)return out;}catch{}await sleep(30)}
     throw Error('timeout '+expression+' '+JSON.stringify(await run("Array.from(document.querySelectorAll('button')).slice(0,20).map(b=>b.textContent.trim())")))};
   const tap=async sel=>{
     await wait('document.querySelector('+JSON.stringify(sel)+')?.getClientRects().length');
     const p=await run("(()=>{const r=document.querySelector("+JSON.stringify(sel)+").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id:1}})()");
     await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[p]});
     await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   };
   const key=(type,k)=>send('Input.dispatchKeyEvent',{type,key:k,code:'Key'+k.toUpperCase(),windowsVirtualKeyCode:k.toUpperCase().charCodeAt(0),nativeVirtualKeyCode:k.toUpperCase().charCodeAt(0)});
   return {targetId,sessionId,run,wait,tap,send,key};
 };
 const A=await open('duo');
 await A.wait('__fb.app.net.status==="online" && __fb.assets.models.size===4');
 await A.tap('.lobby [data-a=friend]');await A.tap('.select [data-a=confirm]');
 const code=await A.wait("document.querySelector('[data-room-code]')?.dataset.roomCode");
 const B=await open('girl');
 await B.wait('__fb.app.net.status==="online" && __fb.assets.models.size===4');
 await B.tap('.lobby .join-row input');await B.send('Input.insertText',{text:code});
 await B.tap('.lobby [data-a=join]');await B.tap('.select [data-a=confirm]');
 await B.wait('__fb.app.room?.players.length===2');
 await B.tap('.room-actions [data-a=ready]');
 await A.send('Page.bringToFront');
 await A.tap('.room-actions [data-a=ready]');
 await A.wait('__fb.app.room?.players.every(x=>x.ready)');
 await A.tap('.room-actions [data-a=start]');
 const live="__fb.app.battle?.latest?.phase==='fight' && __fb.app.battle.latest.players.length===2";
 await A.wait(live);await B.wait(live);
 const guestId=await B.run('__fb.app.battle.localId');
 const hostId=await A.run('__fb.app.battle.localId');
 assert.notEqual(hostId,guestId);
 const pos=await B.run("(()=>{const p=__fb.app.battle.getLocalPlayer();return {id:p.id, x:p.x,z:p.z,mode:__fb.app.session.constructor.name}})()");
 // Keep the receiver on a parallel lane. Otherwise the last timing-dependent
 // samples can hit the receiver's collision radius and legitimately modify X
 // after interpolation; this fixture is measuring interpolation, not contact.
 await A.key('keyDown','s');
 try {
   await A.wait("__fb.app.battle.getLocalPlayer().z > "+(pos.z+1.65));
 } finally {
   await A.key('keyUp','s');
 }
 const install=(guestId)=>{
  const b=__fb.app.battle,a=__fb.app;
  const test=window.__remoteTest={frames:[],arrivals:[],recv:[],mode:'steady',start:performance.now(),until:Infinity,lastDue:0};
  b.sfx.enabled=false;a.renderBudget.observe=()=>false;
  const orig=b.onSnapshot.bind(b), sample=b.sampleAt.bind(b);
  b.onSnapshot=(s,...rest)=>{
    const now=performance.now(), id=s.tick%9, pass=(test.mode==='loss'&&id===3)?false:true;
    test.recv.push({tick:s.tick,at:now,pass});
    if(!pass)return;
    const lag=test.mode==='steady'?0:[0,4,78,49,17,0,3,14,2][id];
    test.lastDue=Math.max(test.lastDue+.3,now+lag);
    const due=test.lastDue;
    setTimeout(()=>{
      const m=s.players.find(p=>p.id===guestId);
      if(m)test.arrivals.push({tick:s.tick,at:performance.now(),x:m.x,z:m.z,action:m.action,hp:m.hp,blink:s.events.find(e=>e.t==='utility'&&e.src===guestId&&e.utilityId==='blink')??null});
      orig(s,...rest);
    },Math.max(0,due-now));
  };
  const update=b.updateViews.bind(b);
  b.updateViews=(...args)=>{
    const f=update(...args); const remote=b.views.get(guestId);
    if(test.frame&&remote){
      test.frames.push({...test.frame,x:remote.root.position.x,z:remote.root.position.z});
      test.frame=null;
    }
    return f;
  };
  b.sampleAt=(t,id,tick)=>{
    const f=sample(t,id,tick);
    if(id===guestId&&tick!==undefined&&f){
      const old=sample(t,id,undefined);
      if(old)test.frame={now:t+.07,tick,latest:b.latest.tick,computed:f.x,legacy:old.x, legacyZ:old.z, action:f.action, visible:b.views.get(id)?.root.visible};
    }
    return f;
  };
 };
 await A.run('('+install.toString()+')('+JSON.stringify(guestId)+')');
 await sleep(600);
 await A.run("(__remoteTest.mode='loss', __remoteTest.mark=performance.now(),true)");
 const key=pos.x<0?'d':'a';
 await B.key('keyDown',key);
 await sleep(2760);
 await B.key('keyUp',key);
 await sleep(250);
 const result=await A.run('__remoteTest');
 const selected=result.frames.filter(x=>x.now*1000>=result.mark+560 && x.now*1000<result.mark+2610);
 assert.ok(selected.length>45,'enough foreground draws, got '+selected.length);
 assert.ok(selected.every(x=>x.tick<=x.latest+1e-8&&Math.abs(x.x-x.computed)<.002&&x.visible));
 const play=result.arrivals.filter(x=>x.at>=result.mark+520&&x.at<=result.mark+2580);
 const v=Math.abs((play.at(-1).x-play[0].x)/(play.at(-1).tick-play[0].tick)*30);
 assert.ok(v>1&&v<10,'authoritative movement was present');
 const measure=x=>{
  const speed=selected.slice(1).map((b,i)=>Math.abs(b[x]-selected[i][x])/((b.now-selected[i].now)*v));
  return {rms:Math.sqrt(speed.reduce((t,a)=>t+(a-1)**2,0)/speed.length),hold:speed.filter(s=>s<.05).length,
    fast:speed.filter(s=>s>1.6).length,peak:Math.max(...speed)};
 };
 const summary={route:'two-browser normal private room join/ready/start',hostId,guestId,stage:'harbor',frames:selected.length,authorityMps:v,
   rawPackets:result.recv.length,dropped:result.recv.filter(v=>!v.pass).length,accepted:result.arrivals.length,
   old:measure('legacy'),tick:measure('x'),candidateNotAhead:true,visibleMatchesInterpolated:true};
 assert.ok(summary.dropped>0&&summary.tick.rms<summary.old.rms*.85,JSON.stringify(summary));

 await A.run("(__remoteTest.mode='steady',true)");
 await sleep(140);
 await B.key('keyDown','w');await sleep(150);await B.key('keyUp','w');
 await B.wait('__fb.app.battle.getLocalPlayer().utilityReady===true');
 await B.key('keyDown','f');await B.key('keyUp','f');
 const blink=await A.wait("__remoteTest.arrivals.find(x=>x.blink)");
 assert.ok(Math.hypot(blink.blink.x-blink.blink.fromX,blink.blink.z-blink.blink.fromZ)>1);
 const blinkFrame=await A.wait("__remoteTest.frames.find(x=>x.latest>= "+blink.tick+")");
 assert.ok(Math.hypot(blinkFrame.x-blink.x,blinkFrame.z-blink.z)<.32,'receipt frame did not smear the blink');
 assert.ok(Math.hypot(blinkFrame.legacy-blink.x,blinkFrame.legacyZ-blink.z)>.5,'historical frame is behind the actual blink');
 summary.blink={tick:blink.tick,frameAuthorityTick:blinkFrame.latest,firstRenderedDistanceM:Math.hypot(blinkFrame.x-blink.x,blinkFrame.z-blink.z),
    legacyDistanceM:Math.hypot(blinkFrame.legacy-blink.x,blinkFrame.legacyZ-blink.z)};
 await A.run('window.__sameBattle=__fb.app.battle;__fb.app.session.ws.close();true');
 await A.wait("__fb.app.net.status==='offline'");
 await sleep(280);
 const heldTick=await A.run('__sameBattle.latest.tick');
 const held=await A.run("(()=>{const b=__sameBattle;const v=[...b.views.values()].find(x=>x.id!==b.localId);return [v.root.position.x,v.root.position.z]})()");
 await sleep(160);
 const heldTick2=await A.run('__sameBattle.latest.tick');
 const held2=await A.run("(()=>{const b=__sameBattle;const v=[...b.views.values()].find(x=>x.id!==b.localId);return [v.root.position.x,v.root.position.z]})()");
 assert.equal(heldTick,heldTick2);
 assert.deepEqual(held,held2);
 await A.wait("__sameBattle===__fb.app.battle && __sameBattle.latest.tick > "+heldTick+" && __sameBattle.remotePlayback.floorTick > "+heldTick);
 summary.reconnect={unchangedDuringDrop:true, sameBattle:true, before:heldTick,
    floor:await A.run('__sameBattle.remotePlayback.floorTick')};
 console.log(JSON.stringify(summary,null,2));
 await fs.writeFile(path.join(os.tmpdir(),'fb-192-room-jitter-proof.json'),JSON.stringify({summary,trace:result}));
}finally{
 if(socket?.readyState===1){try{socket.send(JSON.stringify({id:999999,method:'Browser.close'}));await sleep(120)}catch{}}
 try{socket?.close()}catch{}
 if(!chrome.killed)chrome.kill();
 sv.kill();await preview?.close();
}
})().catch(e=>{console.error(e);process.exitCode=1});
