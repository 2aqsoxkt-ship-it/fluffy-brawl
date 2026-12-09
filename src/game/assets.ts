import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { buildAutoRig } from './rig.js';
import { humanBonesFromSkeleton } from './humanRig.js';
import { buildTripoRig } from './tripoRig.js';
import type { RigBones, RigKind } from './rig.js';

export type ModelKey = 'cat' | 'dog' | 'office' | 'girl';

const RIG_KIND: Record<ModelKey, RigKind> = {
  cat: 'quad',
  dog: 'quad',
  office: 'office',
  girl: 'girl',
};

const FILES: Record<ModelKey, string> = {
  cat: 'rigged_white_cat.glb',
  dog: 'rigged_yellow_dog.glb',
  office: 'rigged_office_cat.glb',
  girl: 'rigged_street_girl.glb',
};

/** 全部 4 个角色均已升级为带真实骨骼与权重的预绑 .glb 模型 */
const PRE_RIGGED: Record<ModelKey, boolean> = {
  cat: true,
  dog: true,
  office: true,
  girl: true,
};

/** 归一化目标视觉高度（米） */
const TARGET_HEIGHT: Record<ModelKey, number> = {
  cat: 0.74,
  dog: 0.8,
  office: 1.38,
  girl: 1.66,
};

let gradientMap: THREE.DataTexture | null = null;
export function toonGradient(): THREE.DataTexture {
  if (gradientMap) return gradientMap;
  const data = new Uint8Array([48, 120, 196, 255]);
  const tex = new THREE.DataTexture(data, data.length, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  gradientMap = tex;
  return tex;
}

export interface ModelInfo {
  object: THREE.Object3D;
  height: number;
  radius: number;
}

export class Assets {
  models = new Map<ModelKey, ModelInfo>();
  loaded = 0;
  total = 4;

  async loadAll(onProgress?: (p: number) => void): Promise<void> {
    const base = import.meta.env.BASE_URL || '/';
    const keys = Object.keys(FILES) as ModelKey[];
    const prog = new Map<ModelKey, number>(keys.map((k) => [k, 0]));
    const report = () => {
      let sum = 0;
      for (const v of prog.values()) sum += v;
      onProgress?.(sum / keys.length);
    };

    const loadOne = (key: ModelKey, attempt = 0): Promise<void> =>
      new Promise<void>((resolve) => {
        // 每次尝试单独取消，避免一个模型超时影响其他模型。
        const manager = new THREE.LoadingManager();
        const loader = new GLTFLoader(manager);
        let settled = false;
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (!ok) manager.abort();
          if (!ok && attempt < 2) {
            loadOne(key, attempt + 1).then(resolve);
            return;
          }
          prog.set(key, 1);
          this.loaded = Math.min(this.total, this.loaded + 1);
          report();
          resolve();
        };
        const timer = window.setTimeout(() => finish(false), 45000);
        const suffix = attempt > 0 ? `?r=${attempt}` : '';
        loader.load(
          `${base}assets/models/${FILES[key]}${suffix}`,
          (gltf) => {
            if (settled) return;
            try {
              const raw = gltf.scene;
              // Tripo 导出的模型默认朝向 +X，统一旋转 -90° 转为游戏标准的 +Z 朝前
              raw.rotation.y = -Math.PI / 2;
              const obj = new THREE.Group();
              obj.add(raw);
              obj.updateMatrixWorld(true);
              const box = new THREE.Box3().setFromObject(obj);
              const size = new THREE.Vector3();
              box.getSize(size);
              const targetH = TARGET_HEIGHT[key];
              const scale = targetH / Math.max(0.1, size.y);
              raw.scale.multiplyScalar(scale);
              obj.updateMatrixWorld(true);
              const box2 = new THREE.Box3().setFromObject(obj);
              const size2 = new THREE.Vector3();
              box2.getSize(size2);
              const center2 = new THREE.Vector3();
              box2.getCenter(center2);
              // 统一：脚底贴 y=0，水平居中
              raw.position.x -= center2.x;
              raw.position.z -= center2.z;
              raw.position.y -= box2.min.y;
              this.models.set(key, {
                object: obj,
                height: Math.max(0.4, size2.y),
                radius: Math.max(0.25, Math.max(size2.x, size2.z) * 0.5),
              });
              finish(true);
            } catch {
              finish(false);
            }
          },
          (ev) => {
            if (settled || ev.total <= 0) return;
            const next = Math.min(0.95, ev.loaded / ev.total);
            if (next <= (prog.get(key) ?? 0)) return;
            prog.set(key, next);
            report();
          },
          () => finish(false),
        );
      });

    await Promise.all(keys.map((key) => loadOne(key)));
  }

  info(key: ModelKey): ModelInfo | null {
    return this.models.get(key) ?? null;
  }

  /** 复制一份可独立着色的模型（共享几何体，克隆材质） */
  instance(key: ModelKey, opts: { toon?: boolean; outline?: boolean; color?: string | number; tint?: number } = {}): THREE.Group {
    const info = this.models.get(key);
    const group = new THREE.Group();
    if (!info) {
      const geo = new THREE.CapsuleGeometry(0.28, 0.5, 4, 10);
      const mat = new THREE.MeshToonMaterial({ color: opts.color ?? 0xffd166, gradientMap: toonGradient() });
      const mesh = new THREE.Mesh(geo, mat);
      group.userData.materials = [mat];
      group.userData.ownedGeometries = [geo];
      mesh.castShadow = true;
      group.add(mesh);
      return group;
    }
    // 蒙皮网格必须用 SkeletonUtils.clone，普通 clone 不会重绑骨架，骨骼会跟着原件走
    const clone = PRE_RIGGED[key] ? cloneSkinned(info.object) : info.object.clone(true);
    const mats: THREE.Material[] = [];
    const rigs: RigBones[] = [];
    const toReplace: { parent: THREE.Object3D; oldMesh: THREE.Mesh; mat: THREE.Material }[] = [];
    clone.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const prev = mesh.material as THREE.MeshStandardMaterial;
      const map = prev && 'map' in prev ? (prev.map as THREE.Texture | null) : null;
      if (map) map.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshToonMaterial({
        map: map ?? null,
        color: prev && 'color' in prev ? prev.color.clone() : new THREE.Color(0xffffff),
        gradientMap: toonGradient(),
        emissive: new THREE.Color(opts.color ?? 0xffffff),
        emissiveIntensity: opts.tint ?? 0.04,
      });
      mat.name = 'toon';
      mats.push(mat);
      if (PRE_RIGGED[key]) {
        // 预绑模型：只换材质，骨架与权重原样使用
        mesh.material = mat;
        mesh.castShadow = true;
        mesh.receiveShadow = false;
        mesh.frustumCulled = false;
        const sm = mesh as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh) {
          try {
            const tripo = buildTripoRig(sm.skeleton, clone);
            const fallbackBone = sm.skeleton.bones[0];
            rigs.push({ kind: RIG_KIND[key], root: fallbackBone, torso: fallbackBone, head: fallbackBone, tripo });
          } catch (err) {
            try {
              const hum = humanBonesFromSkeleton(sm.skeleton);
              rigs.push({ kind: RIG_KIND[key], root: hum.hips, torso: hum.spine1, head: hum.head, hum });
            } catch {
              console.warn('[assets] pre-rigged skeleton init failed:', err);
            }
          }
        }
        return;
      }
      if (mesh.parent) {
        toReplace.push({ parent: mesh.parent, oldMesh: mesh, mat });
      }
    });
    const ownedGeometries: THREE.BufferGeometry[] = [];
    for (const item of toReplace) {
      const { skinned, bones } = buildAutoRig(item.oldMesh, RIG_KIND[key], item.mat);
      if (skinned.geometry !== item.oldMesh.geometry) ownedGeometries.push(skinned.geometry);
      skinned.position.copy(item.oldMesh.position);
      skinned.rotation.copy(item.oldMesh.rotation);
      skinned.scale.copy(item.oldMesh.scale);
      item.parent.add(skinned);
      item.parent.remove(item.oldMesh);
      rigs.push(bones);
    }
    group.add(clone);
    group.userData.materials = mats;
    group.userData.rigs = rigs;
    group.userData.ownedGeometries = ownedGeometries;
    return group;
  }
}

export const assets = new Assets();

export function disposeModelInstance(group: THREE.Group) {
  group.removeFromParent();
  const skeletons = new Set<THREE.Skeleton>();
  group.traverse(node => {
    const mesh = node as THREE.SkinnedMesh;
    if (mesh.isSkinnedMesh) skeletons.add(mesh.skeleton);
  });
  for (const skeleton of skeletons) skeleton.dispose();
  for (const material of (group.userData.materials as THREE.Material[] | undefined) ?? []) material.dispose();
  for (const geometry of (group.userData.ownedGeometries as THREE.BufferGeometry[] | undefined) ?? []) geometry.dispose();
}

export function setMaterialFlash(materials: THREE.Material[], amount: number) {
  for (const m of materials) {
    const mm = m as THREE.MeshToonMaterial;
    if (mm.emissive) {
      // 闪白按材质基色亮度自适应：白猫、白团这类浅色模型加同样强度的自发光会直接过曝，
      // 而青岚的深绿外套需要更亮才看得出受击。基色越亮，闪光越弱。
      const lum = mm.color.r * 0.3 + mm.color.g * 0.59 + mm.color.b * 0.11;
      mm.emissive.setRGB(1, 1, 1);
      mm.emissiveIntensity = 0.04 + amount * Math.max(0.3, 0.9 - lum * 0.58);
    }
  }
}

export function setMaterialTint(materials: THREE.Material[], color: THREE.Color, amount: number) {
  for (const m of materials) {
    const mm = m as THREE.MeshToonMaterial;
    if (mm.emissive) {
      mm.emissive.copy(color);
      mm.emissiveIntensity = amount;
    }
  }
}

const texCache = new Map<string, THREE.Texture>();

export function radialTexture(inner = 'rgba(255,255,255,1)', outer = 'rgba(255,255,255,0)'): THREE.Texture {
  const key = inner + outer;
  const hit = texCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, inner);
  g.addColorStop(0.55, inner.replace(/,\s*[\d.]+\)$/, ',0.5)'));
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  texCache.set(key, t);
  return t;
}

export function glowSprite(color: number, size = 1, opacity = 0.8): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: radialTexture(),
    color,
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const s = new THREE.Sprite(mat);
  s.scale.set(size, size, 1);
  return s;
}
