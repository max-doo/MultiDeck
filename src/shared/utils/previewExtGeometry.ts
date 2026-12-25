/**
 * 预览扩展的几何与颜色纯函数：主进程测试与扩展 Worker 共用（Worker 由 esbuild 打包）。
 */

export const PREVIEW_COORD_EXTENT_LIMIT = 1e15
export const PREVIEW_INSERT_DEPTH_LIMIT = 16
export const PREVIEW_INSERT_INSTANCE_LIMIT = 100_000
export const PREVIEW_WARNING_LIMIT = 20

export type Vec3 = [number, number, number]

export interface Bounds3 {
  min: Vec3
  max: Vec3
}

export function isUsableCoordinate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= PREVIEW_COORD_EXTENT_LIMIT
  )
}

export function isUsablePoint(point: unknown): point is Vec3 {
  if (!point || typeof point !== 'object') return false
  const candidate = point as { x?: unknown; y?: unknown; z?: unknown }
  if (!isUsableCoordinate(candidate.x) || !isUsableCoordinate(candidate.y)) return false
  return candidate.z === undefined || isUsableCoordinate(candidate.z)
}

/** `$EXTMIN/$EXTMAX` 等头变量不可信，包围盒只从实际顶点累计。 */
export function createBoundsAccumulator(): {
  include: (x: number, y: number, z?: number) => void
  result: () => Bounds3 | null
} {
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  let count = 0
  return {
    include(x: number, y: number, z = 0): void {
      if (!isUsableCoordinate(x) || !isUsableCoordinate(y)) return
      const cz = isUsableCoordinate(z) ? z : 0
      count += 1
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      if (cz < minZ) minZ = cz
      if (cz > maxZ) maxZ = cz
    },
    result(): Bounds3 | null {
      if (count === 0) return null
      return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] }
    }
  }
}

/** 对角线为 0（单点/退化模型）时给出默认半径 1 的立方体，避免相机除零。 */
export function normalizeBounds(bounds: Bounds3 | null): Bounds3 {
  if (!bounds) return { min: [-1, -1, -1], max: [1, 1, 1] }
  const dx = bounds.max[0] - bounds.min[0]
  const dy = bounds.max[1] - bounds.min[1]
  const dz = bounds.max[2] - bounds.min[2]
  if (dx + dy + dz < 1e-9) {
    const [cx, cy, cz] = bounds.min
    return {
      min: [cx - 1, cy - 1, cz - 1],
      max: [cx + 1, cy + 1, cz + 1]
    }
  }
  return bounds
}

/** dxf-parser 对三点 3DFACE 会多塞一个空 `{}` 顶点；过滤空项与非有限坐标。 */
export function filterFaceVertices(vertices: unknown): Vec3[] {
  if (!Array.isArray(vertices)) return []
  const out: Vec3[] = []
  for (const vertex of vertices) {
    if (!vertex || typeof vertex !== 'object') continue
    if (Object.keys(vertex as Record<string, unknown>).length === 0) continue
    const v = vertex as unknown as { x?: unknown; y?: unknown; z?: unknown }
    if (!isUsableCoordinate(v.x) || !isUsableCoordinate(v.y)) continue
    out.push([v.x, v.y, isUsableCoordinate(v.z) ? v.z : 0])
  }
  return out
}

export interface InsertBudget {
  depth: number
  instances: number
}

export function canExpandInsert(
  budget: InsertBudget,
  limits: { depth?: number; instances?: number } = {}
): boolean {
  const maxDepth = limits.depth ?? PREVIEW_INSERT_DEPTH_LIMIT
  const maxInstances = limits.instances ?? PREVIEW_INSERT_INSTANCE_LIMIT
  return budget.depth < maxDepth && budget.instances < maxInstances
}

/** ACI 标准色表（AutoCAD Color Index 0-255）→ RGB。索引 7 按背景明暗自适应。 */
export function aciToRgb(index: number, darkBackground = true): Vec3 {
  const aci = Number.isFinite(index) ? Math.trunc(index) : 7
  if (aci <= 0) return [0, 0, 0]
  if (aci === 7) return darkBackground ? [255, 255, 255] : [0, 0, 0]
  if (aci >= 1 && aci <= 9) {
    const base: Record<number, Vec3> = {
      1: [255, 0, 0],
      2: [255, 255, 0],
      3: [0, 255, 0],
      4: [0, 255, 255],
      5: [0, 0, 255],
      6: [255, 0, 255],
      8: [128, 128, 128],
      9: [192, 192, 192]
    }
    return base[aci] ?? [255, 255, 255]
  }
  if (aci >= 250) {
    const gray = [51, 91, 132, 173, 214, 255][aci - 250] ?? 255
    return [gray, gray, gray]
  }
  if (aci >= 10 && aci <= 249) {
    const group = Math.floor((aci - 10) / 10)
    const within = (aci - 10) % 10
    const hue = group * 15
    const valueLevels = [255, 204, 153, 127, 76]
    const value = valueLevels[Math.floor(within / 2)] ?? 255
    const saturation = within % 2 === 0 ? 1 : 0.5
    return hsvToRgb(hue, saturation, value / 255)
  }
  return [255, 255, 255]
}

function hsvToRgb(hueDeg: number, saturation: number, value: number): Vec3 {
  const hue = ((hueDeg % 360) + 360) % 360
  const c = value * saturation
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = value - c
  let rgb: [number, number, number]
  if (hue < 60) rgb = [c, x, 0]
  else if (hue < 120) rgb = [x, c, 0]
  else if (hue < 180) rgb = [0, c, x]
  else if (hue < 240) rgb = [0, x, c]
  else if (hue < 300) rgb = [x, 0, c]
  else rgb = [c, 0, x]
  return [
    Math.round((rgb[0] + m) * 255),
    Math.round((rgb[1] + m) * 255),
    Math.round((rgb[2] + m) * 255)
  ]
}

export function clampWarnings(warnings: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of warnings) {
    const text = typeof raw === 'string' ? raw.trim().slice(0, 300) : ''
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
    if (out.length >= PREVIEW_WARNING_LIMIT) break
  }
  return out
}

/** SKP 缩略图字节校验：只接受真实 PNG/JPEG 字节，拒绝 SVG/HTML。 */
export function isValidThumbnailBytes(
  bytes: Uint8Array | null | undefined,
  mime: 'image/png' | 'image/jpeg'
): boolean {
  if (!bytes) return false
  if (mime === 'image/png') {
    if (bytes.length < 8) return false
    return (
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    )
  }
  if (bytes.length < 3) return false
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}

/**
 * 流式 Float32 累加器：逐三角形写入，避免百万级三角面时用 number[] 造成
 * 数倍内存峰值（JS number 8 字节 vs Float32 4 字节）。
 */
export class Float32Builder {
  private readonly chunks: Float32Array[] = []
  private current: Float32Array
  private offset = 0

  constructor(private readonly chunkSize = 1 << 18) {
    this.current = new Float32Array(chunkSize)
  }

  private reserve(extra: number): void {
    if (this.offset + extra <= this.current.length) return
    if (this.offset > 0) this.chunks.push(this.current.slice(0, this.offset))
    this.current = new Float32Array(this.chunkSize)
    this.offset = 0
  }

  push6(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.reserve(6)
    const target = this.current
    let index = this.offset
    target[index++] = a
    target[index++] = b
    target[index++] = c
    target[index++] = d
    target[index++] = e
    target[index++] = f
    this.offset = index
  }

  push9(a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number): void {
    this.reserve(9)
    const target = this.current
    let index = this.offset
    target[index++] = a
    target[index++] = b
    target[index++] = c
    target[index++] = d
    target[index++] = e
    target[index++] = f
    target[index++] = g
    target[index++] = h
    target[index++] = i
    this.offset = index
  }

  get length(): number {
    let total = this.offset
    for (const chunk of this.chunks) total += chunk.length
    return total
  }

  finish(): Float32Array {
    if (this.chunks.length === 0) return this.current.slice(0, this.offset)
    const out = new Float32Array(this.length)
    let position = 0
    for (const chunk of this.chunks) {
      out.set(chunk, position)
      position += chunk.length
    }
    out.set(this.current.subarray(0, this.offset), position)
    return out
  }
}

export interface BoundsBox {
  min: Vec3
  max: Vec3
}

/**
 * 稳健包围盒：大型建筑模型常夹带个别远离主体的参照对象（如 16 万坐标外的场地线），
 * 直接用全量包围盒会把相机拉到极远，主体缩成一个小点。按对象包围盒的"到中位中心的
 * 距离"取中位尺度，距离超过 4 倍中位尺度的孤立对象不参与取景，但仍会正常渲染。
 */
export function computeRobustBounds(boxes: BoundsBox[]): { min: Vec3; max: Vec3 } | null {
  const valid = boxes.filter((box) => [...box.min, ...box.max].every((value) => Number.isFinite(value)))
  if (valid.length === 0) return null
  const merge = (list: BoundsBox[]): { min: Vec3; max: Vec3 } => {
    const min: Vec3 = [Infinity, Infinity, Infinity]
    const max: Vec3 = [-Infinity, -Infinity, -Infinity]
    for (const box of list) {
      for (let axis = 0; axis < 3; axis += 1) {
        if (box.min[axis] < min[axis]) min[axis] = box.min[axis]
        if (box.max[axis] > max[axis]) max[axis] = box.max[axis]
      }
    }
    return { min, max }
  }
  if (valid.length <= 2) return merge(valid)
  const centers = valid.map((box) => [
    (box.min[0] + box.max[0]) / 2,
    (box.min[1] + box.max[1]) / 2,
    (box.min[2] + box.max[2]) / 2
  ])
  const medianOf = (values: number[]): number => {
    const sorted = [...values].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length / 2)]
  }
  const medianCenter: Vec3 = [
    medianOf(centers.map((center) => center[0])),
    medianOf(centers.map((center) => center[1])),
    medianOf(centers.map((center) => center[2]))
  ]
  const distanceToBox = (box: BoundsBox): number => {
    let squared = 0
    for (let axis = 0; axis < 3; axis += 1) {
      const value = medianCenter[axis]
      const delta =
        value < box.min[axis] ? box.min[axis] - value : value > box.max[axis] ? value - box.max[axis] : 0
      squared += delta * delta
    }
    return Math.sqrt(squared)
  }
  const distances = valid.map(distanceToBox)
  const sortedDistances = [...distances].sort((a, b) => a - b)
  const medianDistance = sortedDistances[Math.floor(sortedDistances.length / 2)]
  const threshold = Math.max(medianDistance * 4, 1e-6)
  const kept = valid.filter((_, index) => distances[index] <= threshold)
  return merge(kept.length > 0 ? kept : valid)
}
