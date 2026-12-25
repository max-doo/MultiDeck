import { initializeCanvas, readPsd, type Layer, type PixelArray, type Psd } from 'ag-psd'
import { clampWarnings } from '../../../src/shared/utils/previewExtGeometry'
import {
  PSD_MAX_LAYER_DECODE_PIXELS,
  PSD_MAX_UI_LAYERS,
  computePreviewScale,
  downsampleRgba,
  flattenPsdLayers,
  hasValidCompositeImage,
  isPsdMagic,
  isSameHiddenSet,
  mapPsdBlendModeToCanvasOp,
  mapPsdColorMode,
  type FlattenedPsdLayer
} from '../../../src/shared/utils/previewExtPsd'

// Worker 环境无 DOM：注册 OffscreenCanvas 与 ImageData 工厂，避免 ag-psd 触达 document 或创建临时 canvas。
if (typeof OffscreenCanvas !== 'undefined') {
  initializeCanvas(
    (width, height) => new OffscreenCanvas(width, height) as unknown as HTMLCanvasElement,
    typeof ImageData !== 'undefined'
      ? (width, height) => new ImageData(width, height)
      : undefined
  )
}

interface ParseRequest {
  type: 'parse'
  token: string
  bytes: ArrayBuffer
  fileName: string
}

interface CompositeRequest {
  type: 'composite'
  token: string
  hiddenLayerIds: string[]
}

type WorkerRequest = ParseRequest | CompositeRequest

interface DecodedLeaf {
  id: string
  ancestorIds: string[]
  paintOrder: number
  dstX: number
  dstY: number
  dstW: number
  dstH: number
  rgba: Uint8ClampedArray
  blendOp: GlobalCompositeOperation
  blendApprox: boolean
  opacity: number
  clipping: boolean
}

interface PsdSessionState {
  token: string
  docWidth: number
  docHeight: number
  previewWidth: number
  previewHeight: number
  scaleX: number
  scaleY: number
  colorMode: string
  bitsPerChannel: number
  totalLayerCount: number
  totalLeafPixels: number
  defaultHiddenIds: string[]
  hasUsableComposite: boolean
  compositeRgba: Uint8ClampedArray | null
  cachedRawBytes: Uint8Array | null
  decodedLeaves: DecodedLeaf[] | null
  hasAdjustmentLayers: boolean
  hasEffects: boolean
  hasApproxBlend: boolean
  unsupportedFeatureWarning: string | null
  compositeJobSeq: number
}

let session: PsdSessionState | null = null

function post(message: unknown, transfer: Transferable[] = []): void {
  ;(self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }).postMessage(
    message,
    transfer
  )
}

function toRgba8(data: PixelArray, width: number, height: number): Uint8ClampedArray {
  const expected = width * height * 4
  if (data instanceof Uint8ClampedArray) {
    return data.length === expected ? new Uint8ClampedArray(data) : new Uint8ClampedArray(data.subarray(0, expected))
  }
  const out = new Uint8ClampedArray(expected)
  const count = Math.min(expected, data.length)
  if (data instanceof Uint8Array) {
    out.set(data.subarray(0, count))
    return out
  }
  if (data instanceof Uint16Array) {
    for (let i = 0; i < count; i += 1) {
      out[i] = Math.round((data[i] / 65535) * 255)
    }
    return out
  }
  // Float32Array (32-bit HDR)
  for (let i = 0; i < count; i += 1) {
    const v = data[i]
    out[i] = Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v * 255))) : 0
  }
  return out
}

function hasEnabledEffect(layer: Layer): boolean {
  const effects = layer.effects
  if (!effects || effects.disabled) return false
  for (const [key, val] of Object.entries(effects)) {
    if (key === 'disabled' || key === 'scale') continue
    if (Array.isArray(val)) {
      if (val.some((item) => item && typeof item === 'object' && (item as { enabled?: boolean }).enabled)) {
        return true
      }
    } else if (val && typeof val === 'object' && (val as { enabled?: boolean }).enabled) {
      return true
    }
  }
  return false
}

function applyMaskToRgba(
  rgba: Uint8ClampedArray,
  layerLeft: number,
  layerTop: number,
  layerWidth: number,
  layerHeight: number,
  layer: Layer
): void {
  const mask = layer.mask
  if (!mask || mask.disabled || !mask.imageData) return
  const maskW = mask.imageData.width
  const maskH = mask.imageData.height
  if (maskW <= 0 || maskH <= 0) return
  const maskLeft = mask.left ?? 0
  const maskTop = mask.top ?? 0
  const defaultFactor = (mask.defaultColor ?? 255) / 255
  const maskData = toRgba8(mask.imageData.data, maskW, maskH)

  for (let y = 0; y < layerHeight; y += 1) {
    const docY = layerTop + y
    const my = docY - maskTop
    const rowOffset = y * layerWidth * 4
    const inMaskY = my >= 0 && my < maskH
    for (let x = 0; x < layerWidth; x += 1) {
      const alphaIdx = rowOffset + x * 4 + 3
      const curAlpha = rgba[alphaIdx]
      if (curAlpha === 0) continue
      let factor = defaultFactor
      if (inMaskY) {
        const mx = layerLeft + x - maskLeft
        if (mx >= 0 && mx < maskW) {
          factor = maskData[(my * maskW + mx) * 4] / 255
        }
      }
      if (factor <= 0) rgba[alphaIdx] = 0
      else if (factor < 1) rgba[alphaIdx] = Math.round(curAlpha * factor)
    }
  }
}

async function rgbaToTransferFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Promise<{ bitmap?: ImageBitmap; rgbaBuffer?: ArrayBuffer; transfer: Transferable[] }> {
  if (typeof createImageBitmap === 'function' && typeof ImageData !== 'undefined') {
    try {
      const copy = new Uint8ClampedArray(rgba)
      const bitmap = await createImageBitmap(new ImageData(copy, width, height))
      return { bitmap, transfer: [bitmap] }
    } catch {
      // 回退到原始 ArrayBuffer 传递
    }
  }
  const copy = new Uint8ClampedArray(rgba)
  return { rgbaBuffer: copy.buffer, transfer: [copy.buffer] }
}

function collectNodesByPaintOrder(children: Layer[] | undefined): Map<number, Layer> {
  const map = new Map<number, Layer>()
  if (!children) return map
  let order = 0
  const walk = (nodes: Layer[]): void => {
    for (const node of nodes) {
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children)
      }
      map.set(order++, node)
    }
  }
  walk(children)
  return map
}

function buildCompositeWarning(state: PsdSessionState): string {
  const notes: string[] = []
  if (state.hasAdjustmentLayers) notes.push('调整层')
  if (state.hasEffects) notes.push('图层样式/效果')
  if (state.hasApproxBlend) notes.push('部分混合模式')
  if (notes.length > 0) {
    return `当前为近似合成预览（未精确还原：${notes.join('、')}）`
  }
  return '当前为按图层近似合成预览（不含智能对象/文字重绘等高级效果）'
}

function decodeLayersIfNeeded(state: PsdSessionState): { ok: true } | { ok: false; warning: string } {
  if (state.decodedLeaves !== null) return { ok: true }
  if (!state.cachedRawBytes) {
    return { ok: false, warning: '图层像素数据已释放，请重新打开文件' }
  }
  if (state.totalLeafPixels > PSD_MAX_LAYER_DECODE_PIXELS) {
    return {
      ok: false,
      warning: '图层像素总量过大，暂不支持单独开关图层（仍可高清浏览合成图）'
    }
  }

  let pass2: Psd
  try {
    pass2 = readPsd(new Uint8Array(state.cachedRawBytes), {
      skipCompositeImageData: true,
      skipThumbnail: true,
      useImageData: true,
      logMissingFeatures: false
    })
  } catch (err) {
    return {
      ok: false,
      warning: `图层解码失败，继续显示合成图：${err instanceof Error ? err.message : String(err)}`
    }
  }

  // 与 Pass 1 使用同一棵 children 树和完全相同的展平规则（maxUiLayers = Infinity），保证 ID/ancestorIds 一致。
  const flattened = flattenPsdLayers(pass2.children, Infinity)
  const nodesByOrder = collectNodesByPaintOrder(pass2.children)

  const groupOpacityById = new Map<string, number>()
  const metaByOrder = new Map<number, FlattenedPsdLayer>()
  for (const meta of flattened.layers) {
    metaByOrder.set(meta.paintOrder, meta)
    if (meta.isGroup) {
      const node = nodesByOrder.get(meta.paintOrder)
      const op = typeof node?.opacity === 'number' && Number.isFinite(node.opacity)
        ? Math.max(0, Math.min(1, node.opacity))
        : 1
      groupOpacityById.set(meta.id, op)
    }
  }

  let hasAdjustmentLayers = false
  let hasEffects = false
  let hasApproxBlend = false
  const leaves: DecodedLeaf[] = []

  const orderedMetas = [...flattened.layers].sort((a, b) => a.paintOrder - b.paintOrder)
  for (const meta of orderedMetas) {
    if (meta.isGroup) continue
    const node = nodesByOrder.get(meta.paintOrder)
    if (!node) continue
    if (node.adjustment) hasAdjustmentLayers = true
    if (hasEnabledEffect(node)) hasEffects = true

    const blend = mapPsdBlendModeToCanvasOp(node.blendMode)
    if (blend.approximate) hasApproxBlend = true

    if (!node.imageData || node.imageData.width <= 0 || node.imageData.height <= 0) continue

    const srcW = node.imageData.width
    const srcH = node.imageData.height
    const left = node.left ?? 0
    const top = node.top ?? 0
    const rgba = toRgba8(node.imageData.data, srcW, srcH)
    applyMaskToRgba(rgba, left, top, srcW, srcH, node)

    const dstX = Math.round(left * state.scaleX)
    const dstY = Math.round(top * state.scaleY)
    const scaledW = Math.max(1, Math.round(srcW * state.scaleX))
    const scaledH = Math.max(1, Math.round(srcH * state.scaleY))
    const needsResize = scaledW !== srcW || scaledH !== srcH
    const finalRgba = needsResize ? downsampleRgba(rgba, srcW, srcH, scaledW, scaledH) : rgba

    let effectiveOpacity =
      typeof node.opacity === 'number' && Number.isFinite(node.opacity)
        ? Math.max(0, Math.min(1, node.opacity))
        : 1
    for (const aid of meta.ancestorIds) {
      effectiveOpacity *= groupOpacityById.get(aid) ?? 1
    }

    leaves.push({
      id: meta.id,
      ancestorIds: meta.ancestorIds,
      paintOrder: meta.paintOrder,
      dstX,
      dstY,
      dstW: scaledW,
      dstH: scaledH,
      rgba: finalRgba,
      blendOp: blend.op,
      blendApprox: blend.approximate,
      opacity: Math.max(0, Math.min(1, effectiveOpacity)),
      clipping: node.clipping === true
    })
  }

  state.decodedLeaves = leaves
  state.hasAdjustmentLayers = hasAdjustmentLayers
  state.hasEffects = hasEffects
  state.hasApproxBlend = hasApproxBlend
  state.unsupportedFeatureWarning = buildCompositeWarning(state)
  // 解码完成后立即释放原始 PSD 字节，降低 Worker 内存常驻峰值。
  state.cachedRawBytes = null
  return { ok: true }
}

function isLeafVisible(leaf: DecodedLeaf, hiddenSet: Set<string>): boolean {
  if (hiddenSet.has(leaf.id)) return false
  for (const aid of leaf.ancestorIds) {
    if (hiddenSet.has(aid)) return false
  }
  return true
}

function makeLayerCanvas(leaf: DecodedLeaf): OffscreenCanvas {
  const canvas = new OffscreenCanvas(leaf.dstW, leaf.dstH)
  const ctx = canvas.getContext('2d')
  if (ctx) {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(leaf.rgba), leaf.dstW, leaf.dstH), 0, 0)
  }
  return canvas
}

async function renderLeavesToBitmap(
  state: PsdSessionState,
  hiddenLayerIds: string[]
): Promise<{ bitmap: ImageBitmap; transfer: Transferable[] }> {
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('当前环境不支持 OffscreenCanvas 图层合成')
  }
  const leaves = state.decodedLeaves ?? []
  const hiddenSet = new Set(hiddenLayerIds)
  const outCanvas = new OffscreenCanvas(state.previewWidth, state.previewHeight)
  const outCtx = outCanvas.getContext('2d')
  if (!outCtx) throw new Error('无法创建合成画布上下文')

  let i = 0
  while (i < leaves.length) {
    const base = leaves[i]
    const clipped: DecodedLeaf[] = []
    let j = i + 1
    while (j < leaves.length && leaves[j].clipping) {
      clipped.push(leaves[j])
      j += 1
    }
    i = j

    if (!isLeafVisible(base, hiddenSet)) continue
    const visibleClipped = clipped.filter((child) => isLeafVisible(child, hiddenSet))

    if (visibleClipped.length === 0) {
      const layerCanvas = makeLayerCanvas(base)
      outCtx.save()
      outCtx.globalAlpha = base.opacity
      outCtx.globalCompositeOperation = base.blendOp
      outCtx.drawImage(layerCanvas, base.dstX, base.dstY)
      outCtx.restore()
      continue
    }

    // 剪贴蒙版组：以 base 的 alpha 区域为裁剪边界合成 visibleClipped，再整体按 base.opacity/blendOp 叠回主画布。
    const bx0 = Math.max(0, base.dstX)
    const by0 = Math.max(0, base.dstY)
    const bx1 = Math.min(state.previewWidth, base.dstX + base.dstW)
    const by1 = Math.min(state.previewHeight, base.dstY + base.dstH)
    const bw = bx1 - bx0
    const bh = by1 - by0
    if (bw <= 0 || bh <= 0) continue

    const groupCanvas = new OffscreenCanvas(bw, bh)
    const groupCtx = groupCanvas.getContext('2d')
    if (!groupCtx) continue
    const baseCanvas = makeLayerCanvas(base)
    groupCtx.drawImage(baseCanvas, base.dstX - bx0, base.dstY - by0)

    for (const child of visibleClipped) {
      const childCanvas = makeLayerCanvas(child)
      if (child.blendOp === 'source-over') {
        groupCtx.save()
        groupCtx.globalCompositeOperation = 'source-atop'
        groupCtx.globalAlpha = child.opacity
        groupCtx.drawImage(childCanvas, child.dstX - bx0, child.dstY - by0)
        groupCtx.restore()
      } else {
        // Canvas2D 单次绘制只能指定一种混合模式：先在临时画布混合，再用 base alpha 裁剪。
        const blended = new OffscreenCanvas(bw, bh)
        const bCtx = blended.getContext('2d')
        if (!bCtx) continue
        bCtx.drawImage(groupCanvas, 0, 0)
        bCtx.globalCompositeOperation = child.blendOp
        bCtx.globalAlpha = child.opacity
        bCtx.drawImage(childCanvas, child.dstX - bx0, child.dstY - by0)
        bCtx.globalCompositeOperation = 'destination-in'
        bCtx.globalAlpha = 1
        bCtx.drawImage(groupCanvas, 0, 0)
        groupCtx.clearRect(0, 0, bw, bh)
        groupCtx.drawImage(blended, 0, 0)
      }
    }

    outCtx.save()
    outCtx.globalAlpha = base.opacity
    outCtx.globalCompositeOperation = base.blendOp
    outCtx.drawImage(groupCanvas, bx0, by0)
    outCtx.restore()
  }

  const bitmap = outCanvas.transferToImageBitmap()
  return { bitmap, transfer: [bitmap] }
}

async function handleParse(request: ParseRequest): Promise<void> {
  const bytes = new Uint8Array(request.bytes)
  const magic = isPsdMagic(bytes)
  if (!magic.valid) {
    post({ type: 'error', token: request.token, message: '文件不是有效的 PSD / PSB 格式' })
    return
  }

  post({ type: 'progress', token: request.token, message: magic.isPsb ? '正在解析 PSB 文件…' : '正在解析 PSD 文件…', percent: 15 })

  let psd: Psd
  try {
    psd = readPsd(bytes, {
      skipLayerImageData: true,
      skipThumbnail: true,
      useImageData: true,
      logMissingFeatures: false
    })
  } catch (err) {
    post({
      type: 'error',
      token: request.token,
      message: `解析失败：${err instanceof Error ? err.message : String(err)}`
    })
    return
  }

  post({ type: 'progress', token: request.token, message: '正在准备预览画面…', percent: 60 })

  const docWidth = Math.max(1, psd.width)
  const docHeight = Math.max(1, psd.height)
  const colorMode = mapPsdColorMode(psd.colorMode)
  const bitsPerChannel = psd.bitsPerChannel ?? 8
  const flattened = flattenPsdLayers(psd.children, PSD_MAX_UI_LAYERS)
  const scaleInfo = computePreviewScale(docWidth, docHeight)
  const warnings: string[] = []

  if (psd.colorMode === 4) warnings.push('CMYK 色彩模式为近似 RGB 显示')
  else if (psd.colorMode === 9) warnings.push('Lab 色彩模式可能存在色差')
  if (bitsPerChannel > 8) warnings.push(`${bitsPerChannel} 位通道已降为 8 位预览`)
  if (scaleInfo.downsampled) {
    warnings.push(`分辨率较大，已缩放至 ${scaleInfo.targetWidth} × ${scaleInfo.targetHeight} 预览`)
  }
  if (flattened.truncated) {
    warnings.push(`图层总数 ${flattened.totalLayerCount}，面板仅展示前 ${PSD_MAX_UI_LAYERS} 项`)
  }

  const compositeCheck = hasValidCompositeImage(psd)

  const state: PsdSessionState = {
    token: request.token,
    docWidth,
    docHeight,
    previewWidth: scaleInfo.targetWidth,
    previewHeight: scaleInfo.targetHeight,
    scaleX: scaleInfo.targetWidth / docWidth,
    scaleY: scaleInfo.targetHeight / docHeight,
    colorMode,
    bitsPerChannel,
    totalLayerCount: flattened.totalLayerCount,
    totalLeafPixels: flattened.totalLeafPixels,
    defaultHiddenIds: flattened.defaultHiddenIds,
    hasUsableComposite: compositeCheck.usable,
    compositeRgba: null,
    cachedRawBytes: bytes,
    decodedLeaves: null,
    hasAdjustmentLayers: false,
    hasEffects: false,
    hasApproxBlend: false,
    unsupportedFeatureWarning: null,
    compositeJobSeq: 0
  }
  session = state

  let frame: { bitmap?: ImageBitmap; rgbaBuffer?: ArrayBuffer; transfer: Transferable[] }
  let composited = false

  if (compositeCheck.usable && psd.imageData) {
    const srcW = psd.imageData.width
    const srcH = psd.imageData.height
    const rawRgba = toRgba8(psd.imageData.data, srcW, srcH)
    const previewRgba =
      srcW !== scaleInfo.targetWidth || srcH !== scaleInfo.targetHeight
        ? downsampleRgba(rawRgba, srcW, srcH, scaleInfo.targetWidth, scaleInfo.targetHeight)
        : rawRgba
    state.compositeRgba = previewRgba
    frame = await rgbaToTransferFrame(previewRgba, scaleInfo.targetWidth, scaleInfo.targetHeight)
  } else {
    warnings.push('文件未包含有效合成预览图（保存时未开启“最大兼容性”），当前按图层近似合成')
    post({ type: 'progress', token: request.token, message: '未找到合成图，正在按图层近似合成…', percent: 75 })

    // 先保留可能存在的占位图作为最终兜底
    let fallbackRgba: Uint8ClampedArray | null = null
    if (psd.imageData && psd.imageData.width > 0 && psd.imageData.height > 0 && psd.imageData.data.length >= psd.imageData.width * psd.imageData.height * 4) {
      const rawFallback = toRgba8(psd.imageData.data, psd.imageData.width, psd.imageData.height)
      fallbackRgba =
        psd.imageData.width !== scaleInfo.targetWidth || psd.imageData.height !== scaleInfo.targetHeight
          ? downsampleRgba(rawFallback, psd.imageData.width, psd.imageData.height, scaleInfo.targetWidth, scaleInfo.targetHeight)
          : rawFallback
    }

    const decoded = decodeLayersIfNeeded(state)
    if (decoded.ok && (state.decodedLeaves?.length ?? 0) > 0) {
      const rendered = await renderLeavesToBitmap(state, state.defaultHiddenIds)
      frame = { bitmap: rendered.bitmap, transfer: rendered.transfer }
      composited = true
      if (state.unsupportedFeatureWarning) warnings.push(state.unsupportedFeatureWarning)
    } else if (fallbackRgba) {
      warnings.push(decoded.ok ? '未检测到可绘制图层，当前显示文件内嵌占位图' : decoded.warning)
      state.compositeRgba = fallbackRgba
      state.hasUsableComposite = true
      frame = await rgbaToTransferFrame(fallbackRgba, scaleInfo.targetWidth, scaleInfo.targetHeight)
    } else {
      post({
        type: 'error',
        token: request.token,
        message: decoded.ok
          ? '该文件既未包含合成预览图，也没有可显示的图层像素'
          : decoded.warning
      })
      return
    }
  }

  post(
    {
      type: 'loaded',
      token: request.token,
      width: scaleInfo.targetWidth,
      height: scaleInfo.targetHeight,
      docWidth,
      docHeight,
      colorMode,
      bitsPerChannel,
      totalLayerCount: flattened.totalLayerCount,
      composited,
      bitmap: frame.bitmap,
      rgbaBuffer: frame.rgbaBuffer,
      layers: flattened.layers.map((layer) => ({
        id: layer.id,
        name: layer.name,
        depth: layer.depth,
        isGroup: layer.isGroup,
        defaultHidden: layer.defaultHidden,
        color: layer.color
      })),
      warnings: clampWarnings(warnings)
    },
    frame.transfer
  )
}

async function handleComposite(request: CompositeRequest): Promise<void> {
  const state = session
  if (!state || state.token !== request.token) return
  const jobSeq = ++state.compositeJobSeq

  // 回到默认图层状态且有原始合成图时，直接瞬时切回无损原图。
  if (state.hasUsableComposite && state.compositeRgba && isSameHiddenSet(request.hiddenLayerIds, state.defaultHiddenIds)) {
    const frame = await rgbaToTransferFrame(state.compositeRgba, state.previewWidth, state.previewHeight)
    if (jobSeq !== state.compositeJobSeq || session !== state) {
      frame.bitmap?.close()
      return
    }
    post(
      {
        type: 'composite-result',
        token: request.token,
        width: state.previewWidth,
        height: state.previewHeight,
        composited: false,
        runtimeWarning: null,
        bitmap: frame.bitmap,
        rgbaBuffer: frame.rgbaBuffer
      },
      frame.transfer
    )
    return
  }

  const decoded = decodeLayersIfNeeded(state)
  if (!decoded.ok) {
    post({
      type: 'composite-result',
      token: request.token,
      width: state.previewWidth,
      height: state.previewHeight,
      composited: false,
      refused: true,
      runtimeWarning: decoded.warning
    })
    return
  }

  try {
    const rendered = await renderLeavesToBitmap(state, request.hiddenLayerIds)
    if (jobSeq !== state.compositeJobSeq || session !== state) {
      rendered.bitmap.close()
      return
    }
    post(
      {
        type: 'composite-result',
        token: request.token,
        width: state.previewWidth,
        height: state.previewHeight,
        composited: true,
        runtimeWarning: state.unsupportedFeatureWarning,
        bitmap: rendered.bitmap
      },
      rendered.transfer
    )
  } catch (err) {
    post({
      type: 'composite-result',
      token: request.token,
      width: state.previewWidth,
      height: state.previewHeight,
      composited: false,
      refused: true,
      runtimeWarning: `图层合成失败：${err instanceof Error ? err.message : String(err)}`
    })
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const data = event.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'parse') {
    void handleParse(data)
  } else if (data.type === 'composite') {
    void handleComposite(data)
  }
}
