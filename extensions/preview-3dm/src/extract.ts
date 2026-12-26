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
const MAX_SEGMENTS = 2_000_000
const MAX_BREP_EDGE_SEGMENTS = 250_000
const MAX_INSTANCES = 100_000
const MAX_DEPTH = 16
const CURVE_SEGMENTS = 48
const BREP_CURVE_SEGMENTS = 16
const MAX_PICK_BOXES = 40_000
const UNASSIGNED_PICK_LAYER = 0xffff

interface LayerInfo {
  id: string
  name: string
  color: [number, number, number]
  adaptive: boolean
  visible: boolean
  renderMaterialIndex: number
}

interface Bucket {
  id: string
  name: string
  color: [number, number, number]
  adaptive: boolean
  visible: boolean
  segments: Float32Builder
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
  adaptive: boolean
  roughness: number
  metalness: number
  opacity: number
}

interface PickEntry {
  box: { min: [number, number, number]; max: [number, number, number] }
  layerIndex: number | null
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

function det3x3(m: Mat4): number {
  return (
    m[0] * (m[5] * m[10] - m[6] * m[9]) -
    m[1] * (m[4] * m[10] - m[6] * m[8]) +
    m[2] * (m[4] * m[9] - m[5] * m[8])
  )
}

function transformFromXform(xform: any): Mat4 | null {
  if (!xform) return null
  const keys = [
    'M00', 'M01', 'M02', 'M03',
    'M10', 'M11', 'M12', 'M13',
    'M20', 'M21', 'M22', 'M23',
    'M30', 'M31', 'M32', 'M33'
  ]
  if (typeof xform.M00 !== 'number') return null
  return keys.map((key) => {
    const value = xform[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : 0
  })
}

function readColor(color: any): [number, number, number] {
  return [
    Number.isFinite(color?.r) ? Math.max(0, Math.min(255, color.r)) : 200,
    Number.isFinite(color?.g) ? Math.max(0, Math.min(255, color.g)) : 200,
    Number.isFinite(color?.b) ? Math.max(0, Math.min(255, color.b)) : 200
  ]
}

function readNormalizedColor(color: any): [number, number, number] | null {
  const r = color?.R ?? color?.r
  const g = color?.G ?? color?.g
  const b = color?.B ?? color?.b
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null
  return [
    Math.max(0, Math.min(255, Math.round(Number(r) * 255))),
    Math.max(0, Math.min(255, Math.round(Number(g) * 255))),
    Math.max(0, Math.min(255, Math.round(Number(b) * 255)))
  ]
}

// Rhino 的默认图层颜色是纯黑，很多模型或带贴图材质的漫反射色则是纯白；这两种颜色在
// 深色/浅色背景上分别会变成一团黑或直接隐身。按“随主题自适应”处理，交由渲染端给出中性模型色。
function isAdaptiveColor(color: [number, number, number]): boolean {
  const max = Math.max(color[0], color[1], color[2])
  const min = Math.min(color[0], color[1], color[2])
  return max <= 24 || min >= 232
}

function readEnumValue(raw: any): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (raw && typeof raw.value === 'number' && Number.isFinite(raw.value)) return raw.value
  return null
}

function isBrepGeometry(geometry: any): boolean {
  return (
    typeof geometry.faces?.get === 'function' &&
    typeof geometry.edges?.get === 'function' &&
    typeof geometry.surfaces?.get === 'function'
  )
}

function isSubDGeometry(geometry: any, rhino: any): boolean {
  return (
    geometry.constructor?.name === 'SubD' ||
    (rhino.ObjectType?.SubD !== undefined && geometry.objectType === rhino.ObjectType.SubD)
  )
}

function isMeshGeometry(geometry: any): boolean {
  return Boolean(geometry.vertices && geometry.faces && typeof geometry.vertices.get === 'function')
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

function appendMeshToLocalBuilder(mesh: any, builder: Float32Builder): boolean {
  const vertexCount = mesh?.vertices?.count ?? 0
  const faceCount = mesh?.faces?.count ?? 0
  if (!vertexCount || !faceCount) return false
  const coords = new Float64Array(vertexCount * 3)
  for (let i = 0; i < vertexCount; i += 1) {
    const v = mesh.vertices.get(i)
    const base = i * 3
    coords[base] = v.X ?? v.x ?? 0
    coords[base + 1] = v.Y ?? v.y ?? 0
    coords[base + 2] = v.Z ?? v.z ?? 0
  }
  let added = false
  for (let i = 0; i < faceCount; i += 1) {
    const f = mesh.faces.get(i)
    const a = f.A ?? f.a
    const b = f.B ?? f.b
    const c = f.C ?? f.c
    const d = f.D ?? f.d
    if (typeof a !== 'number' || typeof b !== 'number' || typeof c !== 'number') continue
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
    const a3 = a * 3
    const b3 = b * 3
    const c3 = c * 3
    builder.push9(
      coords[a3], coords[a3 + 1], coords[a3 + 2],
      coords[b3], coords[b3 + 1], coords[b3 + 2],
      coords[c3], coords[c3 + 1], coords[c3 + 2]
    )
    added = true
    if (typeof d === 'number' && d !== c && d < vertexCount) {
      const d3 = d * 3
      builder.push9(
        coords[a3], coords[a3 + 1], coords[a3 + 2],
        coords[c3], coords[c3 + 1], coords[c3 + 2],
        coords[d3], coords[d3 + 1], coords[d3 + 2]
      )
    }
  }
  return added
}

function extractLocalTriangles(geometry: any, rhino: any): Float32Array | null {
  if (isBrepGeometry(geometry)) {
    const builder = new Float32Builder(4096)
    let added = false
    const faceCount = geometry?.faces?.count ?? 0
    for (let i = 0; i < faceCount; i += 1) {
      let faceMesh: any = null
      try {
        const face = geometry.faces.get(i)
        faceMesh = face?.getMesh?.(rhino.MeshType.Render) ?? face?.getMesh?.(rhino.MeshType.Any) ?? null
        if (faceMesh && (faceMesh.faces?.count ?? 0) > 0) {
          if (appendMeshToLocalBuilder(faceMesh, builder)) added = true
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
    return added ? builder.finish() : null
  }
  if (isSubDGeometry(geometry, rhino)) {
    let mesh: any = null
    try {
      mesh = rhino.Mesh?.createFromSubDControlNet?.(geometry) ?? null
      if (!mesh) return null
      const builder = new Float32Builder(4096)
      return appendMeshToLocalBuilder(mesh, builder) ? builder.finish() : null
    } catch {
      return null
    } finally {
      try {
        mesh?.delete?.()
      } catch {
        // ignore
      }
    }
  }
  if (isMeshGeometry(geometry)) {
    const builder = new Float32Builder(4096)
    return appendMeshToLocalBuilder(geometry, builder) ? builder.finish() : null
  }
  if (typeof geometry.getMesh === 'function') {
    let mesh: any = null
    try {
      mesh = geometry.getMesh(rhino.MeshType.Render) ?? geometry.getMesh(rhino.MeshType.Any)
      if (!mesh) return null
      const builder = new Float32Builder(4096)
      return appendMeshToLocalBuilder(mesh, builder) ? builder.finish() : null
    } catch {
      return null
    } finally {
      try {
        mesh?.delete?.()
      } catch {
        // ignore
      }
    }
  }
  return null
}

export function extractRhinoGeometry(
  rhino: any,
  bytes: Uint8Array,
  onProgress?: (percent: number) => void
): WorkerLoadedMessage {
  const file = rhino.File3dm.fromByteArray(bytes)
  if (!file) throw new Error('不是有效的 3DM 文件')
  const units = file.settings?.modelUnitSystem
  const lengthUnit = [
    undefined, 'μm', 'mm', 'cm', 'm', 'km', 'μin', 'mil', 'in', 'ft', 'mi', undefined,
    'Å', 'nm', 'dm', 'dam', 'hm', 'Mm', 'Gm', 'yd', 'pt', 'pc', 'nmi', 'au', 'ly', 'pc'
  ][units?.value ?? units]
  const warnings: string[] = []
  const buckets = new Map<number, Bucket>()
  const bounds = createBoundsAccumulator()
  const pickEntries: PickEntry[] = []
  const visibleObjectBoxes: Array<{ min: [number, number, number]; max: [number, number, number] }> = []
  const protoMeshCache = new Map<string, Float32Array | null>()
  let activeBounds = bounds
  let activeTouchedLayers: Set<number> | null = null
  const stats = { entities: 0, triangles: 0, segments: 0, texts: 0, ignored: 0 }
  let skippedNoMesh = 0
  let truncated = false
  let segmentsTruncated = false
  let brepEdgeSegments = 0
  let instances = 0

  const isIdefObject = (attrs: any): boolean => {
    if (!attrs) return false
    if (attrs.isInstanceDefinitionObject === true) return true
    const mode = attrs.mode
    if (rhino.ObjectMode?.InstanceDefinitionObject !== undefined && mode === rhino.ObjectMode.InstanceDefinitionObject) {
      return true
    }
    return readEnumValue(mode) === 3
  }

  const isHiddenObject = (attrs: any): boolean => {
    if (!attrs) return false
    if (attrs.visible === false) return true
    const mode = attrs.mode
    if (rhino.ObjectMode?.Hidden !== undefined && mode === rhino.ObjectMode.Hidden) {
      return true
    }
    return readEnumValue(mode) === 1
  }

  const layerByIndex = new Map<number, LayerInfo>()
  try {
    const rawLayers = iterateTable<any>(file.layers)
    const rawById = new Map<string, any>()
    const nameCounts = new Map<string, number>()
    for (let i = 0; i < rawLayers.length; i += 1) {
      const layer = rawLayers[i]
      if (typeof layer.id === 'string' && layer.id) rawById.set(layer.id, layer)
      const baseName =
        typeof layer.name === 'string' && layer.name
          ? layer.name
          : `图层 ${typeof layer.index === 'number' ? layer.index : i}`
      nameCounts.set(baseName, (nameCounts.get(baseName) ?? 0) + 1)
    }

    const isEffectiveLayerVisible = (layer: any): boolean => {
      let current: any = layer
      const seen = new Set<string>()
      while (current) {
        const id = typeof current.id === 'string' ? current.id : ''
        if (id) {
          if (seen.has(id)) break
          seen.add(id)
        }
        const rawVisible = current.isVisible ?? current.visible
        if (rawVisible === false) return false
        const parentId = typeof current.parentLayerId === 'string' ? current.parentLayerId : ''
        current = parentId ? rawById.get(parentId) : null
      }
      return true
    }

    for (let i = 0; i < rawLayers.length; i += 1) {
      const layer = rawLayers[i]
      const index = typeof layer.index === 'number' ? layer.index : i
      const baseName = typeof layer.name === 'string' && layer.name ? layer.name : `图层 ${index}`
      const duplicated = (nameCounts.get(baseName) ?? 0) > 1
      const displayName = duplicated
        ? (typeof layer.fullPath === 'string' && layer.fullPath ? layer.fullPath : `${baseName} (${index})`)
        : baseName
      const color = readColor(layer.color)
      layerByIndex.set(index, {
        id: String(index),
        name: displayName,
        color,
        adaptive: isAdaptiveColor(color),
        visible: isEffectiveLayerVisible(layer),
        renderMaterialIndex: typeof layer.renderMaterialIndex === 'number' ? layer.renderMaterialIndex : -1
      })
    }
  } catch {
    // 图层读取失败时使用默认图层
  }

  const materialsByIndex = new Map<number, RhinoMaterialInfo>()
  try {
    let fallbackIndex = 0
    for (const material of iterateTable<any>(file.materials)) {
      const index =
        typeof material.index === 'number'
          ? material.index
          : typeof material.materialIndex === 'number'
            ? material.materialIndex
            : fallbackIndex
      fallbackIndex += 1
      const shine = Number.isFinite(material.shine) ? Number(material.shine) : 0
      const transparency = Number.isFinite(material.transparency) ? Number(material.transparency) : 0
      let color = readColor(material.diffuseColor)
      let roughness = Math.min(1, Math.max(0.35, 1 - shine / 255))
      let metalness = 0
      let opacity = Math.min(1, Math.max(0.25, 1 - transparency))
      if (material.isPhysicallyBased && material.physicallyBased) {
        const pbr = material.physicallyBased
        const baseColor = readNormalizedColor(pbr.baseColor)
        if (baseColor) color = baseColor
        if (Number.isFinite(pbr.roughness)) {
          roughness = Math.min(1, Math.max(0.05, Number(pbr.roughness)))
        }
        if (Number.isFinite(pbr.metallic)) {
          metalness = Math.min(1, Math.max(0, Number(pbr.metallic)))
        }
        if (Number.isFinite(pbr.opacity)) {
          opacity = Math.min(1, Math.max(0.15, Number(pbr.opacity)))
        } else if (Number.isFinite(pbr.baseColor?.A)) {
          opacity = Math.min(1, Math.max(0.15, Number(pbr.baseColor.A)))
        }
      }
      materialsByIndex.set(index, {
        color,
        adaptive: isAdaptiveColor(color),
        roughness,
        metalness,
        opacity
      })
    }
  } catch {
    // 材质表读取失败时回退到图层颜色
  }

  const materialForAttributes = (
    attributes: any,
    layerIndex: number,
    parentMaterial: RhinoMaterialInfo | null
  ): RhinoMaterialInfo | null => {
    const source = attributes?.materialSource
    const sourceVal = readEnumValue(source)
    const isFromParent =
      (rhino.ObjectMaterialSource?.MaterialFromParent !== undefined &&
        source === rhino.ObjectMaterialSource.MaterialFromParent) ||
      sourceVal === 3
    if (isFromParent) return parentMaterial

    const isFromObject =
      (rhino.ObjectMaterialSource?.MaterialFromObject !== undefined &&
        source === rhino.ObjectMaterialSource.MaterialFromObject) ||
      sourceVal === 1
    const objMatIdx = typeof attributes?.materialIndex === 'number' ? attributes.materialIndex : -1
    if (isFromObject) {
      if (objMatIdx >= 0) return materialsByIndex.get(objMatIdx) ?? null
      return null
    }

    // MaterialFromLayer（默认）：优先读取图层渲染材质，缺失时回退对象材质索引
    const layerMatIdx = layerByIndex.get(layerIndex)?.renderMaterialIndex ?? -1
    if (layerMatIdx >= 0) {
      const layerMat = materialsByIndex.get(layerMatIdx)
      if (layerMat) return layerMat
    }
    if (objMatIdx >= 0) return materialsByIndex.get(objMatIdx) ?? null
    return null
  }

  const resolveRenderMaterial = (
    attributes: any,
    layerIndex: number,
    parentMaterial: RhinoMaterialInfo | null
  ): RhinoMaterialInfo | null => {
    const material = materialForAttributes(attributes, layerIndex, parentMaterial)
    if (material) return material
    const colorSource = attributes?.colorSource
    const colorSourceVal = readEnumValue(colorSource)
    const isColorFromObject =
      (rhino.ObjectColorSource?.ColorFromObject !== undefined &&
        colorSource === rhino.ObjectColorSource.ColorFromObject) ||
      colorSourceVal === 1
    if (isColorFromObject && attributes?.objectColor) {
      const color = readColor(attributes.objectColor)
      return {
        color,
        adaptive: isAdaptiveColor(color),
        roughness: 0.9,
        metalness: 0,
        opacity: 1
      }
    }
    return null
  }

  const bucketFor = (layerIndex: number): Bucket => {
    const existing = buckets.get(layerIndex)
    if (existing) return existing
    const info = layerByIndex.get(layerIndex) ?? {
      id: String(layerIndex),
      name: '默认图层',
      color: [200, 200, 200] as [number, number, number],
      adaptive: false,
      visible: true,
      renderMaterialIndex: -1
    }
    const bucket: Bucket = {
      id: info.id,
      name: info.name,
      color: info.color,
      adaptive: info.adaptive,
      visible: info.visible,
      segments: new Float32Builder(),
      parts: new Map()
    }
    buckets.set(layerIndex, bucket)
    return bucket
  }

  const partFor = (bucket: Bucket, material: RhinoMaterialInfo | null): MeshPartBucket => {
    const color = material ? material.color : bucket.color
    const adaptive = material ? material.adaptive : bucket.adaptive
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

  const pushSegmentRaw = (
    bucket: Bucket,
    m: Mat4,
    ax: number,
    ay: number,
    az: number,
    bx: number,
    by: number,
    bz: number,
    isBrepOutline: boolean
  ): boolean => {
    if (stats.segments >= MAX_SEGMENTS) {
      segmentsTruncated = true
      return false
    }
    if (isBrepOutline && brepEdgeSegments >= MAX_BREP_EDGE_SEGMENTS) return false
    const x1 = m[0] * ax + m[1] * ay + m[2] * az + m[3]
    const y1 = m[4] * ax + m[5] * ay + m[6] * az + m[7]
    const z1 = m[8] * ax + m[9] * ay + m[10] * az + m[11]
    const x2 = m[0] * bx + m[1] * by + m[2] * bz + m[3]
    const y2 = m[4] * bx + m[5] * by + m[6] * bz + m[7]
    const z2 = m[8] * bx + m[9] * by + m[10] * bz + m[11]
    if (
      !isUsableCoordinate(x1) || !isUsableCoordinate(y1) || !isUsableCoordinate(z1) ||
      !isUsableCoordinate(x2) || !isUsableCoordinate(y2) || !isUsableCoordinate(z2)
    ) {
      return false
    }
    bucket.segments.push6(x1, y1, z1, x2, y2, z2)
    activeBounds.include(x1, y1, z1)
    activeBounds.include(x2, y2, z2)
    stats.segments += 1
    if (isBrepOutline) brepEdgeSegments += 1
    return true
  }

  const pushLocalTriangles = (
    tris: Float32Array,
    part: MeshPartBucket,
    layerIndex: number,
    m: Mat4
  ): boolean => {
    const flipWinding = det3x3(m) < 0
    const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3]
    const m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7]
    const m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11]
    const target = part.triangles
    let emitted = false
    for (let i = 0; i + 8 < tris.length; i += 9) {
      if (stats.triangles >= MAX_TRIANGLES) {
        truncated = true
        break
      }
      const ax = tris[i], ay = tris[i + 1], az = tris[i + 2]
      const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5]
      const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8]
      const x1 = m0 * ax + m1 * ay + m2 * az + m3
      const y1 = m4 * ax + m5 * ay + m6 * az + m7
      const z1 = m8 * ax + m9 * ay + m10 * az + m11
      const x2 = m0 * bx + m1 * by + m2 * bz + m3
      const y2 = m4 * bx + m5 * by + m6 * bz + m7
      const z2 = m8 * bx + m9 * by + m10 * bz + m11
      const x3 = m0 * cx + m1 * cy + m2 * cz + m3
      const y3 = m4 * cx + m5 * cy + m6 * cz + m7
      const z3 = m8 * cx + m9 * cy + m10 * cz + m11
      if (
        !isUsableCoordinate(x1) || !isUsableCoordinate(y1) || !isUsableCoordinate(z1) ||
        !isUsableCoordinate(x2) || !isUsableCoordinate(y2) || !isUsableCoordinate(z2) ||
        !isUsableCoordinate(x3) || !isUsableCoordinate(y3) || !isUsableCoordinate(z3)
      ) {
        continue
      }
      if (flipWinding) {
        target.push9(x1, y1, z1, x3, y3, z3, x2, y2, z2)
      } else {
        target.push9(x1, y1, z1, x2, y2, z2, x3, y3, z3)
      }
      activeBounds.include(x1, y1, z1)
      activeBounds.include(x2, y2, z2)
      activeBounds.include(x3, y3, z3)
      stats.triangles += 1
      emitted = true
    }
    if (emitted) activeTouchedLayers?.add(layerIndex)
    return emitted
  }

  const addMesh = (mesh: any, part: MeshPartBucket, layerIndex: number, m: Mat4): boolean => {
    const vertexCount = mesh?.vertices?.count ?? 0
    const faceCount = mesh?.faces?.count ?? 0
    if (!vertexCount || !faceCount) return false
    const flipWinding = det3x3(m) < 0
    const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3]
    const m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7]
    const m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11]
    const vx = new Float64Array(vertexCount)
    const vy = new Float64Array(vertexCount)
    const vz = new Float64Array(vertexCount)
    const ok = new Uint8Array(vertexCount)
    for (let i = 0; i < vertexCount; i += 1) {
      const v = mesh.vertices.get(i)
      const lx = v.X ?? v.x ?? 0
      const ly = v.Y ?? v.y ?? 0
      const lz = v.Z ?? v.z ?? 0
      const wx = m0 * lx + m1 * ly + m2 * lz + m3
      const wy = m4 * lx + m5 * ly + m6 * lz + m7
      const wz = m8 * lx + m9 * ly + m10 * lz + m11
      if (isUsableCoordinate(wx) && isUsableCoordinate(wy) && isUsableCoordinate(wz)) {
        vx[i] = wx
        vy[i] = wy
        vz[i] = wz
        ok[i] = 1
      }
    }
    const target = part.triangles
    let emitted = false
    for (let i = 0; i < faceCount; i += 1) {
      if (stats.triangles >= MAX_TRIANGLES) {
        truncated = true
        break
      }
      const f = mesh.faces.get(i)
      const a = f.A ?? f.a
      const b = f.B ?? f.b
      const c = f.C ?? f.c
      const d = f.D ?? f.d
      if (typeof a !== 'number' || typeof b !== 'number' || typeof c !== 'number') continue
      if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue
      if (ok[a] && ok[b] && ok[c]) {
        if (flipWinding) {
          target.push9(vx[a], vy[a], vz[a], vx[c], vy[c], vz[c], vx[b], vy[b], vz[b])
        } else {
          target.push9(vx[a], vy[a], vz[a], vx[b], vy[b], vz[b], vx[c], vy[c], vz[c])
        }
        activeBounds.include(vx[a], vy[a], vz[a])
        activeBounds.include(vx[b], vy[b], vz[b])
        activeBounds.include(vx[c], vy[c], vz[c])
        stats.triangles += 1
        emitted = true
      }
      if (typeof d === 'number' && d !== c && d < vertexCount && ok[a] && ok[c] && ok[d]) {
        if (stats.triangles >= MAX_TRIANGLES) {
          truncated = true
          break
        }
        if (flipWinding) {
          target.push9(vx[a], vy[a], vz[a], vx[d], vy[d], vz[d], vx[c], vy[c], vz[c])
        } else {
          target.push9(vx[a], vy[a], vz[a], vx[c], vy[c], vz[c], vx[d], vy[d], vz[d])
        }
        activeBounds.include(vx[a], vy[a], vz[a])
        activeBounds.include(vx[c], vy[c], vz[c])
        activeBounds.include(vx[d], vy[d], vz[d])
        stats.triangles += 1
        emitted = true
      }
    }
    if (emitted) activeTouchedLayers?.add(layerIndex)
    return emitted
  }

  const addCurve = (
    curve: any,
    bucket: Bucket,
    layerIndex: number,
    m: Mat4,
    segments = CURVE_SEGMENTS,
    isBrepOutline = false
  ): boolean => {
    if (stats.segments >= MAX_SEGMENTS) {
      segmentsTruncated = true
      return false
    }
    if (isBrepOutline && brepEdgeSegments >= MAX_BREP_EDGE_SEGMENTS) return false

    const isLineCurve = curve.constructor?.name === 'LineCurve'
    const isLinear = isLineCurve || (typeof curve.isLinear === 'function' && curve.isLinear())
    if (isLinear) {
      const domain = curve.domain
      const t0 = Number(domain?.T0 ?? domain?.t0)
      const t1 = Number(domain?.T1 ?? domain?.t1)
      const start = curve.pointAtStart ?? (Number.isFinite(t0) ? curve.pointAt?.(t0) : null)
      const end = curve.pointAtEnd ?? (Number.isFinite(t1) ? curve.pointAt?.(t1) : null)
      if (start && end) {
        const pushed = pushSegmentRaw(
          bucket,
          m,
          start.X ?? start.x ?? 0, start.Y ?? start.y ?? 0, start.Z ?? start.z ?? 0,
          end.X ?? end.x ?? 0, end.Y ?? end.y ?? 0, end.Z ?? end.z ?? 0,
          isBrepOutline
        )
        if (pushed) activeTouchedLayers?.add(layerIndex)
        return pushed
      }
    }

    const domain = curve.domain
    const t0 = Number(domain?.T0 ?? domain?.t0)
    const t1 = Number(domain?.T1 ?? domain?.t1)
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return false
    let prevX = 0
    let prevY = 0
    let prevZ = 0
    let hasPrev = false
    let emitted = false
    for (let i = 0; i <= segments; i += 1) {
      if (stats.segments >= MAX_SEGMENTS) {
        segmentsTruncated = true
        break
      }
      if (isBrepOutline && brepEdgeSegments >= MAX_BREP_EDGE_SEGMENTS) break
      const t = t0 + ((t1 - t0) * i) / segments
      const point = curve.pointAt(t)
      if (!point) {
        hasPrev = false
        continue
      }
      const cx = point.X ?? point.x ?? 0
      const cy = point.Y ?? point.y ?? 0
      const cz = point.Z ?? point.z ?? 0
      if (hasPrev) {
        if (pushSegmentRaw(bucket, m, prevX, prevY, prevZ, cx, cy, cz, isBrepOutline)) {
          emitted = true
        }
      }
      prevX = cx
      prevY = cy
      prevZ = cz
      hasPrev = true
    }
    if (emitted) activeTouchedLayers?.add(layerIndex)
    return emitted
  }

  const addBrepEdges = (
    brep: any,
    bucket: Bucket,
    layerIndex: number,
    m: Mat4,
    isBrepOutline: boolean
  ): void => {
    const edgeCount = brep?.edges?.count ?? 0
    for (let i = 0; i < edgeCount; i += 1) {
      if (stats.segments >= MAX_SEGMENTS) {
        segmentsTruncated = true
        break
      }
      if (isBrepOutline && brepEdgeSegments >= MAX_BREP_EDGE_SEGMENTS) break
      try {
        const edge = brep.edges.get(i)
        if (edge && (typeof edge.pointAt === 'function' || edge.pointAtStart)) {
          addCurve(edge, bucket, layerIndex, m, BREP_CURVE_SEGMENTS, isBrepOutline)
        }
      } catch {
        // 单条边线读取失败不影响其余边
      }
    }
  }

  // Brep 的渲染网格按 face 缓存（BrepFace.getMesh），Brep 本身没有 getMesh；
  // 无缓存网格时始终输出边线兜底；有缓存网格时仅在顶层且边线预算内保留轮廓线，
  // 避免复杂实例化模型（百万级边线）拖垮解析与内存。
  const addBrep = (
    brep: any,
    bucket: Bucket,
    part: MeshPartBucket,
    layerIndex: number,
    m: Mat4,
    depth: number
  ): boolean => {
    let meshedFaces = 0
    const faceCount = brep?.faces?.count ?? 0
    for (let i = 0; i < faceCount; i += 1) {
      let faceMesh: any = null
      try {
        const face = brep.faces.get(i)
        faceMesh =
          face?.getMesh?.(rhino.MeshType.Render) ?? face?.getMesh?.(rhino.MeshType.Any) ?? null
        if (faceMesh && (faceMesh.faces?.count ?? 0) > 0) {
          addMesh(faceMesh, part, layerIndex, m)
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
    if (meshedFaces === 0) {
      addBrepEdges(brep, bucket, layerIndex, m, false)
    } else if (depth === 0 && brepEdgeSegments < MAX_BREP_EDGE_SEGMENTS) {
      addBrepEdges(brep, bucket, layerIndex, m, true)
    }
    return meshedFaces > 0
  }

  const objects = iterateTable<any>(file.objects)
  const objectById = new Map<string, any>()
  for (const obj of objects) {
    const id = obj?.attributes?.objectId ?? obj?.attributes?.id
    if (typeof id === 'string' && id) objectById.set(id, obj)
  }

  const idefObjectIds = new Map<string, string[]>()
  try {
    for (const idef of iterateTable<any>(file.instanceDefinitions)) {
      if (typeof idef?.id === 'string' && idef.id && typeof idef.getObjectIds === 'function') {
        idefObjectIds.set(idef.id, idef.getObjectIds())
      }
    }
  } catch {
    // 块定义表读取失败时回退 findId
  }

  const processGeometry = (
    geometry: any,
    layerIndex: number,
    material: RhinoMaterialInfo | null,
    m: Mat4,
    depth: number,
    forceLayerIndex: number | null,
    cacheKey?: string
  ): void => {
    if (!geometry) return
    const effectiveLayerIndex = forceLayerIndex !== null ? forceLayerIndex : layerIndex
    const bucket = bucketFor(effectiveLayerIndex)

    // Instance reference 子几何（depth > 0）：按 objectId 复用本地未变换三角形缓存，避免重复跨 WASM 取网格
    if (
      depth > 0 &&
      cacheKey &&
      (isBrepGeometry(geometry) ||
        isSubDGeometry(geometry, rhino) ||
        isMeshGeometry(geometry) ||
        typeof geometry.getMesh === 'function')
    ) {
      let cached = protoMeshCache.get(cacheKey)
      if (cached === undefined) {
        cached = extractLocalTriangles(geometry, rhino)
        protoMeshCache.set(cacheKey, cached)
      }
      if (cached && cached.length > 0) {
        pushLocalTriangles(cached, partFor(bucket, material), effectiveLayerIndex, m)
      } else {
        skippedNoMesh += 1
        if (isBrepGeometry(geometry)) {
          addBrepEdges(geometry, bucket, effectiveLayerIndex, m, false)
        }
      }
      return
    }

    // Brep 也有 vertices/faces 表，必须先于 Mesh 判断；faces 里的元素是 BrepFace，
    // 需要用 BrepFace.getMesh 逐面取渲染网格。
    if (isBrepGeometry(geometry)) {
      if (!addBrep(geometry, bucket, partFor(bucket, material), effectiveLayerIndex, m, depth)) skippedNoMesh += 1
      return
    }
    // SubD：控制网转网格（若存在 createFromSubDControlNet）
    if (isSubDGeometry(geometry, rhino)) {
      let mesh: any = null
      try {
        mesh = rhino.Mesh?.createFromSubDControlNet?.(geometry) ?? null
        if (mesh) {
          addMesh(mesh, partFor(bucket, material), effectiveLayerIndex, m)
        } else {
          skippedNoMesh += 1
        }
      } catch {
        skippedNoMesh += 1
      } finally {
        try {
          mesh?.delete?.()
        } catch {
          // ignore
        }
      }
      return
    }
    // Mesh
    if (isMeshGeometry(geometry)) {
      addMesh(geometry, partFor(bucket, material), effectiveLayerIndex, m)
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
      const parentVisible = layerByIndex.get(effectiveLayerIndex)?.visible !== false
      const childForceLayer = !parentVisible ? effectiveLayerIndex : forceLayerIndex

      let objectIds: string[] = idefObjectIds.get(geometry.parentIdefId) ?? []
      if (objectIds.length === 0 && typeof file.instanceDefinitions?.findId === 'function') {
        try {
          const definition = file.instanceDefinitions.findId(geometry.parentIdefId)
          if (typeof definition?.getObjectIds === 'function') {
            objectIds = definition.getObjectIds()
          }
        } catch {
          objectIds = []
        }
      }

      for (const objectId of objectIds) {
        let child = objectById.get(objectId) ?? null
        let shouldDeleteChild = false
        if (!child && typeof file.objects?.findId === 'function') {
          try {
            child = file.objects.findId(objectId) ?? null
            shouldDeleteChild = child !== null
          } catch {
            child = null
          }
        }
        if (!child) continue
        try {
          if (isHiddenObject(child.attributes)) continue
          const childLayer =
            childForceLayer !== null
              ? childForceLayer
              : typeof child.attributes?.layerIndex === 'number'
                ? child.attributes.layerIndex
                : effectiveLayerIndex
          const childMaterial = resolveRenderMaterial(child.attributes, childLayer, material)
          processGeometry(child.geometry, childLayer, childMaterial, nextMatrix, depth + 1, childForceLayer, objectId)
        } finally {
          if (shouldDeleteChild) child.delete?.()
        }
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
        addMesh(mesh, partFor(bucket, material), effectiveLayerIndex, m)
        mesh.delete?.()
      } else {
        skippedNoMesh += 1
      }
      return
    }
    // Curve
    if (typeof geometry.pointAt === 'function' && geometry.domain) {
      addCurve(geometry, bucket, effectiveLayerIndex, m)
      return
    }
    stats.ignored += 1
  }

  try {
    const totalObjects = objects.length
    let lastPercent = -1
    for (let index = 0; index < totalObjects; index += 1) {
      const object = objects[index]
      if (isIdefObject(object.attributes) || isHiddenObject(object.attributes)) {
        if (onProgress) {
          const percent = Math.min(100, Math.floor(((index + 1) / Math.max(1, totalObjects)) * 100))
          if (percent !== lastPercent) {
            lastPercent = percent
            onProgress(percent)
          }
        }
        continue
      }
      stats.entities += 1
      const layerIndex = typeof object.attributes?.layerIndex === 'number' ? object.attributes.layerIndex : 0
      const objectBounds = createBoundsAccumulator()
      const touchedLayers = new Set<number>()
      activeBounds = objectBounds
      activeTouchedLayers = touchedLayers
      processGeometry(
        object.geometry,
        layerIndex,
        resolveRenderMaterial(object.attributes, layerIndex, null),
        IDENTITY,
        0,
        null
      )
      const box = objectBounds.result()
      if (box) {
        const singleLayer = touchedLayers.size === 1 ? [...touchedLayers][0] : null
        pickEntries.push({ box, layerIndex: singleLayer })
        let hasVisibleLayer = false
        for (const touched of touchedLayers) {
          if (layerByIndex.get(touched)?.visible !== false) {
            hasVisibleLayer = true
            break
          }
        }
        if (hasVisibleLayer) {
          visibleObjectBoxes.push(box)
        }
        bounds.include(box.min[0], box.min[1], box.min[2])
        bounds.include(box.max[0], box.max[1], box.max[2])
      }
      activeBounds = bounds
      activeTouchedLayers = null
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
  if (segmentsTruncated) warnings.push('模型边线/曲线数量超过 200 万，超出部分已截断')
  if (stats.triangles === 0 && stats.segments === 0) warnings.push('模型中没有可显示的网格或曲线')

  const layerIndexToOutputIndex = new Map<number, number>()
  const layers: WorkerLayer[] = []
  for (const [layerIndex, bucket] of buckets.entries()) {
    layerIndexToOutputIndex.set(layerIndex, layers.length)
    layers.push({
      id: bucket.id,
      name: bucket.name,
      color: bucket.color,
      adaptive: bucket.adaptive,
      ...(bucket.visible ? {} : { defaultHidden: true }),
      segments: bucket.segments.finish(),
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
    })
  }

  const framingBoxes =
    visibleObjectBoxes.length > 0 ? visibleObjectBoxes : pickEntries.map((entry) => entry.box)
  const box = computeRobustBounds(framingBoxes) ?? bounds.result()

  const boxDiagonal = (entry: { min: number[]; max: number[] }): number =>
    Math.hypot(entry.max[0] - entry.min[0], entry.max[1] - entry.min[1], entry.max[2] - entry.min[2])
  const selectedPicks = pickEntries.length > MAX_PICK_BOXES
    ? [...pickEntries].sort((a, b) => boxDiagonal(b.box) - boxDiagonal(a.box)).slice(0, MAX_PICK_BOXES)
    : pickEntries

  const picks = new Float32Array(selectedPicks.length * 6)
  const pickLayers = new Uint16Array(selectedPicks.length)
  for (let index = 0; index < selectedPicks.length; index += 1) {
    const entry = selectedPicks[index]
    picks.set(
      [entry.box.min[0], entry.box.min[1], entry.box.min[2], entry.box.max[0], entry.box.max[1], entry.box.max[2]],
      index * 6
    )
    const mapped = entry.layerIndex !== null ? layerIndexToOutputIndex.get(entry.layerIndex) : undefined
    pickLayers[index] = mapped !== undefined && mapped < UNASSIGNED_PICK_LAYER ? mapped : UNASSIGNED_PICK_LAYER
  }

  return {
    type: 'loaded',
    lengthUnit,
    layers,
    texts: [],
    bounds: box ? [box.min[0], box.min[1], box.min[2], box.max[0], box.max[1], box.max[2]] : null,
    picks,
    pickLayers,
    stats,
    warnings: clampWarnings(warnings),
    capabilities: { twoD: false, threeD: true, texts: false }
  }
}
