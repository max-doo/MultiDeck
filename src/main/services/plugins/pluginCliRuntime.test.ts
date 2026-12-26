import { existsSync } from 'fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { gzipSync } from 'zlib'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CliRuntimeAsset } from '../../../shared/types/plugin'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd() }
}))

import { extractDirectoryPackage, PluginCliRuntime } from './pluginCliRuntime'
import { getPluginManifest } from './pluginRegistry'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'multideck-cli-runtime-'))
  tempDirs.push(dir)
  return dir
}

function tarHeader(name: string, size: number, mode: number, type: string): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write(type, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  let checksum = 0
  for (const byte of header) checksum += byte
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

function buildTarGz(
  entries: Array<{ name: string; data?: string; mode?: number; type?: string }>
): Buffer {
  const parts: Buffer[] = []
  for (const entry of entries) {
    const type = entry.type ?? '0'
    const data = Buffer.from(entry.data ?? '')
    const size = type === '5' ? 0 : data.length
    parts.push(tarHeader(entry.name, size, entry.mode ?? (type === '5' ? 0o755 : 0o644), type))
    if (size > 0) {
      parts.push(data)
      parts.push(Buffer.alloc((512 - (size % 512)) % 512))
    }
  }
  parts.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(parts))
}

function directoryAsset(
  archiveType: 'zip' | 'tar.gz',
  binaryRelPath: string,
  extra: Partial<CliRuntimeAsset> = {}
): CliRuntimeAsset {
  return {
    url: 'https://github.com/trycua/cua/releases/download/test/archive',
    sha256: '0'.repeat(64),
    archiveType,
    binaryRelPath,
    layout: 'directory',
    ...extra
  }
}

describe('extractDirectoryPackage', () => {
  it('解压 zip 目录包时剥离统一顶层目录并保留多文件结构', async () => {
    const dest = await tempDir()
    const zip = new JSZip()
    zip.file('cua-driver-rs-0.85.0-windows-x86_64-cli/cua-driver.exe', 'driver')
    zip.file('cua-driver-rs-0.85.0-windows-x86_64-cli/cua-cursor-theme.exe', 'theme')
    zip.file('cua-driver-rs-0.85.0-windows-x86_64-cli/LICENSE', 'license')
    const archive = await zip.generateAsync({ type: 'nodebuffer' })

    await extractDirectoryPackage(directoryAsset('zip', 'cua-driver.exe'), archive, dest, 'win32')

    expect(await readFile(join(dest, 'cua-driver.exe'), 'utf8')).toBe('driver')
    expect(await readFile(join(dest, 'cua-cursor-theme.exe'), 'utf8')).toBe('theme')
    expect(existsSync(join(dest, 'cua-driver-rs-0.85.0-windows-x86_64-cli'))).toBe(false)
  })

  it('解压 macOS tar.gz 时保留 CuaDriver.app 并生成可执行 shim', async () => {
    const dest = await tempDir()
    const archive = buildTarGz([
      { name: 'cua-driver-rs-0.85.0-darwin-arm64-cli/', type: '5' },
      {
        name: 'cua-driver-rs-0.85.0-darwin-arm64-cli/CuaDriver.app/Contents/MacOS/cua-driver',
        data: 'binary',
        mode: 0o755
      },
      { name: 'cua-driver-rs-0.85.0-darwin-arm64-cli/LICENSE', data: 'license' }
    ])

    await extractDirectoryPackage(
      directoryAsset('tar.gz', 'cua-driver', {
        darwinAppBundleShim: { appBinaryRelPath: 'CuaDriver.app/Contents/MacOS/cua-driver' }
      }),
      archive,
      dest,
      'darwin'
    )

    const appBinary = join(dest, 'CuaDriver.app', 'Contents', 'MacOS', 'cua-driver')
    expect(await readFile(appBinary, 'utf8')).toBe('binary')
    const shim = await readFile(join(dest, 'cua-driver'), 'utf8')
    expect(shim).toContain('CuaDriver.app/Contents/MacOS/cua-driver')
    expect(shim).toContain('exec')
    if (process.platform !== 'win32') {
      expect((await stat(join(dest, 'cua-driver'))).mode & 0o111).toBeGreaterThan(0)
      expect((await stat(appBinary)).mode & 0o111).toBeGreaterThan(0)
    }
  })

  it('Linux 目录包保留可执行位与新文件', async () => {
    const dest = await tempDir()
    const archive = buildTarGz([
      { name: 'pkg/cua-driver', data: 'driver', mode: 0o755 },
      { name: 'pkg/libcua_driver_sdk.so', data: 'lib', mode: 0o644 },
      { name: 'pkg/wayland-helper/extension.js', data: 'js', mode: 0o644 }
    ])

    await extractDirectoryPackage(directoryAsset('tar.gz', 'cua-driver'), archive, dest, 'linux')

    expect(await readFile(join(dest, 'cua-driver'), 'utf8')).toBe('driver')
    expect(await readFile(join(dest, 'wayland-helper', 'extension.js'), 'utf8')).toBe('js')
    if (process.platform !== 'win32') {
      expect((await stat(join(dest, 'cua-driver'))).mode & 0o111).toBeGreaterThan(0)
    }
  })

  it('拒绝目录穿越路径与链接项', async () => {
    const dest = await tempDir()
    await expect(
      extractDirectoryPackage(
        directoryAsset('tar.gz', 'cua-driver'),
        buildTarGz([{ name: 'pkg/../evil', data: 'evil' }]),
        dest,
        'linux'
      )
    ).rejects.toThrow('不安全路径')
    await expect(
      extractDirectoryPackage(
        directoryAsset('tar.gz', 'cua-driver'),
        buildTarGz([{ name: 'pkg/link', type: '2', data: 'target' }]),
        dest,
        'linux'
      )
    ).rejects.toThrow('不支持的链接项')
    const zip = new JSZip()
    zip.file('pkg/../evil.txt', 'evil')
    await expect(
      extractDirectoryPackage(
        directoryAsset('zip', 'cua-driver.exe'),
        await zip.generateAsync({ type: 'nodebuffer' }),
        dest,
        'win32'
      )
    ).rejects.toThrow('不安全路径')
  })

  it('macOS 包声明 darwinAppBundleShim 但缺少内部二进制时拒绝安装', async () => {
    const dest = await tempDir()
    const archive = buildTarGz([{ name: 'pkg/cua-driver', data: 'driver', mode: 0o755 }])
    await expect(
      extractDirectoryPackage(
        directoryAsset('tar.gz', 'cua-driver', {
          darwinAppBundleShim: { appBinaryRelPath: 'CuaDriver.app/Contents/MacOS/cua-driver' }
        }),
        archive,
        dest,
        'darwin'
      )
    ).rejects.toThrow('CuaDriver.app')
  })

  it('macOS 通用目录包（未声明 darwinAppBundleShim）无需 CuaDriver.app 即可解包', async () => {
    const dest = await tempDir()
    const archive = buildTarGz([
      { name: 'gflow-0.123.0-darwin-arm64/', type: '5' },
      { name: 'gflow-0.123.0-darwin-arm64/gflow', data: '#!/bin/sh\necho ok\n', mode: 0o755 },
      { name: 'gflow-0.123.0-darwin-arm64/LICENSE', data: 'MIT', mode: 0o644 }
    ])
    await extractDirectoryPackage(directoryAsset('tar.gz', 'gflow'), archive, dest, 'darwin')
    expect(await readFile(join(dest, 'gflow'), 'utf8')).toContain('echo ok')
    expect(await readFile(join(dest, 'LICENSE'), 'utf8')).toBe('MIT')
  })

  it('支持按资产覆盖 maxExtractedFiles', async () => {
    const dest = await tempDir()
    const zip = new JSZip()
    for (let i = 0; i < 6; i += 1) zip.file(`pkg/f${i}.txt`, 'ok')
    const archive = await zip.generateAsync({ type: 'nodebuffer' })
    await expect(
      extractDirectoryPackage(directoryAsset('zip', 'f0.txt', { maxExtractedFiles: 3 }), archive, dest, 'win32')
    ).rejects.toThrow('超过大小限制')
    await expect(
      extractDirectoryPackage(directoryAsset('zip', 'f0.txt', { maxExtractedFiles: 10 }), archive, dest, 'win32')
    ).resolves.toBeUndefined()
  })
})

describe('PluginCliRuntime probe/status behaviors', () => {
  it('inspect 不会因 probeCmd/statusCmd 输出 URL 而自动打开浏览器，且命中 TTL 缓存', async () => {
    const agentDir = await tempDir()
    const openedUrls: string[] = []
    const runtime = new PluginCliRuntime(agentDir, () => undefined, (url) => openedUrls.push(url))
    const binDir = join(agentDir, 'bin')
    await mkdir(binDir, { recursive: true })
    const isWin = process.platform === 'win32'
    const exeName = isWin ? 'url-cli.exe' : 'url-cli'
    const scriptName = isWin ? 'url-cli.cmd' : 'url-cli'
    const manifest = {
      id: 'url-cli',
      name: 'URL CLI',
      vendor: 'test',
      category: 'automation' as const,
      description: 'test',
      icon: 'terminal',
      carrier: 'cli' as const,
      cliRuntime: {
        binaryName: 'url-cli',
        pinnedVersion: '1.0.0',
        assets: {
          'win32-x64': directoryAsset('zip', scriptName),
          'darwin-arm64': directoryAsset('tar.gz', scriptName),
          'darwin-x64': directoryAsset('tar.gz', scriptName),
          'linux-x64': directoryAsset('tar.gz', scriptName)
        },
        probeCmd: ['--version'],
        statusCmd: ['status']
      },
      skills: [],
      auth: { modeId: 'cli', kind: 'cli-interactive' as const },
      version: 1
    }
    const installDir = runtime.getManagedInstallDir(manifest)!
    await mkdir(installDir, { recursive: true })
    const scriptBody = isWin
      ? '@echo off\r\necho url-cli 1.0.0 https://example.com/docs\r\n'
      : '#!/bin/sh\necho "url-cli 1.0.0 https://example.com/docs"\n'
    await writeFile(join(installDir, scriptName), scriptBody, 'utf8')
    if (!isWin) {
      const { chmod } = await import('fs/promises')
      await chmod(join(installDir, scriptName), 0o755)
    }
    void exeName
    const first = await runtime.inspect(manifest)
    expect(first.installed).toBe(true)
    expect(first.loggedIn).toBe(true)
    expect(first.configured).toBe(true)
    expect(openedUrls).toEqual([])
    const second = await runtime.inspect(manifest)
    expect(second).toEqual(first)
    expect(openedUrls).toEqual([])
  })
})

describe('PluginCliRuntime directory layout', () => {
  it('受管目录解析与存在性检查使用 plugins/<id>/<version>', async () => {
    const agentDir = await tempDir()
    const manifest = getPluginManifest('computer-use')
    expect(manifest).toBeTruthy()
    const runtime = new PluginCliRuntime(agentDir, () => undefined, () => undefined)
    const installDir = runtime.getManagedInstallDir(manifest!)
    expect(installDir).toBe(join(agentDir, 'plugins', 'computer-use', '0.85.0'))
    expect(runtime.isInstalled(manifest!)).toBe(false)

    const platformKey = process.platform === 'win32'
      ? 'win32-x64'
      : process.platform === 'darwin'
        ? (process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64')
        : 'linux-x64'
    const cliRuntime = manifest!.cliRuntime!
    const asset = cliRuntime.assets[platformKey as keyof typeof cliRuntime.assets]!
    await mkdir(installDir!, { recursive: true })
    await writeFile(join(installDir!, asset.binaryRelPath), 'binary')
    expect(runtime.isInstalled(manifest!)).toBe(true)
  })

  it('单文件二进制包（飞书）不走目录布局', async () => {
    const manifest = getPluginManifest('feishu')
    const runtime = new PluginCliRuntime(await tempDir(), () => undefined, () => undefined)
    expect(runtime.getManagedInstallDir(manifest!)).toBeNull()
  })
})
