import { useMemo, useState } from 'react'
import type { MindmapLibraryEntry } from '../../../../shared/types/notes'
import { createGraphicTarget, GRAPHIC_KIND_LABELS, graphicTargetFileStem, type GraphicKind, type GraphicTarget } from '../../../../shared/utils/graphicTarget'
import { AppIcon } from '../icons/AppIcon'
import GraphicKindIcon from './GraphicKindIcon'
import type { GraphicLibraryData } from './useGraphicLibraryData'

function parentDirOf(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/')
  return idx > 0 ? relativePath.slice(0, idx) : ''
}

function normalizeCompare(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export default function GraphicLibraryPanel({
  data,
  activeKey,
  preferredKind,
  onOpenTarget,
  onDeleteMindmap,
  onClose,
  dragHandleProps
}: {
  data: GraphicLibraryData
  activeKey: string | null
  preferredKind?: GraphicKind
  onOpenTarget: (target: GraphicTarget) => void
  onDeleteMindmap?: (entry: MindmapLibraryEntry) => void
  onClose?: () => void
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>
}): JSX.Element {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Partial<Record<GraphicKind, boolean>>>({})
  const toggle = (kind: GraphicKind) => setCollapsed(current => ({ ...current, [kind]: !current[kind] }))
  const normalizedQuery = query.trim().toLowerCase()
  const matches = (text: string, path = ''): boolean =>
    !normalizedQuery || text.toLowerCase().includes(normalizedQuery) || path.toLowerCase().includes(normalizedQuery)

  const mindmapGroups = useMemo(() => {
    const groups: Array<{ key: string; title: string; root: string; entries: MindmapLibraryEntry[] }> = []
    const defaultKey = normalizeCompare(data.defaultVaultRoot)
    for (const [root, entries] of Object.entries(data.vaultGroups)) {
      if (defaultKey && normalizeCompare(root) === defaultKey) continue
      groups.push({ key: root, title: root.replace(/\\/g, '/').split('/').filter(Boolean).pop() || root, root, entries })
    }
    if (data.globalEntries.length > 0 || defaultKey) {
      const label = data.defaultVaultRoot
        ? data.defaultVaultRoot.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || '默认知识库'
        : '默认知识库'
      groups.push({ key: '__default__', title: label, root: data.defaultVaultRoot, entries: data.globalEntries })
    }
    return groups
      .map((group) => ({
        ...group,
        entries: group.entries.filter((entry) => matches(entry.title, entry.relativePath))
      }))
      .filter((group) => group.entries.length > 0)
  }, [data.vaultGroups, data.globalEntries, data.defaultVaultRoot, normalizedQuery])

  const filterFiles = (items: typeof data.canvasFiles) =>
    items.filter((item) => matches(graphicTargetFileStem(item.target), `${item.vaultName}/${item.target.relativePath}`))

  const canvasItems = filterFiles(data.canvasFiles)
  const drawioItems = filterFiles(data.drawioFiles)

  const renderMindmapEntry = (entry: MindmapLibraryEntry, root: string): JSX.Element | null => {
    const target = createGraphicTarget(root || data.defaultVaultRoot, entry.relativePath)
    if (!target) return null
    const isActive = activeKey === target.key
    const dir = parentDirOf(entry.relativePath)
    return (
      <div key={`${entry.id}-${target.key}`} className="group flex items-start rounded-md hover:bg-surface-hover">
        <button
          type="button"
          onClick={() => onOpenTarget(target)}
          title={`${entry.title}\n${target.relativePath}`}
          className={`flex-1 min-w-0 text-left flex items-center gap-1.5 py-1 px-2 rounded-md text-body transition-colors ${
            isActive ? 'bg-primary-fill/10 text-primary font-medium' : 'text-fg-primary'
          }`}
        >
          <GraphicKindIcon kind="mindmap" size={18} />
          <span className="flex-1 min-w-0">
            <span className={`block truncate ${entry.stale ? 'line-through text-fg-muted' : ''}`}>{entry.title || graphicTargetFileStem(target)}</span>
            {dir && <span className="block truncate text-caption text-fg-subtle leading-tight" style={{ direction: 'rtl', textAlign: 'left' }} title={dir}>{dir}</span>}
          </span>
        </button>
        {onDeleteMindmap && (
          <button
            type="button"
            onClick={(event) => { event.stopPropagation(); onDeleteMindmap(entry) }}
            title="删除思维导图"
            className="opacity-0 group-hover:opacity-100 mt-1 mr-1 w-6 h-6 rounded flex items-center justify-center text-fg-muted hover:text-danger transition-opacity shrink-0"
          >
            <AppIcon name="delete_outline" size={15} />
          </button>
        )}
      </div>
    )
  }

  const renderFileItem = (kind: GraphicKind, item: { target: GraphicTarget; vaultName: string }): JSX.Element => {
    const isActive = activeKey === item.target.key
    const stem = graphicTargetFileStem(item.target)
    return (
      <button
        key={item.target.key}
        type="button"
        onClick={() => onOpenTarget(item.target)}
        title={`${stem}\n${item.target.relativePath}`}
        className={`w-full text-left flex items-center gap-1.5 py-1 px-2 rounded-md text-body transition-colors ${
          isActive ? 'bg-primary-fill/10 text-primary font-medium' : 'text-fg-primary hover:bg-surface-hover'
        }`}
      >
        <GraphicKindIcon kind={kind} size={18} />
        <span className="flex-1 min-w-0">
          <span className="block truncate">{stem}</span>
          <span className="block truncate text-caption text-fg-subtle leading-tight" title={item.target.relativePath}>
            {item.target.relativePath}
          </span>
        </span>
      </button>
    )
  }

  return (
    <div className="h-full w-full flex flex-col min-h-0 bg-surface-subtle">
      <div
        {...dragHandleProps}
        className="h-9 shrink-0 flex items-center justify-between px-2.5 border-b border-border-subtle select-none"
      >
        <span className="text-label font-medium text-fg-primary">图形库</span>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            title="收起图形库"
            aria-label="收起图形库"
            className="w-6 h-6 rounded flex items-center justify-center text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
          >
            <AppIcon name="close" size={15} />
          </button>
        )}
      </div>
      <div className="px-2 pt-2 pb-1 shrink-0">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索图示…"
          className="w-full h-7 px-2 rounded-md bg-surface-solid border border-border-subtle text-label text-fg-primary placeholder:text-fg-muted/60 focus:outline-none focus:border-primary/50"
        />
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-1.5 flex flex-col gap-1">
        {(preferredKind === 'canvas' ? (['canvas', 'mindmap', 'drawio'] as const) : (['mindmap', 'canvas', 'drawio'] as const)).map((kind) => {
          if (kind === 'mindmap') {
            return (
              <section key={kind} className="min-h-0 overflow-hidden flex flex-col" style={{maxHeight:'48%', flexShrink:0}}>
                <button type="button" aria-expanded={!collapsed.mindmap} onClick={() => toggle('mindmap')} className="w-full px-2 py-1 flex items-center gap-1.5 text-caption font-medium text-fg-muted hover:bg-surface-hover rounded">
                  <AppIcon name={collapsed.mindmap ? 'chevron_right' : 'expand_more'} size={14} />
                  <GraphicKindIcon kind="mindmap" size={14} />
                  <span>{GRAPHIC_KIND_LABELS.mindmap.label}</span>
                </button>
                {!collapsed.mindmap && <div className="min-h-0 overflow-y-auto">
                {mindmapGroups.map((group) => (
                  <div key={group.key}>
                    <div className="px-2 pt-0.5 pb-0.5 text-caption text-fg-subtle truncate" title={group.root}>{group.title}</div>
                    {group.entries.map((entry) => renderMindmapEntry(entry, group.root))}
                  </div>
                ))}
                {mindmapGroups.length === 0 && <div className="px-2 py-1 text-caption text-fg-muted/70">无匹配思维导图</div>}
                </div>}
              </section>
            )
          }
          const items = kind === 'canvas' ? canvasItems : drawioItems
          return (
            <section key={kind} className="min-h-0 overflow-hidden flex flex-col" style={{maxHeight:'48%', flexShrink:0}}>
              <button type="button" aria-expanded={!collapsed[kind]} onClick={() => toggle(kind)} className="w-full px-2 py-1 flex items-center gap-1.5 text-caption font-medium text-fg-muted hover:bg-surface-hover rounded">
                <AppIcon name={collapsed[kind] ? 'chevron_right' : 'expand_more'} size={14} />
                <GraphicKindIcon kind={kind} size={14} />
                <span>{GRAPHIC_KIND_LABELS[kind].label}</span>
              </button>
              {!collapsed[kind] && <div className="min-h-0 overflow-y-auto">
                {items.map((item) => renderFileItem(kind, item))}
                {items.length === 0 && <div className="px-2 py-1 text-caption text-fg-muted/70">无匹配{GRAPHIC_KIND_LABELS[kind].label}文件</div>}
              </div>}
            </section>
          )
        })}
      </div>
    </div>
  )
}
