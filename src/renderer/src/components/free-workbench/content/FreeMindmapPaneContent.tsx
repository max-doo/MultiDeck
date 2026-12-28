// 自由工作台思维导图面板内容：vault 绑定（ownerId 引用计数）+ MindmapWorkspace 内芯适配。
//
// 设计契约（docs/workbench/mindmap-decoupled-panel-design.md 6.2/6.5/6.6）：
// - vault 初始取布局内第一个 file 面板的工作区（createPaneOfType 侧 findPreferredVaultPath）；
//   头部切换 vault 时以 paneId 为 ownerId 登记/注销 workspaceOwnerAdapter——
//   mindmap 面板扫描 vault 导图依赖 watcher 与扫描缓存，不复用 ownerId 模型
//   会被 isAuthorizedWorkspaceRoot 拒绝（未授权 vault 的直接读写 IPC 拿不到扫描结果）；
// - 生成来源采集：AI 面板来源经 appStore.webviewRefs[paneId] 取引用（与 MainPage 抢占队列同键），
//   休眠面板（hibernatedSnapshot 存在）不提供来源选择——内芯侧按 hibernated 标记置灰；
//   浏览器面板的已打开标签按 store 元数据汇总，生成时复用 webclip 抓取为 TXT；
// - 打开来源：文档优先同 vault 的 file 面板打开（无匹配面板时给瞬态提示）；
//   会话 URL 优先加载进平台匹配的 ai 面板，否则系统浏览器兜底。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import MindmapWorkspace, { type MindmapWebSource } from '../../MindmapWorkspace'
import type { FreeMindmapPaneState } from '../../../../../shared/types/freeWorkbench'
import { useFreeWorkbenchStore, selectOrderedPanes } from '../../../store/freeWorkbenchStore'
import { useAppStore } from '../../../store/appStore'
import { getOrCreateFilePaneStore } from '../../../store/workbenchStore'
import { activateWorkspaceOwnerAdapter, releaseWorkspaceOwnerAdapter } from '../workspaceOwnerAdapter'
import { sanitizeGraphicTargets, createGraphicTarget, GRAPHIC_COMPOSER_TAB_KEY, GRAPHIC_KINDS, graphicKindMenuMeta, graphicTargetFileStem, type GraphicKind, type GraphicTarget } from '../../../../../shared/utils/graphicTarget'
import { createGraphicFile, flushGraphicTabStore, graphicTabStoreKey, openGraphicInFileLabel } from '../../graphic/graphicRuntime'
import GraphicFileTabSurface from '../../graphic/GraphicFileTabSurface'
import GraphicLibraryPanel from '../../graphic/GraphicLibraryPanel'
import GraphicKindIcon from '../../graphic/GraphicKindIcon'
import { useGraphicLibraryData } from '../../graphic/useGraphicLibraryData'
import { AppIcon } from '../../icons/AppIcon'
import CustomDropdown from '../../CustomDropdown'
import { openConversationInLayout } from '../openConversationInLayout'

export interface FreeMindmapPaneContentProps {
  pane: FreeMindmapPaneState
  onPaneStatePatch?: (paneId: string, patch: Partial<Omit<FreeMindmapPaneState, 'id' | 'type'>>) => void
  onDragPointerDown?: (event: React.PointerEvent) => void
}

function normalizeRootCompare(value: string | null | undefined): string {
  return (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function FreeMindmapPaneContent({ pane, onPaneStatePatch, onDragPointerDown }: FreeMindmapPaneContentProps): JSX.Element {
  const vaultPath = pane.vaultPath

  // ── vault ownerId 引用计数：绑定/切换登记，unmount/切换注销 ──
  // 激活是异步授权：扫描首跑必须等授权落地，否则切换瞬间库列表因未授权闪空。
  const [vaultReady, setVaultReady] = useState<string | null>(null)
  useEffect(() => {
    if (!vaultPath) { setVaultReady(null); return }
    setVaultReady(null)
    let alive = true
    void activateWorkspaceOwnerAdapter(vaultPath, pane.id).then(() => {
      if (alive) setVaultReady(vaultPath)
    })
    return () => {
      alive = false
      void releaseWorkspaceOwnerAdapter(vaultPath, pane.id)
    }
  }, [vaultPath, pane.id])

  // ── 布局内 AI 面板来源清单（含休眠标记）──
  const panes = useFreeWorkbenchStore((state) => state.panes)

  // ── 懒自动跟随：未绑定且未被用户手动覆盖时，跟随布局内第一个带工作区的 file/agent 面板绑定一次 ──
  useEffect(() => {
    if (vaultPath || pane.vaultManualOverride || !onPaneStatePatch) return
    for (const item of Object.values(panes)) {
      if (item.id === pane.id) continue
      if ((item.type === 'file' || item.type === 'agent') && 'vaultPath' in item && item.vaultPath) {
        onPaneStatePatch(pane.id, { vaultPath: item.vaultPath })
        return
      }
    }
  }, [vaultPath, pane.vaultManualOverride, panes, pane.id, onPaneStatePatch])
  const models = useAppStore((state) => state.models)
  const aiSources = useMemo(() => {
    return Object.values(panes)
      .filter((item) => item.type === 'ai')
      .map((item) => ({
        paneId: item.id,
        modelId: item.modelId,
        modelName: models.find((entry) => entry.id === item.modelId)?.name || item.modelId,
        hibernated: Boolean(item.hibernatedSnapshot)
      }))
  }, [panes, models])
  const webSources = useMemo<MindmapWebSource[]>(() => {
    const sources: MindmapWebSource[] = []
    for (const item of Object.values(panes)) {
      if (item.type !== 'web') continue
      for (const tab of item.tabs) {
        if (!/^https?:\/\//i.test(tab.url)) continue
        sources.push({
          paneId: item.id,
          tabId: tab.id,
          title: tab.title,
          url: tab.url,
          hibernated: tab.isHibernated
        })
      }
    }
    return sources
  }, [panes])

  // ── 布局内全部工作区根：导图内芯的文档来源枚举覆盖这些 vault（任一工作区的文档均可选） ──
  const extraVaultRoots = useMemo(() => {
    const list: string[] = []
    for (const item of Object.values(panes)) {
      if (item.id === pane.id) continue
      const path = 'vaultPath' in item ? item.vaultPath : null
      if (path && !list.some(existing => normalizeRootCompare(existing) === normalizeRootCompare(path))) {
        list.push(path)
      }
    }
    return list
  }, [panes, pane.id])

  // ── 打开会话 URL：优先布局内平台匹配的 ai 面板加载，否则系统浏览器 ──
  const [hint, setHint] = useState('')
  const showHint = useCallback((message: string): void => {
    setHint(message)
    window.setTimeout(() => setHint((current) => (current === message ? '' : current)), 3200)
  }, [])
  const onOpenConversationUrl = useCallback((url: string): void => {
    const result = openConversationInLayout(url)
    if (result === 'pane-limit') {
      showHint('面板数量已达上限，已在浏览器中打开')
      void window.api.openExternal(url)
    } else if (result === 'browser') {
      void window.api.openExternal(url)
    }
  }, [showHint])

  // ── 打开文档：优先同 vault 的 file 面板打开；无匹配面板时提示 ──
  const onOpenDocument = useCallback((relativePath: string, vaultRoot: string): void => {
    const state = useFreeWorkbenchStore.getState()
    const filePane = selectOrderedPanes(state).find((item) =>
      item.type === 'file' && normalizeRootCompare(item.vaultPath) === normalizeRootCompare(vaultRoot)
    )
    if (!filePane) {
      showHint('布局内没有绑定该工作区的文件面板')
      return
    }
    const storeApi = getOrCreateFilePaneStore(filePane.id)
    void storeApi.getState().openFile(relativePath)
    state.setFocusedPane(filePane.id)
  }, [showHint])

  // ── 活动导图持久化到面板状态（重启恢复）──
  const onActiveMindmapChange = useCallback((id: string | null): void => {
    if (pane.activeMindmapId === id) return
    onPaneStatePatch?.(pane.id, { activeMindmapId: id })
  }, [pane.id, pane.activeMindmapId, onPaneStatePatch])

  const library = useGraphicLibraryData(pane.id, [...(vaultReady ? [vaultReady] : []), ...extraVaultRoots])
  const isCanvasDefault = pane.defaultGraphicKind === 'canvas'
  const orderedKinds: GraphicKind[] = isCanvasDefault ? ['canvas', 'mindmap', 'drawio'] : GRAPHIC_KINDS
  const tabs = useMemo(() => sanitizeGraphicTargets(pane.graphicTabs), [pane.graphicTabs])
  const activeKey: string | null = tabs.some(tab => tab.key === pane.activeGraphicKey)
    ? pane.activeGraphicKey!
    : isCanvasDefault && pane.activeGraphicKey !== GRAPHIC_COMPOSER_TAB_KEY
      ? null
      : GRAPHIC_COMPOSER_TAB_KEY
  const activeTarget = tabs.find(tab => tab.key === activeKey)
  const [creating, setCreating] = useState(false)
  const pendingRef = useRef(false)
  const autoOpenedRef = useRef(false)
  const actual = () => useFreeWorkbenchStore.getState().panes[pane.id] as FreeMindmapPaneState | undefined
  const switchTo = async (target: GraphicTarget | null): Promise<void> => {
    if (pendingRef.current) return
    pendingRef.current = true
    try {
      const latest = actual()
      if (!latest) return
      const previous = latest.graphicTabs?.find(tab => tab.key === latest.activeGraphicKey)
      if (previous && previous.key !== target?.key) await flushGraphicTabStore(graphicTabStoreKey(pane.id, previous.key), previous)
      const current = actual()
      if (!current) return
      const next = sanitizeGraphicTargets(current.graphicTabs)
      if (target && !next.some(tab => tab.key === target.key)) next.push(target)
      onPaneStatePatch?.(pane.id, { graphicTabs: next, activeGraphicKey: target?.key ?? GRAPHIC_COMPOSER_TAB_KEY, ...(target ? { activeMindmapId: null } : {}) })
    } finally { pendingRef.current = false }
  }
  const closeTab = async (target: GraphicTarget): Promise<void> => {
    if (pendingRef.current) return
    pendingRef.current = true
    try {
      if (!await flushGraphicTabStore(graphicTabStoreKey(pane.id, target.key), target)) {
        showHint('图示尚未保存，请处理保存失败或冲突后再关闭')
        return
      }
      const current = actual()
      if (!current) return
      const before = sanitizeGraphicTargets(current.graphicTabs)
      const index = before.findIndex(tab => tab.key === target.key)
      const next = before.filter(tab => tab.key !== target.key)
      const fallbackActive = isCanvasDefault ? null : GRAPHIC_COMPOSER_TAB_KEY
      onPaneStatePatch?.(pane.id, {
        graphicTabs: next,
        activeGraphicKey: current.activeGraphicKey === target.key
          ? (next.length > 0 ? next[Math.min(index, next.length - 1)].key : fallbackActive)
          : current.activeGraphicKey
      })
    } finally { pendingRef.current = false }
  }
  const newFile = async (kind: GraphicKind): Promise<void> => {
    if (creating) return
    setCreating(true)
    let tempOwner: string | null = null
    let authorizedRoot = ''
    try {
      let root = vaultReady || library.defaultVaultRoot
      if (!root) {
        const res = await window.api.workbench.getDefaultWorkspace().catch(() => null)
        if (res?.success && res.data?.path) root = res.data.path
      }
      if (!root) { showHint('请先绑定工作区'); return }
      authorizedRoot = root
      if (normalizeRootCompare(root) !== normalizeRootCompare(vaultReady)) {
        tempOwner = `gfx-create-${pane.id}`
        await activateWorkspaceOwnerAdapter(root, tempOwner)
      }
      const result = await createGraphicFile(root, kind)
      if (result.target) { await switchTo(result.target); void library.refresh() }
      else showHint(result.error || '新建失败')
    } catch (err) { showHint(String(err)) }
    finally {
      if (tempOwner && authorizedRoot) void releaseWorkspaceOwnerAdapter(authorizedRoot, tempOwner)
      setCreating(false)
    }
  }
  // Canvas 默认面板首次打开且尚未选择过标签时，优先定位已有 .canvas 文件。
  useEffect(() => {
    if (!isCanvasDefault || !library.initialized || tabs.length > 0 || pane.activeGraphicKey !== undefined || autoOpenedRef.current) return
    autoOpenedRef.current = true
    if (library.canvasFiles.length > 0) {
      void switchTo(library.canvasFiles[0].target)
    }
  }, [isCanvasDefault, library.initialized, library.canvasFiles, tabs.length, pane.activeGraphicKey])
  // 旧布局只有导图库 id：保留原生成上下文，并在文件列表可用时迁移为路径标签。
  useEffect(() => {
    if (pane.graphicTabs !== undefined || !pane.activeMindmapId) return
    const entry = library.allMindmaps.find(item => item.id === pane.activeMindmapId)
    if (!entry) return
    const target = createGraphicTarget(entry.vaultRoot || library.defaultVaultRoot, entry.relativePath)
    if (target) onPaneStatePatch?.(pane.id, { graphicTabs: [target], activeGraphicKey: target.key, activeMindmapId: null })
  }, [pane.graphicTabs, pane.activeMindmapId, pane.id, library.allMindmaps, library.defaultVaultRoot, onPaneStatePatch])
  // 外部右键路由在 store 中直接切换 activeGraphicKey，也需要冲刷旧标签。
  const previousTarget = useRef<GraphicTarget | undefined>(undefined)
  useEffect(() => {
    const previous = previousTarget.current
    if (previous && previous.key !== activeTarget?.key) void flushGraphicTabStore(graphicTabStoreKey(pane.id, previous.key), previous)
    previousTarget.current = activeTarget
  }, [pane.id, activeTarget])

  return (
    <div className="flex-1 min-h-0 min-w-0 flex flex-col" data-graphic-full={pane.id}>
      {hint ? (
        <div className="px-3 py-1 border-b border-warning bg-warning-tint/10 text-caption text-warning shrink-0">
          {hint}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {pane.libraryOpen && <>
          <div className="min-h-0 shrink-0 overflow-hidden" style={{ width: pane.libraryWidth }}>
            <GraphicLibraryPanel data={library} preferredKind={pane.defaultGraphicKind} onDeleteMindmap={entry => {
              // Deleting a library member is destructive; keep the existing explicit confirmation flow.
              if (window.confirm('删除思维导图「' + entry.title + '」？')) {
                void window.api.mindmapsDelete(entry.id).then(() => library.refresh())
              }
            }} activeKey={activeKey} onOpenTarget={target => void switchTo(target)} onClose={() => onPaneStatePatch?.(pane.id, { libraryOpen: false })} />
          </div>
          <div title="拖拽调整图形库宽度" className="w-1 shrink-0 cursor-col-resize bg-border-subtle hover:bg-primary/50" onPointerDown={event => {
            const startX = event.clientX
            const startWidth = pane.libraryWidth
            const move = (e: PointerEvent) => onPaneStatePatch?.(pane.id, { libraryWidth: Math.max(160, Math.min(420, startWidth + e.clientX - startX)) })
            const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end) }
            window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
          }} />
        </>}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <div className="h-9 flex items-center shrink-0 border-b border-border-subtle bg-surface-subtle gap-1 pl-1">
            <div role="tablist" className="flex items-center gap-0.5 flex-1 overflow-x-auto h-full min-w-0">
              <button role="tab" aria-selected={activeKey === GRAPHIC_COMPOSER_TAB_KEY} type="button" onClick={() => void switchTo(null)}
                className={`flex shrink-0 items-center gap-1 h-full px-2 text-caption ${activeKey === GRAPHIC_COMPOSER_TAB_KEY ? 'text-primary bg-surface-solid' : 'text-fg-muted hover:bg-surface-hover'}`}>
                <AppIcon name="auto_awesome" size={15} /> AI 创作
              </button>
              {tabs.map(target => <div key={target.key} className={`flex shrink-0 min-w-0 max-w-[180px] h-full items-center rounded-sm ${activeKey === target.key ? 'bg-surface-solid text-primary' : 'text-fg-muted hover:bg-surface-hover'}`}>
                <button role="tab" aria-selected={activeKey === target.key} title={target.rootPath + '/' + target.relativePath} type="button" onAuxClick={event => { if (event.button === 1) { event.preventDefault(); void closeTab(target) } }} onClick={() => void switchTo(target)} className="min-w-0 flex items-center gap-1 px-2 h-full text-caption">
                  <GraphicKindIcon kind={target.kind} size={15} /><span className="truncate">{graphicTargetFileStem(target)}</span>
                </button>
                <button type="button" aria-label={'关闭 ' + graphicTargetFileStem(target)} title="关闭标签" onClick={() => void closeTab(target)} className="w-6 h-6 rounded shrink-0 hover:bg-surface-hover flex items-center justify-center"><AppIcon name="close" size={13} /></button>
              </div>)}
            </div>
            {activeTarget && <button type="button" title="在文件标签打开" aria-label="在文件标签打开" onClick={() => void openGraphicInFileLabel(activeTarget)} className="w-7 h-7 shrink-0 rounded hover:bg-surface-hover flex items-center justify-center text-fg-muted"><AppIcon name="open_in_new" size={15}/></button>}
            {isCanvasDefault ? (
              <div className="flex items-center shrink-0 mr-1">
                <button
                  type="button"
                  disabled={creating}
                  title="新建画布"
                  aria-label="新建画布"
                  onClick={() => void newFile('canvas')}
                  className="w-7 h-7 shrink-0 rounded hover:bg-surface-hover flex items-center justify-center text-fg-muted disabled:opacity-50"
                >
                  <AppIcon name="add" size={17} />
                </button>
                <CustomDropdown
                  buttonAriaLabel="新建其他图示文件"
                  value={null}
                  onChange={kind => void newFile(kind as GraphicKind)}
                  disabled={creating}
                  options={orderedKinds.map(kind => ({ value: kind, label: graphicKindMenuMeta(kind).menuLabel }))}
                  dropdownWidth="w-40"
                  hideArrow
                  renderButton={() => <AppIcon name="expand_more" size={14} />}
                  buttonClassName="w-5 h-7 shrink-0 rounded hover:bg-surface-hover flex items-center justify-center text-fg-muted"
                />
              </div>
            ) : (
              <CustomDropdown buttonAriaLabel="新建图示文件" value={null} onChange={kind => void newFile(kind as GraphicKind)} disabled={creating} options={orderedKinds.map(kind => ({ value: kind, label: graphicKindMenuMeta(kind).menuLabel }))} dropdownWidth="w-40" hideArrow renderButton={() => <AppIcon name="add" size={17}/>} buttonClassName="w-7 h-7 mr-1 shrink-0 rounded hover:bg-surface-hover flex items-center justify-center text-fg-muted" />
            )}
          </div>
          {isCanvasDefault && activeKey === null && (
            <div className="flex-1 min-h-0 min-w-0 flex items-center justify-center p-6 bg-surface" data-canvas-empty-state={pane.id}>
              <div className="max-w-md w-full rounded-2xl border border-border-subtle bg-surface-solid p-6 text-center shadow-sm">
                <div className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-primary-fill/10 flex items-center justify-center">
                  <GraphicKindIcon kind="canvas" size={26} />
                </div>
                <h2 className="text-title font-semibold text-fg-primary">无限画布</h2>
                <p className="mt-1.5 text-body text-fg-muted leading-relaxed">
                  在自由空间中组织文本、文件、图片与分组，连线协作 AI 文字节点；同一图示面板内也可随时切换思维导图与流程图。
                </p>
                <div className="mt-5 flex flex-col items-center gap-3">
                  <button
                    type="button"
                    disabled={creating}
                    onClick={() => void newFile('canvas')}
                    className="h-9 px-5 rounded-lg bg-primary-fill text-on-fill text-body font-medium hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1.5"
                  >
                    <AppIcon name="add" size={16} />
                    <span>{creating ? '创建中…' : '新建画布'}</span>
                  </button>
                  <div className="flex flex-wrap items-center justify-center gap-2 text-caption text-fg-muted">
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => void newFile('mindmap')}
                      className="px-2.5 py-1 rounded-md hover:bg-surface-hover hover:text-fg-primary transition-colors"
                    >
                      新建思维导图
                    </button>
                    <button
                      type="button"
                      disabled={creating}
                      onClick={() => void newFile('drawio')}
                      className="px-2.5 py-1 rounded-md hover:bg-surface-hover hover:text-fg-primary transition-colors"
                    >
                      新建流程图
                    </button>
                    <button
                      type="button"
                      onClick={() => void switchTo(null)}
                      className="px-2.5 py-1 rounded-md hover:bg-surface-hover hover:text-fg-primary transition-colors"
                    >
                      AI 创作
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
          <div className="flex-1 min-h-0 min-w-0 flex flex-col" style={{ display: activeKey === GRAPHIC_COMPOSER_TAB_KEY ? 'flex' : 'none' }}>
      <MindmapWorkspace
        paneId={pane.id}
        onDragPointerDown={onDragPointerDown}
        vaultRoot={vaultReady}
        aiSources={aiSources}
        webSources={webSources}
        extraVaultRoots={extraVaultRoots}
        onOpenConversationUrl={onOpenConversationUrl}
        onOpenDocument={onOpenDocument}
        activeMindmapId={pane.activeMindmapId}
        onActiveMindmapChange={onActiveMindmapChange}
        libraryOpen={false}
        isVisible={activeKey === GRAPHIC_COMPOSER_TAB_KEY}
        onOpenGraphicTarget={target => void switchTo(target)}
        onGeneratedGraphic={id => {
          void window.api.mindmapLibraryResolve(id).then(result => {
            const resolved = result.data
            const path = resolved?.entry.fileSync?.relativePath
            if (!result.success || !resolved || !path) {
              onPaneStatePatch?.(pane.id, { activeMindmapId: id })
              return
            }
            const target = createGraphicTarget(resolved.root, path)
            const current = actual()
            if (!target || !current) return
            const next = sanitizeGraphicTargets(current.graphicTabs)
            if (!next.some(tab => tab.key === target.key)) next.push(target)
            // A user who has switched to a fixed document must not be pulled out of it.
            const composing = !current.activeGraphicKey || current.activeGraphicKey === GRAPHIC_COMPOSER_TAB_KEY
            onPaneStatePatch?.(pane.id, { graphicTabs: next, activeGraphicKey: composing ? target.key : current.activeGraphicKey, activeMindmapId: null })
          }).catch(() => onPaneStatePatch?.(pane.id, { activeMindmapId: id }))
        }}
      />
          </div>
          {tabs.map(target => <GraphicFileTabSurface key={target.key} hostKey={pane.id} target={target} isActive={target.key === activeKey} filePaneId={pane.id}/>)}
        </div>
      </div>
    </div>
  )
}

export default memo(FreeMindmapPaneContent)
