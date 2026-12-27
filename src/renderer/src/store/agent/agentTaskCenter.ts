import { create } from 'zustand'
import type { AgentSessionSummary, AgentApprovalRequest } from '../../types/agent'

export interface ActiveAgentTask {
  id: string
  running: boolean
  startedAt?: number
  summary?: AgentSessionSummary
}
export interface AgentTaskRow {
  id: string
  title: string
  cwd?: string
  startedAt?: number
  state: 'running' | 'approval'
  pendingApprovalCount: number
}

/** Existing central dispatcher and listSessions snapshots are the only input sources. */
interface TaskState {
  entries: Record<string, ActiveAgentTask>
}
export const useGlobalAgentTaskStore = create<TaskState>(() => ({ entries: {} }))
let revision = 0
let latestSnapshot = 0
const lastEventById = new Map<string, number>()
export const beginAgentTaskSnapshot = (): number => ++revision
export function applyAgentTaskSnapshot(items: readonly AgentSessionSummary[], requestRevision: number): void {
  if (requestRevision < latestSnapshot) return
  latestSnapshot = requestRevision
  useGlobalAgentTaskStore.setState(({ entries }) => {
    const next: Record<string, ActiveAgentTask> = {}
    const byId = new Map(items.map(item => [item.id, item]))
    for (const item of items) {
      const had = entries[item.id]
      const newerEvent = (lastEventById.get(item.id) ?? 0) > requestRevision
      if (newerEvent) {
        if (had) next[item.id] = { ...had, summary: item, startedAt: had.startedAt ?? item.runStartedAt }
      } else if (item.isRunning) {
        next[item.id] = { id: item.id, running: true, summary: item, startedAt: item.runStartedAt ?? had?.startedAt }
      }
    }
    for (const task of Object.values(entries)) {
      if (!byId.has(task.id) && (lastEventById.get(task.id) ?? 0) > requestRevision) next[task.id] = task
    }
    // Event tombstones only needed for snapshots initiated before that event.
    for (const [id, rev] of lastEventById) if (rev <= requestRevision) lastEventById.delete(id)
    return { entries: next }
  })
}
export function applyAgentTaskRunningEvent(id: string, running: boolean, at = Date.now()): void {
  lastEventById.set(id, ++revision)
  useGlobalAgentTaskStore.setState(({ entries }) => {
    if (!running) {
      if (!entries[id]) return { entries }
      const next = { ...entries }
      delete next[id]
      return { entries: next }
    }
    if (entries[id]) return { entries }
    return { entries: { ...entries, [id]: { id, running: true, startedAt: at } } }
  })
}
export function updateAgentTaskTitle(id: string, name: string): void {
  useGlobalAgentTaskStore.setState(({ entries }) => {
    const task = entries[id]
    if (!task?.summary || !name.trim()) return { entries }
    return { entries: { ...entries, [id]: { ...task, summary: { ...task.summary, name, title: name } } } }
  })
}
/** All activity is session-scoped; worker approvals are already grouped by parent by the caller. */
export function buildAgentTaskRows(
  active: Readonly<Record<string, ActiveAgentTask>>,
  summaries: readonly AgentSessionSummary[],
  pending: ReadonlyMap<string, readonly AgentApprovalRequest[]>
): AgentTaskRow[] {
  const metadata = new Map(summaries.map(item => [item.id, item]))
  const ids = new Set([...Object.keys(active), ...pending.keys()])
  return [...ids].flatMap(id => {
    const live = active[id]
    const approvals = pending.get(id) ?? []
    if (!live?.running && approvals.length === 0) return []
    const info = live?.summary ?? metadata.get(id)
    return [{
      id,
      title: info?.name || info?.title || '新对话',
      cwd: info?.cwd,
      startedAt: live?.startedAt ?? info?.runStartedAt,
      state: approvals.length > 0 ? 'approval' as const : 'running' as const,
      pendingApprovalCount: approvals.length
    }]
  }).sort((a, b) => Number(b.state === 'approval') - Number(a.state === 'approval') ||
    (a.startedAt ?? Number.MAX_SAFE_INTEGER) - (b.startedAt ?? Number.MAX_SAFE_INTEGER) ||
    a.id.localeCompare(b.id))
}

export function formatAgentTaskElapsed(startedAt: number | undefined, now: number): string | null {
  if (!startedAt || !Number.isFinite(startedAt)) return null
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000))
  if (seconds < 60) return seconds + ' 秒'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + ' 分钟'
  return Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分钟'
}
