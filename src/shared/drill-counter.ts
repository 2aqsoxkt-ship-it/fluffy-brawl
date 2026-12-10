import { TICK_RATE } from './constants.js';
import { makeInput } from './protocol.js';
import type { MatchState } from './sim.js';
import { stageBarrierWaypoint } from './stages.js';
import { getChar } from './characters.js';
import type { InputFrame, Snapshot } from './types.js';

const FIRST_FEED = 60;
const NEXT_FEED = 105;
const CUE_LEAD = 19;
const CUE_NOW = 5;
const TEACHING_GAP = 1.64;
const FEED_MAX_GAP = 2.24;
const DODGE_WINDOW = 8;
const UNIQUE_PRESS_TICKS = 18;
const INPUT_MEMORY_TICKS = 60;

function ticksUntilFeed(worldTick: number) {
  const nextTick = worldTick + 1;
  if (nextTick <= FIRST_FEED) return FIRST_FEED - worldTick;
  return 1 + (NEXT_FEED - ((nextTick - FIRST_FEED) % NEXT_FEED)) % NEXT_FEED;
}

/** Feeds one readable normal at a time, leaving space after the dodge for an actual reply. */
export function counterDrillBotFrame(match: MatchState, botId: string, seq: number): InputFrame {
  if (match.phase !== 'fight' || match.cinematic) return makeInput(seq);
  const bot = match.players.find(p => p.id === botId && p.bot);
  const player = match.players.find(p => p.id !== botId && !p.bot);
  if (!bot?.alive || !player?.alive || bot.act || bot.falling || player.falling || bot.hitstun > 0 || bot.stunT > 0 ||
      (bot.action !== 'idle' && bot.action !== 'run')) return makeInput(seq);
  const dx = player.pos.x - bot.pos.x, dz = player.pos.z - bot.pos.z;
  const distance = Math.hypot(dx, dz);
  const until = ticksUntilFeed(match.worldTick);
  if (until === 1 && player.counterT <= 0 && match.worldTick >= bot.attackReadyTick && distance >= .4 &&
      distance <= FEED_MAX_GAP && Math.abs(bot.pos.y - player.pos.y) <= .7 &&
      (player.invuln <= 0 || player.action === 'dodge')) {
    return makeInput(seq, { attack: true, actionMx: dx / distance, actionMz: dz / distance });
  }
  if (distance < TEACHING_GAP + .08 || (distance <= FEED_MAX_GAP && until <= CUE_NOW + 1)) return makeInput(seq);
  const via = stageBarrierWaypoint(match.stage, bot.pos.x, bot.pos.z, player.pos.x, player.pos.z, getChar(bot.charId).radius);
  const mx = (via?.x ?? player.pos.x) - bot.pos.x, mz = (via?.z ?? player.pos.z) - bot.pos.z;
  const length = Math.hypot(mx, mz);
  if (length < .025) return makeInput(seq);
  const pace = distance > 4.5 ? .94 : .65;
  return makeInput(seq, { mx: mx / length * pace, mz: mz / length * pace });
}

interface Press {
  tick: number;
  dodge: boolean;
  attack: boolean;
}

/** The lesson reads the same authoritative dodge/counter events as a real fight. */
export class CounterDrill {
  private feeder: string | undefined;
  private step = 0;
  private tick = 0;
  private lastSnapshot = -1;
  private seq = -1;
  private fight = false;
  private perfectAt = -1;
  private failure = '';
  private noticeUntil = 0;
  private cue = '站在对手附近，等出拳提示再闪避。';
  private readonly presses = new Map<number, Press>();

  constructor(private readonly localId: string) {}

  observeInput(frame: InputFrame): void {
    if (!this.fight || this.step === 2 || !Number.isSafeInteger(frame.seq) || frame.seq <= this.seq) return;
    this.seq = frame.seq;
    const attack = !!(frame.attack || frame.charge || frame.s1 || frame.s2 || frame.s3);
    if (frame.dodge || attack) {
      this.presses.set(frame.seq, { tick: this.tick, dodge: !!frame.dodge, attack });
    }
    if (this.step === 1 && frame.dodge) {
      this.resetAttempt('已经闪开了。下次只闪一次，随后出手。');
    }
  }

  update(snap: Snapshot): void {
    if (snap.tick <= this.lastSnapshot || this.step === 2) return;
    this.lastSnapshot = snap.tick;
    if (snap.phase === 'countdown') return;
    this.fight = snap.phase === 'fight';
    const me = snap.players.find(p => p.id === this.localId);
    const bots = snap.players.filter(p => p.bot && p.id !== this.localId);
    if (!this.feeder && bots.length === 1) this.feeder = bots[0].id;
    const bot = bots.find(p => p.id === this.feeder);
    if (!me || !bot) return;
    if (!snap.cinematic) {
      this.tick = snap.rules ? Math.round((snap.rules.durationSec - snap.timeLeft) * TICK_RATE) : this.tick + 1;
    }
    for (const [seq, press] of this.presses) {
      if (this.tick - press.tick > INPUT_MEMORY_TICKS) this.presses.delete(seq);
    }

    for (const e of snap.events) {
      if (e.t === 'perfect' && e.src === me.id && e.attacker === bot.id &&
          e.castId !== undefined && e.castId === bot.actionCastId && /^combo[1-4]$/.test(bot.skill)) {
        const press = me.actionSeq === undefined ? undefined : this.presses.get(me.actionSeq);
        const age = press ? this.tick - press.tick : Infinity;
        const extraDodge = Array.from(this.presses).some(([seq, input]) =>
          seq !== me.actionSeq && input.dodge && this.tick - input.tick <= UNIQUE_PRESS_TICKS);
        if (me.action === 'dodge' && press?.dodge && age >= 1 && age <= DODGE_WINDOW && !extraDodge) {
          this.step = 1;
          this.perfectAt = this.tick;
          this.failure = '';
        } else {
          this.resetAttempt('别连按闪避。等下一次出拳提示，只按一次。');
        }
        continue;
      }
      if (e.t === 'counter' && e.src === me.id && this.step === 1) {
        const press = me.actionSeq === undefined ? undefined : this.presses.get(me.actionSeq);
        const matchingHit = e.castId !== undefined && e.castId === me.actionCastId &&
          snap.events.some(hit => hit.t === 'hit' && hit.castId === e.castId &&
            hit.src === me.id && hit.dst === bot.id && hit.dmg > 0);
        if (e.dst === bot.id && press?.attack && press.tick >= this.perfectAt && matchingHit) {
          this.step = 2;
          return;
        }
        this.resetAttempt('要在完美闪避之后出手，并反击出拳的对手。');
        continue;
      }
      if ((e.t === 'hit' || e.t === 'block') && e.src === bot.id && e.dst === me.id && this.step === 0) {
        this.fail(e.t === 'block' ? '格挡不算完美闪避。等下一拳，再按闪避。' : '这次没及时闪开。等下一次出拳提示。');
      }
    }

    if (this.step === 1 && (me.counter <= 0 || !me.alive || !this.fight)) {
      this.resetAttempt('反击窗口已经结束。等下一拳，重新试一次。');
    }
    const until = ticksUntilFeed(this.tick);
    const inReach = Math.hypot(bot.x - me.x, bot.z - me.z) <= FEED_MAX_GAP;
    this.cue = !this.fight ? '准备开始，等对手出拳再闪避。'
      : !inReach ? '靠近对手才会有出拳提示。'
      : me.dodgeCharges <= 0 ? '等闪避充能恢复，再接下一拳。'
      : until <= CUE_NOW || (bot.action === 'attack' && bot.actT <= (bot.actionTiming?.windup ?? 0)) ? '现在闪避！推向侧前方，轻点闪避。'
      : until <= CUE_LEAD ? '对手准备出拳，先别按。'
      : '站在对手附近，等出拳提示再闪避。';
  }

  get stage(): number { return this.step; }

  get hint(): string {
    if (this.step === 2) return '通过：完美闪避后成功反击。';
    if (this.step === 1) return '完美闪避！靠近这个对手，趁反击窗口还在点普攻。';
    return this.failure && this.tick < this.noticeUntil ? this.failure : this.cue;
  }

  private fail(hint: string) {
    this.failure = hint;
    this.noticeUntil = this.tick + Math.min(34, Math.max(1, ticksUntilFeed(this.tick) - CUE_LEAD));
  }

  private resetAttempt(hint: string) {
    this.step = 0;
    this.perfectAt = -1;
    this.fail(hint);
  }
}
