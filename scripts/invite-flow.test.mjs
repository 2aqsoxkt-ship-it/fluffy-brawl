import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeInInvite, parseJoinEntry, inviteScope, roomInviteUrl, canShareRoom, shareRoom, roomShareData, copyRoomInvite, roomInviteMessage, roomPageUrl, syncRoomShareUrl, isWeChatBrowser } from '../src/net/invite.ts';

const PAGE = 'https://arena.example.test:8443/game/index.html';

test('native page sharing preserves other query values verbatim and uses one exact authoritative room', () => {
  const stale = PAGE + '?debug=1&room=0456&name=two%20words&tag=a&tag=b&%72oom=9999&alias=%E5&?room=other#top';
  const other = PAGE + '?debug=1&name=two%20words&tag=a&tag=b&alias=%E5&?room=other';
  const ready = roomPageUrl(stale, '0123');
  assert.equal(ready, other + '&room=0123#top');
  assert.deepEqual(parseJoinEntry(ready, PAGE), { code: '0123' });
  assert.equal(roomPageUrl(ready, '0123'), ready);
  assert.equal(roomPageUrl(ready, null), other + '#top');
  assert.equal(roomPageUrl(PAGE + '?room=0456#top', null), PAGE + '#top');
  assert.equal(roomPageUrl(PAGE, '12'), null);
  assert.equal(roomPageUrl('file:///game.html', '0123'), null);
});

test('native room URL update keeps existing history state, replaces at most once per change and tolerates denial', () => {
  const calls = [];
  const state = { section: 'room', scroll: 8 };
  const page = {
    location: { href: PAGE + '?stage=forge#select' },
    history: { state, replaceState: (snapshot, title, href) => {
      calls.push({ snapshot, title, href });
      page.location.href = href;
    } },
  };
  assert.equal(syncRoomShareUrl('0123', page), true);
  assert.equal(syncRoomShareUrl('0123', page), true);
  assert.equal(syncRoomShareUrl(null, page), true);
  assert.equal(syncRoomShareUrl(null, page), true);
  assert.equal(calls.length, 2);
  assert.strictEqual(calls[0].snapshot, state);
  assert.equal(calls[0].href, PAGE + '?stage=forge&room=0123#select');
  assert.equal(calls[1].href, PAGE + '?stage=forge#select');
  assert.equal(syncRoomShareUrl('oops', page), false);
  page.history.replaceState = () => { throw new DOMException('', 'SecurityError'); };
  assert.equal(syncRoomShareUrl('0123', page), false);
  assert.equal(page.location.href, calls[1].href);
  assert.equal(syncRoomShareUrl('0123'), false);
});

test('WeChat instructions are selected for MicroMessenger, not an ordinary browser or QQ', () => {
  assert.equal(isWeChatBrowser('Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 MicroMessenger/8.0.68 WeChat/arm64'), true);
  assert.equal(isWeChatBrowser('Mozilla/5.0 (iPhone) micromessenger/8.0.65'), true);
  assert.equal(isWeChatBrowser('Mozilla/5.0 (Linux; Android 16) Chrome/128.0 MQQBrowser/13.3'), false);
  assert.equal(isWeChatBrowser('Chrome/128.0 NotMicroMessenger/8.0'), false);
  assert.equal(isWeChatBrowser(''), false);
});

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
