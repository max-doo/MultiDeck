import { describe, expect, it } from 'vitest'
import { McpConfigService } from './McpConfigService'

function createStore(initial: Record<string, unknown>) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    data,
    get: (key: string) => data.get(key),
    set: (key: string, value: unknown) => {
      data.set(key, value)
    }
  }
}

describe('McpConfigService trust cleanup', () => {
  it('removes normalized and legacy raw trust keys and stays untrusted after reinstall', () => {
    const store = createStore({
      mcp_trusted_servers: ['plugin-foo', 'plugin_foo', 'keep-me']
    })
    const service = new McpConfigService('/tmp/agent', store as never)
    const servers = new Map<string, unknown>()
    const bridge = {
      config: {
        loadMcpConfig: () => ({
          servers: [...servers].map(([name, config]) => ({ name, config, source: 'test' })),
          errors: []
        }),
        addMcpServerConfig: (_path: string, name: string, config: unknown) => {
          const replaced = servers.has(name)
          servers.set(name, config)
          return replaced
        },
        removeMcpServerConfig: (_path: string, name: string) => servers.delete(name),
        updateMcpServerConfig: () => undefined
      },
      runtime: {
        createDefaultTransport: () => {
          throw new Error('unused in trust test')
        }
      }
    }
    ;(service as unknown as { bridge: unknown }).bridge = bridge

    service.removeServer('plugin-foo')

    expect(store.get('mcp_trusted_servers')).toEqual(['keep-me'])
    expect(service.isServerTrusted('plugin-foo')).toBe(false)

    service.upsertServer({
      name: 'plugin-foo',
      type: 'http',
      url: 'https://example.com/mcp',
      exposure: 'deferred',
      enabled: true
    })
    expect(servers.has('plugin-foo')).toBe(true)
    expect(service.isServerTrusted('plugin-foo')).toBe(false)
  })

  it('按归一化名称实时判断服务器是否启用', () => {
    const store = createStore({})
    const service = new McpConfigService('/tmp/agent', store as never)
    const servers = new Map<string, unknown>([
      ['plugin-firecrawl', { enabled: false }],
      ['plugin-context7', { enabled: true }]
    ])
    const bridge = {
      config: {
        loadMcpConfig: () => ({
          servers: [...servers].map(([name, config]) => ({ name, config, source: 'test' })),
          errors: []
        })
      },
      runtime: {
        createDefaultTransport: () => {
          throw new Error('unused in enabled test')
        }
      }
    }
    const target = service as unknown as { bridge: unknown }
    target.bridge = bridge

    expect(service.isServerEnabled('plugin_firecrawl')).toBe(false)
    expect(service.isServerEnabled('plugin-context7')).toBe(true)
    expect(service.isServerEnabled('plugin-missing')).toBe(false)
  })
})
