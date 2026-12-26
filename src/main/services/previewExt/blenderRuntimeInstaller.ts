import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { crc32, inflateRawSync } from 'node:zlib'
import { fetchWithValidatedRedirects, type RedirectPolicy } from '../../updater/http'
import type { PreviewExtensionExternalConverter } from '../../../shared/types/previewExtension'
import { findPortableBlenderExe } from './blendExtractService'

export const BLENDER_PORTABLE_RUNTIME_DIR = 'portable-win64'
export const BLENDER_PORTABLE_CONCURRENCY = 8
export const BLENDER_PORTABLE_PART_BYTES = 8 * 1024 * 1024
export const BLENDER_PORTABLE_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
export const BLENDER_PORTABLE_MAX_ENTRY_BYTES = 512 * 1024 * 1024
export const BLENDER_PORTABLE_MAX_FILES = 30_000

export const OFFICIAL_BLENDER_PORTABLE_WIN64: PreviewExtensionExternalConverter = {
  id: 'blender-portable-win64',
  version: '5.2.6',
  url: 'https://download.blender.org/release/Blender5.2/blender-5.2.6-windows-x64.zip',
  sizeBytes: 405737032,
  sha256: '005457c5228eb777adadc3587a8d8eef864cac730b92001f6cffd1918c1f033e',
  homepage: 'https://download.blender.org/release/Blender5.2/',
  licenseNote: 'Blender 以 GPL-3.0 发布，将从 Blender 官方服务器下载原包并校验哈希'
}

export interface PortableRuntimePaths {
  exePath: string | null
  version: string | null
  dir: string
}

export interface BlenderPortableInstallerDeps {
  runtimeRoot: string
  fetchImpl?: typeof fetch
  stallTimeoutMs?: number
  concurrency?: number
  partBytes?: number
  maxTotalBytes?: number
  allowedHosts?: string[]
  assetProtocol?: 'https:' | 'http:'
  now?: () => number
}

export interface PortableDownloadProgress {
  phase: 'downloading' | 'verifying' | 'extracting'
  receivedBytes?: number
  totalBytes?: number
}

interface ZipEntry {
  name: string
  flags: number
  method: number
  crc32: number
  compressedSize: number
  uncompressedSize: number
  localHeaderOffset: number
  externalAttr: number
}

export function parseZipCentralDirectory(buffer: Buffer, fileOffset = 0): ZipEntry[] {
  let eocd = -1
  const minOffset = Math.max(0, buffer.length - 65557)
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('便携包 ZIP 结束记录缺失')
  const disk = buffer.readUInt16LE(eocd + 4)
  const cdDisk = buffer.readUInt16LE(eocd + 6)
  const count = buffer.readUInt16LE(eocd + 10)
  const cdSize = buffer.readUInt32LE(eocd + 12)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (disk !== 0 || cdDisk !== 0 || count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('便携包 ZIP 使用了多卷或 Zip64 目录')
  }
  if (cdOffset < fileOffset) throw new Error('便携包 ZIP 目录偏移异常')
  if (count > BLENDER_PORTABLE_MAX_FILES) throw new Error('便携包文件数量超出限制')

  const entries: ZipEntry[] = []
  let pos = cdOffset - fileOffset
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('便携包 ZIP 目录项损坏')
    }
    const flags = buffer.readUInt16LE(pos + 8)
    const method = buffer.readUInt16LE(pos + 10)
    const crc = buffer.readUInt32LE(pos + 16)
    const compressedSize = buffer.readUInt32LE(pos + 20)
    const uncompressedSize = buffer.readUInt32LE(pos + 24)
    const fnLen = buffer.readUInt16LE(pos + 28)
    const exLen = buffer.readUInt16LE(pos + 30)
    const cmLen = buffer.readUInt16LE(pos + 32)
    const externalAttr = buffer.readUInt32LE(pos + 38)
    const localHeaderOffset = buffer.readUInt32LE(pos + 42)
    const name = buffer.toString('utf8', pos + 46, pos + 46 + fnLen)
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new Error('便携包 ZIP64 条目暂不支持')
    }
    entries.push({
      name,
      flags,
      method,
      crc32: crc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      externalAttr
    })
    pos += 46 + fnLen + exLen + cmLen
  }
  return entries
}

function safeZipRelativePath(rawName: string): { path: string; unsafe: boolean } {
  const normalized = rawName.replace(/\\/g, '/')
  const segments = normalized.split('/').filter((s) => s !== '' && s !== '.')
  const unsafe =
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized) ||
    segments.some((s) => s === '..' || s.includes('\0')) ||
    [...normalized].some((c) => c.charCodeAt(0) < 32)
  return { path: segments.slice(1).join('/'), unsafe }
}

export class BlenderPortableInstaller {
  private readonly fetchImpl: typeof fetch
  private readonly stallTimeoutMs: number
  private readonly concurrency: number
  private readonly partBytes: number
  private readonly maxTotalBytes: number
  private readonly policy: RedirectPolicy
  private controller: AbortController | null = null
  private running = false

  constructor(private readonly deps: BlenderPortableInstallerDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch
    this.stallTimeoutMs = deps.stallTimeoutMs ?? 45_000
    this.concurrency = deps.concurrency ?? BLENDER_PORTABLE_CONCURRENCY
    this.partBytes = deps.partBytes ?? BLENDER_PORTABLE_PART_BYTES
    this.maxTotalBytes = deps.maxTotalBytes ?? BLENDER_PORTABLE_MAX_TOTAL_BYTES
    this.policy = {
      allowedHosts: deps.allowedHosts ?? ['download.blender.org'],
      protocol: deps.assetProtocol ?? 'https:'
    }
  }

  get portableDir(): string {
    return join(this.deps.runtimeRoot, BLENDER_PORTABLE_RUNTIME_DIR)
  }

  getInstalledPortable(): PortableRuntimePaths {
    const exePath = findPortableBlenderExe(this.portableDir)
    return { exePath, version: exePath ? readMarkerVersion(this.portableDir) : null, dir: this.portableDir }
  }

  get downloading(): boolean {
    return this.running
  }

  cancel(): boolean {
    if (!this.controller) return false
    this.controller.abort()
    return true
  }

  async install(
    info: PreviewExtensionExternalConverter = OFFICIAL_BLENDER_PORTABLE_WIN64,
    onProgress: (progress: PortableDownloadProgress) => void = () => undefined
  ): Promise<{ exePath: string; version: string }> {
    if (this.running) throw new Error('便携版 Blender 正在下载中')
    if (info.id !== 'blender-portable-win64') throw new Error('便携版运行时标识无效')
    if (info.sizeBytes <= 0 || info.sizeBytes > this.maxTotalBytes) throw new Error('便携包大小超出限制')
    const url = new URL(info.url)
    if (!this.policy.allowedHosts.includes(url.host) || url.protocol !== this.policy.protocol) {
      throw new Error('便携包下载地址不受信任')
    }

    // Reusing an already verified portable runtime is free of network requests.
    // The marker is written only after the official zip hash and contents are verified.
    const existing = this.getInstalledPortable()
    const marker = readPortableMarker(this.portableDir)
    if (existing.exePath && marker?.version === info.version && marker.sha256 === info.sha256.toLowerCase()) {
      return { exePath: existing.exePath, version: info.version }
    }

    this.running = true
    const controller = new AbortController()
    this.controller = controller
    const tempDir = join(this.deps.runtimeRoot, '.tmp', `blender-${randomUUID()}`)
    const zipPath = join(tempDir, 'blender-portable.zip')
    const extractDir = join(tempDir, 'extracted')
    try {
      await mkdir(tempDir, { recursive: true })
      await this.downloadZip(info, zipPath, controller.signal, onProgress)
      onProgress({ phase: 'verifying', receivedBytes: info.sizeBytes, totalBytes: info.sizeBytes })
      const digest = await sha256File(zipPath)
      if (digest !== info.sha256.toLowerCase()) throw new Error('便携包 SHA-256 与官方记录不一致')
      onProgress({ phase: 'extracting' })
      await mkdir(extractDir, { recursive: true })
      await extractBlenderZip(zipPath, extractDir, controller.signal, this.maxTotalBytes)
      const exePath = findPortableBlenderExe(extractDir)
      if (!exePath) throw new Error('便携包内未找到 blender.exe')

      await writeFile(
        join(extractDir, 'multideck-portable.json'),
        JSON.stringify({ version: info.version, sha256: info.sha256, installedAt: this.deps.now?.() ?? Date.now() }),
        'utf8'
      )
      const targetDir = this.portableDir
      await mkdir(dirname(targetDir), { recursive: true })
      await rm(targetDir, { recursive: true, force: true }).catch(() => undefined)
      await rename(extractDir, targetDir)
      const finalExe = findPortableBlenderExe(targetDir)
      if (!finalExe) throw new Error('便携版 Blender 安装后校验失败')
      return { exePath: finalExe, version: info.version }
    } finally {
      this.running = false
      this.controller = null
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async fetchWithStall(
    url: string,
    signal: AbortSignal,
    headers?: Record<string, string>
  ): Promise<Response> {
    const localController = new AbortController()
    let timedOut = false
    const onAbort = (): void => localController.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    let timer: NodeJS.Timeout = setTimeout(() => {
      timedOut = true
      localController.abort()
    }, this.stallTimeoutMs)
    if (signal.aborted) localController.abort()
    let response: Response
    try {
      ({ response } = await fetchWithValidatedRedirects(url, this.policy, {
        signal: localController.signal,
        fetchImpl: this.fetchImpl,
        headers
      }))
    } catch (error) {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      throw error
    }
    if (!response.body) {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      return response
    }
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      pull: async (streamController) => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          timedOut = true
          localController.abort()
        }, this.stallTimeoutMs)
        try {
          const { done, value } = await reader.read()
          if (done) {
            clearTimeout(timer)
            signal.removeEventListener('abort', onAbort)
            streamController.close()
            return
          }
          if (value) streamController.enqueue(value)
        } catch (error) {
          clearTimeout(timer)
          signal.removeEventListener('abort', onAbort)
          if (signal.aborted) streamController.error(new Error('下载已取消'))
          else if (timedOut) streamController.error(new Error('下载超时：长时间未收到数据'))
          else streamController.error(error)
        }
      },
      cancel: async () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        localController.abort()
        await reader.cancel().catch(() => undefined)
      }
    })
    return new Response(body, { status: response.status, headers: response.headers })
  }

  private async downloadZip(
    info: PreviewExtensionExternalConverter,
    zipPath: string,
    signal: AbortSignal,
    onProgress: (progress: PortableDownloadProgress) => void
  ): Promise<void> {
    const head = await this.fetchWithStall(info.url, signal, { Range: 'bytes=0-1023' })
      .then(async (response) => {
        await response.body?.cancel().catch(() => undefined)
        const range = response.headers.get('content-range') || ''
        const total = Number(/\/(\d+)$/.exec(range)?.[1])
        return {
          supported: response.status === 206 && total === info.sizeBytes
        }
      })
      .catch(() => ({ supported: false }))

    onProgress({ phase: 'downloading', receivedBytes: 0, totalBytes: info.sizeBytes })
    if (signal.aborted) throw new Error('下载已取消')
    if (head.supported) {
      // A successful range probe establishes that parts are supported. Do not automatically
      // restart a whole 400 MB archive after a part fails; bounded part retries are enough.
      await this.downloadParallel(info, zipPath, signal, onProgress)
      return
    }
    await this.downloadSingleStream(info, zipPath, signal, onProgress)
  }

  private async downloadParallel(
    info: PreviewExtensionExternalConverter,
    zipPath: string,
    signal: AbortSignal,
    onProgress: (progress: PortableDownloadProgress) => void
  ): Promise<void> {
    const handle = await open(zipPath, 'w')
    try {
      await handle.truncate(info.sizeBytes)
      let nextPart = 0
      let received = 0
      const inFlight = new Map<number, number>()
      let lastEmit = 0
      let fatal: Error | null = null
      const totalParts = Math.ceil(info.sizeBytes / this.partBytes)
      const workers = Array.from({ length: Math.max(1, this.concurrency) }, async () => {
        while (!fatal) {
          if (signal.aborted) throw new Error('下载已取消')
          const part = nextPart++
          if (part >= totalParts) return
          const start = part * this.partBytes
          const end = Math.min(info.sizeBytes, start + this.partBytes) - 1
          let donePart = false
          for (let attempt = 0; attempt < 3 && !donePart; attempt += 1) {
            let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
            try {
              const response = await this.fetchWithStall(info.url, signal, { Range: `bytes=${start}-${end}` })
              const expectedRange = `bytes ${start}-${end}/${info.sizeBytes}`
              if (response.status !== 206 || response.headers.get('content-range') !== expectedRange) {
                await response.body?.cancel().catch(() => undefined)
                throw new Error(`服务器返回的分段范围不匹配 (HTTP ${response.status})`)
              }
              if (!response.body) throw new Error('分段响应缺少数据流')
              reader = response.body.getReader()
              let offset = start
              inFlight.set(part, 0)
              for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                if (!value || value.byteLength === 0) continue
                if (offset + value.byteLength > end + 1) throw new Error('分段数据超出范围')
                const written = await handle.write(value, 0, value.byteLength, offset)
                if (written.bytesWritten !== value.byteLength) throw new Error('分段写入不完整')
                offset += value.byteLength
                inFlight.set(part, offset - start)
                const now = Date.now()
                if (now - lastEmit >= 200) {
                  lastEmit = now
                  onProgress({ phase: 'downloading', receivedBytes: received + [...inFlight.values()].reduce((sum, n) => sum + n, 0), totalBytes: info.sizeBytes })
                }
              }
              if (offset - start !== end - start + 1) throw new Error('分段数据长度不匹配')
              received += offset - start
              donePart = true
            } catch (error) {
              await reader?.cancel().catch(() => undefined)
              if (signal.aborted || attempt === 2) {
                fatal = error instanceof Error ? error : new Error(String(error))
                throw fatal
              }
            } finally {
              // Failed attempts are overwritten by the retry and aren't counted twice.
              inFlight.delete(part)
              reader?.releaseLock()
            }
          }
        }
      })
      // Let every worker settle before closing the shared file handle.
      const outcomes = await Promise.allSettled(workers)
      const failure = outcomes.find((outcome) => outcome.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
      if (received !== info.sizeBytes) throw new Error('并行下载字节总数不匹配')
      onProgress({ phase: 'downloading', receivedBytes: info.sizeBytes, totalBytes: info.sizeBytes })
    } finally {
      await handle.close()
    }
  }

  private async downloadSingleStream(
    info: PreviewExtensionExternalConverter,
    zipPath: string,
    signal: AbortSignal,
    onProgress: (progress: PortableDownloadProgress) => void
  ): Promise<void> {
    const response = await this.fetchWithStall(info.url, signal)
    if (!response.ok || !response.body) throw new Error(`便携包下载失败 (${response.status})`)
    const contentLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(contentLength) && contentLength > this.maxTotalBytes) {
      await response.body.cancel().catch(() => undefined)
      throw new Error('便携包大小超出限制')
    }
    await mkdir(dirname(zipPath), { recursive: true })
    const writer = createWriteStream(zipPath)
    const reader = response.body.getReader()
    let received = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        received += value.byteLength
        if (received > this.maxTotalBytes || received > info.sizeBytes) throw new Error('便携包大小超出限制')
        if (!writer.write(Buffer.from(value))) {
          await new Promise<void>((resolvePromise) => writer.once('drain', resolvePromise))
        }
        onProgress({ phase: 'downloading', receivedBytes: received, totalBytes: info.sizeBytes })
      }
      if (received !== info.sizeBytes) throw new Error('便携包下载长度与签名记录不一致')
      await new Promise<void>((resolvePromise, rejectPromise) => {
        writer.end(resolvePromise)
        writer.on('error', rejectPromise)
      })
    } catch (error) {
      writer.destroy()
      await reader.cancel().catch(() => undefined)
      throw error
    } finally {
      reader.releaseLock()
    }
  }
}

export async function extractBlenderZip(
  zipPath: string,
  targetDir: string,
  signal: AbortSignal,
  maxTotalBytes: number = BLENDER_PORTABLE_MAX_TOTAL_BYTES
): Promise<void> {
  const zipInfo = await stat(zipPath)
  const tailSize = Math.min(zipInfo.size, 256 * 1024)
  const handle = await open(zipPath, 'r')
  let entries: ZipEntry[]
  try {
    const tail = Buffer.alloc(tailSize)
    await handle.read(tail, 0, tailSize, zipInfo.size - tailSize)
    const eocdInTail = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    if (eocdInTail < 0) throw new Error('便携包 ZIP 目录尾部缺失')
    const eocdPos = zipInfo.size - tailSize + eocdInTail
    if (eocdPos + 22 > zipInfo.size) throw new Error('便携包 ZIP 目录尾部不完整')
    const eocdBuf = await readExact(handle, eocdPos, 22)
    const cdSize = eocdBuf.readUInt32LE(12)
    const cdOffset = eocdBuf.readUInt32LE(16)
    if (cdOffset + cdSize > eocdPos || cdSize === 0) throw new Error('便携包 ZIP 目录跨度异常')
    const cdBuffer = await readExact(handle, cdOffset, cdSize)
    entries = parseZipCentralDirectory(Buffer.concat([cdBuffer, eocdBuf]), cdOffset)
  } finally {
    await handle.close()
  }

  const root = resolve(targetDir)
  const seenTargets = new Set<string>()
  let fileCount = 0
  let totalExtracted = 0
  const dirTasks: Promise<unknown>[] = []
  const fileEntries: Array<{ entry: ZipEntry; rel: string; destination: string }> = []

  for (const entry of entries) {
    if (signal.aborted) throw new Error('安装已取消')
    const { path: rel, unsafe } = safeZipRelativePath(entry.name)
    if (unsafe) throw new Error('便携包包含不安全的目录结构')
    if (!rel) continue
    const mode = (entry.externalAttr >>> 16) & 0xffff
    if (mode !== 0 && (mode & 0o170000) === 0o120000) throw new Error('便携包包含符号链接条目')
    if (entry.flags & 0x1) throw new Error('便携包包含加密条目')
    if (entry.method !== 0 && entry.method !== 8) throw new Error(`便携包包含不支持的压缩方式 (${entry.method})`)
    if (entry.uncompressedSize > BLENDER_PORTABLE_MAX_ENTRY_BYTES) throw new Error('便携包内单文件大小超出限制')
    const destination = resolve(root, rel)
    if (!destination.startsWith(root + sep)) throw new Error('便携包路径穿越检测失败')
    if (entry.name.endsWith('/')) {
      dirTasks.push(mkdir(destination, { recursive: true }))
      continue
    }
    if (seenTargets.has(destination.toLowerCase())) continue
    seenTargets.add(destination.toLowerCase())
    fileCount += 1
    if (fileCount > BLENDER_PORTABLE_MAX_FILES) throw new Error('便携包文件数量超出限制')
    fileEntries.push({ entry, rel, destination })
  }
  await Promise.all(dirTasks)

  const zipHandle = await open(zipPath, 'r')
  let nextIndex = 0
  let fatal: Error | null = null
  const workers = Array.from({ length: 8 }, async () => {
    while (!fatal) {
      if (signal.aborted) throw new Error('安装已取消')
      const index = nextIndex++
      if (index >= fileEntries.length) return
      const { entry, rel, destination } = fileEntries[index]
      try {
        await extractOneEntry(zipHandle, zipInfo.size, entry, rel, destination)
        totalExtracted += entry.uncompressedSize
        if (totalExtracted > maxTotalBytes) throw new Error('便携包解压总大小超出限制')
      } catch (error) {
        fatal = error instanceof Error ? error : new Error(String(error))
        throw fatal
      }
    }
  })
  try {
    await Promise.all(workers)
  } finally {
    await zipHandle.close().catch(() => undefined)
  }
}

async function extractOneEntry(
  zipHandle: Awaited<ReturnType<typeof open>>,
  zipSize: number,
  entry: ZipEntry,
  rel: string,
  destination: string
): Promise<void> {
  const local = await readExact(zipHandle, entry.localHeaderOffset, 30)
  if (local.readUInt32LE(0) !== 0x04034b50) throw new Error('便携包本地文件头损坏')
  const fnLen = local.readUInt16LE(26)
  const exLen = local.readUInt16LE(28)
  const dataOffset = entry.localHeaderOffset + 30 + fnLen + exLen
  if (dataOffset + entry.compressedSize > zipSize) throw new Error('便携包数据区越界')
  await mkdir(dirname(destination), { recursive: true })

  let bytes: Buffer
  if (entry.compressedSize === 0) {
    bytes = Buffer.alloc(0)
  } else {
    const compressed = await readExact(zipHandle, dataOffset, entry.compressedSize)
    bytes = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: BLENDER_PORTABLE_MAX_ENTRY_BYTES })
  }
  if (bytes.byteLength !== entry.uncompressedSize) {
    throw new Error(`便携包文件解压大小不一致: ${rel} (声明 ${entry.uncompressedSize}，实际 ${bytes.byteLength})`)
  }
  if ((crc32(bytes) >>> 0) !== (entry.crc32 >>> 0)) throw new Error(`便携包文件 CRC 校验失败: ${rel}`)
  await writeFile(destination, bytes)
}

async function readExact(
  handle: Awaited<ReturnType<typeof open>>,
  offset: number,
  length: number
): Promise<Buffer> {
  const buf = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buf, 0, length, offset)
  if (bytesRead !== length) throw new Error('便携包读取不完整')
  return buf
}

async function sha256File(filePath: string): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', rejectPromise)
    stream.on('end', () => resolvePromise(hash.digest('hex')))
  })
}

function readPortableMarker(dir: string): { version: string; sha256: string | null } | null {
  try {
    const path = join(dir, 'multideck-portable.json')
    if (!existsSync(path)) return null
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: unknown; sha256?: unknown }
    if (typeof parsed.version !== 'string') return null
    const sha256 = typeof parsed.sha256 === 'string' ? parsed.sha256.toLowerCase() : null
    return { version: parsed.version, sha256 }
  } catch {
    return null
  }
}

function readMarkerVersion(dir: string): string | null {
  return readPortableMarker(dir)?.version ?? null
}
