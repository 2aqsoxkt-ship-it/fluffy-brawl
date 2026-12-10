import { gzipSync } from 'node:zlib';
import type { WebSocket } from 'ws';
import { MAX_SNAPSHOT_GZIP_BYTES, MAX_SNAPSHOT_JSON_BYTES, SNAPSHOT_GZIP_V1 } from '../src/shared/protocol.js';

const gzipSockets = new WeakSet<WebSocket>();
const MIN_BYTES = 768;

/** Per connection, never per player or room. Do not double-compress a negotiated WebSocket stream. */
export function selectSnapshotCodec(ws: WebSocket, offered: unknown) {
  if (offered !== SNAPSHOT_GZIP_V1 || process.env.FB_WS_APP_COMPRESSION === 'off'
      || ws.extensions.split(',').some(name => name.trim() === 'permessage-deflate')) return undefined;
  gzipSockets.add(ws);
  return SNAPSHOT_GZIP_V1;
}

export function hasSnapshotGzip(ws: WebSocket) { return gzipSockets.has(ws); }

export function gzipSnapshot(json: string): Buffer | undefined {
  if (json.length < MIN_BYTES / 3 || json.length > MAX_SNAPSHOT_JSON_BYTES) return;
  const plain = Buffer.from(json, 'utf8');
  if (plain.length < MIN_BYTES || plain.length > MAX_SNAPSHOT_JSON_BYTES) return;
  // Independent small frames preserve the original send order, with no queues or dictionary to recover.
  try {
    const zip = gzipSync(plain, { level: 3, memLevel: 7 });
    if (zip.length <= MAX_SNAPSHOT_GZIP_BYTES && zip.length < plain.length) return zip;
  } catch { /* The complete text snapshot remains available. */ }
}
