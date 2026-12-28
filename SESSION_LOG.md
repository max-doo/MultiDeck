

## 2026-12-28

### 23:48 | Codex

- done: 补齐同版本 1.4.0 重发变更日志，记录历史对话检索、Agent Reach 与工作台交互修复
- modified:
  - `CHANGELOG.md`
  - `src/shared/types/agentRuntime.ts`

### 21:01 | agent

- done: 统一 ModalFooter 右对齐并将 CLI 插件安装向导主操作移入 footer，修复关闭按钮与主按钮偏左问题
- modified:
  - `src/renderer/src/components/ui/Modal.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`

### 20:56 | Antigravity

- done: 实现 Agent 跨会话历史检索（search_conversations + read_conversation，支持关键词与精确 ID/链接/路径查找及按需 Trace 分页）与输入框 @conversation（@对话）上下文引用，含 SQLite FTS5 trigram 可重建索引、权限隔离、脱敏、设置页、历史菜单快捷操作与单测
- decision: 复用 Electron 45 内置 node:sqlite FTS5 trigram（零新生产依赖）+ <3 字符词参数化 LIKE 回退；@conversation 采用元数据上下文块 + 按需调用 read_conversation，避免整段历史硬塞 prompt
- added:
  - `src/shared/types/agentRecall.ts`
  - `src/shared/utils/conversationRef.ts`
  - `src/main/services/agent/conversationProjection.ts`
  - `src/main/services/agent/conversationRecallIndex.ts`
  - `src/main/services/agent/AgentConversationRecallService.ts`
  - `src/main/services/conversationRecallTools.ts`
  - `src/main/extensions/referencedConversations.ts`
  - `src/renderer/src/store/agent/agentRecallHelpers.ts`
  - `src/renderer/src/components/workbench/agent/AgentConversationRecallSettings.tsx`
  - `src/main/services/agent/conversationProjection.test.ts`
  - `src/main/services/agent/conversationRecallIndex.test.ts`
  - `src/main/services/agent/AgentConversationRecallService.test.ts`
  - `src/renderer/src/store/agent/agentRecallHelpers.test.ts`
- modified:
  - `src/shared/types/agentRuntime.ts`
  - `src/main/services/agent/AgentSessionHistoryService.ts`
  - `src/main/services/agent/AgentSessionNamingService.ts`
  - `src/main/services/agentGuidancePrompt.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/main/services/subagentTypes.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/agent.ts`
  - `src/preload/domains/agent.ts`
  - `src/renderer/src/types/agent.ts`
  - `src/renderer/src/store/agent/agentSessionTypes.ts`
  - `src/renderer/src/store/agent/agentSessionEvents.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/components/workbench/agent/AgentComposer.tsx`
  - `src/renderer/src/components/workbench/agent/AgentComposerEditor.tsx`
  - `src/renderer/src/components/workbench/agent/AttachmentChips.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/agentRenderUtils.ts`
  - `src/renderer/src/components/workbench/agent/ToolGroup.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson: 分页预算计算中不要用固定大预留值（如 512B）叠加在短 max_tokens（如 200 -> 600B）上，否则首条消息后的剩余字节会低于切片阈值，导致长消息被推迟到下一页而非当页截断续读

### 20:25 | Antigravity

- done: 精简文档工作台侧栏图示面板 KbGraphicPanel：顶栏去重统一文案为「AI 生成导图」并补齐图标、移除重复的 auto_awesome 按钮与抽屉顶部破版工具行、接通 GraphicLibraryPanel 分组新建/重命名/删除及 GraphicFileTabSurface 新目标打开回调
- modified:
  - `src/renderer/src/components/graphic/KbGraphicPanel.tsx`

### 20:10 | Antigravity

- done: 新增 Agent Reach 便携 Python CLI 插件（max-doo/multideck-agent-reach-cli v1.6.3-portable.1，win32-x64 + linux-x64 已发布并接入签名索引脚本），实现免登录即装即用、JSON 版本探测、stopCmd 尽力清理、~/.agent-reach 保护根、代理透传与命令分级门控。
- added:
  - `src/main/services/permissionPolicy.agentReach.test.ts`
  - `src/renderer/src/assets/plugins/agent-reach.svg`
  - `build/skills/plugin-assets/agent-reach/skills/agent-reach/SKILL.md`
  - `build/skills/plugin-assets/agent-reach/skills/agent-reach/references/capabilities.md`
  - `build/skills/plugin-assets/agent-reach/skills/agent-reach/ORIGIN.md`
- modified:
  - `src/shared/types/plugin.ts`
  - `src/main/services/plugins/pluginCliRuntime.ts`
  - `src/main/services/plugins/pluginCliRuntime.test.ts`
  - `src/main/services/plugins/pluginRegistry.ts`
  - `src/main/services/plugins/pluginRegistry.test.ts`
  - `src/main/services/PluginService.ts`
  - `src/main/services/PluginService.test.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/commandAnalyzer/bashAnalyzer.ts`
  - `src/main/services/commandAnalyzer/externalCommandGate.ts`
  - `src/renderer/src/assets/plugins/index.ts`
  - `scripts/publish-cli-plugin-index.mjs`
- lesson: Agent Reach 便携包（python-build-standalone）必须保留 stdlib 的 venv 和 ensurepip（tools.py 运行时调用 sys.executable -m venv），且不能走 PyInstaller；版本探测命令为 agent-reach version（stdout 单 JSON，--version 会返回非零）。

### 19:41 | Antigravity

- done: 修复文档工作台图片悬浮工具条切换到自由面板模式后残留常显的 bug：新增独立 WorkbenchHostVisibleProvider / useSurfaceVisible()，由 WorkbenchPage、FreeWorkbenchPage 与 FreeFilePaneContent 注入宿主可见性；imageInteractions/linkInteractions/footnoteInteractions 改为按 useSurfaceVisible() 清理并门控 body portal，同时补齐图片悬浮工具条的 pointerleave/pointerdown/scroll/blur/resize 离场清理
- decision: 不将宿主页面可见性折入 useSurfaceActive()，以免模式切换时拆毁 MarkdownEditor 的 AnnotationBridge / sync flusher / 内核注册，而是拆出独立的 HostVisibleContext 与组合 hook useSurfaceVisible()
- modified:
  - `src/renderer/src/store/workbenchPaneContext.tsx`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeFilePaneContent.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/imageInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/linkInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/footnoteInteractions.tsx`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): 保活页（display:none 切换）内的 body portal 悬浮浮层除 useSurfaceActive() 外还须叠加宿主页面与窗格可见性；图片悬浮工具条监听 root pointerleave 时必须放行 relatedTarget 进入 portal 工具条自身，避免按钮区闪烁

### 19:33 | Daisy

- done: 精简 MultiDeck 总文档索引：按模块渐进披露，补齐原先未登记设计与验收文档；全部原链接目标保留，新索引链接验证通过。
- decision: 总索引仅保留常青指南、模块入口与归档导航；细项由模块索引维护；不移动、不删除原文档，不在索引重复维护功能状态。
- added:
  - `docs/agent/INDEX.md`
  - `docs/workbench/INDEX.md`
  - `docs/design/INDEX.md`
- modified:
  - `docs/DOCS_INDEX.md`

### 18:28 | Daisy

- done: 核实 AntiGravity 最新画布优化任务已结束；补齐 1.4.0 变更日志；全量 lint、双端 TypeScript、Markdown/Agent 1831 项、OTA 37 项、DMG 校验器 8 项及生产构建通过
- decision: 正式 Release 等同一 commit 的 Windows/macOS 三包和原 OTA 签名全部到齐后再公开；保留 Gemini 非阻塞待办，Mac 真机和真实 OTA 验收尚需实际验证。
- modified:
  - `CHANGELOG.md`
- unresolved: 最终 Windows 安装包端到端回归与新导图交互实机测试、macOS CI 构建及签名资产上传。

### 18:08 | Antigravity

- done: 为画布思维导图卡片实现模式 2 显式交互模式：支持从顶部工具栏或卡片右上角进入/退出内部缩放与平移，配备右下角迷你控制条与 Esc/失选退出，非交互态不拦截外层画布手势
- modified:
  - `src/renderer/src/components/workbench/canvas/CanvasMindmapPreview.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`

### 18:05 | Antigravity

- done: 修复画布 AI 输入面板定位与自适应尺寸（紧贴卡片下方、不遮挡卡片和工具栏）、修复导图闪烁及误报「输入已更新」（stale-while-revalidate + clientWidth/clientHeight 拟合）、限制画布最小缩放为 25%
- modified:
  - `src/renderer/src/components/workbench/canvas/CanvasAiPromptPanel.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasMindmapPreview.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasViewport.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
- lesson: onFsChanged 无差别清空 fileCache 会导致导图卡片卸载重挂载并让 resolveNodeContent 回退到假字符串触发误报「输入已更新」；应在原位复核且仅在内容变化时更新缓存，并用 container.clientWidth/clientHeight 计算 markmap 拟合避免外层 CSS scale 干扰

### 17:57 | Antigravity

- done: 修复画布连线无法取消/断开问题（含 AI 引用边可选中删除与 draft 优先派生、弹窗删除按钮），并将画布思维导图节点升级为轻量化真实 Markmap 渲染且扩大 map 生成默认尺寸
- decision: CanvasMindmapPreview 采用 offsetWidth/offsetHeight 计算正交折线端点，并禁用内部缩放监听以彻底避免与外层无限画布缩放/平移冲突
- added:
  - `src/renderer/src/components/workbench/canvas/CanvasMindmapPreview.tsx`
- modified:
  - `src/renderer/src/components/workbench/canvas/CanvasEdges.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasModals.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/canvasDocStore.ts`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
- lesson: 画布 AI 引用边此前不仅禁止点击/缺少透明命中区，还优先读 current 而非 draft，导致已完成节点增删引用后连线不刷新；改为 draft ?? current 并开放命中选中与 Delete/断开引用闭环

### 17:49 | Antigravity

- done: 修复画布纯文本节点连线锚点并参照 infinite-canvas 重构 AI 文字卡片交互（输入区与模型选择拆至选中卡片正下方悬浮面板，卡片本体精简为内容/空白态）
- decision: 悬浮输入区挂在缩放层外以保持 1:1 清晰度并避免 Zoom 触发全卡重渲染；保留 schema 中 editing/tweakOpen 字段兼容旧文件与单测
- added:
  - `src/renderer/src/components/workbench/canvas/CanvasAiPromptPanel.tsx`
- modified:
  - `src/renderer/src/components/workbench/canvas/CanvasEdges.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
- lesson: nearestSide 若按 node.width/height 归一化，扁平紧凑卡片（宽远大于高）会把两侧大片区域误吸附到上下锚点，应直接比较未归一化像素偏移 |dx|>=|dy|

### 17:41 | agent

- done: 画布纯文本节点默认单行紧凑显示、最小宽高下调且可拖拽调整，并将转为文档入口移到顶部选中工具栏
- modified:
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
  - `src/shared/utils/canvasFile.ts`
- lesson: 纯文本节点最小宽高用 min-width/min-height: min-content 兜底单行文字，配合 resize 最小 48x30 与释放时回写 DOM 实际尺寸，既不改用户已拖大的尺寸也保证连线锚点对齐

### 17:32 | agent

- done: 修复图示面板文件树 hover 黑圆与空导图引导层无关闭入口：去掉误用 alpha 修饰符，新增右上角关闭按钮、Esc 关闭与次级「跳过，直接手画」按钮
- modified:
  - `src/renderer/src/components/graphic/GraphicLibraryPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
- lesson: tailwind.config.js 中 surface-hover 用 var(--color-surface-hover-alpha) 而非 <alpha-value>，写 bg-surface-hover/80 会把 alpha 直接替换成 0.8 出现近黑实心底；需用不带斜杠的 bg-surface-hover 或 bg-surface-active

### 17:25 | Antigravity

- done: 修复新建空白思维导图不显示居中AI生成引导卡的问题：fileMutations 创建 .mindmap.md 即写入 UUID，导致旧逻辑默认 mode='modify' 使 effectiveMode 误判为修改态
- modified:
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
- lesson: fileMutations.ts 新建 .mindmap.md 时即预分配 frontmatter id(randomUUID)，不能用 realId 是否存在推断导图是否为空白/首次生成，需结合 isBlankMindmapContent(body) && !frontmatter.source 判定默认模式

### 17:17 | agent

- done: 画布 AI 卡片三项修正：网页平台显示原始 logo、文字/导图卡片按输出类型区分标题图标与徽章、新建节点默认沿用上次使用的 AI 目标
- decision: 复用 appStore.models 现有平台 logo 与 localStorage 持久化最近目标，不改 IPC 与主进程
- modified:
  - `src/renderer/src/components/workbench/canvas/CanvasModelPicker.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
- lesson: vite 清空 out/renderer/assets(>50文件) 会触发沙箱 safe-delete 批量删除保护，可用 electron-vite build --outDir scratch/<dir> 完成构建验证

### 17:12 | Antigravity

- done: 为空白无来源思维导图添加居中 AI 生成引导卡（复用 MindmapSourcePicker、平台登录态下拉与补充要求，唯一可用来源自动预选不自动开跑，支持一键切回手画空白导图）
- modified:
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`

### 17:03 | Antigravity

- done: 统一图示面板 A+B 重构：去掉图形库冗余小字与修复整行高亮断层、为三类图示补齐行内重命名与删除并同步标签、抽取 MindmapSourcePicker 并将 AI 面板/网页标签/跨工作区文档来源及划词插入迁入 WorkbenchMindmapFileEditor，彻底移除独立 AI 创作标签
- added:
  - `src/renderer/src/components/MindmapSourcePicker.tsx`
- modified:
  - `src/renderer/src/components/graphic/GraphicLibraryPanel.tsx`
  - `src/renderer/src/components/graphic/GraphicFileTabSurface.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/store/workbenchPaneContext.tsx`
- lesson: 空白导图接管(overwriteId)依赖 saveSnapshot 完成后的 adoptedIdRef 而非挂载时的 hasId；单文件图示宿主内生成新图不能走 store.openFile 劫持当前单文件 store，需经 onOpenGraphicTarget 回调开新标签

### 16:49 | Antigravity

- done: 重构自由工作台图示面板标签栏与空态：移除无限画布强制引导卡与+/下拉拆分、标签栏portal上移至面板header、复用graphicComposerOpen使AI创作标签可关闭、图形库分组补齐新建+按钮
- modified:
  - `src/renderer/src/components/free-workbench/runtime/FreePaneHost.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/graphic/GraphicLibraryPanel.tsx`
- lesson: 图示面板 header 在统一图示改造(dcb8bbde)中移除了 data-mindmap-title-slot 却未接入新标签栏，导致双层头；FreeMindmapPaneState 已有未接线的 graphicComposerOpen 字段可直接承载 AI 创作标签的开关态

### 12:24 | Antigravity

- done: 预览扩展构建与发布脚本改为按扩展静态声明 minAppVersion 与 bridgeVersion，彻底解耦根 package.json 版本号
- decision: 7 个现有预览扩展统一显式声明 minAppVersion='1.4.0' 与 bridgeVersion=1，并经 build-report.json 传递给发布脚本，保持与 1.4.0 安装包完全一致且后续升版无需重打未改动扩展
- modified:
  - `scripts/build-preview-extensions.mjs`
  - `scripts/publish-preview-extensions.mjs`

### 10:58 | Antigravity

- done: 完成 MultiDeck 1.4.0 发版前收尾：新增首次安装 Onboarding 无限画布引导页与跳过按钮（含暗色对比度优化）、自由组合「无限画布（Canvas）」内置预设与布局模板（复用统一图示面板并补单测）、审核并更新 CHANGELOG/README/TODO 与 MultiChat-LP 分页下载统计；通过全量 lint、双端 tsc、markdown(1831)/ota(37)/verify-dmg(8)/preview-extensions 离线签名及隔离打包版 E2E（Onboarding、Canvas 预设、1.3.10->1.4.0 升级兼容、Agent 技能与 Flow 实验性标识）
- added:
  - `src/renderer/src/store/freeWorkbenchCanvasPreset.ts`
  - `src/renderer/src/store/freeWorkbenchCanvasPreset.test.ts`
- modified:
  - `src/renderer/src/components/VersionOnboardingModal.tsx`
  - `src/renderer/src/components/VersionOnboardingModal.css`
  - `src/shared/types/freeWorkbench.ts`
  - `src/renderer/src/store/freeWorkbenchStore.ts`
  - `src/renderer/src/components/free-workbench/chrome/FreeTopPill.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/graphic/GraphicLibraryPanel.tsx`
  - `src/renderer/src/components/graphic/useGraphicLibraryData.ts`
  - `CHANGELOG.md`
  - `README.md`
  - `TODO.md`
- lesson: FreePanePool 退休面板与 live 面板同层渲染（z-index:0、opacity:0.02、pointer-events:none），DOM 探针筛选活跃面板需按 z-index>=1 与 opacity>0.5 判定；vitest.config.vendor.ts 的 include 包含 scratch/**/*.test.ts，常规复跑应排除 scratch/**
- unresolved: 待确认推送 v1.4.0 tag 发布 Latest、同步更新 preview-extensions 资源 Release、手动触发 Update Download Badge 工作流、提交部署 MultiChat-LP；macOS 真机安装、Windows 实机覆盖安装与 Flow 真实账号计费链路未验

### 10:02 | Codex

- done: 无限画布一期发布收尾：实现内部复制粘贴（嵌套分组、边与 AI 输入 ID 重映射、同工作区文件引用校验）、复杂连线端点/箭头/标签/颜色/线型编辑、移动预览只重渲染移动卡片；完成 Windows 双宿主复制、共同撤销、真实 Obsidian 往返和 100/500 卡拖动、保存、10 次开关、3 次渲染重载验收；1828 项全量测试、lint、双端 TSC、生产构建通过。
- context: 1.4.0 发布前，使用独立实例和 scratch/canvas-release-20261228 下测试样本；未提交、推送、安装或发版。
- added:
  - `src/shared/utils/canvasClipboard.ts`
  - `src/renderer/src/store/canvasClipboard.test.ts`
- modified:
  - `src/shared/types/canvas.ts`
  - `src/shared/utils/canvasFile.ts`
  - `src/renderer/src/components/workbench/canvas/CanvasEdges.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasModals.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
- unresolved: 非 Windows 文件系统、原生资源管理器系统拖放、多轮操作系统全冷启动、复杂外部目录与 AI 迁移的更多实际样本待补；500 卡拖动帧间隔 P95 43.1–45.5ms，仍有优化空间；本次三轮渲染重载不等于 OS 冷启动。

### 09:45 | Daisy

- done: 完成 Google Flow 1.4.0 发布前安全验收：真实发布 Windows ZIP SHA-256 与 GitHub API、内置注册表、Ed25519 签名索引一致；隔离 PluginService 使用原件通过下载流校验、安装、版本/一开始未登录状态、停用/启用、卸载；35项相关回归通过。
- decision: 真实账号与计费链路尚待用户授权，市场和安装向导标记实验性；不修改固定摘要，不发布，不改生产账号。
- added:
  - `docs/workbench/flow-release-acceptance-20261228.md`
- modified:
  - `src/main/services/plugins/pluginRegistry.ts`
- unresolved: 真实账号登录、授权过期、服务端错误、生成扣费、远端取消；本机 GitHub CDN 直连失败，真实线上下载仍未验。

### 00:51 | Codex

- done: 逐项对照 TODO、近期提交、真实验收报告，移除已完成并通过真实端到端验收的统一图示入口子项；其他六类待办和画布剩余五项尚未全部完成，保留。
- modified:
  - `TODO.md`

### 00:47 | Codex

- done: 记录首次安装 Onboarding 新增 Canvas 功能引导页待办，仅更新待办，不改实现。
- modified:
  - `TODO.md`

## 2026-12-27

### 23:56 | Daisy

- done: 整理 1.4.0 候选版的当前修改，更新 Unreleased 图示面板、跨工作区任务中心与 Git 推送阶段进度，并将本地 WorkBuddy 记忆排除在 Git 外；准备本地提交和 NSIS x64 安装包，未推送或发布。
- modified:
  - `CHANGELOG.md`
  - `.gitignore`

### 23:50 | dot

- done: 实现跨工作区 Agent 任务中心：历史入口改名为任务与对话，真实全局活跃任务角标/审批优先、所属 workspace 与本轮耗时、搜索/历史去重/更多操作；复用中央事件和列表快照及通知深链，事件序列抵御旧快照复活；临时 Alpha/Beta 本地 mock provider 真实并发 Agent 运行、人工待审批、跨工作区逐项跳转、拒绝完成与取消归零、暗色、搜索及自由面板换绑均实机验收通过。
- context: 双 TS 和 5 专项测试通过；验收 scratch/taskcenter-acceptance-report.md，最终 lint/vitest/build 日志 taskcenter-final-*.log。
- added:
  - `src/renderer/src/store/agent/agentTaskCenter.ts`
  - `src/renderer/src/store/agent/agentTaskCenter.test.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/agent/AgentSessionHistoryService.ts`
  - `src/main/services/agent/sessionFormat.ts`
  - `src/preload/domains/agent.ts`
  - `src/renderer/src/components/workbench/AgentCard.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/store/agent/agentSessionDispatcher.ts`
  - `src/renderer/src/store/agent/agentSessionRegistry.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/types/agent.ts`
- unresolved: 现有 Agent 内核无可辨别的独立待输入状态，因此仅展示真实运行与待审批；未使用付费 API、未提交或发布。

### 23:43 | dot

- done: 按用户补充需求完善跨会话历史检索设计：默认精简对话，显式 Trace 只读按需分页完整授权可读记录，保持原始 JSONL、过滤/定位、权限/脱敏与单页预算。
- modified:
  - `docs/agent/agent-conversation-recall-design.md`
  - `TODO.md`

### 23:36 | Daisy

- done: 调研 Hermes Agent、OpenClaw、Pi 的历史对话检索，结合 MultiDeck 现有结构化会话导出、权限引擎及 Electron 内置 SQLite 实测，完成只读检索/分页读取设计，登记用户指定的待开发 TODO。
- decision: 复用 JSONL 事实源与精简对话投影，SQLite FTS5 trigram 索引，关键词/ID 两阶段按需读取；禁止输出完整 trace、隐藏提示或工具原始输出。实际 Windows Electron 内存探针通过，不新增生产依赖。
- added:
  - `docs/agent/agent-conversation-recall-design.md`
- modified:
  - `TODO.md`
  - `docs/DOCS_INDEX.md`
- unresolved: 本次仅调研，功能待开发及双工作区真实验收。

### 23:18 | Daisy

- done: Git 推送按钮已接入真实阶段进度，完成 Electron 独立实例本地裸仓远端验收（首次上游关联、远端拒绝、重试成功、无待推送提交；上传百分比从 Git 输出产生，远端确认期间持续禁用按钮，完成后复位）。
- decision: 使用 Git push --progress 标准错误阶段事件，经 IPC 和工作区/操作 ID 路由到按钮，不伪造整体百分比；过滤进度行保留真实失败原因。未操作用户仓库远端。
- added:
  - `src/main/services/gitPushProgress.ts`
  - `src/main/services/gitPushProgress.test.ts`
- modified:
  - `src/main/services/gitService.ts`
  - `src/main/ipc/workbench.ts`
  - `src/preload/domains/workbench.ts`
  - `src/shared/types/workbench.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/store/workbench/workbenchTypes.ts`
  - `src/renderer/src/components/workbench/WorkbenchGitPanel.tsx`
- unresolved: 未进行真实 GitHub 网络推送，以本地裸仓及接收钩子测试避免流量消耗和生产仓库修改。

### 23:11 | dot

- done: 续接 WorkBuddy 图示面板未完成任务：统一思维导图/无限画布/Draw.io 流程图入口，接完自由工作台跨格式标签、KB 紧凑单目标、文件树右键、新建三类菜单、AI 来源入口、目标持久化、写租约/关闭冲刷与分组图形库；隔离 Electron 实际三格式开关/编辑落盘、KB 主文档不劫持、选区状态/新建三类、独立多面板及重启恢复均验证。
- context: vitest.config.markdown.ts 123 文件/1815 用例全部通过，Node/Web tsc 和全量 lint 及首次生产 build 通过；E2E 详见 scratch/gfx-acceptance-report.md。最终微调复验日志 scratch/gfx-final-*.log。
- added:
  - `src/shared/utils/graphicTarget.ts`
  - `src/shared/utils/graphicTarget.test.ts`
  - `src/renderer/src/components/graphic/GraphicFileTabSurface.tsx`
  - `src/renderer/src/components/graphic/GraphicKindIcon.tsx`
  - `src/renderer/src/components/graphic/GraphicLibraryPanel.tsx`
  - `src/renderer/src/components/graphic/graphicRuntime.ts`
  - `src/renderer/src/components/graphic/KbGraphicPanel.tsx`
  - `src/renderer/src/components/graphic/useGraphicLibraryData.ts`
- modified:
  - `src/renderer/src/components/ConversationMindmapPanel.tsx`
  - `src/renderer/src/components/CustomDropdown.tsx`
  - `src/renderer/src/components/MindmapWorkspace.tsx`
  - `src/renderer/src/components/free-workbench/chrome/FreeTopPill.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeMindmapPaneContent.tsx`
  - `src/renderer/src/components/free-workbench/freePaneConstants.ts`
  - `src/renderer/src/components/free-workbench/runtime/FreePaneContextMenu.tsx`
  - `src/renderer/src/components/free-workbench/runtime/FreePaneHost.tsx`
  - `src/renderer/src/components/workbench/KbNewPanelMenu.tsx`
  - `src/renderer/src/components/workbench/KbSidebarPanelsHost.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/kbPanelKeys.ts`
  - `src/renderer/src/components/workbench/kbPanelMeta.ts`
  - `src/renderer/src/components/workbench/panels/mindmap/WorkbenchMindmapPanel.tsx`
  - `src/renderer/src/pages/FreeWorkbenchPage.tsx`
  - `src/renderer/src/store/workbench/kbPanelActions.ts`
  - `src/renderer/src/store/workbench/kbPanelLayout.ts`
  - `src/renderer/src/store/workbench/kbPanelPersistence.ts`
  - `src/renderer/src/store/workbench/workbenchPaneRegistry.ts`
  - `src/renderer/src/store/workbench/workbenchTypes.ts`
  - `src/shared/types/freeWorkbench.ts`
  - `src/shared/types/workbench.ts`
  - `vitest.config.markdown.ts`
- lesson: 图示独立文件 store 必须先冲刷再卸载；Draw.io 与导图使用写租约，Canvas 共享文档写队列；库视图需限制长列表高度避免其他图示类型被遮蔽；重开同 storeKey 需要实例代际 token，避免延迟 dispose 误销毁新视图。
- unresolved: 未发送付费 AI 生成请求；仅测试真实来源/选区 UI 路由和本地生成文件打开。本次未提交、推送、发布或覆盖正式应用。

### 21:43 | agent

- done: Fix packaged Windows Agent shell node/multideck wrapper dropping output for long scripts and child processes: switch to synchronous ProcessStartInfo execution and restore ELECTRON_RUN_AS_NODE in finally
- modified:
  - `src/main/services/shell.ts`
  - `src/main/services/shell.test.ts`
  - `src/main/services/AgentSessionService.ts`
- lesson: MultiDeck.exe/electron.exe is a GUI-subsystem binary on Windows; invoking it with & in Win PS runs it asynchronously without waiting or setting LASTEXITCODE. Use ProcessStartInfo(UseShellExecute=false)+WaitForExit and restore ELECTRON_RUN_AS_NODE in try/finally.

### 21:04 | agent

- done: shell 工具新增默认 180s 超时兜底：模型未传 timeout 时按 180s 执行，显式传 timeout 优先；工具描述、参数描述与 environment 提示同步告知默认超时与长任务覆盖方式
- context: FableCut 会话中模型自写探针正则缺 /g 死循环，三次漏传 timeout 卡死 1~1.8 小时（pi shell 默认无超时）
- decision: 采用方案 A（硬默认超时 180s）而非软超时转后台；用 ?? 保留显式 timeout（含非法 0 交给 pi 校验）；包装 ToolDefinition 时浅拷贝 parameters 避免污染 pi 共享 bashSchema；未改动 operations 层默认超时
- added:
  - `src/main/services/ShellTool.test.ts`
- modified:
  - `src/main/services/shell.ts`
  - `src/main/services/shell.test.ts`
  - `src/main/services/ShellTool.ts`
  - `src/main/services/AgentSessionService.ts`
- lesson: pi 的 ToolDefinition 泛型默认参数下 renderCall 为逆变导致不能直接传裸 ToolDefinition，需保留 TP/TD/TS 泛型；裸调用 pi shell definition.execute 需传含 sessionManager.getSessionId 的 ctx；正则 while(re.exec) 必须确认 /g 标志
- unresolved: 桌面端手动验证未做：重启 dev 后在侧边 Agent 触发一条不带 timeout 的死循环命令，确认 180s 后返回超时错误

### 20:21 | Daisy

- done: 删除确认默认展示五个不同引用文件，按来源合并多种引用，超过五个可展开完整滚动列表并收起。隔离 Electron 71 份引用文档、72 种来源记录实测默认 5 行、展开 71 行、高度 190px、收起与重开恢复、取消不删除；定向 lint、web tsc、UI 检测通过。
- decision: 保留当前引用检测和删除确认语义，仅修改列表渐进展示；未发布或提交。
- modified:
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`

### 20:09 | Antigravity

- done: 修复 Agent 对话历史弹层中行内更多按钮与右键菜单无法显示的问题
- modified:
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
- lesson: Agent 顶栏容器 .agent-header-container 使用 container-type: inline-size 会创建层叠上下文和包含块；挂在其内部的 fixed 子菜单会被锁死并被 Portal 到 document.body 的 AgentPopover 遮挡，子菜单同样需要 createPortal 到 document.body。

### 19:28 | Daisy

- done: 收尾 WorkBuddy 未完成的 Markdown 正文图片/附件引用提醒；复用删除 IPC 与确认弹窗；Flow 更换官网 192x192 品牌图标。主/渲染 tsc、定向 lint、121 个测试文件 1803 项用例通过，隔离 Electron 开发现有删除入口实测两条引用与 Flow 品牌图片加载，取消删除原文件保留。
- decision: 不改变原删除/回收站及权限策略，按文档相对路径解析编码/原始空格、HTML 与 Markdown 引用；文档连带附件删除也检查引用。使用官方 Flow favicon，不改变第三方 CLI 标识。未打包、发版、提交或推送。
- added:
  - `src/renderer/src/assets/plugins/flow.png`
- modified:
  - `src/main/services/workbench/fileReferences.ts`
  - `src/main/services/workbench/fileReferences.test.ts`
  - `src/shared/types/workbench.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/assets/plugins/index.ts`
  - `CHANGELOG.md`

### 19:20 | Daisy

- done: 将 MultiDeck 应用版本提升至 1.4.0，按 v1.3.10..HEAD 归纳用户可见变更并保留 Unreleased 状态。
- decision: 仅本地版本与日志，不创建正式 tag、不打包、不提交、不推送；保留其他会话的工作树变更。
- modified:
  - `package.json`
  - `CHANGELOG.md`
- unresolved: 正式发布前复核新增修复和 Flow 远端资产、双平台安装包及 OTA 验收。

### 19:15 | Antigravity

- done: 新增仅统计安装包的下载量徽章 workflow 并同步 README 与 Landing Page 过滤逻辑
- decision: 使用独立 orphan 分支 badges 存放 downloads.json，复用内置 GITHUB_TOKEN 免手动创建 Gist/PAT
- added:
  - `.github/workflows/update-download-badge.yml`
- modified:
  - `README.md`
  - `../MultiChat-LP/src/components/DownloadCTA.tsx`

### 19:09 | workbuddy

- done: 画布生成文档支持选择保存目录（文本转文档弹窗 + AI 文件/导图 outputDir）；画布引用文件被删除后标记缺失态并保留节点与连线、支持手动移除引用与恢复自动重载；删除确认弹窗新增双向链接/画布/导图引用提醒
- context: 用户反馈画布创建文档默认落 画布输出/、删除文件后画布仍显示旧卡片、删除被引用/双向链接文件时无提醒
- decision: 画布引用文件缺失时不自动移除节点与连线（保留布局与拓扑，避免数据丢失），提供卡片内「移除引用」按钮；双向链接复用渲染层 workspaceLinks 解析，.canvas/.mindmap 引用由主进程 findFileReferences 扫描
- added:
  - `src/main/services/workbench/fileReferences.ts`
  - `src/main/services/workbench/fileReferences.test.ts`
  - `src/renderer/src/components/workbench/canvas/CanvasFolderPickerModal.tsx`
- modified:
  - `src/shared/types/canvas.ts`
  - `src/shared/types/workbench.ts`
  - `src/shared/utils/canvasFile.ts`
  - `src/main/ipc/workbench.ts`
  - `src/main/services/canvasGenerationService.ts`
  - `src/main/services/workbenchService.ts`
  - `src/preload/domains/workbench.ts`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
- lesson: 画布 multideck 新增配置字段必须同步 shared/utils/canvasFile.ts 的 normalizeConfig，否则画布保存/重载后字段会被规范化丢弃
- unresolved: 桌面端手动交互验证（转文档选目录、删除被引用文件弹窗提示、删文件后画布缺失卡片）未在本共享 dev 实例执行，以免与并行会话冲突

### 18:57 | agent

- done: 排查标题栏右上拖拽区间歇失效：只读探针确认 DOM/原生命中正常，确认另一会话正并行改画布并重建 out/
- context: 用户报红框区(文档工作台右栏顶区 drag-region)不能拖拽，几分钟后恢复；期间截图显示 Agent 正在跑 FableCut 的 scan-others.js
- decision: 不改代码：拖拽区实现无回归，根因指向并发会话/外部自动化造成的瞬时全屏 no-drag 遮罩或输入抢占
- added:
  - `scratch/cdp-dragprobe2.mjs`
  - `scratch/cdp-dragprobe3.mjs`
  - `scratch/nchittest_probe.py`
  - `scratch/dragbox-crop.png`
  - `scratch/dragprobe-out.json`
- lesson: 标题栏原生 drag 命中是纯几何减除：任何 fixed inset-0 no-drag 遮罩(如 Modal/下拉 backdrop)盖住标题栏都会让空白拖动区瞬态失效；工作台模式下红框是唯一大块拖动区。多会话并行开发同一仓库时用 pnpm run dev:instance <id> 隔离实例与端口，避免共享默认 dev 窗口(5300/CDP 9223)被其他会话的自动化或弹窗干扰

### 16:03 | claude-code

- done: 提交本轮并行工作树中的画布 v3、Flow 插件提示、Markdown HTML/图片渲染、工作区移除确认、警告色 token 与 Agent 外链路由改动，并将画布与 Flow 遗留事项记入 TODO.md；lint、双端 tsc、1800 项 Vitest 通过
- decision: 按主题拆分提交，保留各并行线程工作内容；TODO 仅记录用户确认的画布一期收尾、Obsidian 往返、统一绘图入口、性能续验及 Flow 线上包/真实授权验收
- modified:
  - `TODO.md`

### 15:49 | Codex

- done: 将内置 canvas 合并到 workbench-assets，画布与导图规则按需读取，排版脚本原样迁移。同步相关测试和文档，26 项定向测试通过，实际加载器、搜索过滤和两份示例验证通过。
- decision: 保留 workbench-assets 原名与原始搜索行为，不提供独立 canvas 技能或搜索别名。
- added:
  - `build/skills/internal/workbench-assets/references/canvas.md`
  - `build/skills/internal/workbench-assets/references/mindmap.md`
  - `build/skills/internal/workbench-assets/scripts/layout_canvas.mjs`
- modified:
  - `build/skills/internal/workbench-assets/SKILL.md`
  - `docs/agent/skill-trigger-regression-set.md`
  - `docs/workbench/infinite-canvas-implementation-plan.md`
  - `src/main/services/canvasFileService.test.ts`
- removed:
  - `build/skills/internal/canvas/SKILL.md`
  - `build/skills/internal/canvas/scripts/layout_canvas.mjs`

### 15:47 | Codex

- done: 移除无限画布旧原型迁移分支、状态、测试和计划条目。补齐标准 JSON Canvas 同目录副本导出，修复连续滚轮丢事件，优化大画布缩放。lint、双端 tsc、生产构建、1800 项测试通过，排版脚本路径并行调整后再跑 23 项通过。隔离 Electron 验证副本、只读、缩放、拖动及双宿主。
- decision: 标准 JSON Canvas 1.0 和 MultiDeck v3 为正式支持范围，显式不支持的扩展版本保留原文。历史 HTML 原型仅留档。
- modified:
  - `docs/workbench/infinite-canvas-implementation-plan.md`
  - `docs/workbench/canvas-flow-review.md`
  - `src/shared/types/canvas.ts`
  - `src/shared/utils/canvasFile.ts`
  - `src/main/services/canvasFileService.test.ts`
  - `src/renderer/src/components/workbench/canvas/canvasDocStore.ts`
  - `src/renderer/src/components/workbench/canvas/CanvasViewport.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
- unresolved: 通用副本尚未在 Obsidian 实测，500 卡压力采样仍有波动。

### 15:29 | Codex

- done: 续验无限画布和 Flow CLI，修复并回归拖动提交、双宿主焦点、冲突保存及插件取消和重装，改进冲突条与第三方授权提示。完成 lint、双端类型、生产构建、1796 项 Vitest、隔离 Electron 操作和本地 CLI 探测。
- context: 复验时仓库已含 84ce6221、409437d1，保留并行修改。脚本、截图、日志在 scratch/review26。
- decision: 复用文件宿主并保留导图库，后续优先统一绘图入口。未调整 Flow 固定摘要。
- added:
  - `docs/workbench/canvas-flow-review.md`
  - `src/renderer/src/store/canvasDocStore.test.ts`
- modified:
  - `src/main/services/PluginService.test.ts`
  - `src/main/services/PluginService.ts`
  - `src/main/services/canvasFileService.test.ts`
  - `src/main/services/canvasFileService.ts`
  - `src/main/services/canvasGenerationService.ts`
  - `src/main/services/plugins/pluginCliRuntime.test.ts`
  - `src/main/services/plugins/pluginCliRuntime.ts`
  - `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasViewport.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
  - `src/renderer/src/components/workbench/canvas/canvasCaptureBus.ts`
  - `src/renderer/src/components/workbench/canvas/canvasDocStore.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/shared/utils/canvasFile.ts`
  - `src/main/services/plugins/pluginRegistry.ts`
  - `src/renderer/src/components/workbench/agent/plugins/pluginUi.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasModals.tsx`
- unresolved: 本地 Flow 包与注册表摘要不同，未下载线上包，未登录或执行计费生成。500 卡缩放、旧格式往返和 P5/P6 待验。

### 15:16 | claude-code

- done: Agent 回复正文中的 http(s) 链接改为优先经应用内浏览器路由打开，支持文档工作台/自由组合模式，不支持的场景回退系统浏览器
- decision: 复用 browserOpenRouting.openUrlInAppBrowser：文档工作台复用同 URL 标签或已有侧边浏览器面板，否则在编辑区预览区新开网页标签；自由组合复用 web 面板或新建面板；非主界面/其他模式回退系统浏览器
- modified:
  - `src/renderer/src/components/workbench/agent/MarkdownRenderer.tsx`

### 15:09 | Antigravity

- done: 统一链接图片、行内图片与 HTML 块内图片的选中行为与卡片视觉样式：单行独立 [![alt](img)](url) 升级为带 linkUrl/linkTitle 的 customImage 块；HtmlResolvedImage 对内容大图自动应用卡片样式与 data-mc-image-* 交互包装器；修复 inlineImage 单击选中与 htmlBlock 链接点击吞选中；补齐 selectionHighlight 与 CSS 选区遮罩。
- decision: 保留连续多行无空行徽章与文字混排链接图片为 paragraph 内 mcLink > inlineImage；对 HtmlResolvedImage 内高>64且宽>=120的内容大图才启用卡片样式与交互包装器，并隐藏内嵌图片的删除/保存本地操作以防误删外层 HTML 块。
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irTypes.ts`
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/customImageBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/HtmlResolvedImage.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineImageInline.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/htmlBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/imageInteractions.tsx`
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/core/irSyntax.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/htmlBlockUtils.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/blockSpecs.test.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.test.ts`
- lesson: BlockNote 0.57 对 content:'none' 自定义 inline 默认置 selectable:false，需显式接管普通左键 mousedown 设 TextSelection；不透明图片需 ::after 覆层才能显示选区底色，且 htmlBlock 内需抑制内嵌图片包装器的二次 ::after 叠加。
- unresolved: 需在 pnpm run dev 中实机复核单行链接图片选中框、htmlBlock 内 <a> 左键选中/Ctrl+点击打开以及小徽章排除卡片边框效果。

### 15:08 | Antigravity

- done: 将全局实心警告色 warning-fill 从棕色 #B45309 调整为亮琥珀 #F59E0B 并新增深色前景 token on-warning-fill (#262626)，迁移全量 bg-warning-fill 前景及独立警告图标至 text-accent-amber，同步更新 DESIGN.md、主题契约测试与 KNOWLEDGE.md
- modified:
  - `src/renderer/src/styles/themeTokens.css`
  - `tailwind.config.js`
  - `DESIGN.md`
  - `src/renderer/src/styles/themeTokens.test.ts`
  - `src/renderer/src/components/ConfirmModal.tsx`
  - `src/renderer/src/components/ui/FormControls.tsx`
  - `src/renderer/src/pages/WorkbenchPage.tsx`
  - `src/renderer/src/components/workbench/agent/AgentHistoryMenu.tsx`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/renderer/src/components/workbench/markdown/annotations/AnnotationUiHost.tsx`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjection.css`
  - `src/renderer/src/components/workbench/WorkbenchGitPanel.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlAnnotationPreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchHtmlVisualEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchStatusPill.tsx`
  - `src/renderer/src/components/workbench/WorkbenchXlsxDocument.tsx`
  - `src/renderer/src/pages/DiagnosticsPage.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`

### 15:01 | Antigravity

- done: 将移除当前工作区确认弹窗从 warning 警告色改为 danger 红色
- modified:
  - `src/renderer/src/components/workbench/WorkspaceMenuContent.tsx`

### 14:54 | Antigravity

- done: 实现工作台 Markdown 编辑器方案 A：新增 htmlBlock 块级安全渲染与源码编辑、inlineHtml 行内 HTML 原子与编辑浮层、inlineImage 与 mcLink 嵌套图片链接支持，同步消费方白名单/样式/测试并通过全量 vitest、tsc、lint 与 build
- decision: 保留 <table> 归 htmlTable（单元格编辑），新增 htmlBlock 承载其余闭合容器型与独立媒体/链接图片 HTML 块，并借助 react-markdown + remark-gfm + rehype-raw + 自定义白名单 rehypeSanitizeHtmlBlock 支持容器内混写 Markdown；inlineHtml 与 inlineImage 补齐行内 HTML 与嵌套图片链接（[![alt](img)](url)）。
- added:
  - `src/renderer/src/components/workbench/markdown/nodes/htmlBlockUtils.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/htmlLinkNavigation.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/HtmlResolvedImage.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/htmlBlock.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineHtmlInline.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineImageInline.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/htmlBlockUtils.test.ts`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irTypes.ts`
  - `src/renderer/src/components/workbench/markdown/core/irParse.ts`
  - `src/renderer/src/components/workbench/markdown/core/irSerialize.ts`
  - `src/renderer/src/components/workbench/markdown/core/irVisibleText.ts`
  - `src/renderer/src/components/workbench/markdown/core/irBlockNote.ts`
  - `src/renderer/src/components/workbench/markdown/core/inputRuleLogic.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/index.ts`
  - `src/renderer/src/components/workbench/markdown/api/facadeTypes.ts`
  - `src/renderer/src/components/workbench/markdown/api/editorFacade.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/pmTextModel.ts`
  - `src/renderer/src/components/workbench/markdown/annotations/annotationFootnoteExport.ts`
  - `src/renderer/src/components/workbench/markdown/diff/diffProjectionMath.ts`
  - `src/renderer/src/components/workbench/markdown/plugins/selectionHighlight.ts`
  - `src/renderer/src/components/workbench/markdown/bnTheme.css`
  - `src/renderer/src/components/workbench/markdown/core/irSyntax.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irLossy.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/blockSpecs.test.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/inlineSpecs.test.ts`
- lesson: htmlBlockUtils.ts 通过动态 import browserOpenRouting 与零 DOM 依赖保证 Node vitest 可直接导入 nodes/index.ts；htmlBlock 根容器需 w-full min-w-0 flex-1，CSS 覆盖 Tailwind preflight 的 img display:block 确保徽章同行与 align=center 生效。
- unresolved: 当前开发机运行的是无 CDP 调试端口的正式 MultiDeck 进程，未做实机桌面 UI/交互验收，需在 pnpm run dev 中按 README 语料手动核对。

### 14:46 | Antigravity

- done: 修复工作区切换弹窗移除当前打开工作区无确认且不关闭切换的 bug：区分当前与非当前移除流程、补全 ConfirmModal 与浮层 disableDismiss 防穿透、统一 Windows 路径归一化并跨面板同步 recentWorkspaces
- decision: 移除当前工作区弹 warning 确认框并说明不删本地文件；非当前历史项保持一键移除；文档工作台关闭后回落默认工作区，自由工作台面板关闭后回到空工作区选择页
- modified:
  - `src/renderer/src/store/workbench/workbenchPureHelpers.ts`
  - `src/renderer/src/store/workbench/workbenchPureHelpers.test.ts`
  - `src/renderer/src/store/workbench/workbenchTypes.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/WorkspaceDropdownMenu.tsx`
  - `src/renderer/src/components/workbench/WorkspaceMenuContent.tsx`
  - `src/renderer/src/components/workbench/WorkbenchVaultPopover.tsx`
  - `src/renderer/src/components/free-workbench/runtime/FreePaneHost.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeFilePaneContent.tsx`
- lesson(promoted): ConfirmModal 经 Portal 挂到 document.body 且无浮层标记，从浮层内打开时父级浮层必须支持 disableDismiss，并在点击确认后先关弹层再调用 store action，避免点击穿透卸载或与 htmlEditLeaveGuard 冲突

### 14:41 | claude-code

- done: 加固无限画布共享文档并发保存、外部变更与交互预览边界，并加固插件 CLI 操作互斥、取消与重装回滚
- context: 提交前复核当前工作区改动并补齐验证：vitest 45 通过、eslint、node/web 类型检查与 pnpm build 均通过
- decision: 画布拖拽/缩放仅保留视口本地预览，手势结束才合入共享文档；CLI 旧版本清理延后到技能、安装记录与宿主路径全部切换成功后
- added:
  - `src/renderer/src/store/canvasDocStore.test.ts`
- modified:
  - `SESSION_LOG.md`
  - `TODO.md`
  - `src/main/services/PluginService.test.ts`
  - `src/main/services/PluginService.ts`
  - `src/main/services/canvasFileService.test.ts`
  - `src/main/services/canvasFileService.ts`
  - `src/main/services/canvasGenerationService.ts`
  - `src/main/services/plugins/pluginCliRuntime.test.ts`
  - `src/main/services/plugins/pluginCliRuntime.ts`
  - `src/renderer/src/components/workbench/WorkbenchTocRail.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasViewport.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
  - `src/renderer/src/components/workbench/canvas/canvasCaptureBus.ts`
  - `src/renderer/src/components/workbench/canvas/canvasDocStore.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/shared/utils/canvasFile.ts`

### 13:11 | claude-code

- done: 同步 html-report 上游 efa6c5f：A4 打印安全、editorial-white 预设、安全压缩内联、三态视觉审计等
- context: 上游仓库 D:/Project/html-report；按 KNOWLEDGE 流程整文件复制 scripts/references 后再重打 SKILL.md 本地化补丁
- decision: 保留 SKILL.md 中文触发锚点描述与第 0 步运行时接线；ORIGIN.md 快照更新为 efa6c5f
- modified:
  - `build/skills/internal/html-report/ORIGIN.md`
  - `build/skills/internal/html-report/SKILL.md`
  - `build/skills/internal/html-report/references/checklist.md`
  - `build/skills/internal/html-report/references/diagram-routing.md`
  - `build/skills/internal/html-report/references/tone-routing.md`
  - `build/skills/internal/html-report/scripts/build_report.py`
  - `build/skills/internal/html-report/scripts/inline_assets.py`
  - `build/skills/internal/html-report/scripts/scaffold.py`
  - `build/skills/internal/html-report/scripts/validate_report.py`

### 12:13 | claude-code

- done: 修复 OpenAI ChatGPT 订阅登录失败（ProviderAuthController 调用 runtime.login 时未透传 LoginOptions.getDeviceId，导致 pi-ai openai-chatgpt 登录必抛 requires a device ID）；同时修复 GitHub Copilot 订阅登录的 text 提示空输入被前端禁用的问题，并补单测
- context: 截图报错来源为 pi-ai dist/auth/oauth/openai-chatgpt.js 的 agentHostId()；审计全部 7 个内置订阅供应商（anthropic/github-copilot/kimi-coding/meta/openai/openai-codex/xai）与 WorkBuddy，仅 openai 需要 getDeviceId，仅 github-copilot 需要空文本提交
- decision: 设备 ID 复用 pi SettingsManager.getOrCreateDeviceId() 持久化在 agentDir/settings.json，与内核/CLI 行为一致；由 AgentSessionService 通过 ProviderDeps.getDeviceId 注入 ProviderAuthController；UI 仅对 prompt.type === 'text' 放行空提交
- modified:
  - `src/main/services/ProviderAuthController.ts`
  - `src/main/services/agent/AgentProviderService.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/components/workbench/agent/AgentAuthDialog.tsx`
  - `src/main/services/agent/AgentProviderService.test.ts`
- lesson(promoted): pi-ai 1.6 的 OpenAI Sign in with ChatGPT 登录要求 runtime.login 第 4 参 LoginOptions.getDeviceId() 返回稳定 UUID（SettingsManager.getOrCreateDeviceId 落盘 agentDir/settings.json），不传会立即报 requires a device ID (UUID)；新增/升级内核后要核对 provider oauth login 对 LoginOptions 的消费。原生 AuthPrompt type=text 允许空串（GitHub Copilot 企业域留空=github.com），前端不得一律用非空校验禁用提交

### 12:06 | claude-code

- done: 核对 TODO 三条待办完成度：插件首期代码部分已完成，TODO 收敛为剩余验收与 ISV 阻塞项；发版收口与 Gemini 重复注入仍未做
- modified:
  - `TODO.md`

### 12:05 | Antigravity

- done: 文件树吸顶行补充悬停轻量「收起」按钮，并完整移除树内过滤与「仅目录」功能（AppIcon/FreeFilePaneContent 还原至零 diff）
- decision: 吸顶行点击目录名负责回到顶部，不重复画回顶按钮；仅在 hover 时右侧浮现单个「收起」文字按钮替代 Git 徽标位置，左侧箭头仍兼容点击收起
- modified:
  - `src/renderer/src/components/workbench/files/fileTreeNavigation.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeFilePaneContent.tsx`

### 11:52 | Antigravity

- done: 文件树实现精简版 Tree Sticky Scroll（无数字/无悬停药丸/无横线，仅末行轻投影）与树内即时过滤（含「仅目录」开关）
- decision: 吸顶行去掉逐行与底边横线，仅保留末行极轻投影；不展示目录统计数字与悬停药丸按钮，保持与原生目录行一致；工具栏按钮收敛为 w-7 h-7 以在 260px 最小左栏宽下完整容纳 8 个图标
- added:
  - `src/renderer/src/components/workbench/files/fileTreeNavigation.ts`
- modified:
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/free-workbench/content/FreeFilePaneContent.tsx`

### 11:40 | claude-code

- done: 记录 TODO：Gemini AI 面板回复操作栏按钮重复注入问题
- modified:
  - `TODO.md`

### 11:28 | Antigravity

- done: 大纲导航悬停胶囊中的 Hx 徽标去掉背景与 padding，字号从 text-tiny 放大至 text-label
- modified:
  - `src/renderer/src/components/workbench/WorkbenchTocRail.tsx`

### 11:28 | Antigravity

- done: 文件树实现方案 A 缩进参考线（常驻极淡竖线 + 活跃/悬停分支主色微蓝高亮，悬停零重渲染）
- decision: 复用 border-subtle / primary 语义变量实现双主题自适应；通过 data-guide-state 命令式切换高亮态，避免 React 悬停重渲染与单行更新覆盖
- modified:
  - `src/renderer/src/assets/index.css`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`

## 2026-12-26

### 21:56 | Antigravity

- done: 完成 Google Flow CLI 插件全链路落地：Fork ffroliva/gflow-cli 至 max-doo/multideck-flow-cli 并发布 win32-x64/linux-x64 便携目录包 Release v0.123.0-portable.1；主仓上线 Ed25519 签名远程 CLI 索引 cli-plugin-index、泛化目录包运行时、Bash+PowerShell 双端扣费 bypassRequiresApproval 护栏、设置页动态 3 步向导、图标与薄路由 Skill。
- decision: 按用户功能做全与便于维护的要求，采用 Fork gflow-cli + python-build-standalone 便携目录包（免 PyInstaller 误报与 Playwright Chromium 下载）+ 复用 OTA Ed25519 公钥的 cli-plugin-index 远程热更新索引。
- added:
  - `src/main/services/plugins/pluginCliCatalog.ts`
  - `src/main/services/plugins/pluginCliCatalog.test.ts`
  - `src/main/services/permissionPolicy.flow.test.ts`
  - `scripts/publish-cli-plugin-index.mjs`
  - `src/renderer/src/assets/plugins/flow.svg`
  - `build/skills/plugin-assets/flow/skills/flow-cli/SKILL.md`
  - `build/skills/plugin-assets/flow/skills/flow-cli/references/commands.md`
- modified:
  - `src/shared/types/plugin.ts`
  - `src/main/services/plugins/pluginCliRuntime.ts`
  - `src/main/services/plugins/pluginCliRuntime.test.ts`
  - `src/main/services/plugins/pluginRegistry.ts`
  - `src/main/services/plugins/pluginRegistry.test.ts`
  - `src/main/services/PluginService.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/commandAnalyzer/externalCommandGate.ts`
  - `src/main/services/commandAnalyzer/bashAnalyzer.ts`
  - `src/main/services/commandAnalyzer/psAstAnalyzer.ts`
  - `src/main/services/permissionPolicy.ts`
  - `src/renderer/src/assets/plugins/index.ts`
  - `src/renderer/src/components/workbench/agent/plugins/pluginUi.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/PluginInstalledRow.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`
  - `package.json`
- lesson(promoted): 受管 CLI 目录包（如 python-build-standalone 5938 文件）在解包后首次运行 probeCmd 会受冷启动与杀软首扫影响超过 10s，probeCmd 应同步复用 statusTimeoutMs；Windows 下 node 调用 tsx 应直连 node_modules/tsx/dist/cli.mjs 而非 shell:true 调 tsx.cmd；GitHub Actions 无 checkout 的 release job 必须显式传 -R repo，且 macOS 公共 runner 可能排队 15m 超时，宜支持按平台增量发布并合并 SHA256SUMS.txt。
- unresolved: macOS（darwin-arm64 / darwin-x64）便携包因 GitHub macOS 公共 runner 排队 15m 超时尚未产出，待 runner 可用后增量补发并刷新 cli-plugin-index 即可。

### 21:34 | Antigravity

- done: 按方案 A 精简无限画布交互并完成二次 CDP 实机验收：移除伴读抽屉/箭头平移双按钮/JSON源码入口/右上保存状态文案，改为左键框选+右键拖动平移、卡片直渲 Markdown、双击图片进灯箱，并修复 BlockNote 拖块正文解析与灯箱 workbench-file:// 加载
- decision: 画布不保留伴读抽屉与模式切换按钮，普通/MD/摘录/AI卡直渲 Markdown，图片复用 WorkbenchImageLightbox；JSON 源码入口与右上角常驻保存状态移除，仅保留静默自动保存、冲突横幅与 Ctrl+S 提示
- modified:
  - `src/renderer/src/components/workbench/canvas/CanvasViewport.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasNodeCard.tsx`
  - `src/renderer/src/components/workbench/canvas/CanvasModals.tsx`
  - `src/renderer/src/components/workbench/canvas/WorkbenchCanvasEditor.tsx`
  - `src/renderer/src/components/workbench/workbenchImageUtils.ts`
- removed:
  - `src/renderer/src/components/workbench/canvas/CanvasCompanionDrawer.tsx`
- lesson(promoted): BlockNote 拖块写入 MC_MARKDOWN_BLOCK_MIME 的值仅为标记 '1'，真实正文在 peekMarkdownBlockDrag().text / text/plain；WorkbenchImageLightbox 的 resolveWorkbenchImageSource 须直通 workbench-file:// URL 否则会误当相对路径；染色卡片用 backgroundImage linear-gradient 叠加 bg-surface-solid 保证不透明

### 21:18 | Antigravity

- done: 完成无限画布一期开发与实机 CDP 验收，并按要求将全部工具条/浮层/弹窗/伴读抽屉改为纯色背景
- decision: 画布全部工具条/浮层/弹窗/伴读抽屉采用 bg-surface-solid + border-border-subtle 纯色样式，弃用毛玻璃；listTargets 仅返回已配置凭据的 API 模型及网页 AI 渠道
- added:
  - `src/shared/types/canvas.ts`
  - `src/shared/utils/canvasFile.ts`
  - `src/main/services/canvasFileService.ts`
  - `src/main/services/canvasFileService.test.ts`
  - `src/main/services/canvasGenerationService.ts`
  - `build/skills/internal/canvas/SKILL.md`
  - `build/skills/internal/canvas/scripts/layout_canvas.mjs`
  - `src/renderer/src/components/workbench/canvas/`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/services/workbench/fileMutations.ts`
  - `src/main/services/workbench/orphanImages.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/ipc/context.ts`
  - `src/main/ipc/workbench.ts`
  - `src/main/ipcHandlers.ts`
  - `src/preload/domains/workbench.ts`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/store/workbench/workbenchTypes.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `src/renderer/src/components/workbench/surfaceKeepAlive.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/SaveReplyToWorkspaceMenu.tsx`
  - `src/renderer/src/components/CustomContextMenu.tsx`
- lesson(promoted): themeTokens.css 中 --color-surface-subtle-rgb 在浅色模式为 0 0 0（依赖 alpha 0.04），使用 bg-surface-subtle/60 会退化为深灰遮罩；AI 节点下拉菜单必须挂在 overflow-hidden 圆角裁剪层之外，且 listTargets 不应下发未配置的 1700+ 目录模型

### 20:44 | Antigravity

- done: 修订无限画布实施计划并交付 V3 离线交互原型（含跨面板闭环、侧滑伴读、嵌套子画布、内置 canvas Skill 演示及二期生图/视频类型化槽位预览），通过 JS 语法、文档链接及 Headless Chrome CDP 八场景截图验收
- decision: 一期聚焦知识画布+跨面板闭环+API优先文字AI+内置canvas Skill（逻辑图JSON交确定性Node脚本排版）；二期扩展类型化槽位、Multi-AI对比、双通道生图及仅API异步轮询生视频；底层优先轻量提取infinite-canvas并在P0设React Flow回退门禁
- added:
  - `docs/prototypes/infinite-canvas-v3.html`
- modified:
  - `docs/workbench/infinite-canvas-implementation-plan.md`
  - `docs/DOCS_INDEX.md`

### 16:57 | Antigravity

- done: 重构 3D/CAD 预览区三段式图标优先顶栏与 liquid-glass-menu 显示设置浮层（图层换用 Layers 叠层图标）、新增右上角交互式 3D ViewCube 视角立方体、3D 正交/透视无缝切换与按需静态太阳阴影（PCFShadowMap + 方位/高度角调节）
- decision: 阴影采用 autoUpdate=false 按需静态烘焙（仅开启/调角度/切图层/切线框时重算），>200万面降档 1024px、半透明材质仅接收不投射；ViewCube 共享主 WebGLRenderer 通过 scissor/viewport 渲染于右上角，2D 与漫游态自动隐藏；3D 环境背景改全屏 NDC 平面兼容正交投影
- added:
  - `extensions/preview-shared/viewCube.ts`
- modified:
  - `src/shared/utils/previewExtCamera.ts`
  - `src/main/services/previewExt/previewExtCamera.test.ts`
  - `extensions/preview-shared/tapeMeasure.ts`
  - `src/shared/types/previewExtension.ts`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
  - `extensions/preview-shared/environment.ts`
  - `extensions/preview-shared/shell.ts`
- lesson: Three.js 0.188 已移除 PCFSoftShadowMap（会报 warning 并回退 PCFShadowMap），直接使用 PCFShadowMap；运行时切换 renderer.shadowMap.enabled 必须给所有 MeshStandardMaterial 标 needsUpdate=true 触发着色器重编译；tapeMeasure 平面判定必须解绑 camera.type===OrthographicCamera 改为显式 mode===2d，否则 3D 正交测距会清零 Z 轴；ViewCube 在 fov=34 下 CUBE_CAM_DIST 需 3.8 才能避免顶面与底环被裁边
- unresolved: dist/preview-extensions/ 已本地重建但未发布线上 Release；ViewCube 拖拽旋转与真实鼠标点击 26 向切换、以及 400万+ 面真实模型开启阴影的烘焙耗时仍建议在 pnpm run dev 前台窗口人工体验确认

### 16:40 | Daisy

- done: 完成 Blender 预览收尾，修正运行时下载重试及实例网格卷尺，完成真实本地模型验收
- context: 用户明确禁止重复下载 Blender 和代理下载。全程仅使用已存在 Blender 5.2.6、已安装便携版及本地 HTTP 测试夹具；保留其他任务的未提交变更。
- modified:
  - `src/main/services/previewExt/blenderRuntimeInstaller.ts`
  - `src/main/services/previewExt/blendPreview.test.ts`
  - `extensions/preview-shared/measureSnap.ts`
  - `extensions/preview-shared/tapeMeasure.ts`
  - `extensions/preview-shared/shell.ts`
  - `extensions/preview-shared/measureSnap.test.ts`
- lesson: 分段失败重试不能累加失效的字节，必须校验 Content-Range，等待所有并发任务退出并避免隐式完整重下；已安装版本校验通过后直接复用。
- lesson: 测量实例网格时共享原始顶点和索引，同时使用各实例变换和边界。
- lesson: 92 项测试通过，lint、web/node TS 检查、全部七种预览扩展构建及应用构建通过；真实 Hurva 48,162 面模型旋转/量距通过，15,308,790 面大模型显示及缓存重开通过。
- unresolved: 未进行真实官方远程下载（按用户要求），未发布正式扩展或安装包；无 Blender 的纯缩略图分支仅有自动化覆盖。

### 15:57 | Antigravity

- done: 新增 3D 预览低饱和天空/地面地平线渐变背景、FPS 自由飞行漫游模式（Pointer Lock + 拖拽兜底 + WASD/QE/Shift/Alt/滚轮调速 + G/双击落位人眼高度），并将 preview-skp 由 glTF Y-up 归一化为统一 Z-up、修复半球光天/地方向
- decision: 背景采用无限远低饱和天空/地面 Shader 天空球（默认开启、可切纯色、2D 自动隐藏）；漫游采用自由飞行可穿墙进入封闭门窗室内，优先 Pointer Lock 鼠标锁定并兼容未锁定拖拽
- added:
  - `extensions/preview-shared/environment.ts`
  - `extensions/preview-shared/walkthrough.ts`
  - `src/main/services/previewExt/previewExtProtocol.test.ts`
- modified:
  - `extensions/preview-skp/src/worker.ts`
  - `extensions/preview-shared/shell.ts`
  - `src/shared/utils/previewExtCamera.ts`
  - `src/main/services/previewExt/previewExtCamera.test.ts`
  - `src/main/services/previewExt/previewExtProtocol.ts`
  - `src/main/index.ts`
  - `src/main/webviewManager.ts`
  - `src/shared/types/previewExtension.ts`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
- lesson: preview-ext 权限必须在 index.ts 与 webviewManager.ts 两处同步收窄放行 pointerLock（后者在 registerWebviewHandlers 中覆盖前者）；Three.js 0.188 自定义 ShaderMaterial 需加 #include <colorspace_fragment> 避免发暗偏色；CDP 测 webview 必须连 guest target 截图，非前台窗口下 main/guest 的 requestPointerLock 均报 WrongDocumentError
- unresolved: 非前台 CDP 环境未能实测真实鼠标锁定手感与双击/G 落位室内交互，需人工在 pnpm run dev 前台窗口点按验证；dist/preview-extensions/ 已本地构建未发布线上 Release；previewExtensionInstaller.test.ts 有 2 条与本次无关的预存超时用例（疑与工作区未提交的 preview-blend/previewExtensionService 改动有关）

### 15:25 | Codex

- done: 接续 Codex 卷尺任务并完成收尾：保留前一会话的 SKP/3DM/DWG/DXF 卷尺实现；重新构建四个扩展，更新开发实例并正常重启以清空旧清单缓存。71 项 preview 相关测试、全项目 lint、node/web 独立 tsc、preview extensions build 和完整 pnpm run build 全通过；开发实例实测四格式点选和旋转、DXF 大绝对坐标线段 2D 5mm / 3D 13mm / 旋转后13mm、Esc 清除和退出。真实 DWG 缺单位显示模型单位，3DM/SKP 显示 m。原有正式安装版和其他工作树改动未触碰。
- context: 用户授权直接使用开发实例；已限制到 scratch/preview-ext-lab/workspace 及四个测试文件，保留原扩展备份 scratch/tape-check/original-extensions。最终测试日志和截图保留于 scratch/tape-check。
- added:
  - `extensions/preview-shared/measureSnap.ts`
  - `extensions/preview-shared/tapeMeasure.ts`
  - `extensions/preview-shared/measureSnap.test.ts`
- modified:
  - `extensions/preview-3dm/src/extract.ts`
  - `extensions/preview-dxf/src/worker.ts`
  - `extensions/preview-shared/shell.ts`
  - `extensions/preview-shared/types.ts`
  - `extensions/preview-skp/src/worker.ts`
  - `src/renderer/src/components/icons/AppIcon.tsx`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
  - `src/shared/types/previewExtension.ts`
  - `vitest.config.markdown.ts`
- lesson: 开发实例原地替换预览包后，主进程会复用旧版本 manifest（资产 size 校验导致加载挂起）；正式发布须递增扩展版本，开发测试在更新时正常重启主进程，不能仅重新打开 tab。
- unresolved: 未提交、未推送、未发布签名扩展及安装包；正式上线需独立发布版本，macOS 未实测。网格/曲线为渲染几何捕捉，曲面/复杂实体不作为 CAD 原生精密测量保证。

### 15:06 | Codex

- done: 将 Markdown 回归测试依赖的 scratch 语料固化为随仓库提交的 fixtures，修复 26 项测试可复现性
- added:
  - `src/renderer/src/components/workbench/markdown/__fixtures__/corpus/`
- modified:
  - `src/renderer/src/components/workbench/markdown/core/irTestUtils.ts`
  - `src/renderer/src/components/workbench/markdown/harness/endToEnd.test.ts`
  - `src/renderer/src/components/workbench/markdown/core/irRoundtrip.test.ts`
  - `docs/workbench/markdown-editing-inventory.md`
  - `docs/workbench/markdown-tiptap-migration-architecture.md`
- lesson: 测试夹具不得依赖 gitignored 的 scratch/；含 CRLF、BOM、无尾换行等字节级断言的 .md 夹具需用目录级 .gitattributes (*.md -text) 禁止换行归一；语料长期缺失会掩盖序列化基准更新（64bfb993 最小上下文转义后 irRoundtrip 预期过时），恢复夹具时需对照 irLossy.test.ts 最新既定行为同步基准。

### 15:05 | Antigravity

- done: 落地按故障隔离边界分级的文件预览限制治理方案（P0+P1）：统一共享阈值常量与位图头尺寸探测、堵死超限导图空白覆写与Markdown盲编死锁、补齐各格式超限兜底卡片与文案、修PDF自动全量预取/PPTX临时目录泄漏/XLSX N+1重解、压缩包条目与文本截断、图片对齐50MB与复制保护、EPUB/Archive总字节LRU及surfaceKeepAlive重型类别上限、DWG转DXF 64MB门控
- decision: 主渲染进程内格式严控硬边界并禁止无界强开；严守preview-ext分区零工作区路由隔离红线；零新增生产依赖
- added:
  - `src/main/services/workbench/imageDimensions.ts`
  - `src/main/services/workbench/imageDimensions.test.ts`
  - `src/main/services/previewLimits.test.ts`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/services/workbench/fileRead.ts`
  - `src/main/services/mindmapFileService.ts`
  - `src/main/ipc/genoffice.ts`
  - `src/main/ipc/workbench.ts`
  - `src/main/services/pptxConvertService.ts`
  - `src/main/services/archiveService.ts`
  - `src/main/services/epubService.ts`
  - `src/main/services/previewExt/previewExtensionService.ts`
  - `src/main/services/workbenchService.readFile.test.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/WorkbenchMindmapFileEditor.tsx`
  - `src/renderer/src/components/workbench/WorkbenchCodePreview.tsx`
  - `src/renderer/src/components/workbench/docx-edit/WorkbenchDocxDocument.tsx`
  - `src/renderer/src/components/workbench/WorkbenchPdfPreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchPdfViewer.tsx`
  - `src/renderer/src/components/workbench/WorkbenchPptxPreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchArchivePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchImagePreview.tsx`
  - `src/renderer/src/components/workbench/WorkbenchImageLightbox.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/imageSourceUtils.ts`
  - `src/renderer/src/components/workbench/markdown/nodes/customImageBlock.tsx`
  - `src/renderer/src/components/workbench/workbenchImageUtils.ts`
  - `src/renderer/src/components/workbench/surfaceKeepAlive.ts`
  - `src/renderer/src/components/workbench/markdown/surfaceKeepAlive.test.ts`
  - `src/renderer/src/workers/officeXlsx.worker.ts`
- lesson(promoted): PDF.js PDFDataRangeTransport 默认 disableAutoFetch=false 且 ChunkedStream 预分配整文件 Uint8Array，必须显式传 disableAutoFetch:true 防后台全量拉取
- lesson(promoted): pptxConvertService 临时 job-* 目录此前未清理会永久泄漏源文件副本，必须在 finally 删除并在 sweepStaleCache 清理过期 job-* 目录
- lesson(promoted): officeXlsx.worker.ts 的 worksheetXmlOf 每次调用重跑 JSZip.loadAsync 会触发打开时 N+1 全包重解，需复用 EditSessionXml.zip
- lesson(promoted): markdown/nodes/imageSourceUtils.ts 与 workbenchImageUtils.ts 并存重复的 resolveWorkbenchImageSource，改动返回契约需同步两处
- unresolved: 未执行 pnpm run dev 桌面端手工交互验证（超限 Markdown/导图/CSV/Drawio/DOCX、20-50MB 图片预览、PPTX 转换清理、archive 提示条）；vitest 中 irRoundtrip/endToEnd 26 条失败为本地缺少 scratch/markdown-inventory/corpus 导致的预存环境问题

### 13:48 | Codex

- done: 完成大文件拆分收尾。工作台改为公开导出入口，Agent 抽出供应商和文件事务。修复双面板改名租约与未保存内容、父目录链接逃逸、旧刷新请求状态污染及凭据异常脱敏。四入口 22267→11455 行。lint、双端 tsc、build、108 个文件 1637 项通过。隔离 Electron 验收覆盖工作区协议授权、改名与保存、模型延迟切换、审批、Worker、跨会话撤销阻断、分支回退及重启。
- context: 主进程两域交叉审查通过，验收证据在 scratch/phase4-close/acceptance.md。模型请求使用本机模拟网关。
- decision: 沿用 A+ 方案第 8 节，保留会话状态机与 Office 编辑器初始化边界。
- added:
  - `src/main/services/agent/AgentProviderService.ts`
  - `src/main/services/agent/AgentProviderService.test.ts`
  - `src/main/services/agent/AgentFileTransactions.ts`
  - `src/main/services/agent/AgentFileTransactions.test.ts`
  - `src/main/services/agent/AgentTurnFileTracker.ts`
  - `src/main/services/agent/agentFilePersistence.ts`
  - `src/renderer/src/store/workbench/workbenchExternalRename.test.ts`
  - `src/main/services/workbench/workspacePaths.ts`
  - `src/main/services/workbench/workspaceRegistry.ts`
  - `src/main/services/workbench/fileProtocol.ts`
  - `src/main/services/workbench/fileMutations.ts`
  - `src/main/services/workbench/clipboard.ts`
  - `src/main/services/workbench/workbenchService.test.ts`
- modified:
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/agent/ProviderCatalogRefresh.ts`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/store/workbenchStore.ts`
  - `AGENTS.md`
  - `docs/design/code-splitting-route-a-plus-plan.md`
- unresolved: 两个 Markdown 套件另有 11 项通过、26 项缺少本地语料。父会话分叉复制与并发撤销、WorkBuddy 账号切换及并发网关注册仍有基线时序风险。未验证真实供应商登录与系统剪贴板。

### 08:43 | Codex

- done: 按日志脚本提示归并近期稳定经验及索引，补充 Store 基线回放与类型比较注意事项，核对已归档的 Worker 等待语义。
- added:
  - `.memory/sessions/2026-12-19.md`
- modified:
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `SESSION_LOG.md`

### 08:42 | Codex

- done: 沿用 A+ 方案第 8 节，按职责抽出工作台扫描、索引、监听、读取，Agent 目录与刷新、事件、消息和只读快照，以及两个 Store 的注册、分发、持久化与操作。四个入口 22267→15196 行。125 步扩展差分回放一致，隔离 Electron 实测双宿主、双 Agent、本机模拟流式网关、审批拒绝、Worker、文件撤销重做、分支回退和重启恢复。lint、双侧 tsc、build、104 文件 1617 项测试通过。
- context: 基线 83c7f4c1，差分与桌面验收材料在 scratch/phase4-acceptance/
- decision: 复用原入口、单一状态与现有权限策略，未搬迁尚待确认的授权、写盘和凭据实现。
- added:
  - `src/main/services/agent/AgentFileSnapshots.test.ts`
  - `src/main/services/agent/AgentFileSnapshots.ts`
  - `src/main/services/agent/AgentModelCatalog.test.ts`
  - `src/main/services/agent/AgentModelCatalog.ts`
  - `src/main/services/agent/AgentSessionEvents.test.ts`
  - `src/main/services/agent/AgentSessionEvents.ts`
  - `src/main/services/agent/ProviderCatalogRefresh.ts`
  - `src/main/services/agent/sessionMessages.ts`
  - `src/main/services/workbench/fileRead.ts`
  - `src/main/services/workbench/orphanImages.ts`
  - `src/main/services/workbench/scanUtils.ts`
  - `src/main/services/workbench/workspaceIndex.ts`
  - `src/main/services/workbench/workspaceWatcher.ts`
  - `src/renderer/src/store/agent/agentApi.ts`
  - `src/renderer/src/store/agent/agentSessionDispatcher.ts`
  - `src/renderer/src/store/agent/agentSessionEvents.ts`
  - `src/renderer/src/store/agent/agentSessionRegistry.ts`
  - `src/renderer/src/store/agent/agentSessionTypes.ts`
  - `src/renderer/src/store/workbench/kbPanelActions.ts`
  - `src/renderer/src/store/workbench/kbPanelPersistence.ts`
  - `src/renderer/src/store/workbench/workbenchPaneRegistry.ts`
  - `src/renderer/src/store/workbench/workbenchPersistence.ts`
  - `src/renderer/src/store/workbench/workbenchTabActions.ts`
  - `src/renderer/src/store/workbench/workbenchTabHelpers.ts`
  - `src/renderer/src/store/workbench/workbenchTabTreeHelpers.test.ts`
  - `src/renderer/src/store/workbench/workbenchTreeActions.ts`
  - `src/renderer/src/store/workbench/workbenchTreeHelpers.ts`
  - `src/renderer/src/store/workbench/workbenchTypes.ts`
- modified:
  - `AGENTS.md`
  - `docs/DOCS_INDEX.md`
  - `docs/design/code-splitting-route-a-plus-plan.md`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/store/agentSessionStore.ts`
  - `src/renderer/src/store/workbenchStore.ts`
- unresolved: 双宿主同一文件外部改名存在跟随不一致，拆分前模拟回放已有同类行为。Markdown 语料缺失导致另两组单跑 26 个 ENOENT。

## 2026-12-25

### 14:20 | Codex

- done: 提交前复核并分组暂存 Computer Use 受管 CLI 插件改造与 Webxtract 撤回，随后重建 Windows 安装包
- modified:
  - `SESSION_LOG.md`

### 13:33 | Codex

- done: 按用户确认撤回 Webxtract 接入，恢复原 Defuddle 单引擎，移除新增依赖、测试封装及许可文件。七项原功能集成测试与主进程类型检查、定向 lint 通过。
- decision: 仅反向撤回 842f4411 的四个文件，移除本次未跟踪的测试和许可证；研究数据留 scratch，其他并行任务改动保留；未提交或发布。
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/webClipCapture.ts`
- removed:
  - `src/main/services/webClipCapture.test.ts`
  - `src/main/services/webClipCapture.node-test.ts`
  - `assets/licenses/webxtract.txt`

### 13:28 | Codex

- done: 将 computer-use 插件调整到插件注册表与发现页第一位
- modified:
  - `src/main/services/plugins/pluginRegistry.ts`
  - `src/main/services/plugins/pluginRegistry.test.ts`

### 13:24 | Codex

- done: Computer Use 改为内置 CLI 插件：上游官方包按需下载、目录级安全解包、流式进度/取消/停滞超时、插件生命周期驱动私有 daemon 与 PATH 热更新，并适配插件设置 UI 一步安装
- context: 用户确认采用 Gemini 方案：直接从 trycua 官方 Release 下载，免维护；不改 cua-driver 二进制，保留宿主层全部定制
- decision: 版本/URL/SHA-256 钉死在 pluginRegistry.ts；目录包安装到 agentDir/plugins/computer-use/<version>/，不再复用系统 PATH 同名命令；卸载/停用先停 daemon 再清目录
- added:
  - `build/skills/plugin-assets/computer-use`
  - `src/main/services/cuaDriverRuntime.ts`
  - `src/main/services/plugins/pluginCliRuntime.test.ts`
- modified:
  - `build/skills/plugin-assets/computer-use/skills/computer-use/SKILL.md`
  - `build/skills/plugin-assets/computer-use/skills/computer-use/ORIGIN.md`
  - `docs/agent/computer-use-skill-design.md`
  - `scripts/prepare-runtime.mjs`
  - `src/main/ipcHandlers.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/main/services/CuaDriverHost.ts`
  - `src/main/services/PluginService.ts`
  - `src/main/services/PluginService.test.ts`
  - `src/main/services/agentRuntimeEnv.ts`
  - `src/main/services/agentRuntimeEnv.test.ts`
  - `src/main/services/plugins/pluginCliRuntime.ts`
  - `src/main/services/plugins/pluginRegistry.ts`
  - `src/main/services/plugins/pluginRegistry.test.ts`
  - `src/renderer/src/components/workbench/agent/AgentPluginsSettings.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/PluginSetupModal.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/pluginUi.tsx`
  - `src/shared/types/plugin.ts`
- removed:
  - `build/skills/internal/computer-use`
- lesson(promoted): 目录包 CLI 解包要处理归档自带的顶层目录条目（roots 只有 1 个但目录项本身不含 /），剥离根目录时应同时丢弃等于根名的目录条目
- lesson(promoted): Windows 下卸载/重装受管 CLI 目录前必须先 stop 私有 daemon，否则可执行文件被占用导致删除或重命名失败；CuaDriverHost.stop 应可重入且允许之后再次 start
- unresolved: Windows 桌面端尚未实测插件下载安装/取消/停用重装与安装包体积回归；macOS 目录解包仅单测覆盖，需签名构建做 TCC 与安装验收

### 12:11 | Antigravity

- done: 撤回移除 3D 拖拽惯性的修改（恢复 enableDamping=true 与 DAMPING_FACTOR=0.08 平滑阻尼），重建并重新发布 1.0.0 扩展包到 GitHub Release preview-extensions
- modified:
  - `extensions/preview-shared/shell.ts`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): 数百万面大模型完全关闭 OrbitControls 阻尼会让逐帧相机阶跃与掉帧直接暴露为拖拽卡顿，需保留轻量阻尼平滑
- unresolved: 本机若已安装上一轮无阻尼 1.0.0，因版本号相同不会自动提示更新，需卸载重装一次

### 12:05 | Antigravity

- done: 修复 previewExtensionService.list() 阻塞远端目录拉取隐患，改为立即返回本地安装状态+后台单飞刷新
- modified:
  - `src/shared/types/previewExtension.ts`
  - `src/main/services/previewExt/previewExtensionService.ts`
  - `src/renderer/src/store/previewExtensionStore.ts`
  - `src/main/services/previewExt/previewExtensionInstaller.test.ts`
- lesson(promoted): preview-ext 索引文件名 preview-ext-index.json 是签名文件名 preview-ext-index.json.sig 的子串，在测试或 mock 路由里必须先匹配签名文件再匹配索引文件，否则签名请求会被误路由到索引分支。

### 12:05 | Antigravity

- done: 发布全部 6 个 1.0.0 预览扩展及签名索引到 GitHub Release preview-extensions，线上签名与 6 个扩展包 size 校验全部通过
- context: 发布地址：https://github.com/max-doo/MultiDeck/releases/download/preview-extensions/preview-ext-index.json；未删除旧 1.0.8/1.0.9/1.0.10 zip 资产（共 12 个）
- modified:
  - `SESSION_LOG.md`
- unresolved: 已安装旧 1.0.x 的机器需手动卸载后重装 1.0.0；待确认是否清理 Release 上的 12 个旧 zip

### 12:03 | Antigravity

- done: 将全部 6 个预览扩展版本号重置为 1.0.0（每项独立声明以便后续按需递增），并清空重建 dist/preview-extensions
- decision: 所有预览扩展统一回到 1.0.0 起点并各自显式声明 version，后续仅对有修改的扩展单独升版
- modified:
  - `scripts/build-preview-extensions.mjs`
  - `.memory/KNOWLEDGE.md`
- unresolved: 尚未发布到 GitHub Release；线上 preview-extensions 仍为 1.0.10，发布 1.0.0 后旧机需卸载重装一次并可清理旧 1.0.x zip

### 11:53 | Antigravity

- done: 移除 3D 预览拖拽惯性/阻尼，实现未选中与选中模式均松手即停，并通过 CDP 像素级零漂移验证
- decision: 保留双击/F/视角预设的程序化平滑过渡，但关闭拖拽旋转的阻尼惯性；EXTENSION_VERSION 暂不回退，待用户确认是否重置为 1.0.0
- modified:
  - `extensions/preview-shared/shell.ts`
  - `.memory/KNOWLEDGE.md`
- unresolved: 线上 GitHub Release 已发布 1.0.10（含旧阻尼逻辑），本地已重建无阻尼版本，待确认是否重置版本号到 1.0.0 后重新发布

### 10:54 | Codex

- done: 在 scratch 中复验 Webxtract 0.0.7 单引擎替换：100 个真实网页、结构样本、3 个谷德网站项目
- decision: 单引擎处理阶段约 7.4 倍提速，但 15 页 F1 下降超过 10 个百分点、论坛和测评明显漏正文，未达到用户的损失可控前提；保留现有双路径，未改生产源码
- added:
  - `scratch/webxtract-qa/pure.ts`
  - `scratch/webxtract-qa/compare-pure.ts`
  - `scratch/webxtract-qa/pure-results.json`
  - `scratch/webxtract-qa/pure-chinese.ts`
  - `scratch/webxtract-qa/pure-structure.ts`
  - `scratch/webxtract-qa/pure-summary.md`

### 10:40 | Antigravity

- done: 修复 Rhino 3DM 模型解析错乱并重构 3D 预览零跳动选中/旋转/缩放交互（1.0.10）
- decision: 单击仅高亮对象不改相机/target，选中后拖拽与滚轮用 Z-up 刚体转盘公式绕选中中心旋转缩放（pivot 屏幕投影不变）；已网格化 Brep 轮廓线仅在顶层且 250k 段预算内保留，线性边直连并缓存实例原型网格；pickAtPointer 用 400k 三角面预算初筛确保 424 万面 SKP 点击 <50ms
- added:
  - `src/shared/utils/previewExtCamera.ts`
  - `src/main/services/previewExt/previewExtCamera.test.ts`
  - `src/main/services/previewExt/previewExt3dm.test.ts`
- modified:
  - `extensions/preview-shared/types.ts`
  - `extensions/preview-shared/shell.ts`
  - `extensions/preview-3dm/src/extract.ts`
  - `extensions/preview-3dm/src/worker.ts`
  - `extensions/preview-skp/src/worker.ts`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
  - `scripts/build-preview-extensions.mjs`
  - `.memory/KNOWLEDGE.md`
- lesson(promoted): rhino3dm file.objects 含 isInstanceDefinitionObject 块定义原型必须顶层跳过（否则未缩放英寸原型堆叠原点导致错乱）；Brep 边线若全量采样会在实例化模型上爆出 2680 万段超时；直接改 controls.target 会触发 OrbitControls lookAt 甩镜头
- unresolved: 未发布至 GitHub Release（未执行 publish:preview-extensions），本地 dist/preview-extensions 已更新至 1.0.10

### 10:33 | Antigravity

- done: 修复 TIFF 假内置并新增 preview-tiff 多页预览扩展
- added:
  - `src/shared/utils/previewExtTiff.ts`
  - `src/renderer/src/assets/file-icons/tiff.svg`
  - `extensions/preview-tiff/index.html`
  - `extensions/preview-tiff/src/worker.ts`
  - `extensions/preview-tiff/src/renderer.ts`
  - `src/main/services/previewExt/previewExtTiff.test.ts`
- modified:
  - `src/shared/types/workbench.ts`
  - `src/main/services/workbenchService.ts`
  - `src/renderer/src/components/workbench/files/WorkbenchFileTree.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileChip.tsx`
  - `src/renderer/src/components/workbench/markdown/nodes/wikiLinkRuntime.ts`
  - `src/renderer/src/components/workbench/WorkbenchArchivePreview.tsx`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/shared/types/previewExtension.ts`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
  - `scripts/build-preview-extensions.mjs`
  - `scripts/publish-preview-extensions.mjs`
  - `src/main/services/workbenchService.readFile.test.ts`
  - `src/main/services/previewExt/previewExtensionInstaller.test.ts`
- lesson(promoted): utif2 的 decodeImage 不预检尺寸且会缓存 ifd.data，必须在 decodeImage 前读原始 t256/t257 做像素预算校验，并在 toRGBA8 后 delete ifd.data 防止多页浏览累积内存；UTIF.decodeImage 在删掉 ifd.data 后可正常重新解码。

### 10:29 | Codex

- done: 接入 Webxtract 0.0.7 网页清洗快路径，web_fetch、发送到 AI/Agent、保存笔记均复用；完成100个 WCXB 快照、7项 Node 断言及真实 Electron 剪藏/笔记/Agent 投递验证。
- decision: 保留 Defuddle 回退；对最终 Markdown 渲染文本进行原文块顺序与重复次数核验，拒绝无明确正文区域/低覆盖率页面。实测8/100走快路径（43.1ms→11.0ms），整体耗时无加速，原文保真优先。
- added:
  - `assets/licenses/webxtract.txt`
  - `src/main/services/webClipCapture.test.ts`
  - `src/main/services/webClipCapture.node-test.ts`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/webClipCapture.ts`
- unresolved: 外部 AI 实际上传、Mac、正式安装包未验收；部分公网域名被现有本机198.18/15 SSRF策略阻断，未改变网络策略。

### 10:16 | Codex

- done: 分组提交工作区既有修改：预览扩展体系（含 http.ts maxAttempts 依赖收拢）、仓库更名 OTA 冻结、agent skill 扫描顺序修复、插件徽章收敛、设置页与记忆文档；发现并修正首次提交 12384c5f 因 http.ts 未同批导致的提交粒度不完整问题
- context: 用户仅要求提交修改，不改代码；PowerShell 无 heredoc 改用 -F 临时消息文件；提交前 git diff --cached --check 发现 dwgConvertService.ts 尾部空行（未修改，保持原样）
- decision: 采用 git reset --soft 6d004c6c 重排三个提交，把 http.ts 的 maxAttempts 与 previewExtensionCatalog 调用合入同一提交，保证每个提交可独立通过类型检查
- added:
  - `.memory/sessions/2026-12-18.md`
- modified:
  - `SESSION_LOG.md`
  - `.memory/INDEX.md`
  - `.memory/KNOWLEDGE.md`
  - `TODO.md`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson(promoted): 多主题分组提交时，被新代码依赖的公共基础设施改动必须与该功能同批提交；仅按文件主题分组容易漏掉跨文件依赖，导致中间提交无法通过类型检查
- unresolved: dwgConvertService.ts 第 363 行存在文件末尾多余空行（new blank line at EOF），未修改代码，建议后续单独修复

### 10:15 | Antigravity

- done: 更新落地页仓库 max-doo/MultiChat-LP 内 GitHub 链接为 max-doo/MultiDeck 并推送部署，同步主仓 TODO
- modified:
  - `TODO.md`

### 10:09 | Codex

- done: 按用户提供的 Windows SketchUp 文件图标截图修正 SKP SVG，调整文件页比例、折角、蓝色标志的位置和大小，恢复左侧伸出文件页的部分及白色斜纹；浏览器渲染 290px 与 20px 检查
- modified:
  - `src/renderer/src/assets/file-icons/skp.svg`

### 10:09 | Antigravity

- done: 沉淀仓库更名后 OTA 发布红线至 KNOWLEDGE.md/INDEX.md 并精炼 TODO 下一版发版项
- modified:
  - `.memory/KNOWLEDGE.md`
  - `.memory/INDEX.md`
  - `TODO.md`

### 10:06 | Codex

- done: 按系统文件图标风格重绘 DXF/DWG/3DM/SKP 四个 SVG 图标：DWG 深蓝、DXF 浅蓝（同一造型换字母与配色，含十字光标且中心偏左），3DM 深色渐变整页 + 白色犀牛头 + 红眼，SKP 白页 + 蓝色 3D SU 标；删除被取代的 3dm.png/skp.png
- context: 图标造型参照 Windows 资源管理器中 ZWCAD/Rhino/SketchUp 的实际图标截图；Rhino 轮廓沿用已核对的官方路径数据，所有大标识加 clipPath 裁切防止溢出文件页
- added:
  - `scratch/build-cad-file-icons.mjs`
- modified:
  - `src/renderer/src/assets/file-icons/dxf.svg`
  - `src/renderer/src/assets/file-icons/dwg.svg`
  - `src/renderer/src/assets/file-icons/3dm.svg`
  - `src/renderer/src/assets/file-icons/skp.svg`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/PreviewExtensionsSettings.tsx`
- removed:
  - `src/renderer/src/assets/file-icons/3dm.png`
  - `src/renderer/src/assets/file-icons/skp.png`

### 10:04 | Codex

- done: 3D 预览导航交互升级与 .blend 可行性调研：新增 3DM/SKP 对象 AABB 拾取数据；未选中时滚轮朝光标缩放，单击对象将旋转/缩放中心设为对象中心并显示蓝色包围盒，双击聚焦选中对象，空白/Esc 恢复模型中心；视角预设围绕当前目标点；调研 Blender/Rhino/SketchUp 导航惯例并评估 .blend（无成熟浏览器解析器，建议 Blender headless→GLB）
- context: 用户反馈 3D 旋转中心不对，希望像 Rhino 一样围绕选中物件缩放，并询问 Blender .blend 支持可行性；本机未安装 Blender
- decision: 3D 导航沿用 OrbitControls 鼠标映射，仅新增对象拾取与 zoomToCursor 行为；.blend 暂不实现，推荐先做 .glb/.gltf 或检测本机 Blender 后台导出 GLB 的转换器方案
- modified:
  - `extensions/preview-shared/types.ts`
  - `extensions/preview-shared/shell.ts`
  - `extensions/preview-3dm/src/extract.ts`
  - `extensions/preview-3dm/src/worker.ts`
  - `extensions/preview-skp/src/worker.ts`
  - `scripts/build-preview-extensions.mjs`
  - `docs/workbench/workbench-preview-extension-design.md`
- lesson(promoted): 3D 对象为中心的 Orbit/Zoom 需要 Worker 下发对象 AABB 拾取盒并在 shell 中维护 target：选中时关闭 zoomToCursor、双击按选中半径重算相机距离，未选中再开启 zoomToCursor；Blender .blend 直读需 depsgraph，优先 headless 导出 GLB

### 10:02 | Antigravity

- done: 执行 GitHub 仓库原位更名（MultiChat-desk -> MultiDeck）阶段 A 与阶段 B，完成重定向与双端实网冒烟、代码/脚本/测试/文档切换及全仓风险审查
- decision: 原位改名为 max-doo/MultiDeck，永久冻结签名清单 repository 为 max-doo/MultiChat-desk，UpdateModal 白名单改为大小写不敏感同时放行新旧路径；publish-preview-extensions.mjs 切新仓，线上 preview-ext-index.json 暂不重发（经 301 兼容）
- modified:
  - `electron.vite.config.ts`
  - `src/main/updater/buildConfig.ts`
  - `src/main/updater/manifest.ts`
  - `src/renderer/src/components/AboutSection.tsx`
  - `src/renderer/src/components/UpdateModal.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `scripts/publish-preview-extensions.mjs`
  - `tests/ota/updater-core.test.ts`
  - `tests/ota/checker-runtime.test.ts`
  - `tests/ota/download-enospc.test.ts`
  - `README.md`
  - `docs/GITHUB_GUIDE.md`
  - `docs/design/rebrand-multideck-implementation.md`
  - `docs/design/in-app-update.md`
  - `docs/design/in-app-update-acceptance.md`
  - `docs/design/repo-rename-implementation.md`
  - `TODO.md`
- lesson(promoted): 仓库原位改名后 API 301 指向 /repositories/<numeric_id>/releases/latest（1 跳），网页/资产 301 指向新名再 302 到 release-assets.githubusercontent.com（2 跳）；改名后务必保留未重发资源（如 preview-ext-index.json 内 zip URL）经 301 的兼容核验

### 10:00 | Antigravity

- done: 新增 .ai 内置预览（复用 PDF.js 且暗色不反色）与 preview-psd 按需预览扩展（支持 .psd/.psb，含 2D 画布宿主泛化、图层显隐与无合成图降级合成），通过单测/类型检查/lint/构建与隔离实例 CDP 验收
- added:
  - `src/renderer/src/assets/file-icons/ai.svg`
  - `src/renderer/src/assets/file-icons/psd.svg`
  - `src/renderer/src/components/workbench/WorkbenchAiPreview.tsx`
  - `src/shared/utils/previewExtPsd.ts`
  - `extensions/preview-psd/index.html`
  - `extensions/preview-psd/src/worker.ts`
  - `extensions/preview-psd/src/renderer.ts`
  - `src/main/services/previewExt/previewExtPsd.test.ts`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/services/workbenchService.ts`
  - `src/main/services/workbenchService.readFile.test.ts`
  - `src/main/services/previewExt/previewExtensionInstaller.test.ts`
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionGate.tsx`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
  - `src/shared/types/previewExtension.ts`
  - `scripts/build-preview-extensions.mjs`
  - `scripts/publish-preview-extensions.mjs`
- lesson(promoted): ag-psd 即使传 useImageData: true 内部仍会调用 createImageData（缺省触发 createCanvas）；Worker 与 Node 测试需显式传 initializeCanvas(createCanvas, createImageData)，且不可从 ag-psd/dist/initializeCanvas 导入（会拉进 node-canvas）。
- lesson(promoted): CDP 验收隔离 dev:instance 时应过滤 !url.includes('#') 避免误连 #toolbar 窗口，且文件树导航按钮文本为「文档工作台」。

### 09:52 | Codex

- done: 将 DXF/DWG/3DM/SKP 文件图标替换为 cad-3d-file-icons-svg 图标集的四个 SVG，并在设置页「文件预览扩展」卡片标题前加对应文件图标
- context: 图标来源 D:\下载\cad-3d-file-icons-svg.zip；沿用现有 FileTypeIcon 的 EXT_TO_ICON 映射与 FileExtensionIcon 组件，viewBox 48x48 直接作为 img 使用
- added:
  - `src/renderer/src/assets/file-icons/dxf.svg`
  - `src/renderer/src/assets/file-icons/dwg.svg`
  - `src/renderer/src/assets/file-icons/3dm.svg`
  - `src/renderer/src/assets/file-icons/skp.svg`
- modified:
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/PreviewExtensionsSettings.tsx`

### 01:10 | Codex

- done: 3DM 预览修复与增强：Brep 逐面缓存网格渲染、边线兜底、Rhino 材质颜色/粗糙度/透明度恢复（WorkerMeshPart 同图层多材质）、默认黑白图层自适应、光源去重与 MeshStandardMaterial 着色、稳健取景包围盒排除远处孤立对象；3DM 上限升至 256MB/800 万面、SKP 面数上限升至 800 万并改用 Float32Builder 流式累加；解析/转换全链路显示阶段进度、百分比与耗时（DXF、3DM、SKP、DWG 转换阶段）；目录索引/签名请求加时间戳绕过 CDN 缓存；官方品牌文件图标（DXF/DWG Autodesk A，3DM Rhino，SKP SketchUp）；发布 1.0.8，生产验收 44/44 通过；实测 160.69MB/235 万面 3DM 与 19.81MB/424 万面 SKP 正常渲染
- context: 用户反馈 3DM 发黑/缺面/无材质、文件大小与面数阈值过小、解析无进度；使用用户提供的真实样本 小学改造渲染.3dm 160.69MB、场地.skp 19.81MB 与 Hurva 网格/NURBS 两个版本实测
- decision: 3DM 以 256MB 文件硬保护 + 800 万三角面预算为准，不再用 50/128MB 限制 NURBS 模型；进度必须真实：DXF/3DM/SKP 用 Worker 百分比，DWG 转换子进程无进度输出时用阶段文案+不确定动画+已用秒数，转换后的 DXF 解析继续显示百分比
- added:
  - `src/renderer/src/assets/file-icons/dxf.svg`
  - `src/renderer/src/assets/file-icons/dwg.svg`
  - `src/renderer/src/assets/file-icons/3dm.png`
  - `src/renderer/src/assets/file-icons/skp.png`
- modified:
  - `src/renderer/src/components/workbench/FileTypeIcon.tsx`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionGate.tsx`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
  - `src/shared/utils/previewExtGeometry.ts`
  - `src/shared/types/previewExtension.ts`
  - `src/main/services/previewExt/previewExtensionCatalog.ts`
  - `src/main/services/previewExt/previewExtGeometry.test.ts`
  - `src/main/services/previewExt/previewExtensionInstaller.test.ts`
  - `extensions/preview-shared/types.ts`
  - `extensions/preview-shared/shell.ts`
  - `extensions/preview-3dm/src/extract.ts`
  - `extensions/preview-3dm/src/worker.ts`
  - `extensions/preview-dxf/src/worker.ts`
  - `extensions/preview-skp/src/worker.ts`
  - `scripts/build-preview-extensions.mjs`
  - `docs/workbench/workbench-preview-extension-design.md`
- lesson(promoted): 3DM 文件体积不能按网格模型衡量：NURBS 65MB 仅 4.8 万三角面，上限应结合文件硬保护（256MB）与三角面预算（800 万）并流式累加；Rhino Brep 必须用 BrepFace.getMesh 且先于 Mesh 分支识别；孤立远坐标对象要用稳健包围盒排除出取景

### 00:02 | Codex

- done: 预览扩展线上发布与桌面验收收尾：发布 1.0.2 资产并校验签名/4 包在线可下载；发布脚本改为 zip→索引→签名并自动复核；目录元数据请求复用有限重试；DXF 暗色 CAD 画布与 2D 裁剪面修复、图层菜单 portal 不透明浮层、移除终止预览与解析耗时；生产实例验收 44/44 通过并完成截图核对
- context: 按 docs/workbench/workbench-preview-extension-design.md 实施；用户反馈安装 404、设置页排序与网格、DXF 暗色 CAD 风格、图层菜单被遮挡、2D 看不见线与冗余按钮/耗时信息
- decision: 扩展运行在独立 preview-ext Session；终止预览与解析耗时按用户反馈删除并同步设计文档；仅对索引/签名小 GET 重试，包下载保持手动重试
- added:
  - `scripts/publish-preview-extensions.mjs`
- modified:
  - `src/main/services/previewExt/previewExtensionCatalog.ts`
  - `src/main/updater/http.ts`
  - `src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx`
  - `docs/workbench/workbench-preview-extension-design.md`
- lesson(promoted): GitHub Release 分发资产需按 zip→索引→签名 顺序上传，并用带时间戳查询串复核线上索引签名与各包 content-length，避免 CDN 缓存造成旧索引/新签名错配

## 2026-12-24

### 23:34 | Antigravity

- done: 统一「关于与更新」卡片内「查看使用说明」与「检查新版本」的行样式，移除嵌套边框与重复 glass-panel
- modified:
  - `src/renderer/src/pages/SettingsPage.tsx`
  - `src/renderer/src/components/AboutSection.tsx`

### 23:33 | Antigravity

- done: 将 Skills 设置页中的「目录」与「Skill 列表」拆分为两个独立的 glass-panel 卡片，与其他 Agent 设置页统一
- modified:
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx`

### 23:10 | Codex

- done: 实现文件预览扩展（内置插件按需安装）整套方案：独立 preview-ext 非持久 Session webview 与专用 workbench-file handler/CSP/严格守卫、guest 最小桥、Ed25519 签名索引分发与原子安装、DWG 官方 LibreDWG 转换器下载与缓存转换、设置页四卡片与 Gate/Surface 宿主工具栏、dxf/dwg/3dm/skp 四个扩展包与构建脚本；真实样本 CDP 验收 50/50 通过
- context: 按 docs/workbench/workbench-preview-extension-design.md 实施；新增 devDependencies three、dxf-parser@1.1.2、rhino3dm@9.2.0、openskp@1.11.0；验收实验台在 scratch/preview-ext-lab（gitignored）
- decision: 扩展运行在 partition=preview-ext 独立非持久 Session，协议只服务 workbench-file://preview-ext；上传主程序包不带解析依赖，扩展 zip 由 build:preview-extensions 产物发布；DWG 不自带 GPL 二进制，用户确认后下载官方原包校验固定 SHA-256 再本地提取 5 文件
- added:
  - `src/shared/types/previewExtension.ts`
  - `src/shared/utils/previewExtGeometry.ts`
  - `src/main/services/previewExt`
  - `src/main/ipc/previewExtension.ts`
  - `src/preload/domains/previewExtension.ts`
  - `src/renderer/src/components/PreviewExtensionsSettings.tsx`
  - `src/renderer/src/components/workbench/preview-ext`
  - `src/renderer/src/store/previewExtensionStore.ts`
  - `extensions`
  - `scripts/build-preview-extensions.mjs`
- modified:
  - `package.json`
  - `pnpm-lock.yaml`
  - `src/main/index.ts`
  - `src/main/ipc/context.ts`
  - `src/main/ipcHandlers.ts`
  - `src/main/webviewManager.ts`
  - `src/preload/guest.ts`
  - `src/preload/index.ts`
  - `src/renderer/src/components/workbench/WorkbenchFileSurface.tsx`
  - `src/renderer/src/components/workbench/WorkbenchPreviewChrome.tsx`
  - `src/renderer/src/pages/SettingsPage.tsx`
- lesson(promoted): esbuild iife 打包 emscripten WASM 模块（rhino3dm）时 import.meta.url 不可用，emscripten 默认 new URL('x.wasm', import.meta.url) 会抛 Invalid URL；工厂需显式传 locateFile，同时仍可用 wasmBinary 直接实例化
- lesson(promoted): webview 在条件渲染中被卸载后重新挂载时，事件订阅 useEffect 的依赖必须包含真实挂载条件（如 webviewMounted），仅依赖 never-terminated 布尔不会重新挂监听；dom-ready 还可能在监听挂载前触发，需在 effect 内立即用 getURL() 补判并监听 did-stop-loading
- lesson(promoted): keep-alive 多文件视图下 offsetParent 不能判断活跃预览（隐藏容器仍返回非空），CDP 验收用 el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) 选可见实例
- unresolved: SKP 缺真实 VFF 2021+/MFC 2017 样本，仅验证损坏样本优雅失败；Worker while(true)/guest 主线程死循环卡死压力未注入测试

### 22:25 | Antigravity

- done: 修复未勾选 ~/.agents/skills 仍被 pi 内核自动加载的问题：AgentResourceLoader 启用 noSkills: true 并显式按优先级组装扫描目录，保存目录后立即刷新设置页列表
- decision: 改用 noSkills: true + resolveSkillScanDirs 显式目录序列（agentDir/skills -> extraSkillDirs -> 项目级 .pi/skills 与至 .git 根的祖先 .agents/skills[排除未勾选 ~/.agents/skills] -> bundledSkillDirs），避免 skillsOverride 后置过滤造成的同名遮蔽问题
- added:
  - `src/main/services/AgentResourceLoader.test.ts`
- modified:
  - `src/main/services/AgentResourceLoader.ts`
  - `src/main/services/agent/AgentWorkspaceConfigService.ts`
  - `src/main/services/agent/AgentWorkspaceConfigService.test.ts`
  - `src/main/services/AgentSessionService.ts`
  - `src/renderer/src/components/workbench/agent/AgentSkillsSettings.tsx`
- lesson(promoted): pi-coding-agent 的 DefaultResourceLoader 在 noSkills=false 时会无条件扫描 ~/.agents/skills 且排在 additionalSkillPaths 之前，skillsOverride 无法阻止同名遮蔽；要让宿主勾选开关生效必须设 noSkills: true 并显式传入有序目录。

### 22:19 | Antigravity

- done: 收口 PluginStatusBadge 仅显示需要额外提示的状态（待授权/部分启用/授权到期/连接异常/免密钥可用），隐藏与开关或安装按钮重复的未安装/已启用/已停用徽标
- modified:
  - `src/renderer/src/components/workbench/agent/plugins/pluginUi.tsx`
  - `src/renderer/src/components/workbench/agent/plugins/PluginMarketCard.tsx`

### 22:18 | Antigravity

- done: 隐藏插件市场卡片中的冗余「未安装」徽标，保留已安装及异常状态徽标
- modified:
  - `src/renderer/src/components/workbench/agent/plugins/PluginMarketCard.tsx`

### 22:14 | Antigravity

- done: 精简插件市场卡片布局：移除第二行重复的 vendor 名称，将安装状态徽标合并到标题行
- modified:
  - `src/renderer/src/components/workbench/agent/plugins/PluginMarketCard.tsx`

### 22:09 | Codex

- done: 重新打包 MultiDeck 1.3.10 Windows NSIS 安装包并校验产物
- context: 基于提交 6d004c6c 执行 pnpm run build:win:nsis；旧安装包、blockmap 与 latest.yml 已备份至 dist/installer-backups。
- lesson(promoted): NSIS 重打后核对 latest.yml 的 SHA-512 与 blockmap、大小和时间，并单独检查 Authenticode 状态；构建成功不等于安装或运行验收。

### 20:57 | Antigravity

- done: 修复插件托管 MCP 折叠区块误用 bg-surface-subtle/60 导致浅色模式下变成 60% 黑灰底色的问题
- modified:
  - `src/renderer/src/components/workbench/agent/AgentMcpSettings.tsx`
- lesson(promoted): surface-subtle/surface-hover/surface-panel 在 tailwind.config.js 中使用固定 alpha 变量（无 <alpha-value>），禁止追加 Tailwind /透明度 修饰符，否则会把原 0.04 透明度覆盖成 0.6 纯黑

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
- lesson(promoted): browser-use 决定性动作判定不可把 text 与 ariaLabel 拼接做裸中文子串匹配，必须结合 tag/href、元信息特征与描述态短语剥离，避免文章时间戳（如「2小时前发布」）绕过域名授权与 bypass 强弹审批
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
- lesson(promoted): browser_tabs list 切换标签前必须先同步挂 waitForNextBrowserUsePaneWcId 再调用 activateTab/webActivateTab/routeKbPanel；已是当前可见激活态时绝不能走 waitForNext，否则会因不重触发登记而 6s 超时
- lesson(promoted): pi tool_search 默认 DEFAULT_TOOL_SEARCH_LIMIT=8，9 个 browser_* 工具必须在 deferredToolsCatalog 中提示 limit 10 才能一次全部激活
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
- lesson(promoted): CUA 自定义 cursor theme 的产物文件名必须是 <theme-id>.cua-theme；CUA_DRIVER_CURSOR_THEME_DIR 可隔离主题库，start_session 的 cursor_theme 是 {theme_id, reduced_motion} 对象而非字符串。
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
- lesson(promoted): CUA CLI 的动作命令需要宿主先启动嵌入式 daemon；将 start() 放在 beforeToolCall 检测到 cua-driver 命令之后再执行，可同时做到按需启动与命令前就绪。
- lesson(promoted): Electron 屏幕边缘提示层应为每显示器一个 transparent/frame:false/alwaysOnTop/focusable:false/skipTaskbar 窗口，并立即 setIgnoreMouseEvents(true)，避免抢焦点或拦截点击。
- lesson(promoted): CUA 0.85 agent cursor 的颜色不是可传入的 RGB 参数：默认按 session 取色并可启用 halo/glow 动效，真正自定义颜色需要一个受信任的 .cua-theme 编译产物。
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
- lesson(promoted): Skill 的常驻路由广告与正文读取是两层懒加载；tool_search 只搜索/激活 deferred 或 codemode 工具，不搜索 Skill。
- lesson(promoted): 随包 CLI 不等于可用：CUA CLI 在干净机器不会自动启动 daemon；应使用应用私有 socket 的 serve --embedded 并显式让模型命令带 --socket，不能连接用户默认服务。
- lesson(promoted): DO_NOT_TRACK=1 是 CUA Driver 0.85 支持的无全局配置遥测退出方式；无需改写用户的 ~/.cua-driver/config.json。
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
- lesson(promoted): GitHub Actions macOS artifact 大文件下载用 gh run download 会因无断点续传触发 unexpected EOF，应取重定向 URL 后用 curl.exe -C - --retry 20 续传；macos-15 arm64 算力紧张时会被排队 15 分钟自动取消（无步骤日志，需查 check-runs annotations），gh run rerun --failed 重跑即可保留已成功的 x64 产物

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
- lesson(promoted): explainApproval 现有正则仅剥离 text/markdown 围栏而不剥离 json 围栏（纯重构未改动，后续可独立评估收紧）；Node 单测协作者使用最小结构化 store/ModelRegistry/ActiveSessionHandle 接口可彻底避开 electron-store set 重载冲突与 Electron/Pi 运行时依赖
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

