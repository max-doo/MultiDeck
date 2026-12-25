/**
 * TIFF 预览扩展纯函数工具：无 DOM / Node 依赖，供扩展 Worker 与 Vitest 单测共用。
 */

export const TIFF_MAX_DECODE_PIXELS = 150_000_000
export const TIFF_MAX_DECODE_SIDE = 16384
export const TIFF_MAX_PAGES = 200

export interface TiffMagicResult {
  valid: boolean
  bigTiff: boolean
  littleEndian: boolean
}

/** 校验标准 TIFF (`II*\0` / `MM\0*`) 与 BigTIFF (`II+\0` / `MM\0+`) 魔数。 */
export function isTiffMagic(bytes: Uint8Array): TiffMagicResult {
  if (bytes.length < 4) {
    return { valid: false, bigTiff: false, littleEndian: false }
  }
  const b0 = bytes[0]
  const b1 = bytes[1]
  const b2 = bytes[2]
  const b3 = bytes[3]

  if (b0 === 0x49 && b1 === 0x49) {
    if (b2 === 0x2a && b3 === 0x00) {
      return { valid: true, bigTiff: false, littleEndian: true }
    }
    if (b2 === 0x2b && b3 === 0x00) {
      return { valid: false, bigTiff: true, littleEndian: true }
    }
    return { valid: false, bigTiff: false, littleEndian: true }
  }

  if (b0 === 0x4d && b1 === 0x4d) {
    if (b2 === 0x00 && b3 === 0x2a) {
      return { valid: true, bigTiff: false, littleEndian: false }
    }
    if (b2 === 0x00 && b3 === 0x2b) {
      return { valid: false, bigTiff: true, littleEndian: false }
    }
    return { valid: false, bigTiff: false, littleEndian: false }
  }

  return { valid: false, bigTiff: false, littleEndian: false }
}

/** 解码前预检 IFD 宽高，防止恶意 TIFF 头部触发超大内存分配。 */
export function tiffDimsOk(width: unknown, height: unknown): width is number {
  return (
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width > 0 &&
    height > 0 &&
    width <= TIFF_MAX_DECODE_SIDE &&
    height <= TIFF_MAX_DECODE_SIDE &&
    width * height <= TIFF_MAX_DECODE_PIXELS
  )
}

/** 将 TIFF PhotometricInterpretation (tag 262) 映射为可读色彩模式与告警。 */
export function mapTiffColorMode(photometric?: number): { label: string; warning?: string } {
  switch (photometric) {
    case 0:
    case 1:
      return { label: 'Grayscale' }
    case 2:
      return { label: 'RGB' }
    case 3:
      return { label: 'Indexed' }
    case 4:
      return { label: 'Mask' }
    case 5:
      return { label: 'CMYK', warning: 'CMYK 色彩模式为近似 RGB 显示' }
    case 6:
      return { label: 'YCbCr' }
    case 8:
    case 9:
    case 10:
      return { label: 'Lab', warning: 'Lab 色彩模式可能存在色差' }
    default:
      return { label: 'Unknown' }
  }
}

export interface TiffPageCandidate<T extends Record<string, unknown>> {
  /** 在原始 ifds 数组中的下标。 */
  ifdIndex: number
  ifd: T
  width: number
  height: number
  bitsPerChannel: number
  photometric?: number
  orientation: number
  isReduced: boolean
}

export interface SelectedTiffPages<T extends Record<string, unknown>> {
  pages: TiffPageCandidate<T>[]
  totalImagePages: number
  truncated: boolean
}

function readFirstNumber(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (Array.isArray(raw) && typeof raw[0] === 'number' && Number.isFinite(raw[0])) {
    return raw[0]
  }
  return undefined
}

/**
 * 从 UTIF.decode() 返回的 IFD 列表中筛选可展示的图像页面：
 * - 过滤不含有效正整数宽高的非图像 IFD（如 EXIF/GPS 目录）；
 * - 优先剔除 NewSubfileType bit 0 置位的缩略图/降采样 IFD；若全部被标记为缩略图则回退全量保留；
 * - 超出 maxPages 时截断并标记 truncated。
 */
export function selectTiffPages<T extends Record<string, unknown>>(
  ifds: readonly T[],
  maxPages = TIFF_MAX_PAGES
): SelectedTiffPages<T> {
  const valid: TiffPageCandidate<T>[] = []
  for (let i = 0; i < ifds.length; i += 1) {
    const ifd = ifds[i]
    if (!ifd || typeof ifd !== 'object') continue
    const width = readFirstNumber(ifd.t256) ?? readFirstNumber(ifd.width)
    const height = readFirstNumber(ifd.t257) ?? readFirstNumber(ifd.height)
    if (
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue
    }
    const subfileType = readFirstNumber(ifd.t254) ?? 0
    const bitsPerChannel = Math.max(1, Math.floor(readFirstNumber(ifd.t258) ?? 8))
    const photometric = readFirstNumber(ifd.t262)
    const rawOrientation = Math.floor(readFirstNumber(ifd.t274) ?? 1)
    const orientation = rawOrientation >= 1 && rawOrientation <= 8 ? rawOrientation : 1
    valid.push({
      ifdIndex: i,
      ifd,
      width,
      height,
      bitsPerChannel,
      photometric,
      orientation,
      isReduced: (Math.floor(subfileType) & 1) !== 0
    })
  }

  const primary = valid.filter((item) => !item.isReduced)
  const chosen = primary.length > 0 ? primary : valid
  const safeMax = Math.max(1, Math.floor(maxPages))
  const truncated = chosen.length > safeMax
  return {
    pages: truncated ? chosen.slice(0, safeMax) : chosen,
    totalImagePages: chosen.length,
    truncated
  }
}

/** 按 EXIF/TIFF Orientation 标签（1..8）重排 RGBA8 像素缓冲区。 */
export function applyTiffOrientation(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  orientation: number
): { rgba: Uint8ClampedArray; width: number; height: number } {
  if (orientation <= 1 || orientation > 8) {
    return { rgba, width, height }
  }
  const swapsAxes = orientation >= 5
  const dstW = swapsAxes ? height : width
  const dstH = swapsAxes ? width : height
  const out = new Uint8ClampedArray(dstW * dstH * 4)

  for (let y = 0; y < height; y += 1) {
    const srcRow = y * width * 4
    for (let x = 0; x < width; x += 1) {
      let dx = x
      let dy = y
      switch (orientation) {
        case 2:
          dx = width - 1 - x
          dy = y
          break
        case 3:
          dx = width - 1 - x
          dy = height - 1 - y
          break
        case 4:
          dx = x
          dy = height - 1 - y
          break
        case 5:
          dx = y
          dy = x
          break
        case 6:
          dx = height - 1 - y
          dy = x
          break
        case 7:
          dx = height - 1 - y
          dy = width - 1 - x
          break
        case 8:
          dx = y
          dy = width - 1 - x
          break
      }
      const srcIdx = srcRow + x * 4
      const dstIdx = (dy * dstW + dx) * 4
      out[dstIdx] = rgba[srcIdx]
      out[dstIdx + 1] = rgba[srcIdx + 1]
      out[dstIdx + 2] = rgba[srcIdx + 2]
      out[dstIdx + 3] = rgba[srcIdx + 3]
    }
  }

  return { rgba: out, width: dstW, height: dstH }
}
