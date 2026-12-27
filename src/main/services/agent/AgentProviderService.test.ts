import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import type { AuthInteraction } from '@earendil-works/pi-ai'
import type { ModelRuntime, ProviderModelConfig } from '@earendil-works/pi-coding-agent'
import type { AgentCustomGatewaySpec, AgentRuntimeSnapshot } from '../../../shared/types/agentRuntime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CustomGatewayProvider, MAGPIE_PROVIDER } from '../customGatewayProvider'
import { ModelCatalogEnricher } from '../modelCatalogEnricher'
import { safeError } from '../redact'
import { AgentProviderService } from './AgentProviderService'
import { ProviderCatalogRefresh } from './ProviderCatalogRefresh'

const GATEWAY_STORE_KEY = 'agent_custom_gateways'
const gateway: AgentCustomGatewaySpec = {
  providerId: 'relay-test',
  name: 'Relay',
  baseUrl: 'http://localhost:9090/v1',
  apiKey: 'fake-gateway-key-before'
}
const model = (id: string): ProviderModelConfig => ({
  id,
  name: id,
  api: 'openai-completions',
  input: ['text'],
  reasoning: false,
  contextWindow: 16_000,
  maxTokens: 2_000,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
})
const snapshot: AgentRuntimeSnapshot = {
  providers: [],
  active: { providerId: '', modelId: '', modelName: '', thinkingLevel: 'off', availableThinkingLevels: [], supportsThinking: false },
  favorites: [],
  recent: [],
  context: null,
  stats: null
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

let agentDir: string
let currentService: AgentProviderService | undefined

beforeEach(async () => {
  agentDir = await mkdtemp(join(tmpdir(), 'multideck-provider-test-'))
  // These tests exercise the production orchestration, without using network or real credentials.
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unexpected network request') }))
  vi.spyOn(ModelCatalogEnricher.prototype, 'enrichModels').mockImplementation(async (models) => ({ models, enrichedCount: 0 }))
})

afterEach(async () => {
  currentService?.dispose()
  currentService = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await rm(agentDir, { recursive: true, force: true })
})

function setup(initialGateways: AgentCustomGatewaySpec[] = []) {
  const store = new Map<string, unknown>([[GATEWAY_STORE_KEY, initialGateways]])
  const runtime = {
    getProvider: vi.fn((id: string) =>
      id === 'builtin' || id === MAGPIE_PROVIDER.providerId
        ? { id, name: id, auth: { apiKey: { login: true }, oauth: { login: true } } }
        : undefined
    ),
    getProviders: vi.fn(() => []),
    getModels: vi.fn(() => []),
    getRegisteredProviderConfig: vi.fn(() => ({ models: [model('cached')] })),
    getAuth: vi.fn(async () => undefined),
    login: vi.fn(
      async (
        _providerId: string,
        _type: string,
        _interaction: AuthInteraction,
        _options?: { getDeviceId?: () => string }
      ): Promise<unknown> => undefined
    ),
    logout: vi.fn(async (_providerId: string) => undefined),
    refresh: vi.fn(async (_options: unknown) => ({ errors: new Map<string, Error>() }))
  }
  const registry = { registerProvider: vi.fn(), unregisterProvider: vi.fn() }
  const catalog = {
    getCatalogSnapshot: vi.fn(() => snapshot),
    pruneCatalogedKeys: vi.fn(() => true),
    forgetProvider: vi.fn(),
    getDisabledProviderIds: vi.fn(() => new Set<string>())
  }
  const deps = {
    store,
    agentDir,
    getRuntime: () => runtime as unknown as ModelRuntime,
    getRegistry: () => registry,
    catalog,
    defaultBaseUrls: new Map<string, string>(),
    getRuntimeSnapshot: vi.fn(() => snapshot),
    getDeviceId: vi.fn(() => '11111111-1111-4111-8111-111111111111'),
    refreshActiveSessionModels: vi.fn(),
    clearConnectivityResults: vi.fn(),
    onRuntimeChanged: vi.fn(),
    onAuthOperation: vi.fn(),
    onQuotaUpdated: vi.fn(),
    openExternalUrl: vi.fn(async () => undefined)
  }
  const service = new AgentProviderService(deps)
  currentService = service
  return { service, deps, runtime, registry, catalog }
}

describe('供应商生命周期', () => {
  it('OAuth 登录向内核透传安装级设备 ID', async () => {
    const { service, runtime } = setup()
    const seen = deferred<unknown>()
    runtime.login.mockImplementationOnce(async (_providerId, _type, _interaction, options) => {
      seen.resolve(options)
      return { type: 'oauth', access: 'fake-access', refresh: 'fake-refresh', expires: Date.now() + 60_000 }
    })
    const operation = service.startProviderLogin('builtin', 'oauth')
    const options = (await seen.promise) as { getDeviceId?: () => string } | undefined
    expect(options?.getDeviceId?.()).toBe('11111111-1111-4111-8111-111111111111')
    await vi.waitFor(() =>
      expect(service.listAuthOperations().find((item) => item.id === operation.id)?.status).toBe('success')
    )
    expect(runtime.login).toHaveBeenCalledWith(
      'builtin',
      'oauth',
      expect.anything(),
      expect.objectContaining({ getDeviceId: expect.any(Function) })
    )
  })

  it('直接保存 Key 会取消旧授权，修剪输入并在刷新后广播', async () => {
    const { service, runtime, deps } = setup()
    const pending = deferred<unknown>()
    runtime.login.mockImplementationOnce(async (_providerId, _type, interaction) => {
      interaction.signal?.addEventListener('abort', () => pending.reject(new Error('cancelled')), { once: true })
      return pending.promise
    })
    const operation = service.startProviderLogin('builtin', 'oauth')
    deps.onRuntimeChanged.mockClear()
    const key = 'fake-direct-api-key'
    runtime.login.mockImplementationOnce(async (_providerId, _type, interaction) => {
      expect(await interaction.prompt({ type: 'secret', message: 'API Key' })).toBe(key)
      expect(service.listAuthOperations().find((item) => item.id === operation.id)?.status).toBe('cancelled')
      expect(safeError(`rejected ${key}`)).toBe('rejected [redacted]')
    })
    await service.setCredential('builtin', { type: 'api_key', key: `  ${key}  ` })
    expect(runtime.login).toHaveBeenLastCalledWith('builtin', 'api_key', expect.anything())
    expect(runtime.refresh).toHaveBeenCalledWith({ allowNetwork: false, providers: ['builtin'] })
    expect(deps.clearConnectivityResults).toHaveBeenCalledWith('builtin')
    expect(deps.onRuntimeChanged).toHaveBeenCalledExactlyOnceWith('login')
    expect(runtime.refresh.mock.invocationCallOrder[0]).toBeLessThan(deps.onRuntimeChanged.mock.invocationCallOrder[0])
  })

  it('Key 校验与登录/刷新失败保留可读错误并隐藏原始凭据，失败不广播成功', async () => {
    const { service, runtime, deps } = setup()
    const key = 'fake-key-rejected-by-runtime'
    await expect(service.setCredential('unknown', { type: 'api_key', key })).rejects.toThrow('供应商不存在')
    await expect(service.setCredential('builtin', { type: 'api_key', key: ' ' })).rejects.toThrow('API Key 不能为空')
    expect(runtime.login).not.toHaveBeenCalled()
    runtime.login.mockRejectedValueOnce(new Error(`401 rejected ${key}`))
    await expect(service.setCredential('builtin', { type: 'api_key', key })).rejects.toThrow('401 rejected [redacted]')
    expect(runtime.refresh).not.toHaveBeenCalled()
    runtime.refresh.mockRejectedValueOnce(new Error(`offline ${key}`))
    await expect(service.setCredential('builtin', { type: 'api_key', key })).rejects.toThrow('offline [redacted]')
    expect(deps.clearConnectivityResults).not.toHaveBeenCalled()
    expect(deps.onRuntimeChanged).not.toHaveBeenCalled()
  })

  it('登出 WorkBuddy 去除身份头，删除普通凭据刷新目录并保留两种返回契约', async () => {
    const { service, runtime, deps, registry } = setup()
    await writeFile(join(agentDir, 'auth.json'), JSON.stringify({
      workbuddy: { type: 'oauth', access: 'fake-access-token', refresh: 'fake-refresh-token', uid: 'fixture-user', domain: 'fixture-domain' }
    }))
    runtime.logout.mockImplementationOnce(async () => {
      await writeFile(join(agentDir, 'auth.json'), '{}')
    })
    await expect(service.logoutProvider('workbuddy')).resolves.toBe(snapshot)
    expect(registry.registerProvider).toHaveBeenCalledWith('workbuddy', expect.objectContaining({ models: [model('cached')] }))
    const config = registry.registerProvider.mock.calls[0][1] as { headers: Record<string, string> }
    expect(config.headers).not.toHaveProperty('X-User-Id')
    expect(config.headers).not.toHaveProperty('X-Domain')
    expect(deps.getRuntimeSnapshot).toHaveBeenCalledTimes(1)
    await expect(service.deleteCredential('builtin')).resolves.toBeUndefined()
    expect(runtime.logout).toHaveBeenLastCalledWith('builtin')
    expect(runtime.refresh).toHaveBeenLastCalledWith({ allowNetwork: false, providers: ['builtin'] })
    expect(deps.onRuntimeChanged.mock.calls).toEqual([['logout'], ['logout']])
    expect(deps.getRuntimeSnapshot).toHaveBeenCalledTimes(1)
  })

  it('自定义网关替换凭据后，旧请求不注册模型、清理偏好、写缓存或广播', async () => {
    const { service, registry, catalog, deps } = setup([gateway])
    const old = deferred<ProviderModelConfig[]>()
    const fetchModels = vi.spyOn(CustomGatewayProvider.prototype, 'fetchModels')
      .mockReturnValueOnce(old.promise)
      .mockResolvedValue([model('new-model')])
    const oldRefresh = service.refreshProviderModels(gateway.providerId)
    const newGateway = { ...gateway, apiKey: 'fake-gateway-key-after' }
    await service.addCustomGateway(newGateway)
    await service.refreshProviderModels(gateway.providerId, { mode: 'stale' })
    expect(service.listCustomGateways()).toMatchObject([newGateway])
    expect(registry.registerProvider).toHaveBeenLastCalledWith(gateway.providerId, expect.objectContaining({
      name: gateway.name, apiKey: newGateway.apiKey, models: [model('new-model')]
    }))
    expect(catalog.pruneCatalogedKeys).not.toHaveBeenCalled()
    const registrationCount = registry.registerProvider.mock.calls.length
    const changedCount = deps.onRuntimeChanged.mock.calls.length
    old.resolve([model('old-model')])
    await oldRefresh
    expect(fetchModels).toHaveBeenCalledTimes(2)
    expect(registry.registerProvider).toHaveBeenCalledTimes(registrationCount)
    expect(catalog.pruneCatalogedKeys).not.toHaveBeenCalled()
    expect(deps.onRuntimeChanged).toHaveBeenCalledTimes(changedCount)
    expect(JSON.parse(await readFile(join(agentDir, 'models-store.json'), 'utf8'))[gateway.providerId].models).toEqual([model('new-model')])
    expect(deps.getRuntimeSnapshot).not.toHaveBeenCalled()
  })

  it('网关更新时缺省 Key 沿用旧值，显式空 Key 清除，测试连接的错误经过脱敏', async () => {
    const { service } = setup([gateway])
    const fetchModels = vi.spyOn(CustomGatewayProvider.prototype, 'fetchModels').mockResolvedValue([model('new-model')])
    const { apiKey: _key, ...omittedKey } = gateway
    await service.addCustomGateway(omittedKey)
    await service.refreshProviderModels(gateway.providerId, { mode: 'stale' })
    expect(service.listCustomGateways()[0].apiKey).toBe(gateway.apiKey)
    fetchModels.mockRejectedValueOnce(new Error(`401 unauthorized ${gateway.apiKey}`))
    const result = await service.testGatewayConnection(omittedKey)
    expect(result).toMatchObject({ ok: false, error: '401 unauthorized [redacted]' })
    expect(result.hint).toContain('API Key 无效')
    await service.addCustomGateway({ ...omittedKey, apiKey: '' })
    await service.refreshProviderModels(gateway.providerId, { mode: 'stale' })
    expect(service.listCustomGateways()[0].apiKey).toBeUndefined()
  })

  it('Magpie 端点更新和恢复默认保留 models.json 其他配置，并以新端点注册', async () => {
    const { service, deps, registry } = setup()
    const initial = { providers: { magpie: { models: [model('cached')] }, builtin: { baseUrl: 'https://fixture.invalid/v1' } } }
    const modelsPath = join(agentDir, 'models.json')
    await writeFile(modelsPath, JSON.stringify(initial))
    vi.spyOn(CustomGatewayProvider.prototype, 'fetchModels').mockResolvedValue([model('remote')])
    await expect(service.setProviderBaseUrl('magpie', 'invalid')).rejects.toThrow('baseUrl 需要以')
    expect(deps.onRuntimeChanged).not.toHaveBeenCalled()
    const baseUrl = 'http://localhost:19090/v1'
    await expect(service.setProviderBaseUrl('magpie', `${baseUrl}/`)).resolves.toBe(snapshot)
    await service.refreshProviderModels('magpie', { mode: 'stale' })
    expect(service.getMagpieBaseUrl()).toBe(baseUrl)
    expect(registry.registerProvider).toHaveBeenLastCalledWith('magpie', expect.objectContaining({ baseUrl }))
    expect(JSON.parse(await readFile(modelsPath, 'utf8'))).toEqual({
      providers: { ...initial.providers, magpie: { ...initial.providers.magpie, baseUrl } }
    })
    await service.setProviderBaseUrl('magpie', null)
    await service.refreshProviderModels('magpie', { mode: 'stale' })
    expect(service.getMagpieBaseUrl()).toBe(MAGPIE_PROVIDER.baseUrl)
    expect(registry.registerProvider).toHaveBeenLastCalledWith('magpie', expect.objectContaining({ baseUrl: MAGPIE_PROVIDER.baseUrl }))
    expect(JSON.parse(await readFile(modelsPath, 'utf8'))).toEqual(initial)
  })

  it('WorkBuddy 手动刷新未登录时返回错误并回退到已有目录，后台 stale 不续期', async () => {
    const { service, runtime, registry, catalog, deps } = setup()
    await writeFile(join(agentDir, 'auth.json'), '{}')
    await service.refreshProviderModels('workbuddy', { mode: 'stale' })
    expect(runtime.getAuth).not.toHaveBeenCalled()
    expect(registry.registerProvider).not.toHaveBeenCalled()
    await expect(service.refreshProviderModels('workbuddy')).rejects.toThrow('该供应商尚未登录')
    expect(registry.registerProvider).toHaveBeenCalledWith('workbuddy', expect.objectContaining({ models: [model('cached')] }))
    expect(catalog.pruneCatalogedKeys).not.toHaveBeenCalled()
    expect(deps.onRuntimeChanged).not.toHaveBeenCalled()
  })

  it('失效前的刷新成功或失败均不能改变新配置的缓存有效期与退避', async () => {
    const { deps } = setup([gateway])
    for (const rejected of [false, true]) {
      const old = deferred<AgentRuntimeSnapshot>()
      const performRefresh = vi.fn(async () => snapshot).mockReturnValueOnce(old.promise)
      const refresh = new ProviderCatalogRefresh({
        getRuntime: deps.getRuntime,
        listCustomGateways: () => [gateway],
        getMagpieBaseUrl: () => '',
        getCatalogSnapshot: deps.catalog.getCatalogSnapshot,
        performRefresh
      })
      const task = refresh.refresh(gateway.providerId, { mode: 'stale' })
      refresh.invalidate(gateway.providerId)
      if (rejected) {
        old.reject(new Error('old request failed'))
        await expect(task).rejects.toThrow('old request failed')
      } else {
        old.resolve(snapshot)
        await task
      }
      await refresh.refresh(gateway.providerId, { mode: 'stale' })
      expect(performRefresh).toHaveBeenCalledTimes(2)
    }
  })
})
