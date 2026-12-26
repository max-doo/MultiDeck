import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { AgentCustomGatewaySpec, AgentRuntimeSnapshot } from '../../../shared/types/agentRuntime'
import { MAGPIE_PROVIDER } from '../customGatewayProvider'

interface ProviderCatalogRefreshState {
  lastSuccessAt: number
  failureCount: number
  nextRetryAt: number
  signature?: string
  inFlight?: Promise<AgentRuntimeSnapshot>
}

function canonicalCatalogValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalCatalogValue)
  if (!value || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  const normalized: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    const entry = record[key]
    if (entry !== undefined && typeof entry !== 'function') {
      normalized[key] = canonicalCatalogValue(entry)
    }
  }
  return normalized
}

export function catalogSignature(models: readonly unknown[]): string {
  try {
    return JSON.stringify(canonicalCatalogValue(models))
  } catch {
    // 目录含不可序列化结构时退化为“始终视为已变化”，保留原有每次刷新的行为。
    return `unserializable:${Date.now()}`
  }
}

interface RefreshDeps {
  getRuntime: () => ModelRuntime | null
  listCustomGateways: () => AgentCustomGatewaySpec[]
  getMagpieBaseUrl: () => string
  getCatalogSnapshot: () => AgentRuntimeSnapshot
  performRefresh: (
    providerId: string,
    runtime: ModelRuntime,
    pruneMissingPreferences: boolean,
    syncRemoteCatalog: boolean,
    deferActiveSessions: boolean
  ) => Promise<AgentRuntimeSnapshot>
}

/** 按供应商合并并发请求，维护目录指纹、有效期与失败退避。 */
export class ProviderCatalogRefresh {
  private readonly states = new Map<string, ProviderCatalogRefreshState>()

  constructor(private readonly deps: RefreshDeps) {}

  public invalidate(providerId: string): void {
    this.states.delete(providerId)
  }

  // 网关只更新目录指纹，不能改写并发任务与退避计数。
  public signatureFor(providerId: string): Pick<ProviderCatalogRefreshState, 'signature'> {
    return this.stateFor(providerId)
  }

  private stateFor(providerId: string): ProviderCatalogRefreshState {
    let state = this.states.get(providerId)
    if (!state) {
      state = { lastSuccessAt: 0, failureCount: 0, nextRetryAt: 0 }
      this.states.set(providerId, state)
    }
    return state
  }

  public recordSuccess(providerId: string): void {
    const state = this.stateFor(providerId)
    state.lastSuccessAt = Date.now()
    state.failureCount = 0
    state.nextRetryAt = 0
  }

  private recordFailure(providerId: string): void {
    const state = this.stateFor(providerId)
    state.failureCount += 1
    const exponent = Math.min(Math.max(state.failureCount - 1, 0), 5)
    state.nextRetryAt = Date.now() + Math.min(30_000 * 2 ** exponent, 10 * 60_000)
  }

  private isLocalCatalogEndpoint(rawUrl: string | undefined): boolean {
    if (!rawUrl) return false
    try {
      const hostname = new URL(rawUrl).hostname.toLowerCase()
      return (
        hostname === 'localhost' ||
        hostname === '127.0.0.1' ||
        hostname === '::1' ||
        hostname === '[::1]' ||
        hostname.endsWith('.localhost')
      )
    } catch {
      return false
    }
  }

  private providerCatalogMaxAgeMs(providerId: string): number {
    const custom = this.deps.listCustomGateways().find((item) => item.providerId === providerId)
    const baseUrl =
      providerId === MAGPIE_PROVIDER.providerId
        ? this.deps.getMagpieBaseUrl()
        : custom?.baseUrl ?? this.deps.getRuntime()?.getProvider(providerId)?.baseUrl
    return this.isLocalCatalogEndpoint(baseUrl) ? 30_000 : 5 * 60_000
  }

  public async refresh(
    providerId: string,
    options: { mode?: 'force' | 'stale'; syncRemoteCatalog?: boolean } = {}
  ): Promise<AgentRuntimeSnapshot> {
    const runtime = this.deps.getRuntime()
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    let state = this.stateFor(providerId)
    if (state.inFlight) {
      if (options.mode === 'stale') return state.inFlight
      // 强制刷新不能被后台刷新降级：等在途请求收敛后重新读取状态再完整执行一次。
      await state.inFlight.catch(() => undefined)
      state = this.stateFor(providerId)
      if (state.inFlight) return state.inFlight
    }

    if (options.mode === 'stale') {
      // 自动刷新只覆盖网关目录（Magpie 与自定义网关）：它们是纯 /v1/models 拉取，
      // 不触发凭据续期。内置供应商与 WorkBuddy 的目录刷新会续期 OAuth 并同步远端
      // 元数据，只在用户明确刷新时执行。
      if (!this.isGatewayCatalogProvider(providerId)) return this.deps.getCatalogSnapshot()
      const now = Date.now()
      if (state.nextRetryAt > now) return this.deps.getCatalogSnapshot()
      if (
        state.lastSuccessAt > 0 &&
        now - state.lastSuccessAt < this.providerCatalogMaxAgeMs(providerId)
      ) {
        return this.deps.getCatalogSnapshot()
      }
    }

    const task = this.deps.performRefresh(
      providerId,
      runtime,
      options.mode !== 'stale',
      options.syncRemoteCatalog ?? options.mode !== 'stale',
      options.mode === 'stale'
    )
      .then((snapshot) => {
        // 供应商配置变更后，旧请求的结果不应刷新新目录的有效期。
        if (this.states.get(providerId) === state) this.recordSuccess(providerId)
        return snapshot
      })
      .catch((err: unknown) => {
        if (this.states.get(providerId) === state) this.recordFailure(providerId)
        throw err
      })
    state.inFlight = task
    const clearInFlight = (): void => {
      const current = this.states.get(providerId)
      if (current?.inFlight === task) current.inFlight = undefined
    }
    void task.then(clearInFlight, clearInFlight)
    return task
  }

  private isGatewayCatalogProvider(providerId: string): boolean {
    return (
      providerId === MAGPIE_PROVIDER.providerId ||
      this.deps.listCustomGateways().some((item) => item.providerId === providerId)
    )
  }
}
