import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { UpdateBuildConfig } from '../../updater/buildConfig'
import type { PluginManifest } from '../../../shared/types/plugin'
import {
  applyCliPluginIndex,
  parseCliPluginIndex,
  verifySignedCliPluginIndex
} from './pluginCliCatalog'

function testConfig(publicKeyPem: string | null): UpdateBuildConfig {
  return {
    mode: 'production',
    appId: 'com.multichat.app',
    repository: 'max-doo/MultiChat-desk',
    channel: 'stable',
    apiUrl: 'https://api.github.com/repos/max-doo/MultiDeck/releases/latest',
    latestPageUrl: 'https://github.com/max-doo/MultiDeck/releases/latest',
    releaseDownloadBase: 'https://github.com/max-doo/MultiDeck/releases/download',
    releasePageBase: 'https://github.com/max-doo/MultiDeck/releases/tag',
    allowedApiHosts: ['api.github.com', 'github.com'],
    allowedAssetHosts: ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'],
    assetProtocol: 'https:',
    publicKeyPem
  }
}

function makeFlowManifest(): PluginManifest {
  return {
    id: 'flow',
    name: 'Google Flow',
    vendor: 'Google Labs',
    category: 'media',
    description: 'test',
    icon: 'flow',
    carrier: 'cli',
    cliRuntime: {
      binaryName: 'gflow',
      pinnedVersion: '0.123.0-portable.1',
      assets: {
        'win32-x64': {
          url: 'https://github.com/max-doo/multideck-flow-cli/releases/download/v0.123.0-portable.1/gflow-0.123.0-portable.1-win32-x64.zip',
          sha256: 'a'.repeat(64),
          archiveType: 'zip',
          binaryRelPath: 'gflow.cmd',
          layout: 'directory',
          maxExtractedFiles: 12000
        }
      },
      probeCmd: ['--version'],
      statusCmd: ['auth', 'status']
    },
    skills: ['flow-cli'],
    auth: { modeId: 'cli', kind: 'cli-interactive' },
    version: 1
  }
}

describe('pluginCliCatalog', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  const config = testConfig(publicKeyPem)

  const sampleIndex = {
    schemaVersion: 1,
    generatedAt: '2026-12-26T12:00:00.000Z',
    plugins: {
      flow: {
        pinnedVersion: '0.124.0-portable.1',
        assets: {
          'win32-x64': {
            url: 'https://github.com/max-doo/multideck-flow-cli/releases/download/v0.124.0-portable.1/gflow-0.124.0-portable.1-win32-x64.zip',
            sha256: 'b'.repeat(64),
            archiveType: 'zip',
            binaryRelPath: 'gflow.cmd',
            layout: 'directory'
          }
        }
      }
    }
  }

  it('验签通过并正确解析合法索引', () => {
    const raw = Buffer.from(JSON.stringify(sampleIndex))
    const sig = sign(null, raw, privateKey).toString('base64')
    const result = verifySignedCliPluginIndex(raw, sig, publicKeyPem, config)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.index.plugins.flow?.pinnedVersion).toBe('0.124.0-portable.1')
    }
  })

  it('篡改内容后验签失败', () => {
    const raw = Buffer.from(JSON.stringify(sampleIndex))
    const sig = sign(null, raw, privateKey).toString('base64')
    const tampered = Buffer.from(JSON.stringify({ ...sampleIndex, generatedAt: '2026-12-27T00:00:00.000Z' }))
    const result = verifySignedCliPluginIndex(tampered, sig, publicKeyPem, config)
    expect(result.ok).toBe(false)
  })

  it('拒绝不在允许域名白名单内的下载地址', () => {
    const bad = {
      ...sampleIndex,
      plugins: {
        flow: {
          pinnedVersion: '0.124.0-portable.1',
          assets: {
            'win32-x64': {
              ...sampleIndex.plugins.flow.assets['win32-x64'],
              url: 'https://evil.example.com/gflow.zip'
            }
          }
        }
      }
    }
    expect(parseCliPluginIndex(bad, config)).toBeNull()
  })

  it('合并远端索引时更新版本与资产并保留内置 maxExtractedFiles 默认值', () => {
    const parsed = parseCliPluginIndex(sampleIndex, config)!
    const merged = applyCliPluginIndex(makeFlowManifest(), parsed)
    expect(merged.cliRuntime?.pinnedVersion).toBe('0.124.0-portable.1')
    expect(merged.cliRuntime?.assets['win32-x64']?.sha256).toBe('b'.repeat(64))
    expect(merged.cliRuntime?.assets['win32-x64']?.maxExtractedFiles).toBe(12000)
    expect(merged.cliRuntime?.probeCmd).toEqual(['--version'])
  })
})
