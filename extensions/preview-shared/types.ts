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
  name: string
  color: Vec3
  /** ACI 7 等随明暗背景自适应的图层。 */
  adaptive?: boolean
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

export interface WorkerLoadedMessage {
  type: 'loaded'
  layers: WorkerLayer[]
  texts: WorkerText[]
  bounds: [number, number, number, number, number, number] | null
  /** 可选拾取盒：每 6 个 float 为中心对象 AABB [minX,minY,minZ,maxX,maxY,maxZ]。 */
  picks?: Float32Array
  stats: WorkerStats
  warnings: string[]
  capabilities: WorkerCapabilities
  thumbnailOnly?: boolean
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
