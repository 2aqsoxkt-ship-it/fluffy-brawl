import { ARENA_OBSTACLES, ARENA_R, ULT_COST } from './constants.js';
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
      s3: false,
      dodge: false,
      ult: false,
      swap: false,
      guard: false,
      charge: false,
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

    // 丝血或能量不足时，优先抢夺附近已刷新的补给能量球
    const wantBoost = p.hp / p.maxHp < 0.72 || p.energy < 75;
    let boostTarget: { x: number; z: number } | null = null;
    if (wantBoost && m.boosts) {
      let bestBd = 7.5;
      for (const b of m.boosts) {
        if (!b.active) continue;
        const bd = Math.hypot(b.x - p.pos.x, b.z - p.pos.z);
        if (bd < bestBd) {
          bestBd = bd;
          boostTarget = b;
        }
      }
    }

    if (boostTarget && d > 2.6) {
      const bdx = boostTarget.x - p.pos.x;
      const bdz = boostTarget.z - p.pos.z;
      const bl = Math.hypot(bdx, bdz) || 1;
      mx = bdx / bl;
      mz = bdz / bl;
      dash = true;
    } else if (this.mode === 'retreat') {
      mx = -nx * 0.9;
      mz = -nz * 0.9;
      dash = true;
    } else if (d > reach * 0.86) {
      mx = nx;
      mz = nz;
      dash = d > 2.8;
    } else {
      mx = nx * 0.25 + -nz * 0.8 * this.strafe;
      mz = nz * 0.25 + nx * 0.8 * this.strafe;
    }

    // 绕开场地实体障碍物
    for (const ob of ARENA_OBSTACLES) {
      const ox = p.pos.x - ob.x;
      const oz = p.pos.z - ob.z;
      const od = Math.hypot(ox, oz) || 1;
      const safe = ob.r + ch.radius + 1.1;
      if (od < safe) {
        const push = (safe - od) / safe;
        mx += (ox / od) * push * 1.4 - (oz / od) * push * 0.8 * this.strafe;
        mz += (oz / od) * push * 1.4 + (ox / od) * push * 0.8 * this.strafe;
      }
    }

    // 别把自己送出擂台
    const r = Math.hypot(p.pos.x, p.pos.z);
    if (r > ARENA_R * 0.78) {
      const pull = 1.25;
      mx += (-p.pos.x / r) * pull;
      mz += (-p.pos.z / r) * pull;
    }
    const ml = Math.hypot(mx, mz);
    if (ml > 1) {
      mx /= ml;
      mz /= ml;
    }

    const input: InputFrame = { ...blank, mx, mz, dash };

    const foeAttacking = foe.act !== null && foe.action !== 'idle';
    if (foeAttacking && d < 2.9 && this.dodgeCd <= 0) {
      const rRoll = Math.random();
      if (rRoll < 0.18 * this.difficulty && p.dodgeCharges > 0) {
        input.dodge = true;
        this.dodgeCd = 34;
        return input;
      }
      if (rRoll < 0.42 * this.difficulty && p.shield > 35 && !foe.act?.breaker) {
        input.guard = true;
        input.mx = 0;
        input.mz = 0;
        return input;
      }
    }

    // 对手正在格挡时，优先用破防技能或蓄力重击破盾
    if (foe.action === 'guard' && d < 3.2) {
      const brkIdx = ch.skills.findIndex((s) => s.breaker);
      if (brkIdx >= 0 && p.cd[brkIdx] <= 0) {
        if (brkIdx === 0) input.s1 = true;
        else if (brkIdx === 1) input.s2 = true;
        else input.s3 = true;
        this.skillCd = 45;
        return input;
      }
      if (this.atkCd <= 0) {
        input.charge = true;
        this.atkCd = 24;
        return input;
      }
    }

    if (p.energy >= ULT_COST && d < 4.4 && Math.random() < 0.5) {
      input.ult = true;
      return input;
    }

    if (d < 4.2 && this.skillCd <= 0 && Math.random() < 0.52 * this.difficulty) {
      const ready = [0, 1, 2].filter((idx) => p.cd[idx] <= 0);
      if (ready.length > 0) {
        const pick = ready[Math.floor(Math.random() * ready.length)];
        const s = ch.skills[pick];
        if (pick === 0) input.s1 = true;
        else if (pick === 1) input.s2 = true;
        else input.s3 = true;
        if (s.aim) {
          input.aimX = foe.pos.x + nx * 0.4;
          input.aimZ = foe.pos.z + nz * 0.4;
        }
        this.skillCd = s.cd * 30 * 0.45;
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
