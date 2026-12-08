import * as THREE from 'three';
import type { ActionKind, CharId } from '../shared/types.js';
import { buildHumanRig, poseHumanRig } from './humanRig.js';
import type { HumanBones } from './humanRig.js';

export type RigKind = 'girl' | 'quad' | 'office';

export interface RigBones {
  kind: RigKind;
  root: THREE.Bone;
  torso: THREE.Bone;
  head: THREE.Bone;
  armL?: THREE.Bone;
  armR?: THREE.Bone;
  legL?: THREE.Bone;
  legR?: THREE.Bone;
  legFL?: THREE.Bone;
  legFR?: THREE.Bone;
  legBL?: THREE.Bone;
  legBR?: THREE.Bone;
  tail?: THREE.Bone;
  chairBase?: THREE.Bone;
  /** 少女使用 Mixamo 标准人形骨架时的完整关节表 */
  hum?: HumanBones;
}

/** 新骨架默认关闭，只有显式 ?rig=human 才启用，方便逐帧比对旧版画面 */
export function humanRigEnabled(): boolean {
  if (typeof location === 'undefined') return false;
  return new URLSearchParams(location.search).get('rig') === 'human';
}

const smoothstep = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * 为无骨骼静态网格自动生成平滑蒙皮权重与真实 THREE.Skeleton，
 * 让少女、白猫、黄狗、办公椅橘猫都拥有真正的四肢摆动、甩尾、抬头、出拳踢腿与椅轮自转。
 */
export function buildAutoRig(
  sourceMesh: THREE.Mesh,
  kind: RigKind,
  material: THREE.Material,
): { skinned: THREE.SkinnedMesh; bones: RigBones } {
  if (kind === 'girl' && humanRigEnabled()) {
    // 少女走 Mixamo 标准人形骨架 + 真实骨段距离权重（见 humanRig.ts）
    // 默认关闭：新骨架还在做极端姿态验收，未过关前不上默认路径，避免把画面打烂。
    const { skinned, bones: hum } = buildHumanRig(sourceMesh, material);
    return { skinned, bones: { kind, root: hum.hips, torso: hum.spine1, head: hum.head, hum } };
  }

  const geo = sourceMesh.geometry.clone();
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const minY = bb.min.y;
  const h = Math.max(0.2, bb.max.y - minY);
  const pos = geo.getAttribute('position');
  const count = pos.count;

  const skinIndices = new Uint16Array(count * 4);
  const skinWeights = new Float32Array(count * 4);

  const root = new THREE.Bone();
  root.name = 'root';
  const boneList: THREE.Bone[] = [root];

  const makeBone = (name: string, parent: THREE.Bone, x: number, y: number, z: number) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, z);
    parent.add(b);
    boneList.push(b);
    return b;
  };

  let bones: RigBones;

  if (kind === 'girl') {
    // 0: root, 1: torso, 2: head, 3: armL(+X), 4: armR(-X), 5: legL(+X), 6: legR(-X)
    const hipY = minY + h * 0.48;
    const torso = makeBone('torso', root, 0, hipY, 0);
    const head = makeBone('head', torso, 0, h * 0.32, 0);
    const armL = makeBone('armL', torso, 0.14, h * 0.27, 0);
    const armR = makeBone('armR', torso, -0.14, h * 0.27, 0);
    const legL = makeBone('legL', root, 0.085, hipY, 0);
    const legR = makeBone('legR', root, -0.085, hipY, 0);
    bones = { kind, root, torso, head, armL, armR, legL, legR };

    for (let i = 0; i < count; i += 1) {
      const x = pos.getX(i);
      const y = (pos.getY(i) - minY) / h; // 0..1

      const wHead = smoothstep(0.77, 0.84, y);
      const wLegZone = 1 - smoothstep(0.43, 0.52, y);
      const wArmBand = smoothstep(0.44, 0.56, y) * (1 - smoothstep(0.76, 0.83, y));
      const wArmSide = smoothstep(0.11, 0.18, Math.abs(x));
      const wArm = wArmBand * wArmSide;

      const isLeft = x >= 0;
      const wLegL = isLeft ? wLegZone * smoothstep(-0.02, 0.03, x) : 0;
      const wLegR = !isLeft ? wLegZone * smoothstep(-0.02, 0.03, -x) : 0;
      const wArmL = isLeft ? wArm : 0;
      const wArmR = !isLeft ? wArm : 0;

      const used = Math.min(1, wHead + wLegL + wLegR + wArmL + wArmR);
      const wTorso = Math.max(0, 1 - used);

      const pairs: [number, number][] = [
        [1, wTorso],
        [2, wHead],
        [3, wArmL],
        [4, wArmR],
        [5, wLegL],
        [6, wLegR],
      ].filter(([, w]) => w > 0.001) as [number, number][];
      pairs.sort((a, b) => b[1] - a[1]);

      let sum = 0;
      for (let k = 0; k < Math.min(4, pairs.length); k += 1) sum += pairs[k][1];
      if (sum <= 0) {
        skinIndices[i * 4] = 1;
        skinWeights[i * 4] = 1;
      } else {
        for (let k = 0; k < Math.min(4, pairs.length); k += 1) {
          skinIndices[i * 4 + k] = pairs[k][0];
          skinWeights[i * 4 + k] = pairs[k][1] / sum;
        }
      }
    }
  } else if (kind === 'quad') {
    // 0: root, 1: torso, 2: head, 3: tail, 4: legFL(+X,+Z), 5: legFR(-X,+Z), 6: legBL(+X,-Z), 7: legBR(-X,-Z)
    const bodyY = minY + h * 0.45;
    const torso = makeBone('torso', root, 0, bodyY, 0);
    const head = makeBone('head', torso, 0, h * 0.18, 0.22);
    const tail = makeBone('tail', torso, 0, -h * 0.04, -0.3);
    const legFL = makeBone('legFL', torso, 0.1, -h * 0.08, 0.2);
    const legFR = makeBone('legFR', torso, -0.1, -h * 0.08, 0.2);
    const legBL = makeBone('legBL', torso, 0.1, -h * 0.08, -0.2);
    const legBR = makeBone('legBR', torso, -0.1, -h * 0.08, -0.2);
    bones = { kind, root, torso, head, tail, legFL, legFR, legBL, legBR };

    for (let i = 0; i < count; i += 1) {
      const x = pos.getX(i);
      const y = (pos.getY(i) - minY) / h;
      const z = pos.getZ(i);

      const wHead = smoothstep(0.14, 0.28, z) * smoothstep(0.38, 0.56, y);
      const wTail = smoothstep(-0.24, -0.38, z);
      const wLegZone = (1 - smoothstep(0.32, 0.46, y)) * (1 - wTail);

      const front = smoothstep(-0.04, 0.08, z);
      const back = 1 - front;
      const left = smoothstep(-0.02, 0.03, x);
      const right = 1 - left;

      const wFL = wLegZone * front * left;
      const wFR = wLegZone * front * right;
      const wBL = wLegZone * back * left;
      const wBR = wLegZone * back * right;

      const used = Math.min(1, wHead + wTail + wFL + wFR + wBL + wBR);
      const wTorso = Math.max(0, 1 - used);

      const pairs: [number, number][] = [
        [1, wTorso],
        [2, wHead],
        [3, wTail],
        [4, wFL],
        [5, wFR],
        [6, wBL],
        [7, wBR],
      ].filter(([, w]) => w > 0.001) as [number, number][];
      pairs.sort((a, b) => b[1] - a[1]);

      let sum = 0;
      for (let k = 0; k < Math.min(4, pairs.length); k += 1) sum += pairs[k][1];
      if (sum <= 0) {
        skinIndices[i * 4] = 1;
        skinWeights[i * 4] = 1;
      } else {
        for (let k = 0; k < Math.min(4, pairs.length); k += 1) {
          skinIndices[i * 4 + k] = pairs[k][0];
          skinWeights[i * 4 + k] = pairs[k][1] / sum;
        }
      }
    }
  } else {
    // office: 0: root, 1: chairBase (滚轮底座独立旋转), 2: torso (椅身+橘猫+平板), 3: head (橘猫头部)
    const seatY = minY + h * 0.28;
    const chairBase = makeBone('chairBase', root, 0, minY + h * 0.1, 0);
    const torso = makeBone('torso', root, 0, seatY, 0);
    const head = makeBone('head', torso, 0, h * 0.4, 0.05);
    bones = { kind, root, torso, head, chairBase };

    for (let i = 0; i < count; i += 1) {
      const y = (pos.getY(i) - minY) / h;
      const wBase = 1 - smoothstep(0.22, 0.3, y);
      const wHead = smoothstep(0.62, 0.74, y);
      const wTorso = Math.max(0, 1 - wBase - wHead);

      const pairs: [number, number][] = [
        [1, wBase],
        [2, wTorso],
        [3, wHead],
      ].filter(([, w]) => w > 0.001) as [number, number][];
      pairs.sort((a, b) => b[1] - a[1]);

      let sum = 0;
      for (let k = 0; k < Math.min(4, pairs.length); k += 1) sum += pairs[k][1];
      for (let k = 0; k < Math.min(4, pairs.length); k += 1) {
        skinIndices[i * 4 + k] = pairs[k][0];
        skinWeights[i * 4 + k] = pairs[k][1] / sum;
      }
    }
  }

  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndices, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeights, 4));

  const skinned = new THREE.SkinnedMesh(geo, material);
  skinned.castShadow = true;
  skinned.receiveShadow = false;
  skinned.frustumCulled = false;
  skinned.add(root);

  const skeleton = new THREE.Skeleton(boneList);
  skinned.updateMatrixWorld(true);
  skinned.bind(skeleton);

  return { skinned, bones };
}

export interface LimbAnimInput {
  action: ActionKind;
  actT: number;
  actDur: number;
  time: number;
  charId: CharId;
  comboIndex: number;
  skill: string;
  alive: boolean;
  isSub?: boolean;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** 每帧驱动真实骨骼关节：手臂挥拳、双腿迈步/飞踢、四足奔跑、摇尾巴、头部摆动、转椅底座自转 */
export function updateRigBones(b: RigBones, a: LimbAnimInput) {
  if (b.hum) {
    poseHumanRig(b.hum, a);
    return;
  }
  const t = a.time + (a.isSub ? 1.4 : 0);
  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;

  // 重置所有骨骼旋转
  b.torso.rotation.set(0, 0, 0);
  b.head.rotation.set(0, 0, 0);
  b.armL?.rotation.set(0, 0, 0);
  b.armR?.rotation.set(0, 0, 0);
  b.legL?.rotation.set(0, 0, 0);
  b.legR?.rotation.set(0, 0, 0);
  b.legFL?.rotation.set(0, 0, 0);
  b.legFR?.rotation.set(0, 0, 0);
  b.legBL?.rotation.set(0, 0, 0);
  b.legBR?.rotation.set(0, 0, 0);
  b.tail?.rotation.set(0, 0, 0);

  if (!a.alive) {
    b.head.rotation.x = 0.35;
    if (b.armL && b.armR) {
      b.armL.rotation.z = 0.5;
      b.armR.rotation.z = -0.5;
    }
    return;
  }

  if (b.kind === 'girl') {
    const { torso, head, armL, armR, legL, legR } = b;
    if (!armL || !armR || !legL || !legR) return;

    switch (a.action) {
      case 'idle':
      case 'respawn': {
        const s = Math.sin(t * 3.4);
        torso.rotation.x = 0.05 + s * 0.03;
        head.rotation.y = Math.sin(t * 1.7) * 0.14;
        head.rotation.x = -0.04 + s * 0.04;
        // 格斗微抬手护架姿态
        armL.rotation.x = -0.45 + s * 0.08;
        armL.rotation.z = 0.18;
        armR.rotation.x = -0.35 - s * 0.08;
        armR.rotation.z = -0.18;
        legL.rotation.x = 0.08;
        legR.rotation.x = -0.08;
        break;
      }
      case 'run':
      case 'dash': {
        const freq = a.action === 'dash' ? 16 : 12;
        const amp = a.action === 'dash' ? 0.92 : 0.72;
        const s = Math.sin(t * freq);
        legL.rotation.x = s * amp;
        legR.rotation.x = -s * amp;
        armL.rotation.x = -s * amp * 0.95;
        armR.rotation.x = s * amp * 0.95;
        armL.rotation.z = 0.14;
        armR.rotation.z = -0.14;
        torso.rotation.x = a.action === 'dash' ? 0.25 : 0.14;
        torso.rotation.y = -s * 0.16;
        head.rotation.x = -0.16;
        break;
      }
      case 'attack': {
        const combo = ((Math.max(1, a.comboIndex || 1) - 1) % 4) + 1;
        const hit = Math.sin(prog * Math.PI);
        if (combo === 1) {
          // 右直拳 + 左臂后拉
          torso.rotation.y = 0.45 * hit;
          armR.rotation.x = -1.45 * hit;
          armL.rotation.x = 0.55 * hit;
          legL.rotation.x = -0.32 * hit;
          legR.rotation.x = 0.38 * hit;
        } else if (combo === 2) {
          // 左摆拳横扫
          torso.rotation.y = -0.5 * hit;
          armL.rotation.x = -1.4 * hit;
          armL.rotation.z = 0.35 * hit;
          armR.rotation.x = 0.45 * hit;
          legR.rotation.x = -0.35 * hit;
          legL.rotation.x = 0.35 * hit;
        } else if (combo === 3) {
          // 回旋高踢腿
          legR.rotation.x = -1.25 * hit;
          legR.rotation.z = -0.35 * hit;
          armL.rotation.z = 0.75 * hit;
          armR.rotation.z = -0.75 * hit;
          torso.rotation.x = -0.18 * hit;
        } else {
          // 跃起双手重砸
          armL.rotation.x = -1.65 * hit;
          armR.rotation.x = -1.65 * hit;
          legL.rotation.x = 0.45 * hit;
          legR.rotation.x = -0.55 * hit;
          torso.rotation.x = 0.3 * hit;
        }
        break;
      }
      case 'skill1':
      case 'skill2': {
        const hit = Math.sin(prog * Math.PI);
        if (a.skill === 'girl_s1') {
          // 滑铲踢：右腿猛伸向前，左腿屈后
          legR.rotation.x = -1.15 * hit - 0.25;
          legL.rotation.x = 0.75 * hit;
          armL.rotation.z = 0.85 * hit;
          armR.rotation.x = 0.6 * hit;
        } else {
          // 抡包重甩：双臂张开猛甩
          armL.rotation.x = -1.3 * hit;
          armL.rotation.z = 0.65 * hit;
          armR.rotation.x = -0.8 * hit;
          armR.rotation.z = -0.65 * hit;
          torso.rotation.y = 0.55 * hit;
        }
        break;
      }
      case 'ult': {
        const s = Math.sin(t * 26);
        armL.rotation.x = -1.35 + s * 0.6;
        armR.rotation.x = -1.35 - s * 0.6;
        armL.rotation.z = 0.5;
        armR.rotation.z = -0.5;
        legL.rotation.x = s * 0.9;
        legR.rotation.x = -s * 0.9;
        break;
      }
      case 'hit': {
        const k = 1 - prog;
        torso.rotation.x = -0.35 * k;
        head.rotation.x = -0.4 * k;
        armL.rotation.z = 0.7 * k;
        armR.rotation.z = -0.7 * k;
        break;
      }
      case 'dodge': {
        const hit = Math.sin(prog * Math.PI);
        legL.rotation.x = 0.65 * hit;
        legR.rotation.x = 0.65 * hit;
        armL.rotation.x = -0.8 * hit;
        armR.rotation.x = -0.8 * hit;
        break;
      }
    }
    return;
  }

  if (b.kind === 'quad') {
    const { torso, head, tail, legFL, legFR, legBL, legBR } = b;
    if (!tail || !legFL || !legFR || !legBL || !legBR) return;

    // 尾巴常驻欢快摇摆
    const tailSpeed = a.action === 'run' || a.action === 'dash' ? 16 : 8;
    tail.rotation.y = Math.sin(t * tailSpeed) * 0.52;
    tail.rotation.x = 0.15 + Math.cos(t * tailSpeed * 0.5) * 0.12;

    switch (a.action) {
      case 'idle':
      case 'respawn': {
        head.rotation.y = Math.sin(t * 2.1) * 0.18;
        head.rotation.x = Math.sin(t * 3.2) * 0.08;
        break;
      }
      case 'run':
      case 'dash': {
        // 四足飞奔步态：前腿与后腿反相大步摆动
        const freq = a.action === 'dash' ? 16 : 12;
        const amp = a.action === 'dash' ? 0.88 : 0.68;
        const fL = Math.sin(t * freq);
        const fR = Math.sin(t * freq + 0.55);
        const bL = Math.sin(t * freq + Math.PI);
        const bR = Math.sin(t * freq + Math.PI + 0.55);
        legFL.rotation.x = fL * amp;
        legFR.rotation.x = fR * amp;
        legBL.rotation.x = bL * amp;
        legBR.rotation.x = bR * amp;
        torso.rotation.x = Math.sin(t * freq) * 0.14;
        head.rotation.x = -torso.rotation.x * 0.6;
        break;
      }
      case 'attack':
      case 'skill1':
      case 'skill2': {
        const hit = Math.sin(prog * Math.PI);
        // 双前爪向前猛抓扑咬 + 后腿蹬地
        legFL.rotation.x = -1.25 * hit;
        legFR.rotation.x = -0.95 * hit;
        legBL.rotation.x = 0.65 * hit;
        legBR.rotation.x = 0.65 * hit;
        head.rotation.x = 0.35 * hit;
        head.rotation.y = Math.sin(prog * Math.PI * 2) * 0.35;
        tail.rotation.y = Math.sin(t * 24) * 0.75;
        break;
      }
      case 'ult': {
        const s = Math.sin(t * 22);
        legFL.rotation.x = s * 0.9;
        legFR.rotation.x = -s * 0.9;
        legBL.rotation.x = -s * 0.9;
        legBR.rotation.x = s * 0.9;
        head.rotation.y = s * 0.4;
        break;
      }
      case 'hit': {
        const k = 1 - prog;
        head.rotation.x = -0.45 * k;
        legFL.rotation.x = -0.5 * k;
        legFR.rotation.x = -0.5 * k;
        break;
      }
      case 'dodge': {
        const hit = Math.sin(prog * Math.PI);
        legFL.rotation.x = -0.8 * hit;
        legFR.rotation.x = -0.8 * hit;
        legBL.rotation.x = 0.8 * hit;
        legBR.rotation.x = 0.8 * hit;
        break;
      }
    }
    return;
  }

  // office: 办公椅胖橘猫（底座滚轮独立旋转 + 椅身倾斜 + 橘猫摇头晃脑/砸平板）
  const { torso, head, chairBase } = b;
  if (chairBase) {
    if (a.action === 'run' || a.action === 'dash') {
      chairBase.rotation.y += a.action === 'dash' ? 0.28 : 0.14;
    } else if (a.action === 'skill1' || a.action === 'ult') {
      chairBase.rotation.y += 0.45;
    }
  }
  switch (a.action) {
    case 'idle':
    case 'respawn':
      head.rotation.y = Math.sin(t * 2.2) * 0.16;
      head.rotation.x = Math.sin(t * 3.6) * 0.08;
      torso.rotation.y = Math.sin(t * 1.5) * 0.1;
      break;
    case 'run':
    case 'dash':
      torso.rotation.x = a.action === 'dash' ? -0.18 : 0.12;
      head.rotation.y = Math.sin(t * 8) * 0.18;
      break;
    case 'attack':
    case 'skill1':
    case 'skill2': {
      const hit = Math.sin(prog * Math.PI);
      torso.rotation.x = 0.35 * hit;
      torso.rotation.y = Math.sin(prog * Math.PI * 2) * 0.35;
      head.rotation.x = 0.25 * hit;
      break;
    }
    case 'ult':
      torso.rotation.x = -0.25;
      head.rotation.y = Math.sin(t * 20) * 0.35;
      break;
    case 'hit': {
      const k = 1 - prog;
      torso.rotation.x = -0.35 * k;
      head.rotation.x = -0.4 * k;
      head.rotation.z = Math.sin(t * 40) * 0.28 * k;
      break;
    }
  }
}
