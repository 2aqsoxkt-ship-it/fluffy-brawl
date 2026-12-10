'use strict';
// Run after npm run build: node scripts/verify-stick-feedback.cjs local TAG
// Samples the computed knob position at Chrome callbacks, not physical display latency.
const assert=require('node:assert/strict'),cp=require('node:child_process'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const free=async()=>{const n=net.createServer();await new Promise(r=>n.listen(0,'127.0.0.1',r));const p=n.address().port;await new Promise(r=>n.close(r));return p};
(async()=>{
const port=await free(),debug=await free(),publicUrl=process.argv[2]==='local'?null:process.argv[2],base=publicUrl||('http://127.0.0.1:'+port);
const sv=publicUrl?null:cp.spawn(process.execPath,['dist-server/server/index.js'],{env:{...process.env,HOST:'127.0.0.1',PORT:String(port)},windowsHide:true,stdio:'ignore'});
const scratch=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'fb-191-pos-feedback-'));
const chrome=cp.spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-background-networking','--disable-extensions','--remote-debugging-port='+debug,'--user-data-dir='+scratch,...(process.argv.includes('--soft') ? ['--use-angle=swiftshader','--enable-unsafe-swiftshader'] : []),'--window-size=844,390','about:blank'],{windowsHide:true,stdio:'ignore'});
let socket;
try {
 let url; for(let i=0;i<150&&!url;i++){try{url=(await(await fetch('http://127.0.0.1:'+debug+'/json/version',{signal:AbortSignal.timeout(1200)})).json()).webSocketDebuggerUrl}catch{await sleep(70)}} assert.ok(url);
 socket=new WebSocket(url); await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j});
 let id=0,sessionId; const pending=new Map();
 socket.onmessage=e=>{const q=JSON.parse(e.data); if(q.id&&pending.has(q.id)){pending.get(q.id)(q);pending.delete(q.id)}};
 const rpc=async(method,params={},root=false)=>{const n=++id; const answer=await new Promise((r,j)=>{const time=setTimeout(()=>j(Error('CDP timeout '+method)),25000);pending.set(n,(v)=>{clearTimeout(time);r(v)});socket.send(JSON.stringify({id:n,method,params,sessionId:root?undefined:sessionId}));});if(answer.error)throw Error(answer.error.message);return answer.result};
 const {targetId}=await rpc('Target.createTarget',{url:'about:blank'},true);
 ({sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true},true));
 await rpc('Emulation.setDeviceMetricsOverride',{width:844,height:390,mobile:true,deviceScaleFactor:2});
 await rpc('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:3});
 const run=async(expression)=>{const q=await rpc('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(q.exceptionDetails)throw Error(q.exceptionDetails.exception?.description||q.exceptionDetails.text);return q.result.value};
 const wait=async(expression,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){try{const v=await run(expression);if(v)return v}catch{}await sleep(40)}throw Error('timeout '+expression)};
 const center=async sel=>{const q=JSON.stringify(sel);await wait('document.querySelector('+q+')?.getClientRects().length');return run('(()=>{const e=document.querySelector('+q+'); const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()')};
 const te=(type,touchPoints)=>rpc('Input.dispatchTouchEvent',{type,touchPoints});
 const click=async sel=>{const p=await center(sel);await te('touchStart',[{...p,id:0}]);await te('touchEnd',[])};
 if(sv)for(let i=0;i<100;i++){try{if((await fetch(base+'/health',{signal:AbortSignal.timeout(1200)})).ok)break}catch{}await sleep(100)}
 await rpc('Page.navigate',{url:base+'/?debug=1&char=office&stage=harbor'});
 await wait('window.__fb?.assets.models.size===4',40000);
 await run('(__fb.app.renderBudget.observe=()=>false,true)'); await click('.lobby [data-a=solo]');
 await run("(()=>{const s=document.querySelector('.practice-bot-picker select');s.value='stationary';s.dispatchEvent(new Event('change',{bubbles:true}));return true})()");
 await click('.select [data-a=confirm]');
 await wait("window.__fb.app.battle?.latest?.phase==='fight'");

const instrument=()=>{
 const input=__fb.app.battle.input,elt=document.querySelector('.stick-knob'),w=window;
 let current=null,done=[],reads={innerWidth:0,innerHeight:0};
 for(const tag of Object.keys(reads)){const own=Object.getOwnPropertyDescriptor(w,tag);if(own?.get&&own.configurable)Object.defineProperty(w,tag,{...own,get(){++reads[tag];return own.get.call(w);}});}
 window.__stickTrial={reads,done,begin:()=>{current=null;done.length=0;reads.innerWidth=reads.innerHeight=0;}};
 window.addEventListener('pointermove',e=>{
   if(e.pointerId!==input.stickId)return;
   const t=input.stickOrigin,dx=e.clientX-t.x,dy=e.clientY-t.y;
   if(Math.hypot(dx,dy)>56)return;
   current={dx,dy,start:performance.now(),t:e.timeStamp,frames:[],gotInput:input.moveVector()};
   done.push(current);
 });
 const paint=()=>{
   if(current&&current.frames.length<16){
     const m=new DOMMatrixReadOnly(getComputedStyle(elt).transform), x=m.m41+28,y=m.m42+28;
     current.frames.push({ms:performance.now()-current.start,x,y,error:Math.hypot(current.dx-x,current.dy-y)});
   }
   requestAnimationFrame(paint);
 };
 requestAnimationFrame(paint);
 return {transition:getComputedStyle(elt).transitionDuration,property:getComputedStyle(elt).transitionProperty,angle:screen.orientation?.angle,point:[w.innerWidth,w.innerHeight],
   observesNativeViewport:['innerWidth','innerHeight'].every(x=>!!Object.getOwnPropertyDescriptor(w,x)?.get)};
};
const init=await run('('+instrument.toString()+')()');
assert.equal(init.observesNativeViewport,true);
const stick=await center('.stick-zone'), sk=await center('#controls-root button[data-a=s1]');
const p={...stick,id:1};
await te('touchStart',[p]);
await run('__stickTrial.begin()');
let held;
for(const [x,y] of [[34,0],[-34,0],[0,34],[0,-34],[34,0],[-34,0],[20,26],[-29,-16]]){
  held={x:p.x+x,y:p.y+y,id:1};
  await te('touchMove',[held]);
  await sleep(90);
}
await te('touchStart',[held,{...sk,id:2}]);
await te('touchMove',[held,{x:462,y:190,id:2}]);
await wait('__fb.app.battle.input.aim?.moved');
for(const [x,y] of [[34,0],[-34,0],[0,34],[0,-34],[34,0],[-34,0],[20,26],[-29,-16]]){
  held={x:p.x+x,y:p.y+y,id:1};
  await te('touchMove',[held,{x:430+x,y:195+y,id:2}]);
  await sleep(75);
}
await te('touchEnd',[{x:460,y:190,id:2}]);await te('touchEnd',[]);
const {done,reads}=await run('__stickTrial');
assert.ok(done.length>=15);
const data=done.map(x=>({instantMag:x.gotInput.mag,samples:x.frames.length,firstFrameError:+x.frames[0].error.toFixed(3),feedbackWithin1PxMs:+(x.frames.find(y=>y.error<1)?.ms??999).toFixed(2)}));
console.log(JSON.stringify({init,reads,data},null,2));
await fs.writeFile(path.join(os.tmpdir(),'fb-191-stick-'+(process.argv[3]||'base')+'.json'),JSON.stringify({init,reads,data,done}));

} finally {try{socket?.close()}catch{}chrome.kill();sv?.kill()}
})().catch(e=>{console.error(e);process.exitCode=1});
