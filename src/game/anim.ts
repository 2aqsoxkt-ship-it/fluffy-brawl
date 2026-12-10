import type { ActionKind, CharId } from '../shared/types.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import { combatBody, sampleCombatMotion, sampleMotionLayers } from './choreography.js';
import type { CombatMotion, CombatMotionInput, MotionLayer, UtilityMotion } from './choreography.js';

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
  travelAttack?: boolean;
  layers?: readonly MotionLayer[];
  utility?: UtilityMotion;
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

function travelPose(a: AnimInput, p: Pose) {
  const t = a.time, office = a.charId === 'office', girl = a.charId === 'girl';
  if (office) {
    // 橘总始终坐在椅子上；滚动时靠重心倾斜，不模拟人形迈步。
    const ph = a.stridePhase ?? t * 8;
    const grip = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / 4.8);
    p.y = Math.abs(Math.sin(ph)) * 0.012 * grip;
    p.rotX = (a.dashing ? -0.13 : 0.075) * grip;
    p.rotZ = Math.sin(ph) * (a.dashing ? 0.067 : 0.034) * grip;
    p.rotY = Math.sin(ph) * 0.045 * grip;
    p.x = Math.sin(ph) * .024 * grip;
    p.z = -Math.abs(Math.cos(ph)) * .013 * grip;
  } else if (girl) {
    // 青岚：大幅前倾疾跑 + 明显踏步摆动
    const ph = (a.stridePhase ?? t * (a.dashing ? 16 : 12)) - Math.PI / 2;
    const motion = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / (a.dashing ? 8.5 : 6.2));
    const transfer = Math.sin(ph);
    // The chest lags the support foot; the body settles at contact rather than clipping a bounce cusp.
    const push = transfer * transfer;
    p.x = transfer * .034 * motion;
    p.y = (.032 * push - .045) * motion;
    p.z = (push - .5) * .037 * motion;
    p.rotX = ((a.dashing ? .23 : .14) + (.5 - push) * .082) * motion;
    p.rotZ = Math.sin(ph - .22) * .087 * motion;
    p.rotY = -.108 * Math.sin(ph + .23) * motion;
  } else {
    // 猫狗对角步态；脚步由实际距离推进，停步不原地弹跳。
    const ph = a.stridePhase ?? t * 11.5;
    const grip = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / 5.2);
    const hop = Math.sin(ph) ** 2;
    p.y = (0.023 + hop * (a.dashing ? .032 : .021)) * grip;
    p.x = Math.sin(ph) * .018 * grip;
    p.z = Math.cos(ph * 2) * .022 * grip;
    p.rotX = (Math.sin(ph) * .10 + (a.dashing ? .12 : .055)) * grip;
    p.rotZ = Math.sin(ph) * .060 * grip;
    p.rotY = -.087 * Math.sin(ph) * grip;
    p.subX = -.61 - Math.sin(ph) * 0.035 * grip;
    p.subZ = -.16 + Math.cos(ph) * 0.05 * grip;
    p.subY = (0.018 + Math.sin(ph + 1.1) ** 2 * (a.dashing ? .038 : .027)) * grip;
    p.subRotY = .10 + Math.sin(ph) * .062 * grip;
  }
}

function carryTravelBody(a: AnimInput, p: Pose, weight: number) {
  const travel = restPose();
  travelPose(a, travel);
  // Follow the gait only on the join; all authored strike poses remain fixed.
  p.x += travel.x * weight; p.y += travel.y * weight; p.z += travel.z * weight;
  p.rotX += travel.rotX * weight; p.rotY += travel.rotY * weight; p.rotZ += travel.rotZ * weight;
  if (a.charId === 'duo') {
    p.subX = Math.min(-.47, p.subX + (travel.subX + .61) * weight);
    p.subZ += (travel.subZ + .16) * weight;
    p.subY += travel.subY * weight;
    p.subRotY += (travel.subRotY - .10) * weight;
  }
}

function applyMotionLayers(p: Pose, layers: readonly MotionLayer[]) {
  for (const { key, weight } of layers) {
    if (key.body) {
      const [x,y,z,pitch,yaw,roll] = key.body;
      p.x += x * weight; p.y += y * weight; p.z += z * weight;
      p.rotX += pitch * weight; p.rotY += yaw * weight; p.rotZ += roll * weight;
    }
    if (key.sub && p.subVisible) {
      p.subX = Math.min(-.47, p.subX + key.sub[0] * weight);
      p.subY += key.sub[1] * weight;
      p.subZ += key.sub[2] * weight;
      p.subRotY += key.sub[3] * weight;
      // The fifth channel is an absolute scale in authored poses, not a motion-layer offset.
    }
  }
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
  const layers = a.layers ?? sampleMotionLayers(a);

  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;

  if (!a.alive) {
    p.rotZ = Math.min(Math.PI * 0.52, prog * 2.4) * (a.lead === 0 ? 1 : -1);
    p.y = -0.14;
    if (!duo) p.sy = 0.92;
    p.subVisible = duo;
    applyMotionLayers(p, layers);
    return p;
  }

  const motion = a.motion === undefined ? sampleCombatMotion(a) : a.motion;
  if (motion) {
    combatBody(motion, p);
    const carry = motion.gaitCarry ?? 0;
    if (a.travelAttack && !a.airborne && (a.strideSpeed ?? 0) > 0 && carry > 0) {
      carryTravelBody(a, p, carry * .76);
    }
    applyMotionLayers(p, layers);
    return p;
  }

  switch (a.action) {
    case 'idle':
    case 'respawn': {
      if (office) {
        // 椅轮着地；重心缓慢从一边扶手换到另一边。
        const lean = Math.sin(t * 1.65);
        p.x = .017 * lean;
        p.z = .009 * Math.cos(t * 1.65);
        p.rotX = -.017 + .014 * lean;
        p.rotY = .085 * lean;
        p.rotZ = .051 * lean;
      } else if (girl) {
        // 前后脚交替承重，不靠整体压扁来制造呼吸。
        const pivot = Math.sin(t * 2.25), breath = Math.cos(t * 1.9);
        p.x = .027 * pivot;
        p.y = .009 + .008 * breath;
        p.z = -.006 + .017 * pivot + .009 * breath;
        p.rotY = -.073 + .106 * pivot;
        p.rotX = .063 + .032 * breath;
        p.rotZ = .054 * pivot;
      } else {
        const watch = Math.sin(t * 2.15);
        p.x = -.011 * watch;
        p.y = .009 * (1 + watch);
        p.z = .017 * watch;
        p.rotX = .026 + .047 * Math.cos(t * 2.15);
        p.rotY = .094 * watch;
        p.rotZ = -.041 * watch;
        p.subY = .019 * (1 - watch);
        p.subZ = -.16 + .044 * Math.sin(t * 2.48 + 1.18);
        p.subRotY = .10 + .168 * Math.sin(t * 2.6 + .8);
      }
      break;
    }

    case 'run':
    case 'dash':
      travelPose(a, p);
      break;

    case 'air': {
      // 真实升降来自模拟；只加看得见的收腿/找平重心，避免假跳高。
      const phase = a.actDur > 0 ? Math.sin(Math.PI * prog) : .75;
      p.rotX = office ? -.055 * phase : duo ? -.12 * phase : -.075 * phase;
      p.rotZ = duo ? .10 * phase : -.07 * phase;
      if (duo) {
        p.subY = .042 * phase;
        p.subZ -= .044 * phase;
      }
      break;
    }
  }

  applyMotionLayers(p, layers);
  return p;
}
