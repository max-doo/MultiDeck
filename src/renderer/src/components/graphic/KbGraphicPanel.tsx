import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { MindmapLibraryEntry } from '../../../../shared/types/notes'
import {
  createGraphicTarget,
  GRAPHIC_KINDS,
  graphicKindMenuMeta,
  graphicTargetFileStem,
  type GraphicKind,
  type GraphicTarget
} from '../../../../shared/utils/graphicTarget'
import { useWorkbenchStore, type KbPanelInstance } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import WorkbenchMindmapPanel from '../workbench/panels/mindmap/WorkbenchMindmapPanel'
import { registerPanelDisposer, unregisterPanelDisposer } from '../workbench/kbPanelDisposers'
import GraphicKindIcon from './GraphicKindIcon'
import GraphicLibraryPanel from './GraphicLibraryPanel'
import GraphicFileTabSurface from './GraphicFileTabSurface'
import { useGraphicLibraryData } from './useGraphicLibraryData'
import {
  createGraphicFile,
  flushGraphicTabStore,
  graphicTabStoreKey,
  KB_GRAPHIC_OPEN_EVENT,
  openGraphicInFileLabel
} from './graphicRuntime'
import CustomDropdown from '../CustomDropdown'

const INVALID_FILENAME_CHARS = /[\\/:*?"<>|]/
const GENERATION_OPTION_VALUE = '__generation__'
const GENERATION_LABEL = 'AI 生成导图'

function extensionOfTarget(target: GraphicTarget): string {
  if (target.kind === 'mindmap') return '.mindmap.md'
  if (target.kind === 'canvas') return '.canvas'
  return /\.dio$/i.test(target.relativePath) ? '.dio' : '.drawio'
}

export default function KbGraphicPanel({ panel, visible, headerLeading, headerActions }: {
  panel: KbPanelInstance
  visible: boolean
  headerLeading?: ReactNode
  headerActions?: ReactNode
}): JSX.Element {
  const workspace = useWorkbenchStore(s => s.workspacePath)
  const pendingSelection = useWorkbenchStore(s => s.pendingMindmapSelection)
  const updateTarget = useWorkbenchStore(s => s.updateKbPanelGraphic)
  const target = panel.graphicTarget
  const [generation, setGeneration] = useState(!target)
  const [visitedGeneration, setVisitedGeneration] = useState(!target)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [recent, setRecent] = useState<GraphicTarget[]>(target ? [target] : [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const data = useGraphicLibraryData('kb-' + panel.id, workspace ? [workspace] : [])
  const targetRef = useRef(target)
  targetRef.current = target
  const oldTarget = useRef(target)

  const showGeneration = useCallback(() => {
    const current = targetRef.current
    if (current) void flushGraphicTabStore(graphicTabStoreKey(panel.id, current.key), current)
    setGeneration(true); setVisitedGeneration(true); setLibraryOpen(false)
  }, [panel.id])

  const openTarget = useCallback(async (next: GraphicTarget) => {
    const current = targetRef.current
    if (current && current.key !== next.key && !await flushGraphicTabStore(graphicTabStoreKey(panel.id, current.key), current)) {
      setError('图示尚未保存，请处理保存失败或冲突后再切换')
      return
    }
    setError('')
    updateTarget(panel.id, next)
    setGeneration(false); setLibraryOpen(false)
  }, [panel.id, updateTarget])

  useEffect(() => {
    const previous = oldTarget.current
    if (previous && previous.key !== target?.key) void flushGraphicTabStore(graphicTabStoreKey(panel.id, previous.key), previous)
    if (target && previous?.key !== target.key) setGeneration(false)
    oldTarget.current = target
    if (target) setRecent(old => [target, ...old.filter(t => t.key !== target.key)].slice(0, 8))
  }, [panel.id, target])

  useEffect(() => {
    const handleOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ panelId: string; target: GraphicTarget }>).detail
      if (detail?.panelId === panel.id) { setGeneration(false); setLibraryOpen(false) }
    }
    window.addEventListener(KB_GRAPHIC_OPEN_EVENT, handleOpen)
    return () => window.removeEventListener(KB_GRAPHIC_OPEN_EVENT, handleOpen)
  }, [panel.id])

  useEffect(() => { if (visible && pendingSelection) showGeneration() }, [visible, pendingSelection, showGeneration])

  useEffect(() => {
    registerPanelDisposer(panel.id, () => {
      const current = targetRef.current
      if (current) void flushGraphicTabStore(graphicTabStoreKey(panel.id, current.key), current)
    })
    return () => unregisterPanelDisposer(panel.id)
  }, [panel.id])

  const create = async (kind: GraphicKind): Promise<void> => {
    const root = workspace || data.defaultVaultRoot
    if (!root || busy) return
    setBusy(true); setError('')
    try {
      const result = await createGraphicFile(root, kind)
      if (result.target) { await openTarget(result.target); void data.refresh() }
      else setError(result.error || '新建失败')
    } catch (err) { setError(String(err)) }
    finally { setBusy(false) }
  }

  const renameTarget = async (
    item: GraphicTarget,
    newStem: string,
    mindmapEntry?: MindmapLibraryEntry
  ): Promise<boolean> => {
    const trimmed = newStem.trim()
    if (!trimmed) return false
    if (INVALID_FILENAME_CHARS.test(trimmed) || trimmed === '.' || trimmed === '..') {
      setError('名称不能包含 \\ / : * ? " < > | 或路径跳转符')
      return false
    }
    const ext = extensionOfTarget(item)
    const dirIdx = item.relativePath.lastIndexOf('/')
    const dir = dirIdx > 0 ? item.relativePath.slice(0, dirIdx) : ''
    const nextRelativePath = dir ? `${dir}/${trimmed}${ext}` : `${trimmed}${ext}`
    const pathChanged = nextRelativePath !== item.relativePath
    setError('')
    try {
      if (targetRef.current?.key === item.key) {
        const flushed = await flushGraphicTabStore(graphicTabStoreKey(panel.id, item.key), item)
        if (!flushed) {
          setError('图示尚未保存，请处理保存失败或冲突后再重命名')
          return false
        }
      }
      if (pathChanged) {
        const renamed = await window.api.workbench.renameNode(item.rootPath, item.relativePath, nextRelativePath)
        if (!renamed.success) {
          setError(renamed.error || '重命名失败')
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
        if (!updated.success) setError(updated.error || '文件已重命名，但导图标题更新失败')
      }
      const nextTarget = pathChanged ? createGraphicTarget(item.rootPath, nextRelativePath) : item
      if (nextTarget && nextTarget.key !== item.key) {
        setRecent(old => old.map(entry => (entry.key === item.key ? nextTarget : entry)))
        if (targetRef.current?.key === item.key) updateTarget(panel.id, nextTarget)
      }
      void data.refresh()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
  }

  const deleteTarget = (item: GraphicTarget, mindmapEntry?: MindmapLibraryEntry): void => {
    const label = mindmapEntry?.title || graphicTargetFileStem(item)
    if (!window.confirm(`确定删除「${label}」吗？`)) return
    setError('')
    void (async () => {
      try {
        const res = item.kind === 'mindmap' && mindmapEntry
          ? await window.api.mindmapsDelete(mindmapEntry.id)
          : await window.api.workbench.deleteNode(item.rootPath, item.relativePath)
        if (!res.success) {
          setError(res.error || '删除失败')
          return
        }
        setRecent(old => old.filter(entry => entry.key !== item.key))
        if (targetRef.current?.key === item.key) {
          updateTarget(panel.id, null)
          setGeneration(true)
          setVisitedGeneration(true)
        }
        void data.refresh()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    })()
  }

  return (
    <div className="w-full h-full min-h-0 min-w-0 flex flex-col bg-surface-solid" data-graphic-compact={panel.id}>
      <div className="h-[42px] px-1.5 flex items-center border-b border-border-subtle gap-1 shrink-0">
        {headerLeading}
        <button
          type="button"
          className={`w-7 h-7 rounded flex items-center justify-center shrink-0 transition-colors ${
            libraryOpen ? 'bg-surface-hover text-primary' : 'text-fg-muted hover:bg-surface-hover hover:text-fg-primary'
          }`}
          title={libraryOpen ? '收起图形库' : '展开图形库'}
          aria-label={libraryOpen ? '收起图形库' : '展开图形库'}
          onClick={() => setLibraryOpen(open => !open)}
        >
          <AppIcon name="folder_open" size={17} />
        </button>
        <CustomDropdown
          buttonAriaLabel="切换图示"
          value={generation ? GENERATION_OPTION_VALUE : target?.key || null}
          onChange={id => {
            if (id === GENERATION_OPTION_VALUE) showGeneration()
            else {
              const item = recent.find(t => t.key === id)
              if (item) void openTarget(item)
            }
          }}
          options={[
            { value: GENERATION_OPTION_VALUE, label: GENERATION_LABEL },
            ...recent.map(t => ({ value: t.key, label: graphicTargetFileStem(t), kind: t.kind }))
          ]}
          renderOption={(option, isSelected, onSelect) => {
            const optionKind = option.kind as GraphicKind | undefined
            return (
              <button
                type="button"
                onClick={onSelect}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-label hover:bg-surface-hover transition-colors text-left"
              >
                {optionKind
                  ? <GraphicKindIcon kind={optionKind} size={15} />
                  : <AppIcon name="auto_awesome" size={15} className="shrink-0 text-fg-muted" />}
                <span className={`flex-1 min-w-0 truncate ${isSelected ? 'text-primary font-medium' : 'text-fg-primary'}`}>
                  {option.label}
                </span>
                {isSelected && <AppIcon name="check" size={14} className="shrink-0 text-primary" />}
              </button>
            )
          }}
          className="flex-1 min-w-0"
          dropdownWidth="w-56"
          buttonClassName="w-full min-w-0 flex items-center gap-1 rounded hover:bg-surface-hover px-1.5 py-1 text-label text-fg-primary"
          renderButton={() => (
            <>
              {!generation && target ? <GraphicKindIcon kind={target.kind} size={16} /> : <AppIcon name="auto_awesome" size={16} className="shrink-0 text-fg-muted" />}
              <span className="truncate">{!generation && target ? graphicTargetFileStem(target) : GENERATION_LABEL}</span>
            </>
          )}
        />
        {!generation && target && (
          <button
            type="button"
            aria-label="在文件标签打开"
            title="在文件标签打开"
            onClick={() => void openGraphicInFileLabel(target)}
            className="w-7 h-7 rounded shrink-0 hover:bg-surface-hover text-fg-muted hover:text-fg-primary flex items-center justify-center"
          >
            <AppIcon name="open_in_new" size={15} />
          </button>
        )}
        <CustomDropdown
          buttonAriaLabel="新建图示文件"
          value={null}
          onChange={kind => void create(kind as GraphicKind)}
          disabled={busy}
          options={GRAPHIC_KINDS.map(kind => ({ value: kind, label: graphicKindMenuMeta(kind).menuLabel }))}
          renderOption={(option, _isSelected, onSelect) => (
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
          renderButton={() => <AppIcon name="add" size={16} />}
          buttonClassName="w-7 h-7 rounded shrink-0 flex items-center justify-center hover:bg-surface-hover text-fg-muted hover:text-fg-primary disabled:opacity-50"
        />
        {headerActions}
      </div>
      <div className="relative min-h-0 flex-1 flex flex-col">
        {error && (
          <div role="alert" className="text-caption text-danger px-2 py-1 border-b border-border-subtle flex items-center gap-2 shrink-0">
            <span className="flex-1 min-w-0 truncate">{error}</span>
            <button type="button" onClick={() => setError('')} aria-label="关闭提示" className="shrink-0 hover:opacity-80">
              <AppIcon name="close" size={13} />
            </button>
          </div>
        )}
        {visitedGeneration && (
          <div className="min-h-0 flex-1 flex flex-col" style={{ display: generation ? 'flex' : 'none' }}>
            <WorkbenchMindmapPanel isVisible={visible && generation} onOpenGraphicTarget={next => { void openTarget(next) }} />
          </div>
        )}
        {target && (
          <GraphicFileTabSurface
            key={target.key}
            hostKey={panel.id}
            target={target}
            isActive={visible && !generation}
            onOpenGraphicTarget={next => { void openTarget(next) }}
          />
        )}
        {libraryOpen && (
          <div className="absolute inset-0 z-dropdown flex" onClick={() => setLibraryOpen(false)}>
            <div
              className="flex flex-col min-h-0 shrink-0 shadow-lg border-r border-border-subtle bg-surface-solid"
              style={{ width: 250, maxWidth: '85%' }}
              onClick={e => e.stopPropagation()}
            >
              <GraphicLibraryPanel
                data={data}
                activeKey={generation ? null : target?.key || null}
                creating={busy}
                onCreateKind={kind => void create(kind)}
                onRenameTarget={renameTarget}
                onDeleteTarget={deleteTarget}
                onOpenTarget={item => void openTarget(item)}
                onClose={() => setLibraryOpen(false)}
              />
            </div>
            <div className="flex-1 bg-black/15" />
          </div>
        )}
      </div>
    </div>
  )
}
