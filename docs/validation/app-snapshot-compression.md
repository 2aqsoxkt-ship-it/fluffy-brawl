# 弱网快照压缩（应用层 gzip-v1）

每条连接分别协商。客户端在 JSON hello 声明 gzip-v1，服务端只在有此能力且未协商原生 WebSocket permessage-deflate 时，在 JSON welcome 确认。只有本来就会发送给该玩家的、经过可见性过滤的完整 30 Hz 快照才可能压成二进制；身份、输入、ping/pong、邀请、开局和结算始终保留文字格式。原生压缩可用时沿用原路径，不叠加；没有新能力、包太小、压不省、超过限制或单次压缩失败会直接发送原 JSON。

二进制上限 16 KiB，解压数据上限 64 KiB；浏览器核对长度和 CRC，再同步解码与派发，避免后来的文字消息越过当前快照。压缩数据损坏会断开当前连接并使用原 token 重新连成纯文字，不继续解析坏数据，也不重放旧技能。正常流不省略 tick 或事件。使用 Three 已携带的纯 JS gzip 解码器，不要求页面支持 DecompressionStream。

## 同一生产代码，本机弱链路 A/B

本机真实 TCP/WebSocket，把服务端下行限在 48,000 B/s，额外 120 ms，不丢包、不改挪消息；双方都禁用原生扩展，客户端都声明应用能力，唯一开关是服务端接不接受。主端一人、另两人是服务端 AI，24 个 ping 和 8 次普攻指令，窗口约 12.6 秒。不是 Render 公网复测，也不是用户的微信实机数值。

| 指标 | 原始 JSON | gzip-v1 |
| --- | ---: | ---: |
| 服务端发出字节 | 1,610,260 | 537,552 |
| 测窗末排队 | 1,439,140 B | 5,088 B |
| 测窗收到 pong | 3 / 24 | 24 / 24 |
| 测窗确认实际普攻 | 1 / 8 | 8 / 8 |
| 服务端快照产生间隔 p95 | 47 ms | 47 ms |
| 同窗口服务端进程 CPU | 250 ms | 297 ms |

gzip 测窗 381 个实时连续快照中无跳 tick，动作确认中位 140 ms、p95 170.3 ms。原始队列积压严重，不能把不同样本数的 RTT 或动作尾值当成统计上等价的移动网络对照。单房 CPU 成本不是多房容量结论。

独立 Chromium 移动视口正常从大厅创建三人好友房、加入两 AI、进入对局，实际双指持摇杆与普攻/拖瞄：

- 原始路径开始到收到战斗阶段为 6.956 s，测窗 111 快照、7 个发出的动作未在窗口内收到权威确认，末尾排队约 1.12 MB。
- gzip 路径为 3.305 s，267 个快照连续，7/7 确认动作，权威动作收到中位 160.5 ms、p95 169.5 ms。二进制处理 CPU p95 约 0.3 ms，末队列 4,740 B。两边渲染提交 p95 均 18.3 ms。开始到战斗包含既有倒计时，并非模型加载耗时。
- 同一真实私房中新客户端收到的 gzip 与旧客户端收到的文字，在同 tick 解码四条逐字一致。另保留原生 deflate 开关，两边收到同样的文字帧，不触发应用层压缩。
- 正常浏览器对局中注入一条损坏的二进制事件，以原 token／原玩家／原对局重连回到文字，恢复权威 tick 和操作。没有对公网或别的玩家注入事件。

## 验收命令

- 完整本机限流：`node scripts/verify-app-snapshot-compression.mjs <结果.json>`；先构建，可用 `FB_WS_APP_BACKEND` 指定隔离的生产 server 入口。
- 浏览器：`node scripts/verify-app-snapshot-browser.cjs <生产 dist> gzip-v1 <结果.json>`，再以 `text` 运行对照。可用 `FB_WS_PROBE_FALLBACK=1` 在正常局收到快照后模拟一条损坏的应用帧，检查同角色、同一局回文字。
- 仅握手：`node scripts/check-snapshot-wire.mjs <ws 或 wss 的 /ws 地址>`。显式加 `--private-room` 才打开一个仅两个匿名 QA 客户端的私房，从倒计时对照 4 个 tick 后退出。使用已启用原生压缩的本机端点时，加 `--native` 检查不叠加。
- 单元：`node --experimental-vm-modules --disable-warning=ExperimentalWarning --test scripts/snapshot-gzip-wire.test.mjs`。
