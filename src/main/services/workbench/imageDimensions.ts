/**
 * 轻量位图文件头尺寸探测（无第三方依赖、仅读前 64KB）。
 *
 * 用于在不解码整张图片的情况下识别高压缩比炸弹位图（如 2MB PNG 解出 >1GB RGBA）。
 * 损坏或未知格式统一 fail-open 返回 null，避免误杀合法图片。
 * 本模块位于 services/workbench/ 下，禁止反向导入 workbenchService.ts。
 */
import { open } from 'fs/promises'

export interface BitmapDimensions {
  width: number
  height: number
}

const PROBE_HEAD_BYTES = 64 * 1024

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1]
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function readU24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  )
}

function readI32LE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)
  )
}

function validDims(width: number, height: number): BitmapDimensions | null {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width <= 0 || height <= 0) return null
  return { width: Math.trunc(width), height: Math.trunc(height) }
}

function parsePng(bytes: Uint8Array): BitmapDimensions | null {
  if (bytes.length < 24) return null
  // PNG 签名 8 字节 + length(4) + 'IHDR'(4) + width(4) + height(4)
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  ) {
    return null
  }
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null
  }
  return validDims(readU32BE(bytes, 16), readU32BE(bytes, 20))
}

function parseGif(bytes: Uint8Array): BitmapDimensions | null {
  if (bytes.length < 10) return null
  // 'GIF87a' 或 'GIF89a'
  if (
    bytes[0] !== 0x47 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x38 ||
    (bytes[4] !== 0x37 && bytes[4] !== 0x39) ||
    bytes[5] !== 0x61
  ) {
    return null
  }
  return validDims(readU16LE(bytes, 6), readU16LE(bytes, 8))
}

function parseBmp(bytes: Uint8Array): BitmapDimensions | null {
  if (bytes.length < 26) return null
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null
  const headerSize = readI32LE(bytes, 14)
  // BITMAPCOREHEADER (12 字节)：宽高为 16 位无符号
  if (headerSize === 12) {
    return validDims(readU16LE(bytes, 18), readU16LE(bytes, 20))
  }
  // BITMAPINFOHEADER 及以上：宽高为 32 位有符号（高度可为负表示自顶向下）
  const width = readI32LE(bytes, 18)
  const height = Math.abs(readI32LE(bytes, 22))
  return validDims(width, height)
}

function parseWebp(bytes: Uint8Array): BitmapDimensions | null {
  if (bytes.length < 30) return null
  // 'RIFF' ???? 'WEBP'
  if (
    bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50
  ) {
    return null
  }
  const c0 = bytes[12]
  const c1 = bytes[13]
  const c2 = bytes[14]
  const c3 = bytes[15]
  // 'VP8X' 扩展头：24 位宽高减 1，位于偏移 24..29
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    return validDims(readU24LE(bytes, 24) + 1, readU24LE(bytes, 27) + 1)
  }
  // 'VP8 ' 有损：帧头 3 字节后跟 start code 0x9d 0x01 0x2a，再后 14 位宽高
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    const width = readU16LE(bytes, 26) & 0x3fff
    const height = readU16LE(bytes, 28) & 0x3fff
    return validDims(width, height)
  }
  // 'VP8L' 无损：偏移 20 为签名 0x2f，后 4 字节打包 14 位 (width-1) 与 14 位 (height-1)
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c) {
    if (bytes[20] !== 0x2f) return null
    const b0 = bytes[21]
    const b1 = bytes[22]
    const b2 = bytes[23]
    const b3 = bytes[24]
    const width = 1 + (((b1 & 0x3f) << 8) | b0)
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
    return validDims(width, height)
  }
  return null
}

function isJpegSofMarker(marker: number): boolean {
  // SOF0..SOF15，排除 DHT (0xC4)、JPG (0xC8)、DAC (0xCC)
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  )
}

function parseJpeg(bytes: Uint8Array): BitmapDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset < bytes.length) {
    // 跳过填充的 0xFF 字节
    while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1
    if (offset >= bytes.length) return null
    const marker = bytes[offset++]
    // 独立无载荷标记：RST0-RST7 (0xD0-0xD7)、SOI (0xD8)、TEM (0x01)、 stuffed 0x00
    if (marker === 0x00 || marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue
    }
    // EOI / SOS 之后为熵编码扫描数据，不再含 SOF 帧头
    if (marker === 0xd9 || marker === 0xda) return null
    if (offset + 2 > bytes.length) return null
    const segmentLength = readU16BE(bytes, offset)
    if (segmentLength < 2) return null
    if (isJpegSofMarker(marker)) {
      if (offset + 7 > bytes.length) return null
      const height = readU16BE(bytes, offset + 3)
      const width = readU16BE(bytes, offset + 5)
      return validDims(width, height)
    }
    offset += segmentLength
  }
  return null
}

/**
 * 解析常见位图文件头中的宽高；扩展名提示优先，未命中或扩展名不符时回退魔数嗅探。
 */
export function parseBitmapDimensions(bytes: Uint8Array, ext = ''): BitmapDimensions | null {
  const lower = ext.toLowerCase()
  if (lower === '.png') return parsePng(bytes)
  if (lower === '.jpg' || lower === '.jpeg') return parseJpeg(bytes)
  if (lower === '.gif') return parseGif(bytes)
  if (lower === '.webp') return parseWebp(bytes)
  if (lower === '.bmp') return parseBmp(bytes)
  return parsePng(bytes) ?? parseJpeg(bytes) ?? parseGif(bytes) ?? parseWebp(bytes) ?? parseBmp(bytes)
}

/**
 * 从磁盘只读文件前 64KB 探测位图宽高；任何读取错误或未知格式均 fail-open 返回 null。
 */
export async function probeBitmapDimensions(
  filePath: string,
  ext: string
): Promise<BitmapDimensions | null> {
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, 'r')
    const buffer = Buffer.allocUnsafe(PROBE_HEAD_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, PROBE_HEAD_BYTES, 0)
    if (bytesRead <= 0) return null
    return parseBitmapDimensions(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead), ext)
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => undefined)
  }
}
