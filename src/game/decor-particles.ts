import * as THREE from 'three';

const LIMIT = 192;
const STATE = 14; // kind, age, origin x/y/z, offset x/y/z, velocity x/y/z, linear r/g/b
const RENDER = 8; // world x/y/z, size, linear r/g/b, alpha

const looks = [
  { lifetime: .30, size: .32, growth: -.70, opacity: 1, gravity: 18, swirl: 6 }, // light sparks
  { lifetime: .42, size: .50, growth: -.70, opacity: 1, gravity: 18, swirl: 6 }, // heavy sparks
  { lifetime: .40, size: .30, growth:  1.0, opacity: .5, gravity: 0, swirl: 0 }, // dust
  { lifetime: .55, size: .40, growth: -.50, opacity: .9, gravity: 0, swirl: 0 }, // aura
  { lifetime: .26, size: .90, growth: -.50, opacity: .45, gravity: 0, swirl: 0 }, // trail
] as const;

export const DECOR = { spark: 0, strongSpark: 1, dust: 2, aura: 3, trail: 4 } as const;
type Kind = typeof DECOR[keyof typeof DECOR];

/** Sparks, dust and aura share a single billboard batch; essential warning/strike geometry is separate. */
export class DecorParticles {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly state = new Float32Array(LIMIT * STATE);
  private readonly vertices = new Float32Array(LIMIT * RENDER);
  private readonly buffer = new THREE.InstancedInterleavedBuffer(this.vertices, RENDER).setUsage(THREE.DynamicDrawUsage);
  private readonly range = { start: 0, count: 0 };
  private readonly tint = new THREE.Color();
  private length = 0;

  constructor(texture: THREE.Texture) {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-.5,-.5,0, .5,-.5,0, .5,.5,0, -.5,.5,0], 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0,0, 1,0, 1,1, 0,1], 2));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute('pCenter', new THREE.InterleavedBufferAttribute(this.buffer, 3, 0));
    geometry.setAttribute('pSize', new THREE.InterleavedBufferAttribute(this.buffer, 1, 3));
    geometry.setAttribute('pTint', new THREE.InterleavedBufferAttribute(this.buffer, 3, 4));
    geometry.setAttribute('pAlpha', new THREE.InterleavedBufferAttribute(this.buffer, 1, 7));
    geometry.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
      uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), dustTexture: { value: texture } },
      vertexShader: [
        'attribute vec3 pCenter,pTint; attribute float pSize,pAlpha;',
        'varying vec2 vParticleUv; varying vec4 vParticleTint;',
        '#include <fog_pars_vertex>',
        'void main(){',
        'vec4 mvPosition = modelViewMatrix * vec4(pCenter,1.0);',
        'mvPosition.xy += position.xy * pSize;',
        'gl_Position=projectionMatrix * mvPosition;',
        'vParticleUv=uv; vParticleTint=vec4(pTint,pAlpha);',
        '#include <fog_vertex>',
        '}',
      ].join('\n'),
      fragmentShader: [
        'uniform sampler2D dustTexture; varying vec2 vParticleUv; varying vec4 vParticleTint;',
        '#include <fog_pars_fragment>',
        'void main(){',
        'vec4 texel = texture2D(dustTexture,vParticleUv);',
        'gl_FragColor = texel * vParticleTint;',
        '#include <tonemapping_fragment>',
        '#include <colorspace_fragment>',
        '#include <fog_fragment>',
        '}',
      ].join('\n'),
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.name = 'decor-particle-batch';
    this.mesh.frustumCulled = false; // World-space instances share one static quad.
    this.mesh.visible = false;
  }

  get count() { return this.length; }

  emit(kind: Kind, x: number, y: number, z: number, vx: number, vy: number, vz: number, color: number) {
    const data = this.state;
    let i = this.length;
    if (i < LIMIT) this.length += 1;
    else {
      // At capacity prefer the fresh contact, replacing the oldest visible particle.
      i = 0;
      let age = 0;
      for (let j = 0; j < LIMIT; j += 1) {
        const a = data[j * STATE + 1] / looks[data[j * STATE]].lifetime;
        if (a > age) { age = a; i = j; }
      }
    }
    const p = i * STATE;
    this.tint.setHex(color);
    data[p] = kind; data[p + 1] = 0;
    data[p + 2] = x; data[p + 3] = y; data[p + 4] = z;
    data[p + 5] = 0; data[p + 6] = 0; data[p + 7] = 0;
    data[p + 8] = vx; data[p + 9] = vy; data[p + 10] = vz;
    data[p + 11] = this.tint.r; data[p + 12] = this.tint.g; data[p + 13] = this.tint.b;
    this.write(i);
    this.mesh.geometry.instanceCount = this.length;
    this.mesh.visible = true;
    this.mark();
  }

  update(dt: number) {
    if (dt <= 0 || !this.length) return;
    const data = this.state;
    for (let i = 0; i < this.length;) {
      const p = i * STATE;
      const look = looks[data[p]];
      data[p + 1] += dt;
      if (data[p + 1] >= look.lifetime) {
        this.length -= 1;
        if (i !== this.length) data.copyWithin(p, this.length * STATE, (this.length + 1) * STATE);
        continue;
      }
      data[p + 5] += data[p + 8] * dt;
      data[p + 6] += data[p + 9] * dt;
      data[p + 7] += data[p + 10] * dt;
      data[p + 9] -= look.gravity * dt;
      this.write(i);
      i += 1;
    }
    this.mesh.geometry.instanceCount = this.length;
    this.mesh.visible = this.length !== 0;
    this.mark();
  }

  clear() {
    this.length = this.mesh.geometry.instanceCount = 0;
    this.mesh.visible = false;
    this.buffer.clearUpdateRanges();
  }

  private mark() {
    if (!this.length) return;
    this.range.count = this.length * RENDER;
    if (!this.buffer.updateRanges.length) this.buffer.updateRanges.push(this.range);
    this.buffer.needsUpdate = true;
  }

  dispose() {
    this.clear();
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  private write(i: number) {
    const p = i * STATE, q = i * RENDER;
    const d = this.state, v = this.vertices, look = looks[d[p]];
    const age = d[p + 1], k = age / look.lifetime;
    let x = d[p + 5], z = d[p + 7];
    if (look.swirl !== 0) {
      const angle = age * look.swirl, sin = Math.sin(angle), cos = Math.cos(angle);
      const oldX = x;
      x = cos * x + sin * z; z = cos * z - sin * oldX;
    }
    v[q] = d[p + 2] + x;
    v[q + 1] = d[p + 3] + d[p + 6];
    v[q + 2] = d[p + 4] + z;
    v[q + 3] = look.size * (1 + k * look.growth);
    v[q + 4] = d[p + 11]; v[q + 5] = d[p + 12]; v[q + 6] = d[p + 13];
    v[q + 7] = (1 - k) * look.opacity;
  }
}
