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

import { AI_NOT_PDF_COMPATIBLE_ERROR, hasPdfHeaderMagic, readFile, readPdfRange } from './workbenchService'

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

  it('keeps .ai / .psd / .psb / .tif / .tiff in category other with empty text content', async () => {
    const root = await makeWorkspace()
    await writeFile(path.join(root, 'art.ai'), '%PDF-1.6\n%%EOF\n', 'utf8')
    await writeFile(path.join(root, 'design.psd'), Buffer.from('8BPS\x00\x01\x00\x00\x00\x00'))
    await writeFile(path.join(root, 'huge.psb'), Buffer.from('8BPS\x00\x02\x00\x00\x00\x00'))
    await writeFile(path.join(root, 'scan.tif'), Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]))
    await writeFile(path.join(root, 'scan.tiff'), Buffer.from([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]))

    for (const name of ['art.ai', 'design.psd', 'huge.psb', 'scan.tif', 'scan.tiff']) {
      const info = await readFile(root, name)
      expect(info.category).toBe('other')
      expect(info.isBinary).toBe(true)
      expect(info.content).toBe('')
    }
  })

  it('reads PDF-compatible .ai via readPdfRange including small leading offset', async () => {
    const root = await makeWorkspace()
    const direct = Buffer.from('%PDF-1.6\n1 0 obj\n<<>>\nendobj\n%%EOF\n')
    await writeFile(path.join(root, 'direct.ai'), direct)

    const offsetContent = Buffer.concat([Buffer.alloc(128, 0x20), Buffer.from('%PDF-1.7\n%%EOF\n')])
    await writeFile(path.join(root, 'offset.ai'), offsetContent)

    expect(hasPdfHeaderMagic(direct)).toBe(true)
    expect(hasPdfHeaderMagic(offsetContent)).toBe(true)

    const r1 = await readPdfRange(root, 'direct.ai', 0, direct.length - 1)
    expect(Buffer.from(r1.bytes).toString('utf8')).toBe(direct.toString('utf8'))

    const r2 = await readPdfRange(root, 'offset.ai', 0, 15)
    expect(r2.size).toBe(offsetContent.length)
    expect(r2.bytes.byteLength).toBe(16)
  })

  it('rejects non-PDF-compatible .ai and unsupported extensions in readPdfRange', async () => {
    const root = await makeWorkspace()
    await writeFile(path.join(root, 'legacy.ai'), '%!PS-Adobe-3.0\n%%Creator: Adobe Illustrator\n%%EOF\n', 'utf8')
    await writeFile(path.join(root, 'notes.txt'), '%PDF-1.6 fake', 'utf8')
    await writeFile(path.join(root, 'layer.psd'), Buffer.from('8BPS\x00\x01\x00\x00'))

    await expect(readPdfRange(root, 'legacy.ai', 0, 10)).rejects.toThrow(AI_NOT_PDF_COMPATIBLE_ERROR)
    await expect(readPdfRange(root, 'notes.txt', 0, 10)).rejects.toThrow()
    await expect(readPdfRange(root, 'layer.psd', 0, 10)).rejects.toThrow()
  })
})
