/**
 * MultiDeck 无限画布（.canvas）共享类型契约
 * 基础结构遵循 JSON Canvas 1.0；扩展统一挂在 multideck (version: 3)。
 * 一期开放 text 模态，同时在 Schema 中预留 image/video 与 inputs[].role 槽位。
 */

export const MULTIDECK_CANVAS_VERSION = 3
export const CANVAS_MAX_BYTES = 5 * 1024 * 1024
export const CANVAS_ASSET_MAX_BYTES = 20 * 1024 * 1024
export const CANVAS_RESOURCES_DIR = '画布资源'
export const CANVAS_OUTPUT_DIR = '画布输出'

export type CanvasSide = 'top' | 'right' | 'bottom' | 'left'
export type CanvasEnd = 'none' | 'arrow'
export type CanvasLineStyle = 'dashed' | 'solid' | 'dotted'
export type CanvasColor = '1' | '2' | '3' | '4' | '5' | '6' | string

export type CanvasAiModality = 'text' | 'image' | 'video'

export type CanvasInputRole =
  | 'context'
  | 'prompt'
  | 'ref_image'
  | 'style_ref'
  | 'first_frame'
  | 'last_frame'
  | 'video'
  | 'audio'

export type CanvasAiOutputMode = 'text' | 'file' | 'map' | 'image' | 'video'

export type CanvasAiTarget =
  | { kind: 'api'; providerId: string; modelId: string; label?: string }
  | { kind: 'web'; platformId: string; label?: string }

export interface CanvasAiInputRef {
  id: string
  nodeId: string
  role?: CanvasInputRole
  scope?: string
  digest?: string
}

export interface CanvasAiConfig {
  target: CanvasAiTarget
  prompt: string
  output: CanvasAiOutputMode
  inputs: CanvasAiInputRef[]
  /** 文件 / 导图输出目标目录（工作区相对路径，'' 表示根目录；缺省用默认目录） */
  outputDir?: string
  options?: Record<string, unknown>
}

export interface CanvasAiVersion extends CanvasAiConfig {
  versionId: string
  text?: string
  file?: string
  createdAt?: number
}

export interface CanvasExcerptSource {
  type: 'file' | 'web-ai' | 'browser' | 'session'
  path?: string
  platform?: string
  url?: string
  capturedAt?: string
  title?: string
}

export interface CanvasAiNodeMultideck {
  kind: 'ai-node'
  modality: CanvasAiModality
  current: CanvasAiVersion | null
  draft: CanvasAiConfig | null
  history: CanvasAiVersion[]
  editing?: boolean
  tweakOpen?: boolean
  error?: string
}

export interface CanvasExcerptMultideck {
  kind: 'excerpt'
  source: CanvasExcerptSource
}

export interface CanvasGroupMemberMultideck {
  groupId?: string
}

export type CanvasNodeMultideck =
  | (CanvasAiNodeMultideck & CanvasGroupMemberMultideck)
  | (CanvasExcerptMultideck & CanvasGroupMemberMultideck)
  | CanvasGroupMemberMultideck

export interface CanvasNodeBase {
  id: string
  x: number
  y: number
  width: number
  height: number
  color?: CanvasColor
  multideck?: CanvasNodeMultideck
  /** 保留未知标准/第三方字段，写回时不丢失。 */
  extras?: Record<string, unknown>
}

export interface CanvasTextNode extends CanvasNodeBase {
  type: 'text'
  text: string
}

export interface CanvasFileNode extends CanvasNodeBase {
  type: 'file'
  file: string
  subpath?: string
}

export interface CanvasLinkNode extends CanvasNodeBase {
  type: 'link'
  url: string
}

export interface CanvasGroupNode extends CanvasNodeBase {
  type: 'group'
  label?: string
  background?: string
  backgroundStyle?: 'cover' | 'ratio' | 'repeat'
}

export type CanvasNode = CanvasTextNode | CanvasFileNode | CanvasLinkNode | CanvasGroupNode

export interface CanvasEdgeMultideck {
  /** 普通连线线型；缺省保持现有虚线视觉，通用副本不包含扩展字段。 */
  lineStyle?: CanvasLineStyle
  inputId?: string
  role?: CanvasInputRole
}

export interface CanvasEdge {
  id: string
  fromNode: string
  fromSide?: CanvasSide
  fromEnd?: CanvasEnd
  toNode: string
  toSide?: CanvasSide
  toEnd?: CanvasEnd
  color?: CanvasColor
  label?: string
  multideck?: CanvasEdgeMultideck
  extras?: Record<string, unknown>
}

export interface CanvasDocumentMultideck {
  version: number
  extras?: Record<string, unknown>
}

export interface CanvasDocument {
  nodes: CanvasNode[]
  edges: CanvasEdge[]
  multideck?: CanvasDocumentMultideck
  extras?: Record<string, unknown>
}

export type CanvasParseResult =
  | {
      ok: true
      doc: CanvasDocument
      warnings: string[]
    }
  | {
      ok: false
      error: string
      raw: string
    }

// ---------------- IPC 契约 ----------------

export interface CanvasReadResult {
  content: string
  revision: string
  mtime: number
  size: number
}

export type CanvasSaveResult =
  | {
      saved: true
      revision: string
      mtime: number
      size: number
    }
  | {
      saved: false
      conflict: true
      diskContent: string
      diskRevision: string
      error: string
    }

export interface CanvasSaveAssetPayload {
  dataUrl?: string
  bytes?: Uint8Array
  fileNamePrefix?: string
  ext?: string
}

export interface CanvasSaveAssetResult {
  relativePath: string
  fileUrl: string
  size: number
}

export interface CanvasTargetOption {
  target: CanvasAiTarget
  label: string
  channel: 'api' | 'web'
  available: boolean
  disabledReason?: string
  supportsVision: boolean
  note?: string
  signedIn?: boolean
}

export interface CanvasRunMaterial {
  id: string
  nodeId: string
  title: string
  kind: 'text' | 'file' | 'image' | 'link' | 'excerpt'
  role: CanvasInputRole
  scope?: string
  text?: string
  relativePath?: string
  url?: string
}

export interface CanvasRunRequest {
  workspaceRoot: string
  canvasPath: string
  nodeId: string
  clientRequestId: string
  modality: CanvasAiModality
  output: CanvasAiOutputMode
  /** 文件 / 导图输出目标目录；缺省时按输出类型使用默认目录 */
  outputDir?: string
  target: CanvasAiTarget
  prompt: string
  materials: CanvasRunMaterial[]
}

export type CanvasRunPhase =
  | 'queued'
  | 'preparing'
  | 'thinking'
  | 'sending'
  | 'generating'
  | 'saving'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface CanvasRunResultPayload {
  text?: string
  file?: string
  targetLabel?: string
  responseModel?: string
}

export interface CanvasRunProgressEvent {
  runId: string
  workspaceRoot: string
  canvasPath: string
  nodeId: string
  clientRequestId: string
  seq: number
  phase: CanvasRunPhase
  mode?: 'append' | 'replace'
  preview?: string
  statusText?: string
  result?: CanvasRunResultPayload
  error?: string
  rawTextOnError?: string
  createdAt: number
}

export interface CanvasRunSnapshot {
  runId: string
  workspaceRoot: string
  canvasPath: string
  nodeId: string
  clientRequestId: string
  modelLabel: string
  prompt: string
  phase: CanvasRunPhase
  preview: string
  statusText?: string
  result?: CanvasRunResultPayload
  error?: string
  seq: number
  createdAt: number
  updatedAt: number
}
