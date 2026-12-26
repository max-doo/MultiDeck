import path from 'path'
import {
  realpath,
  stat,
  readdir,
  readFile as fsReadFile
} from 'fs/promises'
import {
  type UnreferencedImageGroup,
  type WorkspaceUnreferencedImagesSummary,
  ASSET_CASCADE_EXTENSIONS
} from '../../../shared/types/workbench'
import { assertSafePath, ASSETS_DIR_NAME, toPosixRelativePath } from './workspacePaths'
import { createIndexExcludeFilter, createScanLimiter, NAME_COLLATOR } from './scanUtils'

/** 扫描期收集的待判定附件文件：反向引用过滤在遍历完成后统一进行 */
interface AssetCandidate {
  relPosix: string          // 相对工作区根的 POSIX 路径
  bytes: number             // 文件字节数
  refKeys: string[]         // assets/<文档名>/<文件名> 的各种编码写法的去重集合
}

/** 语料读取上限：单文档超过 8MB 不纳入反向引用语料（超大文档极少手写图片引用，避免扫盘放大成本） */
const REFERENCE_CORPUS_MAX_FILE_SIZE = 8 * 1024 * 1024

/**
 * 附件引用键集合：文档名与文件名的 raw / encodeURIComponent / encodeURI 组合。
 * 应用内不同插入路径的编码习惯不一致（链接输入、拖拽、粘贴落盘），全部覆盖。
 */
function assetRefKeys(docBaseName: string, fileRelInside: string): string[] {
  const docVariants = new Set([docBaseName, encodeURIComponent(docBaseName), encodeURI(docBaseName)])
  const fileVariants = new Set([fileRelInside, encodeURIComponent(fileRelInside), encodeURI(fileRelInside)])
  const keys = new Set<string>()
  for (const doc of docVariants) {
    for (const file of fileVariants) {
      keys.add(`assets/${doc}/${file}`)
    }
  }
  return [...keys]
}

/** 语料反向引用命中检查：候选文件的任一写法出现在任一存活文档正文中即视为仍被引用 */
function isReferencedInCorpus(corpus: string, candidate: AssetCandidate): boolean {
  if (!corpus) return false
  return candidate.refKeys.some((key) => corpus.includes(key))
}

async function scanDocumentUnreferencedImages(
  normalizedRoot: string,
  safeDocPath: string,
  includeBytes: boolean,
  withScanSlot?: <T>(task: () => Promise<T>) => Promise<T>
): Promise<{ unreferenced: string[]; total: number; totalBytes: number; candidates: AssetCandidate[] }> {
  const runIO = withScanSlot ?? (<T>(task: () => Promise<T>): Promise<T> => task())
  const docDir = path.dirname(safeDocPath)
  const docBaseName = path.basename(safeDocPath)
  const assetsDir = path.join(docDir, ASSETS_DIR_NAME, docBaseName)

  let assetFiles: string[] = []
  try {
    const entries = await runIO(() => readdir(assetsDir, { withFileTypes: true }))
    assetFiles = entries.filter((e) => e.isFile()).map((e) => e.name)
  } catch {
    return { unreferenced: [], total: 0, totalBytes: 0, candidates: [] } // 无 assets 目录
  }
  if (!assetFiles.length) return { unreferenced: [], total: 0, totalBytes: 0, candidates: [] }

  let content = ''
  try {
    content = await runIO(() => fsReadFile(safeDocPath, 'utf-8'))
  } catch {
    return { unreferenced: [], total: assetFiles.length, totalBytes: 0, candidates: [] } // 文档读不出，保守认为全未引用
  }

  const prefix = `assets/${docBaseName}/`
  const prefixEncoded = `assets/${encodeURIComponent(docBaseName)}/`
  const unreferenced: string[] = []
  const candidates: AssetCandidate[] = []
  let totalBytes = 0

  for (const name of assetFiles) {
    const encodedName = encodeURIComponent(name)
    const referenced =
      content.includes(prefix + name) ||
      content.includes(prefix + encodedName) ||
      content.includes(prefixEncoded + name) ||
      content.includes(prefixEncoded + encodedName)
    if (!referenced) {
      const fullAssetPath = path.join(assetsDir, name)
      const relPosix = toPosixRelativePath(normalizedRoot, fullAssetPath)
      unreferenced.push(relPosix)
      let bytes = 0
      if (includeBytes) {
        const assetStat = await runIO(() => stat(fullAssetPath)).catch(() => null)
        if (assetStat?.isFile()) {
          bytes = assetStat.size
          totalBytes += assetStat.size
        }
      }
      candidates.push({
        relPosix,
        bytes,
        refKeys: assetRefKeys(docBaseName, name)
      })
    }
  }
  return { unreferenced, total: assetFiles.length, totalBytes, candidates }
}

export async function findUnreferencedImages(
  workspaceRoot: string,
  documentRelativePath: string
): Promise<{ unreferenced: string[]; total: number }> {
  const safeDocPath = await assertSafePath(workspaceRoot, documentRelativePath)
  const result = await scanDocumentUnreferencedImages(path.resolve(workspaceRoot), safeDocPath, false)
  return { unreferenced: result.unreferenced, total: result.total }
}

export async function findWorkspaceUnreferencedImages(
  workspaceRoot: string
): Promise<WorkspaceUnreferencedImagesSummary> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(24)

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  let scannedDocuments = 0
  let totalAssets = 0
  // 未引用图片候选按文档分组暂存；反向引用剔除发生在遍历完成后，需要全量语料
  interface PendingLiveGroup {
    documentPath: string
    documentName: string
    candidates: AssetCandidate[]
    totalAssets: number
  }
  interface PendingOrphanGroup {
    assetsDirRelPosix: string   // assets/<文档名>/ 目录相对工作区根的 POSIX 路径
    documentName: string        // 目录名（原文档文件名，含扩展名）
    candidates: AssetCandidate[]
    fileCount: number
    totalBytes: number
  }
  const pendingLiveGroups: PendingLiveGroup[] = []
  const pendingOrphanGroups: PendingOrphanGroup[] = []
  const corpusPieces: string[] = []

const CORPUS_EXTENSIONS = new Set([...ASSET_CASCADE_EXTENSIONS, '.canvas'])

  /** 收集存活文档正文进反向引用语料（assets 内外一视同仁；超大文档跳过；含 .canvas 防误删画布引用的附件图） */
  async function collectCorpusEntry(fullPath: string): Promise<void> {
    const ext = path.extname(fullPath).toLowerCase()
    if (!CORPUS_EXTENSIONS.has(ext)) return
    const fileStat = await withScanSlot(() => stat(fullPath)).catch(() => null)
    if (!fileStat?.isFile() || fileStat.size > REFERENCE_CORPUS_MAX_FILE_SIZE) return
    const content = await withScanSlot(() => fsReadFile(fullPath, 'utf-8')).catch(() => null)
    if (typeof content === 'string' && content.length) corpusPieces.push(content)
  }

  async function walkDirectory(
    currentDir: string,
    ancestors: ReadonlySet<string>
  ): Promise<void> {
    const entries = await withScanSlot(() => readdir(currentDir, { withFileTypes: true })).catch(() => null)
    if (!entries) return

    // 反向引用语料：本目录内全部文本型存活文档（含无附件目录的文档——跨文档引用正是靠它们命中）
    await Promise.all(
      entries
        .filter((e) => !e.isDirectory() && CORPUS_EXTENSIONS.has(path.extname(e.name).toLowerCase()))
        .map(async (e) => {
          const fullPath = path.join(currentDir, e.name)
          const resolved = e.isSymbolicLink() ? await resolveSymlink(fullPath) : fullPath
          if (resolved) await collectCorpusEntry(resolved)
        })
    )

    const assetsEntry = entries.find((e) => e.name === ASSETS_DIR_NAME)
    if (assetsEntry) {
      const rawAssetsPath = path.join(currentDir, ASSETS_DIR_NAME)
      const resolvedAssetsPath = assetsEntry.isSymbolicLink()
        ? await resolveSymlink(rawAssetsPath)
        : rawAssetsPath
      if (resolvedAssetsPath) {
        const assetsStat = await withScanSlot(() => stat(resolvedAssetsPath)).catch(() => null)
        if (assetsStat?.isDirectory()) {
          const assetsSubEntries = await withScanSlot(() =>
            readdir(resolvedAssetsPath, { withFileTypes: true })
          ).catch(() => null)
          if (assetsSubEntries?.length) {
            const assetDocDirNames = new Set(
              assetsSubEntries.filter((e) => e.isDirectory()).map((e) => e.name)
            )
            const mdCandidates = entries.filter(
              (e) =>
                !e.isDirectory() &&
                ASSET_CASCADE_EXTENSIONS.has(path.extname(e.name).toLowerCase()) &&
                assetDocDirNames.has(e.name)
            )
            const mdCandidateNames = new Set(mdCandidates.map((e) => e.name))
            await Promise.all(
              mdCandidates.map(async (mdEntry) => {
                const fullDocPath = path.join(currentDir, mdEntry.name)
                const relDocPosix = toPosixRelativePath(safeRoot, fullDocPath)
                if (isFiltered(relDocPosix, mdEntry.name, false)) return
                const resolvedDocPath = mdEntry.isSymbolicLink()
                  ? await resolveSymlink(fullDocPath)
                  : fullDocPath
                if (!resolvedDocPath) return
                const docStat = await withScanSlot(() => stat(resolvedDocPath)).catch(() => null)
                if (!docStat?.isFile()) return

                const res = await scanDocumentUnreferencedImages(
                  safeRoot,
                  resolvedDocPath,
                  true,
                  withScanSlot
                )
                if (res.total > 0) {
                  scannedDocuments += 1
                  totalAssets += res.total
                }
                if (res.candidates.length > 0) {
                  pendingLiveGroups.push({
                    documentPath: toPosixRelativePath(safeRoot, resolvedDocPath),
                    documentName: mdEntry.name,
                    candidates: res.candidates,
                    totalAssets: res.total
                  })
                }
              })
            )

            // 孤儿附件目录：目录名以文档扩展名结尾（应用只会用这种命名），
            // 且同级不存在对应文档（被 gitignore 的文档仍算存活，靠 stat 直接判断）。
            await Promise.all(
              assetsSubEntries
                .filter((sub) => {
                  if (!sub.isDirectory()) return false
                  if (!ASSET_CASCADE_EXTENSIONS.has(path.extname(sub.name).toLowerCase())) return false
                  return !mdCandidateNames.has(sub.name)
                })
                .map(async (sub) => {
                  const orphanDir = path.join(resolvedAssetsPath, sub.name)
                  const docFullPath = path.join(currentDir, sub.name)
                  const docExists = await withScanSlot(() => stat(docFullPath))
                    .then((s) => s.isFile())
                    .catch(() => false)
                  if (docExists) return
                  const orphanCandidates: AssetCandidate[] = []
                  const docBaseName = sub.name
                  const collect = async (dir: string, depth: number, relInside: string): Promise<void> => {
                    if (depth > 4) return
                    const inner = await withScanSlot(() => readdir(dir, { withFileTypes: true })).catch(() => null)
                    if (!inner) return
                    for (const entry of inner) {
                      const fullPath = path.join(dir, entry.name)
                      const insideRel = relInside ? `${relInside}/${entry.name}` : entry.name
                      if (entry.isSymbolicLink()) continue
                      if (entry.isDirectory()) {
                        await collect(fullPath, depth + 1, insideRel)
                        continue
                      }
                      if (!entry.isFile()) continue
                      const fileStat = await withScanSlot(() => stat(fullPath)).catch(() => null)
                      orphanCandidates.push({
                        relPosix: toPosixRelativePath(safeRoot, fullPath),
                        bytes: fileStat?.isFile() ? fileStat.size : 0,
                        refKeys: assetRefKeys(docBaseName, insideRel)
                      })
                    }
                  }
                  await collect(orphanDir, 0, '')
                  if (!orphanCandidates.length) return
                  totalAssets += orphanCandidates.length
                  const dirRelPosix = toPosixRelativePath(safeRoot, orphanDir)
                  pendingOrphanGroups.push({
                    assetsDirRelPosix: dirRelPosix,
                    documentName: sub.name,
                    candidates: orphanCandidates,
                    fileCount: orphanCandidates.length,
                    totalBytes: orphanCandidates.reduce((sum, c) => sum + c.bytes, 0)
                  })
                })
            )
          }
        }
      }
    }

    await Promise.all(
      entries.map(async (entry) => {
        if (entry.name === ASSETS_DIR_NAME) return
        if (!entry.isDirectory() && !entry.isSymbolicLink()) return
        const fullEntryPath = path.join(currentDir, entry.name)
        const relPosix = toPosixRelativePath(safeRoot, fullEntryPath)
        if (isFiltered(relPosix, entry.name, entry.isDirectory())) return

        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return
        const entryStat = await withScanSlot(() => stat(entryPath)).catch(() => null)
        if (!entryStat?.isDirectory()) return

        const resolvedRelPosix = toPosixRelativePath(safeRoot, entryPath)
        if (entry.isSymbolicLink() && isFiltered(resolvedRelPosix, entry.name, true)) return

        const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
        if (entry.isSymbolicLink() && ancestors.has(dirKey)) return
        const nextAncestors = new Set(ancestors)
        nextAncestors.add(dirKey)
        await walkDirectory(entryPath, nextAncestors)
      })
    )
  }

  const rootKey = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  await walkDirectory(safeRoot, new Set([rootKey]))

  // 反向引用剔除：候选文件若仍被任一存活文档引用（跨文档引用是正式功能——
  // 文件树拖拽图片入编辑器即原地引用），一律移出清理候选，只计入 skippedReferenced。
  const corpus = corpusPieces.join('\n')
  let skippedReferenced = 0
  let totalUnreferenced = 0
  let totalBytes = 0
  const groups: UnreferencedImageGroup[] = []

  for (const pending of pendingLiveGroups) {
    const survivors: AssetCandidate[] = []
    let bytes = 0
    for (const candidate of pending.candidates) {
      if (isReferencedInCorpus(corpus, candidate)) {
        skippedReferenced += 1
        continue
      }
      survivors.push(candidate)
      bytes += candidate.bytes
    }
    if (!survivors.length) continue
    totalUnreferenced += survivors.length
    totalBytes += bytes
    groups.push({
      documentPath: pending.documentPath,
      documentName: pending.documentName,
      unreferenced: survivors.map((c) => c.relPosix),
      totalAssets: pending.totalAssets,
      totalBytes: bytes
    })
  }

  for (const pending of pendingOrphanGroups) {
    const survivors: AssetCandidate[] = []
    let referencedCount = 0
    for (const candidate of pending.candidates) {
      if (isReferencedInCorpus(corpus, candidate)) {
        skippedReferenced += 1
        referencedCount += 1
        continue
      }
      survivors.push(candidate)
    }
    if (!survivors.length) continue
    // 目录内仍有被引用文件时不能整目录回收（会把被引用的文件一起带走），
    // 退化为逐文件清理；目录完全未被引用时才以目录为目标一次回收。
    const wholeDirectory = referencedCount === 0
    const targets = wholeDirectory ? [pending.assetsDirRelPosix] : survivors.map((c) => c.relPosix)
    const bytes = wholeDirectory ? pending.totalBytes : survivors.reduce((sum, c) => sum + c.bytes, 0)
    totalUnreferenced += survivors.length
    totalBytes += bytes
    groups.push({
      documentPath: pending.assetsDirRelPosix,
      documentName: pending.documentName,
      unreferenced: targets,
      totalAssets: pending.fileCount,
      totalBytes: bytes,
      orphanedDocument: true,
      orphanFileCount: survivors.length
    })
  }

  groups.sort(
    (a, b) =>
      b.unreferenced.length - a.unreferenced.length ||
      b.totalBytes - a.totalBytes ||
      NAME_COLLATOR.compare(a.documentPath, b.documentPath)
  )

  return {
    scannedDocuments,
    totalAssets,
    totalUnreferenced,
    totalBytes,
    groups,
    skippedReferenced
  }
}
