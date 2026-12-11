import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { Room, manager, send } from './rooms.js';
import { selectSnapshotCodec } from './snapshot-codec.js';
import type { Member } from './rooms.js';
import type { ClientMsg } from '../src/shared/protocol.js';
import type { CharId } from '../src/shared/types.js';
import { getStage, isStageId } from '../src/shared/stages.js';
import { parseMatchRules } from '../src/shared/rules.js';
import { normalizeSkillLoadout } from '../src/shared/loadouts.js';
import { isSkillUpgradeSlot } from '../src/shared/upgrades.js';
import { isUtilityId, normalizeUtilityId } from '../src/shared/utility.js';

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const isBot = (m: Member) => m.bot;

const here = fileURLToPath(import.meta.url);
const ROOT = resolve(here, '../../..');
const DIST = join(ROOT, 'dist');
const { version } = createRequire(import.meta.url)(join(ROOT, 'package.json')) as { version: string };
const sha = process.env.RENDER_GIT_COMMIT ?? '';
const releaseCommit = /^[a-f0-9]{40}$/i.test(sha) ? sha : null;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

const encodeGzip = promisify(gzip);
const gzipCache = new Map<string, Promise<Buffer>>();
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.glb']);

function encodingQuality(value: string, encoding: string): number {
  let wildcard = 0;
  for (const part of value.toLowerCase().split(',')) {
    const [token, ...params] = part.trim().split(';');
    const quality = params.find(p => p.trim().startsWith('q='))?.trim().slice(2);
    const q = quality === undefined ? 1 : Number(quality);
    const supported = q > 0 && q <= 1 ? q : 0;
    if (token.trim() === encoding) return supported;
    if (token.trim() === '*') wildcard = supported;
  }
  return wildcard;
}

function gzipped(file: string, cacheable: boolean): Promise<Buffer> {
  const cached = gzipCache.get(file);
  if (cached) return cached;
  const pending = readFile(file).then(bytes => encodeGzip(bytes, { level: 5 }));
  if (cacheable) {
    gzipCache.set(file, pending);
    void pending.catch(() => gzipCache.delete(file));
  }
  return pending;
}

function clipByteRange(value: string, bytes: number): { start: number; end: number } | null {
  const spec = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!spec || (!spec[1] && !spec[2]) || bytes <= 0) return null;
  const first = spec[1] ? Number(spec[1]) : null;
  const last = spec[2] ? Number(spec[2]) : null;
  if ((first !== null && !Number.isSafeInteger(first)) || (last !== null && !Number.isSafeInteger(last))) return null;
  if (first === null) return last ? { start: Math.max(0, bytes - last), end: bytes - 1 } : null;
  const end = Math.min(last ?? bytes - 1, bytes - 1);
  return first <= end ? { start: first, end } : null;
}

const http = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: manager.rooms.size, uptime: process.uptime() }));
    return;
  }
  if (url.pathname === '/version') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ name: 'fluffy-brawl', version, commit: releaseCommit }));
    return;
  }
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  p = normalize(p).replace(/^(\.\.[/\\])+/, '');
  let file = join(DIST, p);
  try {
    const s = await stat(file);
    if (s.isDirectory()) file = join(file, 'index.html');
  } catch {
    // Continue to serve the SPA for navigation, never return HTML as a missing model or bundle.
    if (extname(p) || url.pathname.startsWith('/assets/')) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end('Not found');
      return;
    }
    file = join(DIST, 'index.html');
  }
  try {
    const ext = extname(file);
    if (ext === '.mp4') {
      const base = {
        'content-type': MIME[ext],
        'cache-control': 'public, max-age=86400',
        'accept-ranges': 'bytes',
      };
      if (req.method === 'HEAD') {
        res.writeHead(200, { ...base, 'content-length': (await stat(file)).size });
        res.end();
        return;
      }
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET, HEAD' });
        res.end();
        return;
      }
      // Safari and some WeChat webviews probe bytes 0-1 before assigning the
      // native inline player. MP4 data is never gzipped or routed to the SPA.
      const { size } = await stat(file);
      if (req.headers.range !== undefined && /^bytes=/i.test(req.headers.range.trim())) {
        const range = clipByteRange(req.headers.range, size);
        if (!range) {
          res.writeHead(416, { ...base, 'content-range': `bytes */${size}`, 'content-length': 0 });
          res.end();
          return;
        }
        const { start, end } = range;
        res.writeHead(206, { ...base, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
        await pipeline(createReadStream(file, { start, end }), res);
        return;
      }
      res.writeHead(200, { ...base, 'content-length': size });
      await pipeline(createReadStream(file), res);
      return;
    }
    const accept = String(req.headers['accept-encoding'] ?? '');
    const gzipQ = COMPRESSIBLE.has(ext) ? encodingQuality(accept, 'gzip') : 0;
    const brotliQ = ext === '.glb' ? encodingQuality(accept, 'br') : 0;
    // Built files are lossless transport copies of the original rigged GLBs.
    // Old clients and local builds without precompression keep their normal fallback.
    const brotli = brotliQ > 0 && brotliQ >= gzipQ ? await readFile(file + '.br').catch(() => null) : null;
    const cacheable = !file.endsWith('index.html');
    const body = brotli ?? (gzipQ > 0 ? await gzipped(file, cacheable) : await readFile(file));
    const headers: Record<string, string | number> = {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=86400',
    };
    if (COMPRESSIBLE.has(ext)) headers['vary'] = 'Accept-Encoding';
    if (brotli) headers['content-encoding'] = 'br';
    else if (gzipQ > 0) headers['content-encoding'] = 'gzip';
    res.writeHead(200, headers);
    res.end(body);
  } catch {
    if (res.destroyed || res.headersSent) {
      res.destroy();
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Fluffy Brawl server: 前端尚未构建（npm run build）');
  }
});

const wss = new WebSocketServer({
  server: http, path: '/ws', maxPayload: 16 * 1024,
  // Compress complete snapshots only when the client offered the extension.
  // Turning this off preserves a usable plain-WebSocket fallback.
  perMessageDeflate: process.env.FB_WS_COMPRESSION === 'off' ? false : {
    threshold: 768,
    serverNoContextTakeover: true,
    clientNoContextTakeover: true,
    concurrencyLimit: 5,
    zlibDeflateOptions: { level: 3, memLevel: 7 },
  },
});

interface SocketCtx {
  member: Member | null;
  token: string | null;
  name: string;
  charId: CharId;
}

const ctxOf = new WeakMap<WebSocket, SocketCtx>();

function bind(m: Member, ws: WebSocket) {
  m.ws = ws;
  m.connected = true;
  m.lastSeen = Date.now();
  if (m.botTemp) {
    m.botTemp = null;
  }
}

function selectLoadout(member: Member, charId: unknown, loadout: unknown, retainCurrent = false) {
  const nextChar = charId === 'duo' || charId === 'office' || charId === 'girl' ? charId : member.charId;
  member.loadout = normalizeSkillLoadout(
    retainCurrent && nextChar === member.charId && loadout === undefined ? member.loadout : loadout,
    nextChar,
  );
  member.charId = nextChar;
}

function promptRoomRefresh(room: Room, member: Member) {
  if (member.modelPreparation === 'refresh' && member.ws && room.modelPreparation()) {
    send(member.ws, { t: 'toast', msg: '此房间已启用原版角色准备，请刷新页面到最新版再开局。' });
  }
}

function leaveRoom(ctx: SocketCtx) {
  if (!ctx.member) return;
  const room = manager.roomOf(ctx.member);
  if (!room) return;
  if (ctx.member.bot) return;
  room.members = room.members.filter((m) => m !== ctx.member);
  // 离开房间不等于断开 WebSocket：保留 ws 与 connected，避免后续创建/加入新房间时 sendState 发不出去
  manager.tokens.set(ctx.member.token, { id: ctx.member.id, name: ctx.member.name, room: null });
  room.ensureHost();
  if (room.isEmpty()) manager.remove(room);
  else room.sendState();
}

wss.on('connection', (ws: WebSocket, req) => {
  const browserSocket = typeof req.headers.origin === 'string';
  const ctx: SocketCtx = { member: null, token: null, name: '玩家', charId: 'girl' };
  ctxOf.set(ws, ctx);

  ws.on('error', () => { /* 连接错误交给 close 分支回收。 */ });
  ws.on('message', (raw, isBinary) => {
    if (isBinary) return;
    let incoming: unknown;
    try {
      incoming = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (!incoming || typeof incoming !== 'object' || !('t' in incoming) || typeof incoming.t !== 'string') return;
    const msg = incoming as ClientMsg;
    const member = ctx.member;
    if (member && member.ws !== ws) return;
    const room = member ? manager.roomOf(member) : null;
    if (member) member.lastSeen = Date.now();

    switch (msg.t) {
      case 'hello': {
        if (member) return;
        const snapshotCodec = selectSnapshotCodec(ws, msg.snapshotCodec);
        ctx.name = typeof msg.name === 'string' ? msg.name.trim().slice(0, 12) || '玩家' : '玩家';
        let token = typeof msg.token === 'string' && manager.tokens.has(msg.token) ? msg.token : null;
        let restored: Member | null = null;
        let restoredRoom: Room | null = null;
        if (token) {
          const rec = manager.tokens.get(token);
          if (rec) {
            for (const r of manager.rooms.values()) {
              const m = r.members.find((x) => !x.bot && x.token === token);
              if (m) {
                restored = m;
                restoredRoom = r;
                break;
              }
            }
          }
        }
        if (!token) {
          token = randomUUID();
        }
        if (!restored) {
          restored = {
            id: `p${Math.random().toString(36).slice(2, 9)}`,
            token,
            name: ctx.name,
            charId: ctx.charId,
            ready: false,
            bot: false,
            ws,
            connected: true,
            botTemp: null,
            lastSeen: Date.now(),
          };
        }
        restored.modelPreparation = msg.prepareOriginalModels === true ? 'report' : browserSocket ? 'refresh' : undefined;
        ctx.member = restored;
        ctx.token = token;
        manager.tokens.set(token, { id: restored.id, name: restored.name, room: restoredRoom?.code ?? null });
        if (restoredRoom) {
          restoredRoom.resetMemberInput(restored.id);
          restored.ws = ws;
          restored.connected = true;
          bind(restored, ws);
          manager.sockets.set(ws, restored);
          send(ws, { t: 'welcome', id: restored.id, token, name: restored.name, snapshotCodec });
          restoredRoom.invalidateModelPreparation();
          restoredRoom.sendState();
          promptRoomRefresh(restoredRoom, restored);
          const start = restoredRoom.matchStart();
          if (start) {
            send(ws, { t: 'matchStart', start });
            const snap=restoredRoom.snapshotFor(restored.id);
            if (snap) send(ws, { t:'snap',snap,serverTime:Date.now() });
          }
        } else {
          send(ws, { t: 'welcome', id: restored.id, token, name: restored.name, snapshotCodec });
        }
        break;
      }

      case 'quick': {
        if (!member) return;
        const max = msg.maxPlayers === 3 ? 3 : 2;
        if (msg.stageId !== undefined && !isStageId(msg.stageId)) {
          send(ws, { t: 'error', code: 'INVALID_STAGE', msg: '这张地图不存在，请重新选择。' });
          return;
        }
        const stage = getStage(msg.stageId).id;
        const room = manager.findPublic(max, stage) ?? manager.create(max, true, stage);
        if (member.ws === null) bind(member, ws);
        selectLoadout(member, msg.charId, msg.loadout);
        member.utilityId = normalizeUtilityId(msg.utilityId ?? member.utilityId);
        member.ready = true;
        member.name = ctx.name;
        for (const r of manager.rooms.values()) {
          if (r.members.includes(member) && r !== room) r.members = r.members.filter((m) => m !== member);
        }
        if (!room.members.includes(member)) room.members.push(member);
        room.hostId = room.hostId || member.id;
        room.fillBots();
        for (const m of room.members) m.ready = true;
        room.startMatch();
        break;
      }

      case 'create': {
        if (!member) return;
        const rules = msg.rules === undefined ? undefined : parseMatchRules(msg.rules);
        if (rules === null) {
          send(ws, { t: 'error', code: 'INVALID_RULES', msg: '不支持这组对局规则，请重新选择' });
          return;
        }
        leaveRoom(ctx);
        bind(member, ws);
        const room = manager.create(msg.maxPlayers === 3 ? 3 : 2, false, getStage(msg.stageId).id, rules);
        if (!room.members.includes(member)) room.members.push(member);
        room.hostId = member.id;
        selectLoadout(member, msg.charId, msg.loadout);
        member.utilityId = normalizeUtilityId(msg.utilityId ?? member.utilityId);
        member.ready = false;
        member.name = ctx.name;
        room.phase = 'select';
        manager.tokens.set(member.token, { id: member.id, name: member.name, room: room.code });
        room.sendState();
        promptRoomRefresh(room, member);
        break;
      }

      case 'join': {
        if (!member) return;
        const target = typeof msg.code === 'string' && /^\d{4}$/.test(msg.code) ? manager.rooms.get(msg.code) : undefined;
        if (!target) {
          send(ws, { t: 'error', code: 'NO_ROOM', msg: '房间不存在或已解散' });
          return;
        }
        if (target.members.includes(member)) {
          target.sendState();
          return;
        }
        if (target.phase === 'playing' || target.phase === 'result') {
          send(ws, { t: 'error', code: 'BUSY', msg: '这局已经开打了，等下一局吧' });
          return;
        }
        if (target.members.filter((m) => !m.bot).length >= target.maxPlayers) {
          send(ws, { t: 'error', code: 'FULL', msg: '房间满了' });
          return;
        }
        leaveRoom(ctx);
        bind(member, ws);
        const botIdx = target.members.findIndex((m) => m.bot);
        if (botIdx >= 0) target.members.splice(botIdx, 1);
        if (!target.members.includes(member)) target.members.push(member);
        selectLoadout(member, msg.charId, msg.loadout);
        member.utilityId = normalizeUtilityId(msg.utilityId ?? member.utilityId);
        member.ready = false;
        member.name = ctx.name;
        manager.tokens.set(member.token, { id: member.id, name: member.name, room: target.code });
        target.sendState();
        promptRoomRefresh(target, member);
        break;
      }

      case 'leave': {
        leaveRoom(ctx);
        send(ws, { t: 'left' });
        break;
      }

      case 'pick': {
        if (!member || member.ws !== ws) return;
        if (room && room.phase !== 'select') {
          send(ws, { t: 'error', code: 'LOADOUT_LOCKED', msg: '开局后不能更换角色与招式' });
          return;
        }
        selectLoadout(member, msg.charId, msg.loadout, true);
        room?.sendState();
        break;
      }

      case 'setLoadout': {
        if (!member || !room || member.ws !== ws) return;
        if (room.phase !== 'select') {
          send(ws, { t: 'error', code: 'LOADOUT_LOCKED', msg: '开局后不能更换招式' });
          return;
        }
        member.loadout = normalizeSkillLoadout(msg.loadout, member.charId);
        room.sendState();
        break;
      }

      case 'setUtility': {
        if (!member || !room || member.bot || member.ws !== ws) return;
        if (room.phase !== 'select') {
          send(ws, { t: 'error', code: 'UTILITY_LOCKED', msg: '开局后不能更换战术技能' });
          return;
        }
        if (!isUtilityId(msg.utilityId)) {
          send(ws, { t: 'error', code: 'INVALID_UTILITY', msg: '不支持这个战术技能' });
          return;
        }
        member.utilityId = msg.utilityId;
        room.sendState();
        break;
      }

      case 'setSize': {
        if (!member || !room || (msg.maxPlayers !== 2 && msg.maxPlayers !== 3)) return;
        if (room.hostId !== member.id) {
          send(ws, { t: 'error', code: 'NOT_HOST', msg: '只有房主可以切换人数' });
          return;
        }
        const res = room.resize(msg.maxPlayers);
        if (!res.ok) send(ws, { t: 'error', code: 'SIZE_LOCKED', msg: res.reason ?? '无法切换人数' });
        break;
      }

      case 'setStage': {
        if (!member || !room) return;
        if (room.hostId !== member.id) {
          send(ws, { t: 'error', code: 'NOT_HOST', msg: '只有房主可以切换地图' });
        } else if (room.phase !== 'select' || !isStageId(msg.stageId)) {
          send(ws, { t: 'error', code: 'STAGE_LOCKED', msg: '只有准备阶段可以选择地图' });
        } else {
          room.stageId = msg.stageId;
          room.sendState();
        }
        break;
      }

      case 'setRules': {
        if (!member || !room || member.ws !== ws) return;
        if (room.hostId !== member.id) {
          send(ws, { t: 'error', code: 'NOT_HOST', msg: '只有房主可以调整对局规则' });
          return;
        }
        const rules = parseMatchRules(msg.rules);
        if (!rules) {
          send(ws, { t: 'error', code: 'INVALID_RULES', msg: '不支持这组对局规则，请重新选择' });
          return;
        }
        if (!room.setRules(rules)) {
          send(ws, { t: 'error', code: 'RULES_LOCKED', msg: '只有好友房准备阶段可以调整对局规则' });
        }
        break;
      }

      case 'ready': {
        if (!member || typeof msg.ready !== 'boolean') return;
        member.ready = msg.ready;
        if (room) room.sendState();
        break;
      }

      case 'roomModels': {
        if (member && room?.reportOriginalModels(member, msg.ticket, msg.characters)) room.sendState();
        break;
      }

      case 'addBot': {
        if (!member || !room) return;
        if (room.phase !== 'select') return;
        room.addBot();
        room.sendState();
        break;
      }

      case 'start': {
        if (!member || !room) return;
        if (room.hostId !== member.id) {
          send(ws, { t: 'error', code: 'NOT_HOST', msg: '只有房主可以开局' });
          return;
        }
        startRoom(room, member, msg.modelTicket);
        break;
      }

      case 'rematch': {
        if (!member || !room || room.phase !== 'result') return;
        room.resetToSelect();
        break;
      }

      case 'upgradeSkill': {
        if (!member || !room || member.bot || member.ws !== ws || !isSkillUpgradeSlot(msg.slot)) return;
        if (room.phase !== 'playing' || room.match?.phase !== 'fight') {
          send(ws, { t: 'error', code: 'UPGRADE_LOCKED', msg: '只能在战斗中升级招式' });
          return;
        }
        if (!room.upgradeSkill(member.id, msg.slot)) {
          send(ws, { t: 'error', code: 'UPGRADE_UNAVAILABLE', msg: '没有可用升级芯片，或招式已升满' });
        }
        break;
      }

      case 'input': {
        if (!room || !member || isBot(member) || member.ws !== ws) return;
        const f = msg.frame;
        if (!f || !Number.isSafeInteger(f.seq) || f.seq < 0) return;
        const axis = (v: unknown) => Math.max(-1, Math.min(1, Number(v) || 0));
        room.receiveInput(member.id, {
          seq: f.seq,
          mx: axis(f.mx),
          mz: axis(f.mz),
          actionMx: typeof f.actionMx === 'number' ? axis(f.actionMx) : undefined,
          actionMz: typeof f.actionMz === 'number' ? axis(f.actionMz) : undefined,
          dash: !!f.dash,
          attack: !!f.attack,
          s1: !!f.s1,
          s2: !!f.s2,
          s3: !!f.s3,
          dodge: !!f.dodge,
          ult: !!f.ult,
          swap: !!f.swap,
          guard: !!f.guard,
          charge: !!f.charge,
          utility: f.utility === true,
          aimX: typeof f.aimX === 'number' ? f.aimX : null,
          aimZ: typeof f.aimZ === 'number' ? f.aimZ : null,
        });
        break;
      }

      case 'ping': {
        if (typeof msg.ts === 'number' && Number.isFinite(msg.ts)) send(ws, { t: 'pong', ts: msg.ts, serverTime: Date.now() });
        break;
      }
    }
  });

  ws.on('close', () => {
    if (ctx.member?.ws === ws) {
      const room = manager.roomOf(ctx.member);
      ctx.member.ws = null;
      ctx.member.connected = false;
      ctx.member.lastSeen = Date.now();
      if (room) {
        // 只在 select 阶段保留掉线成员（给手机端网络抖动/切后台留 90s 的归位窗口），
        // 真正的移除交给下面的清理定时器，这样 hello 才能按 token 把人接回去。
        room.detach(ctx.member);
        room.sendState();
      }
    }
  });
});

function startRoom(room: Room, host: Member, ticket: unknown) {
  if (room.phase !== 'select' || !host.ws) return;
  const plan = room.modelPreparation();
  if (plan) {
    if (plan.refresh.length) {
      const names = room.members.filter(m => plan.refresh.includes(m.id)).map(m => m.name).join('、');
      send(host.ws, { t: 'error', code: 'ROOM_CLIENT_REFRESH', msg: `${names}需刷新到最新版，再开始对局。` });
      return;
    }
    if (ticket !== plan.ticket) {
      send(host.ws, { t: 'error', code: 'ROOM_ROSTER_CHANGED', msg: '阵容刚更新，确认角色已加载后再开局。' });
      room.sendState();
      return;
    }
    if (plan.waiting.length) {
      const names = room.members.filter(m => plan.waiting.includes(m.id)).map(m => m.name).join('、');
      send(host.ws, { t: 'error', code: 'ROOM_MODELS_PENDING', msg: `${names}的原版角色还在加载，完成后再开局。` });
      return;
    }
  }
  if (room.humanCount === 1) room.fillBots();
  while (room.members.length < 2) {
    if (!room.addBot()) break;
  }
  for (const m of room.members) m.ready = true;
  room.startMatch();
}

// ---- 30Hz 固定步长主循环 ----
const STEP_MS = 1000 / 30;
let last = performance.now();
let acc = 0;

setInterval(() => {
  const now = performance.now();
  acc += now - last;
  last = now;
  let guard = 0;
  while (acc >= STEP_MS && guard < 6) {
    acc -= STEP_MS;
    guard += 1;
    for (const room of manager.rooms.values()) {
      try {
        room.tick();
      } catch (e) {
        console.error('[tick]', e);
      }
    }
  }
  if (acc > STEP_MS * 20) acc = 0;
}, 8);

// ---- 清理 ----
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of manager.rooms) {
    const humans = room.members.filter((m) => !m.bot);
    if (humans.length === 0) {
      if (room.emptySince === null) room.emptySince = now;
      if (now - room.emptySince > 60_000) {
        manager.remove(room);
        continue;
      }
    } else {
      room.emptySince = null;
    }
    if (room.phase === 'result' && now - room.resultAt > 120_000) {
      room.resetToSelect();
    }
    if (now - room.createdAt > 3 * 3600_000) manager.remove(room);
    const before = room.members.length;
    room.members = room.members.filter(
      (m) => !(!m.bot && !m.connected && now - m.lastSeen > 90_000 && room.phase !== 'playing'),
    );
    const hostChanged = room.ensureHost();
    if (room.members.length !== before || hostChanged) room.sendState();
    if (code && manager.rooms.has(code) && room.members.length === 0) manager.remove(room);
  }
}, 5000);

http.listen(PORT, HOST, () => {
  console.log(`🐾 Fluffy Brawl server  http://0.0.0.0:${PORT}  (ws://0.0.0.0:${PORT}/ws)`);
});

process.on('SIGINT', () => {
  console.log('\nbye');
  process.exit(0);
});
