import { isNewTabPath, orderPinnedTabs, type WorkbenchTabItem, type WorkbenchTabInsertTarget, type EditorMode } from './workbenchPureHelpers'

export function syncTabsOnOpen(
  tabs: WorkbenchTabItem[],
  mru: string[],
  prevActiveFilePath: string | null,
  prevActiveTabPath: string | null,
  prevEditorMode: EditorMode,
  nextPath: string,
  options?: {
    preview?: boolean
    forcePermanent?: boolean
    insertTarget?: WorkbenchTabInsertTarget
  }
): { openTabs: WorkbenchTabItem[]; mruTabOrder: string[]; restoredEditorMode?: EditorMode } {
  let nextTabs = tabs.map((t) =>
    prevActiveFilePath && t.path === prevActiveFilePath ? { ...t, editorMode: prevEditorMode } : t
  )
  let nextMru = [...mru]
  const existingIdx = nextTabs.findIndex((t) => t.path === nextPath)
  let restoredEditorMode: EditorMode | undefined
  const insertTarget = options?.insertTarget

  const replaceTargetIdx =
    insertTarget?.kind === 'replace' && isNewTabPath(insertTarget.path)
      ? nextTabs.findIndex((t) => t.path === insertTarget.path && !t.isPinned)
      : -1

  const outgoingNewTabIdx =
    replaceTargetIdx !== -1
      ? replaceTargetIdx
      : prevActiveTabPath && isNewTabPath(prevActiveTabPath)
        ? nextTabs.findIndex((t) => t.path === prevActiveTabPath && !t.isPinned)
        : -1

  if (existingIdx !== -1) {
    const existing = nextTabs[existingIdx]
    restoredEditorMode = existing.editorMode
    if (options?.forcePermanent && existing.isPreview) {
      nextTabs = nextTabs.map((t, i) => (i === existingIdx ? { ...t, isPreview: false } : t))
    }
    if (outgoingNewTabIdx !== -1) {
      const droppedPath = nextTabs[outgoingNewTabIdx].path
      nextTabs = nextTabs.filter((_, i) => i !== outgoingNewTabIdx)
      nextMru = nextMru.filter((p) => p !== droppedPath)
    }
  } else if (outgoingNewTabIdx !== -1 && (!insertTarget || insertTarget.kind === 'replace' || insertTarget.kind === 'append')) {
    // 若当前停留在空白“新标签页”或拖入“新标签页”槽位，打开或新建文件时就地替换该标签
    const droppedPath = nextTabs[outgoingNewTabIdx].path
    const replacement: WorkbenchTabItem = {
      path: nextPath,
      isPinned: false,
      isPreview: !options?.forcePermanent && Boolean(options?.preview)
    }
    nextTabs = nextTabs.map((t, i) => (i === outgoingNewTabIdx ? replacement : t))
    nextMru = nextMru.filter((p) => p !== droppedPath)
  } else if (!insertTarget && options?.preview) {
    const previewIdx = nextTabs.findIndex((t) => t.isPreview && !t.isPinned)
    const fresh: WorkbenchTabItem = { path: nextPath, isPinned: false, isPreview: true }
    if (previewIdx !== -1) {
      nextTabs = nextTabs.map((t, i) => (i === previewIdx ? fresh : t))
    } else {
      nextTabs = orderPinnedTabs([...nextTabs, fresh])
    }
  } else {
    if (outgoingNewTabIdx !== -1) {
      const droppedPath = nextTabs[outgoingNewTabIdx].path
      nextTabs = nextTabs.filter((_, i) => i !== outgoingNewTabIdx)
      nextMru = nextMru.filter((p) => p !== droppedPath)
    }
    nextTabs = orderPinnedTabs([
      ...nextTabs,
      { path: nextPath, isPinned: false, isPreview: false }
    ])
  }

  // 根据拖拽落位调整普通标签顺序（固定标签维持固定区位置）
  if (insertTarget && insertTarget.kind !== 'replace') {
    const targetTab = nextTabs.find((t) => t.path === nextPath)
    if (targetTab && !targetTab.isPinned) {
      if (insertTarget.kind === 'append') {
        nextTabs = orderPinnedTabs([
          ...nextTabs.filter((t) => t.path !== nextPath),
          targetTab
        ])
      } else if (insertTarget.path !== nextPath) {
        const withoutTarget = nextTabs.filter((t) => t.path !== nextPath)
        const anchorIdx = withoutTarget.findIndex((t) => t.path === insertTarget.path)
        if (anchorIdx !== -1) {
          const anchor = withoutTarget[anchorIdx]
          const insertIdx = anchor.isPinned
            ? withoutTarget.filter((t) => t.isPinned).length
            : insertTarget.kind === 'before'
              ? anchorIdx
              : anchorIdx + 1
          const reordered = [...withoutTarget]
          reordered.splice(insertIdx, 0, targetTab)
          nextTabs = orderPinnedTabs(reordered)
        }
      }
    }
  }

  nextMru = [nextPath, ...nextMru.filter((p) => p !== nextPath)]
  return { openTabs: nextTabs, mruTabOrder: nextMru, restoredEditorMode }
}

export function dedupeTabsByPath(tabs: WorkbenchTabItem[]): WorkbenchTabItem[] {
  const seen = new Set<string>()
  const out: WorkbenchTabItem[] = []
  for (const t of tabs) {
    if (seen.has(t.path)) continue
    seen.add(t.path)
    out.push(t)
  }
  return orderPinnedTabs(out)
}

export function pickFallbackTabPath(tabs: WorkbenchTabItem[], mru: string[], closedIdx?: number): string | null {
  const validSet = new Set(tabs.map((t) => t.path))
  for (const p of mru) {
    if (validSet.has(p)) return p
  }
  if (tabs.length === 0) return null
  if (typeof closedIdx === 'number' && closedIdx >= 0) {
    return tabs[Math.min(closedIdx, tabs.length - 1)]?.path ?? null
  }
  return tabs[0]?.path ?? null
}
