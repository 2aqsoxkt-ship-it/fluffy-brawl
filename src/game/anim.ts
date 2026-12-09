import type { ActionKind, CharId } from '../shared/types.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import { combatBody, sampleCombatMotion } from './choreography.js';
import type { CombatMotion, CombatMotionInput } from './choreography.js';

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
  braced?: boolean;
  actionTiming?: CombatMotionInput['actionTiming'];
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
    subX: -0.61,
    subZ: -0.16,
    subY: 0,
    subRotY: .10,
    subScale: .96,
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

  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;

  if (!a.alive) {
    p.rotZ = Math.min(Math.PI * 0.52, prog * 2.4) * (a.lead === 0 ? 1 : -1);
    p.y = -0.14;
    p.sy = 0.92;
    p.subVisible = duo;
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
        p.subZ = -.16 + Math.sin(t * 3.2) * 0.04;
        p.subRotY = .10 + Math.sin(t * 2.6 + .8) * .14;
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
        p.subX = -.61 - Math.sin(ph) * 0.035 * grip;
        p.subZ = -.16 + Math.cos(ph) * 0.05 * grip;
        p.subY = Math.abs(Math.sin(ph + 1.1)) * (a.dashing ? .078 : .048) * grip;
        p.subRotY = .10 + Math.sin(ph) * .062 * grip;
      }
      break;
    }

  }

  return p;
}
