/**
 * 无限画布节点卡片渲染器（一期全部节点类型 + 二期 image/video 只读占位）。
 */
import { memo, useEffect, useRef, useState, type PointerEvent } from 'react'
import type {
  CanvasAiNodeMultideck,
  CanvasAiTarget,
  CanvasExcerptMultideck,
  CanvasNode,
  CanvasRunSnapshot,
  CanvasSide
} from '../../../../../shared/types/canvas'
import { getFileCategory } from '../../../../../shared/types/workbench'
import { computeNodesBounds, groupContainsNode } from '../../../../../shared/utils/canvasFile'
import { AppIcon } from '../../icons/AppIcon'
import { WorkbenchDocumentIcon } from '../FileTypeIcon'
import { MarkdownRenderer } from '../agent/MarkdownRenderer'
import { usePlatformLogo } from './CanvasModelPicker'
import { CanvasMindmapPreview } from './CanvasMindmapPreview'

const COLOR_HEX: Record<string, string> = {
  '1': '#ef6666',
  '2': '#f59d55',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#3b82f6',
  '6': '#8b5cf6'
}

function baseName(p: string): string {
  return p.split('/').pop() || p
}

function resolveTint(color?: string): string | undefined {
  if (!color) return undefined
  return COLOR_HEX[color] ?? (/^#[0-9a-f]{6}$/i.test(color) ? color : undefined)
}

function targetLabelOf(target: CanvasAiTarget): string {
  return target.label || (target.kind === 'web' ? target.platformId : target.modelId)
}

interface SubCanvasSummary {
  nodes: Array<{ x: number; y: number; width: number; height: number; type: string }>
  contentCount: number
  groupCount: number
}

interface CanvasNodeCardProps {
  node: CanvasNode
  allNodes: readonly CanvasNode[]
  zIndex: number
  selected: boolean
  interactive?: boolean
  isWireTarget: boolean
  filePreviewText?: string
  fileImageUrl?: string
  /** 引用的文件在磁盘上已不存在（删除/移动），保留节点与连线并展示缺失态 */
  fileMissing?: boolean
  subCanvasSummary?: SubCanvasSummary
  activeRun?: CanvasRunSnapshot
  staleState: 'fresh' | 'stale' | 'missing'
  editingInline: boolean
  isDark: boolean
  workspacePath?: string
  onPointerDownNode: (ev: PointerEvent<HTMLDivElement>, node: CanvasNode, action: 'move' | 'resize' | CanvasSide) => void
  onDoubleClickNode: (node: CanvasNode) => void
  onTextDraft: (text: string, original: string) => void
  onCommitInlineText: (nodeId: string, nextText: string, original: string) => void
  onCancelInline: () => void
  onOpenFile: (relativePath: string) => void
  onOpenImageLightbox: (relativePath: string) => void
  onEnterSubCanvas: (relativePath: string) => void
  onOpenExternalUrl: (url: string) => void
  onRequestInlineEdit: (nodeId: string) => void
  onCancelRun: (runId: string) => void
  onSwitchAiVersion: (nodeId: string, delta: -1 | 1) => void
  onToggleInteractive?: (nodeId: string) => void
  onRemoveNode: (nodeId: string) => void
  onSaveFileInline?: (relativePath: string, nextContent: string, original: string) => Promise<boolean>
}

function renderMiniMindmap(
  md: string,
  interactive?: boolean,
  onExitInteractive?: () => void
): JSX.Element {
  return (
    <CanvasMindmapPreview
      markdown={md}
      interactive={interactive}
      onExitInteractive={onExitInteractive}
    />
  )
}

function renderSubCanvasMini(summary?: SubCanvasSummary): JSX.Element {
  if (!summary || summary.nodes.length === 0) {
    return (
      <div className="flex-1 min-h-[70px] rounded-lg border border-dashed border-border-subtle bg-surface-subtle flex items-center justify-center text-caption text-fg-muted">
        空白子画布
      </div>
    )
  }
  const b = computeNodesBounds(summary.nodes)
  const pad = 28
  const w = Math.max(120, b.width + pad * 2)
  const h = Math.max(80, b.height + pad * 2)
  return (
    <div className="flex-1 min-h-[70px] rounded-lg border border-dashed border-border-subtle bg-surface-subtle overflow-hidden">
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" className="w-full h-full">
        {summary.nodes.map((n, i) => (
          <rect
            key={i}
            x={n.x - b.x + pad}
            y={n.y - b.y + pad}
            width={n.width}
            height={n.height}
            rx={8}
            fill={n.type === 'group' ? 'rgba(139, 92, 246, 0.14)' : 'rgb(var(--color-surface-rgb))'}
            stroke={n.type === 'group' ? '#8b5cf6' : 'rgba(59, 130, 246, 0.5)'}
            strokeWidth={n.type === 'group' ? 4 : 3}
          />
        ))}
      </svg>
    </div>
  )
}

export const CanvasNodeCard = memo(function CanvasNodeCard({
  node,
  allNodes,
  zIndex,
  selected,
  interactive,
  isWireTarget,
  filePreviewText,
  fileImageUrl,
  fileMissing,
  subCanvasSummary,
  activeRun,
  staleState,
  editingInline,
  isDark,
  workspacePath,
  onPointerDownNode,
  onDoubleClickNode,
  onTextDraft,
  onCommitInlineText,
  onCancelInline,
  onOpenFile,
  onOpenImageLightbox,
  onEnterSubCanvas,
  onOpenExternalUrl,
  onRequestInlineEdit,
  onCancelRun,
  onSwitchAiVersion,
  onToggleInteractive,
  onRemoveNode,
  onSaveFileInline
}: CanvasNodeCardProps): JSX.Element {
  const platformLogo = usePlatformLogo()
  const [inlineVal, setInlineVal] = useState('')
  const inlineRef = useRef<HTMLTextAreaElement | null>(null)
  const isAi = Boolean(node.multideck && 'kind' in node.multideck && node.multideck.kind === 'ai-node')
  const isExcerpt = Boolean(node.multideck && 'kind' in node.multideck && node.multideck.kind === 'excerpt')
  const isPlainText = node.type === 'text' && !isAi && !isExcerpt
  const aiMd = isAi ? (node.multideck as CanvasAiNodeMultideck) : null
  const excerptMd = isExcerpt ? (node.multideck as CanvasExcerptMultideck) : null
  const tint = resolveTint(node.color)

  const inlineOriginal = useRef<string | null>(null)
  useEffect(() => {
    if (!editingInline) {
      inlineOriginal.current = null
      return
    }
    if (inlineOriginal.current !== null) return
    const startVal =
      node.type === 'text' ? node.text : node.type === 'file' ? (filePreviewText ?? '') : ''
    inlineOriginal.current = startVal
    setInlineVal(startVal)
    requestAnimationFrame(() => {
      inlineRef.current?.focus()
      const len = inlineRef.current?.value.length ?? 0
      inlineRef.current?.setSelectionRange(len, len)
    })
  }, [editingInline, node, filePreviewText])

  const isRunning = Boolean(activeRun && !['done', 'failed', 'cancelled'].includes(activeRun.phase))

  // 分组节点
  if (node.type === 'group') {
    const memberCount = allNodes.filter((n) => n.type !== 'group' && groupContainsNode(node, n)).length
    const groupColor = tint ?? '#3b82f6'
    return (
      <div
        data-canvas-node-id={node.id}
        className={`absolute rounded-2xl border border-dashed ${
          selected ? 'ring-2 ring-primary ring-offset-1' : ''
        } ${isWireTarget ? 'ring-2 ring-success' : ''}`}
        style={{
          left: node.x,
          top: node.y,
          width: node.width,
          height: node.height,
          zIndex: 0,
          backgroundColor: `${groupColor}12`,
          borderColor: `${groupColor}70`,
          cursor: 'move'
        }}
        onPointerDown={(e) => onPointerDownNode(e, node, 'move')}
        onDoubleClick={(e) => {
          e.stopPropagation()
          onDoubleClickNode(node)
        }}
      >
        <div
          className="absolute -top-6 left-1 flex items-center gap-1.5 text-label font-semibold text-fg-secondary whitespace-nowrap max-w-full"
        >
          <AppIcon name="inventory_2" size={14} className="shrink-0" />
          <span className="truncate">{node.label || '分组'}</span>
          <span className="text-tiny px-1.5 py-0.5 rounded-full bg-surface-active text-fg-muted font-normal">
            {memberCount} 项
          </span>
        </div>
        {(['left', 'right', 'top', 'bottom'] as CanvasSide[]).map((side) => (
          <div
            key={side}
            data-canvas-pin={side}
            className={`absolute w-3 h-3 rounded-full bg-primary-fill border-2 border-surface-solid opacity-0 hover:opacity-100 transition-opacity ${
              selected ? 'opacity-100' : ''
            }`}
            style={{
              cursor: 'crosshair',
              ...(side === 'left' ? { left: -6, top: 'calc(50% - 6px)' } : {}),
              ...(side === 'right' ? { right: -6, top: 'calc(50% - 6px)' } : {}),
              ...(side === 'top' ? { top: -6, left: 'calc(50% - 6px)' } : {}),
              ...(side === 'bottom' ? { bottom: -6, left: 'calc(50% - 6px)' } : {})
            }}
            onPointerDown={(e) => {
              e.stopPropagation()
              onPointerDownNode(e, node, side)
            }}
          />
        ))}
        {selected && (
          <div
            className="absolute -right-1.5 -bottom-1.5 w-3 h-3 rounded-sm bg-primary-fill border-2 border-surface-solid"
            style={{ cursor: 'nwse-resize' }}
            onPointerDown={(e) => {
              e.stopPropagation()
              onPointerDownNode(e, node, 'resize')
            }}
          />
        )}
      </div>
    )
  }

  const renderCardMarkdown = (content: string, isStreaming = false, className = 'p-2.5'): JSX.Element => (
    <div
      className={`flex-1 min-h-0 ${className} overflow-auto select-text [&_.text-body]:text-label [&_.text-body]:leading-relaxed [&_h1]:text-body-lg [&_h1]:font-semibold [&_h2]:text-body [&_h2]:font-semibold [&_h3]:text-label [&_h3]:font-semibold`}
      data-canvas-no-zoom
    >
      <MarkdownRenderer
        content={content}
        theme={isDark ? 'dark' : 'light'}
        cwd={workspacePath}
        isStreaming={isStreaming}
      />
    </div>
  )

  const renderCardBody = (): JSX.Element => {
    // 1. AI 节点（运行中 / 草稿 / 二期占位 / 已完成）
    if (aiMd) {
      if (aiMd.modality !== 'text') {
        return (
          <>
            <div className="h-9 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
              <AppIcon name={aiMd.modality === 'video' ? 'slideshow' : 'image'} size={14} className="text-accent-purple" />
              <span className="text-label font-semibold text-fg-primary truncate">
                {aiMd.modality === 'video' ? 'AI 视频节点' : 'AI 生图节点'}
              </span>
              <span className="text-tiny px-1.5 py-0.5 rounded-full bg-surface-active text-accent-purple shrink-0">
                只读预览
              </span>
            </div>
            <div className="flex-1 min-h-0 p-3 text-label text-fg-muted leading-relaxed overflow-auto" data-canvas-no-zoom>
              {node.type === 'text' && node.text ? (
                <div className="whitespace-pre-wrap text-fg-primary">{node.text}</div>
              ) : (
                <p>{node.type === 'file' ? node.file : '暂无预览'}</p>
              )}
            </div>
          </>
        )
      }

      const cfg = aiMd.current ?? aiMd.draft
      if (isRunning && activeRun) {
        return (
          <>
            <div className="h-8 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
              <AppIcon name="progress_activity" size={13} className="text-primary animate-spin shrink-0" />
              <span className="text-caption text-fg-secondary truncate">{activeRun.statusText || `${activeRun.modelLabel} 生成中…`}</span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => onCancelRun(activeRun.runId)}
                className="h-6 px-2 rounded-md text-caption text-danger hover:bg-surface-hover flex items-center gap-1 shrink-0"
              >
                <AppIcon name="stop" size={11} />
                <span>停止</span>
              </button>
            </div>
            {renderCardMarkdown(activeRun.preview || '等待首段回复…', true, 'p-3')}
          </>
        )
      }

      if (!aiMd.current) {
        const outputHint =
          cfg?.output === 'map'
            ? 'AI 思维导图卡片'
            : cfg?.output === 'file'
              ? 'AI 文档卡片'
              : 'AI 文字卡片'
        return (
          <div className="flex-1 min-h-0 p-4 flex flex-col items-center justify-center gap-1.5 text-center select-none">
            <AppIcon
              name={cfg?.output === 'map' ? 'diagram_flow_horizontal' : cfg?.output === 'file' ? 'note_add' : 'auto_awesome'}
              size={18}
              className="text-primary/70"
            />
            <div className="text-label font-medium text-fg-secondary">{outputHint}</div>
            <div className="text-tiny text-fg-muted">
              {selected ? '在下方输入提问并选择模型' : '点击卡片开始提问'}
            </div>
            {aiMd.error && (
              <div className="mt-1 max-w-full px-2 py-0.5 rounded-md bg-warning-tint/10 text-tiny text-warning truncate">
                {aiMd.error}
              </div>
            )}
          </div>
        )
      }

      // 已完成 AI 节点：卡片本体专注内容呈现，只保留必要的轻量信息
      const cur = aiMd.current
      const isMindmapFile = node.type === 'file' && node.file.toLowerCase().endsWith('.mindmap.md')
      const totalVersions = aiMd.history.length + 1
      const finishedLogo = cur.target.kind === 'web' ? platformLogo(cur.target.platformId) : undefined
      const showHeader = node.type === 'file' || staleState !== 'fresh'
      return (
        <>
          {showHeader && (
            <div className="h-7 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
              {node.type === 'file' ? (
                <WorkbenchDocumentIcon
                  node={{
                    id: node.file,
                    name: baseName(node.file),
                    path: node.file,
                    fullPath: node.file,
                    isDirectory: false,
                    extension: node.file.slice(node.file.lastIndexOf('.')).toLowerCase(),
                    category: getFileCategory(node.file)
                  }}
                  size={13}
                />
              ) : finishedLogo ? (
                <img src={finishedLogo} alt="" className="w-[13px] h-[13px] rounded object-contain shrink-0" draggable={false} />
              ) : (
                <AppIcon name="auto_awesome" size={12} className="text-primary shrink-0" />
              )}
              <span className="text-caption font-medium text-fg-secondary truncate">
                {node.type === 'file' ? baseName(node.file) : targetLabelOf(cur.target)}
              </span>
              {staleState !== 'fresh' && (
                <span className="text-tiny px-1.5 py-0.5 rounded-full bg-warning-tint/10 text-warning shrink-0">
                  {staleState === 'missing' ? '引用缺失' : '输入已更新'}
                </span>
              )}
              {node.type === 'file' && fileMissing && (
                <span className="text-tiny px-1.5 py-0.5 rounded-full bg-danger/10 text-danger shrink-0">
                  文件已删除
                </span>
              )}
              <span className="flex-1" />
              {node.type === 'file' && !fileMissing && isMindmapFile && (
                <button
                  type="button"
                  className={`w-5 h-5 flex items-center justify-center rounded transition-colors ${
                    interactive ? 'bg-primary-fill/15 text-primary' : 'hover:bg-surface-hover text-fg-muted hover:text-primary'
                  }`}
                  onClick={() => onToggleInteractive?.(node.id)}
                  title={interactive ? '退出导图交互 (Esc)' : '进入导图交互（内部缩放与平移）'}
                >
                  <AppIcon name="ads_click" size={12} />
                </button>
              )}
              {node.type === 'file' && !fileMissing && (
                <button
                  type="button"
                  className="w-5 h-5 flex items-center justify-center rounded hover:bg-surface-hover text-fg-muted hover:text-primary"
                  onClick={() => onOpenFile(node.file)}
                  title="在新标签页打开"
                >
                  <AppIcon name="open_in_new" size={12} />
                </button>
              )}
            </div>
          )}

          {node.type === 'file' && fileMissing ? (
            <div
              className="flex-1 min-h-0 p-3 flex flex-col items-center justify-center gap-1.5 text-center"
              data-canvas-no-zoom
            >
              <AppIcon name="warning" size={16} className="text-warning" />
              <div className="text-caption text-fg-muted leading-relaxed">
                输出文件已删除或移动，版本记录仍保留。
              </div>
              <div className="text-tiny text-fg-muted break-all">{node.file}</div>
            </div>
          ) : isMindmapFile && filePreviewText ? (
            renderMiniMindmap(filePreviewText, interactive, () => onToggleInteractive?.(node.id))
          ) : (
            renderCardMarkdown(
              node.type === 'file' ? filePreviewText || `文件：${node.file}` : node.type === 'text' ? node.text : node.url,
              false,
              'p-3'
            )
          )}

          {totalVersions > 1 && (
            <div className="h-6 shrink-0 px-2 border-t border-border-subtle flex items-center justify-end gap-0.5 text-tiny text-fg-muted">
              <button
                type="button"
                className="w-4 h-4 flex items-center justify-center rounded hover:bg-surface-hover"
                onClick={() => onSwitchAiVersion(node.id, -1)}
                title="上一版本"
              >
                <AppIcon name="chevron_left" size={11} />
              </button>
              <span className="tabular-nums">{totalVersions}版</span>
              <button
                type="button"
                className="w-4 h-4 flex items-center justify-center rounded hover:bg-surface-hover"
                onClick={() => onSwitchAiVersion(node.id, 1)}
                title="下一版本"
              >
                <AppIcon name="chevron_right" size={11} />
              </button>
            </div>
          )}
        </>
      )
    }

    // 2. 嵌套子画布节点（.canvas）
    if (node.type === 'file' && node.file.toLowerCase().endsWith('.canvas')) {
      return (
        <>
          <div className="h-8 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
            <AppIcon name="layers" size={14} className={fileMissing ? 'text-fg-muted' : 'text-accent-purple'} />
            <span className="text-caption font-semibold text-fg-primary truncate flex-1">
              {baseName(node.file).replace(/\.canvas$/i, '')}
            </span>
            {fileMissing ? (
              <span className="text-tiny px-1.5 py-0.5 rounded-full bg-danger/10 text-danger shrink-0">
                文件已删除
              </span>
            ) : (
              <span className="text-tiny px-1.5 py-0.5 rounded-full bg-surface-active text-accent-purple shrink-0">
                子画布
              </span>
            )}
          </div>
          {fileMissing ? (
            <div
              className="flex-1 min-h-0 p-3 flex flex-col items-center justify-center gap-2 text-center"
              data-canvas-no-zoom
            >
              <AppIcon name="warning" size={18} className="text-warning" />
              <div className="text-caption text-fg-muted leading-relaxed">
                子画布文件已删除或移动，节点与连线已保留。
              </div>
              <div className="text-tiny text-fg-muted break-all">{node.file}</div>
              <button
                type="button"
                onClick={() => onRemoveNode(node.id)}
                className="h-6 px-2 rounded-md border border-border-subtle bg-surface-solid text-caption text-danger hover:border-danger"
              >
                移除引用
              </button>
            </div>
          ) : (
            <div className="flex-1 min-h-0 p-2.5 flex flex-col gap-2">
              {renderSubCanvasMini(subCanvasSummary)}
              <div className="flex items-center text-tiny text-fg-muted">
                <span>
                  {subCanvasSummary ? `${subCanvasSummary.contentCount} 节点 · ${subCanvasSummary.groupCount} 分组` : '双击钻入'}
                </span>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => onEnterSubCanvas(node.file)}
                  className="h-6 px-2 rounded-md border border-border-subtle bg-surface-solid text-fg-primary hover:border-primary hover:text-primary flex items-center gap-1 text-caption"
                >
                  <AppIcon name="arrow_outward" size={12} />
                  <span>进入</span>
                </button>
              </div>
            </div>
          )}
        </>
      )
    }

    // 3. 普通文件节点
    if (node.type === 'file') {
      const cat = getFileCategory(node.file)
      if (fileMissing) {
        return (
          <>
            <div className="h-8 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
              <WorkbenchDocumentIcon
                node={{
                  id: node.file,
                  name: baseName(node.file),
                  path: node.file,
                  fullPath: node.file,
                  isDirectory: false,
                  extension: node.file.slice(node.file.lastIndexOf('.')).toLowerCase(),
                  category: cat
                }}
                size={14}
              />
              <span className="text-caption font-medium text-fg-primary truncate flex-1" title={node.file}>
                {baseName(node.file)}
              </span>
              <span className="text-tiny px-1.5 py-0.5 rounded-full bg-danger/10 text-danger shrink-0">
                文件已删除
              </span>
            </div>
            <div
              className="flex-1 min-h-0 p-3 flex flex-col items-center justify-center gap-2 text-center"
              data-canvas-no-zoom
            >
              <AppIcon name="warning" size={18} className="text-warning" />
              <div className="text-caption text-fg-muted leading-relaxed">
                文件已删除或移动，节点与连线已保留。
              </div>
              <div className="text-tiny text-fg-muted break-all">{node.file}</div>
              <button
                type="button"
                onClick={() => onRemoveNode(node.id)}
                className="h-6 px-2 rounded-md border border-border-subtle bg-surface-solid text-caption text-danger hover:border-danger"
              >
                移除引用
              </button>
            </div>
          </>
        )
      }
      const isMd = cat === 'markdown'
      const isImage = cat === 'image'
      const isMindmap = cat === 'mindmap'
      const isShortMd = isMd && filePreviewText !== undefined && filePreviewText.length <= 6000
      return (
        <>
          <div className="h-8 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
            <WorkbenchDocumentIcon
              node={{
                id: node.file,
                name: baseName(node.file),
                path: node.file,
                fullPath: node.file,
                isDirectory: false,
                extension: node.file.slice(node.file.lastIndexOf('.')).toLowerCase(),
                category: cat
              }}
              size={14}
            />
            <span className="text-caption font-medium text-fg-primary truncate flex-1" title={node.file}>
              {baseName(node.file)}
            </span>
            {isShortMd && (
              <button
                type="button"
                onClick={() => onRequestInlineEdit(node.id)}
                className="w-6 h-6 flex items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-primary"
                title="画布内轻编辑短 Markdown"
              >
                <AppIcon name="edit" size={12} />
              </button>
            )}
            {isMindmap && !fileMissing && (
              <button
                type="button"
                onClick={() => onToggleInteractive?.(node.id)}
                className={`w-6 h-6 flex items-center justify-center rounded transition-colors ${
                  interactive ? 'bg-primary-fill/15 text-primary' : 'text-fg-muted hover:bg-surface-hover hover:text-primary'
                }`}
                title={interactive ? '退出导图交互 (Esc)' : '进入导图交互（内部缩放与平移）'}
              >
                <AppIcon name="ads_click" size={13} />
              </button>
            )}
            {isImage ? (
              <button
                type="button"
                onClick={() => onOpenImageLightbox(node.file)}
                className="w-6 h-6 flex items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-primary"
                title="灯箱查看大图（也可双击图片）"
              >
                <AppIcon name="zoom_in" size={13} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenFile(node.file)}
                className="w-6 h-6 flex items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-primary"
                title="在新标签页打开"
              >
                <AppIcon name="open_in_new" size={13} />
              </button>
            )}
          </div>
          {editingInline && isMd ? (
            <textarea
              ref={inlineRef}
              data-canvas-no-zoom
              value={inlineVal}
              onChange={(e) => setInlineVal(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  inlineOriginal.current = null
                  onCancelInline()
                }
                if ((e.key === 'Enter' || e.key.toLowerCase() === 's') && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  e.currentTarget.blur()
                }
              }}
              onBlur={() => {
                const original = inlineOriginal.current
                if (original !== null && onSaveFileInline && inlineVal !== original) {
                  void onSaveFileInline(node.file, inlineVal, original).then((saved) => {
                    if (saved) onCancelInline()
                  })
                } else {
                  onCancelInline()
                }
              }}
              className="flex-1 min-h-0 w-full resize-none p-2.5 text-label text-fg-primary bg-surface-subtle outline-none select-text leading-relaxed"
            />
          ) : isImage && fileImageUrl ? (
            <img
              src={fileImageUrl}
              alt={baseName(node.file)}
              draggable={false}
              className="flex-1 min-h-0 w-full h-full object-cover bg-surface-subtle"
            />
          ) : isMindmap && filePreviewText ? (
            renderMiniMindmap(filePreviewText, interactive, () => onToggleInteractive?.(node.id))
          ) : isMd && filePreviewText !== undefined ? (
            renderCardMarkdown(filePreviewText.slice(0, 6000))
          ) : (
            <div
              className="flex-1 min-h-0 p-2.5 text-label text-fg-secondary whitespace-pre-wrap overflow-auto select-text leading-relaxed"
              data-canvas-no-zoom
            >
              {filePreviewText !== undefined
                ? filePreviewText.slice(0, 1800)
                : cat === 'pdf'
                  ? 'PDF 文档（双击或点右上角在新标签查看）'
                  : cat === 'media'
                    ? '音视频文件（双击或点右上角打开预览）'
                    : `文件引用：${node.file}`}
            </div>
          )}
        </>
      )
    }

    // 4. 网页链接节点
    if (node.type === 'link') {
      return (
        <>
          <div className="h-8 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
            <AppIcon name="link" size={13} className="text-accent-cyan" />
            <span className="text-caption font-medium text-fg-primary truncate flex-1">网页链接</span>
            <button
              type="button"
              onClick={() => onOpenExternalUrl(node.url)}
              className="w-6 h-6 flex items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-primary"
              title="打开链接"
            >
              <AppIcon name="open_in_new" size={12} />
            </button>
          </div>
          <div className="flex-1 min-h-0 p-3 text-caption text-accent-blue break-all overflow-auto select-text" data-canvas-no-zoom>
            {node.url}
          </div>
        </>
      )
    }

    // 5. 摘录卡片
    if (excerptMd) {
      const src = excerptMd.source
      const badge =
        src.type === 'web-ai'
          ? `${src.platform || '网页 AI'} 摘录`
          : src.type === 'browser'
            ? '网页摘录'
            : src.path
              ? `摘自 ${baseName(src.path)}`
              : '摘录'
      return (
        <>
          <div className="h-8 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
            <AppIcon name="format_quote" size={13} className="text-accent-cyan" />
            <span className="text-tiny px-1.5 py-0.5 rounded-full bg-surface-active text-accent-cyan truncate">
              {badge}
            </span>
            <span className="flex-1" />
            {src.path && (
              <button
                type="button"
                className="w-6 h-6 flex items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-primary"
                onClick={() => onOpenFile(src.path!)}
                title="在新标签页打开原文"
              >
                <AppIcon name="open_in_new" size={12} />
              </button>
            )}
          </div>
          {renderCardMarkdown(node.text)}
          <div className="h-6 shrink-0 px-2.5 border-t border-border-subtle bg-surface-subtle text-tiny text-fg-muted flex items-center gap-1">
            <AppIcon name="pin_drop" size={11} className="shrink-0" />
            <span className="truncate">{src.url || src.path || '静态快照'}</span>
          </div>
        </>
      )
    }

    // 6. 普通文本卡片
    return editingInline ? (
      <textarea
        ref={inlineRef}
        data-canvas-no-zoom
        value={inlineVal}
        onChange={(e) => {
          setInlineVal(e.target.value)
          onTextDraft(e.target.value, inlineOriginal.current ?? '')
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            inlineOriginal.current = null
            onCancelInline()
          }
          if ((e.key === 'Enter' || e.key.toLowerCase() === 's') && (e.ctrlKey || e.metaKey)) {
            e.preventDefault()
            e.currentTarget.blur()
          }
        }}
        onBlur={() => {
          if (inlineOriginal.current === null) return
          if (inlineVal === inlineOriginal.current && inlineVal) onCancelInline()
          else onCommitInlineText(node.id, inlineVal, inlineOriginal.current)
        }}
        placeholder="输入笔记内容（Ctrl+Enter 结束）…"
        className="flex-1 min-h-0 w-full resize-none p-2.5 text-body text-fg-primary bg-transparent outline-none select-text leading-relaxed"
      />
    ) : (
      <div
        className="px-2.5 py-1 overflow-visible select-text whitespace-pre [&_.text-body]:whitespace-pre [&_.text-body]:leading-normal"
        data-canvas-no-zoom
      >
        {node.text ? (
          <MarkdownRenderer content={node.text} theme={isDark ? 'dark' : 'light'} cwd={workspacePath} />
        ) : (
          <span className="text-label text-fg-muted">双击编辑文本卡片…</span>
        )}
      </div>
    )
  }

  return (
    <div
      data-canvas-node-id={node.id}
      className={`group/card absolute rounded-xl border bg-surface-solid shadow-sm flex flex-col ${
        interactive
          ? 'ring-2 ring-success ring-offset-1 border-success'
          : selected
            ? 'ring-2 ring-primary ring-offset-1 border-primary'
            : isWireTarget
              ? 'ring-2 ring-success border-success'
              : 'border-border-subtle'
      }`}
      style={{
        left: node.x,
        top: node.y,
        width: node.width,
        height: node.height,
        minWidth: isPlainText && !editingInline ? 'min-content' : isPlainText ? 160 : undefined,
        minHeight: isPlainText && !editingInline ? 'min-content' : isPlainText ? 48 : undefined,
        zIndex: selected ? 10000 : zIndex,
        backgroundImage: tint && !isAi ? `linear-gradient(${tint}18, ${tint}18)` : undefined,
        borderColor: tint && !selected && !isWireTarget ? `${tint}70` : undefined,
        cursor: 'move'
      }}
      onPointerDown={(e) => onPointerDownNode(e, node, 'move')}
      onDoubleClick={(e) => {
        e.stopPropagation()
        if (!(e.target as Element).closest('button,input,textarea,select,a,[data-canvas-no-drag]')) onDoubleClickNode(node)
      }}
    >
      <div
        className={
          isPlainText && !editingInline
            ? 'flex flex-col rounded-[11px]'
            : 'flex-1 min-h-0 flex flex-col overflow-hidden rounded-[11px]'
        }
      >
        {renderCardBody()}
      </div>

      {/* 四边连线圆点 */}
      {(['left', 'right', 'top', 'bottom'] as CanvasSide[]).map((side) => (
        <div
          key={side}
          data-canvas-pin={side}
          title="拖动连线或创建下游节点"
          className={`absolute w-3 h-3 rounded-full bg-primary-fill border-2 border-surface-solid transition-opacity ${
            selected
              ? 'opacity-100'
              : 'opacity-0 group-hover/card:opacity-100'
          }`}
          style={{
            cursor: 'crosshair',
            zIndex: 5,
            ...(side === 'left' ? { left: -6, top: 'calc(50% - 6px)' } : {}),
            ...(side === 'right' ? { right: -6, top: 'calc(50% - 6px)' } : {}),
            ...(side === 'top' ? { top: -6, left: 'calc(50% - 6px)' } : {}),
            ...(side === 'bottom' ? { bottom: -6, left: 'calc(50% - 6px)' } : {})
          }}
          onPointerDown={(e) => {
            e.stopPropagation()
            onPointerDownNode(e, node, side)
          }}
        />
      ))}

      {selected && (
        <div
          className="absolute -right-1.5 -bottom-1.5 w-3 h-3 rounded-sm bg-primary-fill border-2 border-surface-solid"
          style={{ cursor: 'nwse-resize', zIndex: 5 }}
          onPointerDown={(e) => {
            e.stopPropagation()
            onPointerDownNode(e, node, 'resize')
          }}
        />
      )}
    </div>
  )
})
