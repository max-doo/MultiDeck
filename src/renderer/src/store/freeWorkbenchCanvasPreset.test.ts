import { describe, expect, it } from 'vitest'
import {
  buildCanvasBuiltinPreset,
  CANVAS_BUILTIN_PRESET_ID,
  CANVAS_PRESET_NAME,
  createCanvasGraphicPaneState,
  mergeSeededBuiltinPresets,
  resolveNewPresetMeta
} from './freeWorkbenchCanvasPreset'
import type { FreeLayoutPreset } from '../../../shared/types/freeWorkbench'

describe('freeWorkbenchCanvasPreset', () => {
  it('creates a single full-size unified graphic pane defaulting to canvas', () => {
    const preset = buildCanvasBuiltinPreset('pane-canvas-1', 1234)
    expect(preset.id).toBe(CANVAS_BUILTIN_PRESET_ID)
    expect(preset.name).toBe(CANVAS_PRESET_NAME)
    expect(preset.showUnifiedBar).toBe(false)
    expect(preset.layout).toEqual({ kind: 'leaf', paneId: 'pane-canvas-1' })
    expect(Object.keys(preset.panes)).toEqual(['pane-canvas-1'])
    expect(preset.panes['pane-canvas-1']).toEqual(
      createCanvasGraphicPaneState('pane-canvas-1', null)
    )
    expect(preset.panes['pane-canvas-1']).toMatchObject({
      type: 'mindmap',
      defaultGraphicKind: 'canvas',
      libraryOpen: true
    })
  })

  it('defaults canvas template name and hides unified bar while preserving other templates', () => {
    expect(resolveNewPresetMeta('', 'canvas', true, 4)).toEqual({
      name: CANVAS_PRESET_NAME,
      showUnifiedBar: false
    })
    expect(resolveNewPresetMeta('  项目白板  ', 'canvas', true, 4)).toEqual({
      name: '项目白板',
      showUnifiedBar: false
    })
    expect(resolveNewPresetMeta('', 'two_cols', true, 4)).toEqual({
      name: '新布局 5',
      showUnifiedBar: true
    })
  })

  it('appends newly seeded builtin presets after existing user presets', () => {
    const existing: FreeLayoutPreset[] = [
      {
        id: 'builtin-compare',
        name: '多 AI 并排',
        showUnifiedBar: true,
        layout: { kind: 'leaf', paneId: 'p1' },
        panes: { p1: { id: 'p1', type: 'empty' } },
        updatedAt: 1
      }
    ]
    const canvasSeed = buildCanvasBuiltinPreset('p2', 2)
    expect(mergeSeededBuiltinPresets(existing, [canvasSeed]).map((p) => p.id)).toEqual([
      'builtin-compare',
      CANVAS_BUILTIN_PRESET_ID
    ])
  })
})
