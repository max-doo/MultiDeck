

## 2026-12-24

### 20:57 | Antigravity

- done: 修复插件托管 MCP 折叠区块误用 bg-surface-subtle/60 导致浅色模式下变成 60% 黑灰底色的问题
- modified:
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
- lesson: surface-subtle/surface-hover/surface-panel 在 tailwind.config.js 中使用固定 alpha 变量（无 <alpha-value>），禁止追加 Tailwind /透明度 修饰符，否则会把原 0.04 透明度覆盖成 0.6 纯黑

### 20:56 | Antigravity

- done: 重构自定义 MCP 列表与表单弹窗：分离插件托管的底层 MCP 为默认折叠区块，将 MCP 新增/编辑表单迁入统一 Modal（glass）并按 DESIGN.md 重排样式
- modified:
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentPluginsSettings.tsx`

### 20:47 | Antigravity

- done: 收紧 browser-use 决定性动作检测：区分真实导航链接与操作控件、分开检测 text 与 ariaLabel、剥离描述态/时间/名词短语并限制链接/控件长度与元信息模式，同时将 browser_type 触发收窄为 submit=true；补全单测消除头条「2小时前发布」文章链接误报
- decision: 保留短操作链接（如 <a href='/checkout'>去结算</a>、<a href='/pay'>Pay now</a>）和伪按钮链接（# / javascript:）的不可逆拦截，同时放行长标题/元信息内容卡片链接；描述态短语采用先剥离再匹配词表以保留复合按钮里的真实动作词（如「删除已发布文章」仍命中删除）
- added:
  - `src/main/services/browserUse/consequentialActions.test.ts`
- modified:
  - `src/main/services/browserUse/consequentialActions.ts`
  - `src/main/services/browserUse/BrowserUseService.ts`
- lesson: browser-use 决定性动作判定不可把 text 与 ariaLabel 拼接做裸中文子串匹配，必须结合 tag/href、元信息特征与描述态短语剥离，避免文章时间戳（如「2小时前发布」）绕过域名授权与 bypass 强弹审批
- unresolved: 需在 pnpm run dev 中实测头条文章链接点击、真实发布/删除按钮拦截及 browser_type submit=false/true 行为

### 20:38 | Antigravity

- done: 修复侧边栏浏览器面板 surface 归属错判（kb-panel-* 误判为 free）；扩展 browser_tabs 支持全量枚举（active/background/hibernated/start-page）与 action=select 切换唤醒；校准 browser_* 与 computer-use 边界（不封禁无专用工具的 MultiDeck 非网页原生 UI，严禁替代内置网页/标签或点击权限审批卡/Agent 侧边栏），并修正 deferredToolsCatalog 中 tool_search limit=10
- decision: 复用现有 browser_tabs 工具扩展 action=list|select 而非新增第 10 个工具，保持与 playwright-mcp 对齐并配合 limit 10 一次激活全部 9 个 browser_* 工具；computer-use 对自身应用采用分层边界而非一刀切禁令
- added:
  - `src/shared/types/browserUse.ts`
  - `src/renderer/src/utils/browserTabRouting.ts`
  - `src/main/services/browserUse/browserUseTabs.test.ts`
- modified:
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/services/browserUse/index.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/ipc/browser.ts`
  - `src/preload/domains/browser.ts`
  - `src/renderer/src/components/pane-surfaces/web/WebTabView.tsx`
  - `src/renderer/src/components/workbench/KbBrowserSurface.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeWebPaneContent.tsx`
  - `src/renderer/src/App.tsx`
  - `src/main/extensions/deferredToolsCatalog.ts`
  - `src/main/services/permissionPolicy.ts`
  - `build/skills/internal/computer-use/SKILL.md`
- lesson: browser_tabs list 切换标签前必须先同步挂 waitForNextBrowserUsePaneWcId 再调用 activateTab/webActivateTab/routeKbPanel；已是当前可见激活态时绝不能走 waitForNext，否则会因不重触发登记而 6s 超时
- lesson: pi tool_search 默认 DEFAULT_TOOL_SEARCH_LIMIT=8，9 个 browser_* 工具必须在 deferredToolsCatalog 中提示 limit 10 才能一次全部激活
- unresolved: 需要在 pnpm run dev 桌面环境下实测后台/休眠标签切换唤醒、侧边栏浏览器面板可见性及 Agent 对新边界提示词的遵循情况；另 out/ 需在下次 build 时纳入 browserUseTools.ts 末尾的 tabList 浅拷贝微调

### 20:33 | Codex

- done: browser use 指针默认高度 36px→32px
- modified:
  - `src/renderer/src/components/pane-surfaces/web/agentCursorSvg.ts`

### 20:24 | Codex

- done: browser use 指针默认高度 40px→36px（微调尺寸）
- modified:
  - `src/renderer/src/components/pane-surfaces/web/agentCursorSvg.ts`

### 20:21 | Codex

- done: browser use 指针改回 computer use 参考图同款圆润经典箭头（尖端+右翼+内凹缺口+左尾），填充改回主题蓝 --color-primary-rgb、白描边+蓝色柔光，点击涟漪同步改回 primary；边缘渐变保持 0.26/30px
- modified:
  - `src/renderer/src/components/pane-surfaces/web/agentCursorSvg.ts`
  - `src/renderer/src/components/pane-surfaces/web/AgentControlOverlay.tsx`
  - `docs/agent/browser-use-impl-contract.md`

### 20:20 | Codex

- done: 移除 Computer Use 自定义光标主题的全部接线、随包主题和临时产物；把屏幕边缘呼吸光改为项目主蓝与项目粉色配色。
- context: 用户确认不再尝试 CUA 光标主题，并要求保留原来的柔和呼吸光样式，仅改为项目蓝粉渐变。
- decision: 不覆盖 CUA 的 agent cursor 主题；边缘光继续使用三层 inset box-shadow 与 2.8 秒呼吸，仅替换为项目蓝和粉色。
- modified:
  - `src/main/services/ComputerUseIndicator.ts`
  - `src/main/services/CuaDriverHost.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/bundledSkills.ts`
  - `build/skills/internal/computer-use/SKILL.md`
  - `build/skills/internal/computer-use/ORIGIN.md`
  - `docs/agent/computer-use-skill-design.md`
  - `.memory/KNOWLEDGE.md`
- removed:
  - `build/skills/internal/computer-use/themes/multideck.blue.cua-theme`
  - `scratch/cua-cursor-theme/cua.default.lottie`
  - `scratch/cua-cursor-theme/multideck-blue.lottie`
  - `scratch/build_cua_blue_theme.py`
- unresolved: 真实 Electron 桌面中的置顶、点击穿透与蓝粉呼吸光最终观感仍需人工验收。

### 20:16 | Codex

- done: browser use 指针改为 computer use 风格圆润对称箭头（accent-violet 填充 + 白描边 + 柔光，默认高度 30→40px，热点在 (0,0)），点击涟漪同步换 violet；边缘渐变透明度 0.42→0.26、渐隐 36→30px 降侵入感
- modified:
  - `src/renderer/src/components/pane-surfaces/web/agentCursorSvg.ts`
  - `src/renderer/src/components/pane-surfaces/web/AgentControlOverlay.tsx`
  - `docs/agent/browser-use-impl-contract.md`

### 20:10 | Codex

- done: 把 Computer Use 屏幕边缘光恢复为克制的内侧呼吸光并换成主题蓝/紫/浅青配色；为私有 CUA daemon 固定 multideck.blue 默认主题，消除漏传主题时的随机指针颜色。
- context: 用户认为旋转渐变硬环侵入感过强，并要求仅调整此前呼吸光的颜色；同时发现 Agent 光标颜色随机变化。
- decision: 恢复三层 inset box-shadow 与 2.8 秒呼吸节奏；daemon 启动时传 --cursor-theme multideck.blue，Skill 仍显式选择同一主题。
- modified:
  - `src/main/services/ComputerUseIndicator.ts`
  - `src/main/services/CuaDriverHost.ts`
  - `src/main/services/AgentSessionService.ts`
  - `build/skills/internal/computer-use/SKILL.md`
  - `docs/agent/computer-use-skill-design.md`
  - `.memory/KNOWLEDGE.md`
- unresolved: 真实 Electron 桌面中的边缘光置顶、点击穿透和最终指针观感仍需人工验收。

### 20:04 | Codex

- done: 将 Computer Use 光标改为主题蓝并让屏幕边缘光复用 Browser Use 的旋转渐变，补齐最终经验。
- context: Computer Use 视觉提示与主题实现已通过静态检查、构建、私有 daemon 主题查询与无头渲染预览。
- decision: 光标颜色由随包 multideck.blue.cua-theme 固定，屏幕边缘光由宿主透明置顶窗口绘制。
- modified:
  - `.memory/KNOWLEDGE.md`
- unresolved: 真实 Electron 桌面中的置顶、全屏覆盖、点击穿透与光标最终观感尚未人工验收。

### 20:03 | Codex

- done: 将 Computer Use 光标替换为应用主题蓝 #3B82F6 的 multideck.blue CUA 主题，并把屏幕边缘光改为 Browser Use 同款旋转锥形渐变；daemon 通过私有主题目录加载主题，Skill 在 start_session 时指定主题。已通过主题构建、daemon 会话主题验证、headless 光效预览、lint、tsc 和 production build。
- decision: 光标颜色用随包 .cua-theme 固定为主题蓝，而不是修改 CUA 默认会话调色板；边缘光复刻 AgentControlOverlay 的旋转 conic-gradient、0.42 透明度、0.5px 模糊和 36px 向内遮罩。
- added:
  - `build/skills/internal/computer-use/themes/multideck.blue.cua-theme`
- modified:
  - `src/main/services/ComputerUseIndicator.ts`
  - `src/main/services/CuaDriverHost.ts`
  - `src/main/services/bundledSkills.ts`
  - `src/main/services/AgentSessionService.ts`
  - `build/skills/internal/computer-use/SKILL.md`
  - `build/skills/internal/computer-use/ORIGIN.md`
  - `docs/agent/computer-use-skill-design.md`
  - `.memory/KNOWLEDGE.md`
- lesson: CUA 自定义 cursor theme 的产物文件名必须是 <theme-id>.cua-theme；CUA_DRIVER_CURSOR_THEME_DIR 可隔离主题库，start_session 的 cursor_theme 是 {theme_id, reduced_motion} 对象而非字符串。
- unresolved: 实际桌面上的屏幕边缘旋转光、置顶层级与点击穿透尚未人工验收；尚未提供任意颜色选择 UI。

### 20:00 | Codex

- done: browser use 指针改为 computer use 风格的主题蓝箭头（--color-primary-rgb 填充 + 白色托底描边），控制会话期间常显（不再只在 500ms 动作窗口显示），导航后落到新视口中央
- modified:
  - `src/renderer/src/components/pane-surfaces/web/agentCursorSvg.ts`
  - `src/renderer/src/components/pane-surfaces/web/AgentControlOverlay.tsx`
  - `src/renderer/src/hooks/useBrowserUseWebview.ts`
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `docs/agent/browser-use-impl-contract.md`

### 19:58 | Codex

- done: 修复 MCP 在对话中途停用后仍可调用的问题：在每次 MCP 工具执行前实时读取 mcp.json 启停状态，已停用或已移除的服务器直接阻止调用；不改变工具声明、不重载会话、不改懒加载策略。
- context: 用户确认只修停用中途不生效的问题，保持全部 deferred + tool_search，不新增 UI 文案，并关注前缀缓存。
- decision: 采用 tool_call 守卫做执行层撤销：避免 session.reload 改变工具列表导致前缀缓存失效，也避免会话重建；新会话仍按最新 mcp.json 加载。
- added:
  - `src/main/extensions/mcpEnabledGuard.ts`
  - `src/main/services/mcpEnabledGuard.test.ts`
- modified:
  - `src/main/services/McpConfigService.ts`
  - `src/main/services/mcpConfigTrust.test.ts`
  - `src/main/services/AgentSessionService.ts`
- lesson(promoted): MCP 配置只在会话 session_start 读取；要让停用在现有会话立即生效且不破坏前缀缓存，应在 tool_call 前读取实时配置并 block，而不是 mid-session 改工具声明或重载会话。
- unresolved: 尚未在真实桌面会话中做停用后再让 Agent 调用的交互复验；MCP resource 工具与 URL/headers 编辑的现有会话热更新仍未覆盖。

### 19:50 | Codex

- done: browser use 常亮提示改为仅边缘一圈浅色应用渐变、向内 36px 渐隐，中间完全可见（去除整面颜色罩）
- modified:
  - `src/renderer/src/components/pane-surfaces/web/AgentControlOverlay.tsx`

### 19:38 | Codex

- done: browser use 发光改为控制会话级常亮：拆分 active(常亮渐变发光) 与 blocking(动作后500ms输入拦截)，Agent 运行结束/会话销毁/接管时熄灭，接管后下一动作恢复；渐变改为应用渐变语言(紫粉→蓝)
- context: browser_* 工具经 resolveTargetOrError 登记控制会话归属，AgentSessionService 在 agent_end 与各清理路径调用 endControlSession
- decision: 发光状态挂在 Agent 会话归属集合上而非 500ms 心跳；wait_for 只关输入拦截窗口不关发光
- modified:
  - `src/main/services/browserUse/BrowserUseService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/webviewManager.ts`
  - `src/preload/domains/browser.ts`
  - `src/renderer/src/hooks/useBrowserUseWebview.ts`
  - `src/renderer/src/components/pane-surfaces/web/AgentControlOverlay.tsx`
  - `src/renderer/src/components/pane-surfaces/web/WebTabView.tsx`
  - `src/renderer/src/components/WebviewCard.tsx`
  - `docs/agent/browser-use-impl-contract.md`
  - `docs/agent/browser-use-web-ai-dev-plan.md`
- unresolved: 未在 pnpm run dev 里实跑 browser use 验收常亮消失时机与渐变观感

### 19:30 | Codex

- done: 继续收紧 Computer Use 懒加载并新增屏幕边缘呼吸光：daemon 改为首条获准的 cua-driver 命令前才启动；新增 ComputerUseIndicator 透明置顶点击穿透 overlay，按 Agent 回合淡入淡出；调研确认 CUA 光标颜色按主题机制控制。重新通过 node/web tsc、ESLint 与生产构建，并完成边缘光 HTML 无头渲染检查。
- context: 屏幕边缘光做在 MultiDeck 主进程宿主层，不修改 CUA 工具协议；CUA 自带的 agent cursor 颜色由 session 调色板或自定义 .cua-theme 决定。
- decision: daemon 启动从 buildSessionExtensions 移到 beforeToolCall 检测到 cua-driver 命令后；不提供简单 RGB 参数，因为 CUA 0.85 只支持主题级颜色，后续颜色设置应生成/加载应用私有 .cua-theme。
- added:
  - `src/main/services/ComputerUseIndicator.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `build/skills/internal/computer-use/SKILL.md`
  - `docs/agent/computer-use-skill-design.md`
  - `.memory/KNOWLEDGE.md`
- lesson: CUA CLI 的动作命令需要宿主先启动嵌入式 daemon；将 start() 放在 beforeToolCall 检测到 cua-driver 命令之后再执行，可同时做到按需启动与命令前就绪。
- lesson: Electron 屏幕边缘提示层应为每显示器一个 transparent/frame:false/alwaysOnTop/focusable:false/skipTaskbar 窗口，并立即 setIgnoreMouseEvents(true)，避免抢焦点或拦截点击。
- lesson: CUA 0.85 agent cursor 的颜色不是可传入的 RGB 参数：默认按 session 取色并可启用 halo/glow 动效，真正自定义颜色需要一个受信任的 .cua-theme 编译产物。
- unresolved: 屏幕边缘光只在无头 HTML 中检查了样式；实际 Electron 置顶、点击穿透与全屏应用覆盖仍需桌面验收。鼠标箭头颜色 UI（主题预设或自定义取色）尚未实现。

### 19:15 | Codex

- done: Context7 增加 OAuth 2.1 双鉴权：保留免 Key 与 CONTEXT7_API_KEY，同时支持系统浏览器授权和粘贴回调链接；修复模式切换专用 Header 残留、加强回调 state/redirect_uri 预检、消除授权页重复打开，并按真实字段展示配置状态。
- context: 用户要求 Context7 与 Firecrawl 一样支持 OS 浏览器授权，无法自动回调时可粘贴回调链接，同时保留 API Key 模式；完成后独立 worker 审查。
- decision: Context7 OAuth 使用 https://mcp.context7.com/mcp/oauth，沿用 pi 自动注册；浏览器仅由主进程打开，UI 只保留手动重新打开入口。
- modified:
  - `src/main/services/plugins/pluginConfig.ts`
  - `src/main/services/plugins/pluginRegistry.ts`
  - `src/main/services/PluginService.ts`
  - `src/main/services/PluginService.test.ts`
  - `src/main/services/plugins/pluginConfig.test.ts`
  - `src/main/services/plugins/pluginRegistry.test.ts`
  - `src/shared/types/plugin.ts`
  - `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`
  - `docs/agent/agent-plugin-system-design.md`
- lesson(promoted): 远程 MCP 切鉴权模式时必须按 manifest 所有字段清除其他模式的 header/query/env，不能只移除 Authorization；粘贴 OAuth 回调需在 resolve 前校验 state 与 redirect_uri，避免毁掉 loopback 监听；授权 URL 只由主进程打开一次。
- unresolved: 真实 Context7 账号的浏览器登录与令牌刷新仍需在开发桌面中用真实账号做交互验收。

### 18:19 | Codex

- done: 编写文件预览扩展（内置插件按需安装）开发设计文档并经独立 worker 审查修订；覆盖 DXF/DWG/3DM/SKP 四个首版扩展、独立非持久分区 webview 协议/CSP/桥接、签名索引分发、DWG 官方 zip 直链获取与 GPL 合规、rhino3dm/openskp 真实 API 与后续小众格式池。
- context: 首版 4 个内置扩展默认不启用，用户在设置页或兜底卡片自行安装；不复用 Agent PluginService。
- decision: 采用独立 Session webview 隔离；DWG 不重打包分发 GPL 二进制而由主进程直连官方 LibreDWG zip 校验哈希后本地提取；SKP 发布需真实 VFF/MFC 样本门禁。
- added:
  - `docs/workbench/workbench-preview-extension-design.md`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson(promoted): Electron protocol.handle 是 per-Session 作用域，独立 partition webview 必须单独注册协议 handler；CSP connect-src none 会阻断同源 fetch WASM；WebContents 无 close() 销毁 webview 应卸载 DOM；rhino3dm 9.x 用属性 API 且无 Mesh.createFromBrep；SKP 浏览器解码需传字节并可用 extractThumbnail 兜底。

### 18:18 | Antigravity

- done: 修复自动审批 maxTokens 硬编码 512 导致隐式推理模型截断回落问题：新增 resolveBackgroundMaxTokens 统一按思考档位分层放宽上限（off/low 4096、medium 10240、high+ 16384，按 model.maxTokens 钳制），同步对齐审批解释与会话自动命名；新增 modelFallbackReason 将自动审批失败/超时/截断/熔断原因透传到 ApprovalCard 并补全单测
- modified:
  - `src/shared/types/agentRuntime.ts`
  - `src/main/services/agent/AgentModelApprovalCoordinator.ts`
  - `src/main/services/agent/AgentSessionNamingService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/preload/domains/shared.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/main/services/agent/AgentModelApprovalCoordinator.test.ts`
  - `src/main/services/agent/AgentSessionNamingService.test.ts`
- lesson(promoted): pi-ai 的 openai-completions/openai-responses/google-generative-ai 及新版 Anthropic adaptive thinking 会把调用方传入的 maxTokens 直接透传，不自动叠加 thinkingBudget；后台辅助调用（审批/解释/命名）若给 512/1024，遇隐式开思考的网关模型极易撞 stopReason=length 截断且无正文。应按思考档位预留有界上限（如 off/low 4096、medium 10240、high+ 16384 并按 model.maxTokens 钳制），正常短输出提前 stop 不增成本；模型审批失败回落人工时应显式透出 fallback 原因，避免看似未触发自动审批。

### 18:14 | Codex

- done: 内置 Computer Use Skill：采用 CUA Driver 0.85.0 CLI，SKILL.md 与平台参考文档随包，新增应用私有 daemon 生命周期与 PATH 注入；Skill 元数据常驻、正文按需读取，不注册为默认工具；补充社区方案对比与加载策略设计稿。
- context: 现有树含未提交插件系统改动；本次只在 Agent Skill/运行时相关文件增量接入，不触碰用户已有 CUA 默认 daemon。
- decision: 不把 CUA 注册成 deferred MCP 工具组：tool_search 只能发现工具，不能发现 Skill；CUA 走随包 CLI + 应用私有 daemon，避免每会话 MCP 子进程和共享默认服务；安装包体积换离线可用。
- added:
  - `build/skills/internal/computer-use/SKILL.md`
  - `build/skills/internal/computer-use/ORIGIN.md`
  - `build/skills/internal/computer-use/LICENSE`
  - `build/skills/internal/computer-use/README.md`
  - `build/skills/internal/computer-use/WORKFLOW.md`
  - `build/skills/internal/computer-use/RUNTIME.md`
  - `build/skills/internal/computer-use/WINDOWS.md`
  - `build/skills/internal/computer-use/MACOS.md`
  - `build/skills/internal/computer-use/LINUX.md`
  - `build/skills/internal/computer-use/BROWSER.md`
  - `build/skills/internal/computer-use/RECORDING.md`
  - `build/skills/internal/computer-use/EMBEDDING.md`
  - `build/skills/internal/computer-use/VISUAL.md`
  - `docs/agent/computer-use-skill-design.md`
  - `src/main/services/CuaDriverHost.ts`
- modified:
  - `scripts/prepare-runtime.mjs`
  - `src/main/services/agentRuntimeEnv.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/components/workbench/agent/skillIcons.ts`
  - `docs/DOCS_INDEX.md`
- lesson: Skill 的常驻路由广告与正文读取是两层懒加载；tool_search 只搜索/激活 deferred 或 codemode 工具，不搜索 Skill。
- lesson: 随包 CLI 不等于可用：CUA CLI 在干净机器不会自动启动 daemon；应使用应用私有 socket 的 serve --embedded 并显式让模型命令带 --socket，不能连接用户默认服务。
- lesson: DO_NOT_TRACK=1 是 CUA Driver 0.85 支持的无全局配置遥测退出方式；无需改写用户的 ~/.cua-driver/config.json。
- unresolved: macOS CuaDriver.app 签名/TCC 授权路径与 Linux 运行时未在对应系统实机验收；NSIS 打包与桌面内真实 GUI 操作尚未做人工验收。

### 16:57 | Codex

- done: 收尾 CLI 生命周期：状态探测不再占用用户动作锁，退出时统一回收全部在途子进程；补充插件 OAuth 失败回滚与 UI 回调粘贴可用性
- context: 最终 lint、Node/Web 定向 tsc、20 项插件与安全单测、生产构建均通过
- modified:
  - `src/main/services/plugins/pluginCliRuntime.ts`
  - `src/main/services/PluginService.ts`
  - `src/renderer/src/components/workbench/agent/AgentPluginsSettings.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
- unresolved: 最终独立 worker 复核因模型额度限制未完成；未做桌面手动视觉验收、真实 OAuth/飞书登录与 NSIS 重打

### 16:50 | Codex

- done: 按 v2.1 规格落地插件系统：10 款静态清单、双载体 PluginService、MCP 探针与 OAuth 编排、飞书 CLI 下载校验/取消/退出清理、插件 IPC/Preload、Agent 插件三视角 UI、MCP/Skills 联动与安全/备份/运行时加固
- context: 用户并行修改的 workbenchService/FileTypeIcon/WorkbenchFileSurface 保持原样；已有联网搜索改动保留
- decision: mcp.json/mcp-auth.json 用敏感文件名走询问，agentDir/bin 进保护根硬拒；已有 OAuth 测试沿用真实凭据存储以保留刷新令牌轮转；钉钉首批用四子能力 paste-url 部分配置
- added:
  - `src/shared/types/plugin.ts`
  - `src/preload/domains/plugin.ts`
  - `src/main/ipc/plugin.ts`
  - `src/main/services/PluginService.ts`
  - `src/main/services/PluginService.test.ts`
  - `src/main/services/mcpCredentialStore.ts`
  - `src/main/services/plugins/`
  - `src/main/services/agentRuntimeEnv.test.ts`
  - `src/main/services/backupPluginIsolation.test.ts`
  - `src/main/services/mcpConfigTrust.test.ts`
  - `src/main/services/permissionPolicy.pluginPaths.test.ts`
  - `src/renderer/src/components/ui/ToggleSwitch.tsx`
  - `src/renderer/src/components/workbench/agent/AgentPluginsSettings.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/`
  - `build/skills/plugin-assets/`
- modified:
  - `scripts/prepare-runtime.mjs`
  - `src/main/ipc/context.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/McpConfigService.ts`
  - `src/main/services/agentRuntimeEnv.ts`
  - `src/main/services/backupService.ts`
  - `src/main/services/bundledSkills.ts`
  - `src/main/services/mcpKernelBridge.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/store/appStore.ts`
- lesson(promoted): pi 的 FileAuthStorageBackend 只读也会创建 mcp-auth.json，应用侧需懒落盘后端；MCP 校验函数在 core/mcp-servers.js 而非 extensions/mcp/config.js；OAuth 回调粘贴必须在等待期间保持可提交
- unresolved: 未做桌面手动视觉验收与真实 OAuth/飞书登录全流程；NSIS 安装包未重打；完整 vitest 仍有 26 项因缺少 scratch/markdown-inventory 语料夹具失败

### 16:38 | Codex

- done: 修复 DXF 等不支持预览的文件被强行按文本送入 Markdown 编辑器导致渲染进程卡死（且因关闭走渲染 IPC 无法关窗）的问题；other 类型统一展示不支持预览卡片并允许用系统默认程序打开；主进程 readFile 对 other 直接返回空内容；未识别扩展名文件图标改为带问号图标（file_question）。
- context: 工作区存在其它任务的未提交改动（含 AppIcon.tsx、SESSION_LOG.md 等），本次只叠加 DXF/不支持预览修复。
- added:
  - `src/main/services/workbenchService.readFile.test.ts`
- modified:
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/icons/AppIcon.tsx`
- lesson(promoted): Workbench category==='other' 不能只靠前 1024 字节是否含 NUL 判断可否进 Markdown 编辑器：DXF 等 ASCII 图纸/结构化文本无 NUL，会被误判为普通文本进入 BlockNote 富文本解析卡死主线程，进而让经渲染进程转发的 window-close 也失效；other 应始终走轻量不支持预览卡片且后端 readFile 返回空内容。
- unresolved: 未在 pnpm run dev 桌面 GUI 中实测（避免干扰用户当前运行实例且未获 computer use 授权）。

### 16:13 | Antigravity

- done: 吸收独立架构评审意见，将插件系统设计文档升级为 v2.1 可执行规格（关闭 6 项 P0、6 项 P1、5 项 P2 缺陷与契约缺口），同步更新 DOCS_INDEX
- modified:
  - `docs/agent/agent-plugin-system-design.md`
  - `docs/DOCS_INDEX.md`

### 15:22 | Antigravity

- done: 补充插件系统 v2 前端设计：修正 Agent 二级标签实名，新增 Agent→插件市场标签页并将 MCP 归并其下（原 Skill 和 MCP 收敛为 Skills），设计发现/已安装/自定义 MCP 三视角与 ui/Modal 统一向导，同步更新文档索引
- modified:
  - `docs/agent/agent-plugin-system-design.md`
  - `docs/DOCS_INDEX.md`

### 15:15 | Antigravity

- done: 将插件系统设计文档升级为 v2 实施方案（双载体、内核原生探针与 OAuth 2.1 复用、Agent→能力落点、首批 10 款纳入与 6 类裁剪），并同步更新文档索引
- modified:
  - `docs/agent/agent-plugin-system-design.md`
  - `docs/DOCS_INDEX.md`

### 15:03 | Codex

- done: 设置页新增联网搜索平台下拉（默认自动，含内置网页搜索选项），优化 auto 候选排序，指定平台认证失败级联与 SERP 兜底
- context: 原 web_search 的 auto 候选按 listPlatformIds 字母序排列（arena/chatglm 排在 perplexity 前），非 auto 指定平台认证失败直接报错不走级联或 SERP；用户确认方案后追加要求支持关闭 AI 平台仅用内置搜索。
- decision: 1. 配置键 agent_web_search_platform 存 electron-store（默认 auto，可选 builtin 或 13 个适配 AI 平台），纳入备份白名单；2. 解析优先级：模型显式非 auto 的 platform > 用户默认配置 > auto，模型传 auto 时也尊重用户默认；3. builtin 跳过全部 AI 平台直接返回 DuckDuckGo/Bing 结果链接；4. 候选排序为首选置顶、已登录优先于未知、无进行中后台任务优先、停止信号已适配优先、搜索质量顺序；5. 普通问答候选全部认证/能力不可用时走 SERP 兜底，research=true 在 AI 模式不走 SERP。
- added:
  - `src/shared/utils/webSearchPlatform.ts`
  - `src/main/services/webSearchCandidates.test.ts`
  - `src/main/services/webSearchTool.test.ts`
  - `src/renderer/src/components/workbench/agent/AgentWebSearchSettings.tsx`
- modified:
  - `src/main/services/webSearchTool.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/domains/agent.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/shared/types/backup.ts`
  - `docs/agent/web-ai-mode-design.md`
- lesson(promoted): Vitest 中测试含顶层 new Function('s','return import(s)') 的工具模块时，可在 vi.hoisted 中 Proxy 拦截 Function 构造并换用 vm.runInNewContext 配 importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER 的原生 import。

### 14:58 | Antigravity

- done: OTA 更新重启守卫改为按终端活跃子进程判定：新增纯逻辑模块 terminalActivity.ts（BFS 进程树复用、basename 脱敏、自定义 executable 会话与查询失败 fail-closed 拦截），接入 TerminalService.inspectActiveSessions 与 ipcHandlers.getUpdateWorkBlocker，补充单测并同步 docs/design/in-app-update.md
- context: Windows node-pty 实测空闲 cmd/powershell/pwsh 子进程表为空（conhost 挂在宿主而非 shell 下），ping 子进程运行中正确拦截并在退出后恢复放行
- decision: 选择方案 A（精确检测 + fail-closed + basename 提示），不在 UpdateModal 引入强杀绕过按钮
- added:
  - `src/main/services/terminalActivity.ts`
  - `src/main/services/terminalActivity.test.ts`
- modified:
  - `src/main/services/TerminalService.ts`
  - `src/main/ipcHandlers.ts`
  - `docs/design/in-app-update.md`

## 2026-12-23

### 18:12 | Antigravity

- done: 编写 GitHub 仓库更名实施方案文档，同步 DOCS_INDEX 并登记 TODO
- decision: 采用方案 1：同账号原位 Rename、永久不复用旧名占位仓、永久冻结 multideck-update.json 的 repository 为 max-doo/MultiChat-desk
- added:
  - `docs/design/repo-rename-implementation.md`
- modified:
  - `docs/DOCS_INDEX.md`
  - `TODO.md`

### 17:43 | Antigravity

- done: 发布 MultiDeck v1.3.10 到 GitHub Releases（Latest）：推送 main 与 tag v1.3.10（a87cc6b0），通过 GitHub Actions 完成 macOS 双架构 DMG 构建（run 51289751743），下载校验三平台包并用离线 Ed25519 私钥签署 multideck-update.json/.sig，上传全部 5 个资产并正式发布
- modified:
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson: GitHub Actions macOS artifact 大文件下载用 gh run download 会因无断点续传触发 unexpected EOF，应取重定向 URL 后用 curl.exe -C - --retry 20 续传；macos-15 arm64 算力紧张时会被排队 15 分钟自动取消（无步骤日志，需查 check-runs annotations），gh run rerun --failed 重跑即可保留已成功的 x64 产物

### 16:14 | Antigravity

- done: 将版本 bump 到 1.3.10，补充 CHANGELOG.md 面向用户变更记录，并完成 Windows NSIS 安装包打包（dist/MultiDeck.Setup.1.3.10.exe）
- modified:
  - `package.json`
  - `CHANGELOG.md`

### 12:50 | Antigravity

- done: 执行路线1(A+轻量治理版)全部代码拆分与单测建设：Phase 1 preload 按域拆至 domains/(1739->43行，AST三多重集0差异)；Phase 2 AgentSessionService 抽离 sessionFormat.ts 与 5 个零Electron外围协作者(9109->7432行，新增29条单测)；Phase 3 两个 Store 抽离纯函数/类型层并接入 vitest(workbenchStore 7155->6730行、agentSessionStore 4156->3921行，新增21条单测)；全套门禁(lint/双侧tsc/vitest 77 files 1452 tests/build)全绿
- added:
  - `src/preload/domains/*.ts(9)`
  - `src/main/services/agent/{sessionFormat`
  - `AgentNotificationManager`
  - `AgentWorkspaceConfigService`
  - `AgentSessionNamingService`
  - `AgentModelApprovalCoordinator`
  - `AgentSessionHistoryService}.ts 及对应5份单测`
  - `src/renderer/src/store/workbench/{kbPanelLayout`
  - `workbenchPureHelpers}.ts 及2份单测`
  - `src/renderer/src/store/agent/{agentMessageHelpers`
  - `agentApprovalHelpers}.ts 及2份单测`
- modified:
  - `src/preload/index.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `vitest.config.markdown.ts`
  - `AGENTS.md`
- lesson: explainApproval 现有正则仅剥离 text/markdown 围栏而不剥离 json 围栏（纯重构未改动，后续可独立评估收紧）；Node 单测协作者使用最小结构化 store/ModelRegistry/ActiveSessionHandle 接口可彻底避开 electron-store set 重载冲突与 Electron/Pi 运行时依赖
- unresolved: 待在桌面环境完全杀干净进程冷重启 pnpm run dev 执行方案 §7.2 实机冒烟清单

### 12:02 | Codex

- done: 按主题提交 Agent 模型与目录刷新、工作区图标配色和代码拆分方案
- modified:
  - `src/renderer/src/store/agentSessionStore.ts`

### 11:53 | Antigravity

- done: 核对 AgentSessionService 最新未提交改动，并依据独立 Neon 审查意见修订路线 1（A+）开发方案至 Rev 2
- modified:
  - `docs/design/code-splitting-route-a-plus-plan.md`

### 11:48 | Codex

- done: 完成模型目录自动刷新实现并经独立 worker 两轮审查：修复 force 被在途 stale 吞掉、网关配置变更被旧请求覆盖、WorkBuddy 无指纹短路、自动刷新触发全量 OAuth 续期、快照副作用读放大、偏好清理不广播与不可回滚、运行中会话模型被替换、focus 未校验供应商状态等问题。
- context: 第一轮独立 worker 因额度限制失败，换用无历史上下文的 worker 重跑；两轮均为只读审查，未改代码。
- decision: 自动刷新范围收敛为仅 Magpie 与自定义网关；内置供应商与 WorkBuddy 只在用户手动刷新时拉取。目录刷新返回被动快照，不解析活动模型；网关适用性改用包含凭据与名称的 configVersion 判定，偏好清理放在配置复检之后。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/customGatewayProvider.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): 目录刷新的在途结果必须用包含凭据/名称/协议/端点的完整配置版本判定适用性，只比 baseUrl 会让旧请求覆盖新配置。
- lesson(promoted): 后台自动刷新只做无副作用的被动投影，不解析活动模型，也不触发 OAuth 续期或远端元数据同步。

### 11:38 | Antigravity

- done: 编写路线1（A+轻量治理版）大文件拆分详细开发方案文档并更新文档索引
- added:
  - `docs/design/code-splitting-route-a-plus-plan.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 11:28 | Codex

- done: 调整 Agent 模型切换生效时机：连续运行时冻结当前模型，新选择在下一条用户消息、steer、暂停后继续或显式重试时应用；移除普通切模自动中止重试并续跑。
- decision: 待生效模型与思考强度独立持久化，按会话串行化模型变更，并处理压缩补发队列与模型失效回退。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentTranscript.tsx`
- lesson(promoted): 模型切换应按连续 Agent run 边界冻结；工具续请求、压缩和自动重试不能因用户预选下一模型而中途换模。

### 11:09 | Codex

- done: 为 Agent 供应商模型目录增加运行期自动刷新：模型选择器和供应商设置打开时按 TTL 后台刷新，窗口重新聚焦时刷新本地 Magpie；主进程统一处理并发合并、失败退避、目录差异判断，并仅由强制刷新清理收藏与最近记录。
- context: 保留启动时缓存优先和手动强制刷新；自动刷新不阻塞模型选择器，不因单次残缺目录删除用户偏好。
- decision: 复用 agent:refresh-provider-models 通道，通过 mode=stale 触发后台刷新；本地目录 TTL 30 秒，远程目录 TTL 5 分钟，失败按 30 秒至 10 分钟指数退避。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
- lesson(promoted): 模型目录自动刷新应采用缓存优先、主进程单飞与退避；用户收藏和最近记录只在强制刷新时清理，避免瞬时残缺目录造成数据丢失。

## 2026-12-19

### 23:14 | claude-code

- done: 修复工作区切换菜单及相关文件夹列表的文件夹图标配色：将设计系统重构误替换的 text-warning（深棕）恢复为图标色阶 text-accent-amber（琥珀）
- modified:
  - `src/renderer/src/components/workbench/WorkspaceMenuContent.tsx`
  - `src/renderer/src/components/workbench/agent/AgentWorkspaceCapsule.tsx`
  - `src/renderer/src/components/free-workbench/runtime/FreePaneHost.tsx`
  - `src/renderer/src/components/SaveReplyToWorkspaceMenu.tsx`
  - `src/renderer/src/components/webclip/webClipMenuContent.tsx`
- lesson(promoted): 设计系统重构时 text-amber-500 被机械替换为 text-warning；图标/分类色属于图标色阶，应使用 text-accent-amber，text-warning 仅用于告警状态文字（对比度加深后呈棕色）

### 19:14 | Codex

- done: 提交 Agent 等待确认列表去重与全放行审批模型解释改动；提交前 lint、两侧类型检查与构建通过，未做桌面交互验收
- context: 本地基于 main 分支现有提交继续分组提交；本次仅本地提交，不推送
- decision: 按独立可回退主题拆分为历史菜单去重、全放行模型解释、记忆层三个提交
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/main/services/modelApprovalService.ts`
  - `src/shared/types/modelApproval.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelApprovalSettings.tsx`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `SESSION_LOG.md`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`

### 18:32 | Codex

- done: Implemented explain-only model explanations for bypass-mode human approvals, with async card enrichment that never affects allow/deny decisions.
- context: Bypass-mode residual approvals can be hard for non-programmers to understand; the existing approval model and modelExplanation UI were reused.
- decision: Call the configured approval model in a dedicated explain-only prompt after the approval card is emitted; update the pending request by requestId and discard late results after resolution.
- modified:
  - `src/main/services/modelApprovalService.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/PermissionEngine.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/ApprovalCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelApprovalSettings.tsx`
  - `src/shared/types/modelApproval.ts`
- lesson(promoted): Model explanations are optional approval-card enrichment: run asynchronously, update by requestId, drop after resolution, and never change the permission verdict.
- unresolved: Worker permission-mode tightening after a parent switches to auto remains a separate follow-up.

### 18:14 | Codex

- done: 移除对话历史顶部重复的等待确认分组，保留历史行内待确认标记与跳转行为
- context: 后台会话请求审批时，历史面板顶部重复展示等待确认会话
- decision: 仅移除重复展示，不改动审批数据、行内状态和审批处理流程
- modified:
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`

### 17:59 | Codex

- done: 修复 Agent 等待 Worker 时插入消息无法及时投递，并合并 Worker 续跑卡片、提高可写 Worker 默认轮次上限；同步记忆路由与内核契约
- context: 本轮改动合并为单笔提交；lint 与构建通过；此前隔离桌面实测前台 Worker 转后台、插入消息与完成通知。
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/SubagentService.ts`
  - `src/main/services/subagentTools.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/renderer/src/components/workbench/agent/SubagentWorkerGroup.tsx`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- lesson: 前台 Worker 的工具等待与子会话生命周期应独立；确认 steer 入队后由工具正常返回并转后台交付，避免中断父 run 或丢失工具结果。

### 13:39 | Codex

- done: 审查 macOS DMG 体积方案并按修正方案裁剪 node-pty 跨平台/源码文件及错架构 koffi/monio
- context: 对比现有 1.3.9 Windows NSIS 与 macOS arm64/x64 DMG；解析实际 DMG 的 app.asar.unpacked 清单并验证 electron-builder 26.15.3 FileMatcher 与 afterPack 钩子
- decision: 保留 UDBZ 与 pnpm-workspace 全架构安装；mac.files 用 {,/**} 排除 node-pty Windows 预编译、third_party/deps/src/scripts 与测试/sourcemap；afterPack 仅在 macOS 按 context.arch 删除另一架构 koffi/monio，不改打包格式或共享依赖配置
- added:
  - `scripts/after-pack.cjs`
- modified:
  - `electron-builder.yml`
- lesson(promoted): electron-builder 非 Windows 打包会默认跳过 node_modules 内 .dll/.exe/.pdb，third_party/conpty 并不进入 Mac 包；真正收益来自 node-pty 的 win32 prebuild .node 及源码/测试目录（约0.5MiB bzip2）。错架构 koffi/monio 不能靠删 pnpm-workspace supportedArchitectures 否则本地跨架构 build:mac 会缺二进制，应仅在 afterPack 按 context.arch 删除 app.asar.unpacked 下另一架构目录（约0.8MiB）。DMG UDBZ(bzip2 9)与 NSIS LZMA2 的压缩算法差异仍是约10MiB差距主因。
- unresolved: 当前为 Windows 主机，无法本地重建并实测 macOS DMG；需在 macOS/CI 重跑双架构构建并对比产物大小与启动/终端输入功能

### 13:05 | Codex

- done: 发布 MultiDeck 1.3.9：编写用户向 Change Log，提交并推送本地改动，创建 GitHub Release 并上传 Windows 安装包与 macOS 双架构 DMG，触发并验证 GitHub Actions
- context: Windows NSIS 146556812 字节，SHA-256 C8EA6E832FEA4C39D9471B3926A51B01B3924A4263E41CF1AEEC39B580B11E96；macOS arm64 158116364 字节 SHA-256 6d3b0305798233dcefebbe060a2167b0acb9adc1052443c713e642cee28f0f78；x64 161111110 字节 SHA-256 7dc001785afe64f564cd6698fa5c8192d110edc289a3fb057e5d3e8bc85e50cd；Actions run 50443715932 两个 job 成功；Release 已发布为 Latest，tag v1.3.9 指向 569a1c36
- decision: node-pty 编译残留排除单独提交；macOS DMG 命名与 workflow 对齐为 -x64；先用草稿收齐三平台资产并核对摘要后再发布；Windows 包由最终 HEAD 重打并与 latest.yml 核对
- modified:
  - `CHANGELOG.md`
  - `README.md`
  - `electron-builder.yml`
  - `SESSION_LOG.md`
- unresolved: 当前机器未找到与 build/update-public-key.pem 匹配的生产 Ed25519 私钥，未生成或上传 multideck-update.json 与 multideck-update.json.sig；发布下一版本前需用该私钥签署更新清单
- unresolved: Windows EXE 未做 Authenticode 签名，macOS DMG 未做 Apple 签名与公证；SmartScreen 与 Gatekeeper 提示按现有发布配置保留

### 12:20 | Codex

- done: 将开发版 Agent 会话迁移到安装版：复制 89 个 JSONL 会话和 25 个文件变更目录，合并置顶、会话偏好与缺失面板偏好；安装版会话由 16 增至 105。
- context: 迁移前安装版进程已退出；先做 73 个文件加 config.json 的逐文件哈希备用备份，再运行迁移脚本并校验开发版全部 89 个会话与 120 个辅助文件哈希一致、安装版原有文件无丢失或改动；未启动 GUI。
- decision: 保留安装版已有全局 shell-audit.log 和重叠的面板偏好，不将它们替换为开发版数据；修正迁移脚本使用 PowerShell 7 的 -DateKind String，避免配置中的日期字符串被改写。
- modified:
  - `scratch/copy-agent-data-to-installed.ps1`

## 2026-12-18

### 19:35 | Codex

- done: 排除 node-pty 编译残留并重建 Windows NSIS 安装包，保留运行二进制和 fd/rg
- context: lint、node/web tsc、build:win:nsis 通过；新包 146556810 字节，比旧包减少 1990728 字节；SHA256 93A12D0111EAD1E97199B39B8A0E8BC5A7DA75F3CD7AB68F5FBB92CBBA560108，latest.yml 匹配，NotSigned。实包仅移除 88 项编译残留，27 个运行二进制与 9194 个保留 asar 文件内容一致；fd/rg 可执行，打包 Electron 下终端输入输出和正常退出探针通过。
- decision: 只排除工程及编译中间产物，保持 build/Release 原生模块加载路径；经验已同步 KNOWLEDGE 和 INDEX
- added:
  - `scratch/installer-size-audit/cleanup-result.md`
  - `scratch/installer-size-audit/cleanup-verification.json`
  - `scratch/installer-size-audit/verify-cleanup.cjs`
  - `scratch/installer-size-audit/terminal-smoke.cjs`
  - `scratch/installer-backups/pre-cleanup-20261218-192925/`
- modified:
  - `electron-builder.yml`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
- unresolved: 无界面强制关闭探针收到退出事件但 console-list 辅助进程 AttachConsole failed，未列为通过；未安装或桌面手动验收，未提交推送

### 19:28 | Codex

- done: 对比 1.3.8 与最新 1.3.9 Windows 安装包并量化优化空间
- context: 直接读取两个 EXE 的 7z 清单并比较提取的 app.asar：增量 4908240 字节，其中 node-pty/build 2513645 字节、fd/rg 2309788 字节、app.asar 85921 字节；仅编译中间及工程文件压缩占 1987338 字节。报告位于 scratch/installer-size-audit/report.md，未修改配置或重打包。
- decision: 建议优先裁剪 node-pty 编译残留并保留运行二进制；整目录排除需验证 prebuilds 回退链；保留 fd/rg 离线搜索能力
- added:
  - `scratch/installer-size-audit/`

### 19:05 | Codex

- done: 重新构建 Windows NSIS 安装包并覆盖 dist/MultiDeck.Setup.1.3.9.exe，旧包备份为 .baseline.exe
- context: lint、node/web 定向 tsc、themeTokens 单测与 pnpm run build:win:nsis 均通过；新包 148,547,538 字节，SHA256 F0C937DE7752A0D28FC6B35B95F9D08521A0155B3E7D8F07D157E4C541C0913F，与 latest.yml 的 size/sha512 一致，NotSigned
- unresolved: 新包仅完成构建校验，尚未执行安装与运行验收

### 19:02 | Codex

- done: 按主题拆分提交本轮改动：警告前景与浅底拆分 token、模型图像输入能力标记与拦截、Muse 网页 AI 平台接入、终端 OpenCode 启动器
- added:
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
  - `src/renderer/src/assets/agents/opencode.svg`
  - `src/renderer/src/assets/logos/muse.png`
  - `docs/prototypes/agent-model-capability.html`
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/shared/config/selectors.ts`
  - `src/shared/utils/conversationUrl.ts`
  - `src/shared/utils/webviewScripts.ts`
  - `src/renderer/src/store/appStore.ts`
  - `src/main/services/webAiTools.ts`
  - `src/renderer/src/components/pane-surfaces/terminal/TerminalPaneContent.tsx`
  - `src/renderer/src/assets/agents/index.ts`
  - `docs/DOCS_INDEX.md`
- lesson(promoted): AgentProviderSettings.tsx 同时含模型能力与警告色改动，按文件暂存会把无关改动带进提交；跨主题的共享文件要按 hunk 拆或整体归入主改动那一组

### 18:33 | Codex

- done: 把浅色警告色从棕色 #92400E 改为琥珀 #AE5009，并把警告浅底拆成独立的 warning-tint token（amber-500 低透明度），避免前景为兼做底色被压成棕色
- decision: 警告前景与浅底必须分开取值：同一个 token 兼做文字与底色时，测试要求文字叠自身透明度底仍达 4.5:1，前景只能被压成棕色；拆出 warning-tint 后前景可提到真琥珀
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `tailwind.config.js`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/annotations/annotations.css`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
  - `DESIGN.md`
- lesson(promoted): 把状态色同时当文字色和底色来源，会把文字可读性约束反向施加到色相上；拆分 tint token 比调单一色值更有效

### 18:30 | Codex

- done: 收敛 Agent 模型能力标记：移除图像输出/图像模型图标与相关目录元数据，仅保留灰色、无底色、无箭头的图像输入图标；模型选择器去掉选中勾选，供应商设置页与高保真原型同步。
- context: 本机 Magpie /v1/models 只返回对话/Agent 模型，图像生成模型位于独立 Images 链路；完整构建与原型截图已复核。
- decision: Agent 主模型只标记是否能读取图片；图像生成继续由独立 image_gen 工具承担，不作为可选 Agent 主模型。
- modified:
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `docs/prototypes/agent-model-capability.html`
  - `docs/DOCS_INDEX.md`

### 18:15 | Codex

- done: 在网页 AI 面板接入 Muse 的消息注入与统一发送、最新回复采集、旁聊追问和图片下载，默认列表紧跟 Grok
- context: 侧边浏览器已登录实测普通文本、原会话继续发送、生成图片并触发原生下载，也重载验证了 /thread/new。隔离 MultiDeck 实例使用实测 DOM 结构的本地测试页验证多行草稿、统一发送、生成中进度过滤、一字回复、Markdown、原会话地址、PNG 原生落盘、旧轮图片隔离和新对话重置。验证了默认顺序及旧配置插入顺序。
- decision: 用空白旁聊作为新对话入口。按最新用户消息划定回复与图片范围。合并缺失的默认平台选择器以保留已保存的自定义设置。升级时首次插入 Muse 到 Grok 后面，保留其他平台的相对顺序。
- added:
  - `src/renderer/src/assets/logos/muse.png`
- modified:
  - `src/renderer/src/store/appStore.ts`
  - `src/shared/config/selectors.ts`
  - `src/shared/utils/conversationUrl.ts`
  - `src/shared/utils/webviewScripts.ts`
  - `src/main/services/webAiTools.ts`
- unresolved: 真实账户登录态已在侧边浏览器验证，隔离 Electron 实例尚未登录真实 Muse 账户，已登录 Webview 的端到端链路待产品内复验。

### 17:57 | Codex

- done: 为 Agent 模型目录与选择器接入图像输入、图像输出和仅文本能力图标，并完成纯文本模型贴图时的保留附件、禁用发送、提示卡片与一键筛选换模型交互
- context: pnpm run lint、node/web 定向 tsc 与 pnpm run build 均通过；隔离开发实例通过 CDP 验证模型选择器与供应商设置能力图标、能力搜索、纯文本模型粘贴图片拦截、换到视觉模型后自动恢复，以及历史图片的非阻塞提示；未向真实模型供应商发送请求
- decision: 图像输出只采用显式目录声明，缺失保持未知；待发送图片被纯文本模型拦截时保留附件并引导换模型，上下文已有图片只提示影响而不阻止继续文本对话
- added:
  - `src/renderer/src/components/workbench/agent/AgentModelCapabilities.tsx`
  - `src/renderer/src/components/workbench/agent/agentModelCapabilityUtils.ts`
- modified:
  - `src/shared/types/agentRuntime.ts`
  - `src/main/services/customGatewayProvider.ts`
  - `src/main/services/modelCatalogEnricher.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/components/workbench/agent/AgentProviderSettings.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`

### 17:41 | Codex

- done: 将不支持图像输入的单行提示改为带背景和描边的卡片
- modified:
  - `docs/prototypes/agent-model-capability.html`

### 17:12 | Codex

- done: 将模型能力原型改为纯图标表达，并简化不支持图像输入时的提示
- modified:
  - `docs/prototypes/agent-model-capability.html`
  - `docs/DOCS_INDEX.md`

### 17:05 | Codex

- done: 为 Agent 模型能力与图片输入制作高保真交互原型：模型选择器/供应商设置的能力徽标、纯文本模型贴图后的暂存与拦截发送、切换视觉模型后的自动恢复
- decision: 原型采用“保留附件 + 禁用发送 + 就地提示 + 一键换模型”的软拦截方案，不丢用户粘贴内容
- added:
  - `docs/prototypes/agent-model-capability.html`
- modified:
  - `docs/DOCS_INDEX.md`
- lesson: 高保真原型可直接复用 themeTokens.css 的明暗变量与真实组件文案；截图验证用 Chrome headless 配合 hash 预设状态

### 16:55 | Codex

- done: 在终端的一键启动 Agent 选项中新增 OpenCode，复用通用命令探测链路并接入官方品牌图标
- context: 终端菜单自动以 opencode 探测安装状态并生成启动标签；lint、渲染侧类型检查与完整构建均通过，未做桌面界面点击验收
- decision: 沿用 AGENT_LAUNCHERS 与 AgentBrandIcon 现有扩展点，不改主进程和 IPC
- added:
  - `src/renderer/src/assets/agents/opencode.svg`
- modified:
  - `src/renderer/src/components/pane-surfaces/terminal/TerminalPaneContent.tsx`
  - `src/renderer/src/assets/agents/index.ts`

### 16:36 | Codex

- done: 提交 Agent 会话资产治理代码及其记忆记录，并基于 HEAD 重建 Windows NSIS 安装包
- context: 本地提交 0c92fce4（会话资产与图片引用）和 57c9862c（记忆日志）；lint 与 tsconfig.node 定向类型检查通过；pnpm run build:win:nsis 退出码 0。产物 dist/MultiDeck.Setup.1.3.9.exe，148547537 字节，SHA256 01ef8121b81510e17c0a2491ed687c1dec651677222a9e841a852ade425276ea，Authenticode NotSigned；latest.yml 的 sha512/size 与产物一致。仅本地提交，未推送、未上传、未安装运行。
- added:
  - `patches/@earendil-works__pi-coding-agent@1.6.0.patch`
  - `src/main/services/AgentSessionAssets.ts`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/browserUse/index.ts`
  - `src/main/services/webFetchTool.ts`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 16:23 | Codex

- done: 补充验证图片外置对真实存量会话的兼容性。解析开发版与安装版全部 104 个 Legacy JSONL 副本，并在 Windows 隔离实例抽取 5 个真实会话完成恢复、比对历史图字节、使用本机测试模型续聊以及落盘新回复。
- context: 5 个样本覆盖开发版纯文本、用户图片、工具图片，以及安装版纯文本、工具图片。所有测试均使用隔离副本和 localhost 测试模型，原会话保持原路径与内容。
- modified:
  - `scratch/agent-assets-desktop/image-probe.mjs`

### 16:17 | Codex

- done: 完成 Agent 会话图片治理第二阶段。新会话及派生会话按内容保存一份图片，JSONL 写入附件引用，恢复时还原 pi 图片块，兼容旧版内嵌图片会话。
- context: 主进程 TypeScript、全仓 lint、生产构建、两阶段定向探针均通过。Windows 隔离实例实际发送图片、捕获 Chromium 截图并重启，验证新旧历史的渲染层图片数据和续聊请求；重复附件复用原文件。
- decision: 在当前 pi 1.6.0 的 JSONL 读写边界加可选编解码器。新浏览器截图在 pi 归一化后保存，模型与界面收到完整图片。已存在的会话沿用原格式。
- added:
  - `patches/@earendil-works__pi-coding-agent@1.6.0.patch`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/AgentSessionAssets.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/browserUse/index.ts`
- lesson(promoted): 图片附件外置应发生在会话持久化边界，内存中保留 pi 图片块。截图应在模型尺寸归一化后只保存一次，恢复历史时必须在会话树和模型上下文构建前还原图片。

### 16:01 | Codex

- done: 落实 Agent 工具资产治理第一阶段，将浏览器截图和 Web Fetch 全文按会话落盘，记录结构化相对引用，并接入分支复制、会话删除和写入暂存清理。
- context: 主进程 TypeScript、全仓 lint、生产构建和定向夹具通过。Windows 隔离开发实例验证真实 Chromium JPEG、会话恢复、分支和删除。真实 Web Fetch 触发现有 SSRF 防护，因为本机 DNS 给公开域名返回保留地址。全文成功落盘和失败回退通过夹具验证。
- decision: 现有 pi 图片消息与旧会话格式继续兼容。分支只复制所选历史引用的附件并更新其本机路径。自动过期清理限于本功能创建且超过 24 小时的未提交暂存文件。
- added:
  - `src/main/services/AgentSessionAssets.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/browserUse/browserUseTools.ts`
  - `src/main/services/webFetchTool.ts`
- lesson(promoted): 会话附件的相对引用应以会话目录为根。派生会话只复制选中分支实际引用的附件，并同步重定向历史中的受托管绝对路径。临时写入放在备份范围以外，失败或过期时仅回收本机制生成的暂存文件。

### 13:00 | Codex

- done: 提交当前工作区修改：无限画布原型与实施计划、开发刷新快捷键、选区发送到 Agent、主题配色与浏览器工具栏视觉调整；并重建 Windows NSIS 安装包
- context: 用户要求先提交修改，随后重新打包安装包。提交前 lint、node/web 两侧 tsc 和主题契约测试通过；markdown 全量套件仅因本地缺少 scratch/markdown-inventory/corpus 夹具失败，与本次改动无关。
- decision: 按可独立回滚主题拆分为六个本地提交：docs(workbench)、fix(shortcut)、feat(workbench)、style(theme)、style(workbench)、chore(memory)。未切分支、未推送。
- added:
  - `.memory/sessions/2026-12-11.md`
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`
  - `TODO.md`
- lesson: 提交包含独立 HTML 原型时，先按原文件行尾分别归一化（V1 CRLF、V2 LF），再删除尾随空格和末尾空行，避免 git diff --check 将 CRLF 误判为整文件尾随空白。
- lesson: NSIS 构建完成后必须以新的 mtime、大小、hash 和 latest.yml 交叉确认；构建成功不等于安装或运行验收。

### 12:55 | Codex

- done: 统一文档工作台侧栏与浏览器地址栏视觉：移除编辑区/侧栏面板描边、深色模式设置卡片描边与浅色对齐、浏览器标签选中态对齐工具栏底色、地址栏加大上下内边距
- modified:
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/components/pane-surfaces/web/WebTabStrip.tsx`
  - `src/renderer/src/components/pane-surfaces/web/BrowserAddressBar.tsx`
- lesson(promoted): glass-panel 的描边是白色高光：浅色下叠在白底上色差仅 2.4 几乎不可见，深色 rgba(214,228,255,0.08) 却有 17.5，所以明暗观感不一致要调 token 而不是给组件补 dark: 分支

### 12:49 | Codex

- done: 拆分开发宿主刷新与浏览器页面刷新：移除全局 Ctrl+R/F5 重载，改为仅开发模式注册 Ctrl+Alt+R 重载主窗口并补齐文档
- context: 用户反馈开发模式 Ctrl+R 不再刷新应用；浏览器面板快捷键链在 12ed4831 后将 Ctrl+R 作为页面刷新，继续使用全局 Ctrl+R 会导致语义冲突
- decision: 采用用户标注的 Ctrl+Alt+R 作为开发专用主窗口刷新键；生产构建不注册，仅主窗口聚焦时生效；Ctrl+R 保留给浏览器页面刷新
- modified:
  - `src/main/shortcutManager.ts`
  - `docs/BUILD_GUIDE.md`
- lesson: 开发快捷键与浏览器保留键重叠时需按目标分层拆分，宿主 renderer 刷新应使用独立组合键而不是复用 Ctrl+R/F5
- lesson: 全局快捷键必须检查 register 返回值并在失败时输出明确日志，否则并行实例或系统占用会静默失效

### 12:48 | Codex

- done: 补充自由工作台 Markdown 块菜单的 Agent 专属目标过滤，并完成最终 lint、渲染端类型检查和生产构建验证
- context: pnpm run lint、npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false、pnpm run build 均通过；未进行桌面运行时交互验收
- modified:
  - `src/renderer/src/components/workbench/markdown/plugins/slashMenu.tsx`
  - `.memory/KNOWLEDGE.md`

### 12:48 | Codex

- done: 还原 Worker 类型徽章（worker/general）在浅色模式下的重构前文字色：text-info 改为 text-info-action
- context: 重构前为 bg-blue-50 text-blue-700，重构后变成 bg-info/10 text-info（#1e40af），浅色偏深蓝
- decision: 复用现有 info-action token，其明暗取值 #1d4ed8 / #93c5fd 与重构前 blue-700 / blue-300 逐位一致，无需新增 token
- modified:
  - `src/renderer/src/components/workbench/agent/workerShared.tsx`
- unresolved: 未做 pnpm run dev 桌面视觉验收

### 12:47 | Codex

- done: 按最新反馈保留浏览器标签栏背景不变，仅将地址/工具栏深色背景提亮一档：新增 browser-toolbar 表面 token 并接入 BrowserAddressBar，同步主题契约测试与设计文档
- context: 深色地址栏原为 22 24 30，提亮到 29 33 42；浅色及纸白/护眼阅读画布沿用原表面色，深色阅读画布同步提亮；WebTabStrip 最终无实际 diff
- modified:
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/components/pane-surfaces/web/BrowserAddressBar.tsx`
  - `src/renderer/src/styles/themeTokens.css`
  - `src/renderer/src/styles/themeTokens.test.ts`

### 12:45 | Codex

- done: 还原 Agent 面板图标在浅色模式下的重构前色值：新增 icon-success/danger/error/mindmap/drawio 语义 token，修正 20 处图标取色
- context: 根因是 bb64a6fa 把图标从具体色阶换成 warning/success/danger 语义 token，而这些 token 浅色取值按文字对比度取深色；状态文字与徽章保持不变
- decision: 琥珀与蓝直接复用 accent-amber / accent-amber-emphasis / accent-blue（浅色值已等于重构前），只新增 5 个 icon-* token；图标色阶与状态文字色分离
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileChip.tsx`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `src/renderer/src/components/workbench/agent/workerShared.tsx`
  - `src/renderer/src/components/workbench/agent/ChangedFilesCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/agent/BackgroundApprovalBanner.tsx`
  - `src/renderer/src/components/workbench/agent/AgentTranscript.tsx`
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`
- lesson(promoted): 审计图标颜色漂移时不能只匹配颜色类与 <AppIcon> 同行的位置：颜色可能写在父级包裹元素上，Agent 面板还会复用 WorkbenchFileChip/FileTypeIcon 等共享组件，必须向上追溯父级并纳入共享组件
- unresolved: 未做 pnpm run dev 桌面视觉验收；改动只保证浅色取值回到重构前，暗色取值未变

### 12:26 | Codex

- done: 修复浅色模式下关闭渐变后应用背景变成更深的蓝色：改用与渐变中段匹配的平涂底色
- context: 渐变关闭时 --app-bg 直接取渐变最末端的 #ebf4ff（最暗、最饱和的蓝），导致背景突然加深；亮暗两个主题各新增 --app-bg-flat 承接关闭态底色
- modified:
  - `src/renderer/src/styles/themeTokens.css`
- lesson(promoted): 渐变与平涂底色应成对定义（--app-bg / --app-bg-flat），不要在关闭态复用渐变端点色

### 12:21 | Codex

- done: 为所有工作台文字选区右键菜单增加“发送到Agent”，支持常规工作台副侧边栏 Agent 路由和自由工作台 Agent 面板创建/复用，追加草稿并聚焦但不自动发送
- context: 用户确认按方案实施；保留工作区已有未提交改动
- decision: 常规工作台复用 routeKbPanel(agent)；自由工作台优先当前聚焦 Agent，其次首个 Agent，无 Agent 时优先空槽位创建，否则新增 Agent，满载不替换面板
- added:
  - `src/renderer/src/components/workbench/agentSelection.ts`
- modified:
  - `src/renderer/src/components/CustomContextMenu.tsx`
  - `src/renderer/src/components/free-workbench/companion/freeCompanionHost.ts`
  - `src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx`
  - `src/renderer/src/components/workbench/WorkbenchSelectionMenu.tsx`
  - `src/renderer/src/components/workbench/agentSelection.ts`
  - `src/renderer/src/components/workbench/docx-edit/genoffice/GenOfficeEditorShell.tsx`
  - `src/renderer/src/components/workbench/epub/WorkbenchEpubDocument.tsx`
  - `src/renderer/src/components/workbench/markdown/MarkdownEditor.tsx`
  - `src/renderer/src/components/workbench/markdown/consumers/SelectionMenuBridge.tsx`
  - `src/renderer/src/components/workbench/shared/CompanionMenu.tsx`
  - `src/renderer/src/components/workbench/shared/companion.ts`
  - `src/renderer/src/components/workbench/useWorkbenchSelectionAi.tsx`
- lesson(promoted): 右键选区动作需在统一菜单、伴读菜单、GenOffice 原生菜单和 Webview 菜单四条入口同步接线；Agent 发送只写对应实例草稿并通过面板路由/创建后重试聚焦

### 11:58 | Codex

- done: 统一 Agent 模型选择器思考强度滑块的深浅主题样式
- context: 将轨道、渐变、圆点和滑块帽颜色抽为跨主题共享变量；组件仍使用主题 token 控制面板与文字
- modified:
  - `src/renderer/src/components/workbench/agent/AgentModelPicker.tsx`
  - `src/renderer/src/styles/themeTokens.css`
- lesson: 固定强度色阶控件的装饰色应在明暗主题间复用同一套 token，避免主题语义色改变控件视觉

### 10:48 | Codex

- done: 重打 Windows NSIS 安装包（1.3.9，含 12-17 之后的 EPUB/暗黑主题/Skill 图标改动）
- context: 用户请求打包最新安装包；HEAD=3a676ef4；工作区仅有 docs 与 SESSION_LOG/TODO 未提交改动
- lesson: build:win:nsis 会同时覆盖 dist/win-unpacked 与 dist/MultiDeck.Setup.<version>.exe，产物约 139MB，NotSigned

