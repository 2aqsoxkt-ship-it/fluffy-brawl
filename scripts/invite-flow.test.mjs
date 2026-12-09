import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeInInvite, parseJoinEntry, inviteScope, roomInviteUrl, canShareRoom, shareRoom, roomShareData, copyRoomInvite, roomInviteMessage } from '../src/net/invite.ts';

const PAGE = 'https://arena.example.test:8443/game/index.html';

test('pasted code and complete links use the room parameter, not digits from the path or port', () => {
  assert.deepEqual(parseJoinEntry('房号：０１２３', PAGE), { code: '0123' });
  assert.deepEqual(parseJoinEntry('来一起玩！ https://arena.example.test:8443/game/index.html?task=42&room=0123。', PAGE), { code: '0123' });
  assert.deepEqual(parseJoinEntry('https://arena.example.test:8443/game/?room=8012#23', PAGE), { code: '8012' });
  assert.deepEqual(parseJoinEntry('https://arena.example.test:8444/game/?room=0123', PAGE), { error: 'other-server' });
  assert.deepEqual(parseJoinEntry('https://arena.example.test:8443/other-app/?room=0123', PAGE), { error: 'other-server' });
  for (const value of ['012345', 'xx0123', 'no-room-1111', 'https://arena.example.test:8443/game/?room=x0123',
    'https://arena.example.test:8443/game/?room=0123&room=0456',
    'https://user:pass@arena.example.test:8443/game/?room=0123',
    'https://arena.example.test:8443/?room=0123 https://arena.example.test:8443/?room=0456']) {
    assert.deepEqual(parseJoinEntry(value, PAGE), { error: 'invalid' }, value);
  }
  assert.equal(codeInInvite(new URLSearchParams('room=0123')), '0123');
  assert.equal(codeInInvite(new URLSearchParams('room=0123&room=0123')), null);
  assert.equal(codeInInvite(new URLSearchParams('room=-01234')), null);
});

test('sharing strips debug state and distinguishes public addresses from LAN and loopback', () => {
  assert.equal(roomInviteUrl(PAGE + '?debug=1&stage=forge#top', '0123'), 'https://arena.example.test:8443/game/?room=0123');
  assert.equal(inviteScope(PAGE), 'public');
  assert.equal(inviteScope('http://192.168.0.12'), 'lan');
  assert.equal(inviteScope('http://[fd00::2]'), 'lan');
  assert.equal(inviteScope('http://[::ffff:a00:3]'), 'lan');
  assert.equal(inviteScope('http://arena.local'), 'lan');
  assert.equal(roomInviteUrl('http://127.0.0.1:8787', '0123'), null);
  assert.equal(roomInviteUrl('http://[::ffff:7f00:1]:8787', '0123'), null);
  assert.equal(roomInviteUrl('not a URL', '0123'), null);
  assert.equal(roomInviteUrl('file:///game', '0123'), null);
  assert.equal(roomInviteUrl('http://192.168.0.12:8787', '0123'), 'http://192.168.0.12:8787/?room=0123');
});

test('system share only hands the payload to an available browser; denied or cancelled is not a send', async () => {
  const data = roomShareData(roomInviteUrl(PAGE, '0123'), '0123');
  let handedOff;
  assert.equal(canShareRoom(data, {}), false);
  assert.equal(canShareRoom(data, { canShare: () => false, share: () => assert.fail() }), false);
  assert.equal(await shareRoom(data, { share: async (payload) => { handedOff = payload; } }), 'handed-off');
  assert.equal(handedOff.url, 'https://arena.example.test:8443/game/?room=0123');
  assert.match(handedOff.text, /0123/);
  assert.equal(await shareRoom(data, { share: async () => { throw new DOMException('', 'AbortError'); } }), 'cancelled');
  assert.equal(await shareRoom(data, { share: async () => { throw new DOMException('', 'NotAllowedError'); } }), 'unavailable');
  assert.equal(await copyRoomInvite('0123', { writeText: async () => { throw new DOMException('', 'NotAllowedError'); } }), 'manual');
});


test('a copied invitation round-trips through join, including the local code-only fallback', () => {
  const url = roomInviteUrl(PAGE + '?debug=1', '0123');
  const message = roomInviteMessage(url, '0123', 'public');
  assert.match(message, /毛茸茸乱斗/);
  assert.match(message, /房号：0123/);
  assert.equal(message.trim().split('\n').at(-1), url);
  assert.deepEqual(parseJoinEntry(message, PAGE), { code: '0123' });
  assert.deepEqual(parseJoinEntry(message.replaceAll('\n', ''), PAGE), { code: '0123' });
  const lan = roomInviteMessage('http://192.168.0.10:8787/?room=0123', '0123', 'lan');
  assert.match(lan, /同一 Wi-Fi/);
  assert.deepEqual(parseJoinEntry(lan, PAGE), { error: 'other-server' });
  const local = roomInviteMessage('http://localhost:8787/?room=0123', '0123', 'local');
  assert.doesNotMatch(local, /http|localhost/);
  assert.deepEqual(parseJoinEntry(local, PAGE), { code: '0123' });
  assert.deepEqual(parseJoinEntry(local + '\n房号：0897', PAGE), { error: 'invalid' });
});
