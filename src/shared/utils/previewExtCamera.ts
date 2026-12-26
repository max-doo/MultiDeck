/**
 * 预览扩展 3D 相机数学与拾取消歧纯函数（零 DOM / 零 Three.js 依赖）。
 * 供 `extensions/preview-shared/shell.ts` 与 Node Vitest 单测共用。
 */

export type CameraVec3 = [number, number, number]

export interface OrbitAroundPivotInput {
  position: CameraVec3
  target: CameraVec3
  pivot: CameraVec3
  /** 绕世界 Z 轴旋转角度（弧度）；遵循 OrbitControls 惯例：向右拖拽 dx > 0 时传负值。 */
  deltaYaw: number
  /** 极角 phi（与 +Z 夹角）增量（弧度）；向下拖拽 dy > 0 时传负值。 */
  deltaPitch: number
  minPolar?: number
  maxPolar?: number
}

export interface ZoomAroundPivotInput {
  position: CameraVec3
  target: CameraVec3
  pivot: CameraVec3
  /** 缩放倍率：< 1 拉近，> 1 拉远（与 OrbitControls._scale 一致）。 */
  scale: number
  minDistance?: number
  maxDistance?: number
}

export interface CameraPose {
  position: CameraVec3
  target: CameraVec3
}

export interface SelectBestPickBoxInput {
  boxes: ArrayLike<number>
  pickLayers?: ArrayLike<number> | null
  hiddenLayerIndices?: ReadonlySet<number> | null
  rayOrigin: CameraVec3
  rayDir: CameraVec3
  surfaceHit?: CameraVec3 | null
}

const DEFAULT_MIN_POLAR = 0.02
const DEFAULT_MAX_POLAR = Math.PI - 0.02

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function sub(a: CameraVec3, b: CameraVec3): CameraVec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function add(a: CameraVec3, b: CameraVec3): CameraVec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function scaleVec(v: CameraVec3, s: number): CameraVec3 {
  return [v[0] * s, v[1] * s, v[2] * s]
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

function length(v: CameraVec3): number {
  return Math.hypot(v[0], v[1], v[2])
}

function normalize(v: CameraVec3): CameraVec3 | null {
  const len = length(v)
  if (!Number.isFinite(len) || len < 1e-9) return null
  return [v[0] / len, v[1] / len, v[2] / len]
}

/** Rodrigues 公式：将向量 v 绕单位轴 k 旋转 angle 弧度。 */
function rotateAroundUnitAxis(v: CameraVec3, k: CameraVec3, angle: number): CameraVec3 {
  if (Math.abs(angle) < 1e-12) return [v[0], v[1], v[2]]
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const kCrossV = cross(k, v)
  const kDotV = dot(k, v)
  return [
    v[0] * cos + kCrossV[0] * sin + k[0] * kDotV * (1 - cos),
    v[1] * cos + kCrossV[1] * sin + k[1] * kDotV * (1 - cos),
    v[2] * cos + kCrossV[2] * sin + k[2] * kDotV * (1 - cos)
  ]
}

/**
 * Z-up 刚体转盘轨道旋转：同时将 camera.position 与 controls.target 围绕 pivot 旋转，
 * 选中偏心对象后首帧拖拽与旋转期间不会跳动，且 pivot 在屏幕上的投影位置保持不变。
 */
export function orbitCameraAroundPivot(input: OrbitAroundPivotInput): CameraPose {
  const { position, target, pivot, deltaYaw, deltaPitch } = input
  const view = sub(position, target)
  const viewLen = length(view)
  if (!Number.isFinite(viewLen) || viewLen < 1e-9) {
    return { position: [...position], target: [...target] }
  }

  const minPolar = input.minPolar ?? DEFAULT_MIN_POLAR
  const maxPolar = input.maxPolar ?? DEFAULT_MAX_POLAR
  const phi = Math.acos(clamp(view[2] / viewLen, -1, 1))
  const nextPhi = clamp(phi + deltaPitch, minPolar, maxPolar)
  const appliedPitch = nextPhi - phi

  const zUp: CameraVec3 = [0, 0, 1]
  const forward = sub(target, position)
  const right = normalize(cross(forward, zUp)) ?? [1, 0, 0]

  const relPos = sub(position, pivot)
  const relTarget = sub(target, pivot)

  const pitchedPos = rotateAroundUnitAxis(relPos, right, appliedPitch)
  const pitchedTarget = rotateAroundUnitAxis(relTarget, right, appliedPitch)

  const rotatedPos = rotateAroundUnitAxis(pitchedPos, zUp, deltaYaw)
  const rotatedTarget = rotateAroundUnitAxis(pitchedTarget, zUp, deltaYaw)

  return {
    position: add(pivot, rotatedPos),
    target: add(pivot, rotatedTarget)
  }
}

/**
 * 围绕 pivot 等比缩放（同时按同一因子缩放 position-pivot 与 target-pivot）。
 * 若 pivot 位于相机后方则返回 null，交由调用方回退到默认光标缩放。
 */
export function zoomCameraAroundPivot(input: ZoomAroundPivotInput): CameraPose | null {
  const { position, target, pivot, scale } = input
  if (!Number.isFinite(scale) || scale <= 0) return null
  const toPivot = sub(pivot, position)
  const forward = sub(target, position)
  if (dot(toPivot, forward) <= 0) return null

  const relPos = sub(position, pivot)
  const relTarget = sub(target, pivot)
  const dist = length(relPos)
  if (!Number.isFinite(dist)) return null

  const minDistance = input.minDistance ?? 1e-6
  const maxDistance = input.maxDistance ?? Infinity
  const nextDist = clamp(dist * scale, minDistance, maxDistance)
  const factor = dist > 1e-9 ? nextDist / dist : 1

  return {
    position: add(pivot, scaleVec(relPos, factor)),
    target: add(pivot, scaleVec(relTarget, factor))
  }
}

function intersectRayAabb(
  origin: CameraVec3,
  dir: CameraVec3,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number
): number | null {
  const mins = [minX, minY, minZ]
  const maxs = [maxX, maxY, maxZ]
  let tMin = -Infinity
  let tMax = Infinity
  for (let axis = 0; axis < 3; axis += 1) {
    const o = origin[axis]
    const d = dir[axis]
    if (Math.abs(d) < 1e-12) {
      if (o < mins[axis] || o > maxs[axis]) return null
      continue
    }
    const inv = 1 / d
    let t1 = (mins[axis] - o) * inv
    let t2 = (maxs[axis] - o) * inv
    if (t1 > t2) {
      const tmp = t1
      t1 = t2
      t2 = tmp
    }
    if (t1 > tMin) tMin = t1
    if (t2 < tMax) tMax = t2
    if (tMin > tMax) return null
  }
  if (tMax < 0) return null
  return tMin >= 0 ? tMin : 0
}

function effectiveVolume(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number
): number {
  const dx = Math.max(0, maxX - minX)
  const dy = Math.max(0, maxY - minY)
  const dz = Math.max(0, maxZ - minZ)
  const diag = Math.hypot(dx, dy, dz)
  const eps = Math.max(diag * 1e-4, 1e-6)
  return Math.max(dx, eps) * Math.max(dy, eps) * Math.max(dz, eps)
}

/**
 * 在可见图层内筛选最合适的拾取包围盒索引（未命中返回 -1）：
 * 1. 过滤 `hiddenLayerIndices` 中的包围盒；
 * 2. 若提供 `surfaceHit`（网格射线交点），优先返回包含该点且有效体积最小的对象；
 * 3. 否则返回射线入射距离 `tEnter` 最近的对象（近距平局取最小体积）。
 */
export function selectBestPickBox(input: SelectBestPickBoxInput): number {
  const { boxes, pickLayers, hiddenLayerIndices, rayOrigin, rayDir, surfaceHit } = input
  const boxCount = Math.floor(boxes.length / 6)
  if (boxCount <= 0) return -1

  let bestContainingIndex = -1
  let bestContainingVolume = Infinity
  let bestContainingT = Infinity

  let bestRayIndex = -1
  let bestRayT = Infinity
  let bestRayVolume = Infinity

  for (let i = 0; i < boxCount; i += 1) {
    if (pickLayers && hiddenLayerIndices && i < pickLayers.length) {
      if (hiddenLayerIndices.has(pickLayers[i])) continue
    }
    const base = i * 6
    const minX = boxes[base]
    const minY = boxes[base + 1]
    const minZ = boxes[base + 2]
    const maxX = boxes[base + 3]
    const maxY = boxes[base + 4]
    const maxZ = boxes[base + 5]
    const tEnter = intersectRayAabb(rayOrigin, rayDir, minX, minY, minZ, maxX, maxY, maxZ)
    if (tEnter === null) continue

    const vol = effectiveVolume(minX, minY, minZ, maxX, maxY, maxZ)
    const tieTol = 1e-4 * Math.max(1, Math.min(tEnter, bestRayT))
    if (tEnter < bestRayT - tieTol || (Math.abs(tEnter - bestRayT) <= tieTol && vol < bestRayVolume)) {
      bestRayIndex = i
      bestRayT = tEnter
      bestRayVolume = vol
    }

    if (surfaceHit) {
      const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ)
      const tol = Math.max(diag * 0.01, 1e-4)
      if (
        surfaceHit[0] >= minX - tol &&
        surfaceHit[0] <= maxX + tol &&
        surfaceHit[1] >= minY - tol &&
        surfaceHit[1] <= maxY + tol &&
        surfaceHit[2] >= minZ - tol &&
        surfaceHit[2] <= maxZ + tol
      ) {
        if (
          vol < bestContainingVolume ||
          (vol === bestContainingVolume && tEnter < bestContainingT)
        ) {
          bestContainingIndex = i
          bestContainingVolume = vol
          bestContainingT = tEnter
        }
      }
    }
  }

  return bestContainingIndex >= 0 ? bestContainingIndex : bestRayIndex
}

export function easeOutCubic(t: number): number {
  const c = clamp(t, 0, 1)
  return 1 - Math.pow(1 - c, 3)
}

export const WALKTHROUGH_MAX_PITCH = Math.PI / 2 - 0.015

export interface WalkthroughMetrics {
  baseSpeed: number
  minSpeed: number
  maxSpeed: number
  eyeHeight: number
  nearPlane: number
  farPlane: number
  unitsPerMeter: number | null
}

const UNITS_PER_METER_MAP: Readonly<Record<string, number>> = {
  m: 1,
  mm: 1000,
  cm: 100,
  dm: 10,
  km: 0.001,
  'μm': 1_000_000,
  in: 1 / 0.0254,
  'in (US)': 1 / 0.0254,
  ft: 1 / 0.3048,
  'ft (US)': 1 / 0.3048,
  yd: 1 / 0.9144,
  'yd (US)': 1 / 0.9144
}

export function unitsPerMeterFromLengthUnit(lengthUnit?: string): number | null {
  if (!lengthUnit) return null
  return UNITS_PER_METER_MAP[lengthUnit] ?? null
}

export function computeWalkthroughMetrics(radius: number, lengthUnit?: string): WalkthroughMetrics {
  const safeRadius = Math.max(Number.isFinite(radius) ? radius : 1, 1e-3)
  const unitsPerMeter = unitsPerMeterFromLengthUnit(lengthUnit)
  if (unitsPerMeter !== null) {
    const baseSpeed = clamp(3.5 * unitsPerMeter, safeRadius * 0.015, safeRadius * 0.6)
    const minSpeed = baseSpeed * 0.05
    const maxSpeed = Math.max(baseSpeed * 20, safeRadius * 2.5)
    const eyeHeight = Math.min(1.65 * unitsPerMeter, safeRadius * 0.5)
    const farPlane = Math.max(safeRadius * 12, 500 * unitsPerMeter)
    const nearPlane = clamp(
      0.05 * unitsPerMeter,
      Math.max(farPlane / 80_000, 1e-4),
      Math.max(safeRadius * 0.02, 0.05 * unitsPerMeter)
    )
    return { baseSpeed, minSpeed, maxSpeed, eyeHeight, nearPlane, farPlane, unitsPerMeter }
  }
  const baseSpeed = safeRadius * 0.12
  const minSpeed = baseSpeed * 0.05
  const maxSpeed = baseSpeed * 20
  const eyeHeight = safeRadius * 0.04
  const farPlane = safeRadius * 12
  const nearPlane = Math.max(safeRadius / 5000, farPlane / 80_000, 1e-4)
  return { baseSpeed, minSpeed, maxSpeed, eyeHeight, nearPlane, farPlane, unitsPerMeter: null }
}

export function directionFromYawPitch(yaw: number, pitch: number): CameraVec3 {
  const cosPitch = Math.cos(pitch)
  return [Math.cos(yaw) * cosPitch, Math.sin(yaw) * cosPitch, Math.sin(pitch)]
}

export function yawPitchFromDirection(dir: CameraVec3): { yaw: number; pitch: number } {
  const d = normalize(dir) ?? [0, 1, 0]
  const pitch = clamp(Math.asin(clamp(d[2], -1, 1)), -WALKTHROUGH_MAX_PITCH, WALKTHROUGH_MAX_PITCH)
  const yaw = Math.hypot(d[0], d[1]) > 1e-6 ? Math.atan2(d[1], d[0]) : 0
  return { yaw, pitch }
}

export function applyWalkthroughLook(
  yaw: number,
  pitch: number,
  deltaX: number,
  deltaY: number,
  sensitivity: number
): { yaw: number; pitch: number } {
  return {
    yaw: yaw - deltaX * sensitivity,
    pitch: clamp(pitch - deltaY * sensitivity, -WALKTHROUGH_MAX_PITCH, WALKTHROUGH_MAX_PITCH)
  }
}

export function computeWalkthroughVelocity(input: {
  yaw: number
  pitch: number
  forward: number
  right: number
  up: number
  speed: number
}): CameraVec3 {
  const fwd = directionFromYawPitch(input.yaw, input.pitch)
  const rightVec: CameraVec3 = [Math.sin(input.yaw), -Math.cos(input.yaw), 0]
  const vx = fwd[0] * input.forward + rightVec[0] * input.right
  const vy = fwd[1] * input.forward + rightVec[1] * input.right
  const vz = fwd[2] * input.forward + input.up
  const mag = length([vx, vy, vz])
  if (!Number.isFinite(mag) || mag < 1e-9) return [0, 0, 0]
  const factor = mag > 1 ? input.speed / mag : input.speed
  return [vx * factor, vy * factor, vz * factor]
}

export function computeOrbitTargetOnExitWalkthrough(
  position: CameraVec3,
  yaw: number,
  pitch: number,
  center: CameraVec3,
  radius: number
): CameraVec3 {
  const safeRadius = Math.max(Number.isFinite(radius) ? radius : 1, 1e-3)
  const forward = directionFromYawPitch(yaw, pitch)
  const distToCenter = length(sub(position, center))
  const dist = clamp(distToCenter * 0.5, safeRadius * 0.05, safeRadius * 1.5)
  return add(position, scaleVec(forward, dist))
}

export function orthoHalfHeightFromPerspective(distance: number, fovDeg: number): number {
  const safeDist = Math.max(Number.isFinite(distance) ? distance : 1, 1e-6)
  const tanHalf = Math.tan((clamp(fovDeg, 1, 170) * Math.PI) / 360)
  return safeDist * tanHalf
}

export function perspectiveDistanceFromOrthoHalfHeight(halfHeight: number, fovDeg: number): number {
  const safeHalf = Math.max(Number.isFinite(halfHeight) ? halfHeight : 1, 1e-6)
  const tanHalf = Math.tan((clamp(fovDeg, 1, 170) * Math.PI) / 360)
  return safeHalf / Math.max(tanHalf, 1e-6)
}

export interface ZoomOrthoAroundPivotInput {
  position: CameraVec3
  target: CameraVec3
  pivot: CameraVec3
  zoom: number
  /** 缩放倍率：< 1 拉近（zoom 增大），> 1 拉远（zoom 减小）。 */
  scale: number
  minZoom?: number
  maxZoom?: number
}

export function zoomOrthoCameraAroundPivot(
  input: ZoomOrthoAroundPivotInput
): { position: CameraVec3; target: CameraVec3; zoom: number } | null {
  const { position, target, pivot, zoom, scale } = input
  if (!Number.isFinite(zoom) || zoom <= 0 || !Number.isFinite(scale) || scale <= 0) return null
  const forward = normalize(sub(target, position))
  if (!forward) return null
  const minZoom = input.minZoom ?? 0.02
  const maxZoom = input.maxZoom ?? 500
  const nextZoom = clamp(zoom / scale, minZoom, maxZoom)
  if (!Number.isFinite(nextZoom) || nextZoom <= 0) return null

  const rel = sub(pivot, target)
  const along = dot(rel, forward)
  const perp = sub(rel, scaleVec(forward, along))
  const shiftFactor = 1 - zoom / nextZoom
  const delta = scaleVec(perp, shiftFactor)
  return {
    position: add(position, delta),
    target: add(target, delta),
    zoom: nextZoom
  }
}

export function viewDirectionFromCubeVector(nx: number, ny: number, nz: number): CameraVec3 {
  if (nx === 0 && ny === 0) {
    const signZ = nz >= 0 ? 1 : -1
    return normalize([0, -0.001, signZ]) ?? [0, -0.001, signZ]
  }
  return normalize([nx, ny, nz]) ?? [1, -1, 0.8]
}

export const DEFAULT_SUN_AZIMUTH_DEG = 140
export const DEFAULT_SUN_ELEVATION_DEG = 48

export function sunDirectionFromAngles(azimuthDeg: number, elevationDeg: number): CameraVec3 {
  const azRad = (azimuthDeg * Math.PI) / 180
  const elRad = (clamp(elevationDeg, 5, 89) * Math.PI) / 180
  const cosEl = Math.cos(elRad)
  return [Math.sin(azRad) * cosEl, Math.cos(azRad) * cosEl, Math.sin(elRad)]
}

export interface ShadowFrustumResult {
  lightPosition: CameraVec3
  target: CameraVec3
  up: CameraVec3
  left: number
  right: number
  top: number
  bottom: number
  near: number
  far: number
  bias: number
  normalBias: number
}

export function computeShadowFrustum(
  boundsMin: CameraVec3,
  boundsMax: CameraVec3,
  sunDir: CameraVec3
): ShadowFrustumResult {
  const sun = normalize(sunDir) ?? normalize(sunDirectionFromAngles(DEFAULT_SUN_AZIMUTH_DEG, DEFAULT_SUN_ELEVATION_DEG))!
  const target: CameraVec3 = [
    (boundsMin[0] + boundsMax[0]) * 0.5,
    (boundsMin[1] + boundsMax[1]) * 0.5,
    (boundsMin[2] + boundsMax[2]) * 0.5
  ]
  const size = sub(boundsMax, boundsMin)
  const radius = Math.max(length(size) * 0.5, 1e-3)
  const worldUp: CameraVec3 = Math.abs(sun[2]) > 0.99 ? [0, 1, 0] : [0, 0, 1]
  // 太阳光局部基：z 轴指向太阳（即光从 +z 照向 -z）
  const lightRight = normalize(cross(worldUp, sun)) ?? [1, 0, 0]
  const lightUp = normalize(cross(sun, lightRight)) ?? [0, 1, 0]

  const lightDistance = radius * 2.5
  const lightPosition = add(target, scaleVec(sun, lightDistance))

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity

  for (const x of [boundsMin[0], boundsMax[0]]) {
    for (const y of [boundsMin[1], boundsMax[1]]) {
      for (const z of [boundsMin[2], boundsMax[2]]) {
        const rel = sub([x, y, z], lightPosition)
        const lx = dot(rel, lightRight)
        const ly = dot(rel, lightUp)
        // 光线沿 -sun 前进，深度为 -dot(rel, sun)
        const lz = -dot(rel, sun)
        if (lx < minX) minX = lx
        if (lx > maxX) maxX = lx
        if (ly < minY) minY = ly
        if (ly > maxY) maxY = ly
        if (lz < minZ) minZ = lz
        if (lz > maxZ) maxZ = lz
      }
    }
  }

  const padX = Math.max((maxX - minX) * 0.04, radius * 0.02)
  const padY = Math.max((maxY - minY) * 0.04, radius * 0.02)
  const padZ = Math.max((maxZ - minZ) * 0.04, radius * 0.05)

  const near = Math.max(minZ - padZ, radius * 0.01)
  const far = Math.max(maxZ + padZ, near + radius * 0.1)
  const normalBias = clamp(radius * 0.0018, 1e-4, Math.max(radius * 0.004, 1e-4))

  return {
    lightPosition,
    target,
    up: lightUp,
    left: minX - padX,
    right: maxX + padX,
    bottom: minY - padY,
    top: maxY + padY,
    near,
    far,
    bias: -0.0004,
    normalBias
  }
}
