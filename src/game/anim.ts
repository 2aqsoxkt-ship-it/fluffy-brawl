import type { ActionKind, CharId } from '../shared/types.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import { combatBody, sampleCombatMotion } from './choreography.js';
import type { CombatMotion } from './choreography.js';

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
  loadout?: SkillLoadout;
  alive: boolean;
  hitstun: number;
  stridePhase?: number;
  strideSpeed?: number;
  motion?: CombatMotion | null;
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
 * 角色整体姿态只负责重心、局部位移与伙伴站位，不改战斗坐标。
 * 攻击与技能和骨骼共用同一段起手、接触、收招时间轴。
 */
export function computePose(a: AnimInput): Pose {
  const p = restPose();
  const t = a.time;
  const duo = a.charId === 'duo';
  const office = a.charId === 'office';
  const girl = a.charId === 'girl';
  p.subVisible = duo;
  p.mainVisible = true;
  if (duo) {
    p.subScale = 0.84;
  }

  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;

  if (!a.alive) {
    p.rotZ = Math.min(Math.PI * 0.52, prog * 2.4) * (a.lead === 0 ? 1 : -1);
    p.y = -0.14;
    p.sy = 0.92;
    p.subVisible = false;
    return p;
  }

  const motion = a.motion === undefined ? sampleCombatMotion(a) : a.motion;
  if (motion) {
    combatBody(motion, p);
    return p;
  }

  switch (a.action) {
    case 'idle':
    case 'respawn': {
      const breath = Math.sin(t * 3.2) * 0.04;
      p.y = Math.abs(Math.sin(t * 1.6)) * 0.04;
      p.sy = 1 + breath;
      p.sx = 1 - breath * 0.6;
      p.sz = 1 - breath * 0.6;
      if (office) {
        // 橘总待机：转椅悠闲左右微晃
        p.rotY = Math.sin(t * 1.8) * 0.14;
        p.rotZ = Math.sin(t * 1.8) * 0.04;
      } else if (girl) {
        // 青岚待机：格斗架势轻快律动
        p.y = Math.abs(Math.sin(t * 4.5)) * 0.06;
        p.rotY = Math.sin(t * 2.2) * 0.08;
        p.rotX = 0.06;
      } else {
        // 猫狗待机：一高一低交替轻晃
        p.rotY = Math.sin(t * 2.2) * 0.08;
        p.subY = Math.abs(Math.sin(t * 3.6 + 1.4)) * 0.08;
        p.subZ = -0.26 + Math.sin(t * 3.2) * 0.04;
        p.subRotY = Math.sin(t * 2.6 + 0.8) * 0.14;
      }
      break;
    }

    case 'run':
    case 'dash': {
      if (office) {
        // 橘总始终坐在椅子上；滚动时靠重心倾斜，不模拟人形迈步。
        const ph = a.stridePhase ?? t * 8;
        const grip = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / 4.8);
        p.y = Math.abs(Math.sin(ph)) * 0.012 * grip;
        p.rotX = (a.dashing ? -0.13 : 0.075) * grip;
        p.rotZ = Math.sin(ph) * (a.dashing ? 0.067 : 0.034) * grip;
        p.rotY = Math.sin(ph) * 0.045 * grip;
      } else if (girl) {
        // 青岚：大幅前倾疾跑 + 明显踏步摆动
        const ph = a.stridePhase ?? t * (a.dashing ? 16 : 12);
        const motion = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / (a.dashing ? 8.5 : 6.2));
        const hop = Math.abs(Math.sin(ph));
        p.y = hop * 0.055 * motion;
        p.rotX = (a.dashing ? 0.28 : 0.16) * motion;
        p.rotZ = Math.sin(ph) * 0.065 * motion;
        p.rotY = Math.sin(ph) * 0.08 * motion;
        p.sz = 1 + (a.dashing ? 0.07 : 0.02) * motion;
      } else {
        // 猫狗对角步态；脚步由实际距离推进，停步不原地弹跳。
        const ph = a.stridePhase ?? t * 11.5;
        const grip = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / 5.2);
        const hop = Math.abs(Math.sin(ph));
        p.y = hop * (a.dashing ? 0.063 : 0.035) * grip;
        p.rotX = (Math.sin(ph) * 0.075 + (a.dashing ? 0.12 : 0.055)) * grip;
        p.rotZ = Math.sin(ph) * 0.035 * grip;
        p.sy = 1 + (hop - .5) * .04 * grip;
        p.subX = -0.58 - Math.sin(ph) * 0.035 * grip;
        p.subZ = -0.26 + Math.cos(ph) * 0.05 * grip;
        p.subY = Math.abs(Math.sin(ph + 1.1)) * (a.dashing ? .078 : .048) * grip;
        p.subRotY = Math.sin(ph) * .062 * grip;
      }
      break;
    }

    case 'guard': {
      // 稳固格挡压低重心
      p.sy = 0.92;
      p.sx = 1.06;
      p.sz = 1.06;
      p.rotX = -0.08;
      break;
    }

    case 'stun': {
      // 破防眩晕：左右大晃
      p.rotZ = Math.sin(t * 14) * 0.32;
      p.rotX = -0.22 + Math.cos(t * 10) * 0.12;
      p.y = Math.abs(Math.sin(t * 7)) * 0.05;
      break;
    }

    case 'hit': {
      const k = Math.max(0, 1 - prog);
      p.rotX = -0.68 * k;
      p.y = Math.sin(prog * Math.PI) * 0.18 * k;
      p.x = Math.sin(t * 48) * 0.12 * k;
      p.rotZ = Math.sin(t * 42) * 0.28 * k;
      p.sy = 1 - 0.18 * k;
      p.sx = 1 + 0.14 * k;
      p.sz = 1 + 0.14 * k;
      break;
    }

    case 'dodge': {
      if (office) {
        // 橘总闪避：丝滑 360° 椅子甩尾漂移
        p.rotY = prog * TAU;
        p.rotZ = 0.38 * Math.sin(prog * Math.PI);
        p.y = Math.sin(prog * Math.PI) * 0.16;
      } else {
        // 少女 & 猫狗闪避：完整 360° 腾空前空翻
        p.rotX = prog * TAU;
        p.y = Math.sin(prog * Math.PI) * 0.48;
        p.sy = 0.88;
        p.sz = 1.16;
      }
      p.subVisible = duo;
      if (duo) {
        p.subX = -0.58;
        p.subZ = -0.26;
        p.subY = Math.sin(prog * Math.PI) * 0.45;
        p.subRotY = prog * TAU;
      }
      break;
    }

    case 'ko': {
      p.rotZ = 1.48 * Math.min(1, prog * 1.5) * (a.lead === 0 ? 1 : -1);
      p.rotX = 0.35 * Math.min(1, prog * 1.5);
      p.y = -0.1;
      p.subVisible = false;
      break;
    }
  }

  return p;
}
