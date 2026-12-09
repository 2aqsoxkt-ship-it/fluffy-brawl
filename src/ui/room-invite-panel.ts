import { canShareRoom, codeInInvite, copyRoomInvite, isWeChatBrowser, roomInviteMessage, roomShareData, shareRoom } from '../net/invite.js';

interface RoomInvitation {
  code: string;
  url: string | null;
  scope: 'public' | 'lan' | 'local';
}

export class RoomInvitePanel {
  private layer: HTMLDivElement | null = null;
  private code: string | null = null;
  private background: HTMLElement | null = null;

  constructor(private readonly host: HTMLElement) {}

  syncRoom(code: string, background: HTMLElement) {
    if (!this.layer) return;
    if (code !== this.code) { this.close(false); return; }
    this.setBackground(background);
  }

  close(restoreFocus = true) {
    if (!this.layer) return;
    this.layer.remove();
    this.layer = null;
    this.code = null;
    const background = this.background;
    this.setBackground(null);
    if (restoreFocus && background?.isConnected) {
      background.querySelector<HTMLElement>('[data-a="invite"]')?.focus({ preventScroll: true });
    }
  }

  open(invite: RoomInvitation, background: HTMLElement) {
    if (this.layer && invite.code === this.code) return;
    this.close(false);
    const { code, url, scope } = invite;
    const message = roomInviteMessage(url, code, scope);
    const weChat = isWeChatBrowser(navigator.userAgent);
    const weChatMenu = weChat && !!url && scope === 'public' && codeInInvite(new URLSearchParams(location.search)) === code;
    const nativeShare = !weChat && url && scope === 'public' ? roomShareData(url, code) : null;
    const layer = document.createElement('div');
    layer.className = 'room-invite-layer';
    layer.innerHTML = `
      <section class="room-invite-card" role="dialog" aria-modal="true" aria-labelledby="room-invite-title" aria-describedby="${weChatMenu ? 'room-invite-wechat-steps ' : ''}room-invite-description">
        <header class="ric-head">
          <div>
            <p>毛茸茸乱斗 · 好友房</p>
            <h2 id="room-invite-title">邀请好友</h2>
          </div>
          <button type="button" class="ric-close" data-invite="close" aria-label="关闭邀请">×</button>
        </header>
        <div class="ric-content">
          <div class="ric-main">
            <div class="ric-code"><span>房号</span><strong></strong></div>
            ${weChatMenu ? '<div class="ric-wechat" id="room-invite-wechat-steps"><span>微信转发</span><p>点微信右上角「…」→「转发给朋友」，再选好友或群。</p></div>' : ''}
            <p id="room-invite-description" class="ric-description"></p>
            <label class="ric-label">邀请预览<textarea rows="3" readonly spellcheck="false"></textarea></label>
            <p class="ric-status" role="status" aria-live="polite"></p>
          </div>
          <figure class="ric-scan" hidden>
            <canvas role="img" aria-label="此房间的邀请二维码"></canvas>
            <figcaption>好友扫码，选角色进房</figcaption>
          </figure>
        </div>
        <footer class="ric-actions">
          <button type="button" class="ric-primary" data-invite="message">复制整条邀请</button>
          ${nativeShare && canShareRoom(nativeShare, navigator) ? '<button type="button" data-invite="share">系统分享</button>' : ''}
          ${url ? '<button type="button" data-invite="link">仅复制链接</button>' : ''}
          <button type="button" data-invite="code">仅复制房号</button>
        </footer>
      </section>
    `;
    const button = (name: string) => layer.querySelector<HTMLButtonElement>(`[data-invite="${name}"]`);
    const field = layer.querySelector('textarea')!;
    const status = layer.querySelector<HTMLElement>('.ric-status')!;
    const prompt = layer.querySelector('#room-invite-description')!;
    layer.querySelector('.ric-code strong')!.textContent = code;
    prompt.textContent = scope === 'local'
      ? '这是本机地址，其他设备打不开。两人先打开同一个可访问的游戏地址，再输入房号。'
      : scope === 'lan'
        ? '同一 Wi-Fi 下可以发链接或当面扫码。不同网络要用双方都能访问的游戏地址。'
        : weChatMenu
          ? '也可以复制邀请，粘贴到微信聊天；当面可以扫码。'
          : '复制邀请后粘贴到聊天；当面可以扫码。';
    field.value = message;
    const resetField = () => {
      field.value = message;
    };
    const showManual = (value: string) => {
      field.value = value;
      status.textContent = '无法自动复制，可长按上方文字手动复制。';
      field.focus({ preventScroll: true });
      field.select();
    };
    const copy = async (type: 'message' | 'link' | 'code') => {
      const value = type === 'message' ? message : type === 'link' ? url : code;
      if (!value) return;
      let clipboard: Clipboard | undefined;
      try { clipboard = navigator.clipboard; } catch { /* 页面未获剪贴板访问 */ }
      const result = await copyRoomInvite(value, clipboard);
      if (this.layer !== layer) return;
      if (result === 'copied') {
        resetField();
        status.textContent = type === 'message' ? '整条邀请已复制，可以粘贴给好友。'
          : type === 'link' ? '邀请链接已复制。' : '房号已复制。';
      } else showManual(value);
    };
    button('message')!.onclick = () => { void copy('message'); };
    if (url) button('link')!.onclick = () => { void copy('link'); };
    button('code')!.onclick = () => { void copy('code'); };
    const native = button('share');
    if (native && nativeShare) native.onclick = async () => {
      if (native.disabled) return;
      native.disabled = true;
      try {
        const outcome = await shareRoom(nativeShare, navigator);
        if (this.layer !== layer) return;
        if (outcome === 'unavailable') {
          resetField();
          status.textContent = '系统分享不可用，可以复制整条邀请。';
        }
      } finally {
        if (this.layer === layer) native.disabled = false;
      }
    };
    const close = () => this.close();
    button('close')!.onclick = close;
    layer.addEventListener('click', e => { if (e.target === layer) close(); });
    layer.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      const focusable = [...layer.querySelectorAll<HTMLElement>('button:not(:disabled), textarea')];
      const first = focusable[0], last = focusable.at(-1);
      if (document.activeElement !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      (e.shiftKey ? last : first)?.focus();
    });
    this.host.append(layer);
    this.layer = layer;
    this.code = code;
    this.setBackground(background);
    button('close')!.focus({ preventScroll: true });
    if (url) void this.drawCode(layer, url);
  }

  private setBackground(next: HTMLElement | null) {
    if (this.background) this.background.inert = false;
    this.background = next;
    if (next) next.inert = true;
  }

  private async drawCode(layer: HTMLDivElement, url: string) {
    try {
      const { default: qrcode } = await import('qrcode-generator');
      if (this.layer !== layer) return;
      const qr = qrcode(0, 'M');
      qr.addData(url, 'Byte');
      qr.make();
      const canvas = layer.querySelector('canvas')!;
      const count = qr.getModuleCount();
      const quiet = 4, cell = 6;
      canvas.width = canvas.height = (count + quiet * 2) * cell;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#101622';
      for (let row = 0; row < count; row++) {
        for (let col = 0; col < count; col++) {
          if (qr.isDark(row, col)) ctx.fillRect((quiet + col) * cell, (quiet + row) * cell, cell, cell);
        }
      }
      layer.querySelector('figure')!.hidden = false;
    } catch {
      if (this.layer !== layer) return;
      const status = layer.querySelector<HTMLElement>('.ric-status')!;
      if (!status.textContent) status.textContent = '二维码未生成，仍可复制邀请。';
    }
  }
}
