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
