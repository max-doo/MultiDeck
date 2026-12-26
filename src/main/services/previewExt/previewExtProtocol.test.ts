import { describe, expect, it } from 'vitest'
import { isPreviewExtPermissionAllowed } from './previewExtProtocol'

describe('isPreviewExtPermissionAllowed', () => {
  it('仅对 workbench-file://preview-ext 来源放行 pointerLock', () => {
    expect(
      isPreviewExtPermissionAllowed(
        'pointerLock',
        'workbench-file://preview-ext/preview-3dm/1.0.0/index.html'
      )
    ).toBe(true)
    expect(
      isPreviewExtPermissionAllowed('pointerLock', 'workbench-file://preview-ext')
    ).toBe(true)
  })

  it('拒绝其他权限与非 preview-ext 来源', () => {
    expect(
      isPreviewExtPermissionAllowed(
        'fullscreen',
        'workbench-file://preview-ext/preview-3dm/1.0.0/index.html'
      )
    ).toBe(false)
    expect(
      isPreviewExtPermissionAllowed(
        'media',
        'workbench-file://preview-ext/preview-3dm/1.0.0/index.html'
      )
    ).toBe(false)
    expect(
      isPreviewExtPermissionAllowed(
        'clipboard-read',
        'workbench-file://preview-ext/preview-3dm/1.0.0/index.html'
      )
    ).toBe(false)
    expect(
      isPreviewExtPermissionAllowed('pointerLock', 'workbench-file://local/index.html')
    ).toBe(false)
    expect(
      isPreviewExtPermissionAllowed('pointerLock', 'https://example.com')
    ).toBe(false)
    expect(isPreviewExtPermissionAllowed('pointerLock', '')).toBe(false)
  })
})
