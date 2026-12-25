import { describe, expect, it } from 'vitest'
import {
  easeOutCubic,
  orbitCameraAroundPivot,
  selectBestPickBox,
  zoomCameraAroundPivot,
  type CameraVec3
} from '../../../shared/utils/previewExtCamera'

function sub(a: CameraVec3, b: CameraVec3): CameraVec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function dot(a: CameraVec3, b: CameraVec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a: CameraVec3, b: CameraVec3): CameraVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0]
  ]
}

function normalize(v: CameraVec3): CameraVec3 {
  const l = Math.hypot(v[0], v[1], v[2])
  return [v[0] / l, v[1] / l, v[2] / l]
}

/** 计算世界点在 Z-up 透视相机下的归一化屏幕投影坐标（与 fov 无关的 tan(theta) 比值）。 */
function projectNdc(point: CameraVec3, pos: CameraVec3, target: CameraVec3): [number, number] {
  const forward = normalize(sub(target, pos))
  const right = normalize(cross(forward, [0, 0, 1]))
  const up = cross(right, forward)
  const rel = sub(point, pos)
  const z = dot(rel, forward)
  return [dot(rel, right) / z, dot(rel, up) / z]
}

describe('previewExtCamera', () => {
  it('围绕偏心 pivot 轨道旋转时保持 pivot 屏幕投影位置与距相机距离不变', () => {
    const position: CameraVec3 = [10, -20, 15]
    const target: CameraVec3 = [0, 0, 0]
    const pivot: CameraVec3 = [8, 3, 2]

    const ndcBefore = projectNdc(pivot, position, target)
    const distBefore = Math.hypot(...sub(position, pivot))
    const viewDistBefore = Math.hypot(...sub(position, target))

    const next = orbitCameraAroundPivot({
      position,
      target,
      pivot,
      deltaYaw: -0.45,
      deltaPitch: -0.25
    })

    const ndcAfter = projectNdc(pivot, next.position, next.target)
    const distAfter = Math.hypot(...sub(next.position, pivot))
    const viewDistAfter = Math.hypot(...sub(next.position, next.target))

    expect(ndcAfter[0]).toBeCloseTo(ndcBefore[0], 6)
    expect(ndcAfter[1]).toBeCloseTo(ndcBefore[1], 6)
    expect(distAfter).toBeCloseTo(distBefore, 6)
    expect(viewDistAfter).toBeCloseTo(viewDistBefore, 6)
  })

  it('轨道旋转遵守极角上下限且方向与 OrbitControls 一致', () => {
    const start = {
      position: [0, -10, 0] as CameraVec3,
      target: [0, 0, 0] as CameraVec3,
      pivot: [0, 0, 0] as CameraVec3
    }
    // 向右拖 dx > 0 -> deltaYaw < 0，相机移向 -X
    const yawed = orbitCameraAroundPivot({ ...start, deltaYaw: -0.5, deltaPitch: 0 })
    expect(yawed.position[0]).toBeLessThan(0)
    // 向下拖 dy > 0 -> deltaPitch < 0，极角减小，相机抬升到 +Z
    const pitched = orbitCameraAroundPivot({ ...start, deltaYaw: 0, deltaPitch: -0.5 })
    expect(pitched.position[2]).toBeGreaterThan(0)

    const clampedTop = orbitCameraAroundPivot({ ...start, deltaYaw: 0, deltaPitch: -10, minPolar: 0.1 })
    const phiTop = Math.acos(clampedTop.position[2] / Math.hypot(...clampedTop.position))
    expect(phiTop).toBeCloseTo(0.1, 6)

    const clampedBot = orbitCameraAroundPivot({ ...start, deltaYaw: 0, deltaPitch: 10, maxPolar: Math.PI - 0.15 })
    const phiBot = Math.acos(clampedBot.position[2] / Math.hypot(...clampedBot.position))
    expect(phiBot).toBeCloseTo(Math.PI - 0.15, 6)
  })

  it('围绕偏心 pivot 缩放时保持屏幕投影不变，pivot 在相机后方时返回 null', () => {
    const position: CameraVec3 = [5, -18, 12]
    const target: CameraVec3 = [0, 0, 0]
    const pivot: CameraVec3 = [7, 2, -1]

    const ndcBefore = projectNdc(pivot, position, target)
    const distBefore = Math.hypot(...sub(position, pivot))

    const zoomed = zoomCameraAroundPivot({
      position,
      target,
      pivot,
      scale: 0.5,
      minDistance: 0.1,
      maxDistance: 1000
    })
    expect(zoomed).not.toBeNull()
    const ndcAfter = projectNdc(pivot, zoomed!.position, zoomed!.target)
    const distAfter = Math.hypot(...sub(zoomed!.position, pivot))

    expect(ndcAfter[0]).toBeCloseTo(ndcBefore[0], 6)
    expect(ndcAfter[1]).toBeCloseTo(ndcBefore[1], 6)
    expect(distAfter).toBeCloseTo(distBefore * 0.5, 6)

    const behind = zoomCameraAroundPivot({
      position: [0, 0, 0],
      target: [0, 1, 0],
      pivot: [0, -5, 0],
      scale: 0.5
    })
    expect(behind).toBeNull()
  })

  it('selectBestPickBox 过滤隐藏图层并用最小包围体积消歧', () => {
    // 盒 0：大容器（可见，层 0）；盒 1：小物体（可见，层 1，在盒 0 内）；盒 2：更小物体（隐藏，层 2）
    const boxes = new Float32Array([
      -10, -10, -10, 10, 10, 10,
      -1, -1, -1, 1, 1, 1,
      -0.2, -0.2, -0.2, 0.2, 0.2, 0.2
    ])
    const pickLayers = new Uint16Array([0, 1, 2])
    const hiddenLayerIndices = new Set([2])

    // 命中中心表面点：过滤隐藏的盒 2，优先选包含该点且体积最小的盒 1（而非大容器盒 0）
    const picked = selectBestPickBox({
      boxes,
      pickLayers,
      hiddenLayerIndices,
      rayOrigin: [0, -20, 0],
      rayDir: [0, 1, 0],
      surfaceHit: [0, 0, 0]
    })
    expect(picked).toBe(1)

    // 隐藏层 1 后应退回可见的大容器盒 0
    const pickedFallback = selectBestPickBox({
      boxes,
      pickLayers,
      hiddenLayerIndices: new Set([1, 2]),
      rayOrigin: [0, -20, 0],
      rayDir: [0, 1, 0],
      surfaceHit: [0, 0, 0]
    })
    expect(pickedFallback).toBe(0)

    // 所有命中盒均隐藏时返回 -1
    const pickedNone = selectBestPickBox({
      boxes,
      pickLayers,
      hiddenLayerIndices: new Set([0, 1, 2]),
      rayOrigin: [0, -20, 0],
      rayDir: [0, 1, 0]
    })
    expect(pickedNone).toBe(-1)
  })

  it('easeOutCubic 在边界与单调性上符合预期', () => {
    expect(easeOutCubic(-1)).toBe(0)
    expect(easeOutCubic(0)).toBe(0)
    expect(easeOutCubic(0.5)).toBeCloseTo(0.875, 6)
    expect(easeOutCubic(1)).toBe(1)
    expect(easeOutCubic(2)).toBe(1)
  })
})
