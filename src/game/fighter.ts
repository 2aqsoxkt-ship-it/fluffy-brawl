import * as THREE from 'three';
import { assets, disposeModelInstance, setMaterialFlash, glowSprite, ORIGINAL_MODELS } from './assets.js';
import type { ModelInfo } from './assets.js';
import { computePose } from './anim.js';
import { SkillTrail } from './skill-trail.js';
import type { AnimInput } from './anim.js';
import { updateRigBones } from './rig.js';
import type { RigBones } from './rig.js';
import type { ActionKind, CharId } from '../shared/types.js';
import { getChar } from '../shared/characters.js';
import type { EventAccentId } from './utility-moves.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import { advanceStride, sameAction, firstWindupBlendTime, transitionWeight, turnStep, visualCastLead, roleSwitchArc, visualStrideScale } from './motion.js';
import { moveSpeedFactor } from '../shared/sim.js';
import { sampleCombatMotion, sampleMotionLayers } from './choreography.js';
import type { CombatMotionInput, UtilityMotion } from './choreography.js';
import type { OfficeChair } from './model-standby.js';
import { keepChairCastersUpright, poseOfficeTablet, rollOfficeCasters } from './model-standby.js';
import { clearTripoFooting, plantTripoFeet } from './tripoRig.js';

export interface ViewSnap {
  x: number;
  y: number;
  groundY?: number;
  z: number;
  face: number;
  action: ActionKind;
  actT: number;
  actDur: number;
  actionSeq?: number;
  actionCastId?: number;
  actionTiming?: CombatMotionInput['actionTiming'];
  braced?: boolean;
  relayShield?: boolean;
  skill: string;
  loadout?: SkillLoadout;
  comboIndex: number;
  lead: number;
  hitstun: number;
  alive: boolean;
  invuln: number;
}

export class FighterView {
  root = new THREE.Group();
  body = new THREE.Group();
  private stride = { phase: 0, speed: 0 };
  private motionState = '';
  private motionAction: ViewSnap | null = null;
  private transitionTime = 0;
  private transitionDuration = 0;
  private tween: { node: THREE.Object3D; pos: THREE.Vector3; rot: THREE.Quaternion; scale: THREE.Vector3 }[] = [];
  readonly id: string;
  readonly charId: CharId;
  private models: { group: THREE.Group; mats: THREE.Material[]; rigs: RigBones[] }[] = [];
  private modelCount = -1;
  private modelSources: (ModelInfo | null)[] = [];
  private ring: THREE.Mesh;
  private aura: THREE.Sprite;
  readonly trail: SkillTrail;
  private supportTrail: { id: string; age: number } | null = null;
  private shield: THREE.Sprite;
  private blob: THREE.Sprite;
  private flash = 0;
  private paintedFlash = NaN;
  private lastLead = 0;
  private roleElapsed = Infinity;
  private readonly roleStart = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly duoAnchors = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly partnerTarget = new THREE.Vector3();
  private readonly leadLocal = new THREE.Vector3();
  private readonly partnerLocal = new THREE.Vector3();
  private readonly partnerRotation = new THREE.Quaternion();
  private readonly inverseBodyRotation = new THREE.Quaternion();
  private independentLead: THREE.Object3D | null = null;
  private independentPartner: THREE.Object3D | null = null;
  private formationReady = false;
  private utilityCue: { id: EventAccentId; elapsed: number } | null = null;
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
    this.trail = new SkillTrail(charId);
    this.root.add(this.trail.mesh);

    this.syncModels();
    const ringMat = new THREE.MeshBasicMaterial({
      color: local ? 0x6cf5ff : ch.color,
      transparent: true,
      opacity: local ? 0.85 : 0.4,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.68, 28), ringMat);
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.03;
    this.root.add(this.ring);

    this.aura = glowSprite(new THREE.Color(ch.color2).getHex(), 2.4, 0);
    this.aura.visible = false;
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

  prepareOriginalModels(): boolean {
    this.syncModels();
    return this.models.length === ORIGINAL_MODELS[this.charId].length;
  }

  private syncModels() {
    if (this.modelCount === assets.models.size) return;
    this.modelCount = assets.models.size;
    const keys = ORIGINAL_MODELS[this.charId];
    // Wait for the selected files (both pets for the duo). The HUD/ring already
    // identifies this fighter; never flash a different stand-in character.
    const ready = keys.map(key => assets.info(key));
    if (ready.some(model => !model)) return;
    let changed = false;
    keys.forEach((key, i) => {
      const model = ready[i];
      if (this.models[i] && this.modelSources[i] === model) return;
      if (this.models[i]) disposeModelInstance(this.models[i].group);
      const ch = getChar(this.charId);
      const g = assets.instance(key, { color: ch.color, tint: this.isLocal ? 0.12 : 0.06, outline: true });
      if (this.charId === 'duo') g.position.set(i === 0 ? .24 : -.61, 0, i === 0 ? .08 : -.16);
      this.body.add(g);
      this.modelSources[i] = model;
      this.models[i] = { group: g, mats: g.userData.materials ?? [], rigs: g.userData.rigs ?? [] };
      changed = true;
    });
    if (!changed) return;
    this.paintedFlash = NaN;
    const nodes = new Set<THREE.Object3D>([this.body]);
    for (const m of this.models) {
      nodes.add(m.group);
      for (const r of m.rigs) {
        for (const bone of r.hum?.all ?? r.tripo?.all ?? [r.torso, r.head]) nodes.add(bone);
      }
    }
    this.tween = [...nodes].map(node => ({ node, pos: node.position.clone(), rot: node.quaternion.clone(), scale: node.scale.clone() }));
    this.transitionDuration = 0;
    this.formationReady = false;
  }

  dispose() {
    this.root.removeFromParent();
    this.trail.dispose();
    for (const m of this.models) disposeModelInstance(m.group);
    this.ring.geometry.dispose();
    (this.ring.material as THREE.Material).dispose();
    for (const sprite of [this.aura, this.blob, this.shield, this.tag]) sprite.material.dispose();
    if (this.isLocal) this.tag.material.map?.dispose();
  }

  hitFlash(strength = 1) {
    this.flash = Math.max(this.flash, strength);
  }

  resetLifePose() {
    this.motionState = '';
    this.motionAction = null;
    this.stride = { phase: 0, speed: 0 };
    this.flash = 0;
    this.roleElapsed = Infinity;
    this.formationReady = false;
    this.utilityCue = null;
    this.supportTrail = null;
    this.trail.mesh.visible = false;
  }

  // Support effects can commit outside a normal cast, including an immediate cleanse.
  showSupport(id: string) {
    this.supportTrail = { id, age: 0 };
  }

  showMotionAccent(id: EventAccentId) {
    this.utilityCue = { id, elapsed: 0 };
  }

  private updateUtility(dt: number): UtilityMotion | undefined {
    const cue = this.utilityCue;
    if (!cue) return;
    cue.elapsed += dt;
    const duration = cue.id === 'blink' || cue.id === 'perch-return' ? .24 : cue.id === 'cleanse' || cue.id === 'pet-reverse' ? .31 : .34;
    if (cue.elapsed >= duration) {
      this.utilityCue = null;
      return;
    }
    return { id: cue.id, progress: cue.elapsed / duration };
  }

  private settleDuoFormation(lead: number, dt: number) {
    if (this.models.length !== 2) return;
    const body = this.body, main = this.models[lead].group, partner = this.models[1 - lead].group;
    const front = this.duoAnchors[lead], back = this.duoAnchors[1 - lead];
    // Aim the formations in the fighter's frame independently of the
    // curved body pose. The leader still pitches/spins, but around its
    // own anchor, not around the empty space between the two animals.
    this.followFormationPoint(front, this.partnerTarget.copy(main.position).add(body.position), dt, 10);
    this.followFormationPoint(back, this.partnerTarget.copy(partner.position).addScaledVector(body.position, .35), dt, 8.8);
    this.formationReady = true;
    this.leadLocal.copy(main.position);
    this.partnerLocal.copy(partner.position);
    this.partnerRotation.copy(partner.quaternion);
    const inverse = this.inverseBodyRotation.copy(body.quaternion).invert();
    main.position.copy(front).sub(body.position).applyQuaternion(inverse).divide(body.scale);
    this.independentLead = main;
    partner.position.copy(back).sub(body.position).applyQuaternion(inverse).divide(body.scale);
    partner.quaternion.copy(inverse).multiply(this.partnerRotation);
    this.independentPartner = partner;
  }

  private followFormationPoint(point: THREE.Vector3, desired: THREE.Vector3, dt: number, speed: number) {
    const gap = point.distanceTo(desired);
    const reach = Math.max(0, dt) * speed;
    if (!this.formationReady || gap <= reach) point.copy(desired);
    else if (gap > 0) point.lerp(desired, reach / gap);
  }

  update(snap: ViewSnap, dt: number, now: number, predicted = false) {
    this.syncModels();
    if (this.independentLead) {
      this.independentLead.position.copy(this.leadLocal);
      this.independentLead = null;
    }
    if (this.independentPartner) {
      // Keep the animation tween in authored coordinates, rather than
      // feeding last frame's parent compensation back into the next pose.
      this.independentPartner.position.copy(this.partnerLocal);
      this.independentPartner.quaternion.copy(this.partnerRotation);
      this.independentPartner = null;
    }
    const act = snap;
    const ground = snap.groundY ?? 0;
    const locomotion = act.alive && (act.action === 'run' || act.action === 'dash');
    const travelAttack = act.alive && !locomotion && act.action !== 'idle' && moveSpeedFactor(act.action, act.skill) > 0;
    const initialized = this.motionAction !== null;
    const leadIdx = this.charId === 'duo' ? visualCastLead(this.motionAction, this.lastLead, act, snap.lead) : 0;
    if (this.charId === 'duo' && leadIdx !== this.lastLead) {
      if (initialized && this.models.length === 2) {
        this.roleStart[0].copy(this.models[0].group.position);
        this.roleStart[1].copy(this.models[1].group.position);
        this.roleElapsed = 0;
      }
      this.lastLead = leadIdx;
    }
    const key = leadIdx + ':' + (act.action === 'guard' && !!act.braced);
    // The server adds a cast ID on acknowledgement; it is the same windup, not a new pose.
    if (!this.motionAction || !sameAction(this.motionAction, act) || this.motionState !== key) {
      for (const p of this.tween) { p.pos.copy(p.node.position); p.rot.copy(p.node.quaternion); p.scale.copy(p.node.scale); }
      const windup = act.action === 'attack' || act.action === 'skill1' || act.action === 'skill2' || act.action === 'skill3';
      this.transitionTime = initialized && windup ? firstWindupBlendTime(dt) : 0;
      this.transitionDuration = !initialized ? 0
        : locomotion || act.action === 'idle' ? .105
          : act.action === 'hit' ? .020
            : act.action === 'ko' ? .065
            : act.action === 'attack' ? .035 : .052;
      this.motionState = key;
    } else this.transitionTime += dt;
    this.motionAction = act;
    const distance = initialized ? Math.hypot(snap.x - this.root.position.x, snap.z - this.root.position.z) : 0;
    this.stride = advanceStride(this.stride, distance, dt, (locomotion || travelAttack) && snap.y - ground < .10, act.action === 'dash',
      visualStrideScale(this.charId, act.action === 'dash'));
    const anim: AnimInput = {
      action: act.action,
      actT: act.actT,
      actDur: act.actDur,
      time: now,
      moving: act.action === 'run' || act.action === 'dash',
      dashing: act.action === 'dash',
      airborne: snap.y - (snap.groundY ?? 0) > 0.05,
      charId: this.charId,
      lead: leadIdx,
      comboIndex: snap.comboIndex,
      skill: snap.skill,
      loadout: snap.loadout,
      braced: snap.braced,
      actionTiming: snap.actionTiming,
      stridePhase: this.stride.phase,
      strideSpeed: this.stride.speed,
      travelAttack: travelAttack && snap.y - ground < .10,
      utility: this.updateUtility(dt),
      alive: snap.alive,
      hitstun: snap.hitstun,
    };
    anim.motion = sampleCombatMotion(anim);
    anim.layers = sampleMotionLayers(anim);
    const pose = computePose(anim);

    this.body.position.set(pose.x, pose.y, pose.z);
    this.body.rotation.set(pose.rotX, pose.rotY, pose.rotZ);
    if (this.charId !== 'duo') this.body.scale.set(pose.sx, pose.sy, pose.sz);

    if (this.charId === 'duo') {
      this.models.forEach((m, i) => {
        const isLead = i === leadIdx;
        m.group.position.set(isLead ? .24 : pose.subX, isLead ? 0 : pose.subY, isLead ? .08 : pose.subZ);
        m.group.rotation.set(0, isLead ? 0 : pose.subRotY, 0);
        // The original normalized meshes keep their size; role changes only affect pose and position.
        m.group.visible = isLead || pose.subVisible;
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
          stridePhase: anim.stridePhase,
          strideSpeed: anim.strideSpeed,
          travelAttack: anim.travelAttack,
          layers: anim.layers,
          lead: anim.lead,
          braced: anim.braced,
          actionTiming: anim.actionTiming,
          loadout: anim.loadout,
          motion: anim.motion,
        });
      }
    });

    if (this.transitionTime < this.transitionDuration) {
      const weight = transitionWeight(this.transitionTime, this.transitionDuration);
      for (const p of this.tween) {
        p.node.position.lerp(p.pos, 1 - weight);
        p.node.quaternion.slerp(p.rot, 1 - weight);
        p.node.scale.lerp(p.scale, 1 - weight);
      }
    }

    if (this.charId === 'office') {
      const chair = this.models[0]?.group.userData.officeChair as OfficeChair | undefined;
      if (chair) {
        keepChairCastersUpright(chair, this.body, snap.alive);
        poseOfficeTablet(chair, act.action !== 'idle' && act.action !== 'respawn' && !locomotion, dt);
        if ((locomotion || travelAttack) && snap.y - ground < .10 && distance < dt * 13 + .30) {
          rollOfficeCasters(chair, distance / this.root.scale.x);
        }
      }
    }

    if (this.charId === 'duo' && this.roleElapsed < .18) {
      // Each partner takes a different side of the pass, rather than tweening
      // both bodies through the same point on the way to the new formation.
      this.roleElapsed += dt;
      const { progress, lane } = roleSwitchArc(this.roleElapsed, .18);
      this.models.forEach((m, i) => {
        const lead = i === leadIdx, start = this.roleStart[i];
        const x = lead ? .24 : pose.subX, y = lead ? 0 : pose.subY, z = lead ? .08 : pose.subZ;
        m.group.position.set(start.x + (x - start.x) * progress, start.y + (y - start.y) * progress,
          start.z + (z - start.z) * progress + (lead ? lane : -lane));
      });
    }

    if (this.charId === 'duo') this.settleDuoFormation(leadIdx, dt);

    this.flash = Math.max(0, this.flash - dt * 9);
    if (this.flash !== this.paintedFlash) {
      for (const m of this.models) setMaterialFlash(m.mats, this.flash);
      this.paintedFlash = this.flash;
    }

    const ult = act.action === 'ult';
    const slot = act.action === 'skill1' ? 0 : act.action === 'skill2' ? 1 : act.action === 'skill3' ? 2 : -1;
    const age = anim.motion?.releaseAge;
    const special = age !== undefined && (slot !== -1 || ult);
    if (!act.alive || (special && !predicted && age >= 0)) this.supportTrail = null;
    if (this.supportTrail) {
      this.trail.update(this.supportTrail.id, false, this.supportTrail.age, 0, this.root.scale.x);
      this.supportTrail.age += dt * 30;
      if (this.supportTrail.age >= 6) this.supportTrail = null;
    } else if (special && !predicted) {
      this.trail.update(act.skill, slot !== -1 && act.loadout?.[slot] === 'alt',
        age, anim.motion?.releaseIndex ?? 0, this.root.scale.x);
    } else this.trail.mesh.visible = false;
    const gather = special && age < 0 ? Math.max(0, 1 + age / 6) : 0;
    const auraMat = this.aura.material as THREE.SpriteMaterial;
    auraMat.opacity = ult ? .29 + Math.sin(now * 12) * .08 : gather > 0 ? .39 * gather : Math.max(0, auraMat.opacity - dt * 5);
    this.aura.visible = auraMat.opacity > 0;
    this.aura.scale.setScalar(ult ? 2.7 + Math.sin(now * 12) * 0.35 : 2.2 - gather);

    this.root.position.set(snap.x, snap.y, snap.z);
    this.root.rotation.y = initialized && snap.alive && dt > 0
      ? turnStep(this.root.rotation.y, snap.face, dt, locomotion ? 37 : act.action === 'idle' ? 28 : 36) : snap.face;
    if (this.charId === 'girl') {
      const rig = this.models[0]?.rigs[0]?.tripo;
      if (rig && snap.alive && snap.y - ground < .38) {
        const grip = snap.y - ground < .10 ? Math.min(1, this.stride.speed / 1.2) : 0;
        const support = grip * (locomotion ? 1 : (anim.travelAttack ? (anim.motion?.gaitCarry ?? 0) * .65 : 0));
        this.body.position.y += plantTripoFeet(rig, ground, this.stride.phase, support) / this.root.scale.y;
      } else if (rig) clearTripoFooting(rig);
    }
    const groundOffset = (snap.groundY ?? 0) - snap.y;
    this.ring.position.y = groundOffset + 0.04;
    this.blob.position.y = groundOffset + 0.045;

    const visible = snap.alive || act.action === 'ko';
    this.root.visible = visible;
    // 格挡时亮起明显蓝盾光罩；无敌帧用柔和光晕提示
    const guarding = snap.alive && act.action === 'guard';
    const skillShield = Boolean(snap.alive && snap.relayShield);
    const shieldOn = guarding || skillShield || (snap.alive && snap.invuln > 0 && snap.action !== 'dodge');
    const shieldMat = this.shield.material as THREE.SpriteMaterial;
    shieldMat.color.setHex(skillShield && !guarding ? 0xffd892 : 0x8fe8ff);
    shieldMat.opacity = guarding
      ? 0.55 + Math.sin(now * 14) * 0.1
      : skillShield ? .32 + Math.sin(now * 8) * .055
      : shieldOn ? .1 + Math.sin(now * 10) * .04
      : Math.max(0, shieldMat.opacity - dt * 4);
    this.shield.scale.setScalar(guarding ? 3.05 : 2.8);
    this.shield.visible = shieldOn || shieldMat.opacity > 0.01;
    if (this.tag.visible) this.tag.position.y = this.baseHeight + 0.3;

    const ringMat = this.ring.material as THREE.MeshBasicMaterial;
    ringMat.opacity = snap.alive ? (this.isLocal ? 0.85 : 0.35) : 0;
    this.ring.visible = snap.alive;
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
