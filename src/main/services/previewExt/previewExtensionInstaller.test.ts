import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateBuildConfig } from '../../updater/buildConfig'
import {
  fetchSignedPreviewExtensionIndex,
  verifySignedPreviewExtensionIndex,
  type PreviewIndexVerificationResult
} from './previewExtensionCatalog'
import {
  PreviewExtensionInstaller,
  extractZipToDirectory,
  isSymlinkZipEntry,
  normalizeZipEntryPath,
  readInstalledManifest,
  sha256Hex
} from './previewExtensionInstaller'
import { PreviewExtensionService } from './previewExtensionService'
import { authorizeWorkspaceRoot } from '../workbenchService'
import {
  PREVIEW_EXTENSION_INDEX_FILE,
  PREVIEW_EXTENSION_SIGNATURE_FILE,
  type PreviewExtensionEvent,
  type PreviewExtensionIndex,
  type PreviewExtensionInstallState
} from '../../../shared/types/previewExtension'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  BrowserWindow: {},
  nativeImage: {}
}))

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'preview-ext-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

const keys = generateKeyPairSync('ed25519')
const publicKeyPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()

function makeBuildConfig(overrides: Partial<UpdateBuildConfig> = {}): UpdateBuildConfig {
  return {
    mode: 'production',
    appId: 'com.multichat.app',
    repository: 'max-doo/MultiChat-desk',
    channel: 'stable',
    apiUrl: 'https://example.test/api',
    latestPageUrl: 'https://example.test/latest',
    releaseDownloadBase: 'https://example.test/releases/download',
    releasePageBase: 'https://example.test/releases/tag',
    allowedApiHosts: ['example.test'],
    allowedAssetHosts: ['example.test'],
    assetProtocol: 'https:',
    publicKeyPem,
    ...overrides
  }
}

interface PackageOptions {
  id?: string
  version?: string
  manifestId?: string
  manifestVersion?: string
  extensions?: string[]
  twoD?: boolean
  threeD?: boolean
  extraEntries?: Record<string, string>
  includeTools?: boolean
}

async function makePackageZip(options: PackageOptions = {}): Promise<Buffer> {
  const id = options.id ?? 'preview-dxf'
  const version = options.version ?? '1.0.0'
  const files: Record<string, string> = {
    'index.html': '<!doctype html><html><body><script src="./renderer.js"></script></body></html>',
    'renderer.js': 'console.log("renderer")',
    'parser.worker.js': 'self.onmessage = () => {}'
  }
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content)
  for (const [name, content] of Object.entries(options.extraEntries ?? {})) zip.file(name, content)
  if (options.includeTools) zip.file('tools/win32-x64/evil.exe', 'evil')
  const manifest = {
    schemaVersion: 1,
    id: options.manifestId ?? id,
    version: options.manifestVersion ?? version,
    minAppVersion: '1.0.0',
    bridgeVersion: 1,
    displayName:
      id === 'preview-psd'
        ? 'Photoshop PSD 预览'
        : id === 'preview-tiff'
          ? 'TIFF 图像预览'
          : 'DXF 预览',
    extensions: options.extensions ?? ['.dxf'],
    downloadSizeBytes: 1024,
    fileSizeLimitBytes: 8 * 1024 * 1024,
    twoD: options.twoD ?? true,
    threeD: options.threeD ?? true,
    entry: 'index.html',
    files: Object.fromEntries(Object.entries(files).map(([name, content]) => [name, { size: Buffer.byteLength(content) }]))
  }
  zip.file('extension.json', JSON.stringify(manifest))
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

interface IndexFixture {
  index: PreviewExtensionIndex
  raw: Buffer
  signature: string
  zipBytes: Buffer
}

async function makeIndexFixture(options: PackageOptions & { sha?: string; sizeBytes?: number } = {}): Promise<IndexFixture> {
  const zipBytes = await makePackageZip(options)
  const id = (options.id ?? 'preview-dxf') as 'preview-dxf'
  const version = options.version ?? '1.0.0'
  const index: PreviewExtensionIndex = {
    schemaVersion: 1,
    generatedAt: '2026-12-24T00:00:00.000Z',
    packages: {
      'win32-x64': [
        {
          id,
          version,
          minAppVersion: '1.0.0',
          bridgeVersion: 1,
          url: `https://example.test/releases/download/preview-extensions/${id}-${version}.zip`,
          sizeBytes: options.sizeBytes ?? zipBytes.byteLength,
          sha256: options.sha ?? sha256Hex(zipBytes)
        }
      ]
    }
  }
  const raw = Buffer.from(JSON.stringify(index))
  const signature = sign(null, raw, keys.privateKey).toString('base64')
  return { index, raw, signature, zipBytes }
}

function createFetch(fixture: IndexFixture, overrides: Record<string, Buffer | string> = {}): typeof fetch {
  const map = new Map<string, Buffer>()
  map.set('https://example.test/releases/download/preview-extensions/preview-ext-index.json', fixture.raw)
  map.set('https://example.test/releases/download/preview-extensions/preview-ext-index.json.sig', Buffer.from(fixture.signature))
  const entry = fixture.index.packages['win32-x64']?.[0]
  if (entry) map.set(entry.url, fixture.zipBytes)
  for (const [url, data] of Object.entries(overrides)) map.set(url, Buffer.from(data))
  const impl = (async (input: RequestInfo | URL) => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    // 索引/签名请求带时间戳查询串绕过 CDN 缓存，匹配夹具时忽略查询串
    const data = map.get(rawUrl.replace(/\?.*$/, ''))
    if (!data) return new Response('not found', { status: 404 })
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: { 'content-length': String(data.byteLength) }
    })
  }) as typeof fetch
  return impl
}

describe('签名索引校验', () => {
  it('合法签名索引通过校验', async () => {
    const fixture = await makeIndexFixture()
    const result = verifySignedPreviewExtensionIndex(fixture.raw, fixture.signature, publicKeyPem)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.index.packages['win32-x64']?.[0]?.id).toBe('preview-dxf')
  })

  it('篡改索引或签名被拒绝', async () => {
    const fixture = await makeIndexFixture()
    const tampered = Buffer.from(fixture.raw.toString('utf8').replace('1.0.0', '1.0.1'))
    const result: PreviewIndexVerificationResult = verifySignedPreviewExtensionIndex(tampered, fixture.signature, publicKeyPem)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain('签名')
    const badSig = Buffer.from(fixture.signature, 'base64')
    badSig[0] ^= 1
    expect(verifySignedPreviewExtensionIndex(fixture.raw, badSig.toString('base64'), publicKeyPem).ok).toBe(false)
  })

  it('未配置验签公钥时明确报错且不跳过验签', async () => {
    const fixture = await makeIndexFixture()
    const result = verifySignedPreviewExtensionIndex(fixture.raw, fixture.signature, null)
    expect(result).toEqual({ ok: false, error: '未配置扩展验签公钥' })
  })

  it('fetchSignedPreviewExtensionIndex 拉取索引与签名', async () => {
    const fixture = await makeIndexFixture()
    const index = await fetchSignedPreviewExtensionIndex(makeBuildConfig(), { fetchImpl: createFetch(fixture) })
    expect(index.packages['win32-x64']?.[0]?.sha256).toBe(sha256Hex(fixture.zipBytes))
  })
})

describe('zip 解压安全', () => {
  it('拒绝路径穿越、绝对路径与盘符', () => {
    expect(normalizeZipEntryPath('../evil.txt').unsafe).toBe(true)
    expect(normalizeZipEntryPath('/etc/passwd').unsafe).toBe(true)
    expect(normalizeZipEntryPath('C:\\Windows\\evil.dll').unsafe).toBe(true)
    expect(normalizeZipEntryPath('assets/ok.js').unsafe).toBe(false)
  })

  it('识别符号链接条目', () => {
    expect(isSymlinkZipEntry({ unixPermissions: 0o120777 })).toBe(true)
    expect(isSymlinkZipEntry({ unixPermissions: 0o100644 })).toBe(false)
    expect(isSymlinkZipEntry({ unixPermissions: null })).toBe(false)
  })

  it('真实解压拒绝符号链接与路径穿越条目', async () => {
    const target = await makeTempDir()
    const makeZipLike = (name: string, unixPermissions?: number) =>
      ({
        files: {
          [name]: {
            name,
            dir: false,
            unixPermissions,
            async: async () => new Uint8Array([1, 2, 3])
          }
        }
      }) as unknown as JSZip
    await expect(extractZipToDirectory(makeZipLike('link.js', 0o120777), target)).rejects.toThrow('符号链接')
    await expect(extractZipToDirectory(makeZipLike('../escape.txt'), target)).rejects.toThrow('不安全的路径')
  })

  it('按真实解压字节数与文件数限额', async () => {
    const target = await makeTempDir()
    const zip = await JSZip.loadAsync(await makePackageZip())
    await expect(extractZipToDirectory(zip, target, { maxTotalBytes: 10 })).rejects.toThrow('总量')
    const target2 = await makeTempDir()
    await expect(extractZipToDirectory(zip, target2, { maxFiles: 1 })).rejects.toThrow('数量')
  })
})

describe('PreviewExtensionInstaller', () => {
  async function createInstaller(options: {
    installRoot: string
    fixture: IndexFixture
    appVersion?: string
    zipLimits?: { maxTotalBytes?: number; maxFiles?: number }
    uploadRoot?: string
  }): Promise<PreviewExtensionInstaller> {
    return new PreviewExtensionInstaller({
      installRoot: options.installRoot,
      getBuildConfig: () => makeBuildConfig(),
      appVersion: options.appVersion ?? '1.0.0',
      platform: 'win32-x64',
      fetchImpl: createFetch(options.fixture),
      stallTimeoutMs: 2000,
      zipLimits: options.zipLimits
    })
  }

  it('安装成功：解压校验并原子落盘', async () => {
    const installRoot = await makeTempDir()
    const fixture = await makeIndexFixture()
    const installer = await createInstaller({ installRoot, fixture })
    await installer.fetchIndex()
    const progress: string[] = []
    const installed = await installer.install('preview-dxf', undefined, (p) => progress.push(p.phase))
    expect(installed.version).toBe('1.0.0')
    expect(progress).toContain('downloading')
    expect(progress).toContain('verifying')
    expect(progress).toContain('extracting')
    const manifest = await readInstalledManifest(installed.dir, { id: 'preview-dxf', version: '1.0.0' })
    expect(manifest?.files['renderer.js']?.size).toBeGreaterThan(0)
    expect(await readdir(installed.dir)).toContain('renderer.js')
    // .tmp 不残留
    expect(await readdir(join(installRoot, '.tmp')).catch(() => [])).toEqual([])
  })

  it('zip SHA-256 不符时拒绝且无残留', async () => {
    const installRoot = await makeTempDir()
    const fixture = await makeIndexFixture({ sha: 'a'.repeat(64) })
    const installer = await createInstaller({ installRoot, fixture })
    await installer.fetchIndex()
    await expect(installer.install('preview-dxf', undefined, () => undefined)).rejects.toThrow('SHA-256')
    expect(await readdir(join(installRoot, 'preview-dxf')).catch(() => [])).toEqual([])
    expect(await readdir(join(installRoot, '.tmp')).catch(() => [])).toEqual([])
  })

  it('包内 id/version 与索引不一致时拒绝', async () => {
    const installRoot = await makeTempDir()
    const fixture = await makeIndexFixture({ manifestVersion: '9.9.9' })
    const installer = await createInstaller({ installRoot, fixture })
    await installer.fetchIndex()
    await expect(installer.install('preview-dxf', undefined, () => undefined)).rejects.toThrow('不一致')
    expect(await readdir(join(installRoot, 'preview-dxf')).catch(() => [])).toEqual([])
  })

  it('zip slip 与 tools/ 未声明文件被拒绝', async () => {
    const installRoot = await makeTempDir()
    const slip = await makeIndexFixture({ extraEntries: { '../evil.txt': 'x' } })
    const slipInstaller = await createInstaller({ installRoot, fixture: slip })
    await slipInstaller.fetchIndex()
    await expect(slipInstaller.install('preview-dxf', undefined, () => undefined)).rejects.toThrow('不安全的路径')

    const installRoot2 = await makeTempDir()
    const tools = await makeIndexFixture({ includeTools: true })
    const toolsInstaller = await createInstaller({ installRoot: installRoot2, fixture: tools })
    await toolsInstaller.fetchIndex()
    await expect(toolsInstaller.install('preview-dxf', undefined, () => undefined)).rejects.toThrow('白名单')
  })

  it('真实解压字节超限时失败并清理临时目录', async () => {
    const installRoot = await makeTempDir()
    const fixture = await makeIndexFixture()
    const installer = await createInstaller({ installRoot, fixture, zipLimits: { maxTotalBytes: 10 } })
    await installer.fetchIndex()
    await expect(installer.install('preview-dxf', undefined, () => undefined)).rejects.toThrow('总量')
    expect(await readdir(join(installRoot, '.tmp')).catch(() => [])).toEqual([])
  })

  it('升级失败时保留旧版本与旧目录', async () => {
    const installRoot = await makeTempDir()
    const fixture = await makeIndexFixture()
    const installer = await createInstaller({ installRoot, fixture })
    await installer.fetchIndex()
    const first = await installer.install('preview-dxf', undefined, () => undefined)
    expect(first.version).toBe('1.0.0')

    // 新版本包损坏（不是有效 zip），但哈希与索引一致
    const broken = await makeIndexFixture({ version: '1.1.0' })
    const rawBroken = Buffer.from('not a zip file at all')
    broken.zipBytes = rawBroken
    const entry = broken.index.packages['win32-x64']![0]
    entry.sha256 = sha256Hex(rawBroken)
    entry.sizeBytes = rawBroken.byteLength
    const raw = Buffer.from(JSON.stringify(broken.index))
    broken.raw = raw
    broken.signature = sign(null, raw, keys.privateKey).toString('base64')
    const upgradeInstaller = await createInstaller({ installRoot, fixture: broken })
    await upgradeInstaller.fetchIndex()
    await expect(upgradeInstaller.install('preview-dxf', undefined, () => undefined)).rejects.toThrow('zip')
    expect(await readInstalledManifest(join(installRoot, 'preview-dxf', '1.0.0'), { id: 'preview-dxf', version: '1.0.0' })).not.toBeNull()
    expect(await readdir(join(installRoot, '.tmp'))).toEqual([])
  })

  it('启动对账清理 .tmp 与失效记录，保留完整记录', async () => {
    const installRoot = await makeTempDir()
    const fixture = await makeIndexFixture()
    const installer = await createInstaller({ installRoot, fixture })
    await installer.fetchIndex()
    const installed = await installer.install('preview-dxf', undefined, () => undefined)
    await mkdir(join(installRoot, '.tmp'), { recursive: true })
    await writeFile(join(installRoot, '.tmp', 'leftover.part'), 'x')
    const state: PreviewExtensionInstallState = {
      'preview-dxf': { installedVersion: '1.0.0', installedAt: 1, enabled: true, bridgeVersion: 1 },
      'preview-3dm': { installedVersion: '1.0.0', installedAt: 1, enabled: true, bridgeVersion: 1 }
    }
    const result = await installer.reconcile(state)
    expect(result.state['preview-dxf']?.installedVersion).toBe('1.0.0')
    expect(result.state['preview-3dm']).toBeUndefined()
    expect(result.removed).toEqual(['preview-3dm'])
    expect(await readdir(join(installRoot, '.tmp')).catch(() => [])).toEqual([])
    expect(installed.dir).toBeTruthy()
    expect(await readFile(join(installed.dir, 'extension.json'), 'utf8')).toContain('preview-dxf')
  })
})

describe('PreviewExtensionService', () => {
  async function createService(fixture: IndexFixture): Promise<{
    service: PreviewExtensionService
    installRoot: string
    events: PreviewExtensionEvent[]
    getState: () => PreviewExtensionInstallState
  }> {
    const installRoot = await makeTempDir()
    const cacheRoot = await makeTempDir()
    let state: PreviewExtensionInstallState = {}
    const events: PreviewExtensionEvent[] = []
    const service = new PreviewExtensionService({
      installRoot,
      cacheRoot,
      getBuildConfig: () => makeBuildConfig(),
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      appVersion: '1.0.0',
      platform: 'win32-x64',
      fetchImpl: createFetch(fixture),
      emit: (event) => events.push(event)
    })
    await service.init()
    return { service, installRoot, events, getState: () => state }
  }

  it('安装后启用可读，禁用/卸载立即切断资源访问并清理记录', async () => {
    const fixture = await makeIndexFixture()
    const { service, installRoot, events, getState } = await createService(fixture)

    const before = await service.list()
    expect(before.items).toHaveLength(6)
    expect(before.items.every((item) => item.status === 'not_installed')).toBe(true)
    expect(before.catalog.error).toBeUndefined()

    const refreshed = await service.refreshCatalog()
    expect(refreshed.catalog.error).toBeUndefined()
    expect(refreshed.items.find((item) => item.id === 'preview-dxf')?.downloadSizeBytes).toBe(fixture.zipBytes.byteLength)

    const installed = await service.install('preview-dxf')
    expect(installed.version).toBe('1.0.0')
    expect(getState()['preview-dxf']).toMatchObject({ installedVersion: '1.0.0', enabled: true, bridgeVersion: 1 })
    expect(await service.getEnabledExtension('preview-dxf', '1.0.0')).not.toBeNull()
    expect(await service.getEnabledExtension('preview-dxf', '9.9.9')).toBeNull()

    await service.setEnabled('preview-dxf', false)
    expect(await service.getEnabledExtension('preview-dxf', '1.0.0')).toBeNull()
    expect(events.some((event) => event.type === 'close-preview' && event.id === 'preview-dxf')).toBe(true)

    await service.setEnabled('preview-dxf', true)
    expect(await service.getEnabledExtension('preview-dxf', '1.0.0')).not.toBeNull()

    await service.uninstall('preview-dxf')
    expect(getState()['preview-dxf']).toBeUndefined()
    expect(await service.getEnabledExtension('preview-dxf', '1.0.0')).toBeNull()
    expect(await readdir(join(installRoot, 'preview-dxf')).catch(() => [])).toEqual([])
    expect(events.filter((event) => event.type === 'close-preview')).toHaveLength(2)
  })

  it('未安装扩展拒绝 prepareFile', async () => {
    const fixture = await makeIndexFixture()
    const { service } = await createService(fixture)
    await expect(
      service.prepareFile({ workspaceRoot: tmpdir(), relativePath: 'a.3dm', extensionId: 'preview-3dm' })
    ).rejects.toThrow('尚未安装')
  })

  it('preview-psd 支持安装、读取 .psd/.psb 字节、拒绝不匹配后缀并可卸载', async () => {
    const fixture = await makeIndexFixture({
      id: 'preview-psd',
      version: '1.0.0',
      extensions: ['.psd', '.psb'],
      twoD: true,
      threeD: false
    })
    const { service, installRoot, getState } = await createService(fixture)
    const workspaceRoot = await makeTempDir()
    authorizeWorkspaceRoot(workspaceRoot)
    const psdBytes = Buffer.from('8BPS\x00\x01\x00\x00\x00\x00')
    const psbBytes = Buffer.from('8BPS\x00\x02\x00\x00\x00\x00')
    await writeFile(join(workspaceRoot, 'sample.psd'), psdBytes)
    await writeFile(join(workspaceRoot, 'large.psb'), psbBytes)
    await writeFile(join(workspaceRoot, 'wrong.dxf'), '0\nEOF\n', 'utf8')

    await service.install('preview-psd')
    expect(getState()['preview-psd']).toMatchObject({ installedVersion: '1.0.0', enabled: true, bridgeVersion: 1 })

    const preparedPsd = await service.prepareFile({
      workspaceRoot,
      relativePath: 'sample.psd',
      extensionId: 'preview-psd'
    })
    expect(preparedPsd.needsConverter).toBeFalsy()
    if (!preparedPsd.needsConverter) {
      expect(Buffer.from(preparedPsd.bytes)).toEqual(psdBytes)
    }

    const preparedPsb = await service.prepareFile({
      workspaceRoot,
      relativePath: 'large.psb',
      extensionId: 'preview-psd'
    })
    expect(preparedPsb.needsConverter).toBeFalsy()
    if (!preparedPsb.needsConverter) {
      expect(Buffer.from(preparedPsb.bytes)).toEqual(psbBytes)
    }

    await expect(
      service.prepareFile({
        workspaceRoot,
        relativePath: 'wrong.dxf',
        extensionId: 'preview-psd'
      })
    ).rejects.toThrow('不匹配')

    await service.uninstall('preview-psd')
    expect(getState()['preview-psd']).toBeUndefined()
    expect(await readdir(join(installRoot, 'preview-psd')).catch(() => [])).toEqual([])
  })

  it('preview-tiff 支持安装、读取 .tif/.tiff 字节、拒绝不匹配后缀并可卸载', async () => {
    const fixture = await makeIndexFixture({
      id: 'preview-tiff',
      version: '1.0.0',
      extensions: ['.tif', '.tiff'],
      twoD: true,
      threeD: false
    })
    const { service, installRoot, getState } = await createService(fixture)
    const workspaceRoot = await makeTempDir()
    authorizeWorkspaceRoot(workspaceRoot)
    const tifBytes = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00])
    const tiffBytes = Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08])
    await writeFile(join(workspaceRoot, 'scan.tif'), tifBytes)
    await writeFile(join(workspaceRoot, 'photo.tiff'), tiffBytes)
    await writeFile(join(workspaceRoot, 'wrong.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    await service.install('preview-tiff')
    expect(getState()['preview-tiff']).toMatchObject({ installedVersion: '1.0.0', enabled: true, bridgeVersion: 1 })

    const preparedTif = await service.prepareFile({
      workspaceRoot,
      relativePath: 'scan.tif',
      extensionId: 'preview-tiff'
    })
    expect(preparedTif.needsConverter).toBeFalsy()
    if (!preparedTif.needsConverter) {
      expect(Buffer.from(preparedTif.bytes)).toEqual(tifBytes)
    }

    const preparedTiff = await service.prepareFile({
      workspaceRoot,
      relativePath: 'photo.tiff',
      extensionId: 'preview-tiff'
    })
    expect(preparedTiff.needsConverter).toBeFalsy()
    if (!preparedTiff.needsConverter) {
      expect(Buffer.from(preparedTiff.bytes)).toEqual(tiffBytes)
    }

    await expect(
      service.prepareFile({
        workspaceRoot,
        relativePath: 'wrong.png',
        extensionId: 'preview-tiff'
      })
    ).rejects.toThrow('不匹配')

    await service.uninstall('preview-tiff')
    expect(getState()['preview-tiff']).toBeUndefined()
    expect(await readdir(join(installRoot, 'preview-tiff')).catch(() => [])).toEqual([])
  })

  it('慢网/挂起网络不阻塞 list() 且 dispose() 可中止挂起请求', async () => {
    const installRoot = await makeTempDir()
    const cacheRoot = await makeTempDir()
    let aborted = false
    let fetchCalls = 0
    const service = new PreviewExtensionService({
      installRoot,
      cacheRoot,
      getBuildConfig: () => makeBuildConfig(),
      readState: () => ({}),
      writeState: () => undefined,
      appVersion: '1.0.0',
      platform: 'win32-x64',
      fetchImpl: (async (_input, init) => {
        fetchCalls += 1
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            aborted = true
            reject(new Error('aborted'))
          })
        })
      }) as typeof fetch,
      emit: () => undefined
    })
    await service.init()

    const startedAt = Date.now()
    const result = await service.list()
    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(result.items).toHaveLength(6)
    expect(fetchCalls).toBe(1)

    await service.dispose()
    expect(aborted).toBe(true)
  })

  it('后台刷新完成后经 catalog-updated 推送最新 items 与更新状态', async () => {
    const v1 = await makeIndexFixture({ version: '1.0.0' })
    const v2 = await makeIndexFixture({ version: '1.0.1' })
    const installRoot = await makeTempDir()
    const cacheRoot = await makeTempDir()
    let state: PreviewExtensionInstallState = {}
    let releaseCatalogFetch!: () => void
    let indexFetchCount = 0

    const service = new PreviewExtensionService({
      installRoot,
      cacheRoot,
      getBuildConfig: () => makeBuildConfig(),
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      appVersion: '1.0.0',
      platform: 'win32-x64',
      fetchImpl: createFetch(v1),
      emit: () => undefined
    })
    await service.init()
    await service.install('preview-dxf')

    // 模拟冷启动新服务：本地已安装 1.0.0，内存无索引缓存
    const coldEvents: PreviewExtensionEvent[] = []
    const coldService = new PreviewExtensionService({
      installRoot,
      cacheRoot,
      getBuildConfig: () => makeBuildConfig(),
      readState: () => state,
      writeState: (next) => {
        state = next
      },
      appVersion: '1.0.0',
      platform: 'win32-x64',
      fetchImpl: (async (input, init) => {
        const url = String(input)
        if (url.includes(PREVIEW_EXTENSION_SIGNATURE_FILE)) {
          return new Response(v2.signature, { status: 200 })
        }
        if (url.includes(PREVIEW_EXTENSION_INDEX_FILE)) {
          indexFetchCount += 1
          await new Promise<void>((resolve, reject) => {
            releaseCatalogFetch = resolve
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
          })
          return new Response(new Uint8Array(v2.raw), { status: 200 })
        }
        return new Response('Not Found', { status: 404 })
      }) as typeof fetch,
      emit: (event) => coldEvents.push(event)
    })
    await coldService.init()

    const immediate = await coldService.list()
    expect(immediate.items.find((item) => item.id === 'preview-dxf')).toMatchObject({
      status: 'installed',
      enabled: true,
      installedVersion: '1.0.0',
      availableVersion: null
    })
    expect(indexFetchCount).toBe(1)

    // 重复调用 list() 走单飞，不重复发请求
    await coldService.list()
    expect(indexFetchCount).toBe(1)

    releaseCatalogFetch()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const catalogEvent = coldEvents.find((event) => event.type === 'catalog-updated')
    expect(catalogEvent?.type).toBe('catalog-updated')
    if (catalogEvent?.type === 'catalog-updated') {
      expect(catalogEvent.catalog.updatedAt).not.toBeNull()
      expect(catalogEvent.catalog.error).toBeUndefined()
      expect(catalogEvent.items?.find((item) => item.id === 'preview-dxf')).toMatchObject({
        status: 'needs_update',
        installedVersion: '1.0.0',
        availableVersion: '1.0.1'
      })
      expect(catalogEvent.items?.find((item) => item.id === 'preview-3dm')?.downloadSizeBytes).toBe(
        v2.index.packages['win32-x64']?.find((entry) => entry.id === 'preview-3dm')?.sizeBytes ?? null
      )
    }

    // 缓存命中后不再重复拉取
    await coldService.list()
    expect(indexFetchCount).toBe(1)
    await coldService.dispose()
    await service.dispose()
  })

  it('离线失败不阻塞 list()、30s 内退避不重发，显式 refreshCatalog() 可立即重试并覆盖', async () => {
    const fixture = await makeIndexFixture()
    const installRoot = await makeTempDir()
    const cacheRoot = await makeTempDir()
    const events: PreviewExtensionEvent[] = []
    let now = 1_000_000
    let online = false
    let fetchCalls = 0
    const service = new PreviewExtensionService({
      installRoot,
      cacheRoot,
      getBuildConfig: () => makeBuildConfig(),
      readState: () => ({}),
      writeState: () => undefined,
      appVersion: '1.0.0',
      platform: 'win32-x64',
      now: () => now,
      fetchImpl: (async (input) => {
        const url = String(input)
        if (!url.includes(PREVIEW_EXTENSION_SIGNATURE_FILE) && url.includes(PREVIEW_EXTENSION_INDEX_FILE)) {
          fetchCalls += 1
          if (!online) return new Response('Offline', { status: 404 })
        }
        if (!online) return new Response('Offline', { status: 404 })
        return createFetch(fixture)(input)
      }) as typeof fetch,
      emit: (event) => events.push(event)
    })
    await service.init()

    const first = await service.list()
    expect(first.items).toHaveLength(6)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const errEvent = events.find((event) => event.type === 'catalog-updated')
    expect(errEvent?.type).toBe('catalog-updated')
    if (errEvent?.type === 'catalog-updated') {
      expect(errEvent.catalog.error).toBeTruthy()
    }
    const callsAfterFirstFailure = fetchCalls
    expect(callsAfterFirstFailure).toBeGreaterThanOrEqual(1)

    // 30s 内再次 list() 遵守退避，不重发请求
    now += 10_000
    await service.list()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fetchCalls).toBe(callsAfterFirstFailure)

    // 显式 refreshCatalog() 绕过退避并立即刷新成功
    online = true
    const refreshed = await service.refreshCatalog()
    expect(fetchCalls).toBe(callsAfterFirstFailure + 1)
    expect(refreshed.catalog.error).toBeUndefined()
    expect(refreshed.catalog.updatedAt).toBe(now)
    expect(refreshed.items.find((item) => item.id === 'preview-dxf')?.downloadSizeBytes).toBe(fixture.zipBytes.byteLength)
    await service.dispose()
  })
})
