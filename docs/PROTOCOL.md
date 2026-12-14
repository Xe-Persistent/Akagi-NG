# 雀魂牌桌协议与 Akagi-NG 桥接设计

雀魂的一条 WebSocket 消息、一次牌桌动作和一个 MJAI 事件是三个不同的单位。例如，庄家换三张后的一个 `ActionChangeTile` 会让桥接层发出 `start_kyoku` 和 `tsumo` 两个事件；之前收到的配牌包只保存手牌。这一层转换让本地引擎、在线推理和 HUD 可以消费同一种对局历史。

## 从 WebSocket 到牌桌动作

两个采集入口（CDP、MITM）把帧交给同一个 [ingestCapturedFrame](../packages/main/src/services/capture/frame-ingest.ts)。[LiqiProto](../packages/main/src/protocol/majsoul/liqi.ts) 先读首字节，按以下格式处理其余字节。

| 首字节 | 消息     | 首字节之后                        | 如何选择 protobuf 类型                         |
| ------ | -------- | --------------------------------- | ---------------------------------------------- |
| `01`   | 通知     | protobuf 包装消息                 | 名称标识通知类型，例如 `.lq.ActionPrototype`   |
| `02`   | RPC 请求 | 两字节小端请求 ID，然后是包装消息 | 完整方法名在描述符的服务表中给出请求、响应类型 |
| `03`   | RPC 响应 | 两字节小端请求 ID，然后是包装消息 | 名称为空。按 ID 查此前请求保存的方法和响应类型 |

外层消息按 `liqi.json` 里的 `lq.Wrapper` 解码，按字段编号读取 `name` 和 `data`。解码器最多记住 256 个未完成请求，收到响应便移除对应项。所以从一半开始的抓包可能含有无法配对的响应。未知方法、无法配对的响应以及非 Liqi 帧可以跳过；已知帧解码异常会报告 `parseFailed`。正常解码后顶层和嵌套消息的字段名统一转为 camelCase，例如描述符里的 `seat_list` 成为 `seatList`。protobuf.js 补齐标量默认值和重复字段的空数组，缺失的嵌套消息为 `null`。桥接层按[动作类型](../packages/main/src/protocol/majsoul/wire.ts)读取这些字段。

`ActionPrototype` 还有内层结构。`name` 指出动作类型，`data` 是该类型的序列化内容，`step` 标识动作序号。直播通知的内层数据经客户端的 XOR 变换后才能按类型解码。重连响应里的 `gameRestore.actions[].data` 已经是未加扰的 `Uint8Array`。只有 JSON 牌谱样本需要先将 base64 转成字节。

## 会话与事件的边界

`authGame` 请求建立本地账户身份。应答给出按座位排序的账户、玩家列表和 `gameConfig.mode.detailRule`。桥接层在这时确定本家座位、三麻或四麻，以及会影响决策的房规；随后输出 `start_game`。座位和房规一起放在握手帧的 `BridgeOutput.session` 中。换牌前的手牌、宝牌指示牌、待受理立直和最近亮牌者需要跨帧保存。[桥接入口](../packages/main/src/protocol/majsoul/bridge.ts) · [房规解析](../packages/main/src/protocol/majsoul/rules.ts)

| 雀魂动作                                                  | 转换与状态变化                                                                                                                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ActionNewRound`、`ActionChangeTile`                      | 读圈风、庄家、本场、供托和点数。没有换牌操作即开局；操作列表有 type 12 时，等换牌结果到齐再开局。只公开本家手牌，其他手牌用 `?`。本家庄家的第十四张另发 `tsumo`。 |
| `ActionDealTile`、`ActionDiscardTile`                     | 生成 `tsumo`、`dahai`。看不见的摸牌记为 `?`；摸切取服务端 `moqie`。立直和双立直分别读取 `isLiqi`、`isWliqi`，均先发 `reach` 和舍牌，受理由后续动作确认。          |
| `ActionChiPengGang`、`ActionAnGangAddGang`、`ActionBaBei` | 据动作子类型生成相应的吃、碰、三种杠或拔北事件。`tiles` 与 `froms` 共同确定鸣牌的来源和从手中取出的牌。杠牌和拔出的北牌都可能成为荣和目标。                       |
| `ActionHule`、`ActionHuleXueZhanMid/End`                  | 按当次 `hules` 生成 `hora`。自摸目标为本人，荣和目标取本次亮牌者。缺少来源时记录警告并跳过该条荣和。普通和牌及修罗 End 关闭本局；Mid 即时结算后继续。             |
| `ActionNoTile`、`ActionLiuJu`                             | 发出 `ryukyoku` 再发 `end_kyoku`。荒牌点数按服务端旧点数与增减计算；中途流局按原因编码报告。                                                                      |
| `NotifyGameEndResult`、`NotifyGameTerminate`              | 发出 `end_game`，结束整场。                                                                                                                                       |

牌码在协议边界转写。例如 `0p` 为 `5pr`，`1z` 为 `E`。[牌码表](../packages/main/src/protocol/majsoul/tile-mapping.ts) · [配牌](../packages/main/src/protocol/majsoul/deal.ts)

## 重连与决策

`syncGame` 和 `enterGame` 的响应可能带有恢复快照及本局历史。三麻或四麻由握手决定，回放沿用同一模型。桥接层按顺序把恢复动作送回实时处理函数。重新配牌会清除断线前的待受理立直和换牌状态。没有历史时不触发回放。配牌损坏会中止该次恢复，防止把新局历史追加到旧局。

[桥接层](../packages/main/src/protocol/majsoul/bridge.ts)在处理最后一个原始动作之前记录已生成的事件数 `historyLength`。例如已有 20 个事件，最后一条动作产生 `ankan` 和 `dora`，引擎消费完 22 个事件后才决定是否抢杠。末条动作损坏或不产生事件时，全部事件只用于恢复状态。

[EngineService](../packages/main/src/services/engine/engine-service.ts) 按帧串行处理。断线、停止或新游戏握手会取消上一会话正在推理和排队的工作。宝牌指示牌更新不关闭摸牌或鸣牌的响应窗口。上传到 `/v3/react` 的请求以待决策事件结尾，原始历史仍保留事件顺序。在线结果的概率按动作匹配，缺少概率时 HUD 仍显示动作，省略置信度环。

## 规则与引擎

- 普通对局中宣言牌放铳会取消立直。修罗之战优先读取结算里的 `liqi`。缺少该字段时按宣言者结算后点数判断，负分视为未成立，0 至 999 点可能已经扣过供托，保留立直限制。本家和牌后停止推荐，直到下一局。
- 桥接层只负责拆分配牌。[RoundState](../packages/main/src/services/engine/round-state.ts) 用 [HandLedger](../packages/main/src/shared/hand-ledger.ts) 维护本家手牌，摸牌立即入手。暗杠、加杠和拔北只扣除实际消耗的牌，岭上摸牌不会覆盖之前摸到的牌。抢北以拔北者为荣和目标，即使对手的摸牌不可见。
- 房规 `disableAngangGuoshi` 决定是否允许国士抢暗杠。TS 将该开关传入原生引擎，重置时沿用。自 `riichienv-core 0.4.12` 起，回放层已处理抢杠、抢北及和牌后的绝对点数。项目保留暗杠振听过滤、抢北观测修正及修罗之战继续对局的处理。变更引擎或依赖时，运行[规则回归](../packages/rust_engine/tests/claims.rs)、[模型数值测试](../packages/rust_engine/tests/parity.rs)和[实战决策回归](../packages/main/test/integration/decision-baseline.test.ts)。

## 描述符如何更新

`assets/liqi.json` 定义 protobuf 消息、字段和服务方法；`assets/liqi.meta.json` 记录对应的客户端构建和提取统计。提取器读取在用 Unity 客户端的 Lua 消息定义与 `proto_config.bytes` 服务表，解析字段类型、生成 protobuf.js 描述符并验证必要消息。更新描述符能识别新增字段；赋予新动作牌桌语义仍需在桥接层实现。[提取入口](../packages/main/src/protocol/bootstrap/bootstrap.ts) · [设置面板更新服务](../packages/main/src/services/protocol-updater.ts)

| 用途                               | 在仓库根目录运行                                     |
| ---------------------------------- | ---------------------------------------------------- |
| 从当前客户端刷新                   | `npx tsx scripts/extract-liqi.ts`                    |
| 只比较，存在差异时非零退出         | `npx tsx scripts/extract-liqi.ts --check`            |
| 从本地 `Protol/*.lua` 与服务表重建 | `npx tsx scripts/extract-liqi.ts --from-raw tmp/raw` |

设置面板复用同一提取流程，并让运行中的桥接层重新加载描述符。[Auto Liqi](../.github/workflows/auto-liqi.yml) 每天按 UTC 时间 00:00 检查 `master`，也支持手动运行和 `update_available` 仓库事件。

当 `assets/liqi.json` 相对 `master` 有变化时，工作流通过 `peter-evans/create-pull-request` 将描述符和 `assets/liqi.meta.json` 提交到 `auto/liqi-<客户端版本>`，创建或更新指向 `master` 的 PR，并添加 `automation` 和 `majsoul` 标签。仓库需要允许 GitHub Actions 使用 `GITHUB_TOKEN` 创建 PR。
