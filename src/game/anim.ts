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
 * 无骨骼静态模型的夸张弹性动画（手办格斗质感）：
 * 为三名角色分别设计专属待机、奔跑/漂移、四段连招、专属技能与闪避动作，
 * 让手机小屏也能一眼看清每一招的发力、蓄力、打击与收招。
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
        // 摸鱼橘总：转椅贴地高速漂移，冲刺时翘前轮像火箭推进
        const freq = a.dashing ? 18 : 11;
        p.y = Math.abs(Math.sin(t * freq)) * 0.04;
        p.rotX = a.dashing ? -0.22 : 0.14;
        p.rotZ = Math.sin(t * freq * 0.5) * (a.dashing ? 0.18 : 0.11);
        p.rotY = Math.sin(t * freq * 0.5) * 0.12;
        p.sz = a.dashing ? 1.14 : 1.05;
        p.sy = a.dashing ? 0.92 : 0.98;
      } else if (girl) {
        // 青岚：大幅前倾疾跑 + 明显踏步摆动
        const freq = a.dashing ? 16 : 12;
        const hop = Math.abs(Math.sin(t * freq));
        p.y = hop * (a.dashing ? 0.24 : 0.18);
        p.rotX = a.dashing ? 0.48 : 0.3;
        p.rotZ = Math.sin(t * freq * 0.5) * 0.14;
        p.rotY = Math.sin(t * freq * 0.5) * 0.2;
        p.sy = 1 + (0.5 - hop) * 0.14;
        p.sx = 1 - (0.5 - hop) * 0.08;
        p.sz = a.dashing ? 1.15 : 1.04;
      } else {
        // 白团 & 阿黄：四足欢快奔跑弹跳，副手错开半拍追着跑
        const freq = a.dashing ? 15 : 11.5;
        const hop1 = Math.abs(Math.sin(t * freq));
        const hop2 = Math.abs(Math.sin(t * freq + 1.5));
        p.y = hop1 * (a.dashing ? 0.28 : 0.2);
        p.rotX = Math.sin(t * freq) * 0.26 + (a.dashing ? 0.2 : 0.1);
        p.rotZ = Math.sin(t * freq * 0.5) * 0.14;
        p.sy = 1 + (hop1 - 0.5) * 0.16;
        p.sz = 1 + (0.5 - hop1) * 0.16 + (a.dashing ? 0.12 : 0);
        p.sx = 1 - (hop1 - 0.5) * 0.08;
        p.subX = -0.58 - Math.sin(t * freq) * 0.08;
        p.subZ = -0.26 + Math.cos(t * freq) * 0.08;
        p.subY = hop2 * (a.dashing ? 0.28 : 0.22);
        p.subRotY = Math.sin(t * freq) * 0.22;
      }
      break;
    }

    case 'attack': {
      // 四段差异化连招：1左扑 2右扫 3回旋360° 4蓄力跃起挑空重砸
      const combo = ((Math.max(1, a.comboIndex || 1) - 1) % 4) + 1;
      const swing = combo % 2 === 0 ? -1 : 1;

      if (combo === 3) {
        // 第 3 段：360° 回旋攻击
        const spinK = easeOut(prog);
        p.rotY = spinK * TAU * (girl ? -1 : 1);
        p.y = Math.sin(prog * Math.PI) * 0.34;
        p.z = Math.sin(prog * Math.PI) * 0.42;
        p.rotZ = 0.28 * Math.sin(prog * Math.PI);
        p.sx = 1.12;
        p.sz = 1.12;
        p.sy = 0.9;
      } else if (combo === 4) {
        // 第 4 段：重击终结（先下蹲蓄力，再腾空前砸）
        if (prog < 0.32) {
          const k = easeOut(prog / 0.32);
          p.sy = 1 - 0.24 * k;
          p.sx = 1 + 0.18 * k;
          p.sz = 1 + 0.18 * k;
          p.rotX = -0.35 * k;
          p.z = -0.18 * k;
        } else if (prog < 0.68) {
          const k = (prog - 0.32) / 0.36;
          const arc = Math.sin(k * Math.PI);
          p.y = arc * 0.62;
          p.z = 0.56 * arc;
          p.rotX = -0.45 + 1.15 * k;
          p.sy = 1 + 0.24 * arc;
          p.sx = 1 - 0.12 * arc;
          p.sz = 1 + 0.16 * arc;
        } else {
          const k = easeOut((prog - 0.68) / 0.32);
          p.rotX = 0.55 * (1 - k);
          p.z = 0.22 * (1 - k);
          p.sy = 1 - 0.12 * (1 - k);
        }
      } else {
        // 第 1 / 2 段：明显后拉蓄力 -> 猛扑横扫
        if (prog < 0.28) {
          const k = easeOut(prog / 0.28);
          p.rotX = -0.32 * k;
          p.rotY = 0.42 * swing * k;
          p.rotZ = 0.24 * swing * k;
          p.z = -0.16 * k;
          p.sy = 1 - 0.12 * k;
          p.sx = 1 + 0.1 * k;
          p.sz = 1 + 0.1 * k;
        } else if (prog < 0.62) {
          const k = (prog - 0.28) / 0.34;
          const hit = Math.sin(k * Math.PI);
          p.rotX = 0.5 * hit;
          p.rotY = -0.62 * swing * hit;
          p.rotZ = -0.36 * swing * hit;
          p.z = 0.52 * hit;
          p.x = 0.18 * swing * hit;
          p.y = 0.18 * hit;
          p.sy = 1 + 0.16 * hit;
          p.sz = 1 + 0.22 * hit;
          p.sx = 1 - 0.12 * hit;
        } else {
          const k = easeOut((prog - 0.62) / 0.38);
          p.rotX = 0.18 * (1 - k);
          p.rotY = -0.18 * swing * (1 - k);
          p.z = 0.14 * (1 - k);
        }
      }

      if (duo) {
        // 猫狗连击时，副手同步跃前协攻
        const subHit = Math.sin(clamp01((prog - 0.18) / 0.55) * Math.PI);
        p.subX = -0.58 + 0.22 * subHit;
        p.subZ = -0.26 + 0.68 * subHit;
        p.subY = 0.32 * subHit;
        p.subRotY = -0.45 * swing * subHit;
      }
      break;
    }

    case 'skill1':
    case 'skill2':
    case 'skill3': {
      if (a.skill === 'girl_s3' || a.skill === 'duo_s3') {
        // 升龙旋风踢 / 猫狗飞扑挑空：高速腾空螺旋上挑
        const arc = Math.sin(prog * Math.PI);
        p.y = arc * 0.95;
        p.z = arc * 0.65;
        p.rotY = prog * TAU * 1.5;
        p.rotX = -0.35 * arc;
        p.sy = 1 + 0.18 * arc;
        if (duo) {
          p.subX = -0.42;
          p.subZ = 0.25 + arc * 0.7;
          p.subY = arc * 1.05;
          p.subRotY = -prog * TAU * 1.5;
        }
        break;
      }
      if (a.skill === 'office_s3') {
        // 需求弹窗炮：大幅后仰蓄力 -> 猛力前推发射
        const hit = Math.sin(prog * Math.PI);
        p.rotX = -0.45 * (1 - hit) + 0.35 * hit;
        p.z = 0.32 * hit;
        p.sx = 1 + 0.12 * hit;
        break;
      }
      if (a.skill === 'office_s1') {
        // 转椅大风车：腾空高速 4 圈陀螺狂转
        p.rotY = prog * TAU * 4;
        p.y = Math.sin(prog * Math.PI) * 0.34;
        p.rotZ = 0.32 * Math.sin(prog * Math.PI);
        p.sx = 1.15;
        p.sz = 1.15;
        p.sy = 0.9;
      } else if (a.skill === 'office_s2') {
        // 热美式泼洒：转椅后仰蓄力 -> 猛力前甩泼出
        if (prog < 0.38) {
          const k = easeOut(prog / 0.38);
          p.rotX = -0.52 * k;
          p.rotY = -0.45 * k;
          p.y = 0.16 * k;
          p.sy = 1.12;
        } else {
          const k = easeOut((prog - 0.38) / 0.62);
          p.rotX = -0.52 + 1.08 * Math.sin(k * Math.PI);
          p.rotY = -0.45 + 0.95 * k;
          p.z = 0.38 * Math.sin(k * Math.PI);
        }
      } else if (a.skill === 'duo_s2') {
        // 抛猫导弹：黄狗猛力抬头顶飞，白猫高高旋空弹射
        if (prog < 0.38) {
          const k = easeOut(prog / 0.38);
          p.rotX = 0.35 * k;
          p.sy = 1 - 0.18 * k;
        } else {
          const k = easeOut((prog - 0.38) / 0.62);
          p.rotX = -0.55 * Math.sin(k * Math.PI);
          p.y = 0.26 * Math.sin(k * Math.PI);
          p.sy = 1 + 0.18 * Math.sin(k * Math.PI);
        }
        p.subX = 0.22;
        p.subZ = 0.08 + prog * 1.1;
        p.subY = 0.92 + Math.sin(prog * Math.PI) * 0.9;
        p.subRotY = prog * TAU * 3;
        p.subScale = 0.78;
      } else if (a.skill === 'girl_s1') {
        // 疾风滑铲 / 空中飞踢：大幅低姿突进滑铲
        const k = Math.sin(prog * Math.PI);
        p.rotX = a.airborne ? 0.85 : 1.08 * k + 0.25;
        p.y = a.airborne ? -0.1 * k : 0.08 * k;
        p.z = 0.62 * k;
        p.sy = 0.78;
        p.sz = 1.24;
        p.sx = 1.06;
      } else if (a.skill === 'girl_s2') {
        // 斜挎包破防重甩：大回环 360° 蓄力猛甩
        if (prog < 0.35) {
          const k = easeOut(prog / 0.35);
          p.rotY = -1.2 * k;
          p.rotZ = 0.3 * k;
          p.sy = 0.85;
          p.z = -0.22 * k;
        } else {
          const k = (prog - 0.35) / 0.65;
          const hit = Math.sin(k * Math.PI);
          p.rotY = -1.2 + k * TAU * 1.15;
          p.rotX = 0.45 * hit;
          p.z = 0.65 * hit;
          p.y = 0.3 * hit;
          p.sx = 1.16;
          p.sz = 1.16;
        }
      } else {
        // 汪汪铁山靠：压低蓄力 -> 侧身铁山靠猛撞，副手跃起下劈
        const wind = prog < 0.28 ? easeOut(prog / 0.28) : 1;
        const strike = prog < 0.28 ? 0 : Math.sin(((prog - 0.28) / 0.72) * Math.PI);
        p.rotX = 0.62 * strike - 0.22 * wind * (1 - strike);
        p.rotZ = -0.58 * strike + 0.28 * wind * (1 - strike);
        p.z = 0.68 * strike - 0.18 * wind * (1 - strike);
        p.y = 0.22 * strike;
        p.sy = 1 - 0.16 * wind * (1 - strike) + 0.14 * strike;
        p.sz = 1 + 0.26 * strike;
        if (duo) {
          p.subX = -0.58;
          p.subZ = -0.2 + 0.65 * strike;
          p.subY = 0.55 * strike;
          p.subRotY = 1.4 * strike;
        }
      }
      break;
    }

    case 'ult': {
      const pulse = Math.sin(prog * Math.PI * 10) * 0.5 + 0.5;
      if (office) {
        // 周一早会·火箭冲刺：翘起椅背高速震动狂冲 + 旋风
        p.y = 0.22 + Math.sin(prog * Math.PI) * 0.45;
        p.rotX = -0.42;
        p.rotZ = Math.sin(t * 28) * 0.22;
        p.rotY = prog * TAU * 2;
        p.sz = 1.24;
        p.sy = 0.92 + pulse * 0.1;
      } else if (girl) {
        // 霓虹七连乱舞：高速浮空多段斩击连旋
        p.y = 0.35 + Math.sin(prog * Math.PI) * 0.65;
        p.rotY = prog * TAU * 5;
        p.rotX = 0.48 * Math.sin(prog * Math.PI * 6);
        p.rotZ = 0.35 * Math.cos(prog * Math.PI * 6);
        p.sy = 1.14;
      } else {
        // 拆家龙卷风：猫狗双星高速绕圈起飞狂转
        const ang = prog * TAU * 4.5;
        p.y = 0.22 + Math.sin(prog * Math.PI) * 0.65;
        p.rotY = ang;
        p.rotZ = 0.24;
        p.sy = 1.08 + pulse * 0.1;
        p.subVisible = true;
        p.subX = Math.cos(ang) * 0.72;
        p.subZ = Math.sin(ang) * 0.72;
        p.subY = 0.35 + Math.sin(prog * Math.PI) * 0.55;
        p.subRotY = -ang * 1.5;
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
