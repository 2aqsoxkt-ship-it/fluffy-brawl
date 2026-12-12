import * as THREE from 'three';
import { assets, disposeModelInstance, glowSprite, toonGradient } from './assets.js';
import type { ModelKey } from './assets.js';
import { updateRigBones } from './rig.js';
import type { RigBones } from './rig.js';
import type { CharId } from '../shared/types.js';
import { getChar } from '../shared/characters.js';

const KEYS: Record<CharId, ModelKey[]> = {
  duo: ['cat', 'dog'],
  office: ['office'],
  girl: ['girl'],
};

export class Showcase {
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  private trio = new THREE.Group();
  private solo = new THREE.Group();
  private root = new THREE.Group();
  private ring: THREE.Mesh;
  private disc: THREE.Mesh;
  private glow: THREE.Sprite;
  private particles: THREE.Points;
  private mode: 'lobby' | 'select' = 'lobby';
  private yaw = 0;
  private targetYaw = 0;
  private dragYaw = 0;
  private t = 0;
  private charId: CharId = 'duo';
  private modelCount = assets.models.size;
  private readonly castOnStage = new Set<CharId>();
  private soloAsset: { charId: CharId; ready: boolean } | null = null;
  private light: THREE.PointLight;

  constructor() {
    this.camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.1, 100);
    this.camera.position.set(-2.1, 1.95, 7.0);
    this.camera.lookAt(-2.0, 0.98, 0);
    this.scene.fog = new THREE.FogExp2(0x070b18, 0.045);

    const hemi = new THREE.HemisphereLight(0xbfe6ff, 0x2a1738, 1.4);
    const key = new THREE.DirectionalLight(0xfff1e0, 2.4);
    key.position.set(3, 5, 6);
    const rim = new THREE.DirectionalLight(0xff4fa3, 1.4);
    rim.position.set(-5, 3, -4);
    const rim2 = new THREE.DirectionalLight(0x4fe8ff, 1.1);
    rim2.position.set(5, 2, -3);
    this.light = new THREE.PointLight(0xff2e97, 16, 16, 2);
    this.light.position.set(-2.4, 1.4, 1.6);
    this.scene.add(hemi, key, rim, rim2, this.light);

    this.root.position.x = 0;
    this.scene.add(this.root);
    this.root.add(this.trio, this.solo);

    const ringGeo = new THREE.RingGeometry(1.55, 1.95, 64);
    this.ring = new THREE.Mesh(
      ringGeo,
      new THREE.MeshBasicMaterial({ color: 0x6cf5ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.01;
    this.root.add(this.ring);

    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(2.1, 48),
      new THREE.MeshBasicMaterial({ color: 0x0c1224, transparent: true, opacity: 0.9 }),
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0;
    this.disc = disc;
    this.root.add(disc);

    this.glow = glowSprite(0xff4fa3, 5.2, 0.35);
    this.glow.position.set(0, 1.3, -1.6);
    this.root.add(this.glow);

    const count = 140;
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      pos[i * 3] = (Math.random() - 0.5) * 14;
      pos[i * 3 + 1] = Math.random() * 6 - 0.4;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 8 - 1;
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.particles = new THREE.Points(
      pg,
      new THREE.PointsMaterial({ size: 0.05, color: 0x9fe8ff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    this.scene.add(this.particles);

    this.setChar('duo');
    this.setMode('lobby');
  }

  private normalize(group: THREE.Group, target: number) {
    const box = new THREE.Box3().setFromObject(group);
    const h = Math.max(0.3, box.max.y - box.min.y);
    const s = target / h;
    group.scale.setScalar(s);
    return s;
  }

  private makeChar(charId: CharId, outline: boolean, target = 2.15): THREE.Group {
    const ch = getChar(charId);
    const g = new THREE.Group();
    const keys = KEYS[charId];
    // The stage starts empty. Never expose a replacement mesh while the real cast loads.
    g.userData.charId = charId;
    if (!keys.every(key => assets.info(key))) return g;
    const base = assets.info(keys[0]);
    const effectiveTarget = charId === 'duo' ? target * 0.62 : target;
    const scale = base ? effectiveTarget / base.height : 1;
    keys.forEach((k) => {
      const m = assets.instance(k, { color: ch.color, tint: 0.12, outline });
      m.scale.setScalar(scale);
      g.add(m);
    });
    g.userData.charId = charId;
    return g;
  }

  /**
   * 猫狗并排：按缩放后的真实包围盒计算间距，而不是写死偏移。
   * 必须在 group 进入场景之后再排布 —— 构造期节点的世界矩阵还是旧的，
   * 量到的宽度只有实际的 1/3（未应用缩放），按那个值排会继续穿插。
   */
  private layoutDuo(g: THREE.Group) {
    if (g.userData.charId !== 'duo') return;
    const [cat, dog] = g.children as THREE.Object3D[];
    if (!cat || !dog) return;
    // 先归位（x=0），只保留前后错落，便于拿到纯粹的横向宽度
    cat.position.set(0, 0, 0.07);
    dog.position.set(0, 0, -0.07);
    cat.rotation.set(0, -0.04, 0);
    dog.rotation.set(0, 0.05, 0);
    cat.updateMatrix();
    dog.updateMatrix();
    g.updateMatrixWorld(true);
    cat.updateMatrixWorld(true);
    dog.updateMatrixWorld(true);
    const width = (m: THREE.Object3D) => {
      const bb = new THREE.Box3().setFromObject(m);
      return Math.max(0.2, bb.max.x - bb.min.x);
    };
    // 两中心距 = 半宽之和 + 固定缝隙；各自再除以 2 得到相对原点的偏移
    const apart = (width(cat) + width(dog)) / 2 + 0.22;
    cat.position.x = apart / 2;
    dog.position.x = -apart / 2;
  }

  refreshAssets() {
    if (this.modelCount === assets.models.size) return;
    this.modelCount = assets.models.size;
    this.setMode(this.mode);
  }

  private buildTrio() {

    const layout: { id: CharId; x: number; z: number; yaw: number }[] = [
      // 三人站成一列"合照"：视觉间距大致相等（duo 是宽组合，所以中心更靠外），
      // 中间略靠前形成轻微弧线，两侧微微内收朝向镜头
      { id: 'duo', x: -1.38, z: -0.16, yaw: 0.26 },
      { id: 'office', x: 0.6, z: 0.16, yaw: 0.03 },
      { id: 'girl', x: 2.02, z: -0.1, yaw: -0.18 },
    ];
    for (const l of layout) {
      if (this.castOnStage.has(l.id) || !KEYS[l.id].every(key => assets.info(key))) continue;
      const g = this.makeChar(l.id, true, 1.66);
      this.castOnStage.add(l.id);
      g.position.set(l.x, 0, l.z);
      g.rotation.y = l.yaw;
      g.userData.phase = Math.random() * 6;
      this.trio.add(g);
      this.layoutDuo(g);
      const sp = glowSprite(new THREE.Color(getChar(l.id).color).getHex(), 3, 0.2);
      sp.position.set(l.x, 0.12, l.z + 0.1);
      sp.scale.set(2.4, 1.2, 1);
      this.trio.add(sp);
    }
  }

  private buildSolo(charId: CharId) {
    this.charId = charId;
    const ready = KEYS[charId].every(key => assets.info(key));
    if (this.soloAsset?.charId === charId && this.soloAsset.ready === ready) return;
    this.soloAsset = { charId, ready };
    for (const character of this.solo.children) {
      for (const model of [...character.children]) disposeModelInstance(model as THREE.Group);
    }
    this.solo.clear();
    const g = this.makeChar(charId, true, 2.05);
    g.position.set(0.05, 0, 0);
    this.solo.add(g);
    this.layoutDuo(g);
    this.solo.userData.model = g;
  }

  setChar(charId: CharId) {
    const ch = getChar(charId);
    this.glow.material.color.set(ch.color);
    this.glow.material.opacity = 0.32;
    this.light.color.set(ch.color);
    if (charId === this.charId) return;
    this.charId = charId;
    if (this.mode === 'select') this.buildSolo(charId);
    this.dragYaw = 0;
    this.targetYaw = 0;
  }

  setMode(mode: 'lobby' | 'select') {
    this.mode = mode;
    if (mode === 'select') {
      this.buildSolo(this.charId);
      this.trio.visible = false;
      this.solo.visible = true;
      this.root.position.x = 0;
      this.camera.position.set(-0.92, 1.8, 6.9);
      this.camera.lookAt(-0.78, 1.16, 0);
      this.ring.scale.setScalar(1.35);
      this.disc.scale.set(1, 1, 1);
    } else {
      this.buildTrio();
      this.trio.visible = true;
      this.solo.visible = false;
      this.camera.position.set(0.2, 2.15, 7.4);
      this.camera.lookAt(0.2, 0.95, 0);
      this.ring.scale.setScalar(1.25);
      // 三人横向铺开，地面底座同步拉成椭圆，避免只罩住半边
      this.disc.scale.set(1.45, 0.96, 1);
    }
    this.layoutStage();
  }

  private layoutStage() {
    // The menu occupies the left half. Match the horizontal FOV floor in resize().
    const aspect = Math.max(16 / 9, this.camera.aspect);
    const lobby = this.mode === 'lobby';
    this.root.position.x = lobby ? 0.2 + 1.25 * aspect : 0;
    this.root.scale.setScalar(lobby ? Math.min(1, 0.45 * aspect) : 1);
  }

  rotate(dx: number) {
    this.dragYaw += dx * 0.012;
  }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    // 按 16:9 设计机位：更窄的横屏（4:3 平板 / 分屏）下扩大垂直 FOV，
    // 保证水平视野不被压缩，否则右侧的青岚会被切掉
    const baseFov = 38;
    const baseAspect = 16 / 9;
    if (this.camera.aspect < baseAspect) {
      const vHalf = (Math.tan((baseFov * Math.PI) / 360) * baseAspect) / this.camera.aspect;
      this.camera.fov = (Math.atan(vHalf) * 360) / Math.PI;
    } else {
      this.camera.fov = baseFov;
    }
    this.camera.updateProjectionMatrix();
    this.layoutStage();
  }

  update(dt: number, now: number) {
    this.t += dt;
    this.targetYaw += (this.dragYaw - this.targetYaw) * Math.min(1, dt * 8);

    if (this.mode === 'lobby') {
      this.trio.rotation.y = Math.sin(this.t * 0.34) * 0.16;
      this.trio.position.y = 0;
      for (const c of this.trio.children) {
        if (!(c as THREE.Group).userData.phase) continue;
        const g = c as THREE.Group;
        const ph = (g.userData.phase as number) || 0;
        g.position.y = Math.abs(Math.sin(this.t * 2 + ph)) * 0.045;
        g.rotation.z = Math.sin(this.t * 1.6 + ph) * 0.015;
        this.animateGroupRigs(g, this.t + ph);
      }
      this.camera.position.y = 2.15 + Math.sin(this.t * 0.7) * 0.045;
      // 舞台已整体右移，镜头保持近乎正视，避免大角度侧视把角色拉斜
      this.camera.lookAt(0.2, 0.95, 0);
    } else {
      const model = this.solo.userData.model as THREE.Group | undefined;
      if (model) {
        model.rotation.y = this.targetYaw + Math.sin(this.t * 0.5) * 0.12;
        model.position.y = Math.abs(Math.sin(this.t * 1.9)) * 0.04;
        this.animateGroupRigs(model, this.t);
      }
      this.camera.position.x = -0.92 + Math.sin(this.t * 0.5) * 0.08;
      this.camera.lookAt(-0.78, 1.16, 0);
    }

    this.ring.rotation.z += dt * 0.18;
    const pulse = 0.4 + Math.sin(this.t * 2) * 0.12;
    (this.ring.material as THREE.MeshBasicMaterial).opacity = pulse;
    const rk = 1 + Math.sin(this.t * 2) * 0.015;
    this.ring.scale.setScalar((this.mode === 'select' ? 1.35 : 1.25) * rk);
    this.light.intensity = 14 + Math.sin(this.t * 3.1) * 4;
    this.particles.rotation.y += dt * 0.03;
    void toonGradient;
  }

  private animateGroupRigs(group: THREE.Group, time: number) {
    const cid = (group.userData.charId as CharId) || 'duo';
    group.children.forEach((child, idx) => {
      const rigs = (child.userData.rigs as RigBones[] | undefined) || [];
      for (const r of rigs) {
        updateRigBones(r, {
          action: 'idle',
          actT: 0,
          actDur: 0,
          time,
          charId: cid,
          comboIndex: 1,
          skill: '',
          alive: true,
          isSub: idx > 0,
        });
      }
    });
  }
}
