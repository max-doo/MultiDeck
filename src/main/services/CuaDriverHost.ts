import { spawn, type ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { tmpdir } from 'os'
import { join } from 'path'

const PROBE_TIMEOUT_MS = 800
const START_TIMEOUT_MS = 6_000
const STOP_TIMEOUT_MS = 1_500

interface CommandResult {
  code: number | null
  timedOut: boolean
}

function runCommand(command: string, args: string[], timeoutMs: number): Promise<CommandResult> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: CommandResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: 'ignore'
    })
    const timer = setTimeout(() => {
      if (child.exitCode === null) child.kill()
      finish({ code: null, timedOut: true })
    }, timeoutMs)
    child.once('error', () => finish({ code: null, timedOut: false }))
    child.once('exit', (code) => finish({ code, timedOut: false }))
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * CUA daemon 端点按应用数据目录隔离：dev、打包版与多实例不会连接到用户的
 * 默认 \\.\pipe\cua-driver，也不会互相控制同一个默认服务。
 */
export function getCuaDriverSocketPath(scope: string): string {
  const id = createHash('sha256').update(scope).digest('hex').slice(0, 12)
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\multideck-cua-driver-${id}`
    : join(tmpdir(), `multideck-cua-driver-${id}.sock`)
}

/**
 * 应用私有的 CUA Driver 运行时。只在首个 Agent 会话装配扩展时启动，整个应用
 * 共用一个 daemon；CLI 仍由模型按需调用。
 *
 * 二进制路径由解析器动态提供：Computer Use 作为内置 CLI 插件按需安装，停用、
 * 卸载或同一会话内重装都会改变路径。`stop()` 可重入且停止后允许再次 `start()`；
 * `dispose()` 是退出期一次性封口。
 */
export class CuaDriverHost {
  private child: ChildProcess | null = null
  private startPromise: Promise<boolean> | null = null
  private stopping = false
  private disposed = false
  private activeBinaryPath: string | null = null

  constructor(
    private readonly resolveBinaryPath: () => string | null,
    readonly socketPath: string
  ) {}

  public async start(): Promise<boolean> {
    if (this.disposed || this.stopping || !this.resolveBinaryPath()) return false
    if (!this.startPromise) {
      this.startPromise = this.startInternal().finally(() => {
        this.startPromise = null
      })
    }
    return this.startPromise
  }

  /** 停止当前 daemon 并允许后续重新启动（停用/卸载/重装时调用）。 */
  public async stop(): Promise<void> {
    if (this.stopping) {
      if (this.startPromise) await this.startPromise.catch(() => false)
      return
    }
    this.stopping = true
    try {
      if (this.startPromise) await this.startPromise.catch(() => false)
      const child = this.child
      this.child = null
      const binaryPath = this.resolveBinaryPath() ?? this.activeBinaryPath
      if (child) {
        if (binaryPath) {
          await runCommand(
            binaryPath,
            ['stop', '--socket', this.socketPath],
            STOP_TIMEOUT_MS
          ).catch(() => undefined)
        }
        if (child.exitCode === null) {
          await delay(150)
          if (child.exitCode === null) child.kill()
        }
      }
      this.activeBinaryPath = null
      if (process.env.MULTIDECK_CUA_SOCKET === this.socketPath) {
        delete process.env.MULTIDECK_CUA_SOCKET
      }
    } finally {
      this.stopping = false
    }
  }

  public async dispose(): Promise<void> {
    this.disposed = true
    await this.stop()
  }

  private publishEndpoint(binaryPath: string): void {
    this.activeBinaryPath = binaryPath
    process.env.MULTIDECK_CUA_SOCKET = this.socketPath
  }

  private async isReady(binaryPath: string): Promise<boolean> {
    const result = await runCommand(
      binaryPath,
      ['status', '--socket', this.socketPath],
      PROBE_TIMEOUT_MS
    )
    return result.code === 0 && !result.timedOut
  }

  private async startInternal(): Promise<boolean> {
    const binaryPath = this.resolveBinaryPath()
    if (!binaryPath) return false
    if (await this.isReady(binaryPath)) {
      this.publishEndpoint(binaryPath)
      return true
    }
    if (this.stopping || this.disposed) return false

    const child = spawn(
      binaryPath,
      ['serve', '--embedded', '--socket', this.socketPath],
      {
        windowsHide: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          CUA_DRIVER_EMBEDDED: '1'
        }
      }
    )
    this.child = child
    let exited = false
    child.once('exit', () => {
      exited = true
      if (this.child === child) this.child = null
    })
    child.once('error', () => {
      exited = true
      if (this.child === child) this.child = null
    })

    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline && !exited && !this.stopping && !this.disposed) {
      await delay(100)
      if (await this.isReady(binaryPath)) {
        this.publishEndpoint(binaryPath)
        return true
      }
    }

    if (!exited && child.exitCode === null) child.kill()
    if (this.child === child) this.child = null
    return false
  }
}
