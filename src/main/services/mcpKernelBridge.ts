/**
 * pi 内核 MCP 内部模块桥接（深导入绕行，设计见 docs/agent/agent-mcp-integration-design.md）。
 *
 * 包 exports 不暴露内部模块，裸深导入和 createRequire.resolve 都会被拦截；这里用
 * require.resolve.paths 定位包根，再以 file:// URL 动态 import。深导入边界没有类型，
 * 因此手工收窄接口；pi 升级后必须复查内部路径与签名。
 */
import { existsSync } from 'fs'
import { join, dirname } from 'path'
import { pathToFileURL } from 'url'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

/** 内核 McpServerConfig 的最小结构（dist/core/mcp-servers.ts 形状的手工收窄）。 */
export interface KernelMcpServerConfig {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  exposure?: string
  toolExposure?: Record<string, string>
  timeout?: number
  description?: string
  auth?: { provider?: string }
  oauth?: Record<string, unknown>
}

export interface KernelMcpServerEntry {
  name: string
  config: KernelMcpServerConfig
  source: string
  scope?: 'global' | 'project' | 'extension'
  override?: string
}

export interface KernelLoadedMcpConfig {
  servers: KernelMcpServerEntry[]
  autoEnableCodemode?: boolean
  errors: string[]
  projectConfig?: string
}

/** pi-mcp McpTransport 的最小形状（dist/transports/transport.d.ts）。 */
export interface KernelMcpTransport {
  start(): Promise<void>
  send(message: unknown, options?: { signal?: AbortSignal }): Promise<void>
  close(): Promise<void>
  onMessage(listener: (message: unknown) => void): () => void
  onError(listener: (error: Error) => void): () => void
  onClose(listener: () => void): () => void
  setProtocolVersion?(version: string): void
}

export interface KernelAuthStorageBackend {
  withLock<T>(fn: (current: string | undefined) => { result: T; next?: string }): T
  withLockAsync<T>(
    fn: (current: string | undefined) => Promise<{ result: T; next?: string }>,
    options?: Record<string, unknown>
  ): Promise<T>
}

export interface KernelAuthStorageModule {
  FileAuthStorageBackend: new (authPath?: string) => KernelAuthStorageBackend
  InMemoryAuthStorageBackend: new () => KernelAuthStorageBackend
}

export interface KernelMcpCredentialStore {
  forServer(name: string, serverUrl: string): unknown
  remove(name: string, serverUrl: string): boolean
  tokens?(name: string, serverUrl: string): unknown
}

export interface KernelMcpServerConnection {
  state: 'connecting' | 'connected' | 'disconnected' | 'needs-auth' | 'failed' | 'closed'
  error: string | undefined
  tools: Array<{ name?: string }>
  challenge?: unknown
  reconnect(): Promise<void>
  getClient(): Promise<unknown>
  close(): Promise<void>
  oauthSettings(): unknown
}

export interface KernelMcpOAuthPrompt {
  showAuthorizationUrl(url: URL): void
  promptForRedirectUrl(signal: AbortSignal): Promise<string | undefined>
}

export interface KernelMcpRuntimeModule {
  createDefaultTransport(
    entry: KernelMcpServerEntry,
    cwd: string,
    authProvider: unknown
  ): KernelMcpTransport
  McpServerConnection: new (options: {
    entry: KernelMcpServerEntry
    cwd: string
    createTransport: (
      entry: KernelMcpServerEntry,
      cwd: string,
      authProvider: unknown
    ) => KernelMcpTransport
    credentials: KernelMcpCredentialStore
    providerToken?: (provider: string) => Promise<string | undefined>
    onTools: (connection: KernelMcpServerConnection) => void
    onChange?: (connection: KernelMcpServerConnection) => void
    log?: unknown
  }) => KernelMcpServerConnection
  McpOAuthCredentialStore: new (
    backend?: KernelAuthStorageBackend,
    lockDir?: string
  ) => KernelMcpCredentialStore
  signInMcpServer(options: {
    serverUrl: string
    store: unknown
    settings: unknown
    challenge?: unknown
    prompt: KernelMcpOAuthPrompt
    signal?: AbortSignal
  }): Promise<void>
  McpSignInCancelledError: new (...args: unknown[]) => Error
}

interface KernelMcpConfigModule {
  loadMcpConfig(options: { agentDir: string; cwd: string; projectTrusted: boolean }): KernelLoadedMcpConfig
  updateMcpServerConfig(
    path: string,
    name: string,
    patch: { enabled?: boolean; exposure?: string },
    options?: { override?: boolean }
  ): void
  addMcpServerConfig(path: string, name: string, config: KernelMcpServerConfig): boolean
  removeMcpServerConfig(path: string, name: string): boolean
}

interface KernelMcpCoreModule {
  validateMcpServerConfig(name: string, raw: unknown): KernelMcpServerConfig | string
}

export interface McpKernelBridge {
  pkgRoot: string
  config: KernelMcpConfigModule
  core: KernelMcpCoreModule
  runtime: KernelMcpRuntimeModule
  auth: KernelAuthStorageModule
}

let bridgePromise: Promise<McpKernelBridge> | null = null

function resolvePiPackageRoot(): string {
  // require.resolve.paths 返回 node_modules 搜索路径数组，不做 exports 校验，
  // 是 CJS 产物下唯一可用的包定位手段（createRequire.resolve 被 exports 拦死）。
  const searchPaths = require.resolve.paths('@earendil-works/pi-coding-agent') ?? []
  for (const base of searchPaths) {
    const candidate = join(base, '@earendil-works', 'pi-coding-agent', 'package.json')
    if (existsSync(candidate)) {
      return dirname(candidate)
    }
  }
  throw new Error('无法定位 @earendil-works/pi-coding-agent 包根（require.resolve.paths 探测失败）')
}

async function importKernelFile<T>(pkgRoot: string, relPath: string): Promise<T> {
  const url = pathToFileURL(join(pkgRoot, relPath)).href
  return importEsm<T>(url)
}

/**
 * 加载内核 MCP 内部模块。幂等缓存：进程内只解析一次。
 * 必须在首个会话创建前完成（buildSessionExtensions 链路中 await）。
 */
export function ensureMcpKernelBridge(): Promise<McpKernelBridge> {
  if (!bridgePromise) {
    bridgePromise = (async () => {
      const pkgRoot = resolvePiPackageRoot()
      const [config, core, runtime, auth] = await Promise.all([
        importKernelFile<KernelMcpConfigModule>(pkgRoot, join('dist', 'extensions', 'mcp', 'config.js')),
        importKernelFile<KernelMcpCoreModule>(pkgRoot, join('dist', 'core', 'mcp-servers.js')),
        importKernelFile<KernelMcpRuntimeModule>(pkgRoot, join('dist', 'extensions', 'mcp', 'runtime.js')),
        importKernelFile<KernelAuthStorageModule>(pkgRoot, join('dist', 'core', 'auth-storage.js'))
      ])
      if (typeof config.loadMcpConfig !== 'function' || typeof config.addMcpServerConfig !== 'function') {
        throw new Error('pi 内核 MCP config 模块签名漂移：loadMcpConfig/addMcpServerConfig 缺失')
      }
      if (typeof core.validateMcpServerConfig !== 'function') {
        throw new Error('pi 内核 MCP core 模块签名漂移：validateMcpServerConfig 缺失')
      }
      if (typeof runtime.createDefaultTransport !== 'function') {
        throw new Error('pi 内核 MCP runtime 模块签名漂移：createDefaultTransport 缺失')
      }
      if (
        typeof runtime.McpServerConnection !== 'function' ||
        typeof runtime.McpOAuthCredentialStore !== 'function' ||
        typeof runtime.signInMcpServer !== 'function'
      ) {
        throw new Error('pi 内核 MCP runtime 模块签名漂移：连接/OAuth 导出缺失')
      }
      if (
        typeof auth.FileAuthStorageBackend !== 'function' ||
        typeof auth.InMemoryAuthStorageBackend !== 'function'
      ) {
        throw new Error('pi 内核 auth-storage 模块签名漂移：文件/内存后端缺失')
      }
      return { pkgRoot, config, core, runtime, auth }
    })()
    bridgePromise.catch(() => {
      // 失败后允许重试（例如依赖尚未安装完成的边缘场景）。
      bridgePromise = null
    })
  }
  return bridgePromise
}

/** 测试与诊断用：读取已解析的包根，未加载返回 null。 */
export function peekPiPackageRoot(): string | null {
  try {
    return resolvePiPackageRoot()
  } catch {
    return null
  }
}
