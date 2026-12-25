import {
  canExpandInsert,
  clampWarnings,
  computeRobustBounds,
  createBoundsAccumulator,
  Float32Builder,
  isUsableCoordinate
} from '../../../src/shared/utils/previewExtGeometry'
import type { WorkerLayer, WorkerLoadedMessage } from '../../preview-shared/types'

type Mat4 = number[]

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
const MAX_TRIANGLES = 8_000_000
const MAX_INSTANCES = 100_000
const MAX_DEPTH = 16
const CURVE_SEGMENTS = 48

interface Bucket {
  name: string
  color: [number, number, number]
  adaptive: boolean
  segments: number[]
  parts: Map<string, MeshPartBucket>
}

interface MeshPartBucket {
  color: [number, number, number]
  adaptive: boolean
  roughness: number
  metalness: number
  opacity: number
  triangles: Float32Builder
}

interface RhinoMaterialInfo {
  color: [number, number, number]
  roughness: number
  metalness: number
  opacity: number
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0)
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) sum += a[row * 4 + k] * b[k * 4 + col]
      out[row * 4 + col] = sum
    }
  }
  return out
}

function transform(m: Mat4, p: { X?: number; Y?: number; Z?: number; x?: number; y?: number; z?: number }): [number, number, number] {
  const x = (p.X ?? p.x ?? 0) as number
  const y = (p.Y ?? p.y ?? 0) as number
  const z = (p.Z ?? p.z ?? 0) as number
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11]
  ]
}

function transformFromXform(xform: any): Mat4 | null {
  if (!xform) return null
  const keys = ['M00', 'M01', 'M02', 'M03', 'M10', 'M11', 'M12', 'M13', 'M20', 'M21', 'M22', 'M23', 'M30', 'M31', 'M32', 'M33']
  if (typeof xform.M00 !== 'number') return null
  const out = keys.map((key) => {
    const value = xform[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  })
  return out
}

function readColor(color: any): [number, number, number] {
  return [
    Number.isFinite(color?.r) ? Math.max(0, Math.min(255, color.r)) : 200,
    Number.isFinite(color?.g) ? Math.max(0, Math.min(255, color.g)) : 200,
    Number.isFinite(color?.b) ? Math.max(0, Math.min(255, color.b)) : 200
  ]
}

// Rhino 的默认图层颜色是纯黑，很多模型还带纯白图层；这两种颜色在浅色/深色背景上
// 分别会变成一团黑或直接隐身。按“随主题自适应”处理，交由渲染端给出中性模型色。
function isAdaptiveColor(color: [number, number, number]): boolean {
  const max = Math.max(color[0], color[1], color[2])
  const min = Math.min(color[0], color[1], color[2])
  return max <= 24 || min >= 232
}

function iterateTable<T>(table: any): T[] {
  const out: T[] = []
  if (!table) return out
  try {
    if (typeof table[Symbol.iterator] === 'function') {
      for (const item of table) out.push(item as T)
      return out
    }
  } catch {
    // 回退到 count/get
  }
  if (typeof table.count === 'number' && typeof table.get === 'function') {
    for (let i = 0; i < table.count; i += 1) out.push(table.get(i) as T)
  }
  return out
}

export function extractRhinoGeometry(
  rhino: any,
  bytes: Uint8Array,
  onProgress?: (percent: number) => void
): WorkerLoadedMessage {
  const file = rhino.File3dm.fromByteArray(bytes)
  if (!file) throw new Error('不是有效的 3DM 文件')
  const warnings: string[] = []
  const buckets = new Map<number, Bucket>()
  const bounds = createBoundsAccumulator()
  const objectBoxes: Array<{ min: [number, number, number]; max: [number, number, number] }> = []
  let activeBounds = bounds
  const stats = { entities: 0, triangles: 0, segments: 0, texts: 0, ignored: 0 }
  let skippedNoMesh = 0
  let truncated = false
  let instances = 0

  const layerByIndex = new Map<number, { name: string; color: [number, number, number]; adaptive: boolean }>()
  try {
    let fallbackIndex = 0
    for (const layer of iterateTable<any>(file.layers)) {
      const index = typeof layer.index === 'number' ? layer.index : fallbackIndex
      fallbackIndex += 1
      const color = readColor(layer.color)
      layerByIndex.set(index, {
        name: typeof layer.name === 'string' && layer.name ? layer.name : `图层 ${index}`,
        color,
        adaptive: isAdaptiveColor(color)
      })
    }
  } catch {
    // 图层读取失败时使用默认图层
  }

  const materialsByIndex = new Map<number, RhinoMaterialInfo>()
  try {
    let fallbackIndex = 0
    for (const material of iterateTable<any>(file.materials)) {
      const index = typeof material.materialIndex === 'number' ? material.materialIndex : fallbackIndex
      fallbackIndex += 1
      const shine = Number.isFinite(material.shine) ? Number(material.shine) : 0
      const transparency = Number.isFinite(material.transparency) ? Number(material.transparency) : 0
      materialsByIndex.set(index, {
        color: readColor(material.diffuseColor),
        // Rhino shine 0..255 → roughness 1..0；保留材质高光/哑光差异
        roughness: Math.min(1, Math.max(0.35, 1 - shine / 255)),
        metalness: 0,
        opacity: Math.min(1, Math.max(0.25, 1 - transparency))
      })
    }
  } catch {
    // 材质表读取失败时回退到图层颜色
  }

  const materialForAttributes = (attributes: any): RhinoMaterialInfo | null => {
    const index = typeof attributes?.materialIndex === 'number' ? attributes.materialIndex : -1
    return index >= 0 ? materialsByIndex.get(index) ?? null : null
  }

  const bucketFor = (layerIndex: number): Bucket => {
    const existing = buckets.get(layerIndex)
    if (existing) return existing
    const info = layerByIndex.get(layerIndex) ?? { name: '默认图层', color: [200, 200, 200] as [number, number, number], adaptive: false }
    const bucket: Bucket = {
      name: info.name,
      color: info.color,
      adaptive: info.adaptive,
      segments: [],
      parts: new Map()
    }
    buckets.set(layerIndex, bucket)
    return bucket
  }

  const partFor = (bucket: Bucket, material: RhinoMaterialInfo | null): MeshPartBucket => {
    const color = material ? material.color : bucket.color
    const adaptive = material ? false : bucket.adaptive
    const roughness = material?.roughness ?? 0.9
    const metalness = material?.metalness ?? 0
    const opacity = material?.opacity ?? 1
    const key = `${adaptive ? 'adaptive' : color.join(',')}|${roughness.toFixed(3)}|${metalness.toFixed(3)}|${opacity.toFixed(3)}`
    let part = bucket.parts.get(key)
    if (!part) {
      part = { color, adaptive, roughness, metalness, opacity, triangles: new Float32Builder() }
      bucket.parts.set(key, part)
    }
    return part
  }

  const pushSegment = (bucket: Bucket, m: Mat4, a: [number, number, number], b: [number, number, number]): void => {
    const p1 = transform(m, { X: a[0], Y: a[1], Z: a[2] })
    const p2 = transform(m, { X: b[0], Y: b[1], Z: b[2] })
    if (![...p1, ...p2].every((value) => isUsableCoordinate(value))) return
    bucket.segments.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2])
    activeBounds.include(p1[0], p1[1], p1[2])
    activeBounds.include(p2[0], p2[1], p2[2])
    stats.segments += 1
  }

  const pushTriangle = (
    part: MeshPartBucket,
    m: Mat4,
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number]
  ): void => {
    if (stats.triangles >= MAX_TRIANGLES) {
      truncated = true
      return
    }
    const p1 = transform(m, { X: a[0], Y: a[1], Z: a[2] })
    const p2 = transform(m, { X: b[0], Y: b[1], Z: b[2] })
    const p3 = transform(m, { X: c[0], Y: c[1], Z: c[2] })
    if (![...p1, ...p2, ...p3].every((value) => isUsableCoordinate(value))) return
    part.triangles.push9(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2])
    activeBounds.include(p1[0], p1[1], p1[2])
    activeBounds.include(p2[0], p2[1], p2[2])
    activeBounds.include(p3[0], p3[1], p3[2])
    stats.triangles += 1
  }

  const addMesh = (mesh: any, part: MeshPartBucket, m: Mat4): void => {
    const vertexCount = mesh?.vertices?.count ?? 0
    const faceCount = mesh?.faces?.count ?? 0
    if (!vertexCount || !faceCount) return
    const vertices: Array<[number, number, number]> = new Array(vertexCount)
    for (let i = 0; i < vertexCount; i += 1) {
      const v = mesh.vertices.get(i)
      vertices[i] = [v.X ?? v.x ?? 0, v.Y ?? v.y ?? 0, v.Z ?? v.z ?? 0]
    }
    for (let i = 0; i < faceCount; i += 1) {
      const f = mesh.faces.get(i)
      const a = f.A ?? f.a
      const b = f.B ?? f.b
      const c = f.C ?? f.c
      const d = f.D ?? f.d
      if (typeof a !== 'number' || typeof b !== 'number' || typeof c !== 'number') continue
      if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
      pushTriangle(part, m, vertices[a], vertices[b], vertices[c])
      if (typeof d === 'number' && d !== c && d < vertexCount) {
        pushTriangle(part, m, vertices[a], vertices[c], vertices[d])
      }
      if (truncated) break
    }
  }

  const addCurve = (curve: any, bucket: Bucket, m: Mat4, segments = CURVE_SEGMENTS): void => {
    const domain = curve.domain
    const t0 = Number(domain?.T0 ?? domain?.t0)
    const t1 = Number(domain?.T1 ?? domain?.t1)
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return
    let previous: [number, number, number] | null = null
    for (let i = 0; i <= segments; i += 1) {
      const t = t0 + ((t1 - t0) * i) / segments
      const point = curve.pointAt(t)
      if (!point) {
        previous = null
        continue
      }
      const current: [number, number, number] = [point.X ?? point.x ?? 0, point.Y ?? point.y ?? 0, point.Z ?? point.z ?? 0]
      if (previous) pushSegment(bucket, m, previous, current)
      previous = current
    }
  }

  // Brep 的渲染网格按 face 缓存（BrepFace.getMesh），Brep 本身没有 getMesh；
  // 逐个面取网格并同时保留 Brep 边线作为线稿兜底（无缓存网格的 Brep 至少显示轮廓）。
  const addBrep = (brep: any, bucket: Bucket, part: MeshPartBucket, m: Mat4): boolean => {
    let meshedFaces = 0
    const faceCount = brep?.faces?.count ?? 0
    for (let i = 0; i < faceCount; i += 1) {
      let faceMesh: any = null
      try {
        const face = brep.faces.get(i)
        faceMesh =
          face?.getMesh?.(rhino.MeshType.Render) ?? face?.getMesh?.(rhino.MeshType.Any) ?? null
        if (faceMesh && (faceMesh.faces?.count ?? 0) > 0) {
          addMesh(faceMesh, part, m)
          meshedFaces += 1
        }
      } catch {
        // 单个面的网格读取失败不影响其余面
      } finally {
        try {
          faceMesh?.delete?.()
        } catch {
          // ignore
        }
      }
    }
    const edgeCount = brep?.edges?.count ?? 0
    for (let i = 0; i < edgeCount; i += 1) {
      try {
        const edge = brep.edges.get(i)
        if (edge && typeof edge.pointAt === 'function' && edge.domain) {
          addCurve(edge, bucket, m, 24)
        }
      } catch {
        // 单条边线读取失败不影响其余边
      }
    }
    return meshedFaces > 0
  }

  const processGeometry = (
    geometry: any,
    layerIndex: number,
    material: RhinoMaterialInfo | null,
    m: Mat4,
    depth: number
  ): void => {
    if (!geometry) return
    const bucket = bucketFor(layerIndex)
    // Brep 也有 vertices/faces 表，必须先于 Mesh 判断；faces 里的元素是 BrepFace，
    // 需要用 BrepFace.getMesh 逐面取渲染网格。
    if (
      typeof geometry.faces?.get === 'function' &&
      typeof geometry.edges?.get === 'function' &&
      typeof geometry.surfaces?.get === 'function'
    ) {
      if (!addBrep(geometry, bucket, partFor(bucket, material), m)) skippedNoMesh += 1
      return
    }
    // Mesh
    if (geometry.vertices && geometry.faces && typeof geometry.vertices.get === 'function') {
      addMesh(geometry, partFor(bucket, material), m)
      return
    }
    // Instance reference
    if (geometry.xform && typeof geometry.parentIdefId === 'string') {
      if (!canExpandInsert({ depth, instances }, { depth: MAX_DEPTH, instances: MAX_INSTANCES })) {
        warnings.push('实例引用超过上限，超出部分已截断')
        return
      }
      instances += 1
      const xform = transformFromXform(geometry.xform)
      if (!xform) return
      const nextMatrix = multiply(m, xform)
      let definition: any = null
      try {
        definition = file.instanceDefinitions?.findId?.(geometry.parentIdefId) ?? null
      } catch {
        definition = null
      }
      const objectIds: string[] = typeof definition?.getObjectIds === 'function' ? definition.getObjectIds() : []
      for (const objectId of objectIds) {
        let child: any = null
        try {
          child = file.objects.findId?.(objectId) ?? null
        } catch {
          child = null
        }
        if (!child) continue
        const childLayer = typeof child.attributes?.layerIndex === 'number' ? child.attributes.layerIndex : layerIndex
        const childMaterial = materialForAttributes(child.attributes) ?? material
        processGeometry(child.geometry, childLayer, childMaterial, nextMatrix, depth + 1)
        child.delete?.()
      }
      return
    }
    // Extrusion / surfaces with stored render meshes
    if (typeof geometry.getMesh === 'function') {
      let mesh: any = null
      try {
        mesh = geometry.getMesh(rhino.MeshType.Render) ?? geometry.getMesh(rhino.MeshType.Any)
      } catch {
        mesh = null
      }
      if (mesh) {
        addMesh(mesh, partFor(bucket, material), m)
        mesh.delete?.()
      } else {
        skippedNoMesh += 1
      }
      return
    }
    // Curve
    if (typeof geometry.pointAt === 'function' && geometry.domain) {
      addCurve(geometry, bucket, m)
      return
    }
    stats.ignored += 1
  }

  try {
    const objects = iterateTable<any>(file.objects)
    const totalObjects = objects.length
    let lastPercent = -1
    for (let index = 0; index < totalObjects; index += 1) {
      const object = objects[index]
      stats.entities += 1
      const layerIndex = typeof object.attributes?.layerIndex === 'number' ? object.attributes.layerIndex : 0
      const objectBounds = createBoundsAccumulator()
      activeBounds = objectBounds
      processGeometry(object.geometry, layerIndex, materialForAttributes(object.attributes), IDENTITY, 0)
      const box = objectBounds.result()
      if (box) {
        objectBoxes.push(box)
        bounds.include(box.min[0], box.min[1], box.min[2])
        bounds.include(box.max[0], box.max[1], box.max[2])
      }
      activeBounds = bounds
      if (onProgress) {
        const percent = Math.min(100, Math.floor(((index + 1) / Math.max(1, totalObjects)) * 100))
        if (percent !== lastPercent) {
          lastPercent = percent
          onProgress(percent)
        }
      }
    }
  } finally {
    file.delete?.()
  }

  if (skippedNoMesh > 0) warnings.push(`有 ${skippedNoMesh} 个对象没有已存渲染网格，仅显示边线/曲线`)
  if (truncated) warnings.push('模型三角面数超过 800 万，超出部分已截断')
  if (stats.triangles === 0 && stats.segments === 0) warnings.push('模型中没有可显示的网格或曲线')

  const layers: WorkerLayer[] = [...buckets.values()].map((bucket) => ({
    name: bucket.name,
    color: bucket.color,
    adaptive: bucket.adaptive,
    segments: new Float32Array(bucket.segments),
    parts: [...bucket.parts.values()]
      .filter((part) => part.triangles.length > 0)
      .map((part) => ({
        color: part.color,
        adaptive: part.adaptive,
        roughness: part.roughness,
        metalness: part.metalness,
        opacity: part.opacity,
        triangles: part.triangles.finish()
      }))
  }))
  const box = computeRobustBounds(objectBoxes) ?? bounds.result()
  const boxDiagonal = (entry: { min: number[]; max: number[] }): number =>
    Math.hypot(entry.max[0] - entry.min[0], entry.max[1] - entry.min[1], entry.max[2] - entry.min[2])
  const pickBoxes = [...objectBoxes]
  if (pickBoxes.length > 40_000) {
    pickBoxes.sort((a, b) => boxDiagonal(b) - boxDiagonal(a))
    pickBoxes.length = 40_000
  }
  const picks = new Float32Array(pickBoxes.length * 6)
  for (let index = 0; index < pickBoxes.length; index += 1) {
    const entry = pickBoxes[index]
    picks.set([entry.min[0], entry.min[1], entry.min[2], entry.max[0], entry.max[1], entry.max[2]], index * 6)
  }
  return {
    type: 'loaded',
    layers,
    texts: [],
    bounds: box ? [box.min[0], box.min[1], box.min[2], box.max[0], box.max[1], box.max[2]] : null,
    picks,
    stats,
    warnings: clampWarnings(warnings),
    capabilities: { twoD: false, threeD: true, texts: false }
  }
}
