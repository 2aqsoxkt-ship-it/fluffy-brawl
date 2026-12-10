import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import WebSocket from 'ws';
import { basicAttackProfile, findBasicAttackTarget } from '../dist-server/src/shared/basic-attack-targeting.js';
import { getStage } from '../dist-server/src/shared/stages.js';

async function start(t) {
  const reserve = createServer();
  await new Promise(r => reserve.listen(0, '127.0.0.1', r));
  const port = reserve.address().port;
  await new Promise(r => reserve.close(r));
  const child = spawn(process.execPath, ['dist-server/server/index.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
    windowsHide: true, stdio: ['ignore','ignore','pipe'],
  });
  t.after(() => child.kill());
  let logs = '';
  child.stderr.on('data', data => { logs = (logs + data).slice(-1000); });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100 && child.exitCode === null; ++i) {
    try {
      if ((await fetch(base+'/health', { signal: AbortSignal.timeout(200) })).ok) return 'ws://127.0.0.1:' + port + '/ws';
    } catch {}
    await sleep(25);
  }
  assert.fail('local production server did not start: ' + logs);
}

async function connect(t, url, name, token = null) {
  const ws = new WebSocket(url);
  const msgs = [];
  ws.on('message', bytes => msgs.push(JSON.parse(bytes.toString())));
  t.after(() => ws.terminate());
  await once(ws, 'open');
  const send = obj => ws.send(JSON.stringify(obj));
  const wait = async (predicate, startAt = 0) => {
    for (let i = startAt, end = performance.now() + 7000; performance.now() < end;) {
      for (; i < msgs.length; i++) if (predicate(msgs[i])) return msgs[i];
      await sleep(12);
    }
    assert.fail('no matching game message: ' + JSON.stringify(msgs.slice(-2)).slice(-1800));
  };
  send({ t:'hello', name, token });
  const welcome = await wait(m => m.t === 'welcome');
  return { ws, send, wait, msgs, id:welcome.id, token:welcome.token };
}

const p = (msg, id) => msg.snap.players.find(player => player.id === id);
const fight = msg => msg.t === 'snap' && msg.snap.phase === 'fight';
const input = (c, seq, patch) => c.send({ t:'input', frame:{
  seq, mx:0, mz:0, attack:false, s1:false, s2:false, s3:false, dash:false, dodge:false, ult:false,
  swap:false, aimX:null, aimZ:null, ...patch,
} });


test('live room uses the same in-ring target and resolves ordered attack before later neutral input', {timeout:22000}, async t => {
  const url = await start(t);
  const a = await connect(t,url,'Range host');
  const b = await connect(t,url,'Range guest');
  a.send({ t:'create', maxPlayers:2, charId:'office', stageId:'harbor' });
  const {room} = await a.wait(m=>m.t==='room'&&m.room.phase==='select');
  b.send({ t:'join', code:room.code, charId:'girl' });
  await a.wait(m=>m.t==='room'&&m.room.players.length===2);
  a.send({ t:'start' });
  const open=await a.wait(fight);
  const stage=getStage(open.snap.stageId);
  const u=p(open,a.id), v=p(open,b.id);
  const d=Math.hypot(v.x-u.x,v.z-u.z);
  const dx=(v.x-u.x)/d, dz=(v.z-u.z)/d;
  const s1=basicAttackProfile(u.charId,u.nextCombo);
  assert.equal(findBasicAttackTarget(stage,u,open.snap.players,open.snap.world?.monsters??[],s1.range),null);
  input(a,1,{attack:true,actionMx:-dx,actionMz:-dz});
  const far=await a.wait(m=>fight(m)&&p(m,a.id)?.actionSeq===1);
  assert.equal(p(far,a.id).basicAttackLock,undefined);
  assert.ok(Math.abs(Math.sin(p(far,a.id).face)*dx+Math.cos(p(far,a.id).face)*dz+1) < .001);

  input(a,2,{mx:dx,mz:dz,dash:true});
  const inRange=await a.wait(m=>{
    if(!fight(m)) return false;
    const from=p(m,a.id), to=p(m,b.id);
    return !!from && !!to && !to.invuln && Math.hypot(from.x-to.x,from.z-to.z)<1.94;
  });
  const nearA=p(inRange,a.id),nearB=p(inRange,b.id);
  const range=basicAttackProfile(nearA.charId,nearA.nextCombo).range;
  assert.equal(findBasicAttackTarget(stage,nearA,inRange.snap.players,inRange.snap.world?.monsters??[],range)?.id,b.id);
  input(a,3,{attack:true,actionMx:-dx,actionMz:-dz});
  input(a,4,{});
  const commit=m=>fight(m)&&p(m,a.id)?.actionSeq===3;
  const [actual,observed]=await Promise.all([a.wait(commit),b.wait(commit)]);
  const self=p(actual,a.id);
  assert.equal(actual.snap.tick,observed.snap.tick);
  assert.deepEqual(self.basicAttackLock,{kind:'player',id:b.id});
  assert.deepEqual(p(observed,a.id).basicAttackLock,self.basicAttackLock);
  assert.ok(Math.abs(Math.sin(self.face)*dx+Math.cos(self.face)*dz-1) < .001);
  const attackHit=m=>fight(m)&&m.snap.events.find(e=>e.t==='hit'&&e.src===a.id&&e.dst===b.id&&e.skill?.startsWith('combo'));
  const [hitA,hitB]=await Promise.all([a.wait(attackHit),b.wait(attackHit)]);
  assert.equal(hitA.snap.tick,hitB.snap.tick);
  assert.equal(p(hitB,b.id).hitstun,0);
  assert.equal(p(hitB,b.id).hp,nearB.hp-attackHit(hitB).dmg);
  assert.equal(a.msgs.filter(attackHit).length,1);
});
