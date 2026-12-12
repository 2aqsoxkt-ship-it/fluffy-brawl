import * as THREE from 'three';
import type { PlayerBrief, Snapshot } from '../shared/types.js';
import { getChar } from '../shared/characters.js';
import { MANA_MAX, STAMINA_MAX, ULT_COST } from '../shared/constants.js';

interface Card {
  id: string;
  el: HTMLDivElement;
  hp: HTMLDivElement;
  ghost: HTMLDivElement;
  energy: HTMLDivElement | null;
  energyMeter: HTMLDivElement | null;
  energyText: HTMLSpanElement | null;
  energyPercent: number;
  energyReady: boolean;
  energyVal: number;
  manaMeter: HTMLDivElement | null;
  manaRow: HTMLElement | null;
  manaFill: HTMLDivElement | null;
  manaText: HTMLSpanElement | null;
  manaReadout: string;
  manaVal: number;
  staminaMeter: HTMLDivElement | null;
  staminaRow: HTMLElement | null;
  staminaFill: HTMLDivElement | null;
  staminaText: HTMLSpanElement | null;
  staminaDisplay: string;
  staminaVal: number;
  shield: HTMLDivElement | null;
  shieldVal: number;
  livesEl: HTMLSpanElement;
  lives: number;
  stocks: number;
  flags: number;
  ghostVal: number;
  ghostPaint: number;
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
  onSettings: (trigger: HTMLElement) => void;
  exitDetail?: string;
}

export class Hud {
  root: HTMLDivElement;
  private fxHost: HTMLElement;
  private top: HTMLDivElement;
  private leftWrap: HTMLDivElement;
  private rightWrap: HTMLDivElement;
  private timerEl: HTMLSpanElement;
  private timerBox: HTMLDivElement;
  private roundLabel: HTMLDivElement;
  private shownTime = -1;
  private shownUrgency = false;
  private shownLives = 0;
  private shownDuration = 0;
  private cards = new Map<string, Card>();
  private localId = '';
  private floats: FloatItem[] = [];
  private readonly projected = new THREE.Vector3();
  private comboEl: HTMLDivElement;
  private comboVal: HTMLSpanElement;
  private comboAnimation: Animation | null = null;
  private comboFrame: number | null = null;
  private bannerEl: HTMLDivElement;
  private bannerTimer = 0;
  private countEl: HTMLDivElement;
  private respawnEl: HTMLDivElement;
  private respawnSeconds: HTMLSpanElement;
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
            <div class="round-info">
              <div class="round-label">对局</div>
              <div class="ping-badge" hidden><i></i><span></span></div>
            </div>
          </div>
          <div class="hud-actions">
            <button type="button" class="hbtn" data-a="settings" aria-haspopup="dialog">⚙ 设置</button>
            <button class="hbtn danger" data-a="exit" title="退出对局">✕ 退出</button>
          </div>
        </div>
        <div class="side right"></div>
      </div>
      <div class="combo-pop"><span class="cnum">0</span><em>HITS</em></div>
      <div class="banner"><div class="b-main"></div><div class="b-sub"></div></div>
      <div class="countdown"></div>
      <div class="respawn-countdown" role="status" hidden><strong>准备复活</strong><span aria-hidden="true"></span></div>
      <div class="screen-flash"></div>
      <div class="cine">
        <div class="cine-bar top"></div>
        <div class="cine-name"></div>
        <div class="cine-bar bottom"></div>
      </div>
      <div class="network-recovery" role="status" hidden>网络中断，正在重连…</div>
      <div class="hud-modal hidden"></div>
    `;
    host.appendChild(this.root);

    this.top = this.root.querySelector('.hud-top')!;
    this.leftWrap = this.root.querySelector('.side.left')!;
    this.rightWrap = this.root.querySelector('.side.right')!;
    this.timerEl = this.root.querySelector('.tval')!;
    this.timerBox = this.root.querySelector('.timer') as HTMLDivElement;
    this.roundLabel = this.root.querySelector('.round-label') as HTMLDivElement;
    this.comboEl = this.root.querySelector('.combo-pop')!;
    this.comboVal = this.root.querySelector('.cnum')!;
    this.bannerEl = this.root.querySelector('.banner')!;
    this.countEl = this.root.querySelector('.countdown')!;
    this.respawnEl = this.root.querySelector('.respawn-countdown')!;
    this.respawnSeconds = this.respawnEl.querySelector('span')!;
    this.flashEl = this.root.querySelector('.screen-flash')!;
    this.cineEl = this.root.querySelector('.cine')!;
    this.cineName = this.root.querySelector('.cine-name')!;
    this.pingEl = this.root.querySelector('.ping-badge span')!;
    this.modalEl = this.root.querySelector('.hud-modal')!;
    void this.top;

    const settings = this.root.querySelector<HTMLButtonElement>('[data-a="settings"]');
    settings?.addEventListener('click', () => this.menuCb?.onSettings(settings));
    this.root.querySelector('[data-a="exit"]')?.addEventListener('click', () => this.openExitConfirm());
  }

  private openExitConfirm() {
    if (!this.menuCb) return;
    this.modalEl.innerHTML = `
      <div class="hud-card">
        <h4>退出当前对局？</h4>
        <div class="hud-tip"></div>
        <div class="hud-btns">
          <button class="hm-btn" data-m="close">取消</button>
          <button class="hm-btn danger" data-m="confirm">确认退出</button>
        </div>
      </div>
    `;
    this.modalEl.querySelector('.hud-tip')!.textContent = this.menuCb.exitDetail ?? '退出后将返回大厅。';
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
    this.maxHp.clear();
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
        ${local ? `<div class="meter-line"><div class="energy" role="progressbar" aria-label="大招充能" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <div class="efill" style="transform:scaleX(0)"></div></div><span class="energy-text" aria-hidden="true">大招 0%</span></div>` : ''}
        ${local ? `<div class="meter-line mana-line" hidden><div class="mana-meter" role="progressbar" aria-label="技能蓝量" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100">
          <div class="mana-fill"></div></div><span class="mana-text" aria-hidden="true">蓝量 100/100</span></div>` : ''}
        ${local ? `<div class="meter-line stamina-line" hidden><div class="stamina-meter" role="progressbar" aria-label="冲刺体力" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100">
          <div class="stamina-fill"></div></div><span class="stamina-text" aria-hidden="true">体力 100%</span></div>` : ''}
        <div class="shield ${local ? '' : 'hide'}"><div class="sfill"></div></div>
      `;
      (local ? this.leftWrap : this.rightWrap).appendChild(el);
      const manaMeter = el.querySelector<HTMLDivElement>('.mana-meter');
      const staminaMeter = el.querySelector<HTMLDivElement>('.stamina-meter');
      const card: Card = {
        id: p.id,
        el,
        hp: el.querySelector('.fill') as HTMLDivElement,
        ghost: el.querySelector('.ghost') as HTMLDivElement,
        energy: el.querySelector('.efill'),
        energyMeter: el.querySelector('.energy'),
        energyText: el.querySelector('.energy-text'),
        energyPercent: -1,
        energyReady: false,
        energyVal: -1,
        manaMeter,
        manaRow: manaMeter?.parentElement ?? null,
        manaFill: el.querySelector('.mana-fill'),
        manaText: el.querySelector('.mana-text'),
        manaReadout: '',
        manaVal: -1,
        staminaMeter,
        staminaRow: staminaMeter?.parentElement ?? null,
        staminaFill: el.querySelector('.stamina-fill'),
        staminaText: el.querySelector('.stamina-text'),
        staminaDisplay: '',
        staminaVal: -1,
        shield: el.querySelector('.sfill') as HTMLDivElement | null,
        shieldVal: -1,
        livesEl: el.querySelector('.lives') as HTMLSpanElement,
        lives: -1,
        stocks: -1,
        flags: 0,
        ghostVal: 1,
        ghostPaint: -1,
        hpVal: -1,
      };
      this.cards.set(p.id, card);
    }
    // 多条对手卡片略微错位，避免遮挡
    Array.from(this.rightWrap.children).forEach((c, i) => {
      (c as HTMLElement).style.setProperty('--i', String(i));
    });
  }

  update(snap: Snapshot, localId: string) {
    const local = snap.players.find(p => p.id === localId);
    const waiting = snap.phase === 'fight' && local?.alive === false && local.lives > 0;
    if (this.respawnEl.hidden === waiting) this.respawnEl.hidden = !waiting;
    if (waiting) {
      const text = local.respawnIn === undefined ? '' : (Math.ceil(local.respawnIn * 10) / 10).toFixed(1) + ' 秒';
      if (this.respawnSeconds.textContent !== text) this.respawnSeconds.textContent = text;
    }
    for (const p of snap.players) {
      const card = this.cards.get(p.id);
      if (!card) continue;
      const max = p.maxHp || this.maxHp.get(p.id) || 100;
      const hp = Math.max(0, Math.min(1, p.hp / max));
      if (card.hpVal !== hp) {
        card.hpVal = hp;
        card.hp.style.transform = `scaleX(${hp})`;
      }
      // The last 0.1% is subpixel. Settle instead of invalidating the style forever.
      if (card.ghostVal - hp <= 0.001) card.ghostVal = hp;
      else card.ghostVal += (hp - card.ghostVal) * 0.08;
      const ghost = Math.max(hp, Math.round(card.ghostVal * 1000) / 1000);
      if (card.ghostPaint !== ghost) {
        card.ghostPaint = ghost;
        card.ghost.style.transform = `scaleX(${ghost})`;
      }
      const stocks = p.maxLives ?? snap.rules?.lives ?? 2;
      if (card.lives !== p.lives || card.stocks !== stocks) {
        card.lives = p.lives;
        card.stocks = stocks;
        card.livesEl.textContent = '●'.repeat(Math.max(0, p.lives)) + '○'.repeat(Math.max(0, stocks - p.lives));
      }
      if (p.id === localId) {
        const fill = Math.max(0, Math.min(1, p.energy / ULT_COST));
        if (card.energy && card.energyVal !== fill) {
          card.energyVal = fill;
          card.energy.style.transform = `scaleX(${fill})`;
        }
        const percent = Math.floor(fill * 100);
        const ready = percent === 100 &&
          (p.mana ?? p.maxMana ?? MANA_MAX) + 1e-8 >= (p.ultManaCost ?? getChar(p.charId).ult.manaCost);
        if (card.energyPercent !== percent) card.energyMeter?.setAttribute('aria-valuenow', String(percent));
        if (card.energyPercent !== percent || card.energyReady !== ready) {
          card.energyPercent = percent;
          card.energyReady = ready;
          if (card.energyText) card.energyText.textContent = ready ? '大招就绪' : percent === 100 ? '大招缺蓝' : `大招 ${percent}%`;
        }
        if (card.manaRow) {
          const mana = p.mana;
          const hasMana = typeof mana === 'number' && Number.isFinite(mana);
          const manaMax = p.maxMana && Number.isFinite(p.maxMana) ? Math.max(1, p.maxMana) : MANA_MAX;
          if (card.manaRow.hidden === hasMana) card.manaRow.hidden = !hasMana;
          if (hasMana) {
            const remaining = Math.min(manaMax, Math.max(0, mana));
            const fillMana = remaining / manaMax;
            if (card.manaFill && card.manaVal !== fillMana) {
              card.manaVal = fillMana;
              card.manaFill.style.transform = `scaleX(${fillMana})`;
            }
            const readout = `${Math.floor(remaining + 1e-8)}/${manaMax}`;
            if (card.manaReadout !== readout) {
              card.manaReadout = readout;
              if (card.manaText) card.manaText.textContent = `蓝量 ${readout}`;
              card.manaMeter?.setAttribute('aria-valuemax', String(manaMax));
              card.manaMeter?.setAttribute('aria-valuenow', String(Math.floor(remaining + 1e-8)));
              card.manaMeter?.setAttribute('aria-valuetext', readout);
            }
          }
        }
        const staminaRow = card.staminaRow;
        const stamina = p.stamina;
        if (staminaRow) {
          if (stamina !== undefined && Number.isFinite(stamina)) {
            if (staminaRow.hidden) staminaRow.hidden = false;
            const amount = Math.max(0, Math.min(1, stamina / STAMINA_MAX));
            const remaining = Math.floor(amount * 100);
            const locked = p.sprintLocked === true;
            if (card.staminaFill && card.staminaVal !== amount) {
              card.staminaVal = amount;
              card.staminaFill.style.transform = `scaleX(${amount})`;
            }
            const display = locked ? '松开冲刺' : `体力 ${remaining}%`;
            const info = `${remaining}|${locked}`;
            if (card.staminaDisplay !== info) {
              card.staminaDisplay = info;
              if (card.staminaText && card.staminaText.textContent !== display) card.staminaText.textContent = display;
              staminaRow.classList.toggle('exhausted', locked);
              card.staminaMeter?.setAttribute('aria-valuenow', String(remaining));
              card.staminaMeter?.setAttribute('aria-valuetext', locked ? `${remaining}%，松开冲刺恢复` : `${remaining}%`);
            }
          } else if (!staminaRow.hidden) {
            staminaRow.hidden = true;
          }
        }
        const shield = Math.max(0, Math.min(1, p.shield / 100));
        if (card.shield && card.shieldVal !== shield) {
          card.shieldVal = shield;
          card.shield.style.transform = `scaleX(${shield})`;
        }
      }
      const flags = (!p.alive ? 1 : 0) | (hp < 0.3 && p.alive ? 2 : 0) | (p.id === localId && card.energyReady ? 4 : 0);
      const changed = card.flags ^ flags;
      if (changed & 1) card.el.classList.toggle('dead', Boolean(flags & 1));
      if (changed & 2) card.el.classList.toggle('low', Boolean(flags & 2));
      if (changed & 4) card.el.classList.toggle('ult-ready', Boolean(flags & 4));
      card.flags = flags;
    }
    const t = Math.ceil(snap.timeLeft);
    if (t !== this.shownTime) {
      this.shownTime = t;
      this.timerEl.textContent = String(t);
    }
    const lives = snap.rules?.lives ?? 2, duration = snap.rules?.durationSec ?? 90;
    if (lives !== this.shownLives || duration !== this.shownDuration) {
      this.shownLives = lives;
      this.shownDuration = duration;
      this.roundLabel.textContent = `${lives} 命 · ${duration} 秒`;
    }
    const urgent = t <= 10 && snap.phase === 'fight';
    if (urgent !== this.shownUrgency) {
      this.shownUrgency = urgent;
      this.timerBox.classList.toggle('urgent', urgent);
    }
  }

  private _comboHide = 0;
  combo(n: number) {
    if (n < 2) return;
    this.comboVal.textContent = String(n);
    this._comboHide = 1.2;
    this.stopComboPulse();
    if (typeof this.comboEl.animate === 'function') {
      try {
        this.comboEl.style.animation = 'none';
        this.comboEl.classList.add('pop');
        this.comboAnimation = this.comboEl.animate([{ transform: 'scale(1.5) rotate(-4deg)' }, { transform: 'none' }],
          { duration: 340, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
        return;
      } catch { this.comboEl.style.animation = ''; }
    }
    // An older browser can reapply the CSS animation after a paint, without reading layout.
    this.comboEl.classList.remove('pop');
    this.comboFrame = requestAnimationFrame(() => {
      this.comboFrame = requestAnimationFrame(() => {
        this.comboFrame = null;
        this.comboEl.classList.add('pop');
      });
    });
  }

  private stopComboPulse() {
    this.comboAnimation?.cancel();
    this.comboAnimation = null;
    if (this.comboFrame !== null) cancelAnimationFrame(this.comboFrame);
    this.comboFrame = null;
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
    if (this._comboHide > 0) {
      this._comboHide -= dt;
      if (this._comboHide <= 0) {
        this.stopComboPulse();
        this.comboEl.classList.remove('pop');
      }
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerEl.classList.remove('show');
    }
    if (this.cineTimer > 0) {
      this.cineTimer -= dt;
      if (this.cineTimer <= 0) this.cineEl.classList.remove('show');
    }
    const v = this.projected;
    for (let i = this.floats.length - 1; i >= 0; i -= 1) {
      const f = this.floats[i];
      f.life += dt;
      if (f.life >= f.max) {
        f.el.remove();
        this.floats.splice(i, 1);
        continue;
      }
      f.world.y += f.vy * dt;
      f.vy -= 2.2 * dt;
      v.copy(f.world).project(camera);
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * h;
      const k = f.life / f.max;
      f.el.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) scale(${1 + (1 - k) * 0.25 - k * 0.25})`;
      f.el.style.opacity = String(Math.max(0, 1 - k * k));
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

  ping(ms: number | null) {
    const badge = this.pingEl.parentElement!;
    badge.hidden = !ms;
    this.root.querySelector<HTMLElement>('.network-recovery')!.hidden = ms !== null;
    if (!ms) return;
    this.pingEl.textContent = `${Math.round(ms)}ms`;
    badge.classList.toggle('bad', ms > 120);
  }

  reset() {
    for (const f of this.floats) f.el.remove();
    this.floats.length = 0;
    this.stopComboPulse();
    this._comboHide = 0;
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
