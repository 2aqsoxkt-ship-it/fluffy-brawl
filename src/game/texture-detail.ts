import type { Mesh, MeshStandardMaterial, Texture } from 'three';
import type { Assets, ModelKey } from './assets.js';

/** Keep the fast base GLB on every device. The sharper copy only downloads on request. */
export class TextureDetail {
  private generation = 0;
  private requested = new Set<ModelKey>();
  private original = new Map<Texture, Texture['image']>();
  private enabled = false;

  update(assets: Assets, enabled: boolean) {
    if (this.enabled !== enabled) {
      this.generation += 1;
      this.requested.clear();
      this.enabled = enabled;
    }
    if (!enabled) {
      for (const [texture, image] of this.original) {
        texture.image = image;
        texture.needsUpdate = true;
      }
      this.original.clear();
      return;
    }
    const generation = this.generation;
    for (const [key, model] of assets.models) {
      if (this.requested.has(key)) continue;
      const maps = new Set<Texture>();
      model.object.traverse(node => {
        const mesh = node as Mesh;
        if (!mesh.isMesh) return;
        for (const material of (Array.isArray(mesh.material) ? mesh.material : [mesh.material])) {
          const texture = (material as MeshStandardMaterial).map;
          if (texture) maps.add(texture);
        }
      });
      if (!maps.size) continue;
      this.requested.add(key);
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => {
        if (this.generation !== generation || !this.enabled) return;
        for (const texture of maps) {
          if (!this.original.has(texture)) this.original.set(texture, texture.image);
          texture.image = image;
          texture.needsUpdate = true;
        }
      };
      image.onerror = () => {
        if (this.generation === generation) this.requested.delete(key);
      };
      image.src = (import.meta.env.BASE_URL || '/') + 'assets/model-detail/' + key + '.jpg?v=1';
    }
  }
}
