import { buildInstancedScene, extractThumbnail } from 'openskp'
import {
  canExpandInsert,
  clampWarnings,
  createBoundsAccumulator,
  Float32Builder,
  isUsableCoordinate
} from '../../../src/shared/utils/previewExtGeometry'
import type { WorkerLayer, WorkerLoadedMessage } from '../../preview-shared/types'

type Mat4 = number[]
type Rgb = [number, number, number]

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
// 列主序绕 X 轴 +90° 右手旋转（行列式 +1，不翻转绕序）：将 openskp 输出的 glTF Y-up
// (x, y, z)_gltf 映射为 (x, -z, y)_zup，与渲染壳及其他 3D 扩展统一 Z-up。
const GLTF_TO_ZUP: Mat4 = [
  1, 0, 0, 0,
  0, 0, 1, 0,
  0, -1, 0, 0,
  0, 0, 0, 1
]
const MAX_TRIANGLES = 8_000_000
const MAX_INSTANCES = 100_000
const MAX_DEPTH = 16

function post(message: unknown, transfer?: Transferable[]): void {
  ;(self as unknown as { postMessage: (message: unknown, transfer?: Transferable[]) => void }).postMessage(message, transfer)
}

/** three.js 列主序 4x4 矩阵乘法：结果等价于先应用 b 再应用 a。 */
function multiplyColumnMajor(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0)
  for (let col = 0; col < 4; col += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row] * b[col * 4 + k]
      out[col * 4 + row] = sum
    }
  }
  return out
}

function transformPoint(m: Mat4, x: number, y: number, z: number): [number, number, number] {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14]
  ]
}

function materialColor(material: unknown): Rgb | null {
  if (!material || typeof material !== 'object') return null
  const record = material as Record<string, any>
  const factor = record.pbrMetallicRoughness?.baseColorFactor ?? record.baseColorFactor
  if (!Array.isArray(factor) || factor.length < 3) return null
  const rgb: Rgb = [
    Math.max(0, Math.min(255, Math.round(Number(factor[0]) * 255))),
    Math.max(0, Math.min(255, Math.round(Number(factor[1]) * 255))),
    Math.max(0, Math.min(255, Math.round(Number(factor[2]) * 255)))
  ]
  if (rgb.some((value) => !Number.isFinite(value))) return null
  return rgb
}

function hexColor(rgb: Rgb): string {
  return rgb.map((value) => value.toString(16).padStart(2, '0')).join('')
}

async function parse(payload: { bytes: ArrayBuffer }): Promise<void> {
  const bytes = new Uint8Array(payload.bytes)
  const warnings: string[] = []
  let thumbnailSent = false

  // 缩略图兜底：官方 extractThumbnail 只读容器元数据，不做几何解析
  try {
    const thumbnail = extractThumbnail(bytes)
    if (thumbnail && (thumbnail.mimeType === 'image/png' || thumbnail.mimeType === 'image/jpeg')) {
      const data = thumbnail.data
      const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
      post({ type: 'thumbnail', mimeType: thumbnail.mimeType, data: buffer }, [buffer])
      thumbnailSent = true
    }
  } catch {
    // 缩略图缺失不影响几何解析
  }

  try {
    post({ type: 'progress', message: '正在解析 SketchUp 模型…' })
    const scene: any = buildInstancedScene(bytes, {
      includeCurveSets: true,
      onProgress: (info: { stage?: unknown; current?: unknown; total?: unknown }) => {
        const current = Number(info.current ?? 0)
        const total = Number(info.total ?? 0)
        if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 0) return
        const stage = String(info.stage ?? '')
        const label = stage.includes('scene')
          ? '正在构建 SketchUp 场景…'
          : stage.includes('def') || stage.includes('instance')
            ? '正在解析 SketchUp 组件…'
            : '正在解析 SketchUp 模型…'
        post({
          type: 'progress',
          message: label,
          percent: Math.min(100, Math.max(0, Math.round((current / total) * 100)))
        })
      }
    })
    if (!scene) throw new Error('SKP 解析结果为空')

    const bounds = createBoundsAccumulator()
    const stats = { entities: 0, triangles: 0, segments: 0, texts: 0, ignored: 0 }
    let truncated = false
    let instances = 0

    const layerColors: Record<string, [number, number, number]> = scene.layerColors ?? {}
    const layerHidden: Record<string, boolean> = scene.layerHidden ?? {}
    const resourceById = new Map<string, any>()
    for (const resource of scene.meshResources ?? []) resourceById.set(resource.id, resource)
    const curveById = new Map<string, any>()
    for (const resource of scene.curveResources ?? []) curveById.set(resource.id, resource)
    const materials: unknown[] = scene.gltfMaterials ?? []

    // 同一图层按材质颜色拆分成多个可独立显隐的桶，名称保证唯一
    const usedNames = new Set<string>()
    const colorBuckets = new Map<string, { name: string; color: Rgb; segments: number[]; triangles: Float32Builder }>()
    const bucketForKey = (layerName: string, color: Rgb) => {
      const key = `${layerName}#${hexColor(color)}`
      const existing = colorBuckets.get(key)
      if (existing) return existing
      let label = layerName
      if (usedNames.has(label)) {
        const fromLayer = layerColors[layerName]
        if (!fromLayer || hexColor(color) !== hexColor([fromLayer[0], fromLayer[1], fromLayer[2]])) {
          label = `${layerName} · ${hexColor(color).toUpperCase()}`
        }
        let suffix = 2
        while (usedNames.has(label)) {
          label = `${layerName} (${suffix})`
          suffix += 1
        }
      }
      usedNames.add(label)
      const created = { name: label, color, segments: [], triangles: new Float32Builder() }
      colorBuckets.set(key, created)
      return created
    }
    const pushTriangle = (bucket: { triangles: Float32Builder }, m: Mat4, a: [number, number, number], b: [number, number, number], c: [number, number, number]): void => {
      if (stats.triangles >= MAX_TRIANGLES) {
        truncated = true
        return
      }
      const p1 = transformPoint(m, a[0], a[1], a[2])
      const p2 = transformPoint(m, b[0], b[1], b[2])
      const p3 = transformPoint(m, c[0], c[1], c[2])
      if (![...p1, ...p2, ...p3].every((value) => isUsableCoordinate(value))) return
      bucket.triangles.push9(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2])
      bounds.include(p1[0], p1[1], p1[2])
      bounds.include(p2[0], p2[1], p2[2])
      bounds.include(p3[0], p3[1], p3[2])
      stats.triangles += 1
    }

    const pushSegment = (bucket: { segments: number[] }, m: Mat4, a: [number, number, number], b: [number, number, number]): void => {
      const p1 = transformPoint(m, a[0], a[1], a[2])
      const p2 = transformPoint(m, b[0], b[1], b[2])
      if (![...p1, ...p2].every((value) => isUsableCoordinate(value))) return
      bucket.segments.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2])
      bounds.include(p1[0], p1[1], p1[2])
      bounds.include(p2[0], p2[1], p2[2])
      stats.segments += 1
    }

    let totalNodes = 0
    const pickData: number[] = []
    const pickBucketKeys: Array<string | null> = []
    const MAX_PICK_BOXES = 30_000
    const UNASSIGNED_PICK_LAYER = 0xffff
    const countNodes = (node: any): void => {
      if (!node || node.hidden === true) return
      totalNodes += 1
      for (const child of node.children ?? []) countNodes(child)
    }
    countNodes(scene.sceneHierarchy)
    let visitedNodes = 0
    let lastPercent = -1
    post({ type: 'progress', message: '正在整理 SketchUp 几何…', percent: 0 })

    const walk = (node: any, parentMatrix: Mat4, depth: number): void => {
      if (!node || node.hidden === true) return
      visitedNodes += 1
      if (visitedNodes % 128 === 0 || visitedNodes === totalNodes) {
        const percent = totalNodes > 0 ? Math.min(100, Math.floor((visitedNodes / totalNodes) * 100)) : 100
        if (percent !== lastPercent) {
          lastPercent = percent
          post({ type: 'progress', message: '正在整理 SketchUp 几何…', percent })
        }
      }
      if (!canExpandInsert({ depth, instances }, { depth: MAX_DEPTH, instances: MAX_INSTANCES })) {
        if (!truncated) warnings.push('组件实例超过上限，超出部分已截断')
        truncated = true
        return
      }
      const local: Mat4 = Array.isArray(node.matrix) && node.matrix.length === 16 ? node.matrix : IDENTITY
      const world = multiplyColumnMajor(parentMatrix, local)
      const layerName: string = typeof node.layer === 'string' && node.layer ? node.layer : 'Layer0'
      const layerIsHidden = layerHidden[layerName] === true
      if (!layerIsHidden) {
        stats.entities += 1
        if (typeof node.meshResourceId === 'string') {
          const resource = resourceById.get(node.meshResourceId)
          if (resource) {
            let boxMinX = Infinity
            let boxMinY = Infinity
            let boxMinZ = Infinity
            let boxMaxX = -Infinity
            let boxMaxY = -Infinity
            let boxMaxZ = -Infinity
            let hasBox = false
            const m0 = world[0]
            const m4 = world[4]
            const m8 = world[8]
            const m12 = world[12]
            const m1 = world[1]
            const m5 = world[5]
            const m9 = world[9]
            const m13 = world[13]
            const m2 = world[2]
            const m6 = world[6]
            const m10 = world[10]
            const m14 = world[14]
            const nodeBucketKeys = new Set<string>()
            for (const primitive of resource.primitives ?? []) {
              const positions: Float32Array = primitive.positions
              const indices: Uint32Array = primitive.indices
              if (!positions || !indices) continue
              for (let p = 0; p + 2 < positions.length; p += 3) {
                const x = positions[p]
                const y = positions[p + 1]
                const z = positions[p + 2]
                const tx = m0 * x + m4 * y + m8 * z + m12
                const ty = m1 * x + m5 * y + m9 * z + m13
                const tz = m2 * x + m6 * y + m10 * z + m14
                if (!isUsableCoordinate(tx) || !isUsableCoordinate(ty) || !isUsableCoordinate(tz)) continue
                if (tx < boxMinX) boxMinX = tx
                if (tx > boxMaxX) boxMaxX = tx
                if (ty < boxMinY) boxMinY = ty
                if (ty > boxMaxY) boxMaxY = ty
                if (tz < boxMinZ) boxMinZ = tz
                if (tz > boxMaxZ) boxMaxZ = tz
                hasBox = true
              }
              const color = materialColor(materials[primitive.materialIndex]) ?? layerColors[layerName] ?? [190, 190, 190]
              const rgb: Rgb = [Math.round(color[0]), Math.round(color[1]), Math.round(color[2])]
              nodeBucketKeys.add(`${layerName}#${hexColor(rgb)}`)
              const bucket = bucketForKey(layerName, rgb)
              const vertexAt = (index: number): [number, number, number] => [
                positions[index * 3],
                positions[index * 3 + 1],
                positions[index * 3 + 2]
              ]
              for (let i = 0; i + 2 < indices.length; i += 3) {
                if (truncated) break
                pushTriangle(bucket, world, vertexAt(indices[i]), vertexAt(indices[i + 1]), vertexAt(indices[i + 2]))
              }
              if (truncated) break
            }
            if (hasBox && pickData.length / 6 < MAX_PICK_BOXES) {
              pickData.push(boxMinX, boxMinY, boxMinZ, boxMaxX, boxMaxY, boxMaxZ)
              pickBucketKeys.push(nodeBucketKeys.size === 1 ? [...nodeBucketKeys][0] : null)
            }
          }
        }
        if (typeof node.curveResourceId === 'string') {
          const resource = curveById.get(node.curveResourceId)
          if (resource) {
            const fallback = layerColors[layerName] ?? [190, 190, 190]
            for (const curve of resource.curves ?? []) {
              const points: Array<[number, number, number]> = Array.isArray(curve.pointsM) ? curve.pointsM : []
              if (points.length < 2) continue
              const curveLayer = typeof curve.layer === 'string' && curve.layer ? curve.layer : layerName
              const bucket = bucketForKey(curveLayer, [Math.round(fallback[0]), Math.round(fallback[1]), Math.round(fallback[2])])
              for (let i = 0; i + 1 < points.length; i += 1) pushSegment(bucket, world, points[i], points[i + 1])
              if (curve.closed) pushSegment(bucket, world, points[points.length - 1], points[0])
            }
          }
        }
      }
      for (const child of node.children ?? []) {
        instances += 1
        walk(child, world, depth + 1)
      }
    }

    walk(scene.sceneHierarchy, GLTF_TO_ZUP, 0)

    if (stats.triangles === 0 && stats.segments === 0) {
      throw new Error('模型中没有可显示的几何体')
    }
    if (truncated) warnings.push('模型三角面数超过 800 万，超出部分已截断')

    const bucketKeyToLayerIndex = new Map<string, number>()
    const layers: WorkerLayer[] = []
    for (const [key, bucket] of colorBuckets.entries()) {
      bucketKeyToLayerIndex.set(key, layers.length)
      layers.push({
        name: bucket.name,
        color: bucket.color,
        segments: new Float32Array(bucket.segments),
        triangles: bucket.triangles.finish()
      })
    }
    const pickLayers = new Uint16Array(pickBucketKeys.length)
    for (let i = 0; i < pickBucketKeys.length; i += 1) {
      const key = pickBucketKeys[i]
      const mapped = key !== null ? bucketKeyToLayerIndex.get(key) : undefined
      pickLayers[i] = mapped !== undefined && mapped < UNASSIGNED_PICK_LAYER ? mapped : UNASSIGNED_PICK_LAYER
    }
    const box = bounds.result()
    const result: WorkerLoadedMessage = {
      type: 'loaded',
      lengthUnit: 'm',
      layers,
      texts: [],
      bounds: box ? [box.min[0], box.min[1], box.min[2], box.max[0], box.max[1], box.max[2]] : null,
      picks: new Float32Array(pickData),
      pickLayers,
      stats,
      warnings: clampWarnings(warnings),
      capabilities: { twoD: false, threeD: true, texts: false }
    }
    const transfer: Transferable[] = []
    for (const layer of layers) {
      if (layer.segments && layer.segments.byteLength > 0) transfer.push(layer.segments.buffer)
      if (layer.triangles && layer.triangles.byteLength > 0) transfer.push(layer.triangles.buffer)
    }
    if (result.picks && result.picks.byteLength > 0) transfer.push(result.picks.buffer)
    if (result.pickLayers && result.pickLayers.byteLength > 0) transfer.push(result.pickLayers.buffer)
    post(result, transfer)
  } catch (error) {
    if (thumbnailSent) {
      post({
        type: 'loaded',
        layers: [],
        texts: [],
        bounds: null,
        stats: { entities: 0, triangles: 0, segments: 0, texts: 0, ignored: 0 },
        warnings: clampWarnings(['当前显示内嵌预览图']),
        capabilities: { twoD: false, threeD: true, texts: false },
        thumbnailOnly: true
      } satisfies WorkerLoadedMessage)
      return
    }
    throw error
  }
}

self.onmessage = (event: MessageEvent) => {
  const data = event.data
  if (!data || data.type !== 'parse') return
  void parse(data).catch((error: unknown) => {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  })
}
