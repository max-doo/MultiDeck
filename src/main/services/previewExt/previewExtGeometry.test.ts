import { describe, expect, it } from 'vitest'
import {
  aciToRgb,
  canExpandInsert,
  clampWarnings,
  computeRobustBounds,
  createBoundsAccumulator,
  filterFaceVertices,
  Float32Builder,
  isValidThumbnailBytes,
  normalizeBounds
} from '../../../shared/utils/previewExtGeometry'

describe('previewExtGeometry', () => {
  it('忽略 ±1e20 的异常坐标并自算包围盒', () => {
    const acc = createBoundsAccumulator()
    acc.include(1e20, 1e20, 0)
    acc.include(Number.NaN, 0, 0)
    acc.include(0, 0, 0)
    acc.include(10, 5, -2)
    expect(acc.result()).toEqual({ min: [0, 0, -2], max: [10, 5, 0] })
  })

  it('退化包围盒归一化为默认半径 1', () => {
    expect(normalizeBounds({ min: [5, 5, 5], max: [5, 5, 5] })).toEqual({
      min: [4, 4, 4],
      max: [6, 6, 6]
    })
    expect(normalizeBounds({ min: [0, 0, 0], max: [2, 0, 0] })).toEqual({ min: [0, 0, 0], max: [2, 0, 0] })
  })

  it('Float32Builder 跨块累加并按顺序输出', () => {
    const builder = new Float32Builder(9)
    builder.push9(1, 2, 3, 4, 5, 6, 7, 8, 9)
    builder.push9(10, 11, 12, 13, 14, 15, 16, 17, 18)
    builder.push6(19, 20, 21, 22, 23, 24)
    expect(builder.length).toBe(24)
    expect(Array.from(builder.finish())).toEqual(Array.from({ length: 24 }, (_, index) => index + 1))
  })

  it('computeRobustBounds 排除远离主体的孤立对象', () => {
    const boxes = [
      { min: [0, 0, 0] as [number, number, number], max: [100, 100, 20] as [number, number, number] },
      { min: [20, 10, 0] as [number, number, number], max: [60, 60, 10] as [number, number, number] },
      { min: [10, 20, 0] as [number, number, number], max: [40, 80, 12] as [number, number, number] },
      { min: [166932, 181080, 0] as [number, number, number], max: [168343, 182153, 0] as [number, number, number] }
    ]
    expect(computeRobustBounds(boxes)).toEqual({ min: [0, 0, 0], max: [100, 100, 20] })
    expect(computeRobustBounds([])).toBeNull()
  })

  it('3DFACE 三点面过滤 dxf-parser 多出的空顶点', () => {
    const points = filterFaceVertices([
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      {},
      { x: Number.POSITIVE_INFINITY, y: 0, z: 0 }
    ])
    expect(points).toEqual([
      [0, 0, 0],
      [1, 0, 0],
      [0, 1, 0]
    ])
  })

  it('INSERT 递归有深度与实例数上限', () => {
    expect(canExpandInsert({ depth: 15, instances: 99 }, { depth: 16, instances: 100 })).toBe(true)
    expect(canExpandInsert({ depth: 16, instances: 1 }, { depth: 16, instances: 100 })).toBe(false)
    expect(canExpandInsert({ depth: 1, instances: 100 }, { depth: 16, instances: 100 })).toBe(false)
  })

  it('ACI 7 随明暗背景自适应，其余索引保持稳定', () => {
    expect(aciToRgb(7, true)).toEqual([255, 255, 255])
    expect(aciToRgb(7, false)).toEqual([0, 0, 0])
    expect(aciToRgb(1, true)).toEqual([255, 0, 0])
    expect(aciToRgb(5, false)).toEqual([0, 0, 255])
    expect(aciToRgb(8, true)).toEqual([128, 128, 128])
    expect(aciToRgb(250, true)).toEqual([51, 51, 51])
  })

  it('SKP 缩略图只接受真实 PNG/JPEG 字节', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2])
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2])
    const svg = new TextEncoder().encode('<svg></svg>')
    expect(isValidThumbnailBytes(png, 'image/png')).toBe(true)
    expect(isValidThumbnailBytes(jpeg, 'image/jpeg')).toBe(true)
    expect(isValidThumbnailBytes(svg, 'image/png')).toBe(false)
    expect(isValidThumbnailBytes(png, 'image/jpeg')).toBe(false)
  })

  it('warnings 去重并限制条数', () => {
    const warnings = Array.from({ length: 40 }, (_, index) => `w${index}`)
    warnings.push('w0')
    const result = clampWarnings(warnings)
    expect(result).toHaveLength(20)
    expect(new Set(result).size).toBe(20)
  })
})
