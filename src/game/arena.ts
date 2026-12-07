import * as THREE from 'three';
import { ARENA_R } from '../shared/constants.js';
import { glowSprite } from './assets.js';

function mulberry(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function floorTexture(): THREE.Texture {
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.05, size / 2, size / 2, size * 0.5);
  g.addColorStop(0, '#182038');
  g.addColorStop(0.55, '#0d1224');
  g.addColorStop(1, '#05070f');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);

  ctx.save();
  ctx.translate(size / 2, size / 2);
  // 同心霓虹环
  for (let i = 1; i <= 7; i += 1) {
    const r = (size / 2) * (i / 8);
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.strokeStyle = i === 7 ? 'rgba(255,46,151,0.55)' : 'rgba(45,226,230,0.18)';
    ctx.lineWidth = i === 7 ? 5 : 2;
    ctx.stroke();
  }
  // 放射线 + 中心徽记
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * size * 0.1, Math.sin(a) * size * 0.1);
    ctx.lineTo(Math.cos(a) * size * 0.49, Math.sin(a) * size * 0.49);
    ctx.strokeStyle = 'rgba(45,226,230,0.16)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.075, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,209,102,0.65)';
  ctx.lineWidth = 6;
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = 'bold 78px system-ui, "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('毛', 0, 6);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function signTexture(text: string, sub: string, color: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 192);
  ctx.strokeStyle = color;
  ctx.lineWidth = 6;
  ctx.shadowColor = color;
  ctx.shadowBlur = 24;
  ctx.strokeRect(14, 14, 484, 164);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 84px system-ui, "PingFang SC", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(text, 256, 96);
  ctx.fillStyle = color;
  ctx.font = 'bold 26px ui-monospace, monospace';
  ctx.fillText(sub, 256, 146);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class Arena {
  group = new THREE.Group();
  readonly floorRadius = ARENA_R;
  private fence: THREE.Mesh[] = [];
  private fenceMat: THREE.MeshBasicMaterial[] = [];
  private fenceFlash: number[] = [];
  private fenceBroken: number[] = [];
  private posts: THREE.Mesh[] = [];
  private signs: { mesh: THREE.Mesh; phase: number }[] = [];
  private particles: THREE.Points;
  private skyline: THREE.InstancedMesh;
  private windows: THREE.InstancedMesh;
  private glowRing: THREE.Mesh;

  constructor() {
    const rnd = mulberry(20261207);
    const R = this.floorRadius;

    // 天台地面
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(R, 64),
      new THREE.MeshStandardMaterial({
        map: floorTexture(),
        roughness: 0.72,
        metalness: 0.35,
        emissive: new THREE.Color(0x1d2c52),
        emissiveIntensity: 1.0,
      }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.group.add(floor);

    // 八角侧壁 + 底部厚度
    const side = new THREE.Mesh(
      new THREE.CylinderGeometry(R, R * 0.94, 0.9, 8, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x11172b, roughness: 0.5, metalness: 0.7, emissive: 0x0a1024, emissiveIntensity: 0.5 }),
    );
    side.position.y = -0.45;
    this.group.add(side);

    const under = new THREE.Mesh(
      new THREE.CylinderGeometry(R * 0.94, R * 0.7, 0.6, 8),
      new THREE.MeshStandardMaterial({ color: 0x080b16, roughness: 0.9, metalness: 0.4 }),
    );
    under.position.y = -1.2;
    this.group.add(under);

    // 霓虹边缘：8 段可击碎的发光地环（不做高栏板，避免挡镜头）
    for (let i = 0; i < 8; i += 1) {
      const start = (i / 8) * Math.PI * 2 - Math.PI / 8;
      const geo = new THREE.RingGeometry(R - 0.09, R + 0.03, 12, 1, start, Math.PI / 4);
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0x2de2e6 : 0xff2e97,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const arc = new THREE.Mesh(geo, mat);
      arc.rotation.x = -Math.PI / 2;
      arc.position.y = 0.045;
      this.group.add(arc);
      this.fence.push(arc);
      this.fenceMat.push(mat);
      this.fenceFlash.push(0);
      this.fenceBroken.push(0);
    }
    // 边缘光墙：很矮的一圈光晕，强化边界感
    const wallMat = new THREE.MeshBasicMaterial({
      color: 0x5ce1ff,
      transparent: true,
      opacity: 0.12,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.995, R * 1.01, 0.9, 48, 1, true), wallMat);
    wall.position.y = 0.45;
    this.group.add(wall);

    // 立柱
    const postGeo = new THREE.CylinderGeometry(0.055, 0.075, 0.62, 6);
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      const post = new THREE.Mesh(
        postGeo,
        new THREE.MeshStandardMaterial({ color: 0x1b2542, emissive: 0x6cf5ff, emissiveIntensity: 1.1, metalness: 0.8, roughness: 0.3 }),
      );
      post.position.set(Math.sin(a) * R, 0.31, Math.cos(a) * R);
      this.group.add(post);
      this.posts.push(post);
      const cap = glowSprite(i % 2 === 0 ? 0x9dfcff : 0xffa8d8, 0.35, 0.5);
      cap.position.copy(post.position).setY(0.66);
      this.group.add(cap);
    }

    // 远景楼群
    const bGeo = new THREE.BoxGeometry(1, 1, 1);
    const count = 92;
    this.skyline = new THREE.InstancedMesh(bGeo, new THREE.MeshStandardMaterial({ color: 0x1a2140, roughness: 0.85, metalness: 0.25, emissive: 0x101a38, emissiveIntensity: 1.1 }), count);
    this.windows = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0x8fdcff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }), count * 5);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const col = new THREE.Color();
    let wi = 0;
    for (let i = 0; i < count; i += 1) {
      const a = rnd() * Math.PI * 2;
      const rad = 34 + rnd() * 46;
      const h = 5 + rnd() * 22;
      const w = 3 + rnd() * 6;
      m4.compose(
        new THREE.Vector3(Math.sin(a) * rad, h / 2 - 6, Math.cos(a) * rad),
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a),
        new THREE.Vector3(w, h, w * (0.6 + rnd())),
      );
      this.skyline.setMatrixAt(i, m4);
      this.skyline.setColorAt(i, col.setHSL(0.6 + rnd() * 0.07, 0.55, 0.16 + rnd() * 0.08));
      for (let k = 0; k < 5; k += 1) {
        const wx = Math.sin(a) * (rad - w * 0.55);
        const wz = Math.cos(a) * (rad - w * 0.55);
        const wy = 2 + rnd() * Math.min(h, 16);
        m4.compose(
          new THREE.Vector3(wx, wy, wz),
          q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), a + Math.PI * 0.5),
          new THREE.Vector3(0.16 + rnd() * 0.5, 0.12 + rnd() * 0.22, 1),
        );
        this.windows.setMatrixAt(wi, m4);
        this.windows.setColorAt(wi, col.setHSL(rnd() < 0.5 ? 0.5 : 0.92, 0.8, 0.6));
        wi += 1;
      }
    }
    this.skyline.instanceMatrix.needsUpdate = true;
    this.windows.instanceMatrix.needsUpdate = true;
    this.group.add(this.skyline, this.windows);

    // 城市辉光
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0x1a3a9a,
      transparent: true,
      opacity: 0.16,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.glowRing = new THREE.Mesh(new THREE.CylinderGeometry(72, 72, 44, 32, 1, true), glowMat);
    this.glowRing.position.y = 4;
    this.group.add(this.glowRing);

    // 全息招牌
    const signDefs: [string, string, string, number, number][] = [
      ['毛茸茸乱斗', 'FLUFFY BRAWL', '#5ce1e6', 0.6, 14],
      ['24H 天台', 'NIGHT ROOFTOP', '#ff2e97', 2.6, 18],
      ['拆家专区', 'NO CATS?', '#ffd166', 4.2, 16],
    ];
    for (const [text, sub, color, ang, dist] of signDefs) {
      const mat = new THREE.MeshBasicMaterial({
        map: signTexture(text, sub, color),
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 2.7), mat);
      mesh.position.set(Math.sin(ang) * dist, 8.5, Math.cos(ang) * dist);
      mesh.lookAt(0, 6, 0);
      this.group.add(mesh);
      this.signs.push({ mesh, phase: ang });
    }

    // 漂浮尘埃
    const pCount = 220;
    const pos = new Float32Array(pCount * 3);
    for (let i = 0; i < pCount; i += 1) {
      const a = rnd() * Math.PI * 2;
      const rad = rnd() * 22;
      pos[i * 3] = Math.sin(a) * rad;
      pos[i * 3 + 1] = rnd() * 12 - 1;
      pos[i * 3 + 2] = Math.cos(a) * rad;
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const horizon = new THREE.Mesh(
      new THREE.PlaneGeometry(180, 34),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { cA: { value: new THREE.Color(0x2a5cff) }, cB: { value: new THREE.Color(0xff2e97) } },
        vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `varying vec2 vUv; uniform vec3 cA; uniform vec3 cB;
          void main(){ float h = smoothstep(0.0,0.55,vUv.y); vec3 c = mix(cB, cA, vUv.x); float a = pow(vUv.y, 1.6) * 0.35 * (0.6 + 0.4*sin(vUv.x*6.28)); gl_FragColor = vec4(c, a); }`,
      }),
    );
    horizon.position.set(0, 7, -52);
    this.group.add(horizon);

    this.particles = new THREE.Points(
      pg,
      new THREE.PointsMaterial({ size: 0.09, color: 0xa8e8ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true }),
    );
    this.group.add(this.particles);

    // 顶部聚光：从天空落下的光锥
    const beamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: { c: { value: new THREE.Color(0x6cf5ff) } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying vec2 vUv; uniform vec3 c; void main(){ float a = pow(1.0 - vUv.y, 2.4) * 0.09; gl_FragColor = vec4(c, a); }`,
    });
    const beam = new THREE.Mesh(new THREE.ConeGeometry(R * 1.05, 12, 32, 1, true), beamMat);
    beam.position.y = 6;
    this.group.add(beam);

    // 天空
    const skyGeo = new THREE.SphereGeometry(90, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color(0x050718) },
        mid: { value: new THREE.Color(0x141b3d) },
        bottom: { value: new THREE.Color(0x3a1f4d) },
      },
      vertexShader: `varying vec3 vPos; void main(){ vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying vec3 vPos; uniform vec3 top; uniform vec3 mid; uniform vec3 bottom;
        void main(){ float h = normalize(vPos).y; vec3 c = mix(bottom, mid, smoothstep(-0.15,0.28,h)); c = mix(c, top, smoothstep(0.2,0.9,h)); gl_FragColor = vec4(c,1.0); }`,
    });
    this.group.add(new THREE.Mesh(skyGeo, skyMat));
  }

  /** 围栏被撞：闪光涟漪 */
  flashFence(angle: number) {
    const idx = this.segIndex(angle);
    this.fenceFlash[idx] = 1;
    this.fence[idx].scale.z = 1.5;
    this.fence[idx].scale.x = 1.02;
  }

  /** 破栏：击落时该段消失 */
  breakFence(angle: number) {
    const idx = this.segIndex(angle);
    this.fenceBroken[idx] = 1.6;
    this.fence[idx].visible = false;
  }

  resetFence() {
    for (let i = 0; i < this.fence.length; i += 1) {
      this.fence[i].visible = true;
      this.fenceBroken[i] = 0;
      this.fenceFlash[i] = 0;
      this.fence[i].scale.z = 1;
    }
  }

  private segIndex(angle: number) {
    const a = (angle + Math.PI * 2 + Math.PI / 8) % (Math.PI * 2);
    return Math.floor(a / (Math.PI / 4)) % 8;
  }

  update(dt: number, now: number) {
    for (let i = 0; i < this.fence.length; i += 1) {
      this.fenceFlash[i] = Math.max(0, this.fenceFlash[i] - dt * 2.6);
      if (this.fenceBroken[i] > 0) {
        this.fenceBroken[i] -= dt;
        if (this.fenceBroken[i] <= 0) this.fence[i].visible = true;
      }
      const pulse = 0.62 + Math.sin(now * 1.6 + i * 0.9) * 0.18;
      this.fenceMat[i].opacity = pulse + this.fenceFlash[i] * 0.35;
      this.fence[i].scale.z += (1 - this.fence[i].scale.z) * Math.min(1, dt * 8);
      this.fenceMat[i].color.setHex(this.fenceFlash[i] > 0.05 ? 0xffffff : i % 2 === 0 ? 0x2de2e6 : 0xff2e97);
    }
    for (const s of this.signs) {
      const m = s.mesh.material as THREE.MeshBasicMaterial;
      m.opacity = 0.6 + Math.sin(now * 3 + s.phase) * 0.22;
    }
    this.particles.rotation.y += dt * 0.02;
    const pos = this.particles.geometry.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i += 1) {
      let y = pos.getY(i) + dt * (0.12 + (i % 7) * 0.02);
      if (y > 11) y = -1;
      pos.setY(i, y);
    }
    pos.needsUpdate = true;
  }
}
