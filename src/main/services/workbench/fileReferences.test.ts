import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

vi.mock('electron', () => ({ shell: {} }))

import { findFileReferences } from './fileReferences'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'file-references-test-'))
  roots.push(root)
  return realpath(root)
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

describe('findFileReferences', () => {
  it('detects canvas file/excerpt/ai refs and mindmap sources, skipping deleted sources', async () => {
    const root = await makeRoot()
    await mkdir(path.join(root, 'docs/sub'), { recursive: true })
    await mkdir(path.join(root, 'canvases'), { recursive: true })
    await mkdir(path.join(root, 'maps'), { recursive: true })
    await writeFile(path.join(root, 'docs/target.md'), '# target\n')
    await writeFile(path.join(root, 'docs/sub/x.md'), '# x\n')
    await writeFile(
      path.join(root, 'canvases/a.canvas'),
      JSON.stringify({
        nodes: [
          { id: 'n1', type: 'file', file: 'docs/target.md', x: 0, y: 0, width: 100, height: 100 },
          {
            id: 'n2',
            type: 'text',
            text: 'excerpt',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            multideck: { kind: 'excerpt', source: { type: 'file', path: 'docs/target.md' } }
          },
          {
            id: 'n3',
            type: 'text',
            text: '',
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            multideck: {
              kind: 'ai-node',
              modality: 'text',
              current: {
                target: { kind: 'api', providerId: 'p', modelId: 'm' },
                prompt: 'x',
                output: 'file',
                inputs: [],
                versionId: 'v1',
                file: 'docs/target.md'
              },
              draft: null,
              history: []
            }
          }
        ],
        edges: []
      })
    )
    await writeFile(
      path.join(root, 'canvases/folder.canvas'),
      JSON.stringify({
        nodes: [{ id: 'n1', type: 'file', file: 'docs/sub/x.md', x: 0, y: 0, width: 100, height: 100 }],
        edges: []
      })
    )
    await writeFile(
      path.join(root, 'docs/self.canvas'),
      JSON.stringify({
        nodes: [{ id: 'n1', type: 'file', file: 'docs/target.md', x: 0, y: 0, width: 100, height: 100 }],
        edges: []
      })
    )
    await writeFile(
      path.join(root, 'maps/m.mindmap.md'),
      '---\nid: 11111111-1111-1111-1111-111111111111\nsource: docs/target.md\ntitle: M\n---\n# root\n- a\n'
    )

    const single = await findFileReferences(root, ['docs/target.md'])
    expect(single.map((r) => `${r.kind}:${r.sourcePath}`).sort()).toEqual([
      'canvas:canvases/a.canvas',
      'canvas:docs/self.canvas',
      'mindmap:maps/m.mindmap.md'
    ])
    // 同一引用方多处引用同一目标时按 source+kind 去重
    expect(single.filter((r) => r.sourcePath === 'canvases/a.canvas')).toHaveLength(1)

    // 删除目录：命中目录内任意文件引用，且跳过位于删除目录内的引用方
    const folder = await findFileReferences(root, ['docs'])
    expect(folder.map((r) => `${r.kind}:${r.sourcePath}`).sort()).toEqual([
      'canvas:canvases/a.canvas',
      'canvas:canvases/folder.canvas',
      'mindmap:maps/m.mindmap.md'
    ])
  })

  it('detects document-relative images and attachments, URL encoding, angle destinations and reference-style links', async () => {
    const root = await makeRoot()
    await mkdir(path.join(root, 'docs/assets/owner 文档.md'), { recursive: true })
    await mkdir(path.join(root, 'elsewhere'), { recursive: true })
    await writeFile(path.join(root, 'docs/assets/owner 文档.md/图 1.png'), '')
    await writeFile(path.join(root, 'docs/assets/owner 文档.md/guide.pdf'), '')
    await writeFile(path.join(root, 'docs/owner 文档.md'), '![image](<assets/owner 文档.md/图 1.png>)\n')
    await writeFile(path.join(root, 'docs/encoded.md'), '![x](assets/owner%20%E6%96%87%E6%A1%A3.md/%E5%9B%BE%201.png)\n')
    await writeFile(path.join(root, 'elsewhere/cross.md'), '![x][picture]\n\n[picture]: <../docs/assets/owner 文档.md/图 1.png>\n')
    await writeFile(path.join(root, 'elsewhere/raw.md'), '![x](../docs/assets/owner 文档.md/图 1.png)\n')
    await writeFile(path.join(root, 'elsewhere/html.md'), '<img src="../docs/assets/owner 文档.md/图 1.png">\n')
    await writeFile(path.join(root, 'elsewhere/attachment.md'), '[attachment](<../docs/assets/owner 文档.md/guide.pdf>)\n')
    await writeFile(path.join(root, 'elsewhere/duplicate.md'), '![one](<../docs/assets/owner 文档.md/图 1.png>)\n![two](<../docs/assets/owner 文档.md/图 1.png>)\n')
    await writeFile(path.join(root, 'elsewhere/no.md'), [
      'Plain text ../docs/assets/owner 文档.md/图 1.png',
      '`![example](<../docs/assets/owner 文档.md/图 1.png>)`',
      '```md', '![example](<../docs/assets/owner 文档.md/图 1.png>)', '```',
      '![remote](https://example.org/docs/assets/owner%20%E6%96%87%E6%A1%A3.md/%E5%9B%BE%201.png)',
      '![remote](//example.org/docs/assets/owner%20%E6%96%87%E6%A1%A3.md/%E5%9B%BE%201.png)',
      '![outside](<../../docs/assets/owner 文档.md/图 1.png>)'
    ].join('\n'))
    await writeFile(path.join(root, 'elsewhere/wrong.md'), '![same relative name](<assets/owner 文档.md/图 1.png>)\n')
    const references = await findFileReferences(root, ['docs/assets/owner 文档.md/图 1.png'])
    expect(references.map((r) => r.sourcePath).sort()).toEqual([
      'docs/encoded.md', 'docs/owner 文档.md', 'elsewhere/cross.md', 'elsewhere/duplicate.md',
      'elsewhere/html.md', 'elsewhere/raw.md'
    ])
    expect(references.every((r) => r.kind === 'markdown')).toBe(true)
    const folderRefs = await findFileReferences(root, ['docs/assets/owner 文档.md'])
    expect(folderRefs.map((r) => r.sourcePath)).toContain('elsewhere/attachment.md')
    const cascadeRefs = await findFileReferences(root, ['docs/owner 文档.md', 'elsewhere/cross.md'])
    expect(cascadeRefs.map((r) => r.sourcePath).sort()).toEqual([
      'docs/encoded.md', 'elsewhere/attachment.md', 'elsewhere/duplicate.md', 'elsewhere/html.md', 'elsewhere/raw.md'
    ])
  })

  it('distinguishes exact path segments, query and fragment, encoded hash and links from code examples', async () => {
    const root = await makeRoot()
    await mkdir(path.join(root, 'a'), { recursive: true })
    await writeFile(path.join(root, 'a/image#1.png'), '')
    await writeFile(path.join(root, 'a/target.pdf'), '')
    await writeFile(path.join(root, 'a/image.md'), '![image](./image%231.png?cache=1#preview)\n')
    await writeFile(path.join(root, 'a/file.md'), '[file](target.pdf#page=2)\n')
    await writeFile(path.join(root, 'a/no.md'), '[other](target.pdf.bak)\n`[example](target.pdf)`\n')
    expect(await findFileReferences(root, ['a/image#1.png'])).toEqual([
      { sourcePath: 'a/image.md', targetPath: 'a/image#1.png', kind: 'markdown' }
    ])
    expect(await findFileReferences(root, ['a/target.pdf'])).toEqual([
      { sourcePath: 'a/file.md', targetPath: 'a/target.pdf', kind: 'markdown' }
    ])
  })

})
