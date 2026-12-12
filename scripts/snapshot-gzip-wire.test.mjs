import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import * as fflate from 'three/addons/libs/fflate.module.js';

const valid = { t:'snap', serverTime:1750000000000, snap:{ tick:85, phase:'fight',
  players:[{id:'p1',name:'白团与阿黄',skill:'duo_s1', hp:76}],
  events:[{id:391,t:'outcome',src:'p1',result:'whiff'}], zones:[], projs:[] }};
const pack = value => gzipSync(JSON.stringify(value), {level:3});
const asArray = buffer => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

async function environment(storage) {
  const outbox = [], tasks = [], sockets = [], saved = new Map();
  const intervals = new Set();
  let now = 1000;
  class FakeSocket {
    constructor(url) { this.url=url; this.extensions=''; sockets.push(this); }
    readyState = 0;
    binaryType = 'blob';
    send(raw) { outbox.push(JSON.parse(raw)); }
    open() { this.readyState=1; this.onopen?.(); }
    incoming(data) { this.onmessage?.({data}); }
    close(code) { this.readyState=3; this.code=code; this.onclose?.(); }
  }
  const timers = { setInterval: f => { intervals.add(f); return f; }, setTimeout: f => {tasks.push(f);return f;} };
  const ctx = vm.createContext({ ArrayBuffer, URL, Buffer, process, WebSocket: FakeSocket, window:timers,
    Date: { now:()=>now },
    localStorage:storage ?? {getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,v)},
    clearInterval:f=>intervals.delete(f), clearTimeout:f=>{if(tasks.includes(f))tasks.splice(tasks.indexOf(f),1);} });
  const synthetic = values => new vm.SyntheticModule(Object.keys(values),function () {
    for(const [k,v] of Object.entries(values))this.setExport(k,v);
  },{context:ctx});
  const files = { protocol:'../src/shared/protocol.ts', decode:'../src/net/snapshot-codec.ts',
    storage:'../src/browser-storage.ts', session:'../src/net/session.ts', server:'../server/snapshot-codec.ts' };
  const units = Object.fromEntries(Object.entries(files).map(([key,file])=>[key,
    new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(new URL(file,import.meta.url),'utf8'),{mode:'transform'}),{context:ctx})]));
  const stubs = {
    'three/addons/libs/fflate.module.js':fflate,
    'node:zlib':{gzipSync},
    '../shared/bot.js':{BotBrain:class{}},
    '../shared/sim.js':{createMatch:()=>{},setPlayerInput:()=>{},stepMatch:()=>{},snapshotForArenaViewer:()=>{},upgradePlayerSkill:()=>{}},
    '../shared/characters.js':{getChar:()=>{}},
    '../shared/stages.js':{DEFAULT_STAGE:{id:'harbor'}, groundHeight:()=>0},
    '../shared/loadouts.js':{normalizeSkillLoadout:()=>[]},
    '../shared/rules.js':{normalizeMatchRules:()=>{}},
    '../shared/utility.js':{normalizeUtilityId:()=>undefined},
  };
  const link = id=>id.endsWith('/protocol.js')?units.protocol:id==='./snapshot-codec.js'?units.decode:
    id==='../browser-storage.js'?units.storage:synthetic(stubs[id]??assert.fail('unexpected import '+id));
  await units.session.link(link); await units.server.link(link);
  await units.session.evaluate(); await units.server.evaluate();
  return { ...units.decode.namespace, ...units.server.namespace, NetSession:units.session.namespace.NetSession,
    tasks,outbox,sockets, advance(ms){ now+=ms; for(const fn of [...intervals]) fn(); } };
}

const welcome = JSON.stringify({ t:'welcome',id:'p1',token:'guest-token',name:'白团' });

test('storage failures preserve guest identity for this page, including reconnects',async()=>{
  const denied=()=>{throw Error('storage disabled');};
  const {NetSession,sockets,outbox,tasks}=await environment({getItem:denied,setItem:denied});
  const session=new NetSession('ws://test/ws');
  const firstName=session.name;
  sockets[0].open();
  assert.equal(session.status,'connecting');
  sockets[0].incoming(welcome);
  assert.equal(session.status,'online');
  sockets[0].close();
  tasks.shift()();
  sockets[1].open();
  assert.equal(outbox.at(-1).token,'guest-token');
  session.dispose();
  const samePage=new NetSession('ws://test/ws');
  assert.equal(samePage.name,firstName);
  assert.equal(samePage.token,'guest-token');
  samePage.dispose();
});

test('silent socket times out once, drops held gestures and ignores late messages',async()=>{
  const {NetSession,sockets,outbox,tasks,advance}=await environment();
  const session=new NetSession('ws://test/ws');
  const first=sockets[0];
  advance(30000);
  assert.equal(tasks.length,0,'allow a cold server to start');
  first.open(); first.incoming(welcome);
  advance(7500); first.incoming(JSON.stringify(valid)); advance(7500);
  assert.equal(session.status,'online','active snapshots are a heartbeat');
  advance(2500); advance(2500);
  assert.equal(session.status,'offline');
  assert.equal(first.code,4100);
  assert.equal(tasks.length,1);
  session.sendInput({mx:1,guard:true,attack:true});
  tasks.shift()();
  sockets[1].open(); session.sendInput({mx:1,dodge:true});
  sockets[1].incoming(welcome);
  first.incoming(JSON.stringify({t:'welcome',id:'stale'}));
  assert.equal(session.id,'p1');
  assert.ok(!outbox.some(m=>m.t==='input'));
  session.sendInput({mx:0,seq:1});
  assert.equal(outbox.at(-1).frame.seq,1);
  session.dispose(); advance(60000);
  assert.equal(tasks.length,0);
});

test('leaving while offline ignores the restored match until the server acknowledges leaving',async()=>{
  const {NetSession,sockets,outbox,tasks}=await environment();
  const session=new NetSession('ws://test/ws'), events=[];
  for(const key of ['room','matchStart','snap','matchEnd','left'])session.on(key,()=>events.push(key));
  sockets[0].open(); sockets[0].incoming(welcome); sockets[0].close();
  session.leave(); tasks.shift()();
  const next=sockets[1]; next.open(); next.incoming(welcome);
  assert.equal(outbox.filter(m=>m.t==='leave').length,1);
  for(const t of ['room','matchStart','snap','matchEnd','left','room'])next.incoming(JSON.stringify({t}));
  assert.deepEqual(events,['left','room']);
  session.dispose();
});

test('gzip fixture decodes exact UTF-8 authority content; wrong lengths, integrity and type are rejected', async()=>{
  const {decodeSnapshot,gzipSnapshot}=await environment();
  const large = {...valid,snap:{...valid.snap,players:Array.from({length:50},()=>valid.snap.players[0])}};
  const json = JSON.stringify(large);
  const bytes = gzipSnapshot(json);
  assert.ok(bytes.length < Buffer.byteLength(json)*.4);
  assert.equal(gunzipSync(bytes).toString(),json);
  assert.equal(JSON.stringify(decodeSnapshot(asArray(bytes))),json);
  const corrupted = Buffer.from(bytes); corrupted[corrupted.length-8] ^= 12;
  assert.throws(()=>decodeSnapshot(asArray(corrupted)),/Corrupt snapshot/);
  const smallFooter = Buffer.from(bytes); smallFooter.writeUInt32LE(40,smallFooter.length-4);
  assert.throws(()=>decodeSnapshot(asArray(smallFooter)),/Corrupt snapshot/);
  const largeFooter = Buffer.from(bytes); largeFooter.writeUInt32LE(64*1024+1,largeFooter.length-4);
  assert.throws(()=>decodeSnapshot(asArray(largeFooter)),/output size/);
  assert.throws(()=>decodeSnapshot(asArray(Buffer.alloc(16*1024+1))),/frame size/);
  assert.throws(()=>decodeSnapshot(asArray(pack({t:'welcome',token:'never-compressed'}))),/snapshot data/);
  assert.equal(gzipSnapshot(JSON.stringify(valid)),undefined,'small text fallback');
  assert.equal(gzipSnapshot('x'.repeat(65537)),undefined,'large text fallback keeps one full message');
});

test('wire mode is independent for new old and already-compressing sockets', async()=>{
  const {selectSnapshotCodec,hasSnapshotGzip}=await environment();
  const plain={extensions:''}, other={extensions:''}, native={extensions:'permessage-deflate'};
  assert.equal(selectSnapshotCodec(plain,'gzip-v1'),'gzip-v1');
  assert.equal(selectSnapshotCodec(other,undefined),undefined);
  assert.equal(selectSnapshotCodec(native,'gzip-v1'),undefined);
  assert.equal(hasSnapshotGzip(plain),true);
  assert.equal(hasSnapshotGzip(other),false);
  assert.equal(hasSnapshotGzip(native),false);
});

test('browser accepts negotiated binary and text in order; a bad binary falls back on the same identity',async()=>{
  const {NetSession,outbox,sockets,tasks}=await environment();
  const session=new NetSession('ws://test/ws'), events=[];
  session.on('welcome',x=>events.push('welcome:'+x.id));
  session.on('snap',x=>events.push(x.snap.tick));
  session.on('matchEnd',()=>events.push('end'));
  const first=sockets[0];first.open();
  assert.equal(first.binaryType,'arraybuffer');
  assert.equal(outbox[0].snapshotCodec,'gzip-v1');
  first.incoming(asArray(pack(valid)));
  assert.equal(events.length,0,'unexpected binary cannot negotiate itself');
  first.incoming(JSON.stringify({t:'welcome',id:'p1',token:'the-original',name:'白团',snapshotCodec:'gzip-v1'}));
  first.incoming(asArray(pack(valid)));
  first.incoming(JSON.stringify({...valid,snap:{...valid.snap,tick:86}}));
  first.incoming(JSON.stringify({t:'matchEnd',winner:null,players:[]}));
  assert.deepEqual(events,['welcome:p1',85,86,'end']);
  const bad=pack(valid);bad[bad.length-8] ^= 1;
  first.incoming(asArray(bad));
  assert.equal(first.code,4101);
  tasks.shift()();
  const next=sockets[1];next.open();
  assert.ok(outbox.filter(x=>x.t==='hello').at(-1).token==='the-original');
  assert.equal(outbox.filter(x=>x.t==='hello').at(-1).snapshotCodec,undefined);
  next.incoming(JSON.stringify({t:'welcome',id:'p1',token:'the-original',name:'白团'}));
  next.incoming(JSON.stringify({...valid,snap:{...valid.snap,tick:88}}));
  first.incoming(asArray(pack(valid)));
  assert.deepEqual(events,['welcome:p1',85,86,'end','welcome:p1',88]);
  session.dispose();
});
