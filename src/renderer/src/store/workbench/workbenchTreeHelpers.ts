import type { WorkbenchFileNode } from '../../../../shared/types/workbench'

// 收集树中所有相对路径（含目录），用于判断当前激活文件是否被外部删除/移走
export function collectTreePaths(nodes: WorkbenchFileNode[], out: Set<string>): Set<string> {
  for (const node of nodes) {
    out.add(node.path)
    if (node.children) collectTreePaths(node.children, out)
  }
  return out
}

/** 文件树已经带 size/mtime，直接当对账索引，主进程无需再扫盘。 */
export function collectFileIndex(nodes: WorkbenchFileNode[], out: Array<{ path: string; size?: number; mtime?: number }>): void {
  for (const node of nodes) {
    if (node.isHiddenItem) continue
    if (node.isDirectory) {
      if (node.children) collectFileIndex(node.children, out)
    } else {
      out.push({ path: node.path, size: node.size, mtime: node.mtime })
    }
  }
}

export function patchDirectoryChildren(
  nodes: WorkbenchFileNode[],
  targetPath: string,
  children: WorkbenchFileNode[],
  truncatedCount?: number
): WorkbenchFileNode[] {
  let changed = false
  const next = nodes.map((node) => {
    if (!node.isDirectory) return node
    if (node.path === targetPath) {
      changed = true
      return {
        ...node,
        children,
        lazyChildren: false,
        truncatedCount
      }
    }
    if (node.children && targetPath.startsWith(`${node.path}/`)) {
      const updatedChildren = patchDirectoryChildren(node.children, targetPath, children, truncatedCount)
      if (updatedChildren !== node.children) {
        changed = true
        return { ...node, children: updatedChildren }
      }
    }
    return node
  })
  return changed ? next : nodes
}

export function mergeExpandedLazyNodes(
  prevTree: WorkbenchFileNode[],
  nextTree: WorkbenchFileNode[],
  expandedFolderIds: ReadonlySet<string>
): { tree: WorkbenchFileNode[]; refreshPaths: string[] } {
  if (expandedFolderIds.size === 0) return { tree: nextTree, refreshPaths: [] }
  const prevDirs = new Map<string, WorkbenchFileNode>()
  const collectPrev = (nodes: WorkbenchFileNode[]): void => {
    for (const node of nodes) {
      if (!node.isDirectory) continue
      if (Array.isArray(node.children)) prevDirs.set(node.path, node)
      if (node.children) collectPrev(node.children)
    }
  }
  collectPrev(prevTree)

  const refreshPaths: string[] = []
  const apply = (nodes: WorkbenchFileNode[]): WorkbenchFileNode[] =>
    nodes.map((node) => {
      if (!node.isDirectory) return node
      if (node.lazyChildren && expandedFolderIds.has(node.id)) {
        refreshPaths.push(node.path)
        const prev = prevDirs.get(node.path)
        if (prev && Array.isArray(prev.children)) {
          return {
            ...node,
            lazyChildren: false,
            children: prev.children,
            truncatedCount: prev.truncatedCount
          }
        }
        return node
      }
      if (node.children && node.children.length > 0) {
        return { ...node, children: apply(node.children) }
      }
      return node
    })

  return { tree: apply(nextTree), refreshPaths }
}

export function findNode(nodes: WorkbenchFileNode[], target: string): WorkbenchFileNode | null {
  for (const node of nodes) {
    if (node.path === target) return node
    if (node.isDirectory && node.children) {
      const hit = findNode(node.children, target)
      if (hit) return hit
    }
  }
  return null
}

/** 路径是否命中待删除项（含被删目录下的子项） */
export function isDeletedPath(target: string, deletedPaths: readonly string[]): boolean {
  return deletedPaths.some(path => target === path || target.startsWith(`${path}/`))
}

/** 删除后接管编辑器的文件：先向后取同序位的幸存文件，没有则向前取 */
export function pickAdjacentFileInDirectory(
  flat: WorkbenchFileNode[],
  activePath: string,
  deletedPaths: readonly string[]
): string | null {
  const index = flat.findIndex(node => node.path === activePath)
  if (index < 0) return null
  const parentOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1)
  const parent = parentOf(activePath)
  const canOpen = (path: string): boolean =>
    parentOf(path) === parent && !isDeletedPath(path, deletedPaths)
  for (let i = index + 1; i < flat.length; i++) {
    if (canOpen(flat[i].path)) return flat[i].path
  }
  for (let i = index - 1; i >= 0; i--) {
    if (canOpen(flat[i].path)) return flat[i].path
  }
  return null
}

/** 从树中移除指定路径；无命中时返回原引用，避免整棵树被重建触发全量重渲染 */
export function removeTreePaths(nodes: WorkbenchFileNode[], deletedPaths: readonly string[]): WorkbenchFileNode[] {
  let changed = false
  const next: WorkbenchFileNode[] = []
  for (const node of nodes) {
    if (isDeletedPath(node.path, deletedPaths)) {
      changed = true
      continue
    }
    if (!node.children) {
      next.push(node)
      continue
    }
    const children = removeTreePaths(node.children, deletedPaths)
    if (children === node.children) {
      next.push(node)
    } else {
      changed = true
      next.push({ ...node, children })
    }
  }
  return changed ? next : nodes
}

export function remapPathPrefix(target: string, oldPrefix: string, newPrefix: string): string {
  if (target === oldPrefix) return newPrefix
  if (target.startsWith(`${oldPrefix}/`)) return newPrefix + target.slice(oldPrefix.length)
  return target
}

export function isUnderAnyPath(target: string, prefixes: string[]): boolean {
  return prefixes.some((p) => target === p || target.startsWith(`${p}/`))
}

/**
 * 编辑器跟随外部改名：没有导图的文档不会出现在对账结果里，
 * 用同一套“大小 + mtime”判据在内存里补一次。
 * 两层守卫：① 命中路径必须是本次扫描新出现的（在旧树同路径无节点）——
 * 一直存在于别处的同指纹文件不是改名目标，且批量生成/脚手架产物常共享
 * size+mtime，不排掉会把唯一命中污染成多义而放弃；② 多义时优先同目录
 * （外部重命名绝大多数发生在原目录内），同目录唯一即采信，否则放弃。
 */
export function findRenamedNode(
  previous: WorkbenchFileNode[],
  next: WorkbenchFileNode[],
  activePath: string
): string | null {
  const before = findNode(previous, activePath)
  if (!before || before.isDirectory) return null
  const previousPaths = collectTreePaths(previous, new Set<string>())
  const matches: Array<{ path: string; sameDirectory: boolean }> = []
  const activeDir = activePath.includes('/') ? activePath.slice(0, activePath.lastIndexOf('/')) : ''
  const walk = (nodes: WorkbenchFileNode[]): void => {
    for (const node of nodes) {
      if (node.isDirectory) {
        if (node.children) walk(node.children)
        continue
      }
      if (node.path === activePath) continue
      if (node.size !== before.size || node.mtime !== before.mtime) continue
      if (node.extension !== before.extension) continue
      // 旧树同路径已有节点的文件一直在原处，与本次消失事件无关
      if (previousPaths.has(node.path)) continue
      const dir = node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : ''
      matches.push({ path: node.path, sameDirectory: dir === activeDir })
    }
  }
  walk(next)
  if (matches.length === 1) return matches[0].path
  if (matches.length === 0) return null
  const sameDir = matches.filter((m) => m.sameDirectory)
  return sameDir.length === 1 ? sameDir[0].path : null
}
