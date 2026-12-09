import * as THREE from 'three';
import { assets, setMaterialFlash, glowSprite } from './assets.js';
import type { ModelKey } from './assets.js';
import { computePose } from './anim.js';
import type { AnimInput } from './anim.js';
import { updateRigBones } from './rig.js';
import type { RigBones } from './rig.js';
import type { ActionKind, CharId } from '../shared/types.js';
import { getChar } from '../shared/characters.js';

const MODEL_OF: Record<CharId, ModelKey[]> = {
  duo: ['cat', 'dog'],
  office: ['office'],
  girl: ['girl'],
};

export interface ViewSnap {
  x: number;
  y: number;
  z: number;
  face: number;
  action: ActionKind;
  actT: number;
  actDur: number;
  lead: number;
  hitstun: number;
  alive: boolean;
  invuln: number;
}

export class FighterView {
  root = new THREE.Group();
  body = new THREE.Group();
  comboIndex = 1;
  readonly id: string;
  readonly charId: CharId;
  private models: { group: THREE.Group; mats: THREE.Material[]; rigs: RigBones[] }[] = [];
  private ring: THREE.Mesh;
  private aura: THREE.Sprite;
  private shield: THREE.Sprite;
  private blob: THREE.Sprite;
  private flash = 0;
  private swapPulse = 0;
  private lastLead = 0;
  private led = 0;
  private isLocal = false;
  private baseHeight: number;
  private tag: THREE.Sprite;

  constructor(id: string, charId: CharId, local: boolean) {
    this.id = id;
    this.charId = charId;
    this.isLocal = local;
    const ch = getChar(charId);
    this.baseHeight = ch.height;
    const scale = charId === 'duo' ? 1.38 : 1.18;
    this.root.scale.setScalar(scale);
    this.root.add(this.body);

    MODEL_OF[charId].forEach((key, i) => {
      const g = assets.instance(key, { color: ch.color, tint: local ? 0.12 : 0.06, outline: true });
      if (charId === 'duo') {
        g.position.set(i === 0 ? 0.22 : -0.58, 0, i === 0 ? 0.08 : -0.26);
      }
      this.body.add(g);
      this.models.push({
        group: g,
        mats: (g.userData.materials as THREE.Material[]) || [],
        rigs: (g.userData.rigs as RigBones[]) || [],
      });
    });

    const ringMat = new THREE.MeshBasicMaterial({
      color: local ? 0x6cf5ff : ch.color,
      transparent: true,
      opacity: local ? 0.85 : 0.4,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.68, 28), ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.03;
    this.root.add(this.ring);

    this.aura = glowSprite(new THREE.Color(ch.color2).getHex(), 2.4, 0);
    this.aura.position.y = 0.6;
    this.root.add(this.aura);

    this.blob = glowSprite(0x000000, 1.7, 0.0);
    this.blob.position.y = 0.035;
    this.blob.material.color.setHex(0x03040a);
    (this.blob.material as THREE.SpriteMaterial).blending = THREE.NormalBlending;
    this.blob.material.opacity = 0.42;
    this.blob.scale.set(1.5, 0.7, 1);
    this.root.add(this.blob);

    this.shield = glowSprite(0x8fe8ff, 2.8, 0);
    this.shield.position.y = 0.55;
    this.root.add(this.shield);

    this.tag = local ? makeNameSprite('你') : glowSprite(new THREE.Color(ch.color).getHex(), 0.001, 0);
    if (local) {
      this.tag.position.y = this.baseHeight + 0.3;
      this.tag.scale.set(0.5, 0.25, 1);
      this.root.add(this.tag);
    }
  }

  hitFlash(strength = 1) {
    this.flash = Math.max(this.flash, strength);
  }

  update(
    snap: ViewSnap,
    dt: number,
    now: number,
    override?: { action: ActionKind; actT: number; actDur: number; skill: string; comboIndex: number },
  ) {
    const act = override ?? snap;
    const anim: AnimInput = {
      action: act.action,
      actT: act.actT,
      actDur: act.actDur,
      time: now,
      moving: act.action === 'run' || act.action === 'dash',
      dashing: act.action === 'dash',
      airborne: snap.y > 0.05,
      charId: this.charId,
      lead: snap.lead,
      comboIndex: override ? override.comboIndex : snap.actT > 0 ? this.comboIndex : 1,
      skill: 'skill' in act ? ((act as { skill?: string }).skill ?? '') : '',
      alive: snap.alive,
      hitstun: snap.hitstun,
    };
    const pose = computePose(anim);

    this.body.position.set(pose.x, pose.y, pose.z);
    this.body.rotation.set(pose.rotX, pose.rotY, pose.rotZ);
    this.body.scale.set(pose.sx, pose.sy, pose.sz);

    const leadIdx = this.charId === 'duo' ? snap.lead : 0;
    if (this.charId === 'duo') {
      if (leadIdx !== this.lastLead) {
        this.swapPulse = 0.3;
        this.lastLead = leadIdx;
      }
      this.led = leadIdx;
      this.models.forEach((m, i) => {
        const isLead = i === leadIdx;
        m.group.position.set(isLead ? 0.22 : pose.subX, isLead ? 0 : pose.subY, isLead ? 0.08 : pose.subZ);
        m.group.rotation.set(0, isLead ? 0 : pose.subRotY, 0);
        m.group.scale.setScalar(isLead ? 1 : pose.subScale);
        m.group.visible = isLead || (pose.subVisible && snap.alive);
      });
    }

    // 驱动真实骨骼（手脚关节摆动、四足奔跑、摇尾巴、头部点头、转椅滚轮自转）
    this.models.forEach((m, i) => {
      const isSub = this.charId === 'duo' && i !== leadIdx;
      for (const rig of m.rigs) {
        updateRigBones(rig, {
          action: anim.action,
          actT: anim.actT,
          actDur: anim.actDur,
          time: now,
          charId: this.charId,
          comboIndex: anim.comboIndex,
          skill: anim.skill,
          alive: snap.alive,
          isSub,
        });
      }
    });

    this.swapPulse = Math.max(0, this.swapPulse - dt);
    if (this.swapPulse > 0) {
      const k = 1 + Math.sin((0.3 - this.swapPulse) * 22) * 0.07;
      this.body.scale.multiplyScalar(k);
    }

    this.flash = Math.max(0, this.flash - dt * 9);
    for (const m of this.models) setMaterialFlash(m.mats, this.flash);

    const ult = act.action === 'ult';
    const auraMat = this.aura.material as THREE.SpriteMaterial;
    auraMat.opacity = ult ? 0.5 + Math.sin(now * 20) * 0.18 : Math.max(0, auraMat.opacity - dt * 3);
    this.aura.scale.setScalar(ult ? 2.7 + Math.sin(now * 12) * 0.35 : 2.3);

    this.root.position.set(snap.x, snap.y, snap.z);
    this.root.rotation.y = snap.face;

    const visible = snap.alive || act.action === 'ko';
    this.root.visible = visible;
    // 格挡时亮起明显蓝盾光罩；无敌帧用柔和光晕提示
    const guarding = snap.alive && act.action === 'guard';
    const shieldOn = guarding || (snap.alive && snap.invuln > 0 && snap.action !== 'dodge');
    const shieldMat = this.shield.material as THREE.SpriteMaterial;
    shieldMat.opacity = guarding
      ? 0.55 + Math.sin(now * 14) * 0.1
      : shieldOn
        ? 0.1 + Math.sin(now * 10) * 0.04
        : Math.max(0, shieldMat.opacity - dt * 4);
    this.shield.scale.setScalar(guarding ? 3.05 : 2.8);
    this.shield.visible = shieldOn || shieldMat.opacity > 0.01;
    if (this.tag.visible) this.tag.position.y = this.baseHeight + 0.3;

    const ringMat = this.ring.material as THREE.MeshBasicMaterial;
    ringMat.opacity = snap.alive ? (this.isLocal ? 0.85 : 0.35) : 0;
    this.ring.scale.setScalar(snap.alive ? 1 : 0.01);
    this.blob.visible = snap.alive;
  }
}

function makeNameSprite(text: string): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = 'rgba(8,12,24,0.6)';
  ctx.beginPath();
  ctx.roundRect(6, 14, 116, 38, 18);
  ctx.fill();
  ctx.strokeStyle = 'rgba(108,245,255,0.9)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fillStyle = '#eaf7ff';
  ctx.font = 'bold 38px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 64, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  return s;
}
