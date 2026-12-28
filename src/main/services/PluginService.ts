import type Store from 'electron-store'
import { existsSync } from 'fs'
import { cp, mkdir, readFile, rename, rm } from 'fs/promises'
import { join } from 'path'
import type {
  PluginAuthEvent,
  PluginCapabilityView,
  PluginCliActionInput,
  PluginCliState,
  PluginCredentialInput,
  PluginInstallInput,
  PluginInstallRecord,
  PluginListResult,
  PluginManifest,
  PluginOAuthInput,
  PluginStatus,
  PluginSubmitOAuthRedirectInput,
  PluginTestConnectionInput,
  PluginTestConnectionResult,
  PluginView,
  AuthSpec
} from '../../shared/types/plugin'
import type { McpConfigService, McpServerView } from './McpConfigService'
import {
  ensureMcpKernelBridge,
  type KernelMcpCredentialStore,
  type KernelMcpServerConfig,
  type KernelMcpServerConnection,
  type McpKernelBridge
} from './mcpKernelBridge'
import { createMemoryMcpCredentialStore } from './mcpCredentialStore'
import {
  compilePluginServerConfig,
  getPluginAuthFieldConfigured,
  hasAnyPluginCredential,
  isPluginAuthConfigured,
  resolvePluginAuthSpec
} from './plugins/pluginConfig'
import { PluginCliRuntime } from './plugins/pluginCliRuntime'
import { CliPluginCatalog, applyCliPluginIndex } from './plugins/pluginCliCatalog'
import { getPluginManifest, listPluginManifests } from './plugins/pluginRegistry'
import { getPluginAssetsRoot } from './bundledSkills'
import { getUpdateBuildConfig } from '../updater/buildConfig'

const PLUGIN_STORE_KEY = 'agent_plugins'
const PROBE_TIMEOUT_MS = 10_000

export interface PluginSkillBridge {
  listSkills(cwd?: string): Promise<Array<{ name: string; filePath: string }>>
  getDisabledSkills(): string[]
  setSkillDisabled(name: string, disabled: boolean): void
  getMcpServerUsage(): Record<string, { toolCount: number; sessionCount: number }>
  getMcpCredentialStore(): KernelMcpCredentialStore | null
  getMcpBridgeError(): string | null
}

export interface PluginServiceDeps {
  store: Store<Record<string, unknown>>
  agentDir: string
  mcpConfigService: McpConfigService
  agentBridge: PluginSkillBridge
  emitAuthEvent: (event: PluginAuthEvent) => void
  openExternal: (url: string) => void
  /**
   * 受管 CLI 目录包（如 Computer Use / Flow）的运行时状态变化：安装/启用/停用/卸载/启动对账。
   * 宿主据此启动或停止私有 daemon，并把受管目录加进或移出 PATH。
   */
  onCliRuntimeChange?: (state: {
    pluginId: string
    installed: boolean
    enabled: boolean
    installDir: string
  }) => void | Promise<void>
  resolveProxy?: (url: string) => Promise<string | null>
  cliCatalog?: CliPluginCatalog
}

interface PendingRedirect {
  resolve: (url: string) => void
  expectedState?: string
  expectedRedirectUri?: string
}

interface ActiveOAuth {
  controller: AbortController
  connection: KernelMcpServerConnection | null
  pendingRedirect: PendingRedirect | null
  expectedState?: string
  expectedRedirectUri?: string
}

function recordMap(raw: unknown): Record<string, PluginInstallRecord> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return { ...(raw as Record<string, PluginInstallRecord>) }
}

function oauthKey(id: string, serverName: string): string {
  return `${id}:${serverName}`
}

function tokenPresent(tokens: unknown): boolean {
  if (!tokens || typeof tokens !== 'object') return false
  const record = tokens as Record<string, unknown>
  return Boolean(
    (typeof record.access_token === 'string' && record.access_token.trim()) ||
    (typeof record.refresh_token === 'string' && record.refresh_token.trim())
  )
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function frontmatterName(content: string, fallback: string): string {
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  const match = frontmatter?.[1].match(/^name:\s*["']?([^"'\r\n]+)["']?\s*$/m)
  return match?.[1]?.trim() || fallback
}

function isKeylessAuth(auth: AuthSpec): boolean {
  return auth.kind === 'none' || (auth.kind === 'api-key' && auth.optionalCredentials === true)
}

export class PluginService {
  private bridge: McpKernelBridge | null = null
  private bridgeError: string | null = null
  private readonly cli: PluginCliRuntime
  private readonly cliCatalog: CliPluginCatalog
  private readonly activeOAuth = new Map<string, ActiveOAuth>()
  private readonly activeCliActions = new Map<string, AbortController>()

  constructor(private readonly deps: PluginServiceDeps) {
    this.cli = new PluginCliRuntime(
      deps.agentDir,
      deps.emitAuthEvent,
      deps.openExternal,
      deps.resolveProxy
    )
    this.cliCatalog = deps.cliCatalog ?? new CliPluginCatalog(() => getUpdateBuildConfig())
  }

  private effectiveManifest(manifest: PluginManifest): PluginManifest {
    return applyCliPluginIndex(manifest, this.cliCatalog.getCached())
  }

  public async init(): Promise<void> {
    try {
      this.bridge = await ensureMcpKernelBridge()
      this.bridgeError = null
    } catch (error) {
      this.bridgeError = errorMessage(error)
      this.bridge = null
    }
    void this.cliCatalog.refresh().catch(() => undefined)
    await this.reconcileCliRuntimes()
  }

  public async dispose(): Promise<void> {
    for (const action of this.activeCliActions.values()) action.abort()
    for (const action of this.activeOAuth.values()) {
      action.controller.abort()
      action.pendingRedirect = null
      await action.connection?.close().catch(() => undefined)
    }
    this.activeOAuth.clear()
    await this.cli.dispose()
  }

  public async list(): Promise<PluginListResult> {
    if (this.cliCatalog.isStale()) {
      void this.cliCatalog.refresh().catch(() => undefined)
    }
    const records = this.records()
    const usage = this.deps.agentBridge.getMcpServerUsage()
    const disabledSkills = new Set(this.deps.agentBridge.getDisabledSkills())
    let servers: McpServerView[] = []
    let mcpBridgeError = this.bridgeError ?? this.deps.agentBridge.getMcpBridgeError() ?? undefined
    if (!mcpBridgeError) {
      try {
        servers = this.deps.mcpConfigService.listServers()
      } catch (error) {
        mcpBridgeError = errorMessage(error)
      }
    }
    const credentialStore = this.deps.agentBridge.getMcpCredentialStore()
    const plugins = await Promise.all(
      listPluginManifests().map((rawManifest) => {
        const manifest = this.effectiveManifest(rawManifest)
        return this.buildView(
          manifest,
          records[manifest.id],
          servers,
          usage,
          disabledSkills,
          credentialStore,
          mcpBridgeError
        )
      })
    )
    return { plugins, ...(mcpBridgeError ? { mcpBridgeError } : {}) }
  }

  public async install(input: PluginInstallInput): Promise<PluginView> {
    const manifest = this.requireManifest(input.id)
    const auth = resolvePluginAuthSpec(manifest, input.authMode ?? manifest.auth.modeId)
    if (!auth) throw new Error('不支持的鉴权方式')
    if (manifest.carrier === 'cli' || !isKeylessAuth(auth)) {
      return this.viewFor(input.id)
    }
    const selected = this.selectTemplates(manifest, input.servers)
    const configs = selected.map(({ index, template }) => ({
      template,
      config: compilePluginServerConfig(manifest, { templateIndex: index, authMode: auth.modeId })
    }))
    for (const item of configs) this.validateConfig(item.template.serverName, item.config)
    await this.assertSkillConflicts(manifest)
    const copied = await this.copyPluginSkills(manifest)
    const previousServers = new Set(this.deps.mcpConfigService.listServers().map((server) => server.name))
    try {
      for (const item of configs) {
        this.deps.mcpConfigService.upsertServer({
          name: item.template.serverName,
          type: 'http',
          url: item.config.url,
          headers: item.config.headers,
          exposure: item.template.exposure,
          description: item.config.description,
          enabled: true,
          oauth: item.config.oauth,
          timeout: item.config.timeout
        })
      }
    } catch (error) {
      for (const item of configs) {
        if (!previousServers.has(item.template.serverName)) {
          this.deps.mcpConfigService.removeServer(item.template.serverName)
        }
      }
      if (copied) await this.removePluginSkillDir(manifest.id)
      throw error
    }
    this.saveRecord(manifest.id, {
      installedAt: Date.now(),
      version: manifest.version,
      authMode: auth.modeId,
      installedSkillNames: copied
    })
    return this.viewFor(manifest.id)
  }

  public async setCredential(input: PluginCredentialInput): Promise<PluginView> {
    const manifest = this.requireManifest(input.id)
    const templateIndex = this.templateIndex(manifest, input.serverName)
    const template = manifest.mcpServers![templateIndex]
    const auth = resolvePluginAuthSpec(manifest, input.authMode)
    if (!auth || auth.kind === 'cli-interactive') throw new Error('该插件不能保存 MCP 凭证')
    if (auth.kind === 'oauth') throw new Error('请使用浏览器授权完成登录')
    const existingView = this.findServer(input.serverName)
    const existingConfig = existingView?.config
    const config = compilePluginServerConfig(manifest, {
      templateIndex,
      authMode: auth.modeId,
      draftUrl: input.draftUrl,
      values: input.values,
      existing: existingConfig
    })
    this.validateConfig(input.serverName, config)
    await this.assertSkillConflicts(manifest)
    const hadRecord = Boolean(this.records()[manifest.id])
    const copied = hadRecord ? [] : await this.copyPluginSkills(manifest)
    try {
      this.deps.mcpConfigService.upsertServer({
        name: input.serverName,
        type: 'http',
        url: config.url,
        headers: config.headers,
        exposure: template.exposure,
        description: config.description,
        enabled: true,
        oauth: null,
        timeout: config.timeout
      })
    } catch (error) {
      if (!hadRecord && copied.length > 0) await this.removePluginSkillDir(manifest.id)
      throw error
    }
    this.removeCredentials(input.serverName, [
      existingConfig?.url,
      template.url,
      auth.kind === 'none' || auth.kind === 'api-key' ? auth.urlOverride : undefined
    ])
    const previous = this.records()[manifest.id]
    this.saveRecord(manifest.id, {
      installedAt: previous?.installedAt ?? Date.now(),
      version: manifest.version,
      authMode: auth.modeId,
      credentialUpdatedAt: {
        ...(previous?.credentialUpdatedAt ?? {}),
        [input.serverName]: Date.now()
      },
      installedSkillNames: previous?.installedSkillNames ?? copied,
      ...(previous?.managedBinary ? { managedBinary: previous.managedBinary } : {})
    })
    return this.viewFor(manifest.id)
  }

  public async setEnabled(id: string, enabled: boolean): Promise<PluginView> {
    const manifest = this.requireManifest(id)
    const record = this.records()[id]
    if (!record) throw new Error('插件尚未安装')
    for (const server of this.deps.mcpConfigService.listServers()) {
      if (manifest.mcpServers?.some((template) => template.serverName === server.name)) {
        this.deps.mcpConfigService.setServerEnabled(server.name, enabled)
      }
    }
    for (const skillName of record.installedSkillNames) {
      this.deps.agentBridge.setSkillDisabled(skillName, !enabled)
    }
    if (!enabled && manifest.carrier === 'cli' && manifest.cliRuntime) {
      const effective = this.effectiveManifest(manifest)
      await this.cli.stop(effective, record.managedBinary?.version).catch(() => undefined)
    }
    await this.syncCliRuntime(manifest, record)
    return this.viewFor(id)
  }

  public async setCapability(id: string, serverName: string, enabled: boolean): Promise<PluginView> {
    const manifest = this.requireManifest(id)
    this.templateIndex(manifest, serverName)
    const existing = this.findServer(serverName)
    if (!existing) throw new Error('该能力尚未配置')
    this.deps.mcpConfigService.setServerEnabled(serverName, enabled)
    return this.viewFor(id)
  }

  public async uninstall(id: string): Promise<void> {
    if (this.activeCliActions.has(id)) throw new Error('请等待 CLI 操作结束后再卸载')
    const manifest = this.requireManifest(id)
    const record = this.records()[id]
    const installedSkillNames = new Set(record?.installedSkillNames ?? [])
    for (const skillName of installedSkillNames) {
      this.deps.agentBridge.setSkillDisabled(skillName, false)
    }
    const currentServers = manifest.mcpServers?.map((template) => ({
      template,
      server: this.findServer(template.serverName)
    })) ?? []
    for (const item of currentServers) {
      this.deps.mcpConfigService.removeServer(item.template.serverName)
    }
    const credentialStore = this.deps.agentBridge.getMcpCredentialStore()
    if (credentialStore) {
      for (const item of currentServers) {
        const urls = new Set<string>([
          item.server?.config.url,
          item.template.url
        ].filter((url): url is string => Boolean(url)))
        for (const mode of [manifest.auth, ...(manifest.dualAuth ?? [])]) {
          if ('urlOverride' in mode && mode.urlOverride) urls.add(mode.urlOverride)
        }
        for (const url of urls) {
          try {
            credentialStore.remove(item.template.serverName, url)
          } catch {
            // 凭据文件损坏或不存在不应阻断卸载。
          }
        }
      }
    }
    await this.removePluginSkillDir(id)
    if (manifest.carrier === 'cli' && manifest.cliRuntime) {
      const effective = this.effectiveManifest(manifest)
      await this.cli.stop(effective, record?.managedBinary?.version).catch(() => undefined)
      await this.deactivateCliRuntime(effective, record?.managedBinary?.version)
      await this.cli.removeManaged(effective, record?.managedBinary?.version)
    } else {
      const managedBinary = record?.managedBinary?.fileName ??
        (manifest.cliRuntime ? (process.platform === 'win32' ? `${manifest.cliRuntime.binaryName}.exe` : manifest.cliRuntime.binaryName) : null)
      if (managedBinary) {
        await rm(join(this.deps.agentDir, 'bin', managedBinary), { force: true }).catch(() => undefined)
      }
    }
    this.deleteRecord(id)
  }

  public async testConnection(input: PluginTestConnectionInput): Promise<PluginTestConnectionResult> {
    if (!this.bridge) return { ok: false, error: this.bridgeError ?? 'MCP 内核不可用' }
    try {
      const manifest = this.requireManifest(input.id)
      const templateIndex = this.templateIndex(manifest, input.serverName)
      const auth = resolvePluginAuthSpec(manifest, input.authMode ?? manifest.auth.modeId)
      if (!auth || auth.kind === 'cli-interactive') {
        return { ok: false, error: '该插件不支持 MCP 连接测试' }
      }
      const existing = this.findServer(input.serverName)
      const config = compilePluginServerConfig(manifest, {
        templateIndex,
        authMode: auth.modeId,
        draftUrl: input.draftUrl,
        values: input.values,
        existing: existing?.config
      })
      const validated = this.validateConfig(input.serverName, config)
      const credentialStore = auth.kind === 'oauth' && existing
        ? this.deps.agentBridge.getMcpCredentialStore() ?? createMemoryMcpCredentialStore(this.bridge)
        : createMemoryMcpCredentialStore(this.bridge)
      const connection = new this.bridge.runtime.McpServerConnection({
        entry: {
          name: input.serverName,
          config: { ...validated, timeout: 10 },
          source: 'plugin-probe',
          scope: 'extension'
        },
        cwd: this.deps.agentDir,
        createTransport: this.bridge.runtime.createDefaultTransport,
        credentials: credentialStore,
        onTools: () => undefined
      })
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          connection.getClient(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('连接测试超时（10 秒）')), PROBE_TIMEOUT_MS)
          })
        ])
        return {
          ok: true,
          toolCount: connection.tools.length,
          sampleTools: connection.tools.slice(0, 5).map((tool) => tool.name).filter((name): name is string => Boolean(name))
        }
      } catch (error) {
        if (connection.state === 'needs-auth') {
          return { ok: false, needsAuth: true, error: connection.error ?? '需要完成授权' }
        }
        return { ok: false, error: connection.error ?? errorMessage(error) }
      } finally {
        if (timer) clearTimeout(timer)
        await connection.close().catch(() => undefined)
      }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  }

  public async startOAuth(input: PluginOAuthInput): Promise<void> {
    if (!this.bridge) throw new Error(this.bridgeError ?? 'MCP 内核不可用')
    const manifest = this.requireManifest(input.id)
    const templateIndex = this.templateIndex(manifest, input.serverName)
    const auth = resolvePluginAuthSpec(manifest, 'oauth')
    if (!auth || auth.kind !== 'oauth') throw new Error('该插件不支持 OAuth')
    const key = oauthKey(input.id, input.serverName)
    if (this.activeOAuth.has(key)) throw new Error('该服务已有进行中的授权')
    await this.assertSkillConflicts(manifest)
    const existing = this.findServer(input.serverName)
    const config = compilePluginServerConfig(manifest, {
      templateIndex,
      authMode: auth.modeId,
      existing: existing?.config
    })
    const validated = this.validateConfig(input.serverName, config)
    const credentialStore = this.deps.agentBridge.getMcpCredentialStore()
    if (!credentialStore) throw new Error('OAuth 凭据存储尚未初始化')
    const action: ActiveOAuth = {
      controller: new AbortController(),
      connection: null,
      pendingRedirect: null
    }
    this.activeOAuth.set(key, action)
    let signedIn = false
    this.deps.emitAuthEvent({ pluginId: input.id, serverName: input.serverName, channel: 'oauth', phase: 'started' })
    try {
      const connection = new this.bridge.runtime.McpServerConnection({
        entry: {
          name: input.serverName,
          config: { ...validated, timeout: 10 },
          source: 'plugin-oauth',
          scope: 'extension'
        },
        cwd: this.deps.agentDir,
        createTransport: this.bridge.runtime.createDefaultTransport,
        credentials: credentialStore,
        onTools: () => undefined
      })
      action.connection = connection
      let probeTimer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        connection.getClient().catch(() => undefined),
        new Promise<void>((resolve) => {
          probeTimer = setTimeout(resolve, PROBE_TIMEOUT_MS)
        })
      ])
      if (probeTimer) clearTimeout(probeTimer)
      if (!validated.url) throw new Error('缺少 OAuth 服务地址')
      await this.bridge.runtime.signInMcpServer({
        serverUrl: validated.url,
        store: credentialStore.forServer(input.serverName, validated.url),
        settings: connection.oauthSettings(),
        challenge: connection.challenge,
        signal: action.controller.signal,
        prompt: {
          showAuthorizationUrl: (url: URL) => {
            action.expectedState = url.searchParams.get('state') ?? undefined
            action.expectedRedirectUri = url.searchParams.get('redirect_uri') ?? undefined
            this.deps.emitAuthEvent({
              pluginId: input.id,
              serverName: input.serverName,
              channel: 'oauth',
              phase: 'auth_url',
              authUrl: url.toString(),
              message: url.toString()
            })
            this.deps.openExternal(url.toString())
          },
          promptForRedirectUrl: (signal: AbortSignal) => new Promise<string | undefined>((resolve) => {
            const pending: PendingRedirect = {
              resolve: (url: string) => {
                action.pendingRedirect = null
                resolve(url)
              },
              expectedState: action.expectedState,
              expectedRedirectUri: action.expectedRedirectUri
            }
            action.pendingRedirect = pending
            signal.addEventListener('abort', () => {
              if (action.pendingRedirect === pending) action.pendingRedirect = null
              resolve(undefined)
            }, { once: true })
          })
        }
      })
      signedIn = true
      await connection.close().catch(() => undefined)
      action.connection = null
      const hadRecord = Boolean(this.records()[input.id])
      const copied = hadRecord ? [] : await this.copyPluginSkills(manifest)
      try {
        this.deps.mcpConfigService.upsertServer({
          name: input.serverName,
          type: 'http',
          url: validated.url,
          headers: validated.headers,
          exposure: manifest.mcpServers![templateIndex].exposure,
          description: validated.description,
          enabled: true,
          oauth: validated.oauth ?? null
        })
      } catch (error) {
        if (!hadRecord && copied.length > 0) await this.removePluginSkillDir(input.id)
        credentialStore.remove(input.serverName, validated.url)
        throw error
      }
      const previous = this.records()[input.id]
      this.saveRecord(input.id, {
        installedAt: previous?.installedAt ?? Date.now(),
        version: manifest.version,
        authMode: auth.modeId,
        credentialUpdatedAt: {
          ...(previous?.credentialUpdatedAt ?? {}),
          [input.serverName]: Date.now()
        },
        installedSkillNames: previous?.installedSkillNames ?? copied
      })
      this.deps.emitAuthEvent({ pluginId: input.id, serverName: input.serverName, channel: 'oauth', phase: 'completed' })
    } catch (error) {
      const cancelled = action.controller.signal.aborted ||
        (error instanceof Error && error.name === 'McpSignInCancelledError')
      this.deps.emitAuthEvent({
        pluginId: input.id,
        serverName: input.serverName,
        channel: 'oauth',
        phase: cancelled ? 'cancelled' : 'error',
        message: errorMessage(error)
      })
      if (!cancelled && signedIn && validated.url) {
        credentialStore.remove(input.serverName, validated.url)
      }
      if (cancelled) return
      throw error
    } finally {
      await action.connection?.close().catch(() => undefined)
      if (this.activeOAuth.get(key) === action) this.activeOAuth.delete(key)
    }
  }

  public async cancelOAuth(input: PluginOAuthInput): Promise<void> {
    const action = this.activeOAuth.get(oauthKey(input.id, input.serverName))
    if (!action) return
    action.controller.abort()
    action.pendingRedirect = null
    await action.connection?.close().catch(() => undefined)
  }

  public async submitOAuthRedirect(input: PluginSubmitOAuthRedirectInput): Promise<void> {
    const action = this.activeOAuth.get(oauthKey(input.id, input.serverName))
    if (!action?.pendingRedirect) throw new Error('当前没有等待回调链接的授权')
    let parsed: URL
    try {
      parsed = new URL(input.url)
    } catch {
      throw new Error('回调链接格式不正确')
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('回调链接必须使用 http(s)')
    const hasResult = parsed.searchParams.has('code') || parsed.searchParams.has('error')
    const state = parsed.searchParams.get('state')
    if (!hasResult || !state) throw new Error('回调链接缺少 code/error 或 state')
    if (action.expectedState && state !== action.expectedState) {
      throw new Error('回调链接不属于本次授权，请粘贴当前浏览器地址栏中的回调链接')
    }
    if (action.expectedRedirectUri) {
      let expected: URL | null = null
      try {
        expected = new URL(action.expectedRedirectUri)
      } catch {
        expected = null
      }
      if (expected && (parsed.origin !== expected.origin || parsed.pathname !== expected.pathname)) {
        throw new Error('回调链接地址与本次授权不匹配')
      }
    }
    action.pendingRedirect.resolve(parsed.toString())
  }

  public async cliAction(input: PluginCliActionInput): Promise<{ state?: unknown }> {
    // 下载之前还有异步索引刷新和 Skill 检查。此阶段取消也必须阻止后续下载，
    // 同时避免重复安装进入失败清理分支，误删另一个操作正在使用的目录。
    if (this.activeCliActions.has(input.id)) throw new Error('该插件已有进行中的 CLI 操作')
    const action = new AbortController()
    this.activeCliActions.set(input.id, action)
    try {
      return await this.performCliAction(input, action.signal)
    } finally {
      this.activeCliActions.delete(input.id)
    }
  }

  private async performCliAction(input: PluginCliActionInput, signal: AbortSignal): Promise<{ state?: unknown }> {
    const baseManifest = this.requireManifest(input.id)
    if (baseManifest.carrier !== 'cli' || !baseManifest.cliRuntime) throw new Error('该插件不是 CLI 插件')
    if (input.action === 'install') {
      await this.cliCatalog.refresh({ force: true, signal }).catch(() => undefined)
      signal.throwIfAborted()
      const manifest = this.effectiveManifest(baseManifest)
      const runtime = manifest.cliRuntime!
      await this.assertSkillConflicts(manifest)
      signal.throwIfAborted()
      const previous = this.records()[input.id]
      const prevVersion = previous?.managedBinary?.version
      if (previous) {
        await this.cli.stop(manifest, prevVersion).catch(() => undefined)
      }
      await this.deactivateCliRuntime(manifest, prevVersion)
      try {
        signal.throwIfAborted()
        await this.cli.install(manifest)
        const copied = await this.copyPluginSkills(manifest)
        const platformKey = process.platform === 'win32' && process.arch === 'x64'
          ? 'win32-x64'
          : process.platform === 'darwin' && process.arch === 'arm64'
            ? 'darwin-arm64'
            : process.platform === 'darwin' && process.arch === 'x64'
              ? 'darwin-x64'
              : process.platform === 'linux' && process.arch === 'x64'
                ? 'linux-x64'
                : null
        const platformAsset = platformKey ? runtime.assets[platformKey] : undefined
        const fileName = platformAsset?.layout === 'directory'
          ? platformAsset.binaryRelPath
          : process.platform === 'win32'
            ? `${runtime.binaryName}.exe`
            : runtime.binaryName
        const record: PluginInstallRecord = {
          installedAt: previous?.installedAt ?? Date.now(),
          version: manifest.version,
          authMode: manifest.auth.modeId,
          installedSkillNames: previous?.installedSkillNames ?? copied,
          managedBinary: {
            fileName,
            version: runtime.pinnedVersion
          }
        }
        this.saveRecord(input.id, record)
        await this.syncCliRuntime(manifest, record)
        await this.cli.pruneOtherVersions(manifest)
      } catch (error) {
        const canPreservePrevious = Boolean(
          previous &&
          prevVersion &&
          this.cli.isInstalled(manifest, prevVersion)
        )
        if (canPreservePrevious && previous) {
          this.saveRecord(input.id, previous)
          await this.syncCliRuntime(manifest, previous)
        } else {
          await this.deactivateCliRuntime(manifest, prevVersion)
          await this.cli.removeManaged(manifest, prevVersion)
          await this.removePluginSkillDir(manifest.id)
          if (previous) this.saveRecord(input.id, previous)
          else this.deleteRecord(input.id)
        }
        throw error
      }
      return {
        state: await this.cli.inspect(manifest, {
          installedVersion: runtime.pinnedVersion,
          force: true
        })
      }
    }
    const manifest = this.effectiveManifest(baseManifest)
    const previous = this.records()[input.id]
    const installedVersion = previous?.managedBinary?.version
    await this.cli.runAction(manifest, input.action, installedVersion)
    const state = await this.cli.inspect(manifest, { installedVersion, force: true })
    if (previous) {
      this.saveRecord(input.id, {
        ...previous,
        credentialUpdatedAt: state.loggedIn
          ? { ...(previous.credentialUpdatedAt ?? {}), cli: Date.now() }
          : previous.credentialUpdatedAt
      })
    } else if (state.installed && state.loggedIn) {
      const copied = await this.copyPluginSkills(manifest)
      this.saveRecord(input.id, {
        installedAt: Date.now(),
        version: manifest.version,
        authMode: manifest.auth.modeId,
        credentialUpdatedAt: { cli: Date.now() },
        installedSkillNames: copied,
        ...(state.source === 'managed' ? {
          managedBinary: {
            fileName: process.platform === 'win32'
              ? `${manifest.cliRuntime!.binaryName}.exe`
              : manifest.cliRuntime!.binaryName,
            version: manifest.cliRuntime!.pinnedVersion
          }
        } : {})
      })
    }
    return { state }
  }

  public async cancelCliAction(id: string): Promise<void> {
    this.activeCliActions.get(id)?.abort(new Error('操作已取消'))
    await this.cli.cancel(id)
  }

  private async buildView(
    manifest: PluginManifest,
    record: PluginInstallRecord | undefined,
    servers: McpServerView[],
    usage: Record<string, { toolCount: number; sessionCount: number }>,
    disabledSkills: Set<string>,
    credentialStore: KernelMcpCredentialStore | null,
    mcpBridgeError?: string
  ): Promise<PluginView> {
    const activeAuthMode = record?.authMode ?? manifest.auth.modeId
    const auth = resolvePluginAuthSpec(manifest, activeAuthMode) ?? manifest.auth
    const installedVersion = record?.managedBinary?.version
    const installedSkills = record?.installedSkillNames ?? []
    const skillsDisabled = installedSkills.length > 0 &&
      installedSkills.every((name) => disabledSkills.has(name))
    let rawCliState: PluginCliState | undefined
    if (manifest.carrier === 'cli' && manifest.cliRuntime) {
      // 纯受管目录包的授权检测可能联网。没有安装记录或已停用时只查入口文件，
      // 保留支持系统 CLI 的单文件插件原有的 PATH 发现与授权流程。
      const assets = Object.values(manifest.cliRuntime.assets)
      const managedOnly = assets.length > 0 && assets.every((asset) => asset?.layout === 'directory')
      if (managedOnly && (!record || skillsDisabled)) {
        const installed = Boolean(record) && this.cli.isInstalled(manifest, installedVersion)
        rawCliState = { installed, source: installed ? 'managed' : 'none' }
      } else {
        rawCliState = await this.cli.inspect(manifest, { installedVersion })
      }
    }
    const latestVersion = manifest.carrier === 'cli' ? manifest.cliRuntime?.pinnedVersion : undefined
    const cliInstalled = manifest.carrier === 'cli' && Boolean(record) && Boolean(rawCliState?.installed)
    const cliState = rawCliState
      ? {
          ...rawCliState,
          ...(installedVersion ? { installedVersion } : {}),
          ...(latestVersion ? { latestVersion } : {}),
          updateAvailable: Boolean(cliInstalled && installedVersion && latestVersion && installedVersion !== latestVersion)
        }
      : undefined
    const capabilities: PluginCapabilityView[] = []
    let lastError = manifest.carrier === 'mcp' && record ? mcpBridgeError : undefined
    for (const template of manifest.mcpServers ?? []) {
      const server = servers.find((item) => item.name === template.serverName)
      const config = server?.config
      let authorized = false
      let configuredFields: string[] | undefined
      if (server) {
        if (auth.kind === 'oauth') {
          const tokens = config?.url ? credentialStore?.tokens?.(template.serverName, config.url) : undefined
          authorized = tokenPresent(tokens)
        } else {
          authorized = isPluginAuthConfigured(config, auth)
          if (auth.kind === 'api-key') {
            configuredFields = auth.fields
              .filter((field) => getPluginAuthFieldConfigured(config, field))
              .map((field) => field.key)
          }
        }
      }
      const updatedAt = record?.credentialUpdatedAt?.[template.serverName]
      const expiresInDays = auth.kind === 'paste-url' ? auth.expiresInDays : undefined
      const authExpired = Boolean(
        server && updatedAt && expiresInDays && Date.now() - updatedAt > expiresInDays * 24 * 60 * 60 * 1000
      )
      const serverError = server?.lastError ?? server?.configErrors?.[0]
      if (serverError && !lastError) lastError = serverError
      capabilities.push({
        serverName: template.serverName,
        label: template.label,
        configured: Boolean(server),
        enabled: server?.enabled ?? false,
        authorized,
        authExpired,
        toolCount: usage[template.serverName]?.toolCount ?? 0,
        ...(serverError ? { lastError: serverError } : {}),
        authMode: activeAuthMode,
        ...(configuredFields ? { configuredFields } : {})
      })
    }
    const installed = manifest.carrier === 'cli' ? cliInstalled : Boolean(record)
    let enabled = false
    let status: PluginStatus = installed ? 'needs_auth' : 'not_installed'
    if (manifest.carrier === 'cli') {
      const requiresLogin = Boolean(manifest.cliRuntime?.statusCmd)
      // 开关跟随 Skill 和受管 PATH 的实际挂载状态，未登录也要允许用户停用。
      enabled = cliInstalled && !skillsDisabled
      if (installed) {
        status = cliState?.lastError
          ? 'error'
          : skillsDisabled
            ? 'disabled'
            : requiresLogin && !cliState?.loggedIn
              ? 'needs_auth'
              : 'enabled'
      }
      if (cliState?.lastError && !lastError) lastError = cliState.lastError
    } else if (installed) {
      const configured = capabilities.filter((capability) => capability.configured)
      const enabledCaps = configured.filter((capability) => capability.enabled)
      enabled = enabledCaps.length > 0
      if (capabilities.some((capability) => capability.authExpired)) status = 'auth_expired'
      else if (lastError) status = 'error'
      else if (configured.length === 0) status = 'needs_auth'
      else if (enabledCaps.length === 0) status = 'disabled'
      else if (configured.length < capabilities.length || enabledCaps.length < configured.length) status = 'partial'
      else if (configured.some((capability) => !capability.authorized)) status = 'needs_auth'
      else if (isKeylessAuth(auth) && auth.kind === 'api-key' &&
        configured.every((capability) => {
          const server = servers.find((item) => item.name === capability.serverName)
          return !hasAnyPluginCredential(server?.config, auth)
        })) {
        status = 'keyless_ready'
      } else status = 'enabled'
    }
    return {
      manifest,
      installed,
      status,
      activeAuthMode,
      enabled,
      toolCount: capabilities.reduce((sum, capability) => sum + capability.toolCount, 0),
      ...(lastError ? { lastError } : {}),
      installedSkillNames: installedSkills,
      capabilities,
      ...(cliState ? { cliState } : {})
    }
  }

  private async viewFor(id: string): Promise<PluginView> {
    const result = await this.list()
    const view = result.plugins.find((plugin) => plugin.manifest.id === id)
    if (!view) throw new Error('插件不存在')
    return view
  }

  private records(): Record<string, PluginInstallRecord> {
    return recordMap(this.deps.store.get(PLUGIN_STORE_KEY))
  }

  private saveRecord(id: string, record: PluginInstallRecord): void {
    const records = this.records()
    records[id] = record
    this.deps.store.set(PLUGIN_STORE_KEY, records)
  }

  private deleteRecord(id: string): void {
    const records = this.records()
    delete records[id]
    this.deps.store.set(PLUGIN_STORE_KEY, records)
  }

  private isRecordEnabled(record: PluginInstallRecord): boolean {
    const skills = record.installedSkillNames ?? []
    if (skills.length === 0) return true
    const disabled = new Set(this.deps.agentBridge.getDisabledSkills())
    return !skills.every((name) => disabled.has(name))
  }

  /** 把受管目录包 CLI 的当前状态同步给宿主（PATH 与 daemon 生命周期）。 */
  private async syncCliRuntime(
    manifest: PluginManifest,
    record?: PluginInstallRecord
  ): Promise<void> {
    if (!this.deps.onCliRuntimeChange || manifest.carrier !== 'cli' || !manifest.cliRuntime) return
    const current = record ?? this.records()[manifest.id]
    const installedVersion = current?.managedBinary?.version
    const installDir = this.cli.getManagedInstallDir(manifest, installedVersion)
    if (!installDir) return
    const installed = Boolean(current) && this.cli.isInstalled(manifest, installedVersion)
    const enabled = installed && current ? this.isRecordEnabled(current) : false
    await this.deps.onCliRuntimeChange({ pluginId: manifest.id, installed, enabled, installDir })
  }

  /** 安装/重装/卸载前先让宿主停掉占用受管目录的进程并撤销 PATH。 */
  private async deactivateCliRuntime(
    manifest: PluginManifest,
    installedVersion?: string
  ): Promise<void> {
    if (!this.deps.onCliRuntimeChange || manifest.carrier !== 'cli' || !manifest.cliRuntime) return
    const installDir = this.cli.getManagedInstallDir(manifest, installedVersion)
    if (!installDir) return
    await this.deps.onCliRuntimeChange({
      pluginId: manifest.id,
      installed: false,
      enabled: false,
      installDir
    })
  }

  private async reconcileCliRuntimes(): Promise<void> {
    for (const manifest of listPluginManifests()) {
      if (manifest.carrier !== 'cli') continue
      await this.syncCliRuntime(this.effectiveManifest(manifest)).catch(() => undefined)
    }
  }

  private requireManifest(id: string): PluginManifest {
    const manifest = getPluginManifest(id)
    if (!manifest) throw new Error('未知插件')
    return manifest
  }

  private templateIndex(manifest: PluginManifest, serverName: string): number {
    const index = manifest.mcpServers?.findIndex((template) => template.serverName === serverName) ?? -1
    if (index < 0) throw new Error('插件不包含该服务')
    return index
  }

  private selectTemplates(manifest: PluginManifest, serverNames?: string[]) {
    const templates = manifest.mcpServers ?? []
    const selected = serverNames && serverNames.length > 0
      ? templates.filter((template) => serverNames.includes(template.serverName))
      : templates
    if (selected.length === 0) throw new Error('未选择任何插件能力')
    return selected.map((template) => ({
      template,
      index: templates.indexOf(template)
    }))
  }

  private findServer(name: string): McpServerView | undefined {
    try {
      return this.deps.mcpConfigService.listServers().find((server) => server.name === name)
    } catch {
      return undefined
    }
  }

  private validateConfig(name: string, config: KernelMcpServerConfig): KernelMcpServerConfig {
    if (!this.bridge) throw new Error(this.bridgeError ?? 'MCP 内核不可用')
    const validated = this.bridge.core.validateMcpServerConfig(name, config)
    if (typeof validated === 'string') throw new Error(validated)
    return validated
  }

  private removeCredentials(serverName: string, urls: Array<string | undefined>): void {
    const store = this.deps.agentBridge.getMcpCredentialStore()
    if (!store) return
    for (const url of new Set(urls.filter((item): item is string => Boolean(item)))) {
      try {
        store.remove(serverName, url)
      } catch {
        // 清理失败不覆盖当前保存结果；凭据文件会在下次授权时重建。
      }
    }
  }

  private async pluginSkillSources(manifest: PluginManifest): Promise<Array<{
    dirName: string
    sourceDir: string
    name: string
  }>> {
    const root = getPluginAssetsRoot()
    if (!root) return []
    const base = join(root, manifest.id, 'skills')
    const sources: Array<{ dirName: string; sourceDir: string; name: string }> = []
    for (const dirName of manifest.skills) {
      const sourceDir = join(base, dirName)
      const skillFile = join(sourceDir, 'SKILL.md')
      if (!existsSync(skillFile)) throw new Error(`插件 Skill 资产缺失：${manifest.id}/${dirName}`)
      const content = await readFile(skillFile, 'utf8')
      sources.push({ dirName, sourceDir, name: frontmatterName(content, dirName) })
    }
    return sources
  }

  private async assertSkillConflicts(manifest: PluginManifest): Promise<void> {
    const sources = await this.pluginSkillSources(manifest)
    if (sources.length === 0) return
    const ownRoot = join(this.deps.agentDir, 'skills', `plugin-${manifest.id}`).toLowerCase()
    const existing = await this.deps.agentBridge.listSkills(this.deps.agentDir)
    for (const source of sources) {
      const conflict = existing.find((skill) =>
        skill.name === source.name &&
        !skill.filePath.toLowerCase().startsWith(ownRoot)
      )
      if (conflict) throw new Error(`Skill 名称冲突：${source.name}`)
    }
  }

  private async copyPluginSkills(manifest: PluginManifest): Promise<string[]> {
    const sources = await this.pluginSkillSources(manifest)
    if (sources.length === 0) return []
    await this.assertSkillConflicts(manifest)
    const targetRoot = join(this.deps.agentDir, 'skills', `plugin-${manifest.id}`)
    const tempRoot = `${targetRoot}.tmp-${process.pid}-${Date.now()}`
    await mkdir(tempRoot, { recursive: true })
    try {
      for (const source of sources) {
        await cp(source.sourceDir, join(tempRoot, source.dirName), { recursive: true })
      }
      await rm(targetRoot, { recursive: true, force: true })
      await rename(tempRoot, targetRoot)
    } catch (error) {
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
    return sources.map((source) => source.name)
  }

  private async removePluginSkillDir(id: string): Promise<void> {
    await rm(join(this.deps.agentDir, 'skills', `plugin-${id}`), {
      recursive: true,
      force: true
    }).catch(() => undefined)
  }
}
