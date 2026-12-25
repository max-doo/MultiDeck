import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, stat as statFile, utimes } from 'node:fs/promises'
import { join, normalize, resolve } from 'node:path'

export const DWG_CONVERT_TIMEOUT_MS = 30_000
export const DWG_KILL_GRACE_MS = 2_000
export const DWG_STDERR_TAIL_BYTES = 64 * 1024
export const DWG_CACHE_MAX_BYTES = 500 * 1024 * 1024
export const DWG_DXF_MIN_BYTES = 1024
export const DWG_DXF_TAIL_BYTES = 4096

export type DwgRevision = 'r2000' | 'r12'

export interface DwgConvertResult {
  dxfPath: string
  cached: boolean
  revision: DwgRevision
  warnings: string[]
}

export interface DwgConvertOptions {
  dwgPath: string
  toolsDir: string
  converterVersion: string
  revision?: DwgRevision
  signal?: AbortSignal
}

export interface DwgConvertServiceDeps {
  cacheRoot: string
  spawnImpl?: typeof nodeSpawn
  killTreeImpl?: (pid: number) => Promise<void>
  timeoutMs?: number
  killGraceMs?: number
  maxCacheBytes?: number
  platform?: NodeJS.Platform
  now?: () => number
}

interface ActiveChild {
  child: ChildProcess
  toolsDir: string
}

/** 尾部 4 KB 内出现 `0 / EOF` 组码才算转换成功；退出码与 warning 不可信。 */
export function isValidConvertedDxf(bytes: Uint8Array): boolean {
  if (bytes.byteLength <= DWG_DXF_MIN_BYTES) return false
  const tailStart = Math.max(0, bytes.byteLength - DWG_DXF_TAIL_BYTES)
  const tail = Buffer.from(bytes.subarray(tailStart)).toString('latin1')
  return /(?:^|[\r\n])\s*0\s*[\r\n]+\s*EOF\s*[\r\n]*\s*$/.test(tail)
}

export class DwgConvertError extends Error {
  constructor(
    message: string,
    public readonly code: 'TOOL_MISSING' | 'TIMEOUT' | 'CANCELLED' | 'OUTPUT_INVALID' | 'SPAWN_FAILED' | 'REFUSED'
  ) {
    super(message)
    this.name = 'DwgConvertError'
  }
}

export class DwgConvertService {
  private readonly inFlight = new Map<string, Promise<DwgConvertResult>>()
  private readonly active = new Set<ActiveChild>()
  private readonly spawnImpl: typeof nodeSpawn
  private readonly killTreeImpl: (pid: number) => Promise<void>
  private readonly timeoutMs: number
  private readonly killGraceMs: number
  private readonly maxCacheBytes: number
  private readonly platform: NodeJS.Platform
  private readonly now: () => number

  constructor(private readonly deps: DwgConvertServiceDeps) {
    this.spawnImpl = deps.spawnImpl ?? nodeSpawn
    this.killTreeImpl = deps.killTreeImpl ?? ((pid) => killProcessTree(pid, deps.spawnImpl ?? nodeSpawn, deps.platform ?? process.platform))
    this.timeoutMs = deps.timeoutMs ?? DWG_CONVERT_TIMEOUT_MS
    this.killGraceMs = deps.killGraceMs ?? DWG_KILL_GRACE_MS
    this.maxCacheBytes = deps.maxCacheBytes ?? DWG_CACHE_MAX_BYTES
    this.platform = deps.platform ?? process.platform
    this.now = deps.now ?? (() => Date.now())
  }

  private async cacheKey(input: {
    dwgPath: string
    converterVersion: string
    revision: DwgRevision
  }): Promise<string> {
    const info = await statFile(input.dwgPath)
    const normalizedPath = normalize(resolve(input.dwgPath))
    const seed = `${normalizedPath}|${info.size}|${Math.trunc(info.mtimeMs)}|${input.converterVersion}|${input.revision}`
    return createHash('sha256').update(seed).digest('hex').slice(0, 40)
  }

  private workDirFor(hash: string): string {
    return join(this.deps.cacheRoot, 'dwg', hash)
  }

  async convert(options: DwgConvertOptions): Promise<DwgConvertResult> {
    const revision: DwgRevision = options.revision ?? 'r2000'
    if (options.signal?.aborted) throw new DwgConvertError('转换已取消', 'CANCELLED')
    const exePath = join(options.toolsDir, this.platform === 'win32' ? 'dwg2dxf.exe' : 'dwg2dxf')
    const exeInfo = await statFile(exePath).catch(() => null)
    if (!exeInfo || !exeInfo.isFile()) {
      throw new DwgConvertError('DWG 转换工具尚未就绪', 'TOOL_MISSING')
    }
    const hash = await this.cacheKey({
      dwgPath: options.dwgPath,
      converterVersion: options.converterVersion,
      revision
    })
    const key = `${hash}:${revision}`
    const pending = this.inFlight.get(key)
    if (pending) return pending
    const work = this.runConversion({ ...options, revision, exePath, workDir: this.workDirFor(hash) })
      .finally(() => {
        this.inFlight.delete(key)
      })
    this.inFlight.set(key, work)
    return work
  }

  private async runConversion(input: {
    dwgPath: string
    revision: DwgRevision
    exePath: string
    workDir: string
    toolsDir: string
    signal?: AbortSignal
  }): Promise<DwgConvertResult> {
    const outPath = join(input.workDir, 'out.dxf')
    const cached = await this.readCachedOutput(outPath)
    if (cached) {
      await touchDirectory(input.workDir).catch(() => undefined)
      return { dxfPath: outPath, cached: true, revision: input.revision, warnings: [] }
    }
    await rm(input.workDir, { recursive: true, force: true }).catch(() => undefined)
    await mkdir(input.workDir, { recursive: true })
    try {
      const { diagnostic } = await this.spawnConversion({
        exePath: input.exePath,
        toolsDir: input.toolsDir,
        workDir: input.workDir,
        dwgPath: input.dwgPath,
        outPath,
        revision: input.revision,
        signal: input.signal
      })
      const result = await this.readCachedOutput(outPath)
      if (!result) {
        throw new DwgConvertError(
          `转换输出无效：缺少 DXF EOF 标记${diagnostic ? `（${diagnostic}）` : ''}`,
          'OUTPUT_INVALID'
        )
      }
      await touchDirectory(input.workDir).catch(() => undefined)
      await this.evictCache(input.workDir).catch(() => undefined)
      return { dxfPath: outPath, cached: false, revision: input.revision, warnings: [] }
    } catch (error) {
      if (error instanceof DwgConvertError && error.code === 'OUTPUT_INVALID' && input.revision === 'r2000') {
        await rm(input.workDir, { recursive: true, force: true }).catch(() => undefined)
        const fallback = await this.convert({
          dwgPath: input.dwgPath,
          toolsDir: input.toolsDir,
          converterVersion: 'r12-fallback',
          revision: 'r12',
          signal: input.signal
        })
        return { ...fallback, warnings: ['R2000 转换结果无效，已降级为 R12 转换'] }
      }
      await rm(input.workDir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  private async readCachedOutput(outPath: string): Promise<boolean> {
    try {
      const bytes = await readFile(outPath)
      return isValidConvertedDxf(bytes)
    } catch {
      return false
    }
  }

  private spawnConversion(input: {
    exePath: string
    toolsDir: string
    workDir: string
    dwgPath: string
    outPath: string
    revision: DwgRevision
    signal?: AbortSignal
  }): Promise<{ diagnostic: string }> {
    return new Promise<{ diagnostic: string }>((resolvePromise, rejectPromise) => {
      let child: ChildProcess
      try {
        child = this.spawnImpl(
          input.exePath,
          ['-y', '--as', input.revision, '-o', input.outPath, input.dwgPath],
          { shell: false, windowsHide: true, cwd: input.workDir }
        )
      } catch (error) {
        rejectPromise(new DwgConvertError(`无法启动转换进程: ${error instanceof Error ? error.message : String(error)}`, 'SPAWN_FAILED'))
        return
      }
      const active: ActiveChild = { child, toolsDir: input.toolsDir }
      this.active.add(active)
      let stderrTail = Buffer.alloc(0)
      let settled = false
      let exited = false
      let cancelled = false
      let timedOut = false
      let forceTimer: NodeJS.Timeout | null = null

      const finish = (error: DwgConvertError | null, diagnostic = ''): void => {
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
            if (typeof pid === 'number' && pid > 0) {
              void this.killTreeImpl(pid).catch(() => undefined)
            }
          }
          // 进程可能不响应 kill（或已脱离），宽限期后直接落定，避免转换任务永久挂起。
          finish(
            new DwgConvertError(
              timedOut ? 'DWG 转换超时' : '转换已取消',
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
      input.signal?.addEventListener('abort', onAbort, { once: true })

      child.stderr?.on('data', (chunk: Buffer | string) => {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
        stderrTail = Buffer.concat([stderrTail, bytes])
        if (stderrTail.byteLength > DWG_STDERR_TAIL_BYTES) {
          stderrTail = stderrTail.subarray(stderrTail.byteLength - DWG_STDERR_TAIL_BYTES)
        }
      })
      child.stdout?.on('data', () => undefined)
      child.on('error', (error) => {
        finish(new DwgConvertError(`转换进程启动失败: ${error.message}`, 'SPAWN_FAILED'))
      })
      child.on('close', () => {
        exited = true
        if (timedOut) {
          finish(new DwgConvertError('DWG 转换超时', 'TIMEOUT'))
          return
        }
        if (cancelled) {
          finish(new DwgConvertError('转换已取消', 'CANCELLED'))
          return
        }
        // 退出码非 0 不作失败判定：非致命 warning 时 LibreDWG 仍可能写出完整 DXF。
        // 成功与否由输出校验判定；此处仅把 stderr 尾部保留在错误信息里供诊断。
        finish(null, stderrTail.toString('utf8').trim().slice(-400))
      })
    })
  }

  /** 终止全部活动转换进程（应用退出 / 卸载对应扩展时调用）。 */
  async killAll(): Promise<void> {
    const tasks: Promise<void>[] = []
    for (const active of [...this.active]) {
      const pid = active.child.pid
      try {
        active.child.kill()
      } catch {
        // ignore
      }
      if (typeof pid === 'number' && pid > 0) {
        tasks.push(this.killTreeImpl(pid).catch(() => undefined))
      }
    }
    await Promise.allSettled(tasks)
  }

  private async evictCache(keepDir: string): Promise<void> {
    const root = join(this.deps.cacheRoot, 'dwg')
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    const dirs: Array<{ dir: string; mtimeMs: number; size: number }> = []
    let total = 0
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = join(root, entry.name)
      const info = await stat(dir).catch(() => null)
      if (!info) continue
      const fileInfo = await stat(join(dir, 'out.dxf')).catch(() => null)
      const size = fileInfo?.size ?? 0
      total += size
      dirs.push({ dir, mtimeMs: info.mtimeMs, size })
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

