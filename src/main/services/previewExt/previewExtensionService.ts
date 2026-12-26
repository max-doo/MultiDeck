import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import JSZip from 'jszip'
import type { UpdateBuildConfig } from '../../updater/buildConfig'
import { validateAllowedAssetUrl } from '../../updater/manifest'
import { assertSafePath, assertWorkspaceAccessible } from '../workbenchService'
import {
  PREVIEW_EXTENSION_BRIDGE_VERSION,
  PREVIEW_EXTENSION_IDS,
  getPreviewExtensionBuiltin,
  isPreviewExtensionId,
  isPreviewExtensionSupportedOnPlatform,
  type PreviewExtensionBlenderRuntimeInfo,
  type PreviewExtensionDwgConverterInfo,
  type PreviewExtensionEvent,
  type PreviewExtensionId,
  type PreviewExtensionInstallRecord,
  type PreviewExtensionInstallState,
  type PreviewExtensionListResult,
  type PreviewExtensionPackageEntry,
  type PreviewExtensionExternalConverter,
  type PreviewExtensionPackageManifest,
  type PreviewExtensionPlatform,
  type PreviewExtensionPrepareFileInput,
  type PreviewExtensionPreparedFile,
  type PreviewExtensionProgressPhase,
  type PreviewExtensionView
} from '../../../shared/types/previewExtension'
import { DwgConvertService, type DwgRevision } from './dwgConvertService'
import {
  BlendExtractService,
  detectSystemBlenderCandidates,
  type BlendRuntimeInfo
} from './blendExtractService'
import {
  BlenderPortableInstaller,
  OFFICIAL_BLENDER_PORTABLE_WIN64
} from './blenderRuntimeInstaller'
import { extractBlendThumbnailFromFile } from './blendThumbnailService'
import { comparePreviewVersions, normalizePreviewPlatform } from './previewExtensionCatalog'
import {
  PreviewExtensionCancelledError,
  PreviewExtensionInstaller,
  downloadAssetToFile,
  normalizeZipEntryPath,
  readInstalledManifest
} from './previewExtensionInstaller'

const DWG_TOOL_REQUIRED_FILES = [
  'dwg2dxf.exe',
  'libredwg-0.dll',
  'libiconv-2.dll',
  'libpcre2-16-0.dll',
  'libpcre2-8-0.dll'
]
const DWG_TOOL_LICENSE_PATTERN = /(licen[cs]e|copying|copyright|readme)/i
const DWG_CONVERTED_DXF_MAX_BYTES = 64 * 1024 * 1024

export interface PreviewExtensionServiceDeps {
  /** <userData>/preview-extensions */
  installRoot: string
  /** <userData>/preview-extensions-cache */
  cacheRoot: string
  getBuildConfig: () => UpdateBuildConfig
  readState: () => PreviewExtensionInstallState
  writeState: (state: PreviewExtensionInstallState) => void
  appVersion: string
  platform?: PreviewExtensionPlatform
  fetchImpl?: typeof fetch
  now?: () => number
  emit: (event: PreviewExtensionEvent) => void
  dwgConvert?: DwgConvertService
  blendExtract?: BlendExtractService
  blenderPortable?: BlenderPortableInstaller
  stallTimeoutMs?: number
}

/** 校验持久化的安装记录，过滤非法条目。 */
export function sanitizePreviewExtensionState(value: unknown): PreviewExtensionInstallState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: PreviewExtensionInstallState = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isPreviewExtensionId(key) || !raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    if (typeof record.installedVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(record.installedVersion)) continue
    if (typeof record.installedAt !== 'number' || !Number.isFinite(record.installedAt)) continue
    if (typeof record.enabled !== 'boolean') continue
    if (record.bridgeVersion !== PREVIEW_EXTENSION_BRIDGE_VERSION) continue
    out[key] = {
      installedVersion: record.installedVersion,
      installedAt: record.installedAt,
      enabled: record.enabled,
      bridgeVersion: 1,
      toolsReady: record.toolsReady === true
    }
  }
  return out
}

export class PreviewExtensionService {
  private state: PreviewExtensionInstallState
  private readonly installer: PreviewExtensionInstaller
  private readonly dwgConvert: DwgConvertService
  private readonly blendExtract: BlendExtractService
  private readonly blenderPortable: BlenderPortableInstaller
  private blendCustomPath: string | null = null
  private blendLastError: string | undefined
  private readonly platform: PreviewExtensionPlatform
  private readonly now: () => number
  private readonly manifests = new Map<string, PreviewExtensionPackageManifest>()
  private readonly installControllers = new Map<PreviewExtensionId, AbortController>()
  private readonly installing = new Set<PreviewExtensionId>()
  private readonly progressThrottle = new Map<string, number>()
  private catalogError: string | undefined
  private catalogUpdatedAt: number | null = null
  private lastCatalogAttemptAt = 0
  private catalogRefreshPromise: Promise<void> | null = null
  private catalogAbortController: AbortController | null = null
  private catalogFetchSeq = 0
  private disposed = false
  private initialized = false

  constructor(private readonly deps: PreviewExtensionServiceDeps) {
    this.state = sanitizePreviewExtensionState(deps.readState())
    this.platform = deps.platform ?? normalizePreviewPlatform(process.platform, process.arch)
    this.now = deps.now ?? (() => Date.now())
    this.installer = new PreviewExtensionInstaller({
      installRoot: deps.installRoot,
      getBuildConfig: deps.getBuildConfig,
      appVersion: deps.appVersion,
      platform: this.platform,
      fetchImpl: deps.fetchImpl,
      now: deps.now,
      stallTimeoutMs: deps.stallTimeoutMs
    })
    this.dwgConvert = deps.dwgConvert ?? new DwgConvertService({ cacheRoot: deps.cacheRoot, now: deps.now })
    this.blendExtract =
      deps.blendExtract ??
      new BlendExtractService({
        cacheRoot: deps.cacheRoot,
        scriptDir: deps.cacheRoot
      })
    this.blenderPortable =
      deps.blenderPortable ??
      new BlenderPortableInstaller({
        runtimeRoot: join(deps.installRoot, 'blender-runtime')
      })
  }

  async init(): Promise<void> {
    if (this.initialized) return
    this.initialized = true
    await this.loadBlendCustomPath()
    const { state, removed } = await this.installer.reconcile(this.state)
    this.state = state
    this.persist()
    if (removed.length > 0) {
      console.log('[PreviewExt] 启动对账移除失效记录:', removed.join(', '))
    }
  }

  private blendCustomPathFile(): string {
    return join(this.deps.installRoot, 'blender-runtime.json')
  }

  private async loadBlendCustomPath(): Promise<void> {
    try {
      const { readFile } = await import('node:fs/promises')
      const raw = JSON.parse(await readFile(this.blendCustomPathFile(), 'utf8')) as { customPath?: unknown }
      if (typeof raw.customPath === 'string' && raw.customPath.trim()) this.blendCustomPath = raw.customPath.trim()
    } catch {
      // 无自定义路径
    }
  }

  private async saveBlendCustomPath(value: string | null): Promise<void> {
    this.blendCustomPath = value && value.trim() ? value.trim() : null
    const { writeFile } = await import('node:fs/promises')
    await mkdir(this.deps.installRoot, { recursive: true })
    await writeFile(this.blendCustomPathFile(), JSON.stringify({ customPath: this.blendCustomPath }), 'utf8')
  }

  private persist(): void {
    this.deps.writeState({ ...this.state })
  }

  private emit(event: PreviewExtensionEvent): void {
    try {
      this.deps.emit(event)
    } catch {
      // 窗口关闭时广播失败不影响状态机
    }
  }

  private throttleEmit(key: string, event: PreviewExtensionEvent, force = false): void {
    const now = this.now()
    const last = this.progressThrottle.get(key) ?? 0
    if (!force && now - last < 80) return
    this.progressThrottle.set(key, now)
    this.emit(event)
  }

  private entryFor(id: PreviewExtensionId): PreviewExtensionPackageEntry | null {
    const cached = this.installer.getIndexCache()
    if (!cached) return null
    const entries = cached.index.packages[this.platform]
    return entries?.find((entry) => entry.id === id) ?? null
  }

  private async installedManifest(id: PreviewExtensionId): Promise<PreviewExtensionPackageManifest | null> {
    const record = this.state[id]
    if (!record) return null
    const cacheKey = `${id}@${record.installedVersion}`
    const cached = this.manifests.get(cacheKey)
    if (cached) return cached
    const manifest = await readInstalledManifest(this.installer.getExtensionDir(id, record.installedVersion), {
      id,
      version: record.installedVersion
    })
    if (manifest) this.manifests.set(cacheKey, manifest)
    return manifest
  }

  private async buildView(id: PreviewExtensionId): Promise<PreviewExtensionView> {
    const meta = getPreviewExtensionBuiltin(id)
    if (!meta) throw new Error('未知的预览扩展')
    const record = this.state[id]
    const entry = this.entryFor(id)
    const manifest = record ? await this.installedManifest(id) : null
    const supportedOnPlatform = isPreviewExtensionSupportedOnPlatform(meta, this.platform)
    let status: PreviewExtensionView['status'] = 'not_installed'
    if (record) {
      if (entry && (comparePreviewVersions(entry.version, record.installedVersion) ?? 0) > 0) {
        status = 'needs_update'
      } else {
        status = 'installed'
      }
    }
    const converter = this.installer.getIndexCache()?.index.externalTools?.dwgConverter
    const blenderPortable = this.installer.getIndexCache()?.index.externalTools?.blenderPortable ?? OFFICIAL_BLENDER_PORTABLE_WIN64
    return {
      id,
      displayName: meta.displayName,
      description: meta.description,
      extensions: meta.extensions,
      fileSizeLimitBytes: meta.fileSizeLimitBytes,
      twoD: meta.twoD,
      threeD: meta.threeD,
      beta: meta.beta === true,
      experimental: meta.experimental === true,
      note: meta.note,
      supportedOnPlatform,
      platformNote: supportedOnPlatform ? undefined : meta.platformNote,
      status,
      enabled: record?.enabled === true,
      installedVersion: record?.installedVersion ?? null,
      availableVersion: entry?.version ?? null,
      downloadSizeBytes: manifest?.downloadSizeBytes ?? entry?.sizeBytes ?? null,
      installedAt: record?.installedAt ?? null,
      toolsReady: record?.toolsReady === true,
      converter:
        id === 'preview-dwg' && converter
          ? {
              downloadSizeBytes: converter.sizeBytes,
              licenseNote: converter.licenseNote,
              homepage: converter.homepage
            }
          : undefined,
      blender: id === 'preview-blend' ? this.buildBlenderViewInfoLocal(blenderPortable) : undefined
    }
  }

  private getBlenderPortableSpec() {
    return (
      this.installer.getIndexCache()?.index.externalTools?.blenderPortable ?? OFFICIAL_BLENDER_PORTABLE_WIN64
    )
  }

  private async getBlenderPortableInfo(): Promise<PreviewExtensionExternalConverter> {
    const cached = this.installer.getIndexCache()?.index.externalTools?.blenderPortable
    if (!cached && !this.installer.getIndexCache()) {
      await this.ensureCatalogLoaded(false).catch(() => undefined)
    }
    return this.installer.getIndexCache()?.index.externalTools?.blenderPortable ?? this.getBlenderPortableSpec()
  }

  private buildBlenderViewInfoLocal(
    spec: PreviewExtensionExternalConverter = this.getBlenderPortableSpec()
  ): NonNullable<PreviewExtensionView['blender']> {
    const portable = this.blenderPortable.getInstalledPortable()
    const customExists = Boolean(this.blendCustomPath && existsSync(this.blendCustomPath))
    const systemCandidates = detectSystemBlenderCandidates(process.platform)
    const hasSystem = systemCandidates.some((p) => existsSync(p))
    const runtimeStatus: 'ready' | 'missing' | 'portable-ready' = portable.exePath
      ? 'portable-ready'
      : customExists || hasSystem
        ? 'ready'
        : 'missing'
    return {
      runtimeStatus,
      runtimeVersion: portable.exePath ? portable.version : null,
      runtimeSource: portable.exePath ? 'portable' : customExists ? 'custom' : hasSystem ? 'system' : null,
      portableVersion: spec.version,
      portableDownloadSizeBytes: spec.sizeBytes,
      portableLicenseNote: spec.licenseNote,
      portableHomepage: spec.homepage,
      portableDownloading: this.blenderPortable.downloading,
      lastError: this.blendLastError
    }
  }

  private async resolveBlenderRuntime(): Promise<BlendRuntimeInfo | null> {
    return this.blendExtract.findBestRuntime({
      customPath: this.blendCustomPath,
      portableRoot: this.blenderPortable.portableDir
    })
  }


  private async ensureCatalogLoaded(force: boolean): Promise<void> {
    if (this.disposed) return
    if (!force) {
      if (this.installer.getIndexCache()) return
      if (this.catalogRefreshPromise) return this.catalogRefreshPromise
      if (this.lastCatalogAttemptAt > 0 && this.now() - this.lastCatalogAttemptAt < 30_000) return
    } else {
      this.catalogAbortController?.abort()
    }
    const seq = ++this.catalogFetchSeq
    const controller = new AbortController()
    this.catalogAbortController = controller
    this.lastCatalogAttemptAt = this.now()
    const task = (async (): Promise<void> => {
      try {
        await this.installer.fetchIndex(controller.signal)
        if (this.disposed || seq !== this.catalogFetchSeq) return
        this.catalogError = undefined
        this.catalogUpdatedAt = this.now()
        const { items, catalog } = await this.buildListResult()
        this.emit({ type: 'catalog-updated', catalog, items })
      } catch (error) {
        if (this.disposed || seq !== this.catalogFetchSeq || controller.signal.aborted) return
        this.catalogError = error instanceof Error ? error.message : String(error)
        this.emit({
          type: 'catalog-updated',
          catalog: { updatedAt: this.catalogUpdatedAt, error: this.catalogError }
        })
      } finally {
        if (seq === this.catalogFetchSeq) {
          this.catalogRefreshPromise = null
          this.catalogAbortController = null
        }
      }
    })()
    this.catalogRefreshPromise = task
    return task
  }

  private scheduleBackgroundCatalogRefresh(): void {
    void this.ensureCatalogLoaded(false).catch(() => undefined)
  }

  async list(): Promise<PreviewExtensionListResult> {
    const result = await this.buildListResult()
    this.scheduleBackgroundCatalogRefresh()
    return result
  }

  async refreshCatalog(): Promise<PreviewExtensionListResult> {
    this.installer.invalidateIndex()
    await this.ensureCatalogLoaded(true)
    return this.buildListResult()
  }

  private async buildListResult(): Promise<PreviewExtensionListResult> {
    const items: PreviewExtensionView[] = []
    for (const id of PREVIEW_EXTENSION_IDS) {
      items.push(await this.buildView(id))
    }
    return {
      items,
      catalog: { updatedAt: this.catalogUpdatedAt, error: this.catalogError }
    }
  }

  async install(id: PreviewExtensionId): Promise<{ id: PreviewExtensionId; version: string }> {
    if (!getPreviewExtensionBuiltin(id)) throw new Error('未知的预览扩展')
    if (this.installing.has(id)) throw new Error('该扩展正在安装中')
    const controller = new AbortController()
    this.installControllers.set(id, controller)
    this.installing.add(id)
    const report = (phase: PreviewExtensionProgressPhase, receivedBytes?: number, totalBytes?: number, force = false): void => {
      this.throttleEmit(
        `install:${id}`,
        { type: 'install-progress', id, phase, receivedBytes, totalBytes },
        force
      )
    }
    try {
      const installed = await this.installer.install(id, controller.signal, (progress) => {
        report(progress.phase, progress.receivedBytes, progress.totalBytes, progress.phase !== 'downloading')
      })
      const record: PreviewExtensionInstallRecord = {
        installedVersion: installed.version,
        installedAt: this.now(),
        enabled: true,
        bridgeVersion: 1,
        toolsReady: false
      }
      this.state = { ...this.state, [id]: record }
      this.manifests.set(`${id}@${installed.version}`, installed.manifest)
      this.persist()
      const item = await this.buildView(id)
      this.emit({ type: 'install-finished', id, ok: true, version: installed.version, item })
      this.emit({ type: 'state-changed', item })
      return { id, version: installed.version }
    } catch (error) {
      const cancelled = error instanceof PreviewExtensionCancelledError || controller.signal.aborted
      const message = cancelled ? '安装已取消' : error instanceof Error ? error.message : String(error)
      this.emit({ type: 'install-finished', id, ok: false, error: message, cancelled })
      throw error
    } finally {
      this.installing.delete(id)
      this.installControllers.delete(id)
      this.progressThrottle.delete(`install:${id}`)
    }
  }

  cancelInstall(id: PreviewExtensionId): { cancelled: boolean } {
    const controller = this.installControllers.get(id)
    if (!controller) return { cancelled: false }
    controller.abort()
    return { cancelled: true }
  }

  async setEnabled(id: PreviewExtensionId, enabled: boolean): Promise<{ enabled: boolean }> {
    const record = this.state[id]
    if (!record) throw new Error('扩展尚未安装')
    if (enabled) {
      const manifest = await readInstalledManifest(this.installer.getExtensionDir(id, record.installedVersion), {
        id,
        version: record.installedVersion
      })
      if (!manifest) throw new Error('扩展文件不完整，请重新安装')
    }
    this.state = { ...this.state, [id]: { ...record, enabled } }
    this.persist()
    if (!enabled) {
      this.emit({ type: 'close-preview', id })
    }
    this.emit({ type: 'state-changed', item: await this.buildView(id) })
    return { enabled }
  }

  async uninstall(id: PreviewExtensionId): Promise<{ uninstalled: boolean }> {
    const record = this.state[id]
    if (!record) return { uninstalled: false }
    const controller = this.installControllers.get(id)
    controller?.abort()
    // 先切断协议访问（enabled=false 立即生效），再终止子进程与广播关闭预览。
    this.state = { ...this.state, [id]: { ...record, enabled: false } }
    this.persist()
    if (id === 'preview-dwg') {
      await this.dwgConvert.killAll().catch(() => undefined)
    }
    if (id === 'preview-blend') {
      await this.blendExtract.killAll().catch(() => undefined)
      this.blenderPortable.cancel()
    }
    this.emit({ type: 'close-preview', id })
    await this.installer.removeIdDir(id).catch(() => false)
    this.manifests.delete(`${id}@${record.installedVersion}`)
    const next = { ...this.state }
    delete next[id]
    this.state = next
    this.persist()
    this.emit({ type: 'state-changed', item: await this.buildView(id) })
    return { uninstalled: true }
  }

  async setBlenderCustomPath(rawPath: string | null): Promise<{ ok: boolean; version?: string; error?: string }> {
    const normalized = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : null
    if (!normalized) {
      await this.saveBlendCustomPath(null)
      this.blendExtract.clearVersionCache()
      const item = await this.buildView('preview-blend')
      this.emit({ type: 'state-changed', item })
      return { ok: true }
    }
    if (!/\.exe$/i.test(normalized)) {
      throw new Error('请选择 blender.exe 可执行文件')
    }
    try {
      const runtime = await this.blendExtract.probeRuntime(normalized, 'custom')
      await this.saveBlendCustomPath(normalized)
      this.blendLastError = undefined
      const item = await this.buildView('preview-blend')
      this.emit({ type: 'state-changed', item })
      return { ok: true, version: runtime.version }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`所选程序无法作为 Blender 预览运行时：${message}`)
    }
  }

  async downloadBlenderRuntime(): Promise<{ ready: boolean; version?: string }> {
    const record = this.state['preview-blend']
    if (!record || !record.enabled) throw new Error('请先安装并启用 Blender 预览扩展')
    const spec = await this.getBlenderPortableInfo()
    try {
      const result = await this.blenderPortable.install(spec, (progress) => {
        this.throttleEmit(
          'blender-runtime',
          {
            type: 'converter-progress',
            id: 'preview-blend',
            phase: progress.phase,
            receivedBytes: progress.receivedBytes,
            totalBytes: progress.totalBytes
          },
          progress.phase !== 'downloading'
        )
      })
      this.blendExtract.clearVersionCache()
      const runtime = await this.blendExtract.probeRuntime(result.exePath, 'portable')
      this.blendLastError = undefined
      const item = await this.buildView('preview-blend')
      this.emit({ type: 'converter-finished', id: 'preview-blend', ok: true, item })
      this.emit({ type: 'state-changed', item })
      return { ready: true, version: runtime.version }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.blendLastError = message
      this.emit({
        type: 'converter-finished',
        id: 'preview-blend',
        ok: false,
        error: message,
        item: await this.buildView('preview-blend')
      })
      throw error
    } finally {
      this.progressThrottle.delete('blender-runtime')
    }
  }

  cancelBlenderRuntimeDownload(): { cancelled: boolean } {
    const cancelled = this.blenderPortable.cancel()
    if (cancelled) {
      this.emit({
        type: 'converter-finished',
        id: 'preview-blend',
        ok: false,
        error: '便携版下载已取消'
      })
    }
    return { cancelled }
  }

  async cancelBlendPreparation(input: {
    workspaceRoot: string
    relativePath: string
  }): Promise<{ cancelled: boolean }> {
    assertWorkspaceAccessible(input.workspaceRoot)
    const absolutePath = await assertSafePath(input.workspaceRoot, input.relativePath)
    await this.blendExtract.killForBlendPath(absolutePath)
    return { cancelled: true }
  }

  private async resolveDwgConverterInfo(): Promise<PreviewExtensionDwgConverterInfo> {
    let cached = this.installer.getIndexCache()?.index.externalTools?.dwgConverter
    if (!cached) {
      await this.ensureCatalogLoaded(false)
      cached = this.installer.getIndexCache()?.index.externalTools?.dwgConverter
    }
    if (!cached) {
      throw new Error(this.catalogError ?? '当前目录未提供 DWG 转换器信息，请先刷新目录')
    }
    return {
      downloadSizeBytes: cached.sizeBytes,
      licenseNote: cached.licenseNote,
      homepage: cached.homepage
    }
  }

  async downloadDwgConverter(id: PreviewExtensionId): Promise<{ ready: boolean }> {
    if (id !== 'preview-dwg') throw new Error('仅 DWG 扩展需要转换器')
    const record = this.state[id]
    if (!record || !record.enabled) throw new Error('请先安装并启用 DWG 预览扩展')
    const baseDir = this.installer.getExtensionDir(id, record.installedVersion)
    const manifest = await this.installedManifest(id)
    if (!manifest) throw new Error('DWG 扩展文件不完整，请重新安装')
    const index = this.installer.getIndexCache()?.index ?? (await this.installer.fetchIndex())
    const converter = index.externalTools?.dwgConverter
    if (!converter) throw new Error('当前目录未提供 DWG 转换器信息')
    const config = this.deps.getBuildConfig()
    if (!validateAllowedAssetUrl(converter.url, config)) {
      throw new Error('转换器下载地址不受信任')
    }
    const tempRoot = join(this.deps.cacheRoot, '.tmp')
    await mkdir(tempRoot, { recursive: true })
    const partPath = join(tempRoot, `libredwg-${randomUUID()}.zip.part`)
    const progress = (
      phase: 'downloading' | 'verifying' | 'extracting',
      receivedBytes?: number,
      totalBytes?: number,
      force = false
    ): void => {
      this.throttleEmit(
        'converter',
        { type: 'converter-progress', id, phase, receivedBytes, totalBytes },
        force
      )
    }
    try {
      progress('downloading', 0, converter.sizeBytes, true)
      const downloaded = await downloadAssetToFile(converter.url, partPath, {
        config,
        fetchImpl: this.deps.fetchImpl,
        expectedBytes: converter.sizeBytes,
        maxBytes: converter.sizeBytes + 4 * 1024 * 1024,
        stallTimeoutMs: this.deps.stallTimeoutMs,
        onProgress: (receivedBytes, totalBytes) => progress('downloading', receivedBytes, totalBytes)
      })
      progress('verifying', downloaded.size, converter.sizeBytes, true)
      if (downloaded.size !== converter.sizeBytes) throw new Error('转换器包大小与签名索引不一致')
      if (downloaded.sha256.toLowerCase() !== converter.sha256.toLowerCase()) {
        throw new Error('转换器包 SHA-256 校验失败')
      }
      progress('extracting', undefined, undefined, true)
      const zip = await JSZip.loadAsync(await readFile(partPath))
      const toolsDir = join(baseDir, 'tools', 'win32-x64')
      await mkdir(toolsDir, { recursive: true })
      const found = new Set<string>()
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue
        const normalized = normalizeZipEntryPath(entry.name)
        if (normalized.unsafe) throw new Error('转换器包包含不安全的路径')
        const permissions = typeof entry.unixPermissions === 'number' ? entry.unixPermissions : 0
        if (permissions !== 0 && (permissions & 0o170000) === 0o120000) {
          throw new Error('转换器包包含符号链接条目')
        }
        const base = basename(normalized.path)
        const isRequired = DWG_TOOL_REQUIRED_FILES.includes(base)
        const isLicense = DWG_TOOL_LICENSE_PATTERN.test(base)
        if (!isRequired && !isLicense) continue
        const bytes = await entry.async('uint8array')
        if (bytes.byteLength > 128 * 1024 * 1024) throw new Error('转换器包内文件超过大小限制')
        await (await open(join(toolsDir, base), 'w').then(async (handle) => {
          try {
            await handle.writeFile(bytes)
          } finally {
            await handle.close()
          }
        }))
        if (isRequired) found.add(base)
      }
      const missing = DWG_TOOL_REQUIRED_FILES.filter((name) => !found.has(name))
      if (missing.length > 0) throw new Error(`转换器包缺少文件: ${missing.join(', ')}`)
      this.state = {
        ...this.state,
        [id]: { ...record, toolsReady: true }
      }
      this.persist()
      const item = await this.buildView(id)
      this.emit({ type: 'converter-finished', id, ok: true, item })
      this.emit({ type: 'state-changed', item })
      return { ready: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.emit({ type: 'converter-finished', id, ok: false, error: message })
      throw error
    } finally {
      await rm(partPath, { force: true }).catch(() => undefined)
      this.progressThrottle.delete('converter')
    }
  }

  async prepareFile(input: PreviewExtensionPrepareFileInput): Promise<PreviewExtensionPreparedFile> {
    if (!isPreviewExtensionId(input.extensionId)) throw new Error('未知的预览扩展')
    const id = input.extensionId
    const meta = getPreviewExtensionBuiltin(id)
    if (!meta) throw new Error('未知的预览扩展')
    if (!isPreviewExtensionSupportedOnPlatform(meta, this.platform)) {
      throw new Error('当前系统不支持该预览扩展')
    }
    const record = this.state[id]
    if (!record) throw new Error('预览扩展尚未安装')
    if (!record.enabled) throw new Error('预览扩展已禁用')
    const manifest = await this.installedManifest(id)
    if (!manifest) throw new Error('预览扩展文件不完整，请重新安装')

    assertWorkspaceAccessible(input.workspaceRoot)
    const absolutePath = await assertSafePath(input.workspaceRoot, input.relativePath)
    const info = await stat(absolutePath)
    if (!info.isFile()) throw new Error('目标不是普通文件')
    const ext = absolutePath.slice(absolutePath.lastIndexOf('.')).toLowerCase()
    if (!ext || !manifest.extensions.includes(ext)) {
      throw new Error('文件扩展名与预览扩展不匹配')
    }
    if (info.size > manifest.fileSizeLimitBytes) {
      throw new Error(
        `FILE_TOO_LARGE: 文件超过 ${Math.round(manifest.fileSizeLimitBytes / 1024 / 1024)} MB 预览上限`
      )
    }
    const fileName = basename(absolutePath)

    if (id === 'preview-blend') {
      const thumbPromise = extractBlendThumbnailFromFile(absolutePath).catch(() => null)
      const cached = await this.blendExtract.findFreshCache(absolutePath)
      if (cached && !cached.stale) {
        const bin = await readFile(cached.binPath)
        if (bin.byteLength <= 512 * 1024 * 1024) {
          const thumb = await thumbPromise
          return {
            bytes: new Uint8Array(bin),
            fileName,
            extensionId: id,
            size: bin.byteLength,
            mtime: info.mtimeMs,
            convertedFromBlend: true,
            ...(thumb ? { blendThumbnailPng: new Uint8Array(thumb.png) } : {}),
            fileKey: cached.fileKey,
            cacheHit: true
          }
        }
      }
      const runtime = await this.resolveBlenderRuntime()
      if (runtime) {
        try {
          const converted = await this.blendExtract.convert({ blendPath: absolutePath, runtime })
          const bin = await readFile(converted.binPath)
          const thumb = await thumbPromise
          this.blendLastError = undefined
          return {
            bytes: new Uint8Array(bin),
            fileName,
            extensionId: id,
            size: bin.byteLength,
            mtime: info.mtimeMs,
            convertedFromBlend: true,
            ...(thumb ? { blendThumbnailPng: new Uint8Array(thumb.png) } : {}),
            fileKey: converted.fileKey,
            cacheHit: converted.cached,
            warnings: converted.warnings
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (/取消/.test(message)) throw error
          this.blendLastError = message
          const thumb = await thumbPromise
          if (thumb) {
            return {
              bytes: new Uint8Array(thumb.png),
              fileName,
              extensionId: id,
              size: thumb.png.byteLength,
              mtime: info.mtimeMs,
              blendFallbackThumbnail: true,
              warnings: [`三维预览生成失败，已降级显示内嵌预览图：${message}`]
            }
          }
          throw new Error(`Blender 预览生成失败：${message}`)
        }
      }
      const spec = await this.getBlenderPortableInfo()
      const portableInfo: PreviewExtensionBlenderRuntimeInfo = {
        portableVersion: spec.version,
        portableDownloadSizeBytes: spec.sizeBytes,
        portableLicenseNote: spec.licenseNote,
        portableHomepage: spec.homepage,
        portableReady: false,
        downloading: this.blenderPortable.downloading,
        lastError: this.blendLastError ?? (this.blendCustomPath ? '自定义 Blender 路径当前不可用' : undefined)
      }
      const thumb = await thumbPromise
      return {
        needsConverter: true,
        converterKind: 'blender-runtime',
        converter: portableInfo,
        ...(thumb ? { blendThumbnailPng: new Uint8Array(thumb.png) } : {})
      }
    }

    if (id !== 'preview-dwg') {
      const bytes = await readFile(absolutePath)
      return {
        bytes: new Uint8Array(bytes),
        fileName,
        extensionId: id,
        size: info.size,
        mtime: info.mtimeMs
      }
    }
    const toolsDir = join(this.installer.getExtensionDir(id, record.installedVersion), 'tools', 'win32-x64')
    const toolReady = record.toolsReady === true && Boolean(await stat(join(toolsDir, 'dwg2dxf.exe')).catch(() => null))
    if (!toolReady) {
      return { needsConverter: true, converter: await this.resolveDwgConverterInfo() }
    }
    const converterVersion = this.installer.getIndexCache()?.index.externalTools?.dwgConverter?.version ?? '0.15'
    const revision: DwgRevision = input.dwgRevision === 'r12' ? 'r12' : 'r2000'
    const converted = await this.dwgConvert.convert({
      dwgPath: absolutePath,
      toolsDir,
      converterVersion,
      revision
    })
    const dxfStat = await stat(converted.dxfPath)
    if (dxfStat.size > DWG_CONVERTED_DXF_MAX_BYTES) {
      throw new Error('FILE_TOO_LARGE: 转换后的 DXF 超过 64 MB 预览上限，请在本地 CAD 软件中打开')
    }
    const dxfBytes = await readFile(converted.dxfPath)
    return {
      bytes: new Uint8Array(dxfBytes),
      fileName,
      extensionId: id,
      size: dxfBytes.byteLength,
      mtime: info.mtimeMs,
      convertedFromDwg: true,
      warnings: converted.warnings
    }
  }

  async prepareBlendThumbnail(input: {
    workspaceRoot: string
    relativePath: string
  }): Promise<{ png: Uint8Array | null }> {
    assertWorkspaceAccessible(input.workspaceRoot)
    const absolutePath = await assertSafePath(input.workspaceRoot, input.relativePath)
    if (!absolutePath.toLowerCase().endsWith('.blend')) return { png: null }
    const extracted = await extractBlendThumbnailFromFile(absolutePath).catch(() => null)
    return { png: extracted ? new Uint8Array(extracted.png) : null }
  }

  /** 协议 handler 专用：仅已安装、启用、版本一致的扩展目录可被预览 Session 读取。 */
  async getEnabledExtension(
    idRaw: string,
    version: string
  ): Promise<{ dir: string; manifest: PreviewExtensionPackageManifest } | null> {
    if (!isPreviewExtensionId(idRaw)) return null
    const id = idRaw
    const record = this.state[id]
    if (!record || !record.enabled) return null
    if (record.installedVersion !== version) return null
    const meta = getPreviewExtensionBuiltin(id)
    if (!meta || !isPreviewExtensionSupportedOnPlatform(meta, this.platform)) return null
    const manifest = await this.installedManifest(id)
    if (!manifest) return null
    return { dir: this.installer.getExtensionDir(id, version), manifest }
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.catalogAbortController?.abort()
    this.catalogAbortController = null
    this.catalogRefreshPromise = null
    for (const controller of this.installControllers.values()) controller.abort()
    this.installControllers.clear()
    await this.dwgConvert.killAll().catch(() => undefined)
    await this.blendExtract.killAll().catch(() => undefined)
    this.blenderPortable.cancel()
  }
}
