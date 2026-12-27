import { applyAgentTaskRunningEvent, updateAgentTaskTitle } from './agentTaskCenter'
import type { PiEventPayload } from './agentSessionTypes'
import type { AgentModelConnectivityResult } from '../../types/agent'
import type { WorkerChangedPayload, WorkerEventAttribution } from '../../../../shared/types/subagent'
import { approvalSessionIdOf, matchesApprovalSettle } from './agentApprovalHelpers'
import { getAgentApi } from './agentApi'
import { isQuotaEqual } from './agentMessageHelpers'
import {
  applyUnreadIds,
  registeredAgentSessionStores,
  routeSessionStores,
  useGlobalPendingApprovalsStore
} from './agentSessionRegistry'

// ---------------------------------------------------------------------------
// 单中央 Dispatcher：全局唯一一套 window.api.onAgent* 订阅，
// 按 sessionId（或审批请求关联实例 ID）精确派发到对应实例 store。
// ---------------------------------------------------------------------------
let agentDispatcherTeardown: (() => void) | null = null

export function ensureAgentDispatcher(): void {
  if (agentDispatcherTeardown) return
  const api = getAgentApi()
  const cleanups: Array<() => void> = []

  // 会话事件：按 sessionId 精确路由。事件处理内部本就有 currentSessionId 过滤，
  // 路由键来自归属簿记（替代旧版"每实例各自注册同一监听"的全量重复分发）。
  if (typeof api.onAgentEvent === 'function') {
    cleanups.push(
      api.onAgentEvent(({ sessionId, event }) => {
        // Worker 事件分流：归因字段存在的负载属于子会话活动，路由到父会话
        // 归属实例的 worker 切片，不进父会话自身消息流处理管道。
        const attribution = event as PiEventPayload & WorkerEventAttribution
        if (attribution && typeof attribution.workerId === 'string' && attribution.workerId) {
          for (const store of routeSessionStores(sessionId)) {
            store.getState().handleWorkerEvent(attribution.workerId, attribution)
          }
          return
        }
        const payload = event as PiEventPayload
        const targets = routeSessionStores(sessionId)
        for (const store of targets) {
          store.getState().handleAgentEvent(sessionId, payload)
        }
        // 多实例协同：仅同步其他面板实例的 sessions[].isRunning，不触碰其 runningSessionIds
        // （避免关闭副面板时 abortForClose 误杀其他面板正在跑的会话）。
        const runningDelta =
          payload.type === 'agent_start' || payload.type === 'auto_retry_start'
            ? true
            : (payload.type === 'agent_end' && !payload.willRetry) ||
                (payload.type === 'auto_retry_end' && payload.success === false) ||
                payload.type === 'agent_settled'
              ? false
              : null
        if (payload.type === 'session_info_changed' && typeof payload.name === 'string') updateAgentTaskTitle(sessionId, payload.name)
        if (runningDelta !== null) {
          applyAgentTaskRunningEvent(sessionId, runningDelta)
          const targetSet = new Set(targets)
          for (const store of registeredAgentSessionStores()) {
            if (targetSet.has(store)) continue
            const hasEntry = store.getState().sessions.some((item) => item.id === sessionId)
            if (!hasEntry) {
              if (runningDelta) void store.getState().fetchSessions()
              continue
            }
            store.setState((s) => {
              let changed = false
              const sessions = s.sessions.map((item) => {
                if (item.id !== sessionId || Boolean(item.isRunning) === runningDelta) return item
                changed = true
                return { ...item, isRunning: runningDelta }
              })
              return changed ? { ...s, sessions } : s
            })
          }
        }
      })
    )
  }

  // Worker 注册表变更广播：按 parentSessionId 路由到父会话归属实例。
  const apiWithWorker = api as unknown as {
    onAgentWorkerChanged?: (cb: (payload: WorkerChangedPayload) => void) => () => void
  }
  if (typeof apiWithWorker.onAgentWorkerChanged === 'function') {
    cleanups.push(
      apiWithWorker.onAgentWorkerChanged((payload) => {
        if (!payload || typeof payload.parentSessionId !== 'string') return
        for (const store of routeSessionStores(payload.parentSessionId)) {
          store.getState().handleWorkerChanged(payload)
        }
      })
    )
  }

  // 未读会话集合变更（主进程唯一权威）：把最新快照投影进所有实例的 sessions 列表，
  // 历史弹窗按 sessions[].unread 渲染蓝点；列表未载的会话不受影响（下次 fetchSessions 校正）。
  if (typeof api.onAgentUnreadChanged === 'function') {
    cleanups.push(
      api.onAgentUnreadChanged(({ ids }) => {
        applyUnreadIds(ids)
      })
    )
  }

  // 审批请求：写入全局镜像，并仅推送给当前正在查看该会话的面板实例（杜绝串台到新建空白态或其他对话）。
  if (typeof api.onAgentApprovalRequest === 'function') {
    cleanups.push(
      api.onAgentApprovalRequest((request) => {
        const routeKey = approvalSessionIdOf(request)
        useGlobalPendingApprovalsStore.getState().upsert(request)
        for (const store of registeredAgentSessionStores()) {
          if (store.getState().currentSessionId === routeKey) {
            store.getState().handleApprovalRequest(request)
          }
        }
      })
    )
  }

  // 审批收尾（resolved / timeout / cancelled）：同步清理全局镜像与所有实例副本。
  if (typeof api.onAgentApprovalSettled === 'function') {
    cleanups.push(
      api.onAgentApprovalSettled((event) => {
        useGlobalPendingApprovalsStore.getState().settle(event)
        for (const store of registeredAgentSessionStores()) {
          store.setState((s) => {
            if (s.pendingApprovals.length === 0) return s
            const next = s.pendingApprovals.filter((r) => !matchesApprovalSettle(r, event))
            return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
          })
        }
      })
    )
  }

  // 将写入等待状态路由到发出调用的会话所属实例。
  if (typeof api.onAgentWorkspaceLease === 'function') {
    cleanups.push(
      api.onAgentWorkspaceLease((payload) => {
        for (const store of routeSessionStores(payload.sessionId)) {
          store.getState().handleWorkspaceLease(payload)
        }
      })
    )
  }

  // 会话状态：归属路由 + 自过滤（旧逻辑同款 currentSessionId 校验）。
  if (typeof api.onAgentSessionStatus === 'function') {
    cleanups.push(
      api.onAgentSessionStatus(({ sessionId, status }) => {
        for (const store of routeSessionStores(sessionId)) {
          const state = store.getState()
          if (state.currentSessionId === sessionId) {
            store.setState({
              sessionStatus: status,
              isCompacting: status?.compaction?.isCompacting ?? false,
              ...(status?.active
                ? {
                    activeModel: status.active.modelId,
                    activeProvider: status.active.providerId
                  }
                : {})
            })
            if (status?.modelFallback) state.showModelFallbackNotice(status.modelFallback)
          }
        }
      })
    )
  }

  // 以下为真正的全局事件（供应商鉴权/运行时/额度），广播到全部实例保持同步。
  if (typeof api.onAgentProviderAuthChanged === 'function') {
    cleanups.push(
      api.onAgentProviderAuthChanged(({ operation }) => {
        for (const store of registeredAgentSessionStores()) {
          store.setState((s) => ({
            authOperations: { ...s.authOperations, [operation.id]: operation }
          }))
          if (operation.status === 'success') {
            void store.getState().fetchSnapshot()
          }
        }
      })
    )
  }

  if (typeof api.onAgentRuntimeChanged === 'function') {
    cleanups.push(
      api.onAgentRuntimeChanged(() => {
        for (const store of registeredAgentSessionStores()) {
          void store.getState().fetchSnapshot()
        }
      })
    )
  }

  if (typeof api.onAgentProviderQuotaUpdated === 'function') {
    cleanups.push(
      api.onAgentProviderQuotaUpdated(({ quota }) => {
        for (const store of registeredAgentSessionStores()) {
          if (isQuotaEqual(store.getState().providerQuotas[quota.providerId], quota)) continue
          store.setState((s) => ({
            providerQuotas: { ...s.providerQuotas, [quota.providerId]: quota }
          }))
        }
      })
    )
  }

  if (typeof api.onAgentModelConnectivityUpdated === 'function') {
    cleanups.push(
      api.onAgentModelConnectivityUpdated((event) => {
        for (const store of registeredAgentSessionStores()) {
          if (event.kind === 'item') {
            store.setState((s) => {
              const nextResults = { ...s.modelConnectivity }
              if (event.result) nextResults[event.key] = event.result
              else delete nextResults[event.key]
              return {
                modelConnectivity: nextResults,
                connectivityRun: event.activeRun
              }
            })
          } else if (event.kind === 'run') {
            store.setState({ connectivityRun: event.activeRun })
          } else if (event.kind === 'cleared') {
            store.setState((s) => {
              if (!event.providerId) {
                return { modelConnectivity: {}, connectivityRun: null }
              }
              const prefix = `${event.providerId}:`
              const nextResults: Record<string, AgentModelConnectivityResult> = {}
              for (const [k, v] of Object.entries(s.modelConnectivity)) {
                if (!k.startsWith(prefix)) nextResults[k] = v
              }
              return { modelConnectivity: nextResults }
            })
          }
        }
      })
    )
  }

  agentDispatcherTeardown = () => {
    for (const cleanup of cleanups) cleanup()
  }
}
