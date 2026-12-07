# 《毛茸茸乱斗 Fluffy Brawl Mobile》架构设计

> 横屏 3D 联机动作格斗手游 · Vite + TypeScript + Three.js · 手机浏览器 / 微信内点开即玩

---

## 1. 工程目录

```
fluffy-brawl/
├─ index.html                  # 单页骨架：canvas#gl + #screens/#hud-root/#controls-root/#rotate
├─ package.json                # dev / build / build:server / start / typecheck
├─ vite.config.ts              # base:'./'、host:true、/ws 与 /health 反代到 8787
├─ tsconfig.json               # 客户端（bundler / strict / noEmit）
├─ tsconfig.server.json        # 房间服（NodeNext → dist-server）
├─ scripts/dev.mjs             # 一条命令同时拉起「房间服 + Vite」
│
├─ public/assets/models/       # 4 个无骨骼静态 glb（构建时原样拷贝）
│  ├─ mobile_white_cat.glb     # 「白团」
│  ├─ mobile_yellow_dog.glb    # 「阿黄」
│  ├─ mobile_office_cat.glb    # 「摸鱼橘总」
│  └─ mobile_street_girl.glb   # 「青岚」
│
├─ server/                     # 权威房间服（Node + ws）
│  ├─ index.ts                 # http 静态托管 + WebSocketServer(/ws) + 30Hz 全局 tick 调度
│  └─ rooms.ts                 # Room（成员/重连/机器人/快照广播）+ RoomManager（4 位房号）
│
└─ src/
   ├─ main.ts                  # App：渲染器/页面流程/网络接线/URL 参数
   ├─ shared/                  # ★ 客户端与服务端共用（同一份 TypeScript 源码）
   │  ├─ constants.ts          # 30Hz、擂台半径 8.2m、重力、90s/2 命、输入缓冲…
   │  ├─ types.ts              # CharId / InputFrame / PlayerSnapshot / SimEvent / Snapshot
   │  ├─ characters.ts         # 三角色数值 + 连招段 + 技能定义（唯一数据源）
   │  ├─ sim.ts                # ★ 确定性模拟内核：stepMatch() 一次 tick
   │  ├─ bot.ts                # BotBrain 行为树（服务端托管 & 单机练习共用）
   │  └─ protocol.ts           # 上下行消息联合类型 + SessionLike 接口
   ├─ net/session.ts           # NetSession（WebSocket 重连）/ LocalSession（浏览器内跑 sim）
   ├─ game/                    # 表现层（Three.js）
   │  ├─ assets.ts             # glb 加载、Box3 归一、Toon 材质 + 背面描边
   │  ├─ anim.ts               # 无骨骼程序化动画：computePose() → Pose
   │  ├─ fighter.ts            # FighterView：模型/光环/护盾/接地阴影/领队切换
   │  ├─ arena.ts              # 霓虹天台：圆盘/地环围栏/立柱/城市/天空/尘埃
   │  ├─ fx.ts                 # 池化特效：火花/冲击环/刀光/拖尾/光柱/咖啡渍
   │  ├─ camera.ts             # 跟随+缩放+微震+大招特写
   │  ├─ input.ts              # ★ 触控层：浮动摇杆 / 扇形技能组 / 拖拽瞄准
   │  ├─ battle.ts             # 对局控制器：快照缓冲、插值、预测、事件→打击感
   │  ├─ showcase.ts           # 大厅三人组 / 选人单体展示台
   │  └─ sfx.ts                # WebAudio 合成音效（无音频资源）
   ├─ ui/
   │  ├─ hud.ts                # 血条/能量/计时环/连击/横幅/飘字/黑边/延迟
   │  └─ screens.ts            # 大厅 / 选人 / 房间 / 结算
   └─ style/
      ├─ base.css              # CSS 变量、安全区、竖屏提示、boot、toast
      ├─ screens.css           # 四个页面的排版
      ├─ hud.css               # 战斗 HUD
      └─ controls.css          # 摇杆与扇形按钮布局
```

**分层原则**：`shared/` 是纯逻辑、零 Three.js 依赖，能被 Node 端直接 `tsc` 编译；`game/` 和 `ui/` 只负责"把 Snapshot 画出来"，永远不改游戏状态。这样"浏览器单机练习（LocalSession）"和"联机（NetSession）"跑的是**同一份 sim.ts**，手感和判定完全一致，不存在两套逻辑漂移。

---

## 2. 触控架构

### 2.1 输入管线（触摸 → 30Hz 帧 → 模拟）

```
触摸事件                     TouchInput（DOM 层）                 网络/模拟
────────────────────────────────────────────────────────────────────────────
pointerdown  ──┐
pointermove  ──┼─→ 摇杆：dirX/dirZ/mag/dash
pointerup    ──┘         │
                         ├─→ 按钮：pending.attack/s1/s2/dodge/ult/swap = true
                         ├─→ 拖拽：screenToGround() → pending.aimX/aimZ（世界坐标）
                         │
                         ▼  buildFrame(seq)  —— 每 1/30s 调用一次，读完即清空
                    InputFrame { seq, moveX, moveZ, dash, attack, skill1, skill2, dodge, ult, swap, aimX, aimZ }
                         │
                    ┌────┴─────┐
              NetSession     LocalSession
                    │             │
              ws.send(input)  setPlayerInput(match, id, frame)
```

要点：

- **按钮按下只置位，不直接触发动作**。这样"点按发生在两帧之间"也绝不会丢输入，所有判定都发生在服务器/模拟的 tick 里，天然对齐。
- **目标点用世界坐标传递**（`aimX/aimZ`），不传屏幕坐标，服务端不需要知道摄像机。
- **输入缓冲**：`sim.ts` 侧保留 8 tick 的输入缓冲，抖动丢包时能补上最近一次意图。
- **PC 调试同一套管线**：键盘 WASD/JKL/空格/U/E 也写进 `pending`，所以桌面端和手机端行为一致。

### 2.2 浮动摇杆

- 左半屏整块 `div.stick-zone` 接管 `pointerdown`，摇杆**在手指按下处生成**（不是固定位置），符合手游习惯，拇指不用找。
- 半径 64px，`mag = min(1, dist/64)`；`mag > 0.9` 时 `dash = true`，摇杆底圈加亮提示"冲刺"。
- 用 `pointerId` 锁定：摇杆与技能键分属不同手指，互不抢占；`pointercancel` 时平滑回中。
- 摇杆方向是**屏幕空间 → 世界空间**的固定映射（前=远离镜头），摄像机微转不会让"往上推"变成斜走。

### 2.3 扇形技能组（右下）

| 按键 | 直径 | 位置 | 交互 |
|---|---|---|---|
| 普攻 | 86px | 最右下 | 点击；**按住 190ms 后连发**，自动派生 4 段连招 |
| 技能① | 60px | 普攻左上 | 点击 / **拖拽指向**（滑铲、铁山靠） |
| 技能② | 62px | 普攻正上 | 点击 / **拖拽落点**（抛猫、泼咖啡） |
| 闪避 | 54px | 普攻左侧 | 点击；0.26s 无敌帧，判定窗内触发完美闪避 |
| 大招 | 68px | 最上方 | 能量满才可点，发光 + 金环呼吸 |
| 换位 | 40px | 大招下方 | 仅"白团&阿黄"显示，切换领队 |

- **拖拽瞄准**：`pointerdown` 记录起点，移动超过 12px 进入瞄准态，显示 `.aim-reticle`；`pointermove` 用 `Raycaster` 打 `Plane(y=0.06)` 得到落点，实时画在地面；松手时把落点写进 `aimX/aimZ`。若没拖动（位移 < 12px），按"点按"处理，由 sim 自动朝向最近敌人。
- **冷却环**：每帧根据 `PlayerSnapshot.cd` 用 `conic-gradient` 更新 `--cd` 变量（0→1），并显示剩余 0.1s 精度数字；冷却中按钮降亮度但**不禁用 pointer 事件**（避免手指"卡"在透明的 disabled 元素上）。
- **大招就绪**：`energy >= 100` 时加 `.ready` 类，触发发光、金环与一次性音效，并有轻微缩放弹出。

### 2.4 移动端适配

- `<meta viewport-fit=cover>` + CSS `env(safe-area-inset-*)`：摇杆与技能组的 `bottom/left/right` 全部叠加安全区，刘海/挖孔/圆角屏不遮挡。
- `touch-action: none` + `user-select: none` + `-webkit-touch-callout: none`：禁止双指缩放、长按选中、下拉刷新。
- 竖屏检测（`orientation: portrait` 且宽度 < 820px）显示 `#rotate` 全屏提示，游戏暂停渲染。
- 画面 `renderer.setPixelRatio(min(devicePixelRatio, 2))`；关闭后处理，仅保留 `PCFShadowMap` 单光源 1024 阴影。

---

## 3. 网络同步架构

### 3.1 拓扑

```
手机 A ─┐                        ┌─ Room(code=7K3F)
手机 B ─┼─ WebSocket /ws ─→ Node ─┤   · 30Hz 权威 tick
手机 C ─┘                        └─ · 每 2 tick 广播快照（15Hz）
```

**服务端权威 + 客户端预测 + 实体插值**，针对"3 人、90 秒、短局"做了取舍：不做回滚（rollback），成本高于收益。

### 3.2 消息表

| 方向 | 类型 | 说明 |
|---|---|---|
| C→S | `hello` | 携带 token + 昵称，服务端可据此恢复断线会话 |
| C→S | `quick` / `create` / `join` | 快速匹配 2/3 人、开房、按 4 位房号加入 |
| C→S | `pick` / `ready` / `addBot` / `start` / `rematch` / `leave` | 房间操作 |
| C→S | `input` | `InputFrame`，每 1/30s 一条 |
| C→S | `ping` | 每 2.5s，用于测 RTT 与判定掉线 |
| S→C | `welcome` | 分配 `id` 与持久 `token`（localStorage 保存） |
| S→C | `room` | 房间全量状态（成员/房号/host/阶段/邀请链接），变更即推 |
| S→C | `matchStart` | `seed` + `startAt` + 选手名单（含 AI） |
| S→C | `snap` | 快照（15Hz）：所有玩家 + 抛射物 + 区域 + 计时 |
| S→C | `matchEnd` | 胜者 + 结算数据 |
| S→C | `pong` / `toast` / `error` | 心跳回包、提示、错误 |

### 3.3 三类"视觉即时性"的处理

1. **本地角色的移动 —— 客户端预测**
   本地输入立刻在浏览器里推进一次 `sim.physics`（只算位移/朝向，不推进攻击判定），渲染用预测位置。收到服务器快照后按位置误差平滑纠偏（< 0.04 单位直接吸附，否则按 25%/帧插值），避免"橡皮筋"。

2. **本地角色的动作 —— 动作 override**
   按钮按下瞬间，不等服务器确认就把 `FighterView` 的动作切到 `attack/s1/dodge/ult`（提前播放），因为动作起手几乎必然被服务器接受。若快照回来动作不一致，回落到快照的 `action`。

3. **远端角色 —— 实体插值**
   快照进 12 帧环形缓冲，渲染时间取 `now - 120ms`（`INTERP_DELAY`），在相邻两帧之间插值位置/朝向/动作进度。这样 15Hz 的快照看起来是连续的，且能吸收网络抖动。

### 3.4 断线重连

- 首次连接时服务端发 `welcome.token`，客户端存 localStorage。
- 断线后指数退避重连（0.7s → 1.12s → … 上限 6s），重连后立即 `hello` 带原 token。
- 服务端按 token 找回原 `Room` + 原玩家槽位，把 `lastSnapshot` 一并发回，客户端**不重置战局**，仅在 HUD 显示"重连中…"→"已恢复"。
- 玩家 `connected=false` 但保留槽位；`BotBrain` 立刻接管操作（`jBot` 托管），回来后再交还。掉线 30s 未归才真正移除。

### 3.5 房间与 AI 补位

- 4 位房号从 `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`（去掉易混字符）里随机取，冲突则重取。
- 房间满员或 host 点"开局"即开；不足人数时 `fillBots()` 用 AI 补到 `maxPlayers`，保证任何情况下都能立刻开打。
- 快速匹配：先找同人数的公开房，找不到就新建一个公开房并补 AI。
- 服务端每 5s 清理空房与超时的结算局，避免内存泄漏。

### 3.6 确定性与公平

- 移动、碰撞、命中全部在 `sim.ts` 里用固定步长（`DT = 1/30`）+ 整数 tick 计数推进，不依赖 `performance.now()`。
- 随机数只用 `seed` 派生的 LCG（落地散开、AI 抖动），客户端与服务端同源。
- 命中判定、能量累积、连招段数**只以服务端为准**；客户端预测不写入任何"伤害"结果。

---

## 4. 性能预算（目标：中端安卓 60fps）

| 项目 | 预算 | 做法 |
|---|---|---|
| Draw call | < 120 | 城市楼群、窗格用 `InstancedMesh`；特效池化共享几何/材质 |
| 三角形 | < 80k | glb 原始面数 + 描边壳（背面扩 0.02）控制 |
| 光源 | 1 主 + 2 霓虹点光 | Hemi 补光代替多盏方向光；只有主光投影 |
| 阴影 | 1024 单级 | 只投角色与擂台；`PCFShadowMap`（不是 PCFSoft） |
| 后处理 | 无 | 打击感靠顿帧/微震/闪白/FOV kick 而非 bloom |
| 像素比 | ≤ 2 | `setPixelRatio(Math.min(dpr, 2))` |
| 每帧 CPU | < 6ms | 动画纯数学（无骨骼矩阵），UI 更新按快照 15Hz 节流 |

---

## 5. 运行

```bash
npm install
npm run dev        # 房间服 8787 + 前端 5173（已配置 /ws 反代）
npm run build      # 产物 dist/ + dist-server/
npm start          # 单端口 8787 同时托管静态页与 WebSocket
```

URL 参数：`?room=CODE` 自动进房，`?auto=battle|select` 跳过大厅（用于截图/调试），`?char=duo|office|girl` 指定角色。

后续打包：微信小游戏走 `minigame` 适配层（`wx.createWebSocket` 替换 `WebSocket`），Android 走 Capacitor/WebView 壳，`shared/` 与 `game/` 无需改动。
