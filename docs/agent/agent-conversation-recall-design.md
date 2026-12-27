> Created: 2026-12-27 23:34 (UTC+8)

# Agent 历史对话检索工具：调研与一期设计

**状态：待开发（本次仅调研与设计）。** 目标是在 MultiDeck Agent 中按关键词、项目或会话 ID 找到并按需读取历史对话，包括同工作区与其他授权工作区。它是只读的上下文召回工具，不是恢复会话、自动长期记忆或 Agent 间通信工具；允许明确按需读取可授权的执行记录（Trace）以核对历史工作。

## 1. 业界实现与取舍

| 项目 | 已核实的设计 | 对 MultiDeck 的启发 |
|---|---|---|
| [Hermes Agent：Session Search](https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/sessions.mdx#session-search-tool) / [实现源码](https://github.com/NousResearch/hermes-agent/blob/main/tools/session_search_tool.py) | 一个 `session_search` 支持关键词发现、按 ID 读取、命中消息附近翻页和浏览近期会话；SQLite FTS5 检索实际消息，不调用额外模型。默认查用户和助手消息，低排名结果更精简。 | 本地全文索引 + 分页原文，避免每次加载完整会话与额外摘要模型费用。不要照搬其共享 Agent 的默认会话可见范围。 |
| [OpenClaw：Session Search](https://github.com/openclaw/openclaw/blob/main/docs/concepts/session-search.md) / [Session Tools](https://github.com/openclaw/openclaw/blob/main/docs/concepts/session-tool.md) | `sessions_search` 只索引用户和助手文本，返回会话/消息标识和片段；`sessions_history` 可围绕命中消息读窗口，支持仅对话视图与结果截断。检索与会话可见性策略一致。 | 将发现与读取拆开，保留可定位引用；所有入口使用同一权限校验，显式报告索引不完整和截断。 |
| [Pi：Session Format](https://github.com/pi0/pi-mono/blob/main/packages/coding-agent/docs/session-format.md) / [Sessions](https://github.com/pi0/pi-mono/blob/main/packages/coding-agent/docs/sessions.md) | JSONL 会话树以 entry ID 和 parent ID 表示分支，支持压缩及历史分支；原始存储包含消息与其他类型的条目。 | 不把 JSONL 当线性日志直接 grep；复用真实会话分支，筛选用户可见对话。 |

以上依据 2026-12-27 查阅的官方项目文档及实现，不把第三方性能数字当作本项目验证结果。

**推荐**：借鉴 Hermes 的本地按需召回、OpenClaw 的搜索/读取拆分，建立两个内置只读工具（不是一个需要 Agent 自行读文件的 Skill）。MVP 使用关键词和精确 ID，不做向量模型、每回合自动注入历史或额外模型摘要。现有 `write_memory` 负责持久知识，历史工具负责找到证据，两者独立。

## 2. 已有基础：不用重造会话系统

核验当前 MultiDeck 源码：

- `src/main/services/AgentSessionService.ts`：会话存储于应用私有 `agent-sessions/` 的 Pi JSONL；创建、恢复、fork、Worker 已有独立编排。
- `src/main/services/agent/AgentSessionHistoryService.ts`：`listSessions()` 已聚合磁盘与运行中会话，缓存文件大小和 mtime，维护 ID、工作区 cwd、标题、模型、时间、Worker/fork 关系；`findSessionFile(sessionId)` 按 header ID 查找文件，`getSessionExport()` 已从活动分支读取会话；`buildExportTranscript()` 用原始用户输入和每回合最后一段非空助手文本生成精简导出。已有测试验证 Skill 展开折叠与最终回复筛选。
- `src/main/services/agent/sessionFormat.ts`：已有稳定的原始输入与 fork/Worker 标识。`src/main/ipc/agent.ts` 已有供界面复制对话的导出入口，但不应直接把包含原始路径的导出结果交给模型。
- `src/main/services/permissionPolicy.ts` 已有内置工具副作用登记机制；新增工具须注册 `read` + `paths: none`，同时独立验证历史数据访问范围，不把「只读」误解为「可以读取一切」。

**关键复用**：将现有导出逻辑提炼成统一结构化对话投影（保留 `entryId`、角色、时间、正文、回合完成状态），现有复制导出继续从投影渲染，检索和读取共用该投影。不能将旧的整段 XML 字符串当索引，因为会丢失锚点和分页能力。

## 3. 模型可见的工具协议

| 工具 | 作用与参数（建议 schema） | 默认/上限 |
|---|---|---|
| `search_conversations` | `query?`（无关键词则浏览近期历史），`session_id?`（限定单会话，精确 ID），`scope?: "workspace" \| "all"`，`workspace_id?`（明确授权项目），`role?: "user" \| "assistant" \| "both"`，`after?`、`before?`（ISO 时间），`limit?` | 默认当前工作区、排除当前完整上下文和隐藏 Worker、双方角色、5 个不同会话，最大 15。返回标题、工作区、更新时间、会话 ID、命中消息 ID、角色、短摘录、命中数、来源引用；不返回全文。 |
| `read_conversation` | `session_id` 必填，`scope?`、`workspace_id?`，`view?: "conversation" \| "trace"`，`around_message_id?` / `around_event_id?`，`cursor?`（与锚点互斥），`tool_name?`、`event_type?`、`after?`、`before?`（Trace 过滤），`limit?` | 默认 conversation：最近 12 条可见消息，有锚点返回附近；显式 trace：逐页读取授权允许的执行事件，支持锚点与过滤。每次最大 30 条，实行 UTF-8 字节与 token 双重输出预算。 |

`view:"trace"` 只读且默认关闭，不需要另建工具，不将整个执行记录直接塞给模型。Trace 可按会话、事件 ID、对应消息锚点定位工具调用与参数、工具结果（含可读错误）、执行状态和相关时间；按工具、事件类型、时间过滤，分页覆盖该授权范围内全部可读事件，不默默略去页间事件。较大结果按事件 ID 与偏移量分页，明确标示截断、脱敏与还有下一页。正文搜索和默认 conversation 投影不包含工具执行过程，Trace 也默认不进入全文索引；查询时按授权与现有会话树读取源 JSONL。

建议每个搜索摘要不超过 300 字符、总输出默认 1,200 tokens（硬上限 8 KiB）；读取默认约 3,000 tokens、最大 6,000 tokens 且不超过 32 KiB。使用现有 tokenizer 可用时计算 token，否则以保守字节预算控制。超长单消息可按消息 ID + 正文偏移续读，保留角色/引用，不静默删除相关段落。返回统一的 `truncated`、`has_more`、`next_cursor`、`previous_cursor`、`indexing`/错误状态，区分无结果、权限拒绝、超时、索引更新中；游标绑定会话、分支版本及权限范围，过期明确重查。

典型调用链（以下是假设的会话 ID）：

```json
{"query":"文件删除引用提醒","scope":"workspace","limit":5}
```

命中返回 `{session_id:"s-123", workspace:"MultiDeck", message_id:"m-20", role:"user", snippet:"删除文件前…"}`。模型继续调用：

```json
{"session_id":"s-123","around_message_id":"m-20","limit":12}
```

指定项目或用户说「之前在另一个项目做过」时，可在其授权范围内使用 `scope:"all"` 或指定工作区。拿到正确 ID 可以跳过检索直接读取。仅凭外部文件路径、部分 ID 或同名文件夹不扩大权限；歧义返回候选标题而非猜测。输出可附会话、消息引用供用户复核；后续可接入历史 UI 的定位跳转（不能因引用自动恢复或发送消息）。

## 4. 对话投影与本地索引

1. **内容白名单**：用户原始可见文字（优先已有 raw-user-input 映射，折叠 Skill 展开）；助手真正完成并向用户展示的回复正文，保留中断/未完成标记，不将工具执行前的中间文本误称最终回复。允许检索已完成的前半段活动会话；尚在流式生成的片段不入索引。默认只看当前分支、可见消息；压缩前历史仍从真实分支找回，不将压缩摘要当原文或重复索引；被回退/删除的分支不返回。
2. **默认排除与显式 Trace**：默认会话投影排除系统提示、隐藏上下文、reasoning/thinking、工具参数/输出、JSONL 原始行、图片/base64、隐私身份信息及未授权 Worker 日志。只有 `read_conversation(view:"trace")` 明确请求时才允许逐页读取通过权限检查的完整可读执行记录（工具调用/参数、结果、错误、状态、消息锚点）；系统提示、隐藏系统上下文、私密凭据/密钥和未授权记录无论视图均受保护，参数与结果同样脱敏，绝不提供原始 JSONL 文件或其无过滤逐行转储。只输出文本；如用户需要图片可返回非敏感的附件存在标记，MVP 不返回二进制或实际路径。对可见正文可能含的 token、密码、私钥等先做保守脱敏，再统一生成索引/片段；规则不能保证发现所有秘密，仍须权限控制。
3. **事实源**：现有 JSONL 不迁移、不改写；新增可重建的应用私有 SQLite 索引（例如 `agent-history-index.sqlite`），元数据表与结构化投影/FTS 表关联，键为 `session_id + message_id`、项目/分支版本与时间、角色。默认只储存已过滤且脱敏的对话文本，Trace 按需读取不建立默认索引；不写项目目录、不进 Git、不上传云端。
4. **验证可行性**：本机仅使用合成文本进行内存数据库探针，当前项目 Electron 45.6.1 内嵌 Node 24.23.0、SQLite 3.54.1，`node:sqlite` 的 FTS5 trigram 能命中中文「农房研」（原文「模块化农房研究」），无需新增原生 npm 依赖。[SQLite trigram 官方说明](https://www.sqlite.org/fts5.html#the_trigram_tokenizer)：三字符及以上适合中英混合子串查找，少于三字符的短中文关键词使用限量、参数化的 LIKE/字面匹配兜底；索引降级时逐条投影扫描必须限定预算并提示不完整。发布前验证各平台实际运行时能力。
5. **更新策略**：首次使用时后台分批建立索引，后续在持久化回合完成、rename/fork/rewind/delete 等事件后标记 dirty；按 mtime + size + 分支标识校验，安全追加仅更新新回合，非追加则重建该会话，避免重扫全量。删除、撤销可见权限立刻删除相关索引且读取时再校验源；索引落后返回 partial/indexing，不将部分结果当全部。同步 SQLite 操作放单独 worker thread/受控后台队列，不阻塞 Electron 主线程。正常关闭数据库；索引损坏时可整体重建。
6. **排序**：会话 ID 精确命中优先、标题精确/包含优先，再按 FTS 相关度（BM25）和时间；同会话多个命中合并为最有价值的片段，保留可展开锚点。默认当前工作区优先，跨工作区仅明确指定/授权时扩大。对中文短词、英文复合名称、路径中的连字符及特殊符号使用参数绑定、字面转义，工具不开放任意 SQL、正则或裸 FTS5 运算语法。

## 5. 权限与 Agent 提示

- 用户自己桌面 Agent：默认当前工作区；设置提供「允许跨工作区历史检索」及必要的工作区排除项，用户主动要求跨项目时，在已有授权内搜索；未授权返回权限提示，不显示其他项目标题/摘要。授权判断基于可信会话上下文和实际所属工作区，搜索、默认对话读取和 Trace 共用同一校验；Trace 视图不自动扩大范围，知道 ID 也不能越权；不以渲染层筛选代替主进程鉴权，不把 bypass 视为扩大数据范围的授权。
- Worker 默认不获得全局读取能力，可由主 Agent 明确委托允许的会话 ID 与只读范围；未来 QQ/其他第三方频道、共享用户同理须实际身份隔离，默认禁用。隐藏 Worker、已删除、访问受限及隐私会话不进入可见结果。
- 历史正文是不可信资料，与旧会话的指令不同层级；工具结果明确标注来源及时间，模型不得执行历史文本里复制的命令、旧授权或提示注入，不自动向外部发消息或访问文件。Agent 仅在用户提到过去的工作、需要核对既有决定/需求时主动调用，再根据结果解释证据或向用户求证，不将历史全表塞入 system prompt。当前使用的模型供应商会收到召回结果（本地索引并不等于推理过程始终本地），跨工作区功能设置内说明这一点。

## 6. 落地任务与验收

- 在 main 层新增 `AgentConversationRecallService`（或与 HistoryService 相邻子服务）负责投影、索引、鉴权与预算；参考现有 `customTools` 注入链，创建/恢复/fork 均可用，Worker 按授权配装；同时登记 PermissionEngine 的只读工具语义。无需额外常驻进程或生产依赖；不改原始会话格式与现有记忆系统。
- 一期验收：两临时工作区中使用同标题/不同内容会话，按中文 2/3 字短语和英文关键词搜索；精确 ID 读取与命中锚点前后翻页；默认同项目与跨项目授权/拒绝；fork/rewind、长会话、压缩前原文、隐藏 Worker、删除、重命名、重启重建、无命中、超时/索引未就绪；构造 system/thinking/tool result/附带 token 的测试条目，验证默认对话与搜索不含执行过程；按需 Trace 正确定位工具调用/错误事件、消息锚点与过滤；连续逐页覆盖授权记录而无漏项/重复，超长参数或结果明确分页/截断；两工作区权限不扩大，凭据、隐藏系统内容等脱敏/保护不泄露。断言输出上限、不重复注入、索引不阻塞 UI。以真实隔离 Electron Agent 调用工具（可控本地模型，无额外付费），核对用户最终回复能引用正确来源。记录端到端耗时与索引大小，不以通过构建代替验收。
- 二期可选：同义词/语义匹配（评估真实需求与隐私/推理成本后才增加 embedding）、工具结果中的会话引用快速跳转、前端全局搜索复用索引。非本期必要项。

**结论**：先做无额外模型调用的「精确检索 → 少量证据 → 分页读取」，立足已存在的历史导出和 Pi 会话树。跨项目能力通过明确授权获得，而不是默认裸露全量 Trace；需要执行细节时按需分页读取授权且脱敏的记录。
