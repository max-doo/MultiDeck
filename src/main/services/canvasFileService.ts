/**
 * 画布文件与资产服务（主进程）：
 * - SHA-256 修订基线 + per-path 串行保存队列（防并发覆盖）
 * - 原子写盘（同目录临时文件 + rename + 失败保留原件）与 BOM 保真
 * - 截图/粘贴图片安全落盘到 画布资源/<画布名>/
 * 严禁反向导入 workbenchService.ts。
 */
import path from 'path'
import { createHash, randomUUID } from 'crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import {
  CANVAS_ASSET_MAX_BYTES,
  CANVAS_MAX_BYTES,
  CANVAS_RESOURCES_DIR,
  type CanvasReadResult,
  type CanvasSaveAssetPayload,
  type CanvasSaveAssetResult,
  type CanvasSaveResult
} from '../../shared/types/canvas'
import { assertSafePath, toPosixRelativePath } from './workbench/workspacePaths'
import { markWorkspaceSelfWrite } from './workbench/workspaceWatcher'
import { toWorkbenchFileUrl } from './workbench/fileProtocol'

const ALLOWED_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])
const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg'
}

const canvasSaveLocks = new Map<string, Promise<unknown>>()

function withCanvasPathLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const prev = canvasSaveLocks.get(lockKey) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(task)
  canvasSaveLocks.set(lockKey, next)
  return next.finally(() => {
    if (canvasSaveLocks.get(lockKey) === next) {
      canvasSaveLocks.delete(lockKey)
    }
  })
}

export function computeCanvasRevision(content: string): string {
  const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
  return createHash('sha256').update(clean, 'utf8').digest('hex')
}

function assertCanvasExtension(filePath: string): void {
  if (!filePath.toLowerCase().endsWith('.canvas')) {
    throw new Error('仅支持读写 .canvas 画布文件')
  }
}

function stripControlChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code > 0x1f && code !== 0x7f) out += input[i]
  }
  return out
}

function sanitizeFileStem(name: string): string {
  const cleaned = stripControlChars(name)
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 48)
  return cleaned || 'canvas'
}

export async function readCanvasFile(
  workspaceRoot: string,
  relativePath: string
): Promise<CanvasReadResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  assertCanvasExtension(safePath)
  const info = await stat(safePath)
  if (!info.isFile()) {
    throw new Error('目标不是普通文件')
  }
  if (info.size > CANVAS_MAX_BYTES) {
    throw new Error(`画布文件超过 ${Math.round(CANVAS_MAX_BYTES / 1024 / 1024)}MB 上限`)
  }
  const buf = await readFile(safePath)
  let content = buf.toString('utf8')
  if (content.charCodeAt(0) === 0xfeff) {
    content = content.slice(1)
  }
  return {
    content,
    revision: computeCanvasRevision(content),
    mtime: info.mtimeMs,
    size: info.size
  }
}

export async function saveCanvasFile(
  workspaceRoot: string,
  relativePath: string,
  content: string,
  expectedRevision?: string | null,
  force = false
): Promise<CanvasSaveResult> {
  const safePath = await assertSafePath(workspaceRoot, relativePath)
  assertCanvasExtension(safePath)

  const cleanContent = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content
  const byteSize = Buffer.byteLength(cleanContent, 'utf8')
  if (byteSize > CANVAS_MAX_BYTES) {
    throw new Error(`画布内容超出 ${Math.round(CANVAS_MAX_BYTES / 1024 / 1024)}MB 上限，请拆分或打包为子画布`)
  }

  const lockKey = process.platform === 'win32' ? safePath.toLowerCase() : safePath
  return withCanvasPathLock(lockKey, async () => {
    let existingExists = false
    let bomPrefix = ''
    let diskContent = ''
    let diskRevision = ''
    try {
      const info = await stat(safePath)
      if (info.isFile()) {
        existingExists = true
        if (info.size > CANVAS_MAX_BYTES) throw new Error('磁盘画布超过大小上限，请另存副本')
        const raw = await readFile(safePath, 'utf8')
        bomPrefix = raw.charCodeAt(0) === 0xfeff ? '\uFEFF' : ''
        diskContent = raw.slice(bomPrefix.length)
        diskRevision = computeCanvasRevision(diskContent)
      } else {
        throw new Error('目标不是普通文件')
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err
      }
    }

    // 无修订基线只允许新建。文件在编辑期间被移走时，不在旧路径偷偷重建。
    if (!force && (existingExists ? diskRevision !== expectedRevision : !!expectedRevision)) {
      return {
        saved: false,
        conflict: true,
        diskContent,
        diskRevision,
        error: existingExists ? '磁盘画布已更改' : '画布已被移动或删除'
      }
    }

    markWorkspaceSelfWrite(workspaceRoot)
    const parentDir = path.dirname(safePath)
    await mkdir(parentDir, { recursive: true })
    if (byteSize + Buffer.byteLength(bomPrefix) > CANVAS_MAX_BYTES) {
      throw new Error('含 BOM 的画布超过大小上限，请拆分或另存副本')
    }
    const payload = bomPrefix + cleanContent

    const tempFile = path.join(parentDir, `.${path.basename(safePath)}.${randomUUID()}.tmp`)
    try {
      await writeFile(tempFile, payload, 'utf8')
      await rename(tempFile, safePath)
    } catch (err) {
      await rm(tempFile, { force: true }).catch(() => undefined)
      throw err
    }

    const updatedStat = await stat(safePath)
    return {
      saved: true,
      revision: computeCanvasRevision(cleanContent),
      mtime: updatedStat.mtimeMs,
      size: updatedStat.size
    }
  })
}

export async function saveCanvasAsset(
  workspaceRoot: string,
  canvasRelativePath: string,
  payload: CanvasSaveAssetPayload
): Promise<CanvasSaveAssetResult> {
  const safeCanvasPath = await assertSafePath(workspaceRoot, canvasRelativePath)
  const canvasStem = sanitizeFileStem(path.basename(safeCanvasPath, path.extname(safeCanvasPath)))
  const prefix = sanitizeFileStem(payload.fileNamePrefix || '截图')

  let buffer: Buffer
  let ext = payload.ext ? (payload.ext.startsWith('.') ? payload.ext.toLowerCase() : `.${payload.ext.toLowerCase()}`) : ''

  if (payload.bytes && payload.bytes.byteLength > 0) {
    buffer = Buffer.from(payload.bytes)
  } else if (payload.dataUrl && payload.dataUrl.startsWith('data:')) {
    const match = payload.dataUrl.match(/^data:([^;,]+)(;base64)?,(.*)$/s)
    if (!match) {
      throw new Error('无效的图片 data URL')
    }
    const mime = match[1].toLowerCase()
    const isBase64 = Boolean(match[2])
    const dataPart = match[3]
    if (!ext && MIME_TO_EXT[mime]) {
      ext = MIME_TO_EXT[mime]
    }
    buffer = isBase64 ? Buffer.from(dataPart, 'base64') : Buffer.from(decodeURIComponent(dataPart), 'utf8')
  } else {
    throw new Error('缺少图片数据')
  }

  if (!ext || !ALLOWED_IMAGE_EXTS.has(ext)) {
    throw new Error(`不支持的图片格式: ${ext || '未知'}`)
  }
  if (buffer.byteLength === 0 || buffer.byteLength > CANVAS_ASSET_MAX_BYTES) {
    throw new Error(`图片大小超出限制（最大 ${Math.round(CANVAS_ASSET_MAX_BYTES / 1024 / 1024)}MB）`)
  }

  const stamp = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const datePart = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}`
  const shortId = randomUUID().replace(/-/g, '').slice(0, 6)
  const relCandidate = `${CANVAS_RESOURCES_DIR}/${canvasStem}/${prefix}-${datePart}-${shortId}${ext}`
  const safeTarget = await assertSafePath(workspaceRoot, relCandidate)

  markWorkspaceSelfWrite(workspaceRoot)
  await mkdir(path.dirname(safeTarget), { recursive: true })
  await writeFile(safeTarget, buffer)

  const normalizedRoot = path.resolve(workspaceRoot)
  const relPosix = toPosixRelativePath(normalizedRoot, safeTarget)
  return {
    relativePath: relPosix,
    fileUrl: toWorkbenchFileUrl(safeTarget),
    size: buffer.byteLength
  }
}
