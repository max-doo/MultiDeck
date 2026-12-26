import { afterEach, expect, it, vi } from 'vitest'
import type { WorkbenchFileInfo, WorkbenchFileNode } from '../../../../shared/types/workbench'

vi.mock('../appStore', () => ({
  useAppStore: { getState: () => ({ models: [], productMode: 'workbench' }) }
}))

type WorkbenchModule = typeof import('../workbenchStore')
let wb: WorkbenchModule | undefined

afterEach(() => {
  wb?.disposeFilePaneStore('owner')
  wb?.disposeFilePaneStore('follower')
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(['follower-first', 'owner-first'] as const)('preserves the original write lease on an external rename (%s)', async (order) => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.stubGlobal('__multichatWorkbenchPaneRegistry', undefined)
  const root = `C:/rename-test-${order}`
  const disk = 'disk content'
  const dirty = 'owner unsaved content'
  const node = (path: string, size: number): WorkbenchFileNode => ({
    id: path, path, name: path, fullPath: `${root}/${path}`, isDirectory: false,
    extension: '.md', category: 'markdown', size, mtime: 100
  })
  const before = [node('old.md', 12), node('other.md', 20)]
  const after = [node('renamed.md', 12), node('other.md', 20)]
  const ok = <T>(data: T) => ({ success: true, data })
  const fileData = (content: string): WorkbenchFileInfo => ({ content, size: 12, mtime: 100, category: 'markdown' })
  let renamed = false
  const pendingReads: Array<() => void> = []
  const workbench = new Proxy({}, {
    get: (_, method: string) => {
      if (method.startsWith('on')) return () => () => undefined
      return async (...args: unknown[]) => {
        switch (method) {
          case 'activateWorkspaceOwner': return ok({ workspaceRoot: root })
          case 'getDefaultWorkspace': return ok({ path: root })
          case 'readTree': return ok(renamed ? after : before)
          case 'reconcileMindmaps': return ok({ deleted: 0, relinked: 0, relinks: [], pendingDeletions: [] })
          case 'readFile':
            if (args[1] === 'renamed.md') {
              return new Promise(resolve => pendingReads.push(() => resolve(ok(fileData(disk)))))
            }
            return ok(fileData(args[1] === 'old.md' ? disk : 'other content'))
          case 'getWorkspaceTags':
          case 'getWorkspaceLinks': return ok([])
          default: return { success: false, error: `fixture unsupported: ${method}` }
        }
      }
    }
  })
  vi.stubGlobal('window', {
    innerWidth: 1400,
    addEventListener: () => undefined,
    api: {
      workbench,
      storeGet: async () => null,
      storeSet: async () => undefined,
      storeDelete: async () => undefined
    }
  })
  wb = await import('../workbenchStore')
  const { getDocLease, normalizeDocKey } = await import('../workbenchDocLease')
  const owner = wb.getOrCreateFilePaneStore('owner')
  const follower = wb.getOrCreateFilePaneStore('follower')
  await Promise.all([owner.getState().initPaneWorkbench({ workspacePath: root }), follower.getState().initPaneWorkbench({ workspacePath: root })])
  for (const pane of [owner, follower]) {
    expect(await pane.getState().openFile('other.md', { forcePermanent: true })).toBe(true)
    expect(await pane.getState().openFile('old.md', { forcePermanent: true })).toBe(true)
  }
  owner.getState().updateActiveContent(dirty)
  expect(owner.getState().isDirty).toBe(true)
  expect(follower.getState()).toMatchObject({ activeFileReadOnly: true, activeFileLeaseOwner: 'owner', activeFileContent: dirty })

  renamed = true
  const ownerRefresh = owner.getState().handleExternalFsChanged(root)
  const followerRefresh = follower.getState().handleExternalFsChanged(root)
  try {
    // Both filesystem handlers have only mocked asynchronous IPC before readFile.
    // Drain microtasks without running the owner's pending auto-save timer.
    await vi.advanceTimersByTimeAsync(0)
    expect(pendingReads).toHaveLength(2)
    const [finishOwner, finishFollower] = pendingReads
    const [finishFirst, finishSecond] = order === 'follower-first'
      ? [finishFollower, finishOwner]
      : [finishOwner, finishFollower]
    finishFirst()
    await vi.advanceTimersByTimeAsync(0)
    finishSecond()
    await Promise.all([ownerRefresh, followerRefresh])

    expect(getDocLease(normalizeDocKey(root, 'renamed.md'))).toMatchObject({ ownerPaneId: 'owner', latestContent: dirty })
    expect(owner.getState()).toMatchObject({ activeFileReadOnly: false, isDirty: true, activeFileContent: dirty })
    expect(follower.getState()).toMatchObject({ activeFileReadOnly: true, activeFileLeaseOwner: 'owner', isDirty: false, activeFileContent: dirty })
    for (const pane of [owner, follower]) {
      expect(pane.getState().activeFilePath).toBe('renamed.md')
      expect(pane.getState().activeTabPath).toBe('renamed.md')
      expect(pane.getState().openTabs.map(tab => tab.path)).toEqual(['other.md', 'renamed.md'])
      expect(pane.getState().mruTabOrder).toEqual(['renamed.md', 'other.md'])
    }
  } finally {
    pendingReads.forEach(finish => finish())
    await Promise.all([ownerRefresh, followerRefresh])
  }
})
