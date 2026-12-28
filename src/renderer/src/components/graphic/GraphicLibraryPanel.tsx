import { useEffect, useMemo, useRef, useState } from 'react'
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
  onCreateKind,
  onRenameTarget,
  onDeleteTarget,
  creating = false,
  onDeleteMindmap,
  onClose,
  dragHandleProps
}: {
  data: GraphicLibraryData
  activeKey: string | null
  preferredKind?: GraphicKind
  onOpenTarget: (target: GraphicTarget) => void
  onCreateKind?: (kind: GraphicKind) => void
  onRenameTarget?: (target: GraphicTarget, newStem: string, mindmapEntry?: MindmapLibraryEntry) => Promise<boolean> | boolean
  onDeleteTarget?: (target: GraphicTarget, mindmapEntry?: MindmapLibraryEntry) => void
  creating?: boolean
  onDeleteMindmap?: (entry: MindmapLibraryEntry) => void
  onClose?: () => void
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>
}): JSX.Element {
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Partial<Record<GraphicKind, boolean>>>({})
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editingValue, setEditingValue] = useState('')
  const editInputRef = useRef<HTMLInputElement | null>(null)
  const submittingRenameRef = useRef(false)
  useEffect(() => {
    if (!editingKey) return
    editInputRef.current?.focus()
    editInputRef.current?.select()
  }, [editingKey])
  const startRename = (target: GraphicTarget, initialStem: string): void => {
    submittingRenameRef.current = false
    setEditingKey(target.key)
    setEditingValue(initialStem)
  }
  const cancelRename = (): void => {
    submittingRenameRef.current = false
    setEditingKey(null)
    setEditingValue('')
  }
  const commitRename = async (target: GraphicTarget, initialStem: string, mindmapEntry?: MindmapLibraryEntry): Promise<void> => {
    if (submittingRenameRef.current || !onRenameTarget) return
    const nextStem = editingValue.trim()
    if (!nextStem || nextStem === initialStem) {
      cancelRename()
      return
    }
    submittingRenameRef.current = true
    try {
      const ok = await onRenameTarget(target, nextStem, mindmapEntry)
      if (ok) cancelRename()
      else {
        submittingRenameRef.current = false
        editInputRef.current?.focus()
      }
    } catch {
      submittingRenameRef.current = false
    }
  }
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

  const mindmapTitleCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const group of mindmapGroups) {
      for (const entry of group.entries) {
        const label = (entry.title || entry.relativePath.split('/').pop()?.replace(/\.mindmap\.md$/i, '') || '').trim().toLowerCase()
        counts.set(label, (counts.get(label) || 0) + 1)
      }
    }
    return counts
  }, [mindmapGroups])

  const duplicateStemCounts = (items: typeof data.canvasFiles): Map<string, number> => {
    const counts = new Map<string, number>()
    for (const item of items) {
      const stem = graphicTargetFileStem(item.target).trim().toLowerCase()
      counts.set(stem, (counts.get(stem) || 0) + 1)
    }
    return counts
  }
  const canvasStemCounts = useMemo(() => duplicateStemCounts(canvasItems), [canvasItems])
  const drawioStemCounts = useMemo(() => duplicateStemCounts(drawioItems), [drawioItems])

  const renderRow = ({
    rowKey,
    target,
    kind,
    label,
    stemForRename,
    stale = false,
    duplicate,
    mindmapEntry
  }: {
    rowKey: string
    target: GraphicTarget
    kind: GraphicKind
    label: string
    stemForRename: string
    stale?: boolean
    duplicate: boolean
    mindmapEntry?: MindmapLibraryEntry
  }): JSX.Element => {
    const isActive = activeKey === target.key
    const isEditing = editingKey === target.key
    const dir = parentDirOf(target.relativePath)
    const canRename = Boolean(onRenameTarget)
    const canDelete = Boolean(onDeleteTarget || (mindmapEntry && onDeleteMindmap))
    const handleDelete = (event: React.MouseEvent): void => {
      event.stopPropagation()
      if (onDeleteTarget) onDeleteTarget(target, mindmapEntry)
      else if (mindmapEntry && onDeleteMindmap) onDeleteMindmap(mindmapEntry)
    }
    return (
      <div
        key={rowKey}
        className={`group flex items-center rounded-md transition-colors ${
          isActive
            ? 'bg-primary-fill/10 text-primary font-medium'
            : 'text-fg-primary hover:bg-surface-hover'
        }`}
      >
        {isEditing ? (
          <div className="flex-1 min-w-0 flex items-center gap-1.5 py-1 px-2">
            <GraphicKindIcon kind={kind} size={17} />
            <input
              ref={editInputRef}
              value={editingValue}
              onChange={(event) => setEditingValue(event.target.value)}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitRename(target, stemForRename, mindmapEntry)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelRename()
                }
              }}
              onBlur={() => void commitRename(target, stemForRename, mindmapEntry)}
              className="flex-1 min-w-0 h-6 px-1.5 rounded bg-surface-solid border border-primary/50 text-body font-normal text-fg-primary focus:outline-none"
              aria-label="重命名图示"
            />
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onOpenTarget(target)}
            title={`${label}\n${target.relativePath}`}
            className="flex-1 min-w-0 text-left flex items-center gap-1.5 py-1.5 px-2 text-body bg-transparent"
          >
            <GraphicKindIcon kind={kind} size={17} />
            <span className="flex-1 min-w-0 flex items-baseline gap-1">
              <span className={`truncate ${stale ? 'line-through text-fg-muted' : ''}`}>{label}</span>
              {duplicate && dir && (
                <span className="shrink-0 max-w-[72px] truncate text-caption font-normal text-fg-subtle" title={dir}>
                  · {dir}
                </span>
              )}
            </span>
          </button>
        )}
        {!isEditing && (canRename || canDelete) && (
          <div className="flex items-center shrink-0 pr-1 gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
            {canRename && (
              <button
                type="button"
                onClick={(event) => { event.stopPropagation(); startRename(target, stemForRename) }}
                title="重命名"
                aria-label={`重命名 ${label}`}
                className="w-6 h-6 rounded flex items-center justify-center text-fg-muted hover:text-fg-primary hover:bg-surface-hover"
              >
                <AppIcon name="edit" size={14} />
              </button>
            )}
            {canDelete && (
              <button
                type="button"
                onClick={handleDelete}
                title="删除"
                aria-label={`删除 ${label}`}
                className="w-6 h-6 rounded flex items-center justify-center text-fg-muted hover:text-danger hover:bg-surface-hover"
              >
                <AppIcon name="delete_outline" size={14} />
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderMindmapEntry = (entry: MindmapLibraryEntry, root: string): JSX.Element | null => {
    const target = createGraphicTarget(root || data.defaultVaultRoot, entry.relativePath)
    if (!target) return null
    const stem = graphicTargetFileStem(target)
    const label = entry.title || stem
    const duplicate = (mindmapTitleCounts.get(label.trim().toLowerCase()) || 0) > 1
    return renderRow({
      rowKey: `${entry.id}-${target.key}`,
      target,
      kind: 'mindmap',
      label,
      stemForRename: stem,
      stale: entry.stale,
      duplicate,
      mindmapEntry: entry
    })
  }

  const renderFileItem = (kind: GraphicKind, item: { target: GraphicTarget; vaultName: string }): JSX.Element => {
    const stem = graphicTargetFileStem(item.target)
    const counts = kind === 'canvas' ? canvasStemCounts : drawioStemCounts
    const duplicate = (counts.get(stem.trim().toLowerCase()) || 0) > 1
    return renderRow({
      rowKey: item.target.key,
      target: item.target,
      kind,
      label: stem,
      stemForRename: stem,
      duplicate
    })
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
          const sectionHeader = (
            <div className="group flex items-center gap-0.5 pr-0.5">
              <button type="button" aria-expanded={!collapsed[kind]} onClick={() => toggle(kind)} className="flex-1 min-w-0 px-2 py-1 flex items-center gap-1.5 text-caption font-medium text-fg-muted hover:bg-surface-hover rounded">
                <AppIcon name={collapsed[kind] ? 'chevron_right' : 'expand_more'} size={14} />
                <GraphicKindIcon kind={kind} size={14} />
                <span className="truncate">{GRAPHIC_KIND_LABELS[kind].label}</span>
              </button>
              {onCreateKind && (
                <button
                  type="button"
                  disabled={creating}
                  title={`新建${GRAPHIC_KIND_LABELS[kind].label}`}
                  aria-label={`新建${GRAPHIC_KIND_LABELS[kind].label}`}
                  onClick={(event) => { event.stopPropagation(); onCreateKind(kind) }}
                  className="w-6 h-6 shrink-0 rounded flex items-center justify-center text-fg-muted opacity-60 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-surface-hover hover:text-fg-primary disabled:opacity-30 transition-opacity"
                >
                  <AppIcon name="add" size={14} />
                </button>
              )}
            </div>
          )
          if (kind === 'mindmap') {
            return (
              <section key={kind} className="min-h-0 overflow-hidden flex flex-col" style={{maxHeight:'48%', flexShrink:0}}>
                {sectionHeader}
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
              {sectionHeader}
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
