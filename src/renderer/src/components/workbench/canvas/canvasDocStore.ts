/**
 * 画布共享文档状态（按 workspaceRoot::relativePath 隔离）：
 * - 同一画布在双窗格打开时共享文档数据、撤销/重做栈、修订基线与保存队列
 * - 各窗格各自持有视口、选区、子画布导航栈与伴读抽屉状态（见 WorkbenchCanvasEditor）
 * - 单次订阅 workbench:canvas-progress，严格按 (workspaceRoot, canvasPath, nodeId, runId) 路由
 */
import { create } from 'zustand'
import type {
  CanvasAiNodeMultideck,
  CanvasDocument,
  CanvasNode,
  CanvasRunProgressEvent,
  CanvasRunSnapshot
} from '../../../../../shared/types/canvas'
import {
  canvasPathKey,
  createEmptyCanvasDocument,
  parseCanvasDocument,
  serializeCanvasDocument
} from '../../../../../shared/utils/canvasFile'

export interface CanvasDocEntry {
  key: string
  workspaceRoot: string
  relativePath: string
  doc: CanvasDocument
  revision: string | null
  loaded: boolean
  loadError: string | null
  readOnlyRaw: string | null
  warnings: string[]
  migratedFrom?: 'plain' | 'v1' | 'v2'
  dirty: boolean
  saving: boolean
  saveError: string | null
  conflict: { diskContent: string; diskRevision: string } | null
  past: CanvasDocument[]
  future: CanvasDocument[]
  runs: Record<string, CanvasRunSnapshot>
  activeRunByNode: Record<string, string>
  /** 最近一次写入成功或由本地撤销触发的版本时间戳 */
  updatedAt: number
}

const MAX_HISTORY = 60
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>()
const inFlightSaves = new Map<string, Promise<boolean>>()
let progressSubscribed = false

export function canvasDocKeyOf(workspaceRoot: string, relativePath: string): string {
  const normRoot = canvasPathKey(workspaceRoot, window.api.platform)
  const normRel = canvasPathKey(relativePath, window.api.platform).replace(/^\/+/, '')
  return `${normRoot}::${normRel}`
}

function emptyEntry(workspaceRoot: string, relativePath: string): CanvasDocEntry {
  return {
    key: canvasDocKeyOf(workspaceRoot, relativePath),
    workspaceRoot,
    relativePath,
    doc: createEmptyCanvasDocument(),
    revision: null,
    loaded: false,
    loadError: null,
    readOnlyRaw: null,
    warnings: [],
    dirty: false,
    saving: false,
    saveError: null,
    conflict: null,
    past: [],
    future: [],
    runs: {},
    activeRunByNode: {},
    updatedAt: Date.now()
  }
}

interface CanvasDocStoreState {
  entries: Record<string, CanvasDocEntry>
  ensureLoaded: (workspaceRoot: string, relativePath: string, forceReload?: boolean) => Promise<void>
  applyMutation: (
    workspaceRoot: string,
    relativePath: string,
    mutator: (draft: CanvasDocument) => void,
    options?: { recordUndo?: boolean }
  ) => void
  undo: (workspaceRoot: string, relativePath: string) => boolean
  redo: (workspaceRoot: string, relativePath: string) => boolean
  scheduleSave: (workspaceRoot: string, relativePath: string) => void
  flushSave: (workspaceRoot: string, relativePath: string, force?: boolean) => Promise<boolean>
  resolveConflictReload: (workspaceRoot: string, relativePath: string) => Promise<void>
  resolveConflictOverwrite: (workspaceRoot: string, relativePath: string) => Promise<boolean>
  handleExternalChange: (workspaceRoot: string, relativePath: string) => Promise<void>
  registerStartedRun: (snapshot: CanvasRunSnapshot) => void
  applyRunEvent: (event: CanvasRunProgressEvent) => void
  syncRuns: (workspaceRoot: string, relativePath: string) => Promise<void>
  clearEntryError: (workspaceRoot: string, relativePath: string) => void
}

function cloneDoc(doc: CanvasDocument): CanvasDocument {
  return JSON.parse(JSON.stringify(doc)) as CanvasDocument
}

function ensureProgressSubscription(): void {
  if (progressSubscribed || typeof window === 'undefined' || !window.api?.workbench?.onCanvasProgress) {
    return
  }
  progressSubscribed = true
  window.api.workbench.onCanvasProgress((event) => {
    useCanvasDocStore.getState().applyRunEvent(event)
  })
}

export const useCanvasDocStore = create<CanvasDocStoreState>((set, get) => ({
  entries: {},

  ensureLoaded: async (workspaceRoot, relativePath, forceReload = false) => {
    ensureProgressSubscription()
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const current = get().entries[key]
    if (current?.loaded && !forceReload) {
      // 文档条目可能比视口活得更久。再次挂载时补查关闭期间的外部写入。
      await get().handleExternalChange(workspaceRoot, relativePath)
      return
    }

    const res = await window.api.workbench.canvasRead(workspaceRoot, relativePath)
      .catch((err: unknown) => ({ success: false, data: undefined, error: String(err) }))
    // 双宿主并发加载，或重载过程中又编辑了文档，旧响应不得替换新状态。
    if (get().entries[key] !== current) return
    if (!res.success || !res.data) {
      if (current?.dirty) {
        set({ entries: { ...get().entries, [key]: { ...current, saveError: res.error || '重载失败' } } })
        return
      }
      set((state) => ({
        entries: {
          ...state.entries,
          [key]: {
            ...(state.entries[key] ?? emptyEntry(workspaceRoot, relativePath)),
            loaded: true,
            loadError: res.error || '无法读取画布文件'
          }
        }
      }))
      return
    }

    const parsed = parseCanvasDocument(res.data.content)
    if (!parsed.ok) {
      set((state) => ({
        entries: {
          ...state.entries,
          [key]: {
            ...(state.entries[key] ?? emptyEntry(workspaceRoot, relativePath)),
            loaded: true,
            revision: res.data!.revision,
            loadError: parsed.error,
            readOnlyRaw: parsed.raw,
            past: [], future: [],
            dirty: false,
            conflict: null
          }
        }
      }))
      return
    }

    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...(state.entries[key] ?? emptyEntry(workspaceRoot, relativePath)),
          doc: parsed.doc,
          past: [], future: [],
          revision: res.data!.revision,
          loaded: true,
          loadError: null,
          readOnlyRaw: null,
          warnings: parsed.warnings,
          migratedFrom: parsed.migratedFrom,
          dirty: false,
          saveError: null,
          conflict: null,
          updatedAt: Date.now()
        }
      }
    }))
    void get().syncRuns(workspaceRoot, relativePath)
  },

  applyMutation: (workspaceRoot, relativePath, mutator, options) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const entry = get().entries[key]
    if (!entry?.loaded || entry.loadError || entry.readOnlyRaw !== null) return

    const prevDoc = entry.doc
    const nextDoc = cloneDoc(entry.doc)
    mutator(nextDoc)

    const shouldRecord = options?.recordUndo !== false
    const nextPast = shouldRecord ? [...entry.past, prevDoc].slice(-MAX_HISTORY) : entry.past
    const nextFuture: CanvasDocument[] = []

    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...entry,
          doc: nextDoc,
          past: nextPast,
          future: nextFuture,
          dirty: true,
          saveError: null,
          updatedAt: Date.now()
        }
      }
    }))

    get().scheduleSave(workspaceRoot, relativePath)
  },

  undo: (workspaceRoot, relativePath) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const entry = get().entries[key]
    if (!entry || entry.loadError || entry.past.length === 0) return false
    const targetDoc = entry.past[entry.past.length - 1]
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...entry,
          doc: targetDoc,
          past: entry.past.slice(0, -1),
          future: [cloneDoc(entry.doc), ...entry.future].slice(0, MAX_HISTORY),
          dirty: true,
          updatedAt: Date.now()
        }
      }
    }))
    get().scheduleSave(workspaceRoot, relativePath)
    return true
  },

  redo: (workspaceRoot, relativePath) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const entry = get().entries[key]
    if (!entry || entry.loadError || entry.future.length === 0) return false
    const targetDoc = entry.future[0]
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...entry,
          doc: targetDoc,
          past: [...entry.past, cloneDoc(entry.doc)].slice(-MAX_HISTORY),
          future: entry.future.slice(1),
          dirty: true,
          updatedAt: Date.now()
        }
      }
    }))
    get().scheduleSave(workspaceRoot, relativePath)
    return true
  },

  scheduleSave: (workspaceRoot, relativePath) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const existing = saveTimers.get(key)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      saveTimers.delete(key)
      void get().flushSave(workspaceRoot, relativePath)
    }, 600)
    saveTimers.set(key, timer)
  },

  flushSave: async (workspaceRoot, relativePath, force = false) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const pendingTimer = saveTimers.get(key)
    if (pendingTimer) {
      clearTimeout(pendingTimer)
      saveTimers.delete(key)
    }

    while (inFlightSaves.has(key)) {
      await inFlightSaves.get(key)
    }

    const entry = get().entries[key]
    if (!entry?.dirty) return true
    if (entry.loadError || entry.readOnlyRaw !== null || (entry.conflict && !force)) return false

    const snapshotAtSave = entry.doc
    const content = serializeCanvasDocument(entry.doc)

    set((state) => ({
      entries: {
        ...state.entries,
        [key]: { ...state.entries[key], saving: true, saveError: null }
      }
    }))

    const saveTask = (async () => {
      const res = await window.api.workbench.canvasSave(
        workspaceRoot,
        relativePath,
        content,
        entry.revision,
        force
      ).catch((err: unknown) => ({ success: false, data: undefined, error: String(err) }))
      if (!res.success || !res.data) {
        set((state) => {
          const cur = state.entries[key]
          if (!cur) return state
          return {
            entries: {
              ...state.entries,
              [key]: {
                ...cur,
                saving: false,
                saveError: res.error || '画布保存失败'
              }
            }
          }
        })
        return false
      }

      if (!res.data.saved) {
        set((state) => {
          const cur = state.entries[key]
          if (!cur) return state
          return {
            entries: {
              ...state.entries,
              [key]: {
                ...cur,
                saving: false,
                conflict: {
                  diskContent: res.data && !res.data.saved ? res.data.diskContent : '',
                  diskRevision: res.data && !res.data.saved ? res.data.diskRevision : ''
                },
                saveError: res.data && !res.data.saved ? res.data.error : '文件冲突'
              }
            }
          }
        })
        return false
      }

      set((state) => {
        const cur = state.entries[key]
        if (!cur) return state
        // 仅当保存期间没有产生新的本地修订时才清除 dirty
        const stillClean = cur.doc === snapshotAtSave
        return {
          entries: {
            ...state.entries,
            [key]: {
              ...cur,
              revision: res.data && res.data.saved ? res.data.revision : cur.revision,
              saving: false,
              dirty: !stillClean,
              saveError: null,
              conflict: null
            }
          }
        }
      })
      return true
    })()

    inFlightSaves.set(key, saveTask)
    let saved: boolean
    try {
      saved = await saveTask
    } finally {
      if (inFlightSaves.get(key) === saveTask) {
        inFlightSaves.delete(key)
      }
    }
    // 保存期间仍可编辑。离开前必须等最后一次修订也落盘；覆盖授权仅用于第一次写入。
    if (saved && get().entries[key]?.dirty) return get().flushSave(workspaceRoot, relativePath)
    return saved
  },

  resolveConflictReload: async (workspaceRoot, relativePath) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const entry = get().entries[key]
    if (!entry) return
    await get().ensureLoaded(workspaceRoot, relativePath, true)
  },

  resolveConflictOverwrite: async (workspaceRoot, relativePath) => {
    return get().flushSave(workspaceRoot, relativePath, true)
  },

  handleExternalChange: async (workspaceRoot, relativePath) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const entry = get().entries[key]
    if (!entry?.loaded) return
    const res = await window.api.workbench.canvasRead(workspaceRoot, relativePath).catch(() => null)
    if (!res?.success || !res.data || res.data.revision === entry.revision && !entry.loadError) return
    const latest = get().entries[key]
    if (!latest || latest.revision !== entry.revision || latest.saving) return
    if (!latest.dirty) {
      const parsed = parseCanvasDocument(res.data.content)
      set({ entries: {
        ...get().entries,
        [key]: {
          ...latest, revision: res.data.revision, past: [], future: [],
          conflict: null, saveError: null, updatedAt: Date.now(),
          ...(parsed.ok
            ? { doc: parsed.doc, warnings: parsed.warnings, migratedFrom: parsed.migratedFrom, loadError: null, readOnlyRaw: null }
            : { loadError: parsed.error, readOnlyRaw: parsed.raw })
        }
      } })
      return
    }

    set((state) => {
      const cur = state.entries[key]
      if (!cur) return state
      return {
        entries: {
          ...state.entries,
          [key]: {
            ...cur,
            conflict: { diskContent: res.data!.content, diskRevision: res.data!.revision },
            saveError: '画布已在外部被修改，请选择重载或覆盖保存'
          }
        }
      }
    })
  },

  registerStartedRun: (snapshot) => {
    ensureProgressSubscription()
    const key = canvasDocKeyOf(snapshot.workspaceRoot, snapshot.canvasPath)
    set((state) => {
      const cur = state.entries[key]
      if (!cur) return state
      const live = cur.runs[snapshot.runId]
      // 主进程可能先推送进度甚至终态，后返回 startRun 的早期快照。
      const run = live && live.seq >= snapshot.seq
        ? { ...live, prompt: snapshot.prompt, modelLabel: snapshot.modelLabel }
        : snapshot
      const finished = ['done', 'failed', 'cancelled'].includes(run.phase)
      return {
        entries: {
          ...state.entries,
          [key]: {
            ...cur,
            runs: { ...cur.runs, [snapshot.runId]: run },
            activeRunByNode: finished ? cur.activeRunByNode : { ...cur.activeRunByNode, [snapshot.nodeId]: snapshot.runId }
          }
        }
      }
    })
  },

  applyRunEvent: (event) => {
    const key = canvasDocKeyOf(event.workspaceRoot, event.canvasPath)
    const entry = get().entries[key]
    if (!entry) return

    const existingRun = entry.runs[event.runId]
    if (existingRun && event.seq <= existingRun.seq) return

    // 校验写入权：只允许当前节点绑定的活跃 runId 推进节点状态
    const ownerRunId = entry.activeRunByNode[event.nodeId]
    const isOwner = !ownerRunId || ownerRunId === event.runId
    const nextPreview =
      event.preview !== undefined
        ? event.mode === 'append'
          ? (existingRun?.preview ?? '') + event.preview
          : event.preview
        : (existingRun?.preview ?? '')

    const nextRun: CanvasRunSnapshot = {
      runId: event.runId,
      workspaceRoot: event.workspaceRoot,
      canvasPath: event.canvasPath,
      nodeId: event.nodeId,
      clientRequestId: event.clientRequestId,
      modelLabel: existingRun?.modelLabel ?? event.result?.targetLabel ?? 'AI',
      prompt: existingRun?.prompt ?? '',
      phase: event.phase,
      preview: nextPreview,
      statusText: event.statusText ?? existingRun?.statusText,
      result: event.result ?? existingRun?.result,
      error: event.error ?? existingRun?.error,
      seq: event.seq,
      createdAt: existingRun?.createdAt ?? event.createdAt,
      updatedAt: event.createdAt
    }

    const isTerminal = event.phase === 'done' || event.phase === 'failed' || event.phase === 'cancelled'
    const nextActiveByNode = { ...entry.activeRunByNode }
    if (isTerminal && nextActiveByNode[event.nodeId] === event.runId) {
      delete nextActiveByNode[event.nodeId]
    } else if (!isTerminal && isOwner) {
      nextActiveByNode[event.nodeId] = event.runId
    }

    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...state.entries[key],
          runs: { ...state.entries[key].runs, [event.runId]: nextRun },
          activeRunByNode: nextActiveByNode
        }
      }
    }))

    if (!isOwner || !isTerminal) return

    if (event.phase === 'done' && event.result) {
      const committedResult = event.result
      get().applyMutation(
        event.workspaceRoot,
        event.canvasPath,
        (draft) => {
          const idx = draft.nodes.findIndex((n) => n.id === event.nodeId)
          if (idx === -1) return
          const node = draft.nodes[idx]
          if (!node.multideck || !('kind' in node.multideck) || node.multideck.kind !== 'ai-node') return
          const md = node.multideck as CanvasAiNodeMultideck
          const cfg = md.draft ?? md.current
          if (!cfg) return
          if (md.current) {
            md.history = [...md.history, JSON.parse(JSON.stringify(md.current))]
          }
          const versionId = `v${md.history.length + 1}`
          const nextVersion = {
            ...JSON.parse(JSON.stringify(cfg)),
            versionId,
            createdAt: Date.now(),
            ...(committedResult.file ? { file: committedResult.file } : { text: committedResult.text ?? '' })
          }
          md.current = nextVersion
          md.draft = null
          md.editing = false
          md.tweakOpen = false
          md.error = undefined

          const baseNode: CanvasNode = committedResult.file
            ? {
                id: node.id,
                type: 'file',
                file: committedResult.file,
                x: node.x,
                y: node.y,
                width: node.width,
                height: Math.max(node.height, cfg.output === 'map' ? 250 : 220),
                ...(node.color ? { color: node.color } : {}),
                multideck: md,
                ...(node.extras ? { extras: node.extras } : {})
              }
            : {
                id: node.id,
                type: 'text',
                text: committedResult.text ?? '',
                x: node.x,
                y: node.y,
                width: node.width,
                height: Math.max(node.height, 220),
                ...(node.color ? { color: node.color } : {}),
                multideck: md,
                ...(node.extras ? { extras: node.extras } : {})
              }
          draft.nodes[idx] = baseNode
        },
        { recordUndo: true }
      )
      void get()
        .flushSave(event.workspaceRoot, event.canvasPath)
        .then((ok) => {
          if (ok) void window.api.workbench.canvasAck(event.runId)
        })
    } else if (event.phase === 'failed' || event.phase === 'cancelled') {
      get().applyMutation(
        event.workspaceRoot,
        event.canvasPath,
        (draft) => {
          const node = draft.nodes.find((n) => n.id === event.nodeId)
          if (!node?.multideck || !('kind' in node.multideck) || node.multideck.kind !== 'ai-node') return
          node.multideck.error = event.phase === 'cancelled' ? '已停止生成' : event.error || '生成失败'
          if (!node.multideck.current) {
            node.multideck.editing = true
          }
        },
        { recordUndo: false }
      )
    }
  },

  syncRuns: async (workspaceRoot, relativePath) => {
    const res = await window.api.workbench.canvasRuns(workspaceRoot, relativePath)
    if (!res.success || !res.data) return
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    const pendingResults = new Set<string>()
    set((state) => {
      const cur = state.entries[key]
      if (!cur) return state
      const runs = { ...cur.runs }
      const activeRunByNode = { ...cur.activeRunByNode }
      for (const snap of res.data!) {
        if (runs[snap.runId] && runs[snap.runId].seq >= snap.seq) continue
        if (snap.phase === 'done') pendingResults.add(snap.runId)
        runs[snap.runId] = snap
        if (!['done', 'failed', 'cancelled'].includes(snap.phase)) {
          activeRunByNode[snap.nodeId] = snap.runId
        }
      }
      return {
        entries: {
          ...state.entries,
          [key]: { ...cur, runs, activeRunByNode }
        }
      }
    })
    for (const snap of res.data) {
      if (pendingResults.has(snap.runId) && snap.result) {
        const cur = get().entries[key]
        const existing = cur?.runs[snap.runId]
        const replaySeq = (existing?.seq ?? snap.seq) + 1
        get().applyRunEvent({
          runId: snap.runId,
          workspaceRoot: snap.workspaceRoot,
          canvasPath: snap.canvasPath,
          nodeId: snap.nodeId,
          clientRequestId: snap.clientRequestId,
          seq: replaySeq,
          phase: 'done',
          mode: 'replace',
          preview: snap.preview,
          statusText: snap.statusText,
          result: snap.result,
          createdAt: snap.createdAt
        })
      }
    }
  },

  clearEntryError: (workspaceRoot, relativePath) => {
    const key = canvasDocKeyOf(workspaceRoot, relativePath)
    set((state) => {
      const cur = state.entries[key]
      if (!cur) return state
      return {
        entries: {
          ...state.entries,
          [key]: { ...cur, saveError: null }
        }
      }
    })
  }
}))
