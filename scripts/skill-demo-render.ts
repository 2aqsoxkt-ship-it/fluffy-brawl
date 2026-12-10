// Dev-only frame capture, never imported by the game bundle.
import * as THREE from 'three';
import { assets } from '../src/game/assets.js';
import { Battle } from '../src/game/battle.js';
import { TouchInput } from '../src/game/input.js';
import { Sfx } from '../src/game/sfx.js';
import { getStage } from '../src/shared/stages.js';
import type { PlayerBrief } from '../src/shared/types.js';
import type { SessionLike } from '../src/shared/protocol.js';
import { demoCases, planDemo, clipId } from './skill-demo-cases.ts';

const W = 640, H = 360, fps = 24;
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setSize(W, H, false);
renderer.setPixelRatio(1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const finalFrame = document.createElement('canvas');
finalFrame.width = W;
finalFrame.height = H;
document.body.append(finalFrame);
const ctx = finalFrame.getContext('2d')!;
const privateUI = document.createElement('div');
privateUI.style.display = 'none';
document.body.append(privateUI);

const mutedSfx = new Sfx();
mutedSfx.enabled = false;
const session = { id: 'p', name: '技能演示', sendInput() {} } as SessionLike;
const noop = () => {};
type Demo = ReturnType<typeof planDemo>;
type Replay = { scene: Battle; input: TouchInput; hud: HTMLElement; fx: HTMLElement; controls: HTMLElement; prev: number };
let current: Demo | null = null;
let replay: Replay | null = null;
let second = false;
let timelines: [number[], number[]] = [[], []];
const stage = getStage('harbor');
const cameraFocus = new THREE.Vector3();
const initial = new THREE.Vector3();

function endReplay() {
  if (!replay) return;
  replay.scene.dispose();
  replay.input.destroy();
  replay.hud.remove();
  replay.fx.remove();
  replay.controls.remove();
  replay = null;
}

function stageReplay(use: Demo['hit']) {
  endReplay();
  const hud = document.createElement('div'), fx = document.createElement('div'), controls = document.createElement('div');
  privateUI.append(hud, fx, controls);
  const input = new TouchInput(controls, noop);
  input.setEnabled(false);
  const roster: PlayerBrief[] = use.frames[0].players.map(p => ({
    id: p.id, name: p.name, charId: p.charId, bot: false, ready: true, online: true, loadout: p.loadout,
  }));
  const scene = new Battle(hud, fx, 'p', roster, session, mutedSfx,
    { onEnd: noop, onToast: noop, onExit: noop, onSettings: noop, getCameraEffects: () => false, getHaptics: () => false },
    input, stage);
  scene.resize(W, H);
  // No simulated hit/pose is fabricated. This capture-only hook takes the
  // current authoritative offline snapshot rather than network interpolation.
  const direct = scene as unknown as { updateViews(dt: number, now: number, exact?: boolean): void };
  const method = direct.updateViews.bind(scene);
  direct.updateViews = (dt, now) => method(dt, now, true);
  cameraFocus.set(0, 1, 0);
  initial.copy(cameraFocus);
  replay = { scene, input, hud, fx, controls, prev: -1 };
}

const statusLabel: Record<string, string> = {
  recovering: '缓慢回血', tracked: '已标记', silenced: '沉默', disarmed: '缴械',
  relayShield:'护盾生效', lightStep:'移速提升', controlWard:'控制保护',
  frozen: '冻结', poisoned: '中毒', slowed: '减速', rooted: '定身', invulnerable: '无敌',
};

function captionFor(d: Demo, clip: Demo['hit'], tick: number) {
  // Record visible, short CJK captions directly in the final frame so even
  // clients that do not expose text track controls see the explanation.
  const snapshot = clip.frames[tick];
  const hasCast = tick >= clip.startAt;
  const hero = d.hero + ' · ' + d.label;
  ctx.font = '700 24px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
  ctx.fillStyle = '#101924e8';
  ctx.fillRect(0, 0, W, 51);
  ctx.fillStyle = '#edf6ff';
  ctx.fillText(hero, 18, 33, 440);
  const pill = 'support' in d && d.support ? (clip.court === 'hit' ? '01  增益实录' : '02  使用时机') : (clip.court === 'hit' ? '01  命中实录' : '02  反制实录');
  ctx.font = '700 16px "Microsoft YaHei UI", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillStyle = clip.court === 'hit' ? '#a4f3ff' : '#ffdc9b';
  ctx.fillText(pill, W - 18, 32);
  ctx.textAlign = 'left';
  const status = [...new Set(snapshot.players.flatMap(p =>
    (p as typeof p & { statuses?: Array<{ id: string }> }).statuses?.map(s => statusLabel[s.id]).filter(Boolean) ?? []))].join(' · ');
  const line = !hasCast && tick < 9
    ? clip.court === 'hit' ? ('support' in d && d.support ? '观察施放前后的变化' : '看起手动作与实际效果') : d.defenseCaption
    : clip.court === 'hit' ? d.hitCaption : d.defenseCaption;
  ctx.fillStyle = '#101924f0';
  ctx.fillRect(0, H - 47, W, 47);
  ctx.font = '700 21px "Microsoft YaHei UI", sans-serif';
  ctx.fillStyle = '#eff7ff';
  ctx.fillText(line, 18, H - 17, status ? 410 : 604);
  if (status) {
    ctx.font = '700 15px "Microsoft YaHei UI", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#ffda96';
    ctx.fillText(status, W - 18, H - 17, 170);
    ctx.textAlign = 'left';
  }
}

function replayClock(clip: Demo['hit'], ultimate: boolean) {
  const samples: number[] = [];
  let tick = 0;
  while (tick < clip.frames.length) {
    samples.push(Math.floor(tick));
    // Slow down the verified movement window so brief starter/impact poses
    // read on a phone. No different physics ticks or replacement animations.
    const showStart = Math.max(0, clip.startAt - 3);
    const showEnd = ultimate ? clip.startAt + 8 : Math.min(clip.startAt + 21, Math.max(clip.startAt + 10, clip.keyAt + 2));
    tick += tick >= showStart && tick <= showEnd ? .65 : 30 / fps;
  }
  return samples;
}

function renderFrame(index: number): string {
  if (!current) throw Error('No recording is active');
  const firstFrames = timelines[0].length;
  const nextSection = index >= firstFrames;
  const clip = nextSection ? current.defense : current.hit;
  if (!replay || nextSection !== second) {
    stageReplay(clip);
    second = nextSection;
  }
  const r = replay!;
  const tick = timelines[nextSection ? 1 : 0][index - (nextSection ? firstFrames : 0)];
  while (r.prev < tick) r.scene.onSnapshot(clip.frames[++r.prev]);
  r.scene.update(1 / fps, performance.now() / 1000);
  const snapshot = clip.frames[tick];
  const actors = snapshot.players.filter(p => p.alive);
  const x0 = Math.min(...actors.map(p => p.x)), x1 = Math.max(...actors.map(p => p.x));
  const z0 = Math.min(...actors.map(p => p.z)), z1 = Math.max(...actors.map(p => p.z));
  const span = Math.hypot(x1 - x0, z1 - z0);
  initial.set((x0 + x1) * .5, .78, (z0 + z1) * .5);
  if (tick <= 1) cameraFocus.copy(initial);
  else cameraFocus.lerp(initial, .15);
  const range = 4.6 + Math.min(7.2, span * .61);
  r.scene.camera.position.set(cameraFocus.x + 1.65, 2.65 + range * .18, cameraFocus.z + range);
  r.scene.camera.lookAt(cameraFocus);
  renderer.render(r.scene.scene, r.scene.camera);
  ctx.drawImage(renderer.domElement, 0, 0);
  captionFor(current, clip, tick);
  return finalFrame.toDataURL('image/jpeg', .81).split(',')[1];
}

async function prepare() {
  await assets.loadAll();
  if (assets.models.size !== 4) throw Error('The four chosen assets must be loaded before capture');
  await document.fonts.ready;
  return demoCases.map(c => clipId(c));
}

(window as unknown as { skillCapture: unknown }).skillCapture = {
  prepare,
  begin(id: string) {
    const selected = demoCases.find(c => clipId(c) === id);
    if (!selected) throw Error('Unknown demo ' + id);
    endReplay();
    current = planDemo(selected);
    timelines = [replayClock(current.hit, selected.slot === 'ult'), replayClock(current.defense, selected.slot === 'ult')];
    second = false;
    return { frames: timelines[0].length + timelines[1].length,
      fps, title: current.label, mechanic: current.mechanicId, cues: [...new Set(current.hit.tags)], defense: current.defense.court };
  },
  batch(start: number, count: number) { return Array.from({ length: count }, (_, i) => renderFrame(start + i)); },
  end: endReplay,
};
