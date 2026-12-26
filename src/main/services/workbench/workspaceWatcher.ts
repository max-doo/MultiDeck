import { BrowserWindow } from 'electron'
import path from 'path'
import fs from 'fs'
import {
  HARD_HIDDEN_OS_NAMES,
  INTERNAL_DIR_NAMES,
  isUnconditionalNoiseDirName,
  MULTIDECK_HIDDEN_SUBDIR_SET
} from '../workbenchVisibility'
import { authorizeWorkspaceRoot, normalizeWatchKey } from './workspacePaths'
import {
  getCachedWorkspaceLinks,
  queueWorkspaceLinkInvalidation,
  queueWorkspaceLinkUpdate
} from './workspaceIndex'

// 行业通行做法（VS Code / chokidar）：单递归 watcher + 事件聚合去抖后整树重扫，
// 不做增量 patch —— rename 成对事件、目录递归事件顺序、ReadDirectoryChanges
// 缓冲溢出丢事件都会让增量模型漂移，去抖后重扫保证最终一致。

const WATCH_DEBOUNCE_MS = 350
// 应用自身写操作（create/rename/delete/write/import/saveImage）的抑制窗口：
// 自写事件先被标记，去抖期内的广播视为回声丢弃，避免保存时每 1.2s 触发整树重扫
const SELF_WRITE_WINDOW_MS = 800

interface WorkbenchWatcherState {
  watcher: fs.FSWatcher
  debounceTimer: NodeJS.Timeout | null
  selfWriteUntil: number
  changedPaths: Set<string>
  /** ReadDirectoryChanges 缓冲溢出（fileName 为 null）时置位：双链快照整表作废 */
  linksFullInvalidate: boolean
}

const workbenchWatchers = new Map<string, WorkbenchWatcherState>()

/**
 * 判断 fs.watch 事件路径是否属于工作区高噪/隐藏目录：
 * 与 readTree 无条件隐藏规则对齐（.git、.trash、.multideck 内部子目录、依赖与虚拟环境目录等），
 * 保留 .gitignore 与 .multideck/image、task-results、downloads 等可见产物变化以便及时刷新。
 */
function isWatchIgnoredPath(relativeOrName: string): boolean {
  const normalized = relativeOrName.split('\\').join('/').replace(/^\/+|\/+$/g, '')
  if (!normalized) return false
  const segments = normalized.split('/')
  const first = segments[0].toLowerCase()
  if (INTERNAL_DIR_NAMES.has(first)) return true
  if (first === '.multideck') {
    if (segments.length === 1) return false
    return MULTIDECK_HIDDEN_SUBDIR_SET.has(segments[1].toLowerCase())
  }
  for (const segment of segments) {
    const lower = segment.toLowerCase()
    if (
      HARD_HIDDEN_OS_NAMES.has(lower) ||
      segment.startsWith('.__mdrun-') ||
      isUnconditionalNoiseDirName(segment)
    ) {
      return true
    }
  }
  return false
}

/** 导图扫描与文件树共用同一份忽略规则：文件树里看不见的目录里也不可能有库成员。 */
export const isWorkspaceIgnoredPath = isWatchIgnoredPath

/**
 * 工作区文件系统事件订阅（去抖后按批触发，与广播同一时机）：
 * 导图扫描缓存失效等主进程内消费方复用这条管道，不再自建逐目录 watcher。
 * 注意不能挂在广播路径上：自写抑制窗口会把同批次的外部改动一起吞掉，
 * 因此监听器在去抖回调里无条件触发——是否视为外部变更由消费方按指纹自判。
 */
type WorkspaceFsListener = (workspaceRoot: string) => void
const workspaceFsListeners = new Set<WorkspaceFsListener>()

export function onWorkspaceFsEvent(listener: WorkspaceFsListener): () => void {
  workspaceFsListeners.add(listener)
  return () => { workspaceFsListeners.delete(listener) }
}

function notifyWorkspaceFsListeners(resolvedRoot: string): void {
  for (const listener of workspaceFsListeners) {
    try { listener(resolvedRoot) } catch { /* 监听器异常不影响事件管线 */ }
  }
}

function broadcastFsChanged(resolvedRoot: string): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('workbench:fs-changed', { workspaceRoot: resolvedRoot })
    }
  }
}

export function watchWorkspace(workspaceRoot: string): void {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return
  const key = normalizeWatchKey(workspaceRoot)
  if (workbenchWatchers.has(key)) return

  const resolvedRoot = path.resolve(workspaceRoot)
  // 打开工作区即授权导图类 IPC；watch 与 readTree 是渲染层打开工作区的必经动作。
  authorizeWorkspaceRoot(resolvedRoot)
  let watcher: fs.FSWatcher
  try {
    // recursive: Windows/macOS 原生递归；Linux (Electron ≥30, inotify) 亦支持。
    // 目录不存在或被删时 fs.watch 直接抛错，交给外层兜底
    watcher = fs.watch(resolvedRoot, { recursive: true, persistent: false }, (_eventType, fileName) => {
      // .git / .multideck / node_modules / .venv / __pycache__ 等内部或高噪目录不触发整树重扫与 Git 刷新
      if (fileName && isWatchIgnoredPath(String(fileName))) return
      const state = workbenchWatchers.get(key)
      if (!state) return
      if (fileName) {
        state.changedPaths.add(String(fileName).split('\\').join('/'))
      } else {
        // ReadDirectoryChanges 缓冲溢出时 fileName 为 null：事件细节丢失，
        // 双链快照无法按路径索引，保守整表作废退化为全量重扫
        state.linksFullInvalidate = true
      }
      if (state.debounceTimer) clearTimeout(state.debounceTimer)
      state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null
        // 主进程内监听器无条件先收到本批事件（与自写抑制解耦）：
        // 导图扫描失效依赖指纹比对区分自写/外部，事件本身不能丢。
        notifyWorkspaceFsListeners(resolvedRoot)
        // 双链快照与广播解耦：自写与外部改动都要落到索引，
        // 覆盖导图后台生成等不经过渲染层保存链路的写盘路径。
        const pendingPaths = [...state.changedPaths]
        state.changedPaths.clear()
        // 自写抑制判定在去抖回调触发时捕捉：索引耗时不应把自写回声放大成外部变更广播，
        // 否则每次保存都会触发一次整树重扫
        const suppressFsBroadcast = Date.now() < state.selfWriteUntil
        if (state.linksFullInvalidate) {
          state.linksFullInvalidate = false
          // 进队列删，避免在途扫描完成后把过期快照写回缓存
          void queueWorkspaceLinkInvalidation(resolvedRoot)
        }
        if (pendingPaths.length > 0) {
          void queueWorkspaceLinkUpdate(resolvedRoot, pendingPaths).finally(() => {
            // 索引落盘后无条件通知一次双链快照：重命名/删除这类自写操作
            // 不会广播 fs-changed，渲染层靠这条消息消除过期快照，
            // 否则会残留重命名前的 path 键（幽灵反链/自引用误列）。
            const links = getCachedWorkspaceLinks(resolvedRoot)
            if (links) {
              for (const win of BrowserWindow.getAllWindows()) {
                if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
                  win.webContents.send('workbench:links-changed', { workspaceRoot: resolvedRoot, links })
                }
              }
            }
            // fs-changed 广播必须在索引落盘之后：渲染层收到后会立刻拉取快照，
            // 否则缓存更新还在途，拿到的是改动前的过期数据。
            if (!suppressFsBroadcast) broadcastFsChanged(resolvedRoot)
          })
          return
        }
        if (!suppressFsBroadcast) broadcastFsChanged(resolvedRoot)
      }, WATCH_DEBOUNCE_MS)
    })
  } catch {
    return
  }

  watcher.on('error', () => {
    unwatchWorkspace(resolvedRoot)
  })

  workbenchWatchers.set(key, { watcher, debounceTimer: null, selfWriteUntil: 0, changedPaths: new Set(), linksFullInvalidate: false })
}

export function unwatchWorkspace(workspaceRoot: string): void {
  const key = normalizeWatchKey(workspaceRoot)
  const state = workbenchWatchers.get(key)
  if (!state) return
  workbenchWatchers.delete(key)
  if (state.debounceTimer) clearTimeout(state.debounceTimer)
  try {
    state.watcher.close()
  } catch {
    // watcher 已关闭时忽略
  }
}

export function unwatchAllWorkspaces(): void {
  for (const state of workbenchWatchers.values()) {
    if (state.debounceTimer) clearTimeout(state.debounceTimer)
    try {
      state.watcher.close()
    } catch {
      // noop
    }
  }
  workbenchWatchers.clear()
}

/**
 * 标记工作区即将发生一次应用内写操作；窗口期内的 fs 事件视为自身回声，不广播。
 * 窗口取写操作开始的时刻，写操作随后立即落盘（原子 rename 或 rm），
 * 800ms 覆盖正常事件延迟；外部恰在同窗口的改动随下一次事件到达，仅延迟不显式刷新。
 */
export function markWorkspaceSelfWrite(workspaceRoot: string): void {
  const state = workbenchWatchers.get(normalizeWatchKey(workspaceRoot))
  if (state) {
    state.selfWriteUntil = Date.now() + SELF_WRITE_WINDOW_MS
  }
}
