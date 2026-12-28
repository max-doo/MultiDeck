import { existsSync } from 'fs'
import { chmod, mkdir, readFile, readdir, rename, rm, writeFile } from 'fs/promises'
import { delimiter, dirname, join } from 'path'
import { spawn, type ChildProcess } from 'child_process'
import { gunzipSync } from 'zlib'
import JSZip from 'jszip'
import type {
  CliRuntimeAsset,
  PluginAuthEvent,
  PluginCliState,
  PluginManifest
} from '../../../shared/types/plugin'
import { ensureAgentBinPath } from '../agentRuntimeEnv'
import { getUpdateBuildConfig } from '../../updater/buildConfig'
import { downloadAssetToFile } from '../previewExt/previewExtensionInstaller'

const DOWNLOAD_STALL_TIMEOUT_MS = 30_000
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const MAX_EXTRACTED_BYTES = 768 * 1024 * 1024
const MAX_EXTRACTED_FILES = 2000
const PROBE_TIMEOUT_MS = 10_000
const INSPECT_CACHE_TTL_MS = 60_000
const ACTION_TIMEOUT_MS = 180_000
const BYTES_PER_MB = 1024 * 1024

interface CommandResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  cancelled: boolean
}

interface ActiveAction {
  controller: AbortController
  child: ChildProcess | null
}

type CliRuntimeAssetMap = NonNullable<PluginManifest['cliRuntime']>['assets']

function platformAssetKey(): keyof CliRuntimeAssetMap | null {
  if (process.platform === 'win32' && process.arch === 'x64') return 'win32-x64'
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'darwin-arm64'
  if (process.platform === 'darwin' && process.arch === 'x64') return 'darwin-x64'
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64'
  return null
}

function assetForPlatform(manifest: PluginManifest): CliRuntimeAsset | undefined {
  const key = platformAssetKey()
  return key ? manifest.cliRuntime?.assets[key] : undefined
}

function binaryFileName(manifest: PluginManifest): string {
  const runtime = manifest.cliRuntime
  if (!runtime) throw new Error('插件未定义 CLI 运行时')
  return process.platform === 'win32' ? `${runtime.binaryName}.exe` : runtime.binaryName
}

function formatMegabytes(bytes: number): string {
  return (bytes / BYTES_PER_MB).toFixed(1)
}

function assertSafeArchivePath(rawPath: string): string {
  const path = rawPath.replace(/\\/g, '/')
  if (
    !path ||
    path.includes('\0') ||
    path.startsWith('/') ||
    /^[A-Za-z]:\//.test(path) ||
    path.split('/').some((segment) => segment === '..')
  ) {
    throw new Error('压缩包包含不安全路径')
  }
  return path.replace(/^\.\//, '')
}

export interface ExtractedArchiveEntry {
  path: string
  kind: 'file' | 'directory'
  data?: Buffer
  mode: number
}

function stripArchiveRoot(entries: ExtractedArchiveEntry[]): ExtractedArchiveEntry[] {
  const roots = new Set(entries.map((entry) => entry.path.split('/')[0]))
  if (roots.size !== 1) return entries
  const root = [...roots][0]
  const prefix = `${root}/`
  if (!entries.some((entry) => entry.path.startsWith(prefix))) return entries
  const stripped: ExtractedArchiveEntry[] = []
  for (const entry of entries) {
    if (entry.path === root) continue
    if (!entry.path.startsWith(prefix)) {
      stripped.push(entry)
      continue
    }
    const rest = entry.path.slice(prefix.length)
    if (!rest) continue
    stripped.push({ ...entry, path: rest })
  }
  return stripped
}

function readTarString(buffer: Buffer, offset: number, length: number): string {
  const raw = buffer.subarray(offset, offset + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8').trim()
}

function parsePaxHeaders(data: Buffer): Record<string, string> {
  const result: Record<string, string> = {}
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(data.subarray(offset, space).toString('utf8'), 10)
    if (!Number.isFinite(length) || length <= 0) break
    const record = data
      .subarray(space + 1, offset + length)
      .toString('utf8')
      .replace(/\n$/, '')
    const equals = record.indexOf('=')
    if (equals > 0) result[record.slice(0, equals)] = record.slice(equals + 1)
    offset += length
  }
  return result
}

function readTarEntries(
  gzip: Buffer,
  limits: { maxTotalBytes: number; maxFiles: number }
): ExtractedArchiveEntry[] {
  const tar = gunzipSync(gzip)
  const entries: ExtractedArchiveEntry[] = []
  let offset = 0
  let pendingPath: string | undefined
  let pendingSize: number | undefined
  let totalBytes = 0
  let fileCount = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const name = readTarString(header, 0, 100)
    const prefix = readTarString(header, 345, 155)
    const fullName = prefix ? `${prefix}/${name}` : name
    const size = Number.parseInt(readTarString(header, 124, 12) || '0', 8)
    const mode = Number.parseInt(readTarString(header, 100, 8) || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const isMeta = type === 'x' || type === 'g' || type === 'L' || type === 'K'
    const effectiveSize = isMeta ? size : pendingSize ?? size
    const dataStart = offset + 512
    const dataEnd = dataStart + effectiveSize
    if (!Number.isFinite(effectiveSize) || effectiveSize < 0 || dataEnd > tar.length) {
      throw new Error('压缩包目录损坏')
    }
    const data = tar.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(effectiveSize / 512) * 512

    if (type === 'x') {
      const pax = parsePaxHeaders(data)
      if (pax.path) pendingPath = pax.path
      if (pax.size) pendingSize = Number.parseInt(pax.size, 10)
      continue
    }
    if (type === 'g' || type === 'K') continue
    if (type === 'L') {
      pendingPath = data.toString('utf8').replace(/\0+$/, '')
      continue
    }
    const rawPath = pendingPath ?? fullName
    pendingPath = undefined
    pendingSize = undefined
    if (type === '1' || type === '2') throw new Error('压缩包包含不支持的链接项')
    const normalized = assertSafeArchivePath(rawPath).replace(/\/+$/, '')
    if (type === '5') {
      entries.push({ path: normalized, kind: 'directory', mode: 0o755 })
      continue
    }
    if (type !== '0' && type !== '\0' && type !== '7') {
      throw new Error('压缩包包含不支持的条目类型')
    }
    const content = Buffer.from(data)
    totalBytes += content.length
    fileCount += 1
    if (totalBytes > limits.maxTotalBytes || fileCount > limits.maxFiles) {
      throw new Error('压缩包内容超过大小限制')
    }
    entries.push({ path: normalized, kind: 'file', data: content, mode: mode || 0o644 })
  }
  return entries
}

function normalizeZipPermissions(value: number | string | null | undefined): number {
  if (typeof value === 'number') return value
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 8)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

async function readZipEntries(
  archive: Buffer,
  limits: { maxTotalBytes: number; maxFiles: number; signal?: AbortSignal }
): Promise<ExtractedArchiveEntry[]> {
  const zip = await JSZip.loadAsync(archive)
  const entries: ExtractedArchiveEntry[] = []
  let totalBytes = 0
  let fileCount = 0
  for (const entry of Object.values(zip.files)) {
    limits.signal?.throwIfAborted()
    const normalized = assertSafeArchivePath(entry.name).replace(/\/+$/, '')
    if (!normalized) continue
    const permissions = normalizeZipPermissions(entry.unixPermissions)
    if (permissions !== 0 && (permissions & 0o170000) === 0o120000) {
      throw new Error('压缩包包含不支持的链接项')
    }
    if (entry.dir) {
      entries.push({ path: normalized, kind: 'directory', mode: 0o755 })
      continue
    }
    const data = await entry.async('nodebuffer')
    totalBytes += data.length
    fileCount += 1
    if (totalBytes > limits.maxTotalBytes || fileCount > limits.maxFiles) {
      throw new Error('压缩包内容超过大小限制')
    }
    entries.push({ path: normalized, kind: 'file', data, mode: permissions & 0o777 || 0o644 })
  }
  return entries
}

/**
 * 目录级解包：校验归档内路径安全，去掉统一顶层目录，保留 POSIX 可执行位。
 * 若 asset 声明了 darwinAppBundleShim，macOS 下在 binaryRelPath 生成指向 .app 内部二进制的 exec shim。
 */
export async function extractDirectoryPackage(
  asset: CliRuntimeAsset,
  archive: Buffer,
  destDir: string,
  platform: NodeJS.Platform = process.platform,
  limits: Partial<{ maxTotalBytes: number; maxFiles: number; signal: AbortSignal }> = {}
): Promise<void> {
  const resolvedLimits = {
    signal: limits.signal,
    maxTotalBytes: limits.maxTotalBytes ?? MAX_EXTRACTED_BYTES,
    maxFiles: limits.maxFiles ?? asset.maxExtractedFiles ?? MAX_EXTRACTED_FILES
  }
  const rawEntries = asset.archiveType === 'tar.gz'
    ? readTarEntries(archive, resolvedLimits)
    : await readZipEntries(archive, resolvedLimits)
  const entries = stripArchiveRoot(rawEntries)
  await mkdir(destDir, { recursive: true })
  for (const entry of entries) {
    limits.signal?.throwIfAborted()
    const target = join(destDir, entry.path)
    if (entry.kind === 'directory') {
      await mkdir(target, { recursive: true })
      continue
    }
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, entry.data ?? Buffer.alloc(0))
    if (platform !== 'win32') await chmod(target, (entry.mode & 0o777) | 0o600)
  }
  if (platform === 'darwin' && asset.darwinAppBundleShim) {
    const appBinaryRel = assertSafeArchivePath(asset.darwinAppBundleShim.appBinaryRelPath)
    const appBinary = join(destDir, appBinaryRel)
    if (!existsSync(appBinary)) throw new Error(`macOS CLI 包缺少 ${appBinaryRel}`)
    const shimPath = join(destDir, assertSafeArchivePath(asset.binaryRelPath))
    const shim = [
      '#!/bin/sh',
      'DIR="$(cd "$(dirname "$0")" && pwd)"',
      `exec "$DIR/${appBinaryRel}" "$@"`,
      ''
    ].join('\n')
    await writeFile(shimPath, shim, 'utf8')
    await chmod(shimPath, 0o755)
  }
}

async function extractBinary(asset: CliRuntimeAsset, archive: Buffer): Promise<Buffer> {
  if (asset.archiveType === 'tar.gz') {
    const want = assertSafeArchivePath(asset.binaryRelPath)
    const entries = readTarEntries(archive, {
      maxTotalBytes: MAX_EXTRACTED_BYTES,
      maxFiles: MAX_EXTRACTED_FILES
    })
    for (const entry of stripArchiveRoot(entries)) {
      if (entry.kind === 'file' && entry.path === want) return entry.data ?? Buffer.alloc(0)
    }
    throw new Error(`压缩包中未找到 ${want}`)
  }
  const wanted = assertSafeArchivePath(asset.binaryRelPath)
  const zip = await JSZip.loadAsync(archive)
  const entries = Object.values(zip.files).filter((entry) => !entry.dir)
  for (const entry of entries) assertSafeArchivePath(entry.name)
  const direct = zip.file(wanted)
  if (direct) return direct.async('nodebuffer')
  const rooted = entries.find((entry) => entry.name.replace(/\\/g, '/').endsWith(`/${wanted}`))
  if (!rooted) throw new Error(`压缩包中未找到 ${wanted}`)
  return rooted.async('nodebuffer')
}

function quoteShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value
  if (process.platform === 'win32') return `"${value.replace(/"/g, '""')}"`
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function shellCommand(command: string, args: string[]): string {
  return [command, ...args].map(quoteShellArg).join(' ')
}

function findOnPath(fileName: string): string | null {
  const pathValue = Object.keys(process.env).find((key) => key.toLowerCase() === 'path')
    ? process.env[Object.keys(process.env).find((key) => key.toLowerCase() === 'path')!]
    : undefined
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  for (const dir of (pathValue ?? '').split(delimiter).filter(Boolean)) {
    for (const ext of extensions) {
      const candidate = join(dir, fileName.toLowerCase().endsWith(ext.toLowerCase()) ? fileName : `${fileName}${ext}`)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

function extractUrls(text: string): string[] {
  const urls = new Set<string>()
  for (const match of text.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    urls.add(match[0].replace(/[),.;]+$/, ''))
  }
  return [...urls]
}

function stripAnsi(text: string): string {
  const ansiEscape = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g')
  return text.replace(ansiEscape, '')
}

/**
 * 从 CLI probeCmd 输出提取版本号：
 * - 若首个非空行为 JSON 对象，优先读取 result.version 或顶层 version；
 * - 否则回退为原始首行文本（兼容 `--version` 纯文本 CLI）。
 */
export function extractCliVersion(stdout: string, stderr: string): string {
  const primary = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  const fallback = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean)
  const firstLine = primary ?? fallback ?? ''
  if (!firstLine) return ''
  if (firstLine.startsWith('{')) {
    try {
      const parsed = JSON.parse(firstLine) as {
        version?: unknown
        result?: { version?: unknown }
      }
      if (typeof parsed.result?.version === 'string' && parsed.result.version.trim()) {
        return parsed.result.version.trim()
      }
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim()
      }
    } catch {
      // 非合法 JSON，保持原样文本回退
    }
  }
  return firstLine
}

async function terminateTree(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null) return
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      })
      killer.once('close', () => resolve())
      killer.once('error', () => resolve())
    })
    return
  }
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  await new Promise((resolve) => setTimeout(resolve, 250))
  if (child.exitCode === null) {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

export class PluginCliRuntime {
  private readonly active = new Map<string, ActiveAction>()
  private readonly children = new Set<ChildProcess>()
  private readonly inspectCache = new Map<string, { at: number; state: PluginCliState }>()

  constructor(
    private readonly agentDir: string,
    private readonly emit: (event: PluginAuthEvent) => void,
    private readonly openExternal: (url: string) => void,
    private readonly resolveProxy?: (url: string) => Promise<string | null>
  ) {}

  private managedPath(manifest: PluginManifest): string {
    return join(this.agentDir, 'bin', binaryFileName(manifest))
  }

  private managedDirectory(manifest: PluginManifest, versionOverride?: string): string {
    const runtime = manifest.cliRuntime
    if (!runtime) throw new Error('插件未定义 CLI 运行时')
    return join(this.agentDir, 'plugins', manifest.id, versionOverride ?? runtime.pinnedVersion)
  }

  private invalidateCache(pluginId: string): void {
    const prefix = `${pluginId}:`
    for (const key of this.inspectCache.keys()) {
      if (key.startsWith(prefix)) this.inspectCache.delete(key)
    }
  }

  /** 目录包的受管安装目录；单文件二进制包返回 null。 */
  public getManagedInstallDir(manifest: PluginManifest, installedVersion?: string): string | null {
    const asset = assetForPlatform(manifest)
    return asset?.layout === 'directory' ? this.managedDirectory(manifest, installedVersion) : null
  }

  public isInstalled(manifest: PluginManifest, installedVersion?: string): boolean {
    const dir = this.getManagedInstallDir(manifest, installedVersion)
    if (dir) {
      const asset = assetForPlatform(manifest)
      return Boolean(asset) && existsSync(join(dir, asset!.binaryRelPath))
    }
    return existsSync(this.managedPath(manifest))
  }

  private resolveCommand(
    manifest: PluginManifest,
    installedVersion?: string
  ): { command: string; source: 'managed' | 'system' } | null {
    const dir = this.getManagedInstallDir(manifest, installedVersion)
    if (dir) {
      const asset = assetForPlatform(manifest)
      if (!asset) return null
      const managed = join(dir, asset.binaryRelPath)
      if (existsSync(managed)) return { command: managed, source: 'managed' }
      return null
    }
    const managed = this.managedPath(manifest)
    if (existsSync(managed)) return { command: managed, source: 'managed' }
    const runtime = manifest.cliRuntime
    if (!runtime) return null
    const system = findOnPath(runtime.binaryName)
    return system ? { command: system, source: 'system' } : null
  }

  private async resolveSpawnEnv(manifest: PluginManifest): Promise<NodeJS.ProcessEnv | undefined> {
    const runtime = manifest.cliRuntime
    if (!runtime?.injectSystemProxy || !runtime.proxyProbeUrl || !this.resolveProxy) {
      return undefined
    }
    let proxyUrl: string | null = null
    try {
      proxyUrl = await this.resolveProxy(runtime.proxyProbeUrl)
    } catch {
      return undefined
    }
    if (!proxyUrl) return undefined
    const envNames = runtime.proxyEnvNames ?? ['HTTPS_PROXY', 'HTTP_PROXY']
    const nextEnv: NodeJS.ProcessEnv = { ...process.env }
    let changed = false
    for (const key of envNames) {
      if (!nextEnv[key] || !nextEnv[key]?.trim()) {
        nextEnv[key] = proxyUrl
        changed = true
      }
    }
    return changed ? nextEnv : undefined
  }

  public async inspect(
    manifest: PluginManifest,
    options: { installedVersion?: string; force?: boolean } = {}
  ): Promise<PluginCliState> {
    const resolved = this.resolveCommand(manifest, options.installedVersion)
    if (!resolved) return { installed: false, source: 'none' }
    const cacheKey = `${manifest.id}:${resolved.command}`
    const cached = this.inspectCache.get(cacheKey)
    if (!options.force && cached && Date.now() - cached.at < INSPECT_CACHE_TTL_MS) {
      return { ...cached.state }
    }
    const runtime = manifest.cliRuntime!
    try {
      const spawnEnv = await this.resolveSpawnEnv(manifest)
      const probeTimeout = Math.max(PROBE_TIMEOUT_MS, runtime.statusTimeoutMs ?? PROBE_TIMEOUT_MS)
      const versionResult = await this.runCommand(
        manifest.id,
        resolved.command,
        runtime.probeCmd,
        probeTimeout,
        { env: spawnEnv, autoOpenUrls: false }
      )
      if (versionResult.code !== 0) throw new Error(`CLI 版本检测失败（退出码 ${versionResult.code ?? '未知'}）`)
      const version = extractCliVersion(versionResult.stdout, versionResult.stderr)
      if (!runtime.statusCmd) {
        const state: PluginCliState = {
          installed: true,
          source: resolved.source,
          ...(version ? { version } : {})
        }
        this.inspectCache.set(cacheKey, { at: Date.now(), state })
        return { ...state }
      }
      let loggedIn: boolean | undefined
      let configured: boolean | undefined = runtime.initCmd ? undefined : true
      try {
        const statusTimeout = runtime.statusTimeoutMs ?? PROBE_TIMEOUT_MS
        const statusResult = await this.runCommand(
          manifest.id,
          resolved.command,
          runtime.statusCmd,
          statusTimeout,
          { env: spawnEnv, autoOpenUrls: false }
        )
        const statusText = `${statusResult.stdout}\n${statusResult.stderr}`
        loggedIn =
          statusResult.code === 0 &&
          !/not\s+logged|未登录|login required|"authenticated"\s*:\s*false/i.test(statusText)
        if (runtime.initCmd) {
          configured = !/not\s+configured|未配置|config required/i.test(statusText)
        }
      } catch (error) {
        // 超时和进程启动失败不能证明账号已退出，不应引导用户重复登录。
        return {
          installed: true, source: resolved.source, configured,
          ...(version ? { version } : {}),
          lastError: error instanceof Error ? error.message : String(error)
        }
      }
      const state: PluginCliState = {
        installed: true,
        source: resolved.source,
        ...(version ? { version } : {}),
        configured,
        loggedIn
      }
      this.inspectCache.set(cacheKey, { at: Date.now(), state })
      return { ...state }
    } catch (error) {
      return {
        installed: true,
        source: resolved.source,
        lastError: error instanceof Error ? error.message : String(error)
      }
    }
  }

  public async install(manifest: PluginManifest): Promise<void> {
    const runtime = manifest.cliRuntime
    if (!runtime) throw new Error('插件未定义 CLI 运行时')
    const asset = assetForPlatform(manifest)
    if (!asset) throw new Error(`当前平台没有可用的 ${manifest.name} CLI`)
    const action = this.begin(manifest.id)
    const pluginRoot = join(this.agentDir, 'plugins', manifest.id)
    const workDir = join(pluginRoot, `.tmp-${process.pid}-${Date.now()}`)
    this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'started', message: '正在下载 CLI' })
    try {
      await mkdir(workDir, { recursive: true })
      const archivePath = join(workDir, 'archive')
      const download = await downloadAssetToFile(asset.url, archivePath, {
        config: getUpdateBuildConfig(),
        signal: action.controller.signal,
        maxBytes: MAX_ARCHIVE_BYTES,
        stallTimeoutMs: DOWNLOAD_STALL_TIMEOUT_MS,
        onProgress: (received, total) => {
          const percent = total && total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : undefined
          const detail = total && total > 0
            ? `${formatMegabytes(received)} / ${formatMegabytes(total)} MB`
            : `${formatMegabytes(received)} MB`
          this.emit({
            pluginId: manifest.id,
            channel: 'cli',
            phase: 'progress',
            message: `正在下载 ${detail}`,
            ...(percent !== undefined ? { progressPercent: percent } : {})
          })
        }
      })
      if (download.sha256.toLowerCase() !== asset.sha256.toLowerCase()) {
        throw new Error('CLI 下载校验失败：SHA-256 不匹配')
      }
      if (action.controller.signal.aborted) throw new Error('操作已取消')
      const archive = await readFile(archivePath)

      if (asset.layout === 'directory') {
        const extractDir = join(workDir, 'extract')
        this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'progress', message: '正在解压' })
        await extractDirectoryPackage(asset, archive, extractDir, process.platform, {
          signal: action.controller.signal,
          maxFiles: asset.maxExtractedFiles ?? MAX_EXTRACTED_FILES
        })
        action.controller.signal.throwIfAborted()
        if (!existsSync(join(extractDir, asset.binaryRelPath))) {
          throw new Error(`压缩包中未找到 ${asset.binaryRelPath}`)
        }
        const targetDir = this.managedDirectory(manifest)
        await mkdir(dirname(targetDir), { recursive: true })
        action.controller.signal.throwIfAborted()
        // 同版本重装也先保留可运行的旧目录，替换失败时恢复。
        const backup = join(pluginRoot, `.tmp-backup-${process.pid}-${Date.now()}`)
        const replacing = existsSync(targetDir)
        if (replacing) await rename(targetDir, backup)
        try {
          action.controller.signal.throwIfAborted()
          await rename(extractDir, targetDir)
        } catch (error) {
          if (replacing) await rename(backup, targetDir)
          throw error
        }
        if (replacing) await rm(backup, { recursive: true, force: true }).catch(() => undefined)
      } else {
        const binary = await extractBinary(asset, archive)
        if (action.controller.signal.aborted) throw new Error('操作已取消')
        const targetDir = join(this.agentDir, 'bin')
        await mkdir(targetDir, { recursive: true })
        const target = this.managedPath(manifest)
        const temp = `${target}.tmp-${process.pid}-${Date.now()}`
        try {
          await writeFile(temp, binary)
          if (process.platform !== 'win32') await chmod(temp, 0o755)
          await rename(temp, target)
        } finally {
          await rm(temp, { force: true }).catch(() => undefined)
        }
        ensureAgentBinPath(this.agentDir)
      }
      this.invalidateCache(manifest.id)
      this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'completed', message: 'CLI 已安装' })
    } catch (error) {
      const cancelled = action.controller.signal.aborted
      const message = cancelled ? '操作已取消' : error instanceof Error ? error.message : String(error)
      this.emit({
        pluginId: manifest.id,
        channel: 'cli',
        phase: cancelled ? 'cancelled' : 'error',
        message
      })
      if (cancelled) throw new Error('操作已取消')
      throw error
    } finally {
      await rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(() => undefined)
      this.finish(manifest.id, action)
    }
  }

  /** 仅在技能、安装记录、宿主路径全部切换成功后清理旧版本。 */
  public async pruneOtherVersions(manifest: PluginManifest): Promise<void> {
    const keepVersion = manifest.cliRuntime?.pinnedVersion
    if (!keepVersion || !this.getManagedInstallDir(manifest)) return
    const pluginRoot = join(this.agentDir, 'plugins', manifest.id)
    try {
      const entries = await readdir(pluginRoot, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name === keepVersion || entry.name.startsWith('.tmp-')) continue
        await rm(join(pluginRoot, entry.name), { recursive: true, force: true }).catch(() => undefined)
      }
    } catch {
      // 版本清理是收尾优化，不影响本次安装结果。
    }
  }

  /** 卸载时删除受管二进制或目录包；目录删除前调用方必须先停掉占用文件的进程。 */
  public async removeManaged(manifest: PluginManifest, installedVersion?: string): Promise<void> {
    this.invalidateCache(manifest.id)
    const dir = this.getManagedInstallDir(manifest, installedVersion)
    if (dir) {
      await rm(join(this.agentDir, 'plugins', manifest.id), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200
      }).catch(() => undefined)
      return
    }
    await rm(this.managedPath(manifest), { force: true, maxRetries: 5, retryDelay: 150 }).catch(() => undefined)
  }

  /** 停用、重装或卸载前尽力执行 stopCmd（如关闭后台浏览器），不发 auth 事件、失败不阻塞。 */
  public async stop(manifest: PluginManifest, installedVersion?: string): Promise<void> {
    const stopCmd = manifest.cliRuntime?.stopCmd
    if (!stopCmd?.length) return
    const resolved = this.resolveCommand(manifest, installedVersion)
    if (!resolved) return
    try {
      const spawnEnv = await this.resolveSpawnEnv(manifest)
      await this.runCommand(
        manifest.id,
        resolved.command,
        stopCmd,
        5_000,
        { env: spawnEnv, autoOpenUrls: false }
      )
    } catch {
      // 尽力清理，浏览器未运行或超时均不阻断停用/重装/卸载流程。
    }
  }

  public async runAction(
    manifest: PluginManifest,
    actionName: 'init' | 'login' | 'status' | 'logout',
    installedVersion?: string
  ): Promise<CommandResult> {
    const runtime = manifest.cliRuntime
    if (!runtime) throw new Error('插件未定义 CLI 运行时')
    const resolved = this.resolveCommand(manifest, installedVersion)
    if (!resolved) throw new Error(`请先安装 ${manifest.name} CLI`)
    const command = actionName === 'init'
      ? runtime.initCmd
      : actionName === 'login'
        ? runtime.loginCmd
        : actionName === 'logout'
          ? runtime.logoutCmd
          : runtime.statusCmd
    if (!command) {
      if (actionName === 'status') {
        const state = await this.inspect(manifest, { installedVersion, force: true })
        if (!state.installed || state.lastError) {
          throw new Error(state.lastError || `${manifest.name} CLI 未安装`)
        }
        this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'completed' })
        return { code: 0, stdout: state.version ?? '', stderr: '', timedOut: false, cancelled: false }
      }
      throw new Error('CLI 不支持该操作')
    }
    this.invalidateCache(manifest.id)
    const action = this.begin(manifest.id)
    this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'started', message: `正在执行 ${actionName}` })
    try {
      const spawnEnv = await this.resolveSpawnEnv(manifest)
      const timeoutMs = actionName === 'status'
        ? (runtime.statusTimeoutMs ?? PROBE_TIMEOUT_MS)
        : ACTION_TIMEOUT_MS
      const autoOpenUrls = actionName === 'init' || actionName === 'login'
      const result = await this.runCommand(
        manifest.id,
        resolved.command,
        command,
        timeoutMs,
        { action, env: spawnEnv, autoOpenUrls }
      )
      if (result.timedOut) {
        throw new Error('CLI 操作超时')
      }
      if (result.cancelled) {
        throw new Error('操作已取消')
      }
      if (result.code !== 0) {
        const message = result.stderr.trim() || result.stdout.trim() || `CLI 退出码 ${result.code ?? '未知'}`
        throw new Error(message)
      }
      this.invalidateCache(manifest.id)
      this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'completed' })
      return result
    } catch (error) {
      const timedOut = error instanceof Error && error.message === 'CLI 操作超时'
      const cancelled = action.controller.signal.aborted && !timedOut
      const failure = cancelled ? new Error('操作已取消') : error
      this.emit({
        pluginId: manifest.id,
        channel: 'cli',
        phase: cancelled ? 'cancelled' : 'error',
        message: failure instanceof Error ? failure.message : String(failure)
      })
      throw failure
    } finally {
      this.finish(manifest.id, action)
    }
  }

  public async cancel(pluginId: string): Promise<void> {
    const action = this.active.get(pluginId)
    if (!action) return
    action.controller.abort()
    if (action.child) await terminateTree(action.child)
  }

  public async dispose(): Promise<void> {
    await Promise.all([...this.active.keys()].map((pluginId) => this.cancel(pluginId)))
    this.active.clear()
    await Promise.all([...this.children].map((child) => terminateTree(child)))
    this.children.clear()
  }

  private begin(pluginId: string): ActiveAction {
    const existing = this.active.get(pluginId)
    if (existing) throw new Error('该插件已有进行中的 CLI 操作')
    const action: ActiveAction = { controller: new AbortController(), child: null }
    this.active.set(pluginId, action)
    return action
  }

  private finish(pluginId: string, action: ActiveAction): void {
    if (this.active.get(pluginId) === action) this.active.delete(pluginId)
  }

  private runCommand(
    pluginId: string,
    command: string,
    args: string[],
    timeoutMs: number,
    options: { action?: ActiveAction; env?: NodeJS.ProcessEnv; autoOpenUrls?: boolean } = {}
  ): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const action = options.action ?? { controller: new AbortController(), child: null }
      action.controller.signal.throwIfAborted()
      const autoOpenUrls = options.autoOpenUrls === true
      const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
      const child = useShell
        ? spawn(shellCommand(command, args), {
            shell: true,
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
            ...(options.env ? { env: options.env } : {})
          })
        : spawn(command, args, {
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe'],
            ...(options.env ? { env: options.env } : {})
          })
      this.children.add(child)
      action.child = child
      let stdout = ''
      let stderr = ''
      let settled = false
      let timedOut = false
      const seenUrls = new Set<string>()
      const timeout = setTimeout(() => {
        timedOut = true
        action.controller.abort()
        void terminateTree(child)
      }, timeoutMs)
      const onOutput = (chunk: Buffer, target: 'stdout' | 'stderr'): void => {
        const text = chunk.toString('utf8')
        if (target === 'stdout') stdout += text
        else stderr += text
        const cleanText = stripAnsi(text)
        if (autoOpenUrls) {
          for (const url of extractUrls(cleanText)) {
            if (seenUrls.has(url)) continue
            seenUrls.add(url)
            this.emit({ pluginId, channel: 'cli', phase: 'auth_url', authUrl: url, message: url })
            this.openExternal(url)
          }
        }
        const line = cleanText.trim()
        if (line) this.emit({ pluginId, channel: 'cli', phase: 'output', message: line })
      }
      child.stdout?.on('data', (chunk: Buffer) => onOutput(chunk, 'stdout'))
      child.stderr?.on('data', (chunk: Buffer) => onOutput(chunk, 'stderr'))
      child.once('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        action.child = null
        this.children.delete(child)
        reject(error)
      })
      child.once('close', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        action.child = null
        this.children.delete(child)
        if (timedOut) {
          reject(new Error('CLI 操作超时'))
          return
        }
        resolve({ code, stdout, stderr, timedOut, cancelled: action.controller.signal.aborted })
      })
    })
  }
}
