import { parseBlendSceneBinary } from '../../../src/shared/utils/blendSceneFormat'
import { clampWarnings } from '../../../src/shared/utils/previewExtGeometry'
import type {
  WorkerInstancedBatch,
  WorkerLayer,
  WorkerLoadedMessage
} from '../../preview-shared/types'

function post(message: unknown, transfer?: Transferable[]): void {
  ;(self as unknown as { postMessage: (message: unknown, transfer?: Transferable[]) => void }).postMessage(
    message,
    transfer
  )
}

function isPng(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 8 &&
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

function postPngThumbnail(bytes: Uint8Array, warnings: string[]): void {
  const copy = bytes.slice()
  post(
    {
      type: 'thumbnail',
      mimeType: 'image/png',
      data: copy.buffer
    },
    [copy.buffer]
  )
  post({
    type: 'loaded',
    layers: [],
    texts: [],
    bounds: null,
    stats: { entities: 0, triangles: 0, segments: 0, texts: 0, ignored: 0 },
    warnings: clampWarnings(warnings),
    capabilities: { twoD: false, threeD: true, texts: false },
    thumbnailOnly: true
  } satisfies WorkerLoadedMessage)
}

function parse(payload: { bytes: ArrayBuffer; warnings?: string[] }): void {
  const bytes = new Uint8Array(payload.bytes)
  const extraWarnings = payload.warnings ?? []
  if (isPng(bytes)) {
    postPngThumbnail(bytes, extraWarnings)
    return
  }

  post({ type: 'progress', message: '正在构建 Blender 三维场景…' })
  const parsed = parseBlendSceneBinary(bytes)
  const layers: WorkerLayer[] = parsed.collections.map((col) => ({
    name: col.name,
    color: [190, 190, 190],
    defaultHidden: col.defaultHidden
  }))
  const layerKeyByIndex = new Map<number, string>()
  parsed.collections.forEach((col, index) => {
    const layer = layers[index]
    layerKeyByIndex.set(index, layer.id ?? layer.name)
  })

  const byMeshLayer = new Map<string, { meshIndex: number; layerKey: string; matrices: number[] }>()
  const stats = {
    entities: parsed.instances.length,
    triangles: 0,
    segments: 0,
    texts: 0,
    ignored: 0
  }
  const minB = [Infinity, Infinity, Infinity]
  const maxB = [-Infinity, -Infinity, -Infinity]
  const matrix = { elements: new Float32Array(16) }

  for (const inst of parsed.instances) {
    const layerKey = layerKeyByIndex.get(inst.collectionIndex) ?? '__unassigned__'
    const key = `${inst.meshIndex}::${layerKey}`
    let batch = byMeshLayer.get(key)
    if (!batch) {
      batch = { meshIndex: inst.meshIndex, layerKey, matrices: [] }
      byMeshLayer.set(key, batch)
    }
    for (let i = 0; i < 16; i += 1) batch.matrices.push(inst.matrix[i])
    matrix.elements.set(inst.matrix)
    const mesh = parsed.meshes[inst.meshIndex]
    stats.triangles += mesh.triangleCount
    const [minX, minY, minZ, maxX, maxY, maxZ] = mesh.bbox
    for (const x of [minX, maxX]) {
      for (const y of [minY, maxY]) {
        for (const z of [minZ, maxZ]) {
          const e = matrix.elements
          const tx = e[0] * x + e[4] * y + e[8] * z + e[12]
          const ty = e[1] * x + e[5] * y + e[9] * z + e[13]
          const tz = e[2] * x + e[6] * y + e[10] * z + e[14]
          if (tx < minB[0]) minB[0] = tx
          if (ty < minB[1]) minB[1] = ty
          if (tz < minB[2]) minB[2] = tz
          if (tx > maxB[0]) maxB[0] = tx
          if (ty > maxB[1]) maxB[1] = ty
          if (tz > maxB[2]) maxB[2] = tz
        }
      }
    }
  }

  const batches: WorkerInstancedBatch[] = [...byMeshLayer.values()].map((item) => ({
    meshIndex: item.meshIndex,
    layerKey: item.layerKey,
    matrices: new Float32Array(item.matrices)
  }))

  const bounds: [number, number, number, number, number, number] = Number.isFinite(minB[0])
    ? [minB[0], minB[1], minB[2], maxB[0], maxB[1], maxB[2]]
    : [0, 0, 0, 1, 1, 1]

  const result: WorkerLoadedMessage = {
    type: 'loaded',
    lengthUnit: parsed.lengthUnit,
    layers,
    texts: [],
    bounds,
    picks: parsed.picks,
    pickLayers: parsed.pickLayers,
    stats,
    warnings: clampWarnings(extraWarnings),
    capabilities: { twoD: false, threeD: true, texts: false },
    instanced: {
      meshes: parsed.meshes.map((mesh) => ({
        positions: mesh.positions,
        indices: mesh.indices,
        groups: mesh.groups,
        bbox: mesh.bbox
      })),
      materials: parsed.materials.map((mat) => ({
        color: [
          Math.round(Math.max(0, Math.min(1, mat.color[0])) * 255),
          Math.round(Math.max(0, Math.min(1, mat.color[1])) * 255),
          Math.round(Math.max(0, Math.min(1, mat.color[2])) * 255)
        ] as [number, number, number],
        opacity: Math.max(0.15, Math.min(1, mat.opacity)),
        adaptive: mat.adaptive
      })),
      batches
    }
  }
  post(result, [result.picks?.buffer, result.pickLayers?.buffer, ...batches.map((b) => b.matrices.buffer)].filter(
    (b): b is ArrayBuffer => Boolean(b && b.byteLength > 0)
  ) as Transferable[])
}

self.onmessage = (event: MessageEvent) => {
  const data = event.data as { type?: string; bytes?: ArrayBuffer; warnings?: string[] } | null
  if (!data || data.type !== 'parse' || !data.bytes) return
  try {
    parse({ bytes: data.bytes, warnings: data.warnings })
  } catch (error) {
    post({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
