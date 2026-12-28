// 自由工作台「无限画布（Canvas）」内置预设与模板纯函数 helper（零 DOM / Electron 依赖）
import type {
  FreeLayoutPreset,
  FreeLayoutTemplate,
  FreeMindmapPaneState
} from '../../../shared/types/freeWorkbench'

export const CANVAS_BUILTIN_PRESET_ID = 'builtin-canvas'
export const CANVAS_PRESET_NAME = '无限画布（Canvas）'

export function createCanvasGraphicPaneState(
  id: string,
  vaultPath: string | null = null
): FreeMindmapPaneState {
  return {
    id,
    type: 'mindmap',
    vaultPath,
    activeMindmapId: null,
    libraryOpen: true,
    libraryWidth: 260,
    defaultGraphicKind: 'canvas'
  }
}

export function buildCanvasBuiltinPreset(
  paneId: string,
  updatedAt = Date.now()
): FreeLayoutPreset {
  const pane = createCanvasGraphicPaneState(paneId, null)
  return {
    id: CANVAS_BUILTIN_PRESET_ID,
    name: CANVAS_PRESET_NAME,
    showUnifiedBar: false,
    layout: { kind: 'leaf', paneId },
    panes: { [paneId]: pane },
    updatedAt
  }
}

export function resolveNewPresetMeta(
  name: string,
  template: FreeLayoutTemplate,
  showUnifiedBar: boolean,
  existingCount: number
): { name: string; showUnifiedBar: boolean } {
  const trimmed = name.trim()
  if (template === 'canvas') {
    return {
      name: trimmed || CANVAS_PRESET_NAME,
      showUnifiedBar: false
    }
  }
  return {
    name: trimmed || `新布局 ${existingCount + 1}`,
    showUnifiedBar
  }
}

/** 补齐缺失内置预设时保持老用户既有顺序，将新增预设追加至末尾。 */
export function mergeSeededBuiltinPresets(
  existing: FreeLayoutPreset[],
  seeds: FreeLayoutPreset[]
): FreeLayoutPreset[] {
  return [...existing, ...seeds]
}
