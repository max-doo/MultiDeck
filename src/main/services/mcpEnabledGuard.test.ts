import { describe, expect, it } from 'vitest'
import { createMcpEnabledGuardExtension } from '../extensions/mcpEnabledGuard'

type ToolCallHandler = (event: { toolName: string }) =>
  | { block?: boolean; reason?: string }
  | undefined

function createHandler(isServerEnabled: (serverName: string) => boolean): ToolCallHandler {
  let handler: ToolCallHandler | undefined
  const pi = {
    on: (event: string, callback: ToolCallHandler) => {
      if (event === 'tool_call') handler = callback
      return () => undefined
    }
  }
  createMcpEnabledGuardExtension(isServerEnabled).factory(pi as never)
  if (!handler) throw new Error('guard did not register tool_call handler')
  return handler
}

describe('mcpEnabledGuard', () => {
  it('阻止已停用服务器的 MCP 工具调用', () => {
    const checked: string[] = []
    const handler = createHandler((server) => {
      checked.push(server)
      return false
    })
    expect(handler({ toolName: 'mcp__plugin_firecrawl__firecrawl_search' })).toEqual({
      block: true,
      reason: 'MCP server "plugin_firecrawl" is disabled.'
    })
    expect(checked).toEqual(['plugin_firecrawl'])
  })

  it('放行仍启用的服务器并忽略非 MCP 工具', () => {
    const handler = createHandler(() => true)
    expect(handler({ toolName: 'mcp__plugin_context7__query_docs' })).toBeUndefined()
    expect(handler({ toolName: 'read' })).toBeUndefined()
  })

  it('配置读取失败时不误拦截现有会话', () => {
    const handler = createHandler(() => {
      throw new Error('config unavailable')
    })
    expect(handler({ toolName: 'mcp__plugin_context7__query_docs' })).toBeUndefined()
  })
})
