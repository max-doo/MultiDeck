// 图示面板运行态辅助：独立 store 键、关闭前冲刷、新建三类文件、跨外壳「打开」路由。

import type { GraphicKind, GraphicTarget } from '../../../../shared/utils/graphicTarget'
import { createGraphicTarget, graphicKindMenuMeta } from '../../../../shared/utils/graphicTarget'
import { FREE_MAX_PANES } from '../../../../shared/types/freeWorkbench'
import { getWorkbenchPaneStore, useWorkbenchStore } from '../../store/workbenchStore'
import { useFreeWorkbenchStore, selectOrderedPanes } from '../../store/freeWorkbenchStore'
import { useAppStore } from '../../store/appStore'
import { useCanvasDocStore } from '../workbench/canvas/canvasDocStore'

export function graphicTabStoreKey(hostKey: string, targetKey: string): string {
  return `gfx:${hostKey}:${targetKey}`
}

/** 关闭/切换标签前调用（组件仍挂载、保存句柄有效），尽力冲刷未落盘内容。 */
export async function flushGraphicTabStore(storeKey: string, target: GraphicTarget): Promise<boolean> {
  const api = getWorkbenchPaneStore(storeKey)
  if (!api || api.getState().activeFileReadOnly) return true
  try {
    if (target.kind === 'canvas') {
      return await useCanvasDocStore.getState().flushSave(target.rootPath, target.relativePath)
    }
    const state = api.getState()
    if (!state.activeFilePath || (target.kind === 'drawio' && !state.isDirty) || (target.kind === 'mindmap' && !state.mindmapSaveHandler)) return true
    return (await state.saveActiveFile()).saved
  } catch {
    return false
  }
}

/** 在普通「文件标签」中打开图示目标；跨工作区无可用文件面板时退化系统默认程序。 */
export async function openGraphicInFileLabel(target: GraphicTarget): Promise<void> {
  const productMode = useAppStore.getState().productMode
  const sameRoot = (a: string | null | undefined, b: string): boolean =>
    (a || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === b.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

  if (productMode === 'free_workbench') {
    const free = useFreeWorkbenchStore.getState()
    const filePane = selectOrderedPanes(free).find(
      (item) => item.type === 'file' && sameRoot(item.vaultPath, target.rootPath)
    )
    if (filePane) {
      const { getOrCreateFilePaneStore } = await import('../../store/workbenchStore')
      const storeApi = getOrCreateFilePaneStore(filePane.id)
      await storeApi.getState().openFile(target.relativePath, { forcePermanent: true })
      free.setFocusedPane(filePane.id)
      return
    }
  } else {
    const legacy = useWorkbenchStore.getState()
    if (sameRoot(legacy.workspacePath, target.rootPath)) {
      await legacy.openFile(target.relativePath, { forcePermanent: true })
      return
    }
  }
  await window.api.workbench.openInSystem(target.rootPath, target.relativePath)
}

/** 在指定工作区根下创建对应图示类型的空白文件（带合法种子内容），重名自动追加序号。 */
export async function createGraphicFile(
  rootPath: string,
  kind: GraphicKind
): Promise<{ target?: GraphicTarget; error?: string }> {
  const meta = graphicKindMenuMeta(kind)
  const parentDir = kind === 'mindmap' ? 'mindmaps' : ''
  const ext = meta.extension
  const stem = meta.defaultName.endsWith(ext) ? meta.defaultName.slice(0, -ext.length) : meta.defaultName
  for (let i = 0; i < 50; i += 1) {
    const fileName = i === 0 ? meta.defaultName : `${stem} ${i + 1}${ext}`
    const relPath = parentDir ? `${parentDir}/${fileName}` : fileName
    const res = await window.api.workbench.createNode(rootPath, relPath, 'file')
    if (res.success) {
      const target = createGraphicTarget(rootPath, res.data?.path || relPath)
      if (target) return { target }
      return { error: '创建成功但文件路径无效' }
    }
    if (!res.error?.includes('已存在')) return { error: res.error || '创建文件失败' }
  }
  return { error: '同名文件过多，请换个名称重试' }
}

// ── KB 图示槽位「外部投递打开目标」事件：配合 store 持久化，处理已挂载时同目标重复投递切回文件视图 ──
export const KB_GRAPHIC_OPEN_EVENT = 'multideck:kb-graphic-open'

/** 文件树/外部右键「在图示面板打开」入口。 */
export function routeOpenGraphicTarget(target: GraphicTarget): void {
  if (useAppStore.getState().productMode === 'free_workbench') {
    const free = useFreeWorkbenchStore.getState()
    const ordered = selectOrderedPanes(free)
    const candidates = ordered.filter((item) => item.type === 'mindmap')
    let paneId: string | undefined =
      candidates.find((item) => item.graphicTabs?.some((t) => t.key === target.key))?.id ||
      candidates.find((item) =>
        (item.vaultPath || '').replace(/\\/g, '/').toLowerCase() === target.rootPath.replace(/\\/g, '/').toLowerCase()
      )?.id ||
      candidates[0]?.id

    if (!paneId) {
      const countBefore = ordered.length
      if (countBefore >= FREE_MAX_PANES) {
        void openGraphicInFileLabel(target)
        return
      }
      const idsBefore = new Set(Object.keys(free.panes))
      free.addPane('mindmap')
      const after = useFreeWorkbenchStore.getState()
      paneId = Object.keys(after.panes).find((id) => !idsBefore.has(id) && after.panes[id]?.type === 'mindmap')
    }
    if (!paneId) return

    const latest = useFreeWorkbenchStore.getState()
    const pane = latest.panes[paneId]
    if (!pane || pane.type !== 'mindmap') return
    const nextTabs = pane.graphicTabs?.some((t) => t.key === target.key)
      ? pane.graphicTabs
      : [...(pane.graphicTabs || []), target]
    latest.updateMindmapPane(paneId, {
      graphicTabs: nextTabs,
      activeGraphicKey: target.key,
      ...(pane.vaultPath ? {} : { vaultPath: target.rootPath })
    })
    latest.setFocusedPane(paneId)
    return
  }

  // 文档工作台：激活「图示」单例槽位并投递目标
  const legacy = useWorkbenchStore.getState()
  const panelId = legacy.routeKbPanel('mindmap')
  if (!panelId) {
    void openGraphicInFileLabel(target)
    return
  }
  legacy.updateKbPanelGraphic(panelId, target)
  window.dispatchEvent(new CustomEvent(KB_GRAPHIC_OPEN_EVENT, { detail: { panelId, target } }))
}
