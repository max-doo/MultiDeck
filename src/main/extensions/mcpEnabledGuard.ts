import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

function mcpServerFromToolName(toolName: string): string | null {
  if (!toolName.startsWith('mcp__')) return null
  const rest = toolName.slice('mcp__'.length)
  const separator = rest.lastIndexOf('__')
  if (separator <= 0) return null
  return rest.slice(0, separator)
}

/**
 * 会话启动时 MCP 配置只读取一次；停用插件或自定义 MCP 后，已打开会话仍持有
 * 旧工具定义与连接。这里在每次工具执行前读取实时开关，阻止已停用服务器的调用。
 * 不修改工具声明，避免为了撤销工具而打断当前会话或破坏前缀缓存。
 */
export function createMcpEnabledGuardExtension(
  isServerEnabled: (serverName: string) => boolean
): { name: string; hidden: boolean; factory: (pi: ExtensionAPI) => void } {
  return {
    name: 'mcp-enabled-guard',
    hidden: true,
    factory: (pi) => {
      pi.on('tool_call', (event) => {
        const server = mcpServerFromToolName(event.toolName)
        if (!server) return undefined
        let enabled = true
        try {
          enabled = isServerEnabled(server)
        } catch {
          // 配置暂时不可读时保持原会话行为，不因读盘异常误停可用工具。
          return undefined
        }
        if (enabled) return undefined
        return { block: true, reason: `MCP server "${server}" is disabled.` }
      })
    }
  }
}
