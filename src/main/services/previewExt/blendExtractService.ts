import { spawn as nodeSpawn, spawnSync, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import {
  BLEND_EXTRACT_PYTHON_SOURCE,
  BLEND_EXTRACT_SCRIPT_VERSION
} from './blendExtractScript'
import { parseBlendSceneBinary, type ParsedBlendScene } from '../../../shared/utils/blendSceneFormat'

export const BLEND_EXTRACT_TIMEOUT_MS = 180_000
export const BLEND_KILL_GRACE_MS = 3_000
export const BLEND_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024
export const BLEND_MAX_OUTPUT_BYTES = 512 * 1024 * 1024
export const BLEND_MIN_VERSION_MAJOR = 3
export const BLEND_MAX_CONCURRENT = 2

export interface BlendRuntimeInfo {
  exePath: string
  version: string
  source: 'custom' | 'portable' | 'system'
}

export interface BlendCacheDependency {
  path: string
  size: number | null
  mtimeMs: number | null
}

export interface BlendConvertResult {
  binPath: string
  cached: boolean
  stale: boolean
  fileKey: string
  runtime: BlendRuntimeInfo
  warnings: string[]
}

export interface BlendConvertOptions {
  blendPath: string
  runtime: BlendRuntimeInfo
  signal?: AbortSignal
}

export interface BlendExtractServiceDeps {
  cacheRoot: string
  scriptDir: string
  spawnImpl?: typeof nodeSpawn
  killTreeImpl?: (pid: number) => Promise<void>
  timeoutMs?: number
  killGraceMs?: number
  maxCacheBytes?: number
  maxConcurrent?: number
  platform?: NodeJS.Platform
}

interface ActiveChild {
  child: ChildProcess
  blendPath: string
}

interface CachedMeta {
  version: 1
  fileKey: string
  runtimeVersion: string
  sourceSize: number
  sourceMtimeMs: number
  deps: BlendCacheDependency[]
  warnings: string[]
  binBytes: number
}

export class BlendConvertError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'TOOL_MISSING'
      | 'UNSUPPORTED_VERSION'
      | 'TIMEOUT'
      | 'CANCELLED'
      | 'OUTPUT_INVALID'
      | 'SPAWN_FAILED'
  ) {
    super(message)
    this.name = 'BlendConvertError'
  }
}

export function isValidBlendExeCandidate(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw.trim()) return false
  return /\.exe$/i.test(raw.trim())
}

export function findPortableBlenderExe(portableRoot: string): string | null {
  if (!existsSync(portableRoot)) return null
  try {
    const direct = join(portableRoot, 'blender.exe')
    if (existsSync(direct)) return direct
    for (const entry of readdirSync(portableRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === '.tmp') continue
      const nested = join(portableRoot, entry.name, 'blender.exe')
      if (existsSync(nested)) return nested
    }
  } catch {
    return null
  }
  return null
}

export function detectSystemBlenderCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const candidates: string[] = []
  if (platform === 'win32') {
    for (const key of ['ProgramFiles', 'ProgramFiles(x86)']) {
      const base = env[key]
      if (!base) continue
      const root = join(base, 'Blender Foundation')
      if (existsSync(root)) {
        try {
          const dirs = readdirSync(root, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort()
            .reverse()
          for (const dir of dirs) candidates.push(join(root, dir, 'blender.exe'))
        } catch {
          // 忽略目录枚举失败
        }
      }
      candidates.push(join(base, 'Blender Foundation', 'Blender', 'blender.exe'))
    }
    const localAppData = env.LOCALAPPDATA
    if (localAppData) {
      candidates.push(join(localAppData, 'Programs', 'Blender Foundation', 'Blender', 'blender.exe'))
      const microsoftStore = join(localAppData, 'Microsoft', 'WindowsApps', 'blender.exe')
      if (existsSync(microsoftStore)) candidates.push(microsoftStore)
    }
    try {
      const reg = spawnSync('reg', ['query', 'HKLM\\SOFTWARE\\BlenderFoundation', '/v', 'InstallDir'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 3000
      })
      const match = /InstallDir\s+REG_SZ\s+(.+)/i.exec(reg.stdout || '')
      if (match?.[1]) candidates.unshift(join(match[1].trim(), 'blender.exe'))
    } catch {
      // 注册表不可用时忽略
    }
    if (env.PATH) {
      for (const dir of env.PATH.split(';')) {
        if (!dir || dir.includes('%')) continue
        candidates.push(join(dir, 'blender.exe'))
      }
    }
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Blender.app/Contents/MacOS/Blender')
  } else {
    if (env.PATH) {
      for (const dir of env.PATH.split(':')) {
        if (dir) candidates.push(join(dir, 'blender'))
      }
    }
  }
  return [...new Set(candidates)]
}

export function parseBlenderVersionOutput(raw: string): string | null {
  const match = /Blender\s+(\d+\.\d+(?:\.\d+)?)/i.exec(raw)
  return match?.[1] ?? null
}

export function isSupportedBlenderVersion(version: string): boolean {
  const major = Number(version.split('.')[0])
  return Number.isInteger(major) && major >= BLEND_MIN_VERSION_MAJOR && major <= 99
}

export function isBlendOutputPlausible(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 80 || bytes.byteLength > BLEND_MAX_OUTPUT_BYTES) return false
  return (
    bytes[0] === 0x4d &&
    bytes[1] === 0x44 &&
    bytes[2] === 0x50 &&
    bytes[3] === 0x42 &&
    bytes[bytes.byteLength - 5] === 0x4d &&
    bytes[bytes.byteLength - 4] === 0x44 &&
    bytes[bytes.byteLength - 3] === 0x45 &&
    bytes[bytes.byteLength - 2] === 0x4e &&
    bytes[bytes.byteLength - 1] === 0x44
  )
}

export class BlendExtractService {
  private readonly spawnImpl: typeof nodeSpawn
  private readonly killTreeImpl: (pid: number) => Promise<void>
  private readonly timeoutMs: number
  private readonly killGraceMs: number
  private readonly maxCacheBytes: number
  private readonly maxConcurrent: number
  private readonly platform: NodeJS.Platform
  private readonly active = new Set<ActiveChild>()
  private readonly inFlight = new Map<string, Promise<BlendConvertResult>>()
  private readonly versionCache = new Map<string, Promise<BlendRuntimeInfo>>()
  private readonly queue: Array<() => void> = []
  private runningCount = 0

  constructor(private readonly deps: BlendExtractServiceDeps) {
    this.spawnImpl = deps.spawnImpl ?? nodeSpawn
    this.killTreeImpl =
      deps.killTreeImpl ??
      ((pid) => killProcessTree(pid, deps.spawnImpl ?? nodeSpawn, deps.platform ?? process.platform))
    this.timeoutMs = deps.timeoutMs ?? BLEND_EXTRACT_TIMEOUT_MS
    this.killGraceMs = deps.killGraceMs ?? BLEND_KILL_GRACE_MS
    this.maxCacheBytes = deps.maxCacheBytes ?? BLEND_CACHE_MAX_BYTES
    this.maxConcurrent = deps.maxConcurrent ?? BLEND_MAX_CONCURRENT
    this.platform = deps.platform ?? process.platform
  }

  clearVersionCache(): void {
    this.versionCache.clear()
  }

  probeRuntime(exePath: string, source: BlendRuntimeInfo['source']): Promise<BlendRuntimeInfo> {
    const cached = this.versionCache.get(exePath)
    if (cached) return cached
    const task = new Promise<BlendRuntimeInfo>((resolvePromise, rejectPromise) => {
      if (!existsSync(exePath)) {
        rejectPromise(new BlendConvertError(`未找到 Blender 可执行文件: ${exePath}`, 'TOOL_MISSING'))
        return
      }
      let child: ChildProcess
      try {
        child = this.spawnImpl(exePath, ['--version'], { shell: false, windowsHide: true })
      } catch (error) {
        rejectPromise(
          new BlendConvertError(`无法启动 Blender: ${error instanceof Error ? error.message : String(error)}`, 'SPAWN_FAILED')
        )
        return
      }
      let output = ''
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          try {
            child.kill()
          } catch {
            // ignore
          }
          this.versionCache.delete(exePath)
          rejectPromise(new BlendConvertError('检测 Blender 版本超时', 'TIMEOUT'))
        }
      }, 15_000)
      const append = (chunk: Buffer | string): void => {
        if (output.length < 16_384) output += chunk.toString()
      }
      child.stdout?.on('data', append)
      child.stderr?.on('data', append)
      child.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.versionCache.delete(exePath)
        rejectPromise(new BlendConvertError(`Blender 启动失败: ${error.message}`, 'SPAWN_FAILED'))
      })
      child.on('close', (code) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const version = parseBlenderVersionOutput(output)
        if (!version || (code !== 0 && code !== null)) {
          this.versionCache.delete(exePath)
          rejectPromise(new BlendConvertError('无法识别所选程序的 Blender 版本', 'UNSUPPORTED_VERSION'))
          return
        }
        if (!isSupportedBlenderVersion(version)) {
          this.versionCache.delete(exePath)
          rejectPromise(
            new BlendConvertError(`Blender ${version} 版本过旧，请使用 Blender ${BLEND_MIN_VERSION_MAJOR}.0 或更高版本`, 'UNSUPPORTED_VERSION')
          )
          return
        }
        resolvePromise({ exePath, version, source })
      })
    })
    this.versionCache.set(exePath, task)
    return task
  }

  async findBestRuntime(options: {
    customPath?: string | null
    portableRoot: string
  }): Promise<BlendRuntimeInfo | null> {
    if (options.customPath) {
      try {
        return await this.probeRuntime(options.customPath, 'custom')
      } catch {
        // 自定义路径失效时继续尝试便携版/系统版本
      }
    }
    const portableExe = findPortableBlenderExe(options.portableRoot)
    if (portableExe) {
      try {
        return await this.probeRuntime(portableExe, 'portable')
      } catch {
        // 便携版损坏时回退
      }
    }
    for (const candidate of detectSystemBlenderCandidates(this.platform)) {
      if (!existsSync(candidate)) continue
      try {
        return await this.probeRuntime(candidate, 'system')
      } catch {
        // 继续尝试下一个候选
      }
    }
    return null
  }

  private async computeFileKey(blendPath: string): Promise<{ fileKey: string; size: number; mtimeMs: number }> {
    const info = await stat(blendPath)
    const seed = `${normalize(resolve(blendPath))}|${info.size}|${Math.trunc(info.mtimeMs)}|script-v${BLEND_EXTRACT_SCRIPT_VERSION}`
    const fileKey = createHash('sha256').update(seed).digest('hex').slice(0, 40)
    return { fileKey, size: info.size, mtimeMs: info.mtimeMs }
  }

  private workDirFor(fileKey: string): string {
    return join(this.deps.cacheRoot, 'blend', fileKey)
  }

  async findCachedByFileKey(fileKey: string): Promise<{ binPath: string; meta: CachedMeta } | null> {
    const workDir = this.workDirFor(fileKey)
    try {
      const metaRaw = await readFile(join(workDir, 'meta.json'), 'utf8')
      const meta = JSON.parse(metaRaw) as CachedMeta
      if (meta.version !== 1 || meta.fileKey !== fileKey) return null
      const binPath = join(workDir, 'scene.bin')
      const info = await stat(binPath)
      if (!info.isFile() || info.size !== meta.binBytes || info.size > BLEND_MAX_OUTPUT_BYTES) return null
      await touchDirectory(workDir).catch(() => undefined)
      return { binPath, meta }
    } catch {
      return null
    }
  }

  async findFreshCache(
    blendPath: string,
    runtimeVersion?: string
  ): Promise<{ binPath: string; fileKey: string; meta: CachedMeta; stale: boolean } | null> {
    const { fileKey, size, mtimeMs } = await this.computeFileKey(blendPath)
    const cached = await this.findCachedByFileKey(fileKey)
    if (!cached) return null
    const { meta, binPath } = cached
    const depsFresh = await areDependenciesFresh(meta.deps)
    const sameRuntime = !runtimeVersion || meta.runtimeVersion === runtimeVersion
    if (depsFresh && sameRuntime && meta.sourceSize === size && Math.trunc(meta.sourceMtimeMs) === Math.trunc(mtimeMs)) {
      return { binPath, fileKey, meta, stale: false }
    }
    return { binPath, fileKey, meta, stale: true }
  }

  async convert(options: BlendConvertOptions): Promise<BlendConvertResult> {
    if (options.signal?.aborted) throw new BlendConvertError('转换已取消', 'CANCELLED')
    const { fileKey } = await this.computeFileKey(options.blendPath)
    const key = `${fileKey}:${options.runtime.version}:${options.runtime.exePath}`
    const pending = this.inFlight.get(key)
    if (pending) return pending
    const task = this.runWithSlot(() => this.runConversion({ ...options, fileKey })).finally(() => {
      this.inFlight.delete(key)
    })
    this.inFlight.set(key, task)
    return task
  }

  private async runWithSlot<T>(job: () => Promise<T>): Promise<T> {
    if (this.runningCount >= this.maxConcurrent) {
      await new Promise<void>((resolvePromise) => this.queue.push(resolvePromise))
    }
    this.runningCount += 1
    try {
      return await job()
    } finally {
      this.runningCount -= 1
      const next = this.queue.shift()
      next?.()
    }
  }

  private async runConversion(input: {
    blendPath: string
    runtime: BlendRuntimeInfo
    fileKey: string
    signal?: AbortSignal
  }): Promise<BlendConvertResult> {
    const workDir = this.workDirFor(input.fileKey)
    const outPath = join(workDir, 'scene.bin')
    await mkdir(workDir, { recursive: true })
    const scriptDir = join(this.deps.scriptDir, 'preview-ext-blender')
    await mkdir(scriptDir, { recursive: true })
    const scriptPath = join(scriptDir, `extract_${BLEND_EXTRACT_SCRIPT_VERSION}.py`)
    await writeFile(scriptPath, BLEND_EXTRACT_PYTHON_SOURCE, 'utf8')

    const { diagnostic } = await this.spawnConversion({
      exePath: input.runtime.exePath,
      scriptPath,
      blendPath: input.blendPath,
      outPath,
      workDir,
      signal: input.signal
    })

    const binInfo = await stat(outPath).catch(() => null)
    if (!binInfo || !binInfo.isFile() || binInfo.size <= 80 || binInfo.size > BLEND_MAX_OUTPUT_BYTES) {
      throw new BlendConvertError(
        `Blender 未生成有效的预览数据${diagnostic ? `（${diagnostic}）` : ''}`,
        'OUTPUT_INVALID'
      )
    }
    const binBytes = await readFile(outPath)
    if (!isBlendOutputPlausible(binBytes)) {
      await rm(outPath, { force: true }).catch(() => undefined)
      throw new BlendConvertError('Blender 预览数据格式校验失败', 'OUTPUT_INVALID')
    }
    let parsed: ParsedBlendScene
    try {
      parsed = parseBlendSceneBinary(binBytes)
    } catch (error) {
      await rm(outPath, { force: true }).catch(() => undefined)
      throw new BlendConvertError(
        `Blender 预览数据解析失败: ${error instanceof Error ? error.message : String(error)}`,
        'OUTPUT_INVALID'
      )
    }
    void parsed

    const meta: CachedMeta = {
      version: 1,
      fileKey: input.fileKey,
      runtimeVersion: input.runtime.version,
      sourceSize: (await stat(input.blendPath)).size,
      sourceMtimeMs: (await stat(input.blendPath)).mtimeMs,
      deps: [],
      warnings: [],
      binBytes: binInfo.size
    }
    // 外链库依赖：读取同目录 meta.json（Python 侧可写 deps），不存在则跳过
    try {
      const depsRaw = JSON.parse(await readFile(join(workDir, 'deps.json'), 'utf8')) as {
        deps?: BlendCacheDependency[]
        warnings?: string[]
      }
      if (Array.isArray(depsRaw.deps)) meta.deps = depsRaw.deps.slice(0, 2000)
      if (Array.isArray(depsRaw.warnings)) {
        meta.warnings = depsRaw.warnings.filter((item): item is string => typeof item === 'string').slice(0, 10)
      }
    } catch {
      // 可选元信息
    }
    await writeFile(join(workDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8')
    await touchDirectory(workDir).catch(() => undefined)
    await this.evictCache(workDir).catch(() => undefined)
    return {
      binPath: outPath,
      cached: false,
      stale: false,
      fileKey: input.fileKey,
      runtime: input.runtime,
      warnings: meta.warnings
    }
  }

  private spawnConversion(input: {
    exePath: string
    scriptPath: string
    blendPath: string
    outPath: string
    workDir: string
    signal?: AbortSignal
  }): Promise<{ diagnostic: string }> {
    return new Promise<{ diagnostic: string }>((resolvePromise, rejectPromise) => {
      let child: ChildProcess
      try {
        child = this.spawnImpl(
          input.exePath,
          [
            '--background',
            '--factory-startup',
            '--disable-autoexec',
            '--python-exit-code',
            '1',
            '--python',
            input.scriptPath,
            '--',
            '--md-input',
            input.blendPath,
            '--md-output',
            input.outPath
          ],
          { shell: false, windowsHide: true, cwd: input.workDir, windowsVerbatimArguments: false }
        )
      } catch (error) {
        rejectPromise(
          new BlendConvertError(`无法启动 Blender: ${error instanceof Error ? error.message : String(error)}`, 'SPAWN_FAILED')
        )
        return
      }
      const active: ActiveChild = { child, blendPath: input.blendPath }
      this.active.add(active)
      let stderrTail = ''
      let progressLine = ''
      let settled = false
      let exited = false
      let cancelled = false
      let timedOut = false
      let forceTimer: NodeJS.Timeout | null = null

      const finish = (error: BlendConvertError | null, diagnostic = ''): void => {
        if (settled) return
        settled = true
        clearTimeout(timeoutTimer)
        if (forceTimer) clearTimeout(forceTimer)
        input.signal?.removeEventListener('abort', onAbort)
        this.active.delete(active)
        if (error) rejectPromise(error)
        else resolvePromise({ diagnostic })
      }

      const killProcess = (): void => {
        try {
          child.kill()
        } catch {
          // 进程可能已退出
        }
        forceTimer = setTimeout(() => {
          if (!exited) {
            const pid = child.pid
            if (typeof pid === 'number' && pid > 0) void this.killTreeImpl(pid).catch(() => undefined)
          }
          finish(
            new BlendConvertError(
              timedOut ? 'Blender 预览生成超时，请稍后重试或在 Blender 中手动导出 GLB 查看' : 'Blender 预览已取消',
              timedOut ? 'TIMEOUT' : 'CANCELLED'
            )
          )
        }, this.killGraceMs)
      }

      const timeoutTimer = setTimeout(() => {
        timedOut = true
        killProcess()
      }, this.timeoutMs)

      const onAbort = (): void => {
        cancelled = true
        killProcess()
      }
      if (input.signal?.aborted) onAbort()
      else input.signal?.addEventListener('abort', onAbort, { once: true })

      child.stdout?.on('data', (chunk: Buffer | string) => {
        progressLine = (progressLine + chunk.toString('utf8')).slice(-64_000)
      })
      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-16_384)
      })
      child.on('error', (error) => {
        finish(new BlendConvertError(`Blender 进程启动失败: ${error.message}`, 'SPAWN_FAILED'))
      })
      child.on('close', (code) => {
        exited = true
        if (timedOut) {
          finish(new BlendConvertError('Blender 预览生成超时', 'TIMEOUT'))
          return
        }
        if (cancelled) {
          finish(new BlendConvertError('Blender 预览已取消', 'CANCELLED'))
          return
        }
        const stderrMessage = extractMdError(stderrTail) || extractTracebackTail(stderrTail)
        const progressHint = progressLine.match(/MDPROG (.+)$/m)?.[1] ?? ''
        if (code !== 0) {
          finish(
            new BlendConvertError(
              `Blender 解析失败${stderrMessage ? `：${stderrMessage}` : `（退出码 ${code ?? 'unknown'}）`}${!stderrMessage && progressHint ? `（最后阶段：${progressHint.slice(0, 120)}）` : ''}`,
              'OUTPUT_INVALID'
            )
          )
          return
        }
        finish(null, stderrMessage || stderrTail.trim().slice(-300))
      })
    })
  }

  async killAll(): Promise<void> {
    const tasks: Promise<void>[] = []
    for (const active of [...this.active]) {
      const pid = active.child.pid
      try {
        active.child.kill()
      } catch {
        // ignore
      }
      if (typeof pid === 'number' && pid > 0) tasks.push(this.killTreeImpl(pid).catch(() => undefined))
    }
    this.active.clear()
    await Promise.allSettled(tasks)
  }

  async killForBlendPath(blendPath: string): Promise<void> {
    const target = normalize(resolve(blendPath))
    const tasks: Promise<void>[] = []
    for (const active of [...this.active]) {
      if (normalize(resolve(active.blendPath)) !== target) continue
      try {
        active.child.kill()
      } catch {
        // ignore
      }
      const pid = active.child.pid
      if (typeof pid === 'number' && pid > 0) tasks.push(this.killTreeImpl(pid).catch(() => undefined))
    }
    await Promise.allSettled(tasks)
  }

  private async evictCache(keepDir: string): Promise<void> {
    const root = join(this.deps.cacheRoot, 'blend')
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    const dirs: Array<{ dir: string; mtimeMs: number; size: number }> = []
    let total = 0
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = join(root, entry.name)
      const info = await stat(dir).catch(() => null)
      const fileInfo = await stat(join(dir, 'scene.bin')).catch(() => null)
      if (!info || !fileInfo) continue
      total += fileInfo.size
      dirs.push({ dir, mtimeMs: info.mtimeMs, size: fileInfo.size })
    }
    if (total <= this.maxCacheBytes) return
    dirs.sort((a, b) => a.mtimeMs - b.mtimeMs)
    for (const item of dirs) {
      if (total <= this.maxCacheBytes) break
      if (resolve(item.dir) === resolve(keepDir)) continue
      await rm(item.dir, { recursive: true, force: true }).catch(() => undefined)
      total -= item.size
    }
  }
}

function extractMdError(text: string): string {
  const match = /MDERROR\s+([^\r\n]+)/.exec(text)
  return match?.[1]?.trim().slice(0, 300) ?? ''
}

function extractTracebackTail(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('MDPROG') && !/^(Blender|Read blend|Fra:)/i.test(line))
  const errorLine = [...lines].reverse().find((line) => /Error:|Exception:/i.test(line))
  return (errorLine ?? lines.slice(-2).join(' ')).slice(0, 300)
}

async function areDependenciesFresh(deps: BlendCacheDependency[]): Promise<boolean> {
  for (const dep of deps) {
    const info = await stat(dep.path).catch(() => null)
    if (!info) {
      if (dep.size !== null) return false
      continue
    }
    if (dep.size === null || info.size !== dep.size || Math.trunc(info.mtimeMs) !== Math.trunc(dep.mtimeMs ?? 0)) {
      return false
    }
  }
  return true
}

async function touchDirectory(dir: string): Promise<void> {
  const now = new Date()
  await utimes(dir, now, now)
}

async function killProcessTree(
  pid: number,
  spawnImpl: typeof nodeSpawn,
  platform: NodeJS.Platform
): Promise<void> {
  if (platform === 'win32') {
    await new Promise<void>((resolvePromise) => {
      try {
        const killer = spawnImpl('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          shell: false
        })
        killer.on('close', () => resolvePromise())
        killer.on('error', () => resolvePromise())
      } catch {
        resolvePromise()
      }
    })
    return
  }
  try {
    process.kill(pid, 'SIGKILL')
  } catch {
    // 进程已退出
  }
}
