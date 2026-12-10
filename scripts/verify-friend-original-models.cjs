'use strict';
// Run after npm run build. Both browsers and the synthetic delay stay local.
const assert=require('node:assert/strict'),cp=require('node:child_process'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const portNow=async()=>{const n=net.createServer();await new Promise(r=>n.listen(0,'127.0.0.1',r));const p=n.address().port;await new Promise(r=>n.close(r));return p;};
(async()=>{
const p=await portNow(), base='http://fluffy.test:'+p;
const server=cp.spawn(process.execPath,['dist-server/server/index.js'],{env:{...process.env,PORT:''+p,HOST:'127.0.0.1'},windowsHide:true,stdio:'ignore'});
const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'fluffy-room-models-test-'));
const chrome=cp.spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ['--headless=new','--disable-extensions','--remote-debugging-port=0','--host-resolver-rules=MAP fluffy.test 127.0.0.1','--no-proxy-server','--user-data-dir='+dir,'--use-angle=swiftshader','--enable-unsafe-swiftshader','about:blank'],
  {windowsHide:true,stdio:'ignore'});
let socket;
try{
 let address;for(let i=0;i<150;i++){try{address=(await fs.readFile(path.join(dir,'DevToolsActivePort'),'utf8')).trim().split(/\r?\n/);break}catch{}await sleep(60)} assert.ok(address);
 socket=new WebSocket('ws://127.0.0.1:'+address[0]+address[1]); await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j;});
 let id=0;const pending=new Map(), events=[];
 socket.onmessage=e=>{const f=JSON.parse(e.data);if(f.id&&pending.has(f.id)){pending.get(f.id)(f);pending.delete(f.id)}else if(f.method)events.push(f)};
 const rpc=async(m,params={},sessionId)=>{const q=await new Promise((r,j)=>{const n=++id,t=setTimeout(()=>j(Error('CDP '+m)),13000);pending.set(n,q=>{clearTimeout(t);r(q)});socket.send(JSON.stringify({id:n,method:m,params,sessionId}));});if(q.error)throw Error(q.error.message);return q.result};
 const create=async (held)=>{
 const {browserContextId}=await rpc('Target.createBrowserContext');
 const {targetId}=await rpc('Target.createTarget',{url:'about:blank',browserContextId});
 const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});
 const call=(m,args)=>rpc(m,args,sessionId);
 await call('Network.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/128.0 MicroMessenger/8.0.68'});
 await call('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:2,mobile:true});
 await call('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:2});
 if(held.length) await call('Fetch.enable',{patterns:held.map(part=>({urlPattern:'*rigged_'+part+'.glb*',requestStage:'Request'}))});
 const run=async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 const wait=async (q,ms=25000)=>{const end=Date.now()+ms;while(Date.now()<end){const v=await run(q).catch(()=>null);if(v)return v;await sleep(40)}throw Error('wait '+q+' buttons '+JSON.stringify(await run('Array.from(document.querySelectorAll("button")).slice(0,15).map(b=>b.innerText)')));};
 const tap=async sel=>{const s=JSON.stringify(sel);await wait('document.querySelector('+s+')?.getClientRects().length');await run('document.querySelector('+s+').scrollIntoView({block:"nearest"})');const xy=await run('(()=>{const r=document.querySelector('+s+').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
 await call('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...xy,id:1}]});await call('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});};
 const navigate=(url)=>call('Page.navigate',{url});
 const drop=()=>rpc('Target.disposeBrowserContext',{browserContextId});
 return {wait,run,tap,navigate,drop,call,sessionId};
 };
 let hc;for(let i=0;i<40&&!hc;i++){try{hc=await(await fetch('http://127.0.0.1:'+p+'/version')).json()}catch{}await sleep(70)}assert.equal(hc.version,JSON.parse(await fs.readFile('package.json','utf8')).version);

 const evidence=[];
 const roomPlan=g=>g.run('__fb.app.room?.modelPreparation');
 const waitPlan=(g,condition)=>g.wait("(()=>{const p=__fb.app.room?.modelPreparation;return p && ("+condition+") && p})()");
 const roomButton=(g,k)=>g.tap('.room-panel [data-a='+k+']');
 const visibleFight=g=>g.wait("__fb.app.battle?.latest?.phase==='fight'");
 const charCard=(g,c)=>g.tap('.select .c-card[data-id='+c+']');
 const countPaused=(g,model,skip=0)=>events.slice(skip).filter(x=>x.sessionId===g.sessionId&&x.method==='Fetch.requestPaused'&&x.params.request.url.includes('rigged_'+model));
 const releaseKey=async(g,model,skip=0)=>{
   for(let i=0;i<60&&!countPaused(g,model,skip).length;i++)await sleep(40);
   const waits=countPaused(g,model,skip);assert.ok(waits.length,model+' actually held');
   for(const wait of waits)await g.call('Fetch.continueRequest',{requestId:wait.params.requestId});
 };
 const readFight=g=>g.run("(()=>{const b=__fb.app.battle,p=b.getLocalPlayer(),view=b.views.get(b.localId);return {phase:b.latest.phase,tick:b.latest.tick,char:p.charId,originals:[...__fb.assets.models.keys()].sort(),body:view.body.children.length,allBodies:[...b.views.values()].map(v=>[v.charId,v.body.children.length,v.models.every(m=>!m.group.userData.standby)]),move:b.input.enabled,start:__fb.app.battleStart.startAt,seed:__fb.app.battleStart.seed,notice:document.querySelector('#model-load-label')?.textContent,x:p.x,z:p.z}})()");
 const openTwo=async labels=>{
   const host=await create([]);
   await host.navigate(base+'/?debug=1');
   await host.wait("__fb.app.net.status==='online' && document.querySelector('.lobby [data-a=friend]')");
   await host.tap('.lobby [data-a=friend]');await host.tap('.select [data-a=confirm]');
   const code=await host.wait('document.querySelector(".room-panel .code-block b")?.textContent');
   assert.match(code,/^\d{4}$/);
   await roomButton(host,'invite');
   await host.wait("document.querySelector('.room-invite-card figure') && !document.querySelector('.room-invite-card figure').hidden");
   const share=await host.run("({preview:document.querySelector('.room-invite-card textarea')?.value,qr:document.querySelector('.room-invite-card canvas')?.width,caption:document.querySelector('#room-invite-wechat-steps')?.textContent})");
   assert.ok(share.preview.includes('room='+code)&&!share.preview.includes('debug')&&share.caption.includes('转发给朋友')&&share.qr>0);
   const guest=await create(labels);
   const link=share.preview.split(String.fromCharCode(10)).map(v=>v.trim()).find(v=>v.startsWith(base));
   assert.ok(link);
   await guest.navigate(link+'&debug=1&auto=battle');
   await guest.wait("__fb.app.net.status==='online' && document.querySelector('.select [data-a=confirm]')");
   await charCard(guest,'office');await guest.tap('.select [data-a=confirm]');
   await host.wait('__fb.app.room.players.length===2');
   await guest.wait('__fb.app.room?.players.length===2');
   await host.tap('.room-invite-card [data-invite=close]');
   await host.wait('__fb.assets.models.size===4');
   await waitPlan(host,"p.characters.join(',')==='duo,office'");
   return {host,guest,code,link};
 };
 const startWhileGuestMissing=async(host,guest)=>{
   const label=await host.wait("document.querySelector('.room-model-state')?.textContent.includes('正在加载')");
   assert.equal(label,true);
   for(let i=0;i<2;i++){
     await roomButton(host,'start');
     await host.wait("document.querySelector('#toast')?.textContent.includes('原版角色还在加载')");
   }
   await sleep(650);
   assert.deepEqual(await host.run("[!!__fb.app.battle,__fb.app.room.phase]"),[false,'select']);
   assert.deepEqual(await guest.run("[!!__fb.app.battle,__fb.app.room.phase]"),[false,'select']);
 };
 if(process.argv[2]==='unused'){
   const {host,guest}=await openTwo(['street_girl']);
   await waitPlan(host,'p.waiting.length===0');
   await guest.wait("__fb.assets.models.size===3 && !__fb.assets.models.has('girl')");
   await roomButton(guest,'ready');
   await host.wait("__fb.app.room.players.some(p=>p.id!==__fb.app.room.selfId && p.ready)");
   assert.ok(!await guest.run("__fb.assets.models.has('girl')"),'the unneeded original is unavailable regardless of background request timing');
   await roomButton(host,'start');
   await Promise.all([visibleFight(host),visibleFight(guest)]);
   const info=await readFight(guest);
   assert.deepEqual(info.originals,['cat','dog','office']);
   assert.ok(info.body>0 && info.move && info.allBodies.every(([,count,original])=>count>0&&original));
   evidence.push({case:'unused original stayed stalled through start; two fixed characters visible',...info});
   await host.drop();await guest.drop();
 }else if(process.argv[2]==='vacancies'){
   const {host,guest}=await openTwo([]);
   const together=await waitPlan(host,'p.waiting.length===0');
   await roomButton(guest,'leave');
   const empty=await host.wait("(()=>{const r=__fb.app.room;return r.players.length===1 && r.modelPreparation})()");
   assert.notEqual(empty.ticket,together.ticket);
   assert.equal(empty.characters.length,3);
   await host.tap('.room-panel [data-size="3"]');
   await host.wait("__fb.app.room.maxPlayers===3");
   await roomButton(host,'bot');await host.wait("__fb.app.room.players.length===2");
   const oneBot=await roomPlan(host);
   assert.equal(oneBot.characters.length,3);
   await roomButton(host,'bot');await host.wait("__fb.app.room.players.length===3");
   const fixed=await host.run("(()=>{const r=__fb.app.room;return {characters:r.players.map(p=>p.charId),plan:r.modelPreparation}})()");
   assert.deepEqual(fixed.plan.characters,[...new Set(fixed.characters)]);
   await host.tap('.room-panel [data-size="2"]');
   await host.wait("__fb.app.room.maxPlayers===2 && __fb.app.room.players.length===2");
   const resized=await waitPlan(host,'p.waiting.length===0');
   assert.notEqual(resized.ticket,fixed.plan.ticket);
   await roomButton(host,'start');await visibleFight(host);
   const info=await readFight(host);
   assert.ok(info.move&&info.allBodies.every(([,count,original])=>count>0&&original));
   evidence.push({case:'left, third vacant seat, fixed bots, shrink and start',roomCharacters:resized.characters,...info});
   await host.drop();await guest.drop();
 }else if(process.argv[2]==='drop'){
   const {host,guest}=await openTwo(['office_cat']);
   await startWhileGuestMissing(host,guest);
   const before=await roomPlan(host);
   await guest.drop();
   const hint=await host.wait("(()=>{const t=document.querySelector('.room-model-state')?.textContent;return t?.includes('已掉线')&&t.includes('人机暂代')&&t})()");
   const after=await waitPlan(host,'p.waiting.length===0');
   assert.notEqual(after.ticket,before.ticket);
   await roomButton(host,'start');await visibleFight(host);
   const info=await readFight(host);
   const offline=await host.run("__fb.app.room.players.find(p=>p.id!==__fb.app.room.selfId&&!p.online)");
   assert.equal(offline.charId,'office');
   assert.ok(info.move&&info.allBodies.every(([,count,original])=>count>0&&original));
   evidence.push({case:'same missing guest blocked until genuine socket loss; then temporary AI with selected character',hint,...info});
   await host.drop();
 }else if(process.argv[2]==='solo'){
   const solo=await create(['office_cat','street_girl']);
   await solo.navigate(base+'/?debug=1');
   await solo.tap('.lobby [data-a=solo]');await charCard(solo,'office');
   await solo.tap('.select [data-a=confirm]');
   await solo.wait("document.querySelector('#toast')?.textContent.includes('角色模型正在加载')");
   assert.equal(await solo.run('!!__fb.app.battle'),false);
   await releaseKey(solo,'office_cat');
   await solo.wait("__fb.assets.models.has('office') && __fb.assets.models.has('cat') && __fb.assets.models.has('dog')");
   await solo.tap('.select [data-a=confirm]');await visibleFight(solo);
   const info=await readFight(solo);
   assert.deepEqual(info.originals,['cat','dog','office']);
   assert.ok(info.body>0&&info.move);
   evidence.push({case:'solo unaffected, original office required, unused girl still held',...info});
   await solo.drop();
 }else{
   const {host,guest,code,link}=await openTwo(['office_cat','street_girl']);
   await startWhileGuestMissing(host,guest);
   await releaseKey(guest,'office_cat');
   await waitPlan(host,'p.waiting.length===0');
   await roomButton(guest,'ready');
   await host.wait("__fb.app.room.players.some(p=>p.id!==__fb.app.room.selfId && p.ready)");
   const old=await roomPlan(host);
   await guest.tap('.room-panel [data-pick=girl]');
   const next=await waitPlan(host,"p.characters.join(',')==='duo,girl'");
   assert.notEqual(next.ticket,old.ticket);
   // An old receipt sent by the same live guest after the character change cannot grant readiness.
   await guest.run("__fb.app.net.reportOriginalModels("+JSON.stringify(old.ticket)+",['duo','girl']);true");
   await startWhileGuestMissing(host,guest);
   const nBefore=events.length;
   await guest.call('Network.setCacheDisabled',{cacheDisabled:true});
   await guest.navigate(link+'&debug=1&case=before-start-reconnect');
   await guest.wait("__fb.app.net.status==='online' && __fb.app.room?.phase==='select' && __fb.app.room.modelPreparation");
   const after=await host.wait("(()=>{const r=__fb.app.room,p=r.modelPreparation,v=r.players.find(p=>p.id!==r.selfId);return p.ticket!=="+JSON.stringify(next.ticket)+" && v.online&& p.waiting.includes(v.id)&&p})()");
   await startWhileGuestMissing(host,guest);
   await releaseKey(guest,'street_girl',nBefore);
   await waitPlan(host,'p.waiting.length===0');
   await roomButton(host,'start');
   await Promise.all([visibleFight(host),visibleFight(guest)]);
   const opened=await readFight(guest);
   assert.ok(opened.move&&opened.allBodies.every(([,count,original])=>count>0&&original));
   assert.deepEqual(opened.originals,['cat','dog','girl']);
   evidence.push({case:'held current member rejected repeated start, stale pick report and reconnect; same existing room starts after load',...opened,roomUnchanged:code===await host.run('__fb.app.room.code'),beforeStartNewTicket:after.ticket!==next.ticket});
   const beforeReloadEvent=events.length;
   await guest.navigate(base+'/?debug=1&case=ongoing-cold-reconnect');
   await visibleFight(guest);
   const frozenInput=await readFight(guest);
   assert.equal(frozenInput.seed,opened.seed);
   assert.equal(frozenInput.start,opened.start);
   assert.equal(frozenInput.move,false);
   assert.equal(frozenInput.body,0);
   assert.ok(!frozenInput.originals.includes('girl'));
   await guest.wait('__fb.app.battle.latest.tick>'+String(frozenInput.tick+4));
   await releaseKey(guest,'street_girl',beforeReloadEvent);
   await guest.wait("(()=>{const b=__fb.app.battle,v=b.views.get(b.localId);return b.input.enabled&&v.body.children.length>0})()");
   const restored=await readFight(guest);
   assert.ok(restored.tick>frozenInput.tick&&restored.move&&restored.seed===opened.seed);
   const anchor=await guest.run("(()=>{const r=document.querySelector('.stick-zone').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,id:1}})()");
   await guest.call('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[anchor]});
   await guest.call('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{...anchor,y:anchor.y+35}]});
   await guest.wait("Math.abs(__fb.app.battle.getLocalPlayer().z-("+JSON.stringify(restored.z)+"))>.1");
   await guest.call('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   evidence.push({case:'ongoing round reconnect held input then original character playable, same running match',frozenInput,restored});
   await host.drop();await guest.drop();
 }
 console.log('FRIEND_ORIGINALS_READY',JSON.stringify(evidence));
 await fs.writeFile(path.join(os.tmpdir(),'fluffy-room-models-proof-'+(process.argv[2]||'switch')+'.json'),JSON.stringify(evidence,null,2));

 }finally{try{socket?.close()}catch{};chrome.kill();server.kill()}
})().catch(e=>{console.error(e);process.exitCode=1});
