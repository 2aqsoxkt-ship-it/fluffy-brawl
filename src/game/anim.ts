import type { ActionKind, CharId } from '../shared/types.js';

export interface AnimInput {
  action: ActionKind;
  actT: number;
  actDur: number;
  time: number;
  moving: boolean;
  dashing: boolean;
  airborne: boolean;
  charId: CharId;
  lead: number;
  comboIndex: number;
  skill: string;
  alive: boolean;
  hitstun: number;
}

export interface Pose {
  x: number;
  y: number;
  z: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  sx: number;
  sy: number;
  sz: number;
  subX: number;
  subZ: number;
  subY: number;
  subRotY: number;
  subScale: number;
  /** 主模型可见度（双人角色切换时用） */
  mainVisible: boolean;
  subVisible: boolean;
}

const TAU = Math.PI * 2;
const easeOut = (t: number) => 1 - (1 - t) * (1 - t);
const easeIn = (t: number) => t * t;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

export function restPose(): Pose {
  return {
    x: 0,
    y: 0,
    z: 0,
    rotX: 0,
    rotY: 0,
    rotZ: 0,
    sx: 1,
    sy: 1,
    sz: 1,
    subX: -0.58,
    subZ: -0.26,
    subY: 0,
    subRotY: 0,
    subScale: 0.86,
    mainVisible: true,
    subVisible: true,
  };
}

/**
 * 无骨骼模型的"弹性动画"：把 squash & stretch / 倾斜 / 翻滚 / 自转
 * 组合成读得懂的招式和位移，靠曲线而不是骨骼。
 */
export function computePose(a: AnimInput): Pose {
  const p = restPose();
  const t = a.time;
  const duo = a.charId === 'duo';
  p.subVisible = duo;
  p.mainVisible = true;
  if (duo) {
    // 领队决定谁在台前：主模型始终是领队，副手在侧后方
    p.subScale = 0.82;
  }

  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;
  const idleBreath = Math.sin(t * 2.4) * 0.018;
  const idleBob = Math.sin(t * 2.4) * 0.022;

  if (!a.alive) {
    p.rotZ = Math.min(Math.PI * 0.5, prog * 2.2) * (a.lead === 0 ? 1 : -1);
    p.y = -0.16;
    p.sy = 0.94;
    p.subVisible = false;
    return p;
  }

  switch (a.action) {
    case 'idle':
    case 'respawn': {
      p.y = idleBob;
      p.sy = 1 + idleBreath;
      p.sx = 1 - idleBreath * 0.7;
      p.sz = 1 - idleBreath * 0.7;
      p.rotY = Math.sin(t * 1.1) * 0.04;
      if (duo) {
        p.subY = Math.sin(t * 2.4 + 1.6) * 0.03;
        p.subZ = -0.26 + Math.sin(t * 3) * 0.02;
      }
      break;
    }
    case 'run':
    case 'dash': {
      const freq = a.dashing ? 15 : 11;
      const hop = Math.abs(Math.sin(t * freq));
      p.y = hop * (a.dashing ? 0.14 : 0.1);
      p.rotX = 0.2 + (a.dashing ? 0.16 : 0);
      p.sy = 1 + (1 - hop) * 0.08;
      p.sx = 1 - (1 - hop) * 0.05;
      p.sz = p.sx;
      p.rotZ = Math.sin(t * freq * 0.5) * 0.06;
      if (duo) {
        p.subX = -0.58 - Math.sin(t * freq) * 0.04;
        p.subZ = -0.26;
        p.subY = hop * 0.1;
        p.subRotY = Math.sin(t * freq) * 0.1;
      }
      break;
    }
    case 'attack': {
      const combo = Math.max(1, a.comboIndex || 1);
      const swing = combo % 2 === 0 ? -1 : 1;
      if (prog < 0.34) {
        const k = easeOut(prog / 0.34);
        p.rotX = -0.22 * k;
        p.rotZ = 0.16 * swing * k;
        p.x = -0.06 * k;
        p.sy = 1 - 0.05 * k;
        p.sx = 1 + 0.06 * k;
        p.sz = 1 + 0.06 * k;
        p.z = -0.05 * k;
      } else if (prog < 0.62) {
        const k = (prog - 0.34) / 0.28;
        const hit = Math.sin(k * Math.PI);
        p.rotX = 0.34 * hit - 0.1 * (1 - hit);
        p.rotZ = -0.24 * swing * hit;
        p.z = 0.24 * hit;
        p.x = 0.1 * swing * hit;
        p.sy = 1 + 0.1 * hit;
        p.sx = 1 - 0.06 * hit;
        p.sz = 1 - 0.06 * hit;
      } else {
        const k = easeOut((prog - 0.62) / 0.38);
        p.rotX = 0.1 * (1 - k);
        p.rotZ = -0.06 * swing * (1 - k);
        p.z = 0.06 * (1 - k);
      }
      if (duo) {
        p.subX = -0.58 + 0.14 * p.z;
        p.subZ = -0.26 + 0.24 * p.z;
        p.subY = 0.08 * p.z;
        p.subRotY = p.rotZ * 2;
      }
      break;
    }
    case 'skill1':
    case 'skill2': {
      const spin = a.skill === 'office_s1';
      if (spin) {
        p.rotY = prog * TAU * 2;
        p.y = Math.sin(prog * Math.PI) * 0.12;
        p.rotZ = 0.16;
        p.sx = 1.06;
        p.sz = 1.06;
        p.sy = 0.96;
        p.subVisible = duo;
        if (duo) p.subRotY = prog * TAU;
      } else if (a.skill === 'office_s2' || a.skill === 'duo_s2') {
        // 抛掷
        if (prog < 0.4) {
          const k = easeOut(prog / 0.4);
          p.rotX = -0.35 * k;
          p.y = 0.08 * k;
          p.sy = 1.04;
        } else {
          const k = easeOut((prog - 0.4) / 0.6);
          p.rotX = -0.35 + 0.6 * k;
          p.z = 0.2 * Math.sin(k * Math.PI);
        }
        if (duo) {
          p.subX = 0.22;
          p.subZ = 0.08;
          p.subY = 0.92 + prog * 0.48;
          p.subRotY = prog * TAU * 1.6;
          p.subScale = 0.72;
        }
      } else if (a.skill === 'girl_s1') {
        // 滑铲：低姿态前冲
        p.rotX = 0.9;
        p.y = -0.05 * Math.sin(prog * Math.PI);
        p.sy = 0.78;
        p.sx = 1.12;
        p.sz = 1.12;
        p.z = 0.1;
      } else {
        // 通用重击（铁山靠 / 重甩）
        const wind = prog < 0.3 ? prog / 0.3 : 1;
        const strike = prog < 0.3 ? 0 : Math.sin(((prog - 0.3) / 0.5) * Math.PI);
        p.rotX = 0.55 * strike;
        p.rotZ = -0.3 * strike + 0.2 * wind * (1 - strike);
        p.z = 0.3 * strike;
        p.sy = 1 + 0.12 * strike;
        p.sx = 1 - 0.08 * strike;
        p.sz = p.sx;
        if (duo) {
          p.subX = -0.58;
          p.subZ = -0.22 + 0.3 * strike;
          p.subRotY = 0.8 * strike;
        }
      }
      break;
    }
    case 'ult': {
      const pulse = Math.sin(prog * Math.PI * 8) * 0.5 + 0.5;
      p.y = 0.12 + Math.sin(prog * Math.PI) * 0.55;
      p.rotY = prog * TAU * 3;
      p.rotZ = Math.sin(t * 22) * 0.08;
      p.sy = 1.04 + pulse * 0.05;
      p.sx = 1.02 - pulse * 0.03;
      p.sz = p.sx;
      p.subVisible = duo;
      if (duo) {
        p.subX = -0.62;
        p.subZ = -0.14;
        p.subY = 0.2 + Math.sin(prog * Math.PI) * 0.45;
        p.subRotY = prog * TAU * 4;
      }
      break;
    }
    case 'hit': {
      const k = Math.max(0, 1 - prog);
      p.rotX = -0.45 * k;
      p.y = Math.sin(prog * 20) * 0.03 * k;
      p.x = Math.sin(t * 40) * 0.05 * k;
      p.rotZ = Math.sin(t * 34) * 0.12 * k;
      p.sy = 1 - 0.06 * k;
      break;
    }
    case 'dodge': {
      p.rotX = -prog * TAU;
      p.y = Math.sin(prog * Math.PI) * 0.22;
      p.sy = 0.9;
      p.sx = 1.06;
      p.sz = 1.06;
      p.subVisible = false;
      break;
    }
    case 'ko': {
      p.rotZ = (1.35 * Math.min(1, prog * 1.4)) * (a.lead === 0 ? 1 : -1);
      p.y = -0.12;
      p.sy = 0.9;
      p.subVisible = duo && prog < 0.25;
      break;
    }
    default:
      break;
  }

  if (a.airborne) {
    p.y += 0;
    p.rotX += 0.12;
  }
  if (a.action === 'hit' && a.hitstun > 0) {
    p.rotX += Math.sin(t * 30) * 0.05;
  }
  return p;
}
