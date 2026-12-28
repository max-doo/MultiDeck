/**
 * Read-only built-in Agent tools for cross-session conversation recall:
 * - `search_conversations`: discover prior sessions by keyword, time, or exact ID/link.
 * - `read_conversation`: paginate redacted conversation messages or on-demand execution traces.
 */

import type { AgentToolResult } from '@earendil-works/pi-coding-agent'
import type {
  AgentConversationRecallService,
  ReadConversationParams,
  RecallCallerContext,
  SearchConversationsParams
} from './agent/AgentConversationRecallService'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

function toToolResult(res: { ok: boolean; text: string; details: Record<string, unknown> }): AgentToolResult<Record<string, unknown>> {
  return {
    content: [{ type: 'text', text: res.text }],
    details: res.details,
    ...(res.ok ? {} : { isError: true })
  }
}

export async function createConversationRecallTools(
  recallService: AgentConversationRecallService,
  callerContext: RecallCallerContext
) {
  const { defineTool } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
    '@earendil-works/pi-coding-agent'
  )
  // typebox ESM import pattern matches memoryTool.ts / webSearchTool.ts
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { Type } = await importEsm<{ Type: any }>('typebox')

  const searchTool = defineTool({
    name: 'search_conversations',
    label: 'Search Conversations',
    description:
      '检索或浏览当前授权范围内的历史 Agent 对话。支持按关键词（含中英文子串）、时间范围或精确会话 ID/链接（UUID、conversation://<id>、@conversation:<id>、.jsonl 文件路径）查找。默认仅搜索当前工作区，返回标题、session_id、命中消息锚点与脱敏短摘录；不含工具输出与系统提示词。',
    promptSnippet: 'search or look up prior Agent conversations by keyword or session ID/link',
    parameters: Type.Object({
      query: Type.Optional(
        Type.String({
          description: '搜索关键词或会话链接/ID；留空时按最近更新时间列出授权会话'
        })
      ),
      session_id: Type.Optional(
        Type.String({
          description: '精确查找指定会话：支持裸 ID、conversation://<id>、@conversation:<id> 或包含 _<id>.jsonl 的文件路径'
        })
      ),
      scope: Type.Optional(
        Type.Unsafe({
          type: 'string',
          enum: ['workspace', 'all'],
          description: '默认 workspace（仅当前工作区）；all 跨工作区需用户先在设置中开启'
        })
      ),
      workspace_id: Type.Optional(
        Type.String({
          description: '指定目标工作区路径（与当前工作区不同时需用户已开启跨工作区检索）'
        })
      ),
      after: Type.Optional(
        Type.String({
          description: '起始时间过滤（ISO 日期字符串或 Unix ms）'
        })
      ),
      before: Type.Optional(
        Type.String({
          description: '结束时间过滤（ISO 日期字符串或 Unix ms）'
        })
      ),
      limit: Type.Optional(
        Type.Number({
          description: '返回会话数上限，默认 5，最大 15'
        })
      )
    }),
    async execute(
      _toolCallId: string,
      params: SearchConversationsParams
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      try {
        const res = await recallService.searchConversations(callerContext, params)
        return toToolResult(res)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return toToolResult({
          ok: false,
          text: `search_conversations 执行失败: ${message}`,
          details: { code: 'internal_error', error: message }
        })
      }
    }
  })

  const readTool = defineTool({
    name: 'read_conversation',
    label: 'Read Conversation',
    description:
      '只读分页读取指定历史 Agent 对话。支持直接传入裸 ID、conversation://<id>、@conversation:<id> 或 .jsonl 路径。默认 view="conversation" 返回脱敏后的用户/助手最终消息；仅在需要核查工具调用、输出或报错时显式传 view="trace"。支持锚点定位（around_message_id / around_event_id）与游标续读（cursor）。',
    promptSnippet: 'read redacted messages or on-demand traces from an authorized historical conversation',
    parameters: Type.Object({
      session_id: Type.String({
        description: '目标会话 ID、conversation://<id>、@conversation:<id> 或 .jsonl 会话路径'
      }),
      view: Type.Optional(
        Type.Unsafe({
          type: 'string',
          enum: ['conversation', 'trace'],
          description: '默认 conversation（用户/助手最终回复）；trace 为按需脱敏执行记录（工具调用/结果/报错）'
        })
      ),
      around_message_id: Type.Optional(
        Type.String({
          description: '锚点消息 ID（来自 search_conversations），以该消息为中心打开窗口；与 cursor 互斥'
        })
      ),
      around_event_id: Type.Optional(
        Type.String({
          description: 'view="trace" 时的锚点事件 ID；与 cursor 互斥'
        })
      ),
      cursor: Type.Optional(
        Type.String({
          description: '上一次 read_conversation 返回的 prev_cursor 或 next_cursor；与 around_* 互斥'
        })
      ),
      limit: Type.Optional(
        Type.Number({
          description: '本页最大消息或事件条数，默认 12，最大 30'
        })
      ),
      max_tokens: Type.Optional(
        Type.Number({
          description: '输出预算 token 上限，默认 3000，最大 6000'
        })
      ),
      tool_name: Type.Optional(
        Type.String({
          description: '仅 view="trace"：按工具名称精确过滤（不区分大小写）'
        })
      ),
      event_type: Type.Optional(
        Type.Unsafe({
          type: 'string',
          enum: ['tool_call', 'tool_result', 'assistant_status'],
          description: '仅 view="trace"：按事件类型过滤'
        })
      ),
      after: Type.Optional(
        Type.String({
          description: '仅 view="trace"：起始时间过滤（ISO 日期字符串或 Unix ms）'
        })
      ),
      before: Type.Optional(
        Type.String({
          description: '仅 view="trace"：结束时间过滤（ISO 日期字符串或 Unix ms）'
        })
      )
    }),
    async execute(
      _toolCallId: string,
      params: ReadConversationParams
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      try {
        const res = await recallService.readConversation(callerContext, params)
        return toToolResult(res)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return toToolResult({
          ok: false,
          text: `read_conversation 执行失败: ${message}`,
          details: { code: 'internal_error', error: message }
        })
      }
    }
  })

  return [searchTool, readTool]
}
