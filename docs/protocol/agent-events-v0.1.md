# Mochi Agent 事件协议规范 v0.1

| 字段     | 值                                                                                    |
| -------- | ------------------------------------------------------------------------------------- |
| 协议版本 | `0.1`                                                                                 |
| 状态     | **冻结（M0 基线）** —— 变更须走本文档 §9 兼容性流程                                   |
| 传输层   | 本地 WebSocket（`ws://127.0.0.1:<port>/ws`），JSON 文本帧                             |
| 事实源   | 前端：`packages/protocol/src/index.ts`；后端镜像：`server/src/mochi_server/events.py` |
| 黄金样例 | `packages/protocol/testdata/turn-with-tool-call.jsonl`                                |

## 1. 设计原则

1. **参考 AG-UI 事件模型，不直接绑定其传输实现。** 业界流式 Agent 协议的事实模式是
   start/delta/end 三阶段生命周期（AG-UI 的 Start-Content-End、Vercel AI SDK 的
   text-start/delta/end 均属此模式）。本协议沿用该模式命名事件，便于未来与 AG-UI
   生态互通或切换。
2. **Mochi 特有语义用独立事件表达**：`thinking.*`（思考动画）与 `emotion`（情绪表情）
   是角色表现力的核心输入，不做任何隐式约定。
3. **客户端必须忽略未知 `type`**（前向兼容的基石，见 §9）。
4. **错误必须可读**：一切错误走 `ErrorPayload`，禁止向前端裸露堆栈（功能清单 6.7）。
5. **角色状态由服务端驱动**：前端动画状态机只消费 `state.change`，不自行推断，
   保证「Agent 状态 → 角色表现」单一映射链路（功能清单 2.2）。

## 2. 连接与握手

```
桌面壳                          sidecar
  │  ws connect /ws               │
  ├──────────────────────────────▶│
  │  hello {versions:["0.1"],…}   │
  ├──────────────────────────────▶│
  │  hello_ack {version:"0.1",…}  │   ← 版本协商成功，连接就绪
  │◀──────────────────────────────┤
```

- 连接建立后，**客户端必须先发 `hello`**，声明支持的协议版本列表（按偏好降序）。
- 服务端选择双方都支持的最高版本回 `hello_ack`；若无交集，回 `hello_error`
  （`code: ERR_VERSION_MISMATCH`）并关闭连接。
- 握手完成前，服务端应拒绝处理其他命令（`ping` 除外）。

## 3. 通用信封（Envelope）

所有帧共享统一外层结构，**字段名一律 camelCase**：

```jsonc
{
  "v": "0.1",              // 协议版本，固定值
  "type": "text.delta",    // 命令/事件类型（§4、§5 的枚举值）
  "id": "uuid-v4",         // 本条消息唯一 ID
  "ts": 1754179200000,     // 发送方毫秒时间戳
  "data": { ... }          // 负载，结构由 type 决定
}
```

服务端事件中与某次对话回合相关的，`data` 内携带 `runId`。

## 4. 客户端 → 服务端：命令

| type               | 说明                                                        | data 字段                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hello`            | 握手                                                        | `versions: string[]`，`client: {name, version}`                                                                                                                                             |
| `ping`             | 保活/RTT                                                    | `token?: string`（原样回传）                                                                                                                                                                |
| `chat.send`        | 发起对话回合                                                | `runId`（客户端生成 UUID），`sessionId`，`text`，`attachments?`，`bodyState?`（可选具身状态快照：activity/mood/energy/refusing/relationTier/projectSummary?/recentEvents?/offlineSummary?） |
| `chat.cancel`      | 取消生成，丢弃后续输出                                      | `runId`                                                                                                                                                                                     |
| `chat.interrupt`   | 打断播报（停 TTS/展示，保留已生成内容；语音 barge-in 场景） | `runId`                                                                                                                                                                                     |
| `tool.confirm`     | 危险工具确认（功能清单 6.5，M1-S4）                         | `runId`，`toolCallId`，`decision: allow \| deny`，`remember?: boolean`                                                                                                                      |
| `companion.signal` | 陪伴信号上报（M-D，调研报告 §8.2）                          | 见下方说明                                                                                                                                                                                  |

`chat.cancel` 与 `chat.interrupt` 的语义区别（功能清单 4.2 / 5.3）：

- **cancel**：用户点了「停止生成」→ 服务端终止推理，回合以 `reason: "cancelled"` 结束。
- **interrupt**：用户开口插话 → 停止播报但回合内容保留，随后可接新的 `chat.send`。

`tool.confirm` 的语义（功能清单 6.5 危险操作强确认）：

- 服务端在执行 dangerous 工具前**暂停回合**，先发 `tool.call.start`
  （携带 `requiresConfirmation: true`）等待用户裁决，客户端回发本命令。
- `allow` → 恢复执行该工具；`remember: true` 表示「总是允许」，工具名入
  `[tools]` 白名单（config.toml），此后不再询问。
- `deny` → 该调用以 `tool.call.end(status: "denied")` 收口，拒绝事实回灌
  模型自行善后（换方案或向用户解释）。

#### companion.signal 负载（M-D）

信号只描述事实，不直接命令角色「说某句话」；是否开口由服务端注意力引擎
经打扰门控（调研报告 §8.6）决定。信号源在两端（前端：idle/触摸；服务端：工具事件），
统一汇聚到服务端。

| 字段         | 类型               | 说明                                                                                                                                                                                          |
| ------------ | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signalId`   | `string`           | 客户端生成的去重 id                                                                                                                                                                           |
| `kind`       | `SIGNAL_KINDS`     | `touch \| drag \| message \| tool_started \| tool_finished \| tool_failed \| tool_needs_user \| idle \| focus_session \| focus_guard \| commitment_due \| context_summary \| intent_response` |
| `occurredAt` | `number`           | 信号发生时刻（epoch ms）                                                                                                                                                                      |
| `salience`   | `0 \| 1 \| 2 \| 3` | 显著性（弱/普通/强，调研报告 §4.2）                                                                                                                                                           |
| `dedupeKey?` | `string`           | 同主题合并/冷却键（如 `tool:bash`）                                                                                                                                                           |
| `notBefore?` | `number`           | 最早允许处理时刻（epoch ms）；引擎不早于此触发                                                                                                                                                |
| `expiresAt?` | `number`           | 过期时刻；过期信号无声丢弃                                                                                                                                                                    |
| `payload`    | `object`           | kind 相关事实载荷（如工具失败次数、连续活跃时长）                                                                                                                                             |

`focus_guard` 的载荷只包含 `{ active: boolean }`。客户端仅在安静状态变化或重连时同步，信号不含应用标识、按键次数或窗口信息。服务端丢弃挂起和新到的自主搭话，保留用户指定的提醒。解除后不补发。无效载荷忽略。

`kind: "intent_response"` 为 ask_intent 快速操作的回传：
`payload: { intentId, decision: "later" \| "dismiss" \| "now" }`
（稍后 → snooze；不用提醒 → 该主题冷却；不用作 user message，不进会话历史）。

共享夹具 `packages/protocol/testdata/companion-signal.json`。

## 5. 服务端 → 客户端：事件

### 5.1 连接管理

| type          | data                                             |
| ------------- | ------------------------------------------------ |
| `hello_ack`   | `version`（协商结果），`server: {name, version}` |
| `hello_error` | `error: ErrorPayload`                            |
| `pong`        | `token?`                                         |

### 5.2 回合生命周期（Lifecycle）

| type           | data                        | 说明                                                       |
| -------------- | --------------------------- | ---------------------------------------------------------- |
| `run.started`  | `runId`，`sessionId`        | 回合开始，首个事件                                         |
| `run.finished` | `runId`，`reason`，`usage?` | 回合结束，末个事件                                         |
| `run.error`    | `runId`，`error`            | 回合级错误（其后仍应有 `run.finished`，`reason: "error"`） |

`reason ∈ complete | cancelled | interrupted | error`。

M-D 起两字段可选：`source?: "user" \| "proactive"`（缺省 user；proactive =
主动发起，无用户输入）、`intentId?: string`（proactive 时关联
`companion.intent.intentId`）。

### 5.3 文本流（Text）—— start/delta/end 生命周期

| type         | data                                      |
| ------------ | ----------------------------------------- |
| `text.start` | `runId`，`messageId`，`role: "assistant"` |
| `text.delta` | `runId`，`messageId`，`delta: string`     |
| `text.end`   | `runId`，`messageId`，`fullText: string`  |

前端在 `text.start`→`text.end` 期间驱动角色「说话」状态与嘴部动画（功能清单 2.3）。

M-D 起三帧可选 `source?: "user" \| "proactive"`（缺省 user，§8 决策点 4 已定：
主动消息复用现有 text 事件族 + source 字段，不新增事件）。

### 5.4 思考流（Thinking）—— Mochi 扩展

| type             | data                                  |
| ---------------- | ------------------------------------- |
| `thinking.start` | `runId`，`messageId`                  |
| `thinking.delta` | `runId`，`messageId`，`delta: string` |
| `thinking.end`   | `runId`，`messageId`                  |

对应 AG-UI 概念中的 Custom Event。用于展示推理过程并驱动「思考」动画；
UI 可选择折叠展示，但动画状态必须响应。

### 5.5 工具调用（Tool）

| type              | data                                                                            |
| ----------------- | ------------------------------------------------------------------------------- |
| `tool.call.start` | `runId`，`toolCallId`，`name`，`args: object`，`requiresConfirmation?: boolean` |
| `tool.call.end`   | `runId`，`toolCallId`，`status`，`result?`，`error?`                            |

`status ∈ success | error | denied`。`denied` 表示用户在危险操作确认框中拒绝
（功能清单 6.5）。工具执行期间服务端应发送 `state.change → working`。
`requiresConfirmation: true`（M1-S4 新增，缺省 false）表示该调用为 dangerous
工具且不在「总是允许」白名单内——服务端暂停等待 `tool.confirm`，客户端应
弹出确认框而非视作已在执行。

### 5.6 角色表现（Mochi 扩展）

| type            | data                                  | 说明                                |
| --------------- | ------------------------------------- | ----------------------------------- |
| `emotion`       | `runId?`，`emotion`，`intensity: 0~1` | 情绪标签 → 表情映射（功能清单 2.5） |
| `state.change`  | `state`                               | 动画状态机切换（功能清单 2.2）      |
| `character.cue` | `CharacterCueData`（见下）            | 表演节拍（M-C，调研报告 §8.3）      |

枚举定义：

```text
emotion ∈ neutral | happy | sad | confused | surprised | embarrassed | angry
state   ∈ idle | talking | thinking | working | error | sleeping
```

#### character.cue 负载（M-C）

一次回答中的单个表演节拍；与 `text.*` 同一 run 内关联，语音可用时与 TTS 分句对齐。
控制信息不进气泡、不进 TTS。资产动作只允许 agentSelectable 动作 id（§11）。
另可下发独立的 `channels.pose`，它不查找资源或选择动作 id。旧客户端可忽略这个可选字段。

**上身目标姿态**：仅启用表演标记的普通回复可用，每条回复最多一个。模型在对应句前输出
`[[cue:pose:1600,4,0,14,4,0,35]]`，后端解析为以下通道，数字顺序与示例一致：

```json
{
  "pose": {
    "durationMs": 1600,
    "pitch": 4,
    "yaw": 0,
    "tilt": 14,
    "lean": 4,
    "leftArm": 0,
    "rightArm": 35
  }
}
```

七个字段均为必填整数。动作总长 1000–2400ms；以当前基础姿态为零位，头部俯仰 ±15°、
转头 ±25°、歪头 ±20°、躯干侧倾 ±8°，左右上臂各外展 0–55°。前后端分别验证；
越界整段丢弃，不执行部分参数。不允许根骨平移、窗口位移、自由指定关节或执行代码。
客户端在前 40% 时间平滑进入，中间 20% 保持，最后 40% 回到当时的基础动作；
姿态使用 body 调度槽，若同一条同时含 body 和 pose，优先使用 body。沿用回复的分句、过期和取消规则。

```jsonc
{
  "cueId": "c-1a2b3c4d5e6f",
  "runId": "r-8f4e3d2c1b0a", // 可选；关联回合
  "messageId": "m-7a6b5c4d3e2f", // 可选；关联回答文本
  "source": "reply", // reflex | reply | system | proactive
  "channels": {
    // face / body / pose，其余预留
    "face": { "emotion": "happy", "intensity": 0.75 }, // emotion ∈ §5.6 枚举
    "body": { "actionId": "comfort" }, // actionId ∈ §11 词表
  },
  "sync": "sentence_boundary", // immediate | speech_start | sentence_boundary | speech_end
  "sentenceIndex": 2, // 1-based；sentence_boundary 时必填
  "priority": 45, // 0~100；服务端定值，模型不可指定
  "interruptPolicy": "replace", // replace | queue | ignore
  "ttlMs": 15000, // 自信封 ts 起算；过期不补演
}
```

约束：

- **文字时序**：关闭、静音、未配置语音或语音失败时，`speech_start` 随正文出现，
  `sentence_boundary` 随对应句子可见，`speech_end` 随文字生成完成；末尾／纯动作节拍在
  文字完成时收口。语音准备超过 4 秒可先使用文字时序，同回合迟到音频不重复已演节拍。
  正常 `run.finished` 不取消已接收节拍；取消、错误、新回合和会话切换会清理旧表演。
- **不补演**：客户端在 `run.finished` 后到达、或信封 `ts + ttlMs` 已过的 cue 直接丢弃；
- **互斥**：同一 run 内 `source: "reply"` 的 cue 与 `emotion` 事件互斥——
  收到过 reply cue 的 run，迟到 emotion 分类不覆盖（§5.6 emotion 降级为兑底）；
- `reflex` 来源的 cue 由客户端本地产生，不经协议传输；`proactive` 为 M-D 预留。

### 5.7 主动陪伴（M-D）

#### companion.intent 负载

注意力引擎（服务端）经打扰门控后产出 speak/ask 意图（silent/action_intent 不出事件）；
正文由 LangGraph 措辞后经 `text.*`（`source: "proactive"`）送达，
`run.started.source: "proactive"` + `intentId` 与本事件关联；
ask 的快速操作经 `companion.signal(kind: "intent_response")` 回传。

| 字段           | 类型                          | 说明                                                                    |
| -------------- | ----------------------------- | ----------------------------------------------------------------------- |
| `intentId`     | `string`                      | 意图 id；后续 proactive `run.started.intentId` 同名关联                 |
| `autonomous?`  | `boolean`                     | 仅自主搭话为 true。缺省为 false，专注时保留约定提醒、「稍后」与任务反馈 |
| `action`       | `"speak" \| "ask"`            | silent/action_intent 不出事件                                           |
| `kind`         | `SIGNAL_KINDS`                | 触发信号 kind                                                           |
| `quickReplies` | `Array<"later" \| "dismiss">` | ask 的快速操作按钮；空 = 无                                             |
| `expiresAt?`   | `number`                      | 无声过期时刻：过期后前端移除提示，不残留 UI                             |

共享夹具 `packages/protocol/testdata/companion-intent.json`；
proactive 回合序列夹具 `packages/protocol/testdata/sequences/proactive-turn.jsonl`。

## 6. ErrorPayload 结构

```jsonc
{
  "code": "ERR_MODEL_AUTH", // §7 标准错误码，或扩展自定义码
  "message": "模型密钥无效，请检查设置", // 用户可读文案
  "retryable": false,
  "hint": "打开 设置 → 模型 重新填写 Key", // 可选排查建议
}
```

## 7. 标准错误码

| code                    | 含义                                   | retryable 建议 |
| ----------------------- | -------------------------------------- | -------------- |
| `ERR_VERSION_MISMATCH`  | 协议版本不兼容                         | false          |
| `ERR_MODEL_AUTH`        | Key 无效/过期                          | false          |
| `ERR_MODEL_UNAVAILABLE` | 模型服务不可达（含 Ollama 未启动）     | true           |
| `ERR_MODEL_RATE_LIMIT`  | 限流                                   | true           |
| `ERR_MODEL_QUOTA`       | 账户余额/配额不足（如兼容端点 402）    | false          |
| `ERR_NETWORK`           | 一般网络错误                           | true           |
| `ERR_CONTEXT_OVERFLOW`  | 上下文超限（应自动摘要，兜底才报此错） | false          |
| `ERR_TOOL_DENIED`       | 用户拒绝危险操作授权                   | false          |
| `ERR_TOOL_FAILED`       | 工具执行失败                           | 视工具而定     |
| `ERR_CANCELLED`         | 用户取消                               | false          |
| `ERR_INTERNAL`          | 未分类内部错误                         | false          |

## 8. 典型时序

### 8.1 普通回合（含工具调用）

见黄金样例 `packages/protocol/testdata/turn-with-tool-call.jsonl`：

```text
hello → hello_ack
chat.send
  run.started → state.change(thinking)
  thinking.start/delta/end
  state.change(working) → tool.call.start → tool.call.end
  state.change(talking) → emotion(happy)
  text.start → text.delta… → text.end
  state.change(idle)
run.finished(complete)
```

### 8.2 取消回合

```text
chat.send → run.started → text.start → text.delta…
chat.cancel
run.finished(reason: "cancelled")   ← 已输出的 delta 前端保留展示
```

## 9. 兼容性规则

1. `0.x` 阶段：**新增事件/字段**随时允许（客户端必须忽略未知 type、容忍未知字段）。
2. `0.x` 阶段：**删除或修改既有语义**须升 minor（0.1 → 0.2），并在本文档追加变更记录；
   服务端应至少同时兼容上一个 minor 版本一个发布周期。
3. 握手协商是兼容性的执行点：桌面壳与 sidecar 可能因自动更新短暂不同步（功能清单 1.7），
   `hello` 携带版本列表即为该场景设计。
4. M1 GA 时评估冻结为 `1.0`，此后遵循严格 SemVer。

## 10. 范围外（本版本不定义）

- 配置读写 RPC（HTTP 端点，见 `docs/specs/config-format.md`）
- 多会话并发的 run 调度策略（M1）
- 语音流（ASR 音频上行 / TTS 音频下行走独立通道，M1 另行规范）

## 11. 语义动作注册表（M-A，共享词表）

> 严格说不是事件，而是后续协议扩展（`character.cue`）与 skin manifest `actions` 字段
> 共用的白名单词表；因双端镜像与黄金夹具机制与本协议一致，登记于此。

- **`SEMANTIC_ACTIONS`**（12 个，snake_case）：`idle_neutral` / `look_around` / `think` /
  `listen` / `wave` / `nod` / `shake_head` / `celebrate` / `comfort` / `surprised` /
  `stretch` / `doze`；
- **`ACTION_CHANNELS`**：`face` / `body` / `locomotion` / `voice` / `effect`
  （首版 face/body/effect 可执行，其余预留）；
- **`LOCOMOTION_ACTIONS`**：当前无内置位置／姿态指令，动作白名单与展示名注册表为空。
  `locomotion` 通道、括号指示解析分支、`character.cue` 传递及前端消费流程继续保留；
  未注册指令不触发。默认居中与自动回位使用内部状态，不占用动作 id。
  后续新增此类动作时，同步注册双端白名单、展示名、触发词和前端姿态目标，并更新共享夹具。
- 共享夹具 `packages/protocol/testdata/semantic-actions.json`，双端测试各自校验常量与夹具一致
  （TS：`packages/protocol/test/constants.test.ts`；Python：`server/tests/test_protocol_golden.py`）；
- 白名单铁律：模型永远只能选择皮肤声明为 `agentSelectable: true` 的动作 id；
  皮肤未实现的动作沿 fallback 链降级，链走死落 `idle_neutral`。

## 变更记录

| 版本 | 日期       | 变更                                                                                                                                                                                                                                                                      |
| ---- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.1  | 2026-08-03 | 初版冻结：信封、握手、5 类命令、16 类事件、错误码表                                                                                                                                                                                                                       |
| 0.1  | 2026-08-03 | 类型收窄（线上格式不变）：`usage`/`client`/`server` 结构化为 UsageInfo/ClientInfo/ServerInfo；`tool.call.start` 的 `args` 双端必填                                                                                                                                        |
| 0.1  | 2026-08-18 | additive（§9.1，功能清单 6.5）：新增客户端命令 `tool.confirm`（第 6 类）；`tool.call.start` 增可选字段 `requiresConfirmation`                                                                                                                                             |
| 0.1  | 2026-08-06 | 错误码表新增 `ERR_MODEL_QUOTA`（账户余额/配额不足）                                                                                                                                                                                                                       |
| 0.1  | 2026-09-27 | additive（§9.1，M-A）：新增 §11 语义动作注册表（`SEMANTIC_ACTIONS` 12 项 + `ACTION_CHANNELS`），无新事件/字段                                                                                                                                                             |
| 0.1  | 2026-09-28 | additive（§9.1，M-C）：新增事件 `character.cue`（§5.6），枚举 `CUE_SOURCES`/`CUE_SYNC`/`CUE_INTERRUPT_POLICIES`，夹具 `testdata/character-cue.json`                                                                                                                       |
| 0.1  | 2026-09-28 | additive（§9.1，M-D）：新增命令 `companion.signal`（§4）、事件 `companion.intent`（§5.6）；`run.started` 增可选 `source`/`intentId`，`text.*` 增可选 `source`（缺省 user，零破坏）；夹具 `companion-signal.json`/`companion-intent.json`/`sequences/proactive-turn.jsonl` |
