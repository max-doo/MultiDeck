import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import JSZip from 'jszip'

const mockUserData = vi.hoisted(() => ({ dir: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => mockUserData.dir || tmpdir() },
  dialog: {},
  shell: {},
  BrowserWindow: { getAllWindows: () => [] },
  nativeImage: {}
}))

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>()
  return {
    ...original,
    execFile: (...args: unknown[]) => {
      const callback = args[args.length - 1]
      if (typeof callback === 'function') {
        callback(null, 'NO_COM_CONVERTER\n', '')
      }
      return undefined as unknown as ReturnType<typeof original.execFile>
    }
  }
})

import { ARCHIVE_MAX_LIST_ENTRIES, PPTX_CONVERT_MAX_BYTES } from '../../shared/types/workbench'
import { MINDMAP_FILE_SIZE_LIMIT } from '../../shared/utils/mindmapFile'
import { listArchive } from './archiveService'
import { openEpub, readEpubEntryText } from './epubService'
import { saveMindmapFileInPlace } from './mindmapFileService'
import { convertPptx, validatePptxSource } from './pptxConvertService'

async function buildMinimalEpub(title: string, paddingBytes = 0): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file(
    'META-INF/container.xml',
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  )
  zip.file(
    'content.opf',
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`
  )
  zip.file('c1.xhtml', '<html><body><p>hi</p></body></html>')
  if (paddingBytes > 0) {
    zip.file('pad.bin', Buffer.alloc(paddingBytes, 0x41), { compression: 'STORE' })
  }
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('preview limit hardening (P0/P1)', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
    mockUserData.dir = ''
  })

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  it('rejects saveMindmapFileInPlace on files exceeding MINDMAP_FILE_SIZE_LIMIT', async () => {
    const root = await makeTempDir('mm-limit-')
    const file = path.join(root, 'huge.mindmap.md')
    await writeFile(file, Buffer.alloc(MINDMAP_FILE_SIZE_LIMIT + 1024, 0x20))
    await expect(
      saveMindmapFileInPlace(root, 'huge.mindmap.md', { body: '# blank', title: 'blank', force: true })
    ).rejects.toThrow(/上限/)
  })

  it('truncates zip archive listing above ARCHIVE_MAX_LIST_ENTRIES', async () => {
    const root = await makeTempDir('arch-limit-')
    const zip = new JSZip()
    const total = ARCHIVE_MAX_LIST_ENTRIES + 5
    for (let i = 0; i < total; i += 1) {
      zip.file(`f-${i}.txt`, '', { compression: 'STORE' })
    }
    await writeFile(path.join(root, 'many.zip'), await zip.generateAsync({ type: 'nodebuffer' }))
    const result = await listArchive(root, 'many.zip')
    expect(result.entries).toHaveLength(ARCHIVE_MAX_LIST_ENTRIES)
    expect(result.totalEntries).toBe(total)
    expect(result.truncated).toBe(true)
  })

  it('evicts oldest epub sessions when exceeding session count budget of 3', async () => {
    const root = await makeTempDir('epub-lru-')
    const tokens: string[] = []
    for (let i = 0; i < 4; i += 1) {
      const name = `book-${i}.epub`
      await writeFile(path.join(root, name), await buildMinimalEpub(`Book ${i}`))
      const opened = await openEpub(root, name)
      tokens.push(opened.sessionToken)
    }
    await expect(readEpubEntryText(tokens[0], 'c1.xhtml')).rejects.toThrow(/失效/)
    await expect(readEpubEntryText(tokens[3], 'c1.xhtml')).resolves.toContain('hi')
  })

  it('rejects oversized pptx conversion and cleans up job temp dirs on failure', async () => {
    const root = await makeTempDir('pptx-limit-')
    const userData = await makeTempDir('pptx-ud-')
    mockUserData.dir = userData

    const bigPptx = path.join(root, 'big.pptx')
    await writeFile(bigPptx, Buffer.alloc(PPTX_CONVERT_MAX_BYTES + 1))
    await expect(validatePptxSource(root, 'big.pptx')).rejects.toThrow(/上限/)

    const smallPptx = path.join(root, 'small.pptx')
    await writeFile(smallPptx, Buffer.from('PK\x03\x04fake'))
    await expect(convertPptx(root, 'small.pptx')).rejects.toThrow(/Office|LibreOffice/)

    const cacheEntries = await readdir(path.join(userData, 'pptx-pdf-cache'))
    expect(cacheEntries.filter((name) => name.startsWith('job-'))).toEqual([])
  })
})
