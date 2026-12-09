import * as THREE from 'three';
import type { LimbAnimInput } from './rig.js';

export interface TripoBipedBones {
  kind: 'biped';
  all: THREE.Bone[];
  root: THREE.Bone;
  hip?: THREE.Bone;
  spine1?: THREE.Bone;
  spine2?: THREE.Bone;
  neck?: THREE.Bone;
  head?: THREE.Bone;
  armL?: THREE.Bone;
  foreArmL?: THREE.Bone;
  handL?: THREE.Bone;
  armR?: THREE.Bone;
  foreArmR?: THREE.Bone;
  handR?: THREE.Bone;
  thighL?: THREE.Bone;
  calfL?: THREE.Bone;
  footL?: THREE.Bone;
  thighR?: THREE.Bone;
  calfR?: THREE.Bone;
  footR?: THREE.Bone;
}

export interface TripoQuadBones {
  kind: 'quad';
  all: THREE.Bone[];
  root: THREE.Bone;
  spine0?: THREE.Bone;
  spine1?: THREE.Bone;
  head0?: THREE.Bone;
  head1?: THREE.Bone;
  head2?: THREE.Bone;
  fl0?: THREE.Bone;
  fl1?: THREE.Bone;
  fr0?: THREE.Bone;
  fr1?: THREE.Bone;
  bl0?: THREE.Bone;
  bl1?: THREE.Bone;
  br0?: THREE.Bone;
  br1?: THREE.Bone;
}

export type TripoRig = TripoBipedBones | TripoQuadBones;

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function captureRest(all: THREE.Bone[], wrapper: THREE.Object3D) {
  wrapper.updateMatrixWorld(true);
  for (const b of all) {
    b.userData.restQ = b.quaternion.clone();
    b.userData.restWorldQ = b.getWorldQuaternion(new THREE.Quaternion());
    const pq = new THREE.Quaternion();
    if (b.parent) b.parent.getWorldQuaternion(pq);
    b.userData.parentRestWorldQ = pq;
  }
}

function resetAll(all: THREE.Bone[]) {
  for (const b of all) {
    const rq = b.userData.restQ as THREE.Quaternion | undefined;
    if (rq) b.quaternion.copy(rq);
  }
}

/** 按模型空间欧拉角（+Z 前、+Y 上、+X 左）驱动任意 rest 朝向的骨骼 */
function applyModelRot(b: THREE.Bone | undefined, rx: number, ry: number, rz: number) {
  if (!b) return;
  const P = b.userData.restWorldQ as THREE.Quaternion | undefined;
  const PP = b.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  if (!P || !PP) return;
  _q.setFromEuler(_e.set(rx, ry, rz, 'XYZ'));
  b.quaternion.copy(_q2.copy(PP).invert()).multiply(_q).multiply(P);
}

/** 从 Tripo 导出的骨架自动识别双足或四足骨骼并记录绑定姿态 */
export function buildTripoRig(skeleton: THREE.Skeleton, wrapper: THREE.Object3D): TripoRig {
  const byName = new Map<string, THREE.Bone>();
  for (const b of skeleton.bones) byName.set(b.name, b);

  const pick = (...names: string[]): THREE.Bone | undefined => {
    for (const n of names) {
      const hit = byName.get(n);
      if (hit) return hit;
    }
    return undefined;
  };

  captureRest(skeleton.bones, wrapper);
  const isQuad = skeleton.bones.some((b) => b.name.includes('Limb_'));

  if (isQuad) {
    return {
      kind: 'quad',
      all: skeleton.bones,
      root: pick('tripoRoot', 'tripo::Root', 'Root') ?? skeleton.bones[0],
      spine0: pick('tripoSpine_0', 'tripo::Spine_0'),
      spine1: pick('tripoSpine_1', 'tripo::Spine_1'),
      head0: pick('tripoHead_0', 'tripo::Head_0'),
      head1: pick('tripoHead_1', 'tripo::Head_1'),
      head2: pick('tripoHead_2', 'tripo::Head_2'),
      fl0: pick('tripo0_Left_Limb_0', 'tripo::0_Left_Limb_0', 'tripo0_Left_Limb_1'),
      fl1: pick('tripo0_Left_Limb_1', 'tripo::0_Left_Limb_1', 'tripo0_Left_Limb_2'),
      fr0: pick('tripo0_Right_Limb_0', 'tripo::0_Right_Limb_0', 'tripo0_Right_Limb_1', 'tripo::0_Right_Limb_1'),
      fr1: pick('tripo0_Right_Limb_1', 'tripo::0_Right_Limb_1', 'tripo0_Right_Limb_2', 'tripo::0_Right_Limb_2'),
      bl0: pick('tripo1_Left_Limb_0', 'tripo::1_Left_Limb_0'),
      bl1: pick('tripo1_Left_Limb_1', 'tripo::1_Left_Limb_1'),
      br0: pick('tripo1_Right_Limb_0', 'tripo::1_Right_Limb_0'),
      br1: pick('tripo1_Right_Limb_1', 'tripo::1_Right_Limb_1'),
    };
  }

  return {
    kind: 'biped',
    all: skeleton.bones,
    root: pick('Root', 'Hip') ?? skeleton.bones[0],
    hip: pick('Hip', 'Pelvis'),
    spine1: pick('Spine01', 'Waist'),
    spine2: pick('Spine02'),
    neck: pick('NeckTwist01', 'NeckTwist02'),
    head: pick('Head'),
    armL: pick('L_Upperarm', 'L_UpperarmTwist01', 'L_Clavicle'),
    foreArmL: pick('L_Forearm', 'L_ForearmTwist01'),
    handL: pick('L_Hand'),
    armR: pick('R_Upperarm', 'R_UpperarmTwist01', 'R_Clavicle'),
    foreArmR: pick('R_Forearm', 'R_ForearmTwist01'),
    handR: pick('R_Hand'),
    thighL: pick('L_Thigh', 'L_ThighTwist01'),
    calfL: pick('L_Calf', 'L_CalfTwist01'),
    footL: pick('L_Foot'),
    thighR: pick('R_Thigh', 'R_ThighTwist01'),
    calfR: pick('R_Calf', 'R_CalfTwist01'),
    footR: pick('R_Foot'),
  };
}

/** 驱动 Tripo 真实骨架（双足角色 + 四足猫狗） */
export function poseTripoRig(rig: TripoRig, a: LimbAnimInput) {
  resetAll(rig.all);
  const t = a.time + (a.isSub ? 1.4 : 0);
  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;

  if (rig.kind === 'quad') {
    const tailSpeed = a.action === 'run' || a.action === 'dash' ? 16 : 7.5;
    applyModelRot(rig.spine0, 0.08, Math.sin(t * tailSpeed) * 0.32, 0);
    applyModelRot(rig.spine1, 0.14, Math.sin(t * tailSpeed + 0.6) * 0.55, 0);

    if (!a.alive) {
      applyModelRot(rig.head0, 0.35, 0, 0.2);
      return;
    }

    switch (a.action) {
      case 'idle':
      case 'respawn': {
        applyModelRot(rig.head0, Math.sin(t * 2.8) * 0.08, Math.sin(t * 1.9) * 0.18, 0);
        applyModelRot(rig.head1, Math.sin(t * 2.8 + 0.4) * 0.06, Math.sin(t * 1.9) * 0.12, 0);
        break;
      }
      case 'run':
      case 'dash': {
        const freq = a.action === 'dash' ? 16 : 12;
        const amp = a.action === 'dash' ? 0.72 : 0.54;
        const fL = Math.sin(t * freq);
        const fR = Math.sin(t * freq + 0.6);
        const bL = Math.sin(t * freq + Math.PI);
        const bR = Math.sin(t * freq + Math.PI + 0.6);
        applyModelRot(rig.fl0, fL * amp, 0, 0);
        applyModelRot(rig.fl1, Math.max(0, -fL) * 0.55, 0, 0);
        applyModelRot(rig.fr0, fR * amp, 0, 0);
        applyModelRot(rig.fr1, Math.max(0, -fR) * 0.55, 0, 0);
        applyModelRot(rig.bl0, bL * amp, 0, 0);
        applyModelRot(rig.bl1, Math.max(0, bL) * 0.5, 0, 0);
        applyModelRot(rig.br0, bR * amp, 0, 0);
        applyModelRot(rig.br1, Math.max(0, bR) * 0.5, 0, 0);
        applyModelRot(rig.head0, -0.1 + Math.sin(t * freq) * 0.12, 0, 0);
        break;
      }
      case 'attack':
      case 'skill1':
      case 'skill2':
      case 'skill3': {
        const hit = Math.sin(prog * Math.PI);
        applyModelRot(rig.fl0, -1.05 * hit, 0, 0.18 * hit);
        applyModelRot(rig.fr0, -0.82 * hit, 0, -0.18 * hit);
        applyModelRot(rig.bl0, 0.55 * hit, 0, 0);
        applyModelRot(rig.br0, 0.55 * hit, 0, 0);
        applyModelRot(rig.head0, 0.28 * hit, Math.sin(prog * Math.PI * 2) * 0.25, 0);
        break;
      }
      case 'guard': {
        applyModelRot(rig.fl0, 0.28, 0, 0.18);
        applyModelRot(rig.fr0, 0.28, 0, -0.18);
        applyModelRot(rig.head0, 0.25, 0, 0);
        break;
      }
      case 'stun':
      case 'hit': {
        const k = a.action === 'stun' ? 1 : 1 - prog;
        applyModelRot(rig.head0, -0.35 * k, Math.sin(t * 18) * 0.35 * k, 0);
        applyModelRot(rig.fl0, -0.4 * k, 0, 0);
        applyModelRot(rig.fr0, -0.4 * k, 0, 0);
        break;
      }
      case 'dodge': {
        const hit = Math.sin(prog * Math.PI);
        applyModelRot(rig.fl0, -0.7 * hit, 0, 0);
        applyModelRot(rig.fr0, -0.7 * hit, 0, 0);
        applyModelRot(rig.bl0, 0.7 * hit, 0, 0);
        applyModelRot(rig.br0, 0.7 * hit, 0, 0);
        break;
      }
      case 'ult': {
        const s = Math.sin(t * 22);
        applyModelRot(rig.fl0, s * 0.85, 0, 0);
        applyModelRot(rig.fr0, -s * 0.85, 0, 0);
        applyModelRot(rig.bl0, -s * 0.85, 0, 0);
        applyModelRot(rig.br0, s * 0.85, 0, 0);
        applyModelRot(rig.head0, 0, s * 0.35, 0);
        break;
      }
    }
    return;
  }

  // 双足 Tripo 骨架（青岚少女 / 卡通橘猫）
  if (!a.alive) {
    applyModelRot(rig.spine1, 0.35, 0, 0);
    applyModelRot(rig.head, 0.3, 0.25, 0);
    applyModelRot(rig.armL, 0, 0, 0.5);
    applyModelRot(rig.armR, 0, 0, -0.5);
    return;
  }

  switch (a.action) {
    case 'idle':
    case 'respawn': {
      const s = Math.sin(t * 3.2);
      applyModelRot(rig.spine1, 0.06 + s * 0.03, 0, 0);
      applyModelRot(rig.head, -0.04 + s * 0.04, Math.sin(t * 1.6) * 0.14, 0);
      // 格斗微抬手护架（收拢自然双臂）
      applyModelRot(rig.armL, -0.35 + s * 0.06, 0, -0.85);
      applyModelRot(rig.foreArmL, -0.55, 0, 0);
      applyModelRot(rig.armR, -0.28 - s * 0.06, 0, 0.85);
      applyModelRot(rig.foreArmR, -0.48, 0, 0);
      applyModelRot(rig.thighL, 0.08, 0, 0);
      applyModelRot(rig.thighR, -0.08, 0, 0);
      break;
    }
    case 'run':
    case 'dash': {
      const freq = a.action === 'dash' ? 15 : 11.5;
      const amp = a.action === 'dash' ? 0.82 : 0.62;
      const s = Math.sin(t * freq);
      applyModelRot(rig.spine1, a.action === 'dash' ? 0.24 : 0.14, -s * 0.14, 0);
      applyModelRot(rig.head, -0.14, 0, 0);
      applyModelRot(rig.thighL, s * amp, 0, 0);
      applyModelRot(rig.calfL, Math.max(0, -s) * 0.72, 0, 0);
      applyModelRot(rig.thighR, -s * amp, 0, 0);
      applyModelRot(rig.calfR, Math.max(0, s) * 0.72, 0, 0);
      applyModelRot(rig.armL, -s * amp * 0.9, 0, -0.95);
      applyModelRot(rig.foreArmL, -0.65, 0, 0);
      applyModelRot(rig.armR, s * amp * 0.9, 0, 0.95);
      applyModelRot(rig.foreArmR, -0.65, 0, 0);
      break;
    }
    case 'attack': {
      const combo = ((Math.max(1, a.comboIndex || 1) - 1) % 4) + 1;
      const hit = Math.sin(prog * Math.PI);
      if (combo === 1) {
        applyModelRot(rig.spine1, 0.12 * hit, 0.42 * hit, 0);
        applyModelRot(rig.armR, -1.35 * hit, 0, 0.45);
        applyModelRot(rig.foreArmR, -0.25, 0, 0);
        applyModelRot(rig.armL, 0.45 * hit, 0, -0.95);
        applyModelRot(rig.thighL, -0.28 * hit, 0, 0);
        applyModelRot(rig.thighR, 0.34 * hit, 0, 0);
      } else if (combo === 2) {
        applyModelRot(rig.spine1, 0.14 * hit, -0.45 * hit, 0);
        applyModelRot(rig.armL, -1.35 * hit, 0, -0.45);
        applyModelRot(rig.foreArmL, -0.25, 0, 0);
        applyModelRot(rig.armR, 0.4 * hit, 0, 0.95);
        applyModelRot(rig.thighR, -0.3 * hit, 0, 0);
        applyModelRot(rig.thighL, 0.3 * hit, 0, 0);
      } else if (combo === 3) {
        // 回旋高踢腿
        applyModelRot(rig.spine1, -0.15 * hit, 0.35 * hit, 0);
        applyModelRot(rig.thighR, -1.18 * hit, 0, 0.25 * hit);
        applyModelRot(rig.calfR, 0.15 * hit, 0, 0);
        applyModelRot(rig.armL, -0.2, 0, -0.35);
        applyModelRot(rig.armR, -0.2, 0, 0.35);
      } else {
        // 重击双拳下砸
        applyModelRot(rig.spine1, 0.3 * hit, 0, 0);
        applyModelRot(rig.armL, -1.55 * hit, 0, -0.5);
        applyModelRot(rig.armR, -1.55 * hit, 0, 0.5);
        applyModelRot(rig.thighL, 0.35 * hit, 0, 0);
        applyModelRot(rig.thighR, -0.45 * hit, 0, 0);
      }
      break;
    }
    case 'skill1':
    case 'skill2':
    case 'skill3': {
      const hit = Math.sin(prog * Math.PI);
      if (a.skill === 'girl_s1') {
        applyModelRot(rig.thighR, -1.1 * hit, 0, 0);
        applyModelRot(rig.thighL, 0.65 * hit, 0, 0);
        applyModelRot(rig.armL, 0.3, 0, -0.4);
        applyModelRot(rig.armR, 0.3, 0, 0.4);
      } else if (a.skill === 'girl_s3') {
        applyModelRot(rig.thighR, -1.3 * hit, 0, 0);
        applyModelRot(rig.armL, -1.2 * hit, 0, -0.5);
        applyModelRot(rig.armR, -1.2 * hit, 0, 0.5);
      } else {
        applyModelRot(rig.spine1, 0.22 * hit, 0.48 * hit, 0);
        applyModelRot(rig.armL, -1.2 * hit, 0, -0.35);
        applyModelRot(rig.armR, -1.2 * hit, 0, 0.35);
      }
      break;
    }
    case 'guard': {
      // 双臂交叉护胸格挡
      applyModelRot(rig.spine1, 0.12, 0, 0);
      applyModelRot(rig.armL, -0.95, 0.45, -0.6);
      applyModelRot(rig.foreArmL, -1.1, 0, 0);
      applyModelRot(rig.armR, -0.95, -0.45, 0.6);
      applyModelRot(rig.foreArmR, -1.1, 0, 0);
      applyModelRot(rig.thighL, -0.25, 0, 0);
      applyModelRot(rig.calfL, 0.45, 0, 0);
      applyModelRot(rig.thighR, -0.25, 0, 0);
      applyModelRot(rig.calfR, 0.45, 0, 0);
      break;
    }
    case 'stun':
    case 'hit': {
      const k = a.action === 'stun' ? 1 : 1 - prog;
      applyModelRot(rig.spine1, -0.32 * k, Math.sin(t * 16) * 0.2 * k, 0);
      applyModelRot(rig.head, -0.35 * k, Math.sin(t * 18) * 0.3 * k, 0);
      applyModelRot(rig.armL, -0.2, 0, -0.3);
      applyModelRot(rig.armR, -0.2, 0, 0.3);
      break;
    }
    case 'dodge': {
      const hit = Math.sin(prog * Math.PI);
      applyModelRot(rig.spine1, 0.4 * hit, 0, 0);
      applyModelRot(rig.thighL, 0.55 * hit, 0, 0);
      applyModelRot(rig.thighR, 0.55 * hit, 0, 0);
      applyModelRot(rig.armL, -0.6 * hit, 0, -0.9);
      applyModelRot(rig.armR, -0.6 * hit, 0, 0.9);
      break;
    }
    case 'ult': {
      const s = Math.sin(t * 24);
      applyModelRot(rig.armL, -1.25 + s * 0.5, 0, -0.4);
      applyModelRot(rig.armR, -1.25 - s * 0.5, 0, 0.4);
      applyModelRot(rig.thighL, s * 0.8, 0, 0);
      applyModelRot(rig.thighR, -s * 0.8, 0, 0);
      break;
    }
  }
}
