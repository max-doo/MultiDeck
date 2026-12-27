import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { GRAPHIC_KINDS, graphicKindMenuMeta, graphicTargetFileStem, type GraphicKind, type GraphicTarget } from '../../../../shared/utils/graphicTarget'
import { useWorkbenchStore, type KbPanelInstance } from '../../store/workbenchStore'
import { AppIcon } from '../icons/AppIcon'
import WorkbenchMindmapPanel from '../workbench/panels/mindmap/WorkbenchMindmapPanel'
import { registerPanelDisposer, unregisterPanelDisposer } from '../workbench/kbPanelDisposers'
import GraphicKindIcon from './GraphicKindIcon'
import GraphicLibraryPanel from './GraphicLibraryPanel'
import GraphicFileTabSurface from './GraphicFileTabSurface'
import { useGraphicLibraryData } from './useGraphicLibraryData'
import { createGraphicFile, flushGraphicTabStore, graphicTabStoreKey, KB_GRAPHIC_OPEN_EVENT, openGraphicInFileLabel } from './graphicRuntime'
import CustomDropdown from '../CustomDropdown'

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
  const create = async (kind: GraphicKind) => {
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
  return <div className="w-full h-full min-h-0 min-w-0 flex flex-col bg-surface-solid" data-graphic-compact={panel.id}>
    <div className="h-[42px] px-1.5 flex items-center border-b border-border-subtle gap-1 shrink-0">
      {headerLeading}
      <button type="button" className="w-7 h-7 rounded hover:bg-surface-hover flex items-center justify-center text-fg-muted shrink-0" title="图形库" aria-label="图形库" onClick={() => setLibraryOpen(open => !open)}><AppIcon name="folder_open" size={17}/></button>
      <CustomDropdown buttonAriaLabel="切换图示" value={generation ? '__generation__' : target?.key || null} onChange={id => {
        if (id === '__generation__') showGeneration()
        else { const item = recent.find(t => t.key === id); if (item) void openTarget(item) }
      }} options={[{ value: '__generation__', label: '从当前文档生成导图' }, ...recent.map(t => ({ value: t.key, label: graphicTargetFileStem(t) }))]} className="flex-1 min-w-0" dropdownWidth="w-56" buttonClassName="w-full min-w-0 flex items-center gap-1 rounded hover:bg-surface-hover px-1 py-1 text-label text-fg-primary"
          renderButton={() => <>{!generation && target ? <GraphicKindIcon kind={target.kind} size={16}/> : <AppIcon name="auto_awesome" size={16}/>}<span className="truncate">{!generation && target ? graphicTargetFileStem(target) : 'AI 创作'}</span></>}/>
      {!generation && target && <button type="button" aria-label="在文件标签打开" title="在文件标签打开" onClick={() => void openGraphicInFileLabel(target)} className="w-7 h-7 rounded shrink-0 hover:bg-surface-hover text-fg-muted flex items-center justify-center"><AppIcon name="open_in_new" size={15}/></button>}
      <button type="button" title="从当前文档生成导图" aria-label="从当前文档生成导图" onClick={showGeneration} className="w-7 h-7 rounded shrink-0 hover:bg-surface-hover text-fg-muted flex items-center justify-center"><AppIcon name="auto_awesome" size={16}/></button>
      <CustomDropdown buttonAriaLabel="新建图示文件" value={null} onChange={kind => void create(kind as GraphicKind)} disabled={busy} options={GRAPHIC_KINDS.map(kind => ({value: kind, label:graphicKindMenuMeta(kind).menuLabel}))} dropdownWidth="w-40" hideArrow renderButton={() => <AppIcon name="add" size={16}/>} buttonClassName="w-7 h-7 rounded shrink-0 flex items-center justify-center hover:bg-surface-hover text-fg-muted"/>
      {headerActions}
    </div>
    <div className="relative min-h-0 flex-1 flex flex-col">
      {error && <div role="alert" className="text-caption text-danger px-2 py-1 border-b border-border-subtle">{error}</div>}
      {visitedGeneration && <div className="min-h-0 flex-1 flex flex-col" style={{ display: generation ? 'flex' : 'none' }}>
        <WorkbenchMindmapPanel isVisible={visible && generation} onOpenGraphicTarget={next => { void openTarget(next) }}/>
      </div>}
      {target && <GraphicFileTabSurface key={target.key} hostKey={panel.id} target={target} isActive={visible && !generation}/>}
      {libraryOpen && <div className="absolute inset-0 z-dropdown flex" onClick={() => setLibraryOpen(false)}>
        <div className="flex flex-col min-h-0 shrink-0 shadow-lg border-r border-border-subtle bg-surface-solid" style={{width: 250, maxWidth:'85%'}} onClick={e => e.stopPropagation()}>
          <div className="flex items-center p-2 gap-2 border-b border-border-subtle">
            <CustomDropdown buttonAriaLabel="新建图示文件" value={null} onChange={kind => void create(kind as GraphicKind)} disabled={busy} options={GRAPHIC_KINDS.map(kind => ({value: kind, label:graphicKindMenuMeta(kind).menuLabel}))} dropdownWidth="w-44" placeholder="＋ 新建" buttonClassName="px-2 py-1 rounded border border-border-subtle text-label hover:bg-surface-hover"/>
            <button type="button" className="text-caption text-primary hover:underline" onClick={showGeneration}>AI 创作</button>
          </div>
          <div className="min-h-0 flex-1"><GraphicLibraryPanel data={data} activeKey={generation ? null : target?.key || null} onOpenTarget={item => void openTarget(item)} onClose={() => setLibraryOpen(false)}/></div>
        </div>
        <div className="flex-1 bg-black/15"/>
      </div>}
    </div>
  </div>
}
