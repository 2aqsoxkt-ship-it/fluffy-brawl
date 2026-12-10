import { basicAttackProfile, withinBasicAttackReach } from './basic-attack-targeting.js';
import { getChar } from './characters.js';
import type { InputFrame, Snapshot } from './types.js';

const STICK = .27;
const RETREAT_MARGIN = .35;
const EXPIRE = 30;
type Press = { moving: boolean; tick: number };

export class WalkAttackDrill {
  private step = 0;
  private tick = -1;
  private input: InputFrame | null = null;
  private presses = new Map<number, Press>();
  private previous: { x: number; z: number; distance: number } | null = null;
  private candidate: { castId: number; reach: number } | null = null;
  private retreat = 0;
  private distanceOnHit = 0;
  private failed = false;

  constructor(private readonly localId: string) {}

  get stage() { return this.step; }
  get hint() {
    if (this.step === 0) return '推摇杆向人机靠近，直到它碰到你的普攻范围圈。';
    if (this.step === 1) return this.failed
      ? '这次没算走 A。左手继续推摇杆，右手轻点普攻打中人机。'
      : '别松左摇杆，右手轻点一下普攻，打中人机。';
    if (this.step === 2) return '已命中！把摇杆推向远离人机的方向，拉出攻击范围。';
    return '靠近、命中、拉开，完成！';
  }

  observeInput(frame: InputFrame) {
    if (this.input && frame.seq <= this.input.seq) return;
    this.input = frame;
    if (frame.attack) this.presses.set(frame.seq, {
      moving: Math.hypot(frame.actionMx ?? frame.mx, frame.actionMz ?? frame.mz) >= STICK,
      tick: this.tick,
    });
  }

  resetInput() {
    this.input = null;
    this.presses.clear();
    this.previous = null;
    if (this.step < 2) this.candidate = null;
  }

  update(snap: Snapshot) {
    if (this.step === 3 || snap.tick <= this.tick) return;
    this.tick = snap.tick;
    if (snap.phase !== 'fight') return;
    const player = snap.players.find(p => p.id === this.localId);
    const bot = snap.players.find(p => p.bot && p.id !== this.localId);
    if (!player?.alive || !bot?.alive) {
      this.resetInput();
      this.step = 0;
      this.retreat = 0;
      return;
    }

    for (const [seq, press] of this.presses) {
      if (snap.tick - press.tick > EXPIRE) this.presses.delete(seq);
    }
    const dx = bot.x - player.x, dz = bot.z - player.z, distance = Math.hypot(dx, dz);
    const towards = (dx * (this.input?.mx ?? 0) + dz * (this.input?.mz ?? 0)) / Math.max(distance, .01);
    const range = basicAttackProfile(player.charId, player.nextCombo).range;
    const radius = getChar(bot.charId).radius;
    const inside = withinBasicAttackReach(player, bot, range, radius);
    const previous = this.previous;
    this.previous = { x: player.x, z: player.z, distance };
    if (this.step === 0 && inside && previous && previous.distance - distance > .008 &&
        towards > STICK && (player.action === 'run' || player.action === 'dash')) this.step = 1;
    if (this.step === 1) {
      const seq = player.actionSeq;
      const castId = player.actionCastId;
      if (player.action === 'attack' && seq !== undefined && castId !== undefined && this.presses.has(seq)) {
        const press = this.presses.get(seq)!;
        this.presses.delete(seq);
        if (press.moving && player.basicAttackLock?.kind === 'player' && player.basicAttackLock.id === bot.id) {
          this.candidate = { castId, reach: range + radius };
          this.failed = false;
        } else {
          this.failed = true;
        }
      }
      if (this.candidate && snap.events.some(event => event.t === 'hit' && event.basic === true &&
          event.src === this.localId && event.dst === bot.id && event.castId === this.candidate!.castId && event.dmg > 0)) {
        this.step = 2;
        this.retreat = 0;
        this.distanceOnHit = distance;
      } else if (this.candidate && snap.events.some(event => event.t === 'outcome' &&
          event.src === this.localId && event.castId === this.candidate!.castId)) {
        this.candidate = null;
        this.failed = true;
      } else if (!this.candidate && !inside && distance > range + radius + RETREAT_MARGIN) {
        this.step = 0;
        this.failed = false;
      }
      return;
    }
    if (this.step === 2 && previous && towards < -STICK && (player.action === 'run' || player.action === 'dash')) {
      this.retreat += Math.max(0, ((player.x - previous.x) * -dx + (player.z - previous.z) * -dz) / Math.max(distance, .01));
      if (this.retreat >= .24 && distance - this.distanceOnHit >= .35 &&
          distance >= Math.max(range + radius, this.candidate?.reach ?? 0) + RETREAT_MARGIN) this.step = 3;
    }
  }
}
