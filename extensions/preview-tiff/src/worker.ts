import * as UTIF from 'utif2'
import { clampWarnings } from '../../../src/shared/utils/previewExtGeometry'
import { computePreviewScale, downsampleRgba } from '../../../src/shared/utils/previewExtPsd'
import {
  TIFF_MAX_PAGES,
  applyTiffOrientation,
  isTiffMagic,
  mapTiffColorMode,
  selectTiffPages,
  tiffDimsOk,
  type TiffPageCandidate
} from '../../../src/shared/utils/previewExtTiff'

interface ParseRequest {
  type: 'parse'
  token: string
  bytes: ArrayBuffer
  fileName: string
}

interface RenderPageRequest {
  type: 'render-page'
  token: string
  pageIndex: number
}

type WorkerRequest = ParseRequest | RenderPageRequest

interface TiffSessionState {
  token: string
  buffer: ArrayBuffer
  pages: TiffPageCandidate<UTIF.IFD>[]
  totalImagePages: number
  truncated: boolean
  pageJobSeq: number
}

interface DecodedPageResult {
  width: number
  height: number
  docWidth: number
  docHeight: number
  colorMode: string
  bitsPerChannel: number
  warnings: string[]
  bitmap?: ImageBitmap
  rgbaBuffer?: ArrayBuffer
  transfer: Transferable[]
}

let session: TiffSessionState | null = null

function post(message: unknown, transfer: Transferable[] = []): void {
  ;(self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }).postMessage(
    message,
    transfer
  )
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

async function decodePage(state: TiffSessionState, pageIndex: number): Promise<DecodedPageResult> {
  const page = state.pages[pageIndex]
  if (!page) {
    throw new Error(`页码超出范围（${pageIndex + 1} / ${state.pages.length}）`)
  }
  if (!tiffDimsOk(page.width, page.height)) {
    throw new Error(`第 ${pageIndex + 1} 页尺寸超出安全解码上限（${page.width} × ${page.height}）`)
  }

  const ifd = page.ifd
  UTIF.decodeImage(state.buffer, ifd)
  const decodedW = ifd.width
  const decodedH = ifd.height
  if (!tiffDimsOk(decodedW, decodedH)) {
    delete (ifd as { data?: Uint8Array }).data
    throw new Error(`第 ${pageIndex + 1} 页解码尺寸超出安全上限`)
  }

  const rawRgba = UTIF.toRGBA8(ifd)
  // 释放原始解压条带数据，避免多页浏览时 IFD 缓存累积占用内存。
  delete (ifd as { data?: Uint8Array }).data

  const expectedLen = decodedW * decodedH * 4
  if (!rawRgba || rawRgba.byteLength < expectedLen) {
    throw new Error(`第 ${pageIndex + 1} 页像素数据不完整`)
  }

  const copied = new Uint8ClampedArray(expectedLen)
  copied.set(rawRgba.subarray(0, expectedLen))
  const oriented = applyTiffOrientation(copied, decodedW, decodedH, page.orientation)
  const docWidth = oriented.width
  const docHeight = oriented.height
  const scaleInfo = computePreviewScale(docWidth, docHeight)
  const finalRgba = scaleInfo.downsampled
    ? downsampleRgba(oriented.rgba, docWidth, docHeight, scaleInfo.targetWidth, scaleInfo.targetHeight)
    : oriented.rgba

  const colorInfo = mapTiffColorMode(page.photometric)
  const warnings: string[] = []
  if (colorInfo.warning) warnings.push(colorInfo.warning)
  if (page.bitsPerChannel > 8) warnings.push(`${page.bitsPerChannel} 位通道已降为 8 位预览`)
  if (scaleInfo.downsampled) {
    warnings.push(`分辨率较大，已缩放至 ${scaleInfo.targetWidth} × ${scaleInfo.targetHeight} 预览`)
  }

  const frame = await rgbaToTransferFrame(finalRgba, scaleInfo.targetWidth, scaleInfo.targetHeight)
  return {
    width: scaleInfo.targetWidth,
    height: scaleInfo.targetHeight,
    docWidth,
    docHeight,
    colorMode: colorInfo.label,
    bitsPerChannel: page.bitsPerChannel,
    warnings,
    bitmap: frame.bitmap,
    rgbaBuffer: frame.rgbaBuffer,
    transfer: frame.transfer
  }
}

async function handleParse(request: ParseRequest): Promise<void> {
  const bytes = new Uint8Array(request.bytes)
  const magic = isTiffMagic(bytes)
  if (magic.bigTiff) {
    post({
      type: 'error',
      token: request.token,
      message: '暂不支持 BigTIFF 格式（仅支持标准 TIFF）'
    })
    return
  }
  if (!magic.valid) {
    post({
      type: 'error',
      token: request.token,
      message: '文件不是有效的 TIFF 图像格式'
    })
    return
  }

  post({ type: 'progress', token: request.token, message: '正在解析 TIFF 文件…', percent: 20 })

  let ifds: UTIF.IFD[]
  try {
    ifds = UTIF.decode(request.bytes)
  } catch (err) {
    post({
      type: 'error',
      token: request.token,
      message: `解析失败：${err instanceof Error ? err.message : String(err)}`
    })
    return
  }

  const selected = selectTiffPages(ifds as unknown as Record<string, unknown>[], TIFF_MAX_PAGES)
  if (selected.pages.length === 0) {
    post({
      type: 'error',
      token: request.token,
      message: '未在 TIFF 文件中找到可显示的图像页面'
    })
    return
  }

  const state: TiffSessionState = {
    token: request.token,
    buffer: request.bytes,
    pages: selected.pages as TiffPageCandidate<UTIF.IFD>[],
    totalImagePages: selected.totalImagePages,
    truncated: selected.truncated,
    pageJobSeq: 0
  }
  session = state

  post({ type: 'progress', token: request.token, message: '正在解码图像画面…', percent: 65 })

  let page0: DecodedPageResult
  try {
    page0 = await decodePage(state, 0)
  } catch (err) {
    post({
      type: 'error',
      token: request.token,
      message: `解码失败：${err instanceof Error ? err.message : String(err)}`
    })
    return
  }

  const warnings = [...page0.warnings]
  if (state.truncated) {
    warnings.push(`总页数 ${state.totalImagePages}，预览仅加载前 ${TIFF_MAX_PAGES} 页`)
  }

  post(
    {
      type: 'loaded',
      token: request.token,
      width: page0.width,
      height: page0.height,
      docWidth: page0.docWidth,
      docHeight: page0.docHeight,
      colorMode: page0.colorMode,
      bitsPerChannel: page0.bitsPerChannel,
      pageIndex: 0,
      pageCount: state.pages.length,
      bitmap: page0.bitmap,
      rgbaBuffer: page0.rgbaBuffer,
      warnings: clampWarnings(warnings)
    },
    page0.transfer
  )
}

async function handleRenderPage(request: RenderPageRequest): Promise<void> {
  const state = session
  if (!state || state.token !== request.token) return
  const targetIndex = Math.max(0, Math.min(state.pages.length - 1, Math.floor(request.pageIndex)))
  const jobSeq = ++state.pageJobSeq

  try {
    const decoded = await decodePage(state, targetIndex)
    if (jobSeq !== state.pageJobSeq || session !== state) {
      decoded.bitmap?.close()
      return
    }
    post(
      {
        type: 'page-result',
        token: request.token,
        pageIndex: targetIndex,
        width: decoded.width,
        height: decoded.height,
        docWidth: decoded.docWidth,
        docHeight: decoded.docHeight,
        runtimeWarning: decoded.warnings.length > 0 ? decoded.warnings.join(' · ') : null,
        bitmap: decoded.bitmap,
        rgbaBuffer: decoded.rgbaBuffer
      },
      decoded.transfer
    )
  } catch (err) {
    if (jobSeq !== state.pageJobSeq || session !== state) return
    post({
      type: 'page-result',
      token: request.token,
      pageIndex: targetIndex,
      refused: true,
      runtimeWarning: `页面解码失败：${err instanceof Error ? err.message : String(err)}`
    })
  }
}

self.onmessage = (event: MessageEvent<WorkerRequest>): void => {
  const data = event.data
  if (!data || typeof data !== 'object') return
  if (data.type === 'parse') {
    void handleParse(data)
  } else if (data.type === 'render-page') {
    void handleRenderPage(data)
  }
}
