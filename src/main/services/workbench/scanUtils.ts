import { isMultideckArtifactPath, isMultideckRootPath } from '../../../shared/utils/workbenchDefaultFolders'
import { listIgnoredPaths } from '../gitService'
import { createGitignoreMatcher } from '../gitignoreService'
import {
  createVisibilityClassifier,
  isHardHiddenPath,
  type WorkspaceVisibilityClassifier
} from '../workbenchVisibility'

export const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export function createScanLimiter(concurrency: number) {
  let active = 0
  const waiters: Array<() => void> = []
  const acquire = (): Promise<void> => {
    if (active < concurrency) {
      active++
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => waiters.push(resolve))
  }
  const release = (): void => {
    const next = waiters.shift()
    if (next) next()
    else active--
  }
  return async <T>(task: () => Promise<T>): Promise<T> => {
    await acquire()
    try {
      return await task()
    } finally {
      release()
    }
  }
}

export async function createWorkspaceVisibilityClassifier(
  safeRoot: string
): Promise<WorkspaceVisibilityClassifier> {
  const [ignoredPaths, gitignoreMatcher] = await Promise.all([
    listIgnoredPaths(safeRoot),
    createGitignoreMatcher(safeRoot)
  ])
  return createVisibilityClassifier(ignoredPaths, gitignoreMatcher)
}

/**
 * 索引/标签/双链/孤儿资源扫描专用的排除过滤器：
 * 跳过 Tier ①、Tier ② 隐藏项以及被 .gitignore 忽略的常规文件/目录，
 * 但保留 `.multideck` 根目录与用户产物目录（与既有口径一致）。
 */
export async function createIndexExcludeFilter(safeRoot: string) {
  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  return (relativePosix: string, name: string, isDirectory: boolean = false): boolean => {
    if (isMultideckArtifactPath(relativePosix) || isMultideckRootPath(relativePosix)) {
      return isHardHiddenPath(relativePosix, name)
    }
    const cls = classifier.classify(relativePosix, name, isDirectory)
    return cls.visibility !== 'visible' || cls.gitIgnored
  }
}
