export interface BlendSceneCollection {
  name: string
  depth: number
  defaultHidden: boolean
}

export interface BlendSceneMaterial {
  color: [number, number, number]
  opacity: number
  adaptive: boolean
}

export interface BlendSceneGroup {
  start: number
  count: number
  materialIndex: number
}

export interface BlendSceneMesh {
  vertexCount: number
  triangleCount: number
  positions: Float32Array
  indices: Uint32Array
  groups: BlendSceneGroup[]
  bbox: [number, number, number, number, number, number]
}

export interface BlendSceneInstance {
  meshIndex: number
  collectionIndex: number
  matrix: Float32Array
}

export interface ParsedBlendScene {
  lengthUnit: 'm'
  unitScale: number
  collections: BlendSceneCollection[]
  materials: BlendSceneMaterial[]
  meshes: BlendSceneMesh[]
  instances: BlendSceneInstance[]
  picks: Float32Array
  pickLayers: Uint16Array
  uniqueTriangles: number
  flags: number
}

const MAGIC = 'MDPB'
const MAX_HEADER_BYTES = 4096
const MAX_COLLECTIONS = 2000
const MAX_MATERIALS = 100_000
const MAX_MESHES = 60_000
const MAX_INSTANCES = 150_000

export function parseBlendSceneBinary(bytes: Uint8Array): ParsedBlendScene {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const need = (end: number): void => {
    if (end > bytes.byteLength) throw new Error('BLEND 预览数据不完整')
  }
  need(72)
  const decoder = new TextDecoder()
  if (decoder.decode(bytes.subarray(0, 4)) !== MAGIC) throw new Error('BLEND 预览数据标识无效')
  if (view.getUint32(4, true) !== 1) throw new Error('BLEND 预览数据版本不受支持')
  const headerBytes = view.getUint32(12, true)
  if (headerBytes < 72 || headerBytes > MAX_HEADER_BYTES) throw new Error('BLEND 预览数据头部长度无效')
  need(headerBytes)

  const unitScale = view.getFloat32(16, true)
  const colCount = view.getUint32(20, true)
  const matCount = view.getUint32(24, true)
  const meshCount = view.getUint32(28, true)
  const instCount = view.getUint32(32, true)
  const pickCount = view.getUint32(36, true)
  const uniqueTriangles = view.getUint32(40, true)
  const flags = view.getUint32(44, true)
  if (
    colCount > MAX_COLLECTIONS ||
    matCount > MAX_MATERIALS ||
    meshCount > MAX_MESHES ||
    instCount > MAX_INSTANCES ||
    pickCount > 50_000 ||
    !Number.isFinite(unitScale)
  ) {
    throw new Error('BLEND 预览数据规模超出限制')
  }

  let pos = headerBytes
  const collections: BlendSceneCollection[] = []
  for (let i = 0; i < colCount; i += 1) {
    need(pos + 16)
    const byteLen = view.getUint32(pos, true)
    const depth = Math.min(12, view.getUint32(pos + 4, true))
    const hidden = view.getUint32(pos + 8, true) === 1
    pos += 16
    if (byteLen > 4096) throw new Error('BLEND 集合名称过长')
    need(pos + byteLen)
    const name = decoder.decode(bytes.subarray(pos, pos + byteLen)) || `Collection ${i + 1}`
    pos += byteLen
    pos = (pos + 3) & ~3
    collections.push({ name, depth, defaultHidden: hidden })
  }

  const materials: BlendSceneMaterial[] = []
  for (let i = 0; i < matCount; i += 1) {
    need(pos + 24)
    materials.push({
      color: [view.getFloat32(pos, true), view.getFloat32(pos + 4, true), view.getFloat32(pos + 8, true)],
      opacity: view.getFloat32(pos + 12, true),
      adaptive: view.getUint32(pos + 16, true) === 1
    })
    pos += 24
  }

  const meshes: BlendSceneMesh[] = []
  for (let i = 0; i < meshCount; i += 1) {
    need(pos + 40)
    const vertexCount = view.getUint32(pos, true)
    const triangleCount = view.getUint32(pos + 4, true)
    const groupCount = view.getUint32(pos + 8, true)
    if (vertexCount > 10_000_000 || triangleCount > 5_000_000 || groupCount > 100_000) {
      throw new Error('BLEND 网格规模超出限制')
    }
    const bbox: [number, number, number, number, number, number] = [
      view.getFloat32(pos + 16, true),
      view.getFloat32(pos + 20, true),
      view.getFloat32(pos + 24, true),
      view.getFloat32(pos + 28, true),
      view.getFloat32(pos + 32, true),
      view.getFloat32(pos + 36, true)
    ]
    pos += 40
    const posBytes = vertexCount * 12
    const idxBytes = triangleCount * 12
    need(pos + posBytes + idxBytes + groupCount * 16)
    const positions = new Float32Array(bytes.buffer.slice(bytes.byteOffset + pos, bytes.byteOffset + pos + posBytes))
    pos += posBytes
    const indices = new Uint32Array(bytes.buffer.slice(bytes.byteOffset + pos, bytes.byteOffset + pos + idxBytes))
    pos += idxBytes
    const groups: BlendSceneGroup[] = []
    for (let g = 0; g < groupCount; g += 1) {
      const start = view.getUint32(pos, true)
      const count = view.getUint32(pos + 4, true)
      const materialIndex = view.getUint32(pos + 8, true)
      pos += 16
      if (start + count > indices.length || materialIndex >= matCount) {
        throw new Error('BLEND 材质分组索引越界')
      }
      groups.push({ start, count, materialIndex })
    }
    meshes.push({ vertexCount, triangleCount, positions, indices, groups, bbox })
  }

  const instances: BlendSceneInstance[] = []
  for (let i = 0; i < instCount; i += 1) {
    need(pos + 80)
    const meshIndex = view.getUint32(pos, true)
    const collectionIndex = view.getUint32(pos + 4, true)
    if (meshIndex >= meshCount) throw new Error('BLEND 实例网格索引越界')
    const matrix = new Float32Array(bytes.buffer.slice(bytes.byteOffset + pos + 16, bytes.byteOffset + pos + 80))
    pos += 80
    instances.push({ meshIndex, collectionIndex, matrix })
  }

  need(pos + pickCount * 24 + 5)
  const picks = new Float32Array(pickCount * 6)
  for (let i = 0; i < picks.length; i += 1) {
    picks[i] = view.getFloat32(pos + i * 4, true)
  }
  pos += pickCount * 24
  const pickLayers = new Uint16Array(pickCount)
  for (let i = 0; i < pickCount; i += 1) {
    const raw = view.getUint32(pos + i * 4, true)
    pickLayers[i] = raw < collections.length ? raw : 0xffff
  }
  pos += pickCount * 4
  if (decoder.decode(bytes.subarray(pos, pos + 5)) !== 'MDEND') {
    throw new Error('BLEND 预览数据结束标记缺失')
  }
  return {
    lengthUnit: 'm',
    unitScale: unitScale > 0 ? unitScale : 1,
    collections,
    materials,
    meshes,
    instances,
    picks,
    pickLayers,
    uniqueTriangles,
    flags
  }
}
