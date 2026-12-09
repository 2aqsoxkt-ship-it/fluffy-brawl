import { CHARS, getChar } from '../shared/characters.js';
import type { CharId, PlayerBrief, RoomStateMsg } from '../shared/types.js';
import type { PlayerResult } from '../shared/protocol.js';
import { parseJoinEntry } from '../net/invite.js';
import { RoomInvitePanel } from './room-invite-panel.js';
import { MatchRulesPanel, ruleSummary } from './match-rules-panel.js';
import type { MatchRules } from '../shared/rules.js';
import { normalizeSkillLoadout, resolveLoadout } from '../shared/loadouts.js';
import type { SkillLoadout } from '../shared/loadouts.js';
import { openLoadoutPanel } from './loadout-panel.js';
import type { PracticeBotMode } from '../net/session.js';
import { getStage, isStageId, STAGE_IDS, STAGES } from '../shared/stages.js';
import type { StageId } from '../shared/stages.js';

const AVA: Record<CharId, string> = { duo: '🐾', office: '🪑', girl: '⚡' };

export interface LobbyOpts {
  name: string;
  status: 'connecting' | 'online' | 'offline';
  onQuick: () => void;
  onBrawl: () => void;
  onFriend: () => void;
  onSolo: () => void;
  onJoin: (code: string) => void;
  joinDraft?: string;
  onSettings: (trigger: HTMLElement) => void;
}

export interface SelectOpts {
  mode: string;
  sub: string;
  charId: CharId;
  joinCode?: string;
  stageId?: StageId;
  onStage?: (id: StageId) => void;
  practiceBotMode?: PracticeBotMode;
  rules?: MatchRules;
  rulesScope?: 'solo' | 'prepare';
  onRules?: (rules: MatchRules) => void;
  onPracticeBotMode?: (mode: PracticeBotMode) => void;
  confirmLabel: string;
  onPick: (id: CharId) => void;
  getLoadout?: (char: CharId) => SkillLoadout;
  onLoadout?: (char: CharId, loadout: SkillLoadout) => void;
  onConfirm: () => void;
  onBack: () => void;
  onRotate: (dx: number) => void;
}

export interface RoomHandlers {
  inviteUrl: string | null;
  inviteScope: 'public' | 'lan' | 'local';
  rules: MatchRules;
  onRules?: (rules: MatchRules) => void;
  onStage: (id: StageId) => void;
  onReady: () => void;
  onStart: () => void;
  onAddBot: () => void;
  onLeave: () => void;
  onSize: (n: 2 | 3) => void;
  onPick: (c: CharId) => void;
  onLoadout?: (char: CharId, loadout: SkillLoadout) => void;
}

export class Screens {
  private host: HTMLElement;
  private toastEl: HTMLElement;
  private toastTimer = 0;
  private layer: HTMLElement | null = null;
  private roomLayer: HTMLElement | null = null;
  private invitePanel: RoomInvitePanel;
  private skillGuide: HTMLElement | null = null;
  private rulesPanel: MatchRulesPanel;
  private loadoutClose: (() => void) | null = null;
  private resultLayer: HTMLElement | null = null;
  private charId: CharId = 'duo';
  private opts: SelectOpts | null = null;
  private lobbyStatus: HTMLSpanElement | null = null;

  constructor(host: HTMLElement, toastEl: HTMLElement) {
    this.host = host;
    this.toastEl = toastEl;
    this.invitePanel = new RoomInvitePanel(host);
    this.rulesPanel = new MatchRulesPanel(host);
  }

  private clear() {
    this.closeLoadout();
    this.rulesPanel.close(false);
    this.closeSkillGuide(false);
    this.invitePanel.close(false);
    this.host.innerHTML = '';
    this.layer = null;
    this.roomLayer = null;
    this.resultLayer = null;
  }

  hideAll() {
    this.closeLoadout();
    this.rulesPanel.close(false);
    this.closeSkillGuide(false);
    this.invitePanel.close(false);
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
          <p class="desc">港口、山谷、熔炉。90 秒，2 条命，把对面打出擂台。</p>
        </div>
        <div class="lobby-tools">
          <span class="chip connecting"><i></i><span class="net-txt">连接中</span></span>
          <button type="button" class="toggle settings-trigger" data-a="settings" aria-haspopup="dialog">⚙ 设置</button>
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
          <input inputmode="numeric" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="房号 / 粘贴好友邀请" aria-label="输入房号或粘贴好友邀请" />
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
    const settings = el.querySelector<HTMLButtonElement>('.lobby-tools [data-a="settings"]');
    settings?.addEventListener('click', () => o.onSettings(settings));
    const input = el.querySelector('.join-row input') as HTMLInputElement;
    input.value = o.joinDraft ?? '';
    const joinBtn = el.querySelector('[data-a="join"]') as HTMLButtonElement;
    const doJoin = () => {
      const entry = parseJoinEntry(input.value, location.href);
      if ('error' in entry) {
        this.toast(entry.error === 'other-server' ? '邀请来自另一个游戏地址，请直接打开原链接' : '请输入完整的 4 位房号，或粘贴好友邀请');
        input.setAttribute('aria-invalid', 'true');
        return;
      }
      o.onJoin(entry.code);
    };
    joinBtn.addEventListener('click', doJoin);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doJoin();
    });
    input.addEventListener('input', () => {
      input.removeAttribute('aria-invalid');
    });
    input.addEventListener('paste', (event) => {
      const value = event.clipboardData?.getData('text') ?? '';
      if (!value) return;
      const entry = parseJoinEntry(value, location.href);
      if ('code' in entry) {
        event.preventDefault();
        input.value = entry.code;
        input.removeAttribute('aria-invalid');
      }
    });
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
        <div class="select-options">
          ${o.stageId ? stageSelector(o.stageId) : o.joinCode ? `<span class="mode-tag">ROOM <b>${escapeHtml(o.joinCode)}</b></span>` : '<span class="mode-tag">SELECT YOUR FIGHTER</span>'}
          ${o.practiceBotMode ? practiceBotSelector(o.practiceBotMode) : ''}
          ${o.rules && o.onRules ? `<button type="button" class="match-rules-trigger" data-a="rules" aria-haspopup="dialog" title="${escapeHtml(ruleSummary(o.rules))}">对局规则</button>` : ''}
        </div>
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
    onStageChoice(el, o.onStage);
    const rulesButton = el.querySelector<HTMLButtonElement>('[data-a="rules"]');
    if (rulesButton && o.rules && o.onRules) {
      let current = o.rules;
      rulesButton.onclick = () => this.rulesPanel.open(current, el, o.rulesScope ?? 'solo', next => {
        current = next;
        rulesButton.title = ruleSummary(next);
        o.onRules?.(next);
      });
    }
    el.querySelector<HTMLSelectElement>('.practice-bot-picker select')?.addEventListener('change', (ev) => {
      const value = (ev.currentTarget as HTMLSelectElement).value;
      if (value === 'active' || value === 'stationary') o.onPracticeBotMode?.(value);
    });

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
    const resolved = resolveLoadout(id, this.opts?.getLoadout?.(id));
    const skillRows = resolved.skills
      .map((s, idx) => {
        const tag = s.tags[0] ? `<b style="margin-left:4px;font-size:9px;color:${s.breaker ? '#ffd166' : '#6cf5ff'}">[${escapeHtml(s.tags[0])}]</b>` : '';
        return `<div><em>${nums[idx]}</em>${s.icon} ${escapeHtml(s.name)}${tag}</div>`;
      })
      .join('');
    skills.innerHTML = `${skillRows}<div class="ult"><em>★</em>${escapeHtml(resolved.ult.name)}</div>
      <div class="skill-actions">
        <button type="button" class="skill-guide-trigger" data-a="skill-guide" aria-haspopup="dialog">招式说明</button>
        ${this.opts?.onLoadout ? '<button type="button" class="skill-guide-trigger" data-a="loadout" aria-haspopup="dialog">自选配招</button>' : ''}
      </div>`;
    skills.querySelector<HTMLButtonElement>('[data-a="skill-guide"]')!.onclick = () => this.openSkillGuide();
    const loadoutButton = skills.querySelector<HTMLButtonElement>('[data-a="loadout"]');
    if (loadoutButton) loadoutButton.onclick = () => {
      this.closeLoadout();
      this.loadoutClose = openLoadoutPanel({
        charId: id, loadout: normalizeSkillLoadout(this.opts?.getLoadout?.(id), id), trigger: loadoutButton,
        onConfirm: loadout => {
          this.opts?.onLoadout?.(id, loadout);
          this.selectChar(id);
          this.layer?.querySelector<HTMLElement>('[data-a="loadout"]')?.focus({ preventScroll: true });
        },
      });
    };
  }

  private openSkillGuide() {
    if (this.skillGuide || !this.layer?.classList.contains('select')) return;
    const ch = getChar(this.charId);
    const resolved = resolveLoadout(ch.id, this.opts?.getLoadout?.(ch.id));
    const nums = ['①', '②', '③'];
    const upgrades = ['命中后，可用闪避取消收招。', '命中留下标记，再用普攻击中可打断对手。', '命中后获得一次架势保护，抵抗下次非大招命中的硬直。'];
    const layer = document.createElement('div');
    layer.className = 'skill-guide-overlay';
    layer.innerHTML = `
      <section class="skill-guide-card" role="dialog" aria-modal="true" aria-labelledby="skill-guide-title">
        <header><div><p>招式说明 · ${escapeHtml(ch.short)}</p><h2 id="skill-guide-title">${escapeHtml(ch.name)}</h2></div>
          <button type="button" aria-label="关闭招式说明">×</button>
        </header>
        <div class="skill-guide-grid">
          ${resolved.skills.map((s,i) => `<article><h3><span>${nums[i]}</span> ${escapeHtml(s.name)} <small>${s.cd} 秒 · ${s.staminaCost ?? '–'} 体力</small></h3>
            <p>${escapeHtml(s.desc)}</p><p class="skill-guide-level"><b>升到 Lv2</b> ${escapeHtml(upgrades[i])}</p>
            <div class="skill-guide-tags">${s.tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</div>
          </article>`).join('')}
          <article class="skill-guide-ult"><h3><span>✦</span> ${escapeHtml(resolved.ult.name)} <small>满能量 · ${resolved.ult.staminaCost} 体力</small></h3><p>${escapeHtml(resolved.ult.desc)}</p><p class="skill-guide-level"><b>升到 Lv2</b> 开大时解除减速，短时间免受减速。</p></article>
        </div>
        ${ch.routes.length ? `<div class="skill-guide-routes"><h3>连招参考</h3>${ch.routes.map(route => `<p><b>${escapeHtml(route.name)}</b> ${escapeHtml(route.seq)}</p>`).join('')}</div>` : ''}
      </section>
    `;
    const close = layer.querySelector('button')!;
    this.layer.inert = true;
    this.host.append(layer);
    this.skillGuide = layer;
    close.addEventListener('click', () => this.closeSkillGuide());
    layer.addEventListener('click', (e) => { if (e.target === layer) this.closeSkillGuide(); });
    layer.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.closeSkillGuide(); }
      else if (e.key === 'Tab') { e.preventDefault(); close.focus(); }
    });
    close.focus({ preventScroll: true });
  }

  private closeLoadout() {
    this.loadoutClose?.();
    this.loadoutClose = null;
  }

  private closeSkillGuide(restoreFocus = true) {
    if (!this.skillGuide) return;
    this.skillGuide.remove();
    this.skillGuide = null;
    const select = this.layer;
    if (!select || !select.classList.contains('select')) return;
    select.inert = false;
    if (restoreFocus) select.querySelector<HTMLElement>('[data-a="skill-guide"]')?.focus({ preventScroll: true });
  }

  setRoomRequestPending(label: string | null) {
    const confirm = this.layer?.querySelector<HTMLButtonElement>('[data-a="confirm"]');
    const back = this.layer?.querySelector<HTMLButtonElement>('[data-a="back"]');
    const caption = confirm?.querySelector('span');
    if (confirm && caption) {
      confirm.disabled = label !== null;
      confirm.setAttribute('aria-busy', String(label !== null));
      if (label && confirm.dataset.originalLabel === undefined) confirm.dataset.originalLabel = caption.textContent ?? '';
      caption.textContent = label ?? confirm.dataset.originalLabel ?? caption.textContent;
    }
    if (back) back.disabled = label !== null;
  }

  showRoom(room: RoomStateMsg, h: RoomHandlers) {
    this.closeSkillGuide(false);
    this.roomLayer?.remove();
    const mp = room.maxPlayers;
    const me = room.players.find((p) => p.id === room.selfId);
    const isHost = room.hostId === room.selfId;
    const el = document.createElement('div');
    el.className = 'modal-back';
    el.dataset.roomCode = room.code;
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
            <button type="button" class="copy room-invite-trigger" data-a="invite" aria-haspopup="dialog">邀请好友</button>
          </div>
        </div>
        <div class="room-stage">
          ${isHost ? stageSelector(getStage(room.stageId).id) : `<span class="mode-tag">地图 <b>${escapeHtml(getStage(room.stageId).name)}</b></span>`}
        </div>
        <div class="room-rule-summary"><span>${escapeHtml(ruleSummary(h.rules))}</span>${isHost && h.onRules
          ? '<button type="button" class="match-rules-trigger" data-a="rules" aria-haspopup="dialog">对局规则</button>' : ''}</div>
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
          ${me?.charId && h.onLoadout ? '<button type="button" class="chip" data-a="loadout" aria-haspopup="dialog">自选配招</button>' : ''}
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
    this.invitePanel.syncRoom(room.code, el);
    this.rulesPanel.syncRoom(room.code, el);
    const loadoutButton = el.querySelector<HTMLButtonElement>('[data-a="loadout"]');
    if (loadoutButton && me?.charId && h.onLoadout) loadoutButton.onclick = () => {
      if (!me.charId) return;
      const charId = me.charId;
      this.closeLoadout();
      this.loadoutClose = openLoadoutPanel({
        charId, loadout: normalizeSkillLoadout(me.loadout, charId), trigger: loadoutButton,
        onConfirm: loadout => h.onLoadout?.(charId, loadout),
      });
    };
    el.querySelector('[data-a="rules"]')?.addEventListener('click', () => {
      if (h.onRules) this.rulesPanel.open(h.rules, el, room.code, h.onRules);
    });
    el.querySelector('[data-a="invite"]')?.addEventListener('click', () => {
      this.invitePanel.open({ code: room.code, url: h.inviteUrl, scope: h.inviteScope }, el);
    });
    el.querySelector('[data-a="ready"]')?.addEventListener('click', h.onReady);
    el.querySelector('[data-a="bot"]')?.addEventListener('click', h.onAddBot);
    el.querySelector('[data-a="start"]')?.addEventListener('click', h.onStart);
    el.querySelector('[data-a="leave"]')?.addEventListener('click', h.onLeave);
    onStageChoice(el, h.onStage);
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
    this.closeLoadout();
    this.rulesPanel.close(false);
    this.invitePanel.close(false);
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

function stageSelector(selected: StageId) {
  return `<label class="stage-picker"><span>地图</span><select aria-label="选择地图">${STAGE_IDS.map((id) =>
    `<option value="${id}"${selected === id ? ' selected' : ''}>${escapeHtml(STAGES[id].name)}</option>`).join('')}</select></label>`;
}

function practiceBotSelector(selected: PracticeBotMode) {
  return `<label class="practice-bot-picker">
    <span>人机</span>
    <select aria-label="练习人机行为">
      <option value="active"${selected === 'active' ? ' selected' : ''}>可动</option>
      <option value="stationary"${selected === 'stationary' ? ' selected' : ''}>不可动（站桩）</option>
    </select>
  </label>`;
}

function onStageChoice(el: HTMLElement, apply?: (id: StageId) => void) {
  el.querySelector<HTMLSelectElement>('.stage-picker select')?.addEventListener('change', (ev) => {
    const id = (ev.currentTarget as HTMLSelectElement).value;
    if (isStageId(id)) apply?.(id);
  });
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
