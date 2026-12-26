import { Box3, Frustum, Matrix4, Raycaster, Triangle, Vector2, Vector3, type Camera } from 'three'
import type { WorkerLayer, WorkerLoadedMessage } from './types'

export interface Snap {
  point: Vector3
  kind: '端点' | '中点' | '边上' | '面上' | '平面'
}

interface Batch {
  layer: string
  data: Float32Array
  stride: 6 | 9
  boxes: Float32Array
  // Indexed instances reuse their original mesh buffers; only bounds/matrices are per instance.
  indices?: Uint32Array
  matrix?: Matrix4
  bounds?: Box3
}

const pointCount = (batch: Batch): number => batch.indices ? batch.indices.length * 3 : batch.data.length
function vertex(batch: Batch, scalarOffset: number, out: Vector3): Vector3 {
  out.fromArray(batch.data, batch.indices ? batch.indices[scalarOffset / 3] * 3 : scalarOffset)
  return batch.matrix ? out.applyMatrix4(batch.matrix) : out
}

const GROUP_SIZE = 96
const RADIUS = 9
const EDGE_RADIUS = 5
const MIN_MESH_EDGE_PX = 6
const MAX_DEPTH_CHECKS = 16

/** 复用渲染坐标。仅首次启用时建立连续小批次包围盒，不复制网格或按三角形分配对象。 */
export function indexGeometry(layers: WorkerLayer[], instanced?: WorkerLoadedMessage['instanced']): Batch[] {
  const batches: Batch[] = []
  const box = new Box3()
  const point = new Vector3()
  function add(layer: string, data: Float32Array | undefined, stride: 6 | 9): void {
    if (!data?.length) return
    const step = stride * GROUP_SIZE
    const boxes = new Float32Array(Math.ceil(data.length / step) * 6)
    for (let i = 0, k = 0; i < data.length; i += step, k += 6) {
      box.makeEmpty()
      const end = Math.min(data.length, i + step)
      for (let j = i; j < end; j += 3) box.expandByPoint(point.fromArray(data, j))
      box.min.toArray(boxes, k)
      box.max.toArray(boxes, k + 3)
    }
    batches.push({ layer, data, stride, boxes })
  }
  for (const layer of layers) {
    const key = layer.id ?? layer.name
    add(key, layer.segments, 6)
    if (layer.parts?.length) {
      for (const part of layer.parts) add(key, part.triangles, 9)
    } else add(key, layer.triangles, 9)
  }
  if (instanced) {
    const indexed = new Map<number, Float32Array>()
    for (const batch of instanced.batches) {
      const mesh = instanced.meshes[batch.meshIndex]
      if (!mesh?.indices.length) continue
      let localBoxes = indexed.get(batch.meshIndex)
      const step = GROUP_SIZE * 9
      if (!localBoxes) {
        const len = mesh.indices.length * 3
        localBoxes = new Float32Array(Math.ceil(len / step) * 6)
        for (let i = 0, k = 0; i < len; i += step, k += 6) {
          box.makeEmpty()
          for (let j = i; j < Math.min(len, i + step); j += 3) {
            box.expandByPoint(point.fromArray(mesh.positions, mesh.indices[j / 3] * 3))
          }
          box.min.toArray(localBoxes, k)
          box.max.toArray(localBoxes, k + 3)
        }
        indexed.set(batch.meshIndex, localBoxes)
      }
      for (let index = 0; index + 15 < batch.matrices.length; index += 16) {
        const matrix = new Matrix4().fromArray(batch.matrices, index)
        const bounds = new Box3()
        const boxes = new Float32Array(localBoxes.length)
        for (let k = 0; k < boxes.length; k += 6) {
          box.min.fromArray(localBoxes, k)
          box.max.fromArray(localBoxes, k + 3)
          box.applyMatrix4(matrix)
          box.min.toArray(boxes, k)
          box.max.toArray(boxes, k + 3)
          bounds.union(box)
        }
        batches.push({ layer: batch.layerKey, data: mesh.positions, indices: mesh.indices, matrix, bounds, stride: 9, boxes })
      }
    }
  }
  return batches
}

interface Candidate extends Snap {
  distance: number
  depth: number
  priority: number
}

export function snapAt(
  batches: Batch[], hidden: Set<string>, camera: Camera, planar: boolean,
  width: number, height: number, x: number, y: number
): Snap | null {
  const ndc = new Vector2(2 * x / width - 1, 1 - 2 * y / height)
  const caster = new Raycaster()
  caster.setFromCamera(ndc, camera)
  const ray = caster.ray
  const projection = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  // 像素容差形成一个窄视锥，缩放和透视变化均不影响捕捉手感。
  const sx = width / (2 * RADIUS)
  const sy = height / (2 * RADIUS)
  const crop = new Matrix4().makeScale(sx, sy, 1).setPosition(-ndc.x * sx, -ndc.y * sy, 0)
  const frustum = new Frustum().setFromProjectionMatrix(crop.multiply(projection))
  const candidates: Candidate[] = []
  const faces: { batch: Batch; groups: number[] }[] = []
  const edges = new Map<string, { normal: Vector3; points: Candidate[] }>()
  const projected = new Vector3()
  const middle = new Vector3()
  const nearest = new Vector3()
  const pa = new Vector3()
  const pb = new Vector3()
  const normal = new Vector3()

  function offer(point: Vector3, kind: Candidate['kind'], priority: number, target = candidates): void {
    projected.copy(point).applyMatrix4(projection)
    if (Math.abs(projected.z) > 1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) return
    const dx = (projected.x - ndc.x) * width / 2
    const dy = (projected.y - ndc.y) * height / 2
    const distance = dx * dx + dy * dy
    if (!Number.isFinite(distance) || distance > (priority === 2 ? EDGE_RADIUS ** 2 : RADIUS ** 2)) return
    target.push({ point: point.clone(), kind, priority, distance, depth: projected.z })
  }

  function edge(a: Vector3, b: Vector3, mesh: boolean): void {
    pa.copy(a).applyMatrix4(projection)
    pb.copy(b).applyMatrix4(projection)
    const ax = (pa.x - ndc.x) * width / 2
    const ay = (pa.y - ndc.y) * height / 2
    const dx = (pb.x - pa.x) * width / 2
    const dy = (pb.y - pa.y) * height / 2
    const len2 = dx * dx + dy * dy
    // 全景下不吸附难以分辨的碎网格，放大后恢复，面上取点仍保留。
    if (mesh && len2 < MIN_MESH_EDGE_PX ** 2) return
    const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0
    const distance = (ax + dx * t) ** 2 + (ay + dy * t) ** 2
    if (distance > RADIUS * RADIUS && Math.abs(pa.z) <= 1 && Math.abs(pb.z) <= 1) return

    let target = candidates
    if (mesh) {
      // 两个共面三角形的公共边是剖分线，不应出现虚假的边、中点或内部顶点。
      const from = a.toArray().join(',')
      const to = b.toArray().join(',')
      const key = from < to ? from + '/' + to : to + '/' + from
      const previous = edges.get(key)
      if (previous) {
        if (Math.abs(previous.normal.dot(normal)) > 0.99999) previous.points.length = 0
        return
      }
      target = []
      edges.set(key, { normal: normal.clone(), points: target })
    }
    offer(a, '端点', 0, target)
    offer(b, '端点', 0, target)
    if (len2 < 1e-8) return
    offer(middle.lerpVectors(a, b, 0.5), '中点', 1, target)
    // 屏幕上的线性插值不等于透视下的世界坐标插值，按齐次 w 还原。
    const m = projection.elements
    const wa = m[3] * a.x + m[7] * a.y + m[11] * a.z + m[15]
    const wb = m[3] * b.x + m[7] * b.y + m[11] * b.z + m[15]
    const u = t * wa / ((1 - t) * wb + t * wa)
    if (u > 0 && u < 1) offer(nearest.lerpVectors(a, b, u), '边上', 2, target)
  }

  const box = new Box3()
  const a = new Vector3()
  const b = new Vector3()
  const c = new Vector3()
  for (const batch of batches) {
    const { layer, stride, boxes, bounds } = batch
    if (hidden.has(layer) || (bounds && !frustum.intersectsBox(bounds))) continue
    const groups: number[] = []
    for (let k = 0, i = 0; k < boxes.length; k += 6, i += stride * GROUP_SIZE) {
      box.min.fromArray(boxes, k)
      box.max.fromArray(boxes, k + 3)
      if (!frustum.intersectsBox(box)) continue
      if (stride === 9 && !planar) groups.push(k)
      const end = Math.min(pointCount(batch), i + stride * GROUP_SIZE)
      for (let j = i; j < end; j += stride) {
        vertex(batch, j, a)
        vertex(batch, j + 3, b)
        box.set(a, a).expandByPoint(b)
        if (stride === 9) box.expandByPoint(vertex(batch, j + 6, c))
        if (!frustum.intersectsBox(box)) continue
        if (stride === 6) {
          edge(a, b, false)
        } else {
          Triangle.getNormal(a, b, c, normal)
          edge(a, b, true)
          edge(b, c, true)
          edge(c, a, true)
        }
      }
    }
    if (groups.length) faces.push({ batch, groups })
  }
  for (const entry of edges.values()) candidates.push(...entry.points)
  // 点优先于边，端点和中点的容差圈相交时选更近的点。
  candidates.sort((a, b) => Number(a.priority === 2) - Number(b.priority === 2) ||
    a.distance - b.distance || a.depth - b.depth || a.priority - b.priority)

  const hit = new Vector3()
  const front = new Vector3()
  function visibleSurface(before?: number): Vector3 | null {
    let depth = Infinity
    for (const { batch, groups } of faces) {
      const { boxes } = batch
      for (const k of groups) {
        box.min.fromArray(boxes, k)
        box.max.fromArray(boxes, k + 3)
        if (!ray.intersectsBox(box)) continue
        const start = k / 6 * GROUP_SIZE * 9
        const end = Math.min(pointCount(batch), start + GROUP_SIZE * 9)
        for (let i = start; i < end; i += 9) {
          vertex(batch, i, a)
          vertex(batch, i + 3, b)
          vertex(batch, i + 6, c)
          if (!ray.intersectTriangle(a, b, c, false, hit)) continue
          const z = projected.copy(hit).applyMatrix4(projection).z
          if (Math.abs(z) > 1) continue
          if (before !== undefined) {
            if (ray.origin.distanceTo(hit) < before) return hit
          } else if (z < depth) {
            depth = z
            front.copy(hit)
          }
        }
      }
    }
    return depth < Infinity ? front : null
  }

  // 每个候选点都按自己的屏幕位置验深，不能用光标处的深度判断轮廓外的角点。
  const sample = new Vector2()
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const { point, kind } = candidate
    if (planar) return { point: point.setZ(0), kind }
    const key = point.toArray().join(',')
    if (seen.has(key)) continue
    if (seen.size >= MAX_DEPTH_CHECKS) break
    seen.add(key)
    projected.copy(point).applyMatrix4(projection)
    caster.setFromCamera(sample.set(projected.x, projected.y), camera)
    if (!visibleSurface(ray.origin.distanceTo(point) * (1 - 1e-7))) {
      return { point, kind }
    }
  }
  if (planar) return { kind: '平面', point: new Vector3(ndc.x, ndc.y, 0).unproject(camera).setZ(0) }
  caster.setFromCamera(ndc, camera)
  const point = visibleSurface()
  return point ? { kind: '面上', point } : null
}
