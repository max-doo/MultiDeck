> Created: 2026-12-26 (UTC+08:00)  
> Status: Research & Architecture Handoff（待本地 Agent 接手实测与落地）

# Google Flow 插件深度调研与本地 Agent 交接文档

本文整理了关于为 **MultiDeck（MultiChat-desk）** 开发 **Flow 插件**（接入 Google Flow 生图 / 生视频能力）的开源生态调研、结合项目现有插件与浏览器底座的架构评估、关键产品约束以及交接给本地 Agent 的分步执行清单。

---

## 一、需求目标与核心产品约束

### 1.1 目标
- 新增一款名为 **Flow** 的 Agent 插件，让 Agent 能够通过工具调用 **Google Flow**（`flow.google.com` / `labs.google/fx/tools/flow`）生成图片（Nano Banana / Imagen）和视频（Veo 3.1 / Omni）。
- Google Flow 目前没有官方公开 CLI 或 API Key，需通过**浏览器自动化**或**浏览器辅助鉴权 + 逆向协议直连**方式接入。

### 1.2 核心约束（对齐 MultiDeck 现状）
1. **按需下载，主程序安装包零增量**：必须接入 MultiDeck 现有插件体系（`src/shared/types/plugin.ts`、`src/main/services/plugins/pluginRegistry.ts`、`docs/agent/agent-plugin-system-design.md`），由用户在插件市场按需下载安装，**禁止把插件代码、Python/Playwright 运行时或重型依赖打包进 MultiDeck 安装包**。
2. **零外部包管理器强依赖**：MultiDeck 打包版 PATH 仅含随包 `node`，无 `npx` / `uvx`，不能要求普通用户自行配置 Python / npm / Playwright 环境。
3. **协议合规**：MultiDeck 许可证为 **Apache-2.0**，仅可复用 **MIT / Apache-2.0** 协议的开源代码，严禁拷贝 AGPL-3.0 代码。
4. **账号与费用安全**：非官方自动化运行在用户个人 Google 账号下，需告知用户受 Google Labs 服务条款约束，且必须防止 Agent 失控重试消耗视频积分。

### 1.3 用户提出的两条核心构想
1. **复用项目内置浏览器**：MultiDeck 已有内置浏览器与 `externalBrowserAuthService.ts` / `sessionCookieService.ts`（`persist:shared` 持久化 Google 登录态），评估能否直接复用实现后台无头操作，让用户“只在项目里登录一次 Google 账号即可使用”。
2. **Fork 改造并独立发布仓库**：若现有开源项目无法零改造直接接入，考虑将合适项目 Fork 后按 MultiDeck 插件规范改造、打包发布为独立 GitHub 仓库（GitHub Release），供用户安装插件时按需下载。

---

## 二、开源项目深度调研（2026 年 12 月现状）

目前 GitHub 上接入 Google Flow 的开源方案分为**混合协议直连**、**逆向 API 服务**与**纯 CDP 浏览器自动化**三类：

| 项目 | 技术栈 / 协议 | 核心实现路线 | Agent 接口形态 | 现状与复用评估 |
| --- | --- | --- | --- | --- |
| [`ffroliva/gflow-cli`](https://github.com/ffroliva/gflow-cli) | Python · **MIT**（持续活跃，v0.123+，每次发版均用真实 Flow 账号实测） | **混合架构（最优）**：默认无头浏览器仅用于签发 reCAPTCHA token，生图/生视频/轮询/下载走**直连 HTTP**；极少数未测 UI 形态按需回退界面 | 70+ CLI 命令（支持 `--json`、明确退出码）+ 41 个 MCP 工具（stdio / Streamable HTTP）+ 费用防误扣（`--no-spend`、`--dry-run`、错误返回 `charged: yes\|no\|maybe` 与 `next_action`） | **架构与功能首选**。缺点：PyPI 仅发 Python 源码包（依赖 Python >=3.11 与 Playwright），GitHub Release 无三端独立可执行目录包，无法零改造填进 `CliRuntimeTemplate.assets` |
| [`TheSmallHanCat/flow2api`](https://github.com/TheSmallHanCat/flow2api) | Python FastAPI / Docker · **MIT**（3.3k+ Stars） | **逆向 HTTP 协议 + 账号池**：支持本地浏览器过验证或第三方打码；覆盖 Nano Banana 2/3、Veo 3.1、Omni 1.2 Flash、对象分割（`CsdYNb`）、拆图层（`b7qELb`）、分层 SVG（`NY6MHc`）、2K/4K/8K 放大 | Gemini 官方格式 + OpenAI 兼容格式 + Flow 专用 REST 接口 | 面向服务端多账号池，不适合直接做桌面单机插件；但**底层 Flow HTTP 协议与模型映射最全**，是极佳的协议参考字典 |
| [`Zahed316/google-flow-cli`](https://github.com/Zahed316/google-flow-cli) | Node.js / npm · **MIT** | **原生 Chrome CDP（9222）+ DOM 自动化**：连接持久化本机 Chrome Profile，支持声明式 `flow.json` 多镜头串联与 Cloud CDN 直链下载 | CLI（`flow scene` / `flow run` / `flow doctor`）+ Node SDK + 零依赖 stdio MCP（`flow-mcp`） | Node 生态易读，但依赖全局 Playwright 与外部手动维护的 Chrome CDP 实例；纯 DOM 操控抗改版能力弱 |
| [`vynnlee/google-flow-mcp`](https://github.com/vynnlee/google-flow-mcp) | Node.js | **直连 CDP WebSocket**（绕过 Playwright 封装，低延迟），多语言 UI 匹配 + 实时读取积分余额 | MCP Server（含 `flow://credits`、`flow://session` 资源） | 轻量化 CDP 通信和积分遥测思路值得参考；同样属于纯 UI 操控且无独立二进制分发 |
| [`GabrielGargiuloDev/google-flow-mcp`](https://github.com/GabrielGargiuloDev/google-flow-mcp) | Node.js · Playwright + CDP | 基于 `TMSSS05/google-flow-browser-mcp` 针对新版 **Agent-first Flow UI** 和 **Windows** 加固 | MCP Server + PowerShell Chrome 启动脚本 + Claude Code Skill | 仅在坚持纯 UI 操控时有参考价值 |
| [`useapi/google-flow-api`](https://github.com/useapi/google-flow-api) | 商业托管服务（非开源自托管） | 第三方云端托管 REST API（需付费 token + 托管验证码） | REST API / Claude & Dify 插件 | 仅作能力与额度对照参考，不纳入自托管插件复用 |

### 调研结论
**当前没有任何一个开源项目可以“零改造直接填进 MultiDeck 插件清单”**：
- Python 路线（`gflow-cli`）协议最稳、功能最全，但缺跨平台独立目录包；
- Node 路线（`google-flow-cli` / `google-flow-mcp`）普遍依赖 npm/Playwright 且走纯 DOM 自动化，易受 Flow 前端频繁改版影响。

---

## 三、结合 MultiDeck 底座的架构决策结论

### 3.1 载体选择：`carrier: 'cli'` + 1 份薄路由 `SKILL.md`（优先于本地 `MCP`）

1. **符合 MultiDeck 插件选型原则**：`docs/agent/agent-plugin-system-design.md` 2.1 节已确立优先级：`远程托管 HTTP MCP > 预编译独立二进制 CLI > 避免本地社区 stdio MCP`。Google Flow 无官方远程 HTTP MCP，本地 `stdio` MCP 会在多会话与多 Worker 并发时放大常驻子进程面与退出回收风险；CLI 按需短生命周期调用、用完即退。
2. **避免工具 Schema 膨胀上下文**：`gflow-cli` 的 MCP 版暴露 41 个工具，而采用 `CLI + 薄路由 SKILL.md`（对齐已落地的 `feishu` / `computer-use`）平时几乎不占上下文，调用时通过 `--json` 获取结构化结果与明确的扣费状态字段。
3. **完全复用现有底座能力**：
   - `src/shared/types/plugin.ts` 的 `CliRuntimeAsset` 已支持 `layout: 'directory'`（`computer-use` 已验证：整体解压至 `agentDir/plugins/<id>/<version>/`）；
   - `CliRuntimeTemplate` 已完整支持 `probeCmd`、`statusCmd`、`initCmd`、`loginCmd`、`logoutCmd` 与 `kind: 'cli-interactive'`（`feishu` 已验证）；
   - 下载走 `net.fetch`（尊重系统代理）+ SHA-256 强校验 + zip-slip 防护 + 本地二进制手动导入兜底。
4. **必须补齐的权限护栏**：CLI 走 Shell 管道，在 `bypass` 模式下默认放行（见 `agent-plugin-system-design.md` 2.2.2 节）。接入 Flow CLI 时，必须在 `src/main/services/permissionPolicy.ts` 中对**会扣费的视频命令**（如 `gflow video *`、`gflow movie *`）配置 `bypassRequiresApproval`，而免费生图（`gflow image *`）与只读查询（`gflow auth status`、`gflow credits`）正常放行。

### 3.2 实现与分发路线：推荐“两阶段演进”

| 阶段 | 方案 | 优点 | 缺点 / 注意事项 |
| --- | --- | --- | --- |
| **阶段 1（首选、最快落地）** | **Fork `ffroliva/gflow-cli`（MIT）→ 独立仓库发 GitHub Release 目录包** | ① 直接复用经真实账号验证的混合架构（无头签发 reCAPTCHA + 直连 HTTP）；② 上游改协议时可直接 `git merge upstream` 同步修复；③ 零改动 MultiDeck 主程序浏览器代码，直接接入 `CliRuntimeTemplate`（`layout: 'directory'` + `cli-interactive`） | ① PyInstaller `--onedir` 目录包体积约 40–80 MB（按需下载可接受）；② 需改造默认浏览器策略优先调用本机 Chrome/Edge，避免额外下载 ~150 MB Playwright Chromium；③ 首次需通过弹窗登录一次独立 Chrome Profile（暂未直接复用 `persist:shared`） |
| **阶段 2（演进方向：原生无缝）** | **打通 MultiDeck 内置浏览器 `persist:shared` 会话** | 用户只需在 MultiDeck 内登录一次 Google 账号，即可无感使用 Flow；若后续用 TS 轻量化重写协议层并复用随包 `node`，插件包体可压到 <5 MB | ① 当前 `BrowserUseService` 只登记可见面板，需扩展后台隐藏 `BrowserWindow({ show: false, webPreferences: { partition: 'persist:shared', backgroundThrottling: false } })` 专门签发 reCAPTCHA；② 若完全自研 TS 协议层，后续 Flow 接口变动需自行跟进维护 |

> **关键取舍**：Google Flow 是非官方逆向接口，**持续跟踪接口与风控变动的维护成本远大于几十 MB 的按需下载体积**。因此阶段 1 强烈建议 Fork `ffroliva/gflow-cli` 蹭上游实测维护红利，而非从零重写全套协议。

### 3.3 必须提前规避的 4 个技术坑
1. **Flow 独立二次登录与 Labs 条款**：仅持有 `gemini.google.com` 的 Google Cookie 不一定能直接调 Flow，首次使用需完成一次 `Sign in to Flow` / 同意 Labs 条款。
2. **隐藏窗口 / 无头模式的 reCAPTCHA v3 风控**：若后续使用 Electron 隐藏 `BrowserWindow({ show: false })`，必须移除 UA 中的 `Electron/...` 标识、保持正常视口（如 `1280×800`）、关闭 `backgroundThrottling`，并对未扣费的 WAF 403 拒绝做有限次重试或降级弹出可见窗口。
3. **代理出口一致性**：在需要代理的网络环境下，浏览器登录与直连 HTTP 请求必须使用同一代理出口（`gflow-cli` 要求同时配置 `GFLOW_CLI_BROWSER_PROXY` 与 `HTTPS_PROXY`），否则极易触发 reCAPTCHA 403。
4. **防 Agent 失控扣费**：Nano Banana 生图通常走免费每日配额（0 Flow credits），Veo 3.1 / Omni 视频消耗积分；任何扣费请求严禁自动静默重试。

---

## 四、交接给本地 Agent 的执行清单（Runbook）

> 说明：由于此前云端会话无法直接在本机执行终端命令，**Step 1 的真机实测尚未执行**，请本地 Agent 从 Step 1 开始推进。

### Step 1：本机实测 `ffroliva/gflow-cli`（最高优先级，先验证再动代码）

在用户本机 Windows PowerShell 中执行以下验证流程（若用户访问 Google 需要本地代理，请先确认其本机代理端口并设置环境变量）：

```powershell
# 0. 可选：本机代理（如需代理，请替换为实际端口，并确保浏览器与 HTTP 同出口）
$env:GFLOW_CLI_BROWSER_PROXY = "http://127.0.0.1:<PORT>"
$env:HTTPS_PROXY = "http://127.0.0.1:<PORT>"

# 1. 安装（优先 uv，不污染全局环境；无 uv 可用 pip install gflow-cli）
uv tool install gflow-cli

# 2. 用本机真实 Chrome 完成一次登录（Profile 持久化在 %LOCALAPPDATA%\ffroliva\gflow-cli\profile_default\）
gflow auth login --browser chrome

# 3. 探活验证（不启动浏览器、不扣积分）
gflow auth status
gflow credits user --json

# 4. 免费生图实测（0 积分，验证无头 reCAPTCHA 签发 + 直连 HTTP）
gflow image t2i "minimalist red apple on a wooden desk, studio lighting" --json
```

**本步必须记录的 4 项实测结论**：
- [ ] `gflow auth login --browser chrome` 是否无需下载 ~150 MB Playwright Chromium 即可直接拉起本机 Chrome？如果仍要求 `playwright install chromium`，记录具体报错与源码位置（供 Step 2 改造）。
- [ ] `gflow auth status` 与 `gflow credits user --json` 的返回结构与退出码是否稳定。
- [ ] `gflow image t2i ... --json` 返回中的 `route`（是否为 `direct`）与 `visibility`（是否为 `headless`）、总耗时、图片落盘路径。
- [ ] 若出现 `WafRejectionError` / 403 或登录拦截，记录完整错误 JSON（`charged` / `next_action`）与复现条件。

### Step 2：评估 Fork 改造与独立打包（仅在 Step 1 验证通过后执行）

1. 检查 `ffroliva/gflow-cli` 源码中的浏览器启动逻辑，确认能否将默认浏览器通道设为优先复用本机 Chrome / Edge（`channel="chrome"` / `channel="msedge"`），彻底免除 Playwright Chromium 下载。
2. 编写最小 PyInstaller `--onedir`（或 Nuitka）打包脚本，在本地验证打包出的独立目录在**脱离 Python 虚拟环境**的情况下能否正常运行：
   - `gflow.exe --version`
   - `gflow.exe auth status`
   - `gflow.exe image t2i ... --json`
3. 测量 Windows x64 压缩包体积并设计 GitHub Actions 跨平台 Release 流水线（`win32-x64.zip`、`darwin-arm64.tar.gz`、`darwin-x64.tar.gz`、`linux-x64.tar.gz` + SHA-256 校验值）。

### Step 3：接入 MultiDeck 插件体系（参考 `computer-use` 与 `feishu`）

核对并按需修改以下文件（**严禁破坏主程序安装包零增量约束**）：
- `src/main/services/plugins/pluginRegistry.ts`：新增 `id: 'flow'` 的 `PluginManifest`（`carrier: 'cli'`、`category: 'automation'` 或新增多媒体分类、`cliRuntime` 使用 `layout: 'directory'` + `probeCmd`/`statusCmd`/`loginCmd`/`logoutCmd`、`auth: { modeId: 'cli', label: '登录 Google Flow', kind: 'cli-interactive' }`）。
- `src/main/services/plugins/pluginCliRuntime.ts`：确认 `layout: 'directory'` 与 `cli-interactive` 组合路径（`statusCmd` / `loginCmd` / 代理环境变量透传）是否完全兼容，必要时补单测。
- `src/main/services/permissionPolicy.ts`：为扣费视频子命令（如 `gflow video`、`gflow movie`）增加 `bypassRequiresApproval` 护栏并补单测。
- `build/skills/plugin-assets/flow/skills/flow-cli/SKILL.md`：编写薄路由 Skill（告知 Agent 生图免费、生视频扣费、强制 `--json`、先查 `gflow auth status` / `gflow credits`、遇 `charged: "maybe"` 禁止自动重试）。

### Step 4（可选二期探索）：复用 MultiDeck `persist:shared` 登录态

若希望消除“主程序已登录 Google，装 Flow 插件后还要在独立 Chrome 再登一次”的割裂感，可进一步评估：
- 核对 `src/main/services/sessionCookieService.ts` 的 `exportGoogleCookiesForCdp`，验证能否将 `persist:shared` 中的 Google / Flow Cookie 安全导入到 `gflow-cli` 的 Profile 或通过本地受控 CDP 端口共享会话；
- 或在主进程验证一个共享 `persist:shared` 的隐藏 `BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })` 加载 `flow.google.com` 并签发 reCAPTCHA v3 token 的成功率。
