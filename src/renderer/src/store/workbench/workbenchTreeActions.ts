import type { StoreApi } from 'zustand'
import type { WorkbenchStore, WorkbenchStoreState, WorkbenchStoreActions } from './workbenchTypes'
import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import type { WorkbenchSortPreference } from './workbenchPureHelpers'
import { persistShowHiddenFiles } from './workbenchPersistence'
import { findNode, patchDirectoryChildren } from './workbenchTreeHelpers'

type TreeActions = Pick<WorkbenchStoreActions,
  | 'toggleShowHiddenFiles'
  | 'loadDirectoryChildren'
  | 'toggleFolder'
  | 'expandAllFolders'
  | 'collapseAllFolders'
  | 'expandAncestorsOf'
  | 'loadWorkspaceTags'
  | 'loadWorkspaceLinks'
  | 'setFileSort'
>

export function createTreeActions(
  set: StoreApi<WorkbenchStore>['setState'],
  get: StoreApi<WorkbenchStore>['getState'],
  propagateRepoPatch: (patch: Partial<WorkbenchStoreState>) => void,
  storeSetPref: (key: string, value: unknown) => Promise<unknown>
): TreeActions {
  return {
    toggleShowHiddenFiles: async () => {
      const { workspacePath, showHiddenFiles } = get()
      if (!workspacePath) return
      const next = !showHiddenFiles
      persistShowHiddenFiles(workspacePath, next)
      propagateRepoPatch({ showHiddenFiles: next })
      await get().loadFileTree({ skipGitStatus: true })
    },

    loadDirectoryChildren: async (relativePath: string) => {
      const { workspacePath, loadingDirectoryPaths, showHiddenFiles } = get()
      if (!workspacePath || !relativePath) return
      if (loadingDirectoryPaths.has(relativePath)) return
      const nextLoading = new Set(loadingDirectoryPaths)
      nextLoading.add(relativePath)
      set({ loadingDirectoryPaths: nextLoading })
      try {
        const res = await window.api.workbench.readDirectory(workspacePath, relativePath, {
          includeHidden: showHiddenFiles
        })
        if (get().workspacePath !== workspacePath) return
        if (res.success && res.data) {
          const patched = patchDirectoryChildren(
            get().fileTree,
            relativePath,
            res.data.children,
            res.data.truncatedCount
          )
          propagateRepoPatch({ fileTree: patched })
        }
      } finally {
        const latest = new Set(get().loadingDirectoryPaths)
        if (latest.delete(relativePath)) {
          set({ loadingDirectoryPaths: latest })
        }
      }
    },

    toggleFolder: (folderId: string) => {
      const next = new Set(get().expandedFolderIds)
      const wasExpanded = next.has(folderId)
      if (wasExpanded) {
        next.delete(folderId)
      } else {
        next.add(folderId)
      }
      set({ expandedFolderIds: next })
      if (!wasExpanded) {
        const target = findNode(get().fileTree, folderId)
        if (target?.isDirectory && target.lazyChildren) {
          void get().loadDirectoryChildren(target.path)
        }
      }
    },

    expandAllFolders: () => {
      const all = new Set<string>()
      const collect = (nodes: WorkbenchFileNode[]) => {
        for (const node of nodes) {
          if (node.isDirectory && !node.isHiddenItem && !node.lazyChildren) {
            all.add(node.id)
            if (node.children) collect(node.children)
          }
        }
      }
      collect(get().fileTree)
      set({ expandedFolderIds: all })
    },

    collapseAllFolders: () => {
      set({ expandedFolderIds: new Set<string>() })
    },

    expandAncestorsOf: (relativePath: string) => {
      const next = new Set(get().expandedFolderIds)
      const tree = get().fileTree
      const lazyToLoad: string[] = []
      let p: string | null = relativePath
      while (p) {
        const idx = p.lastIndexOf('/')
        p = idx === -1 ? null : p.slice(0, idx)
        if (p) {
          next.add(p)
          const node = findNode(tree, p)
          if (node?.isDirectory && node.lazyChildren) {
            lazyToLoad.push(node.path)
          }
        }
      }
      set({ expandedFolderIds: next })
      for (const dirPath of lazyToLoad) {
        void get().loadDirectoryChildren(dirPath)
      }
    },

    loadWorkspaceTags: async () => {
      const { workspacePath } = get()
      if (!workspacePath) {
        propagateRepoPatch({ workspaceTags: [] })
        return
      }
      try {
        const res = await window.api.workbench.getWorkspaceTags(workspacePath)
        if (res.success && res.data) {
          propagateRepoPatch({ workspaceTags: res.data })
        }
      } catch (err) {
        console.error('[workbenchStore] loadWorkspaceTags failed:', err)
      }
    },

    loadWorkspaceLinks: async () => {
      const { workspacePath } = get()
      if (!workspacePath) {
        propagateRepoPatch({ workspaceLinks: [] })
        return
      }
      try {
        const res = await window.api.workbench.getWorkspaceLinks(workspacePath)
        if (res.success && res.data && get().workspacePath === workspacePath) {
          propagateRepoPatch({ workspaceLinks: res.data })
        }
      } catch (err) {
        console.error('[workbenchStore] loadWorkspaceLinks failed:', err)
      }
    },

    setFileSort: (pref: WorkbenchSortPreference) => {
      set({ fileSort: pref })
      void storeSetPref('workbench_fileSort', pref)
    },
  }
}
