import type { StoreApi, UseBoundStore } from 'zustand'
import type { WorkbenchStore } from './workbenchTypes'
import { getWorkspaceRepo, releaseWorkspaceRepo } from '../workbenchRepoPool'
import { releaseAllDocLeasesForPane } from '../workbenchDocLease'
import { LEGACY_FILE_PANE_ID, unregisterPaneFlushers } from '../workbenchFlusherRegistry'
import { releaseWorkspaceOwnerAdapter } from '../../components/free-workbench/workspaceOwnerAdapter'
import { useAppStore } from '../appStore'

// ---------------------------------------------------------------------------
// pane 注册表与全局监听 Hub
// ---------------------------------------------------------------------------

// dev 下 vite HMR 任何上游失效都可能使本模块重新执行，模块级 Map 会随之分裂出
// 「幻影注册表」：组件经新代际 getOrCreate 写入的实例与编排（dispose/flushAll）
// 读取的旧代际实例失联，回写与清理全部失效（free 工作台 file 面板初始化/写回丢失
// 的直接根因）。经 globalThis 兜底共享注册表，确保跨代际命中同一批实例；
// 生产构建模块只执行一次，行为不变。
interface WorkbenchPaneRegistry {
  stores: Map<string, UseBoundStore<StoreApi<WorkbenchStore>>>
  hubListenersBound: boolean
}

const registryHost = globalThis as { __multichatWorkbenchPaneRegistry?: WorkbenchPaneRegistry }
if (!registryHost.__multichatWorkbenchPaneRegistry) {
  registryHost.__multichatWorkbenchPaneRegistry = {
    stores: new Map<string, UseBoundStore<StoreApi<WorkbenchStore>>>(),
    hubListenersBound: false
  }
}
const workbenchPaneStores = registryHost.__multichatWorkbenchPaneRegistry.stores

export function listWorkbenchPaneStores(): Array<{
  paneId: string
  api: UseBoundStore<StoreApi<WorkbenchStore>>
}> {
  return [...workbenchPaneStores.entries()].map(([paneId, api]) => ({ paneId, api }))
}

export function getWorkbenchPaneStore(paneId: string): UseBoundStore<StoreApi<WorkbenchStore>> | null {
  return workbenchPaneStores.get(paneId) ?? null
}

/**
 * 获取或创建自由工作台文件面板的 store 实例；重复调用幂等返回同一实例。
 */
export function getOrCreateFilePaneStore(paneId: string, createStore: (paneId: string) => UseBoundStore<StoreApi<WorkbenchStore>>): UseBoundStore<StoreApi<WorkbenchStore>> {
  const existing = workbenchPaneStores.get(paneId)
  if (existing) return existing
  const api = createStore(paneId)
  workbenchPaneStores.set(paneId, api)
  bindWorkbenchHubListeners()
  return api
}

export function registerPaneStore(paneId: string, api: UseBoundStore<StoreApi<WorkbenchStore>>): void {
  workbenchPaneStores.set(paneId, api)
  bindWorkbenchHubListeners()
}

/**
 * 销毁文件面板：尽力冲刷编辑缓冲后摘除注册、释放租约与仓库引用。
 * 调用方（面板关闭流程）应在销毁前先完成确认与保存。
 */
export function disposeFilePaneStore(paneId: string): void {
  const api = workbenchPaneStores.get(paneId)
  if (!api) return
  const state = api.getState()
  try {
    state.flushActiveEditorSync()
  } catch {
    // 组件已卸载时 flusher 可能失效，不阻断销毁
  }
  unregisterPaneFlushers(paneId)
  releaseAllDocLeasesForPane(paneId)
  if (state.workspacePath) {
    // 面板直接销毁（未走 closePaneWorkspace）时也必须注销 owner 引用计数，
    // 否则主进程注册池泄漏该根目录的 watcher 与授权。
    void releaseWorkspaceOwnerAdapter(state.workspacePath, paneId)
    releaseWorkspaceRepo(state.workspacePath, paneId)
  }
  workbenchPaneStores.delete(paneId)
}

/**
 * 退出/关闭兜底：冲刷全部已注册文件面板的编辑缓冲并尽力落盘。
 * 仅覆盖自由工作台 pane：legacy 的精细流程（htmlEditLeaveGuard 等）由 App.tsx
 * 原有逻辑先行处理，避免重复保存。
 * 返回 false 表示至少一个面板落盘失败（调用方据此否决退出）。
 */
export async function flushAllWorkbenchPaneBuffers(): Promise<boolean> {
  let allSaved = true
  for (const { paneId, api } of listWorkbenchPaneStores()) {
    if (paneId === LEGACY_FILE_PANE_ID) continue
    const state = api.getState()
    try {
      state.flushActiveEditorSync()
    } catch {
      allSaved = false
      continue
    }
    if (state.htmlVisualEditing) continue
    try {
      const annotationFlush = await state.flushDocumentAnnotations()
      if (!annotationFlush.saved) {
        allSaved = false
        continue
      }
    } catch {
      allSaved = false
      continue
    }
    if (state.isDirty || (paneId.startsWith('gfx:') && state.activeFileCategory === 'mindmap' && state.mindmapSaveHandler && !state.activeFileReadOnly)) {
      try {
        const saved = await api.getState().saveActiveFile()
        if (!saved.saved) allSaved = false
      } catch {
        allSaved = false
      }
    }
  }
  return allSaved
}

// ---- 全局监听 Hub：主进程 watcher 事件按 vault 匹配分发到各 pane ----
// 绑定标记与注册表同源跨代际共享：监听器闭包经 listWorkbenchPaneStores() 访问共享注册表，
// 旧代际闭包继续命中正确实例；若用模块级标记，模块重执行会叠加重复监听导致广播风暴。

function normalizeRootForCompare(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function bindWorkbenchHubListeners(): void {
  const registry = registryHost.__multichatWorkbenchPaneRegistry
  if (registry?.hubListenersBound) return
  if (registry) registry.hubListenersBound = true

  // 外部文件系统变更：主进程 watcher 去抖广播，按 vault 匹配各 pane 静默重扫
  window.api.workbench.onFsChanged((payload) => {
    const target = normalizeRootForCompare(payload.workspaceRoot)
    for (const { api } of listWorkbenchPaneStores()) {
      const wp = api.getState().workspacePath
      if (wp && normalizeRootForCompare(wp) === target) {
        void api.getState().handleExternalFsChanged(payload.workspaceRoot)
      }
    }
  })

  // 双链索引快照：消除过期 path 键（幽灵反链）的唯一通道，扇出到同 vault 全部 pane
  window.api.workbench.onLinksChanged((payload) => {
    const target = normalizeRootForCompare(payload.workspaceRoot)
    for (const { api } of listWorkbenchPaneStores()) {
      const wp = api.getState().workspacePath
      if (wp && normalizeRootForCompare(wp) === target) {
        api.setState({ workspaceLinks: payload.links })
      }
    }
  })

  // 聚焦 Git 刷新：仓库级锁天然同 vault 去重；legacy pane 保持仅在 workbench 模式刷新
  window.addEventListener('focus', () => {
    const productMode = useAppStore.getState().productMode
    for (const { paneId, api } of listWorkbenchPaneStores()) {
      const state = api.getState()
      const workspacePath = state.workspacePath
      if (!workspacePath) continue
      if (paneId === LEGACY_FILE_PANE_ID && productMode !== 'workbench') continue
      const repo = getWorkspaceRepo(workspacePath)
      const locks = repo?.locks ?? null
      if (!locks) {
        void state.refreshGitStatus()
        void state.refreshGitBaseline()
        continue
      }
      if (Date.now() - locks.lastGitRefreshAt >= 2500) {
        void state.refreshGitStatus()
        void state.refreshGitBaseline()
        continue
      }
      void window.api.workbench.gitRepoStamp(workspacePath)
        .then((res) => {
          if (!res.success || !res.data) return
          if (locks.lastGitRepoStamp === null) {
            locks.lastGitRepoStamp = res.data
            return
          }
          if (res.data !== locks.lastGitRepoStamp) {
            locks.lastGitRepoStamp = res.data
            const latest = api.getState()
            if (latest.workspacePath === workspacePath) {
              if (paneId !== LEGACY_FILE_PANE_ID || useAppStore.getState().productMode === 'workbench') {
                void latest.refreshGitStatus()
                void latest.refreshGitBaseline()
              }
            }
          }
        })
        .catch(() => undefined)
    }
  })
}
