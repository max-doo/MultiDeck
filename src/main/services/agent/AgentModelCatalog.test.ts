import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentModelCatalog } from './AgentModelCatalog'
import { ProviderCatalogRefresh, catalogSignature } from './ProviderCatalogRefresh'

function setup() {
  const settings = new Map<string, string[]>()
  const models = [{ provider: 'alpha', id: 'one' }, { provider: 'beta', id: 'two' }]
  const runtime = {
    getModel: (provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id),
    getAvailableSnapshot: () => models,
    getProviders: () => [],
    getProvider: (id: string) => ({ id })
  } as unknown as ModelRuntime
  const onChanged = vi.fn()
  const getRuntimeSnapshot = vi.fn(() => catalog.getCatalogSnapshot())
  const catalog: AgentModelCatalog = new AgentModelCatalog({
    store: settings,
    getRuntime: () => runtime,
    getRegistry: () => null,
    defaultBaseUrls: new Map(),
    listCustomGateways: () => [],
    getRuntimeSnapshot,
    onChanged
  })
  const performRefresh = vi.fn(async () => catalog.getCatalogSnapshot())
  const refresh = new ProviderCatalogRefresh({
    getRuntime: () => runtime,
    listCustomGateways: () => [{ providerId: 'alpha', name: 'Local', baseUrl: 'http://localhost' }],
    getMagpieBaseUrl: () => '',
    getCatalogSnapshot: () => catalog.getCatalogSnapshot(),
    performRefresh
  })
  return { catalog, settings, refresh, performRefresh, getRuntimeSnapshot, onChanged }
}

describe('模型目录与刷新', () => {
  afterEach(() => vi.useRealTimers())

  it('停用保留偏好，恢复后优先回退到同供应商，修剪只影响指定目录', () => {
    const { catalog, settings, onChanged } = setup()
    catalog.pushRecentModel('beta', 'two')
    catalog.setModelFavorite('alpha', 'one', true)
    const pick = () => catalog.pickFallbackModel(
      { providerId: 'alpha', modelId: 'missing' }, catalog.getAvailableModelKeys()
    )?.modelId
    expect(pick()).toBe('one')
    expect(catalog.setProviderDisabled('alpha', true).favorites).toEqual([])
    expect(settings.get('agent_favorite_models')).toEqual(['alpha:one'])
    expect(pick()).toBe('two')
    catalog.setProviderDisabled('alpha', false)
    expect(pick()).toBe('one')
    expect(catalog.pruneCatalogedKeys('alpha', new Set(['other']))).toBe(true)
    expect(catalog.getRecentModels()).toEqual([{ providerId: 'beta', modelId: 'two' }])
    expect(catalog.getFavoriteModels()).toEqual([])
    expect(onChanged).toHaveBeenCalledTimes(3)
  })

  it('自动刷新不触发内置供应商请求，也不读取活动会话快照', async () => {
    const { refresh, performRefresh, getRuntimeSnapshot } = setup()
    await refresh.refresh('beta', { mode: 'stale' })
    expect(performRefresh).not.toHaveBeenCalled()
    expect(getRuntimeSnapshot).not.toHaveBeenCalled()
  })

  it('并发自动刷新共享请求，强制刷新等前次结束后再执行', async () => {
    const { refresh, performRefresh } = setup()
    const auto = () => refresh.refresh('alpha', { mode: 'stale' })
    const results = await Promise.all([auto(), auto(), refresh.refresh('alpha')])
    expect(results[0]).toBe(results[1])
    expect(performRefresh).toHaveBeenCalledTimes(2)
    expect(performRefresh).toHaveBeenNthCalledWith(1, 'alpha', expect.anything(), false, false, true)
    expect(performRefresh).toHaveBeenNthCalledWith(2, 'alpha', expect.anything(), true, true, false)
  })

  it('失败退避、本地有效期与配置失效分别生效', async () => {
    vi.useFakeTimers()
    const { refresh, performRefresh } = setup()
    const auto = () => refresh.refresh('alpha', { mode: 'stale' })
    performRefresh.mockRejectedValueOnce(new Error('offline'))
    await expect(auto()).rejects.toThrow('offline')
    await auto()
    expect(performRefresh).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(30_000)
    await auto()
    await auto()
    expect(performRefresh).toHaveBeenCalledTimes(2)
    refresh.invalidate('alpha')
    await auto()
    expect(performRefresh).toHaveBeenCalledTimes(3)
  })

  it('目录指纹保留模型顺序，忽略对象键顺序', () => {
    expect(catalogSignature([{ a: 1, b: 2 }])).toBe(catalogSignature([{ b: 2, a: 1 }]))
    expect(catalogSignature(['a', 'b'])).not.toBe(catalogSignature(['b', 'a']))
  })
})
