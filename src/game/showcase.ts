import * as THREE from 'three';
import { assets, glowSprite, toonGradient } from './assets.js';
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
  private glow: THREE.Sprite;
  private particles: THREE.Points;
  private mode: 'lobby' | 'select' = 'lobby';
  private yaw = 0;
  private targetYaw = 0;
  private dragYaw = 0;
  private t = 0;
  private charId: CharId = 'duo';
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
    this.scene.add(this.ring);

    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(2.1, 48),
      new THREE.MeshBasicMaterial({ color: 0x0c1224, transparent: true, opacity: 0.9 }),
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0;
    this.scene.add(disc);

    this.glow = glowSprite(0xff4fa3, 5.2, 0.35);
    this.glow.position.set(0, 1.3, -1.6);
    this.scene.add(this.glow);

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

    this.buildTrio();
    this.buildSolo('duo');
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
    const base = assets.info(keys[0]);
    const effectiveTarget = charId === 'duo' ? target * 0.62 : target;
    const scale = base ? effectiveTarget / base.height : 1;
    keys.forEach((k, i) => {
      const m = assets.instance(k, { color: ch.color, tint: 0.12, outline });
      m.scale.setScalar(scale);
      if (charId === 'duo') {
        if (i === 0) {
          m.position.set(0.58, 0, 0.22);
          m.rotation.y = -0.16;
        } else {
          m.position.set(-0.62, 0, -0.18);
          m.rotation.y = 0.2;
        }
      }
      g.add(m);
    });
    g.userData.charId = charId;
    return g;
  }

  rebuild() {
    this.buildTrio();
    this.buildSolo(this.charId);
    this.setMode(this.mode);
  }

  private buildTrio() {
    this.trio.clear();
    const layout: { id: CharId; x: number; z: number; yaw: number }[] = [
      { id: 'duo', x: -0.9, z: -0.25, yaw: 0.3 },
      { id: 'office', x: 0.3, z: 0.15, yaw: 0 },
      { id: 'girl', x: 1.5, z: -0.12, yaw: -0.26 },
    ];
    for (const l of layout) {
      const g = this.makeChar(l.id, true, 1.72);
      g.position.set(l.x, 0, l.z);
      g.rotation.y = l.yaw;
      g.userData.phase = Math.random() * 6;
      this.trio.add(g);
      const sp = glowSprite(new THREE.Color(getChar(l.id).color).getHex(), 3, 0.2);
      sp.position.set(l.x, 0.12, l.z + 0.1);
      sp.scale.set(2.4, 1.2, 1);
      this.trio.add(sp);
    }
  }

  private buildSolo(charId: CharId) {
    this.charId = charId;
    this.solo.clear();
    const g = this.makeChar(charId, true, 2.05);
    const ch = getChar(charId);
    g.position.set(0.05, 0, 0);
    this.solo.add(g);
    this.solo.userData.model = g;
    this.glow.material.color.set(ch.color);
    this.glow.material.opacity = 0.32;
    this.light.color.set(ch.color);
  }

  setChar(charId: CharId) {
    if (charId === this.charId && this.mode === 'select') return;
    this.buildSolo(charId);
    this.dragYaw = 0;
    this.targetYaw = 0;
  }

  setMode(mode: 'lobby' | 'select') {
    this.mode = mode;
    if (mode === 'select') {
      this.trio.visible = false;
      this.solo.visible = true;
      this.root.position.x = 0;
      this.camera.position.set(-0.92, 1.8, 6.9);
      this.camera.lookAt(-0.78, 1.16, 0);
      this.ring.scale.setScalar(1.35);
    } else {
      this.trio.visible = true;
      this.solo.visible = false;
      this.root.position.x = 0.6;
      this.camera.position.set(0.35, 2.2, 7.6);
      this.camera.lookAt(-1.15, 1.0, 0);
      this.ring.scale.setScalar(1);
    }
  }

  rotate(dx: number) {
    this.dragYaw += dx * 0.012;
  }

  resize(w: number, h: number) {
    this.camera.aspect = w / h;
    this.camera.fov = 38;
    this.camera.updateProjectionMatrix();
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
      this.camera.position.y = 1.95 + Math.sin(this.t * 0.7) * 0.045;
      // 看向左侧偏一点：把三人组推到画面右半边（避开左侧按钮），同时别推到广角边缘被放大裁脚
      this.camera.lookAt(-1.15, 1.0, 0);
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
    this.ring.scale.setScalar((this.mode === 'select' ? 1.35 : 1) * (1 + Math.sin(this.t * 2) * 0.015));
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
