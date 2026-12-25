import { describe, expect, it } from 'vitest'
import * as UTIF from 'utif2'
import {
  TIFF_MAX_DECODE_SIDE,
  applyTiffOrientation,
  isTiffMagic,
  mapTiffColorMode,
  selectTiffPages,
  tiffDimsOk
} from '../../../shared/utils/previewExtTiff'
import {
  parsePreviewGuestEvent,
  previewExtensionIdForPath
} from '../../../shared/types/previewExtension'
import { getFileCategory } from '../../../shared/types/workbench'

function makeRgbaPattern(width: number, height: number, fillR: number, fillG: number, fillB: number, fillA = 255): Uint8Array {
  const out = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 4
    out[idx] = fillR
    out[idx + 1] = fillG
    out[idx + 2] = fillB
    out[idx + 3] = fillA
  }
  return out
}

describe('previewExtTiff pure helpers', () => {
  it('validates standard little-endian, big-endian, BigTIFF, and invalid headers', () => {
    expect(isTiffMagic(new Uint8Array([0x49, 0x49, 0x2a, 0x00]))).toEqual({
      valid: true,
      bigTiff: false,
      littleEndian: true
    })
    expect(isTiffMagic(new Uint8Array([0x4d, 0x4d, 0x00, 0x2a]))).toEqual({
      valid: true,
      bigTiff: false,
      littleEndian: false
    })
    expect(isTiffMagic(new Uint8Array([0x49, 0x49, 0x2b, 0x00]))).toEqual({
      valid: false,
      bigTiff: true,
      littleEndian: true
    })
    expect(isTiffMagic(new Uint8Array([0x4d, 0x4d, 0x00, 0x2b]))).toEqual({
      valid: false,
      bigTiff: true,
      littleEndian: false
    })
    expect(isTiffMagic(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toEqual({
      valid: false,
      bigTiff: false,
      littleEndian: false
    })
    expect(isTiffMagic(new Uint8Array([0x49, 0x49]))).toEqual({
      valid: false,
      bigTiff: false,
      littleEndian: false
    })
  })

  it('routes .tif and .tiff to category other and preview-tiff extension', () => {
    expect(getFileCategory('scan.tif')).toBe('other')
    expect(getFileCategory('scan.TIFF')).toBe('other')
    expect(previewExtensionIdForPath('foo/bar/scan.tif')).toBe('preview-tiff')
    expect(previewExtensionIdForPath('foo/bar/scan.TIFF')).toBe('preview-tiff')
    expect(previewExtensionIdForPath('foo/bar/photo.png')).toBeNull()
  })

  it('validates TIFF dimensions within safe decode bounds', () => {
    expect(tiffDimsOk(1024, 768)).toBe(true)
    expect(tiffDimsOk(0, 100)).toBe(false)
    expect(tiffDimsOk(-10, 100)).toBe(false)
    expect(tiffDimsOk(12.5, 100)).toBe(false)
    expect(tiffDimsOk(TIFF_MAX_DECODE_SIDE + 1, 10)).toBe(false)
    expect(tiffDimsOk(15000, 15000)).toBe(false)
    expect(tiffDimsOk(undefined, 100)).toBe(false)
  })

  it('maps PhotometricInterpretation values and warnings', () => {
    expect(mapTiffColorMode(0)).toEqual({ label: 'Grayscale' })
    expect(mapTiffColorMode(1)).toEqual({ label: 'Grayscale' })
    expect(mapTiffColorMode(2)).toEqual({ label: 'RGB' })
    expect(mapTiffColorMode(3)).toEqual({ label: 'Indexed' })
    expect(mapTiffColorMode(4)).toEqual({ label: 'Mask' })
    expect(mapTiffColorMode(5).label).toBe('CMYK')
    expect(mapTiffColorMode(5).warning).toBeTruthy()
    expect(mapTiffColorMode(6)).toEqual({ label: 'YCbCr' })
    expect(mapTiffColorMode(8).label).toBe('Lab')
    expect(mapTiffColorMode(8).warning).toBeTruthy()
    expect(mapTiffColorMode(99)).toEqual({ label: 'Unknown' })
  })

  it('filters non-image and thumbnail IFDs, falls back when all reduced, and enforces page cap', () => {
    const mixed = [
      { t256: [100], t257: [80], t254: [0], t258: [8, 8, 8], t262: [2] },
      { t256: [20], t257: [16], t254: [1] }, // thumbnail
      { t256: [0], t257: [0] }, // invalid
      { t305: ['Exif'] }, // non-image
      { t256: [200], t257: [100], t254: [0], t258: [16], t262: [1], t274: [6] }
    ]
    const selected = selectTiffPages(mixed, 10)
    expect(selected.totalImagePages).toBe(2)
    expect(selected.truncated).toBe(false)
    expect(selected.pages.map((p) => p.ifdIndex)).toEqual([0, 4])
    expect(selected.pages[1]).toMatchObject({
      width: 200,
      height: 100,
      bitsPerChannel: 16,
      photometric: 1,
      orientation: 6
    })

    const allReduced = [
      { t256: [64], t257: [64], t254: [1] },
      { t256: [32], t257: [32], t254: [1] }
    ]
    const fallback = selectTiffPages(allReduced, 10)
    expect(fallback.totalImagePages).toBe(2)
    expect(fallback.pages).toHaveLength(2)

    const capped = selectTiffPages(mixed, 1)
    expect(capped.truncated).toBe(true)
    expect(capped.totalImagePages).toBe(2)
    expect(capped.pages).toHaveLength(1)
  })

  it('applies EXIF/TIFF orientations 1 through 8 accurately', () => {
    // 2x3 source pixels indexed by unique red channel values:
    // row 0: [1, 2]
    // row 1: [3, 4]
    // row 2: [5, 6]
    const src = new Uint8ClampedArray([
      1, 0, 0, 255, 2, 0, 0, 255,
      3, 0, 0, 255, 4, 0, 0, 255,
      5, 0, 0, 255, 6, 0, 0, 255
    ])
    const reds = (res: { rgba: Uint8ClampedArray }): number[] => {
      const vals: number[] = []
      for (let i = 0; i < res.rgba.length; i += 4) vals.push(res.rgba[i])
      return vals
    }

    const o1 = applyTiffOrientation(src, 2, 3, 1)
    expect([o1.width, o1.height, reds(o1)]).toEqual([2, 3, [1, 2, 3, 4, 5, 6]])

    const o2 = applyTiffOrientation(src, 2, 3, 2)
    expect([o2.width, o2.height, reds(o2)]).toEqual([2, 3, [2, 1, 4, 3, 6, 5]])

    const o3 = applyTiffOrientation(src, 2, 3, 3)
    expect([o3.width, o3.height, reds(o3)]).toEqual([2, 3, [6, 5, 4, 3, 2, 1]])

    const o4 = applyTiffOrientation(src, 2, 3, 4)
    expect([o4.width, o4.height, reds(o4)]).toEqual([2, 3, [5, 6, 3, 4, 1, 2]])

    const o5 = applyTiffOrientation(src, 2, 3, 5)
    expect([o5.width, o5.height, reds(o5)]).toEqual([3, 2, [1, 3, 5, 2, 4, 6]])

    const o6 = applyTiffOrientation(src, 2, 3, 6)
    expect([o6.width, o6.height, reds(o6)]).toEqual([3, 2, [5, 3, 1, 6, 4, 2]])

    const o7 = applyTiffOrientation(src, 2, 3, 7)
    expect([o7.width, o7.height, reds(o7)]).toEqual([3, 2, [6, 4, 2, 5, 3, 1]])

    const o8 = applyTiffOrientation(src, 2, 3, 8)
    expect([o8.width, o8.height, reds(o8)]).toEqual([3, 2, [2, 4, 6, 1, 3, 5]])
  })

  it('sanitizes pageCount, pageIndex, width, and height in parsePreviewGuestEvent', () => {
    const loaded = parsePreviewGuestEvent(
      {
        type: 'loaded',
        loadToken: 'tok',
        layers: [],
        stats: {
          entities: 3,
          triangles: 0,
          segments: 0,
          texts: 0,
          width: 800,
          height: 600,
          colorMode: 'RGB',
          bitsPerChannel: 8,
          pageCount: 99_999
        },
        warnings: [],
        capabilities: { twoD: true, threeD: false, texts: false, canvas2d: true }
      },
      'tok'
    )
    expect(loaded).not.toBeNull()
    if (loaded?.type === 'loaded') {
      expect(loaded.stats.pageCount).toBe(10_000)
    }

    const viewState = parsePreviewGuestEvent(
      {
        type: 'view-state',
        loadToken: 'tok',
        mode: '2d',
        wireframe: false,
        pageIndex: 2.9,
        width: 1200,
        height: 900
      },
      'tok'
    )
    expect(viewState).toMatchObject({
      type: 'view-state',
      pageIndex: 2,
      width: 1200,
      height: 900
    })

    const badViewState = parsePreviewGuestEvent(
      {
        type: 'view-state',
        loadToken: 'tok',
        mode: '2d',
        wireframe: false,
        pageIndex: -1,
        width: 0,
        height: 2_000_000
      },
      'tok'
    )
    expect(badViewState).toEqual({
      type: 'view-state',
      loadToken: 'tok',
      mode: '2d',
      wireframe: false,
      height: 1_000_000
    })
  })
})

describe('utif2 single-page and multi-page round-trip', () => {
  it('decodes single-page TIFF encoded via utif2', () => {
    const rgba = makeRgbaPattern(2, 2, 12, 34, 56, 255)
    const encoded = UTIF.encodeImage(rgba, 2, 2)
    expect(isTiffMagic(new Uint8Array(encoded)).valid).toBe(true)

    const ifds = UTIF.decode(encoded)
    const selected = selectTiffPages(ifds as unknown as Record<string, unknown>[])
    expect(selected.pages).toHaveLength(1)

    const page = selected.pages[0].ifd as unknown as UTIF.IFD
    UTIF.decodeImage(encoded, page)
    expect(page.width).toBe(2)
    expect(page.height).toBe(2)
    expect(Array.from(UTIF.toRGBA8(page).slice(0, 4))).toEqual([12, 34, 56, 255])
  })

  it('decodes multi-page TIFF encoded via UTIF.encode and re-decodes after clearing ifd.data', () => {
    const page1Bytes = new Uint8Array(makeRgbaPattern(2, 2, 255, 0, 0, 255))
    const page2Bytes = new Uint8Array(makeRgbaPattern(3, 2, 0, 128, 255, 255))

    // Construct a minimal multi-IFD little-endian TIFF buffer (uncompressed RGBA8)
    const headerSize = 8
    const ifdEntryCount = 8
    const ifdSize = 2 + ifdEntryCount * 12 + 4
    const bpsSize = 8 // [8,8,8,8]
    const p1IfdOff = headerSize
    const p1BpsOff = p1IfdOff + ifdSize
    const p1DataOff = p1BpsOff + bpsSize
    const p2IfdOff = p1DataOff + page1Bytes.byteLength
    const p2BpsOff = p2IfdOff + ifdSize
    const p2DataOff = p2BpsOff + bpsSize
    const total = p2DataOff + page2Bytes.byteLength

    const buf = new ArrayBuffer(total)
    const view = new DataView(buf)
    const out = new Uint8Array(buf)

    // Header: II 42 firstIFD
    out[0] = 0x49
    out[1] = 0x49
    view.setUint16(2, 42, true)
    view.setUint32(4, p1IfdOff, true)

    const writeIfd = (offset: number, w: number, h: number, bpsOff: number, dataOff: number, byteLen: number, nextOff: number): void => {
      let pos = offset
      view.setUint16(pos, ifdEntryCount, true)
      pos += 2
      const entry = (tag: number, type: number, count: number, val: number): void => {
        view.setUint16(pos, tag, true)
        view.setUint16(pos + 2, type, true)
        view.setUint32(pos + 4, count, true)
        if (type === 3 && count === 1) {
          view.setUint16(pos + 8, val, true)
          view.setUint16(pos + 10, 0, true)
        } else {
          view.setUint32(pos + 8, val, true)
        }
        pos += 12
      }
      entry(256, 4, 1, w) // ImageWidth
      entry(257, 4, 1, h) // ImageLength
      entry(258, 3, 4, bpsOff) // BitsPerSample
      entry(259, 3, 1, 1) // Compression = none
      entry(262, 3, 1, 2) // Photometric = RGB
      entry(273, 4, 1, dataOff) // StripOffsets
      entry(277, 3, 1, 4) // SamplesPerPixel
      entry(279, 4, 1, byteLen) // StripByteCounts
      view.setUint32(pos, nextOff, true)
      for (let i = 0; i < 4; i += 1) view.setUint16(bpsOff + i * 2, 8, true)
    }

    writeIfd(p1IfdOff, 2, 2, p1BpsOff, p1DataOff, page1Bytes.byteLength, p2IfdOff)
    out.set(page1Bytes, p1DataOff)
    writeIfd(p2IfdOff, 3, 2, p2BpsOff, p2DataOff, page2Bytes.byteLength, 0)
    out.set(page2Bytes, p2DataOff)

    expect(isTiffMagic(out).valid).toBe(true)
    const ifds = UTIF.decode(buf)
    const selected = selectTiffPages(ifds as unknown as Record<string, unknown>[])
    expect(selected.pages).toHaveLength(2)

    const p0 = selected.pages[0].ifd as unknown as UTIF.IFD
    UTIF.decodeImage(buf, p0)
    expect(Array.from(UTIF.toRGBA8(p0).slice(0, 4))).toEqual([255, 0, 0, 255])
    delete (p0 as { data?: Uint8Array }).data

    const p1 = selected.pages[1].ifd as unknown as UTIF.IFD
    UTIF.decodeImage(buf, p1)
    expect([p1.width, p1.height]).toEqual([3, 2])
    expect(Array.from(UTIF.toRGBA8(p1).slice(0, 4))).toEqual([0, 128, 255, 255])

    // Re-decode page 0 after releasing cached strip data
    UTIF.decodeImage(buf, p0)
    expect(Array.from(UTIF.toRGBA8(p0).slice(0, 4))).toEqual([255, 0, 0, 255])
  })
})
