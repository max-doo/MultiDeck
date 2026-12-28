// 自由工作台统一图示面板内容：vault 绑定（ownerId 引用计数）+ 图形库 + 单文件保活标签页。
//
// 设计契约：
// - AI 生成/修改能力直接内嵌在 .mindmap.md 文件编辑器（WorkbenchMindmapFileEditor）内，
//   不再维护独立且关不掉的「AI 创作」虚拟标签页；
// - 新建三类图示（无限画布 / 思维导图 / 流程图）均通过统一创建管线落盘并打开标签；
// - 无打开导图标签时仍订阅网页选区总线（subscribeMindmapSelection），
//   点击「加入导图」时自动新建带来源 URL 的导图文件并打开标签；
// - 图形库支持三类图示统一的行内重命名与删除，并同步更新/关闭已打开标签。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FreeMindmapPaneState } from '../../../../../shared/types/freeWorkbench'
import type { MindmapLibraryEntry } from '../../../../../shared/types/notes'
import { useFreeWorkbenchStore } from '../../../store/freeWorkbenchStore'
import { useAppStore } from '../../../store/appStore'
import { activateWorkspaceOwnerAdapter, releaseWorkspaceOwnerAdapter } from '../workspaceOwnerAdapter'
import {
  sanitizeGraphicTargets,
  createGraphicTarget,
  GRAPHIC_KINDS,
  graphicKindMenuMeta,
  graphicTargetFileStem,
  type GraphicKind,
  type GraphicTarget
} from '../../../../../shared/utils/graphicTarget'
import {
  createGraphicFile,
  flushGraphicTabStore,
  graphicTabStoreKey,
  openGraphicInFileLabel
} from '../../graphic/graphicRuntime'
import GraphicFileTabSurface from '../../graphic/GraphicFileTabSurface'
import GraphicLibraryPanel from '../../graphic/GraphicLibraryPanel'
import GraphicKindIcon from '../../graphic/GraphicKindIcon'
import { useGraphicLibraryData } from '../../graphic/useGraphicLibraryData'
import { AppIcon } from '../../icons/AppIcon'
import CustomDropdown from '../../CustomDropdown'
import { consumeMindmapSelection, subscribeMindmapSelection } from '../../../utils/mindmapSelection'

export interface FreeMindmapPaneContentProps {
  pane: FreeMindmapPaneState
  onPaneStatePatch?: (paneId: string, patch: Partial<Omit<FreeMindmapPaneState, 'id' | 'type'>>) => void
  onDragPointerDown?: (event: React.PointerEvent) => void
}

function normalizeRootCompare(value: string | null | undefined): string {
  return (value ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function extensionOfTarget(target: GraphicTarget): string {
  if (target.kind === 'mindmap') return '.mindmap.md'
  if (target.kind === 'canvas') return '.canvas'
  return /\.dio$/i.test(target.relativePath) ? '.dio' : '.drawio'
}

const INVALID_FILENAME_CHARS = /[\\/:*?"<>|]/

function FreeMindmapPaneContent({ pane, onPaneStatePatch }: FreeMindmapPaneContentProps): JSX.Element {
  const vaultPath = pane.vaultPath

  // ── vault ownerId 引用计数：绑定/切换登记，unmount/切换注销 ──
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

  // ── 布局内全部工作区根：图形库扫描覆盖这些 vault ──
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

  const [hint, setHint] = useState('')
  const showHint = useCallback((message: string): void => {
    setHint(message)
    window.setTimeout(() => setHint((current) => (current === message ? '' : current)), 3200)
  }, [])

  const library = useGraphicLibraryData(pane.id, [...(vaultReady ? [vaultReady] : []), ...extraVaultRoots])
  const isCanvasDefault = pane.defaultGraphicKind === 'canvas'
  const orderedKinds: GraphicKind[] = isCanvasDefault ? ['canvas', 'mindmap', 'drawio'] : GRAPHIC_KINDS
  const tabs = useMemo(() => sanitizeGraphicTargets(pane.graphicTabs), [pane.graphicTabs])
  const activeKey: string | null = tabs.some(tab => tab.key === pane.activeGraphicKey)
    ? pane.activeGraphicKey!
    : tabs.length > 0
      ? tabs[0].key
      : null
  const activeTarget = tabs.find(tab => tab.key === activeKey)

  const [tabStripSlot, setTabStripSlot] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const host = document.querySelector(`[data-free-pane="${pane.id}"]`)
    setTabStripSlot(host?.querySelector<HTMLElement>('[data-graphic-tabstrip-slot]') ?? null)
  }, [pane.id])

  const [creating, setCreating] = useState(false)
  const pendingRef = useRef(false)
  const autoOpenedRef = useRef(false)
  const actual = () => useFreeWorkbenchStore.getState().panes[pane.id] as FreeMindmapPaneState | undefined

  const switchTo = useCallback(async (target: GraphicTarget): Promise<void> => {
    if (pendingRef.current) return
    pendingRef.current = true
    try {
      const latest = actual()
      if (!latest) return
      const previous = latest.graphicTabs?.find(tab => tab.key === latest.activeGraphicKey)
      if (previous && previous.key !== target.key) {
        await flushGraphicTabStore(graphicTabStoreKey(pane.id, previous.key), previous)
      }
      const current = actual()
      if (!current) return
      const next = sanitizeGraphicTargets(current.graphicTabs)
      if (!next.some(tab => tab.key === target.key)) next.push(target)
      onPaneStatePatch?.(pane.id, {
        graphicTabs: next,
        activeGraphicKey: target.key,
        activeMindmapId: null,
        graphicComposerOpen: false
      })
    } finally { pendingRef.current = false }
  }, [pane.id, onPaneStatePatch])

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
      const fallbackActive = next.length > 0 ? next[Math.min(index, next.length - 1)].key : null
      onPaneStatePatch?.(pane.id, {
        graphicTabs: next,
        activeGraphicKey: current.activeGraphicKey === target.key ? fallbackActive : current.activeGraphicKey,
        graphicComposerOpen: false
      })
    } finally { pendingRef.current = false }
  }

  const withAuthorizedRoot = useCallback(async <T,>(root: string, fn: () => Promise<T>): Promise<T> => {
    const needTemp = normalizeRootCompare(root) !== normalizeRootCompare(vaultReady)
    const tempOwner = needTemp ? `gfx-op-${pane.id}-${Date.now()}` : null
    if (tempOwner) await activateWorkspaceOwnerAdapter(root, tempOwner)
    try {
      return await fn()
    } finally {
      if (tempOwner) void releaseWorkspaceOwnerAdapter(root, tempOwner)
    }
  }, [vaultReady, pane.id])

  const newFile = async (kind: GraphicKind): Promise<void> => {
    if (creating) return
    setCreating(true)
    try {
      let root = vaultReady || library.defaultVaultRoot
      if (!root) {
        const res = await window.api.workbench.getDefaultWorkspace().catch(() => null)
        if (res?.success && res.data?.path) root = res.data.path
      }
      if (!root) { showHint('请先绑定工作区'); return }
      const result = await withAuthorizedRoot(root, () => createGraphicFile(root, kind))
      if (result.target) {
        await switchTo(result.target)
        void library.refresh()
      } else {
        showHint(result.error || '新建失败')
      }
    } catch (err) {
      showHint(String(err))
    } finally {
      setCreating(false)
    }
  }

  const renameTarget = async (
    target: GraphicTarget,
    newStem: string,
    mindmapEntry?: MindmapLibraryEntry
  ): Promise<boolean> => {
    const trimmed = newStem.trim()
    if (!trimmed) return false
    if (INVALID_FILENAME_CHARS.test(trimmed) || trimmed === '.' || trimmed === '..') {
      showHint('名称不能包含 \\ / : * ? " < > | 或路径跳转符')
      return false
    }
    const ext = extensionOfTarget(target)
    const dirIdx = target.relativePath.lastIndexOf('/')
    const dir = dirIdx > 0 ? target.relativePath.slice(0, dirIdx) : ''
    const nextRelativePath = dir ? `${dir}/${trimmed}${ext}` : `${trimmed}${ext}`
    const pathChanged = nextRelativePath !== target.relativePath
    try {
      const currentTabOpen = tabs.some(tab => tab.key === target.key)
      if (currentTabOpen) {
        const flushed = await flushGraphicTabStore(graphicTabStoreKey(pane.id, target.key), target)
        if (!flushed) {
          showHint('图示尚未保存，请处理保存失败或冲突后再重命名')
          return false
        }
      }
      if (pathChanged) {
        const renamed = await withAuthorizedRoot(target.rootPath, () =>
          window.api.workbench.renameNode(target.rootPath, target.relativePath, nextRelativePath)
        )
        if (!renamed.success) {
          showHint(renamed.error || '重命名失败')
          return false
        }
      }
      if (mindmapEntry && mindmapEntry.title !== trimmed) {
        const updated = await window.api.mindmapsUpdate(
          mindmapEntry.id,
          mindmapEntry.markdown,
          trimmed,
          mindmapEntry.updatedAt,
          mindmapEntry.markdown,
          false
        )
        if (!updated.success) showHint(updated.error || '文件已重命名，但导图标题更新失败')
      }
      const nextTarget = pathChanged ? createGraphicTarget(target.rootPath, nextRelativePath) : target
      if (nextTarget && nextTarget.key !== target.key) {
        const current = actual()
        if (current) {
          const nextTabs = sanitizeGraphicTargets(current.graphicTabs).map(item =>
            item.key === target.key ? nextTarget : item
          )
          onPaneStatePatch?.(pane.id, {
            graphicTabs: nextTabs,
            activeGraphicKey: current.activeGraphicKey === target.key ? nextTarget.key : current.activeGraphicKey
          })
        }
      }
      void library.refresh()
      return true
    } catch (err) {
      showHint(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const deleteTarget = (target: GraphicTarget, mindmapEntry?: MindmapLibraryEntry): void => {
    const label = mindmapEntry?.title || graphicTargetFileStem(target)
    if (!window.confirm(`确定删除「${label}」吗？`)) return
    void (async () => {
      try {
        const res = target.kind === 'mindmap' && mindmapEntry
          ? await window.api.mindmapsDelete(mindmapEntry.id)
          : await withAuthorizedRoot(target.rootPath, () =>
              window.api.workbench.deleteNode(target.rootPath, target.relativePath)
            )
        if (!res.success) {
          showHint(res.error || '删除失败')
          return
        }
        const current = actual()
        if (current) {
          const before = sanitizeGraphicTargets(current.graphicTabs)
          const idx = before.findIndex(item => item.key === target.key)
          if (idx >= 0) {
            const nextTabs = before.filter(item => item.key !== target.key)
            const nextActive = current.activeGraphicKey === target.key
              ? (nextTabs.length > 0 ? nextTabs[Math.min(idx, nextTabs.length - 1)].key : null)
              : current.activeGraphicKey
            onPaneStatePatch?.(pane.id, { graphicTabs: nextTabs, activeGraphicKey: nextActive })
          }
        }
        void library.refresh()
      } catch (err) {
        showHint(err instanceof Error ? err.message : String(err))
      }
    })()
  }

  // 无活动导图标签时接收伴读「加入导图」选区：自动创建带来源 URL 的新导图文件并打开标签。
  useEffect(() => {
    if (activeTarget?.kind === 'mindmap') return
    const aiPanes = Object.values(panes).filter((item) => item.type === 'ai' && !item.hibernatedSnapshot)
    if (aiPanes.length === 0) return
    const receive = (): void => {
      const state = useAppStore.getState()
      for (const item of aiPanes) {
        const ref = state.webviewRefs.get(item.id)
        const wcId = ref?.getWebContentsId()
        if (wcId == null) continue
        const hit = consumeMindmapSelection(wcId)
        if (!hit) continue
        const text = hit.text.replace(/\s+/g, ' ').trim()
        if (!text) continue
        void (async () => {
          try {
            const identity = await ref?.getConversationIdentity()
            if (identity && identity.url !== hit.url) {
              showHint('来源页面已切换，选区未插入导图')
              return
            }
            const title = text.slice(0, 24) || '未命名导图'
            const markdown = `# ${title}\n\n- ${text}\n`
            const created = await window.api.mindmapLibraryCreate(
              vaultReady ? { vaultRoot: vaultReady } : 'global',
              { title, source: hit.url, markdown }
            )
            if (!created.success || !created.data) {
              showHint(created.error || '新建导图失败')
              return
            }
            const resolved = await window.api.mindmapLibraryResolve(created.data.id)
            const path = resolved.data?.entry.fileSync?.relativePath
            if (resolved.success && resolved.data && path) {
              const target = createGraphicTarget(resolved.data.root, path)
              if (target) {
                await switchTo(target)
                void library.refresh()
                return
              }
            }
            showHint('已创建导图，但无法定位文件路径')
          } catch (err) {
            showHint(err instanceof Error ? err.message : '插入导图失败')
          }
        })()
        return
      }
    }
    const off = subscribeMindmapSelection(receive)
    receive()
    return off
  }, [activeTarget?.kind, panes, vaultReady, switchTo, library, showHint])

  // Canvas 默认面板首次打开且尚未选择过标签时，优先定位已有 .canvas 文件。
  useEffect(() => {
    if (!isCanvasDefault || !library.initialized || tabs.length > 0 || pane.activeGraphicKey !== undefined || autoOpenedRef.current) return
    autoOpenedRef.current = true
    if (library.canvasFiles.length > 0) {
      void switchTo(library.canvasFiles[0].target)
    }
  }, [isCanvasDefault, library.initialized, library.canvasFiles, tabs.length, pane.activeGraphicKey, switchTo])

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
    if (previous && previous.key !== activeTarget?.key) {
      void flushGraphicTabStore(graphicTabStoreKey(pane.id, previous.key), previous)
    }
    previousTarget.current = activeTarget
  }, [pane.id, activeTarget])

  const tabStrip = (
    <div className="flex-1 min-w-0 h-full flex items-center gap-1 pl-2 pr-1">
      <div role="tablist" className="flex items-center gap-1 flex-1 overflow-x-auto h-full min-w-0 no-scrollbar">
        {tabs.map(target => {
          const isActive = activeKey === target.key
          const stem = graphicTargetFileStem(target)
          return (
            <div
              key={target.key}
              data-graphic-tab
              className={`no-drag group flex shrink-0 min-w-0 max-w-[180px] h-[28px] items-center rounded-lg text-label transition-all duration-150 select-none ${
                isActive
                  ? 'bg-surface-solid text-fg-primary font-medium shadow-xs border border-border-subtle'
                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg-primary border border-transparent'
              }`}
            >
              <button
                role="tab"
                aria-selected={isActive}
                title={target.rootPath + '/' + target.relativePath}
                type="button"
                onAuxClick={event => { if (event.button === 1) { event.preventDefault(); void closeTab(target) } }}
                onClick={() => void switchTo(target)}
                className="min-w-0 flex items-center gap-1.5 pl-2.5 pr-1 h-full"
              >
                <GraphicKindIcon kind={target.kind} size={14} />
                <span className="truncate">{stem}</span>
              </button>
              <button
                type="button"
                aria-label={'关闭 ' + stem}
                title="关闭标签"
                onClick={() => void closeTab(target)}
                className="w-5 h-5 mr-1 rounded shrink-0 flex items-center justify-center text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
              >
                <AppIcon name="close" size={12} />
              </button>
            </div>
          )
        })}
      </div>
      <div className="flex items-center gap-0.5 shrink-0" data-no-pane-drag>
        {activeTarget && (
          <button
            type="button"
            title="在文件标签打开"
            aria-label="在文件标签打开"
            onClick={() => void openGraphicInFileLabel(activeTarget)}
            className="w-7 h-7 shrink-0 rounded-md hover:bg-surface-hover flex items-center justify-center text-fg-muted hover:text-fg-primary"
          >
            <AppIcon name="open_in_new" size={15} />
          </button>
        )}
        <CustomDropdown
          buttonAriaLabel="新建图示文件"
          value={null}
          onChange={kind => void newFile(kind as GraphicKind)}
          disabled={creating}
          options={orderedKinds.map(kind => ({ value: kind, label: graphicKindMenuMeta(kind).menuLabel }))}
          renderOption={(option, _selected, onSelect) => (
            <button
              type="button"
              onClick={onSelect}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-label text-fg-primary hover:bg-surface-hover transition-colors text-left"
            >
              <GraphicKindIcon kind={option.value as GraphicKind} size={15} />
              <span>{option.label}</span>
            </button>
          )}
          dropdownWidth="w-40 right-0"
          hideArrow
          renderButton={() => <AppIcon name="add" size={17} />}
          buttonClassName="w-7 h-7 shrink-0 rounded-md hover:bg-surface-hover flex items-center justify-center text-fg-muted hover:text-fg-primary disabled:opacity-50"
        />
      </div>
    </div>
  )

  return (
    <div className="flex-1 min-h-0 min-w-0 flex flex-col" data-graphic-full={pane.id}>
      {tabStripSlot && createPortal(tabStrip, tabStripSlot)}
      {hint ? (
        <div className="px-3 py-1 border-b border-warning bg-warning-tint/10 text-caption text-warning shrink-0">
          {hint}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {pane.libraryOpen && <>
          <div className="min-h-0 shrink-0 overflow-hidden" style={{ width: pane.libraryWidth }}>
            <GraphicLibraryPanel
              data={library}
              preferredKind={pane.defaultGraphicKind}
              creating={creating}
              onCreateKind={kind => void newFile(kind)}
              onRenameTarget={renameTarget}
              onDeleteTarget={deleteTarget}
              activeKey={activeKey}
              onOpenTarget={target => void switchTo(target)}
              onClose={() => onPaneStatePatch?.(pane.id, { libraryOpen: false })}
            />
          </div>
          <div title="拖拽调整图形库宽度" className="w-[5px] shrink-0 cursor-col-resize border-r border-border-subtle bg-transparent hover:bg-primary/40" onPointerDown={event => {
            const startX = event.clientX
            const startWidth = pane.libraryWidth
            const move = (e: PointerEvent) => onPaneStatePatch?.(pane.id, { libraryWidth: Math.max(160, Math.min(420, startWidth + e.clientX - startX)) })
            const end = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end) }
            window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end)
          }} />
        </>}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {!tabStripSlot && (
            <div className="h-9 flex items-center shrink-0 border-b border-border-subtle bg-surface-subtle">
              {tabStrip}
            </div>
          )}
          {activeKey === null && (
            <div className="flex-1 min-h-0 min-w-0 flex flex-col items-center justify-center gap-3 p-6 text-fg-muted">
              <AppIcon name="diagram_flow_horizontal" size={36} className="text-fg-subtle" />
              <div className="text-body text-fg-muted">未打开图示</div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {orderedKinds.map(kind => (
                  <button
                    key={kind}
                    type="button"
                    disabled={creating}
                    onClick={() => void newFile(kind)}
                    className="h-8 px-3 rounded-lg border border-border-subtle bg-surface-solid text-label text-fg-primary hover:bg-surface-hover disabled:opacity-50 inline-flex items-center gap-1.5 transition-colors"
                  >
                    <GraphicKindIcon kind={kind} size={15} />
                    <span>{graphicKindMenuMeta(kind).menuLabel}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {tabs.map(target => (
            <GraphicFileTabSurface
              key={target.key}
              hostKey={pane.id}
              target={target}
              isActive={target.key === activeKey}
              filePaneId={pane.id}
              onOpenGraphicTarget={next => void switchTo(next)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

export default memo(FreeMindmapPaneContent)
