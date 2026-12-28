import type { BeforeAgentStartEvent, BeforeAgentStartEventResult, ExtensionAPI } from '@earendil-works/pi-coding-agent'

export const REFERENCED_CONVERSATIONS_CUSTOM_TYPE = 'multideck:referenced_conversations'
export const REFERENCED_SESSION_GRANTS_CUSTOM_TYPE = 'multideck:referenced_session_grants'

export interface ReferencedConversationsExtensionBridge {
  consumePendingBlock: () => string | null | undefined
}

/**
 * Injects compact metadata for conversations explicitly referenced by the user
 * via `@conversation` / `conversation://` as a hidden custom message right after
 * the triggering user prompt (keeping the visible user bubble clean and avoiding
 * dumping full transcripts into context).
 */
export function createReferencedConversationsExtension(bridge: ReferencedConversationsExtensionBridge): {
  name: string
  factory: (pi: ExtensionAPI) => void
  hidden: boolean
} {
  return {
    name: 'referenced-conversations',
    hidden: true,
    factory: (pi) => {
      pi.on('before_agent_start', (event: BeforeAgentStartEvent): BeforeAgentStartEventResult | void => {
        if (event.messageType !== 'user') return
        const block = bridge.consumePendingBlock()
        if (!block) return
        return {
          message: {
            customType: REFERENCED_CONVERSATIONS_CUSTOM_TYPE,
            content: block,
            display: false
          }
        }
      })
    }
  }
}
