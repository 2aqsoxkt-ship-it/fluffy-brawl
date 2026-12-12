import * as THREE from 'three';
import type { CharId } from '../shared/types.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { buildAutoRig } from './rig.js';
import { humanBonesFromSkeleton } from './humanRig.js';
import { buildTripoRig, completeWhiteCatHindRig } from './tripoRig.js';
import type { SolePoints } from './tripoRig.js';
import { createOfficeChair, createStandbyModel } from './model-standby.js';
import type { RigBones, RigKind } from './rig.js';

export type ModelKey = 'cat' | 'dog' | 'office' | 'girl';

export const ORIGINAL_MODELS: Readonly<Record<CharId, readonly ModelKey[]>> = {
  duo: ['cat', 'dog'],
  office: ['office'],
  girl: ['girl'],
};

export function originalModelKeys(characters: readonly CharId[]) {
  return [...new Set(characters.flatMap(char => ORIGINAL_MODELS[char]))];
}

export function missingOriginalModels(characters: readonly CharId[], loaded: ReadonlyMap<ModelKey, unknown>) {
  return originalModelKeys(characters).filter(key => !loaded.has(key));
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
  // Clones of this exact asset share foot-local hulls, never bones or planted anchors.
  solesByMesh?: Map<number, SolePoints>;
}

function attachOfficeChair(group: THREE.Group, key: ModelKey) {
  if (key !== 'office') return;
  const chair = createOfficeChair(TARGET_HEIGHT.office, toonGradient());
  group.add(chair.base, chair.swivel);
  group.userData.officeChair = chair;
  group.userData.materials.push(...chair.materials);
  group.userData.ownedGeometries.push(...chair.geometries);
}

export type ModelLoadStatus =
  | { phase: 'idle' | 'ready' | 'failed' }
  | { phase: 'connect' | 'parse'; retry: boolean }
  | { phase: 'download'; received: number; total?: number; retry: boolean };

type ModelJob = { urgent: boolean; work: Promise<void> };

const MODEL_KEYS = Object.keys(FILES) as ModelKey[];
const MAX_MODEL_BYTES = 16 * 1024 * 1024;
const IDLE_TIMEOUT = [15000, 25000];
const TRANSFER_LIMIT = 180000;
const DECODE_TIMEOUT = 25000;

function glbLength(bytes: ArrayBuffer) {
  if (bytes.byteLength < 12) throw new Error('Incomplete GLB');
  const header = new DataView(bytes);
  const length = header.getUint32(8, true);
  if (header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2
      || length < 20 || length > MAX_MODEL_BYTES) throw new Error('Invalid GLB response');
  return length;
}

async function modelBytes(
  response: Response, signal: AbortSignal, onChunk: (received: number, total?: number) => void,
) {
  // Older WebViews may expose fetch without a readable response stream.
  if (!response.body?.getReader) return response.arrayBuffer();
  const reader = response.body.getReader();
  const prefix = new Uint8Array(12);
  let data: Uint8Array<ArrayBuffer> | null = null;
  let received = 0;
  let ended = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error('Model request aborted');
      if (done) { ended = true; break; }
      if (!value?.byteLength) continue;
      if (!data) {
        prefix.set(value.subarray(0, prefix.byteLength - received), received);
        if (received + value.byteLength >= prefix.byteLength) {
          // The streamed bytes are decoded. Content-Length might be the gzip/br size.
          data = new Uint8Array(glbLength(prefix.buffer));
          data.set(prefix);
        }
      }
      if (data) {
        if (received + value.byteLength > data.byteLength) throw new Error('Invalid GLB length');
        data.set(value, received);
      }
      received += value.byteLength;
      onChunk(received, data?.byteLength);
    }
    if (!data || received !== data.byteLength) throw new Error('Incomplete GLB response');
    return data.buffer;
  } finally {
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class Assets {
  readonly models = new Map<ModelKey, ModelInfo>();
  readonly total = MODEL_KEYS.length;
  get loaded() { return this.models.size; }

  private preload: Promise<void> | null = null;
  private readonly pending = new Map<ModelKey, ModelJob>();
  private readonly states = new Map<ModelKey, ModelLoadStatus>();
  private readonly observers = new Set<() => void>();

  status(key: ModelKey): ModelLoadStatus {
    return this.states.get(key) ?? { phase: this.models.has(key) ? 'ready' : 'idle' };
  }

  onStatus(listener: () => void) {
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }

  private setStatus(key: ModelKey, state: ModelLoadStatus) {
    this.states.set(key, state);
    for (const notify of this.observers) notify();
  }

  loadAll(onProgress?: (p: number) => void, preferred: readonly ModelKey[] = ['cat', 'dog']): Promise<void> {
    if (this.preload) return this.preload;
    const keys = [...new Set([...preferred, ...MODEL_KEYS])];
    const jobs = keys.filter(key => !this.models.has(key));
    const preload = Promise.all(jobs.map(key => this.loadModel(key, preferred.includes(key), true).then(() => {
      onProgress?.(this.models.size / this.total);
    }))).then(() => undefined).finally(() => { this.preload = null; });
    this.preload = preload;
    return preload;
  }

  loadModels(keys: readonly ModelKey[], options: { priority?: 'high' | 'low'; retry?: boolean } = {}): Promise<void> {
    return Promise.all(keys.map(key => this.loadModel(key, options.priority !== 'low', options.retry === true))).then(() => {});
  }

  private loadModel(key: ModelKey, urgent: boolean, retryFailed: boolean) {
    const pending = this.pending.get(key);
    if (pending) {
      pending.urgent ||= urgent;
      return pending.work;
    }
    const previouslyFailed = this.status(key).phase === 'failed';
    if (this.models.has(key) || (previouslyFailed && !retryFailed)) return Promise.resolve();
    const job: ModelJob = { urgent, work: Promise.resolve().then(async () => {
      const url = (import.meta.env.BASE_URL || '/') + 'assets/models/' + FILES[key] + '?v=112';
      let lastError: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const info = await this.fetchModel(key, url, job.urgent, attempt, previouslyFailed || attempt > 0);
          this.models.set(key, info);
          this.setStatus(key, { phase: 'ready' });
          return;
        } catch (error) { lastError = error; }
      }
      // Clear this key before notifying so that a retry can start immediately.
      this.pending.delete(key);
      this.setStatus(key, { phase: 'failed' });
      console.warn('[models] ' + key + ' original model unavailable', lastError);
    }).finally(() => {
      if (this.pending.get(key) === job) this.pending.delete(key);
    }) };
    this.pending.set(key, job);
    return job.work;
  }

  private async fetchModel(key: ModelKey, url: string, urgent: boolean, attempt: number, reload: boolean): Promise<ModelInfo> {
    const controller = new AbortController();
    let idle = 0;
    let expire: (reason: string) => void = () => {};
    const timeout = new Promise<never>((_, reject) => {
      expire = reason => {
        controller.abort();
        reject(new Error(reason));
      };
    });
    const arm = (duration: number, reason: string) => {
      clearTimeout(idle);
      idle = window.setTimeout(() => expire(reason), duration);
    };
    const limit = window.setTimeout(() => expire('Model transfer limit reached'), TRANSFER_LIMIT);
    arm(IDLE_TIMEOUT[attempt], 'No model response');
    try {
      return await Promise.race([timeout, (async () => {
        const active = () => {
          if (controller.signal.aborted) throw new Error('Model request aborted');
        };
        this.setStatus(key, { phase: 'connect', retry: reload });
        const response = await fetch(url, {
          signal: controller.signal,
          cache: reload ? 'reload' : 'default',
          priority: urgent ? 'high' : 'low',
        });
        active();
        if (!response.ok || response.status === 206) throw new Error('Model HTTP ' + response.status);
        this.setStatus(key, { phase: 'download', received: 0, retry: reload });
        if (response.body?.getReader) arm(IDLE_TIMEOUT[attempt], 'Model download stalled');
        else clearTimeout(idle);
        let lastPercent = 0;
        const bytes = await modelBytes(response, controller.signal, (received, total) => {
          arm(IDLE_TIMEOUT[attempt], 'Model download stalled');
          const percent = total ? Math.floor(received / total * 100) : 0;
          if (percent > lastPercent) {
            lastPercent = percent;
            this.setStatus(key, { phase: 'download', received, total, retry: reload });
          }
        });
        active();
        if (glbLength(bytes) !== bytes.byteLength) throw new Error('Incomplete GLB response');
        clearTimeout(limit);
        arm(DECODE_TIMEOUT, 'Model decoding stalled');
        this.setStatus(key, { phase: 'parse', retry: reload });
        const loader = new GLTFLoader();
        // 使用内嵌 JPEG，兼容不完整支持 ImageBitmap 的内置浏览器。
        loader.register(parser => {
          parser.textureLoader = new THREE.TextureLoader(parser.options.manager);
          return { name: 'FB_JPEG_IMAGE_LOADER' };
        });
        const gltf = await loader.parseAsync(bytes, url.slice(0, url.lastIndexOf('/') + 1));
        active();
        const raw = gltf.scene;
        raw.rotation.y = -Math.PI / 2;
        const object = new THREE.Group();
        object.add(raw);
        object.updateMatrixWorld(true);
        // Our GLBs load in bind pose. Use their local bounds so measuring height
        // doesn't run CPU skinning on every vertex before the first frame.
        const bounds = new THREE.Box3(), part = new THREE.Box3();
        object.traverse(node => {
          if (!(node instanceof THREE.Mesh)) return;
          const geometry = node.geometry;
          if (!geometry.boundingBox) geometry.computeBoundingBox();
          if (geometry.boundingBox) bounds.union(part.copy(geometry.boundingBox).applyMatrix4(node.matrixWorld));
        });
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
      clearTimeout(idle);
      clearTimeout(limit);
    }
  }

  info(key: ModelKey): ModelInfo | null {
    return this.models.get(key) ?? null;
  }

  /** 复制一份可独立着色的模型（共享几何体，克隆材质） */
  instance(key: ModelKey, opts: { toon?: boolean; outline?: boolean; color?: string | number; tint?: number; animate?: boolean } = {}): THREE.Group {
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
    let meshIndex = 0;
    const toReplace: { parent: THREE.Object3D; oldMesh: THREE.Mesh; mat: THREE.Material }[] = [];
    clone.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const index = meshIndex++;
      const prev = mesh.material as THREE.MeshStandardMaterial;
      const map = prev && 'map' in prev ? (prev.map as THREE.Texture | null) : null;
      if (map) map.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshToonMaterial({
        map: map ?? null,
        vertexColors: mesh.geometry.hasAttribute('color'),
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
        if (sm.isSkinnedMesh && opts.animate !== false) {
          try {
            const soles = info.solesByMesh?.get(index);
            const tripo = buildTripoRig(sm.skeleton, clone, key === 'girl', soles);
            if (!soles && tripo.kind === 'biped' && tripo.support) {
              (info.solesByMesh ??= new Map()).set(index, [tripo.support[0].points, tripo.support[1].points]);
            }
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
