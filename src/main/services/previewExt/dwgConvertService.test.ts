import { EventEmitter } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DwgConvertError,
  DwgConvertService,
  isValidConvertedDxf,
  type DwgConvertServiceDeps
} from './dwgConvertService'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'preview-dwg-test-'))
  tempDirs.push(dir)
  return dir
}

function validDxfContent(extra = ''): string {
  return `0\r\nSECTION\r\n2\r\nENTITIES\r\n${extra}${'0\r\nLINE\r\n'.repeat(120)}0\r\nENDSEC\r\n0\r\nEOF\r\n`
}

class FakeChild extends EventEmitter {
  pid = 4242
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  killed = false
  kill(): boolean {
    this.killed = true
    return true
  }
}

interface SpawnCall {
  command: string
  args: string[]
  cwd?: string
}

function createFakeSpawn(
  onCall: (call: SpawnCall, child: FakeChild, index: number) => void
): { calls: SpawnCall[]; children: FakeChild[]; spawnImpl: NonNullable<DwgConvertServiceDeps['spawnImpl']> } {
  const calls: SpawnCall[] = []
  const children: FakeChild[] = []
  const spawnImpl = ((command: string, args: string[], options: { cwd?: string }) => {
    const child = new FakeChild()
    const call = { command, args, cwd: options?.cwd }
    calls.push(call)
    children.push(child)
    onCall(call, child, calls.length - 1)
    return child
  }) as unknown as NonNullable<DwgConvertServiceDeps['spawnImpl']>
  return { calls, children, spawnImpl }
}

function outputPathFromArgs(args: string[]): string {
  const index = args.indexOf('-o')
  if (index < 0) throw new Error('missing -o')
  return args[index + 1]
}

async function makeToolsDir(): Promise<string> {
  const dir = await makeTempDir()
  await writeFile(join(dir, 'dwg2dxf.exe'), 'fake')
  return dir
}

async function makeDwg(name: string, content: string): Promise<string> {
  const dir = await makeTempDir()
  const file = join(dir, name)
  await writeFile(file, content)
  return file
}

function createService(cacheRoot: string, overrides: Partial<DwgConvertServiceDeps>): DwgConvertService {
  return new DwgConvertService({
    cacheRoot,
    platform: 'win32',
    killTreeImpl: async () => undefined,
    ...overrides
  })
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('isValidConvertedDxf', () => {
  it('要求尾部 4 KB 内出现 EOF 组码且大于 1 KB', () => {
    expect(isValidConvertedDxf(Buffer.from(validDxfContent()))).toBe(true)
    expect(isValidConvertedDxf(Buffer.from('0\nEOF\n'))).toBe(false)
    expect(isValidConvertedDxf(Buffer.from(validDxfContent().replace(/0\r\nEOF\r\n$/, '')))).toBe(false)
  })
})

describe('DwgConvertService', () => {
  it('退出码非 0 但输出尾部含 EOF 时判成功', async () => {
    const cacheRoot = await makeTempDir()
    const toolsDir = await makeToolsDir()
    const dwg = await makeDwg('plan.dwg', 'dwg-bytes')
    const { calls, spawnImpl } = createFakeSpawn((call, child) => {
      const out = outputPathFromArgs(call.args)
      void mkdir(dirname(out), { recursive: true }).then(() => writeFile(out, validDxfContent()))
      child.stderr.emit('data', Buffer.from('Unhandled Class entity TCH_WALL'))
      setTimeout(() => child.emit('close', 2), 10)
    })
    const service = createService(cacheRoot, { spawnImpl })
    const result = await service.convert({ dwgPath: dwg, toolsDir, converterVersion: '0.15' })
    expect(result.cached).toBe(false)
    expect(result.revision).toBe('r2000')
    expect(calls[0].args.slice(0, 4)).toEqual(['-y', '--as', 'r2000', '-o'])
    expect(calls[0].args[5]).toBe(dwg)
    expect(await readFile(result.dxfPath, 'utf8')).toContain('EOF')
    expect(await readFile(result.dxfPath, 'utf8')).toContain('ENTITIES')
  })

  it('R2000 输出缺少 EOF 时自动降级 R12 并提示', async () => {
    const cacheRoot = await makeTempDir()
    const toolsDir = await makeToolsDir()
    const dwg = await makeDwg('plan.dwg', 'dwg-bytes')
    const { calls, spawnImpl } = createFakeSpawn((call, child) => {
      const out = outputPathFromArgs(call.args)
      const revision = call.args[call.args.indexOf('--as') + 1]
      void mkdir(dirname(out), { recursive: true }).then(async () => {
        await writeFile(out, revision === 'r2000' ? 'truncated' : validDxfContent())
        child.emit('close', 0)
      })
    })
    const service = createService(cacheRoot, { spawnImpl })
    const result = await service.convert({ dwgPath: dwg, toolsDir, converterVersion: '0.15' })
    expect(result.revision).toBe('r12')
    expect(result.warnings.join(' ')).toContain('R12')
    expect(calls.map((call) => call.args[call.args.indexOf('--as') + 1])).toEqual(['r2000', 'r12'])
  })

  it('输出无 EOF 且已是 R12 时判失败', async () => {
    const cacheRoot = await makeTempDir()
    const toolsDir = await makeToolsDir()
    const dwg = await makeDwg('plan.dwg', 'dwg-bytes')
    const { spawnImpl } = createFakeSpawn((call, child) => {
      const out = outputPathFromArgs(call.args)
      void mkdir(dirname(out), { recursive: true }).then(async () => {
        await writeFile(out, 'no eof marker')
        child.stderr.emit('data', Buffer.from('fatal convert error'))
        child.emit('close', 0)
      })
    })
    const service = createService(cacheRoot, { spawnImpl })
    await expect(
      service.convert({ dwgPath: dwg, toolsDir, converterVersion: '0.15', revision: 'r12' })
    ).rejects.toMatchObject({ code: 'OUTPUT_INVALID' })
  })

  it('超时先 kill，宽限期内未退出再杀进程树', async () => {
    const cacheRoot = await makeTempDir()
    const toolsDir = await makeToolsDir()
    const dwg = await makeDwg('plan.dwg', 'dwg-bytes')
    const treeKills: number[] = []
    const { children, spawnImpl } = createFakeSpawn(() => {
      // 不写输出也不退出，模拟卡死
    })
    const service = createService(cacheRoot, {
      spawnImpl,
      timeoutMs: 30,
      killGraceMs: 5,
      killTreeImpl: async (pid: number) => {
        treeKills.push(pid)
      }
    })
    await expect(
      service.convert({ dwgPath: dwg, toolsDir, converterVersion: '0.15', revision: 'r12' })
    ).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(children[0].killed).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(treeKills).toContain(4242)
  })

  it('缓存命中不重复 spawn，LRU 淘汰最久未访问目录', async () => {
    const cacheRoot = await makeTempDir()
    const toolsDir = await makeToolsDir()
    const dwgA = await makeDwg('a.dwg', 'dwg-a')
    const dwgB = await makeDwg('b.dwg', 'dwg-b')
    let fixedNow = 1_000
    const { calls, spawnImpl } = createFakeSpawn((call, child) => {
      const out = outputPathFromArgs(call.args)
      void mkdir(dirname(out), { recursive: true }).then(async () => {
        await writeFile(out, validDxfContent())
        child.emit('close', 0)
      })
    })
    const service = createService(cacheRoot, {
      spawnImpl,
      maxCacheBytes: 1,
      now: () => fixedNow
    })
    const first = await service.convert({ dwgPath: dwgA, toolsDir, converterVersion: '0.15' })
    expect(calls).toHaveLength(1)
    const second = await service.convert({ dwgPath: dwgA, toolsDir, converterVersion: '0.15' })
    expect(second.cached).toBe(true)
    expect(calls).toHaveLength(1)
    fixedNow += 10_000
    const resultB = await service.convert({ dwgPath: dwgB, toolsDir, converterVersion: '0.15' })
    expect(resultB.cached).toBe(false)
    // 缓存容量阈值 1 字节：刚写入 B 后淘汰最旧的 A
    await expect(readFile(first.dxfPath)).rejects.toBeTruthy()
    expect(await readFile(resultB.dxfPath, 'utf8')).toContain('EOF')
  })

  it('工具缺失时报 TOOL_MISSING', async () => {
    const cacheRoot = await makeTempDir()
    const emptyTools = await makeTempDir()
    const dwg = await makeDwg('plan.dwg', 'dwg-bytes')
    const service = createService(cacheRoot, { spawnImpl: createFakeSpawn(() => undefined).spawnImpl })
    await expect(service.convert({ dwgPath: dwg, toolsDir: emptyTools, converterVersion: '0.15' })).rejects.toMatchObject({
      code: 'TOOL_MISSING'
    })
  })

  it('取消信号触发 CANCELLED', async () => {
    const cacheRoot = await makeTempDir()
    const toolsDir = await makeToolsDir()
    const dwg = await makeDwg('plan.dwg', 'dwg-bytes')
    const controller = new AbortController()
    const { spawnImpl, children } = createFakeSpawn((_call, child) => {
      setTimeout(() => child.emit('close', 1), 500)
    })
    const service = createService(cacheRoot, { spawnImpl })
    const pending = service.convert({
      dwgPath: dwg,
      toolsDir,
      converterVersion: '0.15',
      revision: 'r12',
      signal: controller.signal
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(DwgConvertError)
    expect(children[0].killed).toBe(true)
  })
})
