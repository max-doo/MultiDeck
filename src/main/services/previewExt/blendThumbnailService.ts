import { open } from 'node:fs/promises'
import { createGunzip, crc32, deflateSync } from 'node:zlib'
import * as zlib from 'node:zlib'
import type { Duplex } from 'node:stream'
import {
  extractPartialThumbnail,
  findBlendThumbnailBlock,
  looksLikeGzip,
  looksLikeZstd,
  type BlendEmbeddedThumbnail
} from '../../../shared/utils/blendThumbnail'

const PREFIX_READ_BYTES = 4 * 1024 * 1024
const MAX_DECOMPRESSED_FOR_THUMB = 8 * 1024 * 1024

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([length, body, crc])
}

export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, rowStart + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

async function inflatePrefix(compressed: Buffer, kind: 'zstd' | 'gzip'): Promise<Buffer> {
  const createZstd = (zlib as unknown as { createZstdDecompress?: () => Duplex }).createZstdDecompress
  if (kind === 'zstd' && !createZstd) return compressed
  const stream: Duplex = kind === 'zstd' && createZstd ? createZstd() : createGunzip()
  return new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      resolve(total > MAX_DECOMPRESSED_FOR_THUMB ? Buffer.concat(chunks, MAX_DECOMPRESSED_FOR_THUMB) : Buffer.concat(chunks, total))
    }
    stream.on('data', (chunk: Buffer | string) => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      chunks.push(buf)
      total += buf.byteLength
      if (extractPartialThumbnail(Buffer.concat(chunks, total)) || total >= MAX_DECOMPRESSED_FOR_THUMB) {
        stream.destroy()
        finish()
      }
    })
    stream.on('error', finish)
    stream.on('end', finish)
    stream.on('close', finish)
    stream.end(compressed)
  })
}

export async function extractBlendThumbnailFromFile(
  filePath: string
): Promise<{ png: Buffer; thumbnail: BlendEmbeddedThumbnail } | null> {
  const handle = await open(filePath, 'r')
  let prefix: Buffer
  try {
    const info = await handle.stat()
    const size = Math.min(info.size, PREFIX_READ_BYTES)
    prefix = Buffer.alloc(size)
    await handle.read(prefix, 0, size, 0)
  } finally {
    await handle.close()
  }

  let thumb: BlendEmbeddedThumbnail | null = null
  if (looksLikeZstd(prefix)) {
    const decoded = await inflatePrefix(prefix, 'zstd')
    thumb = findBlendThumbnailBlock(decoded) ?? extractPartialThumbnail(decoded)
  } else if (looksLikeGzip(prefix)) {
    const decoded = await inflatePrefix(prefix, 'gzip')
    thumb = findBlendThumbnailBlock(decoded) ?? extractPartialThumbnail(decoded)
  } else {
    thumb = findBlendThumbnailBlock(new Uint8Array(prefix))
  }
  if (!thumb) return null
  return { png: encodeRgbaPng(thumb.width, thumb.height, thumb.rgba), thumbnail: thumb }
}
