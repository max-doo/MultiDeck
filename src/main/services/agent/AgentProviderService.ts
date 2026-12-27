import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import type { ModelRegistry, ModelRuntime, ProviderModelConfig } from '@earendil-works/pi-coding-agent'
import type { OAuthCredentials } from '@earendil-works/pi-ai'
import type {
  AgentAuthOperation,
  AgentAuthType,
  AgentCustomGatewaySpec as CustomGatewaySpec,
  AgentGatewayTestResult,
  AgentProviderQuota,
  AgentRuntimeSnapshot
} from '../../../shared/types/agentRuntime'
import { CustomGatewayProvider, MAGPIE_PROVIDER, classifyGatewayFetchError } from '../customGatewayProvider'
import {
  WORKBUDDY_SITES,
  workBuddySite,
  buildProviderConfig as buildWorkBuddyProviderConfig,
  accountInfoFromCredential,
  fetchCatalog as fetchWorkBuddyCatalog,
  loadStoredCatalog as loadWorkBuddyStoredCatalog,
  persistCatalog as persistWorkBuddyCatalog,
  type WorkBuddySite,
  type WorkBuddyAccountInfo
} from '../workbuddyProvider'
import { ModelCatalogEnricher } from '../modelCatalogEnricher'
import { ProviderAuthController } from '../ProviderAuthController'
import { ProviderQuotaService, type QuotaTargetProvider } from '../ProviderQuotaService'
import { safeError, redactCredential } from '../redact'
import type { AgentModelCatalog } from './AgentModelCatalog'
import { ProviderCatalogRefresh, catalogSignature } from './ProviderCatalogRefresh'

const CUSTOM_GATEWAYS_STORE_KEY = 'agent_custom_gateways'

interface ProviderDeps {
  store: { get(key: string): unknown; set(key: string, value: CustomGatewaySpec[]): void }
  agentDir: string
  getRuntime: () => ModelRuntime | null
  getRegistry: () => Pick<ModelRegistry, 'registerProvider' | 'unregisterProvider'> | null
  catalog: Pick<AgentModelCatalog, 'getCatalogSnapshot' | 'pruneCatalogedKeys' | 'forgetProvider' | 'getDisabledProviderIds'>
  defaultBaseUrls: Map<string, string>
  refreshActiveSessionModels: (providerId: string, skipRunning?: boolean) => void
  clearConnectivityResults: (providerId: string) => void
  getRuntimeSnapshot: () => AgentRuntimeSnapshot
  getDeviceId: () => string
  onRuntimeChanged: (reason: 'login' | 'logout' | 'refresh') => void
  onAuthOperation: (operation: AgentAuthOperation) => void
  onQuotaUpdated: (quota: AgentProviderQuota) => void
  openExternalUrl: (url: string) => Promise<unknown>
}

/** 供应商配置、认证、目录与额度的生命周期；不直接访问活动会话和渲染 IPC。 */
export class AgentProviderService {
  private readonly authController: ProviderAuthController
  private readonly quotaService: ProviderQuotaService
  private readonly catalogEnricher: ModelCatalogEnricher
  private readonly catalogRefresh: ProviderCatalogRefresh
  private magpieBaseUrl = MAGPIE_PROVIDER.baseUrl

  constructor(private readonly deps: ProviderDeps) {
    this.authController = new ProviderAuthController(
      deps.getRuntime,
      (operation) => this.handleAuthOperationChanged(operation),
      deps.getDeviceId,
      deps.openExternalUrl
    )
    this.catalogEnricher = new ModelCatalogEnricher(deps.agentDir)
    this.quotaService = new ProviderQuotaService(deps.agentDir, deps.getRuntime, deps.onQuotaUpdated)
    this.catalogRefresh = new ProviderCatalogRefresh({
      getRuntime: deps.getRuntime,
      listCustomGateways: () => this.listCustomGateways(),
      getMagpieBaseUrl: () => this.magpieBaseUrl,
      getCatalogSnapshot: () => deps.catalog.getCatalogSnapshot(),
      performRefresh: (...args) => this.performProviderModelsRefresh(...args)
    })
  }

  private get modelRuntime(): ModelRuntime | null {
    return this.deps.getRuntime()
  }

  private get modelRegistry(): ReturnType<ProviderDeps['getRegistry']> {
    return this.deps.getRegistry()
  }

  public getMagpieBaseUrl(): string {
    return this.magpieBaseUrl
  }

  public invalidateQuota(providerId: string): void {
    this.quotaService.invalidate(providerId)
  }

  public dispose(): void {
    this.authController.dispose()
  }

  public async initialize(): Promise<void> {
    if (!this.modelRuntime || !this.modelRegistry) return
    this.deps.defaultBaseUrls.clear()
    for (const provider of this.modelRuntime.getProviders()) {
      if (provider.baseUrl) {
        this.deps.defaultBaseUrls.set(provider.id, provider.baseUrl)
      }
    }
    this.deps.defaultBaseUrls.set(MAGPIE_PROVIDER.providerId, MAGPIE_PROVIDER.baseUrl)

    await this.ensureMagpieProvider()

    await this.ensureWorkBuddyProviders()

    for (const spec of this.listCustomGateways()) {
      await this.registerCustomGateway(spec).catch(() => undefined)
    }
  }

  public listCustomGateways(): CustomGatewaySpec[] {
    const raw = this.deps.store.get(CUSTOM_GATEWAYS_STORE_KEY)
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (item): item is CustomGatewaySpec =>
          Boolean(item) &&
          typeof item === 'object' &&
          typeof (item as CustomGatewaySpec).providerId === 'string' &&
          typeof (item as CustomGatewaySpec).baseUrl === 'string'
      )
      .map((item) => {
        if (item.apiKey) redactCredential(item.apiKey)
        return item
      })
  }

  private createCustomGateway(spec: CustomGatewaySpec): CustomGatewayProvider {
    return new CustomGatewayProvider({
      providerId: spec.providerId,
      name: spec.name || spec.providerId,
      baseUrl: spec.baseUrl,
      api: spec.api ?? 'openai-completions',
      apiKey: spec.apiKey
    })
  }

  /**
   * Register or update a user-supplied gateway. Persists the spec so
   * the provider comes back on next launch. If `apiKey` is omitted (`undefined`)
   * when updating an existing custom gateway, the existing stored key is preserved.
   */
  public async addCustomGateway(spec: CustomGatewaySpec): Promise<void> {
    const id = spec.providerId.trim()
    if (!id) throw new Error('providerId 不能为空')
    if (id === MAGPIE_PROVIDER.providerId) throw new Error('该 providerId 已被内置占用')
    const existingList = this.listCustomGateways()
    const previous = existingList.find((item) => item.providerId === id)
    if (!previous && this.modelRuntime?.getProvider(id)) {
      throw new Error(`供应商 ID "${id}" 与内置供应商冲突，请换一个 ID`)
    }
    const resolvedKey = spec.apiKey === undefined ? previous?.apiKey : spec.apiKey.trim() || undefined
    if (resolvedKey) redactCredential(resolvedKey)
    const nextSpec: CustomGatewaySpec = {
      providerId: id,
      name: spec.name.trim() || id,
      baseUrl: spec.baseUrl.trim(),
      apiKey: resolvedKey,
      api: spec.api ?? previous?.api ?? 'openai-completions',
      presetId: spec.presetId ?? previous?.presetId,
      balanceUrl: spec.balanceUrl === undefined ? previous?.balanceUrl : spec.balanceUrl.trim() || undefined,
      balancePath: spec.balancePath === undefined ? previous?.balancePath : spec.balancePath.trim() || undefined
    }
    const list = existingList.filter((item) => item.providerId !== id)
    list.push(nextSpec)
    this.deps.store.set(CUSTOM_GATEWAYS_STORE_KEY, list)
    this.quotaService.invalidate(id)
    this.deps.clearConnectivityResults(id)
    this.catalogRefresh.invalidate(id)
    await this.registerCustomGateway(nextSpec, { syncRemoteCatalog: true })
    this.deps.onRuntimeChanged('refresh')
  }

  public async removeCustomGateway(providerId: string): Promise<void> {
    const list = this.listCustomGateways().filter((item) => item.providerId !== providerId)
    this.deps.store.set(CUSTOM_GATEWAYS_STORE_KEY, list)
    this.quotaService.invalidate(providerId)
    this.deps.clearConnectivityResults(providerId)
    this.catalogRefresh.invalidate(providerId)
    try {
      this.modelRegistry?.unregisterProvider(providerId)
    } catch {
      // ignore if already removed
    }
    this.deps.catalog.forgetProvider(providerId)
    this.deps.onRuntimeChanged('refresh')
  }

  public async testGatewayConnection(spec: {
    providerId?: string
    name?: string
    baseUrl: string
    apiKey?: string
    api?: CustomGatewaySpec['api']
    balanceUrl?: string
    balancePath?: string
  }): Promise<AgentGatewayTestResult> {
    const baseUrl = spec.baseUrl.trim()
    if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
      return {
        ok: false,
        modelCount: 0,
        enrichedCount: 0,
        sampleModels: [],
        error: 'Base URL 需要以 http:// 或 https:// 开头'
      }
    }
    const providerId = spec.providerId?.trim() || 'preview-gateway'
    const previous = this.listCustomGateways().find((item) => item.providerId === providerId)
    const effectiveKey = spec.apiKey === undefined ? previous?.apiKey : spec.apiKey.trim() || undefined
    if (effectiveKey) redactCredential(effectiveKey)

    const gateway = new CustomGatewayProvider({
      providerId,
      name: spec.name?.trim() || providerId,
      baseUrl,
      api: spec.api ?? 'openai-completions',
      apiKey: effectiveKey
    })

    try {
      const rawModels = await gateway.fetchModels()
      const { models, enrichedCount } = await this.catalogEnricher.enrichModels(rawModels, {
        syncRemote: true
      })

      let quota: AgentProviderQuota | undefined
      if (effectiveKey || spec.balanceUrl) {
        quota = await this.quotaService
          .fetchForProvider(
            {
              id: providerId,
              name: spec.name?.trim() || providerId,
              baseUrl,
              configured: true,
              isCustom: true,
              customSpec: {
                providerId,
                name: spec.name?.trim() || providerId,
                baseUrl,
                apiKey: effectiveKey,
                api: spec.api,
                balanceUrl: spec.balanceUrl,
                balancePath: spec.balancePath
              }
            },
            { force: true }
          )
          .catch(() => undefined)
      }

      return {
        ok: true,
        modelCount: models.length,
        enrichedCount,
        sampleModels: models.slice(0, 6).map((m) => m.id),
        quota
      }
    } catch (err) {
      const classified = classifyGatewayFetchError(err, baseUrl)
      return {
        ok: false,
        modelCount: 0,
        enrichedCount: 0,
        sampleModels: [],
        error: classified.message,
        hint: classified.hint
      }
    }
  }

  private async registerCustomGateway(
    spec: CustomGatewaySpec,
    options?: { syncRemoteCatalog?: boolean }
  ): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const gateway = this.createCustomGateway(spec)
    const stored = await gateway.loadStoredModels(this.deps.agentDir)
    const { models: enrichedStored } = await this.catalogEnricher.enrichModels(stored)
    const boundStored = gateway.rebindModelBaseUrls(enrichedStored)
    this.modelRegistry.registerProvider(spec.providerId, {
      name: spec.name || spec.providerId,
      baseUrl: gateway.registrationBaseUrl,
      apiKey: spec.apiKey ?? 'custom-gateway',
      api: gateway.api,
      models: boundStored
    })
    this.catalogRefresh.signatureFor(spec.providerId).signature = catalogSignature(boundStored)
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [spec.providerId] })
    this.deps.refreshActiveSessionModels(spec.providerId)
    void this.refreshProviderModels(spec.providerId, {
      mode: 'stale',
      syncRemoteCatalog: options?.syncRemoteCatalog
    }).catch(() => undefined)
  }

  private createMagpieGateway(): CustomGatewayProvider {
    return new CustomGatewayProvider({
      providerId: MAGPIE_PROVIDER.providerId,
      name: MAGPIE_PROVIDER.name,
      baseUrl: this.magpieBaseUrl,
      api: MAGPIE_PROVIDER.api,
      apiKey: MAGPIE_PROVIDER.apiKey
    })
  }

  private isCurrentGateway(provider: CustomGatewayProvider): boolean {
    if (provider.providerId === MAGPIE_PROVIDER.providerId) {
      return provider.configVersion === this.createMagpieGateway().configVersion
    }
    const spec = this.listCustomGateways().find((item) => item.providerId === provider.providerId)
    if (!spec) return false
    return provider.configVersion === this.createCustomGateway(spec).configVersion
  }

  private async ensureMagpieProvider(): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const override = await this.readProviderBaseUrlOverride(MAGPIE_PROVIDER.providerId)
    this.magpieBaseUrl =
      override && /^https?:\/\//i.test(override) ? override : MAGPIE_PROVIDER.baseUrl
    await this.registerMagpieProvider()
  }

  private async registerMagpieProvider(): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const provider = this.createMagpieGateway()
    const stored = await provider.loadStoredModels(this.deps.agentDir)
    const { models: enrichedStored } = await this.catalogEnricher.enrichModels(stored)
    const boundStored = provider.rebindModelBaseUrls(enrichedStored)
    this.modelRegistry.registerProvider(provider.providerId, {
      name: provider.name,
      baseUrl: provider.registrationBaseUrl,
      apiKey: provider.apiKey,
      api: provider.api,
      models: boundStored
    })
    this.catalogRefresh.signatureFor(provider.providerId).signature = catalogSignature(boundStored)
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [provider.providerId] })
    this.deps.refreshActiveSessionModels(provider.providerId)
    void this.refreshProviderModels(provider.providerId, { mode: 'stale' }).catch(() => undefined)
  }

  private async applyGatewayCatalog(
    provider: CustomGatewayProvider,
    models: ProviderModelConfig[],
    syncRemote = false,
    pruneMissingPreferences = false,
    deferActiveSessions = false
  ): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime || models.length === 0) return
    if (!this.isCurrentGateway(provider)) return
    const { models: enriched } = await this.catalogEnricher.enrichModels(models, {
      syncRemote
    })
    if (!this.isCurrentGateway(provider)) return
    const boundModels = provider.rebindModelBaseUrls(enriched)
    const signature = catalogSignature(boundModels)
    const state = this.catalogRefresh.signatureFor(provider.providerId)
    const unchanged = state.signature === signature
    if (unchanged) {
      state.signature = signature
      this.catalogRefresh.recordSuccess(provider.providerId)
      if (
        pruneMissingPreferences &&
        this.deps.catalog.pruneCatalogedKeys(provider.providerId, new Set(enriched.map((m) => m.id)))
      ) {
        this.deps.onRuntimeChanged('refresh')
      }
      return
    }
    this.modelRegistry.registerProvider(provider.providerId, {
      name: provider.name,
      baseUrl: provider.registrationBaseUrl,
      apiKey: provider.apiKey,
      api: provider.api,
      models: boundModels
    })
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [provider.providerId] })
    // 注册后配置仍可能被改（端点/凭据/名称）：此时新配置的重注册链路已接管，
    // 本次结果作废，不清理偏好、不写缓存、不更新指纹、不广播。
    if (!this.isCurrentGateway(provider)) return
    state.signature = signature
    this.catalogRefresh.recordSuccess(provider.providerId)
    if (pruneMissingPreferences) {
      this.deps.catalog.pruneCatalogedKeys(provider.providerId, new Set(enriched.map((m) => m.id)))
    }
    this.deps.refreshActiveSessionModels(provider.providerId, deferActiveSessions)
    await provider.persistModels(this.deps.agentDir, boundModels).catch(() => undefined)
    this.deps.onRuntimeChanged('refresh')
  }

  /** WorkBuddy 登录成功后身份字段就绪：重注册注入 X-User-Id/X-Domain/企业头并后台拉取实时目录。 */
  private handleAuthOperationChanged(operation: AgentAuthOperation): void {
    this.deps.onAuthOperation(operation)
    if (operation.status !== 'success') return
    this.deps.clearConnectivityResults(operation.providerId)
    if (!workBuddySite(operation.providerId)) return
    void this.refreshWorkBuddyCatalog(operation.providerId).catch((error) => {
      console.warn(`[workbuddy] ${operation.providerId} 登录后目录刷新失败:`, safeError(error))
    })
  }

  /**
   * 从持久化凭据恢复账号身份（uid/domain/enterpriseId）。直接读 auth.json 文件：
   * AuthStorage 的 modify 在锁内同步写穿，登录成功事件触发时凭据已落盘。
   */
  private async readWorkBuddyAccount(providerId: string): Promise<WorkBuddyAccountInfo | undefined> {
    try {
      const raw = await readFile(join(this.deps.agentDir, 'auth.json'), 'utf8')
      const data = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>
      const credential = data[providerId]
      if (!credential || typeof credential !== 'object') return undefined
      return accountInfoFromCredential(credential as OAuthCredentials)
    } catch {
      return undefined
    }
  }

  /** 重注册 WorkBuddy 供应商：每次必传全量 config（validateExtensionProvider 校验裸入参）。 */
  private async registerWorkBuddyProvider(
    site: WorkBuddySite,
    models: ProviderModelConfig[]
  ): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    const account = await this.readWorkBuddyAccount(site.id)
    const config = buildWorkBuddyProviderConfig(site, models, account)
    this.modelRegistry.registerProvider(site.id, config as never)
    await this.modelRuntime.refresh({ allowNetwork: false, providers: [site.id] })
  }

  /**
   * 拉取 /v3/config 实时目录并重注册。strict 时把错误抛给调用方（手动刷新），
   * 否则静默回退到既有目录（启动/登录后的后台链路不阻断）。
   */
  private async refreshWorkBuddyCatalog(
    providerId: string,
    strict = false,
    pruneMissingPreferences = strict,
    deferActiveSessions = false
  ): Promise<void> {
    const site = workBuddySite(providerId)
    if (!site || !this.modelRegistry || !this.modelRuntime) return
    try {
      const raw = await readFile(join(this.deps.agentDir, 'auth.json'), 'utf8')
      const data = JSON.parse(raw.replace(/^\uFEFF/, '')) as Record<string, unknown>
      const credential = data[providerId] as OAuthCredentials | undefined
      if (!credential || credential.type !== 'oauth') {
        if (strict) throw new Error('该供应商尚未登录，无法拉取模型目录')
        return
      }
      // getAuth 触发 pi 的续期链路（锁内单次刷新），目录拉取用到的总是最新 access token
      await this.modelRuntime.getAuth(providerId).catch(() => undefined)
      const freshRaw = await readFile(join(this.deps.agentDir, 'auth.json'), 'utf8')
      const fresh = (JSON.parse(freshRaw.replace(/^\uFEFF/, '')) as Record<string, unknown>)[providerId] as
        | OAuthCredentials
        | undefined
      if (!fresh) {
        if (strict) throw new Error('读取登录凭据失败')
        return
      }
      const models = await fetchWorkBuddyCatalog(site, fresh)
      if (models.length === 0) {
        if (strict) throw new Error('模型目录为空')
        return
      }
      const signature = catalogSignature(models)
      const state = this.catalogRefresh.signatureFor(providerId)
      const unchanged = state.signature === signature
      const pruned = pruneMissingPreferences
        ? this.deps.catalog.pruneCatalogedKeys(providerId, new Set(models.map((model) => model.id)))
        : false
      state.signature = signature
      if (unchanged) {
        if (pruned) this.deps.onRuntimeChanged('refresh')
        return
      }
      await this.registerWorkBuddyProvider(site, models)
      this.deps.refreshActiveSessionModels(providerId, deferActiveSessions)
      await persistWorkBuddyCatalog(this.deps.agentDir, providerId, models).catch(() => undefined)
      this.deps.onRuntimeChanged('refresh')
    } catch (error) {
      // 目录拉取失败也要把身份头注册进去（登录后必需），用既有目录重注册
      const existing =
        (this.modelRuntime.getRegisteredProviderConfig(providerId)?.models as ProviderModelConfig[] | undefined) ?? []
      await this.registerWorkBuddyProvider(site, existing).catch(() => undefined)
      if (strict) throw error instanceof Error ? error : new Error(String(error))
    }
  }

  private async ensureWorkBuddyProviders(): Promise<void> {
    if (!this.modelRegistry || !this.modelRuntime) return
    for (const site of WORKBUDDY_SITES) {
      const registered = this.modelRuntime.getRegisteredProviderConfig(site.id)
      if (!registered) {
        // 冷启动回退持久化缓存；缓存为空即空目录——未登录不展示任何死模型
        const stored = await loadWorkBuddyStoredCatalog(this.deps.agentDir, site.id)
        await this.registerWorkBuddyProvider(site, stored)
      }
      // 已登录时后台拉实时目录；失败保持持久化缓存，不阻塞启动
      void this.refreshWorkBuddyCatalog(site.id).catch(() => undefined)
    }
  }

  public startProviderLogin(providerId: string, type: AgentAuthType): AgentAuthOperation {
    const operation = this.authController.start(providerId, type)
    this.deps.onRuntimeChanged('login')
    return operation
  }

  public respondProviderAuth(operationId: string, value: string): AgentAuthOperation {
    const operation = this.authController.respond(operationId, value)
    this.deps.onRuntimeChanged('login')
    return operation
  }

  public cancelProviderAuth(operationId: string): AgentAuthOperation {
    return this.authController.cancel(operationId)
  }

  public listAuthOperations(): AgentAuthOperation[] {
    return this.authController.list()
  }

  public async logoutProvider(providerId: string): Promise<AgentRuntimeSnapshot> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    await runtime.logout(providerId)
    // WorkBuddy 的身份头随凭据注入：登出后重注册去掉 X-User-Id/X-Domain/企业头
    const wbSite = workBuddySite(providerId)
    if (wbSite) {
      const models =
        (runtime.getRegisteredProviderConfig(providerId)?.models as ProviderModelConfig[] | undefined) ?? []
      await this.registerWorkBuddyProvider(wbSite, models)
    }
    await runtime.refresh({ allowNetwork: false, providers: [providerId] })
    this.deps.clearConnectivityResults(providerId)
    this.deps.onRuntimeChanged('logout')
    return this.deps.getRuntimeSnapshot()
  }

  public refreshProviderModels(
    providerId: string,
    options: { mode?: 'force' | 'stale'; syncRemoteCatalog?: boolean } = {}
  ): Promise<AgentRuntimeSnapshot> {
    return this.catalogRefresh.refresh(providerId, options)
  }

  private async performProviderModelsRefresh(
    providerId: string,
    runtime: ModelRuntime,
    pruneMissingPreferences: boolean,
    syncRemoteCatalog: boolean,
    deferActiveSessions: boolean
  ): Promise<AgentRuntimeSnapshot> {
    if (providerId === MAGPIE_PROVIDER.providerId) {
      const gateway = this.createMagpieGateway()
      const models = await gateway.fetchModels()
      if (models.length === 0) {
        throw new Error('刷新 magpie 模型失败：未获取到任何模型')
      }
      await this.applyGatewayCatalog(
        gateway,
        models,
        syncRemoteCatalog,
        pruneMissingPreferences,
        deferActiveSessions
      )
      return this.deps.catalog.getCatalogSnapshot()
    }
    if (workBuddySite(providerId)) {
      await this.refreshWorkBuddyCatalog(providerId, true, pruneMissingPreferences, deferActiveSessions)
      return this.deps.catalog.getCatalogSnapshot()
    }
    // User-defined gateways go through the same catalog flow as the built-in
    // magpie provider so /models results get enriched and persisted.
    const custom = this.listCustomGateways().find((item) => item.providerId === providerId)
    if (custom) {
      const gateway = this.createCustomGateway(custom)
      const models = await gateway.fetchModels()
      if (models.length === 0) {
        throw new Error(`刷新 ${providerId} 模型失败：未获取到任何模型`)
      }
      await this.applyGatewayCatalog(
        gateway,
        models,
        syncRemoteCatalog,
        pruneMissingPreferences,
        deferActiveSessions
      )
      return this.deps.catalog.getCatalogSnapshot()
    }
    const beforeSignature = catalogSignature(runtime.getModels(providerId))
    const result = await runtime.refresh({ allowNetwork: true, force: true, providers: [providerId] })
    const error = result.errors.get(providerId)
    if (error) throw new Error(`刷新 ${providerId} 模型失败：${safeError(error)}`)
    const afterModels = runtime.getModels(providerId)
    const pruned =
      pruneMissingPreferences &&
      // 内置供应商强制刷新成功后，目录同样视为权威。
      // 空目录不作为权威：未配置或被上游静默跳过的供应商不能据此清空用户偏好。
      afterModels.length > 0 &&
      this.deps.catalog.pruneCatalogedKeys(providerId, new Set(afterModels.map((m) => m.id)))
    if (catalogSignature(afterModels) !== beforeSignature) {
      this.deps.refreshActiveSessionModels(providerId, deferActiveSessions)
      this.deps.onRuntimeChanged('refresh')
    } else if (pruned) {
      this.deps.onRuntimeChanged('refresh')
    }
    return this.deps.catalog.getCatalogSnapshot()
  }

  public async getProviderQuotas(
    providerIds?: string[],
    force = false
  ): Promise<Record<string, AgentProviderQuota>> {
    const targets = this.buildQuotaTargets(providerIds)
    return this.quotaService.fetchAll(targets, { force })
  }

  public async refreshProviderQuota(
    providerId: string,
    force = true
  ): Promise<AgentProviderQuota | null> {
    const [target] = this.buildQuotaTargets([providerId])
    if (!target) return null
    return this.quotaService.fetchForProvider(target, { force })
  }

  private buildQuotaTargets(filterIds?: string[]): QuotaTargetProvider[] {
    const runtime = this.modelRuntime
    if (!runtime) return []
    const filter = filterIds ? new Set(filterIds) : null
    const customMap = new Map(this.listCustomGateways().map((c) => [c.providerId, c]))
    const disabledSet = this.deps.catalog.getDisabledProviderIds()
    const targets: QuotaTargetProvider[] = []

    for (const provider of runtime.getProviders()) {
      // Magpie is a local pass-through gateway: upstream account quotas are
      // managed inside the gateway itself, so there is nothing meaningful to query here.
      if (provider.id === MAGPIE_PROVIDER.providerId) continue
      // WorkBuddy 有专用额度通道（ProviderQuotaService.fetchWorkBuddyProviderQuota → /billing/meter/*），
      // 不再排除；它会命中 doFetch 的 oauth 分支，不会落入通用中继探测。
      if (filter && !filter.has(provider.id)) continue
      if (disabledSet.has(provider.id)) continue
      const status = runtime.getProviderAuthStatus(provider.id)
      const isCustom = customMap.has(provider.id)
      const configured =
        status.configured ||
        isCustom ||
        runtime.getModels(provider.id).length > 0
      const authType = status.configured
        ? runtime.isUsingOAuth(provider.id)
          ? 'oauth'
          : 'api_key'
        : undefined
      targets.push({
        id: provider.id,
        name: provider.name || provider.id,
        baseUrl: provider.baseUrl,
        configured,
        isCustom,
        isSubscription: Boolean(provider.auth.oauth?.isSubscription),
        authType,
        customSpec: customMap.get(provider.id)
      })
    }
    return targets
  }

  public async setProviderBaseUrl(providerId: string, baseUrl: string | null): Promise<AgentRuntimeSnapshot> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    const provider = runtime.getProvider(providerId)
    if (!provider) throw new Error(`供应商不存在：${providerId}`)

    const customList = this.listCustomGateways()
    const isCustom = customList.some((item) => item.providerId === providerId)
    const isMagpie = providerId === MAGPIE_PROVIDER.providerId
    const canEdit = isCustom || isMagpie || Boolean(provider.auth.apiKey)
    if (!canEdit) {
      throw new Error('该供应商不支持修改端点')
    }

    const trimmed = (baseUrl ?? '').trim().replace(/\/+$/, '')
    if (trimmed && !/^https?:\/\//i.test(trimmed)) {
      throw new Error('baseUrl 需要以 http:// 或 https:// 开头')
    }
    this.catalogRefresh.invalidate(providerId)

    if (isCustom) {
      const list = customList.map((item) =>
        item.providerId === providerId ? { ...item, baseUrl: trimmed || item.baseUrl } : item
      )
      this.deps.store.set(CUSTOM_GATEWAYS_STORE_KEY, list)
      const updated = list.find((item) => item.providerId === providerId)
      if (updated) {
        await this.registerCustomGateway(updated, { syncRemoteCatalog: false })
      }
    }

    if (isMagpie) {
      await this.writeProviderBaseUrlOverride(providerId, trimmed || null)
      this.magpieBaseUrl = trimmed || MAGPIE_PROVIDER.baseUrl
      await this.registerMagpieProvider()
    } else {
      await this.writeProviderBaseUrlOverride(providerId, trimmed || null)
    }
    this.quotaService.invalidate(providerId)
    this.deps.clearConnectivityResults(providerId)
    await runtime.refresh({ allowNetwork: false, force: true, providers: [providerId] })
    this.deps.refreshActiveSessionModels(providerId)
    this.deps.onRuntimeChanged('refresh')
    return this.deps.getRuntimeSnapshot()
  }

  private async readProviderBaseUrlOverride(providerId: string): Promise<string | null> {
    try {
      const raw = await readFile(join(this.deps.agentDir, 'models.json'), 'utf8')
      const parsed = JSON.parse(raw) as { providers?: Record<string, { baseUrl?: unknown }> }
      const baseUrl = parsed?.providers?.[providerId]?.baseUrl
      if (typeof baseUrl !== 'string') return null
      const trimmed = baseUrl.trim().replace(/\/+$/, '')
      return trimmed || null
    } catch {
      return null
    }
  }

  /**
   * Merge `{ providers: { [id]: { baseUrl } } }` into models.json. A null
   * baseUrl removes the override (and the provider block if it becomes
   * empty). Preserves every other provider/model entry untouched.
   */
  private async writeProviderBaseUrlOverride(providerId: string, baseUrl: string | null): Promise<void> {
    const path = join(this.deps.agentDir, 'models.json')
    let doc: { providers?: Record<string, Record<string, unknown>> } & Record<string, unknown> = {}
    try {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as typeof doc
      if (parsed && typeof parsed === 'object') doc = parsed
    } catch {
      doc = {}
    }
    const providers = { ...(doc.providers ?? {}) }
    const entry = { ...(providers[providerId] ?? {}) }
    if (baseUrl) entry.baseUrl = baseUrl
    else delete entry.baseUrl
    if (Object.keys(entry).length > 0) providers[providerId] = entry
    else delete providers[providerId]
    doc.providers = providers
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(doc, null, 2), 'utf8')
  }

  public async setCredential(
    providerId: string,
    cred: { type: 'api_key'; key: string; env?: string }
  ): Promise<void> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    const provider = runtime.getProvider(providerId)
    if (!provider) throw new Error(`供应商不存在：${providerId}`)
    if (!provider.auth.apiKey?.login) throw new Error(`${provider.name || providerId} 不支持 API Key 登录`)
    const key = cred.key.trim()
    if (!key) throw new Error('API Key 不能为空')

    // Direct key entry replaces the legacy interactive key dialog; clear any
    // abandoned auth flow for this provider so it stops showing as 认证中.
    this.authController.cancelActive(providerId)

    redactCredential(key)
    try {
      await runtime.login(providerId, 'api_key', {
        prompt: async () => key,
        notify: () => undefined
      })
      await runtime.refresh({ allowNetwork: false, providers: [providerId] })
    } catch (error) {
      throw new Error(safeError(error))
    }
    this.deps.clearConnectivityResults(providerId)
    this.deps.onRuntimeChanged('login')
  }

  public async deleteCredential(providerId: string): Promise<void> {
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    await runtime.logout(providerId)
    await runtime.refresh({ allowNetwork: false, providers: [providerId] })
    this.deps.clearConnectivityResults(providerId)
    this.deps.onRuntimeChanged('logout')
  }

}
