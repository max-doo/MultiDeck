/**
 * MultiDeck 无限画布编辑器主组件（一期完整闭环）：
 * - 文档工作台 & 自由组合文件面板双宿主通用
 * - 嵌套 .canvas 子画布钻入与面包屑返回
 * - 文件树文件/文件夹拖入（文件夹一键变分组 + 子卡片）
 * - 剪贴板截图 Ctrl+V 落盘 画布资源/<画布名>/ 与本地图片导入
 * - 短 MD 卡片内轻编辑 + 块拖摘
 * - 画布内 AI 文字提问（API 流式优先 + 网页 AI 可选，结果不遮挡微调）
 * - 悬浮栏「发往右侧 AI / 发往 Agent」（不自动发送）
 * - 顶栏生成记录 Popover、分区大纲与打包为子画布、JSON v3 / 通用副本导出
 */
import {
  cloneElement,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
  type SetStateAction
} from 'react'
import {
  CANVAS_OUTPUT_DIR,
  type CanvasAiConfig,
  type CanvasAiNodeMultideck,
  type CanvasAiOutputMode,
  type CanvasAiTarget,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasExcerptSource,
  type CanvasFileNode,
  type CanvasGroupNode,
  type CanvasNode,
  type CanvasRunMaterial,
  type CanvasSide,
  type CanvasTargetOption,
  type CanvasTextNode
} from '../../../../../shared/types/canvas'
import { MINDMAPS_DIR } from '../../../../../shared/utils/mindmapFile'
import { getFileCategory, type WorkbenchFileNode } from '../../../../../shared/types/workbench'
import {
  canvasPathKey,
  computeInputDigest,
  computeNodeStaleState,
  computeNodesBounds,
  findNonOverlappingPosition,
  groupContainsNode,
  isAiCanvasNode,
  isPlainTextCanvasNode,
  parseCanvasDocument,
  rectsOverlap,
  serializeCanvasDocument,
  wouldCreateAiCycle
} from '../../../../../shared/utils/canvasFile'
import {
  cloneCanvasClipboard,
  decodeCanvasClipboard,
  encodeCanvasClipboard,
  expandCanvasSelection
} from '../../../../../shared/utils/canvasClipboard'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { useAppStore } from '../../../store/appStore'
import { useFilePaneId, useSurfaceActive, useWorkbenchPaneStoreApi } from '../../../store/workbenchPaneContext'
import { AppIcon } from '../../icons/AppIcon'
import { sendSelectionToWorkbenchAgent } from '../agentSelection'
import { MC_MARKDOWN_BLOCK_MIME, endMarkdownBlockDrag, peekMarkdownBlockDrag } from '../markdown/blockDragState'
import { useIsMarkdownDarkCanvas } from '../markdown/darkCanvasContext'
import WorkbenchImageLightbox, { type LightboxImageItem } from '../WorkbenchImageLightbox'
import { CanvasEdges, anchorOf, findDerivedAiInput, nearestSide, nodeMid } from './CanvasEdges'
import { CanvasEdgeModal, CanvasRunsPopover } from './CanvasModals'
import CanvasFolderPickerModal from './CanvasFolderPickerModal'
import CanvasFilePickerModal from './CanvasFilePickerModal'
import { CanvasAiPromptPanel } from './CanvasAiPromptPanel'
import { CanvasNodeCard } from './CanvasNodeCard'
import { CanvasViewport, MIN_CANVAS_ZOOM, zoomAt, type CanvasViewportState } from './CanvasViewport'
import { registerCanvasHandle, touchCanvasHandle } from './canvasCaptureBus'
import { canvasDocKeyOf, useCanvasDocStore } from './canvasDocStore'

interface DragInteraction {
  kind: 'move' | 'resize' | 'box' | 'wire'
  startClientX: number
  startClientY: number
  startWorld: { x: number; y: number }
  pointerId: number
  collapseOnClick?: boolean
  prevSelection: Set<string>
  moved: boolean
  nodeId?: string
  side?: CanvasSide
  items?: Array<{ id: string; x: number; y: number }>
  origRect?: { x: number; y: number; width: number; height: number }
  wireStart?: { x: number; y: number; dx: number; dy: number }
}

function makeId(prefix = 'n'): string {
  const rand = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    : `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 6)}`
  return `${prefix}_${rand}`
}

// Same-workspace tokens are intentionally process-local: clipboard text never
// exposes an absolute workspace path and cannot misbind references in another vault.
const clipboardWorkspaceTokens = new Map<string, string>()
const EMPTY_NODES: CanvasNode[] = []
function clipboardWorkspaceToken(workspacePath: string): string {
  const key = canvasPathKey(workspacePath, window.api.platform)
  let token = clipboardWorkspaceTokens.get(key)
  if (!token) {
    token = makeId('clip')
    clipboardWorkspaceTokens.set(key, token)
  }
  return token
}

function baseName(p: string): string {
  return p.split('/').pop() || p
}

let plainTextProbe: HTMLDivElement | null = null

/** 纯文本节点默认单行不折行：按文字实测贴合尺寸（含内边距与描边） */
function measurePlainTextNodeSize(text: string): { width: number; height: number } {
  if (typeof document === 'undefined') return { width: 160, height: 30 }
  if (!plainTextProbe) {
    plainTextProbe = document.createElement('div')
    plainTextProbe.className = 'text-body'
    plainTextProbe.style.cssText =
      'position:fixed;left:-9999px;top:-9999px;visibility:hidden;white-space:pre;width:max-content;padding:4px 10px;border:1px solid;line-height:21px'
    document.body.appendChild(plainTextProbe)
  }
  plainTextProbe.textContent = text || '双击编辑文本卡片…'
  const rect = plainTextProbe.getBoundingClientRect()
  return { width: Math.max(96, Math.ceil(rect.width)), height: Math.max(30, Math.ceil(rect.height)) }
}

type CanvasFolderPickerState =
  | { kind: 'convert'; nodeId: string; dir: string; fileName: string }
  | { kind: 'ai-output'; nodeId: string; dir: string }

const LAST_OUTPUT_DIR_PREFIX = 'multideck.canvas.lastOutputDir:'

function readRememberedOutputDir(workspacePath: string): string | null {
  try {
    return localStorage.getItem(`${LAST_OUTPUT_DIR_PREFIX}${workspacePath}`)
  } catch {
    return null
  }
}

function rememberOutputDir(workspacePath: string, dir: string): void {
  try {
    localStorage.setItem(`${LAST_OUTPUT_DIR_PREFIX}${workspacePath}`, dir)
  } catch {
    // 本地存储不可用时仅放弃记忆，不影响本次保存
  }
}

const LAST_CANVAS_TARGET_KEY = 'multideck.canvas.lastAiTarget'

function readLastCanvasTarget(): CanvasAiTarget | null {
  try {
    const raw = localStorage.getItem(LAST_CANVAS_TARGET_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const t = parsed as Record<string, unknown>
    const label = typeof t.label === 'string' ? { label: t.label } : {}
    if (t.kind === 'api' && typeof t.providerId === 'string' && typeof t.modelId === 'string') {
      return { kind: 'api' as const, providerId: t.providerId, modelId: t.modelId, ...label }
    }
    if (t.kind === 'web' && typeof t.platformId === 'string') {
      return { kind: 'web' as const, platformId: t.platformId, ...label }
    }
    return null
  } catch {
    return null
  }
}

function rememberCanvasTarget(target: CanvasAiTarget): void {
  try {
    localStorage.setItem(LAST_CANVAS_TARGET_KEY, JSON.stringify(target))
  } catch {
    // 本地存储不可用时仅放弃记忆，不影响本次使用
  }
}

function isSameCanvasTarget(a: CanvasAiTarget, b: CanvasAiTarget): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'api' && b.kind === 'api') return a.providerId === b.providerId && a.modelId === b.modelId
  if (a.kind === 'web' && b.kind === 'web') return a.platformId === b.platformId
  return false
}

function sanitizeDocFileName(raw: string): string {
  const cleaned = raw.trim().replace(/[<>:"/\\|?*]/g, '-').replace(/\.md$/i, '').trim()
  return cleaned || '卡片笔记'
}

function defaultOutputDirFor(output: CanvasAiOutputMode): string {
  return output === 'map' ? MINDMAPS_DIR : CANVAS_OUTPUT_DIR
}

function formatTimeStamp(): string {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function findNodeInTree(tree: readonly WorkbenchFileNode[], relPath: string): WorkbenchFileNode | null {
  const target = canvasPathKey(relPath, window.api.platform)
  for (const node of tree) {
    if (canvasPathKey(node.path, window.api.platform) === target) return node
    if (node.children?.length) {
      const hit = findNodeInTree(node.children, relPath)
      if (hit) return hit
    }
  }
  return null
}

const DEFAULT_VIEWPORT: CanvasViewportState = { x: 80, y: 80, k: 1 }

export default function WorkbenchCanvasEditor({ isActive = true }: { isActive?: boolean }): JSX.Element {
  const surfaceActive = useSurfaceActive()
  const paneId = useFilePaneId()
  const hostVisible = useAppStore((s) => s.productMode === (paneId ? 'free_workbench' : 'workbench'))
  const editorRef = useRef<HTMLDivElement>(null)
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const rootTabFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const fileTree = useWorkbenchStore((s) => s.fileTree)
  const openFile = useWorkbenchStore((s) => s.openFile)
  const loadFileTree = useWorkbenchStore((s) => s.loadFileTree)
  const createFolder = useWorkbenchStore((s) => s.createFolder)
  const askAi = useWorkbenchStore((s) => s.askAi)
  const isDark = useIsMarkdownDarkCanvas()

  // 子画布导航栈（每个窗格独立）
  const [navStack, setNavStack] = useState<string[]>(() => (rootTabFilePath ? [rootTabFilePath] : []))
  useEffect(() => {
    if (rootTabFilePath) {
      setNavStack([rootTabFilePath])
      setSelectedIds(new Set())
      setSelectedEdgeId(null)
      setLightboxIndex(null)
    }
  }, [rootTabFilePath])

  const activeCanvasPath = navStack[navStack.length - 1] ?? rootTabFilePath ?? ''
  const docKey = workspacePath && activeCanvasPath ? canvasDocKeyOf(workspacePath, activeCanvasPath) : ''
  const docEntry = useCanvasDocStore((s) => (docKey ? s.entries[docKey] : undefined))
  const ensureLoaded = useCanvasDocStore((s) => s.ensureLoaded)
  const applyMutation = useCanvasDocStore((s) => s.applyMutation)
  const undoDoc = useCanvasDocStore((s) => s.undo)
  const redoDoc = useCanvasDocStore((s) => s.redo)
  const flushSave = useCanvasDocStore((s) => s.flushSave)
  const resolveConflictReload = useCanvasDocStore((s) => s.resolveConflictReload)
  const resolveConflictOverwrite = useCanvasDocStore((s) => s.resolveConflictOverwrite)
  const handleExternalChange = useCanvasDocStore((s) => s.handleExternalChange)
  const registerStartedRun = useCanvasDocStore((s) => s.registerStartedRun)

  // 每窗格独立的视口与交互态
  const [viewportByPath, setViewportByPath] = useState<Record<string, CanvasViewportState>>({})
  const viewport = viewportByPath[activeCanvasPath] ?? DEFAULT_VIEWPORT
  const currentViewport = useRef(viewport)
  currentViewport.current = viewport
  const setViewport = useCallback(
    (next: SetStateAction<CanvasViewportState>) => {
      if (!activeCanvasPath) return
      setViewportByPath((prev) => ({
        ...prev,
        [activeCanvasPath]: typeof next === 'function' ? next(prev[activeCanvasPath] ?? DEFAULT_VIEWPORT) : next
      }))
    },
    [activeCanvasPath]
  )

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null)
  useEffect(() => {
    if (selectedIds.size > 0) setSelectedEdgeId(null)
  }, [selectedIds])
  const textDraft = useRef<{ key: string; id: string; text: string; original: string } | null>(null)
  const [editingInlineId, setEditingInlineId] = useState<string | null>(null)
  const [interactiveNodeId, setInteractiveNodeId] = useState<string | null>(null)
  const [promptAutoFocusId, setPromptAutoFocusId] = useState<string | null>(null)
  useEffect(() => {
    if (interactiveNodeId && !selectedIds.has(interactiveNodeId)) setInteractiveNodeId(null)
  }, [interactiveNodeId, selectedIds])
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [sectionsOpen, setSectionsOpen] = useState(false)
  const [runsOpen, setRunsOpen] = useState(false)
  const [editingEdge, setEditingEdge] = useState<CanvasEdge | null>(null)
  const [isFocus, setIsFocus] = useState(false)
  const [toast, setToast] = useState<string | null>(null)
  const [availableTargets, setAvailableTargets] = useState<CanvasTargetOption[]>([])
  const [rubberBox, setRubberBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  const [wirePreview, setWirePreview] = useState<{
    fromX: number; fromY: number; fromDx: number; fromDy: number; toX: number; toY: number
  } | null>(null)
  const [wireTargetId, setWireTargetId] = useState<string | null>(null)
  const [wireCreateMenu, setWireCreateMenu] = useState<{
    screenX: number; screenY: number; worldX: number; worldY: number; fromNodeId: string; fromSide: CanvasSide
  } | null>(null)
  const [addInputMenu, setAddInputMenu] = useState<{ nodeId: string; x: number; y: number } | null>(null)
  const [fileCache, setFileCache] = useState<Record<string, { text?: string; imageUrl?: string }>>({})
  const [subCanvasCache, setSubCanvasCache] = useState<
    Record<string, { nodes: Array<{ x: number; y: number; width: number; height: number; type: string }>; contentCount: number; groupCount: number }>
  >({})
  // 被引用文件在磁盘上已不存在（删除/移动）：保留节点与连线，仅在卡片上提示并允许手动移除引用
  const [missingFiles, setMissingFiles] = useState<Record<string, true>>({})
  const [fsTick, setFsTick] = useState(0)
  const [folderPicker, setFolderPicker] = useState<CanvasFolderPickerState | null>(null)
  const [filePickerOpen, setFilePickerOpen] = useState(false)

  const containerRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dragRef = useRef<DragInteraction | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleInstanceIdRef = useRef(makeId('cnv_inst'))
  const fittedPathsRef = useRef<Set<string>>(new Set())
  const recentTargetRef = useRef<CanvasAiTarget | null>(readLastCanvasTarget())
  const attemptedFilesRef = useRef<Set<string>>(new Set())
  // 本次会话中确认过存在的引用文件：用于区分「打开前已缺失」与「使用中被删除」的提示
  const knownPresentRef = useRef<Set<string>>(new Set())
  const [dragPreview, setDragPreview] = useState<Map<string, Partial<Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>>> | null>(null)
  const editable = Boolean(docEntry?.loaded && !docEntry.loadError && docEntry.readOnlyRaw === null)
  const cancelDrag = useCallback(() => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (drag.kind === 'box') setSelectedIds(drag.prevSelection)
    setDragPreview(null)
    setRubberBox(null)
    setWirePreview(null)
    setWireTargetId(null)
  }, [])

  useEffect(() => {
    if (!isActive || !editable) {
      cancelDrag()
      setSectionsOpen(false)
      setRunsOpen(false)
      setLightboxIndex(null)
      setWireCreateMenu(null)
      setAddInputMenu(null)
      setEditingEdge(null)
      setIsFocus(false)
    }
  }, [isActive, editable, cancelDrag])

  useEffect(() => {
    cancelDrag()
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
    setEditingInlineId(null)
    setEditingEdge(null)
    setWireCreateMenu(null)
    setAddInputMenu(null)
    setSectionsOpen(false)
    setRunsOpen(false)
  }, [docKey, cancelDrag])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 2400)
  }, [])

  // 标记引用文件缺失：清空旧预览缓存并保留节点/连线；仅在「本次会话中曾存在」时提示一次
  const markFileMissing = useCallback((rel: string, missing: boolean) => {
    setMissingFiles((prev) => {
      const has = Boolean(prev[rel])
      if (has === missing) return prev
      if (missing) return { ...prev, [rel]: true }
      const next = { ...prev }
      delete next[rel]
      return next
    })
    if (!missing) return
    setFileCache((prev) => {
      if (!(rel in prev)) return prev
      const next = { ...prev }
      delete next[rel]
      return next
    })
    setSubCanvasCache((prev) => {
      if (!(rel in prev)) return prev
      const next = { ...prev }
      delete next[rel]
      return next
    })
    if (knownPresentRef.current.has(rel)) {
      knownPresentRef.current.delete(rel)
      showToast(`文件已删除或移动：${baseName(rel)}（节点与连线已保留）`)
    }
  }, [showToast])

  // 初始加载画布
  useEffect(() => {
    attemptedFilesRef.current.clear()
    knownPresentRef.current.clear()
    setFileCache({})
    setSubCanvasCache({})
    setMissingFiles({})
  }, [workspacePath])

  useEffect(() => {
    if (!workspacePath || !activeCanvasPath) return
    void ensureLoaded(workspacePath, activeCanvasPath)
  }, [workspacePath, activeCanvasPath, ensureLoaded])

  const navigateCanvas = useCallback(async (relativePath: string): Promise<void> => {
    if (!workspacePath || relativePath === activeCanvasPath) return
    if (!await flushSave(workspacePath, activeCanvasPath)) return
    if (useCanvasDocStore.getState().entries[docKey]?.dirty) return
    setNavStack((prev) => {
      if (prev.at(-1) !== activeCanvasPath) return prev
      const index = prev.indexOf(relativePath)
      return index < 0 ? [...prev, relativePath] : prev.slice(0, index + 1)
    })
    setLightboxIndex(null)
  }, [workspacePath, activeCanvasPath, docKey, flushSave])

  // 加载可用 AI 渠道（API 优先，网页 AI 可选）
  useEffect(() => {
    if (!isActive) return
    let alive = true
    void window.api.workbench.canvasTargets('text').then((res) => {
      if (!alive || !res.success || !res.data) return
      setAvailableTargets(res.data)
      const preferred = recentTargetRef.current
      const remembered = preferred && res.data.find(
        (t) => t.available && isSameCanvasTarget(t.target, preferred)
      )
      if (remembered) {
        recentTargetRef.current = remembered.target
      } else {
        const firstApi = res.data.find((t) => t.channel === 'api' && t.available)
        const firstAny = res.data.find((t) => t.available)
        recentTargetRef.current = firstApi?.target ?? firstAny?.target ?? null
      }
      if (recentTargetRef.current) rememberCanvasTarget(recentTargetRef.current)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [isActive])

  // 注册 canvasSaveHandler 接管 Ctrl+S / 切标签 / 退出保存
  useEffect(() => {
    if (!surfaceActive) return
    const store = wbStoreApi.getState()
    const handler = async () => {
      if (!workspacePath || !activeCanvasPath) return { saved: true as const }
      const ok = await flushSave(workspacePath, activeCanvasPath)
      if (!ok) {
        const entry = useCanvasDocStore.getState().entries[canvasDocKeyOf(workspacePath, activeCanvasPath)]
        return {
          saved: false as const,
          reason: (entry?.conflict ? 'conflict' : 'error') as 'conflict' | 'error',
          error: entry?.saveError || '画布保存失败'
        }
      }
      return { saved: true as const }
    }
    store.setCanvasSaveHandler(handler)
    return () => {
      if (wbStoreApi.getState().canvasSaveHandler === handler) {
        wbStoreApi.getState().setCanvasSaveHandler(null)
      }
    }
  }, [surfaceActive, wbStoreApi, workspacePath, activeCanvasPath, flushSave])

  useEffect(() => {
    const store = wbStoreApi.getState()
    if (!surfaceActive || store.activeFilePath !== rootTabFilePath || !docEntry?.loaded) return
    if (docEntry.dirty) store.markActiveFileDirty()
    else store.unmarkActiveFileDirty()
  }, [surfaceActive, wbStoreApi, rootTabFilePath, docEntry?.loaded, docEntry?.dirty])

  // 外部变更监听（如内置 canvas Skill 写入或外部工具编辑）
  useEffect(() => {
    if (!workspacePath || !activeCanvasPath) return
    const unsub = window.api.workbench.onFsChanged((payload) => {
      if (canvasPathKey(payload.workspaceRoot, window.api.platform) !== canvasPathKey(workspacePath, window.api.platform)) {
        return
      }
      void handleExternalChange(workspacePath, activeCanvasPath)
      // 仅触发存在性与内容原位复核（stale-while-revalidate），不清空现有预览缓存，避免导图闪烁与误报「输入已更新」
      setFsTick((t) => t + 1)
    })
    return unsub
  }, [workspacePath, activeCanvasPath, handleExternalChange])

  const doc = docEntry?.doc
  // 另一视口或外部写入可能替换甚至删除正编辑的卡片，不把未提交内容写回新版本。
  const recoverTextDraft = useCallback(() => {
    const pending = textDraft.current
    if (!workspacePath || !pending || pending.key !== docKey || !editable) return
    textDraft.current = null
    setEditingInlineId(null)
    if (!pending.text.trim() || pending.text === pending.original) return
    const size = measurePlainTextNodeSize(pending.text)
    applyMutation(workspacePath, activeCanvasPath, (draft) => {
      const pos = findNonOverlappingPosition(draft.nodes, size.width, size.height)
      draft.nodes.push({ id: makeId('txt'), type: 'text', text: pending.text, ...pos, ...size })
    })
    showToast('原卡片已更改，草稿已保留为新卡片')
  }, [workspacePath, docKey, editable, applyMutation, activeCanvasPath, showToast])

  useEffect(() => {
    const pending = textDraft.current
    if (!pending || pending.key !== docKey || !doc) return
    const latest = doc.nodes.find((n) => n.id === pending.id)
    if (latest?.type !== 'text' || latest.text !== pending.original) recoverTextDraft()
  }, [doc, docKey, recoverTextDraft])
  // 手势预览只影响此视口，松开时才合入共享文档，避免自动保存半途坐标。
  const committedNodes = doc?.nodes ?? EMPTY_NODES
  const nodes = useMemo(() => {
    if (!dragPreview) return committedNodes
    return committedNodes.map((node) => {
      const patch = dragPreview.get(node.id)
      return patch ? { ...node, ...patch } : node
    })
  }, [committedNodes, dragPreview])
  const edges = doc?.edges ?? []

  // 按需读取画布内引用的文件内容 / 图片 URL / 子画布摘要
  useEffect(() => {
    if (!workspacePath || !doc) return
    const paths = new Set<string>()
    for (const n of doc.nodes) {
      if (n.type === 'file') paths.add(n.file)
    }

    for (const rel of paths) {
      const lower = rel.toLowerCase()
      if (lower.endsWith('.canvas')) {
        if (subCanvasCache[rel] || attemptedFilesRef.current.has(`sub:${rel}`)) continue
        attemptedFilesRef.current.add(`sub:${rel}`)
        void window.api.workbench.canvasRead(workspacePath, rel).then((res) => {
          if (!res.success || !res.data) {
            markFileMissing(rel, true)
            return
          }
          knownPresentRef.current.add(rel)
          markFileMissing(rel, false)
          const parsed = parseCanvasDocument(res.data.content)
          if (!parsed.ok) return
          setSubCanvasCache((prev) => ({
            ...prev,
            [rel]: {
              nodes: parsed.doc.nodes.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height, type: n.type })),
              contentCount: parsed.doc.nodes.filter((n) => n.type !== 'group').length,
              groupCount: parsed.doc.nodes.filter((n) => n.type === 'group').length
            }
          }))
        }).catch(() => undefined)
        continue
      }
      if (fileCache[rel] || attemptedFilesRef.current.has(`file:${rel}`)) continue
      attemptedFilesRef.current.add(`file:${rel}`)
      void window.api.workbench.readFile(workspacePath, rel).then((res) => {
        if (!res.success || !res.data) {
          markFileMissing(rel, true)
          return
        }
        knownPresentRef.current.add(rel)
        markFileMissing(rel, false)
        setFileCache((prev) => ({
          ...prev,
          [rel]: {
            text: res.data!.isBinary ? undefined : res.data!.content,
            imageUrl: res.data!.fileUrl || res.data!.dataUrl
          }
        }))
      }).catch(() => undefined)
    }
  }, [workspacePath, doc, fileCache, subCanvasCache, missingFiles, markFileMissing])

  const referencedFilesKey = useMemo(() => {
    const set = new Set<string>()
    for (const n of doc?.nodes ?? []) {
      if (n.type === 'file' && n.file) set.add(n.file)
    }
    return [...set].sort().join('\n')
  }, [doc?.nodes])

  // 文件树 / 外部文件系统变更后复核引用文件是否仍存在：
  // 不自动删除节点与连线，仅标记缺失（卡片提示 + 允许手动移除引用），文件恢复后自动重新加载。
  useEffect(() => {
    if (!workspacePath || !referencedFilesKey) return
    const paths = referencedFilesKey.split('\n')
    let alive = true
    const verify = async (): Promise<void> => {
      for (const rel of paths) {
        if (!alive) return
        const res = await window.api.workbench.statFile(workspacePath, rel).catch(() => null)
        if (!alive) return
        const exists = Boolean(res?.success && res.data)
        if (exists) {
          knownPresentRef.current.add(rel)
          setMissingFiles((prev) => {
            if (!(rel in prev)) return prev
            const next = { ...prev }
            delete next[rel]
            return next
          })
          // 文件恢复存在：清掉「已尝试」标记，并在原位后台刷新预览缓存（仅内容变化时更新 state）
          attemptedFilesRef.current.delete(`file:${rel}`)
          attemptedFilesRef.current.delete(`sub:${rel}`)
          if (rel.toLowerCase().endsWith('.canvas')) {
            void window.api.workbench.canvasRead(workspacePath, rel).then((readRes) => {
              if (!alive || !readRes.success || !readRes.data) return
              const parsed = parseCanvasDocument(readRes.data.content)
              if (!parsed.ok) return
              const nextSummary = {
                nodes: parsed.doc.nodes.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height, type: n.type })),
                contentCount: parsed.doc.nodes.filter((n) => n.type !== 'group').length,
                groupCount: parsed.doc.nodes.filter((n) => n.type === 'group').length
              }
              const sig = JSON.stringify(nextSummary)
              setSubCanvasCache((prev) => (prev[rel] && JSON.stringify(prev[rel]) === sig ? prev : { ...prev, [rel]: nextSummary }))
            }).catch(() => undefined)
          } else {
            void window.api.workbench.readFile(workspacePath, rel).then((readRes) => {
              if (!alive || !readRes.success || !readRes.data) return
              const nextText = readRes.data.isBinary ? undefined : readRes.data.content
              const nextUrl = readRes.data.fileUrl || readRes.data.dataUrl
              setFileCache((prev) => {
                const cur = prev[rel]
                if (cur && cur.text === nextText && cur.imageUrl === nextUrl) return prev
                return { ...prev, [rel]: { text: nextText, imageUrl: nextUrl } }
              })
            }).catch(() => undefined)
          }
        } else {
          markFileMissing(rel, true)
        }
      }
    }
    void verify()
    return () => { alive = false }
  }, [workspacePath, referencedFilesKey, fileTree, fsTick, markFileMissing])

  const fitNodes = useCallback(
    (targets?: readonly CanvasNode[]) => {
      const el = containerRef.current
      if (!el) return
      const list = targets ?? doc?.nodes ?? []
      const w = el.clientWidth || 800
      const h = el.clientHeight || 600
      const availW = Math.max(200, w - 72)
      const availH = Math.max(180, h - 140)
      if (list.length === 0) {
        setViewport({ x: (availW + 72) / 2, y: h / 2, k: 1 })
        return
      }
      const b = computeNodesBounds(list)
      const k = Math.max(MIN_CANVAS_ZOOM, Math.min(1.1, availW / Math.max(120, b.width), availH / Math.max(120, b.height)))
      setViewport({
        x: (availW + 72) / 2 - (b.x + b.width / 2) * k,
        y: h / 2 - (b.y + b.height / 2) * k - 4,
        k
      })
    },
    [doc?.nodes, setViewport]
  )

  // 首次加载某画布时自动 fit 居中
  useEffect(() => {
    if (!editable || !docEntry || !activeCanvasPath) return
    if (fittedPathsRef.current.has(activeCanvasPath)) return
    fittedPathsRef.current.add(activeCanvasPath)
    requestAnimationFrame(() => fitNodes(docEntry.doc.nodes))
  }, [editable, docEntry, activeCanvasPath, fitNodes])

  const focusNode = useCallback(
    (node: CanvasNode) => {
      const el = containerRef.current
      if (!el) return
      const w = el.clientWidth || 800
      const h = el.clientHeight || 600
      const k = Math.max(0.55, Math.min(1.1, currentViewport.current.k))
      const c = nodeMid(node)
      setViewport({ x: w / 2 - c.x * k, y: h / 2 - c.y * k, k })
    },
    [setViewport]
  )

  const zoomCenter = (scale: number): void => {
    const el = containerRef.current
    if (el) setViewport(zoomAt(viewport, scale, el.clientWidth / 2, el.clientHeight / 2))
  }

  const worldFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect()
      const lx = clientX - (rect?.left ?? 0)
      const ly = clientY - (rect?.top ?? 0)
      const view = currentViewport.current
      return { x: (lx - view.x) / view.k, y: (ly - view.y) / view.k }
    },
    []
  )

  // ---------------- 跨面板添加辅助 ----------------
  const addFilesOrFolders = useCallback(
    (fileNodes: readonly WorkbenchFileNode[], dropWorld?: { x: number; y: number }) => {
      if (!workspacePath || !activeCanvasPath) return
      const addedIds: string[] = []
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        let offset = 0
        for (const fn of fileNodes) {
          if (fn.isDirectory) {
            const directFiles = (fn.children ?? []).filter((c) => !c.isDirectory && c.path !== activeCanvasPath)
            const cols = Math.min(2, Math.max(1, directFiles.length))
            const cw = 256
            const ch = 188
            const gap = 18
            const pad = 20
            const rows = Math.max(1, Math.ceil(directFiles.length / cols))
            const gw = cols * cw + (cols - 1) * gap + pad * 2
            const gh = rows * ch + (rows - 1) * gap + pad * 2
            const pos = dropWorld
              ? { x: Math.round(dropWorld.x - gw / 2 + offset), y: Math.round(dropWorld.y - gh / 2) }
              : findNonOverlappingPosition(draft.nodes, gw, gh)
            offset += gw + gap
            const groupNode: CanvasGroupNode = {
              id: makeId('grp'),
              type: 'group',
              label: fn.name,
              color: '5',
              x: pos.x,
              y: pos.y,
              width: gw,
              height: gh
            }
            draft.nodes.unshift(groupNode)
            directFiles.forEach((child, idx) => {
              const col = idx % cols
              const row = Math.floor(idx / cols)
              const fNode: CanvasFileNode = {
                id: makeId('file'),
                type: 'file',
                file: child.path.replace(/\\/g, '/'),
                x: pos.x + pad + col * (cw + gap),
                y: pos.y + pad + row * (ch + gap),
                width: cw,
                height: ch,
                multideck: { groupId: groupNode.id }
              }
              draft.nodes.push(fNode)
            })
            addedIds.push(groupNode.id)
          } else {
            const rel = fn.path.replace(/\\/g, '/')
            if (rel === activeCanvasPath) continue
            const isSub = rel.toLowerCase().endsWith('.canvas')
            const w = 268
            const h = isSub ? 172 : 204
            const pos = dropWorld
              ? { x: Math.round(dropWorld.x - w / 2 + offset), y: Math.round(dropWorld.y - h / 2) }
              : findNonOverlappingPosition(draft.nodes, w, h)
            offset += w + 18
            const fNode: CanvasFileNode = {
              id: makeId('file'),
              type: 'file',
              file: rel,
              x: pos.x,
              y: pos.y,
              width: w,
              height: h
            }
            draft.nodes.push(fNode)
            addedIds.push(fNode.id)
          }
        }
      })
      if (addedIds.length) {
        setSelectedIds(new Set(addedIds))
        showToast(`已添加 ${addedIds.length} 项到画布`)
      }
    },
    [workspacePath, activeCanvasPath, applyMutation, showToast]
  )

  const addExcerptCard = useCallback(
    (text: string, source: CanvasExcerptSource, dropWorld?: { x: number; y: number }) => {
      if (!workspacePath || !activeCanvasPath || !text.trim()) return
      const clean = text.trim()
      const w = 280
      const h = Math.max(124, Math.min(240, 88 + Math.ceil(clean.length / 26) * 20))
      const newId = makeId('exc')
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        const pos = dropWorld
          ? { x: Math.round(dropWorld.x - w / 2), y: Math.round(dropWorld.y - h / 2) }
          : findNonOverlappingPosition(draft.nodes, w, h)
        const card: CanvasTextNode = {
          id: newId,
          type: 'text',
          text: clean,
          x: pos.x,
          y: pos.y,
          width: w,
          height: h,
          color: source.type === 'web-ai' ? '4' : source.type === 'browser' ? '5' : '3',
          multideck: { kind: 'excerpt', source: { ...source, capturedAt: formatTimeStamp() } }
        }
        draft.nodes.push(card)
      })
      setSelectedIds(new Set([newId]))
      showToast(`已摘入画布：${source.platform || (source.path ? baseName(source.path) : '网页')}`)
    },
    [workspacePath, activeCanvasPath, applyMutation, showToast]
  )

  // 注册跨面板投递句柄
  useEffect(() => {
    if (!hostVisible || !surfaceActive || !editable || !workspacePath || !activeCanvasPath) return
    const unregister = registerCanvasHandle(handleInstanceIdRef.current, {
      workspacePath,
      canvasPath: activeCanvasPath,
      addFiles: (ns) => addFilesOrFolders(ns),
      addExcerpt: (t, s) => addExcerptCard(t, s),
      lastActiveAt: 0
    })
    return unregister
  }, [hostVisible, surfaceActive, editable, workspacePath, activeCanvasPath, addFilesOrFolders, addExcerptCard])

  useEffect(() => {
    if (isActive) touchCanvasHandle(handleInstanceIdRef.current)
  }, [hostVisible, isActive, editable, activeCanvasPath, addFilesOrFolders, addExcerptCard])

  // ---------------- 创建文本 / 分组 / AI 节点 ----------------
  const createTextNode = useCallback(
    (worldPos?: { x: number; y: number }, wireFrom?: { fromNodeId: string; fromSide: CanvasSide }) => {
      if (!workspacePath || !activeCanvasPath) return
      const id = makeId('txt')
      const { width: w, height: h } = measurePlainTextNodeSize('')
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        const pos = worldPos
          ? { x: Math.round(worldPos.x - w / 2), y: Math.round(worldPos.y - h / 2) }
          : findNonOverlappingPosition(draft.nodes, w, h)
        draft.nodes.push({ id, type: 'text', text: '', x: pos.x, y: pos.y, width: w, height: h })
        if (wireFrom) {
          draft.edges.push({
            id: makeId('edge'),
            fromNode: wireFrom.fromNodeId,
            fromSide: wireFrom.fromSide,
            toNode: id,
            toSide: 'left'
          })
        }
      })
      setSelectedIds(new Set([id]))
      setEditingInlineId(id)
      const created = useCanvasDocStore.getState().entries[docKey]?.doc.nodes.find((n) => n.id === id)
      if (created && !worldPos) focusNode(created)
    },
    [workspacePath, activeCanvasPath, applyMutation, docKey, focusNode]
  )

  const createAiTextNode = useCallback(
    (output: CanvasAiOutputMode = 'text', explicitSources?: readonly CanvasNode[], worldPos?: { x: number; y: number }) => {
      if (!workspacePath || !activeCanvasPath || !doc) return
      const sourceNodes = explicitSources ?? doc.nodes.filter((n) => selectedIds.has(n.id))
      const expanded: CanvasNode[] = []
      for (const s of sourceNodes) {
        if (s.type === 'group') {
          expanded.push(...doc.nodes.filter((m) => m.type !== 'group' && groupContainsNode(s, m)))
        } else {
          expanded.push(s)
        }
      }
      const uniqueSources = [...new Map(expanded.map((n) => [n.id, n])).values()]
      const target: CanvasAiTarget =
        recentTargetRef.current ??
        availableTargets.find((t) => t.available)?.target ?? {
          kind: 'api',
          providerId: 'openai',
          modelId: 'gpt-4.1',
          label: '待配置模型'
        }
      const inputs = uniqueSources.map((s) => ({
        id: makeId('in'),
        nodeId: s.id,
        role: 'context' as const,
        scope: 'full'
      }))
      const id = makeId('ai')
      const w = 340
      const h = 200
      let created: CanvasNode | null = null
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        const preferred = worldPos
          ? { x: Math.round(worldPos.x - w / 2), y: Math.round(worldPos.y - h / 2) }
          : uniqueSources.length
            ? (() => {
                const b = computeNodesBounds(uniqueSources)
                return { x: Math.round(b.x + b.width + 56), y: Math.round(b.y + b.height / 2 - h / 2) }
              })()
            : undefined
        const pos = findNonOverlappingPosition(draft.nodes, w, h, preferred, 24)
        created = {
          id,
          type: 'text',
          text: '',
          x: pos.x,
          y: pos.y,
          width: w,
          height: h,
          multideck: {
            kind: 'ai-node',
            modality: 'text',
            current: null,
            history: [],
            draft: {
              target,
              prompt: output === 'map' ? '按主题梳理选中材料，生成三级思维导图。' : '',
              output,
              inputs
            }
          }
        }
        draft.nodes.push(created)
      })
      setSelectedIds(new Set([id]))
      setPromptAutoFocusId(id)
      if (created) focusNode(created)
    },
    [workspacePath, activeCanvasPath, doc, selectedIds, availableTargets, applyMutation, focusNode]
  )

  const createGroupFromSelection = useCallback(() => {
    if (!workspacePath || !activeCanvasPath || !doc) return
    const items = doc.nodes.filter((n) => selectedIds.has(n.id))
    const b = items.length ? computeNodesBounds(items) : { x: 0, y: 0, width: 320, height: 220 }
    const gId = makeId('grp')
    applyMutation(workspacePath, activeCanvasPath, (draft) => {
      draft.nodes.unshift({
        id: gId,
        type: 'group',
        label: '新分区',
        color: '5',
        x: Math.round(b.x - 20),
        y: Math.round(b.y - 24),
        width: Math.round(b.width + 40),
        height: Math.round(b.height + 44)
      })
    })
    setSelectedIds(new Set([gId]))
  }, [workspacePath, activeCanvasPath, doc, selectedIds, applyMutation])

  const packGroupToSubCanvas = useCallback(
    async (groupNode: CanvasNode) => {
      if (!workspacePath || !activeCanvasPath || !doc || groupNode.type !== 'group') return
      const contained = expandCanvasSelection(doc.nodes, new Set([groupNode.id]))
      const members = doc.nodes.filter((n) => n.id !== groupNode.id && contained.has(n.id))
      if (members.length === 0) {
        showToast('分组内暂无节点可打包')
        return
      }
      const memberIds = new Set(members.map((m) => m.id))
      const crossesBoundary = doc.nodes.some((node) => {
        const md = node.multideck
        if (!md || !('kind' in md) || md.kind !== 'ai-node') return false
        return [md.current, md.draft, ...md.history].some((cfg) => cfg?.inputs.some((input) =>
          input.nodeId === groupNode.id || memberIds.has(node.id) !== memberIds.has(input.nodeId)))
      })
      if (crossesBoundary || members.some((m) => docEntry?.activeRunByNode[m.id])) {
        showToast('请先移除跨分区的 AI 引用并等待生成结束')
        return
      }
      const safeLabel = (groupNode.label || '子画布').replace(/[<>:"/\\|?*]/g, '-')
      const relPath = `子画布/${safeLabel}-${makeId('sub').slice(-4)}.canvas`
      const subDoc: CanvasDocument = {
        nodes: members.map((m) => {
          const copy = JSON.parse(JSON.stringify(m)) as CanvasNode
          if (copy.multideck?.groupId && !memberIds.has(copy.multideck.groupId)) {
            delete copy.multideck.groupId
          }
          copy.x = Math.round(m.x - groupNode.x + 24)
          copy.y = Math.round(m.y - groupNode.y + 24)
          return copy
        }),
        edges: doc.edges
          .filter((e) => memberIds.has(e.fromNode) && memberIds.has(e.toNode))
          .map((e) => JSON.parse(JSON.stringify(e)) as CanvasEdge),
        multideck: { version: 3 }
      }
      const saved = await window.api.workbench.canvasSave(
        workspacePath,
        relPath,
        serializeCanvasDocument(subDoc),
        null,
        false
      )
      if (!saved.success || !saved.data?.saved) {
        showToast(saved.error || '打包子画布失败')
        return
      }
      if (useCanvasDocStore.getState().entries[docKey]?.doc !== doc) {
        showToast('画布已更改，仅保存了子画布副本')
        void loadFileTree()
        return
      }
      const cardId = makeId('sub')
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        draft.nodes = draft.nodes.filter((n) => n.id !== groupNode.id && !memberIds.has(n.id))
        const packed = new Set([...memberIds, groupNode.id])
        draft.edges = draft.edges
          .filter((e) => !(packed.has(e.fromNode) && packed.has(e.toNode)))
          .map((e) => ({
            ...e,
            fromNode: packed.has(e.fromNode) ? cardId : e.fromNode,
            toNode: packed.has(e.toNode) ? cardId : e.toNode
          }))
        draft.nodes.push({
          id: cardId,
          type: 'file',
          file: relPath,
          x: groupNode.x,
          y: groupNode.y,
          width: 276,
          height: 172
        })
      })
      setSelectedIds(new Set([cardId]))
      void loadFileTree()
      showToast(`已打包为子画布：${baseName(relPath)}`)
    },
    [workspacePath, activeCanvasPath, doc, docKey, docEntry?.activeRunByNode, applyMutation, loadFileTree, showToast]
  )

  const deleteSelection = useCallback(() => {
    if (!workspacePath || !activeCanvasPath) return
    if (selectedIds.size === 0 && !selectedEdgeId) return
    applyMutation(workspacePath, activeCanvasPath, (draft) => {
      const refTarget = findDerivedAiInput(draft.nodes, selectedEdgeId)
      if (refTarget) {
        const target = draft.nodes.find((n) => n.id === refTarget.nodeId)
        if (target?.multideck && 'kind' in target.multideck && target.multideck.kind === 'ai-node') {
          const cfg = target.multideck.draft ?? target.multideck.current
          if (cfg) {
            if (!target.multideck.draft) target.multideck.draft = JSON.parse(JSON.stringify(cfg)) as CanvasAiConfig
            target.multideck.draft.inputs = target.multideck.draft.inputs.filter((i) => i.id !== refTarget.inputId)
          }
        }
      }
      draft.nodes = draft.nodes.filter((n) => !selectedIds.has(n.id))
      draft.edges = draft.edges.filter(
        (e) => e.id !== selectedEdgeId && !selectedIds.has(e.fromNode) && !selectedIds.has(e.toNode)
      )
    })
    setSelectedIds(new Set())
    setSelectedEdgeId(null)
  }, [workspacePath, activeCanvasPath, selectedIds, selectedEdgeId, applyMutation])

  // ---------------- 保存短 Markdown 引用文件 ----------------
  const saveReferencedFile = useCallback(
    async (relativePath: string, nextContent: string, original: string): Promise<boolean> => {
      if (!workspacePath) return false
      try {
        const disk = await window.api.workbench.readFile(workspacePath, relativePath)
        if (!disk.success || disk.data?.content !== original) {
          showToast(disk.error || '引用文件已更改，请复制草稿后重新打开')
          return false
        }
        const res = await window.api.workbench.writeFile(workspacePath, relativePath, nextContent)
        if (!res.success) {
          showToast(res.error || '保存文件失败')
          return false
        }
        setFileCache((prev) => ({
          ...prev,
          [relativePath]: { ...(prev[relativePath] ?? {}), text: nextContent }
        }))
        showToast(`已保存：${baseName(relativePath)}`)
        return true
      } catch {
        showToast('无法保存引用文件，请重试')
        return false
      }
    },
    [workspacePath, showToast]
  )

  // ---------------- 运行 AI 节点 ----------------
  const resolveNodeContent = useCallback(
    (node: CanvasNode): string | null => {
      if (node.type === 'text') return node.text
      if (node.type === 'link') return node.url
      if (node.type === 'file') {
        const cat = getFileCategory(node.file)
        if (cat === 'image') return `image:${node.file}`
        return fileCache[node.file]?.text ?? `file:${node.file}`
      }
      return node.label ?? ''
    },
    [fileCache]
  )

  const handleRunAiNode = useCallback(
    async (node: CanvasNode) => {
      if (!workspacePath || !activeCanvasPath || !doc) return
      if (!node.multideck || !('kind' in node.multideck) || node.multideck.kind !== 'ai-node') return
      const md = node.multideck as CanvasAiNodeMultideck
      const cfg = md.draft ?? md.current
      if (!cfg) return
      if (!cfg.prompt.trim()) {
        applyMutation(workspacePath, activeCanvasPath, (d) => {
          const target = d.nodes.find((x) => x.id === node.id)
          if (target?.multideck && 'kind' in target.multideck && target.multideck.kind === 'ai-node') {
            target.multideck.error = '请输入提问或指令'
          }
        }, { recordUndo: false })
        return
      }

      // 构建显式材料清单并刷新摘要
      const byId = new Map(doc.nodes.map((n) => [n.id, n]))
      if (cfg.inputs.some((i) => !byId.has(i.nodeId))) {
        showToast('请移除失效的引用或恢复材料卡片')
        return
      }
      const materials: CanvasRunMaterial[] = []
      const updatedInputs = cfg.inputs.map((inp) => {
        const src = byId.get(inp.nodeId)
        if (!src) return inp
        const rawContent = resolveNodeContent(src) ?? ''
        const title =
          src.type === 'file'
            ? baseName(src.file)
            : src.type === 'link'
              ? src.url
              : src.type === 'group'
                ? src.label || '分组'
                : src.text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 20) || '文本'
        if (src.type === 'file') {
          const cat = getFileCategory(src.file)
          materials.push({
            id: inp.id,
            nodeId: src.id,
            title,
            kind: cat === 'image' ? 'image' : 'file',
            role: inp.role ?? 'context',
            relativePath: src.file
          })
        } else if (src.type === 'link') {
          materials.push({ id: inp.id, nodeId: src.id, title, kind: 'link', role: inp.role ?? 'context', url: src.url })
        } else if (src.type === 'text') {
          materials.push({ id: inp.id, nodeId: src.id, title, kind: 'text', role: inp.role ?? 'context', text: src.text })
        }
        return { ...inp, digest: computeInputDigest(rawContent, src.id, inp.role ?? 'context') }
      })

      recentTargetRef.current = cfg.target
      rememberCanvasTarget(cfg.target)
      applyMutation(
        workspacePath,
        activeCanvasPath,
        (draft) => {
          const t = draft.nodes.find((x) => x.id === node.id)
          if (!t?.multideck || !('kind' in t.multideck) || t.multideck.kind !== 'ai-node') return
          t.multideck.error = undefined
          t.multideck.draft = { ...(t.multideck.draft ?? cfg), inputs: updatedInputs }
        },
        { recordUndo: false }
      )

      if (!await flushSave(workspacePath, activeCanvasPath)) return
      const res = await window.api.workbench.canvasRun({
        workspaceRoot: workspacePath,
        canvasPath: activeCanvasPath,
        nodeId: node.id,
        clientRequestId: makeId('req'),
        modality: 'text',
        output: cfg.output,
        ...(cfg.outputDir !== undefined ? { outputDir: cfg.outputDir } : {}),
        target: cfg.target,
        prompt: cfg.prompt,
        materials
      })
      if (!res.success || !res.data) {
        showToast(res.error || '发起生成失败')
        return
      }
      registerStartedRun(res.data)
    },
    [workspacePath, activeCanvasPath, doc, resolveNodeContent, applyMutation, flushSave, registerStartedRun, showToast]
  )

  const handleCancelRun = useCallback(async (runId: string) => {
    await window.api.workbench.canvasCancel(runId)
  }, [])

  // ---------------- 文本转独立 Markdown 文档 ----------------
  const handleConvertTextToDoc = useCallback(
    (node: CanvasNode) => {
      if (!workspacePath || !activeCanvasPath || node.type !== 'text') return
      const stem = (node.text.split('\n')[0].replace(/^#+\s*/, '').replace(/[<>:"/\\|?*]/g, '-').slice(0, 24) || '卡片笔记').trim()
      const remembered = readRememberedOutputDir(workspacePath)
      setFolderPicker({ kind: 'convert', nodeId: node.id, dir: remembered ?? '', fileName: stem || '卡片笔记' })
    },
    [workspacePath, activeCanvasPath]
  )

  const confirmConvertTextToDoc = useCallback(
    async (nodeId: string, dir: string, rawName: string) => {
      if (!workspacePath || !activeCanvasPath) return
      const latest = useCanvasDocStore.getState().entries[docKey]?.doc.nodes.find((n) => n.id === nodeId)
      if (!latest || latest.type !== 'text') {
        setFolderPicker(null)
        showToast('原卡片已更改，无法转为文档')
        return
      }
      const fileName = sanitizeDocFileName(rawName)
      const relPath = dir ? `${dir}/${fileName}.md` : `${fileName}.md`
      const existing = await window.api.workbench.statFile(workspacePath, relPath).catch(() => null)
      if (existing?.success && existing.data) {
        showToast(`目标位置已存在同名文件：${relPath}`)
        return
      }
      const content = latest.text || `# ${fileName}\n`
      const writeRes = await window.api.workbench.writeFile(workspacePath, relPath, content)
      if (!writeRes.success) {
        showToast(writeRes.error || '转为文档失败')
        return
      }
      rememberOutputDir(workspacePath, dir)
      knownPresentRef.current.add(relPath)
      setFileCache((prev) => ({ ...prev, [relPath]: { text: content } }))
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        const idx = draft.nodes.findIndex((n) => n.id === nodeId)
        if (idx === -1) return
        const node = draft.nodes[idx]
        if (node.type !== 'text') return
        draft.nodes[idx] = {
          id: node.id,
          type: 'file',
          file: relPath,
          x: node.x,
          y: node.y,
          width: Math.max(node.width, 260),
          height: Math.max(node.height, 180)
        }
      })
      setFolderPicker(null)
      void loadFileTree()
      showToast(`已转为文档：${relPath}`)
    },
    [workspacePath, activeCanvasPath, docKey, applyMutation, loadFileTree, showToast]
  )

  const handlePickAiOutputDir = useCallback(
    (nodeId: string, currentDir?: string) => {
      if (!workspacePath) return
      const node = doc?.nodes.find((n) => n.id === nodeId)
      let output: CanvasAiOutputMode = 'file'
      if (node?.multideck && 'kind' in node.multideck && node.multideck.kind === 'ai-node') {
        const md = node.multideck as CanvasAiNodeMultideck
        const cfg = md.draft ?? md.current
        if (cfg?.output) output = cfg.output
      }
      const initial = currentDir !== undefined
        ? currentDir
        : (readRememberedOutputDir(workspacePath) ?? defaultOutputDirFor(output))
      setFolderPicker({ kind: 'ai-output', nodeId, dir: initial })
    },
    [workspacePath, doc]
  )

  const confirmAiOutputDir = useCallback(
    (nodeId: string, dir: string) => {
      if (!workspacePath || !activeCanvasPath) return
      rememberOutputDir(workspacePath, dir)
      applyMutation(
        workspacePath,
        activeCanvasPath,
        (draft) => {
          const target = draft.nodes.find((n) => n.id === nodeId)
          if (!target?.multideck || !('kind' in target.multideck) || target.multideck.kind !== 'ai-node') return
          const md = target.multideck as CanvasAiNodeMultideck
          const baseCfg = md.draft ?? md.current ?? {
            target: recentTargetRef.current ?? { kind: 'api', providerId: 'openai', modelId: 'gpt-4.1' },
            prompt: '',
            output: 'text' as const,
            inputs: []
          }
          md.draft = { ...(JSON.parse(JSON.stringify(baseCfg)) as CanvasAiConfig), outputDir: dir }
        },
        { recordUndo: false }
      )
      setFolderPicker(null)
    },
    [workspacePath, activeCanvasPath, applyMutation]
  )

  // ---------------- 画布内部复制 / 粘贴 ----------------
  const copySelection = useCallback(() => {
    const current = useCanvasDocStore.getState().entries[docKey]?.doc
    if (!current || !workspacePath || !selectedIds.size) return
    try {
      const payload = encodeCanvasClipboard(current, selectedIds, clipboardWorkspaceToken(workspacePath))
      if (!payload) return
      void window.api.writeClipboardText(payload).then((result) => {
        showToast(result.success ? '已复制画布卡片及内部连线' : (result.error || '复制失败'))
      }).catch(() => showToast('复制失败'))
    } catch (error) {
      showToast(error instanceof Error ? error.message : '复制失败')
    }
  }, [docKey, workspacePath, selectedIds, showToast])

  const pasteCanvasSelection = useCallback((text: string): boolean => {
    if (!workspacePath || !activeCanvasPath) return false
    try {
      const decoded = decodeCanvasClipboard(text)
      if (!decoded) return false
      const current = useCanvasDocStore.getState().entries[docKey]?.doc
      if (!current) return true
      const rect = containerRef.current?.getBoundingClientRect()
      const center = rect
        ? worldFromClient(rect.left + rect.width / 2, rect.top + rect.height / 2)
        : { x: 0, y: 0 }
      const bounds = computeNodesBounds(decoded.graph.nodes)
      const cloned = cloneCanvasClipboard(decoded, current, clipboardWorkspaceToken(workspacePath), {
        x: center.x - bounds.width / 2,
        y: center.y - bounds.height / 2
      }, makeId)
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        draft.nodes.push(...cloned.nodes)
        draft.edges.push(...cloned.edges)
      })
      setSelectedIds(new Set(cloned.nodes.map((node) => node.id)))
      setSelectedEdgeId(null)
      fitNodes(cloned.nodes)
      showToast(cloned.droppedReferences
        ? '已粘贴卡片，未选中的外部 AI 引用已忽略'
        : `已粘贴 ${cloned.nodes.length} 张卡片`)
    } catch (error) {
      showToast(error instanceof Error ? error.message : '画布粘贴失败')
    }
    return true
  }, [workspacePath, activeCanvasPath, docKey, worldFromClient, applyMutation, fitNodes, showToast])

  // ---------------- 剪贴板粘贴（截图优先）与外部拖放 ----------------
  const saveAndInsertImage = useCallback(
    async (payload: { dataUrl?: string; bytes?: Uint8Array; fileNamePrefix?: string; ext?: string }, dropWorld?: { x: number; y: number }) => {
      if (!workspacePath || !activeCanvasPath) return
      const saved = await window.api.workbench.canvasSaveAsset(workspacePath, activeCanvasPath, payload)
      if (!saved.success || !saved.data) {
        showToast(saved.error || '保存图片失败')
        return
      }
      const asset = saved.data
      setFileCache((prev) => ({ ...prev, [asset.relativePath]: { imageUrl: asset.fileUrl } }))
      const imgId = makeId('img')
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        const pos = dropWorld
          ? { x: Math.round(dropWorld.x - 140), y: Math.round(dropWorld.y - 100) }
          : findNonOverlappingPosition(draft.nodes, 280, 200)
        draft.nodes.push({
          id: imgId,
          type: 'file',
          file: asset.relativePath,
          x: pos.x,
          y: pos.y,
          width: 280,
          height: 200
        })
      })
      setSelectedIds(new Set([imgId]))
      void loadFileTree()
      showToast(`图片已落盘并插入：${baseName(asset.relativePath)}`)
    },
    [workspacePath, activeCanvasPath, applyMutation, loadFileTree, showToast]
  )

  useEffect(() => {
    if (!isActive || !editable || !workspacePath || !activeCanvasPath) return
    const onPaste = (e: ClipboardEvent): void => {
      if (e.defaultPrevented || !editorRef.current?.contains(e.target as Node) || lightboxIndex !== null || editingEdge) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      const items = Array.from(e.clipboardData?.items ?? [])
      const imgItem = items.find((it) => it.type.startsWith('image/'))
      if (imgItem) {
        const file = imgItem.getAsFile()
        if (file) {
          e.preventDefault()
          const reader = new FileReader()
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              void saveAndInsertImage({ dataUrl: reader.result, fileNamePrefix: '截图' })
            }
          }
          reader.readAsDataURL(file)
          return
        }
      }
      const plainText = e.clipboardData?.getData('text/plain') ?? ''
      if (pasteCanvasSelection(plainText)) {
        e.preventDefault()
        return
      }
      const text = plainText.trim()
      if (!text) return
      e.preventDefault()
      if (/^https?:\/\/\S+$/i.test(text)) {
        const id = makeId('lnk')
        applyMutation(workspacePath, activeCanvasPath, (draft) => {
          const pos = findNonOverlappingPosition(draft.nodes, 272, 118)
          draft.nodes.push({ id, type: 'link', url: text, x: pos.x, y: pos.y, width: 272, height: 118 })
        })
        setSelectedIds(new Set([id]))
        return
      }
      const id = makeId('txt')
      const size = measurePlainTextNodeSize(text)
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        const pos = findNonOverlappingPosition(draft.nodes, size.width, size.height)
        draft.nodes.push({ id, type: 'text', text, x: pos.x, y: pos.y, ...size })
      })
      setSelectedIds(new Set([id]))
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [isActive, editable, editingEdge, lightboxIndex, workspacePath, activeCanvasPath, applyMutation, saveAndInsertImage, pasteCanvasSelection])

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault()
      const dropWorld = worldFromClient(e.clientX, e.clientY)

      // 1. Markdown 编辑器块拖拽（真实 BlockNote 写入该 MIME 的值为标记 '1'，正文在 peekMarkdownBlockDrag / text/plain）
      const hasMdMime = Array.from(e.dataTransfer.types ?? []).includes(MC_MARKDOWN_BLOCK_MIME)
      const peeked = peekMarkdownBlockDrag()
      if (hasMdMime || peeked) {
        const rawMime = e.dataTransfer.getData(MC_MARKDOWN_BLOCK_MIME)
        const mdBlockText =
          peeked?.text ||
          e.dataTransfer.getData('text/plain') ||
          (rawMime && rawMime !== '1' ? rawMime : '')
        if (mdBlockText) {
          const sourcePath = e.dataTransfer.getData('application/x-multichat-block-source') || undefined
          endMarkdownBlockDrag()
          addExcerptCard(mdBlockText, { type: 'file', path: sourcePath }, dropWorld)
          return
        }
      }

      // 2. 文件树文件/文件夹拖拽
      const wsFilesRaw = e.dataTransfer.getData('application/x-multichat-workspace-files')
      if (wsFilesRaw) {
        try {
          const dragged = JSON.parse(wsFilesRaw) as Array<{ path: string; fullPath: string }>
          const resolved: WorkbenchFileNode[] = []
          for (const item of dragged) {
            const fromTree = findNodeInTree(fileTree, item.path)
            if (!fromTree || !item.fullPath || canvasPathKey(fromTree.fullPath, window.api.platform) !== canvasPathKey(item.fullPath, window.api.platform)) {
              showToast('请先将文件复制到当前工作区')
              return
            }
            resolved.push(fromTree)
          }
          addFilesOrFolders(resolved, dropWorld)
          return
        } catch {
          // fall through
        }
      }

      // 3. 系统外部文件（图片）
      const files = Array.from(e.dataTransfer.files ?? [])
      for (const file of files) {
        if (file.type.startsWith('image/')) {
          const reader = new FileReader()
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              void saveAndInsertImage(
                { dataUrl: reader.result, fileNamePrefix: file.name.replace(/\.[^.]+$/, '') || '图片' },
                dropWorld
              )
            }
          }
          reader.readAsDataURL(file)
        }
      }
    },
    [worldFromClient, fileTree, addExcerptCard, addFilesOrFolders, saveAndInsertImage, showToast]
  )

  // ---------------- 指针拖动 / 缩放 / 框选 / 拖线 ----------------
  const startNodeInteraction = useCallback(
    (ev: PointerEvent<HTMLDivElement>, node: CanvasNode, action: 'move' | 'resize' | CanvasSide) => {
      if (ev.button !== 0 || !doc) return
      const target = ev.target as HTMLElement | null
      if (action === 'move' && target?.closest('button,textarea,input,select,a,[data-canvas-no-drag]')) return
      ev.stopPropagation()

      const startWorld = worldFromClient(ev.clientX, ev.clientY)
      const multi = ev.shiftKey || ev.ctrlKey || ev.metaKey
      if (action === 'move') {
        let nextSel = new Set(selectedIds)
        if (multi && nextSel.has(node.id)) {
          nextSel.delete(node.id)
          setSelectedIds(nextSel)
          return
        }
        if (!multi && !nextSel.has(node.id)) nextSel = new Set([node.id])
        else nextSel.add(node.id)
        setSelectedIds(nextSel)
        setSelectedEdgeId(null)

        const movedIds = expandCanvasSelection(doc.nodes, nextSel)
        const items = doc.nodes
          .filter((n) => movedIds.has(n.id))
          .map((n) => ({ id: n.id, x: n.x, y: n.y }))

        dragRef.current = {
          kind: 'move',
          collapseOnClick: !multi,
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          startWorld,
          pointerId: ev.pointerId,
          prevSelection: nextSel,
          moved: false,
          nodeId: node.id,
          items
        }
      } else if (action === 'resize') {
        dragRef.current = {
          kind: 'resize',
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          startWorld,
          pointerId: ev.pointerId,
          prevSelection: new Set(selectedIds),
          moved: false,
          nodeId: node.id,
          origRect: { x: node.x, y: node.y, width: node.width, height: node.height }
        }
      } else {
        const a = anchorOf(node, action)
        dragRef.current = {
          kind: 'wire',
          startClientX: ev.clientX,
          startClientY: ev.clientY,
          startWorld,
          pointerId: ev.pointerId,
          prevSelection: new Set(selectedIds),
          moved: false,
          nodeId: node.id,
          side: action,
          wireStart: { x: a.x, y: a.y, dx: a.dx, dy: a.dy }
        }
      }
    },
    [doc, selectedIds, worldFromClient]
  )

  const handleCanvasPointerDown = useCallback(
    (ev: PointerEvent<HTMLDivElement>) => {
      if (!doc) return
      const startWorld = worldFromClient(ev.clientX, ev.clientY)
      const prevSel = new Set(selectedIds)
      if (!ev.shiftKey) {
        setSelectedIds(new Set())
        setSelectedEdgeId(null)
      }
      setWireCreateMenu(null)
      setAddInputMenu(null)
      setSectionsOpen(false)
      setRunsOpen(false)
      dragRef.current = {
        kind: 'box',
        collapseOnClick: !ev.shiftKey,
        startClientX: ev.clientX,
        startClientY: ev.clientY,
        startWorld,
        pointerId: ev.pointerId,
        prevSelection: prevSel,
        moved: false
      }
    },
    [doc, selectedIds, worldFromClient]
  )

  useEffect(() => {
    const geometry = (d: DragInteraction, ev: globalThis.PointerEvent) => {
      const dx = Math.round((ev.clientX - d.startClientX) / viewport.k)
      const dy = Math.round((ev.clientY - d.startClientY) / viewport.k)
      const patches = new Map<string, Partial<Pick<CanvasNode, 'x' | 'y' | 'width' | 'height'>>>()
      if (!dx && !dy) return patches
      if (d.kind === 'move') {
        for (const item of d.items ?? []) patches.set(item.id, { x: item.x + dx, y: item.y + dy })
      } else if (d.kind === 'resize' && d.origRect) {
        const node = doc?.nodes.find((n) => n.id === d.nodeId)
        if (!node) return patches
        const { width, height } = d.origRect
        if (node.type === 'file' && getFileCategory(node.file) === 'image') {
          const scale = Math.max(160 / width, 88 / height, 1 + (dx * width + dy * height) / (width ** 2 + height ** 2))
          patches.set(node.id, { width: Math.round(width * scale), height: Math.round(height * scale) })
        } else {
          const plain = isPlainTextCanvasNode(node)
          patches.set(node.id, {
            width: Math.max(plain ? 48 : isAiCanvasNode(node) ? 316 : 160, Math.round(width + dx)),
            height: Math.max(plain ? 30 : isAiCanvasNode(node) ? 200 : 88, Math.round(height + dy))
          })
        }
      }
      return patches
    }
    const hitNode = (ev: globalThis.PointerEvent) => {
      const el = document.elementFromPoint(ev.clientX, ev.clientY)
      return el && containerRef.current?.contains(el) ? el.closest('[data-canvas-node-id]')?.getAttribute('data-canvas-node-id') : null
    }
    const onMove = (ev: globalThis.PointerEvent): void => {
      const d = dragRef.current
      if (!d || d.pointerId !== ev.pointerId || !workspacePath || !activeCanvasPath || !doc) return
      if (!d.moved && Math.hypot(ev.clientX - d.startClientX, ev.clientY - d.startClientY) < 3) return
      d.moved = true

      const world = worldFromClient(ev.clientX, ev.clientY)
      if (d.kind === 'move' || d.kind === 'resize') {
        setDragPreview(geometry(d, ev))
      } else if (d.kind === 'box') {
        const x = Math.min(d.startWorld.x, world.x)
        const y = Math.min(d.startWorld.y, world.y)
        const w = Math.abs(world.x - d.startWorld.x)
        const h = Math.abs(world.y - d.startWorld.y)
        setRubberBox({
          left: x * viewport.k + viewport.x,
          top: y * viewport.k + viewport.y,
          width: w * viewport.k,
          height: h * viewport.k
        })
        const next = new Set<string>(d.collapseOnClick ? [] : d.prevSelection)
        for (const n of doc.nodes) {
          if (n.type !== 'group' && rectsOverlap(n, { x, y, width: w, height: h })) {
            next.add(n.id)
          }
        }
        setSelectedIds(next)
      } else if (d.kind === 'wire' && d.wireStart) {
        setWirePreview({
          fromX: d.wireStart.x,
          fromY: d.wireStart.y,
          fromDx: d.wireStart.dx,
          fromDy: d.wireStart.dy,
          toX: world.x,
          toY: world.y
        })
        const hitId = hitNode(ev)
        const nextHit = hitId && hitId !== d.nodeId ? hitId : null
        setWireTargetId(nextHit)
      }
    }

    const onUp = (ev: globalThis.PointerEvent): void => {
      const d = dragRef.current
      if (!d || d.pointerId !== ev.pointerId) return
      dragRef.current = null
      setDragPreview(null)
      setRubberBox(null)
      setWirePreview(null)
      setWireTargetId(null)
      if (!workspacePath || !activeCanvasPath || !doc) return

      if (d.kind === 'move' && !d.moved && d.collapseOnClick && d.nodeId) {
        setSelectedIds(new Set([d.nodeId]))
      } else if ((d.kind === 'move' || d.kind === 'resize') && d.moved) {
        const patches = geometry(d, ev)
        if (d.kind === 'resize' && d.nodeId && patches.has(d.nodeId)) {
          const el = containerRef.current?.querySelector<HTMLElement>(
            `[data-canvas-node-id="${CSS.escape(d.nodeId)}"]`
          )
          if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
            const patch = patches.get(d.nodeId)!
            patch.width = Math.max(patch.width ?? 0, el.offsetWidth)
            patch.height = Math.max(patch.height ?? 0, el.offsetHeight)
          }
        }
        if (patches.size) applyMutation(workspacePath, activeCanvasPath, (draft) => {
          for (const n of draft.nodes) Object.assign(n, patches.get(n.id))
        })
      } else if (d.kind === 'wire' && d.nodeId && d.side && d.moved) {
        const world = worldFromClient(ev.clientX, ev.clientY)
        if (!containerRef.current?.contains(document.elementFromPoint(ev.clientX, ev.clientY))) return
        const hitTargetId = hitNode(ev)
        if (hitTargetId === d.nodeId) return
        const toNode = hitTargetId ? doc.nodes.find((n) => n.id === hitTargetId) : undefined
        const fromNode = doc.nodes.find((n) => n.id === d.nodeId)
        if (!fromNode) return
        if (toNode && toNode.id !== fromNode.id) {
          if (isAiCanvasNode(toNode)) {
            const md = toNode.multideck as CanvasAiNodeMultideck
            if (md.modality !== 'text' || !(md.draft ?? md.current)) {
              showToast('此节点暂不支持添加材料')
              return
            }
            if ((md.draft ?? md.current)?.inputs.some((input) => input.nodeId === fromNode.id)) {
              showToast('已引用这张卡片')
              return
            }
            if (wouldCreateAiCycle(doc.nodes, fromNode.id, toNode.id)) {
              showToast('禁止形成 AI 引用循环')
              return
            }
            applyMutation(workspacePath, activeCanvasPath, (draft) => {
              const target = draft.nodes.find((n) => n.id === toNode.id)
              if (!target?.multideck || !('kind' in target.multideck) || target.multideck.kind !== 'ai-node') return
              const cfg = target.multideck.draft ?? target.multideck.current
              if (!cfg || cfg.inputs.some((i) => i.nodeId === fromNode.id)) return
              if (!target.multideck.draft) target.multideck.draft = JSON.parse(JSON.stringify(cfg)) as CanvasAiConfig
              target.multideck.draft.inputs.push({ id: makeId('in'), nodeId: fromNode.id, role: 'context', scope: 'full' })
            })
            setSelectedIds(new Set([toNode.id]))
            setPromptAutoFocusId(toNode.id)
            showToast('已添加为 AI 引用材料')
          } else {
            const newEdgeId = makeId('edge')
            applyMutation(workspacePath, activeCanvasPath, (draft) => {
              draft.edges.push({
                id: newEdgeId,
                fromNode: fromNode.id,
                fromSide: d.side,
                toNode: toNode.id,
                toSide: nearestSide(toNode, world)
              })
            })
            setSelectedIds(new Set())
            setSelectedEdgeId(newEdgeId)
          }
        } else {
          setWireCreateMenu({
            screenX: ev.clientX - containerRef.current.getBoundingClientRect().left,
            screenY: ev.clientY - containerRef.current.getBoundingClientRect().top,
            worldX: world.x,
            worldY: world.y,
            fromNodeId: d.nodeId,
            fromSide: d.side
          })
        }
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', cancelDrag)
    window.addEventListener('blur', cancelDrag)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', cancelDrag)
      window.removeEventListener('blur', cancelDrag)
    }
  }, [workspacePath, activeCanvasPath, doc, viewport, worldFromClient, applyMutation, showToast, cancelDrag])

  // ---------------- 键盘快捷键（严格受 isActive 门控） ----------------
  useEffect(() => {
    if (!isActive || !editable || !workspacePath || !activeCanvasPath) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.isComposing || e.defaultPrevented || e.altKey || editingEdge) return
      if (lightboxIndex !== null) return
      if (!editorRef.current?.contains(e.target as Node)) return
      if (dragRef.current) {
        if (e.key === 'Escape') cancelDrag()
        return
      }
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return
      }
      if (e.key === 'Escape') {
        if (wireCreateMenu) { setWireCreateMenu(null); return }
        if (addInputMenu) { setAddInputMenu(null); return }
        if (runsOpen) { setRunsOpen(false); return }
        if (sectionsOpen) { setSectionsOpen(false); return }
        if (interactiveNodeId) { setInteractiveNodeId(null); return }
        if (isFocus) { setIsFocus(false); return }
        setSelectedIds(new Set())
        setSelectedEdgeId(null)
        return
      }
      const mod = e.ctrlKey || e.metaKey
      const k = e.key.toLowerCase()
      if (mod && k === 'c' && selectedIds.size && !window.getSelection()?.toString()) {
        e.preventDefault()
        copySelection()
      } else if (mod && k === 's') {
        e.preventDefault()
        void flushSave(workspacePath, activeCanvasPath).then((ok) => showToast(ok ? '已保存画布' : '保存失败'))
      } else if (mod && k === 'z') {
        e.preventDefault()
        if (e.shiftKey) redoDoc(workspacePath, activeCanvasPath)
        else undoDoc(workspacePath, activeCanvasPath)
      } else if (mod && k === 'g') {
        e.preventDefault()
        createGroupFromSelection()
      } else if (!mod && !e.shiftKey && !e.repeat) {
        if (['t', 'f', 'delete', 'backspace'].includes(k)) e.preventDefault()
        if (k === 't') createTextNode()
        else if (k === 'f') fitNodes()
        else if (k === 'delete' || k === 'backspace') deleteSelection()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    isActive, editable, editingEdge, cancelDrag,
    workspacePath,
    activeCanvasPath,
    lightboxIndex,
    wireCreateMenu,
    addInputMenu,
    runsOpen,
    sectionsOpen,
    interactiveNodeId,
    isFocus,
    flushSave,
    undoDoc,
    redoDoc,
    createGroupFromSelection,
    createTextNode,
    fitNodes,
    deleteSelection,
    copySelection,
    selectedIds,
    showToast
  ])

  const sendSelectionToRight = useCallback(
    (kind: 'ai' | 'agent') => {
      if (!doc) return
      const picked = doc.nodes.filter((n) => selectedIds.has(n.id))
      if (picked.length === 0) return
      const summary = picked
        .map((n) => {
          if (n.type === 'file') return `[文件] ${n.file}`
          if (n.type === 'link') return `[链接] ${n.url}`
          if (n.type === 'group') return `[分组] ${n.label || '分组'}`
          return n.text
        })
        .join('\n\n---\n\n')
      if (kind === 'agent') {
        sendSelectionToWorkbenchAgent(summary)
      } else {
        askAi(summary, 'ask')
      }
      showToast(`已发送 ${picked.length} 项到右侧${kind === 'agent' ? ' Agent' : '网页 AI'}（不自动发送）`)
    },
    [doc, selectedIds, askAi, showToast]
  )

  const [exporting, setExporting] = useState(false)
  const exportPlainCopy = async (): Promise<void> => {
    if (exporting || !workspacePath || !activeCanvasPath || !doc) return
    setExporting(true)
    try {
      const stem = activeCanvasPath.replace(/\.canvas$/i, '') + '.通用'
      let path = `${stem}.canvas`
      for (let n = 2; findNodeInTree(fileTree, path); n++) path = `${stem} (${n}).canvas`
      // 无修订基线只允许新建，目录快照过期时也不能覆盖同名文件。
      const res = await window.api.workbench.canvasSave(
        workspacePath, path, serializeCanvasDocument(doc, { plain: true }), null, false
      )
      if (!res.success || !res.data) return showToast(res.error || '导出失败')
      showToast(res.data.saved ? `已导出 ${baseName(path)}` : '文件已存在，请重试')
      void loadFileTree()
    } catch (error) {
      showToast(error instanceof Error ? error.message : '导出失败')
    } finally {
      setExporting(false)
    }
  }

  const saveCopyAs = async (content: string): Promise<void> => {
    if (!workspacePath || !activeCanvasPath) return
    const base = baseName(activeCanvasPath).replace(/\.canvas$/i, '')
    const res = await window.api.workbench.saveTextAs(workspacePath, {
      defaultFileName: `${base}.副本.canvas`,
      content,
      title: '另存画布副本',
      extensions: ['canvas', 'json']
    })
    if (res.success && res.data) showToast('已导出副本')
    else if (!res.success) showToast(res.error || '导出失败')
  }

  const runList = useMemo(() => {
    if (!docEntry) return []
    return Object.values(docEntry.runs).sort((a, b) => b.createdAt - a.createdAt)
  }, [docEntry])

  const activeRunCount = useMemo(
    () => runList.filter((r) => !['done', 'failed', 'cancelled'].includes(r.phase)).length,
    [runList]
  )

  const selectedNodes = useMemo(
    () => nodes.filter((n) => selectedIds.has(n.id)),
    [nodes, selectedIds]
  )
  const singleSelected = selectedNodes.length === 1 ? selectedNodes[0] : null
  const selectedAiTextNode = useMemo(() => {
    if (selectedEdgeId || !singleSelected || !isAiCanvasNode(singleSelected)) return null
    const md = singleSelected.multideck as CanvasAiNodeMultideck
    return md.modality === 'text' ? singleSelected : null
  }, [selectedEdgeId, singleSelected])
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes])
  const aiPromptStyle = useMemo<CSSProperties>(() => {
    if (!selectedAiTextNode) return {}
    const centerX = (selectedAiTextNode.x + selectedAiTextNode.width / 2) * viewport.k + viewport.x
    const belowY = (selectedAiTextNode.y + selectedAiTextNode.height) * viewport.k + viewport.y + 12
    const panelWidth = Math.min(560, Math.max(340, Math.round(selectedAiTextNode.width * viewport.k)))
    return {
      left: Math.round(centerX),
      top: Math.round(belowY),
      width: panelWidth,
      transform: 'translateX(-50%)'
    }
  }, [selectedAiTextNode, viewport])
  // 选中工具条锚定在选中节点（或多选包围盒）上方；连线选中时保持顶部居中兜底
  const selectionToolbarStyle = useMemo<CSSProperties>(() => {
    if (selectedEdgeId || selectedNodes.length === 0) {
      return { top: '3.5rem', left: '50%', transform: 'translateX(-50%)' }
    }
    const b = computeNodesBounds(selectedNodes)
    const centerX = (b.x + b.width / 2) * viewport.k + viewport.x
    const bottomY = b.y * viewport.k + viewport.y - 12
    const halfGuard = 'min(190px, 50%)'
    return {
      left: `clamp(${halfGuard}, ${Math.round(centerX)}px, calc(100% - ${halfGuard}))`,
      top: `min(calc(100% - 8px), max(56px, ${Math.round(bottomY)}px))`,
      transform: 'translate(-50%, -100%)'
    }
  }, [selectedNodes, selectedEdgeId, viewport])

  const handleAddWorkspaceFiles = useCallback(
    (picked: WorkbenchFileNode[]) => {
      const el = containerRef.current
      const centerWorld = el
        ? worldFromClient(
            el.getBoundingClientRect().left + el.clientWidth / 2,
            el.getBoundingClientRect().top + el.clientHeight / 2
          )
        : undefined
      addFilesOrFolders(picked, centerWorld)
      void loadFileTree()
    },
    [addFilesOrFolders, worldFromClient, loadFileTree]
  )
  const groupNodes = useMemo(() => nodes.filter((n) => n.type === 'group') as CanvasGroupNode[], [nodes])
  const imageItems = useMemo<LightboxImageItem[]>(() => {
    const out: LightboxImageItem[] = []
    for (const n of committedNodes) {
      if (n.type !== 'file' || getFileCategory(n.file) !== 'image') continue
      const url = fileCache[n.file]?.imageUrl
      if (!url) continue
      out.push({
        nodeKey: n.id,
        src: url,
        altText: baseName(n.file),
        title: baseName(n.file)
      })
    }
    return out
  }, [committedNodes, fileCache])
  const openImageLightbox = useCallback(
    (relativePath: string) => {
      const idx = imageItems.findIndex((it) => {
        const hit = committedNodes.find((n) => n.id === it.nodeKey)
        return hit?.type === 'file' && hit.file === relativePath
      })
      if (idx >= 0) setLightboxIndex(idx)
    },
    [imageItems, committedNodes]
  )

  const handleUpdateAiDraft = useCallback(
    (
      nodeId: string,
      patch: {
        prompt?: string
        output?: CanvasAiOutputMode
        target?: CanvasAiTarget
        outputDir?: string
      }
    ) => {
      if (!workspacePath || !activeCanvasPath) return
      if (patch.target) {
        recentTargetRef.current = patch.target
        rememberCanvasTarget(patch.target)
      }
      applyMutation(
        workspacePath,
        activeCanvasPath,
        (draft) => {
          const target = draft.nodes.find((n) => n.id === nodeId)
          if (!target?.multideck || !('kind' in target.multideck) || target.multideck.kind !== 'ai-node') return
          const md = target.multideck as CanvasAiNodeMultideck
          if (patch.prompt !== undefined || patch.output !== undefined || patch.target !== undefined || patch.outputDir !== undefined) {
            const baseCfg = md.draft ?? md.current ?? {
              target: recentTargetRef.current ?? { kind: 'api', providerId: 'openai', modelId: 'gpt-4.1' },
              prompt: '',
              output: 'text' as const,
              inputs: []
            }
            md.draft = {
              ...(JSON.parse(JSON.stringify(baseCfg)) as CanvasAiConfig),
              ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
              ...(patch.output !== undefined ? { output: patch.output } : {}),
              ...(patch.target !== undefined ? { target: patch.target } : {}),
              ...(patch.outputDir !== undefined ? { outputDir: patch.outputDir } : {})
            }
          }
        },
        { recordUndo: false }
      )
    },
    [workspacePath, activeCanvasPath, applyMutation]
  )

  const handleRemoveAiInput = useCallback(
    (nodeId: string, inputId: string) => {
      if (!workspacePath || !activeCanvasPath) return
      applyMutation(workspacePath, activeCanvasPath, (draft) => {
        const target = draft.nodes.find((n) => n.id === nodeId)
        if (!target?.multideck || !('kind' in target.multideck) || target.multideck.kind !== 'ai-node') return
        const cfg = target.multideck.draft ?? target.multideck.current
        if (!cfg) return
        if (!target.multideck.draft) target.multideck.draft = JSON.parse(JSON.stringify(cfg)) as CanvasAiConfig
        target.multideck.draft.inputs = target.multideck.draft.inputs.filter((i) => i.id !== inputId)
      })
    },
    [workspacePath, activeCanvasPath, applyMutation]
  )

  const handleAddAiInputClick = useCallback((nodeId: string, el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    const board = containerRef.current?.getBoundingClientRect()
    if (board) setAddInputMenu({ nodeId, x: rect.left - board.left, y: rect.bottom - board.top + 4 })
  }, [])

  const handleLocateNode = useCallback(
    (nodeId: string) => {
      const target = committedNodes.find((n) => n.id === nodeId)
      if (target) {
        setSelectedIds(new Set([nodeId]))
        focusNode(target)
      }
    },
    [committedNodes, focusNode]
  )

  const handleClearAutoFocus = useCallback(() => setPromptAutoFocusId(null), [])

  // 平移和缩放只更新视口变换。节点层以文档和交互状态为依赖，事件按触发时的视口换算坐标。
  const baseCards = useMemo(() => {
    if (!workspacePath || !docEntry?.loaded || docEntry.loadError) return null
    return committedNodes.map((node, index) => (
      <CanvasNodeCard
        key={node.id}
        node={node}
        allNodes={committedNodes}
        zIndex={node.type === 'group' ? 0 : index + 1}
        selected={selectedIds.has(node.id)}
        interactive={interactiveNodeId === node.id}
        isWireTarget={wireTargetId === node.id}
        filePreviewText={node.type === 'file' ? fileCache[node.file]?.text : undefined}
        fileImageUrl={node.type === 'file' ? fileCache[node.file]?.imageUrl : undefined}
        fileMissing={node.type === 'file' ? Boolean(missingFiles[node.file]) : false}
        subCanvasSummary={
          node.type === 'file' && node.file.toLowerCase().endsWith('.canvas')
            ? subCanvasCache[node.file]
            : undefined
        }
        activeRun={
          docEntry?.activeRunByNode[node.id]
            ? docEntry.runs[docEntry.activeRunByNode[node.id]]
            : undefined
        }
        staleState={
          (() => {
            if (isAiCanvasNode(node)) {
              const cur = (node.multideck as CanvasAiNodeMultideck).current
              const hasUnloadedFileInput = cur?.inputs.some((inp) => {
                const src = committedNodes.find((n) => n.id === inp.nodeId)
                return src?.type === 'file' && getFileCategory(src.file) !== 'image' && !missingFiles[src.file] && !(src.file in fileCache)
              })
              if (hasUnloadedFileInput) return 'fresh'
            }
            return computeNodeStaleState(node, committedNodes, resolveNodeContent)
          })()
        }
        editingInline={editingInlineId === node.id}
        isDark={isDark}
        workspacePath={workspacePath}
        onPointerDownNode={startNodeInteraction}
        onDoubleClickNode={(n) => {
          if (n.type === 'file' && missingFiles[n.file]) {
            showToast('文件不存在，可能已被删除或移动')
            return
          }
          if (isAiCanvasNode(n) && (n.multideck as CanvasAiNodeMultideck).modality === 'text') {
            if (n.type === 'file' && (n.multideck as CanvasAiNodeMultideck).current) {
              void openFile(n.file)
            } else {
              setSelectedIds(new Set([n.id]))
              setPromptAutoFocusId(n.id)
            }
          } else if (n.type === 'file' && n.file.toLowerCase().endsWith('.canvas')) {
            void navigateCanvas(n.file)
          } else if (n.type === 'file' && getFileCategory(n.file) === 'image') {
            openImageLightbox(n.file)
          } else if (n.type === 'file') {
            void openFile(n.file)
          } else if (n.type === 'text' && !isAiCanvasNode(n)) {
            setEditingInlineId(n.id)
          } else if (n.type === 'group') {
            fitNodes([n])
          }
        }}
        onTextDraft={(text, original) => {
          textDraft.current = { key: docKey, id: node.id, text, original }
        }}
        onCommitInlineText={(nodeId, nextText, original) => {
          const latest = useCanvasDocStore.getState().entries[docKey]?.doc.nodes.find((n) => n.id === nodeId)
          if (latest?.type !== 'text' || latest.text !== original) {
            recoverTextDraft()
            return
          }
          textDraft.current = null
          setEditingInlineId(null)
          applyMutation(workspacePath, activeCanvasPath, (draft) => {
            const target = draft.nodes.find((n) => n.id === nodeId)
            if (target && target.type === 'text') {
              if (!nextText.trim() && !target.multideck) {
                draft.nodes = draft.nodes.filter((n) => n.id !== nodeId)
                draft.edges = draft.edges.filter((edge) => edge.fromNode !== nodeId && edge.toNode !== nodeId)
              } else {
                target.text = nextText
                if (isPlainTextCanvasNode(target)) {
                  const size = measurePlainTextNodeSize(nextText)
                  target.width = Math.max(target.width, size.width)
                  target.height = Math.max(target.height, size.height)
                }
              }
            }
          })
        }}
        onCancelInline={() => {
          if (textDraft.current?.id === node.id) textDraft.current = null
          setEditingInlineId((id) => id === node.id ? null : id)
        }}
        onOpenFile={(rel) => {
          if (missingFiles[rel]) {
            showToast('文件不存在，可能已被删除或移动')
            return
          }
          void openFile(rel)
        }}
        onOpenImageLightbox={openImageLightbox}
        onEnterSubCanvas={(rel) => {
          if (missingFiles[rel]) {
            showToast('子画布文件不存在，可能已被删除或移动')
            return
          }
          void navigateCanvas(rel)
        }}
        onOpenExternalUrl={(url) => window.open(url, '_blank')}
        onRequestInlineEdit={(id) => setEditingInlineId(id)}
        onCancelRun={(id) => void handleCancelRun(id)}
        onToggleInteractive={(nodeId) => {
          setSelectedIds(new Set([nodeId]))
          setInteractiveNodeId((cur) => (cur === nodeId ? null : nodeId))
        }}
        onSwitchAiVersion={(nodeId, delta) => {
          applyMutation(workspacePath, activeCanvasPath, (draft) => {
            const idx = draft.nodes.findIndex((n) => n.id === nodeId)
            if (idx === -1) return
            const target = draft.nodes[idx]
            if (!target.multideck || !('kind' in target.multideck) || target.multideck.kind !== 'ai-node') return
            const md = target.multideck as CanvasAiNodeMultideck
            if (!md.current || md.history.length === 0) return
            const pool = [...md.history, md.current]
            const nextVer = delta < 0 ? pool[pool.length - 2] : pool[0]
            md.history = pool.filter((v) => v.versionId !== nextVer.versionId)
            md.current = nextVer
            if (nextVer.file) {
              draft.nodes[idx] = { ...target, type: 'file', file: nextVer.file, multideck: md } as CanvasFileNode
            } else {
              draft.nodes[idx] = { ...target, type: 'text', text: nextVer.text ?? '', multideck: md } as CanvasTextNode
            }
          })
        }}
        onRemoveNode={(nodeId) => {
          applyMutation(workspacePath, activeCanvasPath, (draft) => {
            draft.nodes = draft.nodes.filter((n) => n.id !== nodeId)
            draft.edges = draft.edges.filter((e) => e.fromNode !== nodeId && e.toNode !== nodeId)
          })
        }}
        onSaveFileInline={saveReferencedFile}
      />
    ))
  }, [
    workspacePath, docEntry, committedNodes, selectedIds, interactiveNodeId, wireTargetId, fileCache, subCanvasCache, missingFiles,
    resolveNodeContent, editingInlineId, isDark, startNodeInteraction,
    navigateCanvas, openImageLightbox, openFile, fitNodes, docKey, showToast, applyMutation,
    activeCanvasPath, handleCancelRun, saveReferencedFile, recoverTextDraft
  ])

  // During a geometry gesture, leave untouched card elements and handlers stable.
  // Only cards with preview coordinates need a new React element.
  const cards = useMemo(() => {
    if (!dragPreview) return baseCards
    return baseCards?.map((card, index) => {
      const base = committedNodes[index]
      const patch = dragPreview.get(base.id)
      return patch ? cloneElement(card, {
        node: { ...base, ...patch },
        ...(base.type === 'group' ? { allNodes: nodes } : {})
      }) : card
    }) ?? null
  }, [baseCards, committedNodes, dragPreview, nodes])

  // ---------------- 诊断与空态 ----------------
  if (!workspacePath || !activeCanvasPath) {
    return (
      <div className="flex-1 h-full flex items-center justify-center text-body text-fg-muted bg-surface-solid">
        请先打开工作区中的 .canvas 文件
      </div>
    )
  }

  if (!docEntry?.loaded) return <div className="m-auto text-label text-fg-muted">正在读取画布…</div>

  if (docEntry.loadError) {
    return (
      <div className="flex-1 h-full flex flex-col items-center justify-center p-8 text-center bg-surface-solid gap-4">
        <AppIcon name="warning" size={28} className="text-accent-amber" />
        <h3 className="text-body-lg font-semibold text-fg-primary">{docEntry.readOnlyRaw === null ? '无法读取画布' : '画布只读'}</h3>
        <p className="text-body text-fg-muted max-w-md">{docEntry.loadError}</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void ensureLoaded(workspacePath, activeCanvasPath, true)}
            className="h-9 px-4 rounded-lg border border-border-subtle bg-surface-subtle text-label text-fg-primary"
          >
            重新读取
          </button>
          {navStack.length > 1 && (
            <button type="button" className="h-9 px-3 text-label text-primary" onClick={() => setNavStack((s) => s.slice(0, -1))}>
              返回上级
            </button>
          )}
          {docEntry.readOnlyRaw !== null && <button
            type="button"
            onClick={() => void saveCopyAs(docEntry.readOnlyRaw!)}
            className="h-9 px-4 rounded-lg bg-primary-fill text-on-fill text-label font-medium"
          >
            导出原文
          </button>}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={editorRef}
      data-canvas-editor=""
      tabIndex={-1}
      onPointerDownCapture={(e) => {
        touchCanvasHandle(handleInstanceIdRef.current)
        if (!(e.target as Element).closest('button,input,textarea,select,a,[contenteditable]')) {
          e.currentTarget.focus({ preventScroll: true })
        }
      }}
      className={`${isFocus ? 'fixed inset-0 z-modal' : 'relative flex-1 h-full'} flex flex-col overflow-hidden bg-surface-subtle outline-none`}
    >
      {docEntry.saveError && !docEntry.conflict && (
        <div role="alert" className="flex shrink-0 items-center gap-2 px-3 py-2 text-label text-danger bg-surface-solid">
          <span className="flex-1 truncate" title={docEntry.saveError}>{docEntry.saveError}</span>
          <button type="button" className="text-primary" onClick={() => void flushSave(workspacePath, activeCanvasPath)}>重试</button>
          <button type="button" className="text-primary" onClick={() => void saveCopyAs(serializeCanvasDocument(docEntry.doc))}>另存副本</button>
        </div>
      )}
      {/* 冲突提示条 */}
      {docEntry?.conflict && (
        <div role="alert" className="shrink-0 px-3 py-1.5 bg-warning-tint/10 border-b border-warning/30 flex flex-wrap items-center gap-2 text-caption text-warning z-popover">
          <span className="flex grow basis-56 min-w-0 items-center gap-2">
            <AppIcon name="warning" size={14} className="shrink-0 text-accent-amber" />
            <span className="break-words min-w-0">{docEntry.saveError || '画布已在外部修改'}</span>
          </span>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            <button type="button" className="h-6 px-2 rounded bg-primary-fill text-on-fill hover:opacity-90" onClick={() => void saveCopyAs(serializeCanvasDocument(docEntry.doc))}>另存副本</button>
            <button
              type="button"
              onClick={() => void resolveConflictReload(workspacePath, activeCanvasPath)}
              className="h-6 px-2 rounded border border-warning/40 bg-surface-solid text-fg-primary"
            >
              重载磁盘版本
            </button>
            <button
              type="button"
              onClick={() => void resolveConflictOverwrite(workspacePath, activeCanvasPath)}
              className="h-6 px-2 rounded border border-danger/30 bg-surface-solid text-danger hover:bg-danger/10"
            >
              覆盖保存
            </button>
          </div>
        </div>
      )}

      {/* 画布主体 */}
      <div className="relative flex-1 min-h-0 overflow-hidden" style={{ containerType: 'inline-size' }}>
        <CanvasViewport
          key={docKey}
          containerRef={containerRef}
          viewport={viewport}
          isActive={isActive}
          onViewportChange={setViewport}
          onCanvasPointerDown={handleCanvasPointerDown}
          onCanvasDeselect={() => {
            setSelectedIds(new Set())
            setSelectedEdgeId(null)
          }}
          onCanvasDoubleClick={(e: MouseEvent<HTMLDivElement>) => {
            createTextNode(worldFromClient(e.clientX, e.clientY))
          }}
          onDrop={handleDrop}
        >
          <CanvasEdges
            nodes={nodes}
            edges={edges}
            selectedNodeIds={selectedIds}
            selectedEdgeId={selectedEdgeId}
            wirePreview={wirePreview}
            onSelectEdge={(edgeId) => {
              setSelectedIds(new Set())
              setSelectedEdgeId(edgeId)
            }}
            onDoubleClickEdge={(edge) => setEditingEdge(edge)}
          />

          <div className="absolute inset-0" style={{ zIndex: 2 }}>
            {cards}
          </div>
        </CanvasViewport>

        {/* 框选矩形 */}
        {rubberBox && (
          <div
            className="pointer-events-none absolute border border-primary bg-primary-fill/10 rounded-sm z-dropdown"
            style={rubberBox}
          />
        )}

        {/* 空态引导 */}
        {docEntry?.loaded && nodes.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-dropdown">
            <div className="pointer-events-auto flex flex-col items-center gap-2.5 text-center">
              <div className="text-body font-medium text-fg-secondary">画布还是空的</div>
              <div className="text-caption text-fg-muted">
                双击空白处新建文字卡片，或直接添加工作区文件 / 文件夹
              </div>
              <button
                type="button"
                onClick={() => setFilePickerOpen(true)}
                className="mt-1 h-8 px-3 rounded-lg border border-border-subtle bg-surface-solid text-caption text-fg-primary hover:bg-surface-hover flex items-center gap-1.5 shadow-sm"
              >
                <AppIcon name="note_add" size={15} />
                <span>添加工作区文件</span>
              </button>
            </div>
          </div>
        )}

        {/* 左上浮条：撤销/重做/适应/分区大纲/子画布面包屑 */}
        <div
          data-canvas-no-zoom
          className="absolute top-2.5 left-2.5 z-dropdown bg-surface-solid border border-border-subtle rounded-xl p-1 flex items-center gap-0.5 shadow-sm max-w-[55%]"
        >
          <button
            type="button"
            disabled={!docEntry?.past.length}
            onClick={() => undoDoc(workspacePath, activeCanvasPath)}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-primary hover:bg-surface-hover disabled:opacity-35"
            title="撤销 (Ctrl+Z)"
          >
            <AppIcon name="undo" size={14} />
          </button>
          <button
            type="button"
            disabled={!docEntry?.future.length}
            onClick={() => redoDoc(workspacePath, activeCanvasPath)}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-primary hover:bg-surface-hover disabled:opacity-35"
            title="重做 (Ctrl+Shift+Z)"
          >
            <AppIcon name="redo" size={14} />
          </button>
          <div className="w-px h-4 bg-border-subtle mx-0.5" />
          <button
            type="button"
            onClick={() => fitNodes()}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-primary hover:bg-surface-hover"
            title="适应全部 (F)"
          >
            <AppIcon name="fit_screen" size={14} />
          </button>
          <div className="relative">
            <button
              type="button"
              onClick={() => setSectionsOpen((v) => !v)}
              className="h-7 px-2 flex items-center gap-1 rounded-md text-caption text-fg-primary hover:bg-surface-hover"
              title="分区大纲与打包为子画布"
            >
              <AppIcon name="account_tree" size={13} />
              <span>分区</span>
            </button>
            {sectionsOpen && (
              <div className="absolute top-9 left-0 z-popover w-64 bg-surface-solid border border-border-subtle rounded-xl p-1 shadow-xl">
                <div className="px-2 py-1 text-tiny text-fg-muted font-medium">Section 分区大纲</div>
                {groupNodes.length === 0 ? (
                  <div className="px-2 py-3 text-caption text-fg-muted">暂无分组</div>
                ) : (
                  groupNodes.map((g) => (
                    <div key={g.id} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedIds(new Set([g.id]))
                          focusNode(g)
                          setSectionsOpen(false)
                        }}
                        className="flex-1 min-w-0 px-2 py-1.5 rounded-lg text-left text-caption text-fg-primary hover:bg-surface-hover truncate"
                      >
                        {g.label || '未命名分区'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSectionsOpen(false)
                          void packGroupToSubCanvas(g)
                        }}
                        className="h-6 px-1.5 rounded text-tiny text-accent-purple hover:bg-surface-hover shrink-0"
                        title="打包为嵌套子画布"
                      >
                        子画布
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
          {navStack.length > 1 && (
            <>
              <div className="w-px h-4 bg-border-subtle mx-0.5" />
              <div className="flex items-center gap-0.5 overflow-hidden">
                {navStack.map((p, idx) => (
                  <div key={p} className="flex items-center gap-0.5 min-w-0">
                    {idx > 0 && <span className="text-tiny text-fg-muted">›</span>}
                    <button
                      type="button"
                      onClick={() => void navigateCanvas(p)}
                      className={`h-6 px-1.5 rounded text-caption truncate max-w-[110px] ${
                        idx === navStack.length - 1
                          ? 'text-fg-primary font-semibold'
                          : 'text-fg-muted hover:bg-surface-hover'
                      }`}
                    >
                      {baseName(p).replace(/\.canvas$/i, '')}
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        {/* 右上浮条：记录 / 导出 / 专注 */}
        <div
          data-canvas-no-zoom
          className="absolute top-2.5 right-2.5 z-dropdown bg-surface-solid border border-border-subtle rounded-xl p-1 flex items-center gap-0.5 shadow-sm"
        >
          <button
            type="button"
            onClick={() => setRunsOpen((v) => !v)}
            className="h-7 px-2 flex items-center gap-1 rounded-md text-caption text-fg-primary hover:bg-surface-hover"
            title="生成记录"
          >
            <AppIcon name="history" size={14} />
            <span>记录</span>
            {activeRunCount > 0 && (
              <span className="min-w-[16px] h-4 px-1 rounded-full bg-primary-fill text-on-fill text-tiny flex items-center justify-center">
                {activeRunCount}
              </span>
            )}
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void exportPlainCopy()}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-primary hover:bg-surface-hover disabled:opacity-35"
            title="在同目录导出通用画布副本（JSON Canvas 1.0）"
            aria-label="导出通用画布副本"
          >
            <AppIcon name={exporting ? 'progress_activity' : 'download'} size={14} />
          </button>
          <button
            type="button"
            onClick={() => setIsFocus((v) => !v)}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-primary hover:bg-surface-hover"
            title={isFocus ? '退出专注 (Esc)' : '专注模式'}
          >
            <AppIcon name={isFocus ? 'compress' : 'center_focus_strong'} size={14} />
          </button>
        </div>

        {/* 选中悬浮工具栏：默认紧贴选中卡片上方 */}
        {(selectedNodes.length > 0 || selectedEdgeId) && (
          <div
            data-canvas-no-zoom
            style={selectionToolbarStyle}
            className="absolute max-w-[95%] overflow-x-auto z-dropdown bg-surface-solid rounded-xl p-1 flex items-center gap-1 whitespace-nowrap shadow-lg border border-primary/40"
          >
            {selectedEdgeId ? (
              findDerivedAiInput(nodes, selectedEdgeId) ? (
                <button
                  type="button"
                  onClick={deleteSelection}
                  className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-danger flex items-center gap-1"
                  title="断开 AI 引用连线 (Delete)"
                >
                  <AppIcon name="link_off" size={13} />
                  <span>断开引用</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const found = edges.find((e) => e.id === selectedEdgeId)
                      if (found) setEditingEdge(found)
                    }}
                    className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-fg-primary flex items-center gap-1"
                  >
                    <AppIcon name="edit" size={13} />
                    <span>编辑连线</span>
                  </button>
                  <button
                    type="button"
                    onClick={deleteSelection}
                    className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-danger flex items-center gap-1"
                    title="取消连线 (Delete)"
                  >
                    <AppIcon name="delete" size={13} />
                    <span>取消连线</span>
                  </button>
                </>
              )
            ) : singleSelected?.type === 'group' ? (
              <>
                <button
                  type="button"
                  onClick={() => void packGroupToSubCanvas(singleSelected)}
                  className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-accent-purple flex items-center gap-1"
                >
                  <AppIcon name="inventory_2" size={13} />
                  <span>转为子画布</span>
                </button>
                <button
                  type="button"
                  onClick={() => createAiTextNode('text')}
                  className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-primary flex items-center gap-1"
                >
                  <AppIcon name="auto_awesome" size={13} />
                  <span>问 AI</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => createAiTextNode('text')}
                  className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-primary flex items-center gap-1"
                >
                  <AppIcon name="auto_awesome" size={13} />
                  <span>问 AI</span>
                </button>
                <button
                  type="button"
                  onClick={() => sendSelectionToRight('ai')}
                  className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-fg-primary flex items-center gap-1"
                >
                  <AppIcon name="send" size={13} />
                  <span>发往 AI</span>
                </button>
                <button
                  type="button"
                  onClick={() => sendSelectionToRight('agent')}
                  className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-fg-primary flex items-center gap-1"
                >
                  <AppIcon name="smart_toy" size={13} />
                  <span>发往 Agent</span>
                </button>
                {singleSelected && singleSelected.type === 'file' && getFileCategory(singleSelected.file) === 'mindmap' && !missingFiles[singleSelected.file] && (
                  <button
                    type="button"
                    onClick={() => setInteractiveNodeId((cur) => (cur === singleSelected.id ? null : singleSelected.id))}
                    className={`h-7 px-2.5 rounded-lg text-caption flex items-center gap-1 transition-colors ${
                      interactiveNodeId === singleSelected.id
                        ? 'bg-primary-fill/15 text-primary font-medium'
                        : 'hover:bg-surface-hover text-fg-primary'
                    }`}
                    title={interactiveNodeId === singleSelected.id ? '退出导图交互模式 (Esc)' : '进入导图交互（内部缩放与平移）'}
                  >
                    <AppIcon name="ads_click" size={13} />
                    <span>{interactiveNodeId === singleSelected.id ? '退出交互' : '交互导图'}</span>
                  </button>
                )}
                {singleSelected && isPlainTextCanvasNode(singleSelected) && (
                  <button
                    type="button"
                    onClick={() => handleConvertTextToDoc(singleSelected)}
                    className="h-7 px-2.5 rounded-lg hover:bg-surface-hover text-caption text-fg-primary flex items-center gap-1"
                    title="将卡片转为独立 Markdown 文档并保留连线"
                  >
                    <AppIcon name="description" size={13} />
                    <span>转为文档</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={createGroupFromSelection}
                  className="h-7 px-2 rounded-lg hover:bg-surface-hover text-caption text-fg-primary flex items-center gap-1"
                  title="创建分组 (Ctrl+G)"
                >
                  <AppIcon name="inventory_2" size={13} />
                </button>
              </>
            )}
            {!selectedEdgeId && (
              <>
                <button
                  type="button"
                  onClick={copySelection}
                  className="h-7 px-2 rounded-lg hover:bg-surface-hover text-caption text-fg-primary flex items-center gap-1"
                  title="复制选中卡片 (Ctrl/Cmd+C)"
                  aria-label="复制选中卡片"
                >
                  <AppIcon name="content_copy" size={13} />
                </button>
                <button
                  type="button"
                  onClick={deleteSelection}
                  className="h-7 px-2 rounded-lg hover:bg-surface-hover text-caption text-danger flex items-center gap-1"
                  title="移除选中 (Delete)"
                >
                  <AppIcon name="delete" size={13} />
                </button>
              </>
            )}
          </div>
        )}

        {/* 选中 AI 文字节点下方悬浮输入区（参照 infinite-canvas） */}
        {selectedAiTextNode && !dragPreview && (
          <CanvasAiPromptPanel
            node={selectedAiTextNode}
            byId={nodeById}
            activeRun={
              docEntry?.activeRunByNode[selectedAiTextNode.id]
                ? docEntry.runs[docEntry.activeRunByNode[selectedAiTextNode.id]]
                : undefined
            }
            availableTargets={availableTargets}
            style={aiPromptStyle}
            autoFocus={promptAutoFocusId === selectedAiTextNode.id}
            onAutoFocused={handleClearAutoFocus}
            onUpdateDraft={handleUpdateAiDraft}
            onRun={(n) => void handleRunAiNode(n)}
            onCancelRun={(id) => void handleCancelRun(id)}
            onRemoveInput={handleRemoveAiInput}
            onAddInputClick={handleAddAiInputClick}
            onLocateNode={handleLocateNode}
            onPickOutputDir={handlePickAiOutputDir}
            onOpenRunsPopover={() => setRunsOpen((v) => !v)}
          />
        )}

        {/* 底部创建工具条：统一「图标 + 文字」的悬浮胶囊（左键框选，右键/中键/空格拖动画布） */}
        <div
          data-canvas-no-zoom
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-dropdown max-w-[calc(100%-32px)] overflow-x-auto bg-surface-solid border border-border-subtle rounded-xl p-1 flex items-center gap-0.5 whitespace-nowrap shadow-lg"
        >
          <button
            type="button"
            onClick={() => createTextNode()}
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-lg text-caption text-fg-primary hover:bg-surface-hover shrink-0"
            title="文字卡片 (T)"
          >
            <AppIcon name="text_fields" size={15} />
            <span>文字</span>
          </button>
          <button
            type="button"
            onClick={() => setFilePickerOpen(true)}
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-lg text-caption text-fg-primary hover:bg-surface-hover shrink-0"
            title="添加工作区中的文件或文件夹到画布"
          >
            <AppIcon name="note_add" size={15} />
            <span>文件</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-lg text-caption text-fg-primary hover:bg-surface-hover shrink-0"
            title="导入本地图片（也可 Ctrl+V 粘贴截图）"
          >
            <AppIcon name="image" size={15} />
            <span>图片</span>
          </button>
          <button
            type="button"
            onClick={createGroupFromSelection}
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-lg text-caption text-fg-primary hover:bg-surface-hover shrink-0"
            title={selectedNodes.length > 0 ? '用分区框住选中卡片 (Ctrl+G)' : '新建空白分组 (Ctrl+G)'}
          >
            <AppIcon name="inventory_2" size={15} />
            <span>分组</span>
          </button>
          <div className="w-px h-4 bg-border-subtle mx-1 shrink-0" />
          <button
            type="button"
            onClick={() => createAiTextNode('text')}
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-lg text-caption text-fg-primary hover:bg-surface-hover shrink-0"
            title="新建 AI 文字提问节点（API 优先 / 网页可选）"
          >
            <AppIcon name="auto_awesome" size={15} className="text-primary" />
            <span>问 AI</span>
          </button>
          <button
            type="button"
            onClick={() => createAiTextNode('map')}
            className="h-8 px-2.5 flex items-center gap-1.5 rounded-lg text-caption text-fg-primary hover:bg-surface-hover shrink-0"
            title="基于选中材料生成思维导图"
          >
            <AppIcon name="diagram_flow_horizontal" size={15} />
            <span>导图</span>
          </button>
        </div>

        {/* 右下缩放 */}
        <div
          data-canvas-no-zoom
          className="absolute bottom-3.5 [@container(max-width:680px)]:bottom-16 right-3 z-dropdown bg-surface-solid border border-border-subtle rounded-xl p-0.5 flex items-center gap-0.5 shadow-sm"
        >
          <button
            type="button"
            title="缩小"
            onClick={() => zoomCenter(viewport.k / 1.2)}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-primary hover:bg-surface-hover"
          >
            <AppIcon name="zoom_out" size={14} />
          </button>
          <button
            type="button"
            title="重置为 100%"
            onClick={() => zoomCenter(1)}
            className="min-w-[44px] h-7 px-1 text-tiny text-fg-primary tabular-nums rounded-md hover:bg-surface-hover"
          >
            {Math.round(viewport.k * 100)}%
          </button>
          <button
            type="button"
            title="放大"
            onClick={() => zoomCenter(viewport.k * 1.2)}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-primary hover:bg-surface-hover"
          >
            <AppIcon name="zoom_in" size={14} />
          </button>
        </div>

        {/* 拖线至空白创建节点菜单 */}
        {wireCreateMenu && (
          <div
            data-canvas-no-zoom
            className="absolute z-popover w-44 bg-surface-solid border border-border-subtle rounded-xl p-1 shadow-xl"
            style={{
              left: `clamp(4px, ${wireCreateMenu.screenX}px, 100% - 180px)`,
              top: `clamp(4px, ${wireCreateMenu.screenY}px, 100% - 144px)`
            }}
          >
            <div className="px-2 py-1 text-tiny text-fg-muted">创建下游节点</div>
            <button
              type="button"
              onClick={() => {
                const m = wireCreateMenu
                setWireCreateMenu(null)
                createTextNode({ x: m.worldX, y: m.worldY }, { fromNodeId: m.fromNodeId, fromSide: m.fromSide })
              }}
              className="w-full px-2 py-1.5 rounded-lg text-left text-caption text-fg-primary hover:bg-surface-hover flex items-center gap-1.5"
            >
              <AppIcon name="text_fields" size={13} />
              <span>文字卡片</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const m = wireCreateMenu
                setWireCreateMenu(null)
                const src = nodes.find((n) => n.id === m.fromNodeId)
                createAiTextNode('text', src ? [src] : [], { x: m.worldX + 120, y: m.worldY })
              }}
              className="w-full px-2 py-1.5 rounded-lg text-left text-caption text-primary hover:bg-surface-hover flex items-center gap-1.5"
            >
              <AppIcon name="auto_awesome" size={13} />
              <span>AI 文字提问</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const m = wireCreateMenu
                setWireCreateMenu(null)
                const src = nodes.find((n) => n.id === m.fromNodeId)
                createAiTextNode('map', src ? [src] : [], { x: m.worldX + 120, y: m.worldY })
              }}
              className="w-full px-2 py-1.5 rounded-lg text-left text-caption text-success hover:bg-surface-hover flex items-center gap-1.5"
            >
              <AppIcon name="diagram_flow_horizontal" size={13} />
              <span>生成思维导图</span>
            </button>
          </div>
        )}

        {/* 添加 AI 材料菜单 */}
        {addInputMenu && (
          <div
            data-canvas-no-zoom
            className="absolute z-popover w-56 max-h-64 overflow-auto bg-surface-solid border border-border-subtle rounded-xl p-1 shadow-xl"
            style={{
              left: `clamp(4px, ${addInputMenu.x}px, 100% - 228px)`,
              top: `clamp(4px, ${addInputMenu.y}px, 100% - 260px)`
            }}
          >
            <div className="px-2 py-1 text-tiny text-fg-muted">选择要引用的画布节点</div>
            {nodes
              .filter((n) => n.type !== 'group' && n.id !== addInputMenu.nodeId)
              .map((cand) => (
                <button
                  key={cand.id}
                  type="button"
                  onClick={() => {
                    const targetId = addInputMenu.nodeId
                    setAddInputMenu(null)
                    if (wouldCreateAiCycle(nodes, cand.id, targetId)) {
                      showToast('禁止形成 AI 引用循环')
                      return
                    }
                    applyMutation(workspacePath, activeCanvasPath, (draft) => {
                      const t = draft.nodes.find((n) => n.id === targetId)
                      if (!t?.multideck || !('kind' in t.multideck) || t.multideck.kind !== 'ai-node') return
                      const cfg = t.multideck.draft ?? t.multideck.current ?? {
                        target: recentTargetRef.current ?? { kind: 'api', providerId: 'openai', modelId: 'gpt-4.1' },
                        prompt: '',
                        output: 'text' as const,
                        inputs: []
                      }
                      if (cfg.inputs.some((i) => i.nodeId === cand.id)) return
                      if (!t.multideck.draft) t.multideck.draft = JSON.parse(JSON.stringify(cfg)) as CanvasAiConfig
                      t.multideck.draft.inputs.push({ id: makeId('in'), nodeId: cand.id, role: 'context', scope: 'full' })
                    })
                  }}
                  className="w-full px-2 py-1.5 rounded-lg text-left text-caption text-fg-primary hover:bg-surface-hover truncate"
                >
                  {cand.type === 'file'
                    ? baseName(cand.file)
                    : cand.type === 'link'
                      ? cand.url
                      : cand.type === 'text'
                        ? cand.text.slice(0, 20) || '文本卡片'
                        : cand.label || '分组'}
                </button>
              ))}
          </div>
        )}

        {/* 生成记录 Popover */}
        <CanvasRunsPopover
          open={runsOpen}
          runs={runList}
          onClose={() => setRunsOpen(false)}
          onJumpNode={(nodeId) => {
            const target = nodes.find((n) => n.id === nodeId)
            if (target) {
              setSelectedIds(new Set([nodeId]))
              focusNode(target)
            }
          }}
          onCancelRun={(id) => void handleCancelRun(id)}
        />

        {toast && (
          <div className="pointer-events-none absolute bottom-16 left-1/2 -translate-x-1/2 z-modal px-3 py-1.5 rounded-lg bg-fg-primary text-surface-solid text-caption shadow-lg whitespace-nowrap">
            {toast}
          </div>
        )}

        <WorkbenchImageLightbox
          open={lightboxIndex !== null && imageItems.length > 0}
          items={imageItems}
          activeIndex={lightboxIndex ?? 0}
          onSelectIndex={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      </div>

      {/* 本地图片选择隐藏 input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          const reader = new FileReader()
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              void saveAndInsertImage({
                dataUrl: reader.result,
                fileNamePrefix: file.name.replace(/\.[^.]+$/, '') || '图片'
              })
            }
          }
          reader.readAsDataURL(file)
        }}
      />

      <CanvasEdgeModal
        edge={editingEdge}
        onClose={() => setEditingEdge(null)}
        onSave={(edgeId, edit) => {
          setEditingEdge(null)
          const { lineStyle, ...fields } = edit
          applyMutation(workspacePath, activeCanvasPath, (draft) => {
            const e = draft.edges.find((x) => x.id === edgeId)
            if (!e || e.multideck?.inputId) return
            Object.assign(e, fields)
            e.multideck = { ...e.multideck, lineStyle }
          })
        }}
        onDelete={(edgeId) => {
          setEditingEdge(null)
          applyMutation(workspacePath, activeCanvasPath, (draft) => {
            draft.edges = draft.edges.filter((x) => x.id !== edgeId)
          })
          setSelectedEdgeId((cur) => (cur === edgeId ? null : cur))
        }}
      />

      <CanvasFilePickerModal
        open={filePickerOpen}
        workspaceRoot={workspacePath}
        excludePath={activeCanvasPath}
        onClose={() => setFilePickerOpen(false)}
        onConfirm={handleAddWorkspaceFiles}
      />

      <CanvasFolderPickerModal
        open={folderPicker !== null}
        title={folderPicker?.kind === 'convert' ? '转为文档' : '选择输出文件夹'}
        description={
          folderPicker?.kind === 'convert'
            ? '将文本卡片转为独立 Markdown 文档并保留节点与连线，请选择保存位置。'
            : '生成的 Markdown 文档 / 思维导图将保存到所选文件夹。'
        }
        fileTree={fileTree}
        initialDir={folderPicker?.dir ?? ''}
        fileName={
          folderPicker?.kind === 'convert'
            ? {
                value: folderPicker.fileName,
                onChange: (value) =>
                  setFolderPicker((prev) => (prev?.kind === 'convert' ? { ...prev, fileName: value } : prev)),
                placeholder: '文档名称',
                suffix: '.md'
              }
            : undefined
        }
        confirmLabel={folderPicker?.kind === 'convert' ? '转换并保存' : '确定'}
        onCreateFolder={(parentDir, name) => createFolder(parentDir, name)}
        onCancel={() => setFolderPicker(null)}
        onConfirm={(dir) => {
          if (!folderPicker) return
          if (folderPicker.kind === 'convert') {
            void confirmConvertTextToDoc(folderPicker.nodeId, dir, folderPicker.fileName)
          } else {
            confirmAiOutputDir(folderPicker.nodeId, dir)
          }
        }}
      />
    </div>
  )
}
