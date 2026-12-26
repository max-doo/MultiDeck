import { describe, expect, it } from 'vitest'
import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import { WORKBENCH_NEW_TAB_PREFIX, type WorkbenchTabItem } from './workbenchPureHelpers'
import { dedupeTabsByPath, pickFallbackTabPath, syncTabsOnOpen } from './workbenchTabHelpers'
import {
  collectFileIndex, collectTreePaths, findRenamedNode, mergeExpandedLazyNodes,
  patchDirectoryChildren, pickAdjacentFileInDirectory, remapPathPrefix, removeTreePaths
} from './workbenchTreeHelpers'

function file(path: string, opts: Partial<WorkbenchFileNode> = {}): WorkbenchFileNode {
  return {
    id: path, name: path.split('/').at(-1)!, path, fullPath: '/repo/' + path,
    isDirectory: false, extension: '.md', size: 10, mtime: 1, ...opts
  }
}

function tab(path: string, isPinned = false, isPreview = false): WorkbenchTabItem {
  return { path, isPinned, isPreview }
}

describe('workbench tab helpers', () => {
  it('replaces a blank tab in place, preserves pinned order and updates MRU', () => {
    const blank = WORKBENCH_NEW_TAB_PREFIX + '1'
    const original = [tab('pinned.md', true), tab('old.md'), tab(blank)]
    const result = syncTabsOnOpen(original, [blank, 'old.md'], 'old.md', blank, 'source', 'new.md')
    expect(result.openTabs.map(t => t.path)).toEqual(['pinned.md', 'old.md', 'new.md'])
    expect(result.openTabs[1].editorMode).toBe('source')
    expect(result.mruTabOrder).toEqual(['new.md', 'old.md'])
    expect(original[2].path).toBe(blank)
    expect(original[1].editorMode).toBeUndefined()
  })

  it('deduplicates stably and keeps fallback selection in the surviving tabs', () => {
    const original = [tab('a.md'), tab('b.md', true), tab('a.md', false, true)]
    const deduped = dedupeTabsByPath(original)
    expect(deduped).toEqual([tab('b.md', true), tab('a.md')])
    expect(dedupeTabsByPath(deduped)).toEqual(deduped)
    expect(pickFallbackTabPath(deduped, ['deleted.md', 'a.md'], 0)).toBe('a.md')
    expect(pickFallbackTabPath(deduped, [], 10)).toBe('a.md')
    expect(pickFallbackTabPath([], [])).toBeNull()
  })
})

describe('workbench tree helpers', () => {
  it('patches and preserves expanded lazy directory snapshots while retaining unaffected references', () => {
    const child = file('dir/a.md')
    const lazyDir = file('dir', { isDirectory: true, lazyChildren: true })
    const unmodified = file('b.md')
    const original = [lazyDir, unmodified]
    const patched = patchDirectoryChildren(original, 'dir', [child], 2)
    expect(patched[0]).toMatchObject({ children: [child], lazyChildren: false, truncatedCount: 2 })
    expect(patched[1]).toBe(unmodified)
    expect(original[0].lazyChildren).toBe(true)
    expect(patchDirectoryChildren(original, 'missing', [])).toBe(original)
    const merged = mergeExpandedLazyNodes(patched, original, new Set(['dir']))
    expect(merged.refreshPaths).toEqual(['dir'])
    expect(merged.tree[0].children).toBe(patched[0].children)
    expect(mergeExpandedLazyNodes(patched, original, new Set()).tree).toBe(original)
  })

  it('collects paths and indices, and removes descendants idempotently', () => {
    const visible = file('dir/a.md')
    const hidden = file('dir/.hidden.md', { isHiddenItem: true })
    const dir = file('dir', { isDirectory: true, children: [visible, hidden] })
    const sibling = file('dir2/b.md')
    const original = [dir, sibling]
    expect([...collectTreePaths(original, new Set())]).toEqual(['dir', visible.path, hidden.path, sibling.path])
    const index: Array<{ path: string; size?: number; mtime?: number }> = []
    collectFileIndex(original, index)
    expect(index.map(entry => entry.path)).toEqual([visible.path, sibling.path])
    const removed = removeTreePaths(original, ['dir'])
    expect(removed).toEqual([sibling])
    expect(removeTreePaths(removed, ['dir'])).toBe(removed)
    expect(remapPathPrefix(visible.path, 'dir', 'renamed')).toBe('renamed/a.md')
    expect(remapPathPrefix(sibling.path, 'dir', 'renamed')).toBe(sibling.path)
    expect(pickAdjacentFileInDirectory([visible, hidden, sibling], visible.path, [visible.path])).toBe(hidden.path)
    expect(pickAdjacentFileInDirectory([visible, hidden, sibling], visible.path, [visible.path, hidden.path])).toBeNull()
  })

  it('matches external renames by fingerprint only for new paths, preferring a unique same-directory candidate', () => {
    const previous = [file('dir/old.md'), file('existing.md')]
    const renamed = file('dir/renamed.md')
    const other = file('elsewhere.md')
    expect(findRenamedNode(previous, [previous[1], renamed, other], 'dir/old.md')).toBe(renamed.path)
    expect(findRenamedNode(previous, [previous[1], renamed, file('dir/ambiguous.md')], 'dir/old.md')).toBeNull()
    expect(findRenamedNode(previous, [previous[1]], 'dir/old.md')).toBeNull()
    expect(findRenamedNode(previous, [renamed], 'missing.md')).toBeNull()
  })
})
