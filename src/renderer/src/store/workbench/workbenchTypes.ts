import type {
  WorkbenchFileNode, WorkbenchFileCategory, WorkbenchSearchResult, WorkspaceTagInfo,
  WorkspaceLinkEntry, WorkspaceUnreferencedImagesSummary, GitStatus, GitActionResult, GitPushProgress,
  GitBaselineStatus, WorkbenchCreateFileKind
} from '../../../../shared/types/workbench'
import type { GeminiCanvasExtractedData } from '../../../../shared/types/geminiCanvas'
import type { BrowserHistoryNavigationSource } from '../../../../shared/types/browserHistory'
import type { ReaderBackgroundTheme } from '../../../../shared/utils/readerTheme'
import type {
  KbBrowserTabSnapshot, KbPanelInstance, KbPanelKind, KbPrimaryState, KbSecondaryState,
  KbTerminalSlotSnapshot
} from './kbPanelLayout'
import type {
  EditorMode, ImageBackgroundTheme, WorkbenchSortPreference, WorkbenchTabInsertTarget, WorkbenchTabItem
} from './workbenchPureHelpers'

export type SaveStatus = 'saved' | 'saving' | 'error' | 'conflict'
export interface SaveActiveFileResult {
  saved: boolean
  reason?: 'oversized' | 'conflict' | 'error' | 'binary' | 'no-active' | 'read-only'
}
export interface DocumentAnnotationFlushResult {
  saved: boolean
  error?: string
}
export type HtmlEditLeaveDecision = 'saved' | 'discarded' | 'cancelled'
export type WorkbenchContentWidth = 'narrow' | 'medium' | 'wide'
export type WorkbenchAiAction = 'ask' | 'explain' | 'polish' | 'summarize'
/** @deprecated 槽位化 redesign 后仅作迁移读取的旧类型，勿在新代码使用。 */
export type WorkbenchRightPane = 'ai' | 'mindmap' | null

export type WorkbenchPaneKind = 'legacy' | 'free'

export interface WorkbenchStoreState {
  /** 所属 pane 的稳定 ID：legacy-workbench（旧三栏工作台）或自由工作台面板 ID */
  paneId: string
  // 工作区状态
  workspacePath: string | null
  workspaceName: string
  /** 主进程 activateWorkspace 返回的版本号；用于 closeWorkspace 防止关错工作区。 */
  workspaceGeneration: number
  recentWorkspaces: string[]
  defaultWorkspacePath: string | null
  fileTree: WorkbenchFileNode[]
  expandedFolderIds: Set<string>
  isLoadingTree: boolean
  /** 按工作区记忆的“显示隐藏项（工程依赖、缓存、配置等）”开关状态 */
  showHiddenFiles: boolean
  /** 正在单层懒加载子项的目录相对路径集合 */
  loadingDirectoryPaths: Set<string>
  /** 「在文件树中显示」的一次性消费请求：文件树挂载后消费并清空（侧栏收起时树未挂载，
      事件式派发会丢失，故用 store 态承载）；requestedAt 供陈旧请求防御 */
  pendingTreeReveal: { path: string; requestedAt: number } | null
  isInitialized: boolean

  // 当前激活文档与预览元信息
  activeFilePath: string | null
  /** openFile 读盘在途的目标路径（竞态守卫用）：编辑器在「无激活文档」期间据此渲染骨架屏 */
  openingFilePath: string | null
  /** 当前激活标签标识（文件标签等于 activeFilePath；新标签页为 __new_tab__:N，此时 activeFilePath 为 null） */
  activeTabPath: string | null
  /** 快速打开文件弹窗状态（Ctrl+O 或空白页“打开文件”触发） */
  isQuickOpenOpen: boolean
  /** 快速打开弹层的锚点矩形（鼠标点击触发时由按钮提供；键盘触发为 null，按面板顶部居中定位） */
  quickOpenAnchorRect: { left: number; top: number; bottom: number; width: number } | null
  /** 已打开的标签页集合（固定标签始终排在普通标签之前） */
  openTabs: WorkbenchTabItem[]
  /** 最近访问标签顺序（最新在前，用于 Ctrl+Tab 与关闭标签后智能回退） */
  mruTabOrder: string[]
  /** 最近关闭的标签路径栈（支持 Ctrl+Shift+T 恢复） */
  closedTabHistory: string[]
  activeFileContent: string
  activeFileCategory: WorkbenchFileCategory | null
  activeFileDataUrl: string | null
  activeFileUrl: string | null
  activeFileMime: string | null
  activeFileSize: number | null
  activeFileOversized: boolean
  /** 当前文档的 document 标注数；删除确认会据此说明旁路影响。 */
  activeAnnotationCount: number
  isDirty: boolean
  saveStatus: SaveStatus
  lastSavedAt: number | null
  /** 同 absPath 多面板共编：另一 pane 持有写租约时本 pane 的活动文件只读跟随 */
  activeFileReadOnly: boolean
  /** 当前活动文件写租约持有者 paneId；自持或无租约时为 null */
  activeFileLeaseOwner: string | null
  // 外部冲突：保存时检测到磁盘 mtime 比内存新，拉回来的磁盘版本内容
  conflictDiskContent: string | null
  // 可视化编辑期间注册的序列化回调：保存前拉取 iframe 内的最新 DOM
  htmlEditFlusher: (() => Promise<string>) | null
  /** .docx 编辑会话的保存接管：字节保存走 officeedit IPC，与文本写盘链完全分叉（impl-plan 7.2） */
  officeEditSaveHandler: (() => Promise<SaveActiveFileResult>) | null
  /** mindmap 类别级保存接管：画布挂载时注册、卸载注销；命中时 saveActiveFile 委托导图管线。 */
  mindmapSaveHandler: (() => Promise<SaveActiveFileResult>) | null
  /** canvas 类别级保存接管：无限画布挂载时注册、卸载注销；命中时 saveActiveFile 委托画布队列。 */
  canvasSaveHandler: (() => Promise<SaveActiveFileResult>) | null
  // 切文件/切工作区前由可视化编辑组件接管确认，避免静默自动保存或直接丢改动
  htmlEditLeaveGuard: (() => Promise<HtmlEditLeaveDecision>) | null
  /** 当前是否处于 HTML 可视化编辑态；用于隐藏会遮挡浮层工具的通用状态胶囊。 */
  htmlVisualEditing: boolean
  /** 代码预览面板是否处于可编辑态（源码编辑/代码编辑）；只读查看态为 false。 */
  codePreviewEditable: boolean
  /** 富文本 Markdown 防抖同步注册的冲刷回调：切模式/保存/切文件前同步落入 activeFileContent */
  markdownSyncFlusher: (() => void) | null
  /** 源码模式防抖同步注册的冲刷回调：切模式/保存/切文件/Git 操作前同步落入 activeFileContent */
  sourceSyncFlusher: (() => void) | null

  // 搜索相关
  searchQuery: string
  isSearching: boolean
  searchResults: WorkbenchSearchResult[]

  // 工作区标签集合（用于标签自动补全与防泛滥）
  workspaceTags: WorkspaceTagInfo[]

  // 工作区双链快照：每个 Markdown 文件抽取出的 [[target]] 原始串，
  // 供文档元数据区解析出链/反链；解析依赖文件树，渲染层按统一语义完成。
  workspaceLinks: WorkspaceLinkEntry[]

  // 文件树排序偏好
  fileSort: WorkbenchSortPreference

  // 布局尺寸与折叠
  leftPaneWidth: number
  /** 左侧栏动态最小宽度（随顶部模式标签与操作按钮所需宽度动态抬高，下限 WORKBENCH_BASE_MIN_LEFT_WIDTH） */
  leftPaneMinWidth: number
  rightPaneWidth: number
  isLeftCollapsed: boolean
  /** 当前视口宽度（仅内存态：用于工作台计算渲染期 effective 宽度与窄窗自适应，不持久化） */
  viewportWidth: number
  /** 方案 A：是否由窄窗自适应自动收起左栏（用户手动收起时为 false；不写盘） */
  leftAutoCollapsed: boolean
  /** 方案 A：窄窗下用户手动展开左栏导致的副栏临时自动折叠（不写盘，防止覆盖用户持久化偏好） */
  secondaryAutoCollapsed: boolean
  /** 侧边栏容器开合（redesign：右侧只有"侧边栏"一个概念，思维导图独立开关已移除） */
  sidebarOpen: boolean
  /** 面板实例表：身份与位置解耦的一等对象（主/副双栏 redesign） */
  kbPanels: Record<string, KbPanelInstance>
  /** 主侧边栏：当前面板 + 按类型保活缓存 */
  kbPrimary: KbPrimaryState
  /** 主栏内容区宽度（副栏展开时经内部分割条拖拽调节，持久化于 workbench_kbPanels.primaryWidth） */
  kbPrimaryWidth: number
  /** 副侧边栏：多面板容器（order=dock 顺序；open=展开态） */
  kbSecondary: KbSecondaryState
  /** 浏览器面板标签快照（panelId 键控；持久化恢复用，运行期权威在浏览器组件内） */
  panelBrowser: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>
  /** 编辑区网页标签快照，键为 tabId；仅 legacy pane 使用 */
  editorWebTabs: Record<string, KbBrowserTabSnapshot>
  /** 最近激活的网页标签；编辑区显示文件时仍保留，用于保持该网页挂载 */
  editorWebActiveId: string | null
  /** 已关闭编辑区网页标签的恢复快照（运行态，路径键控，容量与 closedTabHistory 同步） */
  closedWebTabSnapshots: Record<string, KbBrowserTabSnapshot>
  /** 加载中的编辑区网页标签集（运行态瞬时不持久化，tabId 键控；WorkbenchTabBar 转圈指示，P0-6） */
  editorWebLoading: Record<string, boolean>
  /** 发声中的编辑区网页标签集（运行态瞬时不持久化，tabId 键控；WorkbenchTabBar 喇叭指示，P0-7） */
  editorWebAudible: Record<string, boolean>
  /** legacy pane 为 true；自由组合文件面板为 false，界面据此隐藏网页入口 */
  supportsWebTabs: boolean
  /** 终端面板标签快照（panelId 键控；PTY 会话本身随应用重启终结，只恢复位置/类型语义） */
  panelTerminal: Record<string, KbTerminalSlotSnapshot>
  /** 路由命中已有实例时的聚焦闪烁标记（临时态不持久化，UI 消费后淡出） */
  focusFlash: { panelId: string; at: number } | null
  /** 是否在文档右侧展示原位旁注便签 */
  showMarginNotes: boolean
  /** 图片预览画布背景，全局持久化，切换图片后保持一致 */
  imageBackgroundTheme: ImageBackgroundTheme
  /** Markdown 编辑/预览、PDF 预览、Word 预览各自独立持久化的背景主题 */
  markdownBackgroundTheme: ReaderBackgroundTheme
  pdfBackgroundTheme: ReaderBackgroundTheme
  docxBackgroundTheme: ReaderBackgroundTheme
  /** PPT 高保真预览的画布衬底主题（只有浅色/暗色两档有效），独立持久化 */
  pptxBackgroundTheme: ReaderBackgroundTheme
  /** 待生成的选区范围；由编辑器划词菜单写入，导图面板消费后清空。 */
  pendingMindmapSelection: { text: string; headingPath: string[] } | null
  /** 待打开的来源会话；笔记属性里的会话图标写入，AI 侧边栏消费后清空。 */
  pendingConversationOpen: { platformId: string; url: string; token: number; target?: string } | null
  editorMode: EditorMode
  /** 笔记属性面板折叠态；出链/反链元数据属于笔记属性，跟随同一折叠 */
  frontmatterPanelCollapsed: boolean
  /** WYSIWYG 预览模式正文栏宽：narrow≈640px / medium≈720px / wide≈880px */
  contentWidth: WorkbenchContentWidth
  /** 由 WorkbenchAnnotationPlugin 注册；切文件、关闭和退出前等待最后一次对账。 */
  documentAnnotationFlusher: (() => Promise<DocumentAnnotationFlushResult>) | null

  // 错误提示
  error: string | null
  /** 非错误类轻提示（如跨工作区移动成功），自动消失，不影响错误条 */
  notice: { message: string } | null

  /** 对账判定为「外部删除」的待确认导图记录；确认后带 force+targets 执行。 */
  pendingMindmapDeletions: Array<{ conversationId: string; relativePath: string }> | null

  // 工作区文件拖拽态
  draggingNodes: WorkbenchFileNode[] | null

  // 版本管理
  gitStatus: GitStatus | null
  isGitLoading: boolean
  isGitBusy: boolean
  gitPushProgress: GitPushProgress | null
  gitNotice: { tone: 'success' | 'info' | 'warning' | 'error'; message: string } | null

  // 编辑器行内/块级标记的 Git 基准（仅当前活动文件单份缓存）
  gitBaselinePath: string | null
  gitBaselineStatus: 'idle' | 'loading' | GitBaselineStatus
  gitBaselineSha: string | null
  gitBaselineContent: string | null
}

export interface WorkbenchStoreActions {
  initWorkbench: () => Promise<void>
  /** 自由工作台文件面板初始化：只装载全局偏好，不做工作区恢复与持久化恢复 */
  initPaneWorkbench: (options?: { workspacePath?: string | null }) => Promise<void>
  /** 释放当前 vault（仅自由工作台文件面板）：落盘后复位到未打开状态并释放仓库引用 */
  closePaneWorkspace: () => Promise<boolean>
  /** 从持有者 pane 手中接管当前活动文件的写租约（先尝试冲刷并保存其未落盘内容） */
  takeoverActiveFileLease: () => Promise<'taken' | 'failed' | 'conflict' | 'idle'>
  selectWorkspaceFolder: () => Promise<void>
  /** 切换工作区；返回切换结果供调用方区分「取消」与「失败」。 */
  setWorkspaceFolder: (dirPath: string, dirName?: string) => Promise<'switched' | 'cancelled' | 'failed'>
  /** 关闭当前工作区并切回默认工作区；返回 true 表示已关闭并切换，false 表示取消、受阻或失败。 */
  closeWorkspace: () => Promise<boolean>
  removeRecentWorkspace: (dirPath: string) => void
  /** 移除工作区：若为当前打开的工作区，先关闭/切换成功后再移出最近列表；非当前直接移出。返回 false 表示受保护（默认工作区）或关闭取消/失败。 */
  removeWorkspace: (dirPath: string) => Promise<boolean>
  loadFileTree: (options?: { skipGitStatus?: boolean }) => Promise<void>
  toggleShowHiddenFiles: () => Promise<void>
  loadDirectoryChildren: (relativePath: string) => Promise<void>
  toggleFolder: (folderId: string) => void
  expandAllFolders: () => void
  collapseAllFolders: () => void
  /** 展开某文件路径的全部祖先目录，供 openFile 后侧边栏定位复用。 */
  expandAncestorsOf: (relativePath: string) => void
  openFile: (
    relativePath: string,
    options?: {
      keepActiveOnMissing?: boolean
      preview?: boolean
      forcePermanent?: boolean
      insertTarget?: WorkbenchTabInsertTarget
    }
  ) => Promise<boolean>
  createNewTab: () => Promise<void>
  activateTab: (tabPath: string) => Promise<boolean>
  createUntitledNote: () => Promise<string | null>
  setQuickOpenOpen: (open: boolean, anchorRect?: { left: number; top: number; bottom: number; width: number } | null) => void
  promoteTab: (relativePath: string) => void
  togglePinTab: (relativePath: string) => void
  reorderTabs: (fromPath: string, toPath: string) => void
  closeTab: (
    relativePath: string,
    options?: { force?: boolean }
  ) => Promise<'closed' | 'cancelled' | 'needs-confirm'>
  closeOtherTabs: (keepPath: string) => Promise<void>
  closeRightTabs: (fromPath: string) => Promise<void>
  closeSavedTabs: () => Promise<void>
  closeAllTabs: () => Promise<void>
  reopenLastClosedTab: () => Promise<boolean>
  saveActiveFile: () => Promise<SaveActiveFileResult>
  setDocumentAnnotationFlusher: (
    flusher: (() => Promise<DocumentAnnotationFlushResult>) | null
  ) => void
  flushDocumentAnnotations: () => Promise<DocumentAnnotationFlushResult>
  setMarkdownSyncFlusher: (flusher: (() => void) | null) => void
  flushMarkdownSync: () => void
  markMarkdownPendingSync: () => void
  setSourceSyncFlusher: (flusher: (() => void) | null) => void
  flushSourceSync: () => void
  markSourcePendingSync: () => void
  flushActiveEditorSync: () => void
  resolveExternalConflict: (choice: 'keep-mine' | 'take-disk') => Promise<boolean>
  updateActiveContent: (content: string) => void
  /** 标签页级快照撤销/重做：切换文件后仍可找回；关闭标签页即失效 */
  canSnapshotUndo: () => boolean
  canSnapshotRedo: () => boolean
  revertSnapshot: (direction: 'undo' | 'redo') => boolean
  setHtmlEditFlusher: (flusher: (() => Promise<string>) | null) => void
  setOfficeEditSaveHandler: (handler: (() => Promise<SaveActiveFileResult>) | null) => void
  setMindmapSaveHandler: (handler: (() => Promise<SaveActiveFileResult>) | null) => void
  setCanvasSaveHandler: (handler: (() => Promise<SaveActiveFileResult>) | null) => void
  setHtmlEditLeaveGuard: (guard: (() => Promise<HtmlEditLeaveDecision>) | null) => void
  setHtmlVisualEditing: (editing: boolean) => void
  setCodePreviewEditable: (editable: boolean) => void
  markActiveFileDirty: () => void
  /** 可视化编辑撤销回到干净基线时回调，仅在该路径调用。 */
  unmarkActiveFileDirty: () => void
  discardActiveFileChanges: (content?: string) => void
  createFile: (parentRelativeDir: string, fileName: string, fileKind?: WorkbenchCreateFileKind) => Promise<string | null>
  createFolder: (parentRelativeDir: string, folderName: string) => Promise<boolean>
  renameNode: (oldRelativePath: string, newRelativePath: string) => Promise<boolean>
  moveNode: (sourceRelativePath: string, targetDirRelative: string) => Promise<boolean>
  moveNodes: (sourceRelativePaths: string[], targetDirRelative: string) => Promise<boolean>
  deleteNode: (relativePath: string) => Promise<boolean>
  insertReplyIntoActiveMarkdown: (
    replyMd: string,
    meta?: { conversationUrl?: string; platformId?: string }
  ) => Promise<{ success: boolean; error?: string }>
  saveReplyAsNewMarkdown: (
    replyMd: string,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => Promise<{ success: boolean; error?: string; filePath?: string }>
  saveGeminiCanvasAsNewMarkdown: (
    extracted: GeminiCanvasExtractedData,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => Promise<{ success: boolean; error?: string; filePath?: string }>
  revealFile: (relativePath: string) => Promise<void>
  revealInFileTree: (relativePath: string) => void
  openInSystem: (relativePath: string) => Promise<void>
  findUnreferencedImages: (documentRelativePath: string) => Promise<{ unreferenced: string[]; total: number } | null>
  findWorkspaceUnreferencedImages: () => Promise<WorkspaceUnreferencedImagesSummary | null>
  deleteNodes: (relativePaths: string[]) => Promise<boolean>
  importExternalItems: (targetDirRelative: string, sourceAbsolutePaths: string[]) => Promise<{ imported: string[]; failed: { path: string; error: string }[] } | null>
  moveExternalItems: (targetDirRelative: string, sourceAbsolutePaths: string[], expectedClipboardPaths?: string[]) => Promise<{ moved: string[]; failed: { path: string; error: string }[] } | null>
  moveToWorkspace: (
    targetWorkspaceRoot: string,
    relativePaths: string[]
  ) => Promise<{ moved: Array<{ source: string; target: string }>; failed: Array<{ path: string; error: string }> } | null>
  handleExternalFsChanged: (workspaceRoot: string) => Promise<void>
  searchFiles: (query: string) => void
  clearSearch: () => void
  loadWorkspaceTags: () => Promise<void>
  loadWorkspaceLinks: () => Promise<void>
  setFileSort: (pref: WorkbenchSortPreference) => void
  setLeftPaneWidth: (width: number, persist?: boolean) => number
  setLeftPaneMinWidth: (minWidth: number) => void
  setRightPaneWidth: (width: number, persist?: boolean) => number
  syncViewportWidth: (width: number) => void
  toggleLeftCollapse: () => void
  toggleMarginNotes: () => void
  setPendingMindmapSelection: (selection: { text: string; headingPath: string[] } | null) => void
  openConversationInAiSidebar: (platformId: string, url: string) => void
  /** 侧边栏总开关（唯一入口；思维导图等类型不再有自己的顶栏开关） */
  toggleSidebar: (open?: boolean) => void
  // ── 面板实例操作（主/副双栏 redesign） ──
  /**
   * 创建面板实例并直接落位（实体必可达，不存在游离中间态）。
   * place='secondary'（默认）落到副栏并激活；'primary' 落到主栏当前位。
   * 全局查重内建：单例类型已有实例直接返回既有 id 不落位变更；
   * AI 平台重复同样返回既有实例 id（同平台双实例在任何路径都不可产生）。
   */
  createKbPanel: (kind: KbPanelKind, opts?: { platform?: string; place?: 'secondary' | 'primary' }) => string | null
  /**
   * 销毁面板实例的统一收口：先执行注册的 disposer（governor 注销/PTY kill/
   * Agent 实例清理），再删除位置引用与内容切片。任何销毁路径必须经此。
   */
  disposePanel: (panelId: string) => void
  /** 主栏类型切换（保活语义）：缓存命中恢复；未命中全局查重收编；都不存在则新建 */
  switchPrimaryType: (kind: KbPanelKind, opts?: { platform?: string }) => string | null
  /** 副栏激活实例：激活 + 展开副栏（可选 ensureSidebarVisible 同时展开整体侧边栏） */
  activateSecondaryPanel: (panelId: string, opts?: { ensureSidebarVisible?: boolean }) => void
  /** 副栏开合切换（保活）：折叠即 dock-only 存活模式 */
  toggleSecondaryOpen: (open?: boolean) => void
  /** 设置主栏宽度（内部分割条拖拽；persist=false 用于拖拽过程防抖写盘） */
  setKbPrimaryWidth: (width: number, persist?: boolean) => void
  /** dock 右键「移至主侧边栏」：副栏实例与主栏当前面板交换（双向保活）；主栏空则直接移入 */
  movePanelToPrimary: (panelId: string) => void
  /** 主栏实例移入副栏并激活（新建菜单点选已开单例的落位）：主栏回空态，实例保活不重建 */
  movePanelToSecondary: (panelId: string) => void
  /** 更新实例活跃打点（换位/激活/路由命中时调用） */
  touchKbPanel: (panelId: string) => void
  /** AI 面板实例的就地平台切换（面板内下拉）：多平台保活挂载在组件内完成，实例 id 不变 */
  setPanelPlatform: (panelId: string, platform: string) => void
  /**
   * 类型路由（替代 focusSlotType 的四规则）：按「实例位置×路由落点」矩阵。
   * AI/Agent 类：命中主栏缓存实例迁移副栏激活（主栏零打扰）；不存在则副栏创建。
   * 导图/浏览器类（用户显式唤起）：命中主栏缓存切回主栏当前（有意的打扰）。
   * Agent 无参路由命中最近活跃实例。返回命中的 panelId。
   */
  routeKbPanel: (kind: KbPanelKind, opts?: { platform?: string; excludePanelId?: string }) => string | null
  /** 浏览器面板标签快照写入（panelId 键控，防抖持久化） */
  setPanelBrowser: (panelId: string, snapshot: { tabs: KbBrowserTabSnapshot[]; activeTabId: string }, persist?: boolean) => void
  /** 终端面板标签快照写入（panelId 键控，防抖持久化） */
  setPanelTerminal: (panelId: string, snapshot: KbTerminalSlotSnapshot, persist?: boolean) => void
  /** 图示槽位当前固定的文件目标写入（panelId 键控，防抖持久化） */
  updateKbPanelGraphic: (panelId: string, target: import('../../../../shared/utils/graphicTarget').GraphicTarget | null) => void
  /** 文档工作台外链内开：已有浏览器实例则新开标签，否则按路由矩阵落位；无可用落点时返回 false */
  openExternalInBrowserSlot: (url: string) => boolean
  /**
   * 确保存在一个可见的浏览器面板并返回其 panelId：已有实例按矩阵激活/复用，否则创建。
   */
  ensureBrowserPanel: () => string | null
  /** 终端面板的单例路由：已有实例按位置矩阵激活/复用，无实例副栏创建（同 ensureBrowserPanel 语义） */
  ensureTerminalPanel: () => string | null
  /** 只尝试侧边栏浏览器面板打开外链；无法落位时返回 false 由调用方降级 */
  tryOpenInBrowserSlot: (url: string) => boolean
  /**
   * 打开编辑区网页标签（仅 legacy pane 生效，其余返回 null）。
   * options.after 指定插入到哪个标签之后（缺省插到当前活动标签之后）；
   * options.replacePath 原位替换一个新标签页；options.source 为历史来源。
   * options.insertTarget 提供与文件拖入标签栏一致的完整落位语义
   *（before/after/replace/append，存在时优先于 after/replacePath）；
   * options.seed 预置快照元数据（侧边浏览器标签移入时延续标题/图标/缩放，
   * 避免重载落定期标签条闪回默认占位）。
   * 返回新标签路径（__web_tab__:<tabId>）。
   */
  openWebTab: (
    url?: string,
    options?: {
      after?: string | null
      replacePath?: string | null
      insertTarget?: WorkbenchTabInsertTarget
      seed?: { title?: string; favicon?: string; zoomFactor?: number }
      source?: BrowserHistoryNavigationSource
    }
  ) => string | null
  /** 对单个编辑区网页标签快照做纯函数更新；无变化不写状态，有变化触发防抖持久化 */
  updateEditorWebTab: (tabId: string, mutate: (tab: KbBrowserTabSnapshot) => KbBrowserTabSnapshot) => void
  /** 编辑区网页标签加载/发声集写入（KbBrowserSurface 桥接；浅比较防重复渲染） */
  setEditorWebLoading: (map: Record<string, boolean>) => void
  setEditorWebAudible: (map: Record<string, boolean>) => void
  consumeConversationOpen: (token: number) => void
  setEditorMode: (mode: EditorMode) => void
  setContentWidth: (width: WorkbenchContentWidth) => void
  setImageBackgroundTheme: (theme: ImageBackgroundTheme) => void
  setMarkdownBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  setPdfBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  setDocxBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  setPptxBackgroundTheme: (theme: ReaderBackgroundTheme) => void
  askAi: (text: string, actionType: WorkbenchAiAction, target?: string) => void
  clearError: () => void
  showNotice: (message: string) => void
  clearNotice: () => void
  setDraggingNodes: (nodes: WorkbenchFileNode[] | null) => void

  /** 用户对账确认删除：把 pendingMindmapDeletions 带 force+targets 执行。 */
  confirmMindmapDeletions: (targets: Array<{ conversationId: string; relativePath: string }>) => Promise<void>

  refreshGitStatus: (options?: { showLoading?: boolean }) => Promise<void>
  refreshGitBaseline: () => Promise<void>
  gitCommit: (title: string, body?: string, allowLargeFiles?: boolean) => Promise<GitActionResult>
  gitPull: () => Promise<GitActionResult>
  gitMergeUpstream: () => Promise<GitActionResult>
  gitAbortMerge: () => Promise<GitActionResult>
  gitPush: (setUpstream?: boolean) => Promise<GitActionResult>
  gitInit: () => Promise<GitActionResult>
  gitSetRemote: (url: string, name?: string) => Promise<GitActionResult>
  gitDiscardFile: (change: { path: string; oldPath?: string }) => Promise<GitActionResult>
  gitTrashFile: (relativePath: string) => Promise<GitActionResult>
  gitIgnorePath: (relativePath: string, mode: 'file' | 'extension') => Promise<GitActionResult>
  setGitNotice: (notice: WorkbenchStoreState['gitNotice']) => void
  clearGitNotice: () => void
}

export type WorkbenchStore = WorkbenchStoreState & WorkbenchStoreActions
