import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile as writeFileBytes } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import JSZip from 'jszip'
import type { UpdateBuildConfig } from '../../updater/buildConfig'
import {
  assetRedirectPolicy,
  fetchWithValidatedRedirects,
  UpdateHttpError
} from '../../updater/http'
import { validateAllowedAssetUrl } from '../../updater/manifest'
import {
  PREVIEW_EXTENSION_BRIDGE_VERSION,
  PREVIEW_EXTENSION_IDS,
  isPreviewExtensionId,
  type PreviewExtensionId,
  type PreviewExtensionInstallState,
  type PreviewExtensionPackageEntry,
  type PreviewExtensionPackageManifest,
  type PreviewExtensionPlatform
} from '../../../shared/types/previewExtension'
import {
  comparePreviewVersions,
  fetchSignedPreviewExtensionIndex,
  findPackageEntry,
  isAppVersionCompatible
} from './previewExtensionCatalog'

export const PREVIEW_ZIP_MAX_FILE_BYTES = 256 * 1024 * 1024
export const PREVIEW_ZIP_MAX_TOTAL_BYTES = 200 * 1024 * 1024
export const PREVIEW_ZIP_MAX_FILES = 200
export const PREVIEW_DOWNLOAD_STALL_TIMEOUT_MS = 30_000
export const PREVIEW_ORPHAN_MAX_AGE_MS = 24 * 60 * 60 * 1000

export class PreviewExtensionCancelledError extends Error {
  constructor() {
    super('安装已取消')
    this.name = 'PreviewExtensionCancelledError'
  }
}

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export interface NormalizedZipPath {
  path: string
  unsafe: boolean
}

export function normalizeZipEntryPath(rawName: string): NormalizedZipPath {
  const raw = rawName.replace(/\\/g, '/')
  const hasControlCharacter = [...raw].some((character) => {
    const code = character.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
  })
  let unsafe = raw.startsWith('/') || /^[a-zA-Z]:/.test(raw) || hasControlCharacter
  const segments = raw.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.some((segment) => segment === '..')) unsafe = true
  return { path: segments.join('/'), unsafe }
}

function normalizeZipPermissions(value: number | string | null | undefined): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 8)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

export function isSymlinkZipEntry(entry: { unixPermissions?: number | string | null }): boolean {
  const permissions = normalizeZipPermissions(entry.unixPermissions)
  return permissions !== 0 && (permissions & 0o170000) === 0o120000
}

export interface ExtractZipLimits {
  maxFileBytes?: number
  maxTotalBytes?: number
  maxFiles?: number
}

/**
 * 串行解压：禁止路径穿越/盘符/控制字符/符号链接，按真实解压字节数限额。
 * 不信任 zip 头声明的尺寸，只在解压后按 byteLength 累计。
 */
export async function extractZipToDirectory(
  zip: JSZip,
  targetDir: string,
  limits: ExtractZipLimits = {}
): Promise<{ files: Map<string, number>; totalBytes: number }> {
  const maxFileBytes = limits.maxFileBytes ?? PREVIEW_ZIP_MAX_FILE_BYTES
  const maxTotalBytes = limits.maxTotalBytes ?? PREVIEW_ZIP_MAX_TOTAL_BYTES
  const maxFiles = limits.maxFiles ?? PREVIEW_ZIP_MAX_FILES
  const files = new Map<string, number>()
  let totalBytes = 0
  const root = resolve(targetDir)
  const entries = Object.values(zip.files)
  if (entries.length > maxFiles * 4 + 32) {
    throw new Error('扩展包文件数量超过限制')
  }
  for (const entry of entries) {
    const normalized = normalizeZipEntryPath(entry.name)
    if (normalized.unsafe) {
      throw new Error(`扩展包包含不安全的路径: ${entry.name.slice(0, 80)}`)
    }
    if (isSymlinkZipEntry(entry)) {
      throw new Error('扩展包包含符号链接条目')
    }
    if (entry.dir || normalized.path === '') continue
    if (files.size >= maxFiles) {
      throw new Error('扩展包文件数量超过限制')
    }
    const declared = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
    if (typeof declared === 'number' && declared > maxFileBytes) {
      throw new Error('扩展包内单个文件超过大小限制')
    }
    const bytes = await entry.async('uint8array')
    if (bytes.byteLength > maxFileBytes) {
      throw new Error('扩展包内单个文件超过大小限制')
    }
    totalBytes += bytes.byteLength
    if (totalBytes > maxTotalBytes) {
      throw new Error('扩展包解压总量超过限制')
    }
    const destination = resolve(root, normalized.path)
    if (destination !== root && !destination.startsWith(root + sep)) {
      throw new Error('扩展包包含不安全的路径')
    }
    await mkdir(dirname(destination), { recursive: true })
    await writeFileBytes(destination, bytes)
    files.set(normalized.path, bytes.byteLength)
  }
  return { files, totalBytes }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 校验 extension.json：schema、id/version 一致性、资源白名单（不含 tools/）。 */
export function validatePackageManifest(
  value: unknown,
  expected: { id: PreviewExtensionId; version: string }
): PreviewExtensionPackageManifest {
  if (!isRecord(value)) throw new Error('extension.json 格式无效')
  if (value.schemaVersion !== 1) throw new Error('extension.json 版本不受支持')
  if (value.id !== expected.id) throw new Error('extension.json 的 id 与索引不一致')
  if (value.version !== expected.version) throw new Error('extension.json 的 version 与索引不一致')
  if (value.bridgeVersion !== PREVIEW_EXTENSION_BRIDGE_VERSION) {
    throw new Error('extension.json 的桥接版本不受支持')
  }
  if (typeof value.minAppVersion !== 'string' || comparePreviewVersions(value.minAppVersion, '0.0.0') === null) {
    throw new Error('extension.json 的 minAppVersion 无效')
  }
  if (typeof value.displayName !== 'string' || !value.displayName.trim()) {
    throw new Error('extension.json 缺少显示名称')
  }
  if (!Array.isArray(value.extensions) || value.extensions.length === 0) {
    throw new Error('extension.json 缺少文件扩展名')
  }
  const extensions: string[] = []
  for (const ext of value.extensions) {
    if (typeof ext !== 'string' || !/^\.[A-Za-z0-9]+$/.test(ext)) {
      throw new Error('extension.json 的文件扩展名无效')
    }
    extensions.push(ext.toLowerCase())
  }
  if (
    typeof value.downloadSizeBytes !== 'number' ||
    !Number.isFinite(value.downloadSizeBytes) ||
    value.downloadSizeBytes <= 0
  ) {
    throw new Error('extension.json 的 downloadSizeBytes 无效')
  }
  if (
    typeof value.fileSizeLimitBytes !== 'number' ||
    !Number.isFinite(value.fileSizeLimitBytes) ||
    value.fileSizeLimitBytes <= 0
  ) {
    throw new Error('extension.json 的 fileSizeLimitBytes 无效')
  }
  if (typeof value.twoD !== 'boolean' || typeof value.threeD !== 'boolean') {
    throw new Error('extension.json 的能力声明无效')
  }
  if (value.entry !== 'index.html') {
    throw new Error('extension.json 的入口无效')
  }
  if (!isRecord(value.files)) throw new Error('extension.json 缺少资源白名单')
  const files: Record<string, { size: number }> = {}
  for (const [rawPath, meta] of Object.entries(value.files)) {
    const normalized = normalizeZipEntryPath(rawPath)
    if (normalized.unsafe || normalized.path === '' || normalized.path !== rawPath.replace(/\\/g, '/')) {
      throw new Error('extension.json 的资源路径无效')
    }
    if (normalized.path === 'extension.json' || normalized.path.startsWith('tools/')) {
      throw new Error('extension.json 的资源白名单不得包含 tools/ 或自身')
    }
    if (!isRecord(meta) || typeof meta.size !== 'number' || !Number.isSafeInteger(meta.size) || meta.size <= 0) {
      throw new Error('extension.json 的资源大小无效')
    }
    files[normalized.path] = { size: meta.size }
  }
  if (!files['index.html']) throw new Error('extension.json 的资源白名单缺少入口页')
  return {
    schemaVersion: 1,
    id: expected.id,
    version: expected.version,
    minAppVersion: value.minAppVersion,
    bridgeVersion: 1,
    displayName: value.displayName.trim().slice(0, 100),
    extensions,
    downloadSizeBytes: value.downloadSizeBytes,
    fileSizeLimitBytes: value.fileSizeLimitBytes,
    twoD: value.twoD,
    threeD: value.threeD,
    entry: 'index.html',
    files
  }
}

function verifyManifestAgainstExtracted(
  manifest: PreviewExtensionPackageManifest,
  extracted: Map<string, number>
): void {
  for (const [path, meta] of Object.entries(manifest.files)) {
    const size = extracted.get(path)
    if (size === undefined) throw new Error(`扩展包缺少资源文件: ${path}`)
    if (size !== meta.size) throw new Error(`扩展包资源大小不符: ${path}`)
  }
  for (const path of extracted.keys()) {
    if (path === 'extension.json') continue
    if (!manifest.files[path]) throw new Error(`扩展包包含未声明白名单的文件: ${path}`)
  }
}

/** 读取并校验已安装目录：extension.json 一致且全部白名单文件大小一致。 */
export async function readInstalledManifest(
  dir: string,
  expected: { id: PreviewExtensionId; version: string }
): Promise<PreviewExtensionPackageManifest | null> {
  try {
    const raw = await readFile(join(dir, 'extension.json'), 'utf8')
    const manifest = validatePackageManifest(JSON.parse(raw) as unknown, expected)
    for (const [path, meta] of Object.entries(manifest.files)) {
      const info = await stat(join(dir, ...path.split('/')))
      if (!info.isFile() || info.size !== meta.size) return null
    }
    return manifest
  } catch {
    return null
  }
}

export interface DownloadAssetOptions {
  config: UpdateBuildConfig
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  expectedBytes?: number
  maxBytes: number
  stallTimeoutMs?: number
  onProgress?: (receivedBytes: number, totalBytes?: number) => void
}

/**
 * 下载到本地文件：不设固定总时长，采用“无数据停滞”超时；支持取消并删除半成品。
 */
export async function downloadAssetToFile(
  url: string,
  destPath: string,
  options: DownloadAssetOptions
): Promise<{ size: number; sha256: string }> {
  const allowed = validateAllowedAssetUrl(url, options.config)
  if (!allowed) throw new Error('下载地址不受信任')
  const stallTimeoutMs = options.stallTimeoutMs ?? PREVIEW_DOWNLOAD_STALL_TIMEOUT_MS
  const controller = new AbortController()
  let stalled = false
  let timer: NodeJS.Timeout | null = null
  const armStallTimer = (): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      stalled = true
      controller.abort()
    }, stallTimeoutMs)
  }
  const externalSignal = options.signal
  const abortFromExternal = (): void => controller.abort()
  if (externalSignal?.aborted) controller.abort()
  else externalSignal?.addEventListener('abort', abortFromExternal, { once: true })
  armStallTimer()
  await mkdir(dirname(destPath), { recursive: true })
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    const { response } = await fetchWithValidatedRedirects(url, assetRedirectPolicy(options.config), {
      signal: controller.signal,
      fetchImpl: options.fetchImpl
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`下载失败 (${response.status})`)
    }
    const contentLength = Number(response.headers.get('content-length'))
    const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : options.expectedBytes
    if (totalBytes !== undefined && totalBytes > options.maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error('下载内容超过大小限制')
    }
    handle = await open(destPath, 'w')
    let received = 0
    if (response.body) {
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        armStallTimer()
        received += value.byteLength
        if (received > options.maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error('下载内容超过大小限制')
        }
        await handle.write(value)
        options.onProgress?.(received, totalBytes)
      }
    }
    await handle.close()
    handle = null
    if (timer) clearTimeout(timer)
    const bytes = await readFile(destPath)
    if (bytes.byteLength !== received) throw new Error('下载文件不完整')
    return { size: bytes.byteLength, sha256: sha256Hex(bytes) }
  } catch (error) {
    if (timer) clearTimeout(timer)
    if (handle) await handle.close().catch(() => undefined)
    await rm(destPath, { force: true }).catch(() => undefined)
    if (stalled) throw new Error('下载超时：长时间未收到数据')
    if (controller.signal.aborted) throw new PreviewExtensionCancelledError()
    if (error instanceof UpdateHttpError && error.code === 'ABORTED') {
      throw new PreviewExtensionCancelledError()
    }
    throw error
  } finally {
    if (timer) clearTimeout(timer)
    externalSignal?.removeEventListener('abort', abortFromExternal)
  }
}

export interface PreviewExtensionInstallerDeps {
  /** <userData>/preview-extensions */
  installRoot: string
  getBuildConfig: () => UpdateBuildConfig
  appVersion: string
  platform: PreviewExtensionPlatform
  fetchImpl?: typeof fetch
  now?: () => number
  stallTimeoutMs?: number
  /** 测试可注入更小的解压限额；生产走默认常量。 */
  zipLimits?: ExtractZipLimits
}

export interface InstallPackageProgress {
  phase: 'downloading' | 'verifying' | 'extracting' | 'finalizing'
  receivedBytes?: number
  totalBytes?: number
}

export interface InstalledPreviewExtension {
  id: PreviewExtensionId
  version: string
  dir: string
  manifest: PreviewExtensionPackageManifest
}

export class PreviewExtensionInstaller {
  private cachedIndex: Awaited<ReturnType<typeof fetchSignedPreviewExtensionIndex>> | null = null
  private indexFetchedAt = 0

  constructor(private readonly deps: PreviewExtensionInstallerDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  get tempRoot(): string {
    return join(this.deps.installRoot, '.tmp')
  }

  getExtensionDir(id: PreviewExtensionId, version: string): string {
    return join(this.deps.installRoot, id, version)
  }

  getIndexCache(): { index: Awaited<ReturnType<typeof fetchSignedPreviewExtensionIndex>>; fetchedAt: number } | null {
    return this.cachedIndex ? { index: this.cachedIndex, fetchedAt: this.indexFetchedAt } : null
  }

  async fetchIndex(signal?: AbortSignal): Promise<Awaited<ReturnType<typeof fetchSignedPreviewExtensionIndex>>> {
    const index = await fetchSignedPreviewExtensionIndex(this.deps.getBuildConfig(), {
      fetchImpl: this.deps.fetchImpl,
      signal
    })
    this.cachedIndex = index
    this.indexFetchedAt = this.now()
    return index
  }

  invalidateIndex(): void {
    this.cachedIndex = null
    this.indexFetchedAt = 0
  }

  async install(
    id: PreviewExtensionId,
    signal: AbortSignal | undefined,
    onProgress: (progress: InstallPackageProgress) => void
  ): Promise<InstalledPreviewExtension> {
    if (!(PREVIEW_EXTENSION_IDS as readonly string[]).includes(id)) {
      throw new Error('未知的预览扩展')
    }
    const index = this.cachedIndex ?? (await this.fetchIndex(signal))
    const entry = findPackageEntry(index, this.deps.platform, id)
    if (!entry) throw new Error('当前平台没有可用的扩展包，请先刷新目录')
    this.assertEntryCompatible(entry)
    if (!validateAllowedAssetUrl(entry.url, this.deps.getBuildConfig())) {
      throw new Error('扩展包下载地址不受信任')
    }
    await mkdir(this.tempRoot, { recursive: true })
    const token = randomUUID()
    const partPath = join(this.tempRoot, `${id}-${token}.zip.part`)
    const extractDir = join(this.tempRoot, `${id}-${entry.version}-${token}`)
    try {
      onProgress({ phase: 'downloading', receivedBytes: 0, totalBytes: entry.sizeBytes })
      const downloaded = await downloadAssetToFile(entry.url, partPath, {
        config: this.deps.getBuildConfig(),
        signal,
        fetchImpl: this.deps.fetchImpl,
        expectedBytes: entry.sizeBytes,
        maxBytes: entry.sizeBytes + 1024 * 1024,
        stallTimeoutMs: this.deps.stallTimeoutMs,
        onProgress: (receivedBytes, totalBytes) => onProgress({ phase: 'downloading', receivedBytes, totalBytes })
      })
      onProgress({ phase: 'verifying', receivedBytes: downloaded.size, totalBytes: entry.sizeBytes })
      if (downloaded.size !== entry.sizeBytes) {
        throw new Error('扩展包大小与签名索引不一致')
      }
      if (downloaded.sha256.toLowerCase() !== entry.sha256.toLowerCase()) {
        throw new Error('扩展包 SHA-256 与签名索引不一致')
      }
      onProgress({ phase: 'extracting' })
      const zipBytes = await readFile(partPath)
      let zip: JSZip
      try {
        zip = await JSZip.loadAsync(zipBytes)
      } catch {
        throw new Error('扩展包不是有效的 zip 文件')
      }
      await mkdir(extractDir, { recursive: true })
      const extracted = await extractZipToDirectory(zip, extractDir, this.deps.zipLimits)
      const manifestRaw = await readFile(join(extractDir, 'extension.json'), 'utf8')
      let manifestValue: unknown
      try {
        manifestValue = JSON.parse(manifestRaw) as unknown
      } catch {
        throw new Error('extension.json 不是有效 JSON')
      }
      const manifest = validatePackageManifest(manifestValue, { id, version: entry.version })
      if (!isAppVersionCompatible(this.deps.appVersion, manifest.minAppVersion)) {
        throw new Error(`扩展需要 MultiDeck ${manifest.minAppVersion} 或更高版本`)
      }
      verifyManifestAgainstExtracted(manifest, extracted.files)

      onProgress({ phase: 'finalizing' })
      const targetDir = this.getExtensionDir(id, entry.version)
      if (await readInstalledManifest(targetDir, { id, version: entry.version })) {
        await rm(extractDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
      } else {
        await rm(targetDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
        await mkdir(dirname(targetDir), { recursive: true })
        await rename(extractDir, targetDir)
      }
      await rm(partPath, { force: true }).catch(() => undefined)
      void this.cleanupOldVersions(id, entry.version)
      return { id, version: entry.version, dir: targetDir, manifest }
    } catch (error) {
      await rm(extractDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
      await rm(partPath, { force: true }).catch(() => undefined)
      throw error
    }
  }

  private assertEntryCompatible(entry: PreviewExtensionPackageEntry): void {
    if (entry.bridgeVersion !== PREVIEW_EXTENSION_BRIDGE_VERSION) {
      throw new Error('扩展桥接版本与当前应用不兼容')
    }
    if (!isAppVersionCompatible(this.deps.appVersion, entry.minAppVersion)) {
      throw new Error(`扩展需要 MultiDeck ${entry.minAppVersion} 或更高版本`)
    }
  }

  private async cleanupOldVersions(id: PreviewExtensionId, keepVersion: string): Promise<void> {
    try {
      const idDir = join(this.deps.installRoot, id)
      const entries = await readdir(idDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name === keepVersion) continue
        await rm(join(idDir, entry.name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
      }
    } catch {
      // 旧版本清理失败留待下次启动对账
    }
  }

  async removeVersionDir(id: PreviewExtensionId, version: string): Promise<boolean> {
    try {
      await rm(this.getExtensionDir(id, version), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      return true
    } catch {
      return false
    }
  }

  async removeIdDir(id: PreviewExtensionId): Promise<boolean> {
    try {
      await rm(join(this.deps.installRoot, id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      return true
    } catch {
      return false
    }
  }

  /**
   * 启动对账：清理 .tmp 与过期孤儿版本目录，逐条核对记录对应目录是否完整。
   */
  async reconcile(state: PreviewExtensionInstallState): Promise<{
    state: PreviewExtensionInstallState
    removed: PreviewExtensionId[]
  }> {
    await rm(this.tempRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
    const next: PreviewExtensionInstallState = {}
    const removed: PreviewExtensionId[] = []
    const now = this.now()
    for (const id of PREVIEW_EXTENSION_IDS) {
      const record = state[id]
      if (!record) continue
      const dir = this.getExtensionDir(id, record.installedVersion)
      const manifest = await readInstalledManifest(dir, { id, version: record.installedVersion })
      if (!manifest || record.bridgeVersion !== PREVIEW_EXTENSION_BRIDGE_VERSION) {
        removed.push(id)
        continue
      }
      let toolsReady = record.toolsReady
      if (toolsReady) {
        try {
          const info = await stat(join(dir, 'tools', 'win32-x64', 'dwg2dxf.exe'))
          if (!info.isFile()) toolsReady = false
        } catch {
          toolsReady = false
        }
      }
      next[id] = { ...record, toolsReady }
    }
    // 孤儿目录：非当前记录版本、或记录已不存在，且最后修改超过 24 小时。
    try {
      const idDirs = await readdir(this.deps.installRoot, { withFileTypes: true })
      for (const idDir of idDirs) {
        if (!idDir.isDirectory() || idDir.name === '.tmp' || !isPreviewExtensionId(idDir.name)) continue
        const activeVersion = next[idDir.name]?.installedVersion
        const versionDirs = await readdir(join(this.deps.installRoot, idDir.name), { withFileTypes: true }).catch(() => [])
        for (const versionDir of versionDirs) {
          if (!versionDir.isDirectory()) continue
          if (versionDir.name === activeVersion) continue
          const full = join(this.deps.installRoot, idDir.name, versionDir.name)
          const info = await stat(full).catch(() => null)
          if (!info) continue
          if (now - info.mtimeMs > PREVIEW_ORPHAN_MAX_AGE_MS) {
            await rm(full, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined)
          }
        }
        const remaining = await readdir(join(this.deps.installRoot, idDir.name)).catch(() => [])
        if (remaining.length === 0) {
          await rm(join(this.deps.installRoot, idDir.name), { recursive: true, force: true }).catch(() => undefined)
        }
      }
    } catch {
      // 目录不存在时忽略
    }
    return { state: next, removed }
  }
}
