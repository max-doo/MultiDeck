/**
 * PSD / PSB 预览扩展纯函数工具：无 DOM / Node 依赖，供扩展 Worker 与 Vitest 单测共用。
 */

export const PSD_DEFAULT_MAX_PREVIEW_PIXELS = 36_000_000
export const PSD_DEFAULT_MAX_PREVIEW_SIDE = 8192
export const PSD_MAX_LAYER_DEPTH = 12
export const PSD_MAX_UI_LAYERS = 500
export const PSD_MAX_LAYER_DECODE_PIXELS = 120_000_000

const DEFAULT_LAYER_RGB: [number, number, number] = [148, 163, 184]

/** 校验 `8BPS` 魔数及版本（1 = PSD，2 = PSB）。 */
export function isPsdMagic(bytes: Uint8Array): { valid: boolean; isPsb: boolean } {
  if (bytes.length < 6) return { valid: false, isPsb: false }
  if (
    bytes[0] !== 0x38 || // '8'
    bytes[1] !== 0x42 || // 'B'
    bytes[2] !== 0x50 || // 'P'
    bytes[3] !== 0x53 // 'S'
  ) {
    return { valid: false, isPsb: false }
  }
  const version = (bytes[4] << 8) | bytes[5]
  if (version === 1) return { valid: true, isPsb: false }
  if (version === 2) return { valid: true, isPsb: true }
  return { valid: false, isPsb: false }
}

/** 将 Photoshop ColorMode 数值枚举映射为可读名称。 */
export function mapPsdColorMode(colorMode?: number): string {
  switch (colorMode) {
    case 0:
      return 'Bitmap'
    case 1:
      return 'Grayscale'
    case 2:
      return 'Indexed'
    case 3:
      return 'RGB'
    case 4:
      return 'CMYK'
    case 7:
      return 'Multichannel'
    case 8:
      return 'Duotone'
    case 9:
      return 'Lab'
    default:
      return 'Unknown'
  }
}

/**
 * 将 Photoshop 图层混合模式映射到 Canvas2D `globalCompositeOperation`。
 * Canvas2D 不支持的模式回退到 `'source-over'` 并标记 `approximate: true`。
 */
export function mapPsdBlendModeToCanvasOp(blendMode?: string): {
  op: GlobalCompositeOperation
  approximate: boolean
} {
  const mode = (blendMode ?? 'normal').toLowerCase().trim()
  switch (mode) {
    case 'normal':
    case 'pass through':
      return { op: 'source-over', approximate: false }
    case 'multiply':
      return { op: 'multiply', approximate: false }
    case 'screen':
      return { op: 'screen', approximate: false }
    case 'overlay':
      return { op: 'overlay', approximate: false }
    case 'darken':
      return { op: 'darken', approximate: false }
    case 'lighten':
      return { op: 'lighten', approximate: false }
    case 'color dodge':
      return { op: 'color-dodge', approximate: false }
    case 'color burn':
      return { op: 'color-burn', approximate: false }
    case 'hard light':
      return { op: 'hard-light', approximate: false }
    case 'soft light':
      return { op: 'soft-light', approximate: false }
    case 'difference':
      return { op: 'difference', approximate: false }
    case 'exclusion':
      return { op: 'exclusion', approximate: false }
    case 'hue':
      return { op: 'hue', approximate: false }
    case 'saturation':
      return { op: 'saturation', approximate: false }
    case 'color':
      return { op: 'color', approximate: false }
    case 'luminosity':
      return { op: 'luminosity', approximate: false }
    default:
      return { op: 'source-over', approximate: true }
  }
}

export interface PreviewScaleResult {
  scale: number
  targetWidth: number
  targetHeight: number
  downsampled: boolean
}

/** 按总像素预算与单边上限计算预览缩放尺寸（绝不放大）。 */
export function computePreviewScale(
  width: number,
  height: number,
  maxPixels = PSD_DEFAULT_MAX_PREVIEW_PIXELS,
  maxSide = PSD_DEFAULT_MAX_PREVIEW_SIDE
): PreviewScaleResult {
  const safeW = Math.max(1, Math.floor(Number.isFinite(width) ? width : 1))
  const safeH = Math.max(1, Math.floor(Number.isFinite(height) ? height : 1))
  let scale = 1
  const sideRatio = Math.min(maxSide / safeW, maxSide / safeH)
  if (sideRatio < scale) scale = sideRatio
  const pixelCount = safeW * safeH
  if (pixelCount > maxPixels) {
    const pixelRatio = Math.sqrt(maxPixels / pixelCount)
    if (pixelRatio < scale) scale = pixelRatio
  }
  if (scale >= 0.9999) {
    return { scale: 1, targetWidth: safeW, targetHeight: safeH, downsampled: false }
  }
  const targetWidth = Math.max(1, Math.round(safeW * scale))
  const targetHeight = Math.max(1, Math.round(safeH * scale))
  return {
    scale: targetWidth / safeW,
    targetWidth,
    targetHeight,
    downsampled: targetWidth !== safeW || targetHeight !== safeH
  }
}

/**
 * 盒式平均降采样（RGBA8）：缩小比例较大时比单点最近邻更平滑且无锯齿，
 * 避免超大分辨率 PSD/PSB 直接撑爆 Canvas 与 Worker 内存。
 */
export function downsampleRgba(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  const w = Math.max(1, Math.floor(dstW))
  const h = Math.max(1, Math.floor(dstH))
  if (w === srcW && h === srcH) {
    return new Uint8ClampedArray(src)
  }
  const out = new Uint8ClampedArray(w * h * 4)
  const scaleX = srcW / w
  const scaleY = srcH / h

  for (let y = 0; y < h; y += 1) {
    const y0 = Math.floor(y * scaleY)
    const y1 = Math.min(srcH, Math.max(y0 + 1, Math.ceil((y + 1) * scaleY)))
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.floor(x * scaleX)
      const x1 = Math.min(srcW, Math.max(x0 + 1, Math.ceil((x + 1) * scaleX)))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let count = 0
      for (let sy = y0; sy < y1; sy += 1) {
        const rowOffset = sy * srcW * 4
        for (let sx = x0; sx < x1; sx += 1) {
          const idx = rowOffset + sx * 4
          const alpha = src[idx + 3]
          // 预乘累加防止透明边缘黑边污染
          r += src[idx] * alpha
          g += src[idx + 1] * alpha
          b += src[idx + 2] * alpha
          a += alpha
          count += 1
        }
      }
      const dstIdx = (y * w + x) * 4
      if (count === 0 || a === 0) {
        out[dstIdx] = 0
        out[dstIdx + 1] = 0
        out[dstIdx + 2] = 0
        out[dstIdx + 3] = 0
      } else {
        out[dstIdx] = Math.round(r / a)
        out[dstIdx + 1] = Math.round(g / a)
        out[dstIdx + 2] = Math.round(b / a)
        out[dstIdx + 3] = Math.round(a / count)
      }
    }
  }
  return out
}

export interface PsdCompositeLike {
  width?: number
  height?: number
  imageData?: {
    width: number
    height: number
    data: Uint8ClampedArray | Uint8Array | Uint16Array | Float32Array
  }
  imageResources?: {
    versionInfo?: {
      hasRealMergedData?: boolean
    }
  }
}

export type CompositeImageCheckResult =
  | { usable: true }
  | { usable: false; reason: 'not-real-merged' | 'missing' }

/** 判定 PSD/PSB 内嵌合成图是否真实可用。 */
export function hasValidCompositeImage(psd: PsdCompositeLike): CompositeImageCheckResult {
  if (psd.imageResources?.versionInfo?.hasRealMergedData === false) {
    return { usable: false, reason: 'not-real-merged' }
  }
  const img = psd.imageData
  if (!img || !img.data || img.width <= 0 || img.height <= 0) {
    return { usable: false, reason: 'missing' }
  }
  if (img.data.length < img.width * img.height * 4) {
    return { usable: false, reason: 'missing' }
  }
  return { usable: true }
}

/** 通用图层输入接口（兼容 ag-psd `Layer` 与轻量单测对象）。 */
export interface PsdLayerNodeLike {
  id?: number
  name?: string
  hidden?: boolean
  opacity?: number
  blendMode?: string
  clipping?: boolean
  left?: number
  top?: number
  right?: number
  bottom?: number
  color?: string
  children?: PsdLayerNodeLike[]
  adjustment?: unknown
}

export interface FlattenedPsdLayer {
  /** 全局唯一图层 ID（优先 `id`，缺省按路径稳定生成）。 */
  id: string
  name: string
  depth: number
  isGroup: boolean
  defaultHidden: boolean
  ancestorIds: string[]
  /** 面板显示色（未设置标签色时回退中性色）。 */
  color: [number, number, number]
  /** 原始标签色存在与否，供 UI 决定是否绘制色块。 */
  hasCustomColor: boolean
  /** 文件内底→顶绘制顺序索引（越大越靠上层）。 */
  paintOrder: number
  /** 估算像素面积（供按需解码预算预检）。 */
  pixelArea: number
}

export interface FlattenedPsdLayerResult {
  /** Photoshop 图层面板顺序（顶→底）。 */
  layers: FlattenedPsdLayer[]
  defaultHiddenIds: string[]
  totalLayerCount: number
  totalLeafPixels: number
  truncated: boolean
}

function mapLayerTagColor(tag?: string): { color: [number, number, number]; custom: boolean } {
  switch ((tag ?? '').toLowerCase()) {
    case 'red':
      return { color: [239, 68, 68], custom: true }
    case 'orange':
      return { color: [249, 115, 22], custom: true }
    case 'yellow':
      return { color: [234, 179, 8], custom: true }
    case 'green':
      return { color: [34, 197, 94], custom: true }
    case 'blue':
      return { color: [59, 130, 246], custom: true }
    case 'violet':
      return { color: [168, 85, 247], custom: true }
    case 'gray':
      return { color: [107, 114, 128], custom: true }
    default:
      return { color: DEFAULT_LAYER_RGB, custom: false }
  }
}

function layerRectArea(layer: PsdLayerNodeLike): number {
  const w = (layer.right ?? 0) - (layer.left ?? 0)
  const h = (layer.bottom ?? 0) - (layer.top ?? 0)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 0
  return Math.floor(w) * Math.floor(h)
}

/**
 * 将 ag-psd 递归 `children`（底→顶）展平为图层面板的顶→底序列。
 * 同时统计叶图层像素总量，用于 Pass 2 按需解码前做内存预算校验。
 */
export function flattenPsdLayers(
  children: ReadonlyArray<PsdLayerNodeLike> | undefined,
  maxUiLayers = PSD_MAX_UI_LAYERS
): FlattenedPsdLayerResult {
  if (!children || children.length === 0) {
    return { layers: [], defaultHiddenIds: [], totalLayerCount: 0, totalLeafPixels: 0, truncated: false }
  }

  let totalLayerCount = 0
  let totalLeafPixels = 0
  let paintCounter = 0
  let nextFallbackId = 1

  // 先用底→顶顺序分配稳定 ID 与 paintOrder
  const assignIds = new WeakMap<PsdLayerNodeLike, string>()
  const assignMeta = (nodes: ReadonlyArray<PsdLayerNodeLike>, ancestorPath: string): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i]
      const uniqueId =
        typeof node.id === 'number' && Number.isFinite(node.id)
          ? `l-${node.id}-${nextFallbackId++}`
          : `p-${ancestorPath}${i}-${nextFallbackId++}`
      assignIds.set(node, uniqueId)
      totalLayerCount += 1
      const isGroup = Array.isArray(node.children)
      if (isGroup && node.children) {
        assignMeta(node.children, `${ancestorPath}${i}.`)
      } else {
        totalLeafPixels += layerRectArea(node)
      }
      paintCounter += 1
    }
  }
  assignMeta(children, '')

  // 再用底→顶记录准确 paintOrder
  const paintOrders = new WeakMap<PsdLayerNodeLike, number>()
  let order = 0
  const assignPaintOrder = (nodes: ReadonlyArray<PsdLayerNodeLike>): void => {
    for (const node of nodes) {
      if (Array.isArray(node.children) && node.children.length > 0) {
        assignPaintOrder(node.children)
      }
      paintOrders.set(node, order++)
    }
  }
  assignPaintOrder(children)

  // 输出面板顺序：顶→底（反向遍历 children）
  const layers: FlattenedPsdLayer[] = []
  const defaultHiddenIds: string[] = []
  let truncated = false

  const visitPanel = (
    nodes: ReadonlyArray<PsdLayerNodeLike>,
    depth: number,
    ancestorIds: string[]
  ): void => {
    for (let i = nodes.length - 1; i >= 0; i -= 1) {
      const node = nodes[i]
      const id = assignIds.get(node) ?? `p-fallback-${paintCounter}`
      const isGroup = Array.isArray(node.children)
      const defaultHidden = node.hidden === true
      const rawName = typeof node.name === 'string' ? node.name.trim() : ''
      const name = rawName || (isGroup ? '未命名图层组' : '未命名图层')
      const { color, custom } = mapLayerTagColor(node.color)
      if (defaultHidden) defaultHiddenIds.push(id)

      if (layers.length < maxUiLayers) {
        layers.push({
          id,
          name: name.slice(0, 200),
          depth: Math.min(PSD_MAX_LAYER_DEPTH, Math.max(0, depth)),
          isGroup,
          defaultHidden,
          ancestorIds: [...ancestorIds],
          color,
          hasCustomColor: custom,
          paintOrder: paintOrders.get(node) ?? 0,
          pixelArea: isGroup ? 0 : layerRectArea(node)
        })
      } else {
        truncated = true
      }

      if (isGroup && node.children && node.children.length > 0) {
        visitPanel(node.children, depth + 1, [...ancestorIds, id])
      }
    }
  }

  visitPanel(children, 0, [])

  return {
    layers,
    defaultHiddenIds,
    totalLayerCount,
    totalLeafPixels,
    truncated
  }
}

/** 集合相等性判断：用于判定当前隐藏集合是否等于文件默认隐藏集。 */
export function isSameHiddenSet(
  current: ReadonlyArray<string>,
  defaults: ReadonlyArray<string>
): boolean {
  const a = new Set(current)
  const b = new Set(defaults)
  if (a.size !== b.size) return false
  for (const id of a) {
    if (!b.has(id)) return false
  }
  return true
}
