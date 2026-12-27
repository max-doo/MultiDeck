import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import {
  CANVAS_MAX_BYTES,
  MULTIDECK_CANVAS_VERSION,
  type CanvasAiNodeMultideck,
  type CanvasDocument,
  type CanvasNode
} from '../../shared/types/canvas'
import {
  computeInputDigest,
  computeNodeStaleState,
  createEmptyCanvasDocument,
  findNonOverlappingPosition,
  groupContainsNode,
  parseCanvasDocument,
  rectsOverlap,
  serializeCanvasDocument,
  wouldCreateAiCycle
} from '../../shared/utils/canvasFile'
import {
  computeCanvasRevision,
  readCanvasFile,
  saveCanvasAsset,
  saveCanvasFile
} from './canvasFileService'

const execFileAsync = promisify(execFile)
const LAYOUT_SCRIPT = path.resolve(process.cwd(), 'build/skills/internal/canvas/scripts/layout_canvas.mjs')

describe('canvasFile 纯函数解析 / 迁移 / 导出 / 几何', () => {
  it('创建空画布并往返序列化保持 MultiDeck v3 结构', () => {
    const empty = createEmptyCanvasDocument()
    const raw = serializeCanvasDocument(empty)
    const parsed = parseCanvasDocument(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.doc.nodes).toEqual([])
    expect(parsed.doc.edges).toEqual([])
    expect(parsed.doc.multideck?.version).toBe(MULTIDECK_CANVAS_VERSION)
    expect(parsed.migratedFrom).toBeUndefined()
  })

  it('兼容标准 JSON Canvas 1.0 并保留未知字段；plain 导出剥离 multideck', () => {
    const raw = JSON.stringify({
      customRoot: 'keep-me',
      nodes: [
        {
          id: 'n1',
          type: 'text',
          text: '普通卡片',
          x: 10,
          y: 20,
          width: 240,
          height: 120,
          customNode: 42
        },
        {
          id: 'ai1',
          type: 'text',
          text: '',
          x: 320,
          y: 20,
          width: 340,
          height: 220,
          multideck: {
            kind: 'ai-node',
            modality: 'text',
            current: null,
            draft: {
              target: { kind: 'api', providerId: 'openai', modelId: 'gpt-4.1' },
              prompt: '总结',
              output: 'text',
              inputs: [{ id: 'in1', nodeId: 'n1', role: 'context' }]
            },
            history: [],
            editing: true
          }
        }
      ],
      edges: [
        { id: 'e1', fromNode: 'n1', toNode: 'ai1', customEdge: true }
      ]
    })

    const parsed = parseCanvasDocument(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.migratedFrom).toBe('plain')
    expect(parsed.doc.extras?.customRoot).toBe('keep-me')
    expect(parsed.doc.nodes[0].extras?.customNode).toBe(42)
    expect(parsed.doc.edges[0].extras?.customEdge).toBe(true)

    const v3Json = JSON.parse(serializeCanvasDocument(parsed.doc))
    expect(v3Json.multideck.version).toBe(3)
    expect(v3Json.customRoot).toBe('keep-me')
    expect(v3Json.nodes[0].customNode).toBe(42)
    expect(v3Json.edges[0].customEdge).toBe(true)

    const plainJson = JSON.parse(serializeCanvasDocument(parsed.doc, { plain: true }))
    expect(plainJson.multideck).toBeUndefined()
    expect(plainJson.customRoot).toBeUndefined()
    expect(plainJson.nodes[0].multideck).toBeUndefined()
    expect(plainJson.nodes[1].multideck).toBeUndefined()
    expect(plainJson.nodes[1].text).toBe('[AI 草稿]')
  })

  it('将 V1/V2 原型字段无损迁移到 v3 并标记 needsReview', () => {
    const v1Raw = JSON.stringify({
      nodes: [
        {
          id: 'old1',
          type: 'text',
          text: '历史结果',
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          multideck: { model: 'ChatGPT', prompt: '讲清楚', inputs: ['a'] }
        }
      ],
      edges: [],
      multideck: { version: 1 }
    })
    const v1 = parseCanvasDocument(v1Raw)
    expect(v1.ok).toBe(true)
    if (v1.ok) {
      expect(v1.migratedFrom).toBe('v1')
      const md = v1.doc.nodes[0].multideck as CanvasAiNodeMultideck
      expect(md.kind).toBe('ai-node')
      expect(md.modality).toBe('text')
      expect(md.needsReview).toBe(true)
      expect(md.current?.target).toEqual({ kind: 'web', platformId: 'chatgpt', label: 'ChatGPT' })
      expect(md.current?.inputs[0].nodeId).toBe('a')
    }

    const v2Raw = JSON.stringify({
      nodes: [
        {
          id: 'old2',
          type: 'text',
          text: '图片草稿',
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          multideck: {
            kind: 'ai-image',
            versions: [{ model: 'gemini', prompt: '海报', output: 'image', inputs: [] }],
            index: 0,
            editing: false
          }
        }
      ],
      edges: [],
      multideck: { version: 2 }
    })
    const v2 = parseCanvasDocument(v2Raw)
    expect(v2.ok).toBe(true)
    if (v2.ok) {
      expect(v2.migratedFrom).toBe('v2')
      const md = v2.doc.nodes[0].multideck as CanvasAiNodeMultideck
      expect(md.modality).toBe('image')
      expect(md.current?.output).toBe('image')
      expect(md.needsReview).toBe(true)
    }
  })

  it('拒绝损坏 JSON、重复 ID、非法路径、悬空边与更高版本号', () => {
    expect(parseCanvasDocument('{bad json').ok).toBe(false)
    expect(parseCanvasDocument(JSON.stringify({ nodes: [], edges: [], multideck: { version: 99 } })).ok).toBe(false)
    expect(
      parseCanvasDocument(JSON.stringify({
        nodes: [
          { id: 'dup', type: 'text', text: '', x: 0, y: 0, width: 100, height: 100 },
          { id: 'dup', type: 'text', text: '', x: 10, y: 10, width: 100, height: 100 }
        ],
        edges: []
      })).ok
    ).toBe(false)
    expect(
      parseCanvasDocument(JSON.stringify({
        nodes: [{ id: 'f1', type: 'file', file: '../secret.md', x: 0, y: 0, width: 100, height: 100 }],
        edges: []
      })).ok
    ).toBe(false)
    expect(
      parseCanvasDocument(JSON.stringify({
        nodes: [{ id: 'f2', type: 'file', file: 'C:/Windows/win.ini', x: 0, y: 0, width: 100, height: 100 }],
        edges: []
      })).ok
    ).toBe(false)
    expect(
      parseCanvasDocument(JSON.stringify({
        nodes: [{ id: 'f3', type: 'file', file: 'a\u0000b.md', x: 0, y: 0, width: 100, height: 100 }],
        edges: []
      })).ok
    ).toBe(false)
    expect(
      parseCanvasDocument(JSON.stringify({
        nodes: [{ id: 'n1', type: 'text', text: '', x: 0, y: 0, width: 100, height: 100 }],
        edges: [{ id: 'e1', fromNode: 'n1', toNode: 'missing' }]
      })).ok
    ).toBe(false)
  })

  it('准确检测 AI 引用环、过期摘要与不重叠放置', () => {
    const src: CanvasNode = { id: 'src', type: 'text', text: '旧内容', x: 0, y: 0, width: 240, height: 120 }
    const digest = computeInputDigest('旧内容', 'src', 'context')
    const aiA: CanvasNode = {
      id: 'aiA',
      type: 'text',
      text: 'A结果',
      x: 300,
      y: 0,
      width: 300,
      height: 180,
      multideck: {
        kind: 'ai-node',
        modality: 'text',
        current: {
          versionId: 'v1',
          target: { kind: 'api', providerId: 'openai', modelId: 'gpt-4.1' },
          prompt: 'q',
          output: 'text',
          inputs: [{ id: 'i1', nodeId: 'src', role: 'context', digest }]
        },
        draft: null,
        history: []
      }
    }
    const aiB: CanvasNode = {
      id: 'aiB',
      type: 'text',
      text: 'B结果',
      x: 660,
      y: 0,
      width: 300,
      height: 180,
      multideck: {
        kind: 'ai-node',
        modality: 'text',
        current: {
          versionId: 'v1',
          target: { kind: 'api', providerId: 'openai', modelId: 'gpt-4.1' },
          prompt: 'q2',
          output: 'text',
          inputs: [{ id: 'i2', nodeId: 'aiA', role: 'context' }]
        },
        draft: null,
        history: []
      }
    }

    expect(wouldCreateAiCycle([src, aiA, aiB], 'aiB', 'aiA')).toBe(true)
    expect(wouldCreateAiCycle([src, aiA, aiB], 'src', 'aiB')).toBe(false)
    expect(computeNodeStaleState(aiA, [src, aiA], (n) => (n.type === 'text' ? n.text : null))).toBe('fresh')
    expect(
      computeNodeStaleState(aiA, [{ ...src, text: '新内容' }, aiA], (n) => (n.type === 'text' ? n.text : null))
    ).toBe('stale')
    expect(computeNodeStaleState(aiA, [aiA], () => null)).toBe('missing')

    const pos = findNonOverlappingPosition([src, aiA], 260, 140, { x: 0, y: 0 }, 20)
    expect(rectsOverlap({ ...pos, width: 260, height: 140 }, src, 19)).toBe(false)
    expect(rectsOverlap({ ...pos, width: 260, height: 140 }, aiA, 19)).toBe(false)
  })
})

describe('canvasFileService 原子保存 / 并发冲突 / BOM / 资源落盘', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'multideck-canvas-test-'))
  })

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('无基线不覆盖已有文件，旧基线不重建被移动的文件', async () => {
    const rel = '移动.canvas'
    const file = path.join(tmpDir, rel)
    await writeFile(file, 'original')
    expect(await saveCanvasFile(tmpDir, rel, 'new', null)).toMatchObject({ saved: false })
    expect(await readFile(file, 'utf8')).toBe('original')
    await rm(file)
    expect(await saveCanvasFile(tmpDir, rel, 'new', computeCanvasRevision('original'))).toMatchObject({ saved: false })
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('外部超限文件和 BOM 边界均保留原件', async () => {
    const file = path.join(tmpDir, '边界.canvas')
    await writeFile(file, 'x'.repeat(CANVAS_MAX_BYTES + 1))
    await expect(saveCanvasFile(tmpDir, '边界.canvas', '{}', 'old')).rejects.toThrow('上限')
    expect((await readFile(file)).length).toBe(CANVAS_MAX_BYTES + 1)
    await writeFile(file, '\uFEFF{}')
    await expect(saveCanvasFile(tmpDir, '边界.canvas', 'x'.repeat(CANVAS_MAX_BYTES), computeCanvasRevision('{}'))).rejects.toThrow('上限')
    expect(await readFile(file, 'utf8')).toBe('\uFEFF{}')
  })

  it('原子保存支持 revision 冲突检测与 force 覆盖', async () => {
    const initial = serializeCanvasDocument(createEmptyCanvasDocument())
    const first = await saveCanvasFile(tmpDir, '研究.canvas', initial, null, false)
    expect(first.saved).toBe(true)
    if (!first.saved) return

    const read = await readCanvasFile(tmpDir, '研究.canvas')
    expect(read.revision).toBe(first.revision)

    // 模拟外部修改
    const externalDoc: CanvasDocument = {
      nodes: [{ id: 'ext', type: 'text', text: '外部变更', x: 0, y: 0, width: 200, height: 100 }],
      edges: [],
      multideck: { version: 3 }
    }
    const externalRaw = serializeCanvasDocument(externalDoc)
    await writeFile(path.join(tmpDir, '研究.canvas'), externalRaw, 'utf8')

    // 使用旧 revision 保存必须报冲突
    const conflict = await saveCanvasFile(tmpDir, '研究.canvas', initial, first.revision, false)
    expect(conflict.saved).toBe(false)
    if (!conflict.saved) {
      expect(conflict.conflict).toBe(true)
      expect(conflict.diskRevision).toBe(computeCanvasRevision(externalRaw))
    }

    // force 覆盖应成功
    const forced = await saveCanvasFile(tmpDir, '研究.canvas', initial, first.revision, true)
    expect(forced.saved).toBe(true)
  })

  it('保留现有文件 UTF-8 BOM 并拦截超出 5MB 的写入', async () => {
    const target = path.join(tmpDir, 'bom.canvas')
    const base = serializeCanvasDocument(createEmptyCanvasDocument())
    await writeFile(target, `\uFEFF${base}`, 'utf8')

    const read = await readCanvasFile(tmpDir, 'bom.canvas')
    expect(read.content.charCodeAt(0)).not.toBe(0xfeff)

    const updated = serializeCanvasDocument({
      nodes: [{ id: 't1', type: 'text', text: '保留 BOM', x: 0, y: 0, width: 200, height: 100 }],
      edges: [],
      multideck: { version: 3 }
    })
    const saved = await saveCanvasFile(tmpDir, 'bom.canvas', updated, read.revision, false)
    expect(saved.saved).toBe(true)
    const rawBytes = await readFile(target)
    expect(rawBytes[0]).toBe(0xef)
    expect(rawBytes[1]).toBe(0xbb)
    expect(rawBytes[2]).toBe(0xbf)

    const huge = 'x'.repeat(CANVAS_MAX_BYTES + 16)
    await expect(saveCanvasFile(tmpDir, 'bom.canvas', huge, null, true)).rejects.toThrow()
  })

  it('saveCanvasAsset 按画布分目录唯一落盘并校验格式与路径安全', async () => {
    const pngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const res1 = await saveCanvasAsset(tmpDir, '设计稿.canvas', {
      dataUrl: pngBase64,
      fileNamePrefix: '截图'
    })
    const res2 = await saveCanvasAsset(tmpDir, '设计稿.canvas', {
      dataUrl: pngBase64,
      fileNamePrefix: '截图'
    })
    expect(res1.relativePath).toMatch(/^画布资源\/设计稿\/截图-\d{8}-[a-f0-9]{6}\.png$/)
    expect(res2.relativePath).not.toBe(res1.relativePath)
    expect(res1.size).toBeGreaterThan(0)

    await expect(
      saveCanvasAsset(tmpDir, '设计稿.canvas', {
        dataUrl: 'data:text/html;base64,PGgxPmhpPC9oMT4=',
        fileNamePrefix: 'evil'
      })
    ).rejects.toThrow()
    await expect(
      saveCanvasAsset(tmpDir, '../escape.canvas', {
        dataUrl: pngBase64
      })
    ).rejects.toThrow()
  })
})

describe('内置 canvas Skill 确定性排版脚本 layout_canvas.mjs', () => {
  let tmpDir: string

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'multideck-canvas-skill-'))
    await writeFile(path.join(tmpDir, 'doc1.md'), '# 文档 1\n内容', 'utf8')
    await writeFile(path.join(tmpDir, 'doc2.md'), '# 文档 2\n内容', 'utf8')
  })

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('生成 10 节点 3 分组零重叠画布，紧包分组且 AI 节点强制保持 draft 态', async () => {
    const spec = {
      layout: 'section-grid',
      groups: [
        { id: 'g1', label: '输入材料', nodeIds: ['n1', 'n2', 'n3'] },
        { id: 'g2', label: '分析笔记', nodeIds: ['n4', 'n5', 'n6', 'n7'] },
        { id: 'g3', label: 'AI 综合', nodeIds: ['n8', 'n9', 'n10'] }
      ],
      nodes: [
        { id: 'n1', type: 'file', file: 'doc1.md' },
        { id: 'n2', type: 'file', file: 'doc2.md' },
        { id: 'n3', type: 'link', url: 'https://example.com' },
        { id: 'n4', type: 'text', text: '要点一：核心假设与前提说明。' },
        { id: 'n5', type: 'text', text: '要点二：用户访谈摘要。' },
        { id: 'n6', type: 'text', text: '要点三：竞争产品对比。' },
        { id: 'n7', type: 'text', text: '要点四：风险清单与缓释策略。' },
        { id: 'n8', type: 'ai', prompt: '基于输入材料总结核心结论', output: 'text', inputs: ['n1', 'n2'] },
        { id: 'n9', type: 'ai', prompt: '生成学习框架导图', output: 'map', inputs: ['n4', 'n5'] },
        { id: 'n10', type: 'text', text: '待确认事项' }
      ],
      edges: [
        { from: 'n1', to: 'n4', label: '支撑' },
        { from: 'n8', to: 'n10', label: '待审' }
      ]
    }
    const specPath = path.join(tmpDir, 'spec.json')
    await writeFile(specPath, JSON.stringify(spec), 'utf8')

    const { stdout } = await execFileAsync(process.execPath, [
      LAYOUT_SCRIPT,
      '--workspace',
      tmpDir,
      '--output',
      '框架.canvas',
      '--input',
      specPath
    ])
    const summary = JSON.parse(stdout)
    expect(summary.ok).toBe(true)
    expect(summary.nodeCount).toBe(10)
    expect(summary.groupCount).toBe(3)

    const rawOut = await readFile(path.join(tmpDir, '框架.canvas'), 'utf8')
    const parsed = parseCanvasDocument(rawOut)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return

    const contentNodes = parsed.doc.nodes.filter((n) => n.type !== 'group')
    const groups = parsed.doc.nodes.filter((n) => n.type === 'group')
    expect(contentNodes).toHaveLength(10)
    expect(groups).toHaveLength(3)

    // 内容节点两两零重叠
    for (let i = 0; i < contentNodes.length; i++) {
      for (let j = i + 1; j < contentNodes.length; j++) {
        expect(rectsOverlap(contentNodes[i], contentNodes[j], 0)).toBe(false)
      }
    }

    // 分组紧包所属成员
    for (const g of spec.groups) {
      const groupNode = groups.find((x) => x.id === g.id)!
      for (const nid of g.nodeIds) {
        const member = contentNodes.find((x) => x.id === nid)!
        expect(groupContainsNode(groupNode, member)).toBe(true)
      }
    }

    // AI 节点保持 editing: true / current: null
    const ai8 = contentNodes.find((x) => x.id === 'n8')!.multideck as CanvasAiNodeMultideck
    expect(ai8.kind).toBe('ai-node')
    expect(ai8.editing).toBe(true)
    expect(ai8.current).toBeNull()
    expect(ai8.draft?.inputs).toHaveLength(2)
  })

  it('拒绝路径逃逸输出与非法节点引用路径（非零退出）', async () => {
    const specPath = path.join(tmpDir, 'bad.json')
    await writeFile(
      specPath,
      JSON.stringify({ nodes: [{ id: 'bad', type: 'file', file: '../secret.md' }] }),
      'utf8'
    )
    await expect(
      execFileAsync(process.execPath, [
        LAYOUT_SCRIPT,
        '--workspace',
        tmpDir,
        '--output',
        'bad.canvas',
        '--input',
        specPath
      ])
    ).rejects.toThrow()
    await expect(
      execFileAsync(process.execPath, [
        LAYOUT_SCRIPT,
        '--workspace',
        tmpDir,
        '--output',
        '../outside.canvas',
        '--input',
        specPath
      ])
    ).rejects.toThrow()
  })
})
