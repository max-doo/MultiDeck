import { net } from 'electron'
import { createHash } from 'crypto'
import { existsSync } from 'fs'
import { chmod, mkdir, rename, rm, writeFile } from 'fs/promises'
import { delimiter, join } from 'path'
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

const DOWNLOAD_TIMEOUT_MS = 120_000
const PROBE_TIMEOUT_MS = 10_000
const ACTION_TIMEOUT_MS = 180_000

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

function platformAssetKey(): keyof CliRuntimeAssetMap | null {
  if (process.platform === 'win32' && process.arch === 'x64') return 'win32-x64'
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'darwin-arm64'
  if (process.platform === 'darwin' && process.arch === 'x64') return 'darwin-x64'
  if (process.platform === 'linux' && process.arch === 'x64') return 'linux-x64'
  return null
}

type CliRuntimeAssetMap = NonNullable<PluginManifest['cliRuntime']>['assets']

function binaryFileName(manifest: PluginManifest): string {
  const runtime = manifest.cliRuntime
  if (!runtime) throw new Error('插件未定义 CLI 运行时')
  return process.platform === 'win32' ? `${runtime.binaryName}.exe` : runtime.binaryName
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

function readTarString(buffer: Buffer, offset: number, length: number): string {
  const raw = buffer.subarray(offset, offset + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? raw.length : end).toString('utf8').trim()
}

function parsePaxPath(buffer: Buffer): string | undefined {
  const text = buffer.toString('utf8')
  for (const line of text.split('\n')) {
    const match = line.match(/^\d+ path=(.+)$/)
    if (match) return match[1]
  }
  return undefined
}

function extractTarFile(gzip: Buffer, wantedPath: string): Buffer {
  const tar = gunzipSync(gzip)
  let offset = 0
  let pendingPath: string | undefined
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const name = readTarString(header, 0, 100)
    const prefix = readTarString(header, 345, 155)
    const fullName = prefix ? `${prefix}/${name}` : name
    const size = Number.parseInt(readTarString(header, 124, 12) || '0', 8)
    const type = String.fromCharCode(header[156] || 48)
    const dataStart = offset + 512
    const dataEnd = dataStart + size
    if (!Number.isFinite(size) || dataEnd > tar.length) throw new Error('压缩包目录损坏')
    const data = tar.subarray(dataStart, dataEnd)
    if (type === 'x' || type === 'g') {
      pendingPath = parsePaxPath(data) ?? pendingPath
    } else if (type === 'L') {
      pendingPath = data.toString('utf8').replace(/\0+$/, '')
    } else {
      const safeName = assertSafeArchivePath(pendingPath ?? fullName)
      pendingPath = undefined
      if (safeName === wantedPath && (type === '0' || type === '\0')) return Buffer.from(data)
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  throw new Error(`压缩包中未找到 ${wantedPath}`)
}

async function extractBinary(asset: CliRuntimeAsset, archive: Buffer): Promise<Buffer> {
  const wanted = assertSafeArchivePath(asset.binaryRelPath)
  if (asset.archiveType === 'tar.gz') return extractTarFile(archive, wanted)
  const zip = await JSZip.loadAsync(archive)
  for (const entry of Object.values(zip.files)) {
    assertSafeArchivePath(entry.name)
  }
  const file = zip.file(wanted)
  if (!file) throw new Error(`压缩包中未找到 ${wanted}`)
  return file.async('nodebuffer')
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

  constructor(
    private readonly agentDir: string,
    private readonly emit: (event: PluginAuthEvent) => void,
    private readonly openExternal: (url: string) => void
  ) {}

  private managedPath(manifest: PluginManifest): string {
    return join(this.agentDir, 'bin', binaryFileName(manifest))
  }

  private resolveCommand(manifest: PluginManifest): { command: string; source: 'managed' | 'system' } | null {
    const managed = this.managedPath(manifest)
    if (existsSync(managed)) return { command: managed, source: 'managed' }
    const runtime = manifest.cliRuntime
    if (!runtime) return null
    const system = findOnPath(runtime.binaryName)
    return system ? { command: system, source: 'system' } : null
  }

  public async inspect(manifest: PluginManifest): Promise<PluginCliState> {
    const resolved = this.resolveCommand(manifest)
    if (!resolved) return { installed: false, source: 'none' }
    const runtime = manifest.cliRuntime!
    try {
      const versionResult = await this.runCommand(manifest.id, resolved.command, runtime.probeCmd, PROBE_TIMEOUT_MS)
      const version = `${versionResult.stdout}\n${versionResult.stderr}`.trim().split(/\r?\n/)[0]
      let loggedIn: boolean | undefined
      let configured: boolean | undefined
      try {
        const statusResult = await this.runCommand(manifest.id, resolved.command, runtime.statusCmd, PROBE_TIMEOUT_MS)
        const statusText = `${statusResult.stdout}\n${statusResult.stderr}`
        loggedIn = statusResult.code === 0 && !/not\s+logged|未登录|login required/i.test(statusText)
        configured = !/not\s+configured|未配置|config required/i.test(statusText)
      } catch {
        loggedIn = false
      }
      return {
        installed: true,
        source: resolved.source,
        ...(version ? { version } : {}),
        configured,
        loggedIn
      }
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
    const key = platformAssetKey()
    const asset = key ? runtime.assets[key] : undefined
    if (!asset) throw new Error(`当前平台没有可用的 ${manifest.name} CLI`)
    const action = this.begin(manifest.id)
    this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'started', message: '正在下载 CLI' })
    try {
      const signal = AbortSignal.any([action.controller.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)])
      const response = await net.fetch(asset.url, { signal })
      if (!response.ok) throw new Error(`CLI 下载失败（HTTP ${response.status}）`)
      const archive = Buffer.from(await response.arrayBuffer())
      const actual = createHash('sha256').update(archive).digest('hex')
      if (actual.toLowerCase() !== asset.sha256.toLowerCase()) {
        throw new Error('CLI 下载校验失败：SHA-256 不匹配')
      }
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
      this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'completed', message: 'CLI 已安装' })
    } catch (error) {
      const cancelled = action.controller.signal.aborted
      this.emit({
        pluginId: manifest.id,
        channel: 'cli',
        phase: cancelled ? 'cancelled' : 'error',
        message: error instanceof Error ? error.message : String(error)
      })
      throw error
    } finally {
      this.finish(manifest.id, action)
    }
  }

  public async runAction(
    manifest: PluginManifest,
    actionName: 'init' | 'login' | 'status' | 'logout'
  ): Promise<CommandResult> {
    const runtime = manifest.cliRuntime
    if (!runtime) throw new Error('插件未定义 CLI 运行时')
    const resolved = this.resolveCommand(manifest)
    if (!resolved) throw new Error('请先安装飞书 CLI')
    const command = actionName === 'init'
      ? runtime.initCmd
      : actionName === 'login'
        ? runtime.loginCmd
        : actionName === 'logout'
          ? runtime.logoutCmd
          : runtime.statusCmd
    if (!command) throw new Error('CLI 不支持该操作')
    const action = this.begin(manifest.id)
    this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'started', message: `正在执行 ${actionName}` })
    try {
      const result = await this.runCommand(
        manifest.id,
        resolved.command,
        command,
        actionName === 'status' ? PROBE_TIMEOUT_MS : ACTION_TIMEOUT_MS,
        action
      )
      if (result.timedOut) {
        throw new Error('CLI 操作超时')
      }
      if (result.cancelled) {
        this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'cancelled' })
        throw new Error('操作已取消')
      }
      if (result.code !== 0) {
        const message = result.stderr.trim() || result.stdout.trim() || `CLI 退出码 ${result.code ?? '未知'}`
        throw new Error(message)
      }
      this.emit({ pluginId: manifest.id, channel: 'cli', phase: 'completed' })
      return result
    } catch (error) {
      const timedOut = error instanceof Error && error.message === 'CLI 操作超时'
      this.emit({
        pluginId: manifest.id,
        channel: 'cli',
        phase: timedOut ? 'error' : action.controller.signal.aborted ? 'cancelled' : 'error',
        message: error instanceof Error ? error.message : String(error)
      })
      throw error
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
    providedAction?: ActiveAction
  ): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const action = providedAction ?? { controller: new AbortController(), child: null }
      const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(command)
      const child = useShell
        ? spawn(shellCommand(command, args), {
            shell: true,
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe']
          })
        : spawn(command, args, {
            windowsHide: true,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe']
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
        for (const url of extractUrls(cleanText)) {
          if (seenUrls.has(url)) continue
          seenUrls.add(url)
          this.emit({ pluginId, channel: 'cli', phase: 'auth_url', authUrl: url, message: url })
          this.openExternal(url)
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
