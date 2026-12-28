/**
 * Agent 跨会话历史检索与显式 @conversation 上下文引用契约。
 * 设计见 docs/agent/agent-conversation-recall-design.md。
 */

export interface AgentConversationRecallConfig {
  allowCrossWorkspace: boolean
  excludedWorkspaces: string[]
}

export interface AgentConversationRecallIndexStats {
  state: 'idle' | 'indexing' | 'partial' | 'degraded'
  indexedSessions: number
  indexedMessages: number
  lastSyncAt: number | null
  dbPath: string
  degradedReason?: string
}

export interface AgentConversationRecallConfigView extends AgentConversationRecallConfig {
  indexStats: AgentConversationRecallIndexStats
}

export interface AgentReferencedConversation {
  sessionId: string
  title: string
  cwd?: string
  updatedAt?: number
}

export interface AgentConversationPickerHit {
  sessionId: string
  title: string
  cwd: string
  updatedAt: number
  snippet?: string
  matchKind: 'id' | 'title' | 'content' | 'recent'
}

export interface AgentConversationPickerQuery {
  query?: string
  cwd?: string
  excludeSessionId?: string
  scope?: 'workspace' | 'all'
  limit?: number
}
