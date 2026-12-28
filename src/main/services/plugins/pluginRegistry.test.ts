import { describe, expect, it } from 'vitest'
import { listPluginManifests } from './pluginRegistry'

describe('pluginRegistry', () => {
  it('首批包含 13 款插件且标识、服务名唯一', () => {
    const plugins = listPluginManifests()
    expect(plugins).toHaveLength(13)
    expect(plugins[0]?.id).toBe('computer-use')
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

  it('Computer Use 是免登录的内置 CLI 插件，直连上游官方发行包并钉死校验值', () => {
    const computerUse = listPluginManifests().find((plugin) => plugin.id === 'computer-use')
    expect(computerUse?.carrier).toBe('cli')
    expect(computerUse?.auth.kind).toBe('none')
    expect(computerUse?.skills).toEqual(['computer-use'])
    expect(computerUse?.cliRuntime?.pinnedVersion).toBe('0.85.0')
    expect(computerUse?.cliRuntime?.statusCmd).toBeUndefined()
    expect(computerUse?.cliRuntime?.probeCmd).toEqual(['--version'])
    const assets = computerUse?.cliRuntime?.assets ?? {}
    expect(Object.keys(assets).sort()).toEqual(['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64'])
    for (const asset of Object.values(assets)) {
      expect(asset?.layout).toBe('directory')
      expect(asset?.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(asset?.url).toMatch(
        /^https:\/\/github\.com\/trycua\/cua\/releases\/download\/cua-driver-rs-v0\.85\.0\/cua-driver-rs-0\.85\.0-/
      )
    }
    expect(assets['win32-x64']?.binaryRelPath).toBe('cua-driver.exe')
    expect(assets['darwin-arm64']?.binaryRelPath).toBe('cua-driver')
    expect(assets['darwin-arm64']?.archiveType).toBe('tar.gz')
    expect(assets['darwin-arm64']?.darwinAppBundleShim?.appBinaryRelPath).toBe(
      'CuaDriver.app/Contents/MacOS/cua-driver'
    )
    expect(assets['darwin-x64']?.darwinAppBundleShim?.appBinaryRelPath).toBe(
      'CuaDriver.app/Contents/MacOS/cua-driver'
    )
    expect(assets['linux-x64']?.binaryRelPath).toBe('cua-driver')
  })

  it('Google Flow 使用便携目录包、自定义状态超时与免初始化 3 步登录契约', () => {
    const flow = listPluginManifests().find((plugin) => plugin.id === 'flow')
    expect(flow?.carrier).toBe('cli')
    expect(flow?.category).toBe('media')
    expect(flow?.skills).toEqual(['flow-cli'])
    expect(flow?.cliRuntime?.pinnedVersion).toBe('0.123.0-portable.1')
    expect(flow?.cliRuntime?.initCmd).toBeUndefined()
    expect(flow?.cliRuntime?.loginCmd).toEqual(['auth', 'login', '--browser', 'chrome'])
    expect(flow?.cliRuntime?.logoutCmd).toEqual(['auth', 'logout', '--yes'])
    expect(flow?.cliRuntime?.statusTimeoutMs).toBe(30_000)
    const assets = flow?.cliRuntime?.assets ?? {}
    expect(assets['win32-x64']).toBeDefined()
    expect(assets['linux-x64']).toBeDefined()
    for (const asset of Object.values(assets)) {
      expect(asset?.layout).toBe('directory')
      expect(asset?.maxExtractedFiles).toBe(12000)
      expect(asset?.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(asset?.url).toMatch(
        /^https:\/\/github\.com\/max-doo\/multideck-flow-cli\/releases\/download\/v0\.123\.0-portable\.1\//
      )
    }
  })

  it('Agent Reach 使用便携目录包、JSON 版本探测、stopCmd 与免登录即用契约', () => {
    const reach = listPluginManifests().find((plugin) => plugin.id === 'agent-reach')
    expect(reach?.carrier).toBe('cli')
    expect(reach?.category).toBe('search')
    expect(reach?.auth.kind).toBe('none')
    expect(reach?.skills).toEqual(['agent-reach'])
    expect(reach?.cliRuntime?.pinnedVersion).toBe('1.6.3-portable.1')
    expect(reach?.cliRuntime?.probeCmd).toEqual(['version'])
    expect(reach?.cliRuntime?.statusCmd).toBeUndefined()
    expect(reach?.cliRuntime?.stopCmd).toEqual(['browser', 'stop'])
    expect(reach?.cliRuntime?.statusTimeoutMs).toBe(30_000)
    const assets = reach?.cliRuntime?.assets ?? {}
    expect(assets['win32-x64']).toBeDefined()
    expect(assets['linux-x64']).toBeDefined()
    for (const asset of Object.values(assets)) {
      expect(asset?.layout).toBe('directory')
      expect(asset?.maxExtractedFiles).toBe(12000)
      expect(asset?.sha256).toMatch(/^[a-f0-9]{64}$/)
      expect(asset?.url).toMatch(
        /^https:\/\/github\.com\/max-doo\/multideck-agent-reach-cli\/releases\/download\/v1\.6\.3-portable\.1\//
      )
    }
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
