import path from 'path'
import {
  realpath,
  stat,
  readdir,
  readFile as fsReadFile
} from 'fs/promises'
import { marked } from 'marked'
import { parseHTML } from 'linkedom'
import { ASSET_CASCADE_EXTENSIONS, MARKDOWN_EXTENSIONS, type FileReferenceEntry } from '../../../shared/types/workbench'
import { MINDMAP_FILE_SUFFIX, parseMindmapFile } from '../../../shared/utils/mindmapFile'
import { ASSETS_DIR_NAME, assertSafePath, hasControlCharacters, toPosixRelativePath } from './workspacePaths'
import { createIndexExcludeFilter, createScanLimiter } from './scanUtils'

/** 单文件读取上限：Markdown、画布 JSON 与导图 frontmatter，超大文件跳过避免扫盘放大 */
const MAX_REFERENCE_FILE_SIZE = 8 * 1024 * 1024
const MAX_SCAN_TIME_MS = 6000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeRefPath(raw: string): string {
  const posix = raw.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+/, '')
  if (!posix) return ''
  const normalized = path.posix.normalize(posix)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) return ''
  return normalized
}

function pathKey(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/** 引用路径命中任一删除目标（文件精确命中或位于被删目录内） */
function matchesTarget(refPath: string, targetKeys: readonly string[]): boolean {
  const normalized = normalizeRefPath(refPath)
  if (!normalized) return false
  const key = pathKey(normalized)
  for (const target of targetKeys) {
    if (!target) continue
    if (key === target || key.startsWith(`${target}/`)) return true
  }
  return false
}

/**
 * 从 .canvas JSON 中收集文件引用：文件节点、摘录来源路径、AI 节点当前/历史输出文件。
 * 直接走宽松 JSON 解析而非严格画布校验：版本不兼容或带告警的画布同样应参与引用检查。
 */
function collectCanvasReferences(raw: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
  } catch {
    return []
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.nodes)) return []
  const refs: string[] = []
  for (const node of parsed.nodes) {
    if (!isRecord(node)) continue
    if (node.type === 'file' && typeof node.file === 'string') {
      refs.push(node.file)
    }
    const md = isRecord(node.multideck) ? node.multideck : null
    if (!md) continue
    if (md.kind === 'excerpt') {
      const source = isRecord(md.source) ? md.source : null
      if (source && typeof source.path === 'string') refs.push(source.path)
    } else if (md.kind === 'ai-node') {
      const pushVersionFile = (version: unknown): void => {
        if (isRecord(version) && typeof version.file === 'string' && version.file) {
          refs.push(version.file)
        }
      }
      pushVersionFile(md.current)
      if (Array.isArray(md.history)) {
        for (const version of md.history) pushVersionFile(version)
      }
    }
  }
  return refs
}

function collectMindmapSource(raw: string): string | null {
  try {
    const source = parseMindmapFile(raw).frontmatter.source
    if (!source || /^[a-z][a-z0-9+.-]*:/i.test(source)) return null
    return source
  } catch {
    return null
  }
}

/** 按文档目录解析 Markdown 链接；URL 参数/锚点不属于磁盘路径，百分号编码只解码一次。 */
function resolveMarkdownReference(sourcePath: string, raw: string): string | null {
  const href = raw.trim()
  if (!href || href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href) || /^[\\/]{2}/.test(href)) return null
  let decoded = href.split(/[?#]/, 1)[0]
  try { decoded = decodeURIComponent(decoded) } catch { /* 原始文件名可能包含未编码的 % */ }
  const relative = decoded.replace(/\\/g, '/')
  if (!relative || /^[a-z][a-z0-9+.-]*:/i.test(relative) || relative.startsWith('//') || hasControlCharacters(relative)) return null
  const segments = relative.startsWith('/') ? [] : sourcePath.split('/').slice(0, -1)
  for (const segment of relative.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (!segments.length) return null
      segments.pop()
    } else {
      segments.push(segment)
    }
  }
  return segments.length ? segments.join('/') : null
}

/** 用已有 Markdown lexer 提取实际链接与图片；不扫描代码块/行内代码或任意正文子串。 */
function collectMarkdownReferences(raw: string, sourcePath: string): string[] {
  const refs = new Set<string>()
  const add = (href: string): void => {
    const resolved = resolveMarkdownReference(sourcePath, href)
    if (resolved) refs.add(resolved)
  }
  // 前置信息由导图来源检查单独处理；不把 YAML 中的示例视为正文链接。
  const body = raw.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
  const tokens = marked.lexer(body)
  marked.walkTokens(tokens, (token) => {
    if ((token.type === 'link' || token.type === 'image') && typeof token.href === 'string') {
      add(token.href)
    } else if (token.type === 'html' && /<(?:img|a|video|audio|source)\b/i.test(token.raw)) {
      // inert DOM，仅取本地路径属性，不执行 HTML、也不请求任何资源。
      const { document } = parseHTML('<html><body>' + token.raw + '</body></html>')
      for (const el of document.querySelectorAll('img[src],a[href],video[src],audio[src],source[src]')) {
        const href = el.getAttribute(el.localName === 'a' ? 'href' : 'src')
        if (href) add(href)
      }
    } else if (token.type === 'text' && !token.tokens && token.raw.includes('](')) {
      // 源码编辑器会直接插入未编码的含空格 assets 路径；标准 lexer 将其保留为正文。
      // 仅保守补抓该插入形态，不把普通正文中的文件名或远程链接当作引用。
      for (const match of token.raw.matchAll(/!?\[[^\]\r\n]*\]\(([^)\r\n]+)\)/g)) {
        const href = match[1].trim()
        if (/\s/.test(href) && /(?:^|[\\/])assets[\\/]/i.test(href)) add(href)
      }
    }
  })
  return [...refs]
}

/**
 * 查找工作区内引用目标路径的文件（删除前确认用）。
 * 覆盖画布、导图来源、Markdown 正文普通链接和图片（双链仍由渲染层解析）。
 * 引用方本身位于删除目标内时跳过（随删除一并消失，不算外部引用）。
 */
export async function findFileReferences(
  workspaceRoot: string,
  targetPaths: string[]
): Promise<FileReferenceEntry[]> {
  const normalizedTargets = [...new Set(targetPaths.map(normalizeRefPath).filter(Boolean))]
  if (normalizedTargets.length === 0) return []

  const safeRoot = await assertSafePath(workspaceRoot, '')
  // 删除文档时 deleteNode 也会回收其同级 assets/<文档名>；其他文档对其附件的引用也要提醒。
  const cascadedTargets = new Set(normalizedTargets)
  await Promise.all(normalizedTargets.map(async (target) => {
    if (!ASSET_CASCADE_EXTENSIONS.has(path.posix.extname(target).toLowerCase())) return
    const candidate = await assertSafePath(safeRoot, target).catch(() => null)
    if (!candidate || !(await stat(candidate).catch(() => null))?.isFile()) return
    cascadedTargets.add(path.posix.join(path.posix.dirname(target), ASSETS_DIR_NAME, path.posix.basename(target)))
  }))
  const targetKeys = [...cascadedTargets].map(pathKey)
  const isFiltered = await createIndexExcludeFilter(safeRoot)
  const rootCmp = process.platform === 'win32' ? safeRoot.toLowerCase() : safeRoot
  const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep
  const withScanSlot = createScanLimiter(16)
  const results: FileReferenceEntry[] = []
  const seen = new Set<string>()
  const startTime = Date.now()

  const addReference = (
    sourcePath: string,
    refPath: string,
    kind: FileReferenceEntry['kind']
  ): void => {
    if (!matchesTarget(refPath, targetKeys)) return
    if (matchesTarget(sourcePath, targetKeys)) return
    const key = `${kind}:${sourcePath}`
    if (seen.has(key)) return
    seen.add(key)
    results.push({ sourcePath, targetPath: normalizeRefPath(refPath), kind })
  }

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
          return
        }

        const lowerName = entry.name.toLowerCase()
        const isCanvas = lowerName.endsWith('.canvas')
        const isMindmap = lowerName.endsWith(MINDMAP_FILE_SUFFIX)
        const isMarkdown = MARKDOWN_EXTENSIONS.has(path.extname(lowerName))
        if (!isCanvas && !isMindmap && !isMarkdown) return
        if (matchesTarget(relPosix, targetKeys)) return
        if (entryStat.size > MAX_REFERENCE_FILE_SIZE) return
        if (Date.now() - startTime > MAX_SCAN_TIME_MS) return

        const raw = await withScanSlot(() => fsReadFile(entryPath, 'utf-8')).catch(() => null)
        if (raw === null) return
        if (isCanvas) {
          for (const ref of collectCanvasReferences(raw)) addReference(relPosix, ref, 'canvas')
        } else {
          if (isMindmap) {
            const source = collectMindmapSource(raw)
            if (source) addReference(relPosix, source, 'mindmap')
          }
          if (isMarkdown) {
            for (const ref of collectMarkdownReferences(raw, relPosix)) addReference(relPosix, ref, 'markdown')
          }
        }
      } catch {
        // 忽略无法访问或失效条目
      }
    }))
  }

  await scanDir(safeRoot, new Set([rootCmp]))
  results.sort((a, b) => a.kind.localeCompare(b.kind) || a.sourcePath.localeCompare(b.sourcePath))
  return results
}
