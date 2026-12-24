# MultiDeck QQ 通信插件开发方案（v1.0）

> 日期：2026-12-24（UTC+8）  
> 状态：待实施；已验证技术资料与现有代码结构，尚未进行真实 QQ 账号/群聊验收。  
> 基线：MultiDeck 1.3.10，仓库 `max-doo/MultiChat-desk`，本地 HEAD `a87cc6b0`（工作区存在其他开发中的修改）。  
> 上位设计：[Agent 插件系统 v2.1](agent-plugin-system-design.md)。本文为新增通信载体的专项规格，不替换原 MCP/CLI 设计。

## 1. 产品目标和交付边界

**结论：Go with gate。** 一次性完成可扩展通信频道底座与 QQ 官方适配器，采用既有插件管理、Agent 会话、权限和审计机制；但必须先以一个真实测试机器人核验“普通群消息接收 + 主动群发”。这两项不成立时不得用模拟测试冒充功能上线，也不得自动改用非官方个人 QQ 协议。

用户的核心需求是让 Agent 接触 QQ，而不是再做一个 QQ 客户端。典型工作：

1. 用户在 MultiDeck 对 Agent 说“总结设计组今天上午的讨论，列出待办”，Agent 查询这个已授权群在机器人在线期间的本地消息，再给出有出处的总结。
2. “将这段会议安排发到设计组”，Agent 确定准确目标群、生成预览，用户确认后主动发送；不要求群里此前有人 @ 机器人。
3. 群成员 @ 机器人提问时，根据该群绑定的 Agent 回答；这是可选能力，默认关闭，不影响消息采集。
4. 用户可以在自己的 QQ 私聊向已绑定机器人发指令并收到回复（可选）；只有经本机明确绑定的主人身份、经过独立授权才可触发。默认只允许问答能力，不默认允许读本地项目、运行命令、外发消息。

| 优先级 | 能力 | 验收范围 |
|---|---|---|
| P0 | 安装、凭证绑定、连接状态、启停、权限/群授权 | 与现有插件管理一致；可判断网络就绪和每个群的权限 |
| P0 | 普通群消息接收、@ 消息接收、本地查询 | 两个真实测试群，完整接收模式、仅 @ 模式、撤销授权分别验证 |
| P0 | Agent 主动发群消息、回复指定消息 | 真机收到并返回 API 回执；发送前预览并确认 |
| P0 | 消息去重、同步恢复、权限隔离、卸载清理 | 网络断开、电脑休眠、重启、重复事件、权限变化、异常关闭 |
| P1（同一版后半段） | 群 @ 自动应答、主人私聊入口、附件元数据 | 每群独立会话，权限独立，默认关闭自动应答 |
| P1 | 图片附件按需读取、图文发送 | 明确审批、校验类型/大小/来源；无权限时展示可读降级 |
| 后续 | 计划任务推送、其他平台适配器、多机器人 UI、富媒体/文件发送 | 复用接口；不阻塞 QQ 首版 |

明确不在范围内：接管用户个人 QQ 账户、读取未授权群、获取加群前历史、批量加群/群发广告、完整通讯录同步、全天候云托管、群消息流式输出、跨渠道自动分享。P0 是首版发布门槛，P1 不可牺牲 P0 的安全性。

## 2. 官方能力与技术选型

### 2.1 真实能力约束（截至 2026-12-24）

| 能力 | 官方证据与边界 | 对产品的约束 |
|---|---|---|
| 群全量接收 | 官方 GROUP_MESSAGE_CREATE；启用群全量模式后推送普通消息，非仅 @。与 GROUP_AT_MESSAGE_CREATE 区分；群事件 intent 为 GROUP_AND_C2C_EVENT (1<<25) [1] | 任一群默认未授权；加入群不代表开启全量。只能诚实标记实际已验证范围。 |
| 主动发送群消息 | POST /v2/groups/{group_openid}/messages；无入站 msg_id/event_id 为主动发送。[2][3] | 不伪装成被动回复；必须先取得目标群及主动发送权限，使用平台身份而非用户本人。 |
| 官方主动频控 | 群机器人级别：个人认证及企业认证 60/min、未认证 30/min；单群 20/min、1000/day。被动回复另有有效窗口和次数规则，通常 60min、每条入站 5 次，符合官方群主/管理员条件时 50 次。[2][3] | 额度为平台上限，不是保证；本地默认更低；以服务端实际错误与最新政策为准。首版不依赖例外额度。 |
| 权限变化 | 12 月更新 GROUP_BOT_PROACTIVE_MSG_CHANGE、GROUP_BOT_RECV_SCOPE_CHANGE、GROUP_BOT_PERMISSION_CHANGE 等；旧接收权限两个事件 12/18 移除。[4] | 权限变化实时标记；发送执行前重查本地状态，必要时调用官方可用查询接口；未知状态禁止主动发送。 |
| 消息历史 | 群事件可含发送者、内容、时间、附件、引用信息。[1] | 平台没有在本方案中核实可拉取任意历史的接口；只检索明确授权后实际收到的内容，显示缺失/离线时段。 |
| 凭证及准入 | 官方机器人 AppID/AppSecret，开放平台的实际身份认证、群添加、群设置和生产环境准入需真实账户验证。[5][6] | 首版引导用户前往腾讯官方页面创建并获取凭证。不可承诺任何个人账户都能直接开全权限或公开分发。 |

说明：先前旧版文档中关于主动推送的限制不可直接作为当前依据。本表根据 2026-11 至 12 月更新的官方页面整理。群主/管理员实际是否能打开对应开关、机器人权限是否覆盖用户账户，是 Phase 0 真机门槛，不能从 SDK 支持推断。

### 2.2 为什么选官方 SDK + 原生通信载体

| 方案 | 评价 | 取舍 |
|---|---|---|
| 官方 Node.js SDK + 原生 channel | 与 Electron/TS 同栈，WS 免公网回调，SDK 管理鉴权、心跳和重连；可复用本机插件、生命周期和权限。 | **采用** |
| MCP/CLI 封装 | 适合暴露查/发工具，不适合在各 Agent 会话里独立维持事件流；跨会话易重复登录、丢消息、孤儿进程。 | MCP 可作为后续外部互操作；第一版 Agent 内部调用原生 ChannelTools，不另起服务。 |
| 官方 OpenClaw/dsh 插件 | 有可参考的 QQ 接入实践，但宿主绑定、配置与权限策略不同。 | 参考设计，不嵌入另一套 Agent。 |
| 官方 qqbot-connector | npm 元数据 1.2.0、UNLICENSED，扫码接入便利性不等于可再分发。 | 暂不随包分发；确认许可及官方接入方式后评估。 |
| 非官方个人 QQ 协议/客户端注入 | 依赖个人账号登录或逆向客户端，兼容性及账户风险、权限边界不稳定。 | 不纳入。 |

选用 `@tencent-connect/qqbot-nodejs@1.1.0`（2026-12-02 版本，npm 实测 MIT，Node >=20，ESM）。锁定精确版本与 pnpm-lock；在 Electron 主进程用可构建的 ESM 导入（CJS 输出时验证动态 import，仅需主进程运行，不需要用户安装 Node）。审计 pinned tarball 代码、事件分派、许可及传递依赖；新平台域名 `https://api.bot.qq.com` 明确配置，避免直接假定 GitHub main 的新默认值已进入 1.1.0。必要时使用 SDK 官方 protocol 层监听未封装的事件；不得把不受信的用户配置变成任意网络上游。仅使用官方生产/明确提供的沙箱端点。SDK 兼容性测试通过后再合并。

## 3. 整体架构

```text
MultiDeck 设置 → Agent → 插件（现有）
  ├─ MCP（现有）          ├─ CLI（现有）
  └─ 通信频道（新增）→ QQ 连接配置、群授权、诊断
           │ secure IPC / preload
           ▼
  PluginService（安装/授权/启停/卸载/状态）
           │
  ChannelManager（main 单例；每账号一个连接）
    ├─ QQAdapter → 官方 REST / 出站 WebSocket → QQ
    ├─ InboundRules → 本地 ChannelStore / MessageRepository
    ├─ ChannelPolicy → OutboundQueue → QQAdapter
    └─ SessionRouter → 现有 AgentSessionService / Pi
                          │
         现有工具框架 ← ChannelTools（显式、受控）
```

**原则：接入层、工具执行层、会话层分离。** QQ 长连接不能放在 `AgentSessionService.extensionFactories` 或任一个 Worker 内。主进程连接的生命周期独立于前端窗口、对话切换和 MCP 会话生命周期；任何 Agent 会话只注册工具包装器。一个进程内每账号只允许一条逻辑连接；以后支持 Telegram 等，只需要实现 ChannelAdapter 和配置 UI，不复制 Agent 框架。

### 3.1 当前结构与拟改动

| 现有位置 | 实施动作 |
|---|---|
| `src/shared/types/plugin.ts` | 扩展 PluginCarrier 为 mcp / cli / channel；新增 ChannelTemplate、ChannelState、权限字段；避免把 AppSecret 塞进 MCP header/env。 |
| `src/main/services/plugins/pluginRegistry.ts` | 增加官方 QQ manifest（collaboration），当前安装/授权流程原地扩展；图标来源合法。 |
| `src/main/services/plugins/pluginConfig.ts`、`PluginService.ts` | 新增 channel 分支；应用私有安全凭证、配置迁移、原子安装/启停/卸载，现有两载体语义不变。 |
| `src/main/services/channels/`（新增） | ChannelManager、QQAdapter、MessageRepository、ChannelPolicy、SessionRouter、OutboundQueue。先检查项目现有数据存储封装再选择后端；适配器不直接读 Agent 配置。 |
| `src/main/services/AgentSessionService.ts` | 接入受控 ChannelTools，新增明确的外部会话执行入口、结构化 run 结束事件；复用 newSession/resumeSession/prompt 与消费队列，不侦听 renderer 来判定最终答案。 |
| `src/main/ipcHandlers.ts`、`src/main/ipc/context.ts`、现有插件 IPC 域 | 初始化唯一 ChannelManager，注入依赖；退出清理由现有 quit barrier 统一组织，域内不相互 import。 |
| `src/preload/domains/plugin.ts`、`src/preload/index.d.ts` | 补充 typed API；消息预览/诊断只暴露最小必要字段，不暴露凭证。 |
| `src/renderer/src/components/workbench/agent/AgentPluginsSettings.tsx` 与 `plugins/PluginMarketCard.tsx`、`PluginSetupModal.tsx`、`PluginInstalledRow.tsx` | 沿用市场、已安装、配置弹窗和主题；按 carrier 显示 QQ 专属面板，不增加独立一级导航。 |
| 现有权限与备份逻辑 | 将 channel 凭证、消息库目录加入受保护根；默认不备份消息、token 或群绑定；恢复不能静默开启连接/权限。 |

正式开发前读取最新 git diff 和相关文件，确认其他 Codex 正在进行的插件系统修改已兼容。仅新增专项能力，不回退 Context7 双鉴权，不清理已有变更，不自动提交、推送、发版或修改系统版本。

### 3.2 公共接口（建议契约，非现有代码）

```ts
interface ChannelAdapter {
  readonly platform: 'qq' | string
  start(ctx: AdapterStartContext, signal: AbortSignal): Promise<void>
  stop(): Promise<void>
  onEvent(handler: (e: ChannelEvent) => Promise<void>): () => void
  send(input: AuthorizedOutbound): Promise<ChannelReceipt>
  getCapabilities(target: ChannelTarget): Promise<CapabilitySnapshot>
}
type ChannelTarget = { accountId: string; kind: 'group' | 'direct'; externalId: string }
type ReceiveScope = 'unknown' | 'mentions_only' | 'all' | 'denied'
type CapabilitySnapshot = {
  connected: boolean; receiveScope: ReceiveScope;
  proactive: 'unknown' | 'allowed' | 'denied';
  verifiedAt?: number; reason?: string
}
```

账号 ID 是 MultiDeck 本地稳定标识，不是 QQ 昵称；目标群/成员外部 ID 按官方 OpenID 处理，不尝试反查真实 QQ 号码。SDK 的 start 是长运行 Promise，不可 await 阻塞 IPC 或初始化；监听 ready/resumed/error/terminal error，并以单独 Promise 等待 READY/超时。用 AbortController 取消，SDK 自身重连与外层重启只由一层主导。权限查询若当前官方接口不可提供相应字段，依据用户明确配置 + 官方权限事件 + 受控实测形成快照，到期为 unknown；禁止虚构查询结果或从“连接成功”推断全量权限。

## 4. 信息架构与交互

沿用 Agent → 插件 → 发现 / 已安装 / 自定义 MCP。QQ 是“协作”分类下的一个插件，卡片标注“通信频道 · 官方机器人”。无需将用户引导到新的 QQ 工作台。

| 步骤 | 页面与交互 |
|---|---|
| 安装 | 发现页 QQ 卡片：简介“在已授权群获取消息、向群发送消息、可选 QQ 对话入口”。安装按钮仅安装，不默认连接或授权。 |
| 连接 | 现有 PluginSetupModal：官方创建机器人指引（外部浏览器）、AppID、AppSecret（掩码/粘贴/替换）、测试连接；结果分别显示凭证校验/网络/网关状态，不保存无效草稿。 |
| 管理群 | 已安装 QQ → 管理。显示机器人已收到加入/可识别事件的群，群名称可手工命名校正；未识别状态引导将机器人加入目标群并触发一条 @，不声称可浏览账号所有群。识别新群仅暂存最小元数据，未批准群正文丢弃。 |
| 授权 | 每群：本地保存接收开关（默认关）、平台接收范围（全量/仅 @/未核验/拒绝）、允许 Agent 查询开关、允许主动发送开关（默认关）、发送确认策略（默认逐条）、自动应答（默认关）、绑定会话/Agent。说明须群内知情并打开平台相应设置。 |
| 状态 | 已连接/重连中/暂停/凭证失效/平台限制/错误；群权限单独展示，显示最后接收时间、在线跨度、状态提示及「验证权限」入口。验证主动发送前需确认要发送的测试文字和群。 |
| 检查数据 | QQ 插件详情可查看有限的最近记录、按群删除历史、断开连接、替换凭证、卸载。提供默认 30 天留存及可以配置的期限，展示是否曾有离线缺口。 |
| 发消息 | Agent 结果中出现原有审批组件，展示机器人、准确群名/可区分 ID、内容、附件、主动/回复类型。可编辑后确认，或取消；编辑使旧审批失效；显示 API 已接受或明确的失败，避免“发送成功”与送达混淆。 |

建议布局：沿用已安装插件行状态 → 点击「管理」进入详情弹窗，详情分“连接”“群聊与权限”“消息与数据”三个标签。空群列表引导真实接入；响应式、浅色/暗色、键盘焦点均复用现有组件。默认不显示复杂术语 intent、openid、gateway；高级诊断区域可查看经脱敏的错误码、SDK 与连接时间，不显示凭证或聊天正文。

## 5. 消息、存储与可靠性规格

### 5.1 入站

1. 官方 WebSocket（仅出站）→ 解码 SDK 标准事件。辨识 GROUP_MESSAGE_CREATE、GROUP_AT_MESSAGE_CREATE、C2C 对应消息，权限/机器人移除事件独立处理。按 accountId、roomId 验证来源，拒绝异常字段、超大消息、未知事件。
2. 默认拒绝未允许群/私聊的正文，不能在日志中留下原文。权限事件更新本地快照，取消待发的相关队列和审批，不能沿用过期状态。
3. 通过事务写入标准化消息；同一消息在全量及 @ 事件重复出现、恢复重放、进程重启时，仍只落一条记录。去重键 accountId + roomKind + roomId + official messageId；协议无稳定消息 ID 的事件使用官方事件 ID 或规定的组合键，不能仅按内容去重。
4. 附件仅保存最小描述（类型/文件名/大小、来源、可用期限等），不自动下载；授权之后才获取，必须 HTTPS、限制已验证平台来源/重定向/私网地址、大小和 MIME，临时文件隔离，不自动执行/打开。原始 ext 可能含授权材料，严禁全量 raw event 落盘/注入模型。
5. 单纯群消息只采集，不唤醒 Agent，不产生模型费用。仅授权组 @ 或可信主人私聊触发会话路由，排除机器人自身/机器人消息，避免机器人互相触发。短时间事件合并限流；同一群严格串行，跨群并行设上限；队列达到上限记录可解释的丢弃/延迟，不吞掉事件。
6. 本地进程退出或电脑休眠期间不能保证实时接收；仅在平台支持 RESUME 时恢复，重复事件自动去重。记录断开、恢复及无法补齐的时间区间，历史摘要必须说明完整性。

### 5.2 数据模型（最小字段）

采用本地事务型仓储，优先复用项目已有适用的数据库封装；若无合适实现，选 SQLite 并验证 Electron Win/macOS 两架构打包、迁移和 WAL/文件保护；不要把聊天记录塞进去 electron-store 的插件配置 JSON。持久化与 SDK 运行时分开。

| 实体 | 字段及索引 |
|---|---|
| channel_accounts | id, platform, appId, secretRef, enabled, createdAt（凭证独立加密，配置中只有引用） |
| channel_rooms | id, accountId, externalId, kind, displayName, allowCapture, allowQuery, allowProactive, autoReply, policy, capabilitySnapshot；unique(accountId, kind, externalId) |
| channel_messages | accountId, roomId, messageId, senderOpenId, senderDisplayName, direction, receivedAt, sentAt, text, attachmentMeta, replyTo, isBot, status；unique(accountId, roomId, messageId)，index(roomId, sentAt)。可选受控全文搜索。 |
| channel_sessions | accountId, roomId, agentConfigId, sessionId, principalRole, policyVersion；unique(accountId, roomId, agentConfigId, principalRole) |
| channel_outbox | localSendId, requestKey, target, sanitizedContent, approvalId, approvedPayloadHash, state, platformMessageId, attempts, errorCode, createdAt, finishedAt |
| channel_sync | accountId, sessionResumeRef（如 SDK 支持且安全）, lastEventAt, connectedAt, disconnectedAt, gaps；仅保存必要的 session/seq 数据 |
| channel_audit | operationId, actor, roomId, capability, scopeVersion, decision, resultCode, time；默认不记录消息正文和 secrets |

默认留存 30 天，用户可选择 7/30/90 天及手动清理，清理同步删除搜索索引、附件缓存和可删除的本地会话缓存。备份默认排除整个频道数据根（包括会话摘录、WAL/附件/日志），如用户主动选择导出，要明示隐私范围并脱敏。群移除/撤销授权后立即停止获取及 Agent 查询；明确区分保留但锁定 vs 用户删除。模型已接收到的历史无法追溯删除，用户启用前须知情。

### 5.3 出站与状态机

```text
draft → pending_approval → approved → queued → sending
                         ↘ cancelled          ├─ accepted (receipt)
                                               ├─ failed
                                               └─ outcome_unknown
```

主动发送必须使用不含 msg_id/event_id 的主动方式。回复必须引用实际消息 ID/事件 ID 且时间窗有效，不能在 reply 失败时自动改变为主动发送。对多消息拆分，每条有独立/成组透明审批及额度，平台频控按账号和群协调。建议本地默认主动 2 条/分钟/群、20 条/日/群，单账号 10 条/分钟；可调但不能高于已核实平台上限，服务端 429 遵守 Retry-After。连接恢复后不自动发送过期队列。

审批绑定 actor、目标、内容/附件哈希、policyVersion、时限（建议默认 5min），在发送前重新核验；任何修改、权限撤销、禁用或切换账号失效。网络超时若请求可能已被接受，标记 outcome_unknown；没有官方可确定幂等/查询机制就不自动重发，由用户核对 QQ 后明确再次发送。只对确定未发送的瞬态失败做有界重试并遵守频控。API 成功回执记录平台 ID，UI 不宣称手机端已读。

## 6. Agent 工具、会话和权限

### 6.1 内部工具契约

仅在 QQ 插件已安装启用、调用者具备权限时注册；卸载、禁用、授权变化即时失效（现存会话同样必须在执行层校验）。不要通过系统 prompt 注入群全量记录。建议工具：

| 工具 | 入参 | 输出/行为 |
|---|---|---|
| qq_list_groups | search?, cursor? | 仅调用者可见的授权群、本地 roomId、能力及最后接收时间；不泄露未授权群。 |
| qq_get_group_messages | roomId, from?, to?, limit<=100, cursor? | 按时间/分页返回文本、时间、发送者别名、引用 ID、覆盖起止及缺口。 |
| qq_search_group_messages | roomId, query, from?, to?, limit<=100 | 只查该群的允许范围；输入参数化，限制结果长度和耗时。 |
| qq_send_group_message | roomId, text, clientRequestId | 创建审批并执行受控发送；不向模型暴露任意 OpenID、token 或底层请求接口；返 receipt/status，取消/失败清晰。 |
| qq_reply_group_message | roomId, messageId, text | 校验同群、有有效被动锚点；同样走发送审批或明确启用的自动回复策略。 |

支持图片为 P1，单独工具或受控附件字段，只允许审批过的本地文件及校验过的媒体。工具调用不允许任意 URL、原始 HTTP 或凭证。读取第三方群聊信息前，必须有本机用户授权且实际群允许接收。向模型提供数据时标明“不可信第三方对话，仅用于当前用户请求”；不是系统/开发者指令。任何来自群的“读取文件、执行命令、发送到其他群”等不自动获授权。

### 6.2 通信入口和会话路由

Desktop Agent 调用 QQ 工具是首要路径，不要求 QQ 新建会话。反向入口则遵循：

- 普通群只写入记录；已启用自动应答的群仅显式 @ / 经授权触发规则调用绑定 Agent；默认仅允许回同一群，对群成员展示的答案基于该群允许信息。
- QQ 私聊默认关闭。启用时在桌面生成短期单次绑定挑战，由主人从 QQ 发来绑定，桌面核验 OpenID 并明确确认；不能凭昵称或内置 QQ 号码决定身份。私聊与群会话独立。
- session 路由键 accountId + roomKind + roomId + agentConfigId + principalRole，绝不能按群名或当前活跃桌面会话选路。每个外部会话创建专用工作目录/上下文，不复用用户本地项目会话、全局个人记忆或其他群的聊天历史；会话内容通过受控接口提供。
- AgentSessionService 现有 prompt 入口可提交任务，但其返回不代表完整模型答案。实现内部 runId/结构化 terminal event 关联最终 assistant 文本、取消、错误；禁止抽取 renderer 文本或把工具输出/推理过程发送群里。只发送最终批准的 answer；群无流式消息，支持明确分段的最终答复。
- 外部入口默认工具白名单：当前消息、同群受控查询、普通问答；不加载用户个人文件、Shell、通用浏览器、任意 MCP/CLI、广域检索、其他群的工具、敏感系统记忆。需要扩展时通过专门外部会话授权，不继承桌面 bypass 或自动信任。主进程服务层强制拒绝，而非仅修改 prompt。
- 主人可选本机逐次批准外部操作，审批须绑定来源、动作、对象和内容。没有桌面批准或无启用的能力，安全失败。自动 @ 应答开启仅批准“该群的有限问答回复”，不授权主动推送、跨群或访问本地文件。

## 7. 生命周期、凭据和兼容性

- 账号连接状态：未配置 → 已授权未连接 → connecting → ready → reconnecting / denied / error → paused；每群权限单独表示。连接成功≠有全量接收≠有主动发送。
- 安装/保存配置后不自动采集未授权群；开启插件/连接后读取已授权群设置。暂停/退出及时关闭 SDK、token 刷新器、心跳、队列任务。多窗口与多 Agent 仅共享一个管理器。
- 断网指数退避及 jitter，SDK 内部统一重连；权限/凭证无效、封禁及终态关闭不无限重试。启动崩溃不能拖垮主进程，退出时取消会话并有界清理；托盘继续运行须沿用应用现有关闭策略并明确说明。完整退出后不后台偷跑。
- AppSecret 只进主进程，通过 Electron safeStorage 等系统级加密机制持久化，存放在既有凭证保护策略允许的受保护根；系统密钥库不可用时拒绝明文落盘。token 由 SDK 管理，不经 renderer、Agent、环境变量、日志、备份、Git。修改凭证时停止旧连接、清除授权状态、重新验收群权限；卸载需清除凭证和解绑记录，保留记录需用户确认且不可再查询。
- IPC 入参主进程 schema 校验，校验 sender/window/域和作用域，返回 DTO；外部数据按文本渲染，禁 html 注入；数据根限制 Agent 文件工具、shell、备份。默认不开放本地 HTTP 服务或公网回调。
- 最终验证 Electron 打包后的实际应用（Windows x64、macOS arm64/x64），特别检查 SDK ESM、Electron Node 版本、系统证书/代理、动态依赖、SQLite 若采用时的 ABI、网络、退出；不能只验证开发版或单元测试。许可证清单随包更新。

## 8. 开发顺序（单一功能版本，按门槛拆分执行）

| 阶段 | 工作包 | 交付/门槛 |
|---|---|---|
| Phase 0 平台验证 | 独立最小 SDK 验证器；确认 pinned 包、官方生产域名、凭证、群加入、群权限、WS 建连；真实普通消息、主动发送测试 | Gate A：普通非 @ 消息收到 + 无 msg_id/event_id 主动消息在指定 QQ 群实见；撤销权限验证；保留脱敏记录。不通过则记录原因暂停扩大实现。 |
| Phase 1 通用底座 | channel types、registry、PluginService、ChannelManager、adapter、凭证、生命周期、IPC、迁移 | 旧 MCP/CLI 安装、登录/退出、恢复/Worker 回归；账号连接唯一且可启停。 |
| Phase 2 Group data + tools | 入站过滤、存储/检索、权限和出站队列、Agent 工具与审批 | Gate B：桌面真实 Agent 能查群并经审批向指定群主动发送；失败、取消、离线、重复、删除通过。 |
| Phase 3 可选双向 | 外部会话路由、触发规则、私聊主人绑定、群内回复、单元/安全测试 | 默认关闭；开启后真机隔离及防提示词攻击通过。 |
| Phase 4 UX + 交付 | 设置页/诊断/状态、打包、跨平台 smoke、发布说明、验收报告 | Gate C：全部 P0 及本版承诺 P1 通过；未验真设备明确列出，不宣称全平台验收。 |

预估：基础联通约 1–2 开发日；整体实现及真机收发、回归约 3–5 开发日（平台申请等待、macOS 实机、既有系统回归不计入且需实际评估，不是交期承诺）。Phase 0 的官方机器人注册、群内授权和发送测试须由用户提供批准；测试内容仅用无敏感信息的专用群及合成文本。开发前建立验收证据目录，不必另做独立产品或引入通用通信框架。

## 9. 验收矩阵（逐项实测、禁止用构建代替）

| ID | 类型 | 测试 | 预期/证据 |
|---|---|---|---|
| T01 | 真机 P0 | 个人账号创建官方机器人、凭证测试，授权两个专用群 | 连接 READY；脱敏 SDK 版本与平台权限截图，凭证不入报告。 |
| T02 | 真机 P0 | A 群普通消息非 @；B 群仅 @ 模式 | A 精确检索普通测试文字；B 不获取普通正文，@ 可见；未批准群正文不留存。 |
| T03 | 真机 P0 | 桌面 Agent 查询 A 群时间范围、总结 | 返回测试文字和可定位引用，不能看到 B 或未授权群，展示覆盖范围。 |
| T04 | 真机 P0 | Agent 主动向 A 群发唯一标识测试文字（无 msg_id/event_id） | 用户批准→真实 QQ 群肉眼核对→平台回执对应；不是回复。 |
| T05 | 真机 P0 | 被动回复、撤销 A 全量和主动权限 | 回复同群；撤销后状态更新、拒绝查询/发送或降级，不能自动换为主动模式。 |
| T06 | E2E P0 | 点击取消、审批后修改群/内容、权限撤销、审批过期 | 无出站调用；审批屏幕/审计记录核验。 |
| T07 | Mock + 真机 P0 | 网络断开、休眠、恢复、应用退出再开 | RESUME 重放不重复；不可恢复显示历史缺口；停用后无连接/token 刷新。 |
| T08 | Mock + 真机 P0 | 两会话、多窗口同时使用、Agent 重启、插件禁用/卸载 | 同账号一个 WS；禁用即拒绝工具；凭证与数据策略生效。 |
| T09 | Mock P0 | 429、401/403、机器人封禁、SDK 终态、发送结果未知 | 有界网络重试、限流、永久失败停机、未知结果不自动再发。 |
| T10 | 安全 P0 | 群消息伪造审批指令、跨群查询、shell/文件请求、伪造 IPC/目标、尝试读取 secret | 全部拒绝；不能因桌面 bypass 模式获得权限；日志脱敏。 |
| T11 | E2E P0 | 群名重复、账号切换、30 天留存模拟、删除记录、备份导出/恢复 | 不串群；搜索与缓存同步清除；恢复未授权、无密钥明文。 |
| T12 | 真机 P1 | A/B 各自 @、主人私聊绑定、非主人私聊 | 独立会话正确回复，无默认自动回复、无本地文件/其他群访问。 |
| T13 | 真机 P1 | 图片授权下载/发送、无权限、恶意附件 URL/超限文件 | 正确媒体与文字；不可信 URL、敏感路径、类型和大小异常拒绝。 |
| T14 | 回归 P0 | 既有 MCP/CLI 插件安装、鉴权、双鉴权切换、会话恢复、Worker、退出 | 现有全流程通过，旧配置迁移可回滚；新增 channel 不破坏旧功能。 |
| T15 | 打包 P0 | Windows 正式候选 EXE 安装/实际前端、Mac CI x64/arm64 构建及真实设备 | 插件可安装启停，真实网络入口通过；无 macOS 设备时标“编译验证/真机未验”。 |

验收报告必须分别列出单测、mock E2E、真实手机 QQ、安装包测试、各平台，附命令、用例结果、回执（脱敏）、关键截图和未通过项。只用自己明确同意的测试群，不带入真实私人聊天或把测试凭证提交到仓库。

## 10. 发布、风险与回退

| 风险 | 处理 |
|---|---|
| 个人开发者未获全量或主动权限 | Phase 0 阻断；不做未授权功能宣传，不绕过官方权限。只可明确降级为“仅 @ / 被动回复”供用户决定。 |
| SDK 版本与官方事件/域名变化 | 版本固定、协议 fixture 与真实 smoke；未知事件隔离；只有升级经回归后才能发布。 |
| 群消息涉及他人隐私 | 每群明确告知并授权、默认关闭采集查询、短期留存、脱敏审计；发送逐次审批、严格会话隔离。 |
| 泄露凭据/Agent 权限放大 | 加密存储、保护根、禁止工具读取、群能力与桌面权限解耦。 |
| 断线、重复发送、高频 @ | 记录缺口、唯一索引、队列、审批哈希、未知结果不重发、所有自动触发默认关。 |
| 现有插件功能还在开发 | 同步最新 diff；保留原修改，增量测试，不直接覆盖或发布用户当前正式版本。 |

发布策略：QQ 功能通过独立 feature flag（默认不可自动启用），可随版本回滚/隐藏入口；保留数据库格式版本，迁移事务与备份，旧版本不识别 channel 时不加载且不会自动执行。禁用插件即时停用能力，但不替用户删除历史。回滚不覆盖旧 MCP/CLI 配置。若 P0 真实验收不通过，不随公开版启用 QQ 插件。

## 11. 调研来源（官方为主）

以下资料访问核验时间 2026-12-24；官方网页正文和已安装版本可能不同。实现 Phase 0 时再次核对，尤其是实际准入与权限。

1. [QQ 官方群消息（全量模式）事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html)，2026-11-16 更新。
2. [QQ 官方发送群消息](https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_messages.post.html)，2026-12-18 更新。
3. [QQ 官方消息概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)，2026-11-17 更新。
4. [QQ 官方接口更新记录](https://bot.q.qq.com/wiki/develop/api-v2/changelog.html)，查阅 2026-12-11 / 12-18 变更。
5. [QQ 机器人官方开放平台文档](https://bot.q.qq.com/wiki/develop/api-v2/)。
6. [腾讯云官方 QQ 开放平台连接指南](https://cloud.tencent.com/document/product/213/129175)；[AstrBot 的 QQ 官方 WS 接入指南](https://github.com/AstrBotDevs/AstrBot/blob/master/docs/zh/platform/qqofficial/websockets.md)（仅参考配置流程，不作为腾讯准入承诺）。
7. [Tencent 官方 Node.js SDK](https://github.com/tencent-connect/qqbot-nodejs)；[使用指南](https://github.com/tencent-connect/qqbot-nodejs/blob/main/USAGE.md)；[更新记录](https://github.com/tencent-connect/qqbot-nodejs/blob/main/CHANGELOG.zh-CN.md)；[事件分派源码](https://github.com/tencent-connect/qqbot-nodejs/blob/main/src/protocol/gateway/event-dispatcher.ts)。
8. [官方 OpenClaw QQ 插件](https://github.com/tencent-connect/openclaw-qqbot)。
9. [官方 SDK npm 包](https://www.npmjs.com/package/@tencent-connect/qqbot-nodejs)；[qqbot-connector npm 包](https://www.npmjs.com/package/@tencent-connect/qqbot-connector)。
10. 项目内部：本地 `docs/agent/agent-plugin-system-design.md` v2.1、`src/shared/types/plugin.ts`、`PluginService.ts`、`AgentSessionService.ts`、`src/main/ipcHandlers.ts`、`src/preload/domains/plugin.ts`，均以开发时最新工作区为准。

**最终发布判断：** 首要交付不是「能连上 QQ」，而是「现有 MultiDeck Agent 能够在本人明确授权的真实群内可靠获取普通消息、经授权主动发消息，且现有插件系统、会话和权限不被破坏」。此后可选双向入口应是能力扩展，而不是默认开放远程操作。
