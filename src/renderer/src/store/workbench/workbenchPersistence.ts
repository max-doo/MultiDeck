import {
  isNewTabPath, isWebTabPath, normalizeWorkspaceTabKey, sanitizePersistedTabs,
  sanitizeShowHiddenFilesMap, webTabIdOf, type PersistedEditorWebTab,
  type PersistedWorkspaceTabs, type WorkbenchTabItem
} from './workbenchPureHelpers'
import { buildKbPanelsSnapshot, type KbBrowserTabSnapshot } from './kbPanelLayout'
import type { WorkbenchStore } from './workbenchTypes'

/** 工作区维度缓存的标签页状态（持久化至 workbench_workspaceTabs） */
export const WORKSPACE_TABS_STORE_KEY = 'workbench_workspaceTabs'
let workspaceTabsCache: Record<string, PersistedWorkspaceTabs> = {}

/** 按工作区记忆的“显示隐藏项”开关状态 */
export const SHOW_HIDDEN_FILES_STORE_KEY = 'workbench_showHiddenFilesByWorkspace'
let showHiddenFilesCache: Record<string, boolean> = {}

export function getSavedShowHiddenFiles(workspacePath: string | null): boolean {
  if (!workspacePath) return false
  return showHiddenFilesCache[normalizeWorkspaceTabKey(workspacePath)] === true
}

/** 仅 legacy pane（旧三栏工作台）允许写入的持久化键：布局/会话恢复类 */
const LEGACY_ONLY_PREF_KEYS = new Set([
  'workbench_leftPaneWidth',
  'workbench_rightPaneWidth',
  'workbench_isLeftCollapsed',
  'workbench_rightPane',
  'workbench_isRightCollapsed',
  'workbench_sidebarModelId',
  'workbench_sidebar2ModelId',
  'workbench_isAiSidebar2Open',
  'workbench_sidebarSlots',
  'workbench_kbPanels',
  'workbench_lastActiveFilePath'
])

/**
 * 面板清单原子持久化：实例表/主栏/副栏/开合与浏览器/终端内容快照一次写入，
 * 避免多键交错写导致恢复时状态组合错位。宽度变化走独立键（高频拖拽解耦）。
 * 新键 workbench_kbPanels 为全局键（不按工作区隔离，与旧槽位配置全局持久化一致）。
 */
export function persistKbPanels(
  getState: () => WorkbenchStore,
  storeSetPref: (key: string, value: unknown) => Promise<unknown>
): void {
  const snapshot = buildKbPanelsSnapshot(getState())
  void storeSetPref('workbench_kbPanels', snapshot)
}

// 面板快照防抖持久化：浏览器标签标题/导航逐次回流是高频路径，若每次同步写盘，
// 导航密集场景磁盘写放大数倍；结构性操作（建/删/切型/开合/比例）仍走直写，
// 内容态回流（setPanelBrowser/setPanelTerminal）走防抖合并。
// 快照在 flush 时刻生成，合并窗口内的全部中间态天然收敛为最终态。
let kbPanelsPersistTimer: ReturnType<typeof setTimeout> | null = null

export function persistKbPanelsDebounced(
  getState: () => WorkbenchStore,
  storeSetPref: (key: string, value: unknown) => Promise<unknown>
): void {
  if (kbPanelsPersistTimer) clearTimeout(kbPanelsPersistTimer)
  kbPanelsPersistTimer = setTimeout(() => {
    kbPanelsPersistTimer = null
    persistKbPanels(getState, storeSetPref)
  }, 400)
}

/** Legacy 初始化无条件恢复，free pane 初始化只补种尚未缓存的标签快照。 */
export function restoreWorkspacePreferences(savedWorkspaceTabs: unknown, savedShowHiddenFiles: unknown, isLegacy: boolean): void {
  if (isLegacy || Object.keys(workspaceTabsCache).length === 0) {
    workspaceTabsCache = sanitizePersistedTabs(savedWorkspaceTabs)
  }
  showHiddenFilesCache = sanitizeShowHiddenFilesMap(savedShowHiddenFiles)
}

export function getWorkspaceTabsSnapshot(workspacePath: string): PersistedWorkspaceTabs | undefined {
  return workspaceTabsCache[normalizeWorkspaceTabKey(workspacePath)]
}

export function persistShowHiddenFiles(workspacePath: string, next: boolean): void {
  const key = normalizeWorkspaceTabKey(workspacePath)
  if (next) showHiddenFilesCache[key] = true
  else delete showHiddenFilesCache[key]
  void window.api.storeSet(SHOW_HIDDEN_FILES_STORE_KEY, { ...showHiddenFilesCache })
}

function persistWorkspaceTabsImpl(
  workspacePath: string | null,
  tabs: WorkbenchTabItem[],
  activePath: string | null,
  editorWebTabs?: Record<string, KbBrowserTabSnapshot>
): void {
  if (!workspacePath) return
  const key = normalizeWorkspaceTabKey(workspacePath)
  const fileTabs = tabs.filter((t) => !isNewTabPath(t.path))
  const resolvedActive = activePath && !isNewTabPath(activePath) ? activePath : null
  // 网页标签随同一快照持久化：只保存当前仍打开的网页标签中网址为 http/https 的条目；
  // 空网址（起始页形态）与新标签页一样不落盘——重启后没有可恢复的内容。
  const webTabIds = new Set(
    fileTabs.filter((t) => isWebTabPath(t.path)).map((t) => webTabIdOf(t.path))
  )
  let webTabs: Record<string, PersistedEditorWebTab> | undefined
  if (editorWebTabs) {
    for (const [tabId, snapshot] of Object.entries(editorWebTabs)) {
      if (!webTabIds.has(tabId)) continue
      if (!/^https?:\/\//i.test(snapshot.url)) continue
      if (!webTabs) webTabs = {}
      webTabs[tabId] = {
        url: snapshot.url,
        title: snapshot.title,
        ...(typeof snapshot.favicon === 'string' && snapshot.favicon ? { favicon: snapshot.favicon } : {}),
        ...(typeof snapshot.zoomFactor === 'number' && snapshot.zoomFactor > 0
          ? { zoomFactor: snapshot.zoomFactor }
          : {}),
        ...(snapshot.audioMuted === true ? { audioMuted: true } : {})
      }
    }
  }
  workspaceTabsCache = {
    ...workspaceTabsCache,
    [key]: {
      tabs: fileTabs.map((t) => ({
        path: t.path,
        isPinned: t.isPinned,
        isPreview: t.isPreview,
        ...(t.editorMode ? { editorMode: t.editorMode } : {})
      })),
      activePath: resolvedActive,
      ...(webTabs ? { webTabs } : {})
    }
  }
  // 限制最多保留 12 个工作区的标签快照，防止配置膨胀
  const keys = Object.keys(workspaceTabsCache)
  if (keys.length > 12) {
    const trimmed: Record<string, PersistedWorkspaceTabs> = {}
    for (const k of keys.slice(keys.length - 12)) {
      trimmed[k] = workspaceTabsCache[k]
    }
    workspaceTabsCache = trimmed
  }
  void window.api.storeSet(WORKSPACE_TABS_STORE_KEY, workspaceTabsCache)
}

export function createPanePersistence(isLegacy: boolean, getState: () => WorkbenchStore) {
  /** 门控持久化：legacy 键仅 legacy pane 可写；其余键全局共享 */
  const storeSetPref = (key: string, value: unknown): Promise<unknown> => {
    if (!isLegacy && LEGACY_ONLY_PREF_KEYS.has(key)) return Promise.resolve()
    return window.api.storeSet(key, value) as Promise<unknown>
  }
  const storeDeletePref = (key: string): Promise<unknown> => {
    if (!isLegacy && LEGACY_ONLY_PREF_KEYS.has(key)) return Promise.resolve()
    return window.api.storeDelete(key) as Promise<unknown>
  }

  /** 标签快照持久化仅 legacy pane 参与（自由工作台走布局预设，由主控接线） */
  const persistWorkspaceTabs = (
    workspacePath: string | null,
    tabs: WorkbenchTabItem[],
    activePath: string | null
  ): void => {
    if (!isLegacy) return
    persistWorkspaceTabsImpl(workspacePath, tabs, activePath, getState().editorWebTabs)
  }

  // 网页标签元数据回流（标题/图标/缩放）是高频路径：与侧边槽位同一策略，
  // 结构变化（开/关/排序）直写，内容态回流走约 400ms 防抖合并（参照 persistSidebarSlotsDebounced）。
  let workspaceTabsPersistTimer: ReturnType<typeof setTimeout> | null = null
  const persistWorkspaceTabsDebounced = (): void => {
    if (!isLegacy) return
    if (workspaceTabsPersistTimer) clearTimeout(workspaceTabsPersistTimer)
    workspaceTabsPersistTimer = setTimeout(() => {
      workspaceTabsPersistTimer = null
      const state = getState()
      if (!state.workspacePath) return
      persistWorkspaceTabsImpl(state.workspacePath, state.openTabs, state.activeTabPath, state.editorWebTabs)
    }, 400)
  }

  return { storeSetPref, storeDeletePref, persistWorkspaceTabs, persistWorkspaceTabsDebounced }
}
