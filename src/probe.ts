import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { buildHumanRig, poseHumanRig, setRigDebugSink, setChainPow, setLockHoodie, humanBonesFromSkeleton } from './game/humanRig.js';
import type { RigDebugInfo } from './game/humanRig.js';
import { buildAutoRig, updateRigBones } from './game/rig.js';
import type { HumanBones } from './game/humanRig.js';
import type { ActionKind } from './shared/types.js';

const q = new URLSearchParams(location.search);
const view = q.get('view') ?? 'front';
const poseName = q.get('pose') ?? 'rest';
const showBones = q.get('bones') === '1';
const azimuth = Number(q.get('az') ?? '0');

const W = window.innerWidth;
const H = window.innerHeight;
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(W, H);
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181d);
scene.add(new THREE.AmbientLight(0xffffff, 2.2));
const key = new THREE.DirectionalLight(0xffffff, 1.8);
key.position.set(2, 3, 4);
scene.add(key);
const grid = new THREE.GridHelper(2.4, 24, 0x3a6ea5, 0x25303c);
grid.position.y = 0.002;
scene.add(grid);

type Preset = { action: ActionKind; prog: number; combo?: number; skill?: string };

const PRESETS: Record<string, Preset> = {
  rest: { action: 'idle', prog: 0, skill: '' },
  guard: { action: 'idle', prog: 0, skill: '' },
  punch: { action: 'attack', prog: 0.5, combo: 1 },
  combo2: { action: 'attack', prog: 0.5, combo: 2 },
  kick: { action: 'attack', prog: 0.55, combo: 3 },
  slam: { action: 'attack', prog: 0.5, combo: 4 },
  slide: { action: 'skill1', prog: 0.5, skill: 'girl_s1' },
  swing: { action: 'skill2', prog: 0.6, skill: 'girl_s2' },
  run: { action: 'run', prog: 0 },
  ult: { action: 'ult', prog: 0.5 },
  hit: { action: 'hit', prog: 0.2 },
  dead: { action: 'idle', prog: 0, skill: '' },
};

const APPLY: Record<string, () => void> = {};

/**
 * ?glb=<path>：加载 Blender 预绑好的 glb（自带 skin），直接用它的骨架与权重跑姿态。
 * 用来验收 Bone Heat 权重是否真的把袖子与衣身分开了。
 */
const preRigged = q.get('glb');
if (preRigged) {
  new GLTFLoader().load(preRigged, (gltf) => {
    let skinned: THREE.SkinnedMesh | null = null;
    gltf.scene.traverse((c) => {
      const m = c as THREE.SkinnedMesh;
      if (m.isSkinnedMesh && !skinned) skinned = m;
    });
    if (!skinned) {
      console.log('GLBERR no SkinnedMesh in', preRigged);
      return;
    }
    const sm = skinned as THREE.SkinnedMesh;
    // 走真实游戏路径：与 assets.ts 完全一致的构建方式 + poseHumanRig
    const hum = humanBonesFromSkeleton(sm.skeleton);
    console.log('GLBOK bones', sm.skeleton.bones.length, 'verts', sm.geometry.getAttribute('position').count);

    gltf.scene.updateMatrixWorld(true);
    scene.add(gltf.scene);

    const preset = PRESETS[poseName] ?? PRESETS.rest;
    const actDur = 0.5;
    const applyPose = () => {
      if (poseName === 'bind') {
        for (const bone of hum.all) {
          bone.quaternion.copy(bone.userData.restQ as THREE.Quaternion);
          bone.position.copy(bone.userData.restP as THREE.Vector3);
        }
      } else {
        poseHumanRig(hum, {
          action: preset.action,
          actT: preset.prog * actDur,
          actDur,
          time: q.get('t') ? Number(q.get('t')) : 0,
          charId: 'girl',
          comboIndex: preset.combo ?? 1,
          skill: preset.skill ?? '',
          alive: poseName !== 'dead',
          isSub: false,
        });
      }
      sm.updateMatrixWorld(true);
      console.log(
        'POSEW',
        poseName,
        'handR',
        hum.handR.getWorldPosition(new THREE.Vector3()).toArray().map((v) => v.toFixed(2)).join(','),
        'footR',
        hum.footR.getWorldPosition(new THREE.Vector3()).toArray().map((v) => v.toFixed(2)).join(','),
      );
    };
    APPLY.pose = applyPose;
    applyPose();

    if (q.get('bones2') === '1') {
      const names = sm.skeleton.bones.map((b) => b.name);
      const dup = names.filter((n, i) => names.indexOf(n) !== i);
      console.log('BONES2 count', names.length, 'dup', JSON.stringify(dup));
      console.log('BONES2 order', names.join(','));
      const idx = (n: string) => names.indexOf(n);
      const wpos = (n: string) => sm.skeleton.bones[idx(n)].getWorldPosition(new THREE.Vector3()).toArray().map((v) => v.toFixed(2)).join(',');
      console.log('BONES2 world upLegL', wpos('LeftUpLeg'), 'LeftLeg', wpos('LeftLeg'), 'LeftArm', wpos('LeftArm'), 'RightArm', wpos('RightArm'));
      // 左腿顶点实际引用了哪些索引
      const posAttr3 = sm.geometry.getAttribute('position');
      const si3 = sm.geometry.getAttribute('skinIndex');
      const sw3 = sm.geometry.getAttribute('skinWeight');
      const cnt = new Map<number, number>();
      for (let v = 0; v < posAttr3.count; v += 1) {
        if (posAttr3.getX(v) < 0.02 || posAttr3.getY(v) > 0.45) continue;
        for (let k = 0; k < 4; k += 1) if (sw3.getComponent(v, k) > 0.3) cnt.set(si3.getComponent(v, k), (cnt.get(si3.getComponent(v, k)) ?? 0) + 1);
      }
      console.log('BONES2 左腿区高权重索引分布', [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([i, c]) => `${i}:${names[i]}=${c}`).join(' '));
    }

    if (q.get('boneq') === '1') {
      const rep = ['upperArmL', 'upperArmR', 'foreArmL', 'foreArmR', 'upLegL', 'upLegR'];
      const out: string[] = [];
      for (const k of rep) {
        const bn = (hum as unknown as Record<string, THREE.Bone>)[k];
        const rq = bn.userData.restQ as THREE.Quaternion;
        const ch = Math.abs(bn.quaternion.dot(rq)) < 0.9999;
        out.push(
          `${k}:${ch ? 'CHANGED' : 'same'} q=${[bn.quaternion.x, bn.quaternion.y, bn.quaternion.z, bn.quaternion.w].map((v) => v.toFixed(2)).join(',')} rest=${[rq.x, rq.y, rq.z, rq.w].map((v) => v.toFixed(2)).join(',')} hasPP=${bn.userData.parentRestWorldQ ? 'y' : 'n'} hasP=${bn.userData.restWorldQ ? 'y' : 'n'}`,
        );
      }
      console.log('BONEQ', poseName, out.join(' || '));
    }

    if (q.get('armcheck') === '1') {
      // 按主导骨分组，统计每组顶点在当前姿态下的平均位移（相对绑定位置）
      scene.updateMatrixWorld(true); // 关键：否则 getVertexPosition 用的是过期骨骼矩阵
      const posAttr2 = sm.geometry.getAttribute('position');
      const si2 = sm.geometry.getAttribute('skinIndex');
      const sw2 = sm.geometry.getAttribute('skinWeight');
      const groups = new Map<string, { n: number; sum: THREE.Vector3 }>();
      const a2 = new THREE.Vector3();
      for (let v = 0; v < posAttr2.count; v += 1) {
        let best = 0;
        for (let k = 1; k < 4; k += 1) if (sw2.getComponent(v, k) > sw2.getComponent(v, best)) best = k;
        const nm = sm.skeleton.bones[si2.getComponent(v, best)]?.name ?? '?';
        a2.fromBufferAttribute(posAttr2, v);
        sm.getVertexPosition(v, a2);
        const g = groups.get(nm) ?? { n: 0, sum: new THREE.Vector3() };
        g.n += 1;
        g.sum.add(a2);
        groups.set(nm, g);
      }
      const lines: string[] = [];
      for (const [nm, g] of [...groups.entries()].sort((x, y) => y[1].n - x[1].n)) {
        lines.push(`${nm}:${g.n}@${(g.sum.x / g.n).toFixed(2)},${(g.sum.y / g.n).toFixed(2)},${(g.sum.z / g.n).toFixed(2)}`);
      }
      console.log('ARMCHECK', poseName, lines.join(' | '));
      // 右袖子包围盒内的顶点：平均蒙皮位置（用来精确比较 bind 与各姿态）
      const box = (x0: number, x1: number, y0: number, y1: number) => {
        let n = 0;
        const sum = new THREE.Vector3();
        for (let v = 0; v < posAttr2.count; v += 1) {
          const x = posAttr2.getX(v);
          const y = posAttr2.getY(v);
          if (x < x0 || x > x1 || y < y0 || y > y1) continue;
          sm.getVertexPosition(v, a2);
          n += 1;
          sum.add(a2);
        }
        return n ? `${n}@${(sum.x / n).toFixed(3)},${(sum.y / n).toFixed(3)},${(sum.z / n).toFixed(3)}` : 'none';
      };
      console.log('SLEEVE', poseName, 'R外袖', box(-0.24, -0.16, 0.45, 0.75), 'R小臂', box(-0.16, -0.10, 0.45, 0.62), 'R手', box(-0.20, -0.10, 0.36, 0.46));
    }

    if (q.get('diag') === '1') {
      const posAttr = sm.geometry.getAttribute('position');
      const si = sm.geometry.getAttribute('skinIndex');
      const sw = sm.geometry.getAttribute('skinWeight');
      const idx = sm.geometry.getIndex()!;
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const nameOf = (i: number) => sm.skeleton.bones[i]?.name ?? String(i);
      let maxR = 0;
      let over3 = 0;
      for (let i = 0; i < idx.count; i += 3) {
        for (let e = 0; e < 3; e += 1) {
          const v0 = idx.getX(i + e);
          const v1 = idx.getX(i + ((e + 1) % 3));
          a.fromBufferAttribute(posAttr, v0);
          b.fromBufferAttribute(posAttr, v1);
          const l0 = a.distanceTo(b);
          if (l0 < 0.003) continue;
          sm.getVertexPosition(v0, a);
          sm.getVertexPosition(v1, b);
          const ratio = a.distanceTo(b) / l0;
          if (ratio > maxR) maxR = ratio;
          if (ratio > 3) over3 += 1;
        }
      }
      console.log('DIAG stretch max', maxR.toFixed(2), 'edges>3x', over3);
      // 手臂骨权重是否泄漏到躯干/裤腿：统计「手臂链占比」与位置的交叉
      const armNames = new Set(['LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand']);
      const armIdx = new Set<number>();
      sm.skeleton.bones.forEach((bn, i) => {
        if (armNames.has(bn.name)) armIdx.add(i);
      });
      let leak = 0;
      let total = 0;
      for (let v = 0; v < posAttr.count; v += 1) {
        let aw = 0;
        for (let k = 0; k < 4; k += 1) if (armIdx.has(si.getComponent(v, k))) aw += sw.getComponent(v, k);
        if (aw <= 0.05) continue;
        total += 1;
        // 躯干中线附近（|x| < 0.06）不该有手臂权重
        if (Math.abs(posAttr.getX(v)) < 0.06) leak += 1;
      }
      console.log('DIAG armWeighted', total, 'leakToCenter', leak);
    }

    // 相机与渲染（与 else 分支同一套参数）
    const halfH = 0.95;
    const halfW = halfH * (W / H);
    const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 40);
    const rad = (azimuth * Math.PI) / 180;
    cam.position.set(Math.sin(rad) * 6, 0.9, Math.cos(rad) * 6);
    cam.up.set(0, 1, 0);
    cam.lookAt(0, 0.85, 0);
    cam.updateProjectionMatrix();
    sm.frustumCulled = false;
    // 持续渲染：确保骨骼矩阵与骨架纹理每帧都刷新（单次渲染可能用到过期的 boneMatrices）
    let frames = 0;
    const loop = () => {
      sm.skeleton.update();
      renderer.render(scene, cam);
      frames += 1;
      if (frames === 3) (window as unknown as { __ready?: boolean }).__ready = true;
      requestAnimationFrame(loop);
    };
    loop();
    console.log('probe ready glb', preRigged, poseName);
    (window as unknown as { __ready?: boolean }).__ready = true;
  });
} else {
const loader = new GLTFLoader();
loader.load('/assets/models/mobile_street_girl.glb', (gltf) => {
  let src: THREE.Mesh | null = null;
  gltf.scene.traverse((c) => {
    const m = c as THREE.Mesh;
    if (m.isMesh && !src) src = m;
  });
  if (!src) throw new Error('no mesh');
  const mesh = src as THREE.Mesh;
  const material = (mesh.material as THREE.Material).clone();

  let dbg: RigDebugInfo | null = null;
  setRigDebugSink((d) => {
    dbg = d;
  });

  const legacy = q.get('rig') === 'legacy';
  if (q.get('chainpow')) setChainPow(Number(q.get('chainpow')));
  if (q.get('lockhoodie')) setLockHoodie(q.get('lockhoodie') === '1');
  const legacyResult = legacy ? buildAutoRig(mesh, 'girl', material) : null;
  const smoothParam = q.get('smooth');
  const humanResult = legacy ? null : buildHumanRig(mesh, material, smoothParam ? Number(smoothParam) : undefined);
  const skinned = (legacyResult ?? humanResult)!.skinned;
  const bones = (humanResult?.bones ?? null) as HumanBones;
  skinned.position.copy(mesh.position);
  skinned.rotation.copy(mesh.rotation);
  skinned.scale.copy(mesh.scale);
  const parent = mesh.parent ?? gltf.scene;
  parent.add(skinned);
  parent.remove(mesh);
  parent.updateMatrixWorld(true);
  scene.add(parent);


  if (q.get('mask') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const nb = d.keys.length;
    const segOf = (k: string) => d.segs[d.keys.indexOf(k)];
    const nearest = (pt: number[]) => {
      let best = -1;
      let bd = Infinity;
      for (let i = 0; i < d.uniqCount; i += 1) {
        const dd = (d.ux[i] - pt[0]) ** 2 + (d.uy[i] - pt[1]) ** 2 + (d.uz[i] - pt[2]) ** 2;
        if (dd < bd) {
          bd = dd;
          best = i;
        }
      }
      return best;
    };
    const flood = (seeds: number[]) => {
      const dist = new Float32Array(d.uniqCount).fill(Infinity);
      const heapD: number[] = [];
      const heapV: number[] = [];
      const push = (dv: number, v: number) => {
        let i = heapD.length;
        heapD.push(dv);
        heapV.push(v);
        while (i > 0) {
          const p = (i - 1) >> 1;
          if (heapD[p] <= heapD[i]) break;
          [heapD[p], heapD[i]] = [heapD[i], heapD[p]];
          [heapV[p], heapV[i]] = [heapV[i], heapV[p]];
          i = p;
        }
      };
      const pop = () => {
        const dv = heapD[0];
        const v = heapV[0];
        const ld = heapD.pop()!;
        const lv = heapV.pop()!;
        if (heapD.length) {
          heapD[0] = ld;
          heapV[0] = lv;
          let i = 0;
          for (;;) {
            const l = i * 2 + 1;
            const r = l + 1;
            let m = i;
            if (l < heapD.length && heapD[l] < heapD[m]) m = l;
            if (r < heapD.length && heapD[r] < heapD[m]) m = r;
            if (m === i) break;
            [heapD[m], heapD[i]] = [heapD[i], heapD[m]];
            [heapV[m], heapV[i]] = [heapV[i], heapV[m]];
            i = m;
          }
        }
        return { dv, v };
      };
      for (const sd of seeds) {
        dist[sd] = 0;
        push(0, sd);
      }
      while (heapD.length) {
        const { dv, v } = pop();
        if (dv > dist[v]) continue;
        for (let k = d.adj.start[v]; k < d.adj.start[v + 1]; k += 1) {
          const n = d.adj.list[k];
          const nd = dv + d.adj.weight[k];
          if (nd < dist[n]) {
            dist[n] = nd;
            push(nd, n);
          }
        }
      }
      return dist;
    };

    const tipL = nearest(segOf('handL').b);
    const tipR = nearest(segOf('handR').b);
    const chest = nearest(segOf('spine2').a);
    const dL = flood([tipL]);
    const dR = flood([tipR]);
    const dC = flood([chest]);

    const lenOf = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const armLen = lenOf(segOf('upperArmL').a, segOf('handL').b);
    const limit = armLen * 1.15;

    const armIdx: number[] = [];
    d.keys.forEach((k, i) => {
      if (k.endsWith('ArmL') || k.endsWith('ArmR') || k.startsWith('hand') || k.startsWith('shoulder')) armIdx.push(i);
    });

    let inMask = 0;
    let leakCenter = 0;
    let armWeightedOutside = 0;
    let armWeightedOutsideLow = 0;
    let minYIn = Infinity;
    let maxYIn = -Infinity;
    const outsideSamples: string[] = [];
    for (let i = 0; i < d.uniqCount; i += 1) {
      const dl = dL[i];
      const dr = dR[i];
      const inside = dl < limit || dr < limit;
      let aw = 0;
      for (const b of armIdx) aw += d.raw[i * nb + b];
      if (inside) {
        inMask += 1;
        if (d.uy[i] < minYIn) minYIn = d.uy[i];
        if (d.uy[i] > maxYIn) maxYIn = d.uy[i];
        if (Math.abs(d.ux[i] - d.cx) < 0.06 * d.s) leakCenter += 1;
      } else if (aw > 0.15) {
        armWeightedOutside += 1;
        if (d.uy[i] < d.minY + 0.55 * d.s) armWeightedOutsideLow += 1;
        if (outsideSamples.length < 8) {
          outsideSamples.push(
            `y=${((d.uy[i] - d.minY) / d.s).toFixed(3)} x=${((d.ux[i] - d.cx) / d.s).toFixed(3)} dTipL=${(dl / d.s).toFixed(3)} dChest=${(dC[i] / d.s).toFixed(3)} aw=${aw.toFixed(2)}`,
          );
        }
      }
    }
    console.log('MASK uniq', d.uniqCount, 'armLen/H', (armLen / d.s).toFixed(3), 'limit/H', (limit / d.s).toFixed(3));
    console.log('MASK inMask', inMask, 'leakToCenterline', leakCenter, 'yRange/H', ((minYIn - d.minY) / d.s).toFixed(3), ((maxYIn - d.minY) / d.s).toFixed(3));
    console.log('MASK armWeightedOutsideMask', armWeightedOutside, 'ofWhichBelowHip', armWeightedOutsideLow);
    for (const sm of outsideSamples) console.log('MASK sample', sm);

    // 上色：左臂红 / 右臂蓝 / 躯干灰 / 「有手臂权重但在掩码外」黄
    const col = new Float32Array(d.rep.length * 3);
    for (let i = 0; i < d.rep.length; i += 1) {
      const u = d.rep[i];
      let aw = 0;
      for (const b of armIdx) aw += d.raw[u * nb + b];
      const insideL = dL[u] < limit;
      const insideR = dR[u] < limit;
      let c = 0x8a8f98;
      if (insideL) c = 0xff4d4d;
      else if (insideR) c = 0x4d7dff;
      else if (aw > 0.15) c = 0xffe14d;
      const cc = new THREE.Color(c);
      col[i * 3] = cc.r;
      col[i * 3 + 1] = cc.g;
      col[i * 3 + 2] = cc.b;
    }
    skinned.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    skinned.material = new THREE.MeshBasicMaterial({ vertexColors: true });
  }


  if (q.get('path') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const geo = skinned.geometry;
    const idx = geo.getIndex()!.array;
    const posAttr = geo.getAttribute('position');
    const norAttr = geo.getAttribute('normal');

    // 1) 每个唯一位置上，被合并的原始顶点法线是否互相打架（说明两块不同表面在此重合）
    const merged = new Map<number, number[]>();
    for (let i = 0; i < d.rep.length; i += 1) {
      const u = d.rep[i];
      let arr = merged.get(u);
      if (!arr) {
        arr = [];
        merged.set(u, arr);
      }
      arr.push(i);
    }
    let clash = 0;
    const clashSamples: string[] = [];
    for (const [u, list] of merged) {
      if (list.length < 2) continue;
      let minDot = 1;
      for (let a = 0; a < list.length; a += 1) {
        for (let b = a + 1; b < list.length; b += 1) {
          const na = list[a];
          const nb2 = list[b];
          const dot =
            norAttr.getX(na) * norAttr.getX(nb2) +
            norAttr.getY(na) * norAttr.getY(nb2) +
            norAttr.getZ(na) * norAttr.getZ(nb2);
          if (dot < minDot) minDot = dot;
        }
      }
      if (minDot < -0.2) {
        clash += 1;
        if (clashSamples.length < 10) {
          clashSamples.push(
            `y=${((d.uy[u] - d.minY) / d.s).toFixed(3)} x=${((d.ux[u] - d.cx) / d.s).toFixed(3)} z=${((d.uz[u] - d.cz) / d.s).toFixed(3)} merged=${list.length} minDot=${minDot.toFixed(2)}`,
          );
        }
      }
    }
    console.log('PATH mergeClash', clash, 'of', d.uniqCount);
    for (const c of clashSamples) console.log('PATH clash', c);

    // 2) 从左指尖到左脚踝的最短表面路径，逐步打印
    const segOf = (k: string) => d.segs[d.keys.indexOf(k)];
    const nearest = (pt: number[]) => {
      let best = -1;
      let bd = Infinity;
      for (let i = 0; i < d.uniqCount; i += 1) {
        const dd = (d.ux[i] - pt[0]) ** 2 + (d.uy[i] - pt[1]) ** 2 + (d.uz[i] - pt[2]) ** 2;
        if (dd < bd) {
          bd = dd;
          best = i;
        }
      }
      return best;
    };
    const tip = nearest(segOf('handL').b);
    const target = nearest(segOf('footL').a);
    const dist = new Float32Array(d.uniqCount).fill(Infinity);
    const parent = new Int32Array(d.uniqCount).fill(-1);
    const queue: number[] = [tip];
    dist[tip] = 0;
    // 简单的 Dijkstra（规模小，够用）
    const done = new Uint8Array(d.uniqCount);
    for (;;) {
      let v = -1;
      let bd = Infinity;
      for (let i = 0; i < d.uniqCount; i += 1) {
        if (!done[i] && dist[i] < bd) {
          bd = dist[i];
          v = i;
        }
      }
      if (v < 0 || v === target) break;
      done[v] = 1;
      for (let k = d.adj.start[v]; k < d.adj.start[v + 1]; k += 1) {
        const n = d.adj.list[k];
        const nd = dist[v] + d.adj.weight[k];
        if (nd < dist[n]) {
          dist[n] = nd;
          parent[n] = v;
        }
      }
    }
    const path: number[] = [];
    for (let v = target; v >= 0; v = parent[v]) path.push(v);
    path.reverse();
    console.log('PATH tip->ankle len', path.length, 'dist/H', (dist[target] / d.s).toFixed(3));
    let prev = -1;
    for (let i = 0; i < path.length; i += 1) {
      const u = path[i];
      const edge = prev >= 0 ? Math.hypot(d.ux[u] - d.ux[prev], d.uy[u] - d.uy[prev], d.uz[u] - d.uz[prev]) : 0;
      if (true) {
        console.log(
          'PATH step',
          i,
          `y=${((d.uy[u] - d.minY) / d.s).toFixed(3)}`,
          `x=${((d.ux[u] - d.cx) / d.s).toFixed(3)}`,
          `z=${((d.uz[u] - d.cz) / d.s).toFixed(3)}`,
          `edge=${(edge / d.s).toFixed(4)}`,
          `cum=${(dist[u] / d.s).toFixed(3)}`,
          `merged=${merged.get(u)!.length}`,
        );
      }
      prev = u;
    }
  }


  if (q.get('arm') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const geo = skinned.geometry;
    const bb = geo.boundingBox!;
    console.log('ARM bbox local', JSON.stringify({ min: bb.min.toArray().map((v) => +v.toFixed(3)), max: bb.max.toArray().map((v) => +v.toFixed(3)) }));
    console.log('ARM rig frame', JSON.stringify({ s: +d.s.toFixed(3), minY: +d.minY.toFixed(3), cx: +d.cx.toFixed(3), cz: +d.cz.toFixed(3) }));
    const mw = skinned.matrixWorld.elements;
    console.log('ARM matrixWorld', [0, 1, 2, 4, 5, 6, 8, 9, 10, 12, 13, 14].map((i) => +mw[i].toFixed(3)).join(','));
    const bonePos = (k: keyof HumanBones) => {
      const v = new THREE.Vector3();
      (bones[k] as THREE.Bone).getWorldPosition(v);
      return [v.x, v.y, v.z].map((n) => +n.toFixed(3)).join(',');
    };
    console.log('ARM bone world', ['shoulderL', 'upperArmL', 'foreArmL', 'handL', 'hips', 'upLegL', 'legL', 'footL'].map((k) => `${k}=${bonePos(k as keyof HumanBones)}`).join(' | '));

    const segOf = (k: string) => d.segs[d.keys.indexOf(k)];
    const sh = segOf('upperArmL').a;
    for (const side of [1, -1]) {
      const shX = d.cx + side * (sh[0] - d.cx);
      // 候选：明显突出于躯干之外、且在腰到肩之间
      const cand: number[] = [];
      for (let i = 0; i < d.uniqCount; i += 1) {
        const lx = (d.ux[i] - d.cx) * side;
        const ly = (d.uy[i] - d.minY) / d.s;
        if (lx > 0.09 && ly > 0.38 && ly < 0.88) cand.push(i);
      }
      // 手部最远端：离肩最远的候选点
      let tip = -1;
      let best = -1;
      for (const i of cand) {
        const dd = Math.hypot(d.ux[i] - shX, d.uy[i] - sh[1], d.uz[i] - sh[2]);
        if (dd > best) {
          best = dd;
          tip = i;
        }
      }
      console.log(
        'ARM side',
        side,
        'cand',
        cand.length,
        'tip',
        `x=${((d.ux[tip] - d.cx) / d.s * side).toFixed(3)} y=${((d.uy[tip] - d.minY) / d.s).toFixed(3)} z=${((d.uz[tip] - d.cz) / d.s).toFixed(3)}`,
        'tipToShoulder/H',
        (best / d.s).toFixed(3),
      );

      // 从指尖沿表面泛洪，按环取质心 → 手臂中轴
      const dist = new Float32Array(d.uniqCount).fill(Infinity);
      const heapD: number[] = [0];
      const heapV: number[] = [tip];
      dist[tip] = 0;
      while (heapD.length) {
        let mi = 0;
        for (let i = 1; i < heapD.length; i += 1) if (heapD[i] < heapD[mi]) mi = i;
        const dv = heapD[mi];
        const v = heapV[mi];
        heapD[mi] = heapD[heapD.length - 1];
        heapV[mi] = heapV[heapV.length - 1];
        heapD.pop();
        heapV.pop();
        if (dv > dist[v]) continue;
        for (let k = d.adj.start[v]; k < d.adj.start[v + 1]; k += 1) {
          const n = d.adj.list[k];
          const nd = dv + d.adj.weight[k];
          if (nd < dist[n]) {
            dist[n] = nd;
            heapD.push(nd);
            heapV.push(n);
          }
        }
      }
      const step = 0.02 * d.s;
      const line: string[] = [];
      for (let r = 0; r < 0.6 * d.s; r += step) {
        let n = 0;
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const i of cand) {
          if (dist[i] >= r && dist[i] < r + step) {
            n += 1;
            sx += d.ux[i];
            sy += d.uy[i];
            sz += d.uz[i];
          }
        }
        if (n === 0) continue;
        line.push(
          `${(r / d.s).toFixed(2)}:(${(sx / n - d.cx) / d.s * side},${(sy / n - d.minY) / d.s},${(sz / n - d.cz) / d.s})n${n}`,
        );
      }
      console.log('ARM axis side', side, line.join(' '));
    }
  }


  if (q.get('color') === '1') {
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const map = mat.map;
    const geo0 = skinned.geometry;
    const uvAttr = geo0.getAttribute('uv');
    console.log('COLOR map?', !!map, 'uv?', !!uvAttr, 'img', map ? `${(map.image as HTMLImageElement).width}x${(map.image as HTMLImageElement).height}` : 'none');
    if (map && uvAttr && dbg) {
      const d = dbg as RigDebugInfo;
      const img = map.image as HTMLImageElement;
      const cv = document.createElement('canvas');
      cv.width = img.width;
      cv.height = img.height;
      const ctx = cv.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(0, 0, cv.width, cv.height).data;

      const rgb2hsv = (r0: number, g0: number, b0: number) => {
        const r = r0 / 255;
        const g = g0 / 255;
        const b = b0 / 255;
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const v = mx;
        const dl = mx - mn;
        const sat = mx === 0 ? 0 : dl / mx;
        let h = 0;
        if (dl > 0) {
          if (mx === r) h = ((g - b) / dl) % 6;
          else if (mx === g) h = (b - r) / dl + 2;
          else h = (r - g) / dl + 4;
          h *= 60;
          if (h < 0) h += 360;
        }
        return [h, sat, v];
      };

      // 每个表面单元取其第一个原始顶点的颜色
      const unitColor = new Float32Array(d.uniqCount * 3);
      const filled = new Uint8Array(d.uniqCount);
      for (let i = 0; i < d.rep.length; i += 1) {
        const u = d.rep[i];
        if (filled[u]) continue;
        filled[u] = 1;
        const uu = uvAttr.getX(i);
        const vv = uvAttr.getY(i);
        const x = Math.min(cv.width - 1, Math.max(0, Math.round(uu * cv.width)));
        const y = Math.min(cv.height - 1, Math.max(0, Math.round(vv * cv.height)));
        const o = (y * cv.width + x) * 4;
        unitColor[u * 3] = px[o];
        unitColor[u * 3 + 1] = px[o + 1];
        unitColor[u * 3 + 2] = px[o + 2];
      }

      const buckets = new Map<string, { n: number; sx: number; sy: number; sz: number; minY: number; maxY: number; minX: number; maxX: number; sv: number; ss: number; lateral: number }>();
      for (let u = 0; u < d.uniqCount; u += 1) {
        const [h, sat, v] = rgb2hsv(unitColor[u * 3], unitColor[u * 3 + 1], unitColor[u * 3 + 2]);
        const hb = Math.floor(h / 15) * 15;
        const vb = v < 0.3 ? 'dark' : v < 0.65 ? 'mid' : 'bright';
        const sb = sat < 0.15 ? 'gray' : sat < 0.45 ? 'soft' : 'vivid';
        const key = `h${hb}+${sb}+${vb}`;
        let bk = buckets.get(key);
        if (!bk) {
          bk = { n: 0, sx: 0, sy: 0, sz: 0, minY: Infinity, maxY: -Infinity, minX: Infinity, maxX: -Infinity, sv: 0, ss: 0, lateral: 0 };
          buckets.set(key, bk);
        }
        const nx = (d.ux[u] - d.cx) / d.s;
        const ny = (d.uy[u] - d.minY) / d.s;
        const nz = (d.uz[u] - d.cz) / d.s;
        bk.n += 1;
        if (nx > 0.09) bk.lateral += 1;
        bk.sx += nx;
        bk.sy += ny;
        bk.sz += nz;
        bk.sv += v;
        bk.ss += sat;
        if (ny < bk.minY) bk.minY = ny;
        if (ny > bk.maxY) bk.maxY = ny;
        if (nx < bk.minX) bk.minX = nx;
        if (nx > bk.maxX) bk.maxX = nx;
      }
      const rows = [...buckets.entries()].filter(([, b]) => b.n >= 25).sort((a, b) => b[1].n - a[1].n);
      for (const [k, b] of rows) {
        console.log(
          'COLOR',
          k.padEnd(18),
          `n=${String(b.n).padStart(4)}`,
          `x=${(b.sx / b.n).toFixed(2)}[${b.minX.toFixed(2)},${b.maxX.toFixed(2)}]`,
          `y=${(b.sy / b.n).toFixed(2)}[${b.minY.toFixed(2)},${b.maxY.toFixed(2)}]`,
          `z=${(b.sz / b.n).toFixed(2)}`,
          `sat=${(b.ss / b.n).toFixed(2)} val=${(b.sv / b.n).toFixed(2)}`,
          `leftLateral=${((b.lateral / b.n) * 100).toFixed(0)}%`,
        );
      }
    }
  }


  if (q.get('part') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const g2 = skinned.geometry;
    const si = g2.getAttribute('skinIndex');
    const sw = g2.getAttribute('skinWeight');
    const names = bones.all.map((b) => b.name);
    const armSet = new Set<number>();
    names.forEach((n, i) => {
      if (/Arm|Hand|Shoulder/.test(n)) armSet.add(i);
    });
    const col = new Float32Array(d.rep.length * 3);
    let bagVerts = 0;
    const armUnits = new Set<number>();
    const bagUnits = new Set<number>();
    for (let i = 0; i < d.rep.length; i += 1) {
      const u = d.rep[i];
      let aw = 0;
      for (let k = 0; k < 4; k += 1) {
        if (armSet.has(si.getComponent(i, k))) aw += sw.getComponent(i, k);
      }
      let c = 0x8a8f98;
      if (d.bag[u]) {
        c = 0xff2d2d;
        bagVerts += 1;
        bagUnits.add(u);
      } else if (aw > 0.3) {
        c = 0xffe14d;
        armUnits.add(u);
      }
      const cc = new THREE.Color(c);
      col[i * 3] = cc.r;
      col[i * 3 + 1] = cc.g;
      col[i * 3 + 2] = cc.b;
    }
    console.log('PART bagUnits', bagUnits.size, 'bagVerts', bagVerts, 'armWeightedUnits', armUnits.size, 'totalUnits', d.uniqCount);
    g2.setAttribute('color', new THREE.BufferAttribute(col, 3));
    skinned.material = new THREE.MeshBasicMaterial({ vertexColors: true });
  }


  if (q.get('flank') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const g2 = skinned.geometry;
    const si = g2.getAttribute('skinIndex');
    const sw = g2.getAttribute('skinWeight');
    const posAttr = g2.getAttribute('position');
    const nameOf = (i: number) => bones.all[i]?.name ?? `#${i}`;
    const zones: Record<string, { n: number; hist: Map<string, number> }> = {
      'flankR y.50-.65 x-.13..-.09': { n: 0, hist: new Map() },
      'flankL y.50-.65 x.09...13': { n: 0, hist: new Map() },
      'legR y.25-.40 x<-.03': { n: 0, hist: new Map() },
      'legL y.25-.40 x>.03': { n: 0, hist: new Map() },
      'chest y.65-.78 |x|<.09': { n: 0, hist: new Map() },
      'hipBand y.45-.55 |x|<.09': { n: 0, hist: new Map() },
    };
    for (let i = 0; i < d.rep.length; i += 1) {
      const x = posAttr.getX(i) / d.s;
      const y = (posAttr.getY(i) - d.minY) / d.s;
      let best = 0;
      let bw = -1;
      for (let k = 0; k < 4; k += 1) {
        const w = sw.getComponent(i, k);
        if (w > bw) {
          bw = w;
          best = si.getComponent(i, k);
        }
      }
      const key = nameOf(best);
      const add = (zn: string) => {
        const z = zones[zn];
        z.n += 1;
        z.hist.set(key, (z.hist.get(key) ?? 0) + 1);
      };
      if (y > 0.5 && y < 0.65 && x < -0.09 && x > -0.13) add('flankR y.50-.65 x-.13..-.09');
      if (y > 0.5 && y < 0.65 && x > 0.09 && x < 0.13) add('flankL y.50-.65 x.09...13');
      if (y > 0.25 && y < 0.4 && x < -0.03) add('legR y.25-.40 x<-.03');
      if (y > 0.25 && y < 0.4 && x > 0.03) add('legL y.25-.40 x>.03');
      if (y > 0.65 && y < 0.78 && Math.abs(x) < 0.09) add('chest y.65-.78 |x|<.09');
      if (y > 0.45 && y < 0.55 && Math.abs(x) < 0.09) add('hipBand y.45-.55 |x|<.09');
    }
    for (const [zn, z] of Object.entries(zones)) {
      const top = [...z.hist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      console.log('FLANK', zn.padEnd(28), `n=${String(z.n).padStart(4)}`, top.map(([k, v]) => `${k.replace('mixamorig:', '')}:${v}`).join(' '));
    }
  }


  if (q.get('census') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const g2 = skinned.geometry;
    const si = g2.getAttribute('skinIndex');
    const sw = g2.getAttribute('skinWeight');
    const posAttr = g2.getAttribute('position');
    const nameOf = (i: number) => (bones.all[i]?.name ?? `#${i}`).replace('mixamorig:', '');
    const armSet = new Set<number>();
    bones.all.forEach((b, i) => {
      if (/Arm|Hand|Shoulder/.test(b.name)) armSet.add(i);
    });
    // 腕线以下（y < 0.47H）却带手臂权重的顶点
    const rows = new Map<string, { n: number; minX: number; maxX: number; minY: number; maxY: number }>();
    let total = 0;
    for (let i = 0; i < d.rep.length; i += 1) {
      const x = posAttr.getX(i) / d.s;
      const y = (posAttr.getY(i) - d.minY) / d.s;
      if (y >= 0.47) continue;
      let aw = 0;
      let best = 0;
      let bw = -1;
      for (let k = 0; k < 4; k += 1) {
        const w = sw.getComponent(i, k);
        if (armSet.has(si.getComponent(i, k))) aw += w;
        if (w > bw) {
          bw = w;
          best = si.getComponent(i, k);
        }
      }
      if (aw < 0.3) continue;
      total += 1;
      const yb = (Math.floor(y / 0.05) * 0.05).toFixed(2);
      const key = `${nameOf(best)} @y${yb}`;
      let r = rows.get(key);
      if (!r) {
        r = { n: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
        rows.set(key, r);
      }
      r.n += 1;
      if (x < r.minX) r.minX = x;
      if (x > r.maxX) r.maxX = x;
      if (y < r.minY) r.minY = y;
      if (y > r.maxY) r.maxY = y;
    }
    console.log('CENSUS belowWrist armWeighted verts', total);
    for (const [k, r] of [...rows.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 14)) {
      console.log('CENSUS', k.padEnd(26), `n=${String(r.n).padStart(4)}`, `x[${r.minX.toFixed(2)},${r.maxX.toFixed(2)}]`, `y[${r.minY.toFixed(2)},${r.maxY.toFixed(2)}]`);
    }
  }


  if (q.get('slices') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    // 各高度层：躯干与手臂的横向剖面（只统计 x > 0 的左半身，排除挎包）
    for (let yb = 0.36; yb < 0.84; yb += 0.04) {
      const row: string[] = [];
      for (let xb = 0.02; xb < 0.2; xb += 0.01) {
        let n = 0;
        for (let i = 0; i < d.uniqCount; i += 1) {
          if (d.bag[i]) continue;
          const x = (d.ux[i] - d.cx) / d.s;
          const y = (d.uy[i] - d.minY) / d.s;
          if (x >= xb && x < xb + 0.01 && y >= yb && y < yb + 0.04) n += 1;
        }
        row.push(n === 0 ? '.' : n < 8 ? ':' : n < 25 ? 'o' : '#');
      }
      console.log('SLICE y', yb.toFixed(2), 'x0.02→0.20', row.join(''));
    }
  }


  if (q.get('uvsheet') === '1') {
    const g0 = skinned.geometry;
    const posAttr = g0.getAttribute('position');
    const uvAttr = g0.getAttribute('uv');
    const idx = g0.getIndex()!.array;
    const map = new Map<string, number>();
    const rep = new Uint32Array(posAttr.count);
    const ux: number[] = [];
    const uy: number[] = [];
    const uz: number[] = [];
    const uu: number[] = [];
    const vv: number[] = [];
    for (let i = 0; i < posAttr.count; i += 1) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      const u = uvAttr.getX(i);
      const v = uvAttr.getY(i);
      const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)},${Math.round(u * 2000)},${Math.round(v * 2000)}`;
      let id = map.get(key);
      if (id === undefined) {
        id = ux.length;
        map.set(key, id);
        ux.push(x);
        uy.push(y);
        uz.push(z);
        uu.push(u);
        vv.push(v);
      }
      rep[i] = id;
    }
    const n = ux.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i += 1) parent[i] = i;
    const find = (a: number): number => {
      while (parent[a] !== a) {
        parent[a] = parent[parent[a]];
        a = parent[a];
      }
      return a;
    };
    for (let i = 0; i < idx.length; i += 3) {
      const a = find(rep[idx[i]]);
      const b = find(rep[idx[i + 1]]);
      const c = find(rep[idx[i + 2]]);
      parent[b] = a;
      parent[find(c)] = a;
    }
    // 贴图取色
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const img = mat.map!.image as HTMLImageElement;
    const cv = document.createElement('canvas');
    cv.width = img.width;
    cv.height = img.height;
    const ctx = cv.getContext('2d')!;
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, cv.width, cv.height).data;

    const comps = new Map<number, { n: number; minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number; r: number; g: number; b: number; cnt: number }>();
    const s = 1.65;
    for (let u = 0; u < n; u += 1) {
      const root = find(u);
      let c = comps.get(root);
      if (!c) {
        c = { n: 0, minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, minZ: Infinity, maxZ: -Infinity, r: 0, g: 0, b: 0, cnt: 0 };
        comps.set(root, c);
      }
      c.n += 1;
      const nx = ux[u] / s;
      const ny = uy[u] / s;
      const nz = uz[u] / s;
      if (nx < c.minX) c.minX = nx;
      if (nx > c.maxX) c.maxX = nx;
      if (ny < c.minY) c.minY = ny;
      if (ny > c.maxY) c.maxY = ny;
      if (nz < c.minZ) c.minZ = nz;
      if (nz > c.maxZ) c.maxZ = nz;
      const x = Math.min(cv.width - 1, Math.max(0, Math.round(uu[u] * cv.width)));
      const y = Math.min(cv.height - 1, Math.max(0, Math.round(vv[u] * cv.height)));
      const o = (y * cv.width + x) * 4;
      c.r += px[o];
      c.g += px[o + 1];
      c.b += px[o + 2];
      c.cnt += 1;
    }
    const list = [...comps.values()].sort((a, b) => b.n - a.n);
    console.log('UVSHEET units', n, 'sheets', list.length);
    for (const c of list.slice(0, 16)) {
      console.log(
        'UVSHEET',
        `n=${String(c.n).padStart(4)}`,
        `x[${c.minX.toFixed(2)},${c.maxX.toFixed(2)}]`,
        `y[${c.minY.toFixed(2)},${c.maxY.toFixed(2)}]`,
        `z[${c.minZ.toFixed(2)},${c.maxZ.toFixed(2)}]`,
        `rgb(${Math.round(c.r / c.cnt)},${Math.round(c.g / c.cnt)},${Math.round(c.b / c.cnt)})`,
      );
    }
  }


  if (q.get('zone') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const g2 = skinned.geometry;
    const si = g2.getAttribute('skinIndex');
    const sw = g2.getAttribute('skinWeight');
    const nb = d.keys.length;
    const nameOf = (i: number) => (bones.all[i]?.name ?? `#${i}`).replace('mixamorig:', '');
    const idxOf = (k: string) => d.keys.indexOf(k);
    const seen = new Set<number>();
    let printed = 0;
    for (let i = 0; i < d.rep.length; i += 1) {
      const u = d.rep[i];
      if (seen.has(u)) continue;
      const x = (d.ux[u] - d.cx) / d.s;
      const y = (d.uy[u] - d.minY) / d.s;
      if (Math.abs(x) < 0.045 || Math.abs(x) > 0.075) continue;
      if (y < 0.475 || y > 0.525) continue;
      seen.add(u);
      if (printed >= 10) break;
      printed += 1;
      const ws: string[] = [];
      for (let k = 0; k < 4; k += 1) {
        const w = sw.getComponent(i, k);
        if (w > 0.01) ws.push(`${nameOf(si.getComponent(i, k))}:${w.toFixed(2)}`);
      }
      const gd = (k: string) => {
        const b = idxOf(k);
        if (b < 0) return 'n/a';
        const v = d.geoAll[u * nb + b];
        return v === Infinity ? 'inf' : (v / d.segs[b].r).toFixed(2);
      };
      console.log(
        'ZONE',
        `x=${x.toFixed(3)} y=${y.toFixed(3)} z=${((d.uz[u] - d.cz) / d.s).toFixed(3)}`,
        'w=', ws.join('|'),
        `geo/r foreArmR=${gd('foreArmR')} spine1=${gd('spine1')} hips=${gd('hips')} handR=${gd('handR')}`,
        'bag=', d.bag[u],
      );
    }
  }

  if (q.get('vcol') === '1') {
    // 按主影响骨上色：一眼看出某块面到底被哪根骨驱动
    const g2 = skinned.geometry;
    const sidx = g2.getAttribute('skinIndex');
    const swt = g2.getAttribute('skinWeight');
    const palette = [
      0xff5566, 0xffaa33, 0xffee55, 0x66dd55, 0x33ddcc, 0x4488ff, 0x9955ff, 0xff66cc, 0xffffff, 0x888888,
    ];
    const col = new Float32Array(sidx.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < sidx.count; i += 1) {
      let bi = 0;
      let bw = -1;
      for (let k = 0; k < 4; k += 1) {
        const w = swt.getComponent(i, k);
        if (w > bw) {
          bw = w;
          bi = sidx.getComponent(i, k);
        }
      }
      c.setHex(palette[bi % palette.length]);
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    g2.setAttribute('color', new THREE.BufferAttribute(col, 3));
    skinned.material = new THREE.MeshBasicMaterial({ vertexColors: true });
  }

  const preset = PRESETS[poseName] ?? PRESETS.rest;
  const actDur = 0.5;
  const applyPose = () => {
    // pose=bind：所有关节归零、髋部回到绑定高度 —— 用来判定「绑定姿态本身是否干净」
    if (poseName === 'bind') {
      for (const bone of bones.all) bone.rotation.set(0, 0, 0);
      bones.hips.position.y = bones.hips.userData.restY as number;
      bones.hips.position.z = 0;
      skinned.updateMatrixWorld(true);
      return;
    }
    const input = {
      action: preset.action,
      actT: preset.prog * actDur,
      actDur,
      time: 0.35,
      charId: 'girl' as const,
      comboIndex: preset.combo ?? 1,
      skill: preset.skill ?? '',
      alive: poseName !== 'dead',
    };
    if (legacyResult) updateRigBones(legacyResult.bones, input);
    else poseHumanRig(bones, input);
    skinned.updateMatrixWorld(true);
  };
  applyPose();
  APPLY.reset = applyPose;

  if (q.get('skin') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    const mat0 = mesh.material as THREE.MeshStandardMaterial;
    const img0 = mat0.map!.image as HTMLImageElement;
    const cv0 = document.createElement('canvas');
    cv0.width = img0.width;
    cv0.height = img0.height;
    const ctx0 = cv0.getContext('2d')!;
    ctx0.drawImage(img0, 0, 0);
    const px0 = ctx0.getImageData(0, 0, cv0.width, cv0.height).data;
    const uvA = skinned.geometry.getAttribute('uv');
    const hsv = (r0: number, g0: number, b0: number) => {
      const r = r0 / 255, g = g0 / 255, b = b0 / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const v = mx, dl = mx - mn;
      const sat = mx === 0 ? 0 : dl / mx;
      let h = 0;
      if (dl > 0) {
        if (mx === r) h = ((g - b) / dl) % 6;
        else if (mx === g) h = (b - r) / dl + 2;
        else h = (r - g) / dl + 4;
        h *= 60;
        if (h < 0) h += 360;
      }
      return [h, sat, v];
    };
    const col = new Float32Array(d.rep.length * 3);
    const filled = new Uint8Array(d.uniqCount);
    let skinUnits = 0;
    const rows: string[] = [];
    const band = new Map<string, number>();
    for (let i = 0; i < d.rep.length; i += 1) {
      const u = d.rep[i];
      if (filled[u]) continue;
      filled[u] = 1;
      const x = Math.min(cv0.width - 1, Math.max(0, Math.round(uvA.getX(i) * cv0.width)));
      const y = Math.min(cv0.height - 1, Math.max(0, Math.round(uvA.getY(i) * cv0.height)));
      const o = (y * cv0.width + x) * 4;
      const [h, sat, v] = hsv(px0[o], px0[o + 1], px0[o + 2]);
      const isSkin = v > 0.62 && sat > 0.12 && sat < 0.6 && (h < 45 || h > 340);
      const ny = (d.uy[u] - d.minY) / d.s;
      const nx = (d.ux[u] - d.cx) / d.s;
      if (isSkin) {
        skinUnits += 1;
        const key = `y${(Math.floor(ny / 0.05) * 0.05).toFixed(2)} ${nx > 0 ? 'L' : 'R'}`;
        band.set(key, (band.get(key) ?? 0) + 1);
      }
      const c = isSkin ? 0x33ddff : 0x555a63;
      const cc = new THREE.Color(c);
      col[i * 3] = cc.r;
      col[i * 3 + 1] = cc.g;
      col[i * 3 + 2] = cc.b;
    }
    console.log('SKIN units', skinUnits, 'of', d.uniqCount);
    for (const [k, n] of [...band.entries()].sort()) console.log('SKIN band', k, n);
    skinned.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    skinned.material = new THREE.MeshBasicMaterial({ vertexColors: true });
    void rows;
  }

  if (q.get('comp') === '1' && dbg) {
    const d = dbg as RigDebugInfo;
    let rigidVerts = 0;
    for (let u = 0; u < d.uniqCount; u += 1) if (d.rigid[u]) rigidVerts += 1;
    console.log(
      'COMP compCount',
      d.compCount,
      'rigidComps',
      d.rigidCount,
      'rigidUnits',
      rigidVerts,
      'of',
      d.uniqCount,
      'bagUnits',
      d.bag.reduce((a: number, b: number) => a + b, 0),
    );
    // 刚体块内主导骨是否一致：若一块内各点权重被强制统一，跨块交界就是硬缝
    const nb2 = d.keys.length;
    const nameOf = (b: number) => (bones.all[b]?.name ?? `#${b}`).replace('mixamorig:', '');
    const g2 = skinned.geometry;
    const si = g2.getAttribute('skinIndex');
    const sw = g2.getAttribute('skinWeight');
    let hardSeam = 0;
    const idx = g2.getIndex()!.array;
    const dom = (vi: number) => {
      let bi = 0;
      let bw = -1;
      for (let k = 0; k < 4; k += 1) {
        const w = sw.getComponent(vi, k);
        if (w > bw) {
          bw = w;
          bi = si.getComponent(vi, k);
        }
      }
      return bi;
    };
    const seamSamples: string[] = [];
    for (let i = 0; i < idx.length; i += 3) {
      for (let e = 0; e < 3; e += 1) {
        const v0 = idx[i + e];
        const v1 = idx[i + ((e + 1) % 3)];
        const u0 = d.rep[v0];
        const u1 = d.rep[v1];
        if (d.rigid[u0] === d.rigid[u1]) continue;
        const b0 = dom(v0);
        const b1 = dom(v1);
        if (b0 !== b1) {
          hardSeam += 1;
          if (seamSamples.length < 8) {
            seamSamples.push(
              `y=${((d.uy[u0] - d.minY) / d.s).toFixed(3)} x=${((d.ux[u0] - d.cx) / d.s).toFixed(3)} ${nameOf(b0)}~${nameOf(b1)} rigid ${d.rigid[u0]}/${d.rigid[u1]}`,
            );
          }
        }
      }
    }
    console.log('COMP hardSeamEdges', hardSeam);
    for (const s2 of seamSamples) console.log('COMP seam', s2);
    void nb2;
  }

  if (q.get('diag') === '1') {
    const geo = skinned.geometry;
    const si = geo.getAttribute('skinIndex');
    const sw = geo.getAttribute('skinWeight');
    const posAttr = geo.getAttribute('position');
    const bonesAll = bones.all;
    const hist = new Map<string, number>();
    const pants = new Map<string, number>();
    const nameOf = (i: number) => bonesAll[i]?.name ?? `#${i}`;
    for (let i = 0; i < si.count; i += 1) {
      let best = 0;
      let bw = -1;
      for (let k = 0; k < 4; k += 1) {
        const w = sw.getComponent(i, k);
        if (w > bw) {
          bw = w;
          best = si.getComponent(i, k);
        }
      }
      hist.set(nameOf(best), (hist.get(nameOf(best)) ?? 0) + 1);
      const y = posAttr.getY(i);
      if (y > 0.2 * 1.65 && y < 0.55 * 1.65) {
        pants.set(nameOf(best), (pants.get(nameOf(best)) ?? 0) + 1);
      }
    }
    console.log('DIAG dominant', JSON.stringify([...hist.entries()].sort((a, b) => b[1] - a[1])));
    console.log('DIAG pants-band', JSON.stringify([...pants.entries()].sort((a, b) => b[1] - a[1])));

    // 边长拉伸比：变形后 / rest
    const idx = geo.getIndex()!.array;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const rest = (i: number, t: THREE.Vector3) => t.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
    const worst: { r: number; at: string; rest: string; v0: string; v1: string }[] = [];
    let maxR = 0;
    let over3 = 0;
    for (let i = 0; i < idx.length; i += 3) {
      for (let e = 0; e < 3; e += 1) {
        const v0 = idx[i + e];
        const v1 = idx[i + ((e + 1) % 3)];
        rest(v0, a);
        rest(v1, b);
        const l0 = a.distanceTo(b);
        skinned.getVertexPosition(v0, a);
        skinned.getVertexPosition(v1, b);
        const l1 = a.distanceTo(b);
        if (l0 < 0.003) continue; // 焊接残留的微边会把比值放大到无意义
        const ratio = l1 / l0;
        if (ratio > maxR) maxR = ratio;
        if (ratio > 3) over3 += 1;
        const top2 = (vi: number) => {
          const ws: [number, number][] = [];
          for (let k = 0; k < 4; k += 1) ws.push([si.getComponent(vi, k), sw.getComponent(vi, k)]);
          ws.sort((x, y) => y[1] - x[1]);
          return ws.filter((w) => w[1] > 0.01).slice(0, 3).map((w) => `${nameOf(w[0])}:${w[1].toFixed(2)}`).join('|');
        };
        worst.push({
          r: +ratio.toFixed(1),
          at: [a.x.toFixed(2), a.y.toFixed(2), a.z.toFixed(2)].join(','),
          rest: [posAttr.getX(v0).toFixed(2), posAttr.getY(v0).toFixed(2), posAttr.getZ(v0).toFixed(2)].join(','),
          v0: top2(v0),
          v1: top2(v1),
        });
        void 0;
      }
    }
    worst.sort((x, y) => y.r - x.r);
    console.log('DIAG stretch max', maxR.toFixed(2), 'edges>3x', over3);
    // 被拉伸 3 倍以上的边：按「两端主导骨 + 静止高度」归类，找出真正的重灾区
    const dom = (vi: number) => {
      let bi = 0;
      let bw = -1;
      for (let k = 0; k < 4; k += 1) {
        const w = sw.getComponent(vi, k);
        if (w > bw) {
          bw = w;
          bi = si.getComponent(vi, k);
        }
      }
      return nameOf(bi).replace('mixamorig:', '');
    };
    const hot = new Map<string, number>();
    for (let i = 0; i < idx.length; i += 3) {
      for (let e = 0; e < 3; e += 1) {
        const v0 = idx[i + e];
        const v1 = idx[i + ((e + 1) % 3)];
        rest(v0, a);
        rest(v1, b);
        const l0 = a.distanceTo(b);
        if (l0 < 0.003) continue;
        skinned.getVertexPosition(v0, a);
        skinned.getVertexPosition(v1, b);
        const ratio = b.distanceTo(a) / l0;
        if (ratio <= 3) continue;
        const pair = [dom(v0), dom(v1)].sort().join('~');
        const yb = (Math.floor(((posAttr.getY(v0) + posAttr.getY(v1)) / 2 / 1.65) / 0.05) * 0.05).toFixed(2);
        const xb = (Math.floor((Math.abs(posAttr.getX(v0) + posAttr.getX(v1)) / 2 / 1.65) / 0.03) * 0.03).toFixed(2);
        const key = `${pair} @y${yb} |x|${xb}`;
        hot.set(key, (hot.get(key) ?? 0) + 1);
      }
    }
    for (const [k, n] of [...hot.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
      console.log('DIAG hot', k.padEnd(42), String(n).padStart(4));
    }
    for (const w of worst) console.log('DIAG worst', JSON.stringify(w));

    // 重灾边的两端各是什么颜色？—— 判断「按服装颜色禁止跨链混合」是否可行
    {
      const mat1 = mesh.material as THREE.MeshStandardMaterial;
      const img1 = mat1.map!.image as HTMLImageElement;
      const cv1 = document.createElement('canvas');
      cv1.width = img1.width;
      cv1.height = img1.height;
      const ctx1 = cv1.getContext('2d')!;
      ctx1.drawImage(img1, 0, 0);
      const px1 = ctx1.getImageData(0, 0, cv1.width, cv1.height).data;
      const uvB = geo.getAttribute('uv');
      const cls = (vi: number) => {
        const x = Math.min(cv1.width - 1, Math.max(0, Math.round(uvB.getX(vi) * cv1.width)));
        const y = Math.min(cv1.height - 1, Math.max(0, Math.round(uvB.getY(vi) * cv1.height)));
        const o = (y * cv1.width + x) * 4;
        const r = px1[o] / 255, g = px1[o + 1] / 255, b = px1[o + 2] / 255;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        const v = mx, dl = mx - mn;
        const sat = mx === 0 ? 0 : dl / mx;
        let h = 0;
        if (dl > 0) {
          if (mx === r) h = ((g - b) / dl) % 6;
          else if (mx === g) h = (b - r) / dl + 2;
          else h = (r - g) / dl + 4;
          h *= 60;
          if (h < 0) h += 360;
        }
        const skin = v > 0.62 && sat > 0.12 && sat < 0.6 && (h < 45 || h > 340);
        const hoodie = h >= 40 && h <= 80 && sat > 0.4;
        const maroon = (h >= 320 || h <= 15) && sat > 0.5 && v < 0.4;
        return `${skin ? 'SKIN' : hoodie ? 'HOODIE' : maroon ? 'BAG' : v < 0.3 ? 'DARK' : 'other'}(h${h.toFixed(0)},s${sat.toFixed(2)},v${v.toFixed(2)})`;
      };
      const seen = new Set<string>();
      for (let i = 0; i < idx.length; i += 3) {
        for (let e = 0; e < 3; e += 1) {
          const v0 = idx[i + e];
          const v1 = idx[i + ((e + 1) % 3)];
          rest(v0, a);
          rest(v1, b);
          const l0 = a.distanceTo(b);
          if (l0 < 0.003) continue;
          skinned.getVertexPosition(v0, a);
          skinned.getVertexPosition(v1, b);
          if (b.distanceTo(a) / l0 <= 8) continue;
          const key = `${cls(v0)} | ${cls(v1)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (seen.size > 14) break;
          console.log('DIAG colorPair', key, `dom ${dom(v0)}~${dom(v1)}`);
        }
      }
    }
  }

  if (showBones) {
    const helper = new THREE.SkeletonHelper(skinned);
    (helper.material as THREE.LineBasicMaterial).linewidth = 2;
    helper.material = new THREE.MeshBasicMaterial({ color: 0x51ff9a, depthTest: false });
    scene.add(helper);
  }

  // 关节标记
  const jointKeys: (keyof Omit<HumanBones, 'all'>)[] = legacy ? [] : [
    'hips', 'spine2', 'neck', 'head',
    'upperArmL', 'foreArmL', 'handL', 'upperArmR', 'foreArmR', 'handR',
    'upLegL', 'legL', 'footL', 'upLegR', 'legR', 'footR',
  ];
  const dots = new THREE.Group();
  for (const k of jointKeys) {
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(0.013, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xff5555, depthTest: false }),
    );
    dot.userData.bone = bones[k];
    dots.add(dot);
  }
  scene.add(dots);
  const syncDots = () => {
    const v = new THREE.Vector3();
    dots.children.forEach((d) => {
      (d.userData.bone as THREE.Bone).getWorldPosition(v);
      d.position.copy(v);
    });
  };
  syncDots();

  const halfH = 0.95;
  const halfW = halfH * (W / H);
  const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 40);
  const rad = (azimuth * Math.PI) / 180;
  cam.position.set(Math.sin(rad) * 6, 0.9, Math.cos(rad) * 6);
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0.85, 0);
  cam.updateProjectionMatrix();
  renderer.render(scene, cam);
  syncDots();
  renderer.render(scene, cam);
  console.log('probe ready', poseName, view, showBones, W, H);
});
}
