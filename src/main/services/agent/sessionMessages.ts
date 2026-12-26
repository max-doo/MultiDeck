import type { AgentSession } from '@earendil-works/pi-coding-agent'
import type { HistorySessionManagerLike } from './AgentSessionHistoryService'
import { USER_RAW_INPUT_CUSTOM_TYPE, collapseExpandedSkillBlocks, type UserRawInputCustomData } from './sessionFormat'

export interface QueuedShadowMessage {
  text: string
  images?: Array<{ data: string; mimeType: string }>
}

export interface PendingRawUserInput {
  rawInput: string
  matchesExpanded: (expanded: string) => boolean
}

export interface QueueDisplayState {
  pendingRawUserInputs?: PendingRawUserInput[]
  queuedShadowSteer?: QueuedShadowMessage[]
  queuedShadowFollowUp?: QueuedShadowMessage[]
  suppressQueueUpdates?: boolean
}

interface MessageDisplayState {
  session: Pick<AgentSession, 'agent' | 'sessionManager'>
  rawUserInputByEntryId?: Map<string, string>
}

export function extractRawUserText(content: unknown): string {
  return extractTextParts(content).trim()
}

/** 提取消息内容中的图片附件块（rewind 交还输入框用；data 为 base64，缺 mimeType 兜底 png）。 */
export function extractImageParts(content: unknown): Array<{ data: string; mimeType: string }> {
  if (!Array.isArray(content)) return []
  return content
    .filter(
      (part): part is { type: 'image'; data: string; mimeType?: string } =>
        !!part &&
        typeof part === 'object' &&
        (part as { type?: string }).type === 'image' &&
        typeof (part as { data?: unknown }).data === 'string' &&
        ((part as { data: string }).data.length > 0)
    )
    .map((part) => ({ data: part.data, mimeType: part.mimeType ?? 'image/png' }))
}

/** 提取任意消息内容中的可见文本部分（保留 part 顺序，不 trim——
 *  流式部分内容的完整性比整洁更重要，trim 由打捞包装负责）。 */
export function extractTextParts(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((part): part is { type: 'text'; text: string } =>
      !!part && typeof part === 'object' && (part as { type?: string }).type === 'text')
    .map((part) => part.text)
    .join('')
}

export function extractUserText(content: unknown): string {
  return collapseExpandedSkillBlocks(extractRawUserText(content))
}

export function loadRawUserInputsFromSession(sessionManager: Pick<HistorySessionManagerLike, 'getEntries'>): Map<string, string> {
  const map = new Map<string, string>()
  try {
    for (const entry of sessionManager.getEntries()) {
      if (entry.type === 'custom' && entry.customType === USER_RAW_INPUT_CUSTOM_TYPE) {
        const data = entry.data as UserRawInputCustomData | undefined
        if (typeof data?.entryId === 'string' && typeof data.rawText === 'string') {
          map.set(data.entryId, data.rawText)
        }
      }
    }
  } catch {
    // Best-effort; collapseExpandedSkillBlocks acts as fallback.
  }
  return map
}

export function resolveOriginalUserText(
  active: MessageDisplayState,
  entryId: string,
  fallbackContent: unknown,
  resultEditorText?: string
): string {
  const cached = active.rawUserInputByEntryId?.get(entryId)
  if (cached !== undefined) return cached

  const fromEntries = loadRawUserInputsFromSession(active.session.sessionManager).get(entryId)
  if (fromEntries !== undefined) {
    active.rawUserInputByEntryId ??= new Map()
    active.rawUserInputByEntryId.set(entryId, fromEntries)
    return fromEntries
  }

  const rawText = resultEditorText ?? extractRawUserText(fallbackContent)
  return collapseExpandedSkillBlocks(rawText)
}

export function resolveQueuedText(active: QueueDisplayState | undefined, text: string, consume: boolean): string {
  const pending = active?.pendingRawUserInputs
  if (pending && pending.length > 0) {
    const idx = pending.findIndex((item) => item.matchesExpanded(text))
    if (idx >= 0) {
      const match = pending[idx]
      if (consume) pending.splice(idx, 1)
      return match.rawInput
    }
  }
  return collapseExpandedSkillBlocks(text)
}

export function buildQueueEventPayload(
  active: QueueDisplayState | undefined,
  steering: readonly string[],
  followUp: readonly string[]
): {
  steering: string[]
  followUp: string[]
  steeringImages: Array<Array<{ data: string; mimeType: string }> | undefined>
  followUpImages: Array<Array<{ data: string; mimeType: string }> | undefined>
} {
  return {
    steering: steering.map((t) => resolveQueuedText(active, t, false)),
    followUp: followUp.map((t) => resolveQueuedText(active, t, false)),
    steeringImages: steering.map((_, i) => active?.queuedShadowSteer?.[i]?.images),
    followUpImages: followUp.map((_, i) => active?.queuedShadowFollowUp?.[i]?.images)
  }
}

/**
 * 实时转发 user message_start 时还原原始用户输入（剥离 skill 展开与中断打捞包装），
 * 保持 pendingRawUserInputs 不消费，留待紧随其后的 message_end 落盘记录。
 */
export function sanitizeUserMessageForLiveDisplay(active: QueueDisplayState | undefined, message: unknown): unknown {
  if (!message || typeof message !== 'object') return message
  const m = message as { role?: string; content?: unknown }
  if (m.role !== 'user') return message
  const rawText = extractRawUserText(m.content)
  const displayText = resolveQueuedText(active, rawText, false)
  return withDisplayText(m, rawText, displayText)
}

function withDisplayText(m: { content?: unknown }, rawText: string, displayText: string): unknown {
  if (displayText === rawText) return m
  if (typeof m.content === 'string') {
    return { ...m, content: displayText }
  }
  if (Array.isArray(m.content)) {
    const nonTextParts = m.content.filter(
      (p) => !p || typeof p !== 'object' || (p as { type?: string }).type !== 'text'
    )
    return {
      ...m,
      content: [...nonTextParts, { type: 'text', text: displayText }]
    }
  }
  return m
}

export function sanitizeMessagesForDisplay(active: MessageDisplayState): unknown[] {
  const sessionManager = active.session.sessionManager
  const rawMap =
    active.rawUserInputByEntryId && active.rawUserInputByEntryId.size > 0
      ? active.rawUserInputByEntryId
      : loadRawUserInputsFromSession(sessionManager)
  if (rawMap.size > 0 && !active.rawUserInputByEntryId) {
    active.rawUserInputByEntryId = rawMap
  }

  let contextUserEntryIds: string[] = []
  try {
    contextUserEntryIds = sessionManager
      .buildContextEntries()
      .filter((e) => e.type === 'message' && e.message.role === 'user')
      .map((e) => e.id)
  } catch {
    contextUserEntryIds = []
  }

  let userIdx = 0
  return active.session.agent.state.messages.map((msg) => {
    const m = msg as { role?: string; content?: unknown }
    if (m.role !== 'user') return msg
    const entryId = contextUserEntryIds[userIdx++]
    const recorded = entryId ? rawMap.get(entryId) : undefined
    const rawText = extractRawUserText(m.content)
    const displayText = recorded ?? collapseExpandedSkillBlocks(rawText)
    return withDisplayText(m, rawText, displayText)
  })
}
