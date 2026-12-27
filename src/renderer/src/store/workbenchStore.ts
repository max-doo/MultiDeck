import { create } from 'zustand'
import type { StoreApi, UseBoundStore } from 'zustand'
import {
  WYSIWYG_AUTO_SOURCE_BYTES,
  WYSIWYG_HARD_LIMIT_BYTES
} from '../components/workbench/markdown/largeDocument'
import {
  type WorkbenchFileNode,
  type WorkbenchFileInfo,
  type WorkbenchFileCategory,
  type WorkbenchCreateFileKind,
  getFileCategory,
  MARKDOWN_EXTENSIONS,
  CREATE_FILE_KIND_DEFAULTS
} from '../../../shared/types/workbench'
import {
  buildReplyExcerptFrontmatter,
  upsertConversationFrontmatter
} from '../../../shared/utils/conversationFrontmatter'
import type { ReaderBackgroundTheme } from '../../../shared/utils/readerTheme'
import { useAppStore } from './appStore'
import {
  kbSecondaryExpanded,
  kbSidebarHasPanels,
  type KbBrowserTabSnapshot,
  type KbPanelInstance,
  type KbPanelKind,
  type KbPanelLocation,
  type KbPanelsSnapshot,
  type KbPrimaryState,
  type KbSecondaryState,
  type KbSidebarSlot,
  type KbSidebarSlotsSnapshot,
  type KbSlotId,
  type KbSlotType,
  type KbTerminalSlotSnapshot
} from './workbench/kbPanelLayout'
import {
  EDITOR_BROWSER_PANE_KEY,
  WORKBENCH_NEW_TAB_PREFIX,
  WORKBENCH_WEB_TAB_PREFIX,
  flattenSortedFiles,
  isNewTabPath,
  isReaderBackgroundTheme,
  isVirtualTabPath,
  isWebTabPath,
  normalizeMarkdownFrontmatter,
  orderPinnedTabs,
  relinkKey,
  removeRecentWorkspaceList,
  sameWorkspacePath,
  upsertRecentWorkspaceList,
  webTabIdOf,
  webTabPathOf,
  type EditorMode,
  type ImageBackgroundTheme,
  type PersistedEditorWebTab,
  type PersistedWorkspaceTabs,
  type WorkbenchSortKey,
  type WorkbenchSortOrder,
  type WorkbenchSortPreference,
  type WorkbenchTabInsertTarget,
  type WorkbenchTabItem
} from './workbench/workbenchPureHelpers'

export type {
  EditorMode,
  ImageBackgroundTheme,
  KbBrowserTabSnapshot,
  KbPanelInstance,
  KbPanelKind,
  KbPanelLocation,
  KbPanelsSnapshot,
  KbPrimaryState,
  KbSecondaryState,
  KbSidebarSlot,
  KbSidebarSlotsSnapshot,
  KbSlotId,
  KbSlotType,
  KbTerminalSlotSnapshot,
  PersistedEditorWebTab,
  PersistedWorkspaceTabs,
  ReaderBackgroundTheme,
  WorkbenchSortKey,
  WorkbenchSortOrder,
  WorkbenchSortPreference,
  WorkbenchTabInsertTarget,
  WorkbenchTabItem
}
export {
  EDITOR_BROWSER_PANE_KEY,
  WORKBENCH_NEW_TAB_PREFIX,
  WORKBENCH_WEB_TAB_PREFIX,
  flattenSortedFiles,
  isNewTabPath,
  isVirtualTabPath,
  isWebTabPath,
  webTabIdOf,
  webTabPathOf
}
import { assembleCanvasMarkdown, materializeCanvasFigures } from '../utils/geminiCanvasArtifact'
import type { GeminiCanvasExtractedData } from '../../../shared/types/geminiCanvas'
import {
  acquireWorkspaceRepo,
  releaseWorkspaceRepo,
  normalizeWorkspaceRootKey,
  type WorkspaceRepo
} from './workbenchRepoPool'
import {
  normalizeDocKey,
  acquireDocLease,
  getDocLease,
  releaseDocLease,
  transferDocLease,
  publishDocContent,
  subscribeDocLease
} from './workbenchDocLease'
import {
  recordDocSnapshot,
  clearDocSnapshot,
  renameDocSnapshot,
  hasDocSnapshotUndo,
  hasDocSnapshotRedo,
  stepDocSnapshot,
  runWithoutDocSnapshot
} from './workbenchDocSnapshots'
import {
  LEGACY_FILE_PANE_ID,
  registerMarkdownLikeFlusher,
  registerHtmlEditFlusher,
  registerAnnotationFlusher,
  unregisterPaneFlushers
} from './workbenchFlusherRegistry'
import { setLegacyWorkbenchStoreApi, usePaneStoreSelector } from './workbenchPaneContext'
import {
  activateWorkspaceOwnerAdapter,
  releaseWorkspaceOwnerAdapter
} from '../components/free-workbench/workspaceOwnerAdapter'
import {
  WORKBENCH_MIN_EDITOR_WIDTH,
  WORKBENCH_BASE_MIN_LEFT_WIDTH,
  WORKBENCH_MAX_LEFT_WIDTH,
  KB_DOCK_WIDTH,
  KB_PRIMARY_WIDTH_DEFAULT,
  KB_PRIMARY_WIDTH_MIN,
  KB_PRIMARY_WIDTH_MAX,
  KB_SECONDARY_BODY_MIN,
  KB_DUAL_PANE_MIN,
  KB_DUAL_PANE_DEFAULT,
  RIGHT_PANE_MIN,
  getWorkbenchRightPaneMaxWidth,
  computeWorkbenchLayout,
  planNarrowLayoutReconcile,
  type NarrowReconcileTrigger
} from '../utils/workbenchLayoutWidth'

import {
  listWorkbenchPaneStores, getWorkbenchPaneStore, disposeFilePaneStore, flushAllWorkbenchPaneBuffers,
  getOrCreateFilePaneStore as getOrCreateRegisteredFilePaneStore, registerPaneStore, bindWorkbenchHubListeners
} from './workbench/workbenchPaneRegistry'
export { listWorkbenchPaneStores, getWorkbenchPaneStore, disposeFilePaneStore, flushAllWorkbenchPaneBuffers }

import {
  WORKSPACE_TABS_STORE_KEY, SHOW_HIDDEN_FILES_STORE_KEY, getSavedShowHiddenFiles, restoreWorkspacePreferences,
  getWorkspaceTabsSnapshot, createPanePersistence
} from './workbench/workbenchPersistence'
import { restoreKbPanelPreferences } from './workbench/kbPanelPersistence'
import { createKbPanelActions } from './workbench/kbPanelActions'
import { createTabActions } from './workbench/workbenchTabActions'
import { createTreeActions } from './workbench/workbenchTreeActions'
import { syncTabsOnOpen, dedupeTabsByPath, pickFallbackTabPath } from './workbench/workbenchTabHelpers'
import {
  collectTreePaths, collectFileIndex, mergeExpandedLazyNodes, findNode, findRenamedNode,
  remapPathPrefix, isUnderAnyPath,
  isDeletedPath, pickAdjacentFileInDirectory, removeTreePaths
} from './workbench/workbenchTreeHelpers'
import type {
  WorkbenchStore, WorkbenchStoreState, WorkbenchPaneKind, WorkbenchContentWidth, WorkbenchRightPane
} from './workbench/workbenchTypes'
export type {
  WorkbenchStore, WorkbenchPaneKind, SaveStatus, SaveActiveFileResult, DocumentAnnotationFlushResult,
  HtmlEditLeaveDecision, WorkbenchContentWidth, WorkbenchAiAction, WorkbenchRightPane
} from './workbench/workbenchTypes'

export {
  WORKBENCH_MIN_EDITOR_WIDTH,
  WORKBENCH_BASE_MIN_LEFT_WIDTH,
  KB_PRIMARY_WIDTH_DEFAULT,
  KB_PRIMARY_WIDTH_MIN,
  KB_PRIMARY_WIDTH_MAX,
  KB_DOCK_WIDTH,
  KB_SECONDARY_BODY_MIN,
  KB_DUAL_PANE_MIN,
  KB_DUAL_PANE_DEFAULT
}

export function getRightPaneMaxWidth(
  windowWidth?: number,
  leftWidth?: number,
  isLeftCollapsed?: boolean,
  isDualAi?: boolean
): number {
  const winW = typeof window === 'undefined' ? 1400 : (windowWidth ?? window.innerWidth)
  const state = typeof useWorkbenchStore !== 'undefined' ? useWorkbenchStore.getState() : null
  const collapsed = isLeftCollapsed ?? state?.isLeftCollapsed ?? false
  const leftW = collapsed ? 0 : (leftWidth ?? state?.leftPaneWidth ?? WORKBENCH_BASE_MIN_LEFT_WIDTH)
  const dualAi = isDualAi ?? (state ? kbSecondaryExpanded(state, state.sidebarOpen) : false)
  const dockVisible = state ? state.kbSecondary.order.length > 0 : dualAi
  return getWorkbenchRightPaneMaxWidth({
    windowWidth: winW,
    leftWidth: leftW,
    isLeftCollapsed: collapsed,
    secondaryExpanded: dualAi,
    dockVisible
  })
}

function clampRightPaneWidth(
  width: number,
  windowWidth?: number,
  leftWidth?: number,
  isLeftCollapsed?: boolean,
  isDualAi?: boolean
): number {
  const state = typeof useWorkbenchStore !== 'undefined' ? useWorkbenchStore.getState() : null
  const dualAi = isDualAi ?? (state ? kbSecondaryExpanded(state) : false)
  const maxAllowed = getRightPaneMaxWidth(windowWidth, leftWidth, isLeftCollapsed, dualAi)
  const minAllowed = Math.min(dualAi ? KB_DUAL_PANE_MIN : RIGHT_PANE_MIN, maxAllowed)
  return Math.max(minAllowed, Math.min(maxAllowed, Math.round(width)))
}

// 防抖与请求序列锁已按 pane 实例收口：pane 私有防抖在 createWorkbenchPaneStore 闭包内，
// 仓库级在途合并锁收口到 WorkspaceRepoPool 的 WorkspaceRepo.locks。
const recentRelinks = new Map<string, string>()
// 读盘仍并行。改名时让原写入者先接管新路径，避免只读面板因 IPC 先返回而抢占租约。
const ownerRefreshes = new Map<string, Promise<void>>()

function syncRecentWorkspacesAcrossPanes(nextRecent: string[]): void {
  for (const { api } of listWorkbenchPaneStores()) {
    api.setState({ recentWorkspaces: nextRecent })
  }
}

/**
 * 创建单个文件面板（pane）的 workbench store 实例。
 * 所有 pane 共享模块级纯函数与 WorkspaceRepoPool；pane 私有防抖/并发锁收在本闭包内。
 */
export function createWorkbenchPaneStore(
  paneId: string,
  paneKind: WorkbenchPaneKind
): UseBoundStore<StoreApi<WorkbenchStore>> {
  const isLegacy = paneKind === 'legacy'

  // ---- pane 私有的窄窗自适应协调器（仅 legacy 三栏工作台启用，与自由组合文件面板解耦） ----
  const storeBox: { current: UseBoundStore<StoreApi<WorkbenchStore>> | null } = { current: null }
  const reconcileNarrow = (trigger: NarrowReconcileTrigger): void => {
    if (!isLegacy || !storeBox.current) return
    const state = storeBox.current.getState()
    if (!state.isInitialized) return
    const patch = planNarrowLayoutReconcile(
      {
        windowWidth: state.viewportWidth,
        leftPaneMinWidth: state.leftPaneMinWidth,
        isLeftCollapsed: state.isLeftCollapsed,
        leftAutoCollapsed: state.leftAutoCollapsed,
        sidebarOpen: state.sidebarOpen,
        secondaryOpen: state.kbSecondary.open,
        secondaryOrderLen: state.kbSecondary.order.length,
        secondaryAutoCollapsed: state.secondaryAutoCollapsed
      },
      trigger
    )
    if (!patch) return
    storeBox.current.setState((s) => ({
      ...(typeof patch.isLeftCollapsed === 'boolean' ? { isLeftCollapsed: patch.isLeftCollapsed } : {}),
      ...(typeof patch.leftAutoCollapsed === 'boolean' ? { leftAutoCollapsed: patch.leftAutoCollapsed } : {}),
      ...(typeof patch.secondaryAutoCollapsed === 'boolean'
        ? { secondaryAutoCollapsed: patch.secondaryAutoCollapsed }
        : {}),
      ...(typeof patch.secondaryOpen === 'boolean'
        ? { kbSecondary: { ...s.kbSecondary, open: patch.secondaryOpen } }
        : {})
    }))
  }

  // ---- pane 私有的防抖与请求序列锁（旧模块级单例，现按实例隔离） ----
  let autoSaveTimer: ReturnType<typeof setTimeout> | null = null
  const clearPendingAutoSave = (): void => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
  }
  let searchTimer: ReturnType<typeof setTimeout> | null = null
  let noticeTimer: ReturnType<typeof setTimeout> | null = null
  let gitNoticeTimer: ReturnType<typeof setTimeout> | null = null
  let currentSearchSeq = 0
  let gitStatusSeq = 0
  /** 未绑定仓库时的持久私有锁槽（refreshGitStatus 无 workspace 时提前返回，实际不会写） */
  const detachedGitLocks = {
    gitStatusInFlight: false,
    gitStatusPending: false,
    lastGitRefreshAt: 0,
    lastGitRepoStamp: null as string | null
  }
  /** 仓库级在途合并锁：bound 时共享 WorkspaceRepo.locks（同 vault 多 pane 天然去重） */
  const gitLocks = (): {
    gitStatusInFlight: boolean
    gitStatusPending: boolean
    lastGitRefreshAt: number
    lastGitRepoStamp: string | null
  } => boundRepo?.locks ?? detachedGitLocks
  let gitBaselineSeq = 0
  let gitBaselinePromise: Promise<void> | null = null
  let gitBaselinePending = false
  let externalFsInFlight = false
  let externalFsPendingWorkspace: string | null = null
  let lastLoadTreeRelinks: Array<{ from: string; to: string }> = []
  let gitStatusRefreshTimer: ReturnType<typeof setTimeout> | null = null

  // ---- 仓库共享引用与文档租约接线（vault 切换时换绑） ----
  let boundRepo: WorkspaceRepo | null = null

  const panePersistence = createPanePersistence(isLegacy, () => store.getState())
  const { storeSetPref, storeDeletePref, persistWorkspaceTabs } = panePersistence

  /** 传播仓库共享数据：本 pane 与所有同 vault pane 的镜像同步，并更新 Repo 快照 */
  const propagateRepoPatch = (patch: Partial<WorkbenchStoreState>): void => {
    store.setState(patch)
    if (!boundRepo) return
    if ('fileTree' in patch && patch.fileTree) boundRepo.data.fileTree = patch.fileTree
    if ('showHiddenFiles' in patch && typeof patch.showHiddenFiles === 'boolean') {
      boundRepo.data.showHiddenFiles = patch.showHiddenFiles
    }
    if ('workspaceTags' in patch && patch.workspaceTags) boundRepo.data.workspaceTags = patch.workspaceTags
    if ('workspaceLinks' in patch && patch.workspaceLinks) boundRepo.data.workspaceLinks = patch.workspaceLinks
    if ('gitStatus' in patch) boundRepo.data.gitStatus = patch.gitStatus ?? null
    for (const sibling of listWorkbenchPaneStores()) {
      if (sibling.paneId === paneId) continue
      const siblingState = sibling.api.getState()
      if (!siblingState.workspacePath) continue
      if (normalizeWorkspaceRootKey(siblingState.workspacePath) !== boundRepo.key) continue
      sibling.api.setState(patch)
    }
  }

  /** 当前 vault + 活动文件的跨面板文档键；无活动文件时返回 null（调用方跳过注册） */
  const currentDocKey = (): string | null => {
    const state = store.getState()
    if (!state.workspacePath || !state.activeFilePath) return null
    return normalizeDocKey(state.workspacePath, state.activeFilePath)
  }

  /** vault 绑定：acquire Repo（引用计数 +1），播种共享数据镜像 */
  const bindWorkspaceRepo = (root: string): void => {
    boundRepo = acquireWorkspaceRepo(root, paneId)
    if (boundRepo.data.fileTree.length) {
      store.setState({
        fileTree: boundRepo.data.fileTree,
        showHiddenFiles: boundRepo.data.showHiddenFiles
      })
    } else {
      boundRepo.data.showHiddenFiles = store.getState().showHiddenFiles
    }
    if (boundRepo.data.workspaceTags.length) store.setState({ workspaceTags: boundRepo.data.workspaceTags })
    if (boundRepo.data.workspaceLinks.length) store.setState({ workspaceLinks: boundRepo.data.workspaceLinks })
    if (boundRepo.data.gitStatus) store.setState({ gitStatus: boundRepo.data.gitStatus })
  }

  const unbindWorkspaceRepo = (root: string | null): void => {
    if (root) releaseWorkspaceRepo(root, paneId)
    boundRepo = null
  }

// ---- 以下为原模块级 impure 助手，随工厂闭包按 pane 隔离 ----

function buildActiveFilePayload(relativePath: string, data: WorkbenchFileInfo) {
  return {
    activeFilePath: relativePath,
    activeFileContent: data.content,
    activeFileCategory: data.category || getFileCategory(relativePath),
    activeFileDataUrl: data.dataUrl || null,
    activeFileUrl: data.fileUrl || null,
    activeFileMime: data.mimeType || null,
    activeFileSize: data.size,
    activeFileOversized: !!data.isOversized,
    isDirty: false,
    saveStatus: 'saved' as const,
    lastSavedAt: data.mtime,
    conflictDiskContent: null
  }
}

/**
 * 删除失败时还原编辑器：乐观移除已经清空了内容，必须把原状态写回去，
 * 否则文件还在磁盘上却显示为空文档。
 */
function restoreActiveFileState(
  snapshot: Pick<
    WorkbenchStoreState,
    | 'activeFilePath'
    | 'activeFileContent'
    | 'activeFileCategory'
    | 'activeFileDataUrl'
    | 'activeFileUrl'
    | 'activeFileMime'
    | 'activeFileSize'
    | 'activeFileOversized'
    | 'isDirty'
    | 'saveStatus'
    | 'conflictDiskContent'
  >
): void {
  store.setState({
    activeFilePath: snapshot.activeFilePath,
    activeTabPath: snapshot.activeFilePath,
    activeFileContent: snapshot.activeFileContent,
    activeFileCategory: snapshot.activeFileCategory,
    activeFileDataUrl: snapshot.activeFileDataUrl,
    activeFileUrl: snapshot.activeFileUrl,
    activeFileMime: snapshot.activeFileMime,
    activeFileSize: snapshot.activeFileSize,
    activeFileOversized: snapshot.activeFileOversized,
    isDirty: snapshot.isDirty,
    saveStatus: snapshot.saveStatus,
    conflictDiskContent: snapshot.conflictDiskContent
  })
  if (snapshot.activeFilePath) {
    void storeSetPref('workbench_lastActiveFilePath', snapshot.activeFilePath)
  }
}

async function finishDeletedTabSelection(
  workspacePath: string,
  hitsActive: boolean,
  adjacentPath: string | null
): Promise<void> {
  const state = store.getState()
  if (state.workspacePath !== workspacePath) return
  if (hitsActive && !state.activeTabPath && !state.openingFilePath) {
    const target = pickFallbackTabPath(state.openTabs, state.mruTabOrder) || adjacentPath
    if (target) await state.activateTab(target)

    const current = store.getState()
    if (current.workspacePath !== workspacePath) return
    if (!current.activeTabPath && !current.openingFilePath) {
      const error = current.error
      await current.createNewTab()
      if (error) store.setState({ error })
    }
  }
  const current = store.getState()
  persistWorkspaceTabs(workspacePath, current.openTabs, current.activeTabPath)
}

function reconcileMindmaps(
  workspaceRoot: string,
  tree: WorkbenchFileNode[]
): Promise<{ deleted: number; relinked: number; relinks: Array<{ from: string; to: string }>; pendingDeletions: Array<{ conversationId: string; relativePath: string }> } | null> {
  const index: Array<{ path: string; size?: number; mtime?: number }> = []
  collectFileIndex(tree, index)
  return window.api.workbench.reconcileMindmaps(workspaceRoot, index)
    .then(res => {
      if (!res.success || !res.data) return null
      for (const link of res.data.relinks) {
        recentRelinks.set(relinkKey(workspaceRoot, link.from), link.to)
      }
      if (res.data.pendingDeletions?.length) {
        store.setState({ pendingMindmapDeletions: res.data.pendingDeletions })
      } else if (res.data.pendingDeletions) {
        store.setState({ pendingMindmapDeletions: null })
      }
      // 只是恢复上次打开的文档用的短期映射，不做无界增长。
      while (recentRelinks.size > 200) {
        const oldest = recentRelinks.keys().next().value
        if (oldest === undefined) break
        recentRelinks.delete(oldest)
      }
      return res.data
    })
    .catch(() => null)
}

/**
 * 文件树刷新后，按磁盘最新状态对齐当前打开的文档（处理外部改名、删除与磁盘修改）。
 */
async function reconcileActiveFileWithTree(
  workspacePath: string,
  previousTree: WorkbenchFileNode[],
  nextTree: WorkbenchFileNode[],
  relinks: Array<{ from: string; to: string }>,
  options?: { skipBaselineRefresh?: boolean; ownerRefresh?: Promise<void> }
): Promise<void> {
  const paneSnapshot = store.getState()
  if (paneSnapshot.workspacePath !== workspacePath) return
  paneSnapshot.flushActiveEditorSync()
  const { activeFilePath, lastSavedAt, openTabs, mruTabOrder, closedTabHistory } =
    store.getState()
  const allPaths = collectTreePaths(nextTree, new Set<string>())

  // 活动文件的改名判定先于标签迁移：下面迁移 activeTabPath 后旧路径已从 tabs 视角消失，
  // 若在迁移之后再判定会把「已跟随」与「原始消失」两种情形混在一起。
  const renamedTo = activeFilePath
    ? relinks.find(link => link.from === activeFilePath)?.to ??
      (findNode(nextTree, activeFilePath) ? null : findRenamedNode(previousTree, nextTree, activeFilePath))
    : null

  // 同步外部改名与删除到所有已打开标签页
  if (openTabs.length > 0) {
    const relinkMap = new Map(relinks.map((r) => [r.from, r.to]))
    let tabsChanged = false
    const nextOpenTabs: WorkbenchTabItem[] = []
    const seenTabPaths = new Set<string>()
    for (const tab of openTabs) {
      if (isVirtualTabPath(tab.path)) {
        if (!seenTabPaths.has(tab.path)) {
          seenTabPaths.add(tab.path)
          nextOpenTabs.push(tab)
        }
        continue
      }
      let nextPath = relinkMap.get(tab.path) ?? tab.path
      if (!allPaths.has(nextPath)) {
        const guessed = findRenamedNode(previousTree, nextTree, tab.path)
        if (guessed && allPaths.has(guessed)) {
          nextPath = guessed
          relinkMap.set(tab.path, guessed)
        }
      }
      if (!allPaths.has(nextPath)) {
        tabsChanged = true
        continue
      }
      if (nextPath !== tab.path) tabsChanged = true
      if (!seenTabPaths.has(nextPath)) {
        seenTabPaths.add(nextPath)
        nextOpenTabs.push(nextPath === tab.path ? tab : { ...tab, path: nextPath })
      } else {
        tabsChanged = true
      }
    }
    if (tabsChanged) {
      const nextMru = mruTabOrder
        .map((p) => relinkMap.get(p) ?? p)
        .filter((p, i, arr) => seenTabPaths.has(p) && arr.indexOf(p) === i)
      const nextClosed = closedTabHistory
        .map((p) => relinkMap.get(p) ?? p)
        .filter((p) => allPaths.has(p))
      // activeTabPath 必须同步迁移：它是标签条与视图栈的活动键，漏迁后
      // activeTabPath !== activeFilePath，WorkbenchEditor 的活动 surface 不再创建，
      // 编辑器区域永久空白（dirty 重命名实测复现）。
      const prevActiveTabPath = store.getState().activeTabPath
      const nextActiveTabPath =
        prevActiveTabPath && renamedTo && prevActiveTabPath === activeFilePath
          ? renamedTo
          : prevActiveTabPath && !seenTabPaths.has(prevActiveTabPath) && !isVirtualTabPath(prevActiveTabPath)
            ? null
            : prevActiveTabPath
      store.setState({
        openTabs: orderPinnedTabs(nextOpenTabs),
        mruTabOrder: nextMru,
        closedTabHistory: nextClosed,
        activeTabPath: nextActiveTabPath
      })
      persistWorkspaceTabs(workspacePath, orderPinnedTabs(nextOpenTabs), nextActiveTabPath)
    }
  }
  const currentPath = renamedTo ?? activeFilePath
  if (!currentPath) return

  // 文件被外部删除/移走（或被重命名成别的路径）：若还有其他打开的标签则切过去，否则清空编辑器
  if (!allPaths.has(currentPath)) {
    const remaining = store.getState().openTabs.filter((t) => t.path !== activeFilePath)
    const fallbackPath = pickFallbackTabPath(remaining, store.getState().mruTabOrder)
    store.setState({
      activeFilePath: null,
      activeTabPath: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      isDirty: false,
      saveStatus: 'saved',
      lastSavedAt: null,
      conflictDiskContent: null,
      openTabs: remaining
    })
    store.setState({
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    if (fallbackPath) {
      void store.getState().activateTab(fallbackPath)
    } else {
      persistWorkspaceTabs(workspacePath, [], null)
      void storeDeletePref('workbench_lastActiveFilePath')
    }
    return
  }

  // 文件还在：对比 mtime 决定是否重载内容；外部重命名（mtime 不变）也要刷新 activeFileUrl 与分类
  const node = findNode(nextTree, currentPath)
  if (!node || node.isDirectory) return

  const mtimeChanged =
    typeof node.mtime === 'number' &&
    (lastSavedAt === null || Math.abs(node.mtime - lastSavedAt) > 1)
  const diskNewer = typeof node.mtime === 'number' && lastSavedAt !== null && node.mtime - lastSavedAt > 2
  const nextCategory = getFileCategory(currentPath)
  const reloadable =
    nextCategory === 'markdown' ||
    nextCategory === 'text' ||
    nextCategory === 'code' ||
    nextCategory === 'mindmap'

  if (!renamedTo && (!mtimeChanged || !reloadable)) return

  let fileRes: { success: boolean; data?: WorkbenchFileInfo } | null = null
  try {
    fileRes = await window.api.workbench.readFile(workspacePath, currentPath)
  } catch {
    fileRes = null
  }
  if (renamedTo && options?.ownerRefresh) await options.ownerRefresh
  const live = store.getState()
  if (live.workspacePath !== workspacePath || live.activeFilePath !== activeFilePath) return

  if (renamedTo) void storeSetPref('workbench_lastActiveFilePath', renamedTo)

  if (live.isDirty) {
    if (diskNewer) {
      store.setState({
        ...(renamedTo && fileRes?.success && fileRes.data
          ? {
              activeFilePath: currentPath,
              activeFileCategory: fileRes.data.category || nextCategory,
              activeFileDataUrl: fileRes.data.dataUrl || null,
              activeFileUrl: fileRes.data.fileUrl || null,
              activeFileMime: fileRes.data.mimeType || null,
              activeFileSize: fileRes.data.size,
              activeFileOversized: !!fileRes.data.isOversized
            }
          : renamedTo
            ? {
                activeFilePath: currentPath,
                activeFileCategory: nextCategory,
                activeFileUrl: null,
                activeFileDataUrl: null
              }
            : {}),
        saveStatus: 'conflict',
        conflictDiskContent:
          fileRes?.success && fileRes.data
            ? (fileRes.data.isOversized ? null : fileRes.data.content)
            : ''
      })
    } else if (renamedTo) {
      store.setState(
        fileRes?.success && fileRes.data
          ? {
              activeFilePath: currentPath,
              activeFileCategory: fileRes.data.category || nextCategory,
              activeFileDataUrl: fileRes.data.dataUrl || null,
              activeFileUrl: fileRes.data.fileUrl || null,
              activeFileMime: fileRes.data.mimeType || null,
              activeFileSize: fileRes.data.size,
              activeFileOversized: !!fileRes.data.isOversized
            }
          : {
              activeFilePath: currentPath,
              activeFileCategory: nextCategory,
              activeFileUrl: null,
              activeFileDataUrl: null
            }
      )
    }
    if (renamedTo) publishDocContent(normalizeDocKey(workspacePath, currentPath), paneId, live.activeFileContent)
  } else if (fileRes?.success && fileRes.data) {
    store.setState(buildActiveFilePayload(currentPath, fileRes.data))
  } else if (renamedTo) {
    store.setState({
      activeFilePath: currentPath,
      activeFileCategory: nextCategory,
      activeFileUrl: null,
      activeFileDataUrl: null
    })
  }
  if (renamedTo && !options?.skipBaselineRefresh) void store.getState().refreshGitBaseline()
}


  const store = create<WorkbenchStore>((set, get) => ({

// ---- store 实例主体 ----
  // 初始状态
  paneId,
  workspacePath: null,
  workspaceName: '',
  workspaceGeneration: 0,
  recentWorkspaces: [],
  defaultWorkspacePath: null,
  fileTree: [],
  expandedFolderIds: new Set<string>(),
  isLoadingTree: false,
  showHiddenFiles: false,
  loadingDirectoryPaths: new Set<string>(),
  pendingTreeReveal: null,
  isInitialized: false,

  activeFilePath: null,
  openingFilePath: null,
  activeTabPath: null,
  isQuickOpenOpen: false,
  quickOpenAnchorRect: null,
  openTabs: [],
  mruTabOrder: [],
  closedTabHistory: [],
  closedWebTabSnapshots: {},
  activeFileContent: '',
  activeFileCategory: null,
  activeFileDataUrl: null,
  activeFileUrl: null,
  activeFileMime: null,
  activeFileSize: null,
  activeFileOversized: false,
  activeAnnotationCount: 0,
  isDirty: false,
  saveStatus: 'saved',
  lastSavedAt: null,
  activeFileReadOnly: false,
  activeFileLeaseOwner: null,
  conflictDiskContent: null,
  htmlEditFlusher: null,
  officeEditSaveHandler: null,
  mindmapSaveHandler: null,
  canvasSaveHandler: null,
  htmlEditLeaveGuard: null,
  htmlVisualEditing: false,
  codePreviewEditable: false,
  markdownSyncFlusher: null,
  sourceSyncFlusher: null,

  searchQuery: '',
  isSearching: false,
  searchResults: [],
  workspaceTags: [],
  workspaceLinks: [],

  fileSort: { key: 'name', order: 'asc' },

  leftPaneWidth: WORKBENCH_BASE_MIN_LEFT_WIDTH,
  leftPaneMinWidth: WORKBENCH_BASE_MIN_LEFT_WIDTH,
  rightPaneWidth: 420,
  isLeftCollapsed: false,
  viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1400,
  leftAutoCollapsed: false,
  secondaryAutoCollapsed: false,
  sidebarOpen: true,
  kbPanels: {},
  kbPrimary: { current: null, cache: {} },
  kbPrimaryWidth: KB_PRIMARY_WIDTH_DEFAULT,
  kbSecondary: { order: [], activeId: null, open: true },
  panelBrowser: {},
  editorWebTabs: {},
  editorWebActiveId: null,
  editorWebLoading: {},
  editorWebAudible: {},
  supportsWebTabs: isLegacy,
  panelTerminal: {},
  focusFlash: null,
  showMarginNotes: false,
  imageBackgroundTheme: 'checkerboard',
  markdownBackgroundTheme: 'auto',
  pdfBackgroundTheme: 'auto',
  docxBackgroundTheme: 'light',
  pptxBackgroundTheme: 'auto',
  pendingMindmapSelection: null,
  pendingConversationOpen: null,
  editorMode: 'wysiwyg',
  frontmatterPanelCollapsed: false,
  contentWidth: 'medium',
  documentAnnotationFlusher: null,

  error: null,
  notice: null,
  pendingMindmapDeletions: null,
  draggingNodes: null,
  gitStatus: null,
  isGitLoading: false,
  isGitBusy: false,
  gitPushProgress: null,
  gitNotice: null,
  gitBaselinePath: null,
  gitBaselineStatus: 'idle',
  gitBaselineSha: null,
  gitBaselineContent: null,

  initWorkbench: async () => {
    if (get().isInitialized) return
    try {
      // 绑定一次外部文件系统监听：主进程 watcher 去抖广播后静默重扫文件树
      bindWorkbenchHubListeners()
      const [
        savedPath,
        savedActiveFile,
        savedLeftWidth,
        savedRightWidth,
        savedLeftCollapsed,
        savedRightPane,
        savedRightCollapsed,
        savedSidebarModel,
        savedSidebar2Model,
        savedAiSidebar2Open,
        savedEditorMode,
        savedRecentWorkspaces,
        savedFileSort,
        savedImageBackgroundTheme,
        savedMarkdownBgTheme,
        savedPdfBgTheme,
        savedDocxBgTheme,
        savedPptxBgTheme,
        savedContentWidth,
        savedSidebarSlots,
        savedKbPanels,
        savedWorkspaceTabs,
        savedShowHiddenFiles
      ] = await Promise.all([
        window.api.storeGet('workbench_lastWorkspacePath') as Promise<string | null>,
        window.api.storeGet('workbench_lastActiveFilePath') as Promise<string | null>,
        window.api.storeGet('workbench_leftPaneWidth') as Promise<number | null>,
        window.api.storeGet('workbench_rightPaneWidth') as Promise<number | null>,
        window.api.storeGet('workbench_isLeftCollapsed') as Promise<boolean | null>,
        window.api.storeGet('workbench_rightPane') as Promise<WorkbenchRightPane | null>,
        window.api.storeGet('workbench_isRightCollapsed') as Promise<boolean | null>,
        window.api.storeGet('workbench_sidebarModelId') as Promise<string | null>,
        window.api.storeGet('workbench_sidebar2ModelId') as Promise<string | null>,
        window.api.storeGet('workbench_isAiSidebar2Open') as Promise<boolean | null>,
        window.api.storeGet('workbench_editorMode') as Promise<EditorMode | null>,
        window.api.storeGet('workbench_recentWorkspaces') as Promise<string[] | null>,
        window.api.storeGet('workbench_fileSort') as Promise<WorkbenchSortPreference | null>,
        window.api.storeGet('workbench_imageBackgroundTheme') as Promise<ImageBackgroundTheme | null>,
        window.api.storeGet('workbench_markdownBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pdfBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_docxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pptxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_contentWidth') as Promise<WorkbenchContentWidth | null>,
        window.api.storeGet('workbench_sidebarSlots') as Promise<KbSidebarSlotsSnapshot | null>,
        window.api.storeGet('workbench_kbPanels') as Promise<KbPanelsSnapshot | null>,
        window.api.storeGet(WORKSPACE_TABS_STORE_KEY) as Promise<unknown>,
        window.api.storeGet(SHOW_HIDDEN_FILES_STORE_KEY) as Promise<unknown>
      ])
      restoreWorkspacePreferences(savedWorkspaceTabs, savedShowHiddenFiles, true)

      const updates: Partial<WorkbenchStoreState> = {
        isInitialized: true,
        viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1400
      }
      const currentMinLeft = get().leftPaneMinWidth
      if (typeof savedLeftWidth === 'number' && savedLeftWidth >= WORKBENCH_BASE_MIN_LEFT_WIDTH && savedLeftWidth <= WORKBENCH_MAX_LEFT_WIDTH) {
        updates.leftPaneWidth = Math.max(currentMinLeft, savedLeftWidth)
      }
      if (typeof savedLeftCollapsed === 'boolean') {
        updates.isLeftCollapsed = savedLeftCollapsed
      }
      Object.assign(updates, restoreKbPanelPreferences({
        savedKbPanels,
        savedSidebarSlots,
        savedSidebarModel,
        savedSidebar2Model,
        savedAiSidebar2Open,
        savedRightPane,
        savedRightCollapsed
      }))
      if (typeof savedRightWidth === 'number' && savedRightWidth >= RIGHT_PANE_MIN) {
        // 保留用户偏好的右栏宽度（不按窄启动窗口裁剪写死），渲染收敛由 computeWorkbenchLayout 负责
        updates.rightPaneWidth = Math.min(1920, Math.round(savedRightWidth))
      }
      {
        const restoredSec = updates.kbSecondary ?? get().kbSecondary
        const restoredExpanded = restoredSec.open && restoredSec.order.length > 0
        // 恢复为副栏展开时，右栏容器持久化宽度可能仍是单栏值（如 420），抬到默认双栏宽度保证两栏可读。
        if (restoredExpanded && (updates.rightPaneWidth ?? 0) < KB_DUAL_PANE_MIN) {
          updates.rightPaneWidth = KB_DUAL_PANE_DEFAULT
        }
      }
      if (savedEditorMode === 'wysiwyg' || savedEditorMode === 'source') {
        updates.editorMode = savedEditorMode
      }
      if (
        savedContentWidth === 'narrow' ||
        savedContentWidth === 'medium' ||
        savedContentWidth === 'wide'
      ) {
        updates.contentWidth = savedContentWidth
      }
      if (Array.isArray(savedRecentWorkspaces)) {
        updates.recentWorkspaces = savedRecentWorkspaces.filter(
          (p): p is string => typeof p === 'string' && p.length > 0
        )
      }
      if (
        savedFileSort &&
        (savedFileSort.key === 'name' || savedFileSort.key === 'mtime' || savedFileSort.key === 'size') &&
        (savedFileSort.order === 'asc' || savedFileSort.order === 'desc')
      ) {
        updates.fileSort = savedFileSort
      }
      if (
        savedImageBackgroundTheme === 'checkerboard' ||
        savedImageBackgroundTheme === 'light' ||
        savedImageBackgroundTheme === 'dark'
      ) {
        updates.imageBackgroundTheme = savedImageBackgroundTheme
      }
      if (isReaderBackgroundTheme(savedMarkdownBgTheme)) {
        updates.markdownBackgroundTheme = savedMarkdownBgTheme
      }
      if (isReaderBackgroundTheme(savedPdfBgTheme)) {
        updates.pdfBackgroundTheme = savedPdfBgTheme
      }
      if (isReaderBackgroundTheme(savedDocxBgTheme)) {
        updates.docxBackgroundTheme = savedDocxBgTheme
      }
      // 非法历史值保持 store 默认值，避免把无效持久化数据带入阅读解析
      if (isReaderBackgroundTheme(savedPptxBgTheme)) {
        updates.pptxBackgroundTheme = savedPptxBgTheme
      }

      // 确保默认工作区存在（首次启动会创建），随后无论上次是否有保存的工作区，都先把默认路径放到 store
      let defaultWorkspacePath: string | null = null
      try {
        const defaultRes = await window.api.workbench.getDefaultWorkspace()
        if (defaultRes.success && defaultRes.data?.path) {
          defaultWorkspacePath = defaultRes.data.path
        }
      } catch (err) {
        console.error('[workbenchStore] 默认工作区初始化失败:', err)
      }
      updates.defaultWorkspacePath = defaultWorkspacePath
      if (defaultWorkspacePath) {
        const recents = (updates.recentWorkspaces ?? []).filter((p) => p !== defaultWorkspacePath)
        updates.recentWorkspaces = [defaultWorkspacePath, ...recents].slice(0, 10)
        void storeSetPref('workbench_recentWorkspaces', updates.recentWorkspaces)
      }

      set(updates)
      reconcileNarrow('init')

      let activated = false
      if (savedPath && typeof savedPath === 'string') {
        await get().setWorkspaceFolder(savedPath)
        activated = Boolean(get().workspacePath)
        if (activated && get().openTabs.length === 0 && !get().activeFilePath) {
          if (savedActiveFile && typeof savedActiveFile === 'string') {
            // 兼容老版本无 workbench_workspaceTabs 快照时的单文件恢复
            const restorePath = recentRelinks.get(relinkKey(savedPath, savedActiveFile)) ?? savedActiveFile
            const tree = get().fileTree
            if (tree.length === 0 && get().error) return
            if (collectTreePaths(tree, new Set<string>()).has(restorePath)) await get().openFile(restorePath)
            else void storeDeletePref('workbench_lastActiveFilePath')
          }
        }
      }
      if (!activated && defaultWorkspacePath) {
        await get().setWorkspaceFolder(defaultWorkspacePath)
      }
    } catch (err) {
      console.error('[workbenchStore] 初始化偏好配置失败:', err)
      set({ isInitialized: true })
    }
  },

  /**
   * 自由工作台文件面板初始化：装载全局编辑器偏好与最近工作区列表，
   * 不做 workspaceTabs/lastActiveFile 恢复、不写任何 legacy 恢复键。
   * 传入 workspacePath 时立即激活该 vault。
   */
  initPaneWorkbench: async (options) => {
    if (get().isInitialized) return
    bindWorkbenchHubListeners()
    try {
      const [
        savedWorkspaceTabs,
        savedShowHiddenFiles,
        savedEditorMode,
        savedFileSort,
        savedContentWidth,
        savedImageBackgroundTheme,
        savedMarkdownBgTheme,
        savedPdfBgTheme,
        savedDocxBgTheme,
        savedPptxBgTheme,
        savedRecentWorkspaces
      ] = await Promise.all([
        window.api.storeGet(WORKSPACE_TABS_STORE_KEY) as Promise<unknown>,
        window.api.storeGet(SHOW_HIDDEN_FILES_STORE_KEY) as Promise<unknown>,
        window.api.storeGet('workbench_editorMode') as Promise<EditorMode | null>,
        window.api.storeGet('workbench_fileSort') as Promise<WorkbenchSortPreference | null>,
        window.api.storeGet('workbench_contentWidth') as Promise<WorkbenchContentWidth | null>,
        window.api.storeGet('workbench_imageBackgroundTheme') as Promise<ImageBackgroundTheme | null>,
        window.api.storeGet('workbench_markdownBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pdfBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_docxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_pptxBgTheme') as Promise<ReaderBackgroundTheme | null>,
        window.api.storeGet('workbench_recentWorkspaces') as Promise<string[] | null>
      ])
      restoreWorkspacePreferences(savedWorkspaceTabs, savedShowHiddenFiles, false)
      const updates: Partial<WorkbenchStoreState> = { isInitialized: true }
      if (savedEditorMode === 'wysiwyg' || savedEditorMode === 'source') {
        updates.editorMode = savedEditorMode
      }
      if (
        savedFileSort &&
        (savedFileSort.key === 'name' || savedFileSort.key === 'mtime' || savedFileSort.key === 'size') &&
        (savedFileSort.order === 'asc' || savedFileSort.order === 'desc')
      ) {
        updates.fileSort = savedFileSort
      }
      if (
        savedContentWidth === 'narrow' ||
        savedContentWidth === 'medium' ||
        savedContentWidth === 'wide'
      ) {
        updates.contentWidth = savedContentWidth
      }
      if (
        savedImageBackgroundTheme === 'checkerboard' ||
        savedImageBackgroundTheme === 'light' ||
        savedImageBackgroundTheme === 'dark'
      ) {
        updates.imageBackgroundTheme = savedImageBackgroundTheme
      }
      if (isReaderBackgroundTheme(savedMarkdownBgTheme)) {
        updates.markdownBackgroundTheme = savedMarkdownBgTheme
      }
      if (isReaderBackgroundTheme(savedPdfBgTheme)) {
        updates.pdfBackgroundTheme = savedPdfBgTheme
      }
      if (isReaderBackgroundTheme(savedDocxBgTheme)) {
        updates.docxBackgroundTheme = savedDocxBgTheme
      }
      if (isReaderBackgroundTheme(savedPptxBgTheme)) {
        updates.pptxBackgroundTheme = savedPptxBgTheme
      }
      // 默认工作区路径只读用于「选择工作区」列表补全，不自动激活
      try {
        const defaultRes = await window.api.workbench.getDefaultWorkspace()
        if (defaultRes.success && defaultRes.data?.path) {
          updates.defaultWorkspacePath = defaultRes.data.path
        }
      } catch {
        // 默认工作区缺失不阻断面板初始化
      }
      if (Array.isArray(savedRecentWorkspaces)) {
        const recents = savedRecentWorkspaces.filter(
          (p): p is string => typeof p === 'string' && p.length > 0
        )
        updates.recentWorkspaces =
          updates.defaultWorkspacePath && !recents.includes(updates.defaultWorkspacePath)
            ? [updates.defaultWorkspacePath, ...recents].slice(0, 10)
            : recents
      }
      set(updates)
      reconcileNarrow('init')
      if (typeof options?.workspacePath === 'string' && options.workspacePath) {
        await get().setWorkspaceFolder(options.workspacePath)
      }
    } catch (err) {
      console.error('[workbenchStore] 文件面板初始化失败:', err)
      set({ isInitialized: true })
    }
  },

  closePaneWorkspace: async () => {
    if (isLegacy) return false
    if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
      const leaveGuard = get().htmlEditLeaveGuard
      if (!leaveGuard) {
        set({ error: '可视化编辑尚未就绪，无法关闭工作区' })
        return false
      }
      const decision = await leaveGuard()
      if (decision === 'cancelled') return false
    }
    get().flushActiveEditorSync()
    const annotationFlush = await get().flushDocumentAnnotations()
    if (!annotationFlush.saved) {
      set({ error: annotationFlush.error || '标注同步未完成，无法关闭工作区' })
      return false
    }
    if (get().isDirty) {
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer)
        autoSaveTimer = null
      }
      const saved = await get().saveActiveFile()
      if (!saved.saved) return false
    }
    const closingPath = get().workspacePath
    if (!closingPath) return true
    for (const tab of get().openTabs) {
      if (!isVirtualTabPath(tab.path)) clearDocSnapshot(normalizeDocKey(closingPath, tab.path))
    }
    unbindWorkspaceRepo(closingPath)
    void releaseWorkspaceOwnerAdapter(closingPath, paneId)
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    gitBaselinePending = false
    externalFsPendingWorkspace = null
    set({
      workspacePath: null,
      workspaceGeneration: 0,
      workspaceName: '',
      fileTree: [],
      expandedFolderIds: new Set<string>(),
      showHiddenFiles: false,
      loadingDirectoryPaths: new Set<string>(),
      activeFilePath: null,
      activeTabPath: null,
      isQuickOpenOpen: false,
      openTabs: [],
      mruTabOrder: [],
      closedTabHistory: [],
      closedWebTabSnapshots: {},
      editorWebTabs: {},
      editorWebActiveId: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      activeFileReadOnly: false,
      activeFileLeaseOwner: null,
      isDirty: false,
      saveStatus: 'saved',
      lastSavedAt: null,
      conflictDiskContent: null,
      searchQuery: '',
      searchResults: [],
      workspaceTags: [],
      workspaceLinks: [],
      gitStatus: null,
      gitPushProgress: null,
      gitNotice: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    return true
  },

  takeoverActiveFileLease: async () => {
    const state = get()
    if (!state.activeFilePath || !state.workspacePath) return 'idle'
    if (!state.activeFileReadOnly || !state.activeFileLeaseOwner) return 'idle'
    const ownerPaneId = state.activeFileLeaseOwner
    const docKey = normalizeDocKey(state.workspacePath, state.activeFilePath)
    // 先让持有方冲刷防抖缓冲并落盘未保存内容；失败则中止接管，避免覆盖其编辑成果
    const ownerApi = getWorkbenchPaneStore(ownerPaneId)
    if (ownerApi) {
      const ownerState = ownerApi.getState()
      if (ownerState.activeFilePath === state.activeFilePath) {
        try {
          ownerState.flushActiveEditorSync()
        } catch {
          return 'failed'
        }
        if (ownerState.isDirty) {
          const saved = await ownerState.saveActiveFile()
          if (!saved.saved) {
            return saved.reason === 'conflict' ? 'conflict' : 'failed'
          }
        }
      }
    }
    if (!transferDocLease(docKey, ownerPaneId, paneId)) return 'failed'
    return 'taken'
  },

  selectWorkspaceFolder: async () => {
    try {
      const res = await window.api.workbench.selectFolder()
      if (res.success && res.data) {
        await get().setWorkspaceFolder(res.data.path, res.data.name)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `选择工作区文件夹失败: ${msg}` })
    }
  },

  setWorkspaceFolder: async (dirPath: string, dirName?: string) => {
    if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
      const leaveGuard = get().htmlEditLeaveGuard
      if (!leaveGuard) {
        set({ error: '可视化编辑尚未就绪，无法切换工作区' })
        return 'failed'
      }
      const decision = await leaveGuard()
      if (decision === 'cancelled') return 'cancelled'
    }

    const prevWorkspace = get().workspacePath
    if (prevWorkspace) {
      get().flushActiveEditorSync()
      if (get().isDirty && get().activeFilePath) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        const wasCanvas = get().activeFileCategory === 'canvas'
        const result = await get().saveActiveFile()
        if (wasCanvas && !result.saved) return 'failed'
      }
      persistWorkspaceTabs(prevWorkspace, get().openTabs, get().activeTabPath)
    }

    let activePath = dirPath
    let generation = get().workspaceGeneration
    if (isLegacy) {
      try {
        const res = await window.api.workbench.activateWorkspace(dirPath)
        if (!res.success || !res.data) {
          set({ error: res.error || '打开工作区失败' })
          return 'failed'
        }
        activePath = res.data.activeWorkspaceRoot
        generation = res.data.generation
      } catch (err) {
        set({ error: `打开工作区失败: ${err instanceof Error ? err.message : String(err)}` })
        return 'failed'
      }
    } else {
      // 自由工作台文件面板：经 ownerId 模型登记（workspace-activate/release）。
      // Phase 2a preload 未就绪时 adapter 降级为 no-op，面板仍可进行只读浏览类操作；
      // 主进程未授权根会在首个读写 IPC 上明确报错，错误原样透出。
      const activated = await activateWorkspaceOwnerAdapter(dirPath, paneId)
      activePath = activated ?? dirPath
    }
    const name = dirName || activePath.split(/[/\\]/).filter(Boolean).pop() || 'Workspace'
    // 换根会丢弃旧标签页，对应快照随之释放；重选同一根时保留（标签页仍从缓存恢复）
    if (prevWorkspace && normalizeWorkspaceRootKey(prevWorkspace) !== normalizeWorkspaceRootKey(activePath)) {
      for (const tab of get().openTabs) {
        if (!isVirtualTabPath(tab.path)) clearDocSnapshot(normalizeDocKey(prevWorkspace, tab.path))
      }
    }
    const defaultPath = get().defaultWorkspacePath
    // 默认工作区必须始终保留在最近列表中（若已初始化），用于「管理仓库」展示与回落
    const nextRecent = upsertRecentWorkspaceList(get().recentWorkspaces, activePath, defaultPath)
    set({
      workspacePath: activePath,
      workspaceGeneration: generation,
      workspaceName: name,
      recentWorkspaces: nextRecent,
      showHiddenFiles: getSavedShowHiddenFiles(activePath),
      loadingDirectoryPaths: new Set<string>(),
      activeFilePath: null,
      openingFilePath: null,
      activeTabPath: null,
      isQuickOpenOpen: false,
      openTabs: [],
      mruTabOrder: [],
      closedTabHistory: [],
      closedWebTabSnapshots: {},
      // 切换前清空编辑区网页标签状态：旧工作区的网页随标签快照落盘休眠，新工作区从零重建
      editorWebTabs: {},
      editorWebActiveId: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      isDirty: false,
      saveStatus: 'saved',
        conflictDiskContent: null,
      searchQuery: '',
      searchResults: []
    })
    syncRecentWorkspacesAcrossPanes(nextRecent)
    void storeSetPref('workbench_recentWorkspaces', nextRecent)
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    // vault 换绑：释放旧仓库引用计数并接入新仓库（共享数据镜像播种）
    if (prevWorkspace) {
      unbindWorkspaceRepo(prevWorkspace)
    }
    bindWorkspaceRepo(activePath)
    if (boundRepo) {
      boundRepo.locks.lastGitRefreshAt = 0
      boundRepo.locks.lastGitRepoStamp = null
    }
    gitBaselinePending = false
    externalFsPendingWorkspace = null
    set({
      gitStatus: null,
      gitPushProgress: null,
      gitNotice: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    await get().loadFileTree()

    // 恢复该工作区上次打开的标签页与激活文档（自由工作台走布局预设，仅 legacy 参与）
    if (!isLegacy) {
      return 'switched'
    }
    const savedSnapshot = getWorkspaceTabsSnapshot(activePath)
    if (savedSnapshot && savedSnapshot.tabs.length > 0) {
      const validPaths = collectTreePaths(get().fileTree, new Set<string>())
      const restoredTabs: WorkbenchTabItem[] = []
      const seen = new Set<string>()
      // 网页标签不经文件树校验：按持久化 webTabs 记录直接恢复并重建运行快照；
      // 恢复出的网页标签按网址重新加载，未激活前不创建实体 webview（宿主按可见性挂载）
      const restoredWebTabs: Record<string, KbBrowserTabSnapshot> = {}
      const savedWebTabs = savedSnapshot.webTabs ?? {}
      for (const tab of savedSnapshot.tabs) {
        if (isWebTabPath(tab.path)) {
          const webRecord = savedWebTabs[webTabIdOf(tab.path)]
          if (!webRecord || seen.has(tab.path)) continue
          seen.add(tab.path)
          restoredTabs.push({ ...tab, isPreview: false })
          restoredWebTabs[webTabIdOf(tab.path)] = {
            id: webTabIdOf(tab.path),
            url: webRecord.url,
            title: webRecord.title,
            ...(webRecord.favicon ? { favicon: webRecord.favicon } : {}),
            ...(typeof webRecord.zoomFactor === 'number' ? { zoomFactor: webRecord.zoomFactor } : {}),
            ...(webRecord.audioMuted === true ? { audioMuted: true } : {}),
            isHibernated: false,
            hibernatedSnapshot: null
          }
          continue
        }
        const relinked = recentRelinks.get(relinkKey(activePath, tab.path)) ?? tab.path
        if (!validPaths.has(relinked) || seen.has(relinked)) continue
        seen.add(relinked)
        restoredTabs.push({ ...tab, path: relinked })
      }
      if (restoredTabs.length > 0) {
        const ordered = orderPinnedTabs(restoredTabs)
        const desiredActive = savedSnapshot.activePath
          ? recentRelinks.get(relinkKey(activePath, savedSnapshot.activePath)) ?? savedSnapshot.activePath
          : null
        const targetActive =
          desiredActive && seen.has(desiredActive) ? desiredActive : ordered[0].path
        if (Object.keys(restoredWebTabs).length > 0) {
          set({ editorWebTabs: restoredWebTabs })
        }
        set({
          openTabs: ordered,
          mruTabOrder: [targetActive, ...ordered.map((t) => t.path).filter((p) => p !== targetActive)]
        })
        // 恢复出的活动路径是网页标签时走 activateTab（虚拟标签分支），不经过 openFile；
        // 该网页是用户当前停留的标签，激活即成为唯一立即加载的实例（其余点击时才加载）
        if (isVirtualTabPath(targetActive)) {
          await get().activateTab(targetActive)
        } else {
          await get().openFile(targetActive)
        }
      }
    }
    return 'switched'
  },

  closeWorkspace: async () => {
    // 旧三栏语义（legacy owner + 回落默认工作区）只对 legacy pane 生效；
    // 自由工作台文件面板「关闭 vault」走 closePaneWorkspace。
    if (!isLegacy) return false
    if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
      const leaveGuard = get().htmlEditLeaveGuard
      if (!leaveGuard) {
        set({ error: '可视化编辑尚未就绪，无法关闭工作区' })
        return false
      }
      const decision = await leaveGuard()
      if (decision === 'cancelled') return false
    }
    get().flushActiveEditorSync()
    const annotationFlush = await get().flushDocumentAnnotations()
    if (!annotationFlush.saved) {
      set({ error: annotationFlush.error || '标注同步未完成，无法关闭工作区' })
      return false
    }
    if (get().isDirty) {
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer)
        autoSaveTimer = null
      }
      const saved = await get().saveActiveFile()
      if (!saved.saved) return false
    }
    const closingPath = get().workspacePath
    if (closingPath) {
      persistWorkspaceTabs(closingPath, get().openTabs, get().activeTabPath)
    }
    const defaultPath = get().defaultWorkspacePath
    // 默认工作区不可关闭：若当前就在默认工作区，直接返回
    if (sameWorkspacePath(closingPath, defaultPath)) {
      return false
    }
    if (!closingPath) return false
    for (const tab of get().openTabs) {
      if (!isVirtualTabPath(tab.path)) clearDocSnapshot(normalizeDocKey(closingPath, tab.path))
    }
    let session: Awaited<ReturnType<typeof window.api.workbench.closeWorkspace>>
    try {
      session = await window.api.workbench.closeWorkspace(closingPath, get().workspaceGeneration)
    } catch (err) {
      set({ error: `关闭工作区失败: ${err instanceof Error ? err.message : String(err)}` })
      return false
    }
    if (!session.success || !session.data) {
      set({ error: session.error || '关闭工作区失败' })
      return false
    }
    const activePath = session.data.activeWorkspaceRoot
    const activeName = activePath.split(/[/\\]/).filter(Boolean).pop() || 'Workspace'
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    set({
      workspacePath: activePath,
      workspaceGeneration: session.data.generation,
      workspaceName: activeName,
      fileTree: [],
      expandedFolderIds: new Set<string>(),
      showHiddenFiles: getSavedShowHiddenFiles(activePath),
      loadingDirectoryPaths: new Set<string>(),
      activeFilePath: null,
      openingFilePath: null,
      activeTabPath: null,
      isQuickOpenOpen: false,
      openTabs: [],
      mruTabOrder: [],
      closedTabHistory: [],
      closedWebTabSnapshots: {},
      editorWebTabs: {},
      editorWebActiveId: null,
      activeFileContent: '',
      activeFileCategory: null,
      activeFileDataUrl: null,
      activeFileUrl: null,
      activeFileMime: null,
      activeFileSize: null,
      activeFileOversized: false,
      activeFileReadOnly: false,
      activeFileLeaseOwner: null,
      isDirty: false,
      saveStatus: 'saved',
      lastSavedAt: null,
      conflictDiskContent: null,
      searchQuery: '',
      searchResults: [],
      workspaceTags: [],
      workspaceLinks: [],
      gitStatus: null,
      gitPushProgress: null,
      gitNotice: null,
      gitBaselinePath: null,
      gitBaselineStatus: 'idle',
      gitBaselineSha: null,
      gitBaselineContent: null
    })
    // legacy 关闭后回落默认工作区：换绑仓库引用（关闭的 vault 可能仍被自由工作台面板持有）
    if (closingPath) {
      unbindWorkspaceRepo(closingPath)
    }
    bindWorkspaceRepo(activePath)
    if (boundRepo) {
      boundRepo.locks.lastGitRefreshAt = 0
      boundRepo.locks.lastGitRepoStamp = null
    }
    gitBaselinePending = false
    externalFsPendingWorkspace = null
    void storeDeletePref('workbench_lastActiveFilePath')
    await get().loadFileTree()
    return true
  },

  removeRecentWorkspace: (dirPath: string) => {
    const nextRecent = removeRecentWorkspaceList(
      get().recentWorkspaces,
      dirPath,
      get().defaultWorkspacePath
    )
    if (nextRecent === null) return
    set({ recentWorkspaces: nextRecent })
    syncRecentWorkspacesAcrossPanes(nextRecent)
    void storeSetPref('workbench_recentWorkspaces', nextRecent)
  },

  removeWorkspace: async (dirPath: string) => {
    // 默认工作区始终保留，不可移除
    if (sameWorkspacePath(dirPath, get().defaultWorkspacePath)) return false
    if (sameWorkspacePath(dirPath, get().workspacePath)) {
      const closed = isLegacy ? await get().closeWorkspace() : await get().closePaneWorkspace()
      if (!closed) return false
    }
    get().removeRecentWorkspace(dirPath)
    return true
  },

  loadFileTree: async (options) => {
    const { workspacePath } = get()
    if (!workspacePath) return
    const includeHidden = get().showHiddenFiles
    set({ isLoadingTree: true, error: null })
    try {
      const res = await window.api.workbench.readTree(workspacePath, { includeHidden })
      if (get().workspacePath !== workspacePath) return
      if (res.success && res.data) {
        const { tree: mergedTree, refreshPaths } = mergeExpandedLazyNodes(
          get().fileTree,
          res.data,
          get().expandedFolderIds
        )
        propagateRepoPatch({ fileTree: mergedTree })
        set({ isLoadingTree: false })
        for (const dirPath of refreshPaths) {
          void get().loadDirectoryChildren(dirPath)
        }
        void get().loadWorkspaceTags()
        void get().loadWorkspaceLinks()
        // 应用关闭期间的外部删除/改名，在重新载入工作区时补齐。
        // 等对账返回再结束载入，恢复上次打开的文档才能拿到改名映射。
        const reconciled = await reconcileMindmaps(workspacePath, mergedTree)
        lastLoadTreeRelinks = reconciled?.relinks ?? []
        // 文件树变化后同步版本管理状态：外部改动、拉取、移动都会反映到这里
        if (!options?.skipGitStatus) {
          void get().refreshGitStatus()
        }
      } else {
        lastLoadTreeRelinks = []
        set({
          isLoadingTree: false,
          error: res.error || '读取文件目录失败'
        })
      }
    } catch (err) {
      lastLoadTreeRelinks = []
      const msg = err instanceof Error ? err.message : String(err)
      set({ isLoadingTree: false, error: msg })
    }
  },

  ...createTreeActions(set, get, propagateRepoPatch, storeSetPref),

  openFile: async (
    relativePath: string,
    options?: {
      keepActiveOnMissing?: boolean
      preview?: boolean
      forcePermanent?: boolean
      insertTarget?: WorkbenchTabInsertTarget
    }
  ) => {
    const { workspacePath, activeFilePath, activeTabPath } = get()
    if (!workspacePath) return false
    // 切回性能分段计时（保活优化阶段二）：事件全部进 performance timeline，
    // 另挂 window.__perfMarks 便于 CDP 探针读取；规模极小、无行为影响。
    const perfMark = (name: string): void => {
      performance.mark(name)
      const bag = (window as unknown as { __perfMarks?: Array<{ name: string; t: number }> }).__perfMarks
        ?? ((window as unknown as { __perfMarks: Array<{ name: string; t: number }> }).__perfMarks = [])
      bag.push({ name, t: Math.round(performance.now() * 10) / 10 })
      if (bag.length > 400) bag.splice(0, bag.length - 400)
    }
    perfMark(`wb:openFile:enter:${relativePath}`)
    if (activeFilePath === relativePath) {
      // 已是激活文件时：若本次要求常驻、转正或调整标签落位，确保标签同步并展开祖先目录
      const existing = get().openTabs.find((t) => t.path === relativePath)
      if (!existing || options?.insertTarget || (options?.forcePermanent && existing.isPreview)) {
        const synced = syncTabsOnOpen(
          get().openTabs,
          get().mruTabOrder,
          activeFilePath,
          activeTabPath,
          get().editorMode,
          relativePath,
          options
        )
        set({ openTabs: synced.openTabs, mruTabOrder: synced.mruTabOrder, activeTabPath: relativePath })
        persistWorkspaceTabs(workspacePath, synced.openTabs, relativePath)
      } else if (activeTabPath !== relativePath) {
        set({ activeTabPath: relativePath })
      }
      get().expandAncestorsOf(relativePath)
      return true
    }

    // 离开当前文件前确保可视化编辑确认、防抖同步、标注落盘与自动保存完成
    if (activeFilePath) {
      // 可视化编辑的未保存内容必须先由用户决定保存或放弃，不能静默刷盘。
      if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
        const leaveGuard = get().htmlEditLeaveGuard
        if (!leaveGuard) {
          set({ error: '可视化编辑尚未就绪，无法切换文件' })
          return false
        }
        const decision = await leaveGuard()
        if (decision === 'cancelled') return false
      }

      get().flushActiveEditorSync()
      const annotationFlush = await get().flushDocumentAnnotations()
      perfMark('wb:openFile:leave-cleaned')
      if (!annotationFlush.saved) {
        set({ error: annotationFlush.error || '标注同步未完成，无法安全切换文件' })
        return false
      }

      // 源码模式的既有行为：前一个文件有未保存改动时先落盘，再切换。
      if (get().isDirty) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法安全切换文件' })
          return false
        }
      }
    }

    // 读盘在途标记：编辑器在「无激活文档」期间据此渲染骨架屏（感知延迟）。
    // finally 守卫仅清自己那一份：openFile 可重入（快速连点两个文件），
    // 较早的读不得清掉较新读的标记。
    set({ openingFilePath: relativePath })
    try {
      const res = await window.api.workbench.readFile(workspacePath, relativePath)
      perfMark('wb:openFile:read-done')
      // 在途竞态守卫：readFile 期间工作区已被切换（setWorkspaceFolder 全程多个 await），
      // 旧工作区的读结果不得写入新工作区状态（对齐 reconcileActiveFileWithTree 的同款守卫）。
      if (get().workspacePath !== workspacePath) return false
      if (res.success && res.data) {
        // 两条线（largeDocument.ts）：硬上限固定源码；自动降级线默认源码，
        // 但用户在该标签上的手动模式选择（restoredEditorMode）优先于自动降级。
        const oversizedForWysiwyg = res.data.size > WYSIWYG_HARD_LIMIT_BYTES
        const synced = syncTabsOnOpen(
          get().openTabs,
          get().mruTabOrder,
          activeFilePath,
          get().activeTabPath,
          get().editorMode,
          relativePath,
          options
        )
        const nextMode = oversizedForWysiwyg
          ? 'source'
          : (synced.restoredEditorMode ??
            (res.data.size > WYSIWYG_AUTO_SOURCE_BYTES ? 'source' : get().editorMode))
        set({
          ...buildActiveFilePayload(relativePath, res.data),
          activeTabPath: relativePath,
          openTabs: synced.openTabs,
          mruTabOrder: synced.mruTabOrder,
          error: null,
          // 硬上限固定源码模式；否则优先恢复该标签记忆的视图模式，自动降级线默认源码
          editorMode: nextMode
        })
        perfMark('wb:openFile:state-set')
        persistWorkspaceTabs(workspacePath, synced.openTabs, relativePath)
        void storeSetPref('workbench_lastActiveFilePath', relativePath)
        // 让侧边栏文件树能定位到该文件：展开所有祖先目录（id===path）。
        get().expandAncestorsOf(relativePath)
        void get().refreshGitBaseline()
        return true
      } else {
        // 恢复上次打开的文件时，文件可能已在应用外被删除：清掉失效的恢复点，
        // 回到“未打开文档”即可，不把 ENOENT 当成需要用户处理的错误弹出来。
        if (/\bENOENT\b/.test(res.error || '')) {
          if (options?.keepActiveOnMissing) {
            set({ error: `文件不存在: ${relativePath}` })
            return false
          }
          const remaining = get().openTabs.filter((t) => t.path !== relativePath)
          set({
            activeFilePath: null,
            activeTabPath: null,
            activeFileContent: '',
            activeFileCategory: null,
            activeFileDataUrl: null,
            activeFileUrl: null,
            activeFileMime: null,
            activeFileSize: null,
            activeFileOversized: false,
            isDirty: false,
            saveStatus: 'saved',
            lastSavedAt: null,
            conflictDiskContent: null,
            openTabs: remaining,
            mruTabOrder: get().mruTabOrder.filter((p) => p !== relativePath),
            error: null
          })
          set({
            gitBaselinePath: null,
            gitBaselineStatus: 'idle',
            gitBaselineSha: null,
            gitBaselineContent: null
          })
          persistWorkspaceTabs(workspacePath, remaining, null)
          void storeDeletePref('workbench_lastActiveFilePath')
          return false
        }
        set({ error: res.error || '无法读取文件内容' })
        return false
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (get().workspacePath !== workspacePath) return false
      if (/\bENOENT\b/.test(msg)) {
        if (options?.keepActiveOnMissing) {
          set({ error: `文件不存在: ${relativePath}` })
          return false
        }
        const remaining = get().openTabs.filter((t) => t.path !== relativePath)
        set({
          activeFilePath: null,
          activeTabPath: null,
          activeFileContent: '',
          activeFileCategory: null,
          activeFileDataUrl: null,
          activeFileUrl: null,
          activeFileMime: null,
          activeFileSize: null,
          activeFileOversized: false,
          isDirty: false,
          saveStatus: 'saved',
          lastSavedAt: null,
          conflictDiskContent: null,
          openTabs: remaining,
          mruTabOrder: get().mruTabOrder.filter((p) => p !== relativePath),
          error: null
        })
        set({
          gitBaselinePath: null,
          gitBaselineStatus: 'idle',
          gitBaselineSha: null,
          gitBaselineContent: null
        })
        persistWorkspaceTabs(workspacePath, remaining, null)
        void storeDeletePref('workbench_lastActiveFilePath')
        return false
      }
      set({ error: `打开文件失败: ${msg}` })
      return false
    } finally {
      if (get().openingFilePath === relativePath) {
        set({ openingFilePath: null })
      }
    }
  },

  ...createTabActions(set, get, isLegacy, panePersistence, clearPendingAutoSave),

  createUntitledNote: async () => {
    const { openTabs, fileTree } = get()
    const taken = new Set<string>(openTabs.map((t) => t.path))
    for (const node of fileTree) {
      if (!node.isDirectory) taken.add(node.path)
    }
    let name = '未命名笔记.md'
    if (taken.has(name)) {
      let index = 2
      while (taken.has(`未命名笔记-${index}.md`)) {
        index += 1
      }
      name = `未命名笔记-${index}.md`
    }
    return get().createFile('', name)
  },

  saveActiveFile: async () => {
    // .docx 编辑会话的字节保存完全由注册的 handler 接管（IPC 终态保存，不进文本写盘链）
    const officeHandler = get().officeEditSaveHandler
    // mindmap 类别接管与 office handler 不互斥（二者同属「当前打开文件」的类别级保存）：
    // handler 存在且当前类别匹配才委托；office 只对 document 类别注册。
    const mindmapHandler = get().mindmapSaveHandler
    const canvasHandler = get().canvasSaveHandler
    const categoryNow = get().activeFileCategory
    if (mindmapHandler && categoryNow === 'mindmap') {
      return mindmapHandler()
    }
    if (canvasHandler && categoryNow === 'canvas') {
      return canvasHandler()
    }
    if (officeHandler) {
      return officeHandler()
    }

    // 富文本模式可能存在 250ms 防抖同步窗口，保存前先同步冲刷为最新 activeFileContent
    get().flushActiveEditorSync()

    // 可视化编辑只在保存时序列化 iframe DOM：平时不写盘，也不与源码自动保存抢状态。
    let flushedHtmlContent: string | null = null
    const flushHtmlEdit = get().htmlEditFlusher
    const pathBeforeFlush = get().activeFilePath
    if (flushHtmlEdit) {
      try {
        const html = await flushHtmlEdit()
        if (get().activeFilePath !== pathBeforeFlush) {
          return { saved: false, reason: 'no-active' }
        }
        if (typeof html === 'string') {
          flushedHtmlContent = html
          // 超限 HTML 不常驻 Zustand 内存（避免 6–50MB 文本长期驻留 store）
          if (!get().activeFileOversized && html !== get().activeFileContent) {
            set({ activeFileContent: html })
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        set({ saveStatus: 'error', error: `无法读取可视化编辑内容: ${message}` })
        return { saved: false, reason: 'error' }
      }
    }

    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileOversized
    } = get()
    if (!workspacePath || !activeFilePath) return { saved: false, reason: 'no-active' }
    // 只读跟随者不写盘：写租约属于另一面板
    if (get().activeFileReadOnly) return { saved: false, reason: 'read-only' }

    const isOversizedHtmlVisualSave =
      activeFileOversized && flushedHtmlContent !== null && flushedHtmlContent.length > 0

    // 严禁将只读二进制文件或非文本格式（图片、PDF、DOCX 等）作为空文本写盘覆盖，防止数据损坏
    // mindmap 类别同样拒写：导图正文由导图管线（mindmaps:update 版本戳+正文双校验）管理，
    // handler 缺失的异常路径下宁可不写，也不许 activeFileContent 陈旧快照覆写导图文件。
    // 超限文件仅允许 HTML 可视化编辑通过 flusher 拿到非空序列化结果后写盘。
    if (
      (activeFileOversized && !isOversizedHtmlVisualSave) ||
      activeFileCategory === 'mindmap' ||
      activeFileCategory === 'canvas' ||
      activeFileCategory === 'image' ||
      activeFileCategory === 'pdf' ||
      activeFileCategory === 'document' ||
      activeFileCategory === 'epub' ||
      activeFileCategory === 'archive' ||
      activeFileCategory === 'other'
    ) {
      return { saved: false, reason: activeFileOversized ? 'oversized' : 'binary' }
    }

    // 已处于冲突态：等用户裁决，不再自动写盘/反复拉磁盘版本
    if (get().saveStatus === 'conflict') {
      return { saved: false, reason: 'conflict' }
    }

    // 乐观并发校验：磁盘 mtime 领先 lastSavedAt 且内存有未落盘改动 → 真冲突，
    // 拒绝静默覆盖（用户在外面刚写的会被吃掉）；内存干净则放行重写
    const { isDirty: dirtyBeforeSave, lastSavedAt: savedAtBefore } = get()
    const statRes = await window.api.workbench.statFile(workspacePath, activeFilePath)
    if (statRes.success && statRes.data && savedAtBefore !== null) {
      const diskNewer = statRes.data.mtime - savedAtBefore > 2
      if (diskNewer && dirtyBeforeSave) {
        // 拉磁盘版本供用户选择；读失败也标冲突，不继续写；超限文件跳过磁盘正文预览
        let diskContent: string | null = ''
        try {
          const fileRes = await window.api.workbench.readFile(workspacePath, activeFilePath)
          if (fileRes.success && fileRes.data) {
            diskContent = fileRes.data.isOversized ? null : fileRes.data.content
          }
        } catch { /* noop */ }
        set({ saveStatus: 'conflict', conflictDiskContent: diskContent })
        return { saved: false, reason: 'conflict' }
      }
    }

    set({ saveStatus: 'saving' })
    try {
      const rawContent = isOversizedHtmlVisualSave ? flushedHtmlContent! : activeFileContent
      const content =
        activeFileCategory === 'markdown'
          ? normalizeMarkdownFrontmatter(rawContent)
          : rawContent
      const res = await window.api.workbench.writeFile(workspacePath, activeFilePath, content)
      if (res.success && res.data) {
        set({
          ...(isOversizedHtmlVisualSave ? {} : { activeFileContent: content }),
          isDirty: false,
          saveStatus: 'saved',
          lastSavedAt: res.data.mtime,
          conflictDiskContent: null,
          activeFileSize: res.data.size
        })
        if (activeFileCategory === 'markdown') {
          void window.api.workbench.extractFileTags(workspacePath, activeFilePath, content)
            .then((tagRes) => {
              if (tagRes.success && tagRes.data && get().workspacePath === workspacePath) {
                propagateRepoPatch({ workspaceTags: tagRes.data })
              }
            })
            .catch(() => undefined)
          // 双链快照同标签走增量更新；内存里是刚写盘的内容，直接交给主进程抽取
          void window.api.workbench.extractFileLinks(workspacePath, activeFilePath, content)
            .then((linkRes) => {
              if (linkRes.success && linkRes.data && get().workspacePath === workspacePath) {
                propagateRepoPatch({ workspaceLinks: linkRes.data })
              }
            })
            .catch(() => undefined)
        }
        // 保存后文件树 M 徽标与编辑器标记需与磁盘一致；去抖合并连续保存
        if (gitStatusRefreshTimer) clearTimeout(gitStatusRefreshTimer)
        gitStatusRefreshTimer = setTimeout(() => {
          gitStatusRefreshTimer = null
          void get().refreshGitStatus()
        }, 1000)
        return { saved: true }
      } else {
        set({
          saveStatus: 'error',
          error: res.error || '保存文件失败'
        })
        return { saved: false, reason: 'error' }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({
        saveStatus: 'error',
        error: `保存文件异常: ${msg}`
      })
      return { saved: false, reason: 'error' }
    }
  },

  setDocumentAnnotationFlusher: (flusher) => {
    set({ documentAnnotationFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerAnnotationFlusher(paneId, docKey, flusher)
  },

  flushDocumentAnnotations: async () => {
    const flusher = get().documentAnnotationFlusher
    if (!flusher) return { saved: true }
    try {
      return await flusher()
    } catch (error) {
      return {
        saved: false,
        error: error instanceof Error ? error.message : '标注同步失败'
      }
    }
  },

  setMarkdownSyncFlusher: (flusher) => {
    set({ markdownSyncFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerMarkdownLikeFlusher(paneId, docKey, 'markdown', flusher)
  },

  flushMarkdownSync: () => {
    const flusher = get().markdownSyncFlusher
    if (!flusher) return
    try {
      flusher()
    } catch { /* noop */ }
  },

  markMarkdownPendingSync: () => {
    if (!get().isDirty) set({ isDirty: true })
  },

  setSourceSyncFlusher: (flusher) => {
    set({ sourceSyncFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerMarkdownLikeFlusher(paneId, docKey, 'source', flusher)
  },

  flushSourceSync: () => {
    const flusher = get().sourceSyncFlusher
    if (!flusher) return
    try {
      flusher()
    } catch { /* noop */ }
  },

  markSourcePendingSync: () => {
    if (!get().isDirty) set({ isDirty: true })
  },

  flushActiveEditorSync: () => {
    get().flushMarkdownSync()
    get().flushSourceSync()
  },

  updateActiveContent: (content: string) => {
    const { activeFilePath, openTabs, workspacePath } = get()
    // 只读跟随者不产生本地编辑（编辑器层同时置不可编辑，双保险）
    if (get().activeFileReadOnly) return
    // mindmap 画布没有 dirty 概念：导图编辑经导图管线防抖落盘，isDirty 对该类别恒为 false。
    if (get().activeFileCategory === 'mindmap' || get().activeFileCategory === 'canvas') return
    // 标签页级快照：记录编辑前内容，供切走再切回后找回误删
    const snapshotKey = workspacePath && activeFilePath
      ? normalizeDocKey(workspacePath, activeFilePath)
      : null
    if (snapshotKey) recordDocSnapshot(snapshotKey, get().activeFileContent, content)
    const activeTab = activeFilePath ? openTabs.find((t) => t.path === activeFilePath) : null
    if (activeTab?.isPreview) {
      const nextTabs = openTabs.map((t) =>
        t.path === activeFilePath ? { ...t, isPreview: false } : t
      )
      set({
        activeFileContent: content,
        isDirty: true,
        openTabs: nextTabs
      })
      persistWorkspaceTabs(workspacePath, nextTabs, activeFilePath)
    } else {
      set({
        activeFileContent: content,
        isDirty: true
      })
    }

    // 防抖 1200ms 自动落盘
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
    }
    autoSaveTimer = setTimeout(() => {
      autoSaveTimer = null
      void get().saveActiveFile()
    }, 1200)

    // 写租约持有者向同路径其他面板发布最新内存内容（跟随者只读同步）
    if (workspacePath && activeFilePath) {
      publishDocContent(normalizeDocKey(workspacePath, activeFilePath), paneId, content)
    }
  },

  canSnapshotUndo: () => {
    const key = currentDocKey()
    return key ? hasDocSnapshotUndo(key) : false
  },

  canSnapshotRedo: () => {
    const key = currentDocKey()
    return key ? hasDocSnapshotRedo(key) : false
  },

  revertSnapshot: (direction) => {
    const state = get()
    const key = currentDocKey()
    if (!key || state.activeFileReadOnly) return false
    const next = stepDocSnapshot(key, direction)
    if (next === null) return false
    // 走与常规编辑同一入口：置 dirty、防抖自动保存，撤销结果会落盘
    runWithoutDocSnapshot(() => get().updateActiveContent(next))
    return true
  },

  setHtmlEditFlusher: (flusher) => {
    // 进入可视化编辑后，源码模式的防抖自动保存必须失效；保存动作统一走显式按钮/Ctrl+S。
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({ htmlEditFlusher: flusher })
    const docKey = currentDocKey()
    if (docKey) registerHtmlEditFlusher(paneId, docKey, flusher)
  },

  setHtmlEditLeaveGuard: (guard) => set({ htmlEditLeaveGuard: guard }),

  setOfficeEditSaveHandler: (handler) => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({ officeEditSaveHandler: handler })
  },

  setMindmapSaveHandler: (handler) => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({ mindmapSaveHandler: handler })
  },

  setCanvasSaveHandler: (handler) => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({ canvasSaveHandler: handler })
  },

  setHtmlVisualEditing: (editing) => {
    // 只读跟随者禁止进入 HTML 可视化编辑（写租约属于另一面板）
    if (editing && get().activeFileReadOnly) return
    set({ htmlVisualEditing: editing })
  },

  setCodePreviewEditable: (editable) => set({ codePreviewEditable: editable }),


  markActiveFileDirty: () => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    const { activeFilePath, openTabs, workspacePath } = get()
    const activeTab = activeFilePath ? openTabs.find((t) => t.path === activeFilePath) : null
    if (activeTab?.isPreview) {
      const nextTabs = openTabs.map((t) =>
        t.path === activeFilePath ? { ...t, isPreview: false } : t
      )
      set({ isDirty: true, openTabs: nextTabs })
      persistWorkspaceTabs(workspacePath, nextTabs, activeFilePath)
    } else if (!get().isDirty) {
      set({ isDirty: true })
    }
  },

  unmarkActiveFileDirty: () => {
    if (get().isDirty) set({ isDirty: false })
  },

  discardActiveFileChanges: (content) => {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer)
      autoSaveTimer = null
    }
    set({
      ...(typeof content === 'string' ? { activeFileContent: content } : {}),
      isDirty: false,
      saveStatus: 'saved',
      conflictDiskContent: null
    })
  },

  /**
   * 外部冲突处理：
   * - keep-mine：放弃磁盘版本，把内存内容强写回去（用户确认覆盖外部改动）
   * - take-disk：放弃内存改动，采纳磁盘版本（等价"从磁盘重载"）
   */
  resolveExternalConflict: async (choice) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath || !activeFilePath) return false
    set({ saveStatus: 'saved', conflictDiskContent: null })
    if (choice === 'take-disk') {
      const fileRes = await window.api.workbench.readFile(workspacePath, activeFilePath)
      if (fileRes.success && fileRes.data) {
        set({
          activeFileContent: fileRes.data.content,
          activeFileSize: fileRes.data.size,
          activeFileOversized: !!fileRes.data.isOversized,
          activeFileUrl: fileRes.data.fileUrl ?? null,
          isDirty: false,
          lastSavedAt: fileRes.data.mtime
        })
        return true
      }
      return false
    }
    // keep-mine：lastSavedAt 置 null 绕过并发校验，直接落盘
    set({ lastSavedAt: null })
    return (await get().saveActiveFile()).saved
  },

  createFile: async (parentRelativeDir: string, fileName: string, fileKind?: WorkbenchCreateFileKind) => {
    const { workspacePath } = get()
    if (!workspacePath) return null

    let trimmed = fileName.trim()
    if (!trimmed) return null
    // 未带扩展名时按新建类型补默认后缀；用户显式输入的扩展名优先（main 按最终后缀决定落盘内容）
    if (!/\.[a-zA-Z0-9]+$/.test(trimmed)) {
      trimmed += CREATE_FILE_KIND_DEFAULTS[fileKind ?? 'markdown'].extension
    }

    const relPath = parentRelativeDir ? `${parentRelativeDir}/${trimmed}` : trimmed
    try {
      const res = await window.api.workbench.createNode(workspacePath, relPath, 'file')
      if (res.success) {
        await get().loadFileTree()
        await get().openFile(relPath)
        return relPath
      } else {
        set({ error: res.error || '创建文件失败' })
        return null
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `创建文件异常: ${msg}` })
      return null
    }
  },

  createFolder: async (parentRelativeDir: string, folderName: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return false

    const trimmed = folderName.trim()
    if (!trimmed) return false

    const relPath = parentRelativeDir ? `${parentRelativeDir}/${trimmed}` : trimmed
    try {
      const res = await window.api.workbench.createNode(workspacePath, relPath, 'folder')
      if (res.success) {
        // 自动展开新建的目录及其父目录
        const next = new Set(get().expandedFolderIds)
        if (parentRelativeDir) next.add(parentRelativeDir)
        next.add(relPath)
        set({ expandedFolderIds: next })
        await get().loadFileTree()
        return true
      } else {
        set({ error: res.error || '创建文件夹失败' })
        return false
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `创建文件夹异常: ${msg}` })
      return false
    }
  },

  renameNode: async (oldRelativePath: string, newRelativePath: string) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath) return false
    if (oldRelativePath === newRelativePath) return true

    const hitsActive =
      !!activeFilePath &&
      (activeFilePath === oldRelativePath || activeFilePath.startsWith(`${oldRelativePath}/`))

    if (hitsActive) {
      // 可视化编辑的未保存改动先交由用户决定保存或放弃，避免重命名重建预览后静默丢失
      if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
        const leaveGuard = get().htmlEditLeaveGuard
        if (!leaveGuard) {
          set({ error: '可视化编辑尚未就绪，无法重命名当前文件' })
          return false
        }
        const decision = await leaveGuard()
        if (decision === 'cancelled') return false
      }

      get().flushActiveEditorSync()
      const annotationFlush = await get().flushDocumentAnnotations()
      if (!annotationFlush.saved) {
        set({ error: annotationFlush.error || '标注同步未完成，无法安全重命名' })
        return false
      }

      if (get().isDirty) {
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法安全重命名' })
          return false
        }
      }
    }

    try {
      const res = await window.api.workbench.renameNode(workspacePath, oldRelativePath, newRelativePath)
      if (res.success) {
        renameDocSnapshot(
          normalizeDocKey(workspacePath, oldRelativePath),
          normalizeDocKey(workspacePath, newRelativePath)
        )
        // 若重命名的是目录，同步迁移已展开文件夹集合，避免树折叠
        const prevExpanded = get().expandedFolderIds
        let nextExpanded: Set<string> | null = null
        for (const id of prevExpanded) {
          if (id === oldRelativePath || id.startsWith(`${oldRelativePath}/`)) {
            if (!nextExpanded) nextExpanded = new Set(prevExpanded)
            nextExpanded.delete(id)
            nextExpanded.add(newRelativePath + id.slice(oldRelativePath.length))
          }
        }
        if (nextExpanded) {
          set({ expandedFolderIds: nextExpanded })
        }

        // 同步重命名所有受影响的标签页、MRU 与关闭恢复栈
        const prevTabs = get().openTabs
        const remappedTabs = dedupeTabsByPath(
          prevTabs.map((t) => ({
            ...t,
            path: remapPathPrefix(t.path, oldRelativePath, newRelativePath)
          }))
        )
        const remappedMru = get()
          .mruTabOrder.map((p) => remapPathPrefix(p, oldRelativePath, newRelativePath))
          .filter((p, i, arr) => arr.indexOf(p) === i)
        const remappedClosed = get()
          .closedTabHistory.map((p) => remapPathPrefix(p, oldRelativePath, newRelativePath))
          .filter((p, i, arr) => arr.indexOf(p) === i)

        const currentActive = get().activeFilePath
        const nextActivePath =
          currentActive === oldRelativePath
            ? newRelativePath
            : currentActive && currentActive.startsWith(`${oldRelativePath}/`)
              ? newRelativePath + currentActive.slice(oldRelativePath.length)
              : null

        set({
          openTabs: remappedTabs,
          mruTabOrder: remappedMru,
          closedTabHistory: remappedClosed
        })
        // 文档改名级联改导图文件名：级联路径同样纳入标签/MRU/恢复栈重映射与 activeFilePath 同步，
        // 否则已打开的导图标签指向已不存在的旧路径。
        const mindmapRenames = res.data?.mindmapRenames || []
        if (mindmapRenames.length) {
          const cascadeRemap = (path: string): string => {
            const hit = mindmapRenames.find(pair => pair.from === path)
            return hit ? hit.to : path
          }
          const cascadedTabs = dedupeTabsByPath(get().openTabs.map((t) => ({ ...t, path: cascadeRemap(t.path) })))
          const cascadedMru = get().mruTabOrder.map(cascadeRemap).filter((p, i, arr) => arr.indexOf(p) === i)
          const cascadedClosed = get().closedTabHistory.map(cascadeRemap).filter((p, i, arr) => arr.indexOf(p) === i)
          const activeBefore = get().activeFilePath
          const cascadedActive = activeBefore ? cascadeRemap(activeBefore) : null
          set({
            openTabs: cascadedTabs,
            mruTabOrder: cascadedMru,
            closedTabHistory: cascadedClosed,
            ...(cascadedActive && cascadedActive !== activeBefore
              ? { activeFilePath: cascadedActive, activeTabPath: cascadedActive }
              : {})
          })
          persistWorkspaceTabs(workspacePath, cascadedTabs, get().activeFilePath)
        } else {
          persistWorkspaceTabs(workspacePath, remappedTabs, nextActivePath ?? currentActive)
        }

        if (nextActivePath) {
          set({ activeTabPath: nextActivePath })
          // 重新读取新路径的完整元数据与 URL（HTML/图片依赖 activeFileUrl，改扩展名需同步 category，
          // .md 可能被主进程替换 assets/ 路径），在一次 set 内原子更新避免预览加载旧路径。
          let refreshed = false
          try {
            const fileRes = await window.api.workbench.readFile(workspacePath, nextActivePath)
            if (fileRes.success && fileRes.data) {
              set(buildActiveFilePayload(nextActivePath, fileRes.data))
              refreshed = true
            }
          } catch { /* noop：读失败时退回最小路径同步 */ }

          if (!refreshed) {
            set({
              activeFilePath: nextActivePath,
              activeFileCategory: getFileCategory(nextActivePath),
              activeFileUrl: null,
              activeFileDataUrl: null
            })
          }
          void storeSetPref('workbench_lastActiveFilePath', nextActivePath)
          void get().refreshGitBaseline()
        }
        // loadFileTree 内部已刷新 Git 状态与工作区标签
        await get().loadFileTree()
        return true
      } else {
        set({ error: res.error || '重命名失败' })
        return false
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `重命名异常: ${msg}` })
      return false
    }
  },

  /**
   * 拖拽移动：将节点移入目标目录
   * - 目标目录已含同名节点 / 移入自身或后代目录 / 原地拖放 → 返回 false 或报错
   */
  moveNode: async (sourceRelativePath: string, targetDirRelative: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return false

    const normalized = targetDirRelative.replace(/\/+$/, '')
    const sourceName = sourceRelativePath.split('/').pop()
    if (!sourceName) return false

    // 已位于目标目录（原地拖放）
    const sourceParent = sourceRelativePath.includes('/')
      ? sourceRelativePath.slice(0, sourceRelativePath.lastIndexOf('/'))
      : ''
    if (sourceParent === normalized) return false
    // 禁止移入自身或其后代目录
    if (normalized === sourceRelativePath || normalized.startsWith(`${sourceRelativePath}/`)) {
      set({ error: '不能将文件夹移动到其自身内部' })
      return false
    }

    const newPath = normalized ? `${normalized}/${sourceName}` : sourceName
    return get().renameNode(sourceRelativePath, newPath)
  },

  /**
   * 多选拖拽：按顺序逐个移动，父目录先移则子项跳过。
   * 任一失败会保留已成功的部分并提示，避免整组操作静默丢失。
   */
  moveNodes: async (sourceRelativePaths: string[], targetDirRelative: string) => {
    const { workspacePath } = get()
    if (!workspacePath || !sourceRelativePaths.length) return false
    const ordered = [...sourceRelativePaths].sort((a, b) => a.length - b.length)
    const moved: string[] = []
    for (const source of ordered) {
      // 父目录已移动时，其子项路径已失效，跳过避免误报
      if (moved.some(parent => source.startsWith(`${parent}/`))) continue
      const ok = await get().moveNode(source, targetDirRelative)
      if (!ok) {
        if (moved.length) set({ error: `${moved.length} 项已移动，其余移动失败` })
        return false
      }
      moved.push(source)
    }
    return true
  },

  deleteNode: async (relativePath: string) => {
    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent,
      fileTree,
      fileSort
    } = get()
    if (!workspacePath) return false

    // 保留删除前的位置，用于在同目录中寻找下一个或上一个文件。
    const deletedPaths = [relativePath]
    const hitsActive = !!activeFilePath && isDeletedPath(activeFilePath, deletedPaths)
    const nextFilePath = hitsActive && activeFilePath
      ? pickAdjacentFileInDirectory(flattenSortedFiles(fileTree, fileSort), activeFilePath, deletedPaths)
      : null
    const previousTree = fileTree
    const activeSnapshot = {
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent
    }

    // 乐观移除：弹窗关闭后节点立即消失，磁盘删除在后台完成
    propagateRepoPatch({ fileTree: removeTreePaths(fileTree, deletedPaths) })
    if (hitsActive) {
      set({
        activeFilePath: null,
        activeTabPath: null,
        activeFileContent: '',
        activeFileCategory: null,
        activeFileDataUrl: null,
        activeFileUrl: null,
        activeFileMime: null,
        activeFileSize: null,
        activeFileOversized: false,
        isDirty: false,
        saveStatus: 'saved',
        conflictDiskContent: null
      })
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      void storeDeletePref('workbench_lastActiveFilePath')
    }

    try {
      const res = await window.api.workbench.deleteNode(workspacePath, relativePath)
      if (get().workspacePath !== workspacePath) return res.success
      if (res.success) {
        const remainingTabs = get().openTabs.filter((t) => !isUnderAnyPath(t.path, deletedPaths))
        const nextMru = get().mruTabOrder.filter((p) => !isUnderAnyPath(p, deletedPaths))
        const nextClosed = get().closedTabHistory.filter((p) => !isUnderAnyPath(p, deletedPaths))
        set({
          openTabs: remainingTabs,
          mruTabOrder: nextMru,
          closedTabHistory: nextClosed
        })
        await get().loadFileTree()
        await finishDeletedTabSelection(workspacePath, hitsActive, nextFilePath)
        return true
      } else {
        propagateRepoPatch({ fileTree: previousTree })
        if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
          restoreActiveFileState(activeSnapshot)
        }
        set({ error: res.error || '删除失败' })
        return false
      }
    } catch (err) {
      if (get().workspacePath !== workspacePath) return false
      const msg = err instanceof Error ? err.message : String(err)
      propagateRepoPatch({ fileTree: previousTree })
      if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
        restoreActiveFileState(activeSnapshot)
      }
      set({ error: `删除操作异常: ${msg}` })
      return false
    }
  },

  /**
   * 把一条 AI 回复追加到当前打开的 Markdown 文件末尾并落盘。
   * 边界校验：仅接受 activeFileCategory === 'markdown'（.md/.markdown）。
   *
   * wysiwyg 模式：派发 workbench:insert-reply 事件，
   * 由 MarkdownSyncPlugin 在光标上次停留处以「待确认高亮」插入（✓采纳/✗撤回）。
   * source 模式：富文本内核未挂载，直接在末尾追加正文并落盘（无确认交互）。
   */
  insertReplyIntoActiveMarkdown: async (
    replyMd: string,
    meta?: { conversationUrl?: string; platformId?: string }
  ) => {
    const { activeFilePath, activeFileCategory, editorMode } = get()
    const fail = (error: string): { success: boolean; error: string } => {
      set({ error })
      return { success: false, error }
    }
    if (!activeFilePath) return fail('请先在左侧打开一个 Markdown 文件')
    const ext = `.${(activeFilePath.split('.').pop() || '').toLowerCase()}`
    if (activeFileCategory !== 'markdown' || !MARKDOWN_EXTENSIONS.has(ext)) {
      return fail('当前文件不是 Markdown')
    }
    const md = (replyMd || '').trim()
    if (!md) return fail('回复内容为空')

    // 先落盘清 dirty，避免防抖回写覆盖本次插入
    get().flushActiveEditorSync()
    if (get().isDirty) {
      const saved = await get().saveActiveFile()
      if (!saved.saved) return fail('当前文件保存未完成')
    }

    if (editorMode === 'wysiwyg') {
      // 交给富文本内核在光标处待确认插入；正文由内核回写。
      // 同时带上会话元数据，插入回写时才能补 source_kind，避免变成普通 Markdown。
      const platform =
        useAppStore.getState().models.find(model => model.id === meta?.platformId)?.name ??
        meta?.platformId ??
        ''
      window.dispatchEvent(
        new CustomEvent('workbench:insert-reply', {
          detail: { replyMd: md, conversationUrl: meta?.conversationUrl, platform, paneId: get().paneId }
        })
      )
      return { success: true }
    }

    // source 模式：直接末尾追加并落盘
    const cur = get().activeFileContent
    const prefix = cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n` : ''
    const platform =
      useAppStore.getState().models.find(model => model.id === meta?.platformId)?.name ??
      meta?.platformId ??
      ''
    const upserted = upsertConversationFrontmatter(`${prefix}---\n\n${md}\n`, {
      url: meta?.conversationUrl,
      platform
    })
    if (upserted.conflict.length) {
      set({ error: '当前文档已有来源属性，已保留原值，未自动关联本次来源' })
    }
    const next = upserted.content
    set({ activeFileContent: next, isDirty: true })
    const saved = await get().saveActiveFile()
    return saved.saved ? { success: true } : fail('写入文件失败')
  },

  /**
   * 把一条 AI 回复另存为工作区里的新 Markdown 文件并打开。
   * 文件名 = 对话名（meta.title），重名自动加 -2/-3 序号；
   * 无标题时回退 <平台>-<时间戳>.md。落到当前文件同目录或根目录。
   */
  saveReplyAsNewMarkdown: async (
    replyMd: string,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => {
    const { workspacePath, activeFilePath, fileTree } = get()
    const fail = (error: string): { success: boolean; error: string } => {
      set({ error })
      return { success: false, error }
    }
    if (!workspacePath) return fail('请先打开一个工作区')
    const md = (replyMd || '').trim()
    if (!md) return fail('回复内容为空')

    // 单条回复只是会话中的一段摘录，不是整段会话快照：标成普通文档，
    // 保留来源便于回看，但不参与会话去重、原文标注和会话库统计。
    const content = `${buildReplyExcerptFrontmatter({
      url: meta.conversationUrl,
      platform:
        useAppStore.getState().models.find(model => model.id === meta.platformId)?.name ??
        meta.platformId
    })}${md}\n`

    const dir = activeFilePath && activeFilePath.includes('/')
      ? activeFilePath.slice(0, activeFilePath.lastIndexOf('/'))
      : ''

    // 主名：对话名清洗；无标题回退 平台-时间戳
    const rawTitle = (meta.title || '').trim()
    let base = rawTitle.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
    if (!base) {
      const now = new Date()
      const pad = (n: number): string => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      base = `${(meta.platformId || 'ai').replace(/[\\/:*?"<>|]/g, '')}-${stamp}`
    }
    if (base.length > 60) base = base.slice(0, 60)

    // 收集目标目录下已有文件名用于查重
    const siblings = new Set<string>()
    const collect = (nodes: WorkbenchFileNode[]): void => {
      for (const n of nodes) {
        if (n.isDirectory) {
          if (n.path === dir && n.children) collect(n.children)
          else if (n.children && dir.startsWith(n.path)) collect(n.children)
        } else if (n.path.split('/').slice(0, -1).join('/') === dir) {
          siblings.add(n.name)
        }
      }
    }
    collect(fileTree)

    let fileName = `${base}.md`
    let i = 2
    while (siblings.has(fileName)) {
      fileName = `${base}-${i}.md`
      i++
    }

    const relPath = await get().createFile(dir, fileName)
    if (!relPath) return fail(get().error || '创建文件失败')
    const res = await window.api.workbench.writeFile(workspacePath, relPath, content)
    if (!res.success) return fail(res.error || '写入文件失败')
    // createFile 已 openFile，同步最新内容与保存态
    set({ activeFileContent: content, isDirty: false, saveStatus: 'saved' })
    await get().loadFileTree()
    return { success: true, filePath: relPath }
  },

  /**
   * Gemini Canvas 直取报告落盘：先用空文档占位拿到最终文件名，
   * 再按「文档同级 assets/<文档名>/」归档插图 HTML 与 Base64 解码图片，
   * 最后一次性写回完整 Markdown——避免大段 Base64/HTML 先进正文再二次改写。
   */
  saveGeminiCanvasAsNewMarkdown: async (
    extracted: GeminiCanvasExtractedData,
    meta: { platformId: string; title?: string; conversationUrl?: string }
  ) => {
    const { workspacePath, activeFilePath, fileTree } = get()
    const fail = (error: string): { success: boolean; error: string } => {
      set({ error })
      return { success: false, error }
    }
    if (!workspacePath) return fail('请先打开一个工作区')
    if (!extracted?.reportHtml) return fail('Canvas 抓取内容为空')

    const dir = activeFilePath && activeFilePath.includes('/')
      ? activeFilePath.slice(0, activeFilePath.lastIndexOf('/'))
      : ''

    const rawTitle = (meta.title || extracted.canvasTitle || '').trim()
    let base = rawTitle.replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
    if (!base) {
      const now = new Date()
      const pad = (n: number): string => String(n).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      base = `${(meta.platformId || 'gemini').replace(/[\\/:*?"<>|]/g, '')}-${stamp}`
    }
    if (base.length > 60) base = base.slice(0, 60)

    const siblings = new Set<string>()
    const collect = (nodes: WorkbenchFileNode[]): void => {
      for (const n of nodes) {
        if (n.isDirectory) {
          if (n.path === dir && n.children) collect(n.children)
          else if (n.children && dir.startsWith(n.path)) collect(n.children)
        } else if (n.path.split('/').slice(0, -1).join('/') === dir) {
          siblings.add(n.name)
        }
      }
    }
    collect(fileTree)

    let fileName = `${base}.md`
    let i = 2
    while (siblings.has(fileName)) {
      fileName = `${base}-${i}.md`
      i++
    }

    const relPath = await get().createFile(dir, fileName)
    if (!relPath) return fail(get().error || '创建文件失败')

    // 资产物理位置是 <文档目录>/assets/<文档名>/：
    // writeTextFile 走工作区根相对路径需带上文档目录前缀；
    // Obsidian 嵌入双链目标同为工作区根相对路径；
    // 标准 Markdown 图片路径相对文档本身，不带目录前缀。
    const ioAssetsPrefix = dir ? `${dir}/assets/${fileName}` : `assets/${fileName}`
    const docAssetsPrefix = `assets/${fileName}`
    const figureAssets = await materializeCanvasFigures(extracted.figures, ioAssetsPrefix, {
      saveImage: (payload) =>
        window.api.workbench.saveImage(workspacePath, relPath, payload).then((res) => ({
          success: res.success,
          data: res.data ? { relativePath: res.data.relativePath } : undefined,
          error: res.error
        })),
      writeTextFile: (relativePath, content) =>
        window.api.workbench.writeFile(workspacePath, relativePath, content)
    })

    const { markdown } = assembleCanvasMarkdown(extracted, figureAssets, {
      wikiPrefix: ioAssetsPrefix,
      docPrefix: docAssetsPrefix
    })
    const content = `${buildReplyExcerptFrontmatter({
      url: meta.conversationUrl || extracted.pageUrl,
      platform:
        useAppStore.getState().models.find(model => model.id === meta.platformId)?.name ??
        meta.platformId
    })}${markdown}\n`

    const res = await window.api.workbench.writeFile(workspacePath, relPath, content)
    if (!res.success) return fail(res.error || '写入文件失败')
    set({ activeFileContent: content, isDirty: false, saveStatus: 'saved' })
    await get().loadFileTree()
    return { success: true, filePath: relPath }
  },

  revealFile: async (relativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return
    try {
      await window.api.workbench.revealFile(workspacePath, relativePath)
    } catch (err) {
      console.error('[workbenchStore] revealFile failed:', err)
    }
  },

  // 「在文件树中显示」（图片定位等）：纯渲染层协作，不产生任何 I/O——写入一次性消费态，
  // 由本 pane 的文件树消费：展开侧栏与祖先目录、切出搜索/标注模式、滚动并闪烁目标行。
  // store 按 pane 路由天然隔离，多 pane（含同 vault 双开）互不干扰。
  revealInFileTree: (relativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath || !relativePath) return
    set({ pendingTreeReveal: { path: relativePath, requestedAt: Date.now() } })
  },

  openInSystem: async (relativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return
    try {
      const res = await window.api.workbench.openInSystem(workspacePath, relativePath)
      if (!res.success && res.error) {
        set({ error: `使用系统默认程序打开失败: ${res.error}` })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `系统打开异常: ${msg}` })
    }
  },

  findUnreferencedImages: async (documentRelativePath: string) => {
    const { workspacePath } = get()
    if (!workspacePath) return null
    try {
      const res = await window.api.workbench.findUnreferencedImages(workspacePath, documentRelativePath)
      return res.success && res.data ? res.data : null
    } catch {
      return null
    }
  },

  findWorkspaceUnreferencedImages: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return null
    // 扫描前先把当前编辑中的改动落盘，避免刚粘贴的图片被误判为未引用
    get().flushActiveEditorSync()
    if (get().isDirty) {
      const result = await get().saveActiveFile()
      if (!result.saved) {
        set({ error: '请先保存当前文件再扫描未引用图片' })
        return null
      }
    }
    try {
      const res = await window.api.workbench.findWorkspaceUnreferencedImages(workspacePath)
      if (!res.success) {
        if (res.error) set({ error: res.error })
        return null
      }
      return res.data ?? null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `扫描未引用图片失败: ${msg}` })
      return null
    }
  },

  /**
   * 批量删除（移至回收站）。
   * 确认后节点立即从树里消失，磁盘删除结束后重扫文件树并更新标签。
   * 失败项回滚到树里并提示，避免界面与磁盘长期不一致。
   */
  deleteNodes: async (relativePaths: string[]) => {
    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent,
      fileTree,
      fileSort
    } = get()
    if (!workspacePath || !relativePaths.length) return false

    // 父目录已选中时其子项必然一并删除，去掉冗余目标减少一次 IPC 往返
    const targets = relativePaths.filter(
      p => !relativePaths.some(other => other !== p && p.startsWith(`${other}/`))
    )
    if (!targets.length) return false

    const hitsActive = !!activeFilePath && isDeletedPath(activeFilePath, targets)
    const previousTree = fileTree
    const activeSnapshot = {
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent
    }
    /** 整体失败时把编辑器连同树一起还原，避免内容消失但文件还在磁盘上 */
    const restoreOnFailure = (): void => {
      propagateRepoPatch({ fileTree: previousTree })
      if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
        restoreActiveFileState(activeSnapshot)
      }
    }

    // 乐观移除：先让界面响应，再等磁盘结果
    propagateRepoPatch({ fileTree: removeTreePaths(fileTree, targets) })
    if (hitsActive) {
      set({
        activeFilePath: null,
        activeTabPath: null,
        activeFileContent: '',
        activeFileCategory: null,
        activeFileDataUrl: null,
        activeFileUrl: null,
        activeFileMime: null,
        activeFileSize: null,
        activeFileOversized: false,
        isDirty: false,
        saveStatus: 'saved',
        conflictDiskContent: null
      })
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      void storeDeletePref('workbench_lastActiveFilePath')
    }

    try {
      const res = await window.api.workbench.deleteNodes(workspacePath, targets)
      if (get().workspacePath !== workspacePath) return res.success && res.data?.failed.length === 0
      if (!res.success || !res.data) {
        restoreOnFailure()
        set({ error: res.error || '删除失败' })
        return false
      }

      const failedPaths = res.data.failed.map(item => item.path)
      if (failedPaths.length) {
        // 失败项还在磁盘上，先放回树里；随后重扫以磁盘为准收敛。
        // 当前文件只在删除失败时才恢复，否则它已进回收站，恢复会指向不存在的文件。
        propagateRepoPatch({ fileTree: previousTree })
        if (hitsActive && activeFilePath && isDeletedPath(activeFilePath, failedPaths)) {
          restoreOnFailure()
        }
      }

      const deletedSuccessful = targets.filter((t) => !failedPaths.includes(t))
      if (deletedSuccessful.length) {
        const remainingTabs = get().openTabs.filter((t) => !isUnderAnyPath(t.path, deletedSuccessful))
        const nextMru = get().mruTabOrder.filter((p) => !isUnderAnyPath(p, deletedSuccessful))
        const nextClosed = get().closedTabHistory.filter((p) => !isUnderAnyPath(p, deletedSuccessful))
        set({
          openTabs: remainingTabs,
          mruTabOrder: nextMru,
          closedTabHistory: nextClosed
        })
      }

      await get().loadFileTree()
      const deletedActive = !!activeFilePath && isDeletedPath(activeFilePath, deletedSuccessful)
      const nextFilePath = deletedActive
        ? pickAdjacentFileInDirectory(flattenSortedFiles(fileTree, fileSort), activeFilePath, deletedSuccessful)
        : null
      await finishDeletedTabSelection(workspacePath, deletedActive, nextFilePath)
      if (failedPaths.length && get().workspacePath === workspacePath) {
        const first = res.data.failed[0]
        set({ error: `${failedPaths.length} 项删除失败（${first.path}: ${first.error}）` })
      }
      return failedPaths.length === 0
    } catch (err) {
      if (get().workspacePath !== workspacePath) return false
      const msg = err instanceof Error ? err.message : String(err)
      restoreOnFailure()
      set({ error: `删除操作异常: ${msg}` })
      return false
    }
  },

  /**
   * 外部文件/文件夹导入（拖入或粘贴）：复制进目标目录并重载文件树
   * 返回逐项结果；整体失败（IPC 异常等）返回 null
   */
  importExternalItems: async (targetDirRelative: string, sourceAbsolutePaths: string[]) => {
    const { workspacePath } = get()
    if (!workspacePath || !sourceAbsolutePaths.length) return null
    try {
      const res = await window.api.workbench.importExternalPaths(workspacePath, targetDirRelative, sourceAbsolutePaths)
      if (res.success && res.data) {
        await get().loadFileTree()
        if (res.data.failed.length > 0) {
          const first = res.data.failed[0]
          set({ error: `${res.data.failed.length} 项导入失败（${first.path}: ${first.error}）` })
        }
        return res.data
      }
      set({ error: res.error || '导入失败' })
      return null
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `导入异常: ${msg}` })
      return null
    }
  },

  /**
   * 剪切粘贴外部文件进工作区（移动语义）：
   * - 工作区内的源改走 moveNode（rename 路径），保留 assets 目录/导图绑定/标注与标签页的全部联动
   * - 工作区外的源走 moveExternalPaths（同盘 rename、跨盘复制后删除）
   */
  moveExternalItems: async (targetDirRelative: string, sourceAbsolutePaths: string[], expectedClipboardPaths?: string[]) => {
    const { workspacePath } = get()
    if (!workspacePath || !sourceAbsolutePaths.length) return null
    const normalizedRoot = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const rootPrefix = `${normalizedRoot}/`
    const internal: string[] = []
    const external: string[] = []
    for (const abs of sourceAbsolutePaths) {
      const posix = abs.replace(/\\/g, '/').toLowerCase()
      if (posix.startsWith(rootPrefix)) {
        internal.push(abs)
      } else {
        external.push(abs)
      }
    }
    const moved: string[] = []
    const failed: { path: string; error: string }[] = []
    // 工作区内的源：逐个 rename 移动，跳过原地剪切粘贴（原地移动为无操作）
    for (const abs of internal) {
      const posixOriginal = abs.replace(/\\/g, '/')
      const rel = posixOriginal.slice(normalizedRoot.length + 1)
      const idx = rel.lastIndexOf('/')
      const parent = idx === -1 ? '' : rel.slice(0, idx)
      // Windows 大小写不敏感：比较前统一小写，避免剪贴板路径与工作区大小写错配导致原地改名
      if (parent.toLowerCase() === targetDirRelative.toLowerCase()) continue
      const relKey = rel.toLowerCase()
      const targetKey = targetDirRelative.toLowerCase()
      if (targetKey === relKey || targetKey.startsWith(`${relKey}/`)) {
        failed.push({ path: abs, error: '不能将文件夹移动到其自身内部' })
        continue
      }
      const ok = await get().moveNode(rel, targetDirRelative)
      if (ok) {
        const name = rel.split('/').pop() ?? ''
        moved.push(targetDirRelative ? `${targetDirRelative}/${name}` : name)
      } else {
        failed.push({ path: abs, error: get().error || '移动失败' })
      }
    }
    // 工作区外的源：走主进程移动（复制后删除兜底）
    if (external.length) {
      try {
        const res = await window.api.workbench.moveExternalPaths(workspacePath, targetDirRelative, external)
        if (res.success && res.data) {
          moved.push(...res.data.moved)
          failed.push(...res.data.failed)
        } else {
          failed.push(...external.map((p) => ({ path: p, error: res.error || '移动失败' })))
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        failed.push(...external.map((p) => ({ path: p, error: `移动异常: ${msg}` })))
      }
    }
    await get().loadFileTree()
    if (failed.length > 0) {
      const first = failed[0]
      set({ error: `${failed.length} 项移动失败（${first.path}: ${first.error}）` })
    } else if (moved.length && expectedClipboardPaths?.length) {
      // 与资源管理器一致：全部移动成功后清空剪贴板剪切态，防止对失效路径重复执行移动。
      // 仅当剪贴板内容未被覆盖（与预期路径一致）时清，内部/外部移动统一在此收尾。
      void window.api.workbench.clearClipboardFileDrop(expectedClipboardPaths)
    }
    return { moved, failed }
  },

  /**
   * 跨工作区移动：把节点搬到另一个工作区根目录。
   * 当前文档在移动范围内时先落盘，移动成功后清理编辑状态，避免脏内容丢失。
   */
  moveToWorkspace: async (targetWorkspaceRoot: string, relativePaths: string[]) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath || !targetWorkspaceRoot || !relativePaths.length) return null
    const hitsActive = !!activeFilePath && relativePaths.some(p =>
      activeFilePath === p || activeFilePath.startsWith(`${p}/`))
    if (hitsActive) {
      get().flushActiveEditorSync()
      if (get().isDirty) {
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          set({ error: '当前文件保存未完成，无法移动到其他工作区' })
          return null
        }
      }
    }
    try {
      const res = await window.api.workbench.moveToWorkspace(workspacePath, targetWorkspaceRoot, relativePaths)
      if (!res.success || !res.data) {
        set({ error: res.error || '移动到其他工作区失败' })
        return null
      }
      if (hitsActive) {
        set({
          activeFilePath: null,
          activeTabPath: null,
          activeFileContent: '',
          activeFileCategory: null,
          activeFileDataUrl: null,
          activeFileUrl: null,
          activeFileMime: null,
          activeFileSize: null,
          activeFileOversized: false,
          activeAnnotationCount: 0,
          isDirty: false,
          saveStatus: 'saved',
          conflictDiskContent: null
        })
        set({
          gitBaselinePath: null,
          gitBaselineStatus: 'idle',
          gitBaselineSha: null,
          gitBaselineContent: null
        })
        void storeDeletePref('workbench_lastActiveFilePath')
      }
      if (res.data.moved.length) {
        const movedSources = res.data.moved.map((m) => m.source)
        const remainingTabs = get().openTabs.filter((t) => !isUnderAnyPath(t.path, movedSources))
        const nextMru = get().mruTabOrder.filter((p) => !isUnderAnyPath(p, movedSources))
        const nextClosed = get().closedTabHistory.filter((p) => !isUnderAnyPath(p, movedSources))
        set({
          openTabs: remainingTabs,
          mruTabOrder: nextMru,
          closedTabHistory: nextClosed
        })
        if (hitsActive) {
          const tabFallback = pickFallbackTabPath(remainingTabs, nextMru)
          if (tabFallback) {
            void get().activateTab(tabFallback)
          } else {
            persistWorkspaceTabs(workspacePath, remainingTabs, null)
          }
        } else {
          persistWorkspaceTabs(workspacePath, remainingTabs, get().activeTabPath)
        }
      }
      await get().loadFileTree()
      if (res.data.failed.length) {
        const first = res.data.failed[0]
        set({ error: `${res.data.failed.length} 项移动失败（${first.path}: ${first.error}）` })
      } else if (res.data.moved.length) {
        get().showNotice(res.data.moved.length > 1
          ? `已移动 ${res.data.moved.length} 项到其他工作区`
          : `已移动到其他工作区：${res.data.moved[0].target}`)
      }
      return res.data
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      set({ error: `移动异常: ${msg}` })
      return null
    }
  },

  /**
   * 外部文件系统变更回调（资源管理器/其他程序在工作区里增删移动文件）。
   * 1. 静默重扫文件树（不打 isLoadingTree 骨架，避免外部频繁变更时树闪烁）
   * 2. 当前激活文件若在磁盘上消失 → 清空编辑器（无脏写回风险）
   * 3. 文件仍存在且 mtime 变了 → 未编辑的干净文本自动重载；dirty 文档不动
   *    （用户编辑中不覆盖，等切换/手动刷新时读盘）
   */
  handleExternalFsChanged: async (workspaceRoot: string) => {
    const normalize = (p: string): string => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const currentWorkspace = get().workspacePath
    if (!currentWorkspace || normalize(workspaceRoot) !== normalize(currentWorkspace)) return

    if (externalFsInFlight) {
      externalFsPendingWorkspace = workspaceRoot
      return
    }

    externalFsInFlight = true
    const ownerRefresh = get().activeFileReadOnly ? null : Promise.withResolvers<void>()
    if (ownerRefresh) ownerRefreshes.set(paneId, ownerRefresh.promise)
    try {
      let targetRoot: string | null = workspaceRoot
      while (targetRoot) {
        externalFsPendingWorkspace = null
        const activeRoot = get().workspacePath
        if (!activeRoot || normalize(targetRoot) !== normalize(activeRoot)) break

        // 同仓库的其他面板会在读盘期间广播新树，改名比对必须保留本次刷新前的树。
        const previousTree = get().fileTree
        const writer = get().activeFileLeaseOwner
        const res = await window.api.workbench.readTree(activeRoot, {
          includeHidden: get().showHiddenFiles
        })
        if (!res.success || !res.data || get().workspacePath !== activeRoot) break

        // 外部改动（终端、其他编辑器）同样会改变 Git 状态与索引基准
        void get().refreshGitStatus()
        void get().refreshGitBaseline()

        const { tree: nextTree, refreshPaths } = mergeExpandedLazyNodes(
          get().fileTree,
          res.data,
          get().expandedFolderIds
        )
        propagateRepoPatch({ fileTree: nextTree })
        for (const dirPath of refreshPaths) {
          void get().loadDirectoryChildren(dirPath)
        }

        // 外部增删改会让双链快照缓存作废重扫；随文件树一起静默刷新
        void get().loadWorkspaceLinks()

        const reconciled = await reconcileMindmaps(activeRoot, nextTree)
        if (get().workspacePath !== activeRoot) break

        await reconcileActiveFileWithTree(activeRoot, previousTree, nextTree, reconciled?.relinks ?? [], {
          ownerRefresh: !ownerRefresh && writer ? ownerRefreshes.get(writer) : undefined
        })
        targetRoot = externalFsPendingWorkspace
      }
    } finally {
      if (ownerRefresh) {
        ownerRefresh.resolve()
        if (ownerRefreshes.get(paneId) === ownerRefresh.promise) ownerRefreshes.delete(paneId)
      }
      externalFsInFlight = false
    }
  },

  searchFiles: (query: string) => {
    const { workspacePath } = get()
    set({ searchQuery: query })

    if (!workspacePath || !query.trim()) {
      if (searchTimer) clearTimeout(searchTimer)
      set({ isSearching: false, searchResults: [] })
      return
    }

    const seq = ++currentSearchSeq
    set({ isSearching: true })

    if (searchTimer) clearTimeout(searchTimer)
    searchTimer = setTimeout(async () => {
      try {
        const res = await window.api.workbench.search(workspacePath, query.trim())
        if (seq !== currentSearchSeq) return // 已被后续请求替代
        if (res.success && res.data) {
          set({ searchResults: res.data, isSearching: false })
        } else {
          set({ searchResults: [], isSearching: false })
        }
      } catch (err) {
        if (seq !== currentSearchSeq) return
        console.error('[workbenchStore] searchFiles failed:', err)
        set({ searchResults: [], isSearching: false })
      }
    }, 300)
  },

  clearSearch: () => {
    if (searchTimer) clearTimeout(searchTimer)
    currentSearchSeq++
    set({ searchQuery: '', isSearching: false, searchResults: [] })
  },

  setLeftPaneWidth: (width: number, persist = true) => {
    const state = get()
    const winW = isLegacy ? state.viewportWidth : (typeof window === 'undefined' ? 1400 : window.innerWidth)
    const minLeft = state.leftPaneMinWidth
    const hasRight = state.sidebarOpen && kbSidebarHasPanels(state)
    const dockVisible = state.kbSecondary.order.length > 0
    const dual = kbSecondaryExpanded(state)
    const rightReserve = hasRight
      ? (dual ? KB_DUAL_PANE_MIN : KB_PRIMARY_WIDTH_MIN + (dockVisible ? KB_DOCK_WIDTH : 0))
      : 0
    const splitters = hasRight ? 10 : 5
    const maxLeftAllowed = Math.max(minLeft, winW - WORKBENCH_MIN_EDITOR_WIDTH - rightReserve - splitters)
    const clamped = Math.round(Math.max(minLeft, Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.min(maxLeftAllowed, width))))
    set({ leftPaneWidth: clamped })
    if (persist) {
      void storeSetPref('workbench_leftPaneWidth', clamped)
    }
    return clamped
  },

  setLeftPaneMinWidth: (minWidth: number) => {
    const resolvedMin = Math.max(
      WORKBENCH_BASE_MIN_LEFT_WIDTH,
      Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.ceil(minWidth))
    )
    const state = get()
    if (state.leftPaneMinWidth === resolvedMin && state.leftPaneWidth >= resolvedMin) {
      return
    }
    const nextState: Partial<WorkbenchStoreState> = { leftPaneMinWidth: resolvedMin }
    if (state.leftPaneWidth < resolvedMin) {
      nextState.leftPaneWidth = resolvedMin
    }
    set(nextState)
    reconcileNarrow('resize')
  },

  setRightPaneWidth: (width: number, persist = true) => {
    const state = get()
    const dockVisible = state.kbSecondary.order.length > 0
    const dual = kbSecondaryExpanded(state)
    const layout = computeWorkbenchLayout({
      windowWidth: state.viewportWidth,
      isLeftCollapsed: state.isLeftCollapsed,
      leftPaneWidth: state.leftPaneWidth,
      leftPaneMinWidth: state.leftPaneMinWidth,
      sidebarVisible: state.sidebarOpen,
      dockVisible,
      secondaryExpanded: dual,
      rightPaneWidth: state.rightPaneWidth,
      kbPrimaryWidth: state.kbPrimaryWidth
    })
    const clamped = clampRightPaneWidth(
      width,
      state.viewportWidth,
      layout.effectiveLeftWidth,
      state.isLeftCollapsed,
      dual
    )
    set({ rightPaneWidth: clamped })
    if (persist) {
      void storeSetPref('workbench_rightPaneWidth', clamped)
    }
    return clamped
  },

  syncViewportWidth: (width: number) => {
    const nextWidth = Math.max(0, Math.round(width))
    if (get().viewportWidth !== nextWidth) {
      set({ viewportWidth: nextWidth })
    }
    reconcileNarrow('resize')
  },

  toggleLeftCollapse: () => {
    const state = get()
    const next = !state.isLeftCollapsed
    if (!isLegacy) {
      // 自由组合文件面板沿用自有窄态自动收起逻辑，仅保持原有单面板约束
      const nextState: Partial<WorkbenchStoreState> = { isLeftCollapsed: next }
      if (!next) {
        const winW = typeof window === 'undefined' ? 1400 : window.innerWidth
        const minLeft = state.leftPaneMinWidth
        const hasRight = state.sidebarOpen && kbSidebarHasPanels(state)
        const rightReserve = hasRight ? RIGHT_PANE_MIN : 0
        const maxLeftAllowed = Math.max(minLeft, winW - WORKBENCH_MIN_EDITOR_WIDTH - rightReserve - 10)
        const clampedLeft = Math.max(minLeft, Math.min(WORKBENCH_MAX_LEFT_WIDTH, Math.min(maxLeftAllowed, state.leftPaneWidth)))
        if (clampedLeft !== state.leftPaneWidth) {
          nextState.leftPaneWidth = clampedLeft
          void storeSetPref('workbench_leftPaneWidth', clampedLeft)
        }
      }
      set(nextState)
      void storeSetPref('workbench_isLeftCollapsed', next)
      return
    }

    set({
      isLeftCollapsed: next,
      leftAutoCollapsed: false
    })
    void storeSetPref('workbench_isLeftCollapsed', next)
    reconcileNarrow(next ? 'left-closed' : 'left-opened')
  },

  toggleMarginNotes: () => {
    set(state => ({ showMarginNotes: !state.showMarginNotes }))
  },

  setPendingMindmapSelection: (selection) => set({ pendingMindmapSelection: selection }),

  ...createKbPanelActions(set, get, isLegacy, storeSetPref, reconcileNarrow),

  setEditorMode: (mode: EditorMode) => {
    if (get().editorMode !== mode) {
      get().flushActiveEditorSync()
    }
    // 硬上限以上文档固定源码模式：富文本整篇导入会卡死，且标注也无法安全映射。
    const size = get().activeFileSize ?? 0
    if (mode === 'wysiwyg' && size > WYSIWYG_HARD_LIMIT_BYTES) {
      set({ editorMode: 'source' })
      void storeSetPref('workbench_editorMode', 'source')
      return
    }
    set({ editorMode: mode })
    const activePath = get().activeFilePath
    if (activePath) {
      const nextTabs = get().openTabs.map((t) =>
        t.path === activePath ? { ...t, editorMode: mode } : t
      )
      set({ openTabs: nextTabs })
      persistWorkspaceTabs(get().workspacePath, nextTabs, activePath)
    }
    void storeSetPref('workbench_editorMode', mode)
  },

  setContentWidth: (width: WorkbenchContentWidth) => {
    set({ contentWidth: width })
    void storeSetPref('workbench_contentWidth', width)
  },

  setImageBackgroundTheme: (theme: ImageBackgroundTheme) => {
    set({ imageBackgroundTheme: theme })
    void storeSetPref('workbench_imageBackgroundTheme', theme)
  },

  setMarkdownBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ markdownBackgroundTheme: theme })
    void storeSetPref('workbench_markdownBgTheme', theme)
  },

  setPdfBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ pdfBackgroundTheme: theme })
    void storeSetPref('workbench_pdfBgTheme', theme)
  },

  setDocxBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ docxBackgroundTheme: theme })
    void storeSetPref('workbench_docxBgTheme', theme)
  },

  setPptxBackgroundTheme: (theme: ReaderBackgroundTheme) => {
    set({ pptxBackgroundTheme: theme })
    void storeSetPref('workbench_pptxBgTheme', theme)
  },

  clearError: () => set({ error: null }),

  showNotice: (message) => {
    set({ notice: { message } })
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = setTimeout(() => set({ notice: null }), 3000)
  },

  clearNotice: () => {
    if (noticeTimer) clearTimeout(noticeTimer)
    noticeTimer = null
    set({ notice: null })
  },

  setDraggingNodes: (nodes) => set({ draggingNodes: nodes }),

  confirmMindmapDeletions: async (targets) => {
    const { workspacePath } = get()
    set({ pendingMindmapDeletions: null })
    if (!workspacePath || !targets.length) return
    try {
      const index: Array<{ path: string; size?: number; mtime?: number }> = []
      collectFileIndex(get().fileTree, index)
      await window.api.workbench.reconcileMindmaps(workspacePath, index, {
        force: true,
        targets: targets.map(t => ({ conversationId: t.conversationId }))
      })
    } catch {
      // 删除失败保留现状，等下次对账再判
    }
  },

  refreshGitStatus: async (options) => {
    const { workspacePath } = get()
    const gl = gitLocks()
    if (!workspacePath) {
      gl.gitStatusPending = false
      set({ gitStatus: null, isGitLoading: false })
      return
    }
    // 已有请求在途时只记一次待刷新，等它结束后再取最新状态。
    // 文件监听、自动保存和聚焦会密集触发；若每个请求都排队，Git 读盘会持续数秒，
    // 刷新按钮看起来一直在转，结果也可能滞后。
    if (gl.gitStatusInFlight) {
      gl.gitStatusPending = true
      return
    }
    // 后台触发（保存、文件监听、聚焦）不切换加载态，避免图标反复闪；
    // 首次读取或用户手动刷新才显示 loading。
    const showLoading = options?.showLoading ?? !get().gitStatus
    if (showLoading) set({ isGitLoading: true })
    // 工作台未显示时不必读盘；重新可见时由聚焦事件补一次刷新
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (showLoading) set({ isGitLoading: false })
      return
    }

    // 主进程内部按工作区串行执行 Git 命令，这里只丢弃过期结果：
    // 连续触发时以最后一次请求为准，避免旧状态覆盖新状态。
    gl.gitStatusInFlight = true
    const seq = ++gitStatusSeq
    gl.lastGitRefreshAt = Date.now()
    try {
      do {
        gl.gitStatusPending = false
        gl.lastGitRefreshAt = Date.now()
        const res = await window.api.workbench.gitStatus(workspacePath)
        // 请求期间切换了工作区：丢弃过期结果，避免把上一个仓库的状态显示到新工作区
        if (get().workspacePath !== workspacePath || seq !== gitStatusSeq) break
        if (res.success && res.data) {
          propagateRepoPatch({ gitStatus: res.data })
        }
      } while (gl.gitStatusPending)
    } catch {
      // 读取失败保留上一次状态，只结束加载态
    } finally {
      gl.gitStatusInFlight = false
      if (get().workspacePath === workspacePath && seq === gitStatusSeq) {
        set({ isGitLoading: false })
      } else if (gl.gitStatusPending) {
        // 旧请求结束前新工作区的刷新被合并进来了，不能随旧请求一起丢掉
        gl.gitStatusPending = false
        void get().refreshGitStatus()
      }
    }
  },

  /**
   * 拉取当前活动文件的 Git Index 基准内容（支持 in-flight 合并与 knownBlobSha 短路）。
   * 仅保留单份缓存：非文本/未跟踪/超大/非仓库统一置空，
   * 切换工作区或文件后由 openFile / 清理逻辑重新触发。
   */
  refreshGitBaseline: async () => {
    const isTextCategory = (category: WorkbenchFileCategory | null): boolean =>
      category === 'markdown' || category === 'code' || category === 'text'

    const { workspacePath, activeFilePath, activeFileCategory } = get()
    if (!workspacePath || !activeFilePath || !isTextCategory(activeFileCategory)) {
      ++gitBaselineSeq
      gitBaselinePending = false
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      return
    }

    if (gitBaselinePromise) {
      gitBaselinePending = true
      if (get().gitBaselinePath !== activeFilePath) {
        set({
          gitBaselinePath: activeFilePath,
          gitBaselineStatus: 'loading',
          gitBaselineSha: null,
          gitBaselineContent: null
        })
      }
      return gitBaselinePromise
    }

    const seq = ++gitBaselineSeq
    const run = (async () => {
      try {
        do {
          gitBaselinePending = false
          const state = get()
          const targetWorkspace = state.workspacePath
          const targetPath = state.activeFilePath
          const targetCategory = state.activeFileCategory
          if (!targetWorkspace || !targetPath || !isTextCategory(targetCategory)) {
            if (seq === gitBaselineSeq) {
              set({
                gitBaselinePath: null,
                gitBaselineStatus: 'idle',
                gitBaselineSha: null,
                gitBaselineContent: null
              })
            }
            break
          }

          const hasReusableCache =
            state.gitBaselinePath === targetPath &&
            !!state.gitBaselineSha &&
            ((state.gitBaselineStatus === 'ok' && typeof state.gitBaselineContent === 'string') ||
              state.gitBaselineStatus === 'binary' ||
              state.gitBaselineStatus === 'too-large')

          const knownBlobSha = hasReusableCache ? (state.gitBaselineSha ?? undefined) : undefined
          if (!hasReusableCache) {
            set({
              gitBaselineStatus: 'loading',
              gitBaselinePath: targetPath,
              gitBaselineSha: null,
              gitBaselineContent: null
            })
          }

          try {
            const res = await window.api.workbench.gitBaseline(targetWorkspace, targetPath, knownBlobSha)
            // 请求期间已切走工作区或文件：丢弃过期结果，若后续有 pending 会由循环补拉
            if (seq !== gitBaselineSeq || get().workspacePath !== targetWorkspace || get().activeFilePath !== targetPath) {
              continue
            }
            if (!res.success || !res.data) {
              set({ gitBaselinePath: targetPath, gitBaselineStatus: 'error', gitBaselineSha: null, gitBaselineContent: null })
              continue
            }
            const data = res.data
            if (data.status === 'unchanged') {
              // SHA 一致且本地仍持有有效基线：保持现有 gitBaselineContent / gitBaselineStatus / gitBaselineSha 不变
              continue
            }
            if (data.status === 'ok' && typeof data.content === 'string') {
              // 与磁盘保存内容一致归一化：基准 CRLF→LF，避免与编辑器文本产生纯换行差异
              const content = data.content.replace(/\r\n?/g, '\n')
              set({
                gitBaselinePath: targetPath,
                gitBaselineStatus: 'ok',
                gitBaselineSha: data.blobSha ?? null,
                gitBaselineContent: content
              })
            } else {
              set({
                gitBaselinePath: targetPath,
                gitBaselineStatus: data.status,
                gitBaselineSha: data.blobSha ?? null,
                gitBaselineContent: null
              })
            }
          } catch {
            if (seq === gitBaselineSeq && get().workspacePath === targetWorkspace && get().activeFilePath === targetPath) {
              set({ gitBaselinePath: targetPath, gitBaselineStatus: 'error', gitBaselineSha: null, gitBaselineContent: null })
            }
          }
        } while (gitBaselinePending)
      } finally {
        gitBaselinePromise = null
      }
    })()

    gitBaselinePromise = run
    return run
  },

  /**
   * 提交前先落盘当前编辑内容：否则自动保存会在提交后用旧内容覆盖，出现“提交了但文件又变脏”。
   * 只提交工作区范围，未暂存的改动会一并纳入，与界面上“全部改动”的表述一致。
   */
  gitCommit: async (title, body, allowLargeFiles) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      get().flushActiveEditorSync()
      if (get().isDirty) {
        const saved = await get().saveActiveFile()
        if (!saved.saved) return { success: false, failure: 'failed', error: '当前文件保存失败，未提交' }
      }
      const res = await window.api.workbench.gitCommit(workspacePath, title, body, allowLargeFiles)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '提交失败' }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      if (result.success) {
        get().clearGitNotice()
      } else {
        get().setGitNotice({ tone: 'error', message: result.error || '提交失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitPull: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitPull(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '拉取失败' }
      if (result.success) {
        // 远程改动可能重命名/删除了当前打开的文档，单次扫树后按磁盘状态对齐编辑器（不重复调 handleExternalFsChanged 二次扫盘）
        const previousTree = get().fileTree
        await get().loadFileTree({ skipGitStatus: true })
        await reconcileActiveFileWithTree(workspacePath, previousTree, get().fileTree, lastLoadTreeRelinks, { skipBaselineRefresh: true })
      }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      get().setGitNotice(
        result.success
          ? { tone: 'success', message: result.hint ?? '已拉取远程改动' }
          : { tone: 'warning', message: result.hint ? `${result.error}：${result.hint}` : result.error || '拉取失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitMergeUpstream: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitMergeUpstream(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '合并失败' }
      if (result.success) {
        const previousTree = get().fileTree
        await get().loadFileTree({ skipGitStatus: true })
        await reconcileActiveFileWithTree(workspacePath, previousTree, get().fileTree, lastLoadTreeRelinks, { skipBaselineRefresh: true })
      }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      get().setGitNotice(
        result.success
          ? { tone: 'success', message: '已合并远程改动' }
          : { tone: 'warning', message: result.hint ? `${result.error}：${result.hint}` : result.error || '合并失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitAbortMerge: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitAbortMerge(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '撤销失败' }
      if (result.success) {
        const previousTree = get().fileTree
        await get().loadFileTree({ skipGitStatus: true })
        await reconcileActiveFileWithTree(workspacePath, previousTree, get().fileTree, lastLoadTreeRelinks, { skipBaselineRefresh: true })
      }
      await get().refreshGitStatus()
      if (result.success) await get().refreshGitBaseline()
      get().setGitNotice(
        result.success
          ? { tone: 'info', message: '已撤销本次合并，文件回到操作前状态' }
          : { tone: 'error', message: result.error || '撤销失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitPush: async (setUpstream) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    const operationId = crypto.randomUUID()
    const isCurrentWorkspace = (): boolean => get().workspacePath === workspacePath
    set({ isGitBusy: true, gitNotice: null, gitPushProgress: { stage: 'preparing' } })
    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = window.api.workbench.onGitPushProgress?.((event) => {
        if (event.operationId === operationId && event.workspaceRoot === workspacePath && isCurrentWorkspace()) {
          set({ gitPushProgress: { stage: event.stage, percent: event.percent } })
        }
      })
      get().flushActiveEditorSync()
      if (get().isDirty) {
        const saved = await get().saveActiveFile()
        if (!saved.saved) {
          if (isCurrentWorkspace()) get().setGitNotice({ tone: 'warning', message: '当前文件保存失败，未推送' })
          return { success: false, failure: 'failed', error: '当前文件保存失败，未推送' }
        }
      }
      const res = await window.api.workbench.gitPush(workspacePath, setUpstream, operationId)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '推送失败' }
      if (!isCurrentWorkspace()) return result
      set({ gitPushProgress: { stage: 'confirming' } })
      await get().refreshGitStatus()
      if (!isCurrentWorkspace()) return result
      get().setGitNotice(
        result.success
          ? { tone: 'success', message: result.hint ?? '已推送到远程' }
          : { tone: 'warning', message: result.hint ? `${result.error}：${result.hint}` : result.error || '推送失败' }
      )
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (isCurrentWorkspace()) get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      unsubscribe?.()
      set({ isGitBusy: false, gitPushProgress: null })
    }
  },

  gitInit: async () => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitInit(workspacePath)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '初始化失败' }
      await get().refreshGitStatus()
      if (result.success) {
        get().clearGitNotice()
      } else {
        get().setGitNotice({ tone: 'error', message: result.error || '初始化失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitSetRemote: async (url, name) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitSetRemote(workspacePath, url, name)
      const result = res.success && res.data ? res.data : { success: false, failure: 'failed' as const, error: res.error || '保存远程地址失败' }
      await get().refreshGitStatus()
      if (!result.success) {
        get().setGitNotice({ tone: 'error', message: result.error || '保存远程地址失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitDiscardFile: async (change) => {
    const { workspacePath, activeFilePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      // 若当前编辑器正打开目标文件，先刷清编辑器增量缓冲并取消自动保存定时器，
      // 防止撤回磁盘内容后几百毫秒被残留的自动保存写回旧文本。
      if (activeFilePath === change.path) {
        get().flushActiveEditorSync()
        if (autoSaveTimer) {
          clearTimeout(autoSaveTimer)
          autoSaveTimer = null
        }
      }

      const res = await window.api.workbench.gitDiscardFile(workspacePath, change)
      const result =
        res.success && res.data
          ? res.data
          : { success: false, failure: 'failed' as const, error: res.error || '撤回修改失败' }

      if (!result.success) {
        get().setGitNotice({ tone: 'error', message: result.error || '撤回修改失败' })
        return result
      }

      await get().loadFileTree({ skipGitStatus: true })

      const currentActive = get().activeFilePath
      const reloadPath =
        currentActive === change.path
          ? change.path
          : change.oldPath && currentActive === change.oldPath
            ? change.oldPath
            : null

      if (reloadPath) {
        let reloaded = false
        try {
          const fileRes = await window.api.workbench.readFile(workspacePath, reloadPath)
          if (fileRes.success && fileRes.data) {
            set(buildActiveFilePayload(reloadPath, fileRes.data))
            if (typeof window !== 'undefined') {
              window.dispatchEvent(
                new CustomEvent('workbench:git-file-reloaded', { detail: { relativePath: reloadPath } })
              )
            }
            reloaded = true
          }
        } catch {
          reloaded = false
        }

        if (!reloaded) {
          if (change.oldPath && currentActive === change.path) {
            const opened = await get().openFile(change.oldPath)
            if (!opened) void storeDeletePref('workbench_lastActiveFilePath')
          } else {
            set({
              activeFilePath: null,
              activeTabPath: null,
              activeFileContent: '',
              activeFileCategory: null,
              activeFileDataUrl: null,
              activeFileUrl: null,
              activeFileMime: null,
              activeFileSize: null,
              activeFileOversized: false,
              isDirty: false,
              saveStatus: 'saved',
              lastSavedAt: null,
              conflictDiskContent: null
            })
            set({
              gitBaselinePath: null,
              gitBaselineStatus: 'idle',
              gitBaselineSha: null,
              gitBaselineContent: null
            })
            void storeDeletePref('workbench_lastActiveFilePath')
          }
        }
        await get().refreshGitBaseline()
      }

      await get().refreshGitStatus()
      get().setGitNotice({ tone: 'success', message: result.hint ?? '已撤回修改' })
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitTrashFile: async (relativePath) => {
    const {
      workspacePath,
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent,
      fileTree,
      fileSort
    } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })

    const hitsActive = activeFilePath === relativePath
    const nextFilePath = hitsActive && activeFilePath
      ? pickAdjacentFileInDirectory(flattenSortedFiles(fileTree, fileSort), activeFilePath, [relativePath])
      : null
    const activeSnapshot = {
      activeFilePath,
      activeFileContent,
      activeFileCategory,
      activeFileDataUrl,
      activeFileUrl,
      activeFileMime,
      activeFileSize,
      activeFileOversized,
      isDirty,
      saveStatus,
      conflictDiskContent
    }

    if (hitsActive) {
      get().flushActiveEditorSync()
      if (autoSaveTimer) {
        clearTimeout(autoSaveTimer)
        autoSaveTimer = null
      }
      set({
        activeFilePath: null,
        activeTabPath: null,
        activeFileContent: '',
        activeFileCategory: null,
        activeFileDataUrl: null,
        activeFileUrl: null,
        activeFileMime: null,
        activeFileSize: null,
        activeFileOversized: false,
        isDirty: false,
        saveStatus: 'saved',
        conflictDiskContent: null
      })
      set({
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null
      })
      void storeDeletePref('workbench_lastActiveFilePath')
    }

    try {
      const res = await window.api.workbench.gitTrashFile(workspacePath, relativePath)
      const result =
        res.success && res.data
          ? res.data
          : { success: false, failure: 'failed' as const, error: res.error || '移入回收站失败' }
      if (get().workspacePath !== workspacePath) return result

      if (!result.success) {
        if (hitsActive && !get().activeTabPath && !get().openingFilePath) {
          restoreActiveFileState(activeSnapshot)
        }
        get().setGitNotice({ tone: 'error', message: result.error || '移入回收站失败' })
        return result
      }

      const remainingTabs = get().openTabs.filter((t) => t.path !== relativePath)
      const nextMru = get().mruTabOrder.filter((p) => p !== relativePath)
      const nextClosed = get().closedTabHistory.filter((p) => p !== relativePath)
      set({
        openTabs: remainingTabs,
        mruTabOrder: nextMru,
        closedTabHistory: nextClosed
      })

      await get().loadFileTree({ skipGitStatus: true })
      await get().refreshGitStatus()
      await finishDeletedTabSelection(workspacePath, hitsActive, nextFilePath)
      get().setGitNotice({ tone: 'info', message: '已移至系统回收站' })
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (get().workspacePath === workspacePath && hitsActive && !get().activeTabPath && !get().openingFilePath) {
        restoreActiveFileState(activeSnapshot)
      }
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  gitIgnorePath: async (relativePath, mode) => {
    const { workspacePath } = get()
    if (!workspacePath) return { success: false, failure: 'not-repository', error: '未打开工作区' }
    if (get().isGitBusy) return { success: false, failure: 'failed', error: '正在执行其他操作' }
    set({ isGitBusy: true })
    try {
      const res = await window.api.workbench.gitIgnorePath(workspacePath, relativePath, mode)
      const result =
        res.success && res.data
          ? res.data
          : { success: false, failure: 'failed' as const, error: res.error || '更新忽略规则失败' }
      if (result.success) {
        await get().loadFileTree({ skipGitStatus: true })
        await get().refreshGitStatus()
        get().setGitNotice({ tone: 'success', message: result.hint ?? '已加入忽略规则' })
      } else {
        get().setGitNotice({ tone: 'error', message: result.error || '更新忽略规则失败' })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      get().setGitNotice({ tone: 'error', message })
      return { success: false, failure: 'failed', error: message }
    } finally {
      set({ isGitBusy: false })
    }
  },

  setGitNotice: (notice) => {
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    set({ gitNotice: notice })
    if (notice && (notice.tone === 'success' || notice.tone === 'info')) {
      gitNoticeTimer = setTimeout(() => {
        gitNoticeTimer = null
        set({ gitNotice: null })
      }, 2600)
    }
  },

  clearGitNotice: () => {
    if (gitNoticeTimer) {
      clearTimeout(gitNoticeTimer)
      gitNoticeTimer = null
    }
    set({ gitNotice: null })
  }
  }))

  storeBox.current = store

  // ---- 同 absPath 写租约接线：跟随活动文件 acquire/release/同步 ----
  {
    let leasedDocKey: string | null = null
    let unsubscribeLease: (() => void) | null = null

    const applyLeaseEntry = (
      entry: { ownerPaneId: string | null; revision: number; latestContent: string | null },
      docKey: string
    ): void => {
      const state = store.getState()
      if (!state.activeFilePath || !state.workspacePath) return
      if (normalizeDocKey(state.workspacePath, state.activeFilePath) !== docKey) return
      const owned = entry.ownerPaneId === paneId || entry.ownerPaneId === null
      const patch: Partial<WorkbenchStoreState> = {
        activeFileReadOnly: !owned,
        activeFileLeaseOwner: owned ? null : entry.ownerPaneId
      }
      // 只读跟随者同步 owner 发布的最新内存内容；owner 自身不回灌避免回声
      if (!owned && typeof entry.latestContent === 'string' && entry.latestContent !== state.activeFileContent) {
        patch.activeFileContent = entry.latestContent
        // 跟随者不持有编辑状态：内容跟随 owner，本地永不置脏
        patch.isDirty = false
        if (state.saveStatus !== 'conflict') patch.saveStatus = 'saved'
      }
      store.setState(patch)
    }

    store.subscribe((state, prevState) => {
      if (state.activeFilePath === prevState.activeFilePath && state.workspacePath === prevState.workspacePath) {
        return
      }
      // 旧租约释放与订阅摘除
      if (leasedDocKey) {
        releaseDocLease(leasedDocKey, paneId)
        unsubscribeLease?.()
        unsubscribeLease = null
        leasedDocKey = null
      }
      // .canvas 的多个视口共用 canvasDocStore 中的同一文档和写队列，
      // 不再为每个视口分配独立文本编辑器的写租约。
      if (!state.activeFilePath || !state.workspacePath || state.activeFileCategory === 'canvas') {
        if (state.activeFileReadOnly || state.activeFileLeaseOwner) {
          store.setState({ activeFileReadOnly: false, activeFileLeaseOwner: null })
        }
        return
      }
      const docKey = normalizeDocKey(state.workspacePath, state.activeFilePath)
      leasedDocKey = docKey
      const { owned, ownerPaneId } = acquireDocLease(docKey, paneId)
      // follower 初始化必须用注册表内真实条目（含 owner 已发布的最新内存内容），
      // 用占位空条目会导致跟随者卡在磁盘旧内容直到 owner 下一次编辑。
      const liveEntry = getDocLease(docKey) ?? {
        ownerPaneId: owned ? paneId : ownerPaneId,
        revision: 0,
        latestContent: null
      }
      applyLeaseEntry(
        { ownerPaneId: liveEntry.ownerPaneId, revision: liveEntry.revision, latestContent: liveEntry.latestContent },
        docKey
      )
      unsubscribeLease = subscribeDocLease(docKey, (next) => applyLeaseEntry(next, docKey))
      // 活动文件流转后，把本 pane 已注册的 flusher 槽位重键到当前文档，
      // 保证跨面板 flushAll 永远命中正确的 `${paneId}::${absPath}` 键。
      const current = store.getState()
      unregisterPaneFlushers(paneId)
      if (current.markdownSyncFlusher) {
        registerMarkdownLikeFlusher(paneId, docKey, 'markdown', current.markdownSyncFlusher)
      }
      if (current.sourceSyncFlusher) {
        registerMarkdownLikeFlusher(paneId, docKey, 'source', current.sourceSyncFlusher)
      }
      if (current.htmlEditFlusher) {
        registerHtmlEditFlusher(paneId, docKey, current.htmlEditFlusher)
      }
      if (current.documentAnnotationFlusher) {
        registerAnnotationFlusher(paneId, docKey, current.documentAnnotationFlusher)
      }
    })

    void unsubscribeLease
  }

  return store
}

// ---------------------------------------------------------------------------
// legacy pane（旧三栏工作台）实例与 Context 感知的兼容导出
// ---------------------------------------------------------------------------

export function getOrCreateFilePaneStore(paneId: string): UseBoundStore<StoreApi<WorkbenchStore>> {
  return getOrCreateRegisteredFilePaneStore(paneId, (id) => createWorkbenchPaneStore(id, 'free'))
}

const legacyPaneStore = createWorkbenchPaneStore(LEGACY_FILE_PANE_ID, 'legacy')
registerPaneStore(LEGACY_FILE_PANE_ID, legacyPaneStore)
setLegacyWorkbenchStoreApi(legacyPaneStore)

/**
 * Context 感知的 workbench store hook：
 * - 位于 <WorkbenchFilePaneProvider> 内的组件自动路由到所属 pane 实例；
 * - 无 Context（旧三栏工作台及全局 UI）回退 legacy pane，行为与改造前完全一致。
 *
 * 静态方法（getState/setState/subscribe）固定指向 legacy pane：
 * 命令式调用不感知 React Context，组件内需按 pane 路由的命令式用法
 * 请改用 useWorkbenchPaneStoreApi()。
 */
const contextAwareUseWorkbenchStore = (<T>(selector: (state: WorkbenchStore) => T): T =>
  usePaneStoreSelector(selector)) as UseBoundStore<StoreApi<WorkbenchStore>>

Object.assign(contextAwareUseWorkbenchStore, {
  getState: legacyPaneStore.getState,
  setState: legacyPaneStore.setState,
  subscribe: legacyPaneStore.subscribe,
  getInitialState: legacyPaneStore.getInitialState,
  destroy: legacyPaneStore.destroy
})

export const useWorkbenchStore = contextAwareUseWorkbenchStore

// 开发态调试/验收钩子：vite 下裸 import() 会拿到幻影模块副本，
// CDP 行为验证必须经由应用真实加载路径暴露的同一实例。
// 自由工作台文件面板验收还需按 paneId 命中注册表真实实例（裸 import 的注册表是幻影副本），
// 因此一并在钩子上暴露 pane 注册表访问函数。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  const win = window as unknown as {
    __workbenchStore?: typeof useWorkbenchStore
    __workbenchPaneStores?: {
      get: typeof getWorkbenchPaneStore
      getOrCreate: typeof getOrCreateFilePaneStore
      dispose: typeof disposeFilePaneStore
      flushAll: typeof flushAllWorkbenchPaneBuffers
    }
  }
  win.__workbenchStore = useWorkbenchStore
  win.__workbenchPaneStores = {
    get: getWorkbenchPaneStore,
    getOrCreate: getOrCreateFilePaneStore,
    dispose: disposeFilePaneStore,
    flushAll: flushAllWorkbenchPaneBuffers
  }
}

// 窗口尺寸变化时只同步视口宽度并触发窄窗自适应协调（不覆盖用户持久化的 leftPaneWidth/rightPaneWidth）。
if (typeof window !== 'undefined') {
  let resizeRafId: number | null = null
  window.addEventListener('resize', () => {
    if (resizeRafId !== null) return
    resizeRafId = window.requestAnimationFrame(() => {
      resizeRafId = null
      useWorkbenchStore.getState().syncViewportWidth(window.innerWidth)
    })
  })
}
