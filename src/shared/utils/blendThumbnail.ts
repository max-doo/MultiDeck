export interface BlendEmbeddedThumbnail {
  width: number
  height: number
  rgba: Uint8Array
  blenderVersion: string | null
}

const MAX_THUMB_DIMENSION = 2048
const MAX_THUMB_PIXELS = 4_194_304

/**
 * 从已解压的 `.blend` 块流字节中定位 `TEST` 缩略图块。
 * 严格遵循 Blender 官方 blendthumb 的读取规则：
 * - 旧版头 12 字节 + BHead（16 + 指针大小）
 * - Blender 5 新版头 17 字节 + BHead 32 字节（64 位长度）
 * - 只按块边界前进，遇到首个非 REND/TEST 块停止；
 * - TEST 数据前 8 字节为小端 uint32 width/height，像素为自下而上 RGBA。
 */
export function findBlendThumbnailBlock(raw: Uint8Array): BlendEmbeddedThumbnail | null {
  if (raw.byteLength < 32) return null
  const modern = isModernBlendHeader(raw)
  const headerSize = modern ? 17 : 12
  const ptrByte = raw[modern ? 9 : 7]
  const ptrSize = ptrByte === 0x2d ? 8 : ptrByte === 0x5f ? 4 : 0
  const endianChar = raw[modern ? 12 : 8]
  const littleEndian = endianChar === 0x76
  if (!ptrSize || !littleEndian) return null
  const bheadSize = modern ? 32 : 16 + ptrSize
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  let pos = headerSize
  let blocks = 0

  while (pos + bheadSize <= raw.byteLength && blocks < 64) {
    blocks += 1
    const code = String.fromCharCode(raw[pos], raw[pos + 1], raw[pos + 2], raw[pos + 3])
    const dataLen = modern
      ? Number(view.getBigUint64(pos + 16, true))
      : view.getUint32(pos + 4, true)
    if (!Number.isSafeInteger(dataLen) || dataLen < 0) return null
    const dataStart = pos + bheadSize
    if (dataStart + dataLen > raw.byteLength) return null

    if (code === 'TEST') {
      if (dataLen < 8) return null
      const width = view.getUint32(dataStart, true)
      const height = view.getUint32(dataStart + 4, true)
      if (
        width <= 0 ||
        height <= 0 ||
        width > MAX_THUMB_DIMENSION ||
        height > MAX_THUMB_DIMENSION ||
        width * height > MAX_THUMB_PIXELS
      ) {
        return null
      }
      if (dataLen - 8 !== width * height * 4) return null
      const source = raw.subarray(dataStart + 8, dataStart + dataLen)
      // Blender 存储顺序为自底向上：翻转为常规图片的自顶向下顺序
      const flipped = new Uint8Array(source.byteLength)
      const stride = width * 4
      for (let y = 0; y < height; y += 1) {
        const srcOffset = (height - 1 - y) * stride
        flipped.set(source.subarray(srcOffset, srcOffset + stride), y * stride)
      }
      return {
        width,
        height,
        rgba: flipped,
        blenderVersion: readBlendVersionString(raw)
      }
    }
    if (code !== 'REND') return null
    pos = dataStart + dataLen
  }
  return null
}

export function isModernBlendHeader(raw: Uint8Array): boolean {
  return (
    raw.byteLength >= 17 &&
    raw[0] === 0x42 &&
    raw[1] === 0x4c &&
    raw[2] === 0x45 &&
    raw[3] === 0x4e &&
    raw[4] === 0x44 &&
    raw[5] === 0x45 &&
    raw[6] === 0x52 &&
    raw[7] === 0x31 &&
    raw[8] === 0x37
  )
}

export function readBlendVersionString(raw: Uint8Array): string | null {
  if (raw.byteLength < 12) return null
  if (isModernBlendHeader(raw)) {
    return String.fromCharCode(raw[13], raw[14], raw[15], raw[16])
  }
  return String.fromCharCode(raw[9], raw[10], raw[11])
}

export function looksLikeZstd(raw: Uint8Array): boolean {
  return (
    raw.byteLength >= 4 &&
    raw[0] === 0x28 &&
    raw[1] === 0xb5 &&
    raw[2] === 0x2f &&
    raw[3] === 0xfd
  )
}

export function looksLikeGzip(raw: Uint8Array): boolean {
  return raw.byteLength >= 2 && raw[0] === 0x1f && raw[1] === 0x8b
}

/**
 * 在解出的前缀流里尽量找到完整 TEST 块，供流式解压遇到 EOF/停止信号时使用。
 */
export function extractPartialThumbnail(raw: Uint8Array): BlendEmbeddedThumbnail | null {
  if (!isModernBlendHeader(raw) && !(raw.byteLength > 8 && raw[0] === 0x42 && raw[1] === 0x4c)) return null
  const direct = findBlendThumbnailBlock(raw)
  if (direct) return direct
  const modern = isModernBlendHeader(raw)
  const bheadSize = modern ? 32 : 16 + (raw[modern ? 9 : 7] === 0x2d ? 8 : 4)
  let pos = modern ? 17 : 12
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  while (pos + bheadSize <= raw.byteLength) {
    const code = String.fromCharCode(raw[pos], raw[pos + 1], raw[pos + 2], raw[pos + 3])
    const dataLen = modern ? Number(view.getBigUint64(pos + 16, true)) : view.getUint32(pos + 4, true)
    const dataStart = pos + bheadSize
    if (!Number.isFinite(dataLen) || dataLen < 0 || dataStart + dataLen > raw.byteLength) return null
    if (code === 'TEST') return findBlendThumbnailBlock(raw)
    if (code !== 'REND') return null
    pos = dataStart + dataLen
  }
  return null
}
