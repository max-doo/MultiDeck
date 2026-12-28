import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ConversationMindmap, MindmapCandidate, MindmapMaterial, MindmapTask } from '../../../../shared/types/notes'
import { parseMindmapFile, isMindmapId, MINDMAP_FILE_SIZE_LIMIT } from '../../../../shared/utils/mindmapFile'
import { mergeMindmapCandidate, normalizeMindmapNewlines } from '../../../../shared/utils/mindmapEdits'
import { isBlankMindmapContent } from '../../../../shared/utils/mindmap'
import { MindmapEditor } from '../ConversationMindmapPanel'
import type { MindmapEditorRef } from '../ConversationMindmapPanel'
import type { LocalMindmapPanelRef } from '../LocalMindmapPanel'
import MindmapComposer, { renderMindmapPlatformOption, useMindmapPlatformAuth } from '../MindmapComposer'
import MindmapActionsMenu from '../MindmapActionsMenu'
import MindmapSourceChip from '../MindmapSourceChip'
import {
  decodeDocKey,
  encodeDocKey,
  encodeWebKey,
  findLiveMindmapSourcePane,
  flattenMindmapTreeFiles,
  MindmapSourcePicker,
  mindmapVaultDisplayName,
  normalizeMindmapRootKey,
  type MindmapAiSource,
  type MindmapWebSource,
  type SourcePickerDocGroup,
  type SourcePickerItem
} from '../MindmapSourcePicker'
import CustomDropdown from '../CustomDropdown'
import { AppIcon } from '../icons/AppIcon'
import FileTypeIcon from './FileTypeIcon'
import { PreviewFallbackState, PreviewHeader } from './WorkbenchPreviewChrome'
import { formatFileSize } from '../../utils/formatBytes'
import { downloadMindmapMarkdown, exportMindmapFreemind } from '../../utils/mindmapExport'
import { useWorkbenchStore } from '../../store/workbenchStore'
import type { SaveActiveFileResult } from '../../store/workbenchStore'
import { useFilePaneId, useGraphicHostOpenTarget, useWorkbenchPaneStoreApi } from '../../store/workbenchPaneContext'
import { useFreeWorkbenchStore } from '../../store/freeWorkbenchStore'
import { useAppStore } from '../../store/appStore'
import { openConversationInLayout } from '../free-workbench/openConversationInLayout'
import { resolveSourceConversation } from '../../utils/noteSourceConversation'
import { resolveVaultDocumentMaterial, DOCUMENT_MATERIAL_EXTENSIONS } from '../../utils/mindmapDocumentMaterial'
import { consumeMindmapSelection, subscribeMindmapSelection, type PendingMindmapSelection } from '../../utils/mindmapSelection'
import { createGraphicTarget } from '../../../../shared/utils/graphicTarget'
import type { FreePaneState } from '../../../../shared/types/freeWorkbench'

const EMPTY_FREE_PANES: Record<string, FreePaneState> = {}

/**
 * 文件面板打开 `.mindmap.md` 的导图编辑视图：
 * - 画布（含导图/大纲切换）渲染正文，frontmatter 不进编辑区；
 * - 库成员资格由 frontmatter id 决定（导图可在工作区任意位置，不限 mindmaps/）：
 *   有合法 id 走 mindmaps:update 按 id 寻址管线；缺 id 走 workbench:mindmap-save 就地写盘，第一次保存分配 id（保存即收养）；
 * - 挂载时注册 mindmapSaveHandler 接管 Ctrl+S/切标签保存（冲刷防抖），通用文本写盘链对 mindmap 类别已拒写兜底；
 * - 订阅 notes:changed：外部软件/其他面板改动文件时，非编辑态自动重载画布，
 *   编辑态（画布有未同步编辑）不动，交给画布的版本戳/正文比对冲突出口。
 */
export default function WorkbenchMindmapFileEditor({
  isActive = true,
  keepSaveHandlerActive = false
}: {
  isActive?: boolean
  /** 每标签独立 store 的图示宿主传 true：隐藏标签仍保留本 store 的保存句柄，便于关标签/退出兜底落盘。 */
  keepSaveHandlerActive?: boolean
}): JSX.Element {
  const workspacePath = useWorkbenchStore(state => state.workspacePath)
  const activeFilePath = useWorkbenchStore(state => state.activeFilePath)
  const activeFileContent = useWorkbenchStore(state => state.activeFileContent)
  const activeFileSize = useWorkbenchStore(state => state.activeFileSize)
  const activeFileOversized = useWorkbenchStore(state => state.activeFileOversized)
  const openInSystem = useWorkbenchStore(state => state.openInSystem)
  const revealFile = useWorkbenchStore(state => state.revealFile)
  const fileTree = useWorkbenchStore(state => state.fileTree)
  // 命令式调用必须走 pane 作用域实例：useWorkbenchStore.getState()/setState 静态绑定 legacy store，
  // 自由工作台文件面板里写 handler/activeFileContent 会落到未使用的实例上。
  const wbStoreApi = useWorkbenchPaneStoreApi()
  // 自由工作台面板内为 paneId，legacy（文档工作台）为 null：
  // 自由工作台模式下自动汇聚布局内 AI 面板、浏览器网页、跨工作区文档来源及划词插入。
  const filePaneId = useFilePaneId()
  const onOpenGraphicTarget = useGraphicHostOpenTarget()
  const freePanes = useFreeWorkbenchStore(state => (filePaneId ? state.panes : EMPTY_FREE_PANES))
  const editorRef = useRef<MindmapEditorRef | null>(null)
  const panelRef = useRef<LocalMindmapPanelRef | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  /** 画布最近一次与磁盘同步的内容：外部变更重载时用它区分「自己的回声」与真实外部改动。 */
  const lastSyncedRef = useRef<{ markdown: string; updatedAt?: number } | null>(null)

  const parsed = useMemo(() => parseMindmapFile(activeFileContent), [activeFileContent])
  const body = useMemo(() => normalizeMindmapNewlines(parsed.body), [parsed.body])
  const frontmatter = parsed.frontmatter
  const hasId = isMindmapId(frontmatter.id)
  // 未收养（缺 id）文件给临时展示 id：第一次保存后由回执的真实 id 替换。
  const [adoptedId, setAdoptedId] = useState<string | null>(null)
  useEffect(() => {
    setAdoptedId(null)
    lastSyncedRef.current = null
  }, [activeFilePath])

  // ── composer 状态机（文件标签页变体：generate 只提供工作区文档一档来源）──
  // 草稿缓存键为文件路径；与库面板/legacy 面板共享同一 composerDrafts 键空间不会碰撞（路径≠导图 id）。
  const composerDraftsRef = useRef(new Map<string, { generate: string; modify: string }>())
  const composerFileDrafts = composerDraftsRef.current
  const models = useAppStore(state => state.models)
  const savedPlatform = useAppStore(state => state.mindmapPlatformId)
  const setMindmapPlatformId = useAppStore(state => state.setMindmapPlatformId)
  const [platform, setPlatform] = useState(() => models.some(model => model.id === savedPlatform) ? savedPlatform : models[0]?.id || '')
  const applyPlatform = useCallback((value: string): void => {
    setPlatform(value)
    if (value && models.some(model => model.id === value)) void setMindmapPlatformId(value).catch(() => {})
  }, [models, setMindmapPlatformId])
  const [mode, setMode] = useState<'generate' | 'modify'>('modify')
  const [request, setRequest] = useState('')
  const [genSource, setGenSource] = useState('')
  const [defaultVaultRoot, setDefaultVaultRoot] = useState('')
  const [extraDocChoices, setExtraDocChoices] = useState<Array<{ key: string; vaultRoot: string; vaultName: string; relativePath: string; label: string }>>([])
  const [task, setTask] = useState<MindmapTask | null>(null)
  const [candidate, setCandidate] = useState<MindmapCandidate | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [composerError, setComposerError] = useState('')
  const [composerHint, setComposerHint] = useState('')
  const [dismissedEmptyGuide, setDismissedEmptyGuide] = useState(false)
  const [selection, setSelection] = useState<{ pending: PendingMindmapSelection; text: string; direct: boolean } | null>(null)
  const autoSelectedSourcePathRef = useRef<string | null>(null)
  const [newSession, setNewSession] = useState(false)
  const [includeSourceContext, setIncludeSourceContext] = useState(false)
  const { authStates, handleModelDropdownOpenChange } = useMindmapPlatformAuth(models)
  const busy = !!task && !['done', 'error', 'cancelled'].includes(task.phase)
  /** saveSnapshot 冲刷后同步更新的真实 id：未收养文件第一次保存完成即拿到收养 id。 */
  const adoptedIdRef = useRef<string | null>(null)
  useEffect(() => {
    adoptedIdRef.current = null
    setDismissedEmptyGuide(false)
    autoSelectedSourcePathRef.current = null
  }, [activeFilePath])

  const map: ConversationMindmap = useMemo(() => {
    const id = hasId ? frontmatter.id! : adoptedId || 'unadopted'
    return {
      id,
      title: frontmatter.title || activeFilePath?.split('/').pop()?.replace(/\.mindmap\.md$/i, '') || '未命名导图',
      markdown: body,
      platform: frontmatter.platform || '',
      sourceRevision: 0,
      createdAt: frontmatter.updatedAt ?? 0,
      updatedAt: frontmatter.updatedAt ?? 0,
      source: frontmatter.source || ''
    }
  }, [hasId, frontmatter, adoptedId, body, activeFilePath])

  const saveOverride = useCallback(async (
    draft: { markdown: string; title: string; updatedAt: number },
    baseline: string,
    force: boolean
  ): Promise<{ success: boolean; data?: ConversationMindmap; error?: string; conflict?: 'file-changed' }> => {
    if (!workspacePath || !activeFilePath) return { success: false, error: '导图文件不可用' }
    if (wbStoreApi.getState().activeFileReadOnly) return { success: false, error: '其他面板持有编辑权限，请先接管编辑' }
    // 导图库成员资格由 frontmatter id 决定（不再限定 mindmaps/ 目录）：
    // 已有合法 id 的文件与导图面板/库面板共用同一条按 id 寻址管线。
    if (isMindmapId(frontmatter.id)) {
      const updated = await window.api.mindmapsUpdate(frontmatter.id!, draft.markdown, draft.title, draft.updatedAt, baseline, force)
      if (updated.success && updated.data) {
        lastSyncedRef.current = { markdown: updated.data.markdown, updatedAt: updated.data.updatedAt }
      }
      return updated
    }
    // 未收养（缺 id）：就地写盘（含收养分配 id）。
    const result = await window.api.workbench.mindmapSave(workspacePath, activeFilePath, {
      body: draft.markdown,
      title: draft.title,
      expectedUpdatedAt: isMindmapId(frontmatter.id) ? draft.updatedAt : undefined,
      expectedMarkdown: baseline,
      force
    })
    if (result.success && result.data) {
      lastSyncedRef.current = { markdown: draft.markdown, updatedAt: result.data.updatedAt }
      if (!isMindmapId(frontmatter.id)) {
        setAdoptedId(result.data.id)
        adoptedIdRef.current = result.data.id
      }
      return {
        success: true,
        data: {
          id: result.data.id,
          title: result.data.title,
          markdown: draft.markdown,
          platform: frontmatter.platform || '',
          sourceRevision: 0,
          createdAt: result.data.updatedAt,
          updatedAt: result.data.updatedAt,
          source: frontmatter.source || ''
        }
      }
    }
    return { success: false, error: result.error, conflict: result.conflict }
  }, [workspacePath, activeFilePath, frontmatter, wbStoreApi])

  // 类别级保存接管：Ctrl+S / 切标签自动保存命中时冲刷画布防抖，走导图管线。
  useEffect(() => {
    if ((!isActive && !keepSaveHandlerActive) || activeFileOversized) return
    const handler = async (): Promise<SaveActiveFileResult> => {
      try {
        await editorRef.current?.saveSnapshot()
        return { saved: true }
      } catch {
        return { saved: false, reason: 'error' }
      }
    }
    wbStoreApi.getState().setMindmapSaveHandler(handler)
    return () => {
      if (wbStoreApi.getState().mindmapSaveHandler === handler) {
        wbStoreApi.getState().setMindmapSaveHandler(null)
      }
    }
  }, [isActive, keepSaveHandlerActive, activeFileOversized, wbStoreApi])

  // 「载入文件」一步闭环：编辑态下 props 被 M3 刻意保持陈旧（保护用户编辑），
  // 只靠 props 采纳拿不到外部磁盘版本——必须重读磁盘写入 store 再强制重挂载，
  // 保证采纳的永远是磁盘当前版本，不依赖 props 新鲜度。
  const onReload = useCallback((): void => {
    if (!workspacePath || !activeFilePath) { setReloadKey(key => key + 1); return }
    void (async () => {
      const result = await window.api.workbench.readFile(workspacePath, activeFilePath)
      if (result.success && result.data) {
        const file = parseMindmapFile(result.data.content)
        lastSyncedRef.current = { markdown: normalizeMindmapNewlines(file.body), updatedAt: file.frontmatter.updatedAt }
        wbStoreApi.setState({ activeFileContent: result.data.content })
      }
      setReloadKey(key => key + 1)
    })()
  }, [workspacePath, activeFilePath, wbStoreApi])

  // 外部变更自动刷新：文件内容变化且画布没有未同步编辑时载入新内容（重建画布）。
  // 自写回声（磁盘与画布一致）与「画布内容本来就和磁盘不同」的编辑态都被排除：
  // 后者重载会覆盖用户正在编辑的内容，交给编辑器内的冲突裁决。
  useEffect(() => {
    if (!isActive || activeFileOversized) return
    return window.api.onNotesChanged(() => {
      if (!workspacePath || !activeFilePath) return
      void (async () => {
        const result = await window.api.workbench.readFile(workspacePath, activeFilePath)
        if (!result.success || !result.data || result.data.isOversized) return
        const file = parseMindmapFile(result.data.content)
        const diskMarkdown = normalizeMindmapNewlines(file.body)
        const synced = lastSyncedRef.current || { markdown: body, updatedAt: frontmatter.updatedAt }
        if (normalizeMindmapNewlines(synced.markdown) === diskMarkdown) return
        const canvas = editorRef.current?.snapshot()
        if (!canvas) return
        if (canvas.markdown === diskMarkdown) return
        if (canvas.markdown !== synced.markdown) return
        lastSyncedRef.current = { markdown: diskMarkdown, updatedAt: file.frontmatter.updatedAt }
        wbStoreApi.setState({ activeFileContent: result.data.content })
        setReloadKey(key => key + 1)
      })()
    })
  }, [isActive, activeFileOversized, workspacePath, activeFilePath, body, frontmatter.updatedAt, wbStoreApi])

  // ── composer 支撑逻辑 ──
  const realId = isMindmapId(frontmatter.id) ? frontmatter.id! : adoptedIdRef.current || adoptedId
  const isBlankUnsourced = !frontmatter.source && isBlankMindmapContent(body)
  const initializedModePathRef = useRef<string | null>(null)
  const prevBlankUnsourcedRef = useRef(isBlankUnsourced)
  useEffect(() => {
    if (!activeFilePath) return
    if (initializedModePathRef.current !== activeFilePath) {
      initializedModePathRef.current = activeFilePath
      prevBlankUnsourcedRef.current = isBlankUnsourced
      setMode(isBlankUnsourced ? 'generate' : 'modify')
      return
    }
    if (prevBlankUnsourcedRef.current && !isBlankUnsourced) {
      setMode('modify')
    }
    prevBlankUnsourcedRef.current = isBlankUnsourced
  }, [activeFilePath, isBlankUnsourced])
  const effectiveMode: 'generate' | 'modify' = realId ? mode : 'generate'
  const draftKey = activeFilePath || 'unknown'
  useEffect(() => {
    setRequest(composerFileDrafts.get(draftKey)?.[mode] || '')
  }, [draftKey, mode, composerFileDrafts])
  const updateRequest = useCallback((value: string): void => {
    setRequest(value)
    const saved = composerFileDrafts.get(draftKey) || { generate: '', modify: '' }
    saved[mode] = value
    composerFileDrafts.set(draftKey, saved)
  }, [composerFileDrafts, draftKey, mode])

  // ── 自由工作台来源枚举：布局内 AI 面板 / 浏览器网页标签 / 全部已授权工作区文档 ──
  const aiSources = useMemo<MindmapAiSource[]>(() => {
    if (!filePaneId) return []
    return Object.values(freePanes)
      .filter(item => item.type === 'ai')
      .map(item => ({
        paneId: item.id,
        modelId: item.modelId,
        modelName: models.find(entry => entry.id === item.modelId)?.name || item.modelId,
        hibernated: Boolean(item.hibernatedSnapshot)
      }))
  }, [filePaneId, freePanes, models])
  const webSources = useMemo<MindmapWebSource[]>(() => {
    if (!filePaneId) return []
    const out: MindmapWebSource[] = []
    for (const item of Object.values(freePanes)) {
      if (item.type !== 'web') continue
      for (const tab of item.tabs) {
        if (!/^https?:\/\//i.test(tab.url)) continue
        out.push({ paneId: item.id, tabId: tab.id, title: tab.title, url: tab.url, hibernated: tab.isHibernated })
      }
    }
    return out
  }, [filePaneId, freePanes])
  useEffect(() => {
    if (!filePaneId) { setDefaultVaultRoot(''); return }
    let alive = true
    void window.api.workbench.getDefaultWorkspace().then(res => {
      if (alive && res.success && res.data?.path) setDefaultVaultRoot(res.data.path)
    }).catch(() => {})
    return () => { alive = false }
  }, [filePaneId])
  const vaultCandidates = useMemo(() => {
    const out: string[] = []
    const seen = new Set<string>()
    const push = (root: string | null | undefined): void => {
      if (!root) return
      const key = normalizeMindmapRootKey(root)
      if (seen.has(key)) return
      seen.add(key)
      out.push(root)
    }
    push(workspacePath)
    if (filePaneId) {
      for (const item of Object.values(freePanes)) {
        if ('vaultPath' in item && item.vaultPath) push(item.vaultPath)
      }
      push(defaultVaultRoot)
    }
    return out
  }, [workspacePath, filePaneId, freePanes, defaultVaultRoot])
  const extraVaultsKey = useMemo(
    () => vaultCandidates
      .filter(root => !workspacePath || normalizeMindmapRootKey(root) !== normalizeMindmapRootKey(workspacePath))
      .map(normalizeMindmapRootKey)
      .join('|'),
    [vaultCandidates, workspacePath]
  )
  useEffect(() => {
    if (!filePaneId || !extraVaultsKey) { setExtraDocChoices([]); return }
    const extraRoots = vaultCandidates.filter(
      root => !workspacePath || normalizeMindmapRootKey(root) !== normalizeMindmapRootKey(workspacePath)
    )
    let alive = true
    const scan = (): void => {
      void Promise.all(extraRoots.map(async root => {
        try {
          const result = await window.api.workbench.readTree(root)
          if (!result.success || !result.data) return []
          const files: string[] = []
          flattenMindmapTreeFiles(result.data, files)
          const vaultName = mindmapVaultDisplayName(root)
          return files
            .filter(path => DOCUMENT_MATERIAL_EXTENSIONS.test(path))
            .map(path => ({
              key: encodeDocKey(root, path),
              vaultRoot: root,
              vaultName,
              relativePath: path,
              label: path.split('/').pop() || path
            }))
        } catch {
          return []
        }
      })).then(groups => {
        if (alive) setExtraDocChoices(groups.flat())
      })
    }
    scan()
    let timer: ReturnType<typeof setTimeout> | undefined
    const offFs = window.api.workbench.onFsChanged(payload => {
      const key = normalizeMindmapRootKey(payload.workspaceRoot || '')
      if (!extraRoots.some(root => normalizeMindmapRootKey(root) === key)) return
      clearTimeout(timer)
      timer = setTimeout(scan, 800)
    })
    return () => { alive = false; offFs(); clearTimeout(timer) }
  }, [filePaneId, extraVaultsKey, workspacePath])

  // 文档清单：vault 文件树递归展开（mindmaps/ 下的导图文件不算材料，扩展名天然排除）。
  const documentOptions = useMemo(() => {
    const out: string[] = []
    flattenMindmapTreeFiles(fileTree, out)
    return out.filter(path => DOCUMENT_MATERIAL_EXTENSIONS.test(path))
  }, [fileTree])

  // 来源失效：文档来源不在文件树中即失效（空树视为未加载，不误判）。
  const sourceStale = useMemo(() => {
    if (!frontmatter.source || /^https?:\/\//.test(frontmatter.source)) return false
    if (fileTree.length === 0) return false
    return !documentOptions.includes(frontmatter.source)
  }, [frontmatter.source, fileTree, documentOptions])

  // 任务轮询：generate 完成后就地重载（接管当前空白图）或打开新图标签；modify 完成后加载候选。
  const realIdRef = useRef<string | null>(null)
  realIdRef.current = realId
  const onReloadRef = useRef(onReload)
  onReloadRef.current = onReload
  const openGraphicTargetRef = useRef(onOpenGraphicTarget)
  openGraphicTargetRef.current = onOpenGraphicTarget
  useEffect(() => {
    let alive = true
    const off = window.api.onMindmapTaskChanged(next => {
      if (!alive) return
      setTask(next)
      if (next.phase !== 'done' || !next.mindmapId) return
      if (next.kind === 'modify' && next.mindmapId === realIdRef.current) {
        void window.api.mindmapsCandidate(next.mindmapId).then(result => {
          if (result.success && result.data) setCandidate(result.data)
        })
      }
      if (next.kind === 'generate') {
        if (next.mindmapId === realIdRef.current) {
          onReloadRef.current()
          return
        }
        if (openGraphicTargetRef.current) {
          void window.api.mindmapLibraryResolve(next.mindmapId).then(result => {
            if (!alive || !result.success || !result.data) return
            const path = result.data.entry.fileSync?.relativePath
            if (!path) return
            const target = createGraphicTarget(result.data.root, path)
            if (target) openGraphicTargetRef.current?.(target)
          })
          return
        }
        if (workspacePath) {
          void window.api.mindmapLibraryList([workspacePath]).then(result => {
            if (!alive || !result.success || !result.data) return
            const entry = Object.values(result.data.vaults).flat().find(item => item.id === next.mindmapId)
              || result.data.global.find(item => item.id === next.mindmapId)
            if (entry) void wbStoreApi.getState().openFile(entry.relativePath)
          })
        }
      }
    })
    return () => { alive = false; off() }
  }, [workspacePath, wbStoreApi])

  // 伴读「加入导图」选区插入：活动态且位于自由工作台时消费来自任一 live AI 面板的选区。
  useEffect(() => {
    if (!isActive || !filePaneId || aiSources.length === 0) return
    const receive = (): void => {
      const state = useAppStore.getState()
      for (const item of aiSources) {
        if (item.hibernated) continue
        const ref = state.webviewRefs.get(item.paneId)
        const wcId = ref?.getWebContentsId()
        if (wcId == null) continue
        const hit = consumeMindmapSelection(wcId)
        if (!hit) continue
        const text = hit.text.replace(/\s+/g, ' ').trim()
        if (!text) continue
        setSelection({ pending: hit, text, direct: hit.text.length <= 32 && !/[\r\n]/.test(hit.text) })
        return
      }
    }
    const off = subscribeMindmapSelection(receive)
    receive()
    return off
  }, [isActive, filePaneId, aiSources])

  const runSelectionInsert = useCallback(async (entry: { pending: PendingMindmapSelection; text: string }, attempt = 0): Promise<void> => {
    try {
      const state = useAppStore.getState()
      for (const item of aiSources) {
        const ref = state.webviewRefs.get(item.paneId)
        if (ref?.getWebContentsId() !== entry.pending.webContentsId) continue
        const identity = await ref.getConversationIdentity()
        if (identity && identity.url !== entry.pending.url) {
          setComposerError('来源页面已切换，选区未插入导图')
          setSelection(null)
          return
        }
      }
      const target = panelRef.current?.getTarget()
      if (!target || !panelRef.current?.insertNode(target.id, entry.text)) {
        if (attempt < 5) {
          window.setTimeout(() => void runSelectionInsert(entry, attempt + 1), 300)
          return
        }
        setComposerError('画布未就绪，选区未插入导图')
        return
      }
      setSelection(current => (current && current.pending === entry.pending ? null : current))
    } catch (exception) {
      setComposerError(exception instanceof Error ? exception.message : '插入失败')
      setSelection(null)
    }
  }, [aiSources])
  useEffect(() => {
    if (selection?.direct) void runSelectionInsert(selection)
  }, [selection, runSelectionInsert])

  // 候选加载：导图切换/文件切换时按真实 id 查询。
  useEffect(() => {
    if (!realId) { setCandidate(null); return }
    let alive = true
    void window.api.mindmapsCandidate(realId).then(result => {
      if (!alive) return
      if (result.success) setCandidate(result.data || null)
    })
    return () => { alive = false }
  }, [realId])

  const candidatePreview = useMemo(() => {
    if (!candidate) return null
    try {
      return { markdown: mergeMindmapCandidate(candidate.baseMarkdown, candidate.candidateMarkdown, body), conflict: '' }
    } catch (exception) {
      return { markdown: candidate.candidateMarkdown, conflict: exception instanceof Error ? exception.message : '无法自动合并，候选已保留' }
    }
  }, [candidate, body])

  const applyCandidate = async (): Promise<void> => {
    if (!candidate || preparing) return
    setPreparing(true); setComposerError('')
    try {
      await editorRef.current?.applyCandidate(candidate)
      setCandidate(null)
    } catch (exception) {
      setComposerError(exception instanceof Error ? exception.message : '保存失败，候选已保留')
    } finally { setPreparing(false) }
  }
  const discardCandidate = async (): Promise<void> => {
    if (!candidate || preparing) return
    setPreparing(true); setComposerError('')
    try {
      const result = await window.api.mindmapsDiscard(candidate.mindmapId, candidate.id)
      if (!result.success) throw new Error(result.error || '放弃失败')
      setCandidate(null)
    } catch (exception) { setComposerError(exception instanceof Error ? exception.message : '放弃失败') }
    finally { setPreparing(false) }
  }

  const showHint = useCallback((message: string): void => {
    setComposerHint(message)
    window.setTimeout(() => setComposerHint(current => (current === message ? '' : current)), 3600)
  }, [])

  const submit = async (): Promise<void> => {
    if (preparing || busy) return
    if (effectiveMode === 'modify' && !request.trim()) return
    setPreparing(true); setComposerError('')
    try {
      const savedSnapshot = await editorRef.current?.saveSnapshot()
      if (effectiveMode === 'generate') {
        if (candidate) throw new Error('请先应用或放弃候选')
        const sourceIsUrl = Boolean(frontmatter.source && /^https?:\/\//.test(frontmatter.source))
        const effectiveSource = sourceIsUrl ? '__conversation__' : docSourcePath ? '__document__' : genSource
        if (!effectiveSource) throw new Error('请选择生成来源')
        let material: MindmapMaterial | undefined
        let conversationId: string | null = null
        let target: 'global' | { vaultRoot: string } = workspacePath ? { vaultRoot: workspacePath } : 'global'
        if (effectiveSource === '__conversation__') {
          if (!filePaneId) throw new Error('请先在布局中打开该会话的网页 AI 面板')
          const pane = await findLiveMindmapSourcePane(frontmatter.source!, aiSources, models)
          if (!pane) throw new Error('未找到来源会话的网页 AI 面板，请先在布局中打开该会话')
          const ref = useAppStore.getState().webviewRefs.get(pane.paneId)
          const webContentsId = ref?.getWebContentsId()
          if (!webContentsId) throw new Error('来源网页 AI 面板未就绪，请先唤醒后重试')
          const captured = await window.api.notesCaptureSource(webContentsId, pane.modelId, pane.modelName)
          if (!captured.success || !captured.data) throw new Error(captured.error || '读取对话失败')
          conversationId = captured.data.id
        } else if (effectiveSource === '__document__') {
          if (sourceStale) throw new Error('来源文档已不存在，请先修改导图的来源绑定')
          if (!workspacePath) throw new Error('文档来源不可用')
          material = await resolveVaultDocumentMaterial(workspacePath, docSourcePath)
        } else if (effectiveSource.startsWith('ai:')) {
          const sourcePaneId = effectiveSource.slice(3)
          const ref = useAppStore.getState().webviewRefs.get(sourcePaneId)
          const webContentsId = ref?.getWebContentsId()
          const meta = aiSources.find(item => item.paneId === sourcePaneId)
          if (!webContentsId || !meta) throw new Error('来源网页 AI 面板未就绪，请先唤醒后重试')
          const captured = await window.api.notesCaptureSource(webContentsId, meta.modelId, meta.modelName)
          if (!captured.success || !captured.data) throw new Error(captured.error || '读取对话失败')
          conversationId = captured.data.id
        } else if (effectiveSource.startsWith('web:')) {
          const webSource = webSources.find(item => encodeWebKey(item.paneId, item.tabId) === effectiveSource)
          if (!webSource) throw new Error('网页来源已关闭，请重新选择')
          const captured = await window.api.webclip.capture(webSource.url)
          if (!captured.success || !captured.data) throw new Error(captured.error || '抓取网页失败')
          if (!captured.data.txtContent.trim()) throw new Error(captured.data.warnings[0] || '未提取到网页正文')
          if (captured.data.warnings.length > 0) showHint(`网页正文已抓取：${captured.data.warnings[0]}`)
          material = { kind: 'webpage', fileName: captured.data.fileName, text: captured.data.txtContent }
        } else {
          const decoded = decodeDocKey(effectiveSource)
          if (decoded) {
            material = await resolveVaultDocumentMaterial(decoded.vaultRoot, decoded.relativePath)
            target = { vaultRoot: decoded.vaultRoot }
          } else {
            if (!workspacePath) throw new Error('文档来源不可用')
            material = await resolveVaultDocumentMaterial(workspacePath, effectiveSource)
          }
        }
        // 空白导图接管：刚 saveSnapshot 冲刷后可能已完成收养分配 id，用实时 id 判定。
        const currentMindmapId = isMindmapId(frontmatter.id) ? frontmatter.id! : adoptedIdRef.current || undefined
        const overwriteId = !frontmatter.source && currentMindmapId && savedSnapshot && isBlankMindmapContent(savedSnapshot.markdown)
          ? currentMindmapId
          : undefined
        const result = await window.api.mindmapsStart(conversationId, platform, request.trim(), material, target, overwriteId)
        if (!result.success || !result.data) throw new Error(result.error || '启动失败')
        setTask(result.data)
        const saved = composerFileDrafts.get(draftKey)
        if (saved) saved.generate = ''
      } else {
        // saveSnapshot 刚冲刷过：ref 里已有第一次保存的收养 id。
        const mindmapId = isMindmapId(frontmatter.id) ? frontmatter.id! : adoptedIdRef.current
        if (!mindmapId) throw new Error('请先保存一次导图，建立导图身份')
        const snapshot = editorRef.current?.snapshot()
        if (!snapshot) throw new Error('画布未就绪')
        let sourcePane: MindmapAiSource | undefined
        if (filePaneId && frontmatter.source && /^https?:\/\//.test(frontmatter.source)) {
          sourcePane = await findLiveMindmapSourcePane(frontmatter.source, aiSources, models)
          if (!sourcePane) showHint('未找到来源会话面板，本次调整使用已存快照')
        }
        const liveRef = sourcePane ? useAppStore.getState().webviewRefs.get(sourcePane.paneId) : undefined
        const result = await window.api.mindmapsModify({
          mindmapId,
          expectedUpdatedAt: snapshot.updatedAt,
          platformId: platform,
          instructions: request,
          candidateId: candidate?.id,
          newSession,
          includeSourceContext,
          source: liveRef && sourcePane
            ? { webContentsId: liveRef.getWebContentsId() || undefined, platformId: sourcePane.modelId, name: sourcePane.modelName }
            : undefined
        })
        if (!result.success || !result.data) throw new Error(result.error || '调整启动失败')
        setTask(result.data)
        setNewSession(false)
        const saved = composerFileDrafts.get(draftKey)
        if (saved) saved.modify = ''
      }
    } catch (exception) { setComposerError(exception instanceof Error ? exception.message : '操作失败') }
    finally { setPreparing(false) }
  }

  const submitLabel = preparing ? '处理中…' : busy ? '生成中…' : effectiveMode === 'generate' ? '生成新图' : candidate ? '继续调整' : '调整导图'
  const composerModeOptions: Array<{ value: 'generate' | 'modify'; label: string }> = [
    ...(realId ? [{ value: 'modify' as const, label: '调整当前图' }] : []),
    { value: 'generate' as const, label: '生成新图' }
  ]
  // 来源选择只在「无来源」时出现：已有来源的导图生成新图固定沿用原来源。
  const docSourcePath = frontmatter.source && !/^https?:\/\//.test(frontmatter.source) ? frontmatter.source : ''
  const sourceChoices = useMemo(() => {
    const ais: SourcePickerItem[] = aiSources.map(item => ({
      value: `ai:${item.paneId}`,
      label: item.hibernated ? `${item.modelName}（休眠）` : item.modelName,
      searchText: `${item.modelName} ${item.modelId}`,
      disabled: !!item.hibernated,
      disabledTitle: '面板休眠中，先唤醒'
    }))
    const webs: SourcePickerItem[] = webSources.map(item => {
      let detail = item.url
      let host = item.url
      try {
        const parsed = new URL(item.url)
        host = parsed.host.replace(/^www\./, '')
        detail = `${host}${parsed.pathname === '/' ? '' : parsed.pathname}`
      } catch {
        // 无法解析时保留原始 URL
      }
      const label = item.title.trim() || host
      return { value: encodeWebKey(item.paneId, item.tabId), label, detail, searchText: `${label} ${item.url}` }
    })
    const localDocs: SourcePickerItem[] = workspacePath
      ? documentOptions.map(path => ({
          value: encodeDocKey(workspacePath, path),
          label: path.split('/').pop() || path,
          searchText: `${path} ${mindmapVaultDisplayName(workspacePath)}`
        }))
      : []
    const otherDocs: SourcePickerItem[] = extraDocChoices.map(choice => ({
      value: choice.key,
      label: choice.label,
      searchText: `${choice.label} ${choice.relativePath} ${choice.vaultName}`
    }))
    return { ais, webs, docs: [...localDocs, ...otherDocs] }
  }, [aiSources, webSources, workspacePath, documentOptions, extraDocChoices])
  const docSourceGroups = useMemo<SourcePickerDocGroup[]>(() => {
    return vaultCandidates
      .map(root => ({
        root,
        label: mindmapVaultDisplayName(root),
        items: sourceChoices.docs.filter(doc => {
          const decoded = decodeDocKey(doc.value)
          return decoded ? normalizeMindmapRootKey(decoded.vaultRoot) === normalizeMindmapRootKey(root) : false
        })
      }))
      .filter(group => group.items.length > 0)
  }, [vaultCandidates, sourceChoices])
  const genSourceLabel = useMemo(() => {
    if (!genSource) return ''
    return [...sourceChoices.ais, ...sourceChoices.webs, ...sourceChoices.docs].find(item => item.value === genSource)?.label || ''
  }, [genSource, sourceChoices])
  const hasAnyGenSource = sourceChoices.ais.length > 0 || sourceChoices.webs.length > 0 || sourceChoices.docs.length > 0
  // 若当前全部可用来源恰好只有一个，首次打开空白导图时自动预选（不自动开跑，仍保留平台与要求确认）。
  useEffect(() => {
    if (!activeFilePath || frontmatter.source || genSource || autoSelectedSourcePathRef.current === activeFilePath) return
    const enabled = [
      ...sourceChoices.ais.filter(item => !item.disabled),
      ...sourceChoices.webs.filter(item => !item.disabled),
      ...sourceChoices.docs.filter(item => !item.disabled)
    ]
    if (enabled.length === 1) {
      autoSelectedSourcePathRef.current = activeFilePath
      setGenSource(enabled[0].value)
    }
  }, [activeFilePath, frontmatter.source, genSource, sourceChoices])
  const showEmptyGuide =
    Boolean(workspacePath) &&
    effectiveMode === 'generate' &&
    isBlankUnsourced &&
    !dismissedEmptyGuide &&
    !busy &&
    !candidate

  useEffect(() => {
    if (!showEmptyGuide) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      // 下拉浮层打开时先让下拉消费 Esc
      if (document.querySelector('.liquid-glass-menu')) return
      setDismissedEmptyGuide(true)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showEmptyGuide])

  const documentSelectSlot = !showEmptyGuide && effectiveMode === 'generate' && !frontmatter.source && hasAnyGenSource ? (
    <CustomDropdown
      value={genSource || null}
      disabled={preparing || busy}
      onChange={value => setGenSource(value)}
      placeholder="选择来源"
      direction="up"
      dropdownWidth="w-64"
      className="shrink-0"
      buttonClassName="h-7 px-2.5 rounded-full border border-border-strong text-xs text-fg-muted hover:bg-surface-hover flex items-center gap-1 max-w-[180px] truncate disabled:opacity-50"
      renderContent={onClose => (
        <MindmapSourcePicker
          aiItems={sourceChoices.ais}
          webItems={sourceChoices.webs}
          docGroups={docSourceGroups}
          value={genSource}
          onSelect={value => {
            setGenSource(value)
            onClose()
          }}
        />
      )}
      displayText={genSourceLabel || undefined}
    />
  ) : null
  const modifyOptionsSlot = effectiveMode === 'modify' ? (
    <>
      <button
        type="button"
        disabled={busy || preparing}
        onClick={() => setNewSession(value => !value)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full border transition-colors disabled:opacity-50 ${
          newSession ? 'border-primary/40 bg-primary-fill/10 text-primary' : 'border-border-subtle text-fg-muted hover:bg-surface-subtle'
        }`}
        title="新开后台生成对话（携带来源上下文与当前导图）"
      >
        <AppIcon name="add_comment" size={13} />
        <span>新会话</span>
      </button>
      <button
        type="button"
        disabled={busy || preparing}
        onClick={() => setIncludeSourceContext(value => !value)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded-full border transition-colors disabled:opacity-50 ${
          includeSourceContext ? 'border-primary/40 bg-primary-fill/10 text-primary' : 'border-border-subtle text-fg-muted hover:bg-surface-subtle'
        }`}
        title="提交时附上来源内容（无 live 面板时使用本地快照）"
      >
        <AppIcon name="attachment" size={13} />
        <span>包含源</span>
      </button>
    </>
  ) : null
  const composerBars = (
    <>
      {candidate && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-t border-warning/30 bg-warning-tint/10 text-label shrink-0">
          <AppIcon name="rate_review" size={15} className="text-warning shrink-0" />
          <span className="flex-1 min-w-0 truncate text-warning">
            {candidatePreview?.conflict || '有一份待确认的修改候选'}
          </span>
          <button type="button" onClick={() => void applyCandidate()} disabled={preparing} className="px-2 py-0.5 rounded bg-primary-fill text-on-fill text-caption hover:bg-primary-fill/90 disabled:opacity-50">应用</button>
          <button type="button" onClick={() => void discardCandidate()} disabled={preparing} className="px-2 py-0.5 rounded text-fg-muted hover:bg-surface-hover text-caption disabled:opacity-50">放弃</button>
        </div>
      )}
      {task && !['done', 'cancelled'].includes(task.phase) && (
        <div className="flex items-center gap-2 px-3 py-1 border-t border-border-subtle text-caption text-fg-muted shrink-0">
          <span className="flex-1 min-w-0 truncate">{task.error || (task.phase === 'loading' ? '正在准备生成网页…' : task.phase === 'generating' ? 'AI 正在生成…' : task.phase === 'saving' ? '正在保存导图…' : '生成失败')}</span>
          {busy && <button type="button" className="text-fg-muted hover:text-danger" onClick={() => void window.api.mindmapsCancel(task.id)}>取消</button>}
          {['loading', 'generating', 'error'].includes(task.phase) && <button type="button" className="text-primary" onClick={() => void window.api.mindmapsShow(task.id)}>查看生成网页</button>}
        </div>
      )}
      {selection && !selection.direct && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-t border-primary/30 bg-primary-fill/10 text-label shrink-0">
          <AppIcon name="playlist_add" size={15} className="text-primary shrink-0" />
          <span className="flex-1 min-w-0 truncate text-fg-primary" title={selection.text}>
            加入选中文本到导图：{selection.text}
          </span>
          <button type="button" onClick={() => void runSelectionInsert(selection)} className="px-2 py-0.5 rounded bg-primary-fill text-on-fill text-caption hover:bg-primary-fill/90 shrink-0">插入</button>
          <button type="button" onClick={() => setSelection(null)} className="px-2 py-0.5 rounded text-fg-muted hover:bg-surface-hover text-caption shrink-0">取消</button>
        </div>
      )}
      {composerHint && (
        <div className="flex items-center gap-2 px-3 py-1 border-t border-warning/30 bg-warning-tint/10 text-caption text-warning shrink-0">
          <span className="flex-1 min-w-0">{composerHint}</span>
        </div>
      )}
      {composerError && (
        <div className="flex items-center gap-2 px-3 py-1 border-t border-danger/30 bg-danger/10 text-caption text-danger shrink-0">
          <span className="flex-1 min-w-0">{composerError}</span>
          <button type="button" className="shrink-0 text-danger hover:text-danger" onClick={() => setComposerError('')} title="关闭">
            <AppIcon name="close" size={14} />
          </button>
        </div>
      )}
    </>
  )

  if (!activeFilePath) return <div className="flex-1" />

  if (activeFileOversized) {
    const limitMb = Math.round(MINDMAP_FILE_SIZE_LIMIT / 1024 / 1024)
    const formattedSize = formatFileSize(activeFileSize)
    const mindmapNode = {
      id: activeFilePath,
      name: activeFilePath.split(/[/\\]/).pop() || activeFilePath,
      path: activeFilePath,
      fullPath: activeFilePath,
      isDirectory: false,
      extension: '.mindmap.md',
      category: 'mindmap' as const
    }
    return (
      <div className="flex-1 h-full flex flex-col overflow-hidden bg-surface-solid select-none">
        <PreviewHeader
          left={
            <>
              <FileTypeIcon node={mindmapNode} className="w-[19px] h-[19px]" />
              <span className="font-medium text-fg-primary truncate" title={activeFilePath}>
                {activeFilePath}
              </span>
            </>
          }
          right={
            <>
              <button
                type="button"
                onClick={() => void openInSystem(activeFilePath)}
                className="w-8 h-8 flex items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary transition-colors"
                title="使用系统默认程序打开"
              >
                <AppIcon name="open_in_new" size={19} />
              </button>
              <button
                type="button"
                onClick={() => void revealFile(activeFilePath)}
                className="w-8 h-8 flex items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary transition-colors"
                title="在系统资源管理器中定位"
              >
                <AppIcon name="folder_open" size={19} />
              </button>
            </>
          }
        />
        <PreviewFallbackState
          icon={
            <div className="w-16 h-16 rounded-2xl bg-warning-tint/10 flex items-center justify-center text-warning mb-4">
              <FileTypeIcon node={mindmapNode} className="w-[30px] h-[30px]" />
            </div>
          }
          title="思维导图超出内嵌预览上限"
          description={
            <>
              {formattedSize ? (
                <>该文件大小为 <span className="font-semibold text-fg-primary">{formattedSize}</span>，</>
              ) : null}
              超出工作台内嵌 {limitMb}MB 预览与编辑上限。请在系统默认程序中打开查看。
            </>
          }
          actionLabel="在系统默认程序中打开"
          onAction={() => void openInSystem(activeFilePath)}
        />
      </div>
    )
  }

  // 「更多」菜单：与库面板同源缺陷——迁入文件库后文件标签页编辑器从未有过导图操作菜单。
  // 新建/删除属文件树范畴不在此重复，这里只提供导出与在文件夹中显示。
  const actionsMenu = (
    <MindmapActionsMenu
      disabled={busy || preparing}
      onExportMarkdown={() => {
        downloadMindmapMarkdown(
          panelRef.current?.getMarkdown() || map.markdown,
          map.title
        )
      }}
      onExportPng={() => panelRef.current?.exportPng()}
      onExportSvg={() => panelRef.current?.exportSvg()}
      onExportFreemind={() => exportMindmapFreemind(panelRef.current?.getMarkdown() || map.markdown, map.title)}
      onRevealInFolder={workspacePath && activeFilePath ? () => {
        void window.api.workbench.revealFile(workspacePath, activeFilePath)
      } : undefined}
    />
  )

  return (
    <div className="flex-1 h-full flex flex-col overflow-hidden">
      <div className="flex-1 min-h-0 relative">
        <MindmapEditor
          key={`${activeFilePath}:${map.id}:${reloadKey}`}
          conversationId=""
          map={map}
          onReload={onReload}
          controls={actionsMenu}
          notice={null}
          editorRef={editorRef}
          panelRef={panelRef}
          saveOverride={saveOverride}
          previewMarkdown={candidatePreview?.markdown}
        />
        {showEmptyGuide && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-6 bg-surface/85 backdrop-blur-[1px]">
            <div className="relative w-full max-w-md rounded-2xl border border-border-subtle bg-surface-solid p-5 shadow-sm">
              <button
                type="button"
                onClick={() => setDismissedEmptyGuide(true)}
                title="关闭"
                aria-label="关闭引导"
                className="absolute top-3 right-3 w-7 h-7 rounded-lg flex items-center justify-center text-fg-muted hover:bg-surface-hover hover:text-fg-primary transition-colors"
              >
                <AppIcon name="close" size={14} />
              </button>
              <div className="flex items-start gap-2.5 mb-4 pr-7">
                <div className="w-9 h-9 rounded-xl bg-primary-fill/10 flex items-center justify-center shrink-0">
                  <AppIcon name="diagram_flow_horizontal" size={20} className="text-accent-indigo" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-body font-semibold text-fg-primary">从 AI 生成思维导图</h2>
                  <p className="text-caption text-fg-muted mt-0.5">
                    选择对话、网页或文档并确认生成平台，生成后直接填充当前画布。
                  </p>
                </div>
              </div>
              <div className="flex flex-col gap-3">
                <div>
                  <label className="block text-caption text-fg-muted mb-1">来源</label>
                  <CustomDropdown
                    value={genSource || null}
                    disabled={preparing || !hasAnyGenSource}
                    onChange={value => setGenSource(value)}
                    placeholder={hasAnyGenSource ? '选择网页 AI / 网页 / 工作区文档' : '暂无可用来源（可先打开文档或 AI 面板）'}
                    direction="down"
                    dropdownWidth="w-full"
                    className="w-full"
                    buttonClassName="w-full h-9 px-3 rounded-lg border border-border-subtle bg-surface-subtle hover:bg-surface-hover text-label text-fg-primary flex items-center justify-between gap-2 disabled:opacity-50"
                    renderContent={onClose => (
                      <MindmapSourcePicker
                        aiItems={sourceChoices.ais}
                        webItems={sourceChoices.webs}
                        docGroups={docSourceGroups}
                        value={genSource}
                        onSelect={value => {
                          setGenSource(value)
                          onClose()
                        }}
                      />
                    )}
                    displayText={genSourceLabel || undefined}
                  />
                </div>
                <div>
                  <label className="block text-caption text-fg-muted mb-1">生成平台</label>
                  <CustomDropdown
                    value={platform || null}
                    disabled={preparing || models.length === 0}
                    onChange={value => applyPlatform(String(value))}
                    onOpenChange={handleModelDropdownOpenChange}
                    options={models.filter(model => !model.hidden || model.id === platform).map(model => ({ value: model.id, label: model.name }))}
                    renderOption={(option, isSelected, onSelect) => renderMindmapPlatformOption(models, authStates, option, isSelected, onSelect)}
                    placeholder="选择平台"
                    direction="down"
                    dropdownWidth="w-full"
                    className="w-full"
                    buttonClassName="w-full h-9 px-3 rounded-lg border border-border-subtle bg-surface-subtle hover:bg-surface-hover text-label text-fg-primary flex items-center justify-between gap-2 disabled:opacity-50"
                  />
                </div>
                <div>
                  <label className="block text-caption text-fg-muted mb-1">补充要求（可选）</label>
                  <input
                    value={request}
                    onChange={event => updateRequest(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && genSource && platform && !preparing) {
                        event.preventDefault()
                        void submit()
                      }
                    }}
                    placeholder="例如：按核心结论、论据与行动项拆解…"
                    disabled={preparing}
                    className="w-full h-9 px-3 rounded-lg border border-border-subtle bg-surface-subtle text-label text-fg-primary placeholder:text-fg-muted/60 focus:outline-none focus:border-primary/50"
                  />
                </div>
                <div className="pt-1 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={preparing}
                    onClick={() => setDismissedEmptyGuide(true)}
                    className="h-9 px-3 rounded-lg border border-border-subtle bg-surface-solid text-label text-fg-secondary hover:bg-surface-hover hover:text-fg-primary transition-colors"
                  >
                    跳过，直接手画
                  </button>
                  <button
                    type="button"
                    disabled={preparing || !genSource || !platform || !models.some(model => model.id === platform)}
                    onClick={() => void submit()}
                    className="h-9 px-4 rounded-lg bg-primary-fill text-on-fill text-label font-medium hover:bg-primary-fill/90 disabled:opacity-50 transition-colors"
                  >
                    {preparing ? '处理中…' : '生成导图'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        {/* 来源行悬浮于画布右下角（输入条上方）：左端文档来源选择（仅生成模式），
            右端当前导图来源 chip；脱离文档流不占白色横带。 */}
        {(documentSelectSlot || map.source) && (
          <div className="absolute left-3 right-3 bottom-1.5 z-30 flex items-center gap-2 pointer-events-none">
            {documentSelectSlot ? <div className="pointer-events-auto shrink-0">{documentSelectSlot}</div> : null}
            <div className="flex-1 min-w-0" />
            {map.source ? (
              <div className="pointer-events-auto shrink-0">
                <MindmapSourceChip
                  source={map.source || ''}
                  stale={sourceStale}
                  onOpenSource={
                    sourceStale
                      ? undefined
                      : /^https?:\/\//.test(map.source || '')
                        ? () => {
                          // legacy（文档工作台）：会话页链接路由到侧边 ai 槽位（可采集/追问）；
                          // 自由工作台文件面板：在布局内打开（匹配/新建 ai 面板），
                          // 未命中时改走文档工作台浏览器槽位，槽位不可用才退化为系统浏览器。
                          if (!filePaneId) {
                            const target = resolveSourceConversation(map.source || '', models)
                            if (target) {
                              wbStoreApi.getState().openConversationInAiSidebar(target.platformId, target.url)
                            } else if (!wbStoreApi.getState().openExternalInBrowserSlot(map.source || '')) {
                              void window.api.openExternal(map.source || '')
                            }
                            return
                          }
                          const result = openConversationInLayout(map.source || '')
                          if (
                            result !== 'opened' &&
                            !wbStoreApi.getState().openExternalInBrowserSlot(map.source || '')
                          ) {
                            void window.api.openExternal(map.source || '')
                          }
                        }
                        : map.source && workspacePath
                          ? () => void wbStoreApi.getState().openFile(map.source || '')
                          : undefined
                  }
                />
              </div>
            ) : null}
          </div>
        )}
      </div>
      {composerBars}
      {workspacePath && !showEmptyGuide && (
        <MindmapComposer
          mode={effectiveMode}
          modeOptions={composerModeOptions}
          onModeChange={next => {
            if (busy || preparing || candidate) return
            if (next === 'modify' && !realId) return
            setMode(next)
            setNewSession(false)
          }}
          platform={platform}
          onPlatformChange={applyPlatform}
          request={request}
          onRequestChange={updateRequest}
          onSubmit={() => void submit()}
          busy={busy}
          preparing={preparing}
          submitDisabled={effectiveMode === 'modify' && (!request.trim() || !realId)}
          submitLabel={submitLabel}
          placeholder={effectiveMode === 'generate' ? '输入新图要求（可选）…' : candidate ? '继续调整候选稿…' : '描述想调整的内容…'}
          footerSlot={modifyOptionsSlot}
        />
      )}
    </div>
  )
}
