import { CHARS, getChar } from '../shared/characters.js';
import type { CharId, PlayerBrief, RoomStateMsg } from '../shared/types.js';
import type { PlayerResult } from '../shared/protocol.js';

const AVA: Record<CharId, string> = { duo: '🐾', office: '🪑', girl: '⚡' };

export interface LobbyOpts {
  name: string;
  sound: boolean;
  haptics: boolean;
  status: 'connecting' | 'online' | 'offline';
  onQuick: () => void;
  onBrawl: () => void;
  onFriend: () => void;
  onSolo: () => void;
  onJoin: (code: string) => void;
  onToggleSound: () => void;
  onToggleHaptics: () => void;
}

export interface SelectOpts {
  mode: string;
  sub: string;
  charId: CharId;
  joinCode?: string;
  confirmLabel: string;
  onPick: (id: CharId) => void;
  onConfirm: () => void;
  onBack: () => void;
  onRotate: (dx: number) => void;
}

export interface RoomHandlers {
  onCopy: () => void;
  onReady: () => void;
  onStart: () => void;
  onAddBot: () => void;
  onLeave: () => void;
  onSize: (n: 2 | 3) => void;
  onPick: (c: CharId) => void;
}

export class Screens {
  private host: HTMLElement;
  private toastEl: HTMLElement;
  private toastTimer = 0;
  private layer: HTMLElement | null = null;
  private roomLayer: HTMLElement | null = null;
  private resultLayer: HTMLElement | null = null;
  private charId: CharId = 'duo';
  private opts: SelectOpts | null = null;
  private lobbyStatus: HTMLSpanElement | null = null;

  constructor(host: HTMLElement, toastEl: HTMLElement) {
    this.host = host;
    this.toastEl = toastEl;
  }

  private clear() {
    this.host.innerHTML = '';
    this.layer = null;
    this.roomLayer = null;
    this.resultLayer = null;
  }

  hideAll() {
    this.host.innerHTML = '';
    this.layer = null;
    this.roomLayer = null;
    this.resultLayer = null;
  }

  toast(msg: string) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 2200);
  }

  setStatus(status: 'connecting' | 'online' | 'offline', ping = 0) {
    if (!this.lobbyStatus) return;
    const chip = this.lobbyStatus.parentElement as HTMLElement;
    chip.className = `chip ${status === 'online' ? '' : status === 'offline' ? 'off' : 'connecting'}`;
    const label = status === 'online' ? (ping > 0 ? `${Math.round(ping)}ms` : '已联机') : status === 'offline' ? '离线' : '连接中';
    this.lobbyStatus.textContent = label;
  }

  showLobby(o: LobbyOpts) {
    this.clear();
    const el = document.createElement('div');
    el.className = 'screen lobby enter';
    el.innerHTML = `
      <div class="lobby-top">
        <div class="logo">
          <span class="kicker">MOBILE · 3D ARENA · 60FPS</span>
          <h1>毛茸茸乱斗</h1>
          <div class="en">FLUFFY BRAWL MOBILE</div>
          <p class="desc">霓虹天台，90 秒，2 条命。把对面打下去，或者被打下去。</p>
        </div>
        <div class="lobby-tools">
          <span class="chip connecting"><i></i><span class="net-txt">连接中</span></span>
          <button class="toggle ${o.sound ? 'on' : ''}" data-t="sound">${o.sound ? '🔊' : '🔇'} 音效</button>
          <button class="toggle ${o.haptics ? 'on' : ''}" data-t="haptics">${o.haptics ? '📳' : '📴'} 震动</button>
        </div>
      </div>
      <div class="lobby-actions">
        <button class="btn-big primary" data-a="quick"><span>快速对战</span><small>1v1 · AI 随时补位，点开就打</small></button>
        <button class="btn-big" data-a="brawl"><span>三人乱斗</span><small>三人同场，最后站着的人赢</small></button>
        <button class="btn-big" data-a="friend"><span>好友开房</span><small>4 位房号 · 复制链接开打</small></button>
        <button class="btn-big ghost" data-a="solo"><span>单机练习</span><small>离线可玩，随时练连招</small></button>
      </div>
      <div class="lobby-foot">
        <div class="join-row">
          <input inputmode="numeric" maxlength="4" placeholder="房号" aria-label="房间号" />
          <button data-a="join">加入房间</button>
        </div>
        <span>昵称 · ${escapeHtml(o.name)}　|　横屏 · 触控 · 支持微信内打开</span>
      </div>
    `;
    this.host.appendChild(el);
    this.layer = el;
    this.lobbyStatus = el.querySelector('.net-txt') as HTMLSpanElement;
    this.setStatus(o.status);

    el.querySelectorAll<HTMLButtonElement>('.btn-big').forEach((b) => {
      b.addEventListener('click', () => {
        const a = b.dataset.a;
        if (a === 'quick') o.onQuick();
        if (a === 'brawl') o.onBrawl();
        if (a === 'friend') o.onFriend();
        if (a === 'solo') o.onSolo();
      });
    });
    el.querySelector('[data-t="sound"]')?.addEventListener('click', o.onToggleSound);
    el.querySelector('[data-t="haptics"]')?.addEventListener('click', o.onToggleHaptics);
    const input = el.querySelector('.join-row input') as HTMLInputElement;
    const joinBtn = el.querySelector('[data-a="join"]') as HTMLButtonElement;
    const doJoin = () => {
      const code = input.value.replace(/\D/g, '').slice(0, 4);
      if (code.length !== 4) {
        this.toast('请输入 4 位房号');
        return;
      }
      o.onJoin(code);
    };
    joinBtn.addEventListener('click', doJoin);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doJoin();
    });
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 4);
    });
  }

  updateLobbyToggles(sound: boolean, haptics: boolean) {
    if (!this.layer) return;
    const s = this.layer.querySelector('[data-t="sound"]') as HTMLButtonElement | null;
    const h = this.layer.querySelector('[data-t="haptics"]') as HTMLButtonElement | null;
    if (s) {
      s.classList.toggle('on', sound);
      s.textContent = `${sound ? '🔊' : '🔇'} 音效`;
    }
    if (h) {
      h.classList.toggle('on', haptics);
      h.textContent = `${haptics ? '📳' : '📴'} 震动`;
    }
  }

  showSelect(o: SelectOpts) {
    this.clear();
    this.opts = o;
    this.charId = o.charId;
    const el = document.createElement('div');
    el.className = 'screen select enter';
    el.innerHTML = `
      <div class="sel-head">
        <div class="left">
          <button class="ghost-btn" data-a="back">‹ 返回</button>
          <span class="mode-tag">${escapeHtml(o.mode)} <b>${escapeHtml(o.sub)}</b></span>
        </div>
        ${o.joinCode ? `<span class="mode-tag">ROOM <b>${escapeHtml(o.joinCode)}</b></span>` : '<span class="mode-tag">SELECT YOUR FIGHTER</span>'}
      </div>
      <div class="sel-info">
        <div class="idx"></div>
        <h2></h2>
        <p class="tagline"></p>
        <div class="stat-list"></div>
        <div class="skill-mini"></div>
      </div>
      <div class="sel-swipe"></div>
      <div class="swipe-hint">← 滑动旋转角色 →</div>
      <div class="sel-cards"></div>
      <button class="confirm-btn" data-a="confirm"><span>${escapeHtml(o.confirmLabel)}</span><small>READY</small></button>
    `;
    this.host.appendChild(el);
    this.layer = el;

    const cards = el.querySelector('.sel-cards') as HTMLDivElement;
    for (const c of CHARS) {
      const b = document.createElement('button');
      b.className = `c-card${c.id === o.charId ? ' active' : ''}`;
      b.dataset.id = c.id;
      b.innerHTML = `<span class="ava">${AVA[c.id]}</span><span class="cname"><b>${escapeHtml(c.name)}</b><small>${escapeHtml(c.short)}</small></span>`;
      b.addEventListener('click', () => {
        o.onPick(c.id);
        this.selectChar(c.id);
      });
      cards.appendChild(b);
    }

    el.querySelector('[data-a="back"]')?.addEventListener('click', o.onBack);
    el.querySelector('[data-a="confirm"]')?.addEventListener('click', o.onConfirm);

    // 滑动旋转
    const swipe = el.querySelector('.sel-swipe') as HTMLDivElement;
    Object.assign(swipe.style, { position: 'absolute', right: '0', top: '0', width: '60%', height: '100%', pointerEvents: 'auto', touchAction: 'none' });
    let lastAxis: number | null = null;
    const axisOf = (e: PointerEvent) => (document.body.classList.contains('force-landscape') ? e.clientY : e.clientX);
    swipe.addEventListener('pointerdown', (e) => {
      lastAxis = axisOf(e);
    });
    swipe.addEventListener('pointermove', (e) => {
      if (lastAxis === null) return;
      const cur = axisOf(e);
      o.onRotate(cur - lastAxis);
      lastAxis = cur;
    });
    swipe.addEventListener('pointerup', () => (lastAxis = null));
    swipe.addEventListener('pointercancel', () => (lastAxis = null));

    this.selectChar(o.charId);
  }

  selectChar(id: CharId) {
    this.charId = id;
    if (!this.layer) return;
    this.layer.querySelectorAll<HTMLButtonElement>('.c-card').forEach((c) => {
      c.classList.toggle('active', c.dataset.id === id);
    });
    const ch = getChar(id);
    const idx = CHARS.findIndex((c) => c.id === id) + 1;
    (this.layer.querySelector('.idx') as HTMLDivElement).textContent = `0${idx} / 0${CHARS.length} · ${ch.short.toUpperCase()}`;
    (this.layer.querySelector('h2') as HTMLHeadingElement).textContent = ch.name;
    (this.layer.querySelector('.tagline') as HTMLParagraphElement).textContent = ch.tagline;
    const stats = this.layer.querySelector('.stat-list') as HTMLDivElement;
    const labels: [keyof typeof ch.stats, string][] = [
      ['power', '力量'],
      ['speed', '速度'],
      ['tough', '耐久'],
      ['tech', '技巧'],
    ];
    stats.innerHTML = labels
      .map(
        ([k, label]) =>
          `<div class="stat-row"><span class="sname">${label}</span><span class="track"><i style="transform:scaleX(${ch.stats[k] / 10})"></i></span></div>`,
      )
      .join('');
    const skills = this.layer.querySelector('.skill-mini') as HTMLDivElement;
    const nums = ['①', '②', '③'];
    const skillRows = ch.skills
      .map((s, idx) => {
        const tag = s.tags[0] ? `<b style="margin-left:4px;font-size:9px;color:${s.breaker ? '#ffd166' : '#6cf5ff'}">[${escapeHtml(s.tags[0])}]</b>` : '';
        return `<div><em>${nums[idx]}</em>${s.icon} ${escapeHtml(s.name)}${tag}</div>`;
      })
      .join('');
    const routeRow = ch.routes[0]
      ? `<div style="font-size:10px;opacity:.78;margin-top:2px;color:#bde9ff">连招：${escapeHtml(ch.routes[0].seq)}</div>`
      : '';
    skills.innerHTML = `${skillRows}<div class="ult"><em>★</em>${escapeHtml(ch.ult.name)}</div>${routeRow}`;
  }

  showRoom(room: RoomStateMsg, h: RoomHandlers) {
    this.roomLayer?.remove();
    const mp = room.maxPlayers;
    const me = room.players.find((p) => p.id === room.selfId);
    const isHost = room.hostId === room.selfId;
    const el = document.createElement('div');
    el.className = 'modal-back';
    const slots = Array.from({ length: mp })
      .map((_, i) => {
        const p = room.players[i];
        if (!p) return `<div class="slot empty">${room.phase === 'select' ? '等待玩家 / 人机' : '空位'}</div>`;
        const ch = p.charId ? getChar(p.charId) : null;
        return `<div class="slot ${p.ready ? 'ready' : ''}">
          <div class="sname"><i style="background:${ch?.color ?? '#6cf5ff'}"></i>${escapeHtml(p.name)}</div>
          <div class="smeta"><span>${ch ? escapeHtml(ch.name) : '未选'}</span><span>${p.bot ? 'AI' : p.online ? '在线' : '掉线'}</span></div>
          ${p.id === room.hostId ? '<span class="tag">房主</span>' : p.ready ? '<span class="tag">已准备</span>' : ''}
        </div>`;
      })
      .join('');
    el.innerHTML = `
      <div class="room-panel">
        <div class="room-head">
          <h3>好友房 · ${mp === 3 ? '三人乱斗' : '1v1 单挑'}</h3>
          <div class="code-block">
            <b>${room.code}</b>
            <button class="copy" data-a="copy">复制邀请链接</button>
          </div>
        </div>
        ${
          room.phase === 'select'
            ? `<div class="size-row">
          <span class="size-label">人数</span>
          <button class="seg ${mp === 2 ? 'on' : ''}" data-size="2"${isHost ? '' : ' disabled'}>1v1 单挑</button>
          <button class="seg ${mp === 3 ? 'on' : ''}" data-size="3"${isHost ? '' : ' disabled'}>三人乱斗</button>
        </div>`
            : ''
        }
        <div class="slots" style="grid-template-columns: repeat(${mp}, 1fr)">${slots}</div>
        <div class="pick-row">
          <span class="size-label">我的角色</span>
          ${CHARS.map((c) => `<button class="chip ${me?.charId === c.id ? 'on' : ''}" data-pick="${c.id}">${AVA[c.id]} ${escapeHtml(c.name)}</button>`).join('')}
        </div>
        <div class="room-actions">
          <button class="pill" data-a="leave">离开</button>
          ${isHost ? '<button class="pill" data-a="bot">＋ 人机</button>' : ''}
          <button class="pill ${me?.ready ? 'on' : ''}" data-a="ready">${me?.ready ? '已准备' : '准备'}</button>
          ${isHost ? '<button class="pill primary" data-a="start">开始对局</button>' : '<span class="pill" style="opacity:.5">等待房主开局</span>'}
        </div>
      </div>
    `;
    this.host.appendChild(el);
    this.roomLayer = el;
    el.querySelector('[data-a="copy"]')?.addEventListener('click', h.onCopy);
    el.querySelector('[data-a="ready"]')?.addEventListener('click', h.onReady);
    el.querySelector('[data-a="bot"]')?.addEventListener('click', h.onAddBot);
    el.querySelector('[data-a="start"]')?.addEventListener('click', h.onStart);
    el.querySelector('[data-a="leave"]')?.addEventListener('click', h.onLeave);
    el.querySelectorAll<HTMLButtonElement>('[data-size]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.disabled) return;
        const n = Number(b.dataset.size) === 3 ? 3 : 2;
        if (n !== mp) h.onSize(n);
      });
    });
    el.querySelectorAll<HTMLButtonElement>('[data-pick]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.pick as CharId;
        if (id && id !== me?.charId) h.onPick(id);
      });
    });
  }

  hideRoom() {
    this.roomLayer?.remove();
    this.roomLayer = null;
  }

  showResult(data: { winner: string | null; players: PlayerResult[]; selfId: string }, h: { onRematch: () => void; onLobby: () => void }) {
    this.hideRoom();
    this.resultLayer?.remove();
    const win = data.winner === data.selfId;
    const me = data.players.find((p) => p.id === data.selfId);
    const rows = data.players
      .map((p) => {
        const ch = getChar(p.charId);
        const cls = [p.id === data.selfId ? 'me' : '', p.id === data.winner ? 'w' : ''].join(' ');
        return `<div class="rv-row ${cls}">
          <i style="background:${ch.color}"></i>
          <span class="rv-name">${escapeHtml(p.name)}${p.bot && !/AI/i.test(p.name) ? ' · AI' : ''}</span>
          <span class="rv-char">${escapeHtml(ch.name)}</span>
          <span class="rv-dmg">${Math.round(p.dmgDealt)}<em>输出</em></span>
          <span class="rv-lives">${'●'.repeat(Math.max(0, p.lives))}</span>
        </div>`;
      })
      .join('');
    const el = document.createElement('div');
    el.className = 'screen result';
    el.innerHTML = `
      <div class="res-head">
        <div class="res-title ${win ? '' : 'lose'}">${win ? 'WIN' : 'LOSE'}</div>
        <div class="res-sub">${win ? 'FLUFFY CHAMPION' : 'THE ROOFTOP REMEMBERS'}</div>
      </div>
      <div class="res-stats">
        <div class="res-cell"><b>${me ? Math.round(me.dmgDealt) : 0}</b><span>输出伤害</span></div>
        <div class="res-cell"><b>${me ? me.comboMax : 0}</b><span>最高连击</span></div>
        <div class="res-cell"><b>${me ? me.lives : 0}</b><span>剩余命数</span></div>
      </div>
      <div class="res-versus">${rows}</div>
      <div class="res-actions">
        <button class="pill primary" data-a="again">再来一局</button>
        <button class="pill" data-a="lobby">返回大厅</button>
      </div>
    `;
    this.host.appendChild(el);
    this.resultLayer = el;
    el.querySelector('[data-a="again"]')?.addEventListener('click', h.onRematch);
    el.querySelector('[data-a="lobby"]')?.addEventListener('click', h.onLobby);
  }

  hideResult() {
    this.resultLayer?.remove();
    this.resultLayer = null;
  }

  get currentChar() {
    return this.charId;
  }

  showRosterInSelect(players: PlayerBrief[]) {
    if (!this.layer) return;
    const el = this.layer.querySelector('.mode-tag:last-of-type');
    if (el) el.textContent = `已就位 ${players.filter((p) => p.online).length}/${players.length}`;
    void this.opts;
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
