import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  dialog: {},
  shell: {},
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: {}
}))

import { readFile } from './workbenchService'

describe('workbenchService.readFile unsupported formats', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeWorkspace(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'wb-read-other-'))
    tempDirs.push(dir)
    return dir
  }

  it('returns empty content for ASCII DXF files instead of feeding them to text editors', async () => {
    const root = await makeWorkspace()
    const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', '0', '10', '0.0', '20', '0.0'].join('\n')
    await writeFile(path.join(root, 'drawing.dxf'), dxf, 'utf8')

    const info = await readFile(root, 'drawing.dxf')
    expect(info.category).toBe('other')
    expect(info.isBinary).toBe(true)
    expect(info.content).toBe('')
  })

  it('returns empty content for non-NUL binary files without extension', async () => {
    const root = await makeWorkspace()
    const payload = Buffer.alloc(4096, 0x61)
    await writeFile(path.join(root, 'opaque.bin.dat'), payload)

    const info = await readFile(root, 'opaque.bin.dat')
    expect(info.category).toBe('other')
    expect(info.isBinary).toBe(true)
    expect(info.content).toBe('')
  })
})
