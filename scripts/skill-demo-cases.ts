import { getChar } from '../src/shared/characters.js';
import { resolveLoadout, skillPicks } from '../src/shared/loadouts.js';
import type { SkillSlot, SkillVariant } from '../src/shared/loadouts.js';
import { makeInput } from '../src/shared/protocol.js';
import { applyStatusEffect } from '../src/shared/status-effects.js';
import { getSkillMechanic } from '../src/shared/skill-mechanics.js';
import { createMatch, setPlayerInput, stepMatch } from '../src/shared/sim.js';
import type { MatchState } from '../src/shared/sim.js';
import { groundHeight } from '../src/shared/stages.js';
import type { CharId, InputFrame, SimEvent, Snapshot } from '../src/shared/types.js';

type Key = SkillSlot | 'ult';
type Case = { charId: CharId; slot: Key; variant: SkillVariant };
const HEROES = ['duo', 'office', 'girl'] as const;
export const demoCases: Case[] = HEROES.flatMap(charId => [
  ...([0, 1, 2] as const).flatMap(slot => skillPicks(charId, slot).map(({ variant }) => ({ charId, slot, variant }))),
  { charId, slot: 'ult' as const, variant: 'base' as const },
]);
export const clipId = ({ charId, slot, variant }: Case) => slot === 'ult' ? charId + '-ult' : `${charId}-${slot + 1}-${variant}`;
const feature: Record<string, string> = {
  'duo-1-base': '撞中就交换领队',
  'duo-1-alt': '起手减免一次普攻伤害，随后回血',
  'duo-2-base': '抛猫标记，普攻可追一步',
  'duo-2-alt': '折返还能命中，并让对手沉默',
  'duo-3-base': '扑中后双星追上',
  'duo-3-alt': '再次按下，回到落点标记',
  'duo-ult': '先卷近，再把对手甩出去',
  'office-1-base': '转椅外推，拉开距离',
  'office-1-alt': '反转往里扫，命中后短暂缴械',
  'office-2-base': '踩进咖啡圈会减速、中毒',
  'office-2-alt': '延迟吸回，控制只结算一次',
  'office-3-base': '落点先预警，爆炸只打一次',
  'office-3-alt': '延迟余震可冻结对手',
  'office-ult': '沿起手方向猛冲',
  'girl-1-base': '低滑避开直线飞物',
  'girl-1-alt': '铲中才急停退回',
  'girl-2-base': '重摆破开普通格挡',
  'girl-2-alt': '用轻扫截住冲刺',
  'girl-3-base': '挑空后接一次空中普攻，不再击飞',
  'girl-3-alt': '腾空后用闪避急停落地',
  'girl-ult': '追同一个目标，不换人',
};

function point(m: MatchState, i: number, x: number, z: number) {
  const p = m.players[i];
  p.pos = { x, y: groundHeight(m.stage, x, z), z };
  p.face = i === 0 ? Math.PI / 2 : -Math.PI / 2;
  p.velX = p.velZ = p.vy = 0;
  p.invuln = 0;
}
const loadoutFor = (c: Case) => {
  const loadout: [SkillVariant, SkillVariant, SkillVariant] = ['base', 'base', 'base'];
  if (c.slot !== 'ult') loadout[c.slot] = c.variant;
  return loadout;
};
type Defense = 'side' | 'back' | 'roll' | 'block' | 'distance';

interface Shot {
  frames: Snapshot[];
  court: Defense | 'hit';
  keyAt: number;
  startAt: number;
  tags: string[];
}
const hitOn = (events: SimEvent[], src: string, skill?: string) => events.some(e => e.t === 'hit' && e.src === src && (!skill || e.skill === skill));
const tagsFor = (frame: Snapshot) => frame.events.flatMap(e => e.t === 'mechanic' && e.src === 'p' ? [e.mechanic + ':' + e.cue] : []);

function play(c: Case, defense: Defense | 'hit', delay: number, distanceShift = 0): Shot | null {
  const id = clipId(c), loadout = loadoutFor(c);
  const kit = resolveLoadout(c.charId, loadout);
  const move = c.slot === 'ult' ? kit.ult : kit.skills[c.slot];
  const foe: CharId = id === 'girl-1-base' ? 'duo' : c.charId === 'girl' ? 'office' : 'girl';
  const m = createMatch([{ id: 'p', name: getChar(c.charId).short, charId: c.charId, loadout },
    { id: 'f', name: '演示对手', charId: foe },
    ...(id === 'duo-2-alt' && defense === 'hit' ? [{ id: 'second', name: '折返目标', charId: 'office' as const }] : [])],
  51, 'harbor');
  m.phase = 'fight';
  m.boosts.forEach(b => { b.active = false; });
  m.upgradeChipDelay = 1000;
  const p = m.players[0], f = m.players[1];
  p.maxHp = p.hp = f.maxHp = f.hp = 360;
  if (m.players[2]) m.players[2].hp = m.players[2].maxHp = 360;
  p.energy = 100;
  let x = 1.50, z = 0;
  if (id === 'duo-2-base' || id === 'office-2-base' || id === 'girl-1-base') x = 3.8;
  if (id === 'duo-2-alt') x = 7.1;
  if (id === 'duo-3-base') x = 2.83;
  if (id === 'duo-3-alt') x = 2.42;
  if (id === 'office-2-alt') x = 4.45;
  if (id.startsWith('office-3-')) x = 6.1;
  if (id === 'office-3-alt' && defense === 'hit') z = 2.55;
  if (id === 'girl-2-alt' && defense === 'hit') x = 2.7;
  if (id.endsWith('-ult')) x = 1.88;
  if (defense === 'distance') x += distanceShift;
  point(m, 0, 0, 0);
  point(m, 1, x, z);
  if (m.players[2]) point(m, 2, 4.2, 2.0);
  const key = c.slot === 'ult' ? 'ult' : (['s1', 's2', 's3'] as const)[c.slot];
  const aim = id.startsWith('office-3-') ? 6 : id.startsWith('office-2-') ? 3.8 :
    id === 'duo-2-alt' ? 8 : id === 'duo-2-base' ? 5 : x;
  const press = (who: string, input: Partial<InputFrame>) => {
    const actor = m.players.find(a => a.id === who)!;
    setPlayerInput(m, who, makeInput((actor.input.latest?.seq ?? 0) + 1, { actionMx: who === 'p' ? 1 : -1, actionMz: 0, ...input }));
  };
  const first = 13;
  const frames: Snapshot[] = [];
  let started = false, keyAt = 0, startAt = first, secondaryAt = -1, movingSince = -1;
  const tags: string[] = [];
  let attackEvents: SimEvent[] = [];
  for (let tick = 0; tick < (c.slot === 'ult' ? 128 : id === 'duo-2-alt' ? 110 : 96); tick++) {
    const prev = frames.at(-1);
    if (!started && tick >= first &&
        (id !== 'girl-1-base' || defense !== 'hit' || (prev?.projs.some(a => a.x < 2.7) ?? false))) {
      press('p', { [key]: true, aimX: aim, aimZ: 0 });
      started = true;
      startAt = tick;
    }
    if (defense === 'hit') {
      if (tick === first && id === 'duo-1-alt') press('f', { attack: true });
      if (tick === first && id === 'girl-1-base') press('f', { s2: true, aimX: -3, aimZ: 0 });
      if (tick === first && id === 'girl-2-base') press('f', { guard: true });
      if (tick === first && id === 'girl-2-alt') press('f', { dash: true, mx: -1, mz: 0 });
      const pSnap = prev?.players.find(a => a.id === 'p');
      if (secondaryAt < 0 && pSnap?.mechanicReady?.id === 'fetch-tag' && pSnap.action === 'idle') {
        press('p', { attack: true }); secondaryAt = tick;
      }
      if (secondaryAt < 0 && pSnap?.mechanicReady?.id === 'landing-perch') {
        press('p', { s3: true }); secondaryAt = tick;
      }
      if (secondaryAt < 0 && pSnap?.airChaseReady && id === 'girl-3-base') {
        press('p', { attack: true }); secondaryAt = tick;
      }
      if (secondaryAt < 0 && pSnap?.mechanicReady?.id === 'air-brake') {
        press('p', { dodge: true, actionMx: -1 }); secondaryAt = tick;
      }
      if (movingSince < 0 && id === 'duo-2-alt' && prev?.projs.some(pr => pr.returning)) {
        press('second', { dash: true, mx: 0, mz: -1 }); movingSince = tick;
      }
      if (movingSince < 0 && id === 'office-3-alt' && prev?.zones.some(a => a.mechanic === 'lob-aftershock')) {
        press('f', { dash: true, mx: 0, mz: -1 }); movingSince = tick;
      }
      if (movingSince >= 0 && tick - movingSince === 18) press(id === 'duo-2-alt' ? 'second' : 'f', { mx: 0, mz: 0 });
    } else if (defense === 'block') {
      if (tick === Math.max(1, first + delay)) press('f', { guard: true });
    } else {
      const cutoff = Math.max(1, first + delay);
      if (tick === cutoff && defense !== 'distance') {
        const sidestep = defense === 'side' || defense === 'roll';
        const mx = sidestep ? 0 : 1, mz = sidestep ? 1 : 0;
        press('f', { mx, mz, dash: true, dodge: defense === 'roll', actionMx: mx, actionMz: mz });
      }
      if (tick === cutoff + (c.slot === 'ult' ? 45 : 26) && defense !== 'distance') press('f', { mx: 0, mz: 0 });
    }
    const snap = stepMatch(m);
    frames.push(snap);
    attackEvents = attackEvents.concat(snap.events);
    const tokens = tagsFor(snap);
    tags.push(...tokens);
    const hit = hitOn(snap.events, 'p', move.id);
    if (hit || tokens.some(t => t.endsWith(':trigger')) || snap.events.some(e => e.t === 'block' && e.src === 'p'))
      keyAt = tick;
  }
  if (!started || !p.alive || !f.alive) return null;
  const cast = attackEvents.some(e => (e.t === 'cast' || e.t === 'ult') && e.src === 'p' && e.skill === move.id);
  const lands = hitOn(attackEvents, 'p', move.id);
  const touched = attackEvents.some(e => e.t === 'guardbreak' && e.src === 'p');
  if (!cast) return null;
  if (defense === 'hit') {
    // Some movement skills demonstrate the triggered mechanic rather than damaging a target.
    if (!lands && !touched && !tags.some(t => t.endsWith(':trigger'))) return null;
  } else if (defense === 'block') {
    if (lands || touched || !attackEvents.some(e => e.t === 'block' && e.src === 'p')) return null;
  } else if (lands || touched || f.hp !== f.maxHp) return null;
  if (defense === 'roll' && !attackEvents.some(e => e.t === 'dodge' && e.src === 'f')) return null;
  const lastFrame = defense === 'hit' ? Math.min(frames.length, Math.max(keyAt + 25, first + 51))
    : Math.min(frames.length, Math.max(keyAt + 23, first + (c.slot === 'ult' ? 76 : id.includes('-3-') ? 60 : 49)));
  return { frames: frames.slice(0, lastFrame), court: defense, keyAt, startAt, tags };
}

const SUPPORT_COPY = {
  'duo-1-support': ['接招前开护盾，先扣护盾再扣血量', '护盾到时消失，别把护盾当成无敌'],
  'office-2-support': ['冰冻时点按，解除控制并获得短时保护', '主动使用也有短时保护，不会打到对手'],
  'girl-1-support': ['点按加速，不必冲刺也能拉开距离', '增益到时回到正常速度，冲刺仍用体力'],
} as const;

function playSupport(c: Case, second: boolean): Shot {
  const loadout = loadoutFor(c), id = clipId(c);
  const m = createMatch([{ id:'p', name:getChar(c.charId).short, charId:c.charId, loadout },
    { id:'f', name:'演示对手', charId:c.charId === 'girl' ? 'office' : 'girl' }], 51, 'harbor');
  m.phase = 'fight';
  m.boosts.forEach(b => { b.active = false; });
  m.upgradeChipDelay = 1000;
  const p = m.players[0], f = m.players[1];
  const first = 13;
  point(m, 0, 0, 0);
  point(m, 1, id === 'duo-1-support' && !second ? 1.28 : 2.85, second ? -1 : 0);
  const press = (who: 'p' | 'f', input: Partial<InputFrame>) => {
    const actor = who === 'p' ? p : f;
    setPlayerInput(m, who, makeInput((actor.input.latest?.seq ?? 0) + 1, input));
  };
  const frames: Snapshot[] = [];
  let keyAt = first, confirmed = false, maxBoost = 0, consumedShield = false;
  const tags: string[] = [];
  for (let tick = 0; tick < (second ? 110 : 75); tick++) {
    if (tick === first - 6 && id === 'office-2-support' && !second) applyStatusEffect(p.statuses, 'frozen', m.worldTick, f.id);
    if (tick === first) press('p', { [c.slot === 1 ? 's2' : 's1']: true });
    if (id === 'duo-1-support' && !second && tick === first + 9) press('f', { attack:true, actionMx:-1, actionMz:0 });
    if (id === 'girl-1-support' && tick === first + 10) press('p', { mx:second ? 0 : -.8,mz:second ? .8 : 0 });
    if (id === 'girl-1-support' && tick === first + (second ? 72 : 35)) press('p', {});
    const snap = stepMatch(m);
    frames.push(snap);
    const audience = snap.players[0];
    maxBoost = Math.max(maxBoost, audience.moveBoost ?? 0);
    if (audience.statuses?.some(s => s.id === 'relayShield' && s.strength !== undefined && s.strength < 18)) consumedShield = true;
    if (snap.events.some(e => e.src === 'p' && e.t === 'support')) {
      confirmed = true;
      keyAt = tick;
      tags.push(...snap.events.flatMap(e => e.src === 'p' && e.t === 'support' ? [e.kind + ':applied'] : []));
    }
    if (snap.events.some(e => e.t === 'hit' && e.src === 'p')) throw Error('Support deal damage ' + id);
  }
  if (!confirmed || f.hp !== f.maxHp || (id === 'duo-1-support' && !second && !consumedShield) ||
      id === 'girl-1-support' && maxBoost <= 0 ||
      id === 'office-2-support' && !second && (!frames[first - 1].players[0].statuses?.some(s => s.id === 'frozen') ||
        frames[keyAt].players[0].statuses?.some(s => s.id === 'frozen'))) throw Error('Support not verified: ' + id + ' @' + keyAt);
  return { frames, court:second ? 'distance' : 'hit', keyAt, startAt:first, tags };
}

export function planDemo(c: Case) {
  const id = clipId(c);
  const protagonist = getChar(c.charId);
  const kit = resolveLoadout(c.charId, loadoutFor(c));
  const move = c.slot === 'ult' ? kit.ult : kit.skills[c.slot];
  if (c.variant === 'support') {
    const copy = SUPPORT_COPY[id as keyof typeof SUPPORT_COPY];
    return { id, hero: protagonist.short, label: move.name, hitCaption: copy[0], defenseCaption: copy[1],
      mechanicId: 'support' in move ? move.support : undefined, hit: playSupport(c, false), defense: playSupport(c, true), support:true };
  }
  const mechanic = getSkillMechanic(move.id, c.variant);
  const hit = play(c, 'hit', 0);
  const opponents: [Defense, number, number?][] = [
    ...(id === 'girl-2-alt' ? [['block', 0] as [Defense, number]] : []),
    ['roll', 1], ['roll', -3], ['side', -4], ['side', -7], ['back', -6], ['block', 0],
    ['distance', 0, 2.1], ['distance', 0, 4.1], ['distance', 0, 6.4],
  ];
  const defense = opponents.map(([mode, when, shift]) => play(c, mode, when, shift)).find(Boolean);
  if (!hit || !defense) throw new Error(`Could not verify ${id}: primary=${Boolean(hit)} / defense=${Boolean(defense)}`);
  return { id, hero: protagonist.short, label: move.name, hitCaption: feature[id],
    defenseCaption: { side: '看到蓄势，侧移出攻击方向', back: '先向后拉开距离', roll: '看到起手，侧向闪避',
      block: '保持格挡，接住这一招', distance: '留在有效范围外', hit: '' }[defense.court],
    mechanicId: mechanic?.id, hit, defense };
}
