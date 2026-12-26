import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { parseBitmapDimensions, probeBitmapDimensions } from './imageDimensions'

function makePngHeader(width: number, height: number): Buffer {
  const buf = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

function makeGifHeader(width: number, height: number, version: '87a' | '89a' = '89a'): Buffer {
  const buf = Buffer.alloc(10)
  buf.write(`GIF${version}`, 0, 'ascii')
  buf.writeUInt16LE(width, 6)
  buf.writeUInt16LE(height, 8)
  return buf
}

function makeBmpHeader(width: number, height: number, core = false): Buffer {
  const buf = Buffer.alloc(26)
  buf.write('BM', 0, 'ascii')
  if (core) {
    buf.writeInt32LE(12, 14)
    buf.writeUInt16LE(width, 18)
    buf.writeUInt16LE(height, 20)
  } else {
    buf.writeInt32LE(40, 14)
    buf.writeInt32LE(width, 18)
    buf.writeInt32LE(height, 22)
  }
  return buf
}

function makeJpegHeader(width: number, height: number, sofMarker = 0xc0): Buffer {
  // SOI + APP1(dummy) + SOF + SOS
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66,
    0xff, sofMarker, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xda
  ])
}

function makeWebpVp8x(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8X', 12, 'ascii')
  buf.writeUInt32LE(10, 16)
  const wm1 = width - 1
  const hm1 = height - 1
  buf[24] = wm1 & 0xff
  buf[25] = (wm1 >> 8) & 0xff
  buf[26] = (wm1 >> 16) & 0xff
  buf[27] = hm1 & 0xff
  buf[28] = (hm1 >> 8) & 0xff
  buf[29] = (hm1 >> 16) & 0xff
  return buf
}

function makeWebpVp8(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8 ', 12, 'ascii')
  buf[23] = 0x9d
  buf[24] = 0x01
  buf[25] = 0x2a
  buf.writeUInt16LE(width & 0x3fff, 26)
  buf.writeUInt16LE(height & 0x3fff, 28)
  return buf
}

function makeWebpVp8l(width: number, height: number): Buffer {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'ascii')
  buf.write('WEBP', 8, 'ascii')
  buf.write('VP8L', 12, 'ascii')
  buf[20] = 0x2f
  const wm1 = width - 1
  const hm1 = height - 1
  const packed = ((hm1 & 0x3fff) << 14) | (wm1 & 0x3fff)
  buf.writeUInt32LE(packed >>> 0, 21)
  return buf
}

describe('imageDimensions', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('parses PNG, GIF, BMP, JPEG, and WebP headers', () => {
    expect(parseBitmapDimensions(makePngHeader(1920, 1080), '.png')).toEqual({ width: 1920, height: 1080 })
    expect(parseBitmapDimensions(makePngHeader(20000, 10000), '.png')).toEqual({ width: 20000, height: 10000 })
    expect(parseBitmapDimensions(makeGifHeader(640, 480, '87a'), '.gif')).toEqual({ width: 640, height: 480 })
    expect(parseBitmapDimensions(makeGifHeader(320, 240, '89a'), '.gif')).toEqual({ width: 320, height: 240 })
    expect(parseBitmapDimensions(makeBmpHeader(800, 600, true), '.bmp')).toEqual({ width: 800, height: 600 })
    expect(parseBitmapDimensions(makeBmpHeader(1024, -768, false), '.bmp')).toEqual({ width: 1024, height: 768 })
    expect(parseBitmapDimensions(makeJpegHeader(4032, 3024, 0xc0), '.jpg')).toEqual({ width: 4032, height: 3024 })
    expect(parseBitmapDimensions(makeJpegHeader(2048, 1536, 0xc2), '.jpeg')).toEqual({ width: 2048, height: 1536 })
    expect(parseBitmapDimensions(makeWebpVp8x(1280, 720), '.webp')).toEqual({ width: 1280, height: 720 })
    expect(parseBitmapDimensions(makeWebpVp8(800, 600), '.webp')).toEqual({ width: 800, height: 600 })
    expect(parseBitmapDimensions(makeWebpVp8l(512, 256), '.webp')).toEqual({ width: 512, height: 256 })
  })

  it('fails open with null on truncated, corrupt, or unknown data', () => {
    expect(parseBitmapDimensions(Buffer.alloc(0), '.png')).toBeNull()
    expect(parseBitmapDimensions(Buffer.from('not an image'), '.png')).toBeNull()
    expect(parseBitmapDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xda]), '.jpg')).toBeNull()
    expect(parseBitmapDimensions(makePngHeader(0, 100), '.png')).toBeNull()
    expect(parseBitmapDimensions(Buffer.from('opaque'), '.avif')).toBeNull()
  })

  it('probes only the file head from disk', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'img-dims-'))
    tempDirs.push(dir)
    const file = path.join(dir, 'big-header.png')
    await writeFile(file, Buffer.concat([makePngHeader(18000, 9000), Buffer.alloc(1024)]))
    expect(await probeBitmapDimensions(file, '.png')).toEqual({ width: 18000, height: 9000 })
    expect(await probeBitmapDimensions(path.join(dir, 'missing.png'), '.png')).toBeNull()
  })
})
