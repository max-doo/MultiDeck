import { describe, expect, it } from 'vitest'
import { listPluginManifests } from './pluginRegistry'

describe('pluginRegistry', () => {
  it('首批包含 10 款插件且标识、服务名唯一', () => {
    const plugins = listPluginManifests()
    expect(plugins).toHaveLength(10)
    expect(new Set(plugins.map((plugin) => plugin.id)).size).toBe(plugins.length)
    const serverNames = plugins.flatMap((plugin) =>
      (plugin.mcpServers ?? []).map((server) => server.serverName)
    )
    expect(new Set(serverNames).size).toBe(serverNames.length)
    for (const serverName of serverNames) {
      expect(serverName).toMatch(/^plugin-[a-z0-9-]+$/)
      expect(serverName).not.toContain('__')
    }
  })

  it('CLI 清单带固定版本、校验值和交互命令', () => {
    const feishu = listPluginManifests().find((plugin) => plugin.id === 'feishu')
    expect(feishu?.carrier).toBe('cli')
    expect(feishu?.cliRuntime?.pinnedVersion).toBeTruthy()
    for (const asset of Object.values(feishu?.cliRuntime?.assets ?? {})) {
      expect(asset?.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(asset?.url).toContain('v1.0.101')
    }
    expect(feishu?.cliRuntime?.initCmd).toEqual(['config', 'init', '--new'])
    expect(feishu?.cliRuntime?.loginCmd).toEqual(['auth', 'login', '--recommend'])
  })

  it('Context7 保留免 Key 与 API Key，同时支持 OAuth 地址', () => {
    const context7 = listPluginManifests().find((plugin) => plugin.id === 'context7')
    expect(context7?.auth.kind).toBe('api-key')
    if (context7?.auth.kind === 'api-key') {
      expect(context7.auth.optionalCredentials).toBe(true)
    }
    const oauth = context7?.dualAuth?.find((mode) => mode.kind === 'oauth')
    expect(oauth && 'urlOverride' in oauth ? oauth.urlOverride : undefined).toBe(
      'https://mcp.context7.com/mcp/oauth'
    )
  })
})
