import { ARENA_R, ULT_COST } from './constants.js';
import { getChar } from './characters.js';
import type { InputFrame } from './types.js';
import type { MatchState } from './sim.js';
import { nearestEnemy } from './sim.js';

/** 简易行为树 AI：接近 → 立回 → 出招 → 撤退，供人机与断线托管使用 */
export class BotBrain {
  seq = 0;
  private atkCd = 0;
  private skillCd = 0;
  private dodgeCd = 0;
  private strafe = 1;
  private timer = 0;
  private mode: 'approach' | 'strafe' | 'retreat' = 'approach';
  private aim: { x: number; z: number } | null = null;

  constructor(
    public id: string,
    public difficulty = 1,
  ) {}

  update(m: MatchState): InputFrame {
    this.seq += 1;
    const p = m.players.find((x) => x.id === this.id);
    const blank: InputFrame = {
      seq: this.seq,
      mx: 0,
      mz: 0,
      dash: false,
      attack: false,
      s1: false,
      s2: false,
      dodge: false,
      ult: false,
      swap: false,
      aimX: null,
      aimZ: null,
    };
    if (!p || !p.alive || m.phase !== 'fight') return blank;

    if (this.atkCd > 0) this.atkCd -= 1;
    if (this.skillCd > 0) this.skillCd -= 1;
    if (this.dodgeCd > 0) this.dodgeCd -= 1;
    if (this.timer > 0) this.timer -= 1;

    const foe = nearestEnemy(m, p, 20);
    if (!foe) return blank;
    const dx = foe.pos.x - p.pos.x;
    const dz = foe.pos.z - p.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    const nx = dx / d;
    const nz = dz / d;
    const ch = getChar(p.charId);
    const reach = ch.combo[0].range + ch.radius;

    if (this.timer <= 0) {
      this.timer = 18 + Math.random() * 24;
      this.strafe = Math.random() < 0.5 ? -1 : 1;
      const lowHp = p.hp / p.maxHp < 0.35;
      this.mode = lowHp && Math.random() < 0.45 ? 'retreat' : d > 3.2 ? 'approach' : 'strafe';
    }

    let mx = 0;
    let mz = 0;
    let dash = false;

    if (this.mode === 'retreat') {
      mx = -nx * 0.9;
      mz = -nz * 0.9;
      dash = true;
    } else if (d > reach * 0.86) {
      mx = nx;
      mz = nz;
      dash = d > 2.6;
    } else {
      mx = nx * 0.25 + -nz * 0.8 * this.strafe;
      mz = nz * 0.25 + nx * 0.8 * this.strafe;
    }

    // 别把自己送出擂台
    const r = Math.hypot(p.pos.x, p.pos.z);
    if (r > ARENA_R * 0.72) {
      const pull = 1.2;
      mx += (-p.pos.x / r) * pull;
      mz += (-p.pos.z / r) * pull;
      const l = Math.hypot(mx, mz) || 1;
      mx /= l;
      mz /= l;
    }

    const input: InputFrame = { ...blank, mx, mz, dash };

    const foeAttacking = foe.act !== null && foe.action !== 'idle';
    if (foeAttacking && d < 2.9 && this.dodgeCd <= 0) {
      if (Math.random() < 0.35 * this.difficulty) {
        input.dodge = true;
        this.dodgeCd = 22;
        return input;
      }
    }

    if (p.energy >= ULT_COST && d < 4.4 && Math.random() < 0.5) {
      input.ult = true;
      return input;
    }

    if (d < 3.4 && this.skillCd <= 0 && Math.random() < 0.5 * this.difficulty) {
      const s1 = ch.skills[0];
      const s2 = ch.skills[1];
      const pickS2 = Math.random() < 0.45;
      const s = pickS2 ? s2 : s1;
      const cdReady = p.cd[pickS2 ? 1 : 0] <= 0;
      if (cdReady) {
        if (pickS2) {
          input.s2 = true;
          input.aimX = foe.pos.x + nx * 0.4;
          input.aimZ = foe.pos.z + nz * 0.4;
        } else {
          input.s1 = true;
        }
        this.skillCd = s.cd * 30 * 0.5;
        return input;
      }
    }

    if (d < reach + 0.25 && this.atkCd <= 0) {
      input.attack = true;
      this.atkCd = 7 + Math.floor(Math.random() * 7);
    }

    if (p.charId === 'duo' && Math.random() < 0.004) input.swap = true;

    return input;
  }
}
