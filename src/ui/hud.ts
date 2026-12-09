import * as THREE from 'three';
import type { PlayerBrief, Snapshot } from '../shared/types.js';
import { getChar } from '../shared/characters.js';

interface Card {
  id: string;
  el: HTMLDivElement;
  hp: HTMLDivElement;
  ghost: HTMLDivElement;
  energy: HTMLDivElement | null;
  shield: HTMLDivElement | null;
  nameEl: HTMLSpanElement;
  livesEl: HTMLSpanElement;
  ghostVal: number;
  hpVal: number;
}

interface FloatItem {
  el: HTMLDivElement;
  world: THREE.Vector3;
  life: number;
  max: number;
  vy: number;
}

export interface HudMenuCallbacks {
  onExit: () => void;
  getSound: () => boolean;
  getHaptics: () => boolean;
  onToggleSound: () => void;
  onToggleHaptics: () => void;
}

export class Hud {
  root: HTMLDivElement;
  private fxHost: HTMLElement;
  private top: HTMLDivElement;
  private leftWrap: HTMLDivElement;
  private rightWrap: HTMLDivElement;
  private timerEl: HTMLSpanElement;
  private timerBox: HTMLDivElement;
  private cards = new Map<string, Card>();
  private localId = '';
  private floats: FloatItem[] = [];
  private comboEl: HTMLDivElement;
  private comboVal: HTMLSpanElement;
  private comboTimer = 0;
  private bannerEl: HTMLDivElement;
  private bannerTimer = 0;
  private countEl: HTMLDivElement;
  private flashEl: HTMLDivElement;
  private cineEl: HTMLDivElement;
  private cineName: HTMLDivElement;
  private cineTimer = 0;
  private pingEl: HTMLSpanElement;
  private maxHp = new Map<string, number>();
  private modalEl: HTMLDivElement;
  private menuCb?: HudMenuCallbacks;

  constructor(host: HTMLElement, fxHost: HTMLElement, menuCb?: HudMenuCallbacks) {
    this.fxHost = fxHost;
    this.menuCb = menuCb;
    this.root = document.createElement('div');
    this.root.className = 'hud';
    this.root.innerHTML = `
      <div class="hud-top">
        <div class="side left"></div>
        <div class="center-col">
          <div class="timer">
            <div class="timer-ring"><span class="tval">90</span></div>
            <div class="round-label">ROOFTOP · 2 LIVES</div>
          </div>
          <div class="hud-actions">
            <button class="hbtn" data-a="settings" title="设置">⚙ 设置</button>
            <button class="hbtn danger" data-a="exit" title="退出对局">✕ 退出</button>
          </div>
        </div>
        <div class="side right"></div>
      </div>
      <div class="combo-pop"><span class="cnum">0</span><em>HITS</em></div>
      <div class="banner"><div class="b-main"></div><div class="b-sub"></div></div>
      <div class="countdown"></div>
      <div class="screen-flash"></div>
      <div class="cine">
        <div class="cine-bar top"></div>
        <div class="cine-name"></div>
        <div class="cine-bar bottom"></div>
      </div>
      <div class="ping-badge"><i></i><span>--</span></div>
      <div class="hud-modal hidden"></div>
    `;
    host.appendChild(this.root);

    this.top = this.root.querySelector('.hud-top')!;
    this.leftWrap = this.root.querySelector('.side.left')!;
    this.rightWrap = this.root.querySelector('.side.right')!;
    this.timerEl = this.root.querySelector('.tval')!;
    this.timerBox = this.root.querySelector('.timer') as HTMLDivElement;
    this.comboEl = this.root.querySelector('.combo-pop')!;
    this.comboVal = this.root.querySelector('.cnum')!;
    this.bannerEl = this.root.querySelector('.banner')!;
    this.countEl = this.root.querySelector('.countdown')!;
    this.flashEl = this.root.querySelector('.screen-flash')!;
    this.cineEl = this.root.querySelector('.cine')!;
    this.cineName = this.root.querySelector('.cine-name')!;
    this.pingEl = this.root.querySelector('.ping-badge span')!;
    this.modalEl = this.root.querySelector('.hud-modal')!;
    void this.top;

    this.root.querySelector('[data-a="settings"]')?.addEventListener('click', () => this.openSettings());
    this.root.querySelector('[data-a="exit"]')?.addEventListener('click', () => this.openExitConfirm());
  }

  private openSettings() {
    if (!this.menuCb) return;
    const render = () => {
      const sound = this.menuCb!.getSound();
      const haptics = this.menuCb!.getHaptics();
      this.modalEl.innerHTML = `
        <div class="hud-card">
          <h4>对局设置</h4>
          <div class="hud-row">
            <span>战斗音效</span>
            <button class="hm-pill ${sound ? 'on' : ''}" data-m="sound">${sound ? '已开启' : '已关闭'}</button>
          </div>
          <div class="hud-row">
            <span>受击震动</span>
            <button class="hm-pill ${haptics ? 'on' : ''}" data-m="haptics">${haptics ? '已开启' : '已关闭'}</button>
          </div>
          <div class="hud-tip">左摇杆移动（推满冲刺） · 右键普攻/技能/闪避/大招<br/>键盘：WASD 移动 · J 普攻 · K/L 技能 · 空格 闪避 · U 大招 · E 换位</div>
          <div class="hud-btns">
            <button class="hm-btn danger" data-m="exit">退出本局</button>
            <button class="hm-btn primary" data-m="close">继续战斗</button>
          </div>
        </div>
      `;
      this.modalEl.classList.remove('hidden');
      this.modalEl.querySelector('[data-m="sound"]')?.addEventListener('click', () => {
        this.menuCb?.onToggleSound();
        render();
      });
      this.modalEl.querySelector('[data-m="haptics"]')?.addEventListener('click', () => {
        this.menuCb?.onToggleHaptics();
        render();
      });
      this.modalEl.querySelector('[data-m="close"]')?.addEventListener('click', () => this.closeModal());
      this.modalEl.querySelector('[data-m="exit"]')?.addEventListener('click', () => {
        this.closeModal();
        this.menuCb?.onExit();
      });
    };
    render();
  }

  private openExitConfirm() {
    if (!this.menuCb) return;
    this.modalEl.innerHTML = `
      <div class="hud-card">
        <h4>退出当前对局？</h4>
        <div class="hud-tip">退出后将离开当前房间并返回主大厅。</div>
        <div class="hud-btns">
          <button class="hm-btn" data-m="close">取消</button>
          <button class="hm-btn danger" data-m="confirm">确认退出</button>
        </div>
      </div>
    `;
    this.modalEl.classList.remove('hidden');
    this.modalEl.querySelector('[data-m="close"]')?.addEventListener('click', () => this.closeModal());
    this.modalEl.querySelector('[data-m="confirm"]')?.addEventListener('click', () => {
      this.closeModal();
      this.menuCb?.onExit();
    });
  }

  private closeModal() {
    this.modalEl.classList.add('hidden');
    this.modalEl.innerHTML = '';
  }

  setRoster(players: PlayerBrief[], localId: string) {
    this.localId = localId;
    this.leftWrap.innerHTML = '';
    this.rightWrap.innerHTML = '';
    this.cards.clear();
    for (const p of players) {
      const local = p.id === localId;
      const ch = getChar(p.charId ?? 'girl');
      this.maxHp.set(p.id, ch.hp);
      const el = document.createElement('div');
      el.className = `pcard ${local ? 'local' : 'foe'} ${p.bot ? 'bot' : ''}`;
      el.style.setProperty('--c', ch.color);
      el.innerHTML = `
        <div class="pname"><i class="ch-dot"></i><span class="nm">${escapeHtml(p.name.replace(/·AI$/, ''))}</span><span class="lives"></span></div>
        <div class="hpbar"><div class="ghost"></div><div class="fill"></div><div class="ticks"></div></div>
        <div class="energy ${local ? '' : 'hide'}"><div class="efill"></div></div>
        <div class="shield ${local ? '' : 'hide'}"><div class="sfill"></div></div>
      `;
      (local ? this.leftWrap : this.rightWrap).appendChild(el);
      const card: Card = {
        id: p.id,
        el,
        hp: el.querySelector('.fill') as HTMLDivElement,
        ghost: el.querySelector('.ghost') as HTMLDivElement,
        energy: el.querySelector('.efill') as HTMLDivElement | null,
        shield: el.querySelector('.sfill') as HTMLDivElement | null,
        nameEl: el.querySelector('.nm') as HTMLSpanElement,
        livesEl: el.querySelector('.lives') as HTMLSpanElement,
        ghostVal: 1,
        hpVal: 1,
      };
      this.cards.set(p.id, card);
    }
    // 多条对手卡片略微错位，避免遮挡
    Array.from(this.rightWrap.children).forEach((c, i) => {
      (c as HTMLElement).style.setProperty('--i', String(i));
    });
  }

  update(snap: Snapshot, localId: string) {
    for (const p of snap.players) {
      const card = this.cards.get(p.id);
      if (!card) continue;
      const max = this.maxHp.get(p.id) || p.maxHp || 100;
      const hp = Math.max(0, p.hp / max);
      card.hpVal = hp;
      card.hp.style.transform = `scaleX(${hp})`;
      card.ghostVal += (hp - card.ghostVal) * 0.08;
      card.ghost.style.transform = `scaleX(${Math.max(hp, card.ghostVal)})`;
      const lives = '●'.repeat(Math.max(0, p.lives)) + '○'.repeat(Math.max(0, 2 - p.lives));
      if (card.livesEl.textContent !== lives) card.livesEl.textContent = lives;
      if (p.id === localId) {
        if (card.energy) card.energy.style.transform = `scaleX(${p.energy / 100})`;
        if (card.shield) card.shield.style.transform = `scaleX(${Math.max(0, Math.min(1, p.shield / 100))})`;
      }
      card.el.classList.toggle('dead', !p.alive);
      card.el.classList.toggle('low', hp < 0.3 && p.alive);
      card.el.classList.toggle('ult-ready', p.energy >= 100);
    }
    const t = Math.ceil(snap.timeLeft);
    this.timerEl.textContent = String(t);
    this.timerBox.classList.toggle('urgent', t <= 10 && snap.phase === 'fight');
  }

  private _comboHide = 0;
  combo(n: number) {
    if (n < 2) return;
    this.comboVal.textContent = String(n);
    this.comboEl.classList.remove('pop');
    void this.comboEl.offsetWidth;
    this.comboEl.classList.add('pop');
    this._comboHide = 1.2;
  }

  banner(main: string, sub = '', dur = 1.1) {
    const m = this.bannerEl.querySelector('.b-main') as HTMLDivElement;
    const s = this.bannerEl.querySelector('.b-sub') as HTMLDivElement;
    m.textContent = main;
    s.textContent = sub;
    this.bannerEl.classList.add('show');
    this.bannerTimer = dur;
  }

  countdown(n: number | null) {
    if (n === null) {
      this.countEl.textContent = '';
      this.countEl.classList.remove('show', 'go');
      return;
    }
    this.countEl.textContent = n > 0 ? String(n) : 'FIGHT!';
    this.countEl.classList.toggle('go', n <= 0);
    this.countEl.classList.remove('show');
    void this.countEl.offsetWidth;
    this.countEl.classList.add('show');
  }

  float(world: THREE.Vector3, text: string, cls = 'dmg') {
    const el = document.createElement('div');
    el.className = `float ${cls}`;
    el.textContent = text;
    this.fxHost.appendChild(el);
    this.floats.push({ el, world: world.clone(), life: 0, max: 0.85, vy: 1.4 });
    if (this.floats.length > 40) {
      const old = this.floats.shift();
      old?.el.remove();
    }
  }

  tick(dt: number, camera: THREE.Camera, w: number, h: number) {
    this.comboTimer = Math.max(0, this.comboTimer - dt);
    if (this._comboHide > 0) {
      this._comboHide -= dt;
      if (this._comboHide <= 0) this.comboEl.classList.remove('pop');
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.classList.remove('show');
    }
    if (this.cineTimer > 0) {
      this.cineTimer -= dt;
      if (this.cineTimer <= 0) this.cineEl.classList.remove('show');
    }
    const v = new THREE.Vector3();
    for (let i = this.floats.length - 1; i >= 0; i -= 1) {
      const f = this.floats[i];
      f.life += dt;
      f.world.y += f.vy * dt;
      f.vy -= 2.2 * dt;
      v.copy(f.world).project(camera);
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * h;
      const k = f.life / f.max;
      f.el.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) scale(${1 + (1 - k) * 0.25 - k * 0.25})`;
      f.el.style.opacity = String(Math.max(0, 1 - k * k));
      if (f.life >= f.max) {
        f.el.remove();
        this.floats.splice(i, 1);
      }
    }
  }

  flash(strength = 1) {
    this.flashEl.style.transition = 'none';
    this.flashEl.style.opacity = String(Math.min(0.5, strength * 0.35));
    this.flashEl.style.background = 'rgba(255,255,255,0.9)';
    requestAnimationFrame(() => {
      this.flashEl.style.transition = 'opacity 260ms ease-out';
      this.flashEl.style.opacity = '0';
    });
  }

  damageVignette(color = 'rgba(255,60,90,0.5)') {
    this.flashEl.style.transition = 'none';
    this.flashEl.style.background = `radial-gradient(circle at 50% 55%, transparent 35%, ${color} 100%)`;
    this.flashEl.style.opacity = '1';
    requestAnimationFrame(() => {
      this.flashEl.style.transition = 'opacity 380ms ease-out';
      this.flashEl.style.opacity = '0';
    });
  }

  cinematic(name: string, color: string, dur = 1.6) {
    this.cineName.textContent = name;
    this.cineName.style.color = color;
    this.cineEl.classList.add('show');
    this.cineTimer = dur;
  }

  ping(ms: number) {
    this.pingEl.textContent = `${Math.round(ms)}ms`;
    const badge = this.pingEl.parentElement!;
    badge.classList.toggle('bad', ms > 120);
  }

  reset() {
    for (const f of this.floats) f.el.remove();
    this.floats.length = 0;
    this.comboEl.classList.remove('pop');
    this.bannerEl.classList.remove('show');
    this.countEl.classList.remove('show');
    this.cineEl.classList.remove('show');
    this.root.classList.remove('hidden');
  }

  hide() {
    this.root.classList.add('hidden');
  }

  show() {
    this.root.classList.remove('hidden');
  }

  destroy() {
    this.reset();
    this.root.remove();
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
