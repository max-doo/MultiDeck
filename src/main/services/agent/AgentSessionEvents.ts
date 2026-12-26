import { mkdir, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import type { WebContents } from 'electron'
import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import type { WorkerMeta } from '../../../shared/types/subagent'
import type { AgentSessionStatus } from '../../../shared/types/agentRuntime'
import { buildQueueEventPayload, sanitizeUserMessageForLiveDisplay, type QueueDisplayState } from './sessionMessages'

type LocalAgentEvent =
  | {
      type: 'queue_cleared'
      texts: string[]
      /** 与 texts 按位对应的图片附件（内核队列不保留图片，由影子队列找回）。 */
      images?: Array<Array<{ data: string; mimeType: string }> | undefined>
    }
  | {
      type: 'queue_update'
      steering: readonly string[]
      followUp: readonly string[]
      reason?: 'cancelled'
    }

const STATUS_EVENTS = new Set([
  'message_end',
  'agent_end',
  'agent_settled',
  'compaction_start',
  'compaction_end',
  'thinking_level_changed',
  'model_select'
])

const MESSAGE_UPDATE_THROTTLE_MS = 36

interface WorkerRouting {
  emitSessionId: string
  attribution: { workerId: string; workerSessionId: string; workerMeta: WorkerMeta }
}

interface EventDeps {
  sessionsDir: string
  getWebContents: () => Pick<WebContents, 'isDestroyed' | 'send'> | null
  getSessionStatus: (id: string) => AgentSessionStatus | null
  getQueue: (id: string) => QueueDisplayState | undefined
}

/** 主进程事件出口。流式更新按实际会话节流，发送时再归到父会话。 */
export class AgentSessionEvents {
  private pendingMessageUpdates = new Map<
    string,
    {
      event: AgentSessionEvent | LocalAgentEvent
      timer: ReturnType<typeof setTimeout>
      routing?: WorkerRouting
    }
  >()

  constructor(private readonly deps: EventDeps) {}

  public dispose(): void {
    for (const timer of this.pendingMessageUpdates.values()) {
      clearTimeout(timer.timer)
    }
    this.pendingMessageUpdates.clear()
  }

  /** Worker 事件的路由参数：emit 顶层 sessionId 用父会话 id（渲染层路由键），
   *  归因字段并入 event 对象（渲染层 dispatcher 据此分流到 worker 切片）。 */
  private emitEventImmediate(
    sessionId: string,
    event: AgentSessionEvent | LocalAgentEvent,
    routing?: WorkerRouting
  ): void {
    const wc = this.deps.getWebContents()
    if (wc && !wc.isDestroyed()) {
      const emitSessionId = routing?.emitSessionId ?? sessionId
      const wireEvent = routing
        ? ({ ...(event as object), ...routing.attribution } as unknown as AgentSessionEvent | LocalAgentEvent)
        : event
      wc.send('agent:event', { sessionId: emitSessionId, event: wireEvent })
      // worker 事件不触发父会话的 session-status 推送——状态语义属于会话本体，
      // worker 的状态由 worker-changed 通道承担。
      if (!routing && typeof event.type === 'string' && STATUS_EVENTS.has(event.type)) {
        if (event.type === 'compaction_end') {
          setImmediate(() => {
            const currentWc = this.deps.getWebContents()
            if (!currentWc || currentWc.isDestroyed()) return
            const status = this.deps.getSessionStatus(sessionId)
            if (status) {
              currentWc.send('agent:session-status', { sessionId, status })
            }
          })
        } else {
          const status = this.deps.getSessionStatus(sessionId)
          if (status) {
            wc.send('agent:session-status', { sessionId, status })
          }
        }
      }
    }
  }

  private flushPendingMessageUpdate(sessionId: string): void {
    const pending = this.pendingMessageUpdates.get(sessionId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingMessageUpdates.delete(sessionId)
    this.emitEventImmediate(sessionId, pending.event, pending.routing)
  }

  public clearPendingMessageUpdate(sessionId: string): void {
    const pending = this.pendingMessageUpdates.get(sessionId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingMessageUpdates.delete(sessionId)
  }

  public forward(
    sessionId: string,
    event: AgentSessionEvent | LocalAgentEvent,
    routing?: WorkerRouting
  ): void {
    this.writeEventTimeline(sessionId, event)
    if (event.type === 'queue_update') {
      const active = this.deps.getQueue(sessionId)
      if (active?.suppressQueueUpdates) return
      const qEvent = event as AgentSessionEvent & { steering?: string[]; followUp?: string[] }
      const steeringArr = qEvent.steering ?? []
      const followUpArr = qEvent.followUp ?? []
      // 影子队列对齐：内核数组缩短 = 头部被投递（drain 总是取队首）。
      // 长度不一致时以内核为准收敛，宁可丢影子也不让图片错配到别的消息上。
      if (active) {
        if (active.queuedShadowSteer && active.queuedShadowSteer.length > steeringArr.length) {
          active.queuedShadowSteer = active.queuedShadowSteer.slice(active.queuedShadowSteer.length - steeringArr.length)
        }
        if (active.queuedShadowFollowUp && active.queuedShadowFollowUp.length > followUpArr.length) {
          active.queuedShadowFollowUp = active.queuedShadowFollowUp.slice(active.queuedShadowFollowUp.length - followUpArr.length)
        }
      }
      const sanitized = {
        ...qEvent,
        ...buildQueueEventPayload(active, steeringArr, followUpArr)
      }
      this.flushPendingMessageUpdate(sessionId)
      this.emitEventImmediate(sessionId, sanitized as AgentSessionEvent, routing)
      return
    }
    if (event.type === 'message_start') {
      const msg = (event as { message?: { role?: string } }).message
      if (msg?.role === 'user') {
        const active = this.deps.getQueue(sessionId)
        const sanitizedEvent = {
          ...event,
          message: sanitizeUserMessageForLiveDisplay(active, msg)
        }
        this.flushPendingMessageUpdate(sessionId)
        this.emitEventImmediate(sessionId, sanitizedEvent as AgentSessionEvent, routing)
        return
      }
    }
    if (event.type === 'message_update') {
      const existing = this.pendingMessageUpdates.get(sessionId)
      if (existing) {
        existing.event = event
        return
      }
      const buffered = {
        event,
        routing,
        timer: setTimeout(() => {
          const current = this.pendingMessageUpdates.get(sessionId)
          if (current !== buffered) return
          this.pendingMessageUpdates.delete(sessionId)
          this.emitEventImmediate(sessionId, buffered.event, buffered.routing)
        }, MESSAGE_UPDATE_THROTTLE_MS)
      }
      this.pendingMessageUpdates.set(sessionId, buffered)
      return
    }

    this.flushPendingMessageUpdate(sessionId)
    this.emitEventImmediate(sessionId, event, routing)
  }

  /**
   * 事件时间线诊断日志：仅在 MM_AGENT_EVENTLOG=1 时启用，追加写入
   * sessionsDir/<sessionId>/event-timeline.jsonl。用于排查"工具运行中 UI
   * 却显示成功/停止闪烁"这类 message_end 时序与内容形态问题——重点记录
   * assistant message_end 是否携带 toolCall、以及 tool 事件的相对顺序。
   */
  private writeEventTimeline(sessionId: string, event: AgentSessionEvent | LocalAgentEvent): void {
    if (process.env.MM_AGENT_EVENTLOG !== '1') return
    if (event.type === 'message_update') return
    const entry: Record<string, unknown> = {
      t: Date.now(),
      type: event.type
    }
    const msg = (event as { message?: { role?: string; content?: unknown } }).message
    if (msg?.role) {
      entry.role = msg.role
      if (Array.isArray(msg.content)) {
        entry.parts = (msg.content as Array<{ type?: string; id?: string; name?: string }>).map((p) =>
          p?.type === 'toolCall' ? `toolCall:${p.name}:${p.id ? 'id' : 'noid'}` : String(p?.type)
        )
      }
    }
    const toolName = (event as { toolName?: string }).toolName
    if (toolName) entry.tool = toolName
    if ((event as { isError?: boolean }).isError !== undefined) entry.isError = Boolean((event as { isError?: boolean }).isError)
    const line = JSON.stringify(entry) + '\n'
    const filePath = join(this.deps.sessionsDir, sessionId, 'event-timeline.jsonl')
    void mkdir(dirname(filePath), { recursive: true })
      .then(() => writeFile(filePath, line, { flag: 'a' }))
      .catch(() => undefined)
  }
}
