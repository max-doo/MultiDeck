export type Vec3 = [number, number, number]

/** 同一图层内按材质拆分的网格片段（3DM 的材质颜色/粗糙度/透明度各不同）。 */
export interface WorkerMeshPart {
  color: Vec3
  /** 无材质时随明暗背景自适应（纯黑/纯白图层）。 */
  adaptive?: boolean
  roughness?: number
  metalness?: number
  opacity?: number
  triangles: Float32Array
}

export interface WorkerLayer {
  /** 唯一图层键（同名子图层场景必填，避免渲染侧按 name 互相覆盖）。 */
  id?: string
  name: string
  color: Vec3
  /** ACI 7 等随明暗背景自适应的图层。 */
  adaptive?: boolean
  /** 文件内默认隐藏态（初始化时隐藏且不纳入默认取景包围盒）。 */
  defaultHidden?: boolean
  segments?: Float32Array
  triangles?: Float32Array
  parts?: WorkerMeshPart[]
}

export interface WorkerText {
  text: string
  x: number
  y: number
  z: number
  height: number
  layer?: string
}

export interface WorkerStats {
  entities: number
  triangles: number
  segments: number
  texts: number
  ignored: number
}

export interface WorkerCapabilities {
  twoD: boolean
  threeD: boolean
  texts: boolean
}

export interface WorkerInstancedGroup {
  start: number
  count: number
  materialIndex: number
}

export interface WorkerInstancedMeshDef {
  positions: Float32Array
  indices: Uint32Array
  groups: WorkerInstancedGroup[]
  bbox: [number, number, number, number, number, number]
}

export interface WorkerInstancedMaterialDef {
  color: [number, number, number]
  opacity: number
  adaptive: boolean
}

export interface WorkerInstancedBatch {
  meshIndex: number
  /** 对应 payload.layers 中该批实例所属的图层键（id ?? name）。 */
  layerKey: string
  /** 每 16 个 float 为一个列主序 4x4 世界矩阵。 */
  matrices: Float32Array
}

export interface WorkerLoadedMessage {
  type: 'loaded'
  /** 渲染坐标对应的长度单位，未声明时按模型单位显示。 */
  lengthUnit?: string
  layers: WorkerLayer[]
  texts: WorkerText[]
  bounds: [number, number, number, number, number, number] | null
  /** 可选拾取盒：每 6 个 float 为中心对象 AABB [minX,minY,minZ,maxX,maxY,maxZ]。 */
  picks?: Float32Array
  /** 每个拾取盒对应的 layers[] 索引；0xFFFF 表示未归属或跨多图层。 */
  pickLayers?: Uint16Array
  stats: WorkerStats
  warnings: string[]
  capabilities: WorkerCapabilities
  thumbnailOnly?: boolean
  /** 可选：共享网格 + 多实例复用（如 Blender 模型），由 shell 直接构建 InstancedMesh。 */
  instanced?: {
    meshes: WorkerInstancedMeshDef[]
    materials: WorkerInstancedMaterialDef[]
    batches: WorkerInstancedBatch[]
  }
}

export interface WorkerProgressMessage {
  type: 'progress'
  message: string
  percent?: number
}

export interface WorkerThumbnailMessage {
  type: 'thumbnail'
  mimeType: 'image/png' | 'image/jpeg'
  data: ArrayBuffer
}

export interface WorkerErrorMessage {
  type: 'error'
  message: string
  code?: string
}

export type WorkerOutboundMessage =
  | WorkerLoadedMessage
  | WorkerProgressMessage
  | WorkerThumbnailMessage
  | WorkerErrorMessage

export interface WorkerParseRequest {
  type: 'parse'
  bytes: ArrayBuffer
  theme: 'light' | 'dark'
  fileName: string
}

export interface PreviewBridge {
  onHostMessage: (callback: (payload: unknown) => void) => void
  sendToHost: (payload: unknown) => void
}

declare global {
  interface Window {
    __previewBridge?: PreviewBridge
  }
}
