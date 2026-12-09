export function normalizeRoomCode(value: string) {
  const code = value.trim().normalize('NFKC');
  return /^\d{4}$/.test(code) ? code : null;
}

export function codeInInvite(params: URLSearchParams) {
  const codes = params.getAll('room');
  return codes.length === 1 ? normalizeRoomCode(codes[0]) : null;
}

/** Carry the current room in the page URL for WebViews that share the current page. */
export function roomPageUrl(page: string, code: string | null): string | null {
  if (code !== null && !/^\d{4}$/.test(code)) return null;
  let url: URL;
  try { url = new URL(page); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  const codes = url.searchParams.getAll('room');
  if ((code === null && codes.length === 0) || (codes.length === 1 && codes[0] === code)) return page;
  // Re-encoding all searchParams would also change unrelated query values and spacing.
  const keep = url.search.slice(1).split('&').filter(pair => {
    if (!pair) return false;
    try { return decodeURIComponent(pair.split('=', 1)[0]) !== 'room'; } catch { return true; }
  });
  if (code !== null) keep.push(`room=${code}`);
  url.search = keep.join('&');
  return url.href;
}

interface RoomPage {
  location: Pick<Location, 'href'>;
  history: Pick<History, 'state' | 'replaceState'>;
}

/** Only call with an authoritative current room, or null when leaving it. */
export function syncRoomShareUrl(
  code: string | null,
  page: RoomPage | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  if (!page) return false;
  try {
    const current = page.location.href;
    const next = roomPageUrl(current, code);
    if (!next) return false;
    if (next !== current) page.history.replaceState(page.history.state, '', next);
    return true;
  } catch {
    return false;
  }
}

export function isWeChatBrowser(userAgent: string) {
  return /\bMicroMessenger(?:\/|\s|$)/i.test(userAgent);
}

export type JoinEntry = { code: string } | { error: 'invalid' | 'other-server' };
const inviteGreeting = '来《毛茸茸乱斗》打一局！';
const directRoomCard = /^来《毛茸茸乱斗》打一局！\s*房号[:：]\s*([0-9０-９]{4})[。\s]*请先打开同一个游戏地址。?$/;
const gamePath = (url: URL) => url.pathname.replace(/\/index\.html$/, '/').replace(/\/$/, '');

export function parseJoinEntry(value: string, currentPage: string): JoinEntry {
  const text = value.trim();
  const direct = normalizeRoomCode(text.replace(/^房[间間]?号\s*[:：]\s*/, ''));
  if (direct) return { code: direct };
  const links = text.match(/https?:\/\/[^\s<>]+/gi) ?? [];
  if (!links.length) {
    const card = text.match(directRoomCard);
    const code = card && normalizeRoomCode(card[1]);
    return code ? { code } : { error: 'invalid' };
  }
  if (links.length !== 1) return { error: 'invalid' };
  try {
    const url = new URL(links[0].replace(/[。！，、；)）]+$/, ''));
    const code = codeInInvite(url.searchParams);
    if (!code || url.username || url.password) return { error: 'invalid' };
    const page = new URL(currentPage);
    return url.origin === page.origin && gamePath(url) === gamePath(page) ? { code } : { error: 'other-server' };
  } catch {
    return { error: 'invalid' };
  }
}

export function inviteScope(page: string): 'public' | 'lan' | 'local' {
  let url: URL;
  try { url = new URL(page); } catch { return 'local'; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return 'local';

  // 这些地址只能在开房的设备上打开，不应该显示“已复制邀请”。
  const host = url.hostname.replace(/\.$/, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '[::]') return 'local';
  const mapped = host.match(/^\[::ffff:([\da-f]{1,4}):([\da-f]{1,4})\]$/i);
  const prefix = mapped ? Number.parseInt(mapped[1], 16) : 0;
  const ip = mapped ? [prefix >> 8, prefix & 255] : (/^\d+\.\d+\.\d+\.\d+$/.test(host) ? host.split('.').map(Number) : []);
  if (ip[0] === 127 || ip[0] === 0) return 'local';
  if (ip.length && (ip[0] === 10 || (ip[0] === 172 && ip[1] >= 16 && ip[1] <= 31)
    || (ip[0] === 192 && ip[1] === 168) || (ip[0] === 169 && ip[1] === 254)
    || (ip[0] === 100 && ip[1] >= 64 && ip[1] <= 127))) return 'lan';
  if (/^\[(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/i.test(host)
    || host.endsWith('.local') || (!host.includes('.') && !host.includes(':'))) return 'lan';
  return 'public';
}

export function roomInviteUrl(page: string, code: string): string | null {
  if (!/^\d{4}$/.test(code) || inviteScope(page) === 'local') return null;
  const url = new URL(page);
  url.pathname = url.pathname.replace(/\/index\.html$/, '/');
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', code);
  return url.href;
}

type ShareApi = Partial<Pick<Navigator, 'share' | 'canShare'>>;

export function roomInviteMessage(url: string | null, code: string, scope: 'public' | 'lan' | 'local') {
  const title = `${inviteGreeting}\n房号：${code}`;
  if (!url || scope === 'local') return `${title}。请先打开同一个游戏地址。`;
  const hint = scope === 'lan' ? '连同一 Wi-Fi 后打开链接，选角色加入：' : '打开链接，选角色加入：';
  return `${title}\n${hint}\n${url}`;
}

export function roomShareData(url: string, code: string): ShareData {
  return { title: '毛茸茸乱斗', text: `${inviteGreeting}房号：${code}`, url };
}

export function canShareRoom(data: ShareData, shareApi?: ShareApi) {
  if (!shareApi?.share) return false;
  try { return shareApi.canShare ? shareApi.canShare(data) : true; }
  catch { return false; }
}

export async function shareRoom(data: ShareData, shareApi?: ShareApi): Promise<'handed-off' | 'cancelled' | 'unavailable'> {
  if (!shareApi?.share || !canShareRoom(data, shareApi)) return 'unavailable';
  try {
    await shareApi.share(data);
    return 'handed-off';
  } catch (err) {
    return (err as Error | null)?.name === 'AbortError' ? 'cancelled' : 'unavailable';
  }
}

export async function copyRoomInvite(
  url: string | null,
  clipboard?: Pick<Clipboard, 'writeText'>,
): Promise<'copied' | 'manual' | 'local-only'> {
  if (!url) return 'local-only';
  if (!clipboard) return 'manual';
  try {
    await clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'manual';
  }
}
