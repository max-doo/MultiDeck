import DxfParser from 'dxf-parser'
import {
  PREVIEW_INSERT_INSTANCE_LIMIT,
  aciToRgb,
  canExpandInsert,
  clampWarnings,
  createBoundsAccumulator,
  filterFaceVertices,
  isUsableCoordinate
} from '../../../src/shared/utils/previewExtGeometry'

type Mat4 = number[]
type Vec3Tuple = [number, number, number]

interface LayerBucket {
  name: string
  color: Vec3Tuple
  adaptive: boolean
  segments: number[]
  triangles: number[]
}

interface TextEntry {
  text: string
  x: number
  y: number
  z: number
  height: number
  layer?: string
}

interface ParseContext {
  dxf: any
  theme: 'light' | 'dark'
  dark: boolean
  buckets: Map<string, LayerBucket>
  layerInfo: Map<string, { colorIndex: number; visible: boolean }>
  texts: TextEntry[]
  warnings: string[]
  bounds: ReturnType<typeof createBoundsAccumulator>
  stats: { entities: number; triangles: number; segments: number; texts: number; ignored: number }
  instances: number
  unsupported3d: number
  unsupported2d: number
  textLimitWarned: boolean
  insertLimitWarned: boolean
  depthLimitWarned: boolean
  maxEntities: number
}

const MAX_TEXTS = 500
const MAX_ENTITIES = 400_000
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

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

function transformPoint(m: Mat4, x: number, y: number, z = 0): Vec3Tuple {
  return [
    m[0] * x + m[1] * y + m[2] * z + m[3],
    m[4] * x + m[5] * y + m[6] * z + m[7],
    m[8] * x + m[9] * y + m[10] * z + m[11]
  ]
}

function insertMatrix(
  position: { x?: number; y?: number; z?: number } | undefined,
  rotationDeg: number | undefined,
  xScale: number | undefined,
  yScale: number | undefined,
  zScale: number | undefined
): Mat4 {
  const px = isUsableCoordinate(position?.x) ? position!.x! : 0
  const py = isUsableCoordinate(position?.y) ? position!.y! : 0
  const pz = isUsableCoordinate(position?.z) ? position!.z! : 0
  const angle = ((Number.isFinite(rotationDeg) ? (rotationDeg as number) : 0) * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const sx = Number.isFinite(xScale) && xScale !== undefined ? (xScale as number) : 1
  const sy = Number.isFinite(yScale) && yScale !== undefined ? (yScale as number) : 1
  const sz = Number.isFinite(zScale) && zScale !== undefined ? (zScale as number) : 1
  return [
    cos * sx, -sin * sy, 0, px,
    sin * sx, cos * sy, 0, py,
    0, 0, sz, pz,
    0, 0, 0, 1
  ]
}

function layerColor(ctx: ParseContext, name: string): { color: Vec3Tuple; adaptive: boolean } {
  const info = ctx.layerInfo.get(name)
  const index = info?.colorIndex && info.colorIndex > 0 && info.colorIndex < 256 ? info.colorIndex : 7
  return { color: aciToRgb(index, ctx.dark), adaptive: index === 7 }
}

function entityColor(
  ctx: ParseContext,
  entity: any,
  layerName: string
): { color: Vec3Tuple; adaptive: boolean } {
  const idx = entity?.colorIndex
  if (typeof idx === 'number' && idx > 0 && idx < 256) {
    return { color: aciToRgb(idx, ctx.dark), adaptive: idx === 7 }
  }
  return layerColor(ctx, layerName)
}

function bucketFor(ctx: ParseContext, layerName: string, entity?: any): LayerBucket {
  const name = typeof layerName === 'string' && layerName ? layerName : '0'
  let bucket = ctx.buckets.get(name)
  if (!bucket) {
    const { color, adaptive } = entity ? entityColor(ctx, entity, name) : layerColor(ctx, name)
    bucket = { name, color, adaptive, segments: [], triangles: [] }
    ctx.buckets.set(name, bucket)
  } else if (entity) {
    const { color, adaptive } = entityColor(ctx, entity, name)
    if (adaptive || !bucket.adaptive) {
      bucket.color = color
      bucket.adaptive = bucket.adaptive && adaptive
    }
  }
  return bucket
}

function pushSegment(ctx: ParseContext, bucket: LayerBucket, m: Mat4, a: Vec3Tuple, b: Vec3Tuple): void {
  const p1 = transformPoint(m, a[0], a[1], a[2])
  const p2 = transformPoint(m, b[0], b[1], b[2])
  if (![...p1, ...p2].every((value) => isUsableCoordinate(value))) return
  bucket.segments.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2])
  ctx.bounds.include(p1[0], p1[1], p1[2])
  ctx.bounds.include(p2[0], p2[1], p2[2])
  ctx.stats.segments += 1
}

function pushTriangle(ctx: ParseContext, bucket: LayerBucket, m: Mat4, a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple): void {
  const p1 = transformPoint(m, a[0], a[1], a[2])
  const p2 = transformPoint(m, b[0], b[1], b[2])
  const p3 = transformPoint(m, c[0], c[1], c[2])
  if (![...p1, ...p2, ...p3].every((value) => isUsableCoordinate(value))) return
  bucket.triangles.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2])
  ctx.bounds.include(p1[0], p1[1], p1[2])
  ctx.bounds.include(p2[0], p2[1], p2[2])
  ctx.bounds.include(p3[0], p3[1], p3[2])
  ctx.stats.triangles += 1
}

function pushPolyline(ctx: ParseContext, bucket: LayerBucket, m: Mat4, points: Vec3Tuple[], closed: boolean): void {
  for (let i = 0; i + 1 < points.length; i += 1) pushSegment(ctx, bucket, m, points[i], points[i + 1])
  if (closed && points.length > 2) pushSegment(ctx, bucket, m, points[points.length - 1], points[0])
}

function toPoint(value: any, fallbackZ = 0): Vec3Tuple | null {
  if (!value || typeof value !== 'object') return null
  const x = value.x
  const y = value.y
  const z = value.z
  if (!isUsableCoordinate(x) || !isUsableCoordinate(y)) return null
  return [x, y, isUsableCoordinate(z) ? z : fallbackZ]
}

function circlePoints(cx: number, cy: number, cz: number, radius: number, start: number, end: number, segments: number): Vec3Tuple[] {
  const points: Vec3Tuple[] = []
  for (let i = 0; i <= segments; i += 1) {
    const t = start + ((end - start) * i) / segments
    points.push([cx + Math.cos(t) * radius, cy + Math.sin(t) * radius, cz])
  }
  return points
}

function bulgeArc(p1: Vec3Tuple, p2: Vec3Tuple, bulge: number): Vec3Tuple[] {
  const dx = p2[0] - p1[0]
  const dy = p2[1] - p1[1]
  const chord = Math.hypot(dx, dy)
  if (chord < 1e-12 || !Number.isFinite(bulge) || bulge === 0) return []
  const theta = 4 * Math.atan(bulge)
  const tanHalf = Math.tan(theta / 2)
  if (!Number.isFinite(tanHalf) || Math.abs(tanHalf) < 1e-12) return []
  const mx = (p1[0] + p2[0]) / 2
  const my = (p1[1] + p2[1]) / 2
  const lx = -dy / chord
  const ly = dx / chord
  const d = chord / 2 / tanHalf
  const cx = mx + lx * d
  const cy = my + ly * d
  const r = Math.hypot(p1[0] - cx, p1[1] - cy)
  const start = Math.atan2(p1[1] - cy, p1[0] - cx)
  const steps = Math.max(4, Math.min(48, Math.ceil(Math.abs(theta) / (Math.PI / 18))))
  const out: Vec3Tuple[] = []
  for (let i = 1; i < steps; i += 1) {
    const t = start + (theta * i) / steps
    out.push([cx + Math.cos(t) * r, cy + Math.sin(t) * r, p1[2] + ((p2[2] - p1[2]) * i) / steps])
  }
  return out
}

function cleanMtext(raw: string): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;]*;/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
}

function addText(ctx: ParseContext, entity: any, m: Mat4, layerName: string, text: string, position: any, height: number): void {
  const content = typeof text === 'string' ? text.trim().slice(0, 160) : ''
  if (!content) return
  if (ctx.texts.length >= MAX_TEXTS) {
    if (!ctx.textLimitWarned) {
      ctx.textLimitWarned = true
      ctx.warnings.push('文字标注数量超过 500 条，已省略超出部分')
    }
    return
  }
  const point = toPoint(position, 0)
  if (!point) return
  const transformed = transformPoint(m, point[0], point[1], point[2])
  if (!transformed.every((value) => isUsableCoordinate(value))) return
  ctx.texts.push({
    text: content,
    x: transformed[0],
    y: transformed[1],
    z: transformed[2],
    height: Number.isFinite(height) && height > 0 ? height : 0,
    layer: layerName
  })
  ctx.stats.texts += 1
  ctx.bounds.include(transformed[0], transformed[1], transformed[2])
}

function processEntity(ctx: ParseContext, entity: any, inheritedLayer: string, m: Mat4, depth: number): void {
  if (!entity || typeof entity !== 'object') return
  if (ctx.stats.entities >= ctx.maxEntities) {
    if (!ctx.insertLimitWarned) {
      ctx.insertLimitWarned = true
      ctx.warnings.push('实体数量超过上限，超出部分已省略')
    }
    return
  }
  ctx.stats.entities += 1
  const type = typeof entity.type === 'string' ? entity.type.toUpperCase() : ''
  let layerName = typeof entity.layer === 'string' && entity.layer ? entity.layer : '0'
  if (layerName === '0' && inheritedLayer) layerName = inheritedLayer
  const bucket = () => bucketFor(ctx, layerName, entity)

  switch (type) {
    case 'LINE': {
      const vertices = Array.isArray(entity.vertices) ? entity.vertices : []
      const a = toPoint(vertices[0])
      const b = toPoint(vertices[1])
      if (a && b) pushSegment(ctx, bucket(), m, a, b)
      return
    }
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      const vertices: any[] = Array.isArray(entity.vertices) ? entity.vertices : []
      const points: Vec3Tuple[] = []
      for (let i = 0; i < vertices.length; i += 1) {
        const vertex = vertices[i]
        const point = toPoint(vertex, 0)
        if (!point) continue
        points.push(point)
        const bulge = typeof vertex.bulge === 'number' ? vertex.bulge : 0
        const nextPoint = toPoint(vertices[i + 1], 0)
        if (bulge !== 0 && nextPoint) {
          for (const arcPoint of bulgeArc(point, nextPoint, bulge)) points.push(arcPoint)
        }
      }
      const closed = entity.shape === true || entity.closed === true
      pushPolyline(ctx, bucket(), m, points, closed)
      return
    }
    case 'CIRCLE': {
      const center = toPoint(entity.center)
      const r = entity.radius
      if (!center || !isUsableCoordinate(r) || r <= 0) return
      const points = circlePoints(center[0], center[1], center[2], r, 0, Math.PI * 2, 48)
      pushPolyline(ctx, bucket(), m, points, false)
      return
    }
    case 'ARC': {
      const center = toPoint(entity.center)
      const r = entity.radius
      if (!center || !isUsableCoordinate(r) || r <= 0) return
      let start = Number.isFinite(entity.startAngle) ? entity.startAngle : 0
      let end = Number.isFinite(entity.endAngle) ? entity.endAngle : Math.PI * 2
      if (end <= start) end += Math.PI * 2
      const points = circlePoints(center[0], center[1], center[2], r, start, end, 32)
      pushPolyline(ctx, bucket(), m, points, false)
      return
    }
    case 'ELLIPSE': {
      const center = toPoint(entity.center)
      const major = toPoint(entity.majorAxisEndPoint, 0)
      if (!center || !major) return
      const ratio = Number.isFinite(entity.axisRatio) ? entity.axisRatio : 1
      let start = Number.isFinite(entity.startAngle) ? entity.startAngle : 0
      let end = Number.isFinite(entity.endAngle) ? entity.endAngle : Math.PI * 2
      if (end <= start) end += Math.PI * 2
      const points: Vec3Tuple[] = []
      const steps = 48
      for (let i = 0; i <= steps; i += 1) {
        const t = start + ((end - start) * i) / steps
        const x = center[0] + major[0] * Math.cos(t) - major[1] * ratio * Math.sin(t)
        const y = center[1] + major[1] * Math.cos(t) + major[0] * ratio * Math.sin(t)
        const z = center[2] + major[2] * Math.cos(t)
        points.push([x, y, z])
      }
      pushPolyline(ctx, bucket(), m, points, false)
      return
    }
    case 'SPLINE': {
      const raw = Array.isArray(entity.fitPoints) && entity.fitPoints.length > 1 ? entity.fitPoints : entity.controlPoints
      const points: Vec3Tuple[] = []
      if (Array.isArray(raw)) {
        for (const item of raw) {
          const point = toPoint(item)
          if (point) points.push(point)
        }
      }
      if (points.length > 1) pushPolyline(ctx, bucket(), m, points, entity.closed === true)
      return
    }
    case '3DFACE':
    case 'SOLID': {
      const raw = type === '3DFACE' ? entity.vertices : entity.points
      const points = filterFaceVertices(raw)
      if (points.length >= 3) {
        pushTriangle(ctx, bucket(), m, points[0], points[1], points[2])
        if (points.length >= 4) pushTriangle(ctx, bucket(), m, points[0], points[2], points[3])
      }
      return
    }
    case 'INSERT': {
      const blocks = ctx.dxf?.blocks
      const blockName = typeof entity.name === 'string' ? entity.name : ''
      const block = blocks && typeof blocks === 'object'
        ? blocks[blockName] ?? blocks[blockName.toUpperCase()] ?? blocks[blockName.toLowerCase()]
        : null
      const blockEntities: any[] = Array.isArray(block?.entities) ? block.entities : []
      const local = insertMatrix(entity.position, entity.rotation, entity.xScale, entity.yScale, entity.zScale)
      const nextMatrix = multiply(m, local)
      if (!canExpandInsert({ depth, instances: ctx.instances }, { depth: 16, instances: PREVIEW_INSERT_INSTANCE_LIMIT })) {
        if (depth >= 16) {
          if (!ctx.depthLimitWarned) {
            ctx.depthLimitWarned = true
            ctx.warnings.push('块引用嵌套超过 16 层，超出部分已截断')
          }
        } else if (!ctx.insertLimitWarned) {
          ctx.insertLimitWarned = true
          ctx.warnings.push('块引用实例超过 10 万，超出部分已截断')
        }
        return
      }
      ctx.instances += 1
      for (const child of blockEntities) processEntity(ctx, child, layerName, nextMatrix, depth + 1)
      return
    }
    case 'TEXT': {
      addText(ctx, entity, m, layerName, entity.text, entity.startPoint ?? entity.endPoint, entity.textHeight ?? 0)
      return
    }
    case 'MTEXT': {
      addText(ctx, entity, m, layerName, cleanMtext(entity.text), entity.position, entity.height ?? 0)
      return
    }
    case 'ATTRIB':
    case 'ATTDEF': {
      if (type === 'ATTRIB') {
        addText(ctx, entity, m, layerName, entity.text, entity.startPoint ?? entity.position, entity.textHeight ?? 0)
      }
      return
    }
    case 'HATCH':
    case 'DIMENSION': {
      ctx.unsupported2d += 1
      return
    }
    case '3DSOLID':
    case 'MESH':
    case 'REGION':
    case 'BODY':
    case 'SURFACE': {
      ctx.unsupported3d += 1
      return
    }
    case 'POINT': {
      const point = toPoint(entity.position)
      if (point) {
        ctx.bounds.include(point[0], point[1], point[2])
        const transformed = transformPoint(m, point[0], point[1], point[2])
        const bucketEntry = bucket()
        const marker = Math.max(0.01, Math.abs(point[0]) * 0.0001 + 0.01)
        pushSegment(ctx, bucketEntry, m, [transformed[0] - marker, transformed[1], transformed[2]], [transformed[0] + marker, transformed[1], transformed[2]])
        pushSegment(ctx, bucketEntry, m, [transformed[0], transformed[1] - marker, transformed[2]], [transformed[0], transformed[1] + marker, transformed[2]])
      }
      return
    }
    default: {
      ctx.stats.ignored += 1
      return
    }
  }
}

function decodeText(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 24))
  if (head.includes('AutoCAD Binary DXF')) {
    throw new Error('暂不支持二进制 DXF 文件，请另存为 ASCII DXF 后再试')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('gbk').decode(bytes)
  }
}

function parse(payload: { bytes: ArrayBuffer; theme: 'light' | 'dark' }): void {
  const post = (message: unknown): void => {
    ;(self as unknown as { postMessage: (message: unknown) => void }).postMessage(message)
  }
  const bytes = new Uint8Array(payload.bytes)
  const text = decodeText(bytes)
  const lines = text.split(/\r?\n/)
  if (lines.length > 6_000_000) throw new Error('DXF 文件行数过多，已停止解析')
  if (text.length > 64 * 1024 * 1024) throw new Error('DXF 文本超过 64 MB，已停止解析')
  post({ type: 'progress', message: '正在解析 DXF 结构…' })
  let dxf: any
  try {
    dxf = new DxfParser().parseSync(text)
  } catch (error) {
    throw new Error(`DXF 解析失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!dxf) throw new Error('DXF 解析结果为空')

  const layerInfo = new Map<string, { colorIndex: number; visible: boolean }>()
  const layers = dxf.tables?.layer?.layers
  if (layers && typeof layers === 'object') {
    for (const [name, layer] of Object.entries<any>(layers)) {
      const colorIndex = typeof layer?.colorIndex === 'number' ? layer.colorIndex : 7
      layerInfo.set(name, { colorIndex, visible: layer?.visible !== false && layer?.frozen !== true })
    }
  }

  const ctx: ParseContext = {
    dxf,
    theme: payload.theme,
    dark: payload.theme !== 'light',
    buckets: new Map(),
    layerInfo,
    texts: [],
    warnings: [],
    bounds: createBoundsAccumulator(),
    stats: { entities: 0, triangles: 0, segments: 0, texts: 0, ignored: 0 },
    instances: 0,
    unsupported3d: 0,
    unsupported2d: 0,
    textLimitWarned: false,
    insertLimitWarned: false,
    depthLimitWarned: false,
    maxEntities: MAX_ENTITIES
  }

  const entities: any[] = Array.isArray(dxf.entities) ? dxf.entities : []
  const totalEntities = entities.length
  let lastPercent = -1
  post({ type: 'progress', message: '正在解析 DXF 图元…', percent: 0 })
  for (let index = 0; index < totalEntities; index += 1) {
    processEntity(ctx, entities[index], '', IDENTITY, 0)
    const percent = Math.min(100, Math.floor(((index + 1) / Math.max(1, totalEntities)) * 100))
    if (percent !== lastPercent) {
      lastPercent = percent
      post({ type: 'progress', message: '正在解析 DXF 图元…', percent })
    }
  }

  if (ctx.unsupported2d > 0) ctx.warnings.push(`已跳过 ${ctx.unsupported2d} 个暂不支持的标注/填充实体（HATCH/DIMENSION）`)
  if (ctx.unsupported3d > 0) ctx.warnings.push('部分三维实体未展开，仅显示线框与可解析面片')
  if (ctx.stats.entities === 0) ctx.warnings.push('文件中没有可显示的图元')

  // 测绘图常带很大的绝对坐标，先用双精度平移，再存入渲染与捕捉共用的 Float32。
  const bounds = ctx.bounds.result()
  const origin = bounds ? bounds.min.map((v, i) => (v + bounds.max[i]) / 2) : [0, 0, 0]
  const local = (values: number[]): Float32Array =>
    Float32Array.from(values, (v, index) => v - origin[index % 3])
  for (const text of ctx.texts) {
    text.x -= origin[0]
    text.y -= origin[1]
    text.z -= origin[2]
  }
  const outputLayers = [...ctx.buckets.values()].map((bucket) => ({
    name: bucket.name,
    color: bucket.color,
    adaptive: bucket.adaptive,
    segments: local(bucket.segments),
    triangles: local(bucket.triangles)
  }))
  const transfer: Transferable[] = []
  for (const layer of outputLayers) {
    if (layer.segments.byteLength > 0) transfer.push(layer.segments.buffer)
    if (layer.triangles.byteLength > 0) transfer.push(layer.triangles.buffer)
  }
  const message = {
    type: 'loaded',
    lengthUnit: [
      undefined, 'in', 'ft', 'mi', 'mm', 'cm', 'm', 'km', 'μin', 'mil', 'yd', 'Å', 'nm',
      'μm', 'dm', 'dam', 'hm', 'Gm', 'au', 'ly', 'pc', 'ft (US)', 'in (US)', 'yd (US)', 'mi (US)'
    ][Number(dxf.header?.$INSUNITS)],
    layers: outputLayers.map((layer) => ({ ...layer, color: layer.color.map((value) => Math.round(value)) })),
    texts: ctx.texts,
    bounds: bounds ? [...bounds.min, ...bounds.max].map((v, i) => v - origin[i % 3]) : null,
    stats: ctx.stats,
    warnings: clampWarnings(ctx.warnings),
    capabilities: { twoD: true, threeD: true, texts: true }
  }
  ;(self as unknown as { postMessage: (message: unknown, transfer?: Transferable[]) => void }).postMessage(message, transfer)
}

self.onmessage = (event: MessageEvent) => {
  const data = event.data
  if (!data || data.type !== 'parse') return
  try {
    parse(data)
  } catch (error) {
    ;(self as unknown as { postMessage: (message: unknown) => void }).postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error)
    })
  }
}
