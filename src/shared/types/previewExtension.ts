/**
 * 文件预览扩展（preview-ext）的跨进程契约与共享常量。
 *
 * 与 Agent 插件体系（`shared/types/plugin.ts`）完全独立：这里只描述
 * 工作台“其他格式”文件的只读预览扩展，运行在独立非持久分区 <webview> 内。
 */

export const PREVIEW_EXTENSION_IDS = [
  'preview-dxf',
  'preview-dwg',
  'preview-3dm',
  'preview-skp',
  'preview-psd',
  'preview-tiff',
  'preview-blend'
] as const

export type PreviewExtensionId = (typeof PREVIEW_EXTENSION_IDS)[number]

export type PreviewExtensionPlatform =
  | 'win32-x64'
  | 'win32-arm64'
  | 'darwin-x64'
  | 'darwin-arm64'
  | 'linux-x64'
  | 'linux-arm64'

/** 预览 <webview> 的非持久分区与专用协议 host（无需 persist: 前缀）。 */
export const PREVIEW_EXTENSION_PARTITION = 'preview-ext'
export const PREVIEW_EXTENSION_HOST = 'preview-ext'
export const PREVIEW_EXTENSION_BRIDGE_VERSION = 1
export const PREVIEW_EXTENSION_STATE_KEY = 'preview_extensions_state'
export const PREVIEW_EXTENSION_INDEX_TAG = 'preview-extensions'
export const PREVIEW_EXTENSION_INDEX_FILE = 'preview-ext-index.json'
export const PREVIEW_EXTENSION_SIGNATURE_FILE = 'preview-ext-index.json.sig'

export const PREVIEW_EXTENSION_GUEST_HOST_MESSAGE = 'preview-ext:host-message'
export const PREVIEW_EXTENSION_GUEST_EVENT = 'preview-ext:event'

export const PREVIEW_EXTENSION_LOAD_TIMEOUT_MS = 20_000

export interface PreviewExtensionExternalConverter {
  id: 'libredwg-win64' | 'blender-portable-win64'
  version: string
  url: string
  sizeBytes: number
  sha256: string
  homepage: string
  licenseNote: string
}

export interface PreviewExtensionPackageEntry {
  id: PreviewExtensionId
  version: string
  minAppVersion: string
  bridgeVersion: number
  url: string
  sizeBytes: number
  sha256: string
}

export interface PreviewExtensionIndex {
  schemaVersion: 1
  generatedAt: string
  packages: Partial<Record<PreviewExtensionPlatform, PreviewExtensionPackageEntry[]>>
  externalTools?: {
    dwgConverter?: PreviewExtensionExternalConverter
    blenderPortable?: PreviewExtensionExternalConverter
  }
}

export interface PreviewExtensionPackageManifest {
  schemaVersion: 1
  id: PreviewExtensionId
  version: string
  minAppVersion: string
  bridgeVersion: 1
  displayName: string
  extensions: string[]
  downloadSizeBytes: number
  fileSizeLimitBytes: number
  twoD: boolean
  threeD: boolean
  entry: 'index.html'
  files: Record<string, { size: number }>
}

export interface PreviewExtensionInstallRecord {
  installedVersion: string
  installedAt: number
  enabled: boolean
  bridgeVersion: 1
  toolsReady?: boolean
}

export type PreviewExtensionInstallState = Partial<
  Record<PreviewExtensionId, PreviewExtensionInstallRecord>
>

/** 内置官方扩展的静态元数据：设置页始终展示，不依赖远端索引是否存在。 */
export interface PreviewExtensionBuiltinMeta {
  id: PreviewExtensionId
  displayName: string
  description: string
  extensions: string[]
  fileSizeLimitBytes: number
  twoD: boolean
  threeD: boolean
  beta?: boolean
  experimental?: boolean
  note?: string
  /** 为空表示所有平台可用。 */
  platforms?: PreviewExtensionPlatform[]
  platformNote?: string
}

export const PREVIEW_EXTENSION_BUILTINS: readonly PreviewExtensionBuiltinMeta[] = [
  {
    id: 'preview-dxf',
    displayName: 'DXF 图纸预览',
    description: '二维线稿与三维线框/面片，支持图层与文字标注',
    extensions: ['.dxf'],
    fileSizeLimitBytes: 8 * 1024 * 1024,
    twoD: true,
    threeD: true
  },
  {
    id: 'preview-dwg',
    displayName: 'DWG 图纸预览',
    description: '本地转换为 DXF 后预览线稿布局',
    extensions: ['.dwg'],
    fileSizeLimitBytes: 20 * 1024 * 1024,
    twoD: true,
    threeD: true,
    beta: true,
    note: '部分建筑自定义图元可能不完整',
    platforms: ['win32-x64'],
    platformNote: '当前系统暂不支持 DWG 预览'
  },
  {
    id: 'preview-3dm',
    displayName: 'Rhino 3DM 预览',
    description: 'Rhino 模型网格与曲线，支持图层与轨道旋转',
    extensions: ['.3dm'],
    fileSizeLimitBytes: 256 * 1024 * 1024,
    twoD: false,
    threeD: true
  },
  {
    id: 'preview-skp',
    displayName: 'SketchUp SKP 预览',
    description: 'SketchUp 模型几何与内嵌缩略图',
    extensions: ['.skp'],
    fileSizeLimitBytes: 25 * 1024 * 1024,
    twoD: false,
    threeD: true,
    experimental: true,
    note: '实验性：解析器兼容性有待真实样本验证'
  },
  {
    id: 'preview-psd',
    displayName: 'Photoshop PSD 预览',
    description: '合成图高清浏览与图层显隐，支持缩放平移与透明背景',
    extensions: ['.psd', '.psb'],
    fileSizeLimitBytes: 128 * 1024 * 1024,
    twoD: true,
    threeD: false
  },
  {
    id: 'preview-tiff',
    displayName: 'TIFF 图像预览',
    description: '高清浏览 TIFF 位图与多页扫描件，支持缩放平移与透明背景',
    extensions: ['.tif', '.tiff'],
    fileSizeLimitBytes: 128 * 1024 * 1024,
    twoD: true,
    threeD: false
  },
  {
    id: 'preview-blend',
    displayName: 'Blender 模型预览',
    description: '调用本机或官方便携版 Blender 解析模型，支持集合显隐与三维旋转',
    extensions: ['.blend'],
    fileSizeLimitBytes: 512 * 1024 * 1024,
    twoD: false,
    threeD: true,
    platforms: ['win32-x64'],
    platformNote: 'Blender 便携版按需下载当前支持 Windows x64'
  }
]

export const PREVIEW_EXTENSION_BY_FILE_EXT: Readonly<Record<string, PreviewExtensionId>> = {
  '.dxf': 'preview-dxf',
  '.dwg': 'preview-dwg',
  '.3dm': 'preview-3dm',
  '.skp': 'preview-skp',
  '.psd': 'preview-psd',
  '.psb': 'preview-psd',
  '.tif': 'preview-tiff',
  '.tiff': 'preview-tiff',
  '.blend': 'preview-blend'
}

export function isPreviewExtensionId(value: unknown): value is PreviewExtensionId {
  return (
    typeof value === 'string' &&
    (PREVIEW_EXTENSION_IDS as readonly string[]).includes(value)
  )
}

export function getPreviewExtensionBuiltin(
  id: PreviewExtensionId
): PreviewExtensionBuiltinMeta | undefined {
  return PREVIEW_EXTENSION_BUILTINS.find((item) => item.id === id)
}

export function previewExtensionIdForPath(filePath: string | null | undefined): PreviewExtensionId | null {
  if (!filePath) return null
  const lower = filePath.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot < 0) return null
  const ext = lower.slice(dot)
  return PREVIEW_EXTENSION_BY_FILE_EXT[ext] ?? null
}

export function isPreviewExtensionSupportedOnPlatform(
  meta: PreviewExtensionBuiltinMeta,
  platform: PreviewExtensionPlatform
): boolean {
  if (!meta.platforms || meta.platforms.length === 0) return true
  return meta.platforms.includes(platform)
}

export type PreviewExtensionStatus = 'not_installed' | 'installed' | 'needs_update'

/** 设置页卡片与 Gate 共用的视图模型。 */
export interface PreviewExtensionView {
  id: PreviewExtensionId
  displayName: string
  description: string
  extensions: string[]
  fileSizeLimitBytes: number
  twoD: boolean
  threeD: boolean
  beta: boolean
  experimental: boolean
  note?: string
  supportedOnPlatform: boolean
  platformNote?: string
  status: PreviewExtensionStatus
  enabled: boolean
  installedVersion: string | null
  availableVersion: string | null
  downloadSizeBytes: number | null
  installedAt: number | null
  toolsReady: boolean
  converter?: {
    downloadSizeBytes: number
    licenseNote: string
    homepage: string
  }
  blender?: {
    runtimeStatus: 'ready' | 'missing' | 'portable-ready'
    runtimeVersion: string | null
    runtimeSource: 'system' | 'custom' | 'portable' | null
    portableVersion: string
    portableDownloadSizeBytes: number
    portableLicenseNote: string
    portableHomepage: string
    portableDownloading: boolean
    lastError?: string
  }
}

export interface PreviewExtensionCatalogState {
  updatedAt: number | null
  error?: string
}

export interface PreviewExtensionListResult {
  items: PreviewExtensionView[]
  catalog: PreviewExtensionCatalogState
}

export type PreviewExtensionProgressPhase = 'downloading' | 'verifying' | 'extracting' | 'finalizing'

export type PreviewExtensionEvent =
  | { type: 'state-changed'; item: PreviewExtensionView }
  | {
      type: 'install-progress'
      id: PreviewExtensionId
      phase: PreviewExtensionProgressPhase
      receivedBytes?: number
      totalBytes?: number
    }
  | {
      type: 'install-finished'
      id: PreviewExtensionId
      ok: boolean
      version?: string
      error?: string
      cancelled?: boolean
      item?: PreviewExtensionView
    }
  | {
      type: 'converter-progress'
      id: PreviewExtensionId
      phase: 'downloading' | 'verifying' | 'extracting' | 'hashing'
      receivedBytes?: number
      totalBytes?: number
    }
  | {
      type: 'converter-finished'
      id: PreviewExtensionId
      ok: boolean
      error?: string
      item?: PreviewExtensionView
    }
  | { type: 'close-preview'; id: PreviewExtensionId }
  | {
      type: 'catalog-updated'
      catalog: PreviewExtensionCatalogState
      items?: PreviewExtensionView[]
    }

export interface PreviewExtensionDwgConverterInfo {
  downloadSizeBytes: number
  licenseNote: string
  homepage: string
}

export interface PreviewExtensionBlenderRuntimeInfo {
  portableVersion: string
  portableDownloadSizeBytes: number
  portableLicenseNote: string
  portableHomepage: string
  portableReady: boolean
  downloading: boolean
  downloadPercent?: number
  lastError?: string
}

export interface PreviewExtensionPrepareFileInput {
  workspaceRoot: string
  relativePath: string
  extensionId: PreviewExtensionId
  /** 仅 DWG：r2000 默认；解析失败时宿主可回退 r12。 */
  dwgRevision?: 'r2000' | 'r12'
}

export type PreviewExtensionPreparedFile =
  | {
      needsConverter: true
      converterKind?: 'dwg'
      converter: PreviewExtensionDwgConverterInfo
      convertedFromDwg?: boolean
      warnings?: string[]
    }
  | {
      needsConverter: true
      converterKind: 'blender-runtime'
      converter: PreviewExtensionBlenderRuntimeInfo
      blendThumbnailPng?: Uint8Array
    }
  | {
      needsConverter?: false
      bytes: Uint8Array
      fileName: string
      extensionId: PreviewExtensionId
      size: number
      mtime: number
      convertedFromDwg?: boolean
      convertedFromBlend?: boolean
      blendThumbnailPng?: Uint8Array
      blendFallbackThumbnail?: boolean
      fileKey?: string
      stale?: boolean
      cacheHit?: boolean
      warnings?: string[]
    }

// ---- <webview> 原生消息通道负载（宿主 ↔ guest preload）----

export type PreviewThemeMode = 'light' | 'dark'

export interface PreviewLoadMessage {
  type: 'load'
  loadToken: string
  fileName: string
  data: Uint8Array
  theme: PreviewThemeMode
}

export type PreviewViewCommand =
  | 'view-2d'
  | 'view-3d'
  | 'preset-top'
  | 'preset-front'
  | 'preset-right'
  | 'preset-iso'
  | 'reset-view'
  | 'toggle-wireframe'
  | 'toggle-measure'
  | 'toggle-walkthrough'
  | 'toggle-sky'
  | 'set-projection-perspective'
  | 'set-projection-ortho'
  | 'toggle-projection'
  | 'toggle-shadows'
  | 'toggle-text'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-100'
  | 'toggle-checkerboard'
  | 'page-prev'
  | 'page-next'

export type PreviewHostMessage =
  | PreviewLoadMessage
  | { type: 'command'; loadToken: string; command: PreviewViewCommand }
  | { type: 'set-layers'; loadToken: string; hiddenLayers: string[] }
  | { type: 'set-theme'; loadToken: string; theme: PreviewThemeMode }
  | { type: 'set-sun'; loadToken: string; azimuth: number; elevation: number }

export interface PreviewGuestLayer {
  name: string
  color: [number, number, number]
  /** 唯一图层 ID（PSD 等允许重名图层的格式必填）。 */
  id?: string
  /** 图层层级缩进深度（0..12）。 */
  depth?: number
  isGroup?: boolean
  /** 文件内默认隐藏态（供宿主初始化 hiddenLayers 与“还原默认”判定）。 */
  defaultHidden?: boolean
}

export interface PreviewGuestStats {
  entities: number
  triangles: number
  segments: number
  texts: number
  ignored?: number
  width?: number
  height?: number
  colorMode?: string
  bitsPerChannel?: number
  layerCount?: number
  pageCount?: number
}

export interface PreviewGuestCapabilities {
  measure?: boolean
  twoD: boolean
  threeD: boolean
  texts: boolean
  /** 平面 2D 画布模式（如 PSD/PSB）：切换为缩放/适应/1:1/透明网格工具栏。 */
  canvas2d?: boolean
}

export type PreviewExtensionGuestEvent =
  | { type: 'ready'; loadToken: string }
  | { type: 'progress'; loadToken: string; message: string; percent?: number }
  | { type: 'thumbnail'; loadToken: string; mimeType: 'image/png' | 'image/jpeg'; data: ArrayBuffer }
  | {
      type: 'loaded'
      loadToken: string
      layers: PreviewGuestLayer[]
      stats: PreviewGuestStats
      warnings: string[]
      capabilities: PreviewGuestCapabilities
      thumbnailOnly?: boolean
    }
  | { type: 'error'; loadToken: string; message: string; code?: string }
  | {
      type: 'view-state'
      loadToken: string
      mode: '2d' | '3d'
      wireframe: boolean
      measuring?: boolean
      walkthrough?: boolean
      skyEnabled?: boolean
      projection?: 'perspective' | 'ortho'
      shadowsEnabled?: boolean
      sunAzimuth?: number
      sunElevation?: number
      textVisible?: boolean
      zoom?: number
      checkerboard?: boolean
      composited?: boolean
      runtimeWarning?: string | null
      pageIndex?: number
      width?: number
      height?: number
    }

const GUEST_EVENT_TYPES = new Set([
  'ready',
  'progress',
  'thumbnail',
  'loaded',
  'error',
  'view-state'
])

/** 宿主侧字段校验：丢弃 loadToken 不匹配或结构非法的上行消息。 */
export function parsePreviewGuestEvent(
  raw: unknown,
  expectedToken: string
): PreviewExtensionGuestEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Record<string, unknown>
  if (typeof value.type !== 'string' || !GUEST_EVENT_TYPES.has(value.type)) return null
  if (value.loadToken !== expectedToken) return null
  const type = value.type
  if (type === 'ready') return { type: 'ready', loadToken: expectedToken }
  if (type === 'progress') {
    if (typeof value.message !== 'string') return null
    const percent =
      typeof value.percent === 'number' && Number.isFinite(value.percent)
        ? Math.min(100, Math.max(0, Math.round(value.percent)))
        : undefined
    return {
      type: 'progress',
      loadToken: expectedToken,
      message: value.message.slice(0, 200),
      ...(percent === undefined ? {} : { percent })
    }
  }
  if (type === 'error') {
    if (typeof value.message !== 'string') return null
    return {
      type: 'error',
      loadToken: expectedToken,
      message: value.message.slice(0, 500),
      code: typeof value.code === 'string' ? value.code.slice(0, 64) : undefined
    }
  }
  if (type === 'thumbnail') {
    const mime = value.mimeType
    if (mime !== 'image/png' && mime !== 'image/jpeg') return null
    const data = value.data
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0 || data.byteLength > 16 * 1024 * 1024) {
      return null
    }
    if (!hasImageMagic(data, mime)) return null
    return { type: 'thumbnail', loadToken: expectedToken, mimeType: mime, data }
  }
  if (type === 'view-state') {
    if (value.mode !== '2d' && value.mode !== '3d') return null
    const wireframe = value.wireframe === true
    const zoom =
      typeof value.zoom === 'number' && Number.isFinite(value.zoom)
        ? Math.min(64, Math.max(0.01, value.zoom))
        : undefined
    const checkerboard =
      typeof value.checkerboard === 'boolean' ? value.checkerboard : undefined
    const composited =
      typeof value.composited === 'boolean' ? value.composited : undefined
    const runtimeWarning =
      value.runtimeWarning === null
        ? null
        : typeof value.runtimeWarning === 'string'
          ? value.runtimeWarning.slice(0, 300)
          : undefined
    const pageIndex =
      typeof value.pageIndex === 'number' && Number.isFinite(value.pageIndex) && value.pageIndex >= 0
        ? Math.min(9_999, Math.floor(value.pageIndex))
        : undefined
    const width =
      typeof value.width === 'number' && Number.isFinite(value.width) && value.width > 0
        ? Math.min(1_000_000, Math.floor(value.width))
        : undefined
    const height =
      typeof value.height === 'number' && Number.isFinite(value.height) && value.height > 0
        ? Math.min(1_000_000, Math.floor(value.height))
        : undefined
    const projection =
      value.projection === 'perspective' || value.projection === 'ortho'
        ? value.projection
        : undefined
    const sunAzimuth =
      typeof value.sunAzimuth === 'number' && Number.isFinite(value.sunAzimuth)
        ? Math.min(360, Math.max(0, value.sunAzimuth))
        : undefined
    const sunElevation =
      typeof value.sunElevation === 'number' && Number.isFinite(value.sunElevation)
        ? Math.min(89, Math.max(5, value.sunElevation))
        : undefined
    return {
      type: 'view-state',
      loadToken: expectedToken,
      mode: value.mode,
      wireframe,
      ...(typeof value.measuring === 'boolean' ? { measuring: value.measuring } : {}),
      ...(typeof value.walkthrough === 'boolean' ? { walkthrough: value.walkthrough } : {}),
      ...(typeof value.skyEnabled === 'boolean' ? { skyEnabled: value.skyEnabled } : {}),
      ...(projection === undefined ? {} : { projection }),
      ...(typeof value.shadowsEnabled === 'boolean' ? { shadowsEnabled: value.shadowsEnabled } : {}),
      ...(sunAzimuth === undefined ? {} : { sunAzimuth }),
      ...(sunElevation === undefined ? {} : { sunElevation }),
      ...(typeof value.textVisible === 'boolean' ? { textVisible: value.textVisible } : {}),
      ...(zoom === undefined ? {} : { zoom }),
      ...(checkerboard === undefined ? {} : { checkerboard }),
      ...(composited === undefined ? {} : { composited }),
      ...(runtimeWarning === undefined ? {} : { runtimeWarning }),
      ...(pageIndex === undefined ? {} : { pageIndex }),
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height })
    }
  }
  if (type === 'loaded') {
    if (!Array.isArray(value.layers) || !Array.isArray(value.warnings)) return null
    const layers: PreviewGuestLayer[] = []
    for (const entry of value.layers.slice(0, 500)) {
      if (!entry || typeof entry !== 'object') continue
      const layer = entry as Record<string, unknown>
      if (typeof layer.name !== 'string') continue
      const color = Array.isArray(layer.color) ? layer.color : [200, 200, 200]
      const rgb: [number, number, number] = [
        clampChannel(color[0]),
        clampChannel(color[1]),
        clampChannel(color[2])
      ]
      const id =
        typeof layer.id === 'string' && layer.id.length > 0 ? layer.id.slice(0, 120) : undefined
      const depth =
        typeof layer.depth === 'number' && Number.isFinite(layer.depth)
          ? Math.max(0, Math.min(12, Math.floor(layer.depth)))
          : undefined
      const isGroup = layer.isGroup === true ? true : undefined
      const defaultHidden = layer.defaultHidden === true ? true : undefined
      layers.push({
        name: layer.name.slice(0, 200),
        color: rgb,
        ...(id === undefined ? {} : { id }),
        ...(depth === undefined ? {} : { depth }),
        ...(isGroup === undefined ? {} : { isGroup }),
        ...(defaultHidden === undefined ? {} : { defaultHidden })
      })
    }
    const rawStats = (value.stats ?? {}) as Record<string, unknown>
    const width =
      typeof rawStats.width === 'number' && Number.isFinite(rawStats.width) && rawStats.width >= 0
        ? Math.floor(rawStats.width)
        : undefined
    const height =
      typeof rawStats.height === 'number' && Number.isFinite(rawStats.height) && rawStats.height >= 0
        ? Math.floor(rawStats.height)
        : undefined
    const colorMode =
      typeof rawStats.colorMode === 'string' && rawStats.colorMode.length > 0
        ? rawStats.colorMode.slice(0, 32)
        : undefined
    const bitsPerChannel =
      typeof rawStats.bitsPerChannel === 'number' &&
      Number.isFinite(rawStats.bitsPerChannel) &&
      rawStats.bitsPerChannel > 0
        ? Math.floor(rawStats.bitsPerChannel)
        : undefined
    const layerCount =
      typeof rawStats.layerCount === 'number' &&
      Number.isFinite(rawStats.layerCount) &&
      rawStats.layerCount >= 0
        ? Math.floor(rawStats.layerCount)
        : undefined
    const pageCount =
      typeof rawStats.pageCount === 'number' &&
      Number.isFinite(rawStats.pageCount) &&
      rawStats.pageCount > 0
        ? Math.min(10_000, Math.floor(rawStats.pageCount))
        : undefined
    const stats: PreviewGuestStats = {
      entities: numberOrZero(rawStats.entities),
      triangles: numberOrZero(rawStats.triangles),
      segments: numberOrZero(rawStats.segments),
      texts: numberOrZero(rawStats.texts),
      ignored: numberOrZero(rawStats.ignored),
      ...(width === undefined ? {} : { width }),
      ...(height === undefined ? {} : { height }),
      ...(colorMode === undefined ? {} : { colorMode }),
      ...(bitsPerChannel === undefined ? {} : { bitsPerChannel }),
      ...(layerCount === undefined ? {} : { layerCount }),
      ...(pageCount === undefined ? {} : { pageCount })
    }
    const caps = (value.capabilities ?? {}) as Record<string, unknown>
    return {
      type: 'loaded',
      loadToken: expectedToken,
      layers,
      stats,
      warnings: value.warnings
        .filter((item): item is string => typeof item === 'string')
        .slice(0, 20)
        .map((item) => item.slice(0, 300)),
      capabilities: {
        twoD: caps.twoD === true,
        threeD: caps.threeD === true,
        texts: caps.texts === true,
        ...(caps.measure === true ? { measure: true } : {}),
        ...(caps.canvas2d === true ? { canvas2d: true } : {})
      },
      thumbnailOnly: value.thumbnailOnly === true
    }
  }
  return null
}

function clampChannel(value: unknown): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : 200
  return Math.max(0, Math.min(255, Math.round(num)))
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
}

export function hasImageMagic(data: ArrayBuffer, mime: 'image/png' | 'image/jpeg'): boolean {
  const bytes = new Uint8Array(data)
  if (mime === 'image/png') {
    return (
      bytes.length >= 8 &&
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
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
}
