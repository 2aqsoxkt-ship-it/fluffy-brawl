import type { GamePreferences } from '../game/preferences.js';

type ToggleKey = 'sound' | 'voice' | 'haptics' | 'cameraEffects';

interface SettingsActions {
  get: () => GamePreferences;
  update: (value: Partial<GamePreferences>) => boolean;
  reset: () => boolean;
  onClose: () => void;
}

export class SettingsPanel {
  private overlay: HTMLDivElement;
  private title: HTMLHeadingElement;
  private closeButton: HTMLButtonElement;
  private renderMode: HTMLSelectElement;
  private healthBars: HTMLSelectElement;
  private status: HTMLDivElement;
  private switches: Record<ToggleKey, HTMLButtonElement>;
  private focusBefore: HTMLElement | null = null;
  private previousInert = new Map<HTMLElement, boolean>();

  constructor(app: HTMLElement, private readonly actions: SettingsActions) {
    const overlay = document.createElement('div');
    overlay.className = 'game-settings-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
      <section class="game-settings" role="dialog" aria-modal="true" aria-labelledby="game-settings-title" aria-describedby="game-settings-intro">
        <header class="gs-head">
          <div>
            <p class="gs-kicker">PLAYER PREFERENCES</p>
            <h2 id="game-settings-title">游戏设置</h2>
            <p id="game-settings-intro"></p>
          </div>
          <button type="button" class="gs-close" data-settings="close" aria-label="关闭设置">×</button>
        </header>
        <div class="gs-options">
          <section class="gs-group" aria-labelledby="gs-feedback">
            <h3 id="gs-feedback">声音与震动</h3>
            <div class="gs-row">
              <div><span id="gs-sound-name">游戏音效</span><small id="gs-sound-hint">普攻、技能和界面提示音</small></div>
              <button type="button" class="gs-switch" role="switch" data-preference="sound" aria-labelledby="gs-sound-name" aria-describedby="gs-sound-hint" aria-checked="false"></button>
            </div>
            <div class="gs-row">
              <div><span id="gs-voice-name">战斗语音</span><small id="gs-voice-hint">关键招式偶尔说一句，可单独关闭</small></div>
              <button type="button" class="gs-switch" role="switch" data-preference="voice" aria-labelledby="gs-voice-name" aria-describedby="gs-voice-hint" aria-checked="false"></button>
            </div>
            <div class="gs-row">
              <div><span id="gs-haptic-name">触感震动</span><small id="gs-haptic-hint">受击与技能反馈（设备支持时）</small></div>
              <button type="button" class="gs-switch" role="switch" data-preference="haptics" aria-labelledby="gs-haptic-name" aria-describedby="gs-haptic-hint" aria-checked="false"></button>
            </div>
          </section>
          <section class="gs-group" aria-labelledby="gs-picture">
            <h3 id="gs-picture">画面与镜头</h3>
            <div class="gs-row">
              <div><label for="gs-render-mode">画面模式</label><small id="gs-render-hint">自动适配设备</small></div>
              <select id="gs-render-mode" aria-describedby="gs-render-hint" data-preference="renderMode">
                <option value="auto">自动</option>
                <option value="sharp">清晰</option>
                <option value="smooth">流畅</option>
              </select>
            </div>
            <div class="gs-row">
              <div><span id="gs-camera-name">受击镜头反馈</span><small id="gs-camera-hint">受击时的镜头震动与推近</small></div>
              <button type="button" class="gs-switch" role="switch" data-preference="cameraEffects" aria-labelledby="gs-camera-name" aria-describedby="gs-camera-hint" aria-checked="false"></button>
            </div>
            <div class="gs-row">
              <div><label for="gs-health-bars">血条显示</label><small id="gs-health-hint">仅显示设置，不改变血量</small></div>
              <select id="gs-health-bars" aria-describedby="gs-health-hint" data-preference="healthBars">
                <option value="all">全部显示</option>
                <option value="self">仅自己</option>
                <option value="hidden">隐藏</option>
              </select>
            </div>
          </section>
        </div>
        <footer class="gs-footer">
          <button type="button" class="gs-reset" data-settings="reset">恢复默认</button>
          <div class="gs-status" role="status" aria-live="polite"></div>
          <button type="button" class="gs-done" data-settings="done">完成</button>
        </footer>
      </section>
    `;
    app.append(overlay);
    this.overlay = overlay;
    this.title = overlay.querySelector('#game-settings-title')!;
    this.closeButton = overlay.querySelector('[data-settings="close"]')!;
    this.renderMode = overlay.querySelector('#gs-render-mode')!;
    this.healthBars = overlay.querySelector('#gs-health-bars')!;
    this.status = overlay.querySelector('.gs-status')!;
    this.switches = {
      sound: overlay.querySelector('[data-preference="sound"]')!,
      voice: overlay.querySelector('[data-preference="voice"]')!,
      haptics: overlay.querySelector('[data-preference="haptics"]')!,
      cameraEffects: overlay.querySelector('[data-preference="cameraEffects"]')!,
    };

    for (const key of Object.keys(this.switches) as ToggleKey[]) {
      this.switches[key].addEventListener('click', () => this.update({ [key]: !actions.get()[key] }));
    }
    this.renderMode.addEventListener('change', () => {
      const mode = this.renderMode.value;
      this.update({ renderMode: mode === 'smooth' || mode === 'sharp' ? mode : 'auto' });
    });
    this.healthBars.addEventListener('change', () => {
      const value = this.healthBars.value;
      if (value === 'all' || value === 'self' || value === 'hidden') this.update({ healthBars: value });
    });
    this.closeButton.addEventListener('click', () => this.close());
    overlay.querySelector('[data-settings="done"]')!.addEventListener('click', () => this.close());
    overlay.querySelector('[data-settings="reset"]')!.addEventListener('click', () => {
      const saved = actions.reset();
      this.render();
      this.status.textContent = saved ? '已恢复默认' : '已恢复默认，本次有效';
    });
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) this.close();
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = this.overlay.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled])');
      const from = event.shiftKey ? focusable[0] : focusable[focusable.length - 1];
      if (document.activeElement !== from) return;
      event.preventDefault();
      (event.shiftKey ? focusable[focusable.length - 1] : focusable[0])?.focus();
    });
  }

  get opened(): boolean { return !this.overlay.hidden; }

  open(inMatch: boolean, trigger?: HTMLElement, localPause = false) {
    if (this.opened) return;
    this.focusBefore = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    this.title.textContent = localPause ? '已暂停' : inMatch ? '对局设置' : '游戏设置';
    this.overlay.querySelector('#game-settings-intro')!.textContent = inMatch
      ? localPause ? '计时和人机已暂停。继续战斗后恢复。' : '联机对局不会暂停。关闭设置后恢复操作。'
      : '更改立即生效，并保存在当前设备。';
    this.overlay.querySelector('[data-settings="done"]')!.textContent = inMatch ? '继续战斗' : '完成';
    this.status.textContent = '';
    this.render();
    this.overlay.hidden = false;
    for (const id of ['screens', 'hud-root', 'controls-root']) {
      const layer = document.getElementById(id);
      if (layer) {
        this.previousInert.set(layer, layer.inert);
        layer.inert = true;
      }
    }
    this.closeButton.focus({ preventScroll: true });
  }

  close(restoreFocus = true) {
    if (!this.opened) return;
    this.overlay.hidden = true;
    for (const [layer, previous] of this.previousInert) layer.inert = previous;
    this.previousInert.clear();
    this.actions.onClose();
    if (restoreFocus && this.focusBefore?.isConnected) this.focusBefore.focus({ preventScroll: true });
    this.focusBefore = null;
  }

  private update(value: Partial<GamePreferences>) {
    const saved = this.actions.update(value);
    this.render();
    this.status.textContent = saved ? '已生效' : '已生效，本次有效';
  }

  private render() {
    const value = this.actions.get();
    for (const key of Object.keys(this.switches) as ToggleKey[]) {
      const enabled = value[key];
      this.switches[key].setAttribute('aria-checked', String(enabled));
      this.switches[key].textContent = enabled ? '开' : '关';
    }
    this.renderMode.value = value.renderMode;
    this.healthBars.value = value.healthBars;
    this.overlay.querySelector('#gs-render-hint')!.textContent = value.renderMode === 'smooth'
      ? '降低渲染分辨率，关闭实时阴影'
      : value.renderMode === 'sharp' ? '优先保住画面清晰度，掉帧时减阴影和粒子'
        : '先减阴影和粒子，持续掉帧才降分辨率';
    this.overlay.querySelector('#gs-haptic-hint')!.textContent = typeof navigator.vibrate === 'function'
      ? '受击与技能反馈（设备支持时）'
      : '当前浏览器不支持震动';
  }
}
