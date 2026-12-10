import type { CharId } from '../shared/types.js';
import type { SkillSlot, SkillVariant } from '../shared/loadouts.js';
import '../style/skill-demo.css';

interface SkillVideoOptions {
  charId: CharId;
  slot: SkillSlot | 'ult';
  variant?: SkillVariant;
  label: string;
}

export function skillVideoId({ charId, slot, variant }: Omit<SkillVideoOptions, 'label'>) {
  return slot === 'ult' ? `${charId}-ult` : `${charId}-${slot + 1}-${variant ?? 'base'}`;
}

const active = new WeakMap<HTMLElement, () => void>();
const REVISED_DEMOS = new Set(['duo-1-alt', 'duo-1-support', 'duo-2-base', 'girl-3-base']);

/** Dispose the active decoder before an enclosing guide or kit dialog is removed. */
export function closeSkillVideos(root: HTMLElement) {
  active.get(root)?.();
  for (const scope of root.querySelectorAll<HTMLElement>('[role="dialog"]')) active.get(scope)?.();
}

export function mountSkillVideo(host: HTMLElement, options: SkillVideoOptions) {
  const player = document.createElement('div');
  player.className = 'skill-demo';
  player.dataset.skillDemo = skillVideoId(options);
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'skill-demo-trigger';
  action.textContent = '▶ 实战演示';
  action.setAttribute('aria-expanded', 'false');
  action.setAttribute('aria-label', `查看${options.label}的实战演示`);
  player.append(action);
  host.append(player);

  let video: HTMLVideoElement | null = null;
  let frame: HTMLElement | null = null;
  let caption: HTMLElement | null = null;
  let scope: HTMLElement | undefined;
  const collapse = () => {
    if (scope && active.get(scope) === collapse) active.delete(scope);
    if (video) {
      video.pause();
      video.removeAttribute('src');
      video.load();
      video.remove();
      video = null;
    }
    frame?.remove();
    frame = null;
    caption?.remove();
    caption = null;
    action.textContent = '▶ 实战演示';
    action.setAttribute('aria-expanded', 'false');
    action.setAttribute('aria-label', `查看${options.label}的实战演示`);
  };
  action.addEventListener('click', () => {
    if (video) { collapse(); return; }
    scope = host.closest<HTMLElement>('[role="dialog"]') ?? host;
    active.get(scope)?.();
    active.set(scope, collapse);
    video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.setAttribute('webkit-playsinline', '');
    video.muted = true;
    video.defaultMuted = true;
    video.preload = 'metadata';
    video.setAttribute('aria-label', options.label + (options.variant === 'support' ? '，增益效果实录' : '，命中与反制实录'));
    caption = document.createElement('p');
    caption.className = 'skill-demo-caption';
    caption.textContent = options.variant === 'support' ? '观察增益前后的变化。' : '先看招式效果，再看怎么应对。';
    caption.setAttribute('aria-live', 'polite');
    frame = document.createElement('div');
    frame.className = 'skill-demo-player';
    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'skill-demo-play';
    play.textContent = '▶ 播放视频';
    const item = video;
    play.addEventListener('click', () => {
      void item.play().catch(() => {
        if (caption && video === item) caption.textContent = '视频没有开始播放，可再点一次。';
      });
    });
    item.addEventListener('play', () => { play.hidden = true; });
    item.addEventListener('pause', () => {
      play.hidden = false;
      if (item.currentTime > 0) play.textContent = item.ended ? '▶ 重播' : '▶ 继续播放';
    });
    video.addEventListener('error', () => {
      if (caption) caption.textContent = '视频没加载成功，收起后可重试。';
    });
    const clip = player.dataset.skillDemo ?? '';
    video.src = `${import.meta.env.BASE_URL}assets/skill-demos/${clip}.mp4?v=${REVISED_DEMOS.has(clip) ? 198 : 190}`;
    frame.append(item, play);
    player.append(frame, caption);
    action.textContent = '收起演示';
    action.setAttribute('aria-expanded', 'true');
    action.setAttribute('aria-label', `收起${options.label}的实战演示`);
  });
  return () => { collapse(); player.remove(); };
}
