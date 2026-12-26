import path from 'path'
import {
  realpath,
  stat,
  readdir,
  readFile as fsReadFile
} from 'fs/promises'
import {
  type WorkbenchSearchResult,
  type WorkspaceTagInfo,
  type WorkspaceLinkEntry,
  MARKDOWN_EXTENSIONS,
  TEXT_EXTENSIONS,
  CODE_EXTENSIONS
} from '../../../shared/types/workbench'
import {
  parseTagSearchQuery,
  matchTag,
  extractFrontmatterTags,
  extractInlineTags
} from '../../../shared/utils/workbenchTags'
import { extractWikiLinkTargets } from '../../../shared/utils/workbenchWikiLinks'
import { assertSafePath, normalizeWatchKey, toPosixRelativePath } from './workspacePaths'
import {
  createIndexExcludeFilter,
  createScanLimiter,
  createWorkspaceVisibilityClassifier
} from './scanUtils'

const SEARCHABLE_EXTENSIONS = new Set([
  ...MARKDOWN_EXTENSIONS,
  ...TEXT_EXTENSIONS,
  ...CODE_EXTENSIONS
])
const MAX_SEARCH_FILE_SIZE = 2 * 1024 * 1024
const MAX_SEARCH_RESULTS = 100
const MAX_SEARCH_TIME_MS = 1500

interface WorkspaceTagCacheEntry {
  fileTagsByPath: Map<string, Set<string>>
  tagCounts: Map<string, number>
}

const workspaceTagCache = new Map<string, WorkspaceTagCacheEntry>()
const searchGenerations = new Map<string, number>()

export function clearWorkspaceTagCache(workspaceRoot: string): void {
  if (!workspaceRoot) return
  workspaceTagCache.delete(normalizeWatchKey(workspaceRoot))
}

function extractMarkdownTagSet(fileContent: string): Set<string> {
  const fileTags = new Set<string>()
  const fm = extractFrontmatterTags(fileContent)
  for (const t of fm.tags) {
    fileTags.add(t)
  }
  const inlines = extractInlineTags(fileContent)
  for (const item of inlines) {
    fileTags.add(item.tag)
  }
  return fileTags
}

function sortWorkspaceTags(tagCounts: Map<string, number>): WorkspaceTagInfo[] {
  const result: WorkspaceTagInfo[] = []
  for (const [tag, count] of tagCounts.entries()) {
    if (count > 0) result.push({ tag, count })
  }
  result.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
  return result
}

export async function getWorkspaceTags(workspaceRoot: string): Promise<WorkspaceTagInfo[]> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(16)
  const fileTagsByPath = new Map<string, Set<string>>()
  const tagCounts = new Map<string, number>()
  const startTime = Date.now()
  const MAX_SCAN_TIME_MS = 3000

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  async function scanDir(currentDir: string, ancestors: ReadonlySet<string>): Promise<void> {
    if (Date.now() - startTime > MAX_SCAN_TIME_MS) return
    const entries = await withScanSlot(
      () => readdir(currentDir, { withFileTypes: true })
    ).catch(() => null)
    if (!entries) return

    await Promise.all(entries.map(async (entry) => {
      if (Date.now() - startTime > MAX_SCAN_TIME_MS) return
      const fullEntryPath = path.join(currentDir, entry.name)
      if (isFiltered(toPosixRelativePath(safeRoot, fullEntryPath), entry.name, entry.isDirectory())) return

      try {
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return
        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        if (entry.isSymbolicLink() && isFiltered(relPosix, entry.name, isDirectory)) return

        if (isDirectory) {
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          await scanDir(entryPath, nextAncestors)
        } else {
          const ext = path.extname(entry.name).toLowerCase()
          if (!MARKDOWN_EXTENSIONS.has(ext) || entryStat.size > MAX_SEARCH_FILE_SIZE) {
            return
          }
          if (Date.now() - startTime > MAX_SCAN_TIME_MS) return

          const fileContent = await withScanSlot(() => fsReadFile(entryPath, 'utf-8'))
          const fileTags = extractMarkdownTagSet(fileContent)
          if (fileTags.size > 0) {
            fileTagsByPath.set(relPosix, fileTags)
            for (const tag of fileTags) {
              tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1)
            }
          }
        }
      } catch {
        // 忽略无法访问或失效条目
      }
    }))
  }

  await scanDir(safeRoot, new Set([rootCmp]))
  workspaceTagCache.set(normalizeWatchKey(workspaceRoot), { fileTagsByPath, tagCounts })
  return sortWorkspaceTags(tagCounts)
}

export async function extractFileTags(
  workspaceRoot: string,
  relativePath: string,
  content?: string
): Promise<WorkspaceTagInfo[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cache = workspaceTagCache.get(wsKey)
  if (!cache) {
    return getWorkspaceTags(workspaceRoot)
  }

  const normalizedRel = relativePath.split('\\').join('/').replace(/^\/+/, '')
  let fileContent: string
  if (typeof content === 'string') {
    fileContent = content
  } else {
    const safePath = await assertSafePath(workspaceRoot, normalizedRel)
    const info = await stat(safePath)
    if (!info.isFile() || info.size > MAX_SEARCH_FILE_SIZE) {
      return sortWorkspaceTags(cache.tagCounts)
    }
    fileContent = await fsReadFile(safePath, 'utf-8')
  }

  const nextTags = extractMarkdownTagSet(fileContent)
  const prevTags = cache.fileTagsByPath.get(normalizedRel)
  if (prevTags) {
    for (const tag of prevTags) {
      if (!nextTags.has(tag)) {
        const nextCount = (cache.tagCounts.get(tag) || 0) - 1
        if (nextCount > 0) cache.tagCounts.set(tag, nextCount)
        else cache.tagCounts.delete(tag)
      }
    }
  }
  for (const tag of nextTags) {
    if (!prevTags || !prevTags.has(tag)) {
      cache.tagCounts.set(tag, (cache.tagCounts.get(tag) || 0) + 1)
    }
  }
  if (nextTags.size > 0) {
    cache.fileTagsByPath.set(normalizedRel, nextTags)
  } else {
    cache.fileTagsByPath.delete(normalizedRel)
  }

  return sortWorkspaceTags(cache.tagCounts)
}

/**
 * 工作区双链快照缓存：每个 Markdown 文件抽取出的 [[target]] 原始目标串。
 * 解析成具体路径由渲染层用文件树按统一的最短路径语义完成，主进程只存原始串。
 * 自身写盘走 extractFileLinks 增量更新；其余写盘路径（导图后台生成、外部编辑器、
 * 重命名/删除）由 watcher 事件驱动的逐路径索引覆盖。
 * 扫描与逐路径索引经按工作区的串行队列执行，否则首扫进行中到达的事件会被丢弃，
 * 被改文件会以旧内容进缓存且之后无事件修复。
 */
const workspaceLinkCache = new Map<string, Map<string, string[]>>()
const workspaceLinkScanChains = new Map<string, Promise<void>>()

function enqueueWorkspaceLinkScan<T>(workspaceRoot: string, job: () => Promise<T>): Promise<T> {
  const key = normalizeWatchKey(workspaceRoot)
  const previous = workspaceLinkScanChains.get(key) ?? Promise.resolve()
  const run = previous.then(job, job)
  workspaceLinkScanChains.set(
    key,
    run.then(
      () => undefined,
      () => undefined
    )
  )
  return run
}

export function clearWorkspaceLinkCache(workspaceRoot: string): void {
  if (!workspaceRoot) return
  workspaceLinkCache.delete(normalizeWatchKey(workspaceRoot))
}

/**
 * watcher 事件驱动的双链快照增量索引：
 * - Markdown 文件事件：按路径重读重抽（已删除/不可读则移除条目）；
 * - 其他文件事件：确实是文件的跳过；不存在或是目录时视为目录级改动
 *   （Windows 上目录重命名不保证子文件事件逐个到达），整表作废退化为全量重扫。
 * - gitignore 过滤目录内的 Markdown 不入索引，否则会产生文件树无法解析的幻影反链；
 *   目录级整表作废无此问题（全量重扫自带过滤口径）。
 * 缓存尚未建立时不动：首次读取本来就是全量扫描。
 */
async function updateWorkspaceLinkCachePaths(workspaceRoot: string, changedPaths: string[]): Promise<void> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cache = workspaceLinkCache.get(wsKey)
  if (!cache) return
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  for (const changed of changedPaths) {
    const relPosix = changed.split('\\').join('/').replace(/^\/+/, '')
    if (!relPosix) continue
    if (relPosix.toLowerCase() === '.gitignore') {
      workspaceLinkCache.delete(wsKey)
      return
    }
    const ext = path.extname(relPosix).toLowerCase()
    const isMarkdown = MARKDOWN_EXTENSIONS.has(ext)
    if (isFiltered(relPosix, relPosix.split('/').pop() || relPosix, false)) {
      // 过滤目录内的 md 变化可能命中缓存残留键；清掉比留着幻影数据强
      if (isMarkdown) cache.delete(relPosix)
      continue
    }
    // 非 Markdown 事件：确认是现存文件才与双链无关可跳过；
    // 不存在或是目录时视为目录级改动（目录重命名/删除不保证子文件事件逐个到达，
    // 且目录名可能带点导致 extname 非空），整表作废退化为全量重扫。
    if (!isMarkdown) {
      let isRegularFile = false
      try {
        const safePath = await assertSafePath(workspaceRoot, relPosix)
        isRegularFile = (await stat(safePath)).isFile()
      } catch {
        // 路径已不存在：已删除的文件同样走到这里，代价是一次保守的重扫
      }
      if (isRegularFile) continue
      workspaceLinkCache.delete(wsKey)
      return
    }
    let isFile = false
    try {
      const safePath = await assertSafePath(workspaceRoot, relPosix)
      const info = await stat(safePath)
      isFile = info.isFile()
      if (!isFile || info.size > MAX_SEARCH_FILE_SIZE) {
        cache.delete(relPosix)
        continue
      }
      const fileContent = await fsReadFile(safePath, 'utf-8')
      cache.set(relPosix, extractWikiLinkTargets(fileContent))
    } catch {
      cache.delete(relPosix)
    }
  }
}

function sortWorkspaceLinkEntries(entries: Map<string, string[]>): WorkspaceLinkEntry[] {
  return [...entries.entries()]
    .map(([entryPath, targets]) => ({ path: entryPath, targets }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export async function getWorkspaceLinks(workspaceRoot: string): Promise<WorkspaceLinkEntry[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cached = workspaceLinkCache.get(wsKey)
  if (cached) {
    return sortWorkspaceLinkEntries(cached)
  }
  // 扫描进串行队列：进行中到达的 watcher 事件排在扫描之后执行，不会丢失。
  // 并发调用在入队后重查缓存，避免同一路径并发多次全扫。
  return enqueueWorkspaceLinkScan(workspaceRoot, async () => {
    const recheck = workspaceLinkCache.get(wsKey)
    if (recheck) {
      return sortWorkspaceLinkEntries(recheck)
    }
    return scanWorkspaceLinks(workspaceRoot, wsKey)
  })
}

async function scanWorkspaceLinks(workspaceRoot: string, wsKey: string): Promise<WorkspaceLinkEntry[]> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(16)
  const fileTargetsByPath = new Map<string, string[]>()
  const startTime = Date.now()
  const MAX_SCAN_TIME_MS = 8000
  let scanTruncated = false

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  async function scanDir(currentDir: string, ancestors: ReadonlySet<string>): Promise<void> {
    if (Date.now() - startTime > MAX_SCAN_TIME_MS) {
      scanTruncated = true
      return
    }
    const entries = await withScanSlot(
      () => readdir(currentDir, { withFileTypes: true })
    ).catch(() => null)
    if (!entries) return

    await Promise.all(entries.map(async (entry) => {
      if (Date.now() - startTime > MAX_SCAN_TIME_MS) {
        scanTruncated = true
        return
      }
      const fullEntryPath = path.join(currentDir, entry.name)
      if (isFiltered(toPosixRelativePath(safeRoot, fullEntryPath), entry.name, entry.isDirectory())) return

      try {
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return
        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        if (entry.isSymbolicLink() && isFiltered(relPosix, entry.name, isDirectory)) return

        if (isDirectory) {
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          await scanDir(entryPath, nextAncestors)
        } else {
          const ext = path.extname(entry.name).toLowerCase()
          if (!MARKDOWN_EXTENSIONS.has(ext) || entryStat.size > MAX_SEARCH_FILE_SIZE) {
            return
          }
          if (Date.now() - startTime > MAX_SCAN_TIME_MS) {
            scanTruncated = true
            return
          }
          const fileContent = await withScanSlot(() => fsReadFile(entryPath, 'utf-8'))
          fileTargetsByPath.set(relPosix, extractWikiLinkTargets(fileContent))
        }
      } catch {
        // 忽略无法访问或失效条目
      }
    }))
  }

  await scanDir(safeRoot, new Set([rootCmp]))
  // 截断扫描的结果不完整：反链缺失是用户可见的错误，不能当权威缓存。
  // 返回本次部分结果供界面先渲染，但缓存只在完整扫描时建立，
  // 下次读取重扫直至收敛；watcher 的逐路径索引也不依赖它存在。
  if (!scanTruncated) {
    workspaceLinkCache.set(wsKey, fileTargetsByPath)
  }
  return sortWorkspaceLinkEntries(fileTargetsByPath)
}

/**
 * 保存后增量更新单个文件的双链快照，避免自动保存触发全量扫盘。
 * 无缓存时回退为全量扫描建立缓存。
 */
export async function extractFileLinks(
  workspaceRoot: string,
  relativePath: string,
  content?: string
): Promise<WorkspaceLinkEntry[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const cache = workspaceLinkCache.get(wsKey)
  if (!cache) {
    return getWorkspaceLinks(workspaceRoot)
  }

  const normalizedRel = relativePath.split('\\').join('/').replace(/^\/+/, '')
  return enqueueWorkspaceLinkScan(workspaceRoot, async () => {
    const current = workspaceLinkCache.get(wsKey)
    if (!current) {
      return scanWorkspaceLinks(workspaceRoot, wsKey)
    }
    let fileContent: string
    if (typeof content === 'string') {
      fileContent = content
    } else {
      const safePath = await assertSafePath(workspaceRoot, normalizedRel)
      const info = await stat(safePath)
      if (!info.isFile() || info.size > MAX_SEARCH_FILE_SIZE) {
        return sortWorkspaceLinkEntries(current)
      }
      fileContent = await fsReadFile(safePath, 'utf-8')
    }

    current.set(normalizedRel, extractWikiLinkTargets(fileContent))
    return sortWorkspaceLinkEntries(current)
  })
}

/**
 * 工作区全文与标签搜索
 * - 支持标签语法检索：`tag:#xxx`、`tag:xxx`、`#xxx`，自动支持父子层级嵌套继承匹配（如 parent 命中 parent/child）
 * - 文件名/路径匹配覆盖所有类型文件（含 pdf/docx/xlsx 等二进制），内容检索限 .md/.txt/代码类且大小 < 2MB 的文件
 * - 逐行匹配，截取前后各 30 个字符作为上下文预览
 * - 最多返回 100 条匹配结果，文件名匹配优先排在内容匹配之前
 * - 目录遍历与文件名匹配不受时间截断影响（纯字符串比对开销小）；内容读取超过 1500ms 主动截断让渡；同工作区新搜索到达时取消前序扫描
 */
export async function search(workspaceRoot: string, query: string): Promise<WorkbenchSearchResult[]> {
  const wsKey = normalizeWatchKey(workspaceRoot)
  const gen = (searchGenerations.get(wsKey) ?? 0) + 1
  searchGenerations.set(wsKey, gen)

  const trimmed = query.trim()
  if (!trimmed) {
    return []
  }

  const safeRoot = await assertSafePath(workspaceRoot, '')
  if (searchGenerations.get(wsKey) !== gen) return []
  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  if (searchGenerations.get(wsKey) !== gen) return []

  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(16)
  const startTime = Date.now()
  const lowerQuery = trimmed.toLowerCase()
  const tagQueryInfo = parseTagSearchQuery(trimmed)
  const results: WorkbenchSearchResult[] = []
  const filenameResults: WorkbenchSearchResult[] = []
  const gitIgnoredBudget = { remaining: 2000 }

  // 被取消时一切立即停止；内容扫描额外受结果数与时间预算约束，文件名匹配不受此限
  const isCancelled = (): boolean => searchGenerations.get(wsKey) !== gen
  const isContentStopped = (): boolean =>
    searchGenerations.get(wsKey) !== gen ||
    results.length + filenameResults.length >= MAX_SEARCH_RESULTS ||
    Date.now() - startTime > MAX_SEARCH_TIME_MS

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  async function searchDir(
    currentDir: string,
    ancestors: ReadonlySet<string>,
    ctx: { parentGitIgnored: boolean; ignoredDepth: number }
  ): Promise<void> {
    if (isCancelled()) return

    const entries = await withScanSlot(
      () => readdir(currentDir, { withFileTypes: true })
    ).catch(() => null)
    if (!entries || isCancelled()) return

    if (currentDir !== safeRoot) {
      const hasPyvenvCfg = entries.some(
        (entry) => !entry.isDirectory() && entry.name.toLowerCase() === 'pyvenv.cfg'
      )
      if (hasPyvenvCfg) return
      if (ctx.parentGitIgnored) {
        if (tagQueryInfo.isTagQuery || ctx.ignoredDepth > 6 || gitIgnoredBudget.remaining <= 0) {
          return
        }
        gitIgnoredBudget.remaining -= entries.length
      }
    }

    await Promise.all(entries.map(async (entry) => {
      if (isCancelled()) return

      const fullEntryPath = path.join(currentDir, entry.name)
      const rawRelPosix = toPosixRelativePath(safeRoot, fullEntryPath)
      const preCls = classifier.classify(rawRelPosix, entry.name, entry.isDirectory(), {
        parentGitIgnored: ctx.parentGitIgnored
      })
      if (!entry.isSymbolicLink() && preCls.visibility !== 'visible') {
        return
      }

      try {
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath || isCancelled()) return

        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        const cls = entry.isSymbolicLink()
          ? classifier.classify(relPosix, entry.name, isDirectory, { parentGitIgnored: ctx.parentGitIgnored })
          : preCls
        if (cls.visibility !== 'visible') return

        if (isDirectory) {
          if (cls.gitIgnored && (tagQueryInfo.isTagQuery || gitIgnoredBudget.remaining <= 0)) {
            return
          }
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          await searchDir(entryPath, nextAncestors, {
            parentGitIgnored: cls.gitIgnored,
            ignoredDepth: cls.gitIgnored ? ctx.ignoredDepth + 1 : 0
          })
        } else {
          const ext = path.extname(entry.name).toLowerCase()

          // 文件名/路径匹配：覆盖全部 Tier ③ 可见文件（含被 .gitignore 忽略的 PDF/Word/PPT 等）；
          // 标签查询语义上只针对正文标签，不参与文件名匹配
          if (!tagQueryInfo.isTagQuery) {
            const nameLower = entry.name.toLowerCase()
            const pathLower = relPosix.toLowerCase()
            const matched = nameLower.includes(lowerQuery) || pathLower.includes(lowerQuery)
            if (matched) {
              filenameResults.push({
                filePath: relPosix,
                fileName: entry.name,
                line: 0,
                content: entry.name,
                preview: relPosix,
                matchType: 'filename',
                ...(cls.gitIgnored ? { gitIgnored: true } : {})
              })
            }
          }

          // 被 .gitignore 忽略的文本文件不参与正文与标签全文检索，防止噪音污染
          if (cls.gitIgnored) return
          if (isContentStopped()) return
          if (!SEARCHABLE_EXTENSIONS.has(ext) || entryStat.size > MAX_SEARCH_FILE_SIZE) {
            return
          }

          const fileContent = await withScanSlot(() => fsReadFile(entryPath, 'utf-8'))
          if (isCancelled()) return

          const lines = fileContent.split(/\r?\n/)
          const isMarkdown = MARKDOWN_EXTENSIONS.has(ext)

          if (tagQueryInfo.isTagQuery && isMarkdown) {
            const fm = extractFrontmatterTags(fileContent)
            for (const ft of fm.tags) {
              if (results.length >= MAX_SEARCH_RESULTS) break
              if (matchTag(ft, tagQueryInfo.tagTerm)) {
                const lineNum = fm.lineMap.get(ft.toLowerCase()) || 1
                const lineContent = (lines[lineNum - 1] || `tags: ${ft}`).trim()
                results.push({
                  filePath: relPosix,
                  fileName: entry.name,
                  line: lineNum,
                  content: lineContent,
                  preview: `标签: ${ft}`
                })
              }
            }

            const inlines = extractInlineTags(fileContent)
            for (const it of inlines) {
              if (results.length >= MAX_SEARCH_RESULTS) break
              if (matchTag(it.tag, tagQueryInfo.tagTerm)) {
                const rawLine = lines[it.line - 1] || ''
                const tagIdx = rawLine.indexOf(it.rawMatch)
                const start = Math.max(0, tagIdx - 25)
                const end = Math.min(rawLine.length, (tagIdx >= 0 ? tagIdx + it.rawMatch.length : 0) + 25)
                const snippet = rawLine.slice(start, end).trim()
                const preview = (start > 0 ? '...' : '') + snippet + (end < rawLine.length ? '...' : '')
                results.push({
                  filePath: relPosix,
                  fileName: entry.name,
                  line: it.line,
                  content: rawLine.trim(),
                  preview: preview || `标签: #${it.tag}`
                })
              }
            }
            return
          }

          for (let i = 0; i < lines.length; i++) {
            if (isContentStopped()) break

            const lineText = lines[i]
            const matchIndex = lineText.toLowerCase().indexOf(lowerQuery)
            if (matchIndex !== -1) {
              const start = Math.max(0, matchIndex - 30)
              const end = Math.min(lineText.length, matchIndex + trimmed.length + 30)
              const snippet = lineText.slice(start, end).trim()
              const preview = (start > 0 ? '...' : '') + snippet + (end < lineText.length ? '...' : '')

              results.push({
                filePath: relPosix,
                fileName: entry.name,
                line: i + 1,
                content: lineText.trim(),
                preview
              })
            }
          }
        }
      } catch {
        // 忽略无法访问或失效条目
      }
    }))
  }

  await searchDir(safeRoot, new Set([rootCmp]), { parentGitIgnored: false, ignoredDepth: 0 })
  // 文件名匹配排序：前缀命中 > 名称包含 > 路径包含，同级保持扫描顺序；整体排在内容匹配之前
  const nameLowerQ = lowerQuery
  filenameResults.sort((a, b) => rankFilename(a) - rankFilename(b))
  return [...filenameResults, ...results].slice(0, MAX_SEARCH_RESULTS)

  function rankFilename(r: WorkbenchSearchResult): number {
    const nameLower = r.fileName.toLowerCase()
    if (nameLower.startsWith(nameLowerQ)) return 0
    if (nameLower.includes(nameLowerQ)) return 1
    return 2
  }
}

export function queueWorkspaceLinkInvalidation(workspaceRoot: string): Promise<void> {
  return enqueueWorkspaceLinkScan(workspaceRoot, async () => {
    workspaceLinkCache.delete(normalizeWatchKey(workspaceRoot))
  })
}export function queueWorkspaceLinkUpdate(workspaceRoot: string, changedPaths: string[]): Promise<void> {
  return enqueueWorkspaceLinkScan(workspaceRoot, () => updateWorkspaceLinkCachePaths(workspaceRoot, changedPaths))
}export function getCachedWorkspaceLinks(workspaceRoot: string): WorkspaceLinkEntry[] | undefined {
  const cache = workspaceLinkCache.get(normalizeWatchKey(workspaceRoot))
  return cache ? sortWorkspaceLinkEntries(cache) : undefined
}
