import { applyAgentTaskRunningEvent, updateAgentTaskTitle } from './agentTaskCenter'
import { create } from 'zustand'
import type { StoreApi } from 'zustand'
import type { AgentInstanceKey, AgentSessionState, AgentSessionStoreInitOptions } from './agentSessionTypes'
import type { AgentApprovalRequest, AgentApprovalSettledEvent } from '../../types/agent'
import {
  approvalSessionIdOf,
  matchesApprovalSettle,
  normalizeApprovalList,
  upsertApprovalRequest
} from './agentApprovalHelpers'
import { getAgentApi } from './agentApi'
import { clearSnapshotUsage } from './agentMessageHelpers'

type AgentMutationEvent =
  | { kind: 'sessions-changed' }
  | { kind: 'session-deleted'; sessionId: string }
  | { kind: 'session-renamed'; sessionId: string; title: string; name: string }
  | { kind: 'session-pinned'; sessionId: string; pinned: boolean }
  | { kind: 'approval-resolved'; requestId: string; sessionId?: string }
  /** workerId 归因：worker abort/终结时只清该 worker 的审批卡——
      worker 审批的 sessionId 是父会话 id，按会话过滤会误伤父会话自身待审批。 */
  | { kind: 'approvals-cancelled'; sessionId?: string; workerId?: string }
  | { kind: 'providers-changed' }
  | { kind: 'config-changed' }

const agentMutationListeners = new Set<(event: AgentMutationEvent) => void>()

/**
 * 跨实例失效广播：会话列表/审批/供应商等全局数据在各实例 store 中各自缓存，
 * 任一实例的写操作需要让其他实例刷新或修正自己的副本，否则删除、改名等
 * 操作在对侧栏永远不可见。事件同时回放到发起方（处理均幂等，属无害冗余）。
 */
export function emitAgentMutation(event: AgentMutationEvent): void {
  if (event.kind === 'session-deleted') applyAgentTaskRunningEvent(event.sessionId, false)
  if (event.kind === 'session-renamed') updateAgentTaskTitle(event.sessionId, event.name)
  for (const listener of agentMutationListeners) listener(event)
}

const agentSessionStores = new Map<AgentInstanceKey, StoreApi<AgentSessionState>>()

/** 保持 Map.values 的实时迭代语义（例如一个实例在广播时被销毁）。 */
export function registeredAgentSessionStores(): IterableIterator<StoreApi<AgentSessionState>> {
  return agentSessionStores.values()
}

interface GlobalPendingApprovalsState {
  items: AgentApprovalRequest[]
  replaceAll: (requests: AgentApprovalRequest[]) => void
  upsert: (request: AgentApprovalRequest) => void
  mergeForSession: (sessionId: string, requests: AgentApprovalRequest[]) => void
  settle: (event: Pick<AgentApprovalSettledEvent, 'requestId' | 'sessionId' | 'workerId'>) => void
}

/** 全局跨会话待审批镜像：驱动「后台待确认」横幅与历史会话列表第 4 状态。 */
export const useGlobalPendingApprovalsStore = create<GlobalPendingApprovalsState>((set) => ({
  items: [],
  replaceAll: (requests) => set({ items: normalizeApprovalList(requests) }),
  upsert: (request) =>
    set((s) => ({ items: normalizeApprovalList(upsertApprovalRequest(s.items, request)) })),
  mergeForSession: (sessionId, requests) =>
    set((s) => {
      const others = s.items.filter((r) => approvalSessionIdOf(r) !== sessionId)
      return { items: normalizeApprovalList([...others, ...requests]) }
    }),
  settle: (event) =>
    set((s) => {
      if (s.items.length === 0) return s
      const next = s.items.filter((r) => !matchesApprovalSettle(r, event))
      return next.length === s.items.length ? s : { items: next }
    })
}))

export async function refreshGlobalPendingApprovals(): Promise<void> {
  const api = getAgentApi()
  if (typeof api.agentGetPendingApprovals !== 'function') return
  try {
    const res = await api.agentGetPendingApprovals()
    if (!res.success || !Array.isArray(res.data)) return
    useGlobalPendingApprovalsStore.getState().replaceAll(res.data)
    const all = useGlobalPendingApprovalsStore.getState().items
    for (const store of agentSessionStores.values()) {
      const curId = store.getState().currentSessionId
      if (!curId) continue
      const matching = all.filter((r) => approvalSessionIdOf(r) === curId)
      store.setState((s) => {
        if (
          s.pendingApprovals.length === matching.length &&
          s.pendingApprovals.every((r, idx) => r.requestId === matching[idx]?.requestId)
        ) {
          return s
        }
        return { pendingApprovals: matching }
      })
    }
  } catch {
    // best-effort
  }
}

// ---------------------------------------------------------------------------
// sessionId → 实例归属簿记与中央 Dispatcher
// ---------------------------------------------------------------------------

/**
 * sessionId → 归属实例键。createSession/resumeSession/setSessionId 时登记；
 * 是审批请求、会话事件、写锁提示「精确派发到唯一实例」的路由依据。
 */
const sessionOwnership = new Map<string, AgentInstanceKey>()

export function sessionOwnerKey(sessionId: string): AgentInstanceKey | undefined {
  return sessionOwnership.get(sessionId)
}

/**
 * 未读会话 id 的最新权威快照（主进程 unread-changed 广播驱动，fetchSessions 校正）。
 * 蓝点数据不进实例 state——它是全局单例事实，实例只消费 sessions[].unread 投影。
 */
let latestUnreadIds = new Set<string>()

/**
 * 渲染层已回报「已读」的会话 id → 回报时刻。
 * fetchSessions 的在途旧快照（未读列表取自回报之前）会把已清除的未读复活，
 * 且主进程 clearUnread 对已清空的 id 早退、不再广播纠正——应用快照时按
 * 「回报时刻 >= 请求发起时刻」丢弃这些 id。
 */
const viewedReportedAt = new Map<string, number>()

/** viewedReportedAt 的保留窗口：超过此时长的记录不再影响任何在途快照。 */
const VIEWED_REPORT_TTL_MS = 5 * 60 * 1000

function pruneViewedReportedAt(now: number): void {
  for (const [id, at] of viewedReportedAt) {
    if (now - at > VIEWED_REPORT_TTL_MS) viewedReportedAt.delete(id)
  }
}

/** 主进程 conservative 标记后的渲染层回报：会话正在本窗口前台被查看时清除未读。 */
export function reportSessionViewed(sessionId: string): void {
  const api = getAgentApi()
  const now = Date.now()
  pruneViewedReportedAt(now)
  // 渲染层尚不知道该会话未读（无广播、无投影）时无事可做：既不记回报时刻，
  // 也不发 IPC——记了会让后续快照里真实存在的未读被误判为在途旧数据而丢弃。
  const knownUnread =
    latestUnreadIds.has(sessionId) ||
    [...agentSessionStores.values()].some((store) =>
      store.getState().sessions.some((item) => item.id === sessionId && item.unread)
    )
  if (!knownUnread) return
  viewedReportedAt.set(sessionId, now)
  latestUnreadIds = new Set([...latestUnreadIds].filter((id) => id !== sessionId))
  // 立即清掉所有实例的投影：主进程对已清空的 id 早退且不再广播，
  // 只改 latestUnreadIds 的话残留的 sessions[].unread 会让蓝点挂到下一次快照。
  for (const store of agentSessionStores.values()) {
    store.setState((s) => {
      if (!s.sessions.some((item) => item.id === sessionId && item.unread)) return s
      return {
        ...s,
        sessions: s.sessions.map((item) => (item.id === sessionId ? { ...item, unread: false } : item))
      }
    })
  }
  void api.agentClearUnreadSession?.(sessionId).catch(() => undefined)
}

export function noteSessionOwnership(sessionId: string | null | undefined, instanceKey: AgentInstanceKey): void {
  if (!sessionId) return
  sessionOwnership.set(sessionId, instanceKey)
}

/**
 * 路由某个 sessionId 的目标实例集合：
 * 1. 归属表登记的实例优先（多实例理论上不共享同一 session，归属即唯一收件人）；
 * 2. 归属缺失时回退「当前正在查看/运行该会话」的实例；
 * 3. 完全没有线索时广播全部实例（幂等处理器过滤，保证绝不丢审批）。
 */
export function routeSessionStores(sessionId: string): Array<StoreApi<AgentSessionState>> {
  const ownerKey = sessionOwnership.get(sessionId)
  const owner = ownerKey ? agentSessionStores.get(ownerKey) : undefined
  if (owner) return [owner]
  const viewing: Array<StoreApi<AgentSessionState>> = []
  for (const store of agentSessionStores.values()) {
    const s = store.getState()
    if (s.currentSessionId === sessionId || s.runningSessionIds.has(sessionId)) {
      viewing.push(store)
    }
  }
  if (viewing.length > 0) return viewing
  return [...agentSessionStores.values()]
}

/**
 * pin 协调：当前会话变更时 pin 新会话、unpin 旧会话。
 * 跨实例防护——同一片会话可能被另一挂载中的面板持有，
 * unpin 前必须确认没有其他 pinSessions 实例正以其为当前会话。
 */
export function reconcilePinnedSessions(
  instanceKey: AgentInstanceKey,
  nextSessionId: string | null,
  prevSessionId: string | null
): void {
  const store = agentSessionStores.get(instanceKey)
  if (!store || !store.getState().pinSessions) return
  const api = getAgentApi()
  if (prevSessionId && prevSessionId !== nextSessionId) {
    let pinnedElsewhere = false
    for (const [key, other] of agentSessionStores) {
      if (key === instanceKey) continue
      const s = other.getState()
      if (s.pinSessions && s.currentSessionId === prevSessionId) {
        pinnedElsewhere = true
        break
      }
    }
    if (!pinnedElsewhere) {
      void api.agentPinSession?.(prevSessionId, false).catch(() => undefined)
    }
  }
  if (nextSessionId) {
    void api.agentPinSession?.(nextSessionId, true).catch(() => undefined)
  }
}

function wireInstanceMutationHandlers(store: StoreApi<AgentSessionState>): () => void {
  const listener = (event: AgentMutationEvent): void => {
    const { getState, setState } = store
    switch (event.kind) {
      case 'sessions-changed':
        void getState().fetchSessions()
        break
      case 'session-deleted': {
        sessionOwnership.delete(event.sessionId)
        const s = getState()
        setState({
          sessions: s.sessions.filter((item) => item.id !== event.sessionId),
          ...(s.forkOrigin?.parentSessionId === event.sessionId
            ? { forkOrigin: { ...s.forkOrigin, parentExists: false } }
            : {}),
          ...(s.currentSessionId === event.sessionId
            ? {
                currentSessionId: null,
                messages: [],
                isRunning: false,
                pendingApprovals: [],
                fileChangesRecord: null,
                forkOrigin: null,
                sessionStatus: null,
                isCompacting: false,
                snapshot: clearSnapshotUsage(s.snapshot)
              }
            : {})
        })
        void getState().fetchSessions()
        break
      }
      case 'session-renamed':
        setState((s) => ({
          sessions: s.sessions.map((item) => {
            if (item.id === event.sessionId) return { ...item, title: event.title, name: event.name }
            if (item.parentSessionId === event.sessionId) return { ...item, parentSessionTitle: event.title }
            return item
          }),
          forkOrigin:
            s.forkOrigin?.parentSessionId === event.sessionId
              ? { ...s.forkOrigin, parentSessionTitle: event.title }
              : s.forkOrigin
        }))
        break
      case 'session-pinned':
        setState((s) => ({
          sessions: s.sessions.map((item) =>
            item.id === event.sessionId ? { ...item, pinned: event.pinned } : item
          )
        }))
        break
      case 'approval-resolved':
        setState((s) => {
          // 携带 sessionId 时按会话精确过滤——避免某实例处理自己会话的审批后，
          // 无关实例里残留的同 requestId 卡片无法收敛（requestId 全局唯一，
          // 但跨会话的 cancelled 广播绝不能误伤其他会话的待审批）。
          const next = s.pendingApprovals.filter((r) => {
            if (r.requestId === event.requestId) return false
            return true
          })
          return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
        })
        break
      case 'approvals-cancelled':
        setState((s) => {
          if (s.pendingApprovals.length === 0) return s
          // worker 归因清理：只按 workerId 精确过滤，绝不碰父会话自身的待审批。
          if (event.workerId) {
            const next = s.pendingApprovals.filter((r) => r.workerId !== event.workerId)
            return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
          }
          // 修复旧版全局清空：带 sessionId 时只清该会话的审批卡，
          // 其他实例/其他会话的待审批不受影响。
          if (event.sessionId) {
            const next = s.pendingApprovals.filter((r) => r.sessionId !== event.sessionId)
            return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
          }
          return { pendingApprovals: [] }
        })
        break
      case 'providers-changed':
        void getState().fetchProviders()
        void getState().fetchSnapshot()
        break
      case 'config-changed':
        void getState().fetchConfig()
        break
    }
  }
  agentMutationListeners.add(listener)
  return () => {
    agentMutationListeners.delete(listener)
  }
}

/** 实例注销簿记：dispose 时反注册 mutation 监听，防止泄漏。 */
const instanceMutationDisposers = new Map<AgentInstanceKey, () => void>()

/** 按实例键（旧侧边栏 'ai'/'ai2' 或自由工作台 paneId）获取独立的 Agent 会话 store。 */
export function getOrCreateAgentSessionStore(
  instanceKey: AgentInstanceKey,
  initOptions: AgentSessionStoreInitOptions | undefined,
  createStore: (instanceKey: AgentInstanceKey, initOptions?: AgentSessionStoreInitOptions) => StoreApi<AgentSessionState>
): StoreApi<AgentSessionState> {
  let store = agentSessionStores.get(instanceKey)
  if (!store) {
    store = createStore(instanceKey, initOptions)
    instanceMutationDisposers.set(instanceKey, wireInstanceMutationHandlers(store))
    agentSessionStores.set(instanceKey, store)
  } else if (initOptions?.pinSessions === true && !store.getState().pinSessions) {
    // 合并语义：实例可能由伴读注入等非面板路径先行创建（不带 initOptions，pinSessions=false），
    // 面板挂载时命中已存实例直接返回会导致 pin 语义永久丢失——其会话可被主进程
    // 空闲淘汰，运行中的长任务被 evict 后 UI 表现为会话静默死掉。
    // pinSessions 为运行时读取（创建/恢复会话时取 get().pinSessions），后置补写即时生效；
    // 已有当前会话立即补 pin（不 unpin 反向降级：面板卸载路径有自己的 unpin 通道）。
    store.setState({ pinSessions: true })
    const currentId = store.getState().currentSessionId
    if (currentId) {
      reconcilePinnedSessions(instanceKey, currentId, null)
    }
  }
  return store
}

/**
 * 关窗销毁：unpin 当前会话、清理 sessionId 归属、摘除 mutation 监听并移出实例池。
 * 之后同名 paneId 再 getAgentSessionStore 会获得全新干净实例。
 * 旧侧边栏实例（'ai'/'ai2'）常驻不销毁——调用方不得在侧边栏卸载路径调用本函数。
 */
export function disposeAgentSessionStore(instanceKey: AgentInstanceKey): void {
  const store = agentSessionStores.get(instanceKey)
  if (!store) return
  const state = store.getState()
  if (state.pinSessions && state.currentSessionId) {
    reconcilePinnedSessions(instanceKey, null, state.currentSessionId)
  }
  for (const [sessionId, owner] of sessionOwnership) {
    if (owner === instanceKey) sessionOwnership.delete(sessionId)
  }
  instanceMutationDisposers.get(instanceKey)?.()
  instanceMutationDisposers.delete(instanceKey)
  agentSessionStores.delete(instanceKey)
}

/** 校正 fetchSessions 在途未读快照，防止已读回报后旧蓝点复活。 */
export function reconcileUnreadSnapshot(rawUnread: Set<string>, requestedAt: number): Set<string> {
  // 在途旧快照校正：未读列表取自请求发起时刻，而请求在途期间渲染层可能
  // 已回报某会话「已读」（主进程 clearUnread 对已清空的 id 早退、不再广播
  // 纠正），这类 id 不得被旧快照复活。
  const unread = new Set(
    [...rawUnread].filter((id) => {
      const reportedAt = viewedReportedAt.get(id)
      return reportedAt === undefined || reportedAt < requestedAt
    })
  )
  latestUnreadIds = unread
  return unread
}

/** 主进程广播未读快照并即时更新所有已注册实例的投影。 */
export function applyUnreadIds(ids: string[]): void {
  latestUnreadIds = new Set(ids)
  for (const store of agentSessionStores.values()) {
    store.setState((s) => {
      if (s.sessions.length === 0) return s
      let changed = false
      const sessions = s.sessions.map((item) => {
        const unread = latestUnreadIds.has(item.id)
        if (Boolean(item.unread) === unread) return item
        changed = true
        return { ...item, unread }
      })
      return changed ? { ...s, sessions } : s
    })
  }
}
