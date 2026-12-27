// 图示面板（思维导图 .mindmap.md / 无限画布 .canvas / 流程图 .drawio）的跨格式目标模型与纯函数工具。
//
// 设计约束：
// - 文件是唯一落盘权威，目标身份 = (rootPath, relativePath) 路径对，不另造第二套文件身份；
// - key 仅作面板内标签去重与持久化索引（root 比较沿用大小写不敏感、正斜杠、去尾斜杠约定）；
// - 容器内部枚举（KbPanelKind / FreePaneType）仍沿用 'mindmap'，仅展示名升级为「图示」/「图示面板」。

import { CREATE_FILE_KIND_DEFAULTS } from '../types/workbench'

export type GraphicKind = 'mindmap' | 'canvas' | 'drawio'

export interface GraphicTarget {
  /** `${normalizeRootCompare(rootPath)}::${posixRelativePath}` */
  key: string
  kind: GraphicKind
  rootPath: string
  relativePath: string
}

export const GRAPHIC_KINDS: GraphicKind[] = ['mindmap', 'canvas', 'drawio']

/** 图示面板 AI 创作/来源生成虚拟标签的固定 key（不是文件路径，不传给 openFile）。 */
export const GRAPHIC_COMPOSER_TAB_KEY = '__graphic_composer__'

export const GRAPHIC_KIND_LABELS: Record<GraphicKind, { label: string; shortLabel: string }> = {
  mindmap: { label: '思维导图', shortLabel: '导图' },
  canvas: { label: '无限画布', shortLabel: '画布' },
  drawio: { label: '流程图', shortLabel: '流程图' }
}

export const GRAPHIC_PANEL_TITLE = '图示面板'
export const GRAPHIC_PANEL_SHORT_TITLE = '图示'

export function graphicKindOfPath(filePath: string): GraphicKind | null {
  const lower = filePath.replace(/\\/g, '/').toLowerCase()
  if (lower.endsWith('.mindmap.md')) return 'mindmap'
  if (lower.endsWith('.canvas')) return 'canvas'
  if (lower.endsWith('.drawio') || lower.endsWith('.dio')) return 'drawio'
  return null
}

export function normalizeGraphicRootCompare(rootPath: string): string {
  return rootPath.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/** 落盘/IO 使用的根路径规范化：统一正斜杠，保留盘符根（如 D:/）不被削成 D:。 */
export function normalizeGraphicRootPath(rootPath: string): string {
  const posix = rootPath.trim().replace(/\\/g, '/')
  if (/^[A-Za-z]:\/$/.test(posix) || posix === '/') return posix
  return posix.replace(/\/+$/, '')
}

export function normalizeGraphicRelativePath(relativePath: string): string {
  return relativePath.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '')
}

export function graphicTargetKey(rootPath: string, relativePath: string): string {
  return `${normalizeGraphicRootCompare(rootPath)}::${normalizeGraphicRelativePath(relativePath)}`
}

export function createGraphicTarget(rootPath: string, relativePath: string): GraphicTarget | null {
  const kind = graphicKindOfPath(relativePath)
  const cleanRoot = normalizeGraphicRootPath(rootPath || '')
  const cleanRel = normalizeGraphicRelativePath(relativePath || '')
  if (!kind || !cleanRoot || !cleanRel) return null
  if (cleanRel.split('/').some(part => part === '..') || /^[A-Za-z]:/.test(cleanRel)) return null
  return {
    key: graphicTargetKey(cleanRoot, cleanRel),
    kind,
    rootPath: cleanRoot,
    relativePath: cleanRel
  }
}

/** 标签栏展示名：去掉扩展名后缀的文件茎（同名文件由 title/路径提示区分）。 */
export function graphicTargetFileStem(target: Pick<GraphicTarget, 'relativePath'>): string {
  const name = target.relativePath.split('/').pop() || target.relativePath
  return name.replace(/\.mindmap\.md$/i, '').replace(/\.canvas$/i, '').replace(/\.(drawio|dio)$/i, '')
}

export function graphicKindMenuMeta(kind: GraphicKind): { defaultName: string; extension: string; menuLabel: string } {
  return CREATE_FILE_KIND_DEFAULTS[kind]
}

export function sanitizeGraphicTarget(raw: unknown): GraphicTarget | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Partial<GraphicTarget>
  if (typeof item.rootPath !== 'string' || typeof item.relativePath !== 'string') return null
  return createGraphicTarget(item.rootPath, item.relativePath)
}

export function sanitizeGraphicTargets(raw: unknown, maxCount = 40): GraphicTarget[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: GraphicTarget[] = []
  for (const item of raw) {
    const target = sanitizeGraphicTarget(item)
    if (!target || seen.has(target.key)) continue
    seen.add(target.key)
    out.push(target)
    if (out.length >= maxCount) break
  }
  return out
}
