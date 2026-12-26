import type { StoreApi } from 'zustand'
import type { WorkbenchStore, WorkbenchStoreActions } from './workbenchTypes'
import {
  EDITOR_BROWSER_PANE_KEY, WORKBENCH_NEW_TAB_PREFIX, isVirtualTabPath, isWebTabPath,
  orderPinnedTabs, webTabIdOf, webTabPathOf, type WorkbenchTabItem
} from './workbenchPureHelpers'
import type { KbBrowserTabSnapshot } from './kbPanelLayout'
import type { createPanePersistence } from './workbenchPersistence'
import { pickFallbackTabPath } from './workbenchTabHelpers'
import { collectTreePaths } from './workbenchTreeHelpers'
import { normalizeDocKey } from '../workbenchDocLease'
import { clearDocSnapshot } from '../workbenchDocSnapshots'
import { markBrowserNavigation } from '../../services/browserHistoryBridge'
import { nextFreeId } from '../../../../shared/utils/freeLayout'

type TabActions = Pick<WorkbenchStoreActions,
  | 'createNewTab'
  | 'activateTab'
  | 'setQuickOpenOpen'
  | 'promoteTab'
  | 'togglePinTab'
  | 'reorderTabs'
  | 'closeTab'
  | 'closeOtherTabs'
  | 'closeRightTabs'
  | 'closeSavedTabs'
  | 'closeAllTabs'
  | 'reopenLastClosedTab'
  | 'openWebTab'
  | 'updateEditorWebTab'
  | 'setEditorWebLoading'
  | 'setEditorWebAudible'
>

export function createTabActions(
  set: StoreApi<WorkbenchStore>['setState'],
  get: StoreApi<WorkbenchStore>['getState'],
  isLegacy: boolean,
  persistence: Pick<ReturnType<typeof createPanePersistence>, 'persistWorkspaceTabs' | 'persistWorkspaceTabsDebounced' | 'storeDeletePref'>,
  clearPendingAutoSave: () => void
): TabActions {
  const { persistWorkspaceTabs, persistWorkspaceTabsDebounced, storeDeletePref } = persistence
  let newTabSeq = 0
  return {
    createNewTab: async () => {
      const { workspacePath, activeFilePath } = get()
      if (!workspacePath) return
      if (activeFilePath) {
        if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
          const leaveGuard = get().htmlEditLeaveGuard
          if (!leaveGuard) {
            set({ error: '可视化编辑尚未就绪，无法新建标签页' })
            return
          }
          const decision = await leaveGuard()
          if (decision === 'cancelled') return
        }
        get().flushActiveEditorSync()
        const annotationFlush = await get().flushDocumentAnnotations()
        if (!annotationFlush.saved) {
          set({ error: annotationFlush.error || '标注同步未完成，无法安全新建标签页' })
          return
        }
        if (get().isDirty) {
          clearPendingAutoSave()
          const saved = await get().saveActiveFile()
          if (!saved.saved) {
            set({ error: '当前文件保存未完成，无法安全新建标签页' })
            return
          }
        }
      }

      const tabPath = `${WORKBENCH_NEW_TAB_PREFIX}${++newTabSeq}`
      const prevEditorMode = get().editorMode
      const baseTabs = get().openTabs.map((t) =>
        activeFilePath && t.path === activeFilePath ? { ...t, editorMode: prevEditorMode } : t
      )
      const nextTabs = orderPinnedTabs([
        ...baseTabs,
        { path: tabPath, isPinned: false, isPreview: false }
      ])
      const nextMru = [tabPath, ...get().mruTabOrder.filter((p) => p !== tabPath)]
      set({
        openTabs: nextTabs,
        mruTabOrder: nextMru,
        activeTabPath: tabPath,
        activeFilePath: null,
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
        conflictDiskContent: null,
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null,
        error: null
      })
    },

    activateTab: async (tabPath: string) => {
      if (!isVirtualTabPath(tabPath)) {
        return get().openFile(tabPath)
      }
      const { workspacePath, activeTabPath, activeFilePath, openTabs } = get()
      if (!workspacePath || !openTabs.some((t) => t.path === tabPath)) return false
      if (activeTabPath === tabPath) return true

      if (activeFilePath) {
        if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
          const leaveGuard = get().htmlEditLeaveGuard
          if (!leaveGuard) {
            set({ error: '可视化编辑尚未就绪，无法切换标签页' })
            return false
          }
          const decision = await leaveGuard()
          if (decision === 'cancelled') return false
        }
        get().flushActiveEditorSync()
        const annotationFlush = await get().flushDocumentAnnotations()
        if (!annotationFlush.saved) {
          set({ error: annotationFlush.error || '标注同步未完成，无法安全切换标签页' })
          return false
        }
        if (get().isDirty) {
          clearPendingAutoSave()
          const saved = await get().saveActiveFile()
          if (!saved.saved) {
            set({ error: '当前文件保存未完成，无法安全切换标签页' })
            return false
          }
        }
      }

      const prevEditorMode = get().editorMode
      const syncedTabs = get().openTabs.map((t) =>
        activeFilePath && t.path === activeFilePath ? { ...t, editorMode: prevEditorMode } : t
      )
      const nextMru = [tabPath, ...get().mruTabOrder.filter((p) => p !== tabPath)]
      set({
        openTabs: syncedTabs,
        mruTabOrder: nextMru,
        activeTabPath: tabPath,
        // 激活目标是网页标签时同步最近激活 id；新标签页不动它，
        // 这样文件/新标签页显示期间 editorWebActiveId 仍指向最近的网页（保活挂载依据）
        ...(isWebTabPath(tabPath) ? { editorWebActiveId: webTabIdOf(tabPath) } : {}),
        activeFilePath: null,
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
        conflictDiskContent: null,
        gitBaselinePath: null,
        gitBaselineStatus: 'idle',
        gitBaselineSha: null,
        gitBaselineContent: null,
        error: null
      })
      // 激活目标是网页标签时立即写持久化：网页已加载完成后纯切换无任何元数据回流，
      // 防抖持久化不会触发，activePath 会一直停留在上一份文件——重启/切工作区
      // 恢复出的激活标签就错了。新标签页不落盘（不可恢复），沿用旧语义。
      if (isWebTabPath(tabPath)) {
        persistWorkspaceTabs(workspacePath, syncedTabs, tabPath)
      }
      return true
    },

    setQuickOpenOpen: (open, anchorRect = null) =>
      set({ isQuickOpenOpen: open, quickOpenAnchorRect: open ? anchorRect : null }),

    promoteTab: (relativePath: string) => {
      const { openTabs, workspacePath, activeFilePath } = get()
      const target = openTabs.find((t) => t.path === relativePath)
      if (!target || !target.isPreview) return
      const nextTabs = openTabs.map((t) =>
        t.path === relativePath ? { ...t, isPreview: false } : t
      )
      set({ openTabs: nextTabs })
      persistWorkspaceTabs(workspacePath, nextTabs, activeFilePath)
    },

    togglePinTab: (relativePath: string) => {
      const { openTabs, workspacePath, activeFilePath } = get()
      const target = openTabs.find((t) => t.path === relativePath)
      if (!target) return
      const nextPinned = !target.isPinned
      const updated = openTabs.map((t) =>
        t.path === relativePath
          ? { ...t, isPinned: nextPinned, isPreview: nextPinned ? false : t.isPreview }
          : t
      )
      const ordered = orderPinnedTabs(updated)
      set({ openTabs: ordered })
      persistWorkspaceTabs(workspacePath, ordered, activeFilePath)
    },

    reorderTabs: (fromPath: string, toPath: string) => {
      if (fromPath === toPath) return
      const { openTabs, workspacePath, activeFilePath } = get()
      const srcIdx = openTabs.findIndex((t) => t.path === fromPath)
      const dstIdx = openTabs.findIndex((t) => t.path === toPath)
      if (srcIdx === -1 || dstIdx === -1) return
      // 固定区与普通区隔离排序
      if (openTabs[srcIdx].isPinned !== openTabs[dstIdx].isPinned) return
      const next = [...openTabs]
      const [moved] = next.splice(srcIdx, 1)
      next.splice(dstIdx, 0, moved)
      set({ openTabs: next })
      persistWorkspaceTabs(workspacePath, next, activeFilePath)
    },

    closeTab: async (relativePath: string, options?: { force?: boolean }) => {
      const { workspacePath, activeFilePath, activeTabPath, openTabs, mruTabOrder, closedTabHistory } = get()
      const closedIdx = openTabs.findIndex((t) => t.path === relativePath)
      if (closedIdx === -1) return 'closed'

      // 虚拟标签跳过文档保存、标注同步与文档快照清理。
      // 网页标签（P0-7）：进入「最近关闭」历史并暂存快照，Ctrl+Shift+T 可恢复；
      // 新标签页没有可恢复的内容，仍不入栈。
      const isVirtualNewTab = isVirtualTabPath(relativePath)
      const isWebTab = isWebTabPath(relativePath)
      const closingActive = activeTabPath === relativePath
      if (closingActive && !isVirtualNewTab && activeFilePath) {
        if (!options?.force && get().saveStatus === 'conflict') {
          return 'needs-confirm'
        }
        if (get().htmlVisualEditing || get().htmlEditLeaveGuard) {
          const leaveGuard = get().htmlEditLeaveGuard
          if (!leaveGuard) {
            set({ error: '可视化编辑尚未就绪，无法关闭标签页' })
            return 'cancelled'
          }
          const decision = await leaveGuard()
          if (decision === 'cancelled') return 'cancelled'
        }
        get().flushActiveEditorSync()
        const annotationFlush = await get().flushDocumentAnnotations()
        if (!annotationFlush.saved && !options?.force) {
          set({ error: annotationFlush.error || '标注同步未完成，无法安全关闭标签页' })
          return 'cancelled'
        }
        if (get().isDirty && !options?.force) {
          clearPendingAutoSave()
          if (get().saveStatus === 'conflict') return 'needs-confirm'
          const saved = await get().saveActiveFile()
          if (!saved.saved) return 'needs-confirm'
        }
      }

      const nextTabs = openTabs.filter((t) => t.path !== relativePath)
      const nextMru = mruTabOrder.filter((p) => p !== relativePath)
      if (workspacePath && !isVirtualNewTab) {
        clearDocSnapshot(normalizeDocKey(workspacePath, relativePath))
      }
      const nextClosed = isVirtualNewTab
        ? isWebTab
          ? [relativePath, ...closedTabHistory.filter((p) => p !== relativePath)].slice(0, 20)
          : closedTabHistory
        : [relativePath, ...closedTabHistory.filter((p) => p !== relativePath)].slice(0, 20)

      // 网页标签：删除运行快照前暂存进 closedWebTabSnapshots（重开恢复依据）；
      // 被关闭的是最近激活网页时将 editorWebActiveId 置空
      const webTabPatch = isWebTabPath(relativePath)
        ? (() => {
            const tabId = webTabIdOf(relativePath)
            const nextEditorWebTabs = { ...get().editorWebTabs }
            const closingSnapshot = nextEditorWebTabs[tabId]
            const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
            if (closingSnapshot) {
              nextClosedSnapshots[relativePath] = { ...closingSnapshot }
            }
            delete nextEditorWebTabs[tabId]
            // 容量与 closedTabHistory 同步裁剪：历史淘汰的条目快照一并释放
            const closedSet = new Set(nextClosed)
            for (const key of Object.keys(nextClosedSnapshots)) {
              if (!closedSet.has(key)) delete nextClosedSnapshots[key]
            }
            return {
              editorWebTabs: nextEditorWebTabs,
              closedWebTabSnapshots: nextClosedSnapshots,
              ...(get().editorWebActiveId === tabId ? { editorWebActiveId: null } : {})
            }
          })()
        : {}

      set({
        openTabs: nextTabs,
        mruTabOrder: nextMru,
        closedTabHistory: nextClosed,
        ...webTabPatch
      })

      if (closingActive) {
        const nextPath = pickFallbackTabPath(nextTabs, nextMru, closedIdx)
        if (nextPath) {
          // 清空当前脏状态再切走，避免 openFile/activateTab 再次保存刚关闭的文件
          set({ isDirty: false, saveStatus: 'saved', conflictDiskContent: null })
          const opened = await get().activateTab(nextPath)
          if (opened) return 'closed'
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
          lastSavedAt: null,
          conflictDiskContent: null,
          gitBaselinePath: null,
          gitBaselineStatus: 'idle',
          gitBaselineSha: null,
          gitBaselineContent: null
        })
        persistWorkspaceTabs(workspacePath, nextTabs, null)
        void storeDeletePref('workbench_lastActiveFilePath')
      } else {
        persistWorkspaceTabs(workspacePath, nextTabs, activeTabPath)
      }
      return 'closed'
    },

    closeOtherTabs: async (keepPath: string) => {
      const { openTabs, activeTabPath } = get()
      const toClose = openTabs.filter((t) => t.path !== keepPath && !t.isPinned).map((t) => t.path)
      if (!toClose.length) return
      if (activeTabPath !== keepPath) {
        const ok = await get().activateTab(keepPath)
        if (!ok) return
      }
      const remaining = get().openTabs.filter((t) => t.path === keepPath || t.isPinned)
      // 可恢复集合：真实文件 + 网页标签（P0-7）；新标签页无可恢复内容不入栈
      const closedFiles = toClose.filter((p) => !isVirtualTabPath(p) || isWebTabPath(p))
      const nextClosed = [
        ...closedFiles.reverse(),
        ...get().closedTabHistory.filter((p) => !toClose.includes(p))
      ].slice(0, 20)
      // 被关闭的网页标签同步删除快照（编辑区宿主的运行时清理依赖 editorWebTabs 收缩信号）
      const nextEditorWebTabs = { ...get().editorWebTabs }
      const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
      let editorWebActiveId = get().editorWebActiveId
      for (const p of toClose) {
        if (!isWebTabPath(p)) continue
        const tabId = webTabIdOf(p)
        const closingSnapshot = nextEditorWebTabs[tabId]
        if (closingSnapshot) nextClosedSnapshots[p] = { ...closingSnapshot }
        delete nextEditorWebTabs[tabId]
        if (editorWebActiveId === tabId) editorWebActiveId = null
      }
      const closedSet = new Set(nextClosed)
      for (const key of Object.keys(nextClosedSnapshots)) {
        if (!closedSet.has(key)) delete nextClosedSnapshots[key]
      }
      set({
        openTabs: remaining,
        mruTabOrder: get().mruTabOrder.filter((p) => remaining.some((t) => t.path === p)),
        closedTabHistory: nextClosed,
        editorWebTabs: nextEditorWebTabs,
        closedWebTabSnapshots: nextClosedSnapshots,
        editorWebActiveId
      })
      persistWorkspaceTabs(get().workspacePath, remaining, get().activeTabPath)
    },

    closeRightTabs: async (fromPath: string) => {
      const { openTabs, activeTabPath } = get()
      const idx = openTabs.findIndex((t) => t.path === fromPath)
      if (idx === -1) return
      const rightPaths = openTabs
        .slice(idx + 1)
        .filter((t) => !t.isPinned)
        .map((t) => t.path)
      if (!rightPaths.length) return
      if (activeTabPath && rightPaths.includes(activeTabPath)) {
        const ok = await get().activateTab(fromPath)
        if (!ok) return
      }
      const rightSet = new Set(rightPaths)
      const remaining = get().openTabs.filter((t) => !rightSet.has(t.path))
      const closedFiles = rightPaths.filter((p) => !isVirtualTabPath(p) || isWebTabPath(p))
      const nextClosed = [
        ...closedFiles.reverse(),
        ...get().closedTabHistory.filter((p) => !rightSet.has(p))
      ].slice(0, 20)
      // 被关闭的网页标签同步删除快照（同 closeOtherTabs）
      const nextEditorWebTabs = { ...get().editorWebTabs }
      const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
      let editorWebActiveId = get().editorWebActiveId
      for (const p of rightPaths) {
        if (!isWebTabPath(p)) continue
        const tabId = webTabIdOf(p)
        const closingSnapshot = nextEditorWebTabs[tabId]
        if (closingSnapshot) nextClosedSnapshots[p] = { ...closingSnapshot }
        delete nextEditorWebTabs[tabId]
        if (editorWebActiveId === tabId) editorWebActiveId = null
      }
      const closedSet = new Set(nextClosed)
      for (const key of Object.keys(nextClosedSnapshots)) {
        if (!closedSet.has(key)) delete nextClosedSnapshots[key]
      }
      set({
        openTabs: remaining,
        mruTabOrder: get().mruTabOrder.filter((p) => !rightSet.has(p)),
        closedTabHistory: nextClosed,
        editorWebTabs: nextEditorWebTabs,
        closedWebTabSnapshots: nextClosedSnapshots,
        editorWebActiveId
      })
      persistWorkspaceTabs(get().workspacePath, remaining, get().activeTabPath)
    },

    closeSavedTabs: async () => {
      const { openTabs, activeFilePath, activeTabPath, isDirty } = get()
      const keepActiveBecauseDirty = Boolean(activeFilePath && isDirty)
      const toClose = openTabs
        .filter((t) => !t.isPinned && !(keepActiveBecauseDirty && t.path === activeTabPath))
        .map((t) => t.path)
      if (!toClose.length) return
      for (const path of toClose) {
        const res = await get().closeTab(path)
        if (res === 'cancelled') break
      }
    },

    closeAllTabs: async () => {
      const { openTabs } = get()
      const targets = openTabs.filter((t) => !t.isPinned).map((t) => t.path)
      for (const path of targets) {
        const res = await get().closeTab(path)
        if (res === 'cancelled' || res === 'needs-confirm') break
      }
    },

    reopenLastClosedTab: async () => {
      const { workspacePath, closedTabHistory, fileTree } = get()
      if (!workspacePath || !closedTabHistory.length) return false
      const validPaths = collectTreePaths(fileTree, new Set<string>())
      const nextHistory = [...closedTabHistory]
      while (nextHistory.length > 0) {
        const candidate = nextHistory.shift()!
        // 网页标签（P0-7）：不经文件树校验，用暂存快照重建——
        // 标题/图标/缩放/静音随快照恢复，页面从该网址重新加载
        if (isWebTabPath(candidate)) {
          const snapshot = get().closedWebTabSnapshots[candidate]
          set({ closedTabHistory: nextHistory })
          if (snapshot) {
            const nextClosedSnapshots = { ...get().closedWebTabSnapshots }
            delete nextClosedSnapshots[candidate]
            set({ closedWebTabSnapshots: nextClosedSnapshots })
            const opened = get().openWebTab(snapshot.url, {
              source: 'user',
              seed: {
                title: snapshot.title,
                favicon: snapshot.favicon,
                zoomFactor: snapshot.zoomFactor
              }
            })
            if (opened && snapshot.audioMuted === true) {
              const tabId = webTabIdOf(opened)
              get().updateEditorWebTab(tabId, (t) => ({ ...t, audioMuted: true }))
            }
            return Boolean(opened)
          }
          continue
        }
        if (!validPaths.has(candidate)) continue
        set({ closedTabHistory: nextHistory })
        return get().openFile(candidate, { forcePermanent: true })
      }
      set({ closedTabHistory: [] })
      return false
    },

    openWebTab: (url, options) => {
      // 仅 legacy（文档工作台）编辑区支持网页标签；自由组合文件面板返回 null
      if (!isLegacy) return null
      const trimmed = typeof url === 'string' ? url.trim() : ''
      const source = options?.source ?? 'user'
      const tabId = nextFreeId('webtab')
      const tabPath = webTabPathOf(tabId)
      const snapshot: KbBrowserTabSnapshot = {
        id: tabId,
        url: trimmed,
        title: '',
        isHibernated: false,
        hibernatedSnapshot: null
      }
      if (options?.seed?.title) snapshot.title = options.seed.title
      if (options?.seed?.favicon) snapshot.favicon = options.seed.favicon
      if (typeof options?.seed?.zoomFactor === 'number' && options.seed.zoomFactor !== 1) {
        snapshot.zoomFactor = options.seed.zoomFactor
      }
      const current = get()
      const baseTabs = current.openTabs
      const newItem: WorkbenchTabItem = { path: tabPath, isPinned: false, isPreview: false }
      let nextTabs: WorkbenchTabItem[]
      const insertTarget = options?.insertTarget
      const replacePath = insertTarget?.kind === 'replace' ? insertTarget.path : options?.replacePath
      if (replacePath && baseTabs.some((t) => t.path === replacePath && !t.isPinned)) {
        // 原位替换目标（新标签页空白页点「打开网页」的路径）
        nextTabs = baseTabs.map((t) => (t.path === replacePath ? newItem : t))
      } else if (insertTarget) {
        // 拖拽落位语义与文件拖入标签栏一致（applyOpenFileTabUpdate 同款 pinned 约束）：
        // before/after 锚定普通标签；锚是固定标签时落到固定区末尾；append 追加到普通区末尾
        if (insertTarget.kind === 'append') {
          nextTabs = orderPinnedTabs([...baseTabs, newItem])
        } else {
          const anchorIdx = baseTabs.findIndex((t) => t.path === insertTarget.path)
          if (anchorIdx === -1) {
            nextTabs = orderPinnedTabs([...baseTabs, newItem])
          } else {
            const anchor = baseTabs[anchorIdx]
            const insertIdx = anchor.isPinned
              ? baseTabs.filter((t) => t.isPinned).length
              : insertTarget.kind === 'before'
                ? anchorIdx
                : anchorIdx + 1
            const reordered = [...baseTabs]
            reordered.splice(insertIdx, 0, newItem)
            nextTabs = orderPinnedTabs(reordered)
          }
        }
      } else {
        const afterPath = options?.after ?? null
        const anchorIdx = afterPath
          ? baseTabs.findIndex((t) => t.path === afterPath)
          : current.activeTabPath
            ? baseTabs.findIndex((t) => t.path === current.activeTabPath)
            : -1
        if (anchorIdx >= 0 && !baseTabs[anchorIdx].isPinned) {
          nextTabs = [...baseTabs.slice(0, anchorIdx + 1), newItem, ...baseTabs.slice(anchorIdx + 1)]
        } else {
          nextTabs = orderPinnedTabs([...baseTabs, newItem])
        }
      }
      if (trimmed) {
        // 历史来源标注：agent 打开的网页不进用户历史（与槽位浏览器同一意图通道）
        markBrowserNavigation(EDITOR_BROWSER_PANE_KEY, tabId, source)
      }
      set((state) => ({
        editorWebTabs: { ...state.editorWebTabs, [tabId]: snapshot },
        openTabs: nextTabs,
        // 原位替换时顺带从 MRU 摘除被替换的新标签页路径
        mruTabOrder: replacePath
          ? [tabPath, ...state.mruTabOrder.filter((p) => p !== tabPath && p !== replacePath)]
          : [tabPath, ...state.mruTabOrder.filter((p) => p !== tabPath)]
      }))
      persistWorkspaceTabs(get().workspacePath, get().openTabs, get().activeTabPath)
      // 激活复用虚拟标签分支：同一次 set 写入 editorWebActiveId，清空文件态
      void get().activateTab(tabPath)
      return tabPath
    },

    updateEditorWebTab: (tabId, mutate) => {
      const current = get().editorWebTabs[tabId]
      if (!current) return
      const next = mutate(current)
      if (next === current) return
      set((state) => ({ editorWebTabs: { ...state.editorWebTabs, [tabId]: next } }))
      persistWorkspaceTabsDebounced()
    },

    setEditorWebLoading: (map) => {
      const prev = get().editorWebLoading
      const prevKeys = Object.keys(prev)
      const nextKeys = Object.keys(map)
      if (prevKeys.length === nextKeys.length && nextKeys.every((key) => prev[key])) return
      set({ editorWebLoading: map })
    },

    setEditorWebAudible: (map) => {
      const prev = get().editorWebAudible
      const prevKeys = Object.keys(prev)
      const nextKeys = Object.keys(map)
      if (prevKeys.length === nextKeys.length && nextKeys.every((key) => prev[key])) return
      set({ editorWebAudible: map })
    },
  }
}
