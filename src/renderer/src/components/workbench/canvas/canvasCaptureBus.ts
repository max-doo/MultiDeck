/**
 * 跨面板 → 无限画布投递总线（模块级单例，零 store 循环依赖）。
 * 负责记录当前挂载/活跃的画布实例，并路由：
 * - 文件树「添加到当前画布」
 * - 网页 AI 回复 / 浏览器划词「摘入画布」
 */
import { canvasPathKey } from '../../../../../shared/utils/canvasFile'
import type { CanvasExcerptSource } from '../../../../../shared/types/canvas'
import type { WorkbenchFileNode } from '../../../../../shared/types/workbench'

export interface CanvasInstanceHandle {
  workspacePath: string
  canvasPath: string
  addFiles: (nodes: WorkbenchFileNode[]) => void
  addExcerpt: (text: string, source: CanvasExcerptSource) => void
  lastActiveAt: number
}

let activationOrder = 0
const handles = new Map<string, CanvasInstanceHandle>()

function normalizeRoot(root: string): string {
  return canvasPathKey(root, window.api.platform)
}

export function registerCanvasHandle(id: string, handle: CanvasInstanceHandle): () => void {
  handles.set(id, handle)
  return () => {
    handles.delete(id)
  }
}

export function touchCanvasHandle(id: string): void {
  const h = handles.get(id)
  if (h) h.lastActiveAt = ++activationOrder
}

export function getActiveCanvasHandle(workspacePath?: string | null): CanvasInstanceHandle | null {
  const targetRoot = workspacePath ? normalizeRoot(workspacePath) : null
  let best: CanvasInstanceHandle | null = null
  for (const h of handles.values()) {
    if (targetRoot && normalizeRoot(h.workspacePath) !== targetRoot) continue
    if (!best || h.lastActiveAt > best.lastActiveAt) best = h
  }
  return best
}

export function hasActiveCanvasForWorkspace(workspacePath?: string | null): boolean {
  return getActiveCanvasHandle(workspacePath) !== null
}

export function requestAddFilesToCanvas(workspacePath: string, nodes: WorkbenchFileNode[]): boolean {
  const target = getActiveCanvasHandle(workspacePath)
  if (!target) return false
  target.addFiles(nodes)
  return true
}

export function requestAddExcerptToCanvas(
  text: string,
  source: CanvasExcerptSource,
  workspacePath?: string | null
): boolean {
  const target = getActiveCanvasHandle(workspacePath)
  if (!target) return false
  target.addExcerpt(text, source)
  return true
}
