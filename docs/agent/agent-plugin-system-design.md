# MultiDeck 插件系统设计（v2.1 可执行规格）：双载体预置插件、安全隔离加固、OAuth 2.1 编排与 Agent 插件市场页设计

> Created: 2026-12-02 14:12 (Asia/Shanghai, UTC+08:00)；2026-12-02 17:49 经独立 worker 评审后修订——修正飞书/钉钉 endpoint 事实、build/skills 扫描根论证、测试连接探针成本评估与第一阶段验收前提表述，补齐状态一致性设计缺口与五处细节（子能力勾选改控 enabled 标志、IPC 命名去撞车、归属判定机制写明、验收记录引用修正）
>
> Updated: 2026-12-16 12:26 (Asia/Shanghai, UTC+08:00)；补充飞书正式发布的 ISV/商店应用准入、流程与费用，按“个人开发者、无企业主体”约束将首期飞书路线调整为自建应用验证 + 官方 CLI 并行评估。
>
> Updated: 2026-12-24 15:12 (+08:00)；升级为 **v2 实施方案**：对齐最新设置页 IA 与 IPC/Preload 按域拆分架构；核实并直接复用 pi 1.6.0 内核 `McpServerConnection` 与 `McpOAuthCredentialStore` / `signInMcpServer`；将 `PluginManifest` 扩展为 `mcp` + `cli` 双载体以容纳飞书官方 `@larksuite/cli`；明确开源复用边界与首批 **10 款纳入 / 6 类裁剪**决策（含用户确认以 Firecrawl 取代 Tavily、接受飞书 CLI 向导托管）。
>
> Updated: 2026-12-24 15:21 (+08:00)；修正现行 Agent 二级标签实名（原为“Skill 和 MCP”），补充完整前端插件市场与管理页设计：新增 `Agent → 插件` 标签页并将 MCP 归并其下（原 `Skill 和 MCP` 收敛为 `Skills`），采用“发现 / 已安装 / 自定义 MCP”三视角与 `ui/Modal` 统一配置/授权向导。
>
> Updated: 2026-12-24 16:11 (+08:00)；吸收独立架构评审（Conditional Go）全部反馈升为 **v2.1 可执行规格**：关闭 6 项 P0 阻塞项（`McpOAuthCredentialStore` 前移至 Step 1A + `InMemoryAuthStorageBackend` 探针隔离、凭据与 `<agentDir>/bin` 纳入 `PermissionEngine` 保护根、飞书 CLI 交互/取消/`will-quit` 闭环、延迟落盘消除 URL 校验与半成品冲突、修复 `McpConfigService.removeServer` 信任键现网 Bug、插件 Skill 按 frontmatter `name` 冲突检查与持久化清理）、6 项 P1 契约缺口（`src/shared/types/plugin.ts` 完整类型、`dualAuth` 切换清理、OAuth 2.1 内核细节、`BackupService` 排除 `plugin-*`、飞书/钉钉落地细节、前端常驻 DOM 刷新与深链透传）及 5 项 P2 细节。
>
> Updated: 2026-12-24 18:04 (+08:00)；Context7 增加与 Firecrawl 对齐的双鉴权：保留免 Key 与 `CONTEXT7_API_KEY`，同时支持 OAuth 2.1（`https://mcp.context7.com/mcp/oauth`）及粘贴回调链接回退。实测 protected-resource metadata 指向 `https://clerk.context7.com`，授权服务器声明支持 CIMD、DCR、PKCE S256 与 RFC 9207 `iss`，沿用 pi 默认自动注册，不强制 `dcr`。

本文是 MultiDeck 插件系统的 **v2.1 可执行规格**：把高频外部服务（Firecrawl、飞书、腾讯文档、Context7、Exa、GitHub、Notion、钉钉、Figma、Atlassian）做成“一键安装、授权即用、随时启停卸载”的预置插件，并在设置页 **`Agent`** 下新增 **`插件`** 二级标签页（归并 MCP 管理，原 `Skill 和 MCP` 收敛为 `Skills`）。核心结论：**插件不是新的运行时，而是现有 MCP、Skill 与受控 CLI 基建之上的“预置打包与授权编排层”**。

---

## 一、背景、开源复用边界与底座现状

### 1.1 协议与生态定位（2026 年 12 月现状）

- **连接层已统一为 MCP**：pi 内核 1.6.0 内置 `createMcpExtension` 已在本项目完成接线，支持 `stdio` 与 Streamable HTTP 两种传输；远程托管 HTTP MCP（免部署、零本地进程）已成为主流厂商首选形态。
- **官方 CLI + Agent Skills 成为重要补充**：对尚无面向个人开发者开放标准 OAuth 远程 MCP 的厂商（如飞书），官方开源 CLI（预编译独立二进制 + 自带 Skill + 浏览器 OAuth 登录）是当前可落地的唯一完整路线。
- **打包层标准现状**：Anthropic `claude-plugins-official` 的 `plugin.json` / `.mcp.json` / `skills/` 结构已成为事实上的开放参考，MultiDeck 的静态 `PluginManifest` 与之保持概念对齐以预留未来导入兼容；但现阶段官方目录中办公类生态仍不完整，不引入运行时远程插件市场。
- **不可移植连接器**：ChatGPT/Codex 的托管连接器绑定 OpenAI 账号体系，无法用于自有 Agent。

### 1.2 开源项目代码复用评估（协议审查）

MultiDeck 许可证为 **Apache-2.0**，复用边界按“底座 / 规范与内容 / 壳层代码”严格划分：

| 层次 | 开源项目 / 资产 | 许可证 | 复用策略 | 客观依据 |
| --- | --- | --- | --- | --- |
| **运行时与鉴权底座** | `@earendil-works/pi-coding-agent` 1.6.0 内置 `dist/extensions/mcp/*` 与 `dist/core/auth-storage.js`（已有依赖） | MIT | **直接复用（首选）** | 已核实包含 `McpServerConnection`（连接探针）、`FileAuthStorageBackend`、`InMemoryAuthStorageBackend`、`McpOAuthCredentialStore`、`signInMcpServer`（PKCE + CIMD/DCR + loopback + 刷新锁），与 `PermissionEngine` 天然同管道 |
| **插件包规范与办公 Skill** | `anthropics/claude-plugins-official`、`anthropics/knowledge-work-plugins` | Apache-2.0 | **直接复用规范与精选 Skill** | manifest 结构可直接对齐；知识工作流 Skill 可按需改编并保留 `ORIGIN.md` 与 LICENSE 声明 |
| **飞书官方工具与 Skill** | `larksuite/cli`（`@larksuite/cli`） | MIT | **直接集成（托管二进制 + 薄路由 Skill）** | 覆盖 200+ 命令与 26 个官方 Skill，提供 Windows/macOS/Linux 预编译 Release，自带浏览器授权与 OS 密钥链 |
| **公共 MCP 元数据目录** | `modelcontextprotocol/registry`（`registry.modelcontextprotocol.io/v0.1/servers`） | MIT | **延后为 Step 2 发现源** | 官方 REST API 与 `server.json` 规范清晰，但公共条目质量参差，首批坚持人工精选静态注册表 |
| **其他开源桌面/Agent 壳层** | Cline / Goose / OpenClaw | Apache-2.0 / MIT | **仅借鉴模式，不整块移植** | 分别为 VS Code Webview / Rust 后端 / 独立 Gateway 架构，强移植会与 MultiDeck 现有 `McpConfigService` + `electron-store` + 权限体系冲突 |
| **Cherry Studio** | `CherryHQ/cherry-studio` | **AGPL-3.0** | **严禁拷贝代码** | 强传染性协议与 Apache-2.0 冲突，仅允许参考通用交互设计 |

### 1.3 底座现状、已核实现网缺口与前置补齐项

插件系统直接复用以下已落地能力（MCP 一期验收状态以 [agent-mcp-integration-design.md](agent-mcp-integration-design.md) 第五章验收记录为准）：

- **MCP 底座**：`McpConfigService`、`mcpKernelBridge`、`mcpSupport`（连接管理、`exposure` 强制显式、`deferred` 默认档位、按会话 transport 注册表关闭、通知归并、权限注解分层）；
- **IPC 与 Preload（已按域拆分）**：通道已按域拆分至 `src/main/ipc/*.ts`（依赖经 `src/main/ipc/context.ts` 注入，域文件禁止互相 import），preload 拆分至 `src/preload/domains/*.ts` 并汇总至 `src/preload/index.ts` 与 `src/preload/index.d.ts`。现有 `mcp:*` 族位于 `src/main/ipc/agent.ts`；
- **Skill 底座**：`agent:set-skill-enabled`（electron-store `agent_disabled_skills`）、`agentDir/skills` 默认扫描、`bundledSkills.ts`（`build/skills/internal/` 扫描根隔离）；
- **运行时环境底座**：`src/main/services/agentRuntimeEnv.ts` 的 `initAgentRuntimeEnv` 将随包目录前置进 `process.env.PATH`（实测 `pi-coding-agent/dist/utils/shell.js:146-157` 每次执行 shell 均实时读取 `process.env.PATH`），`scripts/prepare-runtime.mjs` 已有 `fd`/`rg` 钉死版本 + SHA-256 校验下载的成熟先例；
- **设置页 IA 现状**：`src/renderer/src/pages/SettingsPage.tsx` 顶部已重构为 6 项导航（通用 / Agent / 权限与安全 / 快捷操作 / 数据与账号 / 关于与反馈）；`Agent` 二级导航（`AGENT_SECTIONS`，L496–515）现为 4 项：`模型与供应商`（`models`）、`Skill 和 MCP`（`capabilities`）、`会话`（`sessions`）、`规则与记忆`（`context`），其中 `AGENT_ANCHOR_SECTIONS` 存在 `'settings-section-agent-capabilities': 'capabilities'` 深链映射。

**已核实的现网缺陷与边界缺口（全部列入 Step 1A 必修/必补）**：

1. **`McpConfigService.removeServer` 信任键清理 Bug（P0-5）**：`src/main/services/McpConfigService.ts:218` 写入信任标记时使用 `normalizeServerKey(name)`（`-` 转 `_` 且小写），但 `L206` 的 `removeServer` 执行 `trusted.delete(name)` 未归一化——所有带连字符的插件 server（`plugin-<id>`）卸载后信任记录永久残留，重装后静默越权为 `trusted: true`。
2. **`createMcpExtension` 缺少 `credentials` 注入（P0-1）**：`src/main/services/AgentSessionService.ts:1572-1591` 未传 `credentials`，而内核 `dist/extensions/mcp/runtime.js:38-42` 对**任意无 `Authorization` 头的 HTTP server**（含免 Key 的 Context7/Exa/Firecrawl）均判定 `usesOAuth === true`，`FileAuthStorageBackend.withLock()` 读 token 前会无条件创建 `%USERPROFILE%\.pi\agent\mcp-auth.json`。
3. **凭据与 PATH 目录未进 `PermissionEngine` 保护根（P0-2）**：`AgentSessionService.ts:1336-1341` 的 `extraProtectedRoots` 仅含 `auth.json`、`models.json`、`store.path`、`Partitions`，缺少 `mcp.json`、`mcp-auth.json` 与 `<agentDir>/bin`；`permissionPolicy.ts:250-258` 的 `SENSITIVE_FILE_BASENAMES` 亦不含 `mcp-auth.json`。
4. **`BackupService` 跨机恢复孤儿 Skill（P1-4）**：`src/main/services/backupService.ts:365-367, 845-848` 全量导出/恢复 `data/agent/skills/**`（含 `plugin-*` 目录），但不备份 `agent_plugins` / `mcp.json` / `mcp-auth.json` / `<agentDir>/bin`，恢复后会在目标机留下不可用且阻塞重装的孤儿 Skill 目录。

**如实限定的前置补齐项（不视为已完成地基）**：MCP 第一阶段验收仍有三项遗留边界——① **resume 路径 MCP 挂载一致性未实测**；② **worker MCP 专项（白名单交互 / 审批归因 / 释放回收）未逐项跑通**；③ **应用退出场景未做端到端破坏式实测**。这三项列入 **Step 0 前置补齐验收**，通过后方可放量插件能力。

---

## 二、首批插件清单与裁剪决策

### 2.1 选型原则

按优先级：**官方托管 Streamable HTTP MCP（零本地进程、零运行时依赖、不放大多会话/worker 进程面） > 官方预编译独立二进制 CLI（按需下载校验、零 `npx` 依赖） > 暂不引入社区 `npx` / Python stdio 包**。打包版 PATH shim 只有 `node` 没有 `npx`，任何强依赖 `npx` / `uvx` 的社区包对非程序员用户都是高故障源。同时严格按“落地难度 × 用户价值”决策首批范围，避免冗余或低频项稀释交付质量。

### 2.2 首批纳入清单（10 款：1A 免 OAuth + 1B OAuth 2.1）

同一首批里程碑分两步推进：**1A（免 OAuth 编排，6 款）** 与 **1B（接入内核 `signInMcpServer` OAuth 2.1 编排后批量解锁，4 款）**。

**纯单能力 MCP 插件精简 Skill 原则（P2-4）**：pi 内核 `renderServersSection`（`dist/extensions/mcp/index.js:109-135`）已自动将 `deferred` 服务器的 `description` / `instructions` 注入 `<mcp_servers>`。因此 **Context7、Exa 默认 `skills: []`**，避免重复占用 system prompt token；仅多工具/复杂工作流插件（Firecrawl / 飞书 / 腾讯文档 / GitHub / Notion / 钉钉 / Figma / Atlassian）配薄路由 Skill。

#### Step 1A：免 OAuth 编排（6 款）

| 插件 | 分类 | 载体与官方端点 | 鉴权方式 | Skill 策略与关键约束 |
| --- | --- | --- | --- | --- |
| **Firecrawl**（用户点名） | `search` | 官方远程 HTTP<br>`https://mcp.firecrawl.dev/v2/mcp`（1B OAuth：`https://mcp.firecrawl.dev/v2/mcp-oauth`） | **免 Key 试用** + 可选 API Key（`Authorization: Bearer fc-...`）；1B 可选 OAuth | 薄 Skill。未填 Key 可用 `firecrawl_search` / `firecrawl_scrape` / `firecrawl_parse`（按 IP 限流）；填 Key 解锁全量 `crawl` / `map` / `interact` / `extract`。**未填 Key 必须省略 `Authorization` Header（禁发空头，否则 401）** |
| **飞书（Feishu / Lark）**（用户点名，已确认 CLI 路线） | `collaboration` | **托管官方 CLI**（MIT）<br>`larksuite/cli` 预编译二进制 | 浏览器 OAuth 登录（详见 2.2.2） | 随包 1 个薄路由 `SKILL.md` + `references/`（不一次注入 26 条 description）。按需经 Electron `net.fetch` 下载校验落盘 `<agentDir>/bin/lark-cli(.exe)`（亦支持复用本机安装） |
| **腾讯文档** | `collaboration` | 官方远程 HTTP<br>`https://docs.qq.com/openapi/mcp` | 个人 Token（QQ/微信登录 `https://docs.qq.com/open/auth/mcp.html` 获取，有效期约 **1 年**） | 薄 Skill。个人零门槛主力。Header 键严格为 `Authorization`，**Step 0 核验为裸 Token（无 `Bearer ` 前缀）** |
| **Context7** | `dev_design` | 官方远程 HTTP<br>`https://mcp.context7.com/mcp`（OAuth：`https://mcp.context7.com/mcp/oauth`） | **免 Key 即用** + 可选 `CONTEXT7_API_KEY` Header 提额 + 可选 OAuth 2.1（系统浏览器授权或粘贴回调链接） | **`skills: []`**。零配置开箱体验标杆，点「安装」即写盘启用；切换到 OAuth 时移除 `CONTEXT7_API_KEY` |
| **Exa** | `search` | 官方远程 HTTP<br>`https://mcp.exa.ai/mcp` | **免 Key 限流试用** + 可选 `x-api-key` Header | **`skills: []`**。语义/学术/行业深度检索，与 Firecrawl 互补 |
| **GitHub** | `dev_design` | 官方远程 HTTP<br>`https://api.githubcopilot.com/mcp/` | 1A 支持 PAT（`Authorization: Bearer <token>`）；1B 补充 OAuth | 薄 Skill。PAT 路径可规避部分 DCR `client_name` 白名单风险 |

#### Step 1B：OAuth 2.1 宿主编排解锁（4 款）

| 插件 | 分类 | 载体与官方端点 | 鉴权方式 | 关键约束与说明 |
| --- | --- | --- | --- | --- |
| **Notion** | `notes` | 官方远程 HTTP<br>`https://mcp.notion.com/mcp` | 标准 OAuth 2.1 + PKCE + CIMD/DCR | **作为 OAuth 2.1 宿主编排的标杆先行验收对象**；薄 Skill |
| **钉钉（DingTalk）** | `collaboration` | 官方网关 `mcp-gw.dingtalk.com`（多服务独立 URL + 子能力勾选） | OAuth 2.1 优先；不兼容则降级 30 天个人链接粘贴（`paste-url`）提前进 1A | Step 0 锁定子服务 `serverName` 清单与 OAuth 兼容性；支持**部分配置**（详见 2.2.3） |
| **Figma** | `dev_design` | 官方远程 HTTP<br>`https://mcp.figma.com/mcp` | OAuth 2.1（PAT 兜底） | Step 0 核验 CIMD / DCR `client_name` 白名单兼容性；薄 Skill |
| **Atlassian（Jira + Confluence）** | `collaboration` | 官方 Rovo 远程 HTTP<br>`https://mcp.atlassian.com/v2/mcp` | OAuth 2.1 | Step 0 核验端点版本路径与 CIMD / DCR 兼容性；薄 Skill |

### 2.2.1 飞书正式商店发布准入、流程与费用（2026-12-16 官方核验留档）

飞书官方将应用分为“企业自建应用”（仅同一企业内使用）与“商店应用”（第三方服务商开发、可供不同企业安装）。个人 MCP Token 链路已被官方标注为“不推荐”且逐步下线（新链接据查仅 7 天有效期），不能作为正式主路径。

- **准入条件**：官方 ISV 入驻要求申请主体为企业（成立 1 年以上、无违规记录、双端应用开发能力、面向 B 端且成熟商业化 6 个月以上、服务客户超过 50 家、不少于 3 人飞书业务对接团队、完成飞书企业租户认证）。材料含营业执照、统一社会信用代码、法人身份证、盖公章授权证明等，个人开发者无法直接满足。
- **发布流程与费用**：企业租户认证 → ISV 资质审核（标称 3 个工作日）→ 创建商店应用与 PRD 审核 → 配置/权限/计费与测试 → 首次灰度发布（最多 200 个灰度企业）→ 全量/非公开上架（预检、产品/安全/合规验收及财务审核，排期制）。公开上架付费应用需缴纳保证金 **2 万元/应用**（免费应用可跳过计费方案，但 ISV 企业主体门槛不变）；保证金退款条件需签约前向飞书商务确认。
- **上架约束**：登录必须走飞书 SSO/OAuth，禁止应用内要求输入用户名/密码；须提供用户协议与隐私条款。因此在具备企业主体前，**“飞书商店应用正式发布”状态标注为阻塞（缺少企业主体/ISV 资质）**。

### 2.2.2 飞书个人开发者落地路线（`@larksuite/cli`）

用户已确认接受通过官方 CLI（MIT 协议）作为飞书首批交付形态。v2.1 锁定以下工程细节：

1. **二进制下载、校验与复用（关闭 P1-5）**：
   - 不随安装包内置（零安装包体积增量）；下载走尊重系统代理的 **Electron `net.fetch`**（而非忽略系统代理的 Node `fetch`），国内直连 GitHub Release 超时时提供「手动导入本地二进制」或「复用系统已安装 `lark-cli`」降级入口；
   - 压缩包强校验固定 SHA-256（失败即删临时文件）；解压做 **zip-slip 路径穿越防护**（拒绝 `..` 与绝对路径条目）；POSIX 平台执行 `chmod 0o755`（macOS quarantine 属性处理列入 Step 0 核验）；
   - 复用本机 `npm i -g @larksuite/cli` 安装时，Windows 入口可能是 `lark-cli.cmd`——主进程探针/动作调用必须使用 `cross-spawn`（或解析 `.cmd` shim），**禁止裸 `execFile`**（会触发 `EINVAL`）。
2. **Skill 形态定型（关闭 P1-5）**：
   - 固定为**随包 1 个薄路由 `SKILL.md` + `references/` 按需读取**，源文件存放于 `build/skills/plugin-assets/feishu/skills/lark-cli/`；
   - 避免一次注入 26 条 description 撑爆常驻 system prompt token，也避免运行时在线拉取导致离线断链。
3. **交互模型定型（关闭 P0-3）**：
   - Step 0 实机验证后从两条路线中**二选一锁死**（禁止用无 TTY/stdin 的裸 `spawn` 盲跑交互命令导致挂死）：
     - **路线 A（优先，非交互参数）**：确认 `config init --new` 或显式 `--app-id`/`--app-secret` 表单传参，以及 `auth login --recommend` 输出授权 URL 后由主进程捕获并 `shell.openExternal` 打开；配合 `plugin:cancel-cli-action` + 超时 + 进程树强杀闭环；
     - **路线 B（兜底，嵌入受控 PTY）**：若 `config init` 强依赖 TTY TUI 菜单，直接在 `PluginSetupModal` 对应步骤复用现有 **`node-pty` / `TerminalService`** 呈现受控交互终端，退出后由 `auth status` 校验完成态。
4. **两条必须如实披露的边界（修正 P1-5 权限口径）**：
   - 首次 `config init` 仍需用户完成个人应用创建引导（向导降低操作门槛，但不能消除“应用”概念）；
   - **权限口径如实修正**：CLI 调用走 Agent Shell 管道，**无 MCP `readOnlyHint` 注解**——`auto` 模式下走 `PermissionEngine` 审批；**但在 `bypass` 模式下，Shell 通道的 `lark-cli` 会被无条件自动放行**（与未信任 MCP 工具在 `bypass` 下仍弹窗不同，见 `permissionPolicy.ts:1066`）。Step 1A 向导须坦诚提示；对高风险子命令（发消息/删文档/`auth logout`）追加 `bypassRequiresApproval` 规则列为可追踪安全加固项。

### 2.2.3 钉钉多服务插件契约（关闭 P1-5）

- Step 0 锁定首批纳入的子服务清单与对应 `serverName`（如 `plugin-dingtalk-docs`、`plugin-dingtalk-table`、`plugin-dingtalk-todo`、`plugin-dingtalk-calendar` 等）及 OAuth / `paste-url` 形态结论；
- **部分配置与逐项授权**：`PluginSetupModal` 按子能力分组呈现（checkbox 勾选 + 独立 URL 输入框或独立「授权」按钮 + 单项测试连接）。由于 `McpOAuthCredentialStore` 按 `(name, url)` 分键存储，若走 1B OAuth 需逐服务授权（或实测确认网关是否支持统一授权域）；若走 `paste-url`，允许仅填写部分子能力并保存（已配置项落盘启用，未配置项不写 `mcp.json` 且标记「待配置」）。

### 2.3 明确裁剪 / 延后清单（6 类）

| 插件 / 类别 | 决策 | 客观依据（难度 / 价值） |
| --- | --- | --- |
| **通用邮箱（IMAP/SMTP）** | 延至 Step 2 | 无第一方 MCP，社区全为 `npx` stdio 包；打包版无 `npx` 且各家邮箱端口/SSL/授权码兼容坑多、放大 worker 子进程面。后续优先评估随包自研轻量连接器 |
| **WebDAV 网盘** | 不做 | 无第一方 MCP、社区 stdio 实现脆弱；坚果云等主流网盘本身支持同步本地目录供工作台直接打开，增量用户价值低 |
| **Tavily** | 暂不预置 | 用户确认原意为 Firecrawl；Firecrawl 已覆盖抓取 + 搜索，再与 Exa 互补，避免首批搜索插件功能冗余（未来可低成本追加一条 manifest） |
| **高德地图** | 不做（首批） | 虽有官方 Remote HTTP 且接入简单，但偏生活出行，与文档/知识工作台高频核心场景不匹配，不占首批版面 |
| **语雀 / 博查搜索** | 留作手动示例 | 公开实现以社区 `npx` / Python `uv` 本地包为主（语雀免费版 OpenAPI 受限），不满足零运行时依赖要求 |
| **Google Workspace / 企业微信** | 不做 | 沿用 v1 结论：Google 敏感/受限 scope 审核周期长且可能触发付费安全评估（CASA）；企业微信官方文档类 MCP 生态缺失 |

---

## 三、插件模型、双载体机制与权威契约

### 3.1 `PluginManifest` 与跨进程类型契约（`src/shared/types/plugin.ts`）

注册表为随包静态清单（`src/main/services/plugins/pluginRegistry.ts`），不做运行时远程下发。跨进程共享契约统一收口至新增文件 **`src/shared/types/plugin.ts`**，main / preload / renderer 三端复用：

```ts
export type PluginCarrier = 'mcp' | 'cli'
export type PluginCategory = 'collaboration' | 'notes' | 'search' | 'dev_design'
export type PluginStatus =
  | 'not_installed'
  | 'keyless_ready'
  | 'needs_auth'
  | 'enabled'
  | 'partial'
  | 'disabled'
  | 'auth_expired'
  | 'error'

export interface AuthFieldSpec {
  key: string
  label: string
  target: 'header' | 'query' | 'env'
  targetName: string              // 如 'Authorization' / 'x-api-key' / 'key'
  valueTemplate?: string          // 如 'Bearer {{value}}'；缺省为裸值
  optional?: boolean
  secret?: boolean                // 默认 true（密码框 + 明暗切换）
  helpUrl?: string
  placeholder?: string
}

export type AuthSpec =
  | { modeId: string; label?: string; kind: 'none'; urlOverride?: string }
  | { modeId: string; label?: string; kind: 'api-key'; urlOverride?: string; fields: AuthFieldSpec[]; optionalCredentials?: boolean }
  | { modeId: string; label?: string; kind: 'paste-url'; hint?: string; helpUrl?: string; expiresInDays?: number }
  | { modeId: string; label?: string; kind: 'oauth'; urlOverride?: string; oauth?: { clientRegistration?: 'auto' | 'dcr'; scope?: string; clientName?: string } }
  | { modeId: string; label?: string; kind: 'cli-interactive' }

export interface McpServerTemplate {
  serverName: string              // 约定 plugin-<id>-<svc>，禁含双下划线 __
  label: string
  type: 'stdio' | 'http'
  url?: string                    // paste-url 下缺省
  command?: string
  args?: string[]
  exposure: 'deferred' | 'direct' // 默认 'deferred'
}

export interface CliRuntimeTemplate {
  binaryName: string              // 如 'lark-cli'（Windows 自动补 .exe）
  pinnedVersion: string
  assets: Partial<Record<'win32-x64' | 'darwin-arm64' | 'darwin-x64' | 'linux-x64', {
    url: string
    sha256: string
    archiveType: 'zip' | 'tar.gz'
    binaryRelPath: string
  }>>
  probeCmd: string[]              // 如 ['--version']
  statusCmd: string[]             // 如 ['auth', 'status']
  initCmd?: string[]              // Step 0 锁定路线 A 非交互参数或路线 B PTY 命令
  loginCmd?: string[]
  logoutCmd?: string[]
}

export interface PluginManifest {
  id: string
  name: string
  vendor: string
  category: PluginCategory
  description: string
  icon: string                    // AppIcon 键（见 4.4）
  carrier: PluginCarrier
  mcpServers?: McpServerTemplate[]
  cliRuntime?: CliRuntimeTemplate
  skills: string[]                // 模板相对目录名（纯单能力 MCP 可为 []）
  auth: AuthSpec                  // 主鉴权模式
  dualAuth?: AuthSpec[]           // 附加鉴权模式（消除字段重复：urlOverride 唯一源在此）
  version: number
}

export interface PluginCapabilityView {
  serverName: string
  label: string
  configured: boolean             // 是否已落盘 mcp.json（paste-url 支持部分配置）
  enabled: boolean
  authorized: boolean
  authExpired: boolean
  toolCount: number
  lastError?: string
  authMode?: string
  configuredFields?: string[]     // api-key 模式下实际已配置的字段 key，供配置表单判断占位/清除
}

export interface PluginView {
  manifest: PluginManifest
  installed: boolean
  status: PluginStatus
  activeAuthMode?: string
  enabled: boolean
  toolCount: number
  lastError?: string
  installedSkillNames: string[]   // 来自 SKILL.md frontmatter name
  capabilities: PluginCapabilityView[]
  cliState?: {
    installed: boolean
    source: 'managed' | 'system' | 'none'
    version?: string
    configured?: boolean
    loggedIn?: boolean
    lastError?: string
  }
}

export interface PluginInstallInput {
  id: string
  servers?: string[]
  authMode?: string
}

export interface PluginCredentialInput {
  id: string
  serverName: string
  authMode: string
  draftUrl?: string
  /** 密钥字段传 undefined 表示“留空保持不变”，传 '' 表示“显式清除”。 */
  values?: Record<string, string | undefined>
}

/** 渲染层只传插件草稿，由主进程统一编译与 validateMcpServerConfig 校验。 */
export interface PluginTestConnectionInput {
  id: string
  serverName: string
  authMode?: string
  draftUrl?: string
  values?: Record<string, string | undefined>
}

export interface PluginTestConnectionResult {
  ok: boolean
  needsAuth?: boolean
  toolCount?: number
  sampleTools?: string[]
  error?: string
}

export interface PluginAuthEvent {
  pluginId: string
  serverName?: string
  channel: 'oauth' | 'cli'
  phase: 'started' | 'progress' | 'auth_url' | 'output' | 'completed' | 'cancelled' | 'error'
  message?: string
  authUrl?: string
  progressPercent?: number
}
```

### 3.2 安装（延迟落盘）、`dualAuth` 切换、Skill 键语义与卸载

- **延迟落盘原则（关闭 P0-4）**：
  - **免配置插件**（主模式为 `none` 或 `optionalCredentials: true`，如 Context7 / Exa / Firecrawl 免 Key）：点击「安装」立即执行冲突检查 → 写 `mcp.json`（`enabled: true`，自动剥离含占位的可选空 Header/Query）→ 拷贝 Skill → 记录 `agent_plugins`；
  - **需鉴权 / `paste-url` / `oauth` / `cli` 插件**（腾讯文档 / GitHub / 钉钉 / Notion / Figma / Atlassian / 飞书）：点击「安装」**不写 `mcp.json`**，直接打开 `PluginSetupModal`。仅在用户保存合法凭证 / 完成 OAuth / 完成 CLI 安装确认后才原子写盘并登记 `agent_plugins`；**中途取消零残留、不向新会话注入 `{{apiKey}}` 占位符或 `needs-auth` 噪音**。
- **`agent_plugins` 持久化结构（electron-store）**：
  - `{ [pluginId]: { installedAt: number, version: number, authMode?: string, credentialUpdatedAt?: Record<string, number>, installedSkillNames: string[], managedBinary?: { fileName: string, version: string } } }`。
  - **MCP 启用与连接态仍以 `mcp.json` / `mcp-auth.json` 为唯一事实源实时推导**，不冗余保存 `enabled` / `authorized` 副本。
- **`dualAuth` 切换清理与二次编辑语义（关闭 P1-2）**：
  - 切换至 `oauth` 模式时，**必须删除 `headers.Authorization`**（否则内核 `usesOAuth` 判定为 `false` 禁用 OAuth）；
  - 切换至 `api-key` / `none` 模式时，**必须调用 `credentialStore.remove(serverName, currentUrl)` 与 `credentialStore.remove(serverName, templateUrl)`**（防止免 Key 模式下仍发出残留 OAuth token）；
  - 二次编辑表单：密钥字段默认显示占位“已配置，留空保持不变”（`values[k] === undefined`）；用户输入新值覆盖；点击字段旁「清除」（`values[k] === ''`）显式删除该键（可选凭证随之回退免 Key）；
  - 用户手改 `mcp.json` 反推容错：Header 名按**大小写无关**匹配（如小写 `authorization`），空值或裸 `Bearer ` 视为未授权。
- **扩展 `McpServerInput` 与修复现网 Bug（关闭 P0-5 / P1-2）**：
  - `McpConfigService.ts` 的 `McpServerInput` 新增可选 `oauth?: Record<string, unknown>` 与 `timeout?: number`（供主进程程序化写入）；`upsertServer` 按既有回抄机制保留未管理字段；
  - **Step 1A 必修**：修复 `src/main/services/McpConfigService.ts:206` 的 `removeServer`——同时删除 `normalizeServerKey(name)` 与原始 `name`（清旧脏数据），并补 `vitest.config.markdown.ts` 单测。
- **Skill 键语义与防跨域调用（关闭 P0-6）**：
  - 安装复制 Skill 前解析模板内每个 `SKILL.md` 的 frontmatter `name`（无则回退目录名），与 `AgentSessionService.listSkills()` 现有清单做重名冲突检查（冲突直接报错不覆盖）；
  - 将解析得到的 `installedSkillNames` 存入 `agent_plugins[id]`；
  - 启停（`plugin:set-enabled`）按 `installedSkillNames` 调 `AgentSessionService.setSkillDisabled(name, !enabled)`；
  - 卸载（`plugin:uninstall`）严格按顺序：① **先**调 `setSkillDisabled(name, false)` 清理 `agent_disabled_skills` 残留（防止重装后禁用态复活）→ ② 删 `mcp.json` 对应 server → ③ 删 `mcp-auth.json` 凭证（同时覆盖当前 URL 与模板 URL）→ ④ 删 `<agentDir>/skills/plugin-<id>/` → ⑤ 若 `managedBinary` 存在，删 `<agentDir>/bin/<fileName>`（绝不删系统 PATH 命令）→ ⑥ 删 `agent_plugins[id]`；
  - 在 `AgentSessionService` 上向 `PluginService` 暴露注入接口 `listSkills()`、`getDisabledSkills()`、`setSkillDisabled(name, disabled)`，**严禁 `src/main/ipc/plugin.ts` import `src/main/ipc/agent.ts`**。
- **子能力勾选不变量（保留 v1）**：多服务插件安装后，子能力勾选仅切换 `mcp.json` 中对应 server 的 `enabled` 标志，不销毁凭证与配置；只有卸载才整体移除。

### 3.3 运行时 PATH 注入、托管 CLI 生命周期与 `will-quit` 回收（关闭 P0-3）

- 扩展 [src/main/services/agentRuntimeEnv.ts](../../src/main/services/agentRuntimeEnv.ts) 的 `initAgentRuntimeEnv`：将 `<agentDir>/bin` 加入 PATH 前置列表（启动时存在即前置，首次安装 CLI 插件创建后热追加进 `process.env.PATH`，实测 `getShellEnv()` 每次执行实时读取，立即对新会话生效；不污染系统 PATH，保便携模式随包迁移）；
- CLI 子进程管理：默认超时（下载 `120s` / 探测 `10s` / 登录 `180s`）、独立取消通道 **`plugin:cancel-cli-action`**、取消与超时执行进程树强杀（Windows `taskkill /pid /T /F`）；
- **退出清理接线**：在 `src/main/ipcHandlers.ts:69-83` 的 `will-quit` 屏障（3000ms 超时）中调用 `pluginService.dispose()`，统一终止在途 CLI 子进程与 OAuth loopback 回调服务。

### 3.4 连接探针与 OAuth 2.1 内核复用（关闭 P0-1 / P1-1 / P1-3）

全部深导入收口在 [src/main/services/mcpKernelBridge.ts](../../src/main/services/mcpKernelBridge.ts)（集中管理类型收窄，升级 pi 时复查路径、签名与 asar 动态导入探针）：

1. **Step 1A 前移 `McpOAuthCredentialStore` 注入（关闭 P0-1）**：
   - 在 **Step 1A**（而非 1B）即从 `dist/core/auth-storage.js` 导出 `FileAuthStorageBackend`、`InMemoryAuthStorageBackend`，从 `dist/extensions/mcp/runtime.js` 导出 `McpServerConnection`、`McpOAuthCredentialStore`、`signInMcpServer`、`McpSignInCancelledError`；
   - 主进程启动时构造单实例 `credentialStore = new McpOAuthCredentialStore(new FileAuthStorageBackend(join(agentDir, 'mcp-auth.json')), agentDir)`，并立即传入 `AgentSessionService` 的 **`createMcpExtension({ credentials: credentialStore })`**——彻底消除免 Key HTTP 插件触发 `%USERPROFILE%\.pi\agent\mcp-auth.json` 创建或误发外部 CLI token 的漏洞。
2. **未落盘「测试连接」探针（Step 1A，关闭 P0-1 / P1-1）**：
   - `plugin:test-connection` 接收插件草稿对象（`PluginTestConnectionInput`），由主进程统一完成模板占位替换、可选空头剥离及内核 `validateMcpServerConfig` 校验（杜绝渲染层复制模板逻辑与 `!command` 意外执行）；
   - 构造临时 `McpServerConnection` 时强制设 **`config.timeout = 10`**（覆盖内核默认 `60s × 3` 重试 = `180s` 挂死风险），并外包 `10s` 超时定时器与 `finally { await conn.close() }`；
   - **探针凭据策略**：未落盘 / 非 OAuth 探测强制传 `new McpOAuthCredentialStore(new InMemoryAuthStorageBackend())`（零磁盘 IO 与锁文件）；对已授权 OAuth 插件做连通测试时复用真实 `credentialStore`，让刷新令牌轮转结果正常落盘，避免空或只读包装丢失旋转后的 token；
   - `conn.state === 'needs-auth'` 结构化返回 `{ ok: false, needsAuth: true, error }`；
   - **故障隔离**：若 `mcpBridgeError` 非空（MCP 内核加载失败），`plugin:list` 必须降级返回 MCP 插件错误态，**不得连带打挂 CLI 插件（飞书）**。
3. **Step 1B OAuth 2.1 三项内核约定（关闭 P1-3）**：
   - **CIMD / DCR 策略**：默认沿用内核 `APP_NAME="pi"` 走 CIMD（授权页会展示 `pi`）；若 Step 0 实测某厂商拒绝 CIMD 或需要特定注册方式，在 manifest 配置 `oauth.clientRegistration: 'dcr'`（仅在必要时偏离默认值，不魔改内核）；
   - **预探 `challenge`**：设置页未建会话时无 `connection.challenge`；若某服务依赖 401 `WWW-Authenticate` 返回非标准 `resource_metadata` 或必填 `scope`，登录编排先以 `InMemoryAuthStorageBackend` 轻探一次捕获 `challenge`，或读取 manifest `oauth.scope`；
   - **回调 URL 预检**：`pi-mcp/dist/oauth/loopback.js:48-55` 中 `promptForRedirectUrl` 一旦 resolve 非法 URL 会直接打断 `Promise.race` 并**关闭整个 loopback 监听服务**。`plugin:submit-oauth-redirect` 必须在宿主侧校验 URL 合法、包含 `code` 或 `error` 且带 `state`，并与本次授权地址中的 `state`、`redirect_uri` 匹配后才 resolve；非法或不匹配的粘贴直接返回错误提示让用户重粘，不毁掉浏览器登录。
   - **继承义务**：先用标准 OAuth 2.1 服务（**Notion**）打通并实测刷新，再接钉钉 / Figma / Atlassian；在 Step 1B 定型并文档化 `list_mcp_resources` / `list_mcp_resource_templates` / `read_mcp_resource` 三个资源工具的去留。

### 3.5 双视图关系、备份隔离与 IPC 契约

- **归属判定与防误删**：`agent_plugins` 已记录该插件 **且** `serverName` 命中其 manifest 模板名集合；原始层隐藏删除按钮并显示托管徽章，保留 `exposure` / 信任 / 日志编辑；用户手改 `mcp.json` 删除插件 server 时卡片如实呈现缺失/待配置。
- **备份隔离（关闭 P1-4）**：修改 `src/main/services/backupService.ts:365-367, 845-848`，导出与恢复 `agent/skills` 时显式跳过 `plugin-*` 托管目录（文档说明插件状态、明文凭据与托管 CLI 不随常规备份跨机迁移，目标机按需重装重建）。
- **IPC 与 Preload 域拆分**：新建 `src/main/ipc/plugin.ts`（经 `src/main/ipc/context.ts` 注入 `pluginService`）与 `src/preload/domains/plugin.ts`（汇总至 `src/preload/index.ts`、`src/preload/index.d.ts`）。**渲染层直接消费从 `API` 派生的 `window.api`（见 `src/renderer/src/env.d.ts:10`），不再沿用旧 `AgentIpcApi` 强制转型（P2-5）**。

通道族 `plugin:*`（统一 `{ success, data?, error? }`，具体 payload 类型见 `src/shared/types/plugin.ts`）：

- `plugin:list` → `{ plugins: PluginView[]; mcpBridgeError?: string }`
- `plugin:install` `PluginInstallInput` → `{ plugin: PluginView }`
- `plugin:uninstall` `{ id: string }` → `{}`
- `plugin:set-enabled` `{ id: string; enabled: boolean }` → `{ plugin: PluginView }`
- `plugin:set-capability` `{ id: string; serverName: string; enabled: boolean }` → `{ plugin: PluginView }`
- `plugin:set-credential` `PluginCredentialInput` → `{ plugin: PluginView }`
- `plugin:test-connection` `PluginTestConnectionInput` → `PluginTestConnectionResult`
- `plugin:start-oauth` `{ id: string; serverName: string }` / `plugin:cancel-oauth` `{ id: string; serverName: string }` / `plugin:submit-oauth-redirect` `{ id: string; serverName: string; url: string }`（Step 1B）
- `plugin:cli-action` `{ id: string; action: 'install' | 'init' | 'login' | 'status' | 'logout'; args?: Record<string, string> }` / **`plugin:cancel-cli-action`** `{ id: string }`（Step 1A）
- 事件推送：`plugin:auth-event`（payload：`PluginAuthEvent`）

### 3.6 安全与权限边界（关闭 P0-2 / P1-5）

- **凭据与 PATH 目录保护根（P0-2，Step 1A 必做）**：
  - 在 `src/main/services/AgentSessionService.ts:1336-1341` 的 `extraProtectedRoots` 新增：`join(this.agentDir, 'mcp.json')`、`join(this.agentDir, 'mcp-auth.json')`、`join(this.agentDir, 'bin')`；
  - 在 `src/main/services/permissionPolicy.ts:250-258` 的 `SENSITIVE_FILE_BASENAMES` 新增 `'mcp-auth.json'`；
  - 单测验证：默认 `auto` 模式下 `read` 读取 `mcp.json`/`mcp-auth.json` 被拦截询问；写入 `<agentDir>/bin` 被硬拒；Agent 通过 PATH 裸名执行 `lark-cli ...` 不产生该目录路径参数、不被误拦截。
- **MCP 权限继承**：默认不信任（`readOnlyHint` 自动放行 / 非只读逐次询问 / `destructiveHint` 恒询问）；`readonly` 模式拒绝一切 MCP 调用；`bypass` 模式不豁免未信任服务器的非只读工具。
- **项目级 `.pi/mcp.json` 永久不启用**；CLI 载体强校固定版本与 SHA-256，解压防 zip-slip；`mcp.json` 与 `mcp-auth.json` 本机明文存储风险写入用户文档；IPC 日志与错误输出禁打印完整 API Key、Token 或授权码。
- **飞书 CLI `bypass` 模式口径（P1-5）**：已如实核实 `permissionPolicy.ts:1066` 在 `bypass` 模式下会自动放行 Shell 通道的 `lark-cli`，向导须明确告知用户；高危写子命令的 `bypassRequiresApproval` 规则后续按真实使用跟进加固。

---

## 四、设置页前端设计：Agent → 插件市场与 MCP 归并

### 4.1 信息架构评估与决策（是否将 MCP 归入 `插件`）

| 维度 | 方案 A（推荐）：`插件` 归并 MCP，原标签收敛为 `Skills` | 方案 B（不推荐）：新增 `插件`，MCP 留在 `Skill 和 MCP` |
| --- | --- | --- |
| **二级标签结构** | `模型与供应商` \| `插件` \| `Skills` \| `会话` \| `规则与记忆`（5 项）<br>`AgentSettingsSection = 'models' \| 'plugins' \| 'skills' \| 'sessions' \| 'context'` | `模型与供应商` \| `插件` \| `Skill 和 MCP` \| `会话` \| `规则与记忆`（5 项） |
| **用户心智与闭环** | 9/10 预置插件底层即 MCP Server（共用 `mcp.json`），同页完成“安装 → 调 `exposure`/信任 → 查日志”闭环；自定义 MCP 本质即“手动添加的插件” | 用户心智分裂：装插件在一页、调信任/查错误在另一页，防误删归属联动被拆散 |
| **命名清晰度** | 原 `Skill 和 MCP` 释放后正名为 `Skills`，职责单一、消除语义打架 | `插件` 与 `Skill 和 MCP` 明显重叠 |
| **窄屏布局** | 5 个短标签总宽与原 4 项接近，单行分段控件无溢出 | 同左 |

**结论**：采用**方案 A**。三项风险与缓解：① 原始 MCP 参数打扰普通用户 → 用「发现 / 已安装 / 自定义 MCP」三视角隔离；② 飞书 CLI 不在 `mcp.json` → 原始层标题标明「自定义与底层 MCP 服务器」并注“官方 CLI 插件不在此列”；③ 深链兼容 → `AGENT_ANCHOR_SECTIONS` 保留 `'settings-section-agent-capabilities': 'skills'`（并同步登记至 `src/renderer/src/store/appStore.ts:70-79` 的 `LEGACY_SETTINGS_ANCHOR_MAP`），新增 `'settings-section-agent-plugins': 'plugins'` 与 `'settings-section-agent-mcp': 'plugins'`（**同时透传 `custom-mcp` 子视角给 `AgentPluginsSettings`，防止 `scrollIntoView` 落在隐藏 DOM 上失效，P1-6**）。

### 4.2 `插件` 标签页整体布局与三视角设计

顶部单行工具栏：左侧三段分段切换 `发现` | `已安装 (N)` | `自定义 MCP (M)`（复用 `bg-surface-subtle p-0.5` + `bg-surface-elevated shadow-sm`，三视角常驻 DOM 以 `hidden` 切换保草稿）；右侧**直接复用 `src/renderer/src/components/ui/FormControls.tsx:66-109` 的 `SearchInput`（P2-2）** + 次按钮 `+ 自定义 MCP`（切换视角并递增 `externalAddNonce` 打开添加表单）。

1. **视角 1：`发现`（插件市场）**
   - 分类筛选胶囊对齐 `PluginCategory` **全部 4 类（关闭 P2-1）**：`全部` / `办公协作` / `笔记与知识库` / `检索与抓取` / `开发与设计`；
   - **2 列自适应网格**（`grid-cols-1 xl:grid-cols-2 gap-3`）；
   - 卡片（`rounded-xl glass-panel p-4`）：36×36 品牌图标槽（`rounded-lg bg-surface-panel border border-border-subtle`，20px `AppIcon`）、名称、载体微标（`远程 MCP` / `官方 CLI`）、状态胶囊、最多两行描述；右上角主动作区——未安装显示「安装」（免配置即装即启用，需鉴权直接弹 `PluginSetupModal`），已安装显示共享 **`ToggleSwitch`** +「配置」。
2. **视角 2：`已安装`（集中管理）**
   - **单列宽卡片列表**：品牌图标、名称、载体微标、状态胶囊、`ToggleSwitch`（`部分启用` 点击向目标态拉齐）、「配置 / 重新授权」、「测试连接」、「卸载」（二次确认弹窗）；
   - 多服务插件（钉钉）行内展开**子能力勾选列表**（checkbox 即时切换 `enabled` 不毁凭证，未配置项显示「待配置」）；
   - 底部极简元信息条展示工具数 / CLI 状态或首行报错，并提供「查看 Skill」（跳转 `Skills` 标签并触发刷新）与「高级 MCP 设置」（切至 `自定义 MCP` 并传递 `focusServerName` 高亮定位）。
3. **视角 3：`自定义 MCP`（承载 `AgentMcpSettings` 原始高级层）**
   - 顶部附 `text-caption text-fg-muted` 边界说明；
   - 复用 `AgentMcpSettings` 全部能力，对归属插件的 server 显示「由 `<name>` 插件托管」徽章、隐藏原始删除按钮并提供回跳。

### 4.3 统一配置与授权向导（`PluginSetupModal`）

统一采用项目标准 **`ui/Modal`**（`variant="glass"`、`size="lg"`、`backdrop="none"`，`busy` 时禁关；`ModalHeader` 显式覆盖 `iconClassName` 避免品牌图标被默认 `text-primary` 染蓝，P2-2），顺手清理 `SettingsPage.tsx:689` 过时的“无二级弹窗”注释（P2-5）。支持 5 种向导形态：

- `none`：免密钥说明 +「测试连接」；含 `dualAuth` 时提供「升级填写 API Key / 登录账号」切换条；
- `api-key`：逐字段输入（`secret` 默认密码框支持明暗切换、标注 `optional`、二次编辑占位“留空保持不变”+「清除」按钮、附官方获取外链）+ 草稿态「测试连接」+「保存」；
- `paste-url`：按子能力分组（支持部分配置勾选）+「去生成接入链接」+ URL 输入 + 单项「测试连接」+ 30 天到期提示 +「保存」；
- `oauth`：单服务或按子服务分组的「打开浏览器授权」+ 进度 +「取消」+「粘贴回调链接」回退输入框（提交后由主进程预检合法性，不毁 loopback 监听，Step 1B）；
- `cli-interactive`：飞书四步进度条（`1. 安装 CLI（下载校验 / 手动导入 / 复用本机）` → `2. 初始化应用` → `3. 浏览器授权` → `4. 验证登录态`）+ 取消按钮（`plugin:cancel-cli-action`）+ 若 Step 0 锁定路线 B 则内嵌受控 PTY 终端 + 明确提示 `bypass` 模式放行风险。

**卸载二次确认弹窗**：`ui/Modal`（`size="sm"`，危险主按钮 `bg-danger-fill text-on-fill`），明确列出移除项并强调不删除系统 PATH 中的命令。

### 4.4 状态机、常驻 DOM 刷新与视觉 Token 约束

| 状态标签 | 适用场景 | 语义色角色（`rounded-full text-tiny font-semibold`） |
| --- | --- | --- |
| `未安装` | 未安装插件 | `bg-surface-hover text-fg-muted` |
| `免密钥可用` | `none` 或 `optionalCredentials` 未填且已启用 | `bg-info/10 text-info` |
| `待授权` | 需填写凭证 / OAuth 未登录 / CLI 未登录 / 部分未配置 | `bg-warning-tint/10 text-warning` |
| `已启用` | 全部已配置子能力启用且鉴权就绪 | `bg-success/10 text-success` |
| `部分启用` | 多 server 插件仅部分子能力启用 | `bg-warning-tint/10 text-warning` |
| `授权已到期` | 超过 `expiresInDays`（结合 `credentialUpdatedAt`） | `bg-danger/10 text-danger` |
| `连接异常` | 最近一次 notify / 探针 / CLI 状态报错 | `bg-danger/10 text-danger` |

关键约束：

- **常驻 DOM 双向同步（关闭 P1-6）**：
  - `AgentSkillsSettings` 新增 `active?: boolean` 与 `refreshNonce?: number`，在 `插件` 页装/卸/启停后或切回 `Skills` 标签时重拉 `agentListSkills(agentDir)`；
  - `AgentMcpSettings` 新增 `pluginOwnedMap`、`onManagePlugin`、`externalAddNonce`（编辑表单脏态下不丢草稿）、`onMutated?: () => void`、`focusServerName?: string | null`、`active?: boolean`、`refreshNonce?: number`（隐藏态停止 5s 空轮询）。
- **并发防重与生效提示**：按插件维护 `busyAction`；写入 `mcp.json` 后非阻塞提示「配置已更新，新会话自动生效」。
- **共享 `ToggleSwitch` 与 `AppIcon` 规范（P2-2）**：从 `AgentMcpSettings.tsx:625` / `AgentSkillsSettings.tsx:260` 抽离轻量 `ToggleSwitch` 复用；`AppIcon.tsx` 新增单色品牌 SVG 须用 `fill="currentColor"`（适配深色主题）并透传 `{children}` 支持 `<title>`；新增组件严守 `DESIGN.md` 图标尺寸档位（`12/14/15/16/19/20/24`，禁 `size={13}`）、字号 token（禁 `text-[Npx]`/`z-[N]`）与无 `dark:` 分支规范，验收覆盖浅/深色双主题。

### 4.5 前端组件拆分与文件落点

- [src/renderer/src/pages/SettingsPage.tsx](../../src/renderer/src/pages/SettingsPage.tsx)（含清理 L689 过时注释）
- [src/renderer/src/store/appStore.ts](../../src/renderer/src/store/appStore.ts)（`LEGACY_SETTINGS_ANCHOR_MAP` 登记旧锚点兼容）
- `src/renderer/src/components/ui/ToggleSwitch.tsx`（轻量共享开关，复用至插件/MCP/Skills）
- `src/renderer/src/components/workbench/agent/AgentPluginsSettings.tsx`
- `src/renderer/src/components/workbench/agent/plugins/PluginMarketCard.tsx`
- `src/renderer/src/components/workbench/agent/plugins/PluginInstalledRow.tsx`
- `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`
- [src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx](../../src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx) & [AgentSkillsSettings.tsx](../../src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx)
- `src/renderer/src/components/icons/AppIcon.tsx`

---

## 五、资源、打包与分期实施路线

### 5.1 资源与打包（关闭 P2-3）

- **Skill 模板**：置于 `build/skills/plugin-assets/<plugin-id>/skills/`（在 `internal/` 扫描根之外），自动被 `electron-builder.yml:51-52`（`build/skills → skill`）映射覆盖，无需新增 `extraResources`；
  - `src/main/services/bundledSkills.ts:21-25` 直接新增并导出 **`getPluginAssetsRoot()`**（不再从 `getBundledSkillsRoot()` 同级反推，避免 `internal/` 缺失时返回 `null`）；
  - `scripts/prepare-runtime.mjs:365-384` 的 `collectSkillDirs` **显式跳过 `plugin-assets` 目录**，并规定插件模板 Skill **零 npm 依赖**。
- **托管 CLI 二进制**：不打入安装包，按需校验下载至 `<agentDir>/bin/`（便携模式随包迁移）。

### 5.2 分期实施路线

| 阶段 | 周期估算 | 核心交付 | 关键门禁 |
| --- | --- | --- | --- |
| **Step 0：Spike 与前置补齐** | 1–2 天 | ① 补齐 MCP 一期三项遗留验收（resume 挂载、worker 专项、退出破坏式实测）；② 实测 1A 端点（Firecrawl 免 Key 与 Bearer、腾讯文档裸 Token Header、Context7、Exa、GitHub PAT）；③ 实测飞书 `lark-cli` Windows Release 下载校验、macOS quarantine、`.cmd` 复用与交互路线（锁死路线 A 非交互参数或路线 B PTY）；④ 实测 1B OAuth 2.1（Notion 先行，核验 CIMD/DCR 与钉钉子服务清单） | 三项遗留验收全过；路线、钉死版本号与兼容性落档 |
| **Step 1A：底座安全修复 + 双载体基建 + 6 款免 OAuth 插件** | ~1.5 周 | **安全与隔离前置**：`McpOAuthCredentialStore` 注入前移至 Step 1A（P0-1）+ `extraProtectedRoots` 与 `SENSITIVE_FILE_BASENAMES`（P0-2）+ 修复 `McpConfigService.removeServer` 信任键 Bug（P0-5）+ `BackupService` 排除 `plugin-*`（P1-4）+ `will-quit` `pluginService.dispose()`（P0-3）；<br>**基建**：`src/shared/types/plugin.ts` + `pluginRegistry` + `PluginService` + `McpServerConnection` 探针（`InMemoryAuthStorageBackend` + 10s 超时）+ `agentRuntimeEnv` `<agentDir>/bin` PATH 注入 + `getPluginAssetsRoot()` + `prepare-runtime` 跳过 `plugin-assets` + `plugin` IPC/Preload 域；<br>**前端与首批**：`Agent → 插件` 三视角 + `PluginSetupModal` + `Skills` 刷新与 `MCP` 托管联动 + 6 款插件（Firecrawl / 飞书 CLI / 腾讯文档 / Context7 / Exa / GitHub PAT） | 端到端闭环 + 安全回归单测 + 独立 worker 审核 + 打包验证 |
| **Step 1B：OAuth 2.1 宿主编排 + 4 款插件** | ~3–4 天 | `signInMcpServer` 宿主编排（`challenge` 预探、回调 URL 预检、`dualAuth` 互切清理）+ `PluginSetupModal` OAuth 分组流 + Notion / 钉钉 / Figma / Atlassian 上线 + 资源工具去留定型 | Notion 先行验收 + 刷新与回退实测 + 独立 worker 审核 |
| **Step 2：后续迭代** | 按需 | 模板版本升级机制；官方 MCP Registry 发现浏览；飞书 CLI 高危子命令 `bypassRequiresApproval` 加固；飞书商店 ISV（待企业主体）；自研轻量邮箱连接器；Anthropic `plugin.json` 导入/导出 | — |

---

## 六、验收标准

每阶段开发完成后必须经**独立 worker 全面审核**（对照本文档逐项核验功能、安全与 UI 一致性），发现问题返修后复核。

### Step 0 验收（前置门禁）

1. MCP 一期遗留三项实测留证：resume 路径 deferred 工具恢复一致；worker 专项（白名单交互 / 审批归因 / `releaseWorkerSession` 后进程回收）全过；应用退出破坏式实测无孤儿 stdio 子进程；
2. 1A 端点契约表格落档（Firecrawl 免 Key 3 工具 vs Bearer 全量、腾讯文档 `Authorization` 裸 Token 格式、Context7/Exa/GitHub PAT）；
3. `lark-cli` 交互路线二选一锁死、SHA-256、薄路由 Skill 内容及 Windows `.cmd` 复用与 macOS quarantine 结论落档；
4. 1B OAuth 2.1 兼容性（CIMD vs DCR）、钉钉子服务清单与最终形态（OAuth 或 `paste-url`）落档。

### Step 1A 验收

1. **零污染与安全回归（P0-1 / P0-2 / P0-5 单测 + 实测）**：安装并使用 Context7 / Exa / Firecrawl 免 Key 后，`%USERPROFILE%\.pi\agent\mcp-auth.json` **零生成**；`auto` 模式下 `read` 读取 `<agentDir>/mcp.json` / `mcp-auth.json` 被拦截询问，写入 `<agentDir>/bin` 被硬拒，裸名执行 `lark-cli` 不误拦截；`McpConfigService.removeServer` 单测验证删除带连字符服务器后归一化信任键彻底清零（重装为 `trusted: false`）；
2. **UI、刷新与深链**：顶部 6 项导航不变，`Agent` 下 5 项为 `模型与供应商 | 插件 | Skills | 会话 | 规则与记忆`；4 类筛选胶囊完整（含 `笔记与知识库`）；`SearchInput`、`ToggleSwitch` 与 `PluginSetupModal` 在浅/深色双主题下无异常；插件页装/卸/启停后切 `Skills` 即时刷新；`自定义 MCP` 修改后切回 `已安装` 即时同步；`settings-section-agent-capabilities` 与 `settings-section-agent-mcp` 深链准确落位到目标页签与子视角；
3. **免 Key、延迟落盘与探针**：免 Key 插件不发空 `Authorization` 头；需鉴权插件点击「安装」后在 `PluginSetupModal` 取消时 `mcp.json` / `agent_plugins` 零残留；草稿态「测试连接」10s 超时可控、返回 `needsAuth`/`toolCount`/`error`、结束后零残留连接；`mcpBridgeError` 模拟下飞书 CLI 仍可正常列出与操作；
4. **飞书 CLI 全流程与退出清理**：`net.fetch` 下载校验（错 SHA-256 被拒、zip-slip 被拒）→ Step 0 锁定路线完成初始化与登录 → Agent 命中薄路由 Skill 完成真实任务 → `plugin:cancel-cli-action` 与 `will-quit` 无挂起子进程 → 卸载后受管二进制、Skill 目录、`agent_plugins`、`agent_disabled_skills` 四处清净且不动系统 PATH；
5. **Skill 键语义与备份隔离**：安装前 frontmatter `name` 冲突检查生效；卸载先清 `agent_disabled_skills` 再删目录（重装后 Skill 默认启用）；`BackupService` 单测确认导出与恢复跳过 `plugin-*`；
6. **构建与打包**：`pnpm run lint`、node/web 两侧定向 `tsc --noEmit`、`vitest.config.markdown.ts` 单测、`pnpm run build` 全绿；NSIS 安装包下 `plugin-assets` 可达、便携模式 `<agentDir>/bin` 随包迁移正常。

### Step 1B 验收

1. **Notion 先行通过**：浏览器 OAuth → loopback 回调 → token 落盘 `<agentDir>/mcp-auth.json` → 调用成功 → 自动刷新；**非法回调 URL 预检报错但不毁 loopback 服务**、合法粘贴回退成功；取消与失败无悬挂状态；
2. **`dualAuth` 切换与多服务**：Firecrawl / GitHub 互切模式时旧 `Authorization` 头或旧 OAuth token 正确清除；钉钉多子服务部分配置/逐项授权与其余 3 款（Figma / Atlassian）实测通过；
3. **收口**：`%USERPROFILE%\.pi` 零文件生成；明文风险写入用户文档；`list_mcp_resources` 等 3 个资源工具去留定型；全量构建检查与独立 worker 复审通过。

---

## 七、风险与约束

- **飞书正式商店主体阻塞**：个人开发者无法满足 ISV 入驻资质，商店应用公开分发保持“阻塞”标注；当前采用 MIT 官方 `@larksuite/cli` 交付；
- **飞书 CLI 权限与初始应用门槛**：`bypass` 模式下 Shell 通道 `lark-cli` 会被自动放行，且首次 `config init` 需创建个人应用，均须在向导坦诚告知；
- **DCR / CIMD 兼容性差异**：默认走内核 CIMD（`APP_NAME="pi"`），不兼容者切 `dcr` 或降级 PAT / `paste-url`，**不魔改内核协议**；
- **免费额度与限流变化**：Firecrawl / Exa / Context7 免 Key 试用受按 IP 限流与上游策略影响，UI 标明“免费试用限流，填写 API Key 解锁完整能力”；
- **深导入脆弱性**：`mcpKernelBridge.ts` 集中覆盖 `config.js` / `runtime.js` / `oauth.js` / `auth-storage.js`，pi 升级必须核验导出签名及 asar 动态导入探针；
- **明文凭据风险**：`mcp.json` 与 `mcp-auth.json` 为本机明文存储（不随常规备份迁移），受 `PermissionEngine` 保护根防护且日志脱敏；
- **明确不做的事**：不做远程插件市场与运行时热下发；不做插件沙箱隔离；不做自动模板升级迁移；不支持 legacy SSE；不引入 AGPL-3.0 代码（如 Cherry Studio）；不做 Google Workspace / 企业微信 / 首批 WebDAV 与高德。

---

## 八、推进顺序与文档归档

1. 执行 **Step 0**（补齐 MCP 一期三项遗留验收 + 全量 1A/1B 端点与飞书 CLI 交互/安全实测 spike），回填钉死版本号、子服务清单与路线结论；
2. 落地 **Step 1A**（安全与隔离修复 + 双载体 `PluginService` + `McpServerConnection` 探针 + `<agentDir>/bin` PATH 注入 + `plugin` IPC/Preload 域 + `Agent → 插件` 三视角与 `PluginSetupModal` + 6 款免 OAuth 插件）→ 独立 worker 审核与验收；
3. 落地 **Step 1B**（`signInMcpServer` 宿主编排 + `dualAuth` 切换清理 + Notion 先行 → 钉钉 / Figma / Atlassian + 资源工具去留定型）→ 独立 worker 审核与验收；
4. 全部验收通过并稳定后，将本文档移入 `docs/archive/`。
