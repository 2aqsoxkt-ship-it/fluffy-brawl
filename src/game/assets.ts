import * as THREE from 'three';
import type { CharId } from '../shared/types.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { buildAutoRig } from './rig.js';
import { humanBonesFromSkeleton } from './humanRig.js';
import { buildTripoRig, completeWhiteCatHindRig } from './tripoRig.js';
import { createOfficeChair, createStandbyModel } from './model-standby.js';
import type { RigBones, RigKind } from './rig.js';

export type ModelKey = 'cat' | 'dog' | 'office' | 'girl';

export const ORIGINAL_MODELS: Readonly<Record<CharId, readonly ModelKey[]>> = {
  duo: ['cat', 'dog'],
  office: ['office'],
  girl: ['girl'],
};

export function missingOriginalModels(characters: readonly CharId[], loaded: ReadonlyMap<ModelKey, unknown>) {
  return [...new Set(characters.flatMap(char => ORIGINAL_MODELS[char]))].filter(key => !loaded.has(key));
}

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

function attachOfficeChair(group: THREE.Group, key: ModelKey) {
  if (key !== 'office') return;
  const chair = createOfficeChair(TARGET_HEIGHT.office, toonGradient());
  group.add(chair.base, chair.swivel);
  group.userData.officeChair = chair;
  group.userData.materials.push(...chair.materials);
  group.userData.ownedGeometries.push(...chair.geometries);
}

export class Assets {
  models = new Map<ModelKey, ModelInfo>();
  loaded = 0;
  total = 4;

  private preload: Promise<void> | null = null;

  loadAll(onProgress?: (p: number) => void, preferred: readonly ModelKey[] = ['cat', 'dog']): Promise<void> {
    if (this.preload) return this.preload;
    const base = import.meta.env.BASE_URL || '/';
    const keys = Object.keys(FILES) as ModelKey[];
    this.loaded = this.models.size;
    const jobs = keys.filter(key => !this.models.has(key)).map(async key => {
      let lastError: unknown;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const address = base + 'assets/models/' + FILES[key] + '?v=111' + (attempt ? '&r=1' : '');
          const info = await this.fetchModel(key, address, preferred.includes(key), attempt);
          this.models.set(key, info);
          break;
        } catch (error) { lastError = error; }
      }
      if (!this.models.has(key)) console.warn('[models] ' + key + ' original model unavailable', lastError);
      this.loaded += 1;
      onProgress?.(this.loaded / keys.length);
    });
    const preload = Promise.all(jobs).then(() => undefined).finally(() => { this.preload = null; });
    this.preload = preload;
    return preload;
  }

  private async fetchModel(key: ModelKey, url: string, preferred: boolean, attempt: number): Promise<ModelInfo> {
    const controller = new AbortController();
    let timer = 0;
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        controller.abort();
        reject(new Error('Model request timed out'));
      }, attempt ? 60000 : 30000);
    });
    try {
      return await Promise.race([timeout, (async () => {
        const response = await fetch(url, {
          signal: controller.signal,
          cache: attempt ? 'reload' : 'default',
          priority: preferred ? 'high' : 'low',
        });
        if (!response.ok) throw new Error('Model HTTP ' + response.status);
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength < 20) throw new Error('Incomplete GLB');
        const header = new DataView(bytes);
        if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2
            || header.getUint32(8, true) !== bytes.byteLength) throw new Error('Invalid GLB response');
        if (controller.signal.aborted) throw new Error('Model request aborted');
        const loader = new GLTFLoader();
        // 本项目使用内嵌 JPEG。普通图片解码器兼容没有完整 ImageBitmap 支持的内置浏览器。
        loader.register(parser => {
          parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
          return { name: 'FB_JPEG_IMAGE_LOADER' };
        });
        const gltf = await loader.parseAsync(bytes, url.slice(0, url.lastIndexOf('/') + 1));
        const raw = gltf.scene;
        raw.rotation.y = -Math.PI / 2;
        const object = new THREE.Group();
        object.add(raw);
        object.updateMatrixWorld(true);
        const bounds = new THREE.Box3().setFromObject(object);
        const size = bounds.getSize(new THREE.Vector3());
        const center = bounds.getCenter(new THREE.Vector3());
        if (!Number.isFinite(size.y) || size.y < 0.01) throw new Error('Empty GLB scene');
        const scale = TARGET_HEIGHT[key] / size.y;
        raw.scale.multiplyScalar(scale);
        raw.position.set(-center.x * scale, -bounds.min.y * scale, -center.z * scale);
        if (key === 'cat') completeWhiteCatHindRig(object, TARGET_HEIGHT.cat);
        return { object, height: TARGET_HEIGHT[key], radius: Math.max(0.25, Math.max(size.x, size.z) * scale * 0.5) };
      })()]);
    } finally {
      clearTimeout(timer);
    }
  }

  info(key: ModelKey): ModelInfo | null {
    return this.models.get(key) ?? null;
  }

  /** 复制一份可独立着色的模型（共享几何体，克隆材质） */
  instance(key: ModelKey, opts: { toon?: boolean; outline?: boolean; color?: string | number; tint?: number } = {}): THREE.Group {
    const info = this.models.get(key);
    const group = new THREE.Group();
    if (!info) {
      const mesh = createStandbyModel(key, TARGET_HEIGHT[key], toonGradient());
      group.userData.materials = [mesh.material];
      group.userData.ownedGeometries = [mesh.geometry];
      group.userData.standby = true;
      group.add(mesh);
      attachOfficeChair(group, key);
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
            const tripo = buildTripoRig(sm.skeleton, clone, key === 'girl');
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
    attachOfficeChair(group, key);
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
    if ((node as THREE.InstancedMesh).isInstancedMesh) (node as THREE.InstancedMesh).dispose();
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
