import { gunzipSync, strFromU8 } from 'three/addons/libs/fflate.module.js';
import { MAX_SNAPSHOT_GZIP_BYTES, MAX_SNAPSHOT_JSON_BYTES } from '../shared/protocol.js';
import type { ServerMsg } from '../shared/protocol.js';

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc >>> 0;
});

function checksum(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

/** One gzip member (no optional fields), as emitted by the authoritative server. */
export function decodeSnapshot(frame: ArrayBuffer): Extract<ServerMsg, { t: 'snap' }> {
  if (frame.byteLength < 20 || frame.byteLength > MAX_SNAPSHOT_GZIP_BYTES) throw new Error('Bad snapshot frame size');
  const zipped = new Uint8Array(frame);
  if (zipped[0] !== 0x1f || zipped[1] !== 0x8b || zipped[2] !== 8 || zipped[3] !== 0) {
    throw new Error('Bad snapshot format');
  }
  const tail = new DataView(frame, frame.byteLength - 8);
  const expected = tail.getUint32(4, true);
  if (!expected || expected > MAX_SNAPSHOT_JSON_BYTES) throw new Error('Bad snapshot output size');
  // Supplying a bounded output buffer avoids an allocation from untrusted gzip data.
  // The extra byte also makes a length mismatch observable if the inflater truncates to the buffer.
  const bytes = gunzipSync(zipped, { out: new Uint8Array(expected + 1) });
  if (bytes.length !== expected || checksum(bytes) !== tail.getUint32(0, true)) throw new Error('Corrupt snapshot');
  const envelope = JSON.parse(strFromU8(bytes)) as Extract<ServerMsg, { t: 'snap' }>;
  if (envelope?.t !== 'snap' || !Number.isFinite(envelope.serverTime)
      || !Number.isSafeInteger(envelope.snap?.tick) || envelope.snap.tick < 0
      || !Array.isArray(envelope.snap.players) || !Array.isArray(envelope.snap.events)) throw new Error('Bad snapshot data');
  return envelope;
}
