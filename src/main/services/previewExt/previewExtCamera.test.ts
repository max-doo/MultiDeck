import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SUN_AZIMUTH_DEG,
  DEFAULT_SUN_ELEVATION_DEG,
  WALKTHROUGH_MAX_PITCH,
  applyWalkthroughLook,
  computeOrbitTargetOnExitWalkthrough,
  computeShadowFrustum,
  computeWalkthroughMetrics,
  computeWalkthroughVelocity,
  directionFromYawPitch,
  easeOutCubic,
  orbitCameraAroundPivot,
  orthoHalfHeightFromPerspective,
  perspectiveDistanceFromOrthoHalfHeight,
  selectBestPickBox,
  sunDirectionFromAngles,
  unitsPerMeterFromLengthUnit,
  viewDirectionFromCubeVector,
  yawPitchFromDirection,
  zoomCameraAroundPivot,
  zoomOrthoCameraAroundPivot,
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

  it('unitsPerMeterFromLengthUnit 正确换算常用单位并忽略未知单位', () => {
    expect(unitsPerMeterFromLengthUnit('m')).toBe(1)
    expect(unitsPerMeterFromLengthUnit('mm')).toBe(1000)
    expect(unitsPerMeterFromLengthUnit('cm')).toBe(100)
    expect(unitsPerMeterFromLengthUnit('dm')).toBe(10)
    expect(unitsPerMeterFromLengthUnit('km')).toBe(0.001)
    expect(unitsPerMeterFromLengthUnit('μm')).toBe(1_000_000)
    expect(unitsPerMeterFromLengthUnit('in')).toBeCloseTo(1 / 0.0254, 6)
    expect(unitsPerMeterFromLengthUnit('in (US)')).toBeCloseTo(1 / 0.0254, 6)
    expect(unitsPerMeterFromLengthUnit('ft')).toBeCloseTo(1 / 0.3048, 6)
    expect(unitsPerMeterFromLengthUnit('ft (US)')).toBeCloseTo(1 / 0.3048, 6)
    expect(unitsPerMeterFromLengthUnit('yd')).toBeCloseTo(1 / 0.9144, 6)
    expect(unitsPerMeterFromLengthUnit('yd (US)')).toBeCloseTo(1 / 0.9144, 6)
    expect(unitsPerMeterFromLengthUnit('unknown')).toBeNull()
    expect(unitsPerMeterFromLengthUnit(undefined)).toBeNull()
  })

  it('computeWalkthroughMetrics 在 mm/m/大场地/小模型/无单位下满足速度与裁剪面比例约束', () => {
    const meters = computeWalkthroughMetrics(50, 'm')
    expect(meters.unitsPerMeter).toBe(1)
    expect(meters.baseSpeed).toBeCloseTo(3.5, 6)
    expect(meters.eyeHeight).toBeCloseTo(1.65, 6)
    expect(meters.farPlane / meters.nearPlane).toBeLessThanOrEqual(80_000.01)

    const millimeters = computeWalkthroughMetrics(20_000, 'mm')
    expect(millimeters.unitsPerMeter).toBe(1000)
    expect(millimeters.baseSpeed).toBeCloseTo(3500, 6)
    expect(millimeters.eyeHeight).toBeCloseTo(1650, 6)
    expect(millimeters.farPlane / millimeters.nearPlane).toBeLessThanOrEqual(80_000.01)

    const hugeSite = computeWalkthroughMetrics(100_000, 'm')
    expect(hugeSite.baseSpeed).toBeCloseTo(1500, 6)
    expect(hugeSite.farPlane / hugeSite.nearPlane).toBeLessThanOrEqual(80_000.01)

    const tinyModel = computeWalkthroughMetrics(0.5, 'm')
    expect(tinyModel.baseSpeed).toBeCloseTo(0.3, 6)
    expect(tinyModel.eyeHeight).toBeCloseTo(0.25, 6)
    expect(tinyModel.farPlane / tinyModel.nearPlane).toBeLessThanOrEqual(80_000.01)

    const unitless = computeWalkthroughMetrics(10)
    expect(unitless.unitsPerMeter).toBeNull()
    expect(unitless.baseSpeed).toBeCloseTo(1.2, 6)
    expect(unitless.eyeHeight).toBeCloseTo(0.4, 6)
    expect(unitless.farPlane / unitless.nearPlane).toBeLessThanOrEqual(80_000.01)
  })

  it('yawPitchFromDirection 与 directionFromYawPitch 往返一致且处理退化向量', () => {
    const samples: CameraVec3[] = [
      [1, 0, 0],
      [0, 1, 0],
      [-1, 1, 0.5],
      [2, -3, -1]
    ]
    for (const raw of samples) {
      const len = Math.hypot(...raw)
      const expected = [raw[0] / len, raw[1] / len, raw[2] / len]
      const { yaw, pitch } = yawPitchFromDirection(raw)
      const back = directionFromYawPitch(yaw, pitch)
      expect(back[0]).toBeCloseTo(expected[0], 6)
      expect(back[1]).toBeCloseTo(expected[1], 6)
      expect(back[2]).toBeCloseTo(expected[2], 6)
    }

    const fallback = yawPitchFromDirection([0, 0, 0])
    const fallbackDir = directionFromYawPitch(fallback.yaw, fallback.pitch)
    expect(fallbackDir[0]).toBeCloseTo(0, 6)
    expect(fallbackDir[1]).toBeCloseTo(1, 6)
    expect(fallbackDir[2]).toBeCloseTo(0, 6)
  })

  it('applyWalkthroughLook 遵循右移右转/上移抬头并钳位俯仰角', () => {
    const rightTurn = applyWalkthroughLook(0, 0, 100, 0, 0.002)
    expect(rightTurn.yaw).toBeLessThan(0)
    const lookUp = applyWalkthroughLook(0, 0, 0, -100, 0.002)
    expect(lookUp.pitch).toBeGreaterThan(0)
    expect(applyWalkthroughLook(0, 0, 0, -10_000, 0.01).pitch).toBeCloseTo(WALKTHROUGH_MAX_PITCH, 6)
    expect(applyWalkthroughLook(0, 0, 0, 10_000, 0.01).pitch).toBeCloseTo(-WALKTHROUGH_MAX_PITCH, 6)
  })

  it('computeWalkthroughVelocity 按 Z-up 右向移动并归一化斜走速度', () => {
    // 朝 +Y 看时，向右应为 +X
    const strafe = computeWalkthroughVelocity({
      yaw: Math.PI / 2,
      pitch: 0,
      forward: 0,
      right: 1,
      up: 0,
      speed: 4
    })
    expect(strafe[0]).toBeCloseTo(4, 6)
    expect(strafe[1]).toBeCloseTo(0, 6)
    expect(strafe[2]).toBeCloseTo(0, 6)

    const diag = computeWalkthroughVelocity({
      yaw: 0.3,
      pitch: 0.2,
      forward: 1,
      right: 1,
      up: 1,
      speed: 5
    })
    expect(Math.hypot(...diag)).toBeCloseTo(5, 6)

    const idle = computeWalkthroughVelocity({
      yaw: 0,
      pitch: 0,
      forward: 0,
      right: 0,
      up: 0,
      speed: 5
    })
    expect(idle).toEqual([0, 0, 0])
  })

  it('computeOrbitTargetOnExitWalkthrough 返回当前视线前方共线点避免跳动', () => {
    const pos: CameraVec3 = [10, -5, 3]
    const yaw = 0.6
    const pitch = -0.2
    const forward = directionFromYawPitch(yaw, pitch)
    const target = computeOrbitTargetOnExitWalkthrough(pos, yaw, pitch, [0, 0, 0], 20)
    const delta = sub(target, pos)
    const dist = Math.hypot(...delta)
    expect(dist).toBeGreaterThanOrEqual(1)
    expect(dist).toBeLessThanOrEqual(30)
    expect(delta[0] / dist).toBeCloseTo(forward[0], 6)
    expect(delta[1] / dist).toBeCloseTo(forward[1], 6)
    expect(delta[2] / dist).toBeCloseTo(forward[2], 6)
  })

  it('透视与正交等价视野换算双向无损', () => {
    const dist = 42
    const fov = 45
    const halfHeight = orthoHalfHeightFromPerspective(dist, fov)
    expect(halfHeight).toBeCloseTo(dist * Math.tan((fov * Math.PI) / 360), 6)
    expect(perspectiveDistanceFromOrthoHalfHeight(halfHeight, fov)).toBeCloseTo(dist, 6)
  })

  it('zoomOrthoCameraAroundPivot 缩放时保持偏心 pivot 屏幕相对坐标不变', () => {
    const position: CameraVec3 = [0, -30, 10]
    const target: CameraVec3 = [0, 0, 0]
    const pivot: CameraVec3 = [6, 2, -3]
    const zoomBefore = 1.5

    const forward = normalize(sub(target, position))
    const right = normalize(cross(forward, [0, 0, 1]))
    const up = cross(right, forward)
    const relBefore = sub(pivot, target)
    const sxBefore = dot(relBefore, right) * zoomBefore
    const syBefore = dot(relBefore, up) * zoomBefore

    const next = zoomOrthoCameraAroundPivot({
      position,
      target,
      pivot,
      zoom: zoomBefore,
      scale: 0.5
    })
    expect(next).not.toBeNull()
    expect(next!.zoom).toBeCloseTo(3, 6)
    const relAfter = sub(pivot, next!.target)
    expect(dot(relAfter, right) * next!.zoom).toBeCloseTo(sxBefore, 6)
    expect(dot(relAfter, up) * next!.zoom).toBeCloseTo(syBefore, 6)
  })

  it('viewDirectionFromCubeVector 归一化面/棱/角且保护顶底极点无万向节奇异', () => {
    const top = viewDirectionFromCubeVector(0, 0, 1)
    expect(top[2]).toBeCloseTo(1, 5)
    expect(top[1]).toBeLessThan(0)
    expect(Math.hypot(...top)).toBeCloseTo(1, 6)

    const bottom = viewDirectionFromCubeVector(0, 0, -1)
    expect(bottom[2]).toBeCloseTo(-1, 5)
    expect(bottom[1]).toBeLessThan(0)
    expect(Math.hypot(...bottom)).toBeCloseTo(1, 6)

    const corner = viewDirectionFromCubeVector(1, -1, 1)
    expect(Math.hypot(...corner)).toBeCloseTo(1, 6)
    expect(corner[0]).toBeCloseTo(1 / Math.sqrt(3), 6)
  })

  it('sunDirectionFromAngles 遵守建筑方位角约定并钳位高度角', () => {
    const north = sunDirectionFromAngles(0, 0)
    // 高度角最小钳位为 5°
    expect(north[2]).toBeCloseTo(Math.sin((5 * Math.PI) / 180), 6)
    expect(north[1]).toBeGreaterThan(0.99)

    const east = sunDirectionFromAngles(90, 30)
    expect(east[0]).toBeCloseTo(Math.cos((30 * Math.PI) / 180), 6)
    expect(east[1]).toBeCloseTo(0, 6)

    const south = sunDirectionFromAngles(180, 99)
    expect(south[2]).toBeCloseTo(Math.sin((89 * Math.PI) / 180), 6)

    const west = sunDirectionFromAngles(270, 45)
    expect(west[0]).toBeLessThan(0)
    expect(west[1]).toBeCloseTo(0, 6)
  })

  it('computeShadowFrustum 完整包裹 AABB 8 角点且对扁平场地给出紧凑深度', () => {
    const minB: CameraVec3 = [-20, -10, 0]
    const maxB: CameraVec3 = [20, 10, 4]
    const sunDir = sunDirectionFromAngles(DEFAULT_SUN_AZIMUTH_DEG, DEFAULT_SUN_ELEVATION_DEG)
    const frustum = computeShadowFrustum(minB, maxB, sunDir)
    expect(frustum.far).toBeGreaterThan(frustum.near)
    expect(frustum.right).toBeGreaterThan(frustum.left)
    expect(frustum.top).toBeGreaterThan(frustum.bottom)

    const rightVec = normalize(cross(frustum.up, sunDir))
    for (const x of [minB[0], maxB[0]]) {
      for (const y of [minB[1], maxB[1]]) {
        for (const z of [minB[2], maxB[2]]) {
          const rel = sub([x, y, z], frustum.lightPosition)
          const lx = dot(rel, rightVec)
          const ly = dot(rel, frustum.up)
          const lz = -dot(rel, sunDir)
          expect(lx).toBeGreaterThanOrEqual(frustum.left)
          expect(lx).toBeLessThanOrEqual(frustum.right)
          expect(ly).toBeGreaterThanOrEqual(frustum.bottom)
          expect(ly).toBeLessThanOrEqual(frustum.top)
          expect(lz).toBeGreaterThanOrEqual(frustum.near)
          expect(lz).toBeLessThanOrEqual(frustum.far)
        }
      }
    }
    expect(frustum.far - frustum.near).toBeLessThan(80)
  })
})
