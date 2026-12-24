import { describe, expect, it } from 'vitest'
import type { PluginManifest } from '../../../shared/types/plugin'
import {
  compilePluginServerConfig,
  isPluginAuthConfigured
} from './pluginConfig'
import { getPluginManifest } from './pluginRegistry'

const manifest: PluginManifest = {
  id: 'demo',
  name: 'Demo',
  vendor: 'Demo',
  category: 'search',
  description: 'demo',
  icon: 'search',
  carrier: 'mcp',
  mcpServers: [
    {
      serverName: 'plugin-demo',
      label: 'Demo',
      type: 'http',
      url: 'https://example.com/mcp',
      exposure: 'deferred'
    }
  ],
  skills: [],
  auth: {
    modeId: 'api-key',
    kind: 'api-key',
    optionalCredentials: true,
    fields: [
      {
        key: 'apiKey',
        label: 'API Key',
        target: 'header',
        targetName: 'Authorization',
        valueTemplate: 'Bearer {{value}}',
        optional: true
      }
    ]
  },
  dualAuth: [
    { modeId: 'oauth', kind: 'oauth', urlOverride: 'https://example.com/oauth' }
  ],
  version: 1
}

describe('pluginConfig', () => {
  it('可选凭证留空时省略 Authorization，不写空 Bearer', () => {
    const config = compilePluginServerConfig(manifest, {
      templateIndex: 0,
      authMode: 'api-key'
    })
    expect(config.headers).toBeUndefined()
    expect(isPluginAuthConfigured(config, manifest.auth)).toBe(true)
  })

  it('写入 API Key 时按模板生成 Bearer 头', () => {
    const config = compilePluginServerConfig(manifest, {
      templateIndex: 0,
      authMode: 'api-key',
      values: { apiKey: 'fc-secret' }
    })
    expect(config.headers?.Authorization).toBe('Bearer fc-secret')
  })

  it('切换 OAuth 时移除 Authorization 并切换地址', () => {
    const existing = {
      type: 'streamable-http',
      url: 'https://example.com/mcp',
      headers: { authorization: 'Bearer old' },
      exposure: 'deferred'
    }
    const config = compilePluginServerConfig(manifest, {
      templateIndex: 0,
      authMode: 'oauth',
      existing
    })
    expect(config.url).toBe('https://example.com/oauth')
    expect(config.headers?.Authorization).toBeUndefined()
    expect(config.headers?.authorization).toBeUndefined()
    expect(config.oauth).toBeUndefined()
  })

  it('从 OAuth 切回 API Key 时不保留旧 oauth 字段', () => {
    const existing = {
      type: 'streamable-http',
      url: 'https://example.com/oauth',
      oauth: { clientRegistration: 'dcr' },
      exposure: 'deferred'
    }
    const config = compilePluginServerConfig(manifest, {
      templateIndex: 0,
      authMode: 'api-key',
      values: { apiKey: 'new-key' },
      existing
    })
    expect(config.url).toBe('https://example.com/mcp')
    expect(config.oauth).toBeUndefined()
    expect(config.headers?.Authorization).toBe('Bearer new-key')
  })

  it('显式清除可选字段后回退免 Key', () => {
    const existing = {
      type: 'streamable-http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer old' },
      exposure: 'deferred'
    }
    const config = compilePluginServerConfig(manifest, {
      templateIndex: 0,
      authMode: 'api-key',
      values: { apiKey: '' },
      existing
    })
    expect(config.headers).toBeUndefined()
  })

  it('Context7 切到 OAuth 时清除专用 API Key 头并切换到 OAuth 地址', () => {
    const context7 = getPluginManifest('context7')
    expect(context7).toBeDefined()
    const config = compilePluginServerConfig(context7!, {
      templateIndex: 0,
      authMode: 'oauth',
      existing: {
        type: 'streamable-http',
        url: 'https://mcp.context7.com/mcp',
        headers: { CONTEXT7_API_KEY: 'ctx-secret', 'X-Custom': 'keep' },
        exposure: 'deferred'
      }
    })
    expect(config.url).toBe('https://mcp.context7.com/mcp/oauth')
    expect(config.headers?.CONTEXT7_API_KEY).toBeUndefined()
    expect(config.headers?.['X-Custom']).toBe('keep')
    expect(config.oauth).toBeUndefined()
  })

  it('Context7 从 OAuth 切回 API Key 时恢复模板地址并写入专用头', () => {
    const context7 = getPluginManifest('context7')
    expect(context7).toBeDefined()
    const config = compilePluginServerConfig(context7!, {
      templateIndex: 0,
      authMode: 'api-key',
      values: { apiKey: 'ctx-new' },
      existing: {
        type: 'streamable-http',
        url: 'https://mcp.context7.com/mcp/oauth',
        oauth: { clientRegistration: 'dcr' },
        exposure: 'deferred'
      }
    })
    expect(config.url).toBe('https://mcp.context7.com/mcp')
    expect(config.headers?.CONTEXT7_API_KEY).toBe('ctx-new')
    expect(config.headers?.Authorization).toBeUndefined()
    expect(config.oauth).toBeUndefined()
  })

  it('Context7 清除 API Key 后不保留专用头', () => {
    const context7 = getPluginManifest('context7')
    expect(context7).toBeDefined()
    const config = compilePluginServerConfig(context7!, {
      templateIndex: 0,
      authMode: 'api-key',
      values: { apiKey: '' },
      existing: {
        type: 'streamable-http',
        url: 'https://mcp.context7.com/mcp',
        headers: { CONTEXT7_API_KEY: 'ctx-old' },
        exposure: 'deferred'
      }
    })
    expect(config.headers).toBeUndefined()
  })
})
