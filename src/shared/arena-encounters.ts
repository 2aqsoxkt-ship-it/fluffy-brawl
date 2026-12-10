import { STAMINA_MAX, TICK_RATE } from './constants.js';
import { clampStageMove, groundHeight, stageShotBlocked } from './stages.js';
import type { StageDefinition, StageId, StagePoint, TerrainVertex } from './stages.js';

const sec = (s: number) => Math.round(s * TICK_RATE);
const left = (end: number, tick: number) => Math.max(0, end - tick) / TICK_RATE;

export interface ArenaSite extends StagePoint { id: string; r: number }
export type ArenaItemKind = 'revive' | 'tonic' | 'ward';
export type ArenaEventKind = 'fog' | 'lava';
export interface ArenaLayout {
  bushes: readonly ArenaSite[];
  healing: readonly ArenaSite[];
  camps: readonly ArenaSite[];
  items: readonly (ArenaSite & { kind: ArenaItemKind })[];
  lava: readonly ArenaSite[];
}

export interface ArenaMonsterSnapshot extends ArenaSite {
  y: number; hp: number; maxHp: number; active: boolean; attackIn?: number; attackR: number;
}
export interface ArenaPlayerSnapshot {
  bushId?: string; fog?: boolean; buffSec?: number; healing?: boolean;
  revive?: boolean; revealed?: boolean; wardSec?: number;
}
export interface ArenaWorldSnapshot {
  monsters: ArenaMonsterSnapshot[];
  items: Array<TerrainVertex & { id: string; kind: ArenaItemKind; active: boolean }>;
  event?: { kind: ArenaEventKind; phase: 'warning' | 'active'; remainingSec: number; areas: ArenaSite[] };
  nextEventSec: number;
}

export interface ArenaFighter {
  id: string;
  pos: TerrainVertex;
  alive: boolean;
  falling: boolean;
  invuln: number;
  hp: number;
  maxHp: number;
  stamina: number;
  lastHitTick: number;
}
type SiteCoord = readonly [x: number, z: number];
type Captures = { bush: [SiteCoord, SiteCoord]; heal: [SiteCoord, SiteCoord]; camp: [SiteCoord, SiteCoord];
  item: [SiteCoord, SiteCoord, SiteCoord]; lava: [SiteCoord, SiteCoord, SiteCoord, SiteCoord] };
const LAYOUTS: Record<StageId, Captures> = {
  harbor: { bush: [[-8.8,-7.35],[8.8,7.35]], heal: [[8.7,-7.3],[-8.7,7.3]],
    camp: [[-4.9,-7.05],[4.9,7.05]], item: [[0,-8.95],[0,8.9],[-10.8,0]],
    lava: [[-4.3,0],[4.3,0],[-6.2,4.65],[6.2,-4.65]] },
  rail: { bush: [[-7.25,-6.15],[7.25,6.15]], heal: [[8.2,-7.6],[-8.2,7.6]],
    camp: [[-5.75,-8.8],[5.75,8.8]], item: [[0,-8.7],[0,8.85],[10.1,0]],
    lava: [[-2.9,0],[2.9,0],[-5.4,5.15],[5.4,-5.15]] },
  forge: { bush: [[-7.3,-7.0],[7.3,7.0]], heal: [[7.5,-6.95],[-7.5,6.95]],
    camp: [[-2.45,-7.75],[2.45,7.75]], item: [[0,8.3],[0,-9.25],[10.5,0]],
    lava: [[-3.35,0],[3.35,0],[-3.9,-4.55],[3.9,4.55]] },
  canyon: { bush: [[-9.35,-7.2],[9.35,7.2]], heal: [[9.15,-7.2],[-9.15,7.2]],
    camp: [[-4.0,-8],[4.0,8]], item: [[0,-6.35],[0,6.35],[-6.0,0]],
    lava: [[-3.7,0],[3.7,0],[-5.9,6.4],[5.9,-6.4]] },
};
const layoutCache = new WeakMap<StageDefinition, ArenaLayout>();
export function getArenaLayout(stage: StageDefinition): ArenaLayout {
  const cached = layoutCache.get(stage);
  if (cached) return cached;
  const coords = LAYOUTS[stage.id];
  const points = (raw: readonly SiteCoord[], kind: string, r: number) => raw.map(([x,z],i) => {
    // Supplies and camps give the new side routes a destination; two event circles still cover the core.
    const spread = kind === 'lava' ? (i < 2 ? 1.0 : 1.31) : kind === 'item' && i === 2 ? 1.24 : 1.36;
    return { id: kind + '-' + i, ...clampStageMove(stage,x * spread,z * spread,r + .15), r };
  });
  const items = points(coords.item,'item',.85).map((p,i) => ({
    ...p, kind: (['revive','tonic','ward'] as const)[i],
  }));
  const layout = { bushes: points(coords.bush,'bush',1.70), healing: points(coords.heal,'heal',1.40),
    camps: points(coords.camp,'camp',.68), items, lava: points(coords.lava,'lava',2.1) };
  layoutCache.set(stage,layout);
  return layout;
}

interface ArenaAdventurer {
  buffUntil: number;
  wardUntil: number;
  revealUntil: number;
  lavaSince: number;
  lavaNextHit: number;
  revive: boolean;
  healing: boolean;
}
interface Camp extends ArenaMonsterSnapshot {
  readyAt: number;
  rearmsAt: number;
  warnedAt: number;
  hitAt: number;
  fallAt: number;
}
interface Supply extends TerrainVertex {
  id: string; kind: ArenaItemKind; nextAt: number; r: number; used: boolean;
}
export interface ArenaWorld {
  stage: StageDefinition;
  layout: ArenaLayout;
  enabled: boolean;
  players: Map<string,ArenaAdventurer>;
  monsters: Camp[];
  items: Supply[];
  nextEvent: number;
  previousEvent: ArenaEventKind | undefined;
  event?: { kind: ArenaEventKind; start: number; end: number; areas: ArenaSite[] };
  rng: number;
}

export type ArenaCue = { kind: 'campHit' | 'buff' | 'tonic' | 'ward' | 'revive' | 'lava' | 'campSlam';
  x: number; y: number; z: number; src?: string; amount?: number };
type Cue = (cue: ArenaCue) => void;
type Hazard = (player: ArenaFighter, damage: number, cue: 'lava'|'campSlam') => void;

export function createArenaWorld(stage: StageDefinition, seed: number, enabled = true): ArenaWorld {
  const layout = getArenaLayout(stage);
  const floor = ({x,z}: StagePoint) => groundHeight(stage,x,z);
  return { stage, layout, enabled, players: new Map(),
    monsters: layout.camps.map((p,i) => ({ ...p, y:floor(p), hp:48, maxHp:48, active:false, attackR:2.12,
      readyAt:sec(9+i*2), rearmsAt:0, warnedAt:-1, hitAt:-1, fallAt:-1 })),
    items: layout.items.map(p => ({ ...p, y:floor(p), nextAt:sec(p.kind === 'revive' ? 27 : p.kind === 'ward' ? 14 : 16), used:false })),
    nextEvent: sec(23 + (Math.abs(seed|0) % 6)), previousEvent: undefined, rng: (seed|0) || 15901241,
  };
}

function player(w: ArenaWorld, id: string): ArenaAdventurer {
  const found = w.players.get(id);
  if (found) return found;
  const opened = { buffUntil:0, wardUntil:0, revealUntil:0, lavaSince:0, lavaNextHit:0, revive:false, healing:false };
  w.players.set(id,opened);
  return opened;
}

function random(w: ArenaWorld) {
  let s = w.rng | 0;
  s ^= s << 13; s ^= s >>> 17; s ^= s << 5; w.rng = s;
  return (s >>> 0) / 4294967296;
}
export const arenaStaminaFactor = (w: ArenaWorld, id: string, tick: number) =>
  (w.players.get(id)?.buffUntil ?? 0) > tick ? 1.38 : 1;

export function useReviveAtKo(w: ArenaWorld, id: string): boolean {
  const entry = w.players.get(id);
  if (!entry?.revive) return false;
  entry.revive = false;
  return true;
}

export function revealArenaPlayer(w: ArenaWorld, id: string, tick: number) {
  if (w.enabled) {
    const s = player(w,id);
    s.revealUntil = Math.max(s.revealUntil,tick+sec(1.1));
  }
}

function inside(a: StagePoint, b: StagePoint, r: number) {
  return (a.x-b.x)**2 + (a.z-b.z)**2 <= r*r;
}
function onFloor(w: ArenaWorld, p: ArenaFighter, h = .52) {
  const dy = p.pos.y - groundHeight(w.stage,p.pos.x,p.pos.z);
  return p.alive && !p.falling && dy >= -.065 && dy <= h;
}
function collectable(w: ArenaWorld, p: ArenaFighter, site: TerrainVertex & {r:number}) {
  return inside(p.pos,site,site.r) && onFloor(w,p) && Math.abs(p.pos.y-site.y)<.8 &&
    !stageShotBlocked(w.stage,{...p.pos,y:p.pos.y+.45},{...site,y:site.y+.42});
}
function bushAt(w: ArenaWorld, p: ArenaFighter) {
  return onFloor(w,p,.67) ? w.layout.bushes.find(b=>inside(b,p.pos,b.r)) : undefined;
}
function fogActive(w: ArenaWorld, tick: number) {
  return w.event?.kind === 'fog' && tick >= w.event.start && tick < w.event.end;
}
export function arenaCanSee(w: ArenaWorld, observer: ArenaFighter, other: ArenaFighter, tick: number): boolean {
  if (!w.enabled || observer.id === other.id || !other.alive || !observer.alive) return true;
  const sight = w.players.get(observer.id);
  const enemy = w.players.get(other.id);
  if ((sight?.wardUntil ?? 0) > tick || (enemy?.revealUntil ?? 0) > tick) return true;
  if (inside(observer.pos,other.pos,1.65)) return true;
  const bush = bushAt(w,other);
  if (bush && bush.id !== bushAt(w,observer)?.id) return false;
  return !fogActive(w,tick) || inside(observer.pos,other.pos,7.4);
}

export function snapshotArenaPlayer(w: ArenaWorld, p: ArenaFighter, tick: number): ArenaPlayerSnapshot | undefined {
  if (!w.enabled || !p.alive) return undefined;
  const s = w.players.get(p.id);
  const bushId = bushAt(w,p)?.id;
  const fog = fogActive(w,tick), revealed = (s?.revealUntil ?? 0) > tick;
  const buffSec = left(s?.buffUntil ?? 0,tick);
  const wardSec = left(s?.wardUntil ?? 0,tick);
  if (!bushId && !fog && !revealed && !buffSec && !wardSec && !s?.revive && !s?.healing) return undefined;
  return { bushId, fog: fog || undefined, revealed: revealed || undefined, buffSec: buffSec || undefined,
    wardSec: wardSec || undefined, healing:s?.healing || undefined, revive:s?.revive || undefined };
}

export function snapshotArena(w: ArenaWorld, tick: number): ArenaWorldSnapshot | undefined {
  if (!w.enabled) return undefined;
  const e = w.event;
  return { monsters:w.monsters.map(p=>({id:p.id,x:p.x,y:p.y,z:p.z,r:p.r,hp:p.hp,maxHp:p.maxHp,active:p.active,attackR:p.attackR,
      attackIn:p.hitAt >= tick ? left(p.hitAt,tick) : undefined})),
    items:w.items.map(({id,x,y,z,kind,nextAt,used})=>({id,x,y,z,kind,active: !used && tick>=nextAt})),
    event:e ? {kind:e.kind, phase:tick<e.start?'warning':'active',remainingSec:left(tick<e.start?e.start:e.end,tick),areas:e.areas} : undefined,
    nextEventSec: e ? 0 : left(w.nextEvent,tick),
  };
}

export function hitArenaMonster(w: ArenaWorld, tick: number, a: ArenaFighter, b: ArenaMonsterSnapshot, amount: number, cue: Cue): boolean {
  if (!w.enabled || !a.alive || !(amount > 0)) return false;
  const mob = w.monsters.find(m=>m.id===b.id && m.active);
  if (!mob) return false;
  const actual = Math.min(mob.hp, Math.max(1, Math.round(amount)));
  mob.hp -= actual;
  revealArenaPlayer(w,a.id,tick);
  cue({kind:'campHit',src:a.id,x:mob.x,y:mob.y,z:mob.z,amount:actual});
  if (mob.hp <= 0) {
    mob.active = false; mob.readyAt = tick+sec(31); mob.fallAt = tick;
    mob.hitAt = -1; mob.warnedAt = -1; mob.rearmsAt = 0;
    player(w,a.id).buffUntil = tick+sec(16);
    cue({kind:'buff',src:a.id,...a.pos});
  }
  return true;
}

export function playableArenaMonsters(w: ArenaWorld): readonly ArenaMonsterSnapshot[] {
  return w.enabled ? w.monsters : [];
}

/** Fight-clock only, so event windows pause with ultimate cut-ins or local pause. */
export function stepArenaWorld(w: ArenaWorld, tick: number, fighters: readonly ArenaFighter[], hazard: Hazard, cue: Cue) {
  if (!w.enabled) return;
  if (w.event && tick >= w.event.end) {
    w.event = undefined;
    w.nextEvent = tick + sec(17 + 4*random(w));
  }
  if (!w.event && tick >= w.nextEvent) {
    const kind: ArenaEventKind = !w.previousEvent ? (random(w)<.5?'fog':'lava') : w.previousEvent==='fog'?'lava':'fog';
    w.previousEvent = kind;
    const side = random(w)<.5?0:2;
    w.event = { kind, start:tick+sec(3.1),end:tick+sec(kind==='lava'?10.6:12.1),
      areas:kind==='lava'?w.layout.lava.slice(side,side+2):[] };
  }
  const lava = w.event?.kind==='lava' && tick>=w.event.start ? w.event.areas : [];
  for (const p of fighters) {
    const s = player(w,p.id);
    s.healing = false;
    if (!p.alive) { s.buffUntil = 0; s.wardUntil = 0; s.lavaSince = 0; continue; }
    const standing = onFloor(w,p);
    if (standing && lava.some(a=>inside(p.pos,a,a.r))) {
      if (!s.lavaSince) s.lavaSince = tick;
      if (tick-s.lavaSince>=sec(.14) && tick>=s.lavaNextHit && !p.invuln) {
        s.lavaNextHit=tick+sec(.65);
        hazard(p,7,'lava');
      }
    } else s.lavaSince = 0;
    if (p.alive && standing && s.lavaSince===0 && tick-p.lastHitTick >= sec(3.2) &&
        p.hp < p.maxHp && w.layout.healing.some(a=>inside(a,p.pos,a.r))) {
      s.healing = true;
      p.hp = Math.min(p.maxHp,p.hp + p.maxHp*.052/TICK_RATE);
    }
  }
  for (const ground of w.items) {
    if (ground.used || tick < ground.nextAt) continue;
    const eligible = fighters.filter(p=>collectable(w,p,ground) &&
      (ground.kind!=='tonic' || p.hp<p.maxHp-3 || p.stamina<STAMINA_MAX-5))
      .sort((a,b)=>Math.hypot(a.pos.x-ground.x,a.pos.z-ground.z)-Math.hypot(b.pos.x-ground.x,b.pos.z-ground.z));
    const a=eligible[0];
    if (!a) continue;
    const s=player(w,a.id);
    if (ground.kind==='revive') { s.revive=true; ground.used=true; }
    if (ground.kind==='ward') s.wardUntil=tick+sec(10);
    if (ground.kind==='tonic') {
      a.hp=Math.min(a.maxHp,a.hp+a.maxHp*.15);
      a.stamina=Math.min(STAMINA_MAX,a.stamina+32);
    }
    ground.nextAt=tick+sec(24);
    cue({kind:ground.kind,src:a.id,x:ground.x,y:ground.y,z:ground.z});
  }
  for (const m of w.monsters) {
    if (!m.active) {
      if (tick>=m.readyAt) { m.active=true; m.hp=m.maxHp; m.rearmsAt=tick+sec(.8); }
      else continue;
    }
    const inCamp = (p: ArenaFighter) => p.alive && !p.falling && inside(m,p.pos,m.attackR) &&
      Math.abs(p.pos.y-m.y)<.65 && onFloor(w,p,.50) && !stageShotBlocked(w.stage,{...m,y:m.y+.45},{...p.pos,y:p.pos.y+.45});
    if (m.hitAt===tick) {
      for (const p of fighters) if (!p.invuln && inCamp(p)) hazard(p,9,'campSlam');
      m.hitAt=-1; m.warnedAt=-1; m.rearmsAt=tick+sec(2.25);
    }
    if (m.hitAt<0 && tick>=m.rearmsAt && fighters.some(inCamp)) {
      m.warnedAt=tick; m.hitAt=tick+sec(.68);
    }
    if (m.hp<m.maxHp && !fighters.some(p=>p.alive&&inside(m,p.pos,5.0)) && tick%TICK_RATE===0) m.hp=Math.min(m.maxHp,m.hp+4);
  }
}

/** A swept cylinder checks real travel and topography, not just the landing point. */
export function monsterSweep(w: ArenaWorld, from: TerrainVertex, to: TerrainVertex, width: number, before=1.00001,
                            skipId?: string): { monster: ArenaMonsterSnapshot; time: number } | undefined {
  let result: {monster:ArenaMonsterSnapshot;time:number} | undefined;
  const dx=to.x-from.x,dz=to.z-from.z,dd=dx*dx+dz*dz||1;
  for (const m of playableArenaMonsters(w)) {
    if (!m.active || m.id===skipId) continue;
    const t=Math.max(0,Math.min(1,((m.x-from.x)*dx+(m.z-from.z)*dz)/dd));
    if (t>=before) continue;
    const at={x:from.x+dx*t,z:from.z+dz*t,y:from.y+(to.y-from.y)*t};
    if (!inside(at,m,m.r+width) || at.y<m.y-.1 || at.y>m.y+1.55 || stageShotBlocked(w.stage,from,at)) continue;
    result={monster:m,time:t}; before=t;
  }
  return result;
}
