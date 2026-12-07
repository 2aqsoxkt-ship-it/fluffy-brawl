import * as THREE from 'three';
import type { Snapshot } from '../shared/types.js';

export interface Focus {
  x: number;
  z: number;
  dist: number;
  height: number;
  look?: number;
}

/** 战斗相机：自动构图 + 震屏 + 大招特写 */
export class BattleCamera {
  private pos = new THREE.Vector3(0, 8, 14);
  private look = new THREE.Vector3(0, 1, 0);
  private smoothX = 0;
  private smoothZ = 0;
  private smoothDist = 12;
  private smoothHeight = 7;
  private cineT = 0;
  private cineId: string | null = null;
  private cineAngle = 0;
  private t = 0;

  constructor(public camera: THREE.PerspectiveCamera) {}

  cinematic(id: string, dur: number) {
    this.cineId = id;
    this.cineT = dur;
    this.cineAngle = Math.random() * 0.8 - 0.4;
  }

  update(dt: number, focus: Focus, shake: number, snap: Snapshot | null) {
    this.t += dt;
    this.cineT = Math.max(0, this.cineT - dt);

    const k = Math.min(1, dt * 4.5);
    this.smoothX += (focus.x - this.smoothX) * k;
    this.smoothZ += (focus.z - this.smoothZ) * k;
    this.smoothDist += (focus.dist - this.smoothDist) * Math.min(1, dt * 3);
    this.smoothHeight += (focus.height - this.smoothHeight) * Math.min(1, dt * 3);

    const targetPos = new THREE.Vector3(this.smoothX, this.smoothHeight, this.smoothZ + this.smoothDist);
    const targetLook = new THREE.Vector3(this.smoothX, focus.look ?? 0.95, this.smoothZ);

    // 缓慢的呼吸式左右摆动，避免画面死板（幅度要小，否则会把角色推离画面中心）
    targetPos.x += Math.sin(this.t * 0.35) * 0.24;
    targetPos.y += Math.sin(this.t * 0.8) * 0.12;

    if (this.cineT > 0 && snap) {
      const p = snap.players.find((x) => x.id === this.cineId);
      if (p) {
        const a = this.t * 1.1 + this.cineAngle;
        const cx = p.x + Math.sin(a) * 3.4;
        const cz = p.z + Math.cos(a) * 4.4;
        const cy = 2.1 + p.y;
        const blend = Math.min(1, this.cineT * 3);
        targetPos.lerp(new THREE.Vector3(cx, cy, cz), blend * 0.85);
        targetLook.lerp(new THREE.Vector3(p.x, p.y + 1.0, p.z), blend * 0.9);
      }
    }

    this.pos.lerp(targetPos, Math.min(1, dt * (this.cineT > 0 ? 8 : 5)));
    this.look.lerp(targetLook, Math.min(1, dt * 7));

    this.camera.position.copy(this.pos);
    if (shake > 0.001) {
      const s = shake * 0.42;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s * 0.7;
      this.camera.position.z += (Math.random() - 0.5) * s * 0.5;
    }
    this.camera.lookAt(this.look);
    if (shake > 0.001) {
      this.camera.rotation.z += (Math.random() - 0.5) * shake * 0.03;
    }
  }
}
