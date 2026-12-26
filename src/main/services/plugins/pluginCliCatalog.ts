import { createPublicKey, verify } from 'node:crypto'
import type {
  CliPluginIndex,
  CliPluginIndexEntry,
  CliPluginPlatformKey,
  CliRuntimeAsset,
  PluginManifest
} from '../../../shared/types/plugin'
import type { UpdateBuildConfig } from '../../updater/buildConfig'
import {
  assetRedirectPolicy,
  fetchWithValidatedRedirects,
  readLimitedResponseBody,
  withTransientCheckRetry
} from '../../updater/http'
import { validateAllowedAssetUrl } from '../../updater/manifest'

export const CLI_PLUGIN_INDEX_TAG = 'cli-plugin-index'
export const CLI_PLUGIN_INDEX_FILE = 'cli-plugin-index.json'
export const CLI_PLUGIN_SIGNATURE_FILE = 'cli-plugin-index.json.sig'
export const CLI_PLUGIN_INDEX_MAX_BYTES = 128 * 1024
export const CLI_PLUGIN_SIGNATURE_MAX_BYTES = 1024
export const CLI_PLUGIN_INDEX_TTL_MS = 10 * 60 * 1000

const MAX_ALLOWED_EXTRACTED_FILES = 50_000
const PLATFORM_KEYS: readonly CliPluginPlatformKey[] = [
  'win32-x64',
  'darwin-arm64',
  'darwin-x64',
  'linux-x64'
]

export function getCliPluginIndexUrl(config: UpdateBuildConfig): string {
  return `${config.releaseDownloadBase}/${encodeURIComponent(CLI_PLUGIN_INDEX_TAG)}/${CLI_PLUGIN_INDEX_FILE}?t=${Date.now()}`
}

export function getCliPluginSignatureUrl(config: UpdateBuildConfig): string {
  return `${config.releaseDownloadBase}/${encodeURIComponent(CLI_PLUGIN_INDEX_TAG)}/${CLI_PLUGIN_SIGNATURE_FILE}?t=${Date.now()}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const normalized = value.replace(/\\/g, '/')
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.startsWith('/') ||
    /^[A-Za-z]:\//.test(normalized) ||
    normalized.split('/').some((segment) => segment === '..' || segment === '')
  ) {
    return false
  }
  return true
}

function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value)
}

function isValidVersionString(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(value)
}

function parseCliAsset(raw: unknown, config: UpdateBuildConfig): CliRuntimeAsset | null {
  if (!isRecord(raw)) return null
  if (typeof raw.url !== 'string' || !validateAllowedAssetUrl(raw.url, config)) return null
  if (!isSha256Hex(raw.sha256)) return null
  if (raw.archiveType !== 'zip' && raw.archiveType !== 'tar.gz') return null
  if (!isSafeRelativePath(raw.binaryRelPath)) return null
  const asset: CliRuntimeAsset = {
    url: raw.url,
    sha256: raw.sha256.toLowerCase(),
    archiveType: raw.archiveType,
    binaryRelPath: raw.binaryRelPath
  }
  if (raw.layout !== undefined) {
    if (raw.layout !== 'directory') return null
    asset.layout = 'directory'
  }
  if (raw.maxExtractedFiles !== undefined) {
    if (
      typeof raw.maxExtractedFiles !== 'number' ||
      !Number.isSafeInteger(raw.maxExtractedFiles) ||
      raw.maxExtractedFiles <= 0 ||
      raw.maxExtractedFiles > MAX_ALLOWED_EXTRACTED_FILES
    ) {
      return null
    }
    asset.maxExtractedFiles = raw.maxExtractedFiles
  }
  if (raw.darwinAppBundleShim !== undefined) {
    if (
      !isRecord(raw.darwinAppBundleShim) ||
      !isSafeRelativePath(raw.darwinAppBundleShim.appBinaryRelPath)
    ) {
      return null
    }
    asset.darwinAppBundleShim = {
      appBinaryRelPath: raw.darwinAppBundleShim.appBinaryRelPath
    }
  }
  return asset
}

export function parseCliPluginIndex(
  value: unknown,
  config: UpdateBuildConfig
): CliPluginIndex | null {
  if (!isRecord(value)) return null
  if (value.schemaVersion !== 1) return null
  if (typeof value.generatedAt !== 'string' || Number.isNaN(Date.parse(value.generatedAt))) {
    return null
  }
  if (!isRecord(value.plugins)) return null
  const plugins: Record<string, CliPluginIndexEntry> = {}
  for (const [pluginId, rawEntry] of Object.entries(value.plugins)) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(pluginId)) return null
    if (!isRecord(rawEntry)) return null
    if (!isValidVersionString(rawEntry.pinnedVersion)) return null
    if (!isRecord(rawEntry.assets)) return null
    const assets: Partial<Record<CliPluginPlatformKey, CliRuntimeAsset>> = {}
    for (const [platform, rawAsset] of Object.entries(rawEntry.assets)) {
      if (!PLATFORM_KEYS.includes(platform as CliPluginPlatformKey)) return null
      const parsedAsset = parseCliAsset(rawAsset, config)
      if (!parsedAsset) return null
      assets[platform as CliPluginPlatformKey] = parsedAsset
    }
    if (Object.keys(assets).length === 0) return null
    plugins[pluginId] = {
      pinnedVersion: rawEntry.pinnedVersion,
      assets
    }
  }
  return {
    schemaVersion: 1,
    generatedAt: value.generatedAt,
    plugins
  }
}

export type CliPluginIndexVerificationResult =
  | { ok: true; index: CliPluginIndex }
  | { ok: false; error: string }

/** Ed25519 验签（与 OTA 及预览扩展同一公钥算法），签名覆盖索引原始字节。 */
export function verifySignedCliPluginIndex(
  rawIndex: Uint8Array,
  signatureText: string,
  publicKeyPem: string | null,
  config: UpdateBuildConfig
): CliPluginIndexVerificationResult {
  if (!publicKeyPem || !publicKeyPem.trim()) {
    return { ok: false, error: '未配置 CLI 插件索引验签公钥' }
  }
  if (rawIndex.byteLength === 0 || rawIndex.byteLength > CLI_PLUGIN_INDEX_MAX_BYTES) {
    return { ok: false, error: 'CLI 插件索引大小异常' }
  }
  const signatureTrimmed = signatureText.trim()
  if (
    signatureTrimmed.length === 0 ||
    signatureTrimmed.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(signatureTrimmed) ||
    Buffer.byteLength(signatureTrimmed, 'utf8') > CLI_PLUGIN_SIGNATURE_MAX_BYTES
  ) {
    return { ok: false, error: 'CLI 插件索引签名缺失或格式无效' }
  }
  const signature = Buffer.from(signatureTrimmed, 'base64')
  if (signature.length !== 64) {
    return { ok: false, error: 'CLI 插件索引签名格式无效' }
  }
  let key: ReturnType<typeof createPublicKey>
  try {
    key = createPublicKey(publicKeyPem)
  } catch {
    return { ok: false, error: 'CLI 插件索引验签公钥无效' }
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    return { ok: false, error: 'CLI 插件索引验签公钥类型无效' }
  }
  let valid = false
  try {
    valid = verify(null, Buffer.from(rawIndex), key, signature)
  } catch {
    valid = false
  }
  if (!valid) {
    return { ok: false, error: 'CLI 插件索引签名校验失败' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawIndex)) as unknown
  } catch {
    return { ok: false, error: 'CLI 插件索引不是有效 JSON' }
  }
  const index = parseCliPluginIndex(parsed, config)
  if (!index) {
    return { ok: false, error: 'CLI 插件索引格式无效' }
  }
  return { ok: true, index }
}

/**
 * 仅覆盖已登记 CLI 插件的 pinnedVersion 与平台下载资产，不新增插件、不改命令契约；
 * 若远端条目未显式提供 maxExtractedFiles / darwinAppBundleShim，沿用内置基线值。
 */
export function applyCliPluginIndex(
  manifest: PluginManifest,
  index: CliPluginIndex | null
): PluginManifest {
  if (!index || manifest.carrier !== 'cli' || !manifest.cliRuntime) return manifest
  const remote = index.plugins[manifest.id]
  if (!remote) return manifest
  const baseAssets = manifest.cliRuntime.assets
  const mergedAssets: Partial<Record<CliPluginPlatformKey, CliRuntimeAsset>> = { ...baseAssets }
  for (const key of PLATFORM_KEYS) {
    const remoteAsset = remote.assets[key]
    if (!remoteAsset) continue
    const baseAsset = baseAssets[key]
    mergedAssets[key] = {
      ...remoteAsset,
      ...(remoteAsset.layout === undefined && baseAsset?.layout ? { layout: baseAsset.layout } : {}),
      ...(remoteAsset.maxExtractedFiles === undefined && baseAsset?.maxExtractedFiles !== undefined
        ? { maxExtractedFiles: baseAsset.maxExtractedFiles }
        : {}),
      ...(remoteAsset.darwinAppBundleShim === undefined && baseAsset?.darwinAppBundleShim
        ? { darwinAppBundleShim: baseAsset.darwinAppBundleShim }
        : {})
    }
  }
  return {
    ...manifest,
    cliRuntime: {
      ...manifest.cliRuntime,
      pinnedVersion: remote.pinnedVersion,
      assets: mergedAssets
    }
  }
}

async function fetchSmallAsset(
  url: string,
  maxBytes: number,
  policy: ReturnType<typeof assetRedirectPolicy>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): Promise<Buffer> {
  return await withTransientCheckRetry(
    async (requestSignal) => {
      const { response } = await fetchWithValidatedRedirects(url, policy, { signal: requestSignal, fetchImpl })
      return await readLimitedResponseBody(response, maxBytes)
    },
    { signal: signal ?? new AbortController().signal, timeoutMs: 8_000, maxAttempts: 2, retryDelayMs: 500 }
  )
}

export class CliPluginCatalog {
  private cached: CliPluginIndex | null = null
  private fetchedAt = 0
  private inflight: Promise<CliPluginIndex | null> | null = null

  constructor(
    private readonly getConfig: () => UpdateBuildConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly ttlMs: number = CLI_PLUGIN_INDEX_TTL_MS
  ) {}

  public getCached(): CliPluginIndex | null {
    return this.cached
  }

  public isStale(): boolean {
    return !this.cached || Date.now() - this.fetchedAt > this.ttlMs
  }

  public async refresh(
    options: { force?: boolean; signal?: AbortSignal } = {}
  ): Promise<CliPluginIndex | null> {
    if (!options.force && this.cached && !this.isStale()) return this.cached
    if (this.inflight) return this.inflight
    const config = this.getConfig()
    if (!config.publicKeyPem || !config.publicKeyPem.trim()) return this.cached
    const task = (async () => {
      try {
        const policy = assetRedirectPolicy(config)
        const [raw, signature] = await Promise.all([
          fetchSmallAsset(
            getCliPluginIndexUrl(config),
            CLI_PLUGIN_INDEX_MAX_BYTES,
            policy,
            this.fetchImpl,
            options.signal
          ),
          fetchSmallAsset(
            getCliPluginSignatureUrl(config),
            CLI_PLUGIN_SIGNATURE_MAX_BYTES,
            policy,
            this.fetchImpl,
            options.signal
          )
        ])
        const verified = verifySignedCliPluginIndex(
          raw,
          signature.toString('utf8'),
          config.publicKeyPem,
          config
        )
        if (!verified.ok) {
          console.warn(`[CliPluginCatalog] ${verified.error}`)
          return this.cached
        }
        this.cached = verified.index
        this.fetchedAt = Date.now()
        return this.cached
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        console.warn(`[CliPluginCatalog] 刷新远程 CLI 插件索引失败，继续使用本地基线: ${message}`)
        return this.cached
      } finally {
        this.inflight = null
      }
    })()
    this.inflight = task
    return task
  }
}
