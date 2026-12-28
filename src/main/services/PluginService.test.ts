import { existsSync } from 'fs'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginListResult, PluginView } from '../../shared/types/plugin'
import { PluginService, type PluginSkillBridge } from './PluginService'
import type { McpConfigService, McpServerInput, McpServerView } from './McpConfigService'

type OAuthSignInMock = (options: {
  prompt: {
    showAuthorizationUrl(url: URL): void
    promptForRedirectUrl(signal: AbortSignal): Promise<string | undefined>
  }
  signal?: AbortSignal
}) => Promise<void>

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() },
  net: { fetch: vi.fn() }
}))

vi.mock('../updater/buildConfig', () => ({
  getUpdateBuildConfig: () => ({ publicKeyPem: '' })
}))

vi.mock('./bundledSkills', () => ({
  getPluginAssetsRoot: () => `${process.cwd()}/build/skills/plugin-assets`
}))

vi.mock('./mcpKernelBridge', () => ({
  ensureMcpKernelBridge: async () => ({
    core: { validateMcpServerConfig: (_name: string, config: unknown) => config },
    runtime: {
      McpServerConnection: class {
        state = 'disconnected'
        error = undefined
        tools: Array<{ name?: string }> = []
        challenge = undefined
        async getClient(): Promise<Record<string, never>> {
          return {}
        }
        async close(): Promise<void> {
          await Promise.resolve()
        }
        oauthSettings(): Record<string, never> {
          return {}
        }
      },
      signInMcpServer: async (options: Parameters<OAuthSignInMock>[0]) => {
        const mock = (globalThis as {
          __pluginOAuthSignIn?: OAuthSignInMock | null
        }).__pluginOAuthSignIn
        if (!mock) throw new Error('未配置 OAuth 测试桩')
        await mock(options)
      }
    },
    auth: {}
  })
}))

function setOAuthSignInMock(mock: OAuthSignInMock | null): void {
  (globalThis as { __pluginOAuthSignIn?: typeof mock }).__pluginOAuthSignIn = mock
}

const recordProbe = vi.hoisted(() => vi.fn())
const recordStop = vi.hoisted(() => vi.fn())

vi.mock('./plugins/pluginCliRuntime', () => ({
  PluginCliRuntime: class {
    private state(): { installed: boolean; installDir: string | null; installs: number; removed: number; failInstall: boolean } {
      return (globalThis as unknown as {
        __pluginCliRuntimeState: { installed: boolean; installDir: string | null; installs: number; removed: number; failInstall: boolean }
      }).__pluginCliRuntimeState
    }
    async inspect(manifest: { id: string }): Promise<Record<string, unknown>> {
      recordProbe(manifest.id)
      const state = this.state()
      if (!state.installed) return { installed: false, source: 'none' }
      return { installed: true, source: 'managed', version: '0.85.0' }
    }
    async pruneOtherVersions(): Promise<void> {
      await Promise.resolve()
    }
    async stop(manifest: { id: string }): Promise<void> {
      recordStop(manifest.id)
      await Promise.resolve()
    }
    async install(): Promise<void> {
      const state = this.state()
      if (state.failInstall) throw new Error('操作已取消')
      state.installed = true
      state.installs += 1
      await Promise.resolve()
    }
    getManagedInstallDir(manifest: { id: string }): string | null {
      if (manifest.id === 'flow') return join(this.state().installDir!, '..', '..', 'flow', '0.123.0-portable.1')
      if (manifest.id === 'agent-reach') return join(this.state().installDir!, '..', '..', 'agent-reach', '1.6.3-portable.1')
      return manifest.id === 'computer-use' ? this.state().installDir : null
    }
    isInstalled(): boolean {
      return this.state().installed
    }
    async removeManaged(): Promise<void> {
      const state = this.state()
      state.installed = false
      state.removed += 1
      await Promise.resolve()
    }
    async runAction(): Promise<Record<string, unknown>> {
      return {}
    }
    async cancel(): Promise<void> {
      await Promise.resolve()
    }
    async dispose(): Promise<void> {
      await Promise.resolve()
    }
  }
}))

class MemoryStore {
  readonly data = new Map<string, unknown>()
  get(key: string): unknown {
    return this.data.get(key)
  }
  set(key: string, value: unknown): void {
    this.data.set(key, value)
  }
}

class FakeMcpConfigService {
  readonly servers = new Map<string, McpServerView>()
  listServers(): McpServerView[] {
    return [...this.servers.values()]
  }
  upsertServer(input: McpServerInput): { replaced: boolean } {
    const replaced = this.servers.has(input.name)
    const config = {
      type: input.type === 'http' ? 'streamable-http' : 'stdio',
      ...(input.url ? { url: input.url } : {}),
      ...(input.headers ? { headers: { ...input.headers } } : {}),
      ...(input.oauth ? { oauth: { ...input.oauth } } : {}),
      ...(input.timeout !== undefined && input.timeout !== null ? { timeout: input.timeout } : {}),
      exposure: input.exposure,
      enabled: input.enabled,
      description: input.description
    }
    this.servers.set(input.name, {
      name: input.name,
      type: input.type,
      config: config as McpServerView['config'],
      enabled: input.enabled ?? true,
      exposure: input.exposure,
      exposureAdjusted: false,
      trusted: false,
      configErrors: []
    })
    return { replaced }
  }
  removeServer(name: string): void {
    this.servers.delete(name)
  }
  setServerEnabled(name: string, enabled: boolean): void {
    const server = this.servers.get(name)
    if (server) this.servers.set(name, { ...server, enabled, config: { ...server.config, enabled } })
  }
}

const tempDirs: string[] = []

afterEach(async () => {
  setOAuthSignInMock(null)
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function setup(
  existingSkills: Array<{ name: string; filePath: string }> = [],
  options: { mcpBridgeError?: string } = {}
) {
  const agentDir = await mkdtemp(join(tmpdir(), 'multideck-plugin-'))
  tempDirs.push(agentDir)
  const cliState = {
    installed: false,
    installDir: join(agentDir, 'plugins', 'computer-use', '0.85.0'),
    installs: 0,
    failInstall: false,
    removed: 0
  }
  ;(globalThis as unknown as { __pluginCliRuntimeState: typeof cliState }).__pluginCliRuntimeState = cliState
  const events: Array<{ pluginId: string; installed: boolean; enabled: boolean; installDir: string }> = []
  const store = new MemoryStore()
  const mcp = new FakeMcpConfigService()
  const disabled = new Set<string>()
  const removedCredentials: Array<{ serverName: string; url: string }> = []
  const credentialStore = {
    forServer: () => ({}),
    remove: (serverName: string, url: string) => {
      removedCredentials.push({ serverName, url })
      return true
    },
    tokens: () => undefined
  }
  const agentBridge: PluginSkillBridge = {
    listSkills: async () => existingSkills,
    getDisabledSkills: () => [...disabled],
    setSkillDisabled: (name, value) => {
      if (value) disabled.add(name)
      else disabled.delete(name)
    },
    getMcpServerUsage: () => ({}),
    getMcpCredentialStore: () => credentialStore,
    getMcpBridgeError: () => options.mcpBridgeError ?? null
  }
  const service = new PluginService({
    store: store as never,
    agentDir,
    mcpConfigService: mcp as unknown as McpConfigService,
    agentBridge,
    emitAuthEvent: () => undefined,
    openExternal: () => undefined,
    onCliRuntimeChange: (state) => {
      events.push(state)
    }
  })
  await service.init()
  return { service, mcp, disabled, agentDir, removedCredentials, events, cliState }
}

async function pluginView(service: PluginService, id: string): Promise<PluginView> {
  const result: PluginListResult = await service.list()
  const found = result.plugins.find((plugin) => plugin.manifest.id === id)
  if (!found) throw new Error(`missing plugin ${id}`)
  return found
}

describe('PluginService', () => {
  it('免 Key 安装不写入空 Authorization', async () => {
    const { service, mcp } = await setup()
    const view = await service.install({ id: 'context7' })
    expect(view.installed).toBe(true)
    expect(view.status).toBe('keyless_ready')
    expect(mcp.servers.get('plugin-context7')?.config.headers).toBeUndefined()
    expect(view.capabilities[0]?.configuredFields).toEqual([])
  })

  it('需鉴权插件安装不落盘，保存凭证后才原子安装', async () => {
    const { service, mcp } = await setup()
    const pending = await service.install({ id: 'github' })
    expect(pending.installed).toBe(false)
    expect(mcp.servers.size).toBe(0)

    const installed = await service.setCredential({
      id: 'github',
      serverName: 'plugin-github',
      authMode: 'api-key',
      values: { token: 'ghp_test' }
    })
    expect(installed.installed).toBe(true)
    expect(mcp.servers.get('plugin-github')?.config.headers).toEqual({
      Authorization: 'Bearer ghp_test'
    })
  })

  it('安装复制 Skill，卸载清理配置、Skill 与禁用记录', async () => {
    const { service, mcp, disabled, agentDir } = await setup()
    await service.install({ id: 'firecrawl' })
    const skillFile = join(agentDir, 'skills', 'plugin-firecrawl', 'firecrawl', 'SKILL.md')
    expect(existsSync(skillFile)).toBe(true)
    expect(mcp.servers.get('plugin-firecrawl')?.config.headers).toBeUndefined()

    await service.setEnabled('firecrawl', false)
    expect(disabled.has('firecrawl')).toBe(true)
    await service.uninstall('firecrawl')
    expect(mcp.servers.has('plugin-firecrawl')).toBe(false)
    expect(existsSync(skillFile)).toBe(false)
    expect(disabled.has('firecrawl')).toBe(false)
    expect((await pluginView(service, 'firecrawl')).installed).toBe(false)
  })

  it('Skill frontmatter name 冲突时拒绝安装且不覆盖', async () => {
    const agentDir = await mkdtemp(join(tmpdir(), 'multideck-plugin-conflict-'))
    tempDirs.push(agentDir)
    const { service, mcp } = await setup([
      {
        name: 'firecrawl',
        filePath: join(agentDir, 'skills', 'user', 'firecrawl', 'SKILL.md')
      }
    ])
    await expect(service.install({ id: 'firecrawl' })).rejects.toThrow('Skill 名称冲突')
    expect(mcp.servers.size).toBe(0)
  })

  it('多能力插件只配置部分能力或部分停用时报告 partial', async () => {
    const { service, mcp } = await setup()
    await service.setCredential({
      id: 'dingtalk',
      serverName: 'plugin-dingtalk-docs',
      authMode: 'paste-url',
      draftUrl: 'https://example.com/docs'
    })
    await service.setCredential({
      id: 'dingtalk',
      serverName: 'plugin-dingtalk-table',
      authMode: 'paste-url',
      draftUrl: 'https://example.com/table'
    })
    expect((await pluginView(service, 'dingtalk')).status).toBe('partial')

    await service.setCapability('dingtalk', 'plugin-dingtalk-docs', false)
    expect((await pluginView(service, 'dingtalk')).status).toBe('partial')
    await service.setCapability('dingtalk', 'plugin-dingtalk-table', false)
    expect((await pluginView(service, 'dingtalk')).status).toBe('disabled')
    expect(mcp.servers.get('plugin-dingtalk-docs')?.enabled).toBe(false)
  })

  it('从 OAuth 切回 API Key 时清理旧 URL 的 OAuth 凭据', async () => {
    const { service, mcp, removedCredentials } = await setup()
    mcp.servers.set('plugin-github', {
      name: 'plugin-github',
      type: 'http',
      config: {
        type: 'streamable-http',
        url: 'https://api.githubcopilot.com/mcp/',
        oauth: { clientRegistration: 'dcr' },
        exposure: 'deferred',
        enabled: true
      } as McpServerView['config'],
      enabled: true,
      exposure: 'deferred',
      exposureAdjusted: false,
      trusted: false,
      configErrors: []
    })
    await service.setCredential({
      id: 'github',
      serverName: 'plugin-github',
      authMode: 'api-key',
      values: { token: 'ghp_test' }
    })
    expect(mcp.servers.get('plugin-github')?.config.oauth).toBeUndefined()
    expect(removedCredentials.some((item) =>
      item.serverName === 'plugin-github' && item.url === 'https://api.githubcopilot.com/mcp/'
    )).toBe(true)
  })

  it('Context7 从 OAuth 切回 API Key 时清理 OAuth 地址并写入专用头', async () => {
    const { service, mcp, removedCredentials } = await setup()
    mcp.servers.set('plugin-context7', {
      name: 'plugin-context7',
      type: 'http',
      config: {
        type: 'streamable-http',
        url: 'https://mcp.context7.com/mcp/oauth',
        exposure: 'deferred',
        enabled: true
      } as McpServerView['config'],
      enabled: true,
      exposure: 'deferred',
      exposureAdjusted: false,
      trusted: false,
      configErrors: []
    })
    const view = await service.setCredential({
      id: 'context7',
      serverName: 'plugin-context7',
      authMode: 'api-key',
      values: { apiKey: 'ctx_test' }
    })
    const server = mcp.servers.get('plugin-context7')
    expect(server?.config.url).toBe('https://mcp.context7.com/mcp')
    expect(server?.config.headers?.CONTEXT7_API_KEY).toBe('ctx_test')
    expect(server?.config.headers?.Authorization).toBeUndefined()
    expect(server?.config.oauth).toBeUndefined()
    expect(view.capabilities[0]?.configuredFields).toEqual(['apiKey'])
    expect(removedCredentials).toContainEqual({
      serverName: 'plugin-context7',
      url: 'https://mcp.context7.com/mcp/oauth'
    })
  })

  it('Context7 OAuth 粘贴回调链接只接受本次授权的 state 与回调地址', async () => {
    const { service, mcp } = await setup()
    mcp.servers.set('plugin-context7', {
      name: 'plugin-context7',
      type: 'http',
      config: {
        type: 'streamable-http',
        url: 'https://mcp.context7.com/mcp',
        headers: { CONTEXT7_API_KEY: 'ctx-old' },
        exposure: 'deferred',
        enabled: true
      } as McpServerView['config'],
      enabled: true,
      exposure: 'deferred',
      exposureAdjusted: false,
      trusted: false,
      configErrors: []
    })
    let received: string | undefined
    let markStarted = (): void => undefined
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    setOAuthSignInMock(async (options) => {
      options.prompt.showAuthorizationUrl(new URL(
        'https://clerk.context7.com/oauth/authorize?state=state-ok&redirect_uri=http%3A%2F%2F127.0.0.1%3A43123%2Fcallback&client_id=test'
      ))
      markStarted()
      received = await options.prompt.promptForRedirectUrl(options.signal ?? new AbortController().signal)
    })
    const run = service.startOAuth({ id: 'context7', serverName: 'plugin-context7' })
    await started
    const base = { id: 'context7', serverName: 'plugin-context7' }
    await expect(service.submitOAuthRedirect({
      ...base,
      url: 'https://example.com/callback?code=abc&state=state-ok'
    })).rejects.toThrow('地址与本次授权不匹配')
    await expect(service.submitOAuthRedirect({
      ...base,
      url: 'http://127.0.0.1:43123/callback?code=abc&state=wrong'
    })).rejects.toThrow('不属于本次授权')
    await expect(service.submitOAuthRedirect({
      ...base,
      url: 'http://127.0.0.1:43123/callback?code=abc'
    })).rejects.toThrow('缺少')
    const valid = 'http://127.0.0.1:43123/callback?code=abc&state=state-ok'
    await service.submitOAuthRedirect({ ...base, url: valid })
    await run
    expect(received).toBe(valid)
    const server = mcp.servers.get('plugin-context7')
    expect(server?.config.url).toBe('https://mcp.context7.com/mcp/oauth')
    expect(server?.config.headers).toBeUndefined()
    expect(server?.config.oauth).toBeUndefined()
  })

  it('MCP 内核故障不把错误挂到未安装的 CLI 插件上', async () => {
    const { service } = await setup([], { mcpBridgeError: 'MCP 内核不可用' })
    const result = await service.list()
    const feishu = result.plugins.find((plugin) => plugin.manifest.id === 'feishu')
    expect(result.mcpBridgeError).toBe('MCP 内核不可用')
    expect(feishu?.lastError).toBeUndefined()
    expect(feishu?.status).toBe('not_installed')
  })

  it('索引刷新期间取消 Flow 安装不启动下载，并发安装与卸载不清理进行中的操作', async () => {
    const { service, cliState } = await setup()
    const install = service.cliAction({ id: 'flow', action: 'install' })
    const duplicate = service.cliAction({ id: 'flow', action: 'install' })
    const uninstall = service.uninstall('flow')
    await Promise.all([
      service.cancelCliAction('flow'),
      expect(install).rejects.toThrow('操作已取消'),
      expect(duplicate).rejects.toThrow('已有进行中的 CLI 操作'),
      expect(uninstall).rejects.toThrow('等待 CLI 操作结束')
    ])
    expect(cliState).toMatchObject({ installs: 0, removed: 0 })
    await service.cliAction({ id: 'flow', action: 'install' })
    expect(cliState.installs).toBe(1)
  })

  it('Flow 未登录可停用，重装失败时保留原版本、技能和宿主状态', async () => {
    const { service, agentDir, disabled, events, cliState } = await setup()
    await service.cliAction({ id: 'flow', action: 'install' })
    const skill = join(agentDir, 'skills', 'plugin-flow', 'flow-cli', 'SKILL.md')
    expect(existsSync(skill)).toBe(true)
    expect(await pluginView(service, 'flow')).toMatchObject({ status: 'needs_auth', enabled: true })
    expect(await service.setEnabled('flow', false)).toMatchObject({ status: 'disabled', enabled: false })
    expect(disabled.has('flow-cli')).toBe(true)
    expect(events.at(-1)).toMatchObject({ pluginId: 'flow', installed: true, enabled: false })
    cliState.failInstall = true
    await expect(service.cliAction({ id: 'flow', action: 'install' })).rejects.toThrow('操作已取消')
    expect(cliState.removed).toBe(0)
    expect(existsSync(skill)).toBe(true)
    expect(events.at(-1)).toMatchObject({ pluginId: 'flow', installed: true, enabled: false })
    expect(await service.setEnabled('flow', true)).toMatchObject({ status: 'needs_auth', enabled: true })
    expect(events.at(-1)).toMatchObject({ pluginId: 'flow', installed: true, enabled: true })
    await service.uninstall('flow')
    expect(existsSync(skill)).toBe(false)
    expect(cliState.removed).toBe(1)
  })

  it('未安装和停用的受管 Flow 不探测账号，恢复启用才执行 CLI', async () => {
    const { service } = await setup()
    recordProbe.mockClear()
    expect((await pluginView(service, 'flow')).status).toBe('not_installed')
    expect(recordProbe).not.toHaveBeenCalledWith('flow')
    expect(recordProbe).toHaveBeenCalledWith('feishu')
    await service.cliAction({ id: 'flow', action: 'install' })
    recordProbe.mockClear()
    await service.setEnabled('flow', false)
    const disabled = await pluginView(service, 'flow')
    expect(disabled.cliState).toMatchObject({ installed: true, source: 'managed' })
    expect(disabled.cliState?.loggedIn).toBeUndefined()
    expect(recordProbe).not.toHaveBeenCalledWith('flow')
    await service.setEnabled('flow', true)
    expect(recordProbe).toHaveBeenCalledWith('flow')
  })

  it('Computer Use 安装挂载 Skill 并同步宿主运行时，停用和卸载会先撤销运行时', async () => {
    const { service, disabled, agentDir, events, cliState } = await setup()
    await service.cliAction({ id: 'computer-use', action: 'install' })
    const skillFile = join(agentDir, 'skills', 'plugin-computer-use', 'computer-use', 'SKILL.md')
    expect(existsSync(skillFile)).toBe(true)
    expect(cliState.installs).toBe(1)
    expect(events.at(-1)).toEqual({
      pluginId: 'computer-use',
      installed: true,
      enabled: true,
      installDir: cliState.installDir
    })
    const installed = await pluginView(service, 'computer-use')
    expect(installed.installed).toBe(true)
    expect(installed.status).toBe('enabled')
    expect(installed.enabled).toBe(true)

    await service.setEnabled('computer-use', false)
    expect(disabled.has('computer-use')).toBe(true)
    expect(events.at(-1)).toMatchObject({ installed: true, enabled: false })

    await service.setEnabled('computer-use', true)
    expect(events.at(-1)).toMatchObject({ installed: true, enabled: true })

    await service.uninstall('computer-use')
    expect(events.at(-1)).toMatchObject({ installed: false, enabled: false })
    expect(cliState.removed).toBe(1)
    expect(existsSync(skillFile)).toBe(false)
    expect((await pluginView(service, 'computer-use')).installed).toBe(false)
  })

  it('Agent Reach 安装即启用，停用与卸载前调用 stop() 并清理 Skill', async () => {
    const { service, disabled, agentDir, events, cliState } = await setup()
    recordStop.mockClear()
    await service.cliAction({ id: 'agent-reach', action: 'install' })
    const skillFile = join(agentDir, 'skills', 'plugin-agent-reach', 'agent-reach', 'SKILL.md')
    expect(existsSync(skillFile)).toBe(true)
    expect(await pluginView(service, 'agent-reach')).toMatchObject({
      installed: true,
      status: 'enabled',
      enabled: true
    })
    expect(events.at(-1)).toMatchObject({ pluginId: 'agent-reach', installed: true, enabled: true })

    await service.setEnabled('agent-reach', false)
    expect(recordStop).toHaveBeenCalledWith('agent-reach')
    expect(disabled.has('agent-reach')).toBe(true)
    expect(events.at(-1)).toMatchObject({ pluginId: 'agent-reach', installed: true, enabled: false })

    recordStop.mockClear()
    await service.setEnabled('agent-reach', true)
    expect(recordStop).not.toHaveBeenCalled()
    expect(events.at(-1)).toMatchObject({ pluginId: 'agent-reach', installed: true, enabled: true })

    await service.uninstall('agent-reach')
    expect(recordStop).toHaveBeenCalledWith('agent-reach')
    expect(cliState.removed).toBe(1)
    expect(existsSync(skillFile)).toBe(false)
    expect((await pluginView(service, 'agent-reach')).installed).toBe(false)
  })
})
