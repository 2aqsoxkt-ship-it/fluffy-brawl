import * as THREE from 'three';
import './style/base.css';
import './style/screens.css';
import './style/hud.css';
import './style/controls.css';

import { assets } from './game/assets.js';
import { Showcase } from './game/showcase.js';
import { Battle } from './game/battle.js';
import { Sfx } from './game/sfx.js';
import { TouchInput } from './game/input.js';
import { Screens } from './ui/screens.js';
import { LocalSession, NetSession } from './net/session.js';
import type { SessionLike } from './shared/protocol.js';
import type { CharId, MatchStartMsg, PlayerBrief, RoomStateMsg, Snapshot } from './shared/types.js';
import { getChar } from './shared/characters.js';

type Mode = 'quick' | 'brawl' | 'friend' | 'solo' | 'join';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

class App {
  private renderer: THREE.WebGLRenderer;
  private showcase = new Showcase();
  private screens: Screens;
  private sfx = new Sfx();
  private net: NetSession;
  private local: LocalSession | null = null;
  private battle: Battle | null = null;
  private input: TouchInput | null = null;
  private session: SessionLike | null = null;
  private mode: Mode = 'quick';
  private maxPlayers: 2 | 3 = 2;
  private charId: CharId = 'duo';
  private joinCode = '';
  private room: RoomStateMsg | null = null;
  private sound = localStorage.getItem('fb_sound') !== '0';
  private haptics = localStorage.getItem('fb_haptics') !== '0';
  private last = performance.now();
  private booted = false;
  private netId: string | null = null;
  private resultShown = false;

  constructor() {
    const canvas = $('#gl') as unknown as HTMLCanvasElement;
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isMobile && window.devicePixelRatio < 2,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.25 : 1.75));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    // 移动端关闭实时阴影贴图（角色脚下已有接触阴影 blob），省去每帧双倍骨骼渲染开销，帧率大幅提升
    this.renderer.shadowMap.enabled = !isMobile;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.screens = new Screens($('#screens'), $('#toast'));
    this.sfx.enabled = this.sound;

    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = (import.meta.env.VITE_WS_URL as string | undefined) || `${wsProto}//${location.host}/ws`;
    this.net = new NetSession(wsUrl);
    this.bindNet();

    const q = new URLSearchParams(location.search);
    const roomParam = q.get('room');
    if (roomParam) this.joinCode = roomParam.replace(/\D/g, '').slice(0, 4);
    const auto = q.get('auto');
    const charParam = q.get('char') as CharId | null;
    if (charParam && ['duo', 'office', 'girl'].includes(charParam)) this.charId = charParam;
    this.showcase.setChar(this.charId);

    window.addEventListener('resize', () => this.onResize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.onResize(), 250));
    document.addEventListener('visibilitychange', () => {
      this.last = performance.now();
    });
    window.addEventListener('pointerdown', () => this.sfx.unlock(), { once: true });
    window.addEventListener('keydown', () => this.sfx.unlock(), { once: true });

    // 调试挂载只在 dev 或带 ?debug 时暴露，正式访问不污染 window
    if (import.meta.env.DEV || location.search.includes('debug')) {
      (window as unknown as { __fb?: unknown }).__fb = { assets, app: this, THREE };
    }
    this.onResize();
    requestAnimationFrame((t) => this.frame(t));
    this.boot().then(() => {
      if (auto === 'battle') {
        this.mode = 'solo';
        this.playLocal();
      } else if (auto === 'select') {
        this.openSelect('quick');
      } else if (auto === 'demo') {
        this.openSelect('quick');
      }
    });
  }

  private async boot() {
    const bar = document.querySelector('.boot-bar i') as HTMLElement;
    const tip = $('#boot-tip');
    try {
      await assets.loadAll((p) => {
        bar.style.width = `${Math.max(6, Math.round(p * 100))}%`;
        if (p > 0.35 && p < 0.85) tip.textContent = '给毛球们擦亮霓虹灯牌…';
        if (p >= 0.85) tip.textContent = '布置天台擂台…';
      });
      bar.style.width = '100%';
      this.showcase.rebuild();
      await new Promise((r) => setTimeout(r, 180));
    } catch (err) {
      console.error('[boot] error:', err);
      this.screens.toast('部分资源加载异常，已进入大厅');
    } finally {
      $('#boot').classList.add('done');
      this.booted = true;
      setTimeout(() => ($('#boot') as HTMLElement).style.display = 'none', 500);
      this.showLobby();
      if (this.joinCode) {
        this.screens.toast(`房间 ${this.joinCode} · 选个角色加入`);
        this.openSelect('join');
      }
    }
  }

  private bindNet() {
    const s = this.net;
    s.on('welcome', (w) => {
      this.netId = w.id;
      this.screens.setStatus('online');
    });
    s.on('status', (st) => {
      this.screens.setStatus(st, this.net.latency);
      if (st === 'offline' && this.battle) this.screens.toast('连接中断，正在自动重连…');
    });
    s.on('room', (room) => this.handleRoom(room));
    s.on('matchStart', (start) => this.startBattle(start, s));
    s.on('snap', ({ snap }) => this.battle?.onSnapshot(snap));
    s.on('matchEnd', ({ winner, players }) => {
      if (!this.battle || this.resultShown) return;
      // 兜底：若终局 snap 延迟或丢失，1.5s 后仍未弹出结算页则直接由 matchEnd 弹出
      window.setTimeout(() => {
        if (!this.battle || this.resultShown) return;
        this.resultShown = true;
        const selfId = this.session?.id ?? this.netId ?? 'local';
        this.input?.setEnabled(false);
        $('#hud-root').style.display = 'none';
        $('#controls-root').style.display = 'none';
        this.screens.showResult(
          { winner, players, selfId },
          {
            onRematch: () => this.rematch(),
            onLobby: () => this.backToLobby(),
          },
        );
      }, 1600);
    });
    s.on('error', (e) => this.screens.toast(e.msg));
    s.on('toast', (msg) => this.screens.toast(msg));
    s.on('pong', () => {
      if (this.battle) this.battle.hud.ping(this.net.latency);
    });
    s.on('left', () => {
      this.room = null;
      this.screens.hideRoom();
    });
  }

  private bindLocal(s: LocalSession) {
    s.on('matchStart', (start) => this.startBattle(start, s));
    s.on('snap', ({ snap }) => this.battle?.onSnapshot(snap));
    s.on('room', () => {});
    s.on('left', () => {});
  }

  private showLobby() {
    this.disposeBattle();
    this.showcase.setMode('lobby');
    this.showcase.setChar(this.charId);
    $('#scrim')?.classList.remove('battle');
    this.screens.showLobby({
      name: this.net.name,
      sound: this.sound,
      haptics: this.haptics,
      status: this.net.status,
      onQuick: () => this.openSelect('quick'),
      onBrawl: () => this.openSelect('brawl'),
      onFriend: () => this.openSelect('friend'),
      onSolo: () => this.openSelect('solo'),
      onJoin: (code) => {
        this.joinCode = code;
        this.openSelect('join');
      },
      onToggleSound: () => {
        this.sound = !this.sound;
        localStorage.setItem('fb_sound', this.sound ? '1' : '0');
        this.sfx.enabled = this.sound;
        this.screens.updateLobbyToggles(this.sound, this.haptics);
      },
      onToggleHaptics: () => {
        this.haptics = !this.haptics;
        localStorage.setItem('fb_haptics', this.haptics ? '1' : '0');
        this.screens.updateLobbyToggles(this.sound, this.haptics);
      },
    });
  }

  private openSelect(mode: Mode) {
    this.mode = mode;
    this.room = null;
    this.screens.hideRoom();
    this.showcase.setMode('select');
    this.showcase.setChar(this.charId);
    $('#scrim')?.classList.remove('battle');
    const labels: Record<Mode, [string, string]> = {
      quick: ['快速对战', '1v1'],
      brawl: ['三人乱斗', '3P'],
      friend: ['好友开房', '邀请'],
      solo: ['单机练习', 'AI'],
      join: ['好友房', this.joinCode ? `房号 ${this.joinCode}` : '加入'],
    };
    const [m, sub] = labels[mode];
    const confirmLabel = mode === 'friend' ? '创建房间' : mode === 'join' ? '加入房间' : mode === 'solo' ? '开始练习' : '开始战斗';
    this.screens.showSelect({
      mode: m,
      sub,
      charId: this.charId,
      joinCode: mode === 'join' ? this.joinCode : undefined,
      confirmLabel,
      onPick: (id) => {
        this.charId = id;
        this.showcase.setChar(id);
        this.screens.selectChar(id);
        if (this.room) this.net.pickChar(id);
        this.sfx.ui();
      },
      onConfirm: () => this.confirmSelect(),
      onBack: () => this.showLobby(),
      onRotate: (dx) => this.showcase.rotate(dx),
    });
  }

  private confirmSelect() {
    this.sfx.unlock();
    if (this.mode === 'solo') {
      this.playLocal();
      return;
    }
    if (this.mode === 'join') {
      if (this.net.status !== 'online') {
        this.screens.toast('还没连上房间服，试试单机练习');
        return;
      }
      this.net.joinRoom(this.joinCode, this.charId);
      this.screens.toast(`正在加入 ${this.joinCode}…`);
      return;
    }
    if (this.net.status !== 'online') {
      if (this.mode === 'friend') {
        this.screens.toast('正在连接房间服，请稍等 2 秒再点创建房间');
        return;
      }
      this.screens.toast('联机服未连接，已切换单机对战');
      this.playLocal();
      return;
    }
    if (this.mode === 'friend') {
      this.net.createRoom(2, this.charId);
      this.screens.toast('正在创建房间…');
    } else if (this.mode === 'brawl') {
      this.maxPlayers = 3;
      this.net.quickMatch(3, this.charId);
      this.screens.toast('正在匹配三人乱斗…');
    } else {
      this.maxPlayers = 2;
      this.net.quickMatch(2, this.charId);
      this.screens.toast('正在匹配对手…');
    }
  }

  private playLocal() {
    this.local?.dispose();
    this.local = new LocalSession();
    this.local.name = this.net.name;
    this.bindLocal(this.local);
    this.session = this.local;
    this.maxPlayers = this.mode === 'brawl' ? 3 : 2;
    this.local.quickMatch(this.maxPlayers, this.charId);
  }

  private handleRoom(room: RoomStateMsg) {
    this.room = room;
    if (room.phase === 'select') {
      if (!document.querySelector('.screen.select')) this.openSelect('friend');
      this.screens.showRoom(room, {
        onCopy: () => {
          const url = this.inviteUrl(room.code);
          navigator.clipboard?.writeText(url).then(
            () => this.screens.toast('邀请链接已复制，发给好友就能开打'),
            () => this.screens.toast(url),
          );
        },
        onReady: () => {
          const me = room.players.find((p) => p.id === room.selfId);
          this.net.ready(!me?.ready);
          this.sfx.ui();
        },
        onStart: () => {
          this.net.startMatch();
          this.sfx.ready();
        },
        onAddBot: () => this.net.addBot(),
        onSize: (n) => {
          this.net.setSize(n);
          this.sfx.ui();
        },
        onPick: (c) => {
          this.net.pickChar(c);
          this.sfx.ui();
        },
        onLeave: () => {
          this.net.leave();
          this.room = null;
          this.screens.hideRoom();
          this.showLobby();
        },
      });
    } else if (room.phase === 'playing' || room.phase === 'countdown') {
      this.screens.hideRoom();
    }
  }

  private inviteUrl(code: string) {
    const base = `${location.origin}${location.pathname}`.replace(/index\.html$/, '');
    return `${base}?room=${code}`;
  }

  private startBattle(start: MatchStartMsg, session: SessionLike) {
    this.session = session;
    this.resultShown = false;
    $('#hud-root').style.display = '';
    $('#controls-root').style.display = '';
    if (this.battle) {
      this.battle.onMatchStart(start);
      return;
    }
    this.screens.hideAll();
    this.screens.hideRoom();
    this.screens.hideResult();
    const localId = session.id ?? start.players.find((p) => !p.bot)?.id ?? 'local';
    this.input = new TouchInput($('#controls-root'), () => this.sfx.unlock());
    this.input.setChar(this.charId);
    $('#scrim')?.classList.add('battle');
    this.battle = new Battle(
      $('#hud-root'),
      $('#fx-layer'),
      localId,
      start.players,
      session,
      this.sfx,
      {
        onEnd: (winner, snap) => this.finishMatch(winner, snap),
        onToast: (msg) => this.screens.toast(msg),
        onExit: () => this.backToLobby(),
        getSound: () => this.sound,
        getHaptics: () => this.haptics,
        onToggleSound: () => {
          this.sound = !this.sound;
          localStorage.setItem('fb_sound', this.sound ? '1' : '0');
          this.sfx.enabled = this.sound;
        },
        onToggleHaptics: () => {
          this.haptics = !this.haptics;
          localStorage.setItem('fb_haptics', this.haptics ? '1' : '0');
        },
        haptics: this.haptics,
      },
      this.input,
    );
    const { w, h } = this.logicalSize();
    this.battle.resize(w, h);
    this.onResize();
  }

  private finishMatch(winner: string | null, snap: Snapshot) {
    if (this.resultShown) return;
    this.resultShown = true;
    const selfId = this.session?.id ?? 'local';
    this.input?.setEnabled(false);
    // 结算时让画面干净：隐藏战斗 HUD 与触控按钮，只留 3D 场景做背景
    $('#hud-root').style.display = 'none';
    $('#controls-root').style.display = 'none';
    const players = snap.players.map((p) => ({
      id: p.id,
      name: p.name,
      charId: p.charId,
      dmgDealt: Math.round(p.dmgDealt),
      comboMax: p.comboMax,
      lives: p.lives,
      bot: p.bot,
    }));
    this.sfx.enabled = this.sound;
    this.screens.showResult(
      { winner, players, selfId },
      {
        onRematch: () => this.rematch(),
        onLobby: () => this.backToLobby(),
      },
    );
  }

  private rematch() {
    const mode = this.mode;
    this.screens.hideResult();
    this.disposeBattle();
    if (mode === 'solo') {
      this.local?.rematch();
      return;
    }
    if (mode === 'friend' || mode === 'join') {
      this.net.rematch();
      this.openSelect(mode);
      return;
    }
    this.net.quickMatch(this.maxPlayers, this.charId);
    this.screens.toast('再来一局，正在匹配…');
  }

  private backToLobby() {
    this.screens.hideResult();
    if (this.session instanceof NetSession) this.session.leave();
    if (this.local) {
      this.local.dispose();
      this.local = null;
    }
    this.showLobby();
  }

  private disposeBattle() {
    this.battle?.dispose();
    this.battle = null;
    this.input?.destroy();
    this.input = null;
    this.screens.hideRoom();
    $('#hud-root').innerHTML = '';
    $('#fx-layer').innerHTML = '';
    $('#hud-root').style.display = '';
    $('#controls-root').style.display = '';
  }

  private logicalSize() {
    const portrait = window.innerHeight > window.innerWidth;
    document.body.classList.toggle('force-landscape', portrait);
    return portrait
      ? { w: window.innerHeight, h: window.innerWidth }
      : { w: window.innerWidth, h: window.innerHeight };
  }

  private onResize() {
    const { w, h } = this.logicalSize();
    // 逻辑视口单位：竖屏强制旋转时，CSS 的 vw/vh 仍按物理竖屏求值，
    // 因此把逻辑横屏尺寸写进变量，全站尺寸统一用 calc(N * var(--vw))。
    const root = document.documentElement.style;
    root.setProperty('--vw', `${w / 100}px`);
    root.setProperty('--vh', `${h / 100}px`);
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent) || window.matchMedia('(pointer: coarse)').matches;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobile ? 1.25 : 1.75));
    this.renderer.setSize(w, h, false);
    this.showcase.resize(w, h);
    this.battle?.resize(w, h);
  }

  private frame(now: number) {
    requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    if (document.hidden || !this.booted) {
      this.renderer.render(this.showcase.scene, this.showcase.camera);
      return;
    }
    if (this.battle) {
      this.battle.update(dt, now / 1000);
      this.renderer.render(this.battle.scene, this.battle.camera);
    } else {
      this.showcase.update(dt, now / 1000);
      this.renderer.render(this.showcase.scene, this.showcase.camera);
    }
  }
}

function fail(msg: string) {
  const el = document.getElementById('unsupported');
  if (!el) return;
  el.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;color:#cfe2ff;font-size:14px;z-index:99;background:#070b18';
  el.textContent = msg;
}

try {
  new App();
  window.addEventListener('error', (e) => {
    console.error(e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
  });
  if (document.querySelector('canvas')) {
    const test = document.createElement('canvas').getContext('webgl2');
    if (!test) fail('这台设备暂不支持 WebGL2，换用较新的手机浏览器试试～');
  }
  void getChar;
} catch (e) {
  console.error(e);
  fail('启动失败：' + (e instanceof Error ? e.message : String(e)));
}
