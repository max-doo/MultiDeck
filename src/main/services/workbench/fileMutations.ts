import { shell, nativeImage } from 'electron'
import path from 'path'
import {
  stat,
  readdir,
  readFile as fsReadFile,
  writeFile as fsWriteFile,
  mkdir,
  cp,
  rm,
  rename,
  open
} from 'fs/promises'
import { randomUUID } from 'crypto'
import {
  type WorkbenchFileNode,
  type WorkbenchWriteResult,
  type WorkbenchNodeType,
  getFileCategory,
  MARKDOWN_EXTENSIONS,
  TEXT_EXTENSIONS,
  ASSET_CASCADE_EXTENSIONS
} from '../../../shared/types/workbench'
import { isDefaultWorkbenchFolderPath, isMultideckPath, isMultideckProtectedPath } from '../../../shared/utils/workbenchDefaultFolders'
import { buildBlankDocx } from '../../vendor/genoffice/docx-engine/src/blank'
import { blankXlsxBuffer } from '../../vendor/genoffice/xlsx-gateway/src/gateway/csv-import-xlsx'
import { serializeMindmapFile } from '../../../shared/utils/mindmapFile'
import { createEmptyCanvasDocument, serializeCanvasDocument } from '../../../shared/utils/canvasFile'
import { recordWorkspaceMove } from '../gitService'
import { GIT_META_FILE_NAMES, HARD_HIDDEN_OS_NAMES, isUnconditionalNoiseDirName } from '../workbenchVisibility'
import {
  assertSafePath,
  ASSETS_DIR_NAME,
  directoryWritable,
  hasControlCharacters,
  isDirectoryEmpty,
  normalizeWatchKey,
  toPosixRelativePath
} from './workspacePaths'
import { markWorkspaceSelfWrite } from './workspaceWatcher'

const BLOCKED_IMPORT_NAMES = new Set(['.git', '.multideck', '.trash'])

const WINDOWS_RENAME_RETRY_DELAYS_MS = [80, 160, 320, 640, 1000]

function isRetryableWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32') return false
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'
}

/**
 * Windows 上目录重命名可能被编辑器、资源管理器预览或云盘同步短暂占用。
 * 对可恢复的占用错误做短重试；持续占用时交给调用方给出明确提示。
 */
async function renameWithRetry(oldPath: string, newPath: string): Promise<void> {
  let lastError: unknown
  for (let attempt = 0; attempt <= WINDOWS_RENAME_RETRY_DELAYS_MS.length; attempt++) {
    try {
      await rename(oldPath, newPath)
      return
    } catch (error) {
      if (!isRetryableWindowsRenameError(error)) throw error
      lastError = error
      if (attempt === WINDOWS_RENAME_RETRY_DELAYS_MS.length) break
      await new Promise((resolve) => setTimeout(resolve, WINDOWS_RENAME_RETRY_DELAYS_MS[attempt]))
    }
  }

  if ((lastError as NodeJS.ErrnoException | undefined)?.code === 'EBUSY') {
    throw new Error(
      `重命名失败：“${path.basename(newPath)}” 正被其他程序占用，请关闭正在使用该目录的程序后重试`
    )
  }
  throw lastError
}

function formatPastedImageName(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  return `Pasted image ${date}-${time}`
}

function isBlockedImportName(name: string): boolean {
  const lower = name.toLowerCase()
  return (
    BLOCKED_IMPORT_NAMES.has(lower) ||
    GIT_META_FILE_NAMES.has(lower) ||
    HARD_HIDDEN_OS_NAMES.has(lower) ||
    isUnconditionalNoiseDirName(name)
  )
}

/**
 * 复制目标目录的串行锁：连续粘贴/创建副本是两个独立 IPC 调用，若并发执行，
 * 两次都会在对方 cp 落盘前查同一个 `-1` 空名，互相覆盖。按 `workspaceRoot+targetDir`
 * 串行化"查空名→落盘"临界区，保证每次都基于上一副本已存在的事实重新取名。
 */
const copyTargetLocks = new Map<string, Promise<unknown>>()

function lockCopyTarget(key: string): Promise<() => void> {
  const prev = copyTargetLocks.get(key) ?? Promise.resolve()
  let release: () => void
  const next = new Promise<void>((resolve) => { release = resolve })
  const tail = prev.catch(() => undefined).then(() => next)
  copyTargetLocks.set(key, tail)
  return prev.catch(() => undefined).then(() => () => {
    release()
    if (copyTargetLocks.get(key) === tail) copyTargetLocks.delete(key)
  })
}

export async function writeFile(
  workspaceRoot: string,
  relativePath: string,
  content: string
): Promise<WorkbenchWriteResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const category = getFileCategory(path.basename(safePath))
  if (
    category === 'image' ||
    category === 'pdf' ||
    category === 'document' ||
    category === 'epub' ||
    category === 'media'
  ) {
    throw new Error(`安全保护：禁止将纯文本内容写入 ${category} 格式文件，防止损坏二进制文件`)
  }
  markWorkspaceSelfWrite(workspaceRoot)
  const parentDir = path.dirname(safePath)
  await mkdir(parentDir, { recursive: true })

  // UTF-8 BOM 保真：读取链 decodeTextBuffer 会剥掉 BOM（内存层不含 BOM），
  // 覆写已存在的 BOM 文件时必须在写盘边界补回，否则一次保存就永久丢失 BOM。
  // 新建文件不补（无原有编码形态可循）；读失败按无 BOM 处理。
  let bomPrefix = ''
  try {
    const handle = await open(safePath, 'r')
    try {
      const head = Buffer.alloc(3)
      const { bytesRead } = await handle.read(head, 0, 3, 0)
      if (bytesRead === 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) {
        bomPrefix = '\uFEFF'
      }
    } finally {
      await handle.close()
    }
  } catch {
    bomPrefix = ''
  }
  const contentToWrite = bomPrefix + content

  const tempFile = path.join(parentDir, `.${path.basename(safePath)}.${randomUUID()}.tmp`)
  try {
    await fsWriteFile(tempFile, contentToWrite, 'utf-8')
    await rename(tempFile, safePath)
  } catch (err) {
    // Windows 平台可能在目标被短暂占用时失败，尝试直接写入兜底
    try {
      await fsWriteFile(safePath, contentToWrite, 'utf-8')
    } catch {
      throw err
    }
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined)
  }

  const fileStat = await stat(safePath)
  return {
    mtime: fileStat.mtimeMs,
    size: fileStat.size
  }
}

export async function createNode(
  workspaceRoot: string,
  relativePath: string,
  type: WorkbenchNodeType
): Promise<WorkbenchFileNode> {
  if (isDefaultWorkbenchFolderPath(relativePath)) {
    throw new Error('默认文件夹受管，不能在此创建')
  }
  const safePath = await assertSafePath(workspaceRoot, relativePath)

  try {
    await stat(safePath)
    throw new Error(`目标已存在: ${relativePath}`)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

  markWorkspaceSelfWrite(workspaceRoot)
  const relPosix = toPosixRelativePath(path.resolve(workspaceRoot), safePath)
  const baseName = path.basename(safePath)

  if (type === 'folder') {
    await mkdir(safePath, { recursive: true })
    const dirStat = await stat(safePath)
    return {
      id: relPosix,
      name: baseName,
      path: relPosix,
      fullPath: safePath,
      isDirectory: true,
      mtime: dirStat.mtimeMs,
      children: []
    }
  } else {
    const parentDir = path.dirname(safePath)
    await mkdir(parentDir, { recursive: true })
    // Office 家族必须是合法 OOXML 包，空字节文件无法被编辑器或系统 Office 打开；
    // .mindmap.md 创建即分配 id 并落 frontmatter：导图库按 id 寻址，落盘即是库成员；
    // 正文为 # 根节点空白（isBlankMindmapContent 判真空白，可被生成接管）。
    // .drawio 写入最小合法 mxfile XML，空字节文件无法被 drawio 预览/编辑器解析；
    // 其余类型沿用空文本文件语义（md/txt/代码等，编辑器落盘前本来就是空文档）。
    const createExt = path.extname(baseName).toLowerCase()
    if (baseName.toLowerCase().endsWith('.mindmap.md')) {
      const stem = baseName.slice(0, baseName.length - '.mindmap.md'.length).trim() || '思维导图'
      await fsWriteFile(
        safePath,
        serializeMindmapFile({ id: randomUUID(), source: '', title: stem, updatedAt: Date.now() }, `# ${stem}\n`),
        'utf-8'
      )
    } else if (createExt === '.canvas') {
      await fsWriteFile(safePath, serializeCanvasDocument(createEmptyCanvasDocument()), 'utf-8')
    } else if (createExt === '.drawio' || createExt === '.dio') {
      // 未压缩空图的标准结构（drawio 桌面版 uncompressed 保存格式）：
      // 纯空 <diagram/> 没有模型可解码，必须带最小 mxGraphModel/root 骨架。
      await fsWriteFile(
        safePath,
        '<mxfile host="multideck">\n' +
          '  <diagram name="Page-1">\n' +
          '    <mxGraphModel>\n' +
          '      <root>\n' +
          '        <mxCell id="0"/>\n' +
          '        <mxCell id="1" parent="0"/>\n' +
          '      </root>\n' +
          '    </mxGraphModel>\n' +
          '  </diagram>\n' +
          '</mxfile>\n',
        'utf-8'
      )
    } else if (createExt === '.docx') {
      await fsWriteFile(safePath, Buffer.from(await buildBlankDocx()))
    } else if (createExt === '.xlsx') {
      await fsWriteFile(safePath, await blankXlsxBuffer())
    } else {
      await fsWriteFile(safePath, '', 'utf-8')
    }
    const fileStat = await stat(safePath)
    return {
      id: relPosix,
      name: baseName,
      path: relPosix,
      fullPath: safePath,
      isDirectory: false,
      extension: path.extname(baseName).toLowerCase(),
      size: fileStat.size,
      mtime: fileStat.mtimeMs
    }
  }
}

/**
 * 重命名文件或目录
 * 联动：重命名/移动 .md 文档时，同步迁移其 assets/<文件名>/ 附件目录
 * 守卫：禁止直接对 assets/ 目录做单节点操作（防止误操作导致文档图片失效）
 */
export async function renameNode(
  workspaceRoot: string,
  oldRelativePath: string,
  newRelativePath: string
): Promise<void> {
  const safeOldPath = await assertSafePath(workspaceRoot, oldRelativePath)
  const safeNewPath = await assertSafePath(workspaceRoot, newRelativePath)

  if (safeOldPath === safeNewPath) {
    return
  }

  const oldRelPosix = oldRelativePath.split(path.sep).join('/')
  const oldPathSegments = oldRelPosix.split('/').filter(Boolean)
  if (
    oldPathSegments.includes(ASSETS_DIR_NAME) ||
    isDefaultWorkbenchFolderPath(oldRelPosix) ||
    isDefaultWorkbenchFolderPath(newRelativePath)
  ) {
    throw new Error('默认文件夹受管，不能重命名或移动')
  }

  try {
    await stat(safeOldPath)
  } catch {
    throw new Error(`源文件或目录不存在: ${oldRelativePath}`)
  }

  try {
    await stat(safeNewPath)
    throw new Error(`目标路径已存在: ${newRelativePath}`)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }

  markWorkspaceSelfWrite(workspaceRoot)
  await mkdir(path.dirname(safeNewPath), { recursive: true })
  await renameWithRetry(safeOldPath, safeNewPath)

  const moves = [{
    oldRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), safeOldPath),
    newRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), safeNewPath)
  }]

  if (
    ASSET_CASCADE_EXTENSIONS.has(path.extname(safeOldPath).toLowerCase()) &&
    ASSET_CASCADE_EXTENSIONS.has(path.extname(safeNewPath).toLowerCase())
  ) {
    const movedAssets = await syncAssetsOnRename(safeOldPath, safeNewPath)
    if (movedAssets) {
      moves.push({
        oldRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), movedAssets.oldPath),
        newRelativePath: toPosixRelativePath(path.resolve(workspaceRoot), movedAssets.newPath)
      })
    }
  }

  // 已跟踪文件的移动写入暂存区，避免在 Git 里呈现为删除 + 新增；
  // 未跟踪文件、未安装 Git 或不是仓库时静默跳过，不影响磁盘结果。
  await recordWorkspaceMove(workspaceRoot, moves)
}

/**
 * 文档重命名/移动时，迁移 assets/<文档名>/ 附件目录并重写文档内相对路径
 * - 附件目录无条件迁移（跨目录移动时目录名不变也要搬）
 * - 文档名变化且同目录时，重写 markdown 内 `assets/旧名/` → `assets/新名/`
 */
async function syncAssetsOnRename(
  safeOldPath: string,
  safeNewPath: string
): Promise<{ oldPath: string; newPath: string } | null> {
  const oldName = path.basename(safeOldPath)
  const newName = path.basename(safeNewPath)
  const oldAssetsDir = path.join(path.dirname(safeOldPath), ASSETS_DIR_NAME, oldName)
  const newAssetsDir = path.join(path.dirname(safeNewPath), ASSETS_DIR_NAME, newName)

  let movedAssets: { oldPath: string; newPath: string } | null = null
  if (oldAssetsDir !== newAssetsDir) {
    let oldExists = false
    try {
      await stat(oldAssetsDir)
      oldExists = true
    } catch { /* noop */ }

    if (oldExists) {
      let newExists = false
      try {
        await stat(newAssetsDir)
        newExists = true
      } catch { /* noop */ }

      if (!newExists) {
        try {
          await mkdir(path.dirname(newAssetsDir), { recursive: true })
          await rename(oldAssetsDir, newAssetsDir)
          movedAssets = { oldPath: oldAssetsDir, newPath: newAssetsDir }
        } catch {
          console.warn('[Workbench] 附件目录迁移失败:', oldAssetsDir, '->', newAssetsDir)
        }
      }
    }
  }

  if (oldName !== newName && path.dirname(safeOldPath) === path.dirname(safeNewPath)) {
    try {
      const content = await fsReadFile(safeNewPath, 'utf-8')
      const nextContent = content.split(`assets/${oldName}/`).join(`assets/${newName}/`)
      if (nextContent !== content) {
        await fsWriteFile(safeNewPath, nextContent, 'utf-8')
      }
    } catch {
      console.warn('[Workbench] 文档内容路径替换失败:', safeNewPath)
    }
  }

  return movedAssets
}

export async function deleteNodes(
  workspaceRoot: string,
  relativePaths: string[]
): Promise<{ deleted: string[]; failed: { path: string; error: string }[] }> {
  const deleted: string[] = []
  const failed: { path: string; error: string }[] = []
  if (!relativePaths.length) return { deleted, failed }
  // 父目录已选中时子项必然一并回收，去掉冗余目标避免重复调用 Shell
  const targets = relativePaths.filter(
    (relPath, index) => !relativePaths.some(
      (other, otherIndex) => otherIndex !== index && relPath.startsWith(`${other}/`)
    )
  )

  // 每个条目都要走一次 Shell 回收站调用，串行时几十项会明显拖长；
  // 并发上限取 6，避免同时打开过多 Shell 句柄拖慢整机。
  const DELETE_CONCURRENCY = 6
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (cursor < targets.length) {
      const relPath = targets[cursor++]
      try {
        // 逐个续期，避免长批量删除期间 watcher 把自写事件当成外部改动广播
        markWorkspaceSelfWrite(workspaceRoot)
        await deleteNode(workspaceRoot, relPath)
        deleted.push(relPath)
      } catch (err) {
        failed.push({ path: relPath, error: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(DELETE_CONCURRENCY, targets.length) }, () => worker())
  )
  return { deleted, failed }
}

/**
 * 将外部文件/文件夹复制进工作区（VSCode 风格的拖入 / 粘贴导入）
 * - 递归复制目录；重名自动追加 `-1`/`-2` 后缀，不覆盖既有节点
 * - 跳过应用内部目录与常见依赖/缓存目录；目标侧沿用 assertSafePath 校验
 * - 源路径在工作区内部时视为整目录复制（等价复制粘贴），不执行移动语义
 * 返回导入后的相对路径列表与逐项失败原因
 */
export async function importExternalPaths(
  workspaceRoot: string,
  targetDirRelative: string,
  sourceAbsolutePaths: string[]
): Promise<{ imported: string[]; failed: { path: string; error: string }[]; pairs: Array<{ source: string; target: string }> }> {
  if (targetDirRelative && isDefaultWorkbenchFolderPath(targetDirRelative)) {
    throw new Error('默认文件夹受管，不能导入内容')
  }
  const safeTargetDir = await assertSafePath(workspaceRoot, targetDirRelative)
  const normalizedRoot = path.resolve(workspaceRoot)
  // 复制是逐文件展开的批量写入，整段窗口抑制回声；
  // 复制过程可能较长，在每次 cp 前续期，保证覆盖到最后一笔
  markWorkspaceSelfWrite(workspaceRoot)
  const imported: string[] = []
  const failed: { path: string; error: string }[] = []
  // 工作区内源文件的「源相对路径 → 目标相对路径」配对，供导图绑定克隆使用。
  const pairs: Array<{ source: string; target: string }> = []

  const resolveFreeName = (baseName: string): Promise<string> => allocateFreeName(safeTargetDir, baseName)

  const copyFilter = (src: string): boolean => !isBlockedImportName(path.basename(src))

  // 临界区锁：按目标目录串行化"查空名→cp 落盘"，防止并发粘贴互相覆盖同名副本
  const release = await lockCopyTarget(safeTargetDir)
  try {
    for (const sourcePath of sourceAbsolutePaths) {
      try {
        if (!sourcePath || typeof sourcePath !== 'string' || hasControlCharacters(sourcePath)) {
          failed.push({ path: String(sourcePath), error: '非法的源路径' })
          continue
        }
        const resolvedSrc = path.resolve(sourcePath)
        const srcStat = await stat(resolvedSrc)
        const srcBase = path.basename(resolvedSrc)
        if (isBlockedImportName(srcBase)) {
          failed.push({ path: sourcePath, error: '已忽略的系统目录/文件' })
          continue
        }
        // 源在工作区内部且目标即其当前父目录 → 等价"原地粘贴"，允许复制为 -1 副本
        // 若源是目录且目标位于其内部 → 禁止（防自我包含）
        if (
          srcStat.isDirectory() &&
          (safeTargetDir === resolvedSrc || safeTargetDir.startsWith(resolvedSrc + path.sep))
        ) {
          failed.push({ path: sourcePath, error: '不能将文件夹复制到其自身内部' })
          continue
        }

        const freeName = await resolveFreeName(srcBase)
        const destPath = path.join(safeTargetDir, freeName)
        markWorkspaceSelfWrite(workspaceRoot)
        await cp(resolvedSrc, destPath, { recursive: true, filter: copyFilter })
        const targetRelative = toPosixRelativePath(normalizedRoot, destPath)
        imported.push(targetRelative)
        const sourceRelative = path.relative(normalizedRoot, resolvedSrc)
        if (!sourceRelative.startsWith('..') && !path.isAbsolute(sourceRelative)) {
          pairs.push({ source: toPosixRelativePath(normalizedRoot, resolvedSrc), target: targetRelative })
        }
      } catch (err) {
        failed.push({ path: sourcePath, error: err instanceof Error ? err.message : String(err) })
      }
    }
  } finally {
    release()
  }

  return { imported, failed, pairs }
}

/**
 * 把一个节点从源工作区移动到另一个工作区根目录（跨工作区移动）。
 * - 目标根不存在或不可写时直接失败，不产生半成品
 * - 同盘优先 rename，跨盘/rename 不可用时退回 cp + rm
 * - 重名自动追加 `-1`/`-2` 后缀，不覆盖目标工作区既有节点
 * - 附带 `assets/<文档名>/` 附件目录一起搬走，避免图片失效
 * 返回落盘后的目标相对路径与是否真正移动成功
 */
export async function moveNodeAcrossWorkspaces(
  sourceWorkspaceRoot: string,
  targetWorkspaceRoot: string,
  relativePath: string
): Promise<{ targetRelativePath: string }> {
  const sourceRoot = path.resolve(sourceWorkspaceRoot)
  const targetRoot = path.resolve(targetWorkspaceRoot)
  if (!sourceWorkspaceRoot || !targetWorkspaceRoot || !relativePath) {
    throw new Error('跨工作区移动参数无效')
  }
  if (isDefaultWorkbenchFolderPath(relativePath)) {
    throw new Error('默认文件夹受管，不能移动')
  }
  if (normalizeWatchKey(sourceRoot) === normalizeWatchKey(targetRoot)) {
    throw new Error('目标工作区与当前工作区相同')
  }
  // 两个工作区互为父子目录时，移动会落进源工作区内部或反之，直接拒绝。
  const isInside = (child: string, parent: string): boolean => {
    const sep = path.sep
    const parentKey = normalizeWatchKey(parent.endsWith(sep) ? parent : parent + sep)
    return normalizeWatchKey(child.endsWith(sep) ? child : child + sep).startsWith(parentKey)
  }
  if (isInside(sourceRoot, targetRoot) || isInside(targetRoot, sourceRoot)) {
    throw new Error('两个工作区目录互相包含，无法跨工作区移动')
  }
  const targetInfo = await stat(targetRoot).catch(() => null)
  if (!targetInfo?.isDirectory()) throw new Error('目标工作区不存在')
  if (!(await directoryWritable(targetRoot))) throw new Error('目标工作区不可写')

  const safeSource = await assertSafePath(sourceRoot, relativePath)
  const sourceInfo = await stat(safeSource)
  if (sourceInfo.isDirectory()) {
    throw new Error('暂不支持跨工作区移动文件夹')
  }
  const sourceName = path.basename(safeSource)
  if (isBlockedImportName(sourceName)) {
    throw new Error('已忽略的系统目录/文件')
  }

  markWorkspaceSelfWrite(sourceRoot)
  markWorkspaceSelfWrite(targetRoot)

  const release = await lockCopyTarget(targetRoot)
  let destPath: string
  let destName: string
  try {
    destName = await allocateFreeName(targetRoot, sourceName)
    destPath = path.join(targetRoot, destName)
    await movePath(safeSource, destPath)
  } finally {
    release()
  }

  // 文档附件目录：与 renameNode 的联动一致，搬 assets/<文档名>/。
  if (ASSET_CASCADE_EXTENSIONS.has(path.extname(safeSource).toLowerCase())) {
    const assetsName = path.basename(safeSource)
    const sourceAssets = path.join(path.dirname(safeSource), ASSETS_DIR_NAME, assetsName)
    const targetAssets = path.join(targetRoot, ASSETS_DIR_NAME, destName)
    const assetsInfo = await stat(sourceAssets).catch(() => null)
    if (assetsInfo?.isDirectory() && !(await stat(targetAssets).catch(() => null))) {
      try {
        await mkdir(path.dirname(targetAssets), { recursive: true })
        await movePath(sourceAssets, targetAssets)
      } catch (error) {
        console.warn('[Workbench] 跨工作区附件目录迁移失败:', sourceAssets, '->', targetAssets, error)
      }
    }
  }

  // 目标已有同名文件时名字会加 `-n` 后缀，正文里的 assets 引用要跟着改，否则图片失效。
  // HTML 等文本格式同样引用同目录 assets/，不限于 Markdown。
  if (destName !== sourceName && isTextAssetReference(destPath)) {
    try {
      const content = await fsReadFile(destPath, 'utf-8')
      const nextContent = content
        .split(`assets/${sourceName}/`).join(`assets/${destName}/`)
        .split(encodeURI(`assets/${sourceName}/`)).join(encodeURI(`assets/${destName}/`))
      if (nextContent !== content) await fsWriteFile(destPath, nextContent, 'utf-8')
    } catch (error) {
      console.warn('[Workbench] 跨工作区文档附件引用改写失败:', destPath, error)
    }
  }

  return { targetRelativePath: destName }
}

function isTextAssetReference(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase()
  return MARKDOWN_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(ext) || ['.html', '.htm'].includes(ext)
}

export async function allocateFreeName(targetDir: string, baseName: string): Promise<string> {
  const ext = path.extname(baseName)
  const stem = ext ? baseName.slice(0, -ext.length) : baseName
  let candidate = baseName
  let counter = 1
  for (;;) {
    const exists = await stat(path.join(targetDir, candidate)).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      }
    )
    if (!exists) return candidate
    candidate = `${stem}-${counter}${ext}`
    counter++
  }
}

/**
 * 移动单个路径：同盘 rename 最快；跨盘 rename 会抛 EXDEV，退回复制后删除。
 * 复制先落临时名再改名，避免中途失败在目标侧留下半个文件。
 */
async function movePath(sourcePath: string, targetPath: string): Promise<void> {
  try {
    await rename(sourcePath, targetPath)
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EXDEV') throw error
  }
  const temporary = `${targetPath}.${randomUUID()}.moving`
  try {
    // 移动语义必须内容完整：不带 isBlockedImportName 排除过滤（那是导入/复制的规则），
    // 否则 .git/node_modules 等被跳过而源被整体删除，数据直接丢失
    await cp(sourcePath, temporary, { recursive: true })
    await rename(temporary, targetPath)
  } finally {
    await rm(temporary, { recursive: true, force: true }).catch(() => undefined)
  }
  // 跨盘复制成功后源文件仍可能被占用；删不掉就回滚目标副本，避免同一文件在两处各留一份。
  try {
    await rm(sourcePath, { recursive: true, force: true })
  } catch (error) {
    await rm(targetPath, { recursive: true, force: true }).catch(() => undefined)
    throw new Error(
      `源文件无法删除（可能被其他程序占用），已取消移动：${error instanceof Error ? error.message : String(error)}`
    )
  }
}

/**
 * 将文件或目录安全移入系统回收站 (Trash)
 * 联动：删除 .md 文档时，连带回收其 assets/<文件名>/ 附件目录，避免孤儿目录
 */
export async function deleteNode(workspaceRoot: string, relativePath: string): Promise<void> {
  if (isMultideckProtectedPath(relativePath)) {
    throw new Error('项目数据目录受管，不能删除')
  }
  const safePath = await assertSafePath(workspaceRoot, relativePath)

  let info
  try {
    info = await stat(safePath)
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return
    }
    throw err
  }

  // `.multideck` 下除内部状态外都是用户自己的数据，允许整目录回收，
  // 不受“默认目录需为空才可删”的限制。
  const emptyOnlyDefaultFolder = isDefaultWorkbenchFolderPath(relativePath) && !isMultideckPath(relativePath)
  if (emptyOnlyDefaultFolder && info.isDirectory() && !(await isDirectoryEmpty(safePath))) {
    throw new Error('默认文件夹仅在为空时可删除')
  }

  markWorkspaceSelfWrite(workspaceRoot)
  await shell.trashItem(safePath)

  if (ASSET_CASCADE_EXTENSIONS.has(path.extname(safePath).toLowerCase())) {
    const assetsDir = path.join(
      path.dirname(safePath),
      ASSETS_DIR_NAME,
      path.basename(safePath)
    )
    try {
      await stat(assetsDir)
      await shell.trashItem(assetsDir)
    } catch {
      // 附件目录不存在或已被回收，静默忽略
    }
  }
}

// ---------------------------------------------------------------------------
// 字节级文件操作（脚本运行拦截链的副本读写/清扫）
//
// 与文本 readFile/writeFile 的区别：不做编码解码（GBK 批处理等保真往返）、
// 不连带导图指纹刷新与批注生命周期——服务目标是编排层自管的衍生工件，
// 安全边界与文本写入一致（工作区内 assertSafePath 校验）。
// ---------------------------------------------------------------------------

/** 字节读取上限：脚本文件不会接近此量级，防御超大文件占内存 */
const RAW_BYTES_MAX_BYTES = 4 * 1024 * 1024

/** 读取文件原始字节（工作区内），无编码转换；超限/目录报错 */
export async function readRawFileBytes(
  workspaceRoot: string,
  relativePath: string
): Promise<{ bytes: Uint8Array; size: number; mtime: number }> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath)
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，无法作为文件读取')
  }
  if (fileStat.size > RAW_BYTES_MAX_BYTES) {
    throw new Error('文件超过 4MB 字节读取上限')
  }
  const buffer = await fsReadFile(safePath)
  return {
    bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length),
    size: fileStat.size,
    mtime: fileStat.mtimeMs
  }
}

/** 写入原始字节（工作区内）：临时文件 + rename 原子替换，二进制直写不做编码处理 */
export async function writeRawFileBytes(
  workspaceRoot: string,
  relativePath: string,
  bytes: Uint8Array
): Promise<void> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  if (!ArrayBuffer.isView(bytes) || bytes.byteLength === 0) {
    throw new Error('写入内容无效')
  }
  if (bytes.byteLength > RAW_BYTES_MAX_BYTES) {
    throw new Error('写入内容超过 4MB 上限')
  }
  markWorkspaceSelfWrite(workspaceRoot)
  const parentDir = path.dirname(safePath)
  await mkdir(parentDir, { recursive: true })
  const tempFile = path.join(parentDir, `.${path.basename(safePath)}.${randomUUID()}.tmp`)
  try {
    await fsWriteFile(tempFile, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    await rename(tempFile, safePath)
  } catch (err) {
    try {
      await fsWriteFile(safePath, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    } catch {
      throw err
    }
  }
}

/** 强制删除单个文件（不进回收站、不递归目录）：编排层衍生工件清扫专用 */
export async function deleteRawFile(
  workspaceRoot: string,
  relativePath: string
): Promise<boolean> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const fileStat = await stat(safePath).catch(() => null)
  if (!fileStat) return false
  if (fileStat.isDirectory()) {
    throw new Error('目标是目录，拒绝强制删除')
  }
  markWorkspaceSelfWrite(workspaceRoot)
  await rm(safePath, { force: true })
  return true
}

/** 读取目录下的条目名清单（不递归）；目录不存在返回空数组 */
export async function listDirectoryEntryNames(
  workspaceRoot: string,
  relativePath: string
): Promise<string[]> {
  try {
    const safePath = await assertSafePath(workspaceRoot, relativePath)
    const entries = await readdir(safePath)
    return entries
  } catch {
    return []
  }
}

/**
 * 将图片数据（base64 PNG/JPEG 等）写入工作区 assets 目录
 * - 渲染层传入 dataUrl / base64 字符串，或 sourceUrl（http(s) 远程图片，主进程代为拉取）
 * - 自动按文档相对路径归档到 文档同级/assets/<文档名>/ 下
 * - 返回可插入 Markdown 的相对路径与缩略图 dataUrl（用于编辑器内预览）
 */
export async function saveImage(
  workspaceRoot: string,
  documentRelativePath: string,
  payload: { dataUrl?: string; base64?: string; sourceUrl?: string; fileName?: string }
): Promise<{ relativePath: string; thumbnailDataUrl: string }> {
  const safeDocPath = await assertSafePath(workspaceRoot, documentRelativePath)
  const docDir = path.dirname(safeDocPath)
  const docBaseName = path.basename(safeDocPath)
  const assetsDir = path.join(docDir, ASSETS_DIR_NAME, docBaseName)
  markWorkspaceSelfWrite(workspaceRoot)
  await mkdir(assetsDir, { recursive: true })

  let buffer: Buffer
  let ext = '.png'
  let sourceUrlName = ''
  if (payload.sourceUrl) {
    let parsed: URL
    try {
      parsed = new URL(payload.sourceUrl)
    } catch {
      throw new Error('非法的图片地址')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('仅支持 http(s) 图片地址')
    let response: Response
    try {
      response = await fetch(payload.sourceUrl, { signal: AbortSignal.timeout(30_000) })
    } catch {
      throw new Error('图片下载失败，请检查网络')
    }
    if (!response.ok) throw new Error(`图片下载失败: ${response.status}`)
    buffer = Buffer.from(await response.arrayBuffer())
    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    const mimeSubtype = contentType.startsWith('image/') ? contentType.slice('image/'.length) : ''
    const mimeToExt: Record<string, string> = {
      'png': '.png', 'jpeg': '.jpg', 'jpg': '.jpg', 'gif': '.gif',
      'webp': '.webp', 'svg+xml': '.svg', 'x-icon': '.ico', 'bmp': '.bmp',
      'avif': '.avif', 'tiff': '.tiff', 'tif': '.tif'
    }
    let base = ''
    try {
      base = decodeURIComponent(path.posix.basename(parsed.pathname) || '')
    } catch {
      base = path.posix.basename(parsed.pathname) || ''
    }
    const baseExt = path.extname(base).toLowerCase()
    ext = mimeToExt[mimeSubtype] || (/^\.(png|jpe?g|gif|webp|svg|bmp|avif|ico|tiff?)$/.test(baseExt) ? baseExt : '.png')
    sourceUrlName = base.replace(/\.[a-z0-9]+$/i, '')
  } else if (payload.dataUrl) {
    const m = payload.dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/)
    if (!m) throw new Error('非法的图片 dataUrl')
    const mime = m[1].toLowerCase()
    buffer = Buffer.from(m[2], 'base64')
    const mimeToExt: Record<string, string> = {
      'png': '.png', 'jpeg': '.jpg', 'jpg': '.jpg', 'gif': '.gif',
      'webp': '.webp', 'svg+xml': '.svg', 'x-icon': '.ico', 'bmp': '.bmp',
      'avif': '.avif', 'tiff': '.tiff', 'tif': '.tif'
    }
    ext = mimeToExt[mime] || '.png'
  } else if (payload.base64) {
    buffer = Buffer.from(payload.base64, 'base64')
  } else {
    throw new Error('缺少图片数据')
  }
  if (!buffer.length) throw new Error('图片数据为空')
  if (buffer.length > 50 * 1024 * 1024) throw new Error('图片超过 50MB 上限')

  const rawName = payload.fileName?.trim() || sourceUrlName
  const isGenericPasteName = !rawName || /^(image|pasted|clipboard|unnamed)(\.|$)/i.test(rawName)
  const baseName = isGenericPasteName
    ? formatPastedImageName()
    : path.basename(rawName, path.extname(rawName)).replace(/[<>:"/\\|?*]/g, '') || 'image'
  let fileName = `${baseName}${ext}`
  let targetPath = path.join(assetsDir, fileName)
  let counter = 1
  for (;;) {
    try {
      await stat(targetPath)
      fileName = `${baseName}-${counter}${ext}`
      targetPath = path.join(assetsDir, fileName)
      counter++
    } catch {
      break
    }
  }

  await fsWriteFile(targetPath, buffer)

  let thumbnailDataUrl = ''
  try {
    const img = nativeImage.createFromBuffer(buffer)
    if (!img.isEmpty()) {
      const size = img.getSize()
      const maxW = 800
      if (size.width > maxW) {
        const resized = img.resize({ width: maxW, quality: 'good' })
        thumbnailDataUrl = `data:image/png;base64,${resized.toPNG().toString('base64')}`
      } else {
        thumbnailDataUrl = `data:image/png;base64,${img.toPNG().toString('base64')}`
      }
    }
  } catch {
    // 缩略图失败不阻断，编辑器可退化为按路径占位
  }

  const relPosix = toPosixRelativePath(docDir, targetPath)
  return { relativePath: relPosix, thumbnailDataUrl }
}

export async function importImageFile(
  workspaceRoot: string,
  documentRelativePath: string,
  sourceAbsolutePath: string
): Promise<{ relativePath: string; thumbnailDataUrl: string }> {
  const safeDocPath = await assertSafePath(workspaceRoot, documentRelativePath)
  const docDir = path.dirname(safeDocPath)
  const docBaseName = path.basename(safeDocPath)
  const assetsDir = path.join(docDir, ASSETS_DIR_NAME, docBaseName)
  markWorkspaceSelfWrite(workspaceRoot)
  await mkdir(assetsDir, { recursive: true })

  const srcStat = await stat(sourceAbsolutePath)
  if (!srcStat.isFile()) throw new Error('源目标不是文件')
  if (srcStat.size > 50 * 1024 * 1024) throw new Error('图片超过 50MB 上限')

  const srcExt = path.extname(sourceAbsolutePath).toLowerCase()
  const baseName = path.basename(sourceAbsolutePath, srcExt).replace(/[<>:"/\\|?*]/g, '') || 'image'
  let fileName = `${baseName}${srcExt || '.png'}`
  let targetPath = path.join(assetsDir, fileName)
  let counter = 1
  for (;;) {
    try {
      await stat(targetPath)
      fileName = `${baseName}-${counter}${srcExt || '.png'}`
      targetPath = path.join(assetsDir, fileName)
      counter++
    } catch {
      break
    }
  }

  const buffer = await fsReadFile(sourceAbsolutePath)
  await fsWriteFile(targetPath, buffer)

  let thumbnailDataUrl = ''
  try {
    const img = nativeImage.createFromBuffer(buffer)
    if (!img.isEmpty()) {
      const size = img.getSize()
      const maxW = 800
      if (size.width > maxW) {
        const resized = img.resize({ width: maxW, quality: 'good' })
        thumbnailDataUrl = `data:image/png;base64,${resized.toPNG().toString('base64')}`
      } else {
        thumbnailDataUrl = `data:image/png;base64,${img.toPNG().toString('base64')}`
      }
    }
  } catch {
    // 静默失败
  }

  const relPosix = toPosixRelativePath(docDir, targetPath)
  return { relativePath: relPosix, thumbnailDataUrl }
}

export async function revealFile(workspaceRoot: string, relativePath: string): Promise<void> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  shell.showItemInFolder(safePath)
}

export async function openFileInSystem(workspaceRoot: string, relativePath: string): Promise<void> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  const err = await shell.openPath(safePath)
  if (err) {
    throw new Error(err)
  }
}

/**
 * 把外部绝对路径列表"移动"进工作区目标目录（剪切粘贴语义）：
 * - 同盘 rename，跨盘退回 cp + rm（movePath 已处理 EXDEV 与回滚）
 * - 重名自动追加 `-n` 后缀，不覆盖目标侧既有节点
 * - 源已在目标目录（原地剪切粘贴）时静默跳过
 * - 返回工作区内发生的移动配对，供导图绑定/标注迁移
 */
export async function moveExternalPaths(
  workspaceRoot: string,
  targetDirRelative: string,
  sourceAbsolutePaths: string[]
): Promise<{ moved: string[]; failed: { path: string; error: string }[]; movePairs: Array<{ source: string; target: string }> }> {
  const safeTargetDir = await assertSafePath(workspaceRoot, targetDirRelative)
  const normalizedRoot = path.resolve(workspaceRoot)
  markWorkspaceSelfWrite(workspaceRoot)
  const moved: string[] = []
  const failed: { path: string; error: string }[] = []
  const movePairs: Array<{ source: string; target: string }> = []

  const release = await lockCopyTarget(safeTargetDir)
  try {
    for (const sourcePath of sourceAbsolutePaths) {
      try {
        if (!sourcePath || typeof sourcePath !== 'string' || hasControlCharacters(sourcePath)) {
          failed.push({ path: String(sourcePath), error: '非法的源路径' })
          continue
        }
        const resolvedSrc = path.resolve(sourcePath)
        const srcStat = await stat(resolvedSrc)
        const srcBase = path.basename(resolvedSrc)
        if (isBlockedImportName(srcBase)) {
          failed.push({ path: sourcePath, error: '已忽略的系统目录/文件' })
          continue
        }
        // 目标位于源目录内部 → 禁止（防自我包含；Windows 比较统一小写）
        if (
          srcStat.isDirectory() &&
          (
            safeTargetDir.toLowerCase() === resolvedSrc.toLowerCase() ||
            safeTargetDir.toLowerCase().startsWith(resolvedSrc.toLowerCase() + path.sep)
          )
        ) {
          failed.push({ path: sourcePath, error: '不能将文件夹移动到其自身内部' })
          continue
        }
        // Windows 大小写不敏感：比较前统一小写，避免剪贴板路径与工作区大小写错配导致原地改名
        if (path.dirname(resolvedSrc).toLowerCase() === safeTargetDir.toLowerCase()) {
          continue
        }

        const freeName = await allocateFreeName(safeTargetDir, srcBase)
        const destPath = path.join(safeTargetDir, freeName)
        markWorkspaceSelfWrite(workspaceRoot)
        await movePath(resolvedSrc, destPath)
        const targetRelative = toPosixRelativePath(normalizedRoot, destPath)
        moved.push(targetRelative)
        const sourceRelative = path.relative(normalizedRoot, resolvedSrc)
        if (!sourceRelative.startsWith('..') && !path.isAbsolute(sourceRelative)) {
          movePairs.push({ source: toPosixRelativePath(normalizedRoot, resolvedSrc), target: targetRelative })
        }
      } catch (err) {
        failed.push({ path: sourcePath, error: err instanceof Error ? err.message : String(err) })
      }
    }
  } finally {
    release()
  }

  return { moved, failed, movePairs }
}
