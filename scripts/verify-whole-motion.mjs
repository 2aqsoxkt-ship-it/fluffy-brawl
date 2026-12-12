/** Run with node scripts/verify-whole-motion.mjs [optional report path] [--all-frames]. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const cache=await fs.mkdtemp(path.join(os.tmpdir(),'whole-motion-chrome-'));
const options=process.argv.slice(2);
const dest=path.resolve(options.find(x=>!x.startsWith('--'))??path.join(os.tmpdir(),'fluffy-whole-motion-report.json'));
const chromePath=process.env.CHROME_PATH??(process.platform==='win32'?'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe':'chromium');
const vite=await createServer({configFile:false,logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false,watch:{
  ignored:['**/public/assets/skill-demos/**'],
}},plugins:[{name:'whole-motion-test',configureServer(s){s.middlewares.use('/__whole_motion__',(_req,res)=>{
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset=utf-8><script type=module src="/scripts/whole-motion-sweep.ts"></script>');
});}}]});
let chrome,ws;
try{
  await vite.listen();
  const port=vite.httpServer.address().port;
  chrome=spawn(chromePath,[
    '--headless=new','--no-proxy-server','--enable-unsafe-swiftshader','--disable-extensions',
    '--no-first-run','--disable-background-networking','--disable-renderer-backgrounding',
    '--disable-background-timer-throttling','--remote-debugging-port=0','--window-size=300,180',
    '--user-data-dir='+cache,'about:blank',
  ],{windowsHide:true,stdio:'ignore'});
  let browserError;
  chrome.on('error',e=>browserError=e);
  let info;
  for(let i=0;i<180;i++){if(browserError)throw browserError;
    try{info=(await fs.readFile(path.join(cache,'DevToolsActivePort'),'utf8')).trim().split(/\r?\n/);break;}catch{}
    await sleep(35);
  }
  if(!info)throw Error('Chrome DevTools did not start');
  ws=new WebSocket('ws://127.0.0.1:'+info[0]+info[1]);
  await new Promise((yes,no)=>{ws.onopen=yes;ws.onerror=no;});
  let id=0;const pending=new Map();
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
  const rpc=(method,params={},sessionId)=>new Promise((yes,no)=>{
    const n=++id, timeout=setTimeout(()=>{pending.delete(n);no(Error('DevTools timeout: '+method));},25000);
    pending.set(n,m=>{clearTimeout(timeout);m.error?no(Error(m.error.message)):yes(m.result);});
    ws.send(JSON.stringify({id:n,method,params,sessionId}));
  });
  const {targetId}=await rpc('Target.createTarget',{url:'about:blank'});
  const {sessionId}=await rpc('Target.attachToTarget',{targetId,flatten:true});
  const page=(method,params)=>rpc(method,params,sessionId);
  await page('Page.navigate',{url:'http://127.0.0.1:'+port+'/__whole_motion__'});
  const evalPage=async expression=>{
    const r=await page('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
    return r.result.value;
  };
  let ready=false;
  for(let i=0;i<200;i++){
    if(await evalPage('typeof motionSweep !== "undefined"')){ready=true;break;}
    await sleep(40);
  }
  if(!ready)throw Error('Browser sweep module did not reach ready state');
  const setup=await evalPage('motionSweep.prepare('+options.includes('--all-frames')+')');
  console.log('Original GLB browser test:',JSON.stringify(setup));
  const rows=[];
  for(let i=0;i<setup.count;i+=6){rows.push(...await evalPage('motionSweep.batch('+i+',6)'));}
  const roles=await evalPage('motionSweep.roles()');
  const roleFlags=roles.filter(r=>r.flags.length);
  const flags=rows.filter(r=>r.flags.length);
  const report={setup,summary:{
    count:rows.length, offense:rows.filter(x=>x.kind==='offense').length, states:rows.filter(x=>x.kind==='state').length,
    accents:rows.filter(x=>x.kind==='accent').length, frames:rows.reduce((s,r)=>s+r.frames,0),
    draws:rows.reduce((s,r)=>s+r.draws,0), plannedContactChecks:rows.reduce((s,r)=>s+r.contactTicks.length,0),
    minDuoGap:Math.min(...rows.map(r=>r.minDuoGap??Infinity)), flagged:flags.length
  },rows,roles};
  await fs.writeFile(dest,JSON.stringify(report,null,2)+'\n','utf8');

  const md = [
    '# 技能动作逐项验收',
    '',
    '使用当前版本的 4 个 GLB 和游戏实际动作播放器，从进入动作到收招、回到移动，以 60 Hz 固定采样逐条检查。'
      + '这是动作连续性测试，不代表手机或微信能维持 60 FPS。'
      + '下表命中数是按游戏时间表校验的接触时刻，不是实战中的命中次数。',
    '',
    '- 动作：' + report.summary.count + ' 项（攻击 ' + report.summary.offense + '、状态/反应 ' + report.summary.states + '、战术和事件动作 ' + report.summary.accents + '）',
    '- 姿势：' + report.summary.frames + ' 帧；GPU 绘制：' + report.summary.draws + ' 帧；核验命中时刻：' + report.summary.plannedContactChecks,
    '- 检查线：非冲击阶段单关节相邻帧转角小于 57.3°，模型中心相对角色根节点的相邻帧位移小于 25 cm。',
    '',
    '| 角色 / 动作 | 帧数 | 命中时刻数 | 非冲击关节最大帧差 | 模型中心最大帧差 | 结果 |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
    ...rows.map(x => '| '+x.name+' | '+x.frames+' | '+x.contactTicks.length+' | '+
      (x.maxJointOutsideImpact.value*180/Math.PI).toFixed(1)+'° | '+(x.maxPosition.value*100).toFixed(1)+' cm | '+
      (x.flags.length ? x.flags.join('、') : '通过')+' |'),
    '',

    '## 双角色换位',
    '',
    '| 换位 | 切换前场景 | 最近中心距离 | 最大帧差 | 当前招式完整播完 | 结果 |',
    '| --- | --- | ---: | ---: | --- | --- |',
    ...roles.map(x=>'| '+x.from+' → '+x.to+' | '+(x.pinned?'三技能进行中':'跑动')+' | '+
      (x.minWorldGap*100).toFixed(1)+' cm | '+(x.maxWorldStep*100).toFixed(1)+' cm | '+(x.lockGood?'是':'否')+' | '+
      (x.flags.length ? x.flags.join('、') : '通过')+' |'),
    '',

  ].join('\n');
  await fs.writeFile(dest.replace(/\.json$/i,'')+'.md',md,'utf8');

  console.log(JSON.stringify({report:dest,...report.summary, roles, rowFlags:flags.map(r=>({name:r.name,flags:r.flags,maxJoint:r.maxJoint,maxBody:r.maxBody,maxPosition:r.maxPosition}))},null,2));
  if(flags.length||roleFlags.length)process.exitCode=1;
}finally{
  ws?.close();
  if(chrome){chrome.kill();await Promise.race([once(chrome,'exit').catch(()=>{}),sleep(900)]);}
  await vite.close();
  try {
    const resolved=await fs.realpath(cache), expectedParent=await fs.realpath(os.tmpdir());
    if(path.dirname(resolved)===expectedParent&&path.basename(resolved).startsWith('whole-motion-chrome-'))
      await fs.rm(resolved,{recursive:true,force:true,maxRetries:2,retryDelay:150});
  } catch {}
}
