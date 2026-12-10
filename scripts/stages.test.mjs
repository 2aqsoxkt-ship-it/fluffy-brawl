import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import * as THREE from 'three';
import {
  STAGES, groundHeight, nearStageEdge, barrierContact, stageEdgeContact, terrainTriangles,
} from '../dist-server/src/shared/stages.js';
import { getArenaLayout } from '../dist-server/src/shared/arena-encounters.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { getChar } from '../dist-server/src/shared/characters.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';

const setup = [
  { id: 'a', charId: 'duo', name: 'A' },
  { id: 'b', charId: 'office', name: 'B' },
];

test('authoritative one-shot input survives a replacement movement frame, retains aim, and advances across recovery', () => {
  const match = createMatch(setup, 73, 'harbor');
  match.phase = 'fight';
  const caster = match.players[1];
  const aim = { x: caster.pos.x + 1.5, z: caster.pos.z + 1 };
  setPlayerInput(match, caster.id, { ...makeInput(1), s2: true, aimX: aim.x, aimZ: aim.z });
  setPlayerInput(match, caster.id, { ...makeInput(2), s3: true, aimX: aim.x + 2, aimZ: aim.z + 2 });
  setPlayerInput(match, caster.id, makeInput(3));
  setPlayerInput(match, caster.id, { ...makeInput(1), s2: true, aimX: 0, aimZ: 0 });
  const samples = [];
  const casts = [];
  for (let i = 0; i < 30; i++) {
    const snap = stepMatch(match);
    casts.push(...snap.events.filter(e => e.t === 'cast' && e.src === caster.id));
    const view = snap.players.find(p => p.id === caster.id);
    if (view.skill === 'office_s2') samples.push(view);
  }
  assert.equal(casts.length, 1);
  assert.equal(casts[0].skill, 'office_s2');
  assert.ok(Math.abs(casts[0].aimX - aim.x) < 1e-9 && Math.abs(casts[0].aimZ - aim.z) < 1e-9);
  assert.ok(samples.length > 8);
  assert.ok(samples.every((p, i) => p.actionSeq === 1 && p.actT === i + 1));
  assert.ok(samples.at(-1).actT >= samples.at(-1).actDur - 1);
});

test('a stale dodge frame is consumed only once and uses committed directional input', () => {
  const match = createMatch(setup, 73, 'harbor');
  match.phase = 'fight';
  const player = match.players[0];
  const charges = player.dodgeCharges;
  setPlayerInput(match, player.id, { ...makeInput(1), dodge: true, actionMx: 0, actionMz: 1 });
  const first = stepMatch(match);
  assert.equal(first.players[0].action, 'dodge');
  assert.equal(first.players[0].actionSeq, 1);
  assert.ok(player.velZ > 0 && Math.abs(player.velX) < 1e-9);
  const events = [];
  for (let i = 0; i < 15; i++) events.push(...stepMatch(match).events);
  assert.equal(events.filter(e => e.t === 'dodge').length, 0);
  assert.equal(player.dodgeCharges, charges - 1);
});

const cross = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
const area = (points) => Math.abs(points.reduce((sum, a, i) => {
  const b = points[(i + 1) % points.length];
  return sum + a.x * b.z - b.x * a.z;
}, 0)) * 0.5;

const radius = Math.max(...['duo', 'office', 'girl'].map((c) => getChar(c).radius));
const step = 0.25;
function mapRoutes(stage) {
  const isOpen = (x, z) => nearStageEdge(stage, x, z).clearance >= radius + 0.12
    && !stage.barriers.some((wall) => barrierContact(x, z, radius, wall));
  const key = (x, z) => x + ',' + z;
  const visited = new Set();
  const start = stage.spawns.duel[0];
  const queue = [[Math.round(start.x / step), Math.round(start.z / step)]];
  visited.add(key(...queue[0]));
  for (let i = 0; i < queue.length; i += 1) {
    const [x, z] = queue[i];
    for (const [dx, dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const nx = x + dx, nz = z + dz;
      if (visited.has(key(nx, nz)) || !isOpen(nx * step, nz * step)) continue;
      visited.add(key(nx, nz));
      queue.push([nx, nz]);
    }
  }
  const layout = getArenaLayout(stage);
  for (const point of [...stage.spawns.duel, ...stage.spawns.trio, ...stage.pads, ...stage.boosts,
    ...layout.bushes, ...layout.healing, ...layout.items, ...layout.camps, ...layout.lava]) {
    assert.ok(isOpen(point.x, point.z), `${stage.id} blocked marker ${JSON.stringify(point)}`);
    assert.ok(visited.has(key(Math.round(point.x / step), Math.round(point.z / step))), `${stage.id} unreachable marker ${JSON.stringify(point)}`);
  }
}

// Measured from the unmodified 1.6.0 terrain and non-overlapping, interior wall capsules.
const v160 = {
  harbor:[640.8372,625.666404,5590], rail:[662.5804,655.509736,5682],
  forge:[601.48,594.168052,5246], canyon:[846.9306,829.642432,7190],
};
for (const stage of Object.values(STAGES)) {
  test(stage.id + ': doubles playable ground without adding terrain triangles', () => {
    const [oldArea, oldPlayable, oldTriangles] = v160[stage.id];
    const barriers = stage.barriers.reduce((a,b) => a + 2*b.r*Math.hypot(b.bx-b.ax,b.bz-b.az) + Math.PI*b.r*b.r, 0);
    assert.ok(area(stage.boundary) / oldArea >= 2);
    assert.ok((area(stage.boundary) - barriers) / oldPlayable >= 2);
    assert.ok(Math.abs(terrainTriangles(stage).length - oldTriangles) <= 10);
  });
  test(stage.id + ': render triangles match authoritative height; all routes and markers reachable', () => {
    const triangles = terrainTriangles(stage);
    let sum = 0;
    let low = Infinity, high = -Infinity;
    for (const [a, b, c] of triangles) {
      const centroid = { x:(a.x+b.x+c.x)/3, y:(a.y+b.y+c.y)/3, z:(a.z+b.z+c.z)/3 };
      assert.ok(Math.abs(groundHeight(stage, centroid.x, centroid.z) - centroid.y) < 1e-7);
      sum += Math.abs(cross(a,b,c)) * 0.5;
      low = Math.min(low, a.y,b.y,c.y);
      high = Math.max(high, a.y,b.y,c.y);
    }
    assert.ok(Math.abs(sum - area(stage.boundary)) < 1e-6);
    assert.ok(high - low >= 0.95);
    mapRoutes(stage);
  });

  if (stage.pads.length) test(stage.id + ': authoritative pad takes off and lands relative to the terrain', () => {
    const m = createMatch(setup, 4, stage.id);
    m.phase = 'fight';
    const p = m.players[0];
    const pad = stage.pads[0];
    p.pos = { x:pad.x, z:pad.z, y: groundHeight(stage, pad.x, pad.z) };
    p.moveX = 1;
    const s = stepMatch(m);
    assert.ok(s.events.some((ev) => ev.t === 'pad' && ev.src === p.id));
    assert.ok(p.vy > 0);
    p.padCd = 180;
    let relief = 0;
    for (let i=0; i<47; i+=1) {
      setPlayerInput(m,p.id,makeInput(i+1));
      stepMatch(m);
      relief = Math.max(relief, p.pos.y - groundHeight(stage,p.pos.x,p.pos.z));
    }
    assert.ok(relief > 1.8);
    assert.equal(p.vy, 0);
    assert.equal(p.pos.y, groundHeight(stage,p.pos.x,p.pos.z));
    assert.equal(p.lives, 2);
  });

  test(stage.id + ': a light edge contact holds, strong knockback still rings out', () => {
    const b = stage.boundary[0];
    const c = stage.boundary[1];
    const x = (b.x + c.x) * 0.5;
    const z = (b.z + c.z) * 0.5 + radius + 0.13;
    for (const speed of [6, 21]) {
      const m = createMatch(setup, 2, stage.id);
      m.phase = 'fight';
      const p = m.players[0];
      p.pos = { x, z, y:groundHeight(stage,x,z) };
      p.velZ = -speed;
      const s = stepMatch(m);
      if (speed < 10) {
        assert.equal(p.lives, 2);
        assert.equal(stageEdgeContact(stage, p.pos.x, p.pos.z, radius + 0.12), null);
        assert.ok(s.events.some((ev) => ev.t === 'bounce' && ev.src === p.id));
      } else {
        assert.equal(p.lives, 1);
        assert.ok(s.events.some((ev) => ev.t === 'ko' && ev.src === p.id && ev.ringout));
      }
    }
  });
}

test('camera: two opposite edges and a three-way spread remain inside phone frame', async () => {
  const file = new URL('../src/game/camera.ts', import.meta.url);
  const three = new URL('../node_modules/three/build/three.module.js', import.meta.url).href;
  const source = readFileSync(file, 'utf8').replace("from 'three'", "from '" + three + "'");
  const src = stripTypeScriptTypes(source, { mode:'transform' });
  const { BattleCamera } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  const close = [{ x:-1, z:0, y:0, height:1.4, radius:.7, local:true }, { x:1,z:0,y:0,height:1.6,radius:.5 }];
  const spread = [
    [{ x:0,z:-10.7,y:0,height:1.4,radius:.7,local:true }, { x:0,z:10.7,y:1.2,height:1.6,radius:.5 }],
    [{ x:10.7,z:1.8,y:0,height:1.4,radius:.7,local:true }, { x:-10.7,z:1.8,y:0,height:1.6,radius:.5 }, { x:0,z:-10.7,y:1.5,height:1.4,radius:.7 }],
  ];
  for (const stage of Object.values(STAGES)) {
    const bounds=stage.boundary;
    for (const points of [[bounds[0],bounds[4]],[bounds[0],bounds[2],bounds[5]]]) {
      spread.push(points.map((point,i)=>{
        const x=point.x*.91,z=point.z*.91;
        return {x,z,y:groundHeight(stage,x,z),height:i===0?1.4:1.6,radius:i===0?.7:.5,local:i===0};
      }));
    }
  }
  const depthView = new THREE.PerspectiveCamera(40, 844 / 390, .1, 220);
  const cinematic = new BattleCamera(depthView);
  const depth = (enabled) => {
    for (let k = 0; k < 180; k += 1) cinematic.update(1 / 60, close, 0, null, enabled);
    const direction = depthView.getWorldDirection(new THREE.Vector3());
    assert.ok(Math.abs(direction.x) < .0001, 'depth does not rotate stick axes');
    return Math.asin(-direction.y) * 180 / Math.PI;
  };
  assert.ok(depth(true) > 39 && depth(true) < 41, 'close framing lowers the pitch gently');
  assert.ok(depth(false) > 42, 'reduced camera motion uses stable normal framing');
  for (const [w,h] of [[844,390],[667,375]]) {
    const c = new THREE.PerspectiveCamera(40,w/h,.1,220);
    const ctl = new BattleCamera(c);
    for (const subjects of spread) {
      for(let k=0;k<100;k+=1) ctl.update(1/60,close,0,null);
      ctl.update(1/60,subjects,0,null);
      for (const p of subjects) for (const dy of [0,p.height]) for (const dx of [-p.radius,p.radius]) {
        const v = new THREE.Vector3(p.x+dx,p.y+dy,p.z).project(c);
        assert.ok(v.x > -.83 && v.x < .74 && v.y > -.50 && v.y < .70, `${w}x${h}: ${v.toArray()}`);
      }
    }
  }
});

test('camera impact stays continuous at 60Hz and does not alter unshaken framing', async () => {
  const file = new URL('../src/game/camera.ts', import.meta.url);
  const three = new URL('../node_modules/three/build/three.module.js', import.meta.url).href;
  const src = stripTypeScriptTypes(readFileSync(file, 'utf8').replace("from 'three'", "from '" + three + "'"), { mode:'transform' });
  const { BattleCamera } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));
  const c = new THREE.PerspectiveCamera(40, 844 / 390, .1, 220);
  const a = new BattleCamera(c);
  const subjects = [{ x:-1,z:0,y:0,height:1.4,radius:.7,local:true }, {x:1,z:0,y:0,height:1.6,radius:.5}];
  for(let k=0;k<150;k++) a.update(1/60,subjects,0,null,true);
  const settled=c.position.clone();
  const prev=settled.clone();
  for(let k=0;k<45;k++){
    a.update(1/60,subjects,k<5 ? .66 : 0,null,true);
    assert.ok(c.position.distanceTo(prev)<.032);
    prev.copy(c.position);
  }
  assert.ok(c.position.distanceTo(settled)<.002);
});
