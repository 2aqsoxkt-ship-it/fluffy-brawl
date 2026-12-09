import * as THREE from 'three';
import type { LimbAnimInput } from './rig.js';

/**
 * Mixamo 标准人形骨架（22 骨，命名与层级同 mixamorig:*）的姿态驱动。
 *
 * 权重不再在这里求解：少女模型由 tools/rig_in_blender.py 在 Blender 里用 Bone Heat
 * 离线绑定，导出带 skin 的 mobile_street_girl_rigged.glb，运行时直接用它的骨架与权重。
 * 本文件只负责：
 *  1. 从 glb 的 skeleton 取出 22 根骨骼（humanBonesFromSkeleton）；
 *  2. 按模型空间欧拉角驱动关节（poseHumanRig），姿态表与骨骼固有朝向无关。
 */

export interface HumanBones {
  hips: THREE.Bone;
  spine: THREE.Bone;
  spine1: THREE.Bone;
  spine2: THREE.Bone;
  neck: THREE.Bone;
  head: THREE.Bone;
  shoulderL: THREE.Bone;
  upperArmL: THREE.Bone;
  foreArmL: THREE.Bone;
  handL: THREE.Bone;
  shoulderR: THREE.Bone;
  upperArmR: THREE.Bone;
  foreArmR: THREE.Bone;
  handR: THREE.Bone;
  upLegL: THREE.Bone;
  legL: THREE.Bone;
  footL: THREE.Bone;
  toeL: THREE.Bone;
  upLegR: THREE.Bone;
  legR: THREE.Bone;
  footR: THREE.Bone;
  toeR: THREE.Bone;
  all: THREE.Bone[];
}

// ---------------------------------------------------------------------------
// 姿态驱动：两段式四肢（肩/肘、髋/膝），躯干走 Hips→Spine2 链
// ---------------------------------------------------------------------------

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease = (t: number) => t * t * (3 - 2 * t);

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();

/**
 * 记录绑定姿态（rest）数据。
 *
 * 姿态表里的欧拉角是**模型空间**语义：对程序骨架（rest 朝向为单位阵）来说，
 * 骨骼局部轴恰好等于模型轴，所以 `rotation.set()` 直接可用；
 * 但 Blender 导出的骨骼带有固有朝向（骨骼沿自身 +Y 指向 tail），
 * 同样的欧拉角会转到别的方向。这里把 rest 的世界朝向记下来，
 * 之后 apply() 按「模型空间旋转」换算，两种骨架共用同一套姿态表。
 */
function captureRest(b: HumanBones) {
  b.hips.updateWorldMatrix(true, true);
  for (const bone of b.all) {
    bone.userData.restY = bone.position.y;
    bone.userData.restQ = bone.quaternion.clone();
    bone.userData.restP = bone.position.clone();
    bone.userData.restWorldQ = bone.getWorldQuaternion(new THREE.Quaternion());
    const pq = new THREE.Quaternion();
    if (bone.parent) bone.parent.getWorldQuaternion(pq);
    bone.userData.parentRestWorldQ = pq;
  }
}

function resetAll(b: HumanBones) {
  for (const bone of b.all) {
    bone.quaternion.copy(bone.userData.restQ as THREE.Quaternion);
    bone.position.copy(bone.userData.restP as THREE.Vector3);
  }
}

/** 髋部在模型空间的竖直偏移（相对绑定高度） */
function hipsOffset(b: HumanBones, dy: number) {
  _v.set(0, dy, 0);
  const pq = b.hips.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  if (pq) _v.applyQuaternion(_q.copy(pq).invert());
  b.hips.position.copy(b.hips.userData.restP as THREE.Vector3).add(_v);
}

type Rot = [number, number, number];

/**
 * 按模型空间欧拉角旋转骨骼。
 *
 * 推导：设骨骼 rest 世界朝向 P、父骨骼 rest 世界朝向 PP、当前父骨骼相对 rest 的
 * 增量 Δ（则 parentWorld = Δ·PP）。希望骨骼世界朝向 = Δ·D·P（D 为模型空间旋转），
 * 于是 local = parentWorld⁻¹·Δ·D·P = PP⁻¹·D·P。
 * 程序骨架 P = PP = 单位阵，退化为 local = D，与旧行为完全一致。
 */
function apply(b: THREE.Bone | undefined, r: Rot | undefined) {
  if (!b || !r) return;
  const D = _q.setFromEuler(_e.set(r[0], r[1], r[2], 'XYZ'));
  const PP = b.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  const P = b.userData.restWorldQ as THREE.Quaternion | undefined;
  if (!PP || !P) {
    b.rotation.set(r[0], r[1], r[2]);
    return;
  }
  b.quaternion.copy(_q2.copy(PP).invert()).multiply(D).multiply(P);
}

/** 把「手臂方向」翻译成肩+肘的可读参数：swing 前后、out 外展、bend 屈肘 */
function armPose(b: HumanBones, side: 'L' | 'R', swing: number, out: number, bend: number) {
  const sign = side === 'L' ? 1 : -1;
  const upper = side === 'L' ? b.upperArmL : b.upperArmR;
  const fore = side === 'L' ? b.foreArmL : b.foreArmR;
  const hand = side === 'L' ? b.handL : b.handR;
  apply(upper, [swing, 0, out * sign]);
  apply(fore, [bend, 0, 0]);
  apply(hand, [bend * 0.12, 0, 0]);
}

/** 腿：hip 前后、knee 屈膝（正为向后弯）、foot 补偿 */
function legPose(b: HumanBones, side: 'L' | 'R', hip: number, knee: number, out = 0) {
  const sign = side === 'L' ? 1 : -1;
  apply(side === 'L' ? b.upLegL : b.upLegR, [hip, 0, out * sign]);
  apply(side === 'L' ? b.legL : b.legR, [Math.max(0, knee), 0, 0]);
  apply(side === 'L' ? b.footL : b.footR, [-hip * 0.35 - knee * 0.5, 0, 0]);
}

/**
 * 从 glb 自带的 Mixamo 骨架构建 HumanBones（Blender Bone Heat 绑好的权重直接用）。
 * 骨骼名与 tools/rig_in_blender.py 里建立的骨架一致；缺失即抛错，避免静默退化成残缺骨架。
 */
export function humanBonesFromSkeleton(skeleton: THREE.Skeleton): HumanBones {
  const byName = new Map<string, THREE.Bone>();
  for (const b of skeleton.bones) byName.set(b.name, b);
  const pick = (n: string) => {
    const b = byName.get(n);
    if (!b) throw new Error(`[humanRig] 骨架缺少骨骼 ${n}`);
    return b;
  };
  const bones: HumanBones = {
    hips: pick('Hips'),
    spine: pick('Spine'),
    spine1: pick('Spine1'),
    spine2: pick('Spine2'),
    neck: pick('Neck'),
    head: pick('Head'),
    shoulderL: pick('LeftShoulder'),
    upperArmL: pick('LeftArm'),
    foreArmL: pick('LeftForeArm'),
    handL: pick('LeftHand'),
    shoulderR: pick('RightShoulder'),
    upperArmR: pick('RightArm'),
    foreArmR: pick('RightForeArm'),
    handR: pick('RightHand'),
    upLegL: pick('LeftUpLeg'),
    legL: pick('LeftLeg'),
    footL: pick('LeftFoot'),
    toeL: pick('LeftToeBase'),
    upLegR: pick('RightUpLeg'),
    legR: pick('RightLeg'),
    footR: pick('RightFoot'),
    toeR: pick('RightToeBase'),
    all: skeleton.bones,
  };
  captureRest(bones);
  return bones;
}

export function poseHumanRig(b: HumanBones, a: LimbAnimInput) {
  resetAll(b);

  const t = a.time + (a.isSub ? 1.4 : 0);
  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;
  const breathe = Math.sin(t * 3.1) * 0.5 + 0.5;

  if (!a.alive) {
    hipsOffset(b, - 0.42);
    apply(b.spine, [0.42, 0, 0]);
    apply(b.spine1, [0.3, 0, 0]);
    apply(b.neck, [0.2, 0, 0]);
    apply(b.head, [0.25, 0.5, 0.1]);
    armPose(b, 'L', -0.5, 0.55, 0.35);
    armPose(b, 'R', -0.5, 0.55, 0.35);
    legPose(b, 'L', 0.12, 1.5, 0.12);
    legPose(b, 'R', -0.05, 1.7, 0.2);
    return;
  }

  switch (a.action) {
    case 'idle':
    case 'respawn': {
      const sway = Math.sin(t * 1.9);
      hipsOffset(b, - 0.012 - breathe * 0.008);
      apply(b.spine, [0.06 + breathe * 0.015, sway * 0.03, 0]);
      apply(b.spine1, [0.04, sway * 0.02, 0]);
      apply(b.spine2, [0.02, 0, sway * 0.015]);
      apply(b.neck, [-0.04, Math.sin(t * 1.5) * 0.1, 0]);
      apply(b.head, [-0.03, Math.sin(t * 1.3) * 0.12, 0]);
      // 格斗护架：双手抬到胸前
      armPose(b, 'L', -0.68 + sway * 0.03, 0.1, -1.16 + Math.sin(t * 2.3) * 0.05);
      armPose(b, 'R', -0.6 - sway * 0.03, 0.12, -1.05 - Math.sin(t * 2.3) * 0.05);
      // 前后开步站架
      legPose(b, 'L', -0.22, 0.16, 0.06);
      legPose(b, 'R', 0.18, 0.1, 0.1);
      break;
    }
    case 'run':
    case 'dash': {
      const dash = a.action === 'dash';
      const freq = dash ? 15 : 11.5;
      const amp = dash ? 0.95 : 0.72;
      const ph = t * freq;
      const sw = Math.sin(ph);
      hipsOffset(b, + Math.abs(Math.cos(ph)) * 0.035 - 0.03);
      apply(b.spine, [dash ? 0.34 : 0.2, -sw * 0.1, 0]);
      apply(b.spine1, [dash ? 0.18 : 0.1, -sw * 0.06, 0]);
      apply(b.spine2, [0.05, -sw * 0.04, 0]);
      apply(b.neck, [-0.22, 0, 0]);
      apply(b.head, [-0.16, sw * 0.06, 0]);
      legPose(b, 'L', sw * amp - 0.12, 0.3 + Math.max(0, -sw) * amp * 1.1);
      legPose(b, 'R', -sw * amp - 0.12, 0.3 + Math.max(0, sw) * amp * 1.1);
      // 摆臂：与同侧腿反相，肘保持固定屈曲
      armPose(b, 'L', -sw * amp * 1.15 - 0.1, 0.08, -1.35 - Math.max(0, sw) * 0.35);
      armPose(b, 'R', sw * amp * 1.15 - 0.1, 0.08, -1.35 - Math.max(0, -sw) * 0.35);
      break;
    }
    case 'attack': {
      const hit = ease(Math.sin(prog * Math.PI));
      const combo = ((Math.max(1, a.comboIndex || 1) - 1) % 4) + 1;
      if (combo === 1) {
        // 右直拳：转髋转肩 → 伸肘 → 收臂
        const wind = ease(Math.sin(Math.min(1, prog * 1.6) * Math.PI * 0.5)) * (1 - hit);
        hipsOffset(b, - 0.02);
        apply(b.spine, [0.08, -0.3 * hit + 0.16 * wind, 0]);
        apply(b.spine1, [0.04, -0.22 * hit, 0]);
        apply(b.spine2, [0, -0.18 * hit, 0]);
        apply(b.neck, [0, 0.12 * hit, 0]);
        armPose(b, 'R', -1.5 * hit - 0.55 * wind, 0.06, -1.5 + 1.44 * hit);
        armPose(b, 'L', 0.5 * hit - 0.5 * wind, 0.12, -1.35 + 0.3 * hit);
        legPose(b, 'L', -0.16 - 0.2 * hit, 0.18 + 0.2 * hit, 0.07);
        legPose(b, 'R', 0.14 + 0.24 * hit, 0.12, 0.1);
      } else if (combo === 2) {
        // 左摆拳：重心下沉、手臂横扫、腰转反向
        const sweep = ease(Math.sin(Math.min(1, prog * 1.4) * Math.PI * 0.5)) * (1 - hit * 0.6);
        hipsOffset(b, - 0.05 * hit);
        apply(b.spine, [0.12, 0.42 * hit - 0.2 * sweep, 0]);
        apply(b.spine1, [0.05, 0.3 * hit, 0]);
        apply(b.spine2, [0, 0.2 * hit, 0]);
        apply(b.head, [0, -0.14 * hit, 0]);
        armPose(b, 'L', -1.35 * hit + 0.55 * sweep, 0.75 * hit + 0.1, -1.5 + 1.1 * hit);
        armPose(b, 'R', 0.35 * hit - 0.55 * sweep, 0.18, -1.2 + 0.15 * hit);
        legPose(b, 'L', -0.3 * hit, 0.2, 0.08);
        legPose(b, 'R', 0.3 * hit, 0.16, 0.12);
      } else if (combo === 3) {
        // 回旋高踢：支撑腿微屈、踢腿直膝上摆、上身反向倾斜
        hipsOffset(b, + 0.04 * hit);
        apply(b.spine, [-0.2 * hit, -0.3 * hit, 0.14 * hit]);
        apply(b.spine1, [-0.1 * hit, -0.18 * hit, 0.08 * hit]);
        apply(b.neck, [0.16 * hit, 0.1 * hit, 0]);
        apply(b.head, [0.1 * hit, 0.16 * hit, 0]);
        legPose(b, 'R', -1.35 * hit, 0.12 + 0.25 * (1 - hit), -0.35 * hit);
        legPose(b, 'L', 0.16 * hit, 0.2 + 0.3 * (1 - hit), 0.06);
        armPose(b, 'L', -0.4 * hit, 0.9 * hit, -1.1 - 0.4 * hit);
        armPose(b, 'R', -0.2 * hit, 0.85 * hit, -1.0 - 0.4 * hit);
      } else {
        // 跃起双手重砸：先下蹲蓄力再双臂上举下砸
        const up = ease(clamp01(prog * 2.4));
        const down = ease(clamp01((prog - 0.42) / 0.58));
        hipsOffset(b, - 0.06 + 0.16 * up - 0.14 * down);
        apply(b.spine, [0.1 - 0.5 * up + 0.7 * down, 0, 0]);
        apply(b.spine1, [0.05 - 0.24 * up + 0.34 * down, 0, 0]);
        apply(b.spine2, [-0.16 * up + 0.2 * down, 0, 0]);
        apply(b.neck, [0.2 * up - 0.3 * down, 0, 0]);
        armPose(b, 'L', -0.35 - 2.3 * up + 2.9 * down, 0.16, -1.3 + 0.9 * up - 1.2 * down);
        armPose(b, 'R', -0.35 - 2.3 * up + 2.9 * down, 0.16, -1.3 + 0.9 * up - 1.2 * down);
        legPose(b, 'L', -0.35 * up + 0.5 * down, 0.5 + 0.6 * up, 0.12);
        legPose(b, 'R', -0.25 * up + 0.35 * down, 0.4 + 0.9 * up, 0.16);
      }
      break;
    }
    case 'skill1': {
      if (a.skill === 'girl_s1') {
        // 滑铲踢：单腿前伸直膝、另一腿屈膝收在身下、上身压低
        const k = ease(Math.sin(prog * Math.PI));
        hipsOffset(b, - 0.34 * k);
        apply(b.spine, [0.45 * k, 0, 0]);
        apply(b.spine1, [0.2 * k, 0, 0]);
        apply(b.neck, [-0.3 * k, 0, 0]);
        apply(b.head, [-0.2 * k, 0, 0]);
        legPose(b, 'R', -1.15 * k - 0.15, 0.05 + 0.1 * (1 - k), -0.1 * k);
        legPose(b, 'L', 0.5 * k, 1.75 * k, 0.2);
        armPose(b, 'L', 0.5 * k, 0.85 * k, -0.9 * k);
        armPose(b, 'R', -0.6 * k, 0.4 * k, -1.6 * k);
      } else {
        // 抡包重甩：双手提起挎包横扫
        const wind = ease(clamp01(prog * 2.2));
        const hit = ease(clamp01((prog - 0.35) / 0.65));
        apply(b.spine, [0.1, -0.45 * wind + 0.75 * hit, 0]);
        apply(b.spine1, [0.05, -0.25 * wind + 0.4 * hit, 0]);
        apply(b.spine2, [0, -0.15 * wind + 0.2 * hit, 0]);
        apply(b.head, [0, -0.2 * wind + 0.3 * hit, 0]);
        armPose(b, 'L', -1.1 * wind - 0.5 * hit, 0.5, -1.1 + 0.3 * wind);
        armPose(b, 'R', -0.8 * wind - 1.2 * hit, 0.35, -1.2 + 0.4 * hit);
        legPose(b, 'L', -0.2 * hit, 0.18, 0.08);
        legPose(b, 'R', 0.22 * hit, 0.3, 0.12);
      }
      break;
    }
    case 'skill2':
    case 'skill3': {
      // 连续侧闪 + 反手挑
      const hit = ease(Math.sin(prog * Math.PI));
      apply(b.spine, [0.06, 0.3 * hit, -0.2 * hit]);
      apply(b.spine1, [0.03, 0.2 * hit, -0.12 * hit]);
      apply(b.neck, [0, -0.1 * hit, 0.1 * hit]);
      armPose(b, 'L', -1.2 * hit, 0.3 * hit, -1.4 + 0.9 * hit);
      armPose(b, 'R', -1.1 * hit, 0.4 * hit, -1.5 + 1.2 * hit);
      legPose(b, 'L', -0.3 * hit, 0.24, 0.1);
      legPose(b, 'R', 0.3 * hit, 0.4 * hit, 0.14);
      break;
    }
    case 'ult': {
      const spin = t * 15;
      const pump = Math.sin(t * 20) * 0.5 + 0.5;
      hipsOffset(b, + 0.05 + pump * 0.05);
      apply(b.spine, [-0.24 - pump * 0.1, Math.sin(spin) * 0.3, 0]);
      apply(b.spine1, [-0.14, Math.sin(spin) * 0.2, 0]);
      apply(b.spine2, [-0.08, Math.sin(spin) * 0.15, 0]);
      apply(b.neck, [0.3, 0, 0]);
      apply(b.head, [0.24, Math.sin(t * 6) * 0.2, 0]);
      armPose(b, 'L', -2.5 + pump * 0.35, 0.35, -0.25 - pump * 0.3);
      armPose(b, 'R', -2.5 - pump * 0.35, 0.35, -0.25 - pump * 0.3);
      legPose(b, 'L', -0.4 - pump * 0.35, 0.3 + pump * 0.5, 0.1);
      legPose(b, 'R', 0.3, 0.55 + pump * 0.3, 0.14);
      break;
    }
    case 'hit': {
      const k = 1 - prog;
      hipsOffset(b, - 0.03 * k);
      apply(b.spine, [-0.32 * k, Math.sin(t * 8) * 0.1 * k, 0.1 * k]);
      apply(b.spine1, [-0.24 * k, 0, 0.06 * k]);
      apply(b.spine2, [-0.12 * k, 0, 0]);
      apply(b.neck, [0.3 * k, 0, 0]);
      apply(b.head, [0.34 * k, Math.sin(t * 12) * 0.16 * k, 0.12 * k]);
      armPose(b, 'L', 0.35 * k, 0.75 * k, -0.75 * k);
      armPose(b, 'R', 0.3 * k, 0.7 * k, -0.7 * k);
      legPose(b, 'L', 0.16 * k, 0.24 * k, 0.08);
      legPose(b, 'R', -0.14 * k, 0.16 * k, 0.12);
      break;
    }
    case 'dodge': {
      const hit = ease(Math.sin(prog * Math.PI));
      hipsOffset(b, - 0.12 * hit);
      apply(b.spine, [0.28 * hit, 0, -0.22 * hit]);
      apply(b.spine1, [0.16 * hit, 0, -0.12 * hit]);
      apply(b.neck, [-0.2 * hit, 0, 0.1 * hit]);
      armPose(b, 'L', -1.0 * hit, 0.35 * hit, -1.3 - 0.3 * hit);
      armPose(b, 'R', -0.95 * hit, 0.4 * hit, -1.25 - 0.3 * hit);
      legPose(b, 'L', -0.5 * hit, 0.9 * hit, 0.12);
      legPose(b, 'R', 0.35 * hit, 0.5 * hit, 0.16);
      break;
    }
  }
}
