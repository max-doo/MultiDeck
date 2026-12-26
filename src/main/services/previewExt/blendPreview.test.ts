import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createServer, type Server } from 'node:http'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it } from 'vitest'
import {
  findBlendThumbnailBlock,
  isModernBlendHeader
} from '../../../shared/utils/blendThumbnail'
import { parseBlendSceneBinary } from '../../../shared/utils/blendSceneFormat'
import { encodeRgbaPng, extractBlendThumbnailFromFile } from './blendThumbnailService'
import {
  BlendExtractService,
  isBlendOutputPlausible,
  isSupportedBlenderVersion,
  parseBlenderVersionOutput
} from './blendExtractService'
import { BLEND_EXTRACT_PYTHON_SOURCE } from './blendExtractScript'
import {
  BlenderPortableInstaller,
  extractBlenderZip,
  OFFICIAL_BLENDER_PORTABLE_WIN64,
  parseZipCentralDirectory
} from './blenderRuntimeInstaller'
import { parsePreviewExtensionIndex } from './previewExtensionCatalog'

const tempDirs: string[] = []
const servers: Server[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'preview-blend-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise())).catch(() => undefined)
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

function buildSyntheticBlend(pointerBytes: 4 | 8, code: 'TEST' | 'NONE'): Buffer {
  const modern = pointerBytes === 8
  const header = Buffer.alloc(modern ? 17 : 12)
  if (modern) header.write('BLENDER17-01v0501', 0, 'ascii')
  else header.write('BLENDER-v280', 0, 'ascii')
  if (!modern && pointerBytes === 4) header[7] = 0x5f
  const bheadSize = modern ? 32 : 16 + pointerBytes
  const rendData = Buffer.alloc(64, 7)
  const bheadRend = Buffer.alloc(bheadSize)
  bheadRend.write('REND', 0, 'ascii')
  if (modern) bheadRend.writeBigUInt64LE(BigInt(rendData.length), 16)
  else bheadRend.writeUInt32LE(rendData.length, 4)
  if (code !== 'TEST') return Buffer.concat([header, bheadRend, rendData])

  const w = 2
  const h = 2
  const rgbaBottomUp = Buffer.from([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255])
  const payload = Buffer.concat([Buffer.from([w, 0, 0, 0, h, 0, 0, 0]), rgbaBottomUp])
  const bheadTest = Buffer.alloc(bheadSize)
  bheadTest.write('TEST', 0, 'ascii')
  if (modern) bheadTest.writeBigUInt64LE(BigInt(payload.length), 16)
  else bheadTest.writeUInt32LE(payload.length, 4)
  return Buffer.concat([header, bheadRend, rendData, bheadTest, payload])
}

function buildMinimalSceneBin(): Buffer {
  const parts: Buffer[] = []
  const u32 = (...vals: number[]): Buffer => {
    const b = Buffer.alloc(vals.length * 4)
    vals.forEach((v, i) => b.writeUInt32LE(v, i * 4))
    return b
  }
  const f32 = (...vals: number[]): Buffer => {
    const b = Buffer.alloc(vals.length * 4)
    vals.forEach((v, i) => b.writeFloatLE(v, i * 4))
    return b
  }
  const head = Buffer.alloc(72)
  head.write('MDPB', 0, 'ascii')
  head.writeUInt32LE(1, 4)
  head.writeUInt32LE(1, 8)
  head.writeUInt32LE(72, 12)
  head.writeFloatLE(1, 16)
  head.writeUInt32LE(1, 20)
  head.writeUInt32LE(1, 24)
  head.writeUInt32LE(1, 28)
  head.writeUInt32LE(2, 32)
  head.writeUInt32LE(1, 36)
  head.writeUInt32LE(2, 40)
  parts.push(head)
  const nameBuf = Buffer.from('Collection')
  parts.push(u32(nameBuf.length, 0, 0, 0), nameBuf, Buffer.alloc(2))
  parts.push(Buffer.concat([f32(0.5, 0.6, 0.7, 1), u32(0, 0)]))
  parts.push(u32(4, 2, 1, 0), f32(0, 0, 0, 1, 1, 1))
  parts.push(f32(0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 1))
  parts.push(u32(0, 1, 2, 2, 3, 0), u32(0, 6, 0, 0))
  const m1 = f32(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 20, 30, 1)
  const m2 = f32(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)
  parts.push(u32(0, 0, 0, 0), m1)
  parts.push(u32(0, 0, 0, 0), m2)
  parts.push(f32(-1, -1, -1, 11, 21, 31), u32(0))
  parts.push(Buffer.from('MDEND'))
  return Buffer.concat(parts)
}

describe('blend 内嵌缩略图解析', () => {
  it('支持 Blender 5 32 字节块头与旧版 24 字节块头，并翻转像素行序', () => {
    for (const ptr of [4, 8] as const) {
      const bytes = buildSyntheticBlend(ptr, 'TEST')
      const found = findBlendThumbnailBlock(bytes)
      expect(found).not.toBeNull()
      expect(found?.width).toBe(2)
      expect(found?.height).toBe(2)
      expect(Array.from(found!.rgba.subarray(0, 4))).toEqual([70, 80, 90, 255])
      expect(Array.from(found!.rgba.subarray(8, 12))).toEqual([10, 20, 30, 255])
    }
    expect(isModernBlendHeader(buildSyntheticBlend(8, 'TEST'))).toBe(true)
  })

  it('无 TEST 块或块头异常时返回 null，不误读后续字节', () => {
    expect(findBlendThumbnailBlock(buildSyntheticBlend(8, 'NONE'))).toBeNull()
    const corrupt = buildSyntheticBlend(8, 'TEST')
    corrupt.writeUInt32LE(999999, corrupt.indexOf('TEST') + 32)
    expect(findBlendThumbnailBlock(corrupt)).toBeNull()
  })

  it('从真实 zstd/gzip 流读取缩略图并编码 PNG', async () => {
    const dir = await makeTempDir()
    const raw = buildSyntheticBlend(8, 'TEST')
    const zlib = await import('node:zlib')
    const zstdCompress = (zlib as unknown as { zstdCompressSync?: (b: Buffer) => Buffer }).zstdCompressSync
    if (zstdCompress) {
      const zstdFile = join(dir, 'zstd.blend')
      await writeFile(zstdFile, zstdCompress(raw))
      const result = await extractBlendThumbnailFromFile(zstdFile)
      expect(result?.png.subarray(1, 4).toString('ascii')).toBe('PNG')
    }
    const { gzipSync } = await import('node:zlib')
    const gzipFile = join(dir, 'gzip.blend')
    await writeFile(gzipFile, gzipSync(raw))
    const gzResult = await extractBlendThumbnailFromFile(gzipFile)
    expect(gzResult?.thumbnail.width).toBe(2)
    const png = encodeRgbaPng(2, 2, new Uint8Array(16).fill(255))
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG')
  })
})

describe('blend 场景二进制格式与 Python 脚本约束', () => {
  it('解析网格、材质、实例矩阵与拾取盒', () => {
    const bin = buildMinimalSceneBin()
    expect(isBlendOutputPlausible(bin)).toBe(true)
    const parsed = parseBlendSceneBinary(bin)
    expect(parsed.collections[0]?.name).toBe('Collection')
    expect(parsed.materials).toHaveLength(1)
    expect(parsed.meshes).toHaveLength(1)
    expect(parsed.meshes[0]?.triangleCount).toBe(2)
    expect(parsed.instances).toHaveLength(2)
    expect(Array.from(parsed.instances[0].matrix.subarray(12, 15))).toEqual([10, 20, 30])
    expect(parsed.pickLayers[0]).toBe(0)
  })

  it('拒绝损坏的预览数据', () => {
    const bad = buildMinimalSceneBin()
    bad.write('XXXX', 0, 'ascii')
    expect(() => parseBlendSceneBinary(bad)).toThrow('标识无效')
    expect(isBlendOutputPlausible(new Uint8Array(100))).toBe(false)
  })

  it('Python 脚本禁用自动脚本执行并约束运行版本', () => {
    expect(BLEND_EXTRACT_PYTHON_SOURCE).toContain('use_scripts=False')
    expect(BLEND_EXTRACT_PYTHON_SOURCE).toContain('use_scripts_auto_execute = False')
    expect(parseBlenderVersionOutput('Blender 5.2.6\n\tbuild date: 2026-11-24')).toBe('5.2.6')
    expect(isSupportedBlenderVersion('2.93.0')).toBe(false)
    expect(isSupportedBlenderVersion('5.1.2')).toBe(true)
  })
})

class FakeChild extends EventEmitter {
  pid = 54321
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  killed = false
  kill(): boolean {
    this.killed = true
    return true
  }
}

describe('BlendExtractService 进程安全与缓存', () => {
  it('以数组参数、--disable-autoexec 启动 Blender，缓存命中时不再启动进程', async () => {
    const dir = await makeTempDir()
    const blendPath = join(dir, 'test.blend')
    await writeFile(blendPath, Buffer.alloc(4096, 1))
    const fakeExe = join(dir, 'blender.exe')
    await writeFile(fakeExe, 'fake-exe')
    const calls: Array<{ command: string; args: string[] }> = []
    let spawnedCount = 0

    const spawnImpl = ((command: string, args: string[]) => {
      calls.push({ command, args })
      spawnedCount += 1
      const child = new FakeChild()
      setTimeout(() => {
        if (args.includes('--version')) {
          child.stdout.emit('data', 'Blender 5.2.6\n')
          child.emit('close', 0)
          return
        }
        const outIdx = args.indexOf('--md-output')
        const outPath = args[outIdx + 1]
        const bin = buildMinimalSceneBin()
        void writeFile(outPath, bin).then(() => {
          child.stdout.emit('data', 'MDSUMMARY {}\n')
          child.emit('close', 0)
        })
      }, 5)
      return child
    }) as unknown as NonNullable<ConstructorParameters<typeof BlendExtractService>[0]['spawnImpl']>

    const service = new BlendExtractService({
      cacheRoot: join(dir, 'cache'),
      scriptDir: join(dir, 'scripts'),
      spawnImpl,
      platform: 'win32',
      killTreeImpl: async () => undefined
    })
    const runtime = await service.probeRuntime(fakeExe, 'custom')
    expect(runtime.version).toBe('5.2.6')
    const first = await service.convert({ blendPath, runtime })
    expect(first.cached).toBe(false)
    const convertArgs = calls.find((c) => c.args.includes('--md-input'))?.args ?? []
    expect(convertArgs[0]).toBe('--background')
    expect(convertArgs).toContain('--disable-autoexec')
    expect(convertArgs).toContain('--factory-startup')
    const parsed = parseBlendSceneBinary(await readFile(first.binPath))
    expect(parsed.instances).toHaveLength(2)

    const fresh = await service.findFreshCache(blendPath, runtime.version)
    expect(fresh).not.toBeNull()
    expect(fresh?.stale).toBe(false)
    expect(spawnedCount).toBe(2)
  })

  it('转换超时会终止进程并报 TIMEOUT', async () => {
    const dir = await makeTempDir()
    const blendPath = join(dir, 'hang.blend')
    await writeFile(blendPath, Buffer.alloc(1024, 2))
    const fakeExe = join(dir, 'blender.exe')
    await writeFile(fakeExe, 'fake')
    let killCalled = false
    let callIndex = 0
    const controlledSpawn = ((_cmd: string, _args: string[]) => {
      callIndex += 1
      const child = new FakeChild()
      if (callIndex === 1) {
        setTimeout(() => {
          child.stdout.emit('data', 'Blender 5.2.0\n')
          child.emit('close', 0)
        }, 2)
      }
      return child
    }) as unknown as NonNullable<ConstructorParameters<typeof BlendExtractService>[0]['spawnImpl']>

    const service = new BlendExtractService({
      cacheRoot: join(dir, 'cache'),
      scriptDir: join(dir, 'scripts'),
      spawnImpl: controlledSpawn,
      timeoutMs: 60,
      killGraceMs: 30,
      platform: 'win32',
      killTreeImpl: async () => {
        killCalled = true
      }
    })
    const runtime = await service.probeRuntime(fakeExe, 'custom')
    await expect(service.convert({ blendPath, runtime })).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(killCalled).toBe(true)
  })
})

async function buildTestPortableZip(): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('blender-5.2.6-windows-x64/blender.exe', 'MZ-fake-blender-binary')
  zip.file('blender-5.2.6-windows-x64/5.2/python/lib/hello.py', 'print("hello")\n'.repeat(200))
  zip.file('blender-5.2.6-windows-x64/license.txt', 'GPL-3.0 license text')
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
}

describe('Blender 官方便携版下载与流式解压', () => {
  it('解析中央目录并安全解压到去除顶层目录的位置', async () => {
    const zipBytes = await buildTestPortableZip()
    const entries = parseZipCentralDirectory(zipBytes)
    expect(entries.filter((entry) => !entry.name.endsWith('/'))).toHaveLength(3)
    const dir = await makeTempDir()
    const zipPath = join(dir, 'b.zip')
    await writeFile(zipPath, zipBytes)
    await extractBlenderZip(zipPath, join(dir, 'out'), new AbortController().signal)
    expect(await readFile(join(dir, 'out', 'blender.exe'), 'utf8')).toContain('MZ-fake')
    expect(await readFile(join(dir, 'out', '5.2', 'python', 'lib', 'hello.py'), 'utf8')).toContain('hello')
  })

  it('拒绝包含路径穿越的 ZIP', async () => {
    const name = Buffer.from('blender-5.2.6-windows-x64/../evil.exe')
    const data = Buffer.from('bad')
    const local = Buffer.alloc(30 + name.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(name.length, 26)
    name.copy(local, 30)
    const cd = Buffer.alloc(46 + name.length)
    cd.writeUInt32LE(0x02014b50, 0)
    cd.writeUInt16LE(20, 4)
    cd.writeUInt16LE(20, 6)
    cd.writeUInt16LE(8, 10)
    cd.writeUInt16LE(name.length, 28)
    cd.writeUInt32LE(local.length + data.length, 42 - 10)
    cd.writeUInt32LE(0, 42)
    name.copy(cd, 46)
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(1, 8)
    eocd.writeUInt16LE(1, 10)
    eocd.writeUInt32LE(cd.length, 12)
    eocd.writeUInt32LE(local.length + data.length, 16)
    const crafted = Buffer.concat([local, data, cd, eocd])
    const dir = await makeTempDir()
    const zipPath = join(dir, 'evil.zip')
    await writeFile(zipPath, crafted)
    await expect(
      extractBlenderZip(zipPath, join(dir, 'out'), new AbortController().signal)
    ).rejects.toThrow(/不安全|穿越/)
  })

  it('通过本地 HTTP Range 分段下载、SHA-256 校验并完成安装', async () => {
    const zipBytes = await buildTestPortableZip()
    const sha256 = createHash('sha256').update(zipBytes).digest('hex')
    let rangeRequests = 0
    let fullRequests = 0
    let faultInjected = false
    const server = createServer((req, res) => {
      const range = req.headers.range
      if (range) {
        rangeRequests += 1
        const match = /bytes=(\d+)-(\d+)/.exec(range)
        if (match) {
          const start = Number(match[1])
          const end = Math.min(zipBytes.length - 1, Number(match[2]))
          const injectFault = start === 0 && Number(match[2]) === 127 && !faultInjected
          if (injectFault) faultInjected = true
          const slice = zipBytes.subarray(start, injectFault ? start + 64 : end + 1)
          res.writeHead(206, {
            'content-length': String(slice.length),
            'content-range': `bytes ${start}-${end}/${zipBytes.length}`
          })
          res.end(slice)
          return
        }
      }
      fullRequests += 1
      res.writeHead(200, { 'content-length': String(zipBytes.length), 'accept-ranges': 'bytes' })
      res.end(zipBytes)
    })
    servers.push(server)
    await new Promise<void>((resolvePromise) => server.listen(0, '127.0.0.1', () => resolvePromise()))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('测试服务器启动失败')
    const port = addr.port
    const runtimeRoot = await makeTempDir()
    const installer = new BlenderPortableInstaller({
      runtimeRoot,
      allowedHosts: [`127.0.0.1:${port}`],
      assetProtocol: 'http:',
      concurrency: 4,
      partBytes: 128
    })
    const phases: string[] = []
    const spec = {
      ...OFFICIAL_BLENDER_PORTABLE_WIN64,
      version: '5.2.6',
      url: `http://127.0.0.1:${port}/blender-5.2.6-windows-x64.zip`,
      sizeBytes: zipBytes.length,
      sha256
    }
    const progressBytes: number[] = []
    const result = await installer.install(spec, (progress) => {
      phases.push(progress.phase)
      if (progress.receivedBytes !== undefined) progressBytes.push(progress.receivedBytes)
    })
    expect(result.exePath.endsWith('blender.exe')).toBe(true)
    expect(phases).toContain('verifying')
    expect(phases).toContain('extracting')
    expect(rangeRequests).toBeGreaterThan(1)
    expect(installer.getInstalledPortable().exePath).toBe(result.exePath)
    expect(faultInjected).toBe(true)
    expect(fullRequests).toBe(0)
    expect(progressBytes.every((n) => n <= zipBytes.length)).toBe(true)
    const requestsBeforeReuse = rangeRequests
    expect(await installer.install(spec)).toEqual(result)
    expect(rangeRequests).toBe(requestsBeforeReuse)
    expect(fullRequests).toBe(0)
  })
})

describe('签名索引兼容 blenderPortable 字段', () => {
  it('解析带 blenderPortable 的索引并拒绝错误 id', () => {
    const base = {
      schemaVersion: 1,
      generatedAt: '2026-12-26T00:00:00.000Z',
      packages: { 'win32-x64': [] }
    }
    const ok = parsePreviewExtensionIndex({
      ...base,
      externalTools: { blenderPortable: OFFICIAL_BLENDER_PORTABLE_WIN64 }
    })
    expect(ok?.externalTools?.blenderPortable?.version).toBe('5.2.6')
    const bad = parsePreviewExtensionIndex({
      ...base,
      externalTools: { blenderPortable: { ...OFFICIAL_BLENDER_PORTABLE_WIN64, id: 'evil-tool' } }
    })
    expect(bad).toBeNull()
  })
})
