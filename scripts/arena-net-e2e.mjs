import assert from 'node:assert/strict';
import WebSocket from 'ws';
import {getArenaLayout} from '../dist-server/src/shared/arena-encounters.js';
import {getStage} from '../dist-server/src/shared/stages.js';
import {makeInput} from '../dist-server/src/shared/protocol.js';

const pause=(ms)=>new Promise(r=>setTimeout(r,ms));
const url=process.env.WS_URL??'ws://127.0.0.1:8787/ws';
async function until(read,label,timeout=6000) {
  const stop=performance.now()+timeout;
  for (;;) {
    const result=read(); if (result) return result;
    if (performance.now()>=stop) throw new Error('Timed out: '+label);
    await pause(30);
  }
}

class TestPlayer {
  connect(token) {
    this.messages=[];
    this.sock=new WebSocket(url);
    this.sock.on('open',()=>this.send({t:'hello',token,name:'场地验证'}));
    this.sock.on('message',data=> {
      const v=JSON.parse(data);
      this.messages.push(v);
      if(v.t==='welcome'){this.id=v.id;this.token=v.token;}
      if(v.t==='room')this.room=v.room;
      if(v.t==='snap')this.snap=v.snap;
    });
    return until(()=>this.messages.find(m=>m.t==='welcome'),'WebSocket welcome');
  }
  send(p){this.sock.send(JSON.stringify(p));}
  input(p={}){this.send({t:'input',frame:makeInput(this.seq=(this.seq??0)+1,p)});}
  self(){return this.snap?.players.find(p=>p.id===this.id);}
  close(){this.sock?.close();}
  async travel(to) {
    const deadline=performance.now()+9000;
    while(performance.now()<deadline) {
      const me=this.self(); assert.ok(me);
      const dx=to.x-me.x,dz=to.z-me.z,d=Math.hypot(dx,dz);
      if(d<.28) {this.input();return;}
      this.input({mx:dx/d*Math.min(1,d*2),mz:dz/d*Math.min(1,d*2)});
      await pause(76);
    }
    throw new Error('Did not reach '+JSON.stringify(to)+' from '+JSON.stringify(this.self()));
  }
}

const a=new TestPlayer(), b=new TestPlayer();
try {
  await Promise.all([a.connect(),b.connect()]);
  a.send({t:'create',maxPlayers:2,charId:'duo',stageId:'harbor'});
  const code=await until(()=>a.room?.code,'created room');
  b.send({t:'join',code,charId:'girl'});
  await until(()=>b.room?.players.length===2,'second player joined');
  a.send({t:'ready',ready:true}); b.send({t:'ready',ready:true});
  await until(()=>a.room?.players.every(x=>x.ready),'both ready');
  a.send({t:'start'});
  await until(()=>b.snap?.phase==='fight'&&a.snap?.phase==='fight','real round start');
  const bush=getArenaLayout(getStage('harbor')).bushes[0];
  assert.ok(b.self().x<0,'second player uses west harbor spawn');
  await b.travel({x:bush.x,z:0});await b.travel(bush);
  await until(()=>b.self()?.arena?.bushId===bush.id&&!a.snap.players.some(p=>p.id===b.id),'server strips opposing bush position');
  const firstId=a.id, token=a.token;
  const closed=new Promise(resolve=>a.sock.once('close',resolve));
  a.close();await closed;await pause(120);
  await a.connect(token);
  assert.equal(a.id,firstId);
  const resumed=await until(()=>a.messages.find(m=>m.t==='snap'),'reconnect snapshot');
  assert.ok(!resumed.snap.players.some(p=>p.id===b.id),'reconnect does not leak concealed position');
  b.input({attack:true});
  await until(()=>a.snap.players.some(p=>p.id===b.id),'attack reveals opponent to other client');
  console.log('Two-client bush, reconnect privacy and reveal passed');
  await until(()=>a.snap?.world?.monsters.some(p=>p.active),'wild camp spawns in the public snapshot',18000);
  assert.ok(b.snap.world.monsters.length===2);
  const warning=await until(()=>a.snap.world.event?.phase==='warning'&&a.snap.world.event,'announced event',35000);
  const active=await until(()=>a.snap.world.event?.phase==='active'&&b.snap.world.event?.phase==='active'&&a.snap.world.event,'both clients receive event',6000);
  assert.equal(active.kind,warning.kind);
  assert.equal(active.kind,b.snap.world.event.kind);
  assert.deepEqual(active.areas,b.snap.world.event.areas);
  console.log('Wild monster spawn and same '+active.kind+' warning/active event on both clients passed');
} finally {
  a.close();b.close();
}
