import type { ModelRegistry, ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { Api, Model } from '@earendil-works/pi-ai'
import type {
  AgentActiveModel,
  AgentAuthType,
  AgentCustomGatewaySpec,
  AgentFavoriteModel,
  AgentProvider,
  AgentProviderModel,
  AgentRuntimeSnapshot,
  AgentThinkingLevel
} from '../../../shared/types/agentRuntime'
import { MAGPIE_PROVIDER } from '../customGatewayProvider'

export interface ProviderListItem {
  providerId: string
  displayName: string
  configured: boolean
  authStatus?: { ok: boolean; error?: string }
  models: string[]
}

const DISABLED_PROVIDERS_STORE_KEY = 'agent_disabled_providers'

const FAVORITE_MODELS_STORE_KEY = 'agent_favorite_models'

const RECENT_MODELS_STORE_KEY = 'agent_recent_models'

const RECENT_MODELS_LIMIT = 8

export interface ScopedModelPair {
  providerId: string
  modelId: string
}

export interface ResolvedModelCandidate extends ScopedModelPair {
  name: string
  model: Model<Api>
}

const EMPTY_ACTIVE_MODEL: AgentActiveModel = {
  providerId: '',
  modelId: '',
  modelName: '',
  thinkingLevel: 'off',
  availableThinkingLevels: [],
  supportsThinking: false
}

type CatalogRuntime = Pick<ModelRuntime,
  'getProvider' | 'getProviders' | 'getModels' | 'getModel' |
  'getAvailableSnapshot' | 'getProviderAuthStatus' | 'isUsingOAuth'
>

interface CatalogDeps {
  store: { get(key: string): unknown; set(key: string, value: string[]): void }
  getRuntime: () => CatalogRuntime | null
  getRegistry: () => Pick<ModelRegistry, 'getAll'> | null
  listCustomGateways: () => AgentCustomGatewaySpec[]
  defaultBaseUrls: ReadonlyMap<string, string>
  getRuntimeSnapshot: () => AgentRuntimeSnapshot
  onChanged: () => void
}

/** 模型目录与用户偏好。会话选择、运行中切换和回退通知由会话服务负责。 */
export class AgentModelCatalog {
  constructor(private readonly deps: CatalogDeps) {}

  private get store(): CatalogDeps['store'] {
    return this.deps.store
  }

  private get modelRuntime(): CatalogRuntime | null {
    return this.deps.getRuntime()
  }

  private get modelRegistry(): Pick<ModelRegistry, 'getAll'> | null {
    return this.deps.getRegistry()
  }

  /** 当前启用供应商中真正可用（已配置凭证且未被停用）的模型键集合；与 Picker 的 available 口径一致。 */
  public getAvailableModelKeys(): Set<string> {
    const runtime = this.modelRuntime
    if (!runtime) return new Set()
    const disabled = this.getDisabledProviderIds()
    const keys = new Set<string>()
    for (const model of runtime.getAvailableSnapshot()) {
      if (!disabled.has(model.provider)) keys.add(`${model.provider}:${model.id}`)
    }
    return keys
  }

  public modelDisplayName(providerId: string, modelId: string, preferred?: string): string {
    if (preferred) return preferred
    try {
      const model = this.modelRuntime?.getModel(providerId, modelId)
      if (model?.name) return model.name
    } catch {
      // 目录已无该模型时回落 ID，避免展示名解析影响回退本身
    }
    return modelId || providerId
  }

  public pickAvailableModel(
    providerId: string | undefined,
    modelId: string | undefined,
    availableKeys: Set<string>
  ): ResolvedModelCandidate | null {
    if (!providerId || !modelId || !availableKeys.has(`${providerId}:${modelId}`)) return null
    const model = this.modelRuntime?.getModel(providerId, modelId)
    if (!model) return null
    return {
      providerId: model.provider,
      modelId: model.id,
      name: model.name || model.id,
      model
    }
  }

  /**
   * 回退优先级：同供应商最近使用/收藏 → 同供应商目录顺序首选 → 跨供应商最近使用
   * → 跨供应商收藏 → 第一个可用模型。只要原供应商仍有可用模型，就不直接跳到别家。
   */
  public pickFallbackModel(
    stale: ScopedModelPair | null,
    availableKeys: Set<string>
  ): ResolvedModelCandidate | null {
    if (stale?.providerId) {
      const recentSameProvider = this.getRecentModels().filter(
        (model) => model.providerId === stale.providerId
      )
      for (const recent of recentSameProvider) {
        const hit = this.pickAvailableModel(recent.providerId, recent.modelId, availableKeys)
        if (hit) return hit
      }
      const favoriteSameProvider = this.getFavoriteModels().filter(
        (model) => model.providerId === stale.providerId
      )
      for (const favorite of favoriteSameProvider) {
        const hit = this.pickAvailableModel(favorite.providerId, favorite.modelId, availableKeys)
        if (hit) return hit
      }
      for (const model of this.modelRuntime?.getAvailableSnapshot() ?? []) {
        if (model.provider !== stale.providerId) continue
        const hit = this.pickAvailableModel(model.provider, model.id, availableKeys)
        if (hit) return hit
      }
    }
    for (const recent of this.getRecentModels()) {
      const hit = this.pickAvailableModel(recent.providerId, recent.modelId, availableKeys)
      if (hit) return hit
    }
    for (const favorite of this.getFavoriteModels()) {
      const hit = this.pickAvailableModel(favorite.providerId, favorite.modelId, availableKeys)
      if (hit) return hit
    }
    const first = this.firstEnabledModel()
    return first ? this.pickAvailableModel(first.providerId, first.modelId, availableKeys) : null
  }

  /**
   * 目录刷新专用的被动快照：只投影供应商目录与偏好，不解析活动模型。
   * 自动刷新可能被窗口聚焦、选择器打开高频触发，不能借这些读取顺带
   * 改写模型偏好或入队“模型失效回退”提示。
   */
  public getCatalogSnapshot(): AgentRuntimeSnapshot {
    return {
      providers: this.buildProviders(),
      active: EMPTY_ACTIVE_MODEL,
      modelFallback: null,
      favorites: this.getFavoriteModels(),
      recent: this.getRecentModels(),
      context: null,
      stats: null
    }
  }

  public buildProviders(): AgentProvider[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    const disabledSet = this.getDisabledProviderIds()
    const availableKeys = new Set(runtime.getAvailableSnapshot().map((model) => `${model.provider}:${model.id}`))
    const customMap = new Map(this.deps.listCustomGateways().map((c) => [c.providerId, c]))

    return runtime.getProviders().map((provider) => {
      const disabled = disabledSet.has(provider.id)
      const status = runtime.getProviderAuthStatus(provider.id)
      const custom = customMap.get(provider.id)
      const isCustom = Boolean(custom)
      const models: AgentProviderModel[] = runtime.getModels(provider.id).map((model) => {
        return {
          providerId: model.provider,
          id: model.id,
          name: model.name || model.id,
          available: !disabled && availableKeys.has(`${model.provider}:${model.id}`),
          reasoning: model.reasoning,
          input: model.input.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image'),
          contextWindow: model.contextWindow,
          maxTokens: model.maxTokens,
          thinkingLevels: this.levelsForModel(model)
        }
      })
      const configured = status.configured || models.some((model) => model.available)
      const authType: AgentAuthType | undefined = configured
        ? runtime.isUsingOAuth(provider.id)
          ? 'oauth'
          : 'api_key'
        : undefined
      const defaultBaseUrl = this.deps.defaultBaseUrls.get(provider.id)
      const effectiveBaseUrl = custom?.baseUrl ?? provider.baseUrl
      const endpointEditable =
        isCustom || provider.id === MAGPIE_PROVIDER.providerId || Boolean(provider.auth.apiKey)
      return {
        id: provider.id,
        name: provider.name || provider.id,
        ...(effectiveBaseUrl ? { baseUrl: effectiveBaseUrl } : {}),
        ...(defaultBaseUrl ? { defaultBaseUrl } : {}),
        ...(custom?.api ? { api: custom.api } : {}),
        ...(isCustom ? { isCustom: true } : {}),
        ...(custom?.presetId ? { presetId: custom.presetId } : {}),
        ...(endpointEditable ? { endpointEditable: true } : {}),
        ...(custom?.balanceUrl ? { balanceUrl: custom.balanceUrl } : {}),
        ...(custom?.balancePath ? { balancePath: custom.balancePath } : {}),
        ...(custom?.apiKey && custom.apiKey !== 'custom-gateway' ? { hasStoredApiKey: true } : {}),
        configured,
        ...(authType ? { authType } : {}),
        ...(status.source ? { authSource: status.source } : {}),
        ...(status.label ? { authLabel: status.label } : {}),
        apiKeyAvailable: Boolean(provider.auth.apiKey?.login),
        oauthAvailable: Boolean(provider.auth.oauth),
        ...(provider.auth.oauth?.name ? { oauthName: provider.auth.oauth.name } : {}),
        ...(provider.auth.oauth?.loginLabel ? { oauthLoginLabel: provider.auth.oauth.loginLabel } : {}),
        ...(provider.auth.oauth?.isSubscription ? { isSubscription: true } : {}),
        modelCount: models.length,
        availableModelCount: models.filter((model) => model.available).length,
        models,
        disabled
      }
    })
  }

  /** Compute the thinking levels a model actually accepts, mirroring pi's
   * getSupportedThinkingLevels: reasoning models get all levels through high
   * unless thinkingLevelMap marks a level null; xhigh/max are opt-in. */
  public levelsForModel(model: Model<Api> | undefined): AgentThinkingLevel[] {
    if (!model?.reasoning) return ['off']
    const order: AgentThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const map = model.thinkingLevelMap as Partial<Record<AgentThinkingLevel, string | null>> | undefined
    return order.filter((level) => {
      const mapped = map?.[level]
      if (mapped === null) return false
      if (level === 'xhigh' || level === 'max') return mapped !== undefined
      return true
    })
  }

  public getDisabledProviderIds(): Set<string> {
    const raw = this.store.get(DISABLED_PROVIDERS_STORE_KEY)
    if (!Array.isArray(raw)) return new Set()
    return new Set(raw.filter((value): value is string => typeof value === 'string'))
  }

  /**
   * magpie 默认不开启：它是本地网关的透传供应商，未显式启用前不参与选模与轮询。
   * 只在停用列表从未初始化过时播种（数组键缺失即视为「未初始化」，老用户也走默认停用）；
   * 键一旦存在（含用户清空后的空数组），完全以用户操作结果为准。
   */
  public seedDefaultDisabledProviders(): void {
    const raw = this.store.get(DISABLED_PROVIDERS_STORE_KEY)
    if (Array.isArray(raw)) return
    this.store.set(DISABLED_PROVIDERS_STORE_KEY, [MAGPIE_PROVIDER.providerId])
  }

  public isProviderDisabled(providerId: string): boolean {
    return this.getDisabledProviderIds().has(providerId)
  }

  public firstEnabledModel(): { providerId: string; modelId: string } | null {
    const runtime = this.modelRuntime
    if (!runtime) return null
    const disabled = this.getDisabledProviderIds()
    for (const model of runtime.getAvailableSnapshot()) {
      if (!disabled.has(model.provider)) return { providerId: model.provider, modelId: model.id }
    }
    return null
  }

  private getFavoriteModelKeys(): Set<string> {
    const raw = this.store.get(FAVORITE_MODELS_STORE_KEY)
    if (!Array.isArray(raw)) return new Set()
    return new Set(
      raw.filter((value): value is string => typeof value === 'string' && value.includes(':'))
    )
  }

  private getRecentModelKeys(): string[] {
    const raw = this.store.get(RECENT_MODELS_STORE_KEY)
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const result: string[] = []
    for (const value of raw) {
      if (typeof value !== 'string' || !value.includes(':')) continue
      if (seen.has(value)) continue
      seen.add(value)
      result.push(value)
    }
    return result
  }

  private visibleModels(source: 'recent' | 'favorite'): AgentFavoriteModel[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    const disabled = this.getDisabledProviderIds()
    const keys = source === 'recent' ? this.getRecentModelKeys() : this.getFavoriteModelKeys()
    const result: AgentFavoriteModel[] = []
    for (const key of keys) {
      const sep = key.indexOf(':')
      const providerId = key.slice(0, sep)
      const modelId = key.slice(sep + 1)
      if (!providerId || !modelId || disabled.has(providerId)) continue
      if (!runtime.getModel(providerId, modelId)) continue
      result.push({ providerId, modelId })
    }
    return result
  }

  public getRecentModels(): AgentFavoriteModel[] {
    return this.visibleModels('recent')
  }

  public pushRecentModel(providerId: string, modelId: string): void {
    const key = `${providerId}:${modelId}`
    const next = [key, ...this.getRecentModelKeys().filter((entry) => entry !== key)]
    this.store.set(RECENT_MODELS_STORE_KEY, next.slice(0, RECENT_MODELS_LIMIT))
  }

  public getFavoriteModels(): AgentFavoriteModel[] {
    return this.visibleModels('favorite')
  }

  public setProviderDisabled(providerId: string, disabled: boolean): AgentRuntimeSnapshot {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    if (!runtime.getProvider(providerId)) throw new Error(`供应商不存在：${providerId}`)
    const set = this.getDisabledProviderIds()
    if (disabled) set.add(providerId)
    else set.delete(providerId)
    this.store.set(DISABLED_PROVIDERS_STORE_KEY, [...set])
    // 停用只是视图开关，不触碰收藏/最近数据：它们是用户意图，重新启用后应原样恢复。
    // 模型确实消失的清理由强制目录刷新成功后的 pruneCatalogedKeys 负责；
    // 当前活动模型若因此不可用，由统一的 resolveActiveModelSelection 在快照/发送路径按作用域回退。
    this.deps.onChanged()
    return this.deps.getRuntimeSnapshot()
  }

  /**
   * 单键增量收藏开关。刻意的宽松写入：不按停用状态、也不按当前目录存在性过滤——
   * 收藏是用户意图数据，只有「实时目录刷新成功」后的 pruneCatalogedKeys 才有权删除。
   * 全量覆盖式写入会把停用供应商期间看不到的 key 静默冲掉，故不提供该语义。
   */
  public setModelFavorite(providerId: string, modelId: string, favored: boolean): AgentRuntimeSnapshot {
    if (!providerId || !modelId) return this.deps.getRuntimeSnapshot()
    const key = `${providerId}:${modelId}`
    const keys = this.getFavoriteModelKeys()
    if (favored) keys.add(key)
    else keys.delete(key)
    this.store.set(FAVORITE_MODELS_STORE_KEY, [...keys])
    this.deps.onChanged()
    return this.deps.getRuntimeSnapshot()
  }

  /**
   * 目录刷新权威成功后修剪死键：把该供应商已不在新目录中的收藏/最近删除。
   * 仅在拿到真实成功目录的前提下调用——启动加载本地缓存、刷新失败、
   * 空目录兜底都不允许触发，避免把"暂时拿不到"误判成"模型已消失"。
   */
  public pruneCatalogedKeys(providerId: string, validModelIds: Set<string>): boolean {
    const prefix = `${providerId}:`
    const keep = (key: string): boolean =>
      !key.startsWith(prefix) || validModelIds.has(key.slice(prefix.length))
    const storedFavorites = this.getFavoriteModelKeys()
    const storedRecents = this.getRecentModelKeys()
    const favorites = [...this.getFavoriteModelKeys()].filter(keep)
    const recents = storedRecents.filter(keep)
    const changed = favorites.length !== storedFavorites.size || recents.length !== storedRecents.length
    if (changed) {
      this.store.set(FAVORITE_MODELS_STORE_KEY, favorites)
      this.store.set(RECENT_MODELS_STORE_KEY, recents)
    }
    return changed
  }

  public removeRecentModels(items: AgentFavoriteModel[]): AgentRuntimeSnapshot {
    if (!Array.isArray(items)) return this.deps.getRuntimeSnapshot()
    const removals = new Set(
      items
        .filter((item) => item && typeof item.providerId === 'string' && typeof item.modelId === 'string')
        .map((item) => `${item.providerId}:${item.modelId}`)
    )
    const next = this.getRecentModelKeys().filter((key) => !removals.has(key))
    this.store.set(RECENT_MODELS_STORE_KEY, next)
    this.deps.onChanged()
    return this.deps.getRuntimeSnapshot()
  }

  public listProviders(): ProviderListItem[] {
    if (!this.modelRegistry) return []

    return this.modelRegistry.getAll().length > 0 ? this.listProviderItems() : []
  }

  private listProviderItems(): ProviderListItem[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    return runtime.getProviders().map((provider) => {
      const status = runtime.getProviderAuthStatus(provider.id)
      return {
        providerId: provider.id,
        displayName: provider.name || provider.id,
        configured: status.configured,
        authStatus: {
          ok: status.configured,
          error: status.configured ? undefined : status.label
        },
        models: runtime.getModels(provider.id).map((model) => model.id)
      }
    })
  }

  public forgetProvider(providerId: string): void {
    const disabled = this.getDisabledProviderIds()
    if (disabled.delete(providerId)) {
      this.store.set(DISABLED_PROVIDERS_STORE_KEY, [...disabled])
    }
    this.store.set(
      FAVORITE_MODELS_STORE_KEY,
      [...this.getFavoriteModelKeys()].filter((k) => !k.startsWith(`${providerId}:`))
    )
    this.store.set(
      RECENT_MODELS_STORE_KEY,
      this.getRecentModelKeys().filter((k) => !k.startsWith(`${providerId}:`))
    )
  }
}
