import * as THREE from 'three';
import type { LimbAnimInput } from './rig.js';
import { combatBiped, combatQuad, sampleCombatMotion } from './choreography.js';

export interface TripoBipedBones {
  kind: 'biped';
  all: THREE.Object3D[];
  root: THREE.Object3D;
  hip?: THREE.Object3D;
  spine1?: THREE.Object3D;
  spine2?: THREE.Object3D;
  neck?: THREE.Object3D;
  head?: THREE.Object3D;
  armL?: THREE.Object3D;
  foreArmL?: THREE.Object3D;
  handL?: THREE.Object3D;
  armR?: THREE.Object3D;
  foreArmR?: THREE.Object3D;
  handR?: THREE.Object3D;
  thighL?: THREE.Object3D;
  calfL?: THREE.Object3D;
  footL?: THREE.Object3D;
  thighR?: THREE.Object3D;
  calfR?: THREE.Object3D;
  footR?: THREE.Object3D;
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

const seatL = [-1.42, 1.55, .12] as const;
const seatR = [-1.35, 1.50, .10] as const;
function poseSeat(rig: TripoBipedBones, l: readonly [number, number, number] = seatL,
  r: readonly [number, number, number] = seatR) {
  applyModelRot(rig.thighL, l[0], 0, l[2]);
  applyModelRot(rig.thighR, r[0], 0, -r[2]);
  applyModelRot(rig.calfL, l[1], 0, 0);
  applyModelRot(rig.calfR, r[1], 0, 0);
  applyModelRot(rig.footL, -(l[0] + l[1]) * .4, 0, 0);
  applyModelRot(rig.footR, -(r[0] + r[1]) * .4, 0, 0);
}

function captureRest(all: THREE.Object3D[], wrapper: THREE.Object3D) {
  wrapper.updateMatrixWorld(true);
  for (const b of all) {
    b.userData.restQ = b.quaternion.clone();
    b.userData.restWorldQ = b.getWorldQuaternion(new THREE.Quaternion());
    const pq = new THREE.Quaternion();
    if (b.parent) b.parent.getWorldQuaternion(pq);
    b.userData.parentRestWorldQ = pq;
  }
}

function resetAll(all: THREE.Object3D[]) {
  for (const b of all) {
    const rq = b.userData.restQ as THREE.Quaternion | undefined;
    if (rq) b.quaternion.copy(rq);
  }
}

/** 按模型空间欧拉角（+Z 前、+Y 上、+X 左）驱动任意 rest 朝向的骨骼 */
function applyModelRot(b: THREE.Object3D | undefined, rx: number, ry: number, rz: number) {
  if (!b) return;
  const P = b.userData.restWorldQ as THREE.Quaternion | undefined;
  const PP = b.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  if (!P || !PP) return;
  _q.setFromEuler(_e.set(rx, ry, rz, 'XYZ'));
  b.quaternion.copy(_q2.copy(PP).invert()).multiply(_q).multiply(P);
}

/** 从 Tripo 导出的骨架自动识别双足或四足骨骼并记录绑定姿态 */
export function buildTripoRig(skeleton: THREE.Skeleton, wrapper: THREE.Object3D): TripoRig {
  // 遍历整个场景节点（而不只是 skeleton.bones），确保能拿到作为父节点的 L_Upperarm / L_Forearm / L_Thigh / L_Calf
  const byName = new Map<string, THREE.Object3D>();
  const allNodes: THREE.Object3D[] = [];
  wrapper.traverse((o) => {
    if (o.name && !byName.has(o.name)) byName.set(o.name, o);
    if ((o as THREE.Bone).isBone || /^(Root|Hip|Pelvis|Waist|Spine|Neck|Head|L_|R_|tripo)/.test(o.name)) {
      allNodes.push(o);
    }
  });
  for (const b of skeleton.bones) {
    if (!byName.has(b.name)) byName.set(b.name, b);
    if (!allNodes.includes(b)) allNodes.push(b);
  }

  const pick = (...names: string[]): THREE.Object3D | undefined => {
    for (const n of names) {
      const hit = byName.get(n);
      if (hit) return hit;
    }
    return undefined;
  };

  captureRest(allNodes, wrapper);
  const isQuad = skeleton.bones.some((b) => b.name.includes('Limb_'));

  if (isQuad) {
    const pickBone = (...names: string[]) => pick(...names) as THREE.Bone | undefined;
    return {
      kind: 'quad',
      all: skeleton.bones,
      root: pickBone('tripoRoot', 'tripo::Root', 'Root') ?? skeleton.bones[0],
      spine0: pickBone('tripoSpine_0', 'tripo::Spine_0'),
      spine1: pickBone('tripoSpine_1', 'tripo::Spine_1'),
      head0: pickBone('tripoHead_0', 'tripo::Head_0'),
      head1: pickBone('tripoHead_1', 'tripo::Head_1'),
      head2: pickBone('tripoHead_2', 'tripo::Head_2'),
      fl0: pickBone('tripo0_Left_Limb_0', 'tripo::0_Left_Limb_0', 'tripo0_Left_Limb_1'),
      fl1: pickBone('tripo0_Left_Limb_1', 'tripo::0_Left_Limb_1', 'tripo0_Left_Limb_2'),
      fr0: pickBone('tripo0_Right_Limb_0', 'tripo::0_Right_Limb_0', 'tripo0_Right_Limb_1', 'tripo::0_Right_Limb_1'),
      fr1: pickBone('tripo0_Right_Limb_1', 'tripo::0_Right_Limb_1', 'tripo0_Right_Limb_2', 'tripo::0_Right_Limb_2'),
      bl0: pickBone('tripo1_Left_Limb_0', 'tripo::1_Left_Limb_0'),
      bl1: pickBone('tripo1_Left_Limb_1', 'tripo::1_Left_Limb_1'),
      br0: pickBone('tripo1_Right_Limb_0', 'tripo::1_Right_Limb_0'),
      br1: pickBone('tripo1_Right_Limb_1', 'tripo::1_Right_Limb_1'),
    };
  }

  return {
    kind: 'biped',
    all: allNodes,
    root: pick('Root', 'Hip') ?? skeleton.bones[0],
    hip: pick('Hip', 'Pelvis'),
    spine1: pick('Spine01', 'Waist'),
    spine2: pick('Spine02'),
    neck: pick('NeckTwist01', 'NeckTwist02'),
    head: pick('Head'),
    armL: pick('L_Upperarm', 'L_Clavicle'),
    foreArmL: pick('L_Forearm'),
    handL: pick('L_Hand'),
    armR: pick('R_Upperarm', 'R_Clavicle'),
    foreArmR: pick('R_Forearm'),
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

  const motion = a.motion === undefined ? sampleCombatMotion(a) : a.motion;
  if (motion) {
    if (rig.kind === 'quad') {
      const cue = combatQuad(motion, !!a.isSub);
      applyModelRot(rig.spine0, ...cue.spine);
      applyModelRot(rig.spine1, cue.spine[0] * .38, cue.spine[1] * .6, cue.spine[2] * .38);
      applyModelRot(rig.head0, ...cue.head);
      // Counter-rotate the muzzle slightly so each animal keeps watching the
      // target while its chest and forepaws commit to a different direction.
      applyModelRot(rig.head1, -cue.head[0] * .24, -cue.head[1] * .31, -cue.head[2] * .28);
      const [fl, fr, bl, br] = cue.paws;
      applyModelRot(rig.fl0, fl, 0, Math.max(0, -fl) * .12);
      applyModelRot(rig.fr0, fr, 0, -Math.max(0, -fr) * .12);
      applyModelRot(rig.fl1, Math.max(0, -fl) * .24, 0, 0);
      applyModelRot(rig.fr1, Math.max(0, -fr) * .24, 0, 0);
      applyModelRot(rig.bl0, bl, 0, 0);
      applyModelRot(rig.br0, br, 0, 0);
      applyModelRot(rig.bl1, Math.max(0, bl) * .41, 0, 0);
      applyModelRot(rig.br1, Math.max(0, br) * .41, 0, 0);
    } else {
      const cue = combatBiped(motion);
      applyModelRot(rig.spine1, ...cue.spine);
      applyModelRot(rig.spine2, cue.spine[0] * .32, cue.spine[1] * .36, cue.spine[2] * .32);
      applyModelRot(rig.head, ...cue.head);
      applyModelRot(rig.armL, cue.left[0], cue.left[3], cue.left[1]);
      applyModelRot(rig.armR, cue.right[0], -cue.right[3], -cue.right[1]);
      applyModelRot(rig.foreArmL, cue.left[2], 0, 0);
      applyModelRot(rig.foreArmR, cue.right[2], 0, 0);
      if (a.charId === 'office') {
        poseSeat(rig, cue.legL, cue.legR);
      } else {
        applyModelRot(rig.thighL, cue.legL[0], 0, cue.legL[2]);
        applyModelRot(rig.thighR, cue.legR[0], 0, -cue.legR[2]);
        applyModelRot(rig.calfL, cue.legL[1], 0, 0);
        applyModelRot(rig.calfR, cue.legR[1], 0, 0);
        applyModelRot(rig.footL, -.42 * cue.legL[0] - .35 * cue.legL[1], 0, 0);
        applyModelRot(rig.footR, -.42 * cue.legR[0] - .35 * cue.legR[1], 0, 0);
      }
    }
    return;
  }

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
        const grip = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / 5.2);
        const amp = (a.action === 'dash' ? .78 : .56) * grip;
        const ph = (a.stridePhase ?? t * freq) + (a.isSub ? 1.08 : 0);
        const fL = Math.sin(ph);
        const fR = Math.sin(ph + Math.PI);
        const bL = Math.sin(ph + Math.PI - .22);
        const bR = Math.sin(ph - .22);
        applyModelRot(rig.fl0, fL * amp, 0, 0);
        applyModelRot(rig.fl1, Math.max(0, -fL) * 0.55 * grip, 0, 0);
        applyModelRot(rig.fr0, fR * amp, 0, 0);
        applyModelRot(rig.fr1, Math.max(0, -fR) * 0.55 * grip, 0, 0);
        applyModelRot(rig.bl0, bL * amp, 0, 0);
        applyModelRot(rig.bl1, Math.max(0, bL) * 0.5 * grip, 0, 0);
        applyModelRot(rig.br0, bR * amp, 0, 0);
        applyModelRot(rig.br1, Math.max(0, bR) * 0.5 * grip, 0, 0);
        applyModelRot(rig.head0, (-0.1 + Math.sin(ph) * 0.12) * grip, 0, 0);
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
    }
    return;
  }

  // 双足 Tripo 骨架（青岚少女 / 卡通橘猫）
  if (a.charId === 'office') poseSeat(rig);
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
      if (a.charId === 'office') {
        applyModelRot(rig.spine1, -.025 + .035 * s, .07 * s, 0);
        applyModelRot(rig.head, .08 + s * .045, .14 * Math.sin(t * 1.6), 0);
        applyModelRot(rig.armL, -.14, 0, -.21);
        applyModelRot(rig.armR, -.18, 0, .23);
        applyModelRot(rig.foreArmL, -.30, 0, 0);
        applyModelRot(rig.foreArmR, -.35, 0, 0);
        break;
      }
      applyModelRot(rig.spine1, 0.05 + s * 0.03, 0, 0);
      applyModelRot(rig.head, -0.04 + s * 0.04, Math.sin(t * 1.6) * 0.14, 0);
      // 模型默认已是自然 A-Pose，只需轻微收拢并屈肘做格斗架势，避免穿插躯干
      applyModelRot(rig.armL, -0.28 + s * 0.06, 0, -0.24);
      applyModelRot(rig.foreArmL, -0.45, 0, 0);
      applyModelRot(rig.armR, -0.22 - s * 0.06, 0, 0.24);
      applyModelRot(rig.foreArmR, -0.38, 0, 0);
      applyModelRot(rig.thighL, 0.06, 0, 0);
      applyModelRot(rig.thighR, -0.06, 0, 0);
      break;
    }
    case 'run':
    case 'dash': {
      const freq = a.action === 'dash' ? 15 : 11.5;
      const traction = a.strideSpeed === undefined ? 1 : clamp01(a.strideSpeed / (a.action === 'dash' ? 8.5 : 6.2));
      const amp = (a.action === 'dash' ? 0.78 : 0.58) * traction;
      const s = Math.sin(a.stridePhase ?? t * freq);
      if (a.charId === 'office') {
        applyModelRot(rig.spine1, .085 * traction, .06 * s * traction, -.03 * s * traction);
        applyModelRot(rig.head, -.075 * traction, -.09 * s * traction, 0);
        applyModelRot(rig.armL, -.20, 0, -.24);
        applyModelRot(rig.armR, -.26, 0, .22);
        applyModelRot(rig.foreArmL, -.38, 0, 0);
        applyModelRot(rig.foreArmR, -.43, 0, 0);
        break;
      }
      applyModelRot(rig.spine1, (a.action === 'dash' ? 0.22 : 0.12) * traction, -s * 0.14 * traction, 0);
      applyModelRot(rig.head, -0.12, 0, 0);
      applyModelRot(rig.thighL, s * amp, 0, 0);
      applyModelRot(rig.calfL, Math.max(0, -s) * 0.68 * traction, 0, 0);
      applyModelRot(rig.thighR, -s * amp, 0, 0);
      applyModelRot(rig.calfR, Math.max(0, s) * 0.68 * traction, 0, 0);
      applyModelRot(rig.armL, -s * amp * 0.85, 0, -0.28);
      applyModelRot(rig.foreArmL, -0.55, 0, 0);
      applyModelRot(rig.armR, s * amp * 0.85, 0, 0.28);
      applyModelRot(rig.foreArmR, -0.55, 0, 0);
      break;
    }
    case 'guard': {
      // 双臂交叉护胸格挡
      applyModelRot(rig.spine1, 0.12, 0, 0);
      applyModelRot(rig.armL, -0.95, 0.45, -0.6);
      applyModelRot(rig.foreArmL, -1.1, 0, 0);
      applyModelRot(rig.armR, -0.95, -0.45, 0.6);
      applyModelRot(rig.foreArmR, -1.1, 0, 0);
      if (a.charId !== 'office') {
        applyModelRot(rig.thighL, -0.25, 0, 0);
        applyModelRot(rig.calfL, 0.45, 0, 0);
        applyModelRot(rig.thighR, -0.25, 0, 0);
        applyModelRot(rig.calfR, 0.45, 0, 0);
      }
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
  }
}
