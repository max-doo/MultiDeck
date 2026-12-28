/**
 * Pure store helpers for reconciling composer `@conversation:<id>` references
 * with plain-text `composerInput` and resolving metadata from session summaries.
 * Zero DOM / Electron dependencies so Node Vitest tests run directly.
 */

import type { AgentReferencedConversation } from '../../../../shared/types/agentRecall'
import {
  extractConversationReferencesFromText,
  formatConversationMentionToken,
  removeConversationMention
} from '../../../../shared/utils/conversationRef'

export interface SessionMetaLookupItem {
  id: string
  title: string
  cwd?: string
  updatedAt?: number
}

export function buildReferencedConversationMeta(
  sessionId: string,
  sessions: SessionMetaLookupItem[],
  existing?: AgentReferencedConversation[]
): AgentReferencedConversation {
  const fromExisting = existing?.find((item) => item.sessionId === sessionId)
  const fromSessions = sessions.find((s) => s.id === sessionId)
  if (fromSessions) {
    return {
      sessionId,
      title: fromSessions.title || fromExisting?.title || `对话 ${sessionId.slice(0, 8)}`,
      cwd: fromSessions.cwd ?? fromExisting?.cwd,
      updatedAt: fromSessions.updatedAt ?? fromExisting?.updatedAt
    }
  }
  if (fromExisting) return fromExisting
  return {
    sessionId,
    title: `对话 ${sessionId.slice(0, 8)}`
  }
}

/**
 * Reconcile `referencedConversations` list against the `@conversation:<id>` /
 * `conversation://<id>` tokens present in `input`.
 */
export function reconcileReferencedConversations(
  input: string,
  current: AgentReferencedConversation[],
  sessions: SessionMetaLookupItem[]
): AgentReferencedConversation[] {
  const ids = extractConversationReferencesFromText(input)
  if (ids.length === 0) return current.length === 0 ? current : []
  const next = ids.map((id) => buildReferencedConversationMeta(id, sessions, current))
  const unchanged =
    next.length === current.length &&
    next.every(
      (item, idx) =>
        item.sessionId === current[idx].sessionId &&
        item.title === current[idx].title &&
        item.cwd === current[idx].cwd &&
        item.updatedAt === current[idx].updatedAt
    )
  return unchanged ? current : next
}

export function mergeReferencedConversations(
  ...groups: Array<AgentReferencedConversation[] | undefined>
): AgentReferencedConversation[] {
  const seen = new Set<string>()
  const out: AgentReferencedConversation[] = []
  for (const group of groups) {
    if (!group) continue
    for (const item of group) {
      if (!item?.sessionId || seen.has(item.sessionId)) continue
      seen.add(item.sessionId)
      out.push(item)
    }
  }
  return out
}

export function insertConversationMentionText(
  composerInput: string,
  sessionId: string
): string {
  const token = formatConversationMentionToken(sessionId)
  if (composerInput.includes(token)) return composerInput
  const base = composerInput.trim().length === 0 ? '' : composerInput
  const needsSpace = base.length > 0 && !/[\s@]$/.test(base)
  return `${base}${needsSpace ? ' ' : ''}${token} `
}

export function removeConversationMentionText(
  composerInput: string,
  sessionId: string
): string {
  return removeConversationMention(composerInput, sessionId)
}
