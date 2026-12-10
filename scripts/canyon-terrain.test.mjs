
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getStage, isStageId, STAGE_IDS, STAGE_HORIZONTAL_SCALE as S, groundHeight, terrainTriangles, nearStageEdge, barrierContact,
  stageShotBlocked, clearTerrainLine } from '../dist-server/src/shared/stages.js';
import { createMatch, setPlayerInput, stepMatch } from '../dist-server/src/shared/sim.js';
import { makeInput } from '../dist-server/src/shared/protocol.js';
import { getChar } from '../dist-server/src/shared/characters.js';

const canyon = getStage('canyon');
const crest = 8.0;
const scaled = route => route.map(([x,z])=>[x*S,z*S]);
const top = scaled([[-9.4, -.1], [-9.4, crest], [8, crest], [8, 0]]);
const bottom = scaled([[-9.4, -.1], [-9.4, -crest], [8, -crest], [8, 0]]);
const valley = scaled([[-9.4, -.1], [8, 0]]);
const maxRadius = Math.max(...['duo', 'office', 'girl'].map(id => getChar(id).radius));

function routeHeight(path) {
  const heights = [];
  for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i-1], [bx, bz] = path[i];
    const n = Math.ceil(Math.hypot(bx-ax, bz-az)/0.12);
    for (let j = 0; j <= n; j++) {
      const t = j / n, x = ax + (bx-ax)*t, z = az + (bz-az)*t;
      assert.ok(nearStageEdge(canyon, x, z).clearance >= maxRadius + 0.12);
      assert.ok(canyon.barriers.every(b => !barrierContact(x, z, maxRadius, b)));
      heights.push(groundHeight(canyon, x, z));
    }
  }
  return heights;
}

test('canyon: distinct low lane and two accessible flanks, without pad or boost shortcuts', () => {
  assert.equal(isStageId('canyon'),true);
  assert.ok(STAGE_IDS.includes(canyon.id));
  assert.equal(canyon.pads.length,0);
  assert.equal(canyon.boosts.length,0);
  assert.ok(Math.hypot(canyon.spawns.duel[0].x-canyon.spawns.duel[1].x,canyon.spawns.duel[0].z-canyon.spawns.duel[1].z)>19);
  const middle = routeHeight(valley);
  for(const route of [top,bottom]) {
    const edge = routeHeight(route);
    assert.ok(Math.max(...edge) - Math.min(...middle) > 4.65);
    assert.ok(edge[0] < .1 && edge.at(-1) < .1);
  }
  assert.ok(Math.max(...middle) - Math.min(...middle) < .40);
  // Crossing directly up at centre hits the retaining rail, not an invisible border at a ramp mouth.
  assert.ok(canyon.barriers.some(b=>barrierContact(0,3.6*S,maxRadius,b)));
  assert.ok(canyon.barriers.every(b=>!barrierContact(9.2*S,3.6*S,maxRadius,b)));
  const triangles = terrainTriangles(canyon);
  for(const tri of triangles) {
    const [a,b,c]=tri;
    for(const [u,v,w] of [[1/3,1/3,1/3],[.05,.52,.43],[.8,.075,.125]]) {
      const x=a.x*u+b.x*v+c.x*w, z=a.z*u+b.z*v+c.z*w, y=a.y*u+b.y*v+c.y*w;
      assert.ok(Math.abs(groundHeight(canyon,x,z)-y)<1e-6);
    }
  }
});

test('canyon: low shot lane is clear, cliff crest and shoulder rail obstruct low but not high shots', () => {
  const eye=(x,z,h)=>({x:x*S,z:z*S,y:groundHeight(canyon,x*S,z*S)+h});
  assert.equal(stageShotBlocked(canyon,eye(-8.9,0,.78),eye(8.9,0,.78)),false);
  assert.equal(clearTerrainLine(canyon,eye(-9.1,7,.8),eye(9.1,7,.8)),false);
  assert.equal(stageShotBlocked(canyon,eye(-9.1,7,.8),eye(9.1,7,.8)),true);
  assert.equal(stageShotBlocked(canyon,eye(-9.1,7,1.5),eye(9.1,7,1.5)),false);
  assert.equal(clearTerrainLine(canyon,eye(0,2.8,.8),eye(0,4.5,.8)),true);
  assert.equal(stageShotBlocked(canyon,eye(0,2.8,.8),eye(0,4.5,.8)),true);
  assert.equal(stageShotBlocked(canyon,eye(0,2.8,1.5),eye(0,4.5,1.5)),false);
  assert.equal(stageShotBlocked(canyon,eye(0,4.5,.8),eye(0,2.8,.8)),true);
});

test('canyon: authoritative avatar walks up, crests and returns to the valley without jumping', () => {
  const game=createMatch([{id:'a',charId:'girl',name:'A'},{id:'b',charId:'duo',name:'B'}],37,'canyon');
  game.phase='fight';
  const p=game.players[0], opponent=game.players[1];
  opponent.pos={x:13,z:-3.0,y:groundHeight(canyon,13,-3)};
  let seq=1, high=-Infinity, min=Infinity;
  for (const [x,z] of top) {
    let arrived=false;
    for (let iter=0; iter<220; iter++) {
      if (game.phase!=='fight') assert.fail('round ended too soon');
      const dx=x-p.pos.x, dz=z-p.pos.z, d=Math.hypot(dx,dz);
      if (d<0.30) { arrived=true; break; }
      setPlayerInput(game,p.id,{...makeInput(seq++),mx:dx/d,mz:dz/d});
      const result=stepMatch(game);
      assert.equal(game.stage.id,'canyon');
      assert.equal(result.events.some(ev=>ev.t==='pad'||ev.t==='ko'),false);
      assert.ok(Math.abs(p.pos.y-groundHeight(canyon,p.pos.x,p.pos.z))<1e-7);
      high=Math.max(high,p.pos.y); min=Math.min(min,p.pos.y);
    }
    assert.ok(arrived,`could not walk to ${x}, ${z} from ${JSON.stringify(p.pos)}`);
  }
  assert.ok(high>=3.58);
  assert.ok(high-min>=4.4);
  assert.ok(p.pos.y < -.90);
});
