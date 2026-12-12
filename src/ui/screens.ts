import { mountSkillVideo, closeSkillVideos } from './skill-demo.js';
import { getSkillMechanic, getSkillTargeting } from '../shared/skill-mechanics.js';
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
import { getUtility } from '../shared/utility.js';
import type { UtilityId } from '../shared/utility.js';
import { CombatUtilityPanel } from './combat-utility-panel.js';

const AVA: Record<CharId, string> = { duo: '🐾', office: '🪑', girl: '⚡' };

export interface LobbyOpts {
  name: string;
  status: 'connecting' | 'online' | 'offline';
  onQuick: () => void;
  onBrawl: () => void;
  onFriend: () => void;
  onSolo: () => void;
  onChallenge?: () => void;
  onJoin: (code: string) => void;
  joinDraft?: string;
  onSettings: (trigger: HTMLElement) => void;
}

export interface ResultContext {
  stageId?: StageId;
  modeLabel?: string;
  rematchLabel?: string;
}

export interface SelectOpts {
  mode: string;
  sub: string;
  charId: CharId;
  fixedChar?: boolean;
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
  utilityId?: UtilityId;
  onUtility?: (utilityId: UtilityId) => void;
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
  onUtility?: (utilityId: UtilityId) => void;
}

export class Screens {
  private host: HTMLElement;
  private toastEl: HTMLElement;
  private toastTimer = 0;
  private layer: HTMLElement | null = null;
  private roomLayer: HTMLElement | null = null;
  private invitePanel: RoomInvitePanel;
  private skillGuide: HTMLElement | null = null;
  private controlGuide: { overlay: HTMLElement; trigger: HTMLButtonElement; lobby: HTMLElement; inert: boolean } | null = null;
  private rulesPanel: MatchRulesPanel;
  private loadoutClose: (() => void) | null = null;
  private utilityPanel: CombatUtilityPanel;
  private resultLayer: HTMLElement | null = null;
  private charId: CharId = 'duo';
  private opts: SelectOpts | null = null;
  private lobbyStatus: HTMLSpanElement | null = null;

  constructor(host: HTMLElement, toastEl: HTMLElement) {
    this.host = host;
    this.toastEl = toastEl;
    this.invitePanel = new RoomInvitePanel(host);
    this.rulesPanel = new MatchRulesPanel(host);
    this.utilityPanel = new CombatUtilityPanel(host);
  }

  private clear() {
    this.utilityPanel.close(false);
    this.closeLoadout();
    this.rulesPanel.close(false);
    this.closeSkillGuide(false);
    this.closeControlGuide(false);
    this.invitePanel.close(false);
    this.host.innerHTML = '';
    this.layer = null;
    this.roomLayer = null;
    this.resultLayer = null;
  }

  hideAll() {
    this.utilityPanel.close(false);
    this.closeLoadout();
    this.rulesPanel.close(false);
    this.closeSkillGuide(false);
    this.closeControlGuide(false);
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
    chip.className = `chip lobby-network ${status === 'online' ? '' : status === 'offline' ? 'off' : 'connecting'}`;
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
          <span class="kicker">FLUFFY BRAWL · 3D ARENA</span>
          <h1>毛茸茸乱斗</h1>
          <p class="desc">选个角色，抢住高地，把对手打出擂台。</p>
        </div>
        <div class="lobby-tools">
          <span class="chip connecting lobby-network" title="联机状态"><i aria-hidden="true"></i><span class="net-txt">连接中</span></span>
          <button type="button" class="toggle lobby-guide-trigger" data-a="guide" aria-haspopup="dialog" aria-expanded="false">操作指南</button>
          <button type="button" class="toggle settings-trigger" data-a="settings" aria-haspopup="dialog"><span aria-hidden="true">⚙</span> 设置</button>
        </div>
      </div>
      <div class="lobby-menu">
        <section class="lobby-group" aria-labelledby="lobby-play-title">
          <h2 id="lobby-play-title">对战</h2>
          <div class="lobby-actions lobby-actions-play">
            <button type="button" class="btn-big primary" data-a="quick"><span>快速对战</span><small>1 对 1 · 人机可补位</small></button>
            <button type="button" class="btn-big" data-a="brawl"><span>三人乱斗</span><small>三人各自为战</small></button>
            <button type="button" class="btn-big" data-a="friend"><span>好友开房</span><small>邀好友，自选规则</small></button>
          </div>
        </section>
        <section class="lobby-group" aria-labelledby="lobby-practice-title">
          <h2 id="lobby-practice-title">训练</h2>
          <div class="lobby-actions lobby-actions-practice">
            <button type="button" class="btn-big ghost" data-a="solo"><span>单机练习</span><small>站桩或实战人机</small></button>
            ${o.onChallenge ? '<button type="button" class="btn-big lobby-challenge" data-a="challenge"><span>训练挑战</span><small>按目标练习技巧</small></button>' : ''}
          </div>
        </section>
      </div>
      <div class="lobby-foot">
        <div class="join-row">
          <input inputmode="numeric" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="房号 / 粘贴好友邀请" aria-label="输入房号或粘贴好友邀请" />
          <button type="button" data-a="join">加入房间</button>
        </div>
        <span class="lobby-profile" title="${escapeHtml(o.name)}">当前昵称 · ${escapeHtml(o.name)}</span>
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
        if (a === 'challenge') o.onChallenge?.();
      });
    });
    const settings = el.querySelector<HTMLButtonElement>('.lobby-tools [data-a="settings"]');
    settings?.addEventListener('click', () => o.onSettings(settings));
    const guide = el.querySelector<HTMLButtonElement>('[data-a="guide"]');
    guide?.addEventListener('click', () => this.openControlGuide(el, guide));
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

  private openControlGuide(lobby: HTMLElement, trigger: HTMLButtonElement) {
    if (this.controlGuide) return;
    const overlay = document.createElement('div');
    overlay.className = 'control-guide-overlay';
    overlay.innerHTML = `
      <section class="control-guide-card" role="dialog" aria-modal="true" aria-labelledby="control-guide-title">
        <header class="control-guide-head">
          <div><p>上场前</p><h2 id="control-guide-title">操作指南</h2></div>
          <button type="button" class="close-guide" data-guide="close" aria-label="关闭操作指南">×</button>
        </header>
        <div class="control-guide-grid">
          <section aria-labelledby="guide-touch-title">
            <h3 id="guide-touch-title">手机触控</h3>
            <dl>
              <div><dt>移动</dt><dd>左侧摇杆；推到外圈冲刺</dd></div>
              <div><dt>普攻</dt><dd>按下即出招，自动转向攻击圈内的对手。继续按住，按钮亮起后松手可接蓄力重击。</dd></div>
              <div><dt>技能</dt><dd>点按施放；可瞄准的技能可拖动后松手</dd></div>
              <div><dt>防守</dt><dd>点「闪/挡」闪避，长按格挡</dd></div>
              <div><dt>其他</dt><dd>右侧大招、战术技；仅猫狗可以换位</dd></div>
            </dl>
          </section>
          <section aria-labelledby="guide-keyboard-title">
            <h3 id="guide-keyboard-title">电脑键盘</h3>
            <dl>
              <div><dt>移动</dt><dd><kbd>WASD</kbd> / <kbd>方向键</kbd>；按住 <kbd>Shift</kbd> 冲刺</dd></div>
              <div><dt>普攻</dt><dd><kbd>J</kbd> 普攻 · <kbd>O</kbd> 蓄力重击</dd></div>
              <div><dt>技能</dt><dd><kbd>K</kbd> 技能 1 · <kbd>L</kbd> 技能 2 · <kbd>I</kbd> 技能 3</dd></div>
              <div><dt>防守</dt><dd><kbd>空格</kbd> 闪避 · 按住 <kbd>H</kbd> 格挡</dd></div>
              <div><dt>其他</dt><dd><kbd>U</kbd> 大招 · <kbd>F</kbd> 战术技 · <kbd>E</kbd> 猫狗换位</dd></div>
            </dl>
          </section>
        </div>
        <footer class="control-guide-foot"><p>地面圆圈是普攻范围；按钮上的圆环是收招间隔，走完再接下一击。技能耗蓝，冲刺耗体力；大招还要满能量。</p><button type="button" class="pill primary" data-guide="done">知道了</button></footer>
      </section>`;
    this.controlGuide = { overlay, trigger, lobby, inert: lobby.inert };
    this.host.append(overlay);
    lobby.inert = true;
    trigger.setAttribute('aria-expanded', 'true');
    const close = overlay.querySelector<HTMLButtonElement>('[data-guide="close"]')!;
    const done = overlay.querySelector<HTMLButtonElement>('[data-guide="done"]')!;
    for (const button of [close, done]) button.addEventListener('click', () => this.closeControlGuide());
    overlay.addEventListener('click', (e) => { if (e.target === overlay) this.closeControlGuide(); });
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.closeControlGuide();
      } else if (e.key === 'Tab' && document.activeElement === (e.shiftKey ? close : done)) {
        e.preventDefault();
        (e.shiftKey ? done : close).focus({ preventScroll: true });
      }
    });
    close.focus({ preventScroll: true });
  }

  private closeControlGuide(restoreFocus = true) {
    const guide = this.controlGuide;
    if (!guide) return;
    this.controlGuide = null;
    guide.overlay.remove();
    guide.lobby.inert = guide.inert;
    guide.trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus && guide.trigger.isConnected) guide.trigger.focus({ preventScroll: true });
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
          ${o.stageId ? stageSelector(o.stageId) : o.joinCode ? `<span class="mode-tag">ROOM <b>${escapeHtml(o.joinCode)}</b></span>` : o.fixedChar ? '<span class="mode-tag">本课固定角色</span>' : '<span class="mode-tag">SELECT YOUR FIGHTER</span>'}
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
      ${o.onUtility ? '<button type="button" class="select-utility-trigger" data-a="utility-pick" aria-haspopup="dialog" aria-expanded="false"></button>' : ''}
      <button class="confirm-btn" data-a="confirm"><span>${escapeHtml(o.confirmLabel)}</span><small>READY</small></button>
    `;
    this.host.appendChild(el);
    this.layer = el;

    const cards = el.querySelector('.sel-cards') as HTMLDivElement;
    for (const c of CHARS) {
      if (o.fixedChar && c.id !== o.charId) continue;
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
    const utility = el.querySelector<HTMLButtonElement>('[data-a="utility-pick"]');
    if (utility && o.onUtility) {
      let selected = getUtility(o.utilityId).id;
      const label = () => { utility.textContent = '战术技 · ' + getUtility(selected).name; };
      label();
      utility.onclick = () => this.utilityPanel.open(utility, selected, next => {
        selected = next;
        label();
        o.onUtility?.(next);
      });
    }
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
    const counterHelp: Record<CharId, string> = {
      duo: '白团领队时，阿黄接力挑空；阿黄领队时，白团从侧面甩开对手。',
      office: '转椅回击能破防，并让对手减速。',
      girl: '擦身反斩会侧移半步，打完不留在原地。',
    };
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
    const selected = this.opts?.getLoadout?.(ch.id);
    const resolved = resolveLoadout(ch.id, selected);
    const mechanic = (id: string, slot?: number) => {
      const spec = getSkillMechanic(id, slot === undefined ? 'base' : selected?.[slot] ?? 'base');
      return spec ? `<p class="skill-mechanic-copy"><b>${escapeHtml(spec.label)}</b> ${escapeHtml(spec.description)}</p><p class="skill-counter-copy"><b>怎么躲</b> ${escapeHtml(spec.counterplay)}</p>` : '';
    };
    const controls = (id: string) => {
      const target = getSkillTargeting(id);
      return '<p class="skill-guide-level"><b>' + escapeHtml(target.label) + '</b> ' +
        escapeHtml(target.controls) + '</p>';
    };
    const nums = ['①', '②', '③'];
    const counterHelp: Record<CharId, string> = {
      duo: '白团领队时，阿黄接力挑空；阿黄领队时，白团从侧面甩开对手。',
      office: '转椅回击能破防，并让对手减速。',
      girl: '擦身反斩会侧移半步，打完不留在原地。',
    };
    const upgrades = ['命中后，可用闪避取消收招。', '命中留下标记。你的下一次普攻击中标记目标时，消耗标记并提高伤害 25%。', '命中后获得一次架势保护，抵抗下次非大招命中的硬直。'];
    const supportUpgrades: Record<string, string> = {
      'relay-shield': '护盾完全吸收非大招技能的伤害时，不会被这次命中打断。破防和技能附带效果仍然生效。',
      'desk-cleanse': '成功解除控制或封招时，恢复一格闪避。',
      'light-step': '施放时解除已有的禁跑。减速和冰冻不解除。',
    };
    const layer = document.createElement('div');
    layer.className = 'skill-guide-overlay';
    layer.innerHTML = `
      <section class="skill-guide-card" role="dialog" aria-modal="true" aria-labelledby="skill-guide-title">
        <header><div><p>招式说明 · ${escapeHtml(ch.short)}</p><h2 id="skill-guide-title">${escapeHtml(ch.name)}</h2></div>
          <button type="button" aria-label="关闭招式说明">×</button>
        </header>
        <div class="skill-guide-grid">
          ${resolved.skills.map((s,i) => `<article><h3><span>${nums[i]}</span> ${escapeHtml(s.name)} <small>${s.cd} 秒 · ${s.manaCost} 蓝</small></h3>
            ${mechanic(s.id,i) || `<p>${escapeHtml(s.desc)}</p>`}${controls(s.id)}<p class="skill-guide-level"><b>升到 Lv2</b> ${escapeHtml(s.support ? supportUpgrades[s.support] : upgrades[i])}</p>
            <div class="skill-guide-tags">${s.tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}</div>
          </article>`).join('')}
          <article class="skill-guide-ult"><h3><span>✦</span> ${escapeHtml(resolved.ult.name)} <small>满能量 · ${resolved.ult.manaCost} 蓝</small></h3>${mechanic(resolved.ult.id) || `<p>${escapeHtml(resolved.ult.desc)}</p>`}${controls(resolved.ult.id)}<p class="skill-guide-level"><b>升到 Lv2</b> 开大时解除减速，短时间免受减速。</p><p class="skill-guide-level">大招开始时全场暂停半秒，画面恢复后仍可闪避。</p></article>
        </div>
        <div class="skill-guide-routes"><h3>专属反击</h3><p><b>完美闪避后</b> 用普攻或近身招式命中。${escapeHtml(counterHelp[ch.id])}</p></div>
        ${ch.routes.length ? `<div class="skill-guide-routes"><h3>连招参考</h3>${ch.routes.map(route => `<p><b>${escapeHtml(route.name)}</b> ${escapeHtml(route.seq)}</p>`).join('')}</div>` : ''}
      </section>
    `;
    const close = layer.querySelector('button')!;
    const cards = Array.from(layer.querySelectorAll<HTMLElement>('.skill-guide-grid > article'));
    resolved.skills.forEach((s,i) => mountSkillVideo(cards[i], {charId:ch.id,slot:i as 0|1|2,variant:selected?.[i] ?? 'base',label:s.name}));
    mountSkillVideo(cards[3],{charId:ch.id,slot:'ult',label:resolved.ult.name});
    this.layer.inert = true;
    this.host.append(layer);
    this.skillGuide = layer;
    close.addEventListener('click', () => this.closeSkillGuide());
    layer.addEventListener('click', (e) => { if (e.target === layer) this.closeSkillGuide(); });
    layer.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.closeSkillGuide(); }
      else if (e.key === 'Tab') {
        const stops = Array.from(layer.querySelectorAll<HTMLElement>('button:not([disabled]), video[controls], a[href], [tabindex="0"]')).filter(el=>el.getClientRects().length);
        const active = document.activeElement;
        if (e.shiftKey ? active===stops[0] : active===stops.at(-1)) {
          e.preventDefault();
          (e.shiftKey ? stops.at(-1) : stops[0])?.focus();
        }
      }
    });
    close.focus({ preventScroll: true });
  }

  private closeLoadout() {
    this.loadoutClose?.();
    this.loadoutClose = null;
  }

  private closeSkillGuide(restoreFocus = true) {
    if (!this.skillGuide) return;
    closeSkillVideos(this.skillGuide);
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
    const utility = this.layer?.querySelector<HTMLButtonElement>('[data-a="utility-pick"]');
    if (utility) utility.disabled = label !== null;
  }

  showRoom(room: RoomStateMsg, h: RoomHandlers) {
    this.closeSkillGuide(false);
    this.roomLayer?.remove();
    const mp = room.maxPlayers;
    const me = room.players.find((p) => p.id === room.selfId);
    const isHost = room.hostId === room.selfId;
    const el = document.createElement('div');
    el.className = 'modal-back';
    if (h.onUtility) el.classList.add('utility-room-layer');
    el.dataset.roomCode = room.code;
    const preparation = room.modelPreparation;
    const modelNotes: string[] = [];
    if (preparation) {
      const names = (ids: string[]) => room.players.filter(p => ids.includes(p.id)).map(p => p.name).join('、');
      if (preparation.refresh.length) modelNotes.push(`${names(preparation.refresh)}需刷新到最新版再开局`);
      const loading = preparation.waiting.filter(id => !preparation.refresh.includes(id));
      if (loading.length) modelNotes.push(`${names(loading)}正在加载本局原版角色`);
      if (!preparation.waiting.length) modelNotes.push('本局原版角色已加载');
      const offline = room.players.filter(p => !p.bot && !p.online);
      if (offline.some(p => p.id === room.hostId)) modelNotes.push('房主正在重连，等房主回来再开局');
      const substitutes = offline.filter(p => p.id !== room.hostId);
      if (substitutes.length) modelNotes.push(`${substitutes.map(p => p.name).join('、')}已掉线，开局后由人机暂代`);
    }
    const slots = Array.from({ length: mp })
      .map((_, i) => {
        const p = room.players[i];
        if (!p) return `<div class="slot empty">${room.phase === 'select' ? '等待玩家 / 人机' : '空位'}</div>`;
        const ch = p.charId ? getChar(p.charId) : null;
        return `<div class="slot ${p.ready ? 'ready' : ''}">
          <div class="sname"><i style="background:${ch?.color ?? '#6cf5ff'}"></i><span>${escapeHtml(p.name)}</span></div>
          <div class="smeta"><span>${ch ? escapeHtml(ch.name) : '未选'}</span><span>${p.bot ? 'AI' : p.online ? '在线' : '掉线'}</span></div>
          ${p.id === room.hostId ? '<span class="tag">房主</span>' : p.ready ? '<span class="tag">已准备</span>' : ''}
        </div>`;
      })
      .join('');
    el.innerHTML = `
      <div class="room-panel${h.onUtility ? ' room-with-utility' : ''}">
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
        ${modelNotes.length ? `<p class="room-model-state" role="status">${escapeHtml(modelNotes.join('；'))}</p>` : ''}
        <div class="pick-row">
          <span class="size-label">我的角色</span>
          ${CHARS.map((c) => `<button class="chip ${me?.charId === c.id ? 'on' : ''}" data-pick="${c.id}">${AVA[c.id]} ${escapeHtml(c.name)}</button>`).join('')}
          ${me?.charId && h.onLoadout ? '<button type="button" class="chip" data-a="loadout" aria-haspopup="dialog">自选配招</button>' : ''}
          ${me && h.onUtility ? '<button type="button" class="chip combat-utility-room-trigger" data-a="utility-pick" aria-haspopup="dialog" aria-expanded="false"></button>' : ''}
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
    const utility = el.querySelector<HTMLButtonElement>('[data-a="utility-pick"]');
    if (utility && h.onUtility) {
      const current = getUtility(me?.utilityId);
      utility.textContent = '战术技 · ' + current.name;
      utility.onclick = () => this.utilityPanel.open(utility, current.id, next => h.onUtility?.(next), room.code);
    }
    this.utilityPanel.syncRoom(room.code, utility);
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
    if (this.roomLayer) this.utilityPanel.close(false);
    this.closeLoadout();
    this.rulesPanel.close(false);
    this.invitePanel.close(false);
    this.roomLayer?.remove();
    this.roomLayer = null;
  }

  showResult(
    data: { winner: string | null; players: PlayerResult[]; selfId: string; context?: ResultContext },
    h: { onRematch: () => void; onLobby: () => void; onReconfigure?: () => void },
  ) {
    this.hideRoom();
    this.resultLayer?.remove();
    this.closeControlGuide(false);
    const outcome = data.winner === null ? 'draw' : data.winner === data.selfId ? 'win' : 'lose';
    const outcomeTitle = { win: '胜利', draw: '平局', lose: '落败' }[outcome];
    const me = data.players.find((p) => p.id === data.selfId);
    const winner = data.players.find((p) => p.id === data.winner);
    const context = [data.context?.modeLabel, data.context?.stageId ? getStage(data.context.stageId).name : undefined]
      .filter((value): value is string => !!value)
      .map(escapeHtml)
      .join(' · ');
    const titleLine = outcome === 'draw' ? '这局没有分出胜负'
      : outcome === 'win' ? '你赢下了这局'
        : winner ? `获胜：${winner.name}` : '本局已结束';
    const rows = [...data.players]
      .sort((a, b) => Number(b.id === data.winner) - Number(a.id === data.winner) || b.lives - a.lives || b.dmgDealt - a.dmgDealt)
      .map((p) => {
        const ch = getChar(p.charId);
        const cls = [p.id === data.selfId ? 'me' : '', p.id === data.winner ? 'w' : ''].join(' ');
        const name = escapeHtml(p.name);
        const tags = [p.id === data.selfId ? '你' : '', p.id === data.winner ? '胜者' : '', p.bot ? '人机' : ''].filter(Boolean);
        return `<li class="rv-row ${cls}">
          <i style="background:${ch.color}" aria-hidden="true"></i>
          <div class="rv-who">
            <div class="rv-name" title="${name}">${name}</div>
            <div class="rv-char">${escapeHtml(ch.name)}${tags.length ? ' · ' + tags.join(' · ') : ''}</div>
          </div>
          <span class="rv-dmg" aria-label="伤害 ${Math.round(p.dmgDealt)}">${Math.round(p.dmgDealt)}</span>
          <span class="rv-lives" aria-label="剩余 ${p.lives} 条命">${p.lives}</span>
        </li>`;
      })
      .join('');
    const el = document.createElement('div');
    el.className = 'screen result';
    el.dataset.outcome = outcome;
    el.innerHTML = `
      <section class="res-shell" role="dialog" aria-modal="true" aria-labelledby="res-title">
        <div class="res-body">
          <section class="res-summary" aria-label="我的战绩">
            <header class="res-head">
              <p class="res-kicker">对局结算${context ? ' / ' + context : ''}</p>
              <h2 class="res-title ${outcome}" id="res-title" tabindex="-1">${outcomeTitle}</h2>
              <div class="res-sub">${escapeHtml(titleLine)}</div>
            </header>
            <dl class="res-stats">
              <div class="res-cell"><dt><span>输出伤害</span></dt><dd><b>${me ? Math.round(me.dmgDealt) : '—'}</b></dd></div>
              <div class="res-cell"><dt><span>最高连击</span></dt><dd><b>${me ? me.comboMax : '—'}</b></dd></div>
              <div class="res-cell"><dt><span>剩余命数</span></dt><dd><b>${me ? me.lives : '—'}</b></dd></div>
            </dl>
          </section>
          <section class="res-roster" aria-labelledby="res-roster-title">
            <h3 id="res-roster-title">本局玩家</h3>
            <div class="rv-legend" aria-hidden="true"><span>玩家</span><span>伤害</span><span>余命</span></div>
            <ul class="res-versus">${rows}</ul>
          </section>
        </div>
        <footer class="res-actions">
          <button type="button" class="pill" data-a="lobby">返回大厅</button>
          ${h.onReconfigure ? '<button type="button" class="pill" data-a="reconfigure">换图或角色</button>' : ''}
          <button type="button" class="pill primary" data-a="again">${escapeHtml(data.context?.rematchLabel ?? '再来一局')}</button>
        </footer>
      </section>
    `;
    this.host.appendChild(el);
    this.resultLayer = el;
    const again = el.querySelector<HTMLButtonElement>('[data-a="again"]')!;
    const lobby = el.querySelector<HTMLButtonElement>('[data-a="lobby"]')!;
    const reconfigure = el.querySelector<HTMLButtonElement>('[data-a="reconfigure"]');
    const heading = el.querySelector<HTMLElement>('#res-title')!;
    again.addEventListener('click', h.onRematch);
    lobby.addEventListener('click', h.onLobby);
    if (reconfigure && h.onReconfigure) reconfigure.addEventListener('click', h.onReconfigure);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.repeat) {
        e.preventDefault();
        h.onLobby();
      } else if (e.key === 'Tab' &&
          (document.activeElement === heading || document.activeElement === (e.shiftKey ? lobby : again))) {
        e.preventDefault();
        (e.shiftKey ? again : lobby).focus({ preventScroll: true });
      }
    });
    heading.focus({ preventScroll: true });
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

const MAP_NOTES: Record<StageId, string> = {
  harbor: '装卸坡道 · 双侧货场',
  rail: '高站台 · 低轨道',
  forge: '中央高台 · 两翼绕行',
  canyon: '深谷主道 · 双侧山脊',
};

function stageSelector(selected: StageId) {
  return `<button type="button" class="stage-picker" data-a="stage-pick" data-stage-current="${selected}"
    aria-haspopup="dialog" aria-expanded="false"><span class="stage-picker__tag">选地图 · ${STAGE_IDS.length} 张</span>
    <strong>${escapeHtml(STAGES[selected].name)}</strong><span aria-hidden="true">▾</span></button>`;
}

function mapSilhouette(id: StageId) {
  const polygon = STAGES[id].boundary;
  const bound = Math.max(...polygon.map(p => Math.max(Math.abs(p.x), Math.abs(p.z) * 1.6)));
  const pos = polygon.map(p => `${(32 + p.x*26/bound).toFixed(2)},${(19 + p.z*24/bound).toFixed(2)}`).join(' ');
  return `<svg class="stage-map-shape" aria-hidden="true" viewBox="0 0 64 38"><polygon points="${pos}"/>
    <path d="${id === 'canyon' ? 'M10 22 23 16 37 22 54 15 M11 25 23 21 37 26 52 20'
      : id === 'rail' ? 'M13 16 H51 M13 22 H51 M21 16 V22 M32 16 V22 M43 16 V22'
      : id === 'forge' ? 'M22 19 28 13 H36 L42 19 36 25 H28 Z' : 'M13 14 H51 M13 25 H51 M23 14 L26 21 M41 25 L38 18'}"/></svg>`;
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
  const trigger = el.querySelector<HTMLButtonElement>('[data-a="stage-pick"]');
  if (!trigger || !apply) return;
  trigger.onclick = () => {
    const picked = getStage(trigger.dataset.stageCurrent).id;
    const overlay = document.createElement('div');
    overlay.className = 'stage-map-overlay';
    overlay.innerHTML = `<section class="stage-map-panel" role="dialog" aria-modal="true" aria-label="选择地图">
      <header><div><small>ARENA SELECT · 0${STAGE_IDS.length}</small><h2>选择对战地图</h2></div>
      <button type="button" class="ghost-btn" data-map-close>返回</button></header>
      <div class="stage-map-grid">${STAGE_IDS.map(id => `<button type="button" class="stage-map-card"
        data-map-choice="${id}" aria-pressed="${id === picked}">${mapSilhouette(id)}
        <span><b>${escapeHtml(STAGES[id].name)}</b><small>${escapeHtml(MAP_NOTES[id])}</small></span>
        <i aria-hidden="true">${id === picked ? '✓' : '›'}</i></button>`).join('')}</div></section>`;
    const before = Array.from(el.children, node => ({ node: node as HTMLElement, inert: (node as HTMLElement).inert }));
    for (const { node } of before) node.inert = true;
    el.appendChild(overlay);
    trigger.setAttribute('aria-expanded','true');
    const close = (restore = true) => {
      for (const { node, inert } of before) node.inert = inert;
      overlay.remove();
      trigger.setAttribute('aria-expanded','false');
      if (restore && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
    const back = overlay.querySelector<HTMLButtonElement>('[data-map-close]')!;
    const cards = Array.from(overlay.querySelectorAll<HTMLButtonElement>('[data-map-choice]'));
    back.onclick = () => close();
    overlay.onclick = event => { if (event.target === overlay) close(); };
    overlay.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); close();
      } else if (event.key === 'Tab') {
        const first = back, last = cards[cards.length - 1];
        if (document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault(); (event.shiftKey ? last : first).focus();
        }
      }
    };
    for (const choice of cards) choice.onclick = () => {
      const id = choice.dataset.mapChoice;
      if (!isStageId(id)) return;
      trigger.dataset.stageCurrent = id;
      const caption = trigger.querySelector('strong');
      if (caption) caption.textContent = STAGES[id].name;
      close();
      if (id !== picked) apply(id);
    };
    (cards.find(node => node.dataset.mapChoice === picked) ?? back).focus({ preventScroll: true });
  };
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
