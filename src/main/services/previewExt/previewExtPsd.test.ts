import { describe, expect, it } from 'vitest'
import { initializeCanvas, readPsd, writePsdBuffer, type Psd } from 'ag-psd'
import {
  computePreviewScale,
  downsampleRgba,
  flattenPsdLayers,
  hasValidCompositeImage,
  isPsdMagic,
  isSameHiddenSet,
  mapPsdBlendModeToCanvasOp,
  mapPsdColorMode
} from '../../../shared/utils/previewExtPsd'
import {
  parsePreviewGuestEvent,
  previewExtensionIdForPath
} from '../../../shared/types/previewExtension'

function makeSolidImageData(width: number, height: number, r: number, g: number, b: number, a = 255) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 4
    data[idx] = r
    data[idx + 1] = g
    data[idx + 2] = b
    data[idx + 3] = a
  }
  return { width, height, data }
}

describe('previewExtPsd pure helpers', () => {
  it('validates PSD/PSB magic headers', () => {
    expect(isPsdMagic(new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x01]))).toEqual({
      valid: true,
      isPsb: false
    })
    expect(isPsdMagic(new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x02]))).toEqual({
      valid: true,
      isPsb: true
    })
    expect(isPsdMagic(new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x03]))).toEqual({
      valid: false,
      isPsb: false
    })
    expect(isPsdMagic(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toEqual({
      valid: false,
      isPsb: false
    })
  })

  it('maps extension paths for .psd and .psb', () => {
    expect(previewExtensionIdForPath('foo/bar/design.PSD')).toBe('preview-psd')
    expect(previewExtensionIdForPath('foo/bar/large.psb')).toBe('preview-psd')
    expect(previewExtensionIdForPath('foo/bar/art.ai')).toBeNull()
  })

  it('maps color modes and blend modes accurately', () => {
    expect(mapPsdColorMode(0)).toBe('Bitmap')
    expect(mapPsdColorMode(1)).toBe('Grayscale')
    expect(mapPsdColorMode(3)).toBe('RGB')
    expect(mapPsdColorMode(4)).toBe('CMYK')
    expect(mapPsdColorMode(9)).toBe('Lab')
    expect(mapPsdColorMode(99)).toBe('Unknown')

    expect(mapPsdBlendModeToCanvasOp('normal')).toEqual({ op: 'source-over', approximate: false })
    expect(mapPsdBlendModeToCanvasOp('pass through')).toEqual({ op: 'source-over', approximate: false })
    expect(mapPsdBlendModeToCanvasOp('multiply')).toEqual({ op: 'multiply', approximate: false })
    expect(mapPsdBlendModeToCanvasOp('screen')).toEqual({ op: 'screen', approximate: false })
    expect(mapPsdBlendModeToCanvasOp('linear dodge')).toEqual({ op: 'source-over', approximate: true })
    expect(mapPsdBlendModeToCanvasOp('dissolve')).toEqual({ op: 'source-over', approximate: true })
  })

  it('computes preview scale without upscaling and respects side/pixel caps', () => {
    expect(computePreviewScale(800, 600)).toEqual({
      scale: 1,
      targetWidth: 800,
      targetHeight: 600,
      downsampled: false
    })

    const wide = computePreviewScale(16384, 4096)
    expect(wide.downsampled).toBe(true)
    expect(wide.targetWidth).toBe(8192)
    expect(wide.targetHeight).toBe(2048)

    const dense = computePreviewScale(8000, 8000)
    expect(dense.downsampled).toBe(true)
    expect(dense.targetWidth * dense.targetHeight).toBeLessThanOrEqual(36_000_000)
  })

  it('downsamples RGBA buffers with premultiplied box averaging', () => {
    const src = new Uint8ClampedArray([
      255, 0, 0, 255, 0, 0, 0, 0,
      0, 0, 0, 0, 255, 0, 0, 255
    ])
    const out = downsampleRgba(src, 2, 2, 1, 1)
    expect(Array.from(out)).toEqual([255, 0, 0, 128])
  })

  it('validates composite image availability including hasRealMergedData', () => {
    const validImg = makeSolidImageData(4, 4, 10, 20, 30)
    expect(hasValidCompositeImage({ imageData: validImg })).toEqual({ usable: true })
    expect(
      hasValidCompositeImage({
        imageData: validImg,
        imageResources: { versionInfo: { hasRealMergedData: true } }
      })
    ).toEqual({ usable: true })
    expect(
      hasValidCompositeImage({
        imageData: validImg,
        imageResources: { versionInfo: { hasRealMergedData: false } }
      })
    ).toEqual({ usable: false, reason: 'not-real-merged' })
    expect(hasValidCompositeImage({})).toEqual({ usable: false, reason: 'missing' })
  })

  it('flattens layers in Photoshop top-to-bottom order with unique IDs and ancestor chains', () => {
    const result = flattenPsdLayers([
      { id: 1, name: 'Background', left: 0, top: 0, right: 100, bottom: 100 },
      {
        id: 2,
        name: 'Group',
        hidden: true,
        children: [
          { id: 3, name: 'Dup', left: 0, top: 0, right: 50, bottom: 50 },
          { id: 4, name: 'Dup', hidden: true, left: 10, top: 10, right: 60, bottom: 60 }
        ]
      }
    ])

    expect(result.totalLayerCount).toBe(4)
    expect(result.totalLeafPixels).toBe(100 * 100 + 50 * 50 + 50 * 50)
    expect(result.layers.map((l) => l.name)).toEqual(['Group', 'Dup', 'Dup', 'Background'])
    expect(result.layers.map((l) => l.depth)).toEqual([0, 1, 1, 0])
    expect(result.layers[0].isGroup).toBe(true)
    expect(new Set(result.layers.map((l) => l.id)).size).toBe(4)
    expect(result.layers[1].ancestorIds).toEqual([result.layers[0].id])
    expect(result.layers[2].ancestorIds).toEqual([result.layers[0].id])
    expect(result.defaultHiddenIds).toEqual([result.layers[0].id, result.layers[1].id])
    expect(result.layers[3].paintOrder).toBe(0)
    expect(result.layers[2].paintOrder).toBe(1)
    expect(result.layers[1].paintOrder).toBe(2)
    expect(result.layers[0].paintOrder).toBe(3)
    expect(isSameHiddenSet([result.layers[1].id, result.layers[0].id], result.defaultHiddenIds)).toBe(true)
    expect(isSameHiddenSet([result.layers[0].id], result.defaultHiddenIds)).toBe(false)
  })

  it('sanitizes new optional 2D canvas fields in parsePreviewGuestEvent', () => {
    const loaded = parsePreviewGuestEvent(
      {
        type: 'loaded',
        loadToken: 'tok',
        layers: [
          {
            id: 'l-1',
            name: 'Layer 1',
            color: [255, 0, 0],
            depth: 99,
            isGroup: true,
            defaultHidden: true
          }
        ],
        stats: {
          entities: 1,
          triangles: 0,
          segments: 0,
          texts: 0,
          width: 1920,
          height: 1080,
          colorMode: 'RGB',
          bitsPerChannel: 8,
          layerCount: 1
        },
        warnings: [],
        capabilities: { twoD: true, threeD: false, texts: false, canvas2d: true }
      },
      'tok'
    )
    expect(loaded).not.toBeNull()
    if (loaded?.type === 'loaded') {
      expect(loaded.capabilities.canvas2d).toBe(true)
      expect(loaded.layers[0]).toMatchObject({ id: 'l-1', depth: 12, isGroup: true, defaultHidden: true })
      expect(loaded.stats).toMatchObject({ width: 1920, height: 1080, colorMode: 'RGB', bitsPerChannel: 8 })
    }

    const viewState = parsePreviewGuestEvent(
      {
        type: 'view-state',
        loadToken: 'tok',
        mode: '2d',
        wireframe: false,
        zoom: 999,
        checkerboard: false,
        composited: true,
        runtimeWarning: 'approximate'
      },
      'tok'
    )
    expect(viewState).toMatchObject({
      type: 'view-state',
      zoom: 64,
      checkerboard: false,
      composited: true,
      runtimeWarning: 'approximate'
    })
  })
})

describe('ag-psd round-trip for PSD and PSB', () => {
  // Node 测试环境无 DOM / OffscreenCanvas：提供纯内存 ImageData 工厂供 ag-psd 使用。
  initializeCanvas(
    () => {
      throw new Error('canvas should not be needed with useImageData: true')
    },
    (width, height) =>
      ({ width, height, data: new Uint8ClampedArray(width * height * 4) }) as unknown as ImageData
  )

  it('reads layered PSD with group, hidden layer, and composite image', () => {
    const doc: Psd = {
      width: 64,
      height: 48,
      colorMode: 3,
      bitsPerChannel: 8,
      imageData: makeSolidImageData(64, 48, 20, 40, 60),
      imageResources: {
        versionInfo: {
          hasRealMergedData: true,
          writerName: 'Test',
          readerName: 'Test',
          fileVersion: 1
        }
      },
      children: [
        {
          name: 'Base',
          left: 0,
          top: 0,
          right: 64,
          bottom: 48,
          imageData: makeSolidImageData(64, 48, 255, 255, 255)
        },
        {
          name: 'OverlayGroup',
          opened: true,
          children: [
            {
              name: 'HiddenHint',
              hidden: true,
              left: 0,
              top: 0,
              right: 32,
              bottom: 24,
              opacity: 0.5,
              imageData: makeSolidImageData(32, 24, 255, 0, 0)
            }
          ]
        }
      ]
    }

    const buf = writePsdBuffer(doc)
    expect(isPsdMagic(buf)).toEqual({ valid: true, isPsb: false })

    const parsed = readPsd(buf, { useImageData: true, skipThumbnail: true, logMissingFeatures: false })
    expect(parsed.width).toBe(64)
    expect(parsed.height).toBe(48)
    expect(hasValidCompositeImage(parsed)).toEqual({ usable: true })
    const flat = flattenPsdLayers(parsed.children)
    expect(flat.layers.map((l) => l.name)).toEqual(['OverlayGroup', 'HiddenHint', 'Base'])
    expect(flat.defaultHiddenIds).toEqual([flat.layers[1].id])
  })

  it('detects missing real merged data when hasRealMergedData is false', () => {
    const doc: Psd = {
      width: 32,
      height: 32,
      colorMode: 3,
      bitsPerChannel: 8,
      imageData: makeSolidImageData(32, 32, 255, 255, 255),
      imageResources: {
        versionInfo: {
          hasRealMergedData: false,
          writerName: 'Test',
          readerName: 'Test',
          fileVersion: 1
        }
      },
      children: [
        {
          name: 'Art',
          left: 0,
          top: 0,
          right: 32,
          bottom: 32,
          imageData: makeSolidImageData(32, 32, 0, 128, 255)
        }
      ]
    }

    const buf = writePsdBuffer(doc)
    const parsed = readPsd(buf, { useImageData: true, skipThumbnail: true, logMissingFeatures: false })
    expect(hasValidCompositeImage(parsed)).toEqual({ usable: false, reason: 'not-real-merged' })
  })

  it('reads PSB (Large Document Format) written via ag-psd', () => {
    const doc: Psd = {
      width: 40,
      height: 30,
      colorMode: 3,
      bitsPerChannel: 8,
      imageData: makeSolidImageData(40, 30, 80, 120, 200),
      children: [
        {
          name: 'Layer',
          left: 0,
          top: 0,
          right: 40,
          bottom: 30,
          imageData: makeSolidImageData(40, 30, 80, 120, 200)
        }
      ]
    }

    const buf = writePsdBuffer(doc, { psb: true })
    expect(isPsdMagic(buf)).toEqual({ valid: true, isPsb: true })
    const parsed = readPsd(buf, { useImageData: true, skipThumbnail: true, logMissingFeatures: false })
    expect(parsed.width).toBe(40)
    expect(parsed.height).toBe(30)
    expect(hasValidCompositeImage(parsed)).toEqual({ usable: true })
  })
})
