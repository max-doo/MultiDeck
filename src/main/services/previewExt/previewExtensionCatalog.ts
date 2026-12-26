import { createPublicKey, verify } from 'node:crypto'
import type { UpdateBuildConfig } from '../../updater/buildConfig'
import {
  assetRedirectPolicy,
  fetchWithValidatedRedirects,
  readLimitedResponseBody,
  withTransientCheckRetry
} from '../../updater/http'
import {
  PREVIEW_EXTENSION_IDS,
  PREVIEW_EXTENSION_INDEX_FILE,
  PREVIEW_EXTENSION_INDEX_TAG,
  PREVIEW_EXTENSION_SIGNATURE_FILE,
  isPreviewExtensionId,
  type PreviewExtensionExternalConverter,
  type PreviewExtensionIndex,
  type PreviewExtensionPackageEntry,
  type PreviewExtensionPlatform
} from '../../../shared/types/previewExtension'

export const PREVIEW_EXTENSION_INDEX_MAX_BYTES = 256 * 1024
export const PREVIEW_EXTENSION_SIGNATURE_MAX_BYTES = 1024

export function getPreviewExtensionIndexUrl(config: UpdateBuildConfig): string {
  // 固定 tag 的资源会被下载 CDN 缓存；索引/签名每次刷新都必须拿到最新版本，加时间戳绕过缓存。
  return `${config.releaseDownloadBase}/${encodeURIComponent(PREVIEW_EXTENSION_INDEX_TAG)}/${PREVIEW_EXTENSION_INDEX_FILE}?t=${Date.now()}`
}

export function getPreviewExtensionSignatureUrl(config: UpdateBuildConfig): string {
  return `${config.releaseDownloadBase}/${encodeURIComponent(PREVIEW_EXTENSION_INDEX_TAG)}/${PREVIEW_EXTENSION_SIGNATURE_FILE}?t=${Date.now()}`
}

export function normalizePreviewPlatform(platform: NodeJS.Platform, arch: string): PreviewExtensionPlatform {
  if (platform === 'win32' && arch === 'x64') return 'win32-x64'
  if (platform === 'win32' && arch === 'arm64') return 'win32-arm64'
  if (platform === 'darwin' && arch === 'arm64') return 'darwin-arm64'
  if (platform === 'darwin') return 'darwin-x64'
  if (arch === 'arm64') return 'linux-arm64'
  return 'linux-x64'
}

export function comparePreviewVersions(left: string, right: string): number | null {
  const parse = (value: string): bigint[] | null => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim())
    return match ? [BigInt(match[1]), BigInt(match[2]), BigInt(match[3])] : null
  }
  const a = parse(left)
  const b = parse(right)
  if (!a || !b) return null
  for (let index = 0; index < 3; index += 1) {
    if (a[index] > b[index]) return 1
    if (a[index] < b[index]) return -1
  }
  return 0
}

export function isAppVersionCompatible(appVersion: string, minAppVersion: string): boolean {
  const cmp = comparePreviewVersions(appVersion, minAppVersion)
  return cmp !== null && cmp >= 0
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function parsePackageEntry(raw: unknown): PreviewExtensionPackageEntry | null {
  if (!isRecord(raw)) return null
  if (!isPreviewExtensionId(raw.id)) return null
  if (typeof raw.version !== 'string' || comparePreviewVersions(raw.version, '0.0.0') === null) return null
  if (typeof raw.minAppVersion !== 'string' || comparePreviewVersions(raw.minAppVersion, '0.0.0') === null) return null
  if (typeof raw.bridgeVersion !== 'number' || !Number.isSafeInteger(raw.bridgeVersion) || raw.bridgeVersion < 1) return null
  if (typeof raw.url !== 'string' || typeof raw.sizeBytes !== 'number' || !Number.isSafeInteger(raw.sizeBytes) || raw.sizeBytes <= 0) return null
  if (!isSha256Hex(raw.sha256)) return null
  return {
    id: raw.id,
    version: raw.version,
    minAppVersion: raw.minAppVersion,
    bridgeVersion: raw.bridgeVersion,
    url: raw.url,
    sizeBytes: raw.sizeBytes,
    sha256: raw.sha256.toLowerCase()
  }
}

function parseExternalConverter(raw: unknown): PreviewExtensionExternalConverter | null {
  if (!isRecord(raw)) return null
  if (raw.id !== 'libredwg-win64' && raw.id !== 'blender-portable-win64') return null
  if (typeof raw.version !== 'string' || typeof raw.url !== 'string') return null
  if (!isPositiveSafeInteger(raw.sizeBytes) || !isSha256Hex(raw.sha256)) return null
  if (typeof raw.homepage !== 'string' || typeof raw.licenseNote !== 'string') return null
  return {
    id: raw.id,
    version: raw.version,
    url: raw.url,
    sizeBytes: raw.sizeBytes,
    sha256: raw.sha256.toLowerCase(),
    homepage: raw.homepage,
    licenseNote: raw.licenseNote
  }
}

/** 严格校验签名索引结构；任何未识别字段类型都拒绝，避免后续逻辑踩到脏数据。 */
export function parsePreviewExtensionIndex(value: unknown): PreviewExtensionIndex | null {
  if (!isRecord(value)) return null
  if (value.schemaVersion !== 1) return null
  if (typeof value.generatedAt !== 'string') return null
  if (!isRecord(value.packages)) return null
  const packages: Partial<Record<PreviewExtensionPlatform, PreviewExtensionPackageEntry[]>> = {}
  for (const [platform, entries] of Object.entries(value.packages)) {
    if (!Array.isArray(entries)) return null
    const parsed: PreviewExtensionPackageEntry[] = []
    const seenIds = new Set<string>()
    for (const entry of entries) {
      const pkg = parsePackageEntry(entry)
      if (!pkg) return null
      if (seenIds.has(pkg.id)) return null
      seenIds.add(pkg.id)
      if (!(PREVIEW_EXTENSION_IDS as readonly string[]).includes(pkg.id)) return null
      parsed.push(pkg)
    }
    packages[platform as PreviewExtensionPlatform] = parsed
  }
  let externalTools: PreviewExtensionIndex['externalTools']
  if (value.externalTools !== undefined) {
    if (!isRecord(value.externalTools)) return null
    if (value.externalTools.dwgConverter !== undefined) {
      const converter = parseExternalConverter(value.externalTools.dwgConverter)
      if (!converter) return null
      externalTools = { ...externalTools, dwgConverter: converter }
    }
    if (value.externalTools.blenderPortable !== undefined) {
      const blenderPortable = parseExternalConverter(value.externalTools.blenderPortable)
      if (!blenderPortable || blenderPortable.id !== 'blender-portable-win64') return null
      externalTools = { ...externalTools, blenderPortable }
    }
  }
  return { schemaVersion: 1, generatedAt: value.generatedAt, packages, externalTools }
}

export type PreviewIndexVerificationResult =
  | { ok: true; index: PreviewExtensionIndex }
  | { ok: false; error: string }

/** Ed25519 验签（与 OTA manifest 同一算法），签名覆盖索引原始字节。 */
export function verifySignedPreviewExtensionIndex(
  rawIndex: Uint8Array,
  signatureText: string,
  publicKeyPem: string | null
): PreviewIndexVerificationResult {
  if (!publicKeyPem || !publicKeyPem.trim()) {
    return { ok: false, error: '未配置扩展验签公钥' }
  }
  if (rawIndex.byteLength === 0 || rawIndex.byteLength > PREVIEW_EXTENSION_INDEX_MAX_BYTES) {
    return { ok: false, error: '扩展索引大小异常' }
  }
  const signatureTrimmed = signatureText.trim()
  if (
    signatureTrimmed.length === 0 ||
    signatureTrimmed.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(signatureTrimmed) ||
    Buffer.byteLength(signatureTrimmed, 'utf8') > PREVIEW_EXTENSION_SIGNATURE_MAX_BYTES
  ) {
    return { ok: false, error: '扩展索引签名缺失或格式无效' }
  }
  const signature = Buffer.from(signatureTrimmed, 'base64')
  if (signature.length !== 64) {
    return { ok: false, error: '扩展索引签名格式无效' }
  }
  let key: ReturnType<typeof createPublicKey>
  try {
    key = createPublicKey(publicKeyPem)
  } catch {
    return { ok: false, error: '扩展验签公钥无效' }
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    return { ok: false, error: '扩展验签公钥类型无效' }
  }
  let valid = false
  try {
    valid = verify(null, Buffer.from(rawIndex), key, signature)
  } catch {
    valid = false
  }
  if (!valid) return { ok: false, error: '扩展索引签名校验失败' }

  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawIndex)) as unknown
  } catch {
    return { ok: false, error: '扩展索引不是有效 JSON' }
  }
  const index = parsePreviewExtensionIndex(parsed)
  if (!index) return { ok: false, error: '扩展索引格式无效' }
  return { ok: true, index }
}

export async function fetchSignedPreviewExtensionIndex(
  config: UpdateBuildConfig,
  options: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {}
): Promise<PreviewExtensionIndex> {
  const policy = assetRedirectPolicy(config)
  const fetchImpl = options.fetchImpl ?? fetch
  const raw = await fetchSmallAsset(getPreviewExtensionIndexUrl(config), PREVIEW_EXTENSION_INDEX_MAX_BYTES, policy, fetchImpl, options.signal)
  const signature = await fetchSmallAsset(getPreviewExtensionSignatureUrl(config), PREVIEW_EXTENSION_SIGNATURE_MAX_BYTES, policy, fetchImpl, options.signal)
  const result = verifySignedPreviewExtensionIndex(raw, signature.toString('utf8'), config.publicKeyPem)
  if (!result.ok) throw new Error(result.error)
  return result.index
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
    { signal: signal ?? new AbortController().signal, timeoutMs: 10_000, maxAttempts: 4, retryDelayMs: 700 }
  )
}

export function findPackageEntry(
  index: PreviewExtensionIndex,
  platform: PreviewExtensionPlatform,
  id: string
): PreviewExtensionPackageEntry | null {
  const entries = index.packages[platform]
  if (!entries) return null
  return entries.find((entry) => entry.id === id) ?? null
}
