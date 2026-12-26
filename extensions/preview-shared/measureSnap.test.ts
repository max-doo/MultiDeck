import { describe, expect, it } from 'vitest'
import { Matrix4, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three'
import { indexGeometry, snapAt } from './measureSnap'
import { measureLabel } from './tapeMeasure'
import type { WorkerLayer, WorkerLoadedMessage } from './types'

function layer(name: string, segments: number[], triangles: number[] = []): WorkerLayer {
  return { name, color: [0, 0, 0], segments: new Float32Array(segments), triangles: new Float32Array(triangles) }
}

const camera = new PerspectiveCamera(90, 1, 0.1, 100)
camera.position.z = 10
camera.updateMatrixWorld()
const plan = new OrthographicCamera(-5, 5, 5, -5, -100, 100)
plan.position.z = 10
plan.updateMatrixWorld()

function pick(layers: WorkerLayer[], x: number, y: number, hidden: string[] = [], planar = false) {
  return snapAt(indexGeometry(layers), new Set(hidden), planar ? plan : camera, planar, 1000, 1000, x, y)
}

describe('预览卷尺', () => {
  const wall = layer('wall', [], [
    -2, -2, 2, 2, -2, 2, 2, 2, 2,
    -2, -2, 2, 2, 2, 2, -2, 2, 2
  ])
  const behind = layer('back', [0, 0, 0, 4, 0, 0])

  it('共面网格内部不吸附剖分线，墙后端点不可选；隐藏墙后可选', () => {
    const hit = pick([wall, behind], 500, 500)
    expect(hit?.kind).toBe('面上')
    expect(hit?.point.z).toBeCloseTo(2)
    expect(pick([wall, behind], 500, 500, ['wall'])?.kind).toBe('端点')
    expect(pick([wall, behind], 500, 500, ['wall', 'back'])).toBeNull()
  })

  it('按候选点的深度捕捉轮廓，轮廓外空白不假定深度', () => {
    expect(pick([wall], 631, 371)?.kind).toBe('端点')
    expect(pick([wall], 500, 371)?.kind).toBe('中点')
    expect(pick([wall], 570, 372)?.kind).toBe('边上')
    expect(pick([wall], 650, 375)).toBeNull()
    expect(pick([layer('behind-camera', [0, 0, 12, 1, 0, 12])], 500, 500)).toBeNull()
  })

  it('沿透视斜边捕捉世界坐标的中点和最近投影点', () => {
    const sloped = layer('slope', [-2, 0, 0, 2, 0, 5])
    expect(pick([sloped], 500, 500)?.point.toArray()).toEqual([0, 0, 2.5])
    const hit = pick([sloped], 550, 500)
    expect(hit?.kind).toBe('边上')
    expect(hit?.point.x).toBeCloseTo(2 / 3)
    expect(hit?.point.z).toBeCloseTo(10 / 3)
  })

  it('2D 只量 XY，允许平面自由取点和短线中点', () => {
    const line = layer('short', [-0.08, 0, 1, 0.08, 0, 3])
    expect(pick([line], 500, 500, [], true)?.kind).toBe('中点')
    expect(pick([line], 492, 500, [], true)?.point.z).toBe(0)
    expect(pick([], 600, 300, [], true)?.point.y).toBeCloseTo(2)
  })

  it('共享索引网格的多个实例按世界变换捕捉，隐藏图层不可选', () => {
    const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0])
    const indices = new Uint32Array([0, 1, 2, 0, 2, 3])
    const instances: NonNullable<WorkerLoadedMessage['instanced']> = {
      meshes: [{ positions, indices, groups: [], bbox: [-1, -1, 0, 1, 1, 0] }],
      materials: [],
      batches: [
        { meshIndex: 0, layerKey: 'right', matrices: new Float32Array(new Matrix4().makeTranslation(2, 0, 2).elements) },
        { meshIndex: 0, layerKey: 'left', matrices: new Float32Array(new Matrix4().makeTranslation(-2, 0, 2).elements) }
      ]
    }
    const indexed = indexGeometry([], instances)
    const point = (x: number, y: number, hidden: string[] = []) =>
      snapAt(indexed, new Set(hidden), camera, false, 1000, 1000, x, y)
    expect(indexed).toHaveLength(2)
    expect(indexed[0].data).toBe(indexed[1].data)
    expect(indexed[0].indices).toBe(indices)
    expect(point(625, 500)?.kind).toBe('面上')
    expect(point(625, 500)?.point.distanceTo(new Vector3(2, 0, 2))).toBeLessThan(1e-8)
    expect(point(375, 500)?.point.distanceTo(new Vector3(-2, 0, 2))).toBeLessThan(1e-8)
    expect(point(563, 438)?.kind).toBe('端点')
    expect(point(625, 500, ['right'])).toBeNull()
  })

  it('斜距、分轴、SKP 的 Y-up 轴序与 2D 的投影长度一致', () => {
    const a = new Vector3()
    const b = new Vector3(3, 4, 12)
    expect(measureLabel(a, b, false, 'mm', false)).toBe('13 mm\nΔX 3   ΔY 4   ΔZ 12')
    expect(measureLabel(a, b, true, 'mm', false)).toBe('5 mm\nΔX 3   ΔY 4')
    expect(measureLabel(a, b, false, 'm', true)).toBe('13 m\nΔX 3   ΔY 12   ΔZ 4')
  })
})
