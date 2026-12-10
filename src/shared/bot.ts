import { ULT_COST } from './constants.js';
import { getChar } from './characters.js';
import type { InputFrame } from './types.js';
import type { MatchState } from './sim.js';
import { emergencySkillSlot, nearestEnemy, hasMana } from './sim.js';
import { activeStatus } from './status-effects.js';
import { barrierContact, nearStageEdge, stageBarrierWaypoint } from './stages.js';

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
    // Cut-ins freeze reaction timers as well as the world; no hidden bot decisions.
    if (!p || !p.alive || m.phase !== 'fight' || m.cinematic) return blank;

    if (this.atkCd > 0) this.atkCd -= 1;
    if (this.skillCd > 0) this.skillCd -= 1;
    if (this.dodgeCd > 0) this.dodgeCd -= 1;
    if (this.timer > 0) this.timer -= 1;

    // Self-cleanse remains useful even when no opponent is currently visible.
    const desk = p.kit.skills[1];
    if (emergencySkillSlot(m, p) === 1) return { ...blank, s2: true };
    const free = p.action === 'idle' || p.action === 'run' || p.action === 'dash' || p.action === 'guard';
    if (desk.support === 'desk-cleanse' && free && m.worldTick >= p.ultimateControlUntil &&
        p.cd[1] <= 0 && hasMana(p, desk.manaCost) &&
        (p.slowMul > .29 || activeStatus(p.statuses, 'poisoned', m.worldTick) || activeStatus(p.statuses, 'disarmed', m.worldTick))) {
      return { ...blank, s2: true };
    }

    const foe = nearestEnemy(m, p, 40);
    if (!foe) {
      if (!m.world.enabled) return blank;
      // Search last seen area and then a new waypoint; never read a hidden opponent's coordinates.
      let aim = this.aim;
      if (!aim || Math.hypot(aim.x-p.pos.x,aim.z-p.pos.z)<1.6) {
        const sites = m.world.layout.healing;
        const i = (Math.floor(m.worldTick / 60) + p.spawnIndex) % (sites.length+1);
        aim = sites[i] ?? { x: 0, z: 0 };
        this.aim = aim;
      }
      const via = stageBarrierWaypoint(m.stage,p.pos.x,p.pos.z,aim.x,aim.z,getChar(p.charId).radius) ?? aim;
      const dx = via.x-p.pos.x, dz = via.z-p.pos.z;
      const d = Math.hypot(dx,dz) || 1;
      return { ...blank, mx:dx/d, mz:dz/d };
    }
    this.aim = { x:foe.pos.x,z:foe.pos.z };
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

    // 血量或护盾吃紧时，优先抢夺附近的补给。
    const wantBoost = p.hp / p.maxHp < 0.72 || p.shield < 58;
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

    const target = boostTarget && d > 2.6 ? boostTarget : foe.pos;
    if (this.mode !== 'retreat' && (boostTarget || d > reach * 0.86)) {
      const via = stageBarrierWaypoint(m.stage, p.pos.x, p.pos.z, target.x, target.z, ch.radius);
      if (via) {
        const dx = via.x - p.pos.x;
        const dz = via.z - p.pos.z;
        const length = Math.hypot(dx, dz);
        if (length > 0.14) { mx = dx / length; mz = dz / length; }
      }
    }
    for (const ob of m.stage.barriers) {
      const close = barrierContact(p.pos.x, p.pos.z, ch.radius + 0.75, ob);
      if (!close) continue;
      const push = Math.min(0.8, Math.hypot(close.x - p.pos.x, close.z - p.pos.z));
      mx += close.nx * push;
      mz += close.nz * push;
    }

    // 别把自己送出擂台
    const edge = nearStageEdge(m.stage, p.pos.x, p.pos.z);
    if (edge.clearance < 2.1 + ch.radius) {
      const pull = 1.25;
      mx -= edge.nx * pull;
      mz -= edge.nz * pull;
    }
    const ml = Math.hypot(mx, mz);
    if (ml > 1) {
      mx /= ml;
      mz /= ml;
    }

    const input: InputFrame = { ...blank, mx, mz, dash: dash && !p.sprintLock };
    const canSkill = (i: number) => p.cd[i] <= 0 && hasMana(p, p.kit.skills[i].manaCost);

    const foeAttacking = foe.act !== null && foe.action !== 'idle';
    const selfSupport = p.kit.skills[0].support;
    if (free && canSkill(0) && this.skillCd <= 0) {
      const guardApproach = selfSupport === 'relay-shield' && d < 4 && foeAttacking &&
        !activeStatus(p.statuses, 'relayShield', m.worldTick);
      const acceleration = selfSupport === 'light-step' && Math.hypot(mx, mz) > .55 && edge.clearance > 2.9 &&
        (this.mode === 'retreat' && d < 5 || this.mode === 'approach' && d >= 4 && d < 9);
      if (guardApproach || acceleration) {
        input.s1 = true;
        this.skillCd = 24;
        return input;
      }
    }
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
      const brkIdx = p.kit.skills.findIndex((s) => s.breaker && (s.id !== 'duo_s1' || p.lead === 1));
      if (brkIdx >= 0 && canSkill(brkIdx)) {
        if (brkIdx === 0) input.s1 = true;
        else if (brkIdx === 1) input.s2 = true;
        else input.s3 = true;
        this.skillCd = 45;
        return input;
      }
      if (this.atkCd <= 0 && m.worldTick + 1 >= p.attackReadyTick) {
        input.charge = true;
        this.atkCd = 24;
        return input;
      }
    }

    if (p.energy >= ULT_COST && hasMana(p, p.kit.ult.manaCost) && d < 4.4 && Math.random() < 0.5) {
      input.ult = true;
      return input;
    }

    if (d < 9.5 && this.skillCd <= 0 && Math.random() < 0.42 * this.difficulty) {
      const ready = [0, 1, 2].filter((idx) => {
        const skill = p.kit.skills[idx];
        return !skill.support && canSkill(idx) && d < (skill.aim ? skill.range * 0.92 : Math.min(3.0, skill.range + 0.55));
      });
      if (ready.length > 0) {
        const pick = ready[Math.floor(Math.random() * ready.length)];
        const s = p.kit.skills[pick];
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

    if (d < reach + 0.25 && this.atkCd <= 0 && m.worldTick + 1 >= p.attackReadyTick) {
      input.attack = true;
      this.atkCd = 7 + Math.floor(Math.random() * 7);
    }

    if (p.charId === 'duo' && Math.random() < 0.004) input.swap = true;

    return input;
  }
}
