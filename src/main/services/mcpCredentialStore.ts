import { existsSync } from 'fs'
import { join } from 'path'
import type {
  KernelAuthStorageBackend,
  KernelMcpCredentialStore,
  McpKernelBridge
} from './mcpKernelBridge'

interface LockOutcome<T> {
  result: T
  next?: string
}

/**
 * pi 的 FileAuthStorageBackend 在只读时也会确保文件存在。免 Key 插件连接会
 * 走 OAuth 凭据查询，因此这里把“无文件且无写入”的读取保持为纯内存，
 * 只有 next 真正出现时才交给内核后端加锁写盘。
 */
export class LazyFileAuthStorageBackend implements KernelAuthStorageBackend {
  private readonly fileBackend: KernelAuthStorageBackend

  constructor(
    bridge: McpKernelBridge,
    private readonly authPath: string
  ) {
    this.fileBackend = new bridge.auth.FileAuthStorageBackend(authPath)
  }

  withLock<T>(fn: (current: string | undefined) => LockOutcome<T>): T {
    if (existsSync(this.authPath)) return this.fileBackend.withLock(fn)
    const outcome = fn(undefined)
    if (outcome.next === undefined) return outcome.result
    return this.fileBackend.withLock(() => outcome)
  }

  async withLockAsync<T>(
    fn: (current: string | undefined) => Promise<LockOutcome<T>>,
    options?: Record<string, unknown>
  ): Promise<T> {
    if (existsSync(this.authPath)) return this.fileBackend.withLockAsync(fn, options)
    const outcome = await fn(undefined)
    if (outcome.next === undefined) return outcome.result
    return this.fileBackend.withLockAsync(async () => outcome, options)
  }
}

export function createMcpCredentialStore(
  bridge: McpKernelBridge,
  agentDir: string
): KernelMcpCredentialStore {
  const authPath = join(agentDir, 'mcp-auth.json')
  return new bridge.runtime.McpOAuthCredentialStore(
    new LazyFileAuthStorageBackend(bridge, authPath),
    agentDir
  )
}

export function createMemoryMcpCredentialStore(
  bridge: McpKernelBridge
): KernelMcpCredentialStore {
  return new bridge.runtime.McpOAuthCredentialStore(
    new bridge.auth.InMemoryAuthStorageBackend()
  )
}
