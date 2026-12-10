/**
 * 联机端到端自测：起两个 WebSocket 客户端跑完整房间流程。
 * 用法：npm run test:e2e   （需先 npm start 或 npm run dev 起房服）
 */
import WebSocket from 'ws';

const URL = process.env.WS_URL || 'ws://127.0.0.1:8787/ws';
const log = (...a) => console.log('  ', ...a);
let failures = 0;

function ok(cond, label, extra = '') {
  if (cond) console.log(`✓ ${label}${extra ? ' · ' + extra : ''}`);
  else {
    failures += 1;
    console.log(`✗ ${label}${extra ? ' · ' + extra : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Client {
  constructor(name) {
    this.name = name;
    this.id = null;
    this.token = null;
    this.msgs = [];
    this.room = null;
    this.snaps = [];
    this.started = null;
    this.ws = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(URL);
      this.ws = ws;
      ws.on('open', () => {
        ws.send(JSON.stringify({ t: 'hello', token: this.token, name: this.name }));
      });
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        this.msgs.push(m);
        if (m.t === 'welcome') {
          this.id = m.id;
          this.token = m.token;
          resolve(this);
        }
        if (m.t === 'room') this.room = m.room;
        if (m.t === 'matchStart') this.started = m.start;
        if (m.t === 'snap') this.snaps.push(m.snap);
        if (m.t === 'error') log(`${this.name} ← error ${m.code}: ${m.msg}`);
      });
      ws.on('error', reject);
    });
  }

  send(msg) {
    this.ws.send(JSON.stringify(msg));
  }

  input(patch) {
    this.seq = (this.seq || 0) + 1;
    this.send({ t: 'input', frame: { seq: this.seq, mx: 0, mz: 0, dash: false, attack: false, s1: false, s2: false, dodge: false, ult: false, swap: false, ...patch } });
  }

  close() {
    this.ws?.close();
  }

  me() {
    return this.snaps.length ? this.snaps[this.snaps.length - 1].players.find((p) => p.id === this.id) : null;
  }
}

async function main() {
  console.log(`房间服自测 → ${URL}\n`);

  // 1. 建号
  const A = await new Client('测试A').connect();
  const B = await new Client('测试B').connect();
  ok(!!A.id && !!A.token, '两名玩家拿到 id / token', `${A.id} / ${B.id}`);

  // 2. A 开 3 人房
  A.send({ t: 'create', maxPlayers: 3, charId: 'duo', stageId: 'rail' });
  await sleep(250);
  ok(A.room?.phase === 'select', 'A 创建房间成功', `房号 ${A.room?.code}`);
  const code = A.room.code;

  B.send({ t: 'join', code: code + '99', charId: 'girl' });
  await sleep(130);
  ok(B.msgs.some(m => m.t === 'error' && m.code === 'NO_ROOM') && A.room?.players.length === 1,
    'A longer room number is rejected instead of joining its four-digit prefix');

  // 3. B 按房号加入
  B.send({ t: 'join', code, charId: 'girl' });
  await sleep(250);
  ok(B.room?.players.length === 2, 'B 加入房间', `${B.room?.players.length} 人`);
  ok(A.room?.players.length === 2, 'A 收到成员更新');
  const guestErrors = B.msgs.filter(m => m.t === 'error').length;
  B.send({ t: 'join', code, charId: 'girl' });
  await sleep(130);
  ok(B.msgs.filter(m => m.t === 'error').length === guestErrors && A.room?.players.length === 2,
    'Repeating a successful room join does not duplicate the guest or show room full');
  ok(A.room?.stageId === 'rail' && B.room?.stageId === 'rail', '加入时两端收到相同的初始地图');
  B.send({ t: 'setStage', stageId: 'forge' });
  await sleep(180);
  ok(B.msgs.some((m) => m.t === 'error' && m.code === 'NOT_HOST') && A.room?.stageId === 'rail', '访客不能修改房主地图');
  A.send({ t: 'setStage', stageId: 'forge' });
  await sleep(180);
  ok(A.room?.stageId === 'forge' && B.room?.stageId === 'forge', '房主切换地图后双方收到更新');

  // 4. 补人机到满员
  A.send({ t: 'addBot' });
  await sleep(250);
  ok(A.room?.players.length === 3, '房主补 1 个人机', `${A.room?.players.map((p) => p.charId).join('/')}`);

  // 4.5 房内人数切换：3 人（2 真人 + 1 人机）缩到 2 人，应自动移除人机而不是踢真人
  A.send({ t: 'setSize', maxPlayers: 2 });
  await sleep(400);
  ok(A.room?.maxPlayers === 2 && A.room?.players.length === 2, '房主切到 1v1 自动移除人机', `${A.room?.maxPlayers} 人 / ${A.room?.players.length} 槽`);
  ok([A.id, B.id].every((id) => A.room?.players.some((p) => !p.bot && p.id === id)), '两名真人都在房里');
  // 切回三人，继续后面的流程
  A.send({ t: 'setSize', maxPlayers: 3 });
  await sleep(300);
  A.send({ t: 'addBot' });
  await sleep(300);
  ok(A.room?.maxPlayers === 3 && A.room?.players.length === 3, '切回三人乱斗并补满', `${A.room?.players.length} 人`);

  // 5. 准备 + 开局
  B.send({ t: 'ready', ready: true });
  await sleep(150);
  B.close();
  await sleep(200);
  const B2 = new Client('测试B');
  B2.token = B.token;
  await B2.connect();
  await sleep(250);
  ok(B2.id === B.id, '断线重连后 id 保持', B2.id);
  ok(B2.room?.players.some((p) => p.id === B.id), '重连回到原房间', B2.room?.code);
  ok(B2.room?.stageId === 'forge', '重连仍同步房主选择的地图');

  A.send({ t: 'ready', ready: true });
  await sleep(120);
  A.send({ t: 'start' });
  await sleep(400);
  ok(A.started?.players.length === 3, '开局快照包含 3 名玩家');
  ok(B2.started?.players.length === 3, 'B 收到 matchStart');
  ok(A.started?.stageId === 'forge' && B2.started?.stageId === 'forge', '开局双方锁定同一个非默认地图');
  A.send({ t: 'setStage', stageId: 'rail' });
  await sleep(160);
  ok(A.msgs.some((m) => m.t === 'error' && m.code === 'STAGE_LOCKED'), '对局中拒绝切换地图');

  // 6. 快照流
  A.snaps.length = 0;
  B2.snaps.length = 0;
  await sleep(1500);
  const ticks = A.snaps.map((s) => s.tick);
  const mono = ticks.every((t, i) => i === 0 || t > ticks[i - 1]);
  ok(A.snaps.length >= 15, '1.5s 内收到足够快照', `${A.snaps.length} 帧`);
  ok(mono, '快照 tick 单调递增');
  ok(A.snaps.at(-1)?.players.length === 3, '快照包含 3 名玩家');
  ok(B2.snaps.length >= 15, 'B 也在收快照', `${B2.snaps.length} 帧`);

  // 7. 输入生效：B 持续向左移动
  // 开场有 COUNTDOWN 秒倒计时，期间角色无法行动 —— 必须等 phase 变成 fight 再测，否则断言会随机失败
  for (let i = 0; i < 60 && A.snaps.at(-1)?.phase !== 'fight'; i += 1) await sleep(120);
  ok(A.snaps.at(-1)?.phase === 'fight', '开场倒计时结束进入对战', A.snaps.at(-1)?.phase);
  const before = B2.me();
  // Consecutive packets in one turn must not overwrite the first tap.
  const beforeCast = A.snaps.length;
  A.input({ s2: true, aimX: 1, aimZ: 1 });
  const castSeq = A.seq;
  A.input({});
  await sleep(200);
  const afterCast = A.snaps.slice(beforeCast);
  const casts = afterCast.flatMap(s => s.events).filter(e => e.t === 'cast' && e.src === A.id && e.skill === 'duo_s2');
  ok(casts.length === 1 && afterCast.some(s => s.players.some(p => p.id === A.id && p.actionSeq === castSeq && p.skill === 'duo_s2')),
    'Short skill survives back-to-back neutral packet with its original sequence');
  for (let i = 0; i < 30; i += 1) {
    B2.input({ mx: 1, mz: 0 });
    await sleep(33);
  }
  const after = B2.me();
  const moved = before && after ? Math.hypot(after.x - before.x, after.z - before.z) : 0;
  ok(moved > 0.25, 'B 的输入驱动了角色移动', `位移 ${moved.toFixed(2)}`);

  // 8. 靠近并攻击：先朝最近对手移动，再连点普攻，验证伤害链路
  for (let i = 0; i < 24; i += 1) {
    const me = B2.me();
    const foes = (B2.snaps.at(-1)?.players ?? []).filter((p) => p.id !== B2.id && p.alive);
    const t = foes.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
    if (!me || !t) break;
    const d = Math.hypot(t.x - me.x, t.z - me.z) || 1;
    B2.input({ mx: (t.x - me.x) / d, mz: (t.z - me.z) / d, dash: d > 2 });
    await sleep(33);
  }
  for (let i = 0; i < 8; i += 1) {
    B2.input({ attack: true });
    await sleep(140);
  }
  await sleep(400);
  const total = A.snaps.at(-1)?.players.reduce((s, p) => s + p.dmgDealt, 0) ?? 0;
  ok(total > 0, '攻击命中产生了伤害', `总输出 ${total.toFixed(0)}`);

  // 9. 对局状态自洽
  const snap = A.snaps.at(-1);
  ok(!!snap?.phase, '快照带对局阶段', snap?.phase);
  ok(typeof snap?.timeLeft === 'number' && snap.timeLeft > 0 && snap.timeLeft <= 90, '倒计时正常', `${snap?.timeLeft?.toFixed(1)}s`);

  // 10. 离开房间
  B2.close();
  const B3 = new Client('Reconnecting player');
  B3.token = B2.token;
  await B3.connect();
  for (let i = 0; i < 20 && (!B3.started || !B3.snaps.length); i++) await sleep(50);
  ok(B3.id === B2.id && B3.started?.seed === B2.started?.seed && B3.started?.startAt === B2.started?.startAt
    && B3.started?.stageId === B2.started?.stageId && B3.snaps.at(-1)?.phase === 'fight',
    'An active reconnect keeps the original match identity and restores the running round');
  B3.send({ t: 'leave' });
  await sleep(300);
  ok(A.room?.players.length === 2, 'B 离开后房间剩 2 人（含人机）', `${A.room?.players.length}`);

  const freshCanyon = await new Client('Quick Canyon check').connect();
  const freshRail = await new Client('Brawl Rail check').connect();
  const legacy = await new Client('Legacy default check').connect();
  try {
    freshCanyon.send({ t:'quick', maxPlayers:2, charId:'office', stageId:'NOT_A_MAP' });
    for (let i=0; i<30 && !freshCanyon.msgs.some(m=>m.t==='error'&&m.code==='INVALID_STAGE'); i++) await sleep(40);
    ok(freshCanyon.msgs.some(m=>m.t==='error'&&m.code==='INVALID_STAGE')&&!freshCanyon.started, 'Invalid quick map is rejected without silently choosing harbor');
    freshCanyon.send({ t:'quick', maxPlayers:2, charId:'office', stageId:'canyon' });
    freshRail.send({ t:'quick', maxPlayers:3, charId:'girl', stageId:'rail' });
    legacy.send({ t:'quick', maxPlayers:2, charId:'duo' });
    for (let i=0; i<30 && [freshCanyon,freshRail,legacy].some(c=>!c.started); i++) await sleep(40);
    ok(freshCanyon.started?.stageId==='canyon' && freshCanyon.started.players.length===2, 'Chosen Canyon reaches authority in quick duel and still fills the match');
    ok(freshRail.started?.stageId==='rail' && freshRail.started.players.length===3, 'Chosen Rail reaches authority in quick brawl and still fills all 3 places');
    ok(legacy.started?.stageId==='harbor', 'Old quick payload still defaults to harbor');
  } finally {
    for (const c of [freshCanyon,freshRail,legacy]) c.close();
  }
  A.close();
  B3.close();
  await sleep(200);

  console.log(`\n${failures === 0 ? '全部通过 🎉' : failures + ' 项失败'}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('测试异常:', e);
  process.exit(1);
});
