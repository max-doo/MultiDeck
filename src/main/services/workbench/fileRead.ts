import path from 'path'
import fs from 'fs'
import {
  realpath,
  stat,
  readdir,
  readFile as fsReadFile,
  open
} from 'fs/promises'
import { isUtf8 } from 'buffer'
import iconv from 'iconv-lite'
import {
  type WorkbenchFileNode,
  type WorkbenchReadTreeOptions,
  type WorkbenchReadDirectoryResult,
  type WorkbenchFileInfo,
  ARCHIVE_ZIP_MAX_BYTES,
  DRAWIO_PREVIEW_MAX_BYTES,
  EPUB_MAX_BYTES,
  HTML_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_BYTES,
  IMAGE_PREVIEW_MAX_PIXELS,
  IMAGE_PREVIEW_MAX_SIDE,
  OFFICE_PREVIEW_MAX_BYTES,
  PDF_PREVIEW_MAX_BYTES,
  SVG_PREVIEW_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
  getFileCategory,
  getArchiveFormat
} from '../../../shared/types/workbench'
import { isMultideckRootPath } from '../../../shared/utils/workbenchDefaultFolders'
import { isHardHiddenPath } from '../workbenchVisibility'
import { createScanLimiter, createWorkspaceVisibilityClassifier, NAME_COLLATOR } from './scanUtils'
import { assertSafePath, authorizeWorkspaceRoot, toPosixRelativePath } from './workspacePaths'
import { toWorkbenchFileUrl } from './fileProtocol'
import { probeBitmapDimensions } from './imageDimensions'

const IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif'
}

export const MEDIA_MIME_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg'
}

const OFFICE_MIME_TYPES: Record<string, string> = {
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.dotx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  '.dot': 'application/msword',
  '.rtf': 'application/rtf',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.xlsb': 'application/vnd.ms-excel.sheet.binary.macroEnabled.12',
  '.xltx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.template',
  '.xlt': 'application/vnd.ms-excel',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptm': 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
  '.potx': 'application/vnd.openxmlformats-officedocument.presentationml.template',
  '.pot': 'application/vnd.ms-powerpoint',
  '.ppsx': 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  '.pps': 'application/vnd.ms-powerpoint',
  '.odp': 'application/vnd.oasis.opendocument.presentation'
}

/**
 * 允许内嵌预览读取字节的 Office zip 容器格式（OOXML 家族）。
 * 老 OLE 二进制（.doc/.xls/.ppt 等）不是 zip，jszip/xlsx 解析链不开放，继续落卡片。
 */
const OFFICE_PREVIEW_EXTENSIONS = new Set(['.docx', '.xlsx', '.xlsm', '.xltx', '.pptx', '.pptm', '.ppsx'])

const GITIGNORED_DIR_EAGER_ENTRY_LIMIT = 200
const GITIGNORED_DIR_EAGER_MAX_DEPTH = 4
const GITIGNORED_SUBTREE_NODE_BUDGET = 400
const LAZY_DIR_SINGLE_LEVEL_LIMIT = 500

function sortFileNodes(nodes: WorkbenchFileNode[]): WorkbenchFileNode[] {
  nodes.sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1
    if (!a.isDirectory && b.isDirectory) return 1
    return NAME_COLLATOR.compare(a.name, b.name)
  })
  return nodes
}

function buildDirectoryNode(
  relPosix: string,
  name: string,
  fullPath: string,
  mtime: number,
  options: {
    gitIgnored: boolean
    isHiddenItem: boolean
    lazyChildren?: boolean
    children?: WorkbenchFileNode[]
  }
): WorkbenchFileNode {
  return {
    id: relPosix,
    name,
    path: relPosix,
    fullPath,
    isDirectory: true,
    mtime,
    ...(options.gitIgnored ? { gitIgnored: true } : {}),
    ...(options.isHiddenItem ? { isHiddenItem: true } : {}),
    ...(options.lazyChildren ? { lazyChildren: true } : { children: options.children ?? [] })
  }
}

function buildFileNode(
  relPosix: string,
  name: string,
  fullPath: string,
  size: number,
  mtime: number,
  options: { gitIgnored: boolean; isHiddenItem: boolean }
): WorkbenchFileNode {
  const ext = path.extname(name).toLowerCase()
  const category = getFileCategory(name)
  return {
    id: relPosix,
    name,
    path: relPosix,
    fullPath,
    isDirectory: false,
    extension: ext,
    category,
    size,
    mtime,
    ...(options.gitIgnored ? { gitIgnored: true } : {}),
    ...(options.isHiddenItem ? { isHiddenItem: true } : {})
  }
}

/**
 * 递归扫描工作区文件树（三层可见性模型）
 * - Tier ①（.git/.trash/.multideck 内部子目录/OS 垃圾）：永久硬隐藏
 * - Tier ②（依赖、虚拟环境、工具缓存、Git 元文件及被忽略的构建/日志/环境文件）：默认隐藏，includeHidden=true 时置灰展示并按需懒加载
 * - Tier ③（正文与业务文件，含被 .gitignore 忽略的 PDF/Office/资料夹）：始终展示，命中 .gitignore 时标记 gitIgnored 并对超大被忽略目录做懒加载保护
 * - 文件夹在前，同级按自然语言顺序排序；安全跳过符号链接越界节点
 */
export async function readTree(
  workspaceRoot: string,
  options?: WorkbenchReadTreeOptions
): Promise<WorkbenchFileNode[]> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  authorizeWorkspaceRoot(safeRoot)
  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  const includeHidden = options?.includeHidden === true
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep

  // 目录扫描是纯 IO 等待，限流并发后既能把等待重叠起来，又不会一次打开过多句柄。
  const withScanSlot = createScanLimiter(24)

  async function resolveSymlink(fullPath: string): Promise<string | null> {
    const real = await realpath(fullPath).catch(() => null)
    if (!real) return null
    const cmp = process.platform === 'win32' ? real.toLowerCase() : real
    if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
    return real
  }

  interface TreeScanContext {
    parentGitIgnored: boolean
    ignoredDepth: number
    ignoredBudget: { remaining: number } | null
  }

  async function scanEntries(
    currentDir: string,
    entries: fs.Dirent[],
    ancestors: ReadonlySet<string>,
    ctx: TreeScanContext
  ): Promise<WorkbenchFileNode[]> {
    const scanned = await Promise.all(entries.map(async (entry): Promise<WorkbenchFileNode | null> => {
      const fullEntryPath = path.join(currentDir, entry.name)
      const rawRelPosix = toPosixRelativePath(safeRoot, fullEntryPath)
      const preCls = classifier.classify(rawRelPosix, entry.name, entry.isDirectory(), {
        parentGitIgnored: ctx.parentGitIgnored
      })
      if (!entry.isSymbolicLink()) {
        if (preCls.visibility === 'hard-hidden') return null
        if (preCls.visibility === 'default-hidden' && !includeHidden) return null
      }

      try {
        // 只有符号链接可能指向工作区外，普通条目的路径必然落在根目录内，
        // 逐条 realpath 会放大成两次磁盘往返，是扫描慢的主因。
        const entryPath = entry.isSymbolicLink()
          ? await resolveSymlink(fullEntryPath)
          : fullEntryPath
        if (!entryPath) return null
        const relPosix = toPosixRelativePath(safeRoot, entryPath)
        const entryStat = await withScanSlot(() => stat(entryPath))
        const isDirectory = entryStat.isDirectory()
        const cls = entry.isSymbolicLink()
          ? classifier.classify(relPosix, entry.name, isDirectory, { parentGitIgnored: ctx.parentGitIgnored })
          : preCls

        if (cls.visibility === 'hard-hidden') return null
        if (cls.visibility === 'default-hidden' && !includeHidden) return null

        const isHiddenItem = cls.visibility === 'default-hidden'

        if (isDirectory) {
          // 软链接目录可能指回祖先，用祖先链检测环；普通目录路径唯一，无需去重
          const dirKey = process.platform === 'win32' ? entryPath.toLowerCase() : entryPath
          if (entry.isSymbolicLink() && ancestors.has(dirKey)) return null

          if (cls.forceLazyDir) {
            return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
              gitIgnored: cls.gitIgnored,
              isHiddenItem,
              lazyChildren: true
            })
          }

          const childEntries = await withScanSlot(() =>
            readdir(entryPath, { withFileTypes: true })
          ).catch(() => null)
          if (!childEntries) {
            return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
              gitIgnored: cls.gitIgnored,
              isHiddenItem,
              children: []
            })
          }

          // 零额外系统调用特征检测：含 pyvenv.cfg 的自定义 Python 虚拟环境归入 Tier ②
          const hasPyvenvCfg = childEntries.some(
            (child) => !child.isDirectory() && child.name.toLowerCase() === 'pyvenv.cfg'
          )
          if (hasPyvenvCfg) {
            if (!includeHidden) return null
            return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
              gitIgnored: cls.gitIgnored,
              isHiddenItem: true,
              lazyChildren: true
            })
          }

          // 对被 .gitignore 忽略的普通目录做大目录保护，避免冷门超大目录拖慢首扫
          let nextIgnoredBudget = ctx.ignoredBudget
          let nextIgnoredDepth = 0
          if (cls.gitIgnored && !isMultideckRootPath(relPosix)) {
            nextIgnoredBudget = ctx.ignoredBudget ?? { remaining: GITIGNORED_SUBTREE_NODE_BUDGET }
            nextIgnoredDepth = ctx.ignoredDepth + 1
            if (
              childEntries.length > GITIGNORED_DIR_EAGER_ENTRY_LIMIT ||
              ctx.ignoredDepth >= GITIGNORED_DIR_EAGER_MAX_DEPTH ||
              nextIgnoredBudget.remaining <= 0
            ) {
              return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
                gitIgnored: true,
                isHiddenItem,
                lazyChildren: true
              })
            }
            nextIgnoredBudget.remaining -= childEntries.length
          }

          const nextAncestors = new Set(ancestors)
          nextAncestors.add(dirKey)
          const children = await scanEntries(entryPath, childEntries, nextAncestors, {
            parentGitIgnored: cls.gitIgnored,
            ignoredDepth: nextIgnoredDepth,
            ignoredBudget: nextIgnoredBudget
          })
          return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
            gitIgnored: cls.gitIgnored,
            isHiddenItem,
            children
          })
        }

        return buildFileNode(relPosix, entry.name, entryPath, entryStat.size, entryStat.mtimeMs, {
          gitIgnored: cls.gitIgnored,
          isHiddenItem
        })
      } catch {
        return null
      }
    }))

    return sortFileNodes(scanned.filter((node): node is WorkbenchFileNode => node !== null))
  }

  const rootEntries = await withScanSlot(
    () => readdir(safeRoot, { withFileTypes: true })
  ).catch(() => {
    throw new Error('工作区根目录不可读')
  })
  return scanEntries(safeRoot, rootEntries, new Set([rootCmp]), {
    parentGitIgnored: false,
    ignoredDepth: 0,
    ignoredBudget: null
  })
}

/**
 * 懒加载单个目录的直接子项（单层读取，不向下递归）。
 * 用于展开默认隐藏的工程依赖目录或超限被忽略目录。
 */
export async function readDirectory(
  workspaceRoot: string,
  relativePath: string,
  options?: WorkbenchReadTreeOptions
): Promise<WorkbenchReadDirectoryResult> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const targetDir = await assertSafePath(workspaceRoot, relativePath)
  authorizeWorkspaceRoot(safeRoot)

  const dirStat = await stat(targetDir)
  if (!dirStat.isDirectory()) {
    throw new Error('目标不是目录，无法读取子项')
  }

  const classifier = await createWorkspaceVisibilityClassifier(safeRoot)
  const includeHidden = options?.includeHidden === true
  const relDirPosix = toPosixRelativePath(safeRoot, targetDir)

  // 沿着祖先链还原父级上下文（含自定义虚拟环境 pyvenv.cfg 特征），保证展开深层子目录时继承状态准确
  let dirGitIgnored = false
  let dirIsHiddenItem = false
  if (relDirPosix && relDirPosix !== '.') {
    const segments = relDirPosix.split('/').filter(Boolean)
    for (let i = 0; i < segments.length; i += 1) {
      const segName = segments[i]
      const segRel = segments.slice(0, i + 1).join('/')
      const segAbs = path.join(safeRoot, ...segments.slice(0, i + 1))
      const hasPyvenvCfg = await stat(path.join(segAbs, 'pyvenv.cfg'))
        .then((s) => s.isFile())
        .catch(() => false)
      const ancestorCls = classifier.classify(segRel, segName, true, {
        parentGitIgnored: dirGitIgnored,
        parentIsHiddenItem: dirIsHiddenItem,
        hasPyvenvCfg
      })
      if (ancestorCls.visibility === 'hard-hidden') {
        return { children: [] }
      }
      dirGitIgnored = ancestorCls.gitIgnored
      dirIsHiddenItem = ancestorCls.visibility === 'default-hidden'
      if (dirIsHiddenItem && !includeHidden) {
        return { children: [] }
      }
    }
  }

  const rawEntries = await readdir(targetDir, { withFileTypes: true }).catch(() => null)
  if (!rawEntries) {
    throw new Error('目录不可读')
  }

  const visibleEntries = rawEntries.filter((entry) => {
    const childRelPosix = relDirPosix && relDirPosix !== '.'
      ? `${relDirPosix}/${entry.name}`
      : entry.name
    if (entry.isSymbolicLink()) {
      return !isHardHiddenPath(childRelPosix, entry.name)
    }
    const cls = classifier.classify(childRelPosix, entry.name, entry.isDirectory(), {
      parentGitIgnored: dirGitIgnored,
      parentIsHiddenItem: dirIsHiddenItem
    })
    if (cls.visibility === 'hard-hidden') return false
    if (cls.visibility === 'default-hidden' && !includeHidden && !dirIsHiddenItem) return false
    return true
  })

  visibleEntries.sort((a, b) => {
    const aDir = a.isDirectory()
    const bDir = b.isDirectory()
    if (aDir && !bDir) return -1
    if (!aDir && bDir) return 1
    return NAME_COLLATOR.compare(a.name, b.name)
  })

  const truncatedCount = Math.max(0, visibleEntries.length - LAZY_DIR_SINGLE_LEVEL_LIMIT)
  const keptEntries = truncatedCount > 0
    ? visibleEntries.slice(0, LAZY_DIR_SINGLE_LEVEL_LIMIT)
    : visibleEntries

  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(24)

  const scanned = await Promise.all(keptEntries.map(async (entry): Promise<WorkbenchFileNode | null> => {
    const fullEntryPath = path.join(targetDir, entry.name)
    try {
      let entryPath = fullEntryPath
      if (entry.isSymbolicLink()) {
        const real = await realpath(fullEntryPath).catch(() => null)
        if (!real) return null
        const cmp = process.platform === 'win32' ? real.toLowerCase() : real
        if (cmp !== rootCmp && !cmp.startsWith(rootPrefix)) return null
        entryPath = real
      }
      const relPosix = toPosixRelativePath(safeRoot, entryPath)
      const entryStat = await withScanSlot(() => stat(entryPath))
      const isDirectory = entryStat.isDirectory()
      const cls = classifier.classify(relPosix, entry.name, isDirectory, {
        parentGitIgnored: dirGitIgnored,
        parentIsHiddenItem: dirIsHiddenItem
      })
      if (cls.visibility === 'hard-hidden') return null
      if (cls.visibility === 'default-hidden' && !includeHidden && !dirIsHiddenItem) return null
      const isHiddenItem = dirIsHiddenItem || cls.visibility === 'default-hidden'
      if (isDirectory) {
        return buildDirectoryNode(relPosix, entry.name, entryPath, entryStat.mtimeMs, {
          gitIgnored: cls.gitIgnored,
          isHiddenItem,
          lazyChildren: true
        })
      }
      return buildFileNode(relPosix, entry.name, entryPath, entryStat.size, entryStat.mtimeMs, {
        gitIgnored: cls.gitIgnored,
        isHiddenItem
      })
    } catch {
      return null
    }
  }))

  const children = sortFileNodes(scanned.filter((node): node is WorkbenchFileNode => node !== null))
  return truncatedCount > 0 ? { children, truncatedCount } : { children }
}

export async function readFile(workspaceRoot: string, relativePath: string): Promise<WorkbenchFileInfo> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }

  const baseName = path.basename(safePath)
  const ext = path.extname(baseName).toLowerCase()
  const category = getFileCategory(baseName)

  authorizeWorkspaceRoot(workspaceRoot)

  if (category === 'image') {
    const mime = IMAGE_MIME_TYPES[ext] || 'image/png'
    const maxBytes = ext === '.svg' ? SVG_PREVIEW_MAX_BYTES : IMAGE_PREVIEW_MAX_BYTES
    if (fileStat.size > maxBytes) {
      return {
        content: '',
        mimeType: mime,
        mtime: fileStat.mtimeMs,
        size: fileStat.size,
        category: 'image',
        isBinary: true,
        isOversized: true,
        oversizedReason: 'bytes'
      }
    }
    if (ext !== '.svg') {
      const dims = await probeBitmapDimensions(safePath, ext)
      if (
        dims &&
        (dims.width > IMAGE_PREVIEW_MAX_SIDE ||
          dims.height > IMAGE_PREVIEW_MAX_SIDE ||
          dims.width * dims.height > IMAGE_PREVIEW_MAX_PIXELS)
      ) {
        return {
          content: '',
          mimeType: mime,
          mtime: fileStat.mtimeMs,
          size: fileStat.size,
          category: 'image',
          isBinary: true,
          isOversized: true,
          oversizedReason: 'dimensions'
        }
      }
    }
    const buffer = ext === '.svg' ? await fsReadFile(safePath) : null
    return {
      content: buffer ? buffer.toString('utf-8') : '',
      fileUrl: toWorkbenchFileUrl(safePath),
      mimeType: mime,
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'image',
      isBinary: true
    }
  }

  if (category === 'media') {
    return {
      content: '',
      fileUrl: toWorkbenchFileUrl(safePath),
      mimeType: MEDIA_MIME_TYPES[ext] || 'application/octet-stream',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'media',
      isBinary: true
    }
  }

  if (category === 'pdf') {
    if (fileStat.size > PDF_PREVIEW_MAX_BYTES) {
      return {
        content: '',
        mimeType: 'application/pdf',
        mtime: fileStat.mtimeMs,
        size: fileStat.size,
        category: 'pdf',
        isBinary: true,
        isOversized: true
      }
    }
    return {
      content: '',
      mimeType: 'application/pdf',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'pdf',
      isBinary: true
    }
  }

  if (category === 'document') {
    return {
      content: '',
      mimeType: OFFICE_MIME_TYPES[ext] || 'application/octet-stream',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'document',
      isBinary: true,
      // 可内嵌预览的 Office zip 格式超过上限时提前标记，
      // 渲染层直接走卡片兜底，不再发起字节读取。
      isOversized: OFFICE_PREVIEW_EXTENSIONS.has(ext) && fileStat.size > OFFICE_PREVIEW_MAX_BYTES
    }
  }

  if (category === 'archive') {
    return {
      content: '',
      mimeType: getArchiveFormat(baseName) === 'zip' ? 'application/zip' : 'application/x-tar',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'archive',
      isBinary: true,
      isOversized:
        getArchiveFormat(baseName) === 'zip' && fileStat.size > ARCHIVE_ZIP_MAX_BYTES
    }
  }

  if (category === 'epub') {
    return {
      content: '',
      mimeType: 'application/epub+zip',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'epub',
      isBinary: true,
      isOversized: fileStat.size > EPUB_MAX_BYTES
    }
  }

  if (category === 'other') {
    return {
      content: '',
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category: 'other',
      isBinary: true
    }
  }

  // drawio 文件内联图片后体积容易超过 5MB；放宽到 20MB，避免误判为超大二进制文件。
  const textSizeLimit = ext === '.drawio' || ext === '.dio' ? DRAWIO_PREVIEW_MAX_BYTES : TEXT_PREVIEW_MAX_BYTES
  const isHtml = ext === '.html' || ext === '.htm'
  if (fileStat.size > textSizeLimit) {
    return {
      content: '',
      fileUrl: isHtml && fileStat.size <= HTML_PREVIEW_MAX_BYTES ? toWorkbenchFileUrl(safePath) : undefined,
      mtime: fileStat.mtimeMs,
      size: fileStat.size,
      category,
      isBinary: false,
      isOversized: true
    }
  }

  const buffer = await fsReadFile(safePath)
  const content = decodeTextBuffer(buffer, ext)
  return {
    content,
    fileUrl: ext === '.html' || ext === '.htm' ? toWorkbenchFileUrl(safePath) : undefined,
    mtime: fileStat.mtimeMs,
    size: fileStat.size,
    category,
    isBinary: false
  }
}

const PDF_RANGE_MAX_BYTES = 4 * 1024 * 1024

// GBK 回退只对 CSV/TSV 启用：这类文件在中文 Windows 上大量来自 Excel 导出的 ANSI(GBK) 编码，
// 不做检测就是大面积乱码。其余文本类型维持原 UTF-8 直读行为，避免误转码的风险面扩大。
const GBK_FALLBACK_EXTENSIONS = new Set(['.csv', '.tsv'])

/**
 * 文本解码：UTF-8/UTF-16 BOM 优先；无 BOM 的 csv/tsv 做 UTF-8 严格性检测，
 * 含非法 UTF-8 序列时按 GBK 解码（Excel 中文导出默认编码）。
 * 已知取舍：写回统一 UTF-8——读 GBK 编辑保存后文件编码转换，优于乱码下保存造成的内容损坏。
 */
function decodeTextBuffer(buffer: Buffer, ext: string): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf-8')
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le')
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return iconv.decode(buffer.subarray(2), 'utf16be')
  }
  if (GBK_FALLBACK_EXTENSIONS.has(ext) && buffer.length > 0) {
    if (!isUtf8(buffer)) {
      return iconv.decode(buffer, 'gbk')
    }
  }
  return buffer.toString('utf-8')
}

/**
 * 读取 Office（docx/xlsx/pptx 家族）原始字节供 renderer 内嵌渲染。
 * 走 IPC 二进制而不是 base64 dataUrl：避免字符串膨胀与多次拷贝，
 * 渲染完成后 renderer 即可释放这段 ArrayBuffer，不进入全局 store。
 */
export async function readOfficeBytes(
  workspaceRoot: string,
  relativePath: string
): Promise<{ bytes: Uint8Array; size: number; mtime: number }> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }
  if (!OFFICE_PREVIEW_EXTENSIONS.has(path.extname(safePath).toLowerCase())) {
    throw new Error('仅支持读取 OOXML 格式（.docx/.xlsx/.pptx 家族）文件')
  }
  if (fileStat.size > OFFICE_PREVIEW_MAX_BYTES) {
    throw new Error('文件超过 10MB 内嵌预览上限')
  }
  const buffer = await fsReadFile(safePath)
  return {
    bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length),
    size: fileStat.size,
    mtime: fileStat.mtimeMs
  }
}

export const AI_NOT_PDF_COMPATIBLE_ERROR = 'AI_NOT_PDF_COMPATIBLE'
const PDF_HEADER_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] // %PDF-

/**
 * 探测字节前缀是否包含 `%PDF-` 魔数（默认扫描前 1024 字节）。
 * 现代 Adobe Illustrator 默认生成 PDF 兼容文件，部分带少量前导字节。
 */
export function hasPdfHeaderMagic(bytes: Uint8Array, scanLimit = 1024): boolean {
  const limit = Math.min(bytes.length, scanLimit)
  if (limit < PDF_HEADER_MAGIC.length) return false
  for (let i = 0; i <= limit - PDF_HEADER_MAGIC.length; i += 1) {
    if (
      bytes[i] === PDF_HEADER_MAGIC[0] &&
      bytes[i + 1] === PDF_HEADER_MAGIC[1] &&
      bytes[i + 2] === PDF_HEADER_MAGIC[2] &&
      bytes[i + 3] === PDF_HEADER_MAGIC[3] &&
      bytes[i + 4] === PDF_HEADER_MAGIC[4]
    ) {
      return true
    }
  }
  return false
}

/**
 * 按需读取 PDF（或 PDF 兼容的 AI）的一段字节，供 PDF.js 的 PDFDataRangeTransport 使用。
 * 只通过受信 IPC 返回小段数据，避免为了正常加载而把自定义协议暴露给 CORS/fetch。
 */
export async function readPdfRange(
  workspaceRoot: string,
  relativePath: string,
  start: number,
  end: number
): Promise<{ bytes: Uint8Array; size: number; mtime: number }> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }
  const ext = path.extname(safePath).toLowerCase()
  if (ext !== '.pdf' && ext !== '.ai') {
    throw new Error('仅支持读取 PDF 或 PDF 兼容的 AI 文件')
  }
  if (fileStat.size > PDF_PREVIEW_MAX_BYTES) {
    throw new Error('PDF 文件超过 200MB 读取上限')
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
    throw new Error('PDF 读取范围无效')
  }
  const from = Math.max(0, start)
  const to = Math.min(fileStat.size - 1, end)
  if (from > to) {
    throw new Error('PDF 读取范围无效')
  }
  if (to - from + 1 > PDF_RANGE_MAX_BYTES) {
    throw new Error('PDF 单次读取范围超过 4MB')
  }

  const handle = await open(safePath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(to - from + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, from + offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, offset)
    if (ext === '.ai' && from === 0) {
      const probeLen = Math.min(fileStat.size, 1024)
      let hasHeader = hasPdfHeaderMagic(bytes, 1024)
      if (!hasHeader && offset < probeLen) {
        const probeBuffer = Buffer.allocUnsafe(probeLen)
        let probeOffset = 0
        while (probeOffset < probeBuffer.length) {
          const { bytesRead } = await handle.read(
            probeBuffer,
            probeOffset,
            probeBuffer.length - probeOffset,
            probeOffset
          )
          if (bytesRead === 0) break
          probeOffset += bytesRead
        }
        hasHeader = hasPdfHeaderMagic(
          new Uint8Array(probeBuffer.buffer, probeBuffer.byteOffset, probeOffset),
          1024
        )
      }
      if (!hasHeader) {
        throw new Error(AI_NOT_PDF_COMPATIBLE_ERROR)
      }
    }
    return {
      bytes,
      size: fileStat.size,
      mtime: fileStat.mtimeMs
    }
  } finally {
    await handle.close()
  }
}

/**
 * 轻量 stat：返回文件 mtime/size，不存在返回 null。
 * 供渲染层在保存前做乐观并发校验（磁盘 mtime 与 lastSavedAt 比对），
 * 比 readFile 便宜——不会为图片/PDF 附带 dataUrl 或读全文。
 */
export async function statFile(
  workspaceRoot: string,
  relativePath: string
): Promise<{ mtime: number; size: number } | null> {
  try {
    const safePath = await assertSafePath(workspaceRoot, relativePath)
    const fileStat = await stat(safePath)
    return { mtime: fileStat.mtimeMs, size: fileStat.size }
  } catch {
    return null
  }
}
