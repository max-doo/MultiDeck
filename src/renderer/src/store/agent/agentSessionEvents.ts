import type { StoreApi } from 'zustand'
import type { AgentSessionState, PiCompactionEventResult } from './agentSessionTypes'
import type { AgentMessage, AgentQueuedMessage, PiContentPart } from '../../types/agent'
import {
  convertPiContentParts,
  describeAgentError,
  hasUnresolvedToolCalls
} from '../../components/workbench/agent/piMessageConvert'
import {
  finalizeActiveAssistant,
  findActiveAssistantIndex,
  mergeMessageParts,
  toQueuedImages,
  updateActiveAssistantMessage,
  updateLastAssistantMessage
} from './agentMessageHelpers'
import { reconcileReferencedConversations } from './agentRecallHelpers'

/** 按会话消费运行态、队列与消息事件，保留实例自己的队列簿记。 */
export function createAgentEventHandler(
  set: StoreApi<AgentSessionState>['setState'],
  get: StoreApi<AgentSessionState>['getState'],
  pendingDrainedDeliveries: Map<string, number>,
  inFlightQueuedPromptCount: Map<string, number>
): AgentSessionState['handleAgentEvent'] {
  return (sessionId, event) => {
    const currentSessionId = get().currentSessionId

    switch (event.type) {
      case 'session_info_changed': {
        // pi 在 setSessionName 后广播；保持历史列表标题与会话名一致。
        const name = typeof event.name === 'string' ? event.name.trim() : ''
        if (!name) return
        const title = name.slice(0, 48)
        set((s) => ({
          sessions: s.sessions.map((item) =>
            item.id === sessionId ? { ...item, title, name } : item
          )
        }))
        return
      }
      case 'agent_start': {
        const hadSessionInList = get().sessions.some((item) => item.id === sessionId)
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.add(sessionId)
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? true : s.isRunning,
            retryingBySession: retrying,
            // 历史菜单的 isRunning 标注随事件即时更新，不依赖下一次 fetchSessions。
            sessions: s.sessions.some((item) => item.id === sessionId)
              ? s.sessions.map((item) =>
                  item.id === sessionId ? { ...item, isRunning: true } : item
                )
              : s.sessions
          }
        })
        if (!hadSessionInList) {
          void get().fetchSessions()
        }
        return
      }
      case 'agent_end': {
        if (event.willRetry) {
          void get().fetchSessions()
          return
        }
        pendingDrainedDeliveries.delete(sessionId)
        const hasInFlightPrompt = (inFlightQueuedPromptCount.get(sessionId) ?? 0) > 0
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          // 用户 query → 整轮 run 结束的耗时，记到最后一条 assistant 消息上
          let turnDurationMs: number | undefined
          if (sessionId === currentSessionId) {
            for (let i = s.messages.length - 1; i >= 0; i--) {
              const m = s.messages[i]
              if (m.role === 'user' && m.timestamp) {
                turnDurationMs = Date.now() - m.timestamp
                break
              }
            }
          }
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? false : s.isRunning,
            retryingBySession: retrying,
            // Belt-and-suspenders: pi should have emitted queue_update([]) when
            // draining, but clear any stale chips in case it didn't (abort /
            // clearQueue paths don't always emit one).
            queuedSteering: (() => {
              const q = { ...s.queuedSteering }
              delete q[sessionId]
              return q
            })(),
            queuedFollowUp: (() => {
              const q = { ...s.queuedFollowUp }
              delete q[sessionId]
              return q
            })(),
            optimisticQueued: hasInFlightPrompt || s.isCompacting
              ? s.optimisticQueued
              : (() => {
                  const q = { ...s.optimisticQueued }
                  delete q[sessionId]
                  return q
                })(),
            workspaceLeases: (() => {
              const q = { ...s.workspaceLeases }
              delete q[sessionId]
              return q
            })(),
            sessions: s.sessions.map((item) =>
              item.id === sessionId ? { ...item, isRunning: false } : item
            ),
            // only touch the visible transcript when the event is for the
            // session currently on screen
            messages:
              sessionId === currentSessionId
                ? finalizeActiveAssistant(
                    s.messages,
                    (m) => {
                      if (event.error) {
                        return {
                          // 同步失败（No API key 等）：无论此前是占位 running 还是续跑前的
                          // aborted/error，都必须把真实错误透传给渲染层，绝不静默吞错。
                          ...m,
                          status: 'error' as const,
                          error: describeAgentError(event.error)
                        }
                      }
                      if (m.status !== 'aborted' && m.status !== 'error') {
                        return { ...m, status: 'complete' as const, turnDurationMs }
                      }
                      return m
                    },
                    event.error ? describeAgentError(event.error) : undefined
                  )
                : s.messages
          }
        })
        void get().fetchSessions()
        if (sessionId === currentSessionId) {
          void get().fetchSnapshot()
          void get().fetchFileChanges(sessionId)
        }
        return
      }
      case 'auto_retry_start': {
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.add(sessionId)
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? true : s.isRunning,
            retryingBySession: {
              ...s.retryingBySession,
              [sessionId]: {
                attempt: event.attempt ?? 1,
                maxAttempts: event.maxAttempts ?? 3,
                delayMs: event.delayMs ?? 2000,
                errorMessage: event.errorMessage,
                startedAt: Date.now()
              }
            },
            sessions: s.sessions.some((item) => item.id === sessionId)
              ? s.sessions.map((item) =>
                  item.id === sessionId ? { ...item, isRunning: true } : item
                )
              : s.sessions
          }
        })
        return
      }
      case 'auto_retry_end': {
        set((s) => {
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          if (event.success !== false) {
            return { retryingBySession: retrying }
          }
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? false : s.isRunning,
            retryingBySession: retrying,
            sessions: s.sessions.map((item) =>
              item.id === sessionId ? { ...item, isRunning: false } : item
            ),
            messages:
              sessionId === currentSessionId
                ? finalizeActiveAssistant(
                    s.messages,
                    (m) =>
                      m.status === 'running'
                        ? {
                            ...m,
                            status: event.finalError ? 'error' : 'complete',
                            ...(event.finalError ? { error: describeAgentError(event.finalError) } : {})
                          }
                        : m,
                    event.finalError ? describeAgentError(event.finalError) : undefined
                  )
                : s.messages
          }
        })
        if (event.success === false) {
          void get().fetchSessions()
        }
        return
      }
      case 'agent_settled': {
        // agent_settled 是 run + 自动重试 + 压缩全部收尾后的唯一权威终局边界；
        // 必须放在跨会话全局分支，防止重试期间切走会话或异常早退时 runningSessionIds 永久残留。
        pendingDrainedDeliveries.delete(sessionId)
        const hasInFlightPrompt = (inFlightQueuedPromptCount.get(sessionId) ?? 0) > 0
        // 未读清除不在事件层做即时回报：实例 store 无法感知面板可见性（隐藏/遮挡
        // 面板的 handleAgentEvent 同样会跑到这里），否则被遮挡的会话会被误报已读。
        // 统一由 AgentCard 的「可见且聚焦」effect 消费 unread 投影后回报——
        // 覆盖 settle 即看、最小化后恢复、中途切回等全部路径；aborted 主进程本就不打标。
        set((s) => {
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          const retrying = { ...s.retryingBySession }
          delete retrying[sessionId]
          const steering = { ...s.queuedSteering }
          const followUp = { ...s.queuedFollowUp }
          const leases = { ...s.workspaceLeases }
          delete steering[sessionId]
          delete followUp[sessionId]
          delete leases[sessionId]
          const opt = hasInFlightPrompt || s.isCompacting ? s.optimisticQueued : (() => {
            const q = { ...s.optimisticQueued }
            delete q[sessionId]
            return q
          })()
          return {
            runningSessionIds: next,
            isRunning: sessionId === currentSessionId ? false : s.isRunning,
            retryingBySession: retrying,
            queuedSteering: steering,
            queuedFollowUp: followUp,
            optimisticQueued: opt,
            workspaceLeases: leases,
            sessions: s.sessions.map((item) =>
              item.id === sessionId ? { ...item, isRunning: false } : item
            ),
            messages:
              sessionId === currentSessionId
                ? finalizeActiveAssistant(s.messages, (m) =>
                    m.status === 'running'
                      ? { ...m, status: event.aborted ? 'aborted' : 'complete' }
                      : m
                  )
                : s.messages
          }
        })
        void get().fetchSessions()
        if (sessionId === currentSessionId) {
          void get().fetchSnapshot()
          void get().fetchFileChanges(sessionId)
        }
        return
      }
      case 'queue_update': {
        const steeringTexts = event.steering ?? []
        const followUpTexts = event.followUp ?? []
        const nextSteer: AgentQueuedMessage[] = steeringTexts.map((text, i) => ({
          text,
          images: toQueuedImages(event.steeringImages?.[i])
        }))
        const nextFollowUp: AgentQueuedMessage[] = followUpTexts.map((text, i) => ({
          text,
          images: toQueuedImages(event.followUpImages?.[i])
        }))
        set((s) => {
          const prevTotal =
            (s.queuedSteering[sessionId]?.length ?? 0) + (s.queuedFollowUp[sessionId]?.length ?? 0)
          const nextTotal = nextSteer.length + nextFollowUp.length
          let nextOptimistic = s.optimisticQueued
          if (nextTotal > prevTotal) {
            const shiftCount = nextTotal - prevTotal
            const curOpt = s.optimisticQueued[sessionId]
            if (curOpt && curOpt.length > 0) {
              const remaining = curOpt.slice(shiftCount)
              nextOptimistic = { ...s.optimisticQueued }
              if (remaining.length > 0) nextOptimistic[sessionId] = remaining
              else delete nextOptimistic[sessionId]
            }
          } else if (nextTotal < prevTotal && event.reason !== 'cancelled') {
            pendingDrainedDeliveries.set(
              sessionId,
              (pendingDrainedDeliveries.get(sessionId) ?? 0) + (prevTotal - nextTotal)
            )
          }
          return {
            queuedSteering: { ...s.queuedSteering, [sessionId]: nextSteer },
            queuedFollowUp: { ...s.queuedFollowUp, [sessionId]: nextFollowUp },
            optimisticQueued: nextOptimistic
          }
        })
        return
      }
    }

    // Events below only render into the visible transcript; drop them for
    // sessions that aren't currently on screen.
    if (sessionId !== currentSessionId) {
      return
    }

    switch (event.type) {
      case 'queue_cleared': {
        // Abort-time: undelivered queued messages come back so the user can
        // edit or resend. Put them into the composer (append, don't clobber).
        // 图片附件随事件按位带回（内核队列不保留图片，主进程影子队列找回），
        // 全部并入 imageAttachments 恢复原附件区——合并为单条输入框文本是
        // 既有取舍，图片粒度已无法逐条对应，但内容本身不丢失。
        pendingDrainedDeliveries.delete(sessionId)
        const texts = event.texts ?? []
        const recoveredImages = (event.images ?? []).flatMap((imgs) =>
          (imgs ?? []).map((img) => ({
            dataUrl: `data:${img.mimeType};base64,${img.data}`,
            mimeType: img.mimeType
          }))
        )
        set((s) => {
          const steering = { ...s.queuedSteering }
          const followUp = { ...s.queuedFollowUp }
          const opt = { ...s.optimisticQueued }
          delete steering[sessionId]
          delete followUp[sessionId]
          delete opt[sessionId]
          return {
            queuedSteering: steering,
            queuedFollowUp: followUp,
            optimisticQueued: opt,
            ...(recoveredImages.length > 0
              ? { imageAttachments: [...s.imageAttachments, ...recoveredImages] }
              : {}),
            ...(texts.length > 0
              ? (() => {
                  const nextInput = s.composerInput
                    ? `${s.composerInput}\n\n${texts.join('\n\n')}`
                    : texts.join('\n\n')
                  return {
                    composerInput: nextInput,
                    referencedConversations: reconcileReferencedConversations(
                      nextInput,
                      s.referencedConversations,
                      s.sessions
                    )
                  }
                })()
              : {})
          }
        })
        return
      }
      case 'turn_start': {
        set((s) => {
          const last = s.messages[s.messages.length - 1]
          if (!last || last.role !== 'assistant') {
            return {
              messages: [
                ...s.messages,
                {
                  id: `msg_a_${Date.now()}`,
                  role: 'assistant',
                  content: [],
                  status: 'running',
                  createdAt: Date.now()
                }
              ]
            }
          }
          return s
        })
        break
      }
      case 'message_start': {
        // 用户消息真实投递进入回合：
        // - 空闲发送已有本地乐观气泡（_awaitingEcho）：仅清除标记；
        // - 运行中排队出队或打断式 steer 直发：此刻才作为正式蓝气泡落入 messages。
        if (event.message?.role === 'user') {
          set((s) => {
            const echoIdx = s.messages.findIndex((m) => m.role === 'user' && m._awaitingEcho)
            if (echoIdx >= 0) {
              const next = [...s.messages]
              next[echoIdx] = { ...next[echoIdx], _awaitingEcho: false }
              return { messages: next }
            }
            const drainedCount = pendingDrainedDeliveries.get(sessionId) ?? 0
            let nextOptimistic = s.optimisticQueued
            if (drainedCount > 0) {
              if (drainedCount === 1) pendingDrainedDeliveries.delete(sessionId)
              else pendingDrainedDeliveries.set(sessionId, drainedCount - 1)
            } else {
              const curOpt = s.optimisticQueued[sessionId]
              if (curOpt && curOpt.length > 0) {
                const remaining = curOpt.slice(1)
                nextOptimistic = { ...s.optimisticQueued }
                if (remaining.length > 0) nextOptimistic[sessionId] = remaining
                else delete nextOptimistic[sessionId]
              }
            }
            const msgTimestamp = event.message?.timestamp ?? Date.now()
            const deliveredMsg: AgentMessage = {
              id: event.message?.id || `msg_u_${Date.now()}`,
              role: 'user',
              content: convertPiContentParts(event.message?.content),
              status: 'complete',
              createdAt: msgTimestamp,
              timestamp: msgTimestamp
            }
            // 内核固定先发 turn_start 再发 message_start(user)，turn_start 会在
            // 末尾补一条空 running assistant 占位。用户消息必须落在该占位之前，
            // 否则渲染顺序变成「assistant 在前、user 在后」。
            const next = [...s.messages]
            const lastIdx = next.length - 1
            const tail = lastIdx >= 0 ? next[lastIdx] : undefined
            const insertAt =
              tail &&
              tail.role === 'assistant' &&
              tail.status === 'running' &&
              tail.content.length === 0
                ? lastIdx
                : next.length
            next.splice(insertAt, 0, deliveredMsg)
            return {
              messages: next,
              optimisticQueued: nextOptimistic
            }
          })
        }
        if (event.message?.role === 'assistant') {
          const newId = event.message.id || `msg_a_${Date.now()}`
          const msgTimestamp = event.message.timestamp ?? Date.now()
          set((s) => {
            const retrying = { ...s.retryingBySession }
            delete retrying[sessionId]
            // 严格定位：只能复用本回合（最后一个 user 之后）的空占位，
            // 越过 user 复用旧 assistant 会把本轮回答接到上一轮去。
            const lastAssistantIdx = findActiveAssistantIndex(s.messages)
            const last = lastAssistantIdx >= 0 ? s.messages[lastAssistantIdx] : undefined
            if (last && last.role === 'assistant' && last.content.length === 0) {
              const next = [...s.messages]
              next[lastAssistantIdx] = {
                ...last,
                id: newId,
                status: 'running' as const,
                error: undefined,
                timestamp: last.timestamp ?? msgTimestamp
              }
              return {
                retryingBySession: retrying,
                messages: next
              }
            }
            return {
              retryingBySession: retrying,
              messages: [
                ...s.messages,
                {
                  id: newId,
                  role: 'assistant',
                  content: [],
                  status: 'running',
                  createdAt: Date.now(),
                  timestamp: msgTimestamp
                }
              ]
            }
          })
        }
        break
      }
      case 'message_update': {
        if (event.message && event.message.content) {
          const parts = convertPiContentParts(event.message.content)
          const msgTimestamp = event.message.timestamp
          set((s) => {
            // 内核只对 assistant 推送 message_update，因此找不到本回合 assistant
            // 说明占位丢失（时间线被覆盖 / 压缩边界之后）：新建一条而不是回写上一轮，
            // 也不是静默丢弃——丢弃会让本轮回答在 UI 上彻底消失。
            const idx = findActiveAssistantIndex(s.messages)
            if (idx < 0) {
              return {
                messages: [
                  ...s.messages,
                  {
                    id: event.message?.id || `msg_a_${Date.now()}`,
                    role: 'assistant',
                    content: parts,
                    status: 'running' as const,
                    createdAt: Date.now(),
                    timestamp: msgTimestamp
                  }
                ]
              }
            }
            return {
              messages: updateActiveAssistantMessage(s.messages, (m) => ({
                ...m,
                content: mergeMessageParts(parts, m.content),
                timestamp: m.timestamp ?? msgTimestamp
              }))
            }
          })
        }
        break
      }
      case 'tool_execution_start': {
        const { toolCallId, toolName, args } = event
        if (!toolCallId) break
        set((s) => {
          const msgs = [...s.messages]
          // 工具事件紧随发起它的 assistant 消息（toolResult 不进渲染列表），
          // 因此严格定位不会丢归属；找不到说明占位缺失，在末尾新建。
          const lastAssistantIdx = findActiveAssistantIndex(msgs)
          let last = lastAssistantIdx >= 0 ? msgs[lastAssistantIdx] : undefined
          if (!last || last.role !== 'assistant') {
            last = {
              id: `msg_a_${Date.now()}`,
              role: 'assistant',
              content: [],
              status: 'running',
              createdAt: Date.now()
            }
            msgs.push(last)
          }
          const content = [...last.content]
          const existingIdx = content.findIndex(
            (p) => p.type === 'tool-call' && p.toolCallId === toolCallId
          )
          const toolPart: PiContentPart = {
            type: 'tool-call',
            toolCallId,
            toolName: toolName || '',
            args: args || {}
          }
          if (existingIdx >= 0) {
            content[existingIdx] = { ...content[existingIdx], ...toolPart }
          } else {
            content.push(toolPart)
          }
          // 收到 tool_execution_start 说明该消息的工具正在执行——无论此前
          // message_end 的形态如何，状态必须回到 running，防止"长任务（如
          // image_gen）运行中 UI 已显示完成"的假成功。
          if (lastAssistantIdx >= 0) msgs[lastAssistantIdx] = { ...last, content, status: 'running' }
          else msgs[msgs.length - 1] = { ...last, content, status: 'running' }
          return { messages: msgs }
        })
        break
      }
      case 'tool_execution_update': {
        const { toolCallId, partialResult } = event
        if (!toolCallId) break
        set((s) => {
          const msgs = [...s.messages]
          const lastAssistantIdx = findActiveAssistantIndex(msgs)
          if (lastAssistantIdx < 0) return s
          const last = msgs[lastAssistantIdx]
          const content = last.content.map((p) => {
            if (p.type === 'tool-call' && p.toolCallId === toolCallId) {
              // 中间流式快照只能进 partialResult：内核 bash/powershell 工具在
              // 进程刚 spawn 时就发一包空 update，若写入 result，渲染层
              // "result === undefined 即运行中"的判定会从启动瞬间就失效，
              // 长命令全程显示"已完成"（假成功）。
              return { ...p, partialResult }
            }
            return p
          })
          msgs[lastAssistantIdx] = { ...last, content }
          return { messages: msgs }
        })
        break
      }
      case 'tool_execution_end': {
        const { toolCallId, result, isError, durationMs } = event
        if (!toolCallId) break
        set((s) => {
          const msgs = [...s.messages]
          for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i]
            if (m.role === 'assistant') {
              let found = false
              const content = m.content.map((p) => {
                if (p.type === 'tool-call' && p.toolCallId === toolCallId) {
                  found = true
                  return {
                    ...p,
                    result,
                    // 终态到达，中间快照失效：清掉 partialResult，
                    // 避免陈旧字段随 merge 长期挂在 part 上。
                    partialResult: undefined,
                    isError: Boolean(isError),
                    durationMs
                  }
                }
                return p
              })
              if (found) {
                // 该消息内所有 tool-call 都拿到 result 后，才把消息标 complete。
                // message_end 在工具执行开始前就会到达，不能作为完成信号。
                const allToolsDone = !hasUnresolvedToolCalls(content)
                msgs[i] = {
                  ...m,
                  content,
                  status: allToolsDone ? 'complete' : m.status
                }
                return { messages: msgs }
              }
            }
          }
          return s
        })
        break
      }
      case 'message_end': {
        set((s) => {
          // message_end 对 user/toolResult 也会触发：user 的 query 会污染上一条
          // assistant 首行，toolResult 的正文会覆盖 assistant 的 tool-call parts。
          if (event.message?.role !== 'assistant') return s
          const msgs = [...s.messages]
          const lastIdx = findActiveAssistantIndex(msgs)
          const msgTimestamp = event.message?.timestamp
          const stopReason = event.message?.stopReason
          const applyFinish = (target: AgentMessage): AgentMessage => ({
            ...target,
            timestamp: target.timestamp ?? msgTimestamp,
            provider: event.message?.provider ?? target.provider ?? s.activeProvider,
            model: event.message?.model ?? target.model ?? s.activeModel,
            ...(stopReason === 'error'
              ? {
                  status: 'error' as const,
                  error: describeAgentError(event.message?.errorMessage)
                }
              : stopReason === 'aborted'
                ? { status: 'aborted' as const }
                : !hasUnresolvedToolCalls(target.content)
                  ? { status: 'complete' as const }
                  : {})
          })
          if (lastIdx < 0) {
            // 本回合 assistant 占位缺失（时间线被覆盖 / 压缩边界之后）：新建一条，
            // 不能回写 user 之前的旧 assistant，也不能静默丢弃本轮回答。
            const incoming = event.message?.content
              ? convertPiContentParts(event.message.content)
              : []
            msgs.push(
              applyFinish({
                id: event.message?.id || `msg_a_${Date.now()}`,
                role: 'assistant',
                content: incoming,
                status: 'running' as const,
                createdAt: Date.now()
              })
            )
            return { messages: msgs }
          }
          {
            // pi 的 message_end 在 tool_execution_start 之前到达，其 message.content
            // 已含完整 toolCall blocks，但 message_update 的最后一次推送可能还没
            // 把它们 merge 进来。先补齐 tool-call parts，否则 content 里没有
            // tool-call 时 allToolsDone 会 vacuous true，消息被误标 complete。
            if (event.message?.content) {
              const incoming = convertPiContentParts(event.message.content)
              const merged = mergeMessageParts(incoming, msgs[lastIdx].content)
              msgs[lastIdx] = { ...msgs[lastIdx], content: merged }
            }
            // pi 在 tool_execution_start 之前就发 message_end——若消息里还有
            // 未完成 tool-call，保持 running，等 tool_execution_end 补齐。
            // stopReason 优先于工具完成判定：供应商连接失败（重试耗尽）时
            // pi 也会发 message_end，此时 content 为空、allToolsDone 为真，
            // 若不读 stopReason 错误消息会被误标 complete，UI 静默无提示。
            msgs[lastIdx] = applyFinish(msgs[lastIdx])
            return { messages: msgs }
          }
        })
        break
      }
      case 'turn_end': {
        // 一个 turn 包含 assistant 消息 + 其所有 toolResult；turn_end 到达
        // 时该 turn 的工具调用必然都已结束（个别丢失的 end 事件也在此兜底）。
        // 但兜底不能越过"还在等结果"的 tool-call：若 turn_end 因任何时序异常
        // 提前到达，未完成 tool-call 的消息必须保持 running，否则长任务
        // （image_gen/web_search）在运行中被误判完成。
        set((s) => {
          const msgs = [...s.messages]
          for (let i = msgs.length - 1; i >= 0; i--) {
            const m = msgs[i]
            if (m.role === 'system') continue
            if (m.role !== 'assistant') break
            if (m.status === 'running' && !hasUnresolvedToolCalls(m.content)) {
              msgs[i] = { ...m, status: 'complete' }
            }
          }
          return { messages: msgs }
        })
        break
      }
      case 'compaction_end': {
        const result = event.result as PiCompactionEventResult | undefined
        set((s) => {
          if (s.currentSessionId !== sessionId) return s
          if (!result) return { isCompacting: false }
          const resultTimestamp = Date.now()
          const stableSuffix = `${resultTimestamp}_${result.tokensBefore ?? 'unknown'}`
          const lastSystem = [...s.messages].reverse().find((m) => m.role === 'system' && m.systemKind === 'compaction')
          if (lastSystem && resultTimestamp - (lastSystem.timestamp ?? lastSystem.createdAt ?? 0) < 1000) {
            return { isCompacting: false }
          }
          // overflow 自动恢复会丢弃失败尝试并重试；该错误不是终局失败，
          // 压缩边界落位后必须去掉红色错误卡，否则恢复成功仍会永久残留一张
          // "失败"提示。若随后的重试再次失败，新 assistant 会单独标错。
          const shouldNormalizeRecoveryAttempt = event.reason === 'overflow' && event.willRetry === true
          const baseMessages = shouldNormalizeRecoveryAttempt
            ? updateLastAssistantMessage(s.messages, (m) =>
                m.status === 'error' || m.error
                  ? { ...m, status: 'complete' as const, error: undefined }
                  : m
              )
            : s.messages
          const completionMsg: AgentMessage = {
            id: `msg_sys_compaction_${stableSuffix}`,
            role: 'system',
            systemKind: 'compaction',
            content: [],
            status: 'complete',
            createdAt: resultTimestamp,
            timestamp: resultTimestamp
          }
          return {
            isCompacting: false,
            messages: [...baseMessages, completionMsg]
          }
        })
        void get().fetchSnapshot()
        break
      }
      case 'compaction_start':
        if (sessionId === currentSessionId) {
          set({ isCompacting: true })
        }
        break
      case 'thinking_level_changed': {
        void get().fetchSnapshot()
        break
      }
      default:
        break
    }
  }
}
