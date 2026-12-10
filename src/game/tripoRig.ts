import * as THREE from 'three';
import type { LimbAnimInput } from './rig.js';
import { combatBiped, combatQuad, sampleCombatMotion, sampleMotionLayers } from './choreography.js';
import { travelStride } from './motion.js';
import type { MotionLayer } from './choreography.js';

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
  support?: readonly [FootSupport, FootSupport];
}

interface FootSupport {
  thigh: THREE.Object3D;
  calf: THREE.Object3D;
  foot: THREE.Object3D;
  points: THREE.Vector3[];
  chain?: readonly THREE.Object3D[];
  calfIndex?: number;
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
  tail?: THREE.Bone;
}

export type TripoRig = TripoBipedBones | TripoQuadBones;

const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _e = new THREE.Euler();
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ramp = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const LEFT_CALF = 'tripoRearLeftCalf';
const LEFT_THIGH = 'tripoRearLeftThigh';
const RIGHT_THIGH = 'tripoRearRightThigh';

function actualWhiteCatRear(bones: readonly THREE.Bone[]) {
  const left = bones.find(b => b.name === 'bone_15');
  const right = bones.find(b => b.name === 'bone_16');
  const tail = bones.find(b => /^tripo(?:::)?1_Left_Limb_0$/.test(b.name));
  const rightCalf = bones.find(b => /^tripo(?:::)?1_Right_Limb_0$/.test(b.name));
  const drivenRight = bones.find(b => b.name === RIGHT_THIGH);
  const drivenLeft = bones.find(b => b.name === LEFT_THIGH);
  return left && right && tail && rightCalf && (rightCalf.parent === right || rightCalf.parent === drivenRight)
    ? { left, right, tail, rightCalf, drivenLeft, drivenRight } : null;
}

/**
 * The selected white-cat GLB labels the tail "left leg" and names the rear
 * thighs bone_15 / bone_16. The latter has a calf, the former doesn't. Add
 * the missing calf and independent thigh drivers: the broad vendor thigh
 * weights on upper fur remain unchanged and don't pull with a paw step.
 */
export function completeWhiteCatHindRig(wrapper: THREE.Object3D, height: number) {
  let changed = false;
  wrapper.updateMatrixWorld(true);
  const worldToModel = wrapper.matrixWorld.clone().invert();
  wrapper.traverse(node => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || !mesh.skeleton) return;
    const { bones, boneInverses } = mesh.skeleton;
    const rear = actualWhiteCatRear(bones);
    const geometry = mesh.geometry;
    if (!rear || bones.some(b => b.name === LEFT_CALF) || !geometry.hasAttribute('skinIndex') ||
        !geometry.hasAttribute('skinWeight') || !geometry.hasAttribute('position')) return;
    const left = bones.indexOf(rear.left);
    const right = bones.indexOf(rear.right);
    const calfIndex = bones.length;
    const leftDriver = calfIndex + 1, rightDriver = calfIndex + 2;
    const origJoint = geometry.getAttribute('skinIndex');
    const origWeight = geometry.getAttribute('skinWeight');
    const pos = geometry.getAttribute('position');
    const joint = new Uint16Array(pos.count * 4);
    const weight = new Float32Array(pos.count * 4);
    const point = new THREE.Vector3();
    const meshToModel = worldToModel.clone().multiply(mesh.matrixWorld);
    const knee = rear.rightCalf.getWorldPosition(new THREE.Vector3()).applyMatrix4(worldToModel);
    knee.x = Math.abs(knee.x);
    let edits = 0;
    for (let i = 0; i < pos.count; i += 1) {
      const offset = i * 4;
      let leftWeight = 0;
      let rightWeight = 0;
      for (let k = 0; k < 4; k += 1) {
        joint[offset + k] = origJoint.getComponent(i, k);
        weight[offset + k] = origWeight.getComponent(i, k);
        if (joint[offset + k] === left) leftWeight += weight[offset + k];
        if (joint[offset + k] === right) rightWeight += weight[offset + k];
      }
      if (leftWeight < .005 && rightWeight < .005) continue;
      point.fromBufferAttribute(pos, i).applyMatrix4(meshToModel);
      const hind = (1 - ramp(height * .43, height * .55, point.y))
        * (1 - ramp(knee.z + height * .128, knee.z + height * .37, point.z));
      const l = hind * ramp(knee.x * .22, knee.x * .52, point.x);
      const r = hind * ramp(knee.x * .22, knee.x * .52, -point.x);
      const calfShare = (1 - ramp(knee.y - height * .063, knee.y + height * .075, point.y))
        * (1 - ramp(knee.z + height * .085, knee.z + height * .22, point.z));
      const movingLeft = l * leftWeight, movingRight = r * rightWeight;
      if (movingLeft + movingRight < .005) continue;
      const already: [number, number][] = [
        [calfIndex, movingLeft * calfShare], [leftDriver, movingLeft * (1 - calfShare)], [rightDriver, movingRight],
      ].filter((pair): pair is [number, number] => pair[1] > 1e-6);
      for (let k = 0; k < 4; k += 1) {
        const id = joint[offset + k], w = weight[offset + k] * (id === left ? 1 - l : id === right ? 1 - r : 1);
        if (w > 1e-6) already.push([id, w]);
      }
      // Four GPU influences: keep the largest and renormalize, only in this
      // lower leg. The added joint has the exact thigh transform at rest.
      already.sort((a, b) => b[1] - a[1]);
      const kept = already.slice(0, 4);
      const total = kept.reduce((n, pair) => n + pair[1], 0);
      if (total <= 0 || !kept.some(pair => pair[0] >= calfIndex)) continue;
      for (let k = 0; k < 4; k += 1) {
        joint[offset + k] = kept[k]?.[0] ?? 0;
        weight[offset + k] = kept[k] ? kept[k][1] / total : 0;
      }
      edits++;
    }
    if (!edits) return;
    const sameRestBone = (source: THREE.Bone, name: string) => {
      const driver = new THREE.Bone();
      driver.name = name;
      driver.position.copy(source.position);
      driver.quaternion.copy(source.quaternion);
      driver.scale.copy(source.scale);
      source.parent!.add(driver);
      return driver;
    };
    const leftThigh = sameRestBone(rear.left, LEFT_THIGH);
    const rightThigh = sameRestBone(rear.right, RIGHT_THIGH);
    const calf = new THREE.Bone();
    calf.name = LEFT_CALF;
    calf.position.copy(rear.left.worldToLocal(wrapper.localToWorld(knee.clone())));
    calf.updateMatrix();
    leftThigh.add(calf);
    // Identical parent rest matrix; the vendor's right calf keeps its local
    // position and its original skin inverse, only inheriting the new thigh.
    rightThigh.add(rear.rightCalf);
    // childWorld * childInverse == thighWorld * thighInverse in bind
    // pose, independent of normalization or where this fighter is cloned.
    const inv = calf.matrix.clone().invert().multiply(boneInverses[left]);
    const skinned = geometry.clone();
    skinned.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joint, 4));
    skinned.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
    mesh.geometry = skinned;
    mesh.bind(new THREE.Skeleton([...bones, calf, leftThigh, rightThigh],
      [...boneInverses, inv, boneInverses[left], boneInverses[right]]), mesh.bindMatrix);
    changed = true;
  });
  if (changed) wrapper.updateMatrixWorld(true);
  return changed;
}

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
    if (rq && !b.quaternion.equals(rq)) b.quaternion.copy(rq);
  }
}

function collectFootSupport(
  wrapper: THREE.Object3D, skeleton: THREE.Skeleton, thigh?: THREE.Object3D, calf?: THREE.Object3D,
  foot?: THREE.Object3D, toe?: THREE.Object3D,
): FootSupport | undefined {
  if (!thigh || !calf || !foot || !toe) return;
  const footIndex = skeleton.bones.indexOf(foot as THREE.Bone);
  const toeIndex = skeleton.bones.indexOf(toe as THREE.Bone);
  if (footIndex < 0 || toeIndex < 0) return;
  // Measured support vertices from the selected boot. Cache a small support
  // hull per shoe so the realtime solver never scans the full skinned mesh.
  const basis: THREE.Vector3[] = [];
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
    if (x || y || z) basis.push(new THREE.Vector3(x, y, z));
  }
  const scores = basis.map(() => -Infinity);
  const samples: THREE.Vector3[] = [];
  const invFoot = foot.matrixWorld.clone().invert();
  const vertex = new THREE.Vector3();
  wrapper.traverse(node => {
    const mesh = node as THREE.SkinnedMesh;
    if (!mesh.isSkinnedMesh || mesh.skeleton !== skeleton) return;
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    if (!joints || !weights) return;
    const m = invFoot.clone().multiply(mesh.matrixWorld);
    for (let i = 0; i < joints.count; i++) {
      let boot = 0;
      for (let k = 0; k < 4; k++) {
        const index = joints.getComponent(i, k);
        if (index === footIndex || index === toeIndex) boot += weights.getComponent(i, k);
      }
      if (boot < .86) continue;
      mesh.getVertexPosition(i, vertex).applyMatrix4(m);
      for (let f = 0; f < basis.length; f++) {
        const dot = basis[f].dot(vertex);
        if (dot <= scores[f]) continue;
        scores[f] = dot;
        (samples[f] ??= new THREE.Vector3()).copy(vertex);
      }
    }
  });
  const points = samples.filter((p, i) => p && samples.findIndex(q => q?.equals(p)) === i);
  if (!points.length) return;
  // Cache the actual ordered joint chain (including any imported twist nodes).
  const path = [foot];
  while (path[path.length - 1] !== thigh && path[path.length - 1].parent) path.push(path[path.length - 1].parent!);
  path.reverse();
  const calfIndex = path.indexOf(calf);
  const chain = path[0] === thigh && calfIndex > 0 && calfIndex < path.length - 1 ? path : undefined;
  return { thigh, calf, foot, points, chain, calfIndex: chain ? calfIndex : undefined };
}

const solveHip = new THREE.Vector3(), solveKnee = new THREE.Vector3(), solveAnkle = new THREE.Vector3();
const solveTarget = new THREE.Vector3(), reach = new THREE.Vector3(), pole = new THREE.Vector3();
const wantedKnee = new THREE.Vector3(), axisA = new THREE.Vector3(), axisB = new THREE.Vector3();
const savedFoot = new THREE.Quaternion(), worldAim = new THREE.Quaternion(), parentQ = new THREE.Quaternion();
const parentInv = new THREE.Quaternion();
const groundUp = new THREE.Vector3(0, 1, 0);
const scratchPosition = new THREE.Vector3(), scratchScale = new THREE.Vector3();

function footHeight(foot: FootSupport) {
  const m = foot.foot.matrixWorld.elements;
  let y = Infinity;
  for (const p of foot.points) y = Math.min(y, m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13]);
  return y;
}

function knownWorldRotation(node: THREE.Object3D, result: THREE.Quaternion) {
  node.matrixWorld.decompose(scratchPosition, result, scratchScale);
}

function updateChain(chain: readonly THREE.Object3D[], begin: number) {
  for (let i = begin; i < chain.length; i++) chain[i].updateWorldMatrix(false, false);
}

function aimBone(bone: THREE.Object3D, current: THREE.Vector3, target: THREE.Vector3, origin: THREE.Vector3, usingChain: boolean) {
  axisA.subVectors(current, origin).normalize();
  axisB.subVectors(target, origin).normalize();
  if (axisA.dot(axisB) > .9999995) return false;
  worldAim.setFromUnitVectors(axisA, axisB);
  if (!bone.parent) parentQ.identity();
  else if (usingChain) knownWorldRotation(bone.parent, parentQ);
  else bone.parent.getWorldQuaternion(parentQ);
  worldAim.premultiply(parentInv.copy(parentQ).invert()).multiply(parentQ);
  bone.quaternion.premultiply(worldAim);
  if (!usingChain) bone.updateWorldMatrix(false, true);
  return true;
}

function raiseBoot(leg: FootSupport, delta: number) {
  const usingChain = !!leg.chain;
  solveHip.setFromMatrixPosition(leg.thigh.matrixWorld);
  solveKnee.setFromMatrixPosition(leg.calf.matrixWorld);
  solveAnkle.setFromMatrixPosition(leg.foot.matrixWorld);
  const upper = solveHip.distanceTo(solveKnee), lower = solveKnee.distanceTo(solveAnkle);
  if (upper < .005 || lower < .005) return;
  if (usingChain) knownWorldRotation(leg.foot, savedFoot);
  else leg.foot.getWorldQuaternion(savedFoot);
  solveTarget.copy(solveAnkle).addScaledVector(groundUp, delta);
  reach.subVectors(solveTarget, solveHip);
  const dist = Math.max(Math.abs(upper - lower) + .0001, Math.min(upper + lower - .0001, reach.length()));
  reach.normalize();
  solveTarget.copy(solveHip).addScaledVector(reach, dist);
  pole.subVectors(solveKnee, solveHip).addScaledVector(reach, -pole.dot(reach));
  if (pole.lengthSq() < .000001) {
    // At full extension the bend plane is numerically undefined; use the
    // authored boot's forward direction instead of snapping across the body.
    pole.set(0, 0, 1).applyQuaternion(savedFoot).addScaledVector(reach, -pole.dot(reach));
  }
  pole.normalize();
  const along = (upper * upper - lower * lower + dist * dist) / (2 * dist);
  wantedKnee.copy(solveHip).addScaledVector(reach, along)
    .addScaledVector(pole, Math.sqrt(Math.max(0, upper * upper - along * along)));
  if (aimBone(leg.thigh, solveKnee, wantedKnee, solveHip, usingChain) && leg.chain) updateChain(leg.chain, 0);
  solveKnee.setFromMatrixPosition(leg.calf.matrixWorld);
  solveAnkle.setFromMatrixPosition(leg.foot.matrixWorld);
  if (aimBone(leg.calf, solveAnkle, solveTarget, solveKnee, usingChain) && leg.chain) updateChain(leg.chain, leg.calfIndex!);
  if (!leg.foot.parent) parentQ.identity();
  else if (usingChain) knownWorldRotation(leg.foot.parent, parentQ);
  else leg.foot.parent.getWorldQuaternion(parentQ);
  leg.foot.quaternion.copy(parentQ.invert()).multiply(savedFoot);
  leg.foot.updateWorldMatrix(false, !usingChain);
}

/** Returns any residual visual lift after solving the two individual legs. No simulation state changes. */
export function plantTripoFeet(rig: TripoRig, floorY: number) {
  if (rig.kind !== 'biped' || !rig.support) return 0;
  // Only the ancestry of an ankle is read by the current solve. Three will
  // normally update the rest of the rig, including the toes, before rendering.
  // Retain the full-tree path for unfamiliar asset hierarchies.
  if (!rig.support[0].chain || !rig.support[1].chain) rig.root.updateWorldMatrix(true, true);
  let remainder = 0;
  for (const shoe of rig.support) {
    if (shoe.chain) shoe.foot.updateWorldMatrix(true, false);
    const delta = floorY + .004 - footHeight(shoe);
    if (delta < .0005) continue;
    raiseBoot(shoe, Math.min(delta, .38));
    remainder = Math.max(remainder, floorY + .004 - footHeight(shoe));
  }
  return Math.max(0, Math.min(.10, remainder));
}

/** 按模型空间欧拉角（+Z 前、+Y 上、+X 左）驱动任意 rest 朝向的骨骼 */
function applyModelRot(b: THREE.Object3D | undefined, rx: number, ry: number, rz: number) {
  if (!b) return;
  const P = b.userData.restWorldQ as THREE.Quaternion | undefined;
  const PP = b.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  if (!P || !PP) return;
  _q.setFromEuler(_e.set(rx, ry, rz, 'XYZ'));
  // Three synchronizes the bone's Euler on every quaternion change. Compose
  // the same rotation in scratch space, then publish the final value once.
  _q2.copy(PP).invert().multiply(_q).multiply(P);
  if (!b.quaternion.equals(_q2)) b.quaternion.copy(_q2);
}

function addModelRotation(bone: THREE.Object3D | undefined, x: number, y: number, z: number, weight: number) {
  if (!bone || weight === 0 || x === 0 && y === 0 && z === 0) return;
  const parent = bone.userData.parentRestWorldQ as THREE.Quaternion | undefined;
  if (!parent) return;
  _q.setFromEuler(_e.set(x * weight, y * weight, z * weight, 'XYZ'));
  _q2.copy(parent).invert().multiply(_q).multiply(parent);
  bone.quaternion.premultiply(_q2);
}

function layerRig(rig: TripoRig, layers: readonly MotionLayer[], sub: boolean) {
  for (const { key, weight: w } of layers) {
    if (rig.kind === 'quad') {
      const q = sub ? key.partner : key.quad;
      if (!q) continue;
      if (q.spine) addModelRotation(rig.spine0, ...q.spine, w);
      if (q.head) addModelRotation(rig.head0, ...q.head, w);
      if (q.tail) addModelRotation(rig.tail, ...q.tail, w);
      if (q.haunch) {
        addModelRotation(rig.bl0, ...q.haunch, w);
        addModelRotation(rig.br0, q.haunch[0], q.haunch[1], -q.haunch[2], w);
      }
      if (q.paws) {
        const [fl, fr, bl, br] = q.paws;
        addModelRotation(rig.fl0, fl, 0, 0, w);
        addModelRotation(rig.fr0, fr, 0, 0, w);
        addModelRotation(rig.bl0, bl, 0, 0, w);
        addModelRotation(rig.br0, br, 0, 0, w);
      }
    } else {
      const b = key.biped;
      if (!b) continue;
      if (b.hip) addModelRotation(rig.hip, ...b.hip, w);
      if (b.spine) addModelRotation(rig.spine1, ...b.spine, w);
      if (b.head) addModelRotation(rig.head, ...b.head, w);
      if (b.left) {
        addModelRotation(rig.armL, b.left[0], b.left[3] ?? 0, b.left[1], w);
        addModelRotation(rig.foreArmL, b.left[2], 0, 0, w);
      }
      if (b.right) {
        addModelRotation(rig.armR, b.right[0], -(b.right[3] ?? 0), -b.right[1], w);
        addModelRotation(rig.foreArmR, b.right[2], 0, 0, w);
      }
      if (b.handL) addModelRotation(rig.handL, ...b.handL, w);
      if (b.handR) addModelRotation(rig.handR, ...b.handR, w);
      if (b.legL) {
        addModelRotation(rig.thighL, b.legL[0], 0, b.legL[2] ?? 0, w);
        addModelRotation(rig.calfL, b.legL[1], 0, 0, w);
      }
      if (b.legR) {
        addModelRotation(rig.thighR, b.legR[0], 0, -(b.legR[2] ?? 0), w);
        addModelRotation(rig.calfR, b.legR[1], 0, 0, w);
      }
    }
  }
}

/** 从 Tripo 导出的骨架自动识别双足或四足骨骼并记录绑定姿态 */
export function buildTripoRig(skeleton: THREE.Skeleton, wrapper: THREE.Object3D, groundedHumanoid = false): TripoRig {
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
    const rear = actualWhiteCatRear(skeleton.bones);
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
      bl0: rear?.drivenLeft ?? rear?.left ?? pickBone('tripo1_Left_Limb_0', 'tripo::1_Left_Limb_0'),
      bl1: rear ? pickBone(LEFT_CALF) : pickBone('tripo1_Left_Limb_1', 'tripo::1_Left_Limb_1'),
      br0: rear?.drivenRight ?? rear?.right ?? pickBone('tripo1_Right_Limb_0', 'tripo::1_Right_Limb_0'),
      br1: rear?.rightCalf ?? pickBone('tripo1_Right_Limb_1', 'tripo::1_Right_Limb_1'),
      tail: rear?.tail,
    };
  }

  const result: TripoBipedBones = {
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
  if (groundedHumanoid) {
    const l = collectFootSupport(wrapper, skeleton, result.thighL, result.calfL, result.footL, pick('L_ToeBase'));
    const r = collectFootSupport(wrapper, skeleton, result.thighR, result.calfR, result.footR, pick('R_ToeBase'));
    if (l && r) result.support = [l, r];
  }
  return result;
}

/** 驱动 Tripo 真实骨架（双足角色 + 四足猫狗） */
export function poseTripoRig(rig: TripoRig, a: LimbAnimInput) {
  resetAll(rig.all);
  const layers = a.layers ?? sampleMotionLayers(a);
  const t = a.time + (a.isSub ? 1.4 : 0);
  const prog = a.actDur > 0 ? clamp01(a.actT / a.actDur) : 0;

  const motion = a.motion === undefined ? sampleCombatMotion(a) : a.motion;
  if (motion) {
    const gait = travelStride(a.stridePhase, a.travelAttack ? a.strideSpeed : 0, a.isSub);
    const carry = a.travelAttack ? motion.gaitCarry ?? 0 : 0;
    if (rig.kind === 'quad') {
      const cue = combatQuad(motion, !!a.isSub);
      applyModelRot(rig.spine0, ...cue.spine);
      applyModelRot(rig.spine1, cue.spine[0] * .38, cue.spine[1] * .6, cue.spine[2] * .38);
      applyModelRot(rig.head0, ...cue.head);
      // Counter-rotate the muzzle slightly so each animal keeps watching the
      // target while its chest and forepaws commit to a different direction.
      applyModelRot(rig.head1, -cue.head[0] * .24, -cue.head[1] * .31, -cue.head[2] * .28);
      const [frontL, frontR, backL, backR] = cue.paws;
      const fl = frontL + .43 * carry * gait.step, fr = frontR - .43 * carry * gait.step;
      const backStride = (.32 - .86 * carry) * gait.step;
      const bl = backL + backStride, br = backR - backStride;
      applyModelRot(rig.fl0, fl, 0, Math.max(0, -fl) * .12);
      applyModelRot(rig.fr0, fr, 0, -Math.max(0, -fr) * .12);
      applyModelRot(rig.fl1, Math.max(0, -fl) * .24, 0, 0);
      applyModelRot(rig.fr1, Math.max(0, -fr) * .24, 0, 0);
      const h = cue.haunch;
      applyModelRot(rig.bl0, bl + .24 * h[0], h[1], h[2]);
      applyModelRot(rig.br0, br + .24 * h[0], h[1], -h[2]);
      applyModelRot(rig.bl1, Math.max(0, bl) * .41, 0, 0);
      applyModelRot(rig.br1, Math.max(0, br) * .41, 0, 0);
      const tail = cue.tail;
      applyModelRot(rig.tail, tail[0], tail[1], tail[2]);
    } else {
      const cue = combatBiped(motion);
      const hip = cue.hip;
      if (a.charId === 'girl') applyModelRot(rig.hip, hip[0], hip[1], hip[2]);
      applyModelRot(rig.spine1, ...cue.spine);
      applyModelRot(rig.spine2, cue.spine[0] * .32, cue.spine[1] * .36, cue.spine[2] * .32);
      applyModelRot(rig.head, ...cue.head);
      applyModelRot(rig.armL, cue.left[0], cue.left[3], cue.left[1]);
      applyModelRot(rig.armR, cue.right[0], -cue.right[3], -cue.right[1]);
      applyModelRot(rig.foreArmL, cue.left[2], 0, 0);
      applyModelRot(rig.foreArmR, cue.right[2], 0, 0);
      applyModelRot(rig.handL, ...cue.handL);
      applyModelRot(rig.handR, ...cue.handR);
      if (a.charId === 'office') {
        poseSeat(rig, cue.legL, cue.legR);
      } else {
        const stride = (.31 + .24 * carry) * gait.step;
        const bend = .25 + .19 * carry;
        const l = cue.legL[0] + stride, r = cue.legR[0] - stride;
        const lift = gait.lift + (-gait.step - gait.lift) * carry;
        const lk = cue.legL[1] + bend * Math.max(0, lift), rk = cue.legR[1] + bend * Math.max(0, -lift);
        applyModelRot(rig.thighL, l, 0, cue.legL[2]);
        applyModelRot(rig.thighR, r, 0, -cue.legR[2]);
        applyModelRot(rig.calfL, lk, 0, 0);
        applyModelRot(rig.calfR, rk, 0, 0);
        applyModelRot(rig.footL, -.42 * l - .35 * lk, 0, 0);
        applyModelRot(rig.footR, -.42 * r - .35 * rk, 0, 0);
      }
    }
    layerRig(rig, layers, !!a.isSub);
    return;
  }

  if (rig.kind === 'quad') {
    const tailSpeed = a.action === 'run' || a.action === 'dash' ? 16 : 7.5;
    applyModelRot(rig.spine0, 0.08, Math.sin(t * tailSpeed) * 0.32, 0);
    applyModelRot(rig.spine1, 0.14, Math.sin(t * tailSpeed + 0.6) * 0.55, 0);
    applyModelRot(rig.tail, .12, Math.sin(t * tailSpeed + .33) * .33, 0);

    if (!a.alive) {
      applyModelRot(rig.head0, 0.35, 0, 0.2);
      layerRig(rig, layers, !!a.isSub);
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
    layerRig(rig, layers, !!a.isSub);
    return;
  }

  // 双足 Tripo 骨架（青岚少女 / 卡通橘猫）
  if (a.charId === 'office') poseSeat(rig);
  if (!a.alive) {
    applyModelRot(rig.spine1, 0.35, 0, 0);
    applyModelRot(rig.head, 0.3, 0.25, 0);
    applyModelRot(rig.armL, 0, 0, 0.5);
    applyModelRot(rig.armR, 0, 0, -0.5);
    layerRig(rig, layers, !!a.isSub);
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
      const survey = Math.sin(t * 1.85);
      applyModelRot(rig.hip, -.06 + s * .035, -.11 - .045 * survey, -.032 * survey);
      applyModelRot(rig.spine1, .08 + s * .037, .13 + .07 * survey, .025 * survey);
      applyModelRot(rig.spine2, .04 - .02 * s, .04 + .055 * survey, 0);
      applyModelRot(rig.head, -.06 + s * .04, -.087 + Math.sin(t * 1.6) * .14, -.036 * survey);
      // 模型默认已是自然 A-Pose，只需轻微收拢并屈肘做格斗架势，避免穿插躯干
      applyModelRot(rig.armL, -.42 + s * .05, .09, -.23);
      applyModelRot(rig.foreArmL, -.67 + survey * .04, .02 * survey, 0);
      applyModelRot(rig.handL, .095, .05, -.065 * survey);
      applyModelRot(rig.armR, -.27 - s * .06, -.07, .21);
      applyModelRot(rig.foreArmR, -.49 - survey * .05, -.025 * survey, 0);
      applyModelRot(rig.handR, .067, -.06, -.047 * survey);
      applyModelRot(rig.thighL, -.14, 0, .045);
      applyModelRot(rig.thighR, .12, 0, -.061);
      applyModelRot(rig.calfL, .17 + s * .022, 0, 0);
      applyModelRot(rig.calfR, .14 - s * .02, 0, 0);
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
      applyModelRot(rig.hip, .05 * traction, s * .12 * traction, .04 * s * traction);
      applyModelRot(rig.spine1, (a.action === 'dash' ? 0.22 : 0.12) * traction, -s * 0.14 * traction, 0);
      applyModelRot(rig.spine2, .065 * traction, -s * .105 * traction, -.028 * s * traction);
      applyModelRot(rig.head, -0.12, 0, 0);
      applyModelRot(rig.thighL, s * amp, 0, 0);
      applyModelRot(rig.calfL, Math.max(0, -s) * 0.68 * traction, 0, 0);
      applyModelRot(rig.thighR, -s * amp, 0, 0);
      applyModelRot(rig.calfR, Math.max(0, s) * 0.68 * traction, 0, 0);
      applyModelRot(rig.armL, -s * amp * 0.85, 0, -0.28);
      applyModelRot(rig.foreArmL, -.57 + .23 * s * traction, .056 * s * traction, 0);
      applyModelRot(rig.armR, s * amp * 0.85, 0, 0.28);
      applyModelRot(rig.foreArmR, -.57 - .23 * s * traction, .056 * s * traction, 0);
      break;
    }
    case 'air': {
      if (a.charId === 'office') break;
      const flex = .65 + .16 * Math.sin(t * 4);
      applyModelRot(rig.hip, -.07, -.12, .09);
      applyModelRot(rig.spine1, .16, .19, -.12);
      applyModelRot(rig.head, -.12, -.20, .08);
      applyModelRot(rig.thighL, -.53 * flex, -.12, .14);
      applyModelRot(rig.calfL, .78 * flex, 0, 0);
      applyModelRot(rig.thighR, .22 + .15 * flex, .06, -.055);
      applyModelRot(rig.calfR, .58 * flex, 0, 0);
      applyModelRot(rig.armL, -.73, .17, .07);
      applyModelRot(rig.foreArmL, -.61, 0, 0);
      applyModelRot(rig.armR, .18, -.11, -.07);
      applyModelRot(rig.foreArmR, -.81, 0, 0);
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
  layerRig(rig, layers, !!a.isSub);
}
