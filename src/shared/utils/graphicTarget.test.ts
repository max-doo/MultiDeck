import { describe, expect, it } from 'vitest'
import {
  createGraphicTarget,
  graphicKindOfPath,
  graphicTargetFileStem,
  graphicTargetKey,
  sanitizeGraphicTarget,
  sanitizeGraphicTargets
} from './graphicTarget'

describe('graphicTarget', () => {
  it('识别三类图示扩展名（大小写不敏感）', () => {
    expect(graphicKindOfPath('a/b/调研.mindmap.md')).toBe('mindmap')
    expect(graphicKindOfPath('A/B.MINDMAP.MD')).toBe('mindmap')
    expect(graphicKindOfPath('白板.canvas')).toBe('canvas')
    expect(graphicKindOfPath('流程.drawio')).toBe('drawio')
    expect(graphicKindOfPath('流程.dio')).toBe('drawio')
    expect(graphicKindOfPath('普通笔记.md')).toBeNull()
    expect(graphicKindOfPath('普通代码.ts')).toBeNull()
  })

  it('目标 key 规范化 Windows 反斜杠、大小写根路径与尾斜杠', () => {
    const t = createGraphicTarget('D:\\Vault\\Root\\', 'mindmaps\\产品.canvas')
    expect(t).not.toBeNull()
    expect(t!.kind).toBe('canvas')
    expect(t!.rootPath).toBe('D:/Vault/Root')
    expect(t!.relativePath).toBe('mindmaps/产品.canvas')
    expect(t!.key).toBe(graphicTargetKey('d:/vault/root/', './mindmaps/产品.canvas'))
  })

  it('盘符根目录保留斜杠，避免退化为 D:', () => {
    const t = createGraphicTarget('D:\\', 'test.drawio')
    expect(t?.rootPath).toBe('D:/')
    expect(t?.kind).toBe('drawio')
  })

  it('文件茎去掉对应复合后缀', () => {
    expect(graphicTargetFileStem({ relativePath: 'x/需求梳理.mindmap.md' })).toBe('需求梳理')
    expect(graphicTargetFileStem({ relativePath: '白板.canvas' })).toBe('白板')
    expect(graphicTargetFileStem({ relativePath: '架构.drawio' })).toBe('架构')
    expect(graphicTargetFileStem({ relativePath: '架构.dio' })).toBe('架构')
  })

  it('持久化清洗剔除非法项并按 key 去重，重算 key 防篡改', () => {
    const a = createGraphicTarget('D:/v', 'a.canvas')!
    const list = sanitizeGraphicTargets([
      { rootPath: 'D:\\v', relativePath: 'a.canvas', key: 'spoofed', kind: 'drawio' },
      a,
      { rootPath: '', relativePath: 'b.canvas' },
      { rootPath: 'D:/v', relativePath: 'not-graphic.txt' },
      null,
      { rootPath: 'D:/v', relativePath: 'b.mindmap.md' }
    ])
    expect(list).toHaveLength(2)
    expect(list[0].key).toBe(a.key)
    expect(list[0].kind).toBe('canvas')
    expect(sanitizeGraphicTarget('bad')).toBeNull()
    expect(createGraphicTarget('D:/v', '../outside.canvas')).toBeNull()
    expect(createGraphicTarget('D:/v', 'D:/outside.drawio')).toBeNull()
  })
})
