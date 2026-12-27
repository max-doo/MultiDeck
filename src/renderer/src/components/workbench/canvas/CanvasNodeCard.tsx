/**
 * 无限画布节点卡片渲染器（一期全部节点类型 + 二期 image/video 只读占位）。
 */
import { memo, useEffect, useRef, useState, type PointerEvent } from 'react'
import type {
  CanvasAiNodeMultideck,
  CanvasAiOutputMode,
  CanvasAiTarget,
  CanvasExcerptMultideck,
  CanvasNode,
  CanvasRunSnapshot,
  CanvasSide,
  CanvasTargetOption
} from '../../../../../shared/types/canvas'
import { CANVAS_OUTPUT_DIR } from '../../../../../shared/types/canvas'
import { MINDMAPS_DIR } from '../../../../../shared/utils/mindmapFile'
import { getFileCategory } from '../../../../../shared/types/workbench'
import { computeNodesBounds, groupContainsNode } from '../../../../../shared/utils/canvasFile'
import { AppIcon } from '../../icons/AppIcon'
import { WorkbenchDocumentIcon } from '../FileTypeIcon'
import { MarkdownRenderer } from '../agent/MarkdownRenderer'

const COLOR_HEX: Record<string, string> = {
  '1': '#ef6666',
  '2': '#f59d55',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#3b82f6',
  '6': '#8b5cf6'
}

const OUTPUT_LABELS: Record<CanvasAiOutputMode, string> = {
  text: '文字卡片',
  file: 'Markdown 文档',
  map: '思维导图',
  image: '图片',
  video: '视频'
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

function formatOutputDir(output: CanvasAiOutputMode, outputDir?: string): string {
  if (outputDir !== undefined) return outputDir || '工作区根目录'
  return output === 'map' ? MINDMAPS_DIR : CANVAS_OUTPUT_DIR
}

interface SubCanvasSummary {
  nodes: Array<{ x: number; y: number; width: number; height: number; type: string }>
  contentCount: number
  groupCount: number
}

interface CanvasNodeCardProps {
  node: CanvasNode
  allNodes: readonly CanvasNode[]
  byId: ReadonlyMap<string, CanvasNode>
  zIndex: number
  selected: boolean
  isWireTarget: boolean
  filePreviewText?: string
  fileImageUrl?: string
  /** 引用的文件在磁盘上已不存在（删除/移动），保留节点与连线并展示缺失态 */
  fileMissing?: boolean
  subCanvasSummary?: SubCanvasSummary
  activeRun?: CanvasRunSnapshot
  staleState: 'fresh' | 'stale' | 'missing'
  availableTargets: readonly CanvasTargetOption[]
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
  onUpdateAiDraft: (
    nodeId: string,
    patch: {
      prompt?: string
      output?: CanvasAiOutputMode
      target?: CanvasAiTarget
      outputDir?: string
      editing?: boolean
      tweakOpen?: boolean
    }
  ) => void
  onRunAiNode: (node: CanvasNode) => void
  onCancelRun: (runId: string) => void
  onRemoveAiInput: (nodeId: string, inputId: string) => void
  onAddAiInputClick: (nodeId: string, anchorEl: HTMLElement) => void
  onSwitchAiVersion: (nodeId: string, delta: -1 | 1) => void
  onContinueAiNode: (node: CanvasNode) => void
  onOpenRunsPopover: () => void
  onRemoveNode: (nodeId: string) => void
  onLocateNode: (nodeId: string) => void
  onConvertTextToDoc: (node: CanvasNode) => void
  onPickOutputDir?: (nodeId: string, currentDir?: string) => void
  onSaveFileInline?: (relativePath: string, nextContent: string, original: string) => Promise<boolean>
}

function renderMiniMindmap(md: string): JSX.Element {
  const clean = md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
  const lines = clean.split('\n').filter((l) => l.trim())
  const root = (lines[0] || '导图').replace(/^[#\s*-]+/, '').slice(0, 8)
  const branches: Array<{ label: string; items: string[] }> = []
  for (const l of lines.slice(1)) {
    if (/^##\s/.test(l)) {
      branches.push({ label: l.replace(/^##\s*/, '').slice(0, 8), items: [] })
    } else if (/^\s*-\s/.test(l)) {
      if (branches.length === 0) branches.push({ label: l.replace(/^\s*-\s*/, '').slice(0, 8), items: [] })
      else branches[branches.length - 1].items.push(l.replace(/^\s*-\s*/, '').slice(0, 8))
    }
  }
  const shown = branches.slice(0, 5)
  const h = Math.max(180, shown.length * 64)
  const colors = ['#3b82f6', '#16a34a', '#8b5cf6', '#d97706', '#0ea5e9']
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center p-2 overflow-hidden">
      <svg viewBox={`0 0 320 ${h}`} className="w-full h-full">
        {shown.map((br, i) => {
          const y = (h * (i + 0.5)) / Math.max(1, shown.length)
          const c = colors[i % colors.length]
          return (
            <g key={`${br.label}-${i}`}>
              <path
                d={`M 86 ${h / 2} C 110 ${h / 2} 102 ${y} 126 ${y} H 196`}
                fill="none"
                stroke={c}
                strokeWidth="1.8"
              />
              <text x="160" y={y - 5} fontSize="11.5" fontWeight="600" textAnchor="middle" fill="currentColor">
                {br.label}
              </text>
              {br.items.slice(0, 2).map((it, j) => {
                const ey = y + (br.items.length === 1 ? 0 : j === 0 ? -13 : 13)
                return (
                  <g key={`${it}-${j}`}>
                    <path
                      d={`M 196 ${y} C 214 ${y} 208 ${ey} 226 ${ey} H 304`}
                      fill="none"
                      stroke={c}
                      strokeWidth="1.3"
                    />
                    <text x="266" y={ey - 4} fontSize="10.5" textAnchor="middle" fill="currentColor" opacity="0.8">
                      {it}
                    </text>
                  </g>
                )
              })}
            </g>
          )
        })}
        <rect x="8" y={h / 2 - 17} width="78" height="34" rx="8" fill="#2563eb" />
        <text x="47" y={h / 2 + 4} fontSize="11.5" fontWeight="600" textAnchor="middle" fill="#fff">
          {root}
        </text>
      </svg>
    </div>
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
  byId,
  zIndex,
  selected,
  isWireTarget,
  filePreviewText,
  fileImageUrl,
  fileMissing,
  subCanvasSummary,
  activeRun,
  staleState,
  availableTargets,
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
  onUpdateAiDraft,
  onRunAiNode,
  onCancelRun,
  onRemoveAiInput,
  onAddAiInputClick,
  onSwitchAiVersion,
  onContinueAiNode,
  onOpenRunsPopover,
  onRemoveNode,
  onLocateNode,
  onConvertTextToDoc,
  onPickOutputDir,
  onSaveFileInline
}: CanvasNodeCardProps): JSX.Element {
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [outputMenuOpen, setOutputMenuOpen] = useState(false)
  const [inlineVal, setInlineVal] = useState('')
  const inlineRef = useRef<HTMLTextAreaElement | null>(null)
  const isAi = Boolean(node.multideck && 'kind' in node.multideck && node.multideck.kind === 'ai-node')
  const isExcerpt = Boolean(node.multideck && 'kind' in node.multideck && node.multideck.kind === 'excerpt')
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
  const draftCfg =
    aiMd && aiMd.modality === 'text' && !isRunning && (aiMd.editing || !aiMd.current)
      ? (aiMd.editing && aiMd.draft ? aiMd.draft : (aiMd.current ?? aiMd.draft))
      : null
  const apiTargets = availableTargets.filter((t) => t.channel === 'api')
  const webTargets = availableTargets.filter((t) => t.channel === 'web')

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

      const cfg = aiMd.editing && aiMd.draft ? aiMd.draft : (aiMd.current ?? aiMd.draft)
      if (isRunning && activeRun) {
        return (
          <>
            <div className="h-9 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
              <AppIcon name="auto_awesome" size={14} className="text-primary" />
              <span className="text-label font-semibold text-fg-primary truncate">{activeRun.modelLabel}</span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => onCancelRun(activeRun.runId)}
                className="h-6 px-2 rounded-md text-caption text-danger hover:bg-surface-hover flex items-center gap-1"
              >
                <AppIcon name="stop" size={12} />
                <span>停止</span>
              </button>
            </div>
            <div className="px-3 pt-2 text-caption text-primary flex items-center gap-1.5 shrink-0">
              <AppIcon name="progress_activity" size={13} className="animate-spin" />
              <span className="truncate">{activeRun.statusText || '生成中…'}</span>
            </div>
            {renderCardMarkdown(activeRun.preview || cfg?.prompt || '等待首段回复…', true, 'p-3')}
          </>
        )
      }

      if ((aiMd.editing || !aiMd.current) && cfg) {
        const curTargetLabel = targetLabelOf(cfg.target)
        const isWeb = cfg.target.kind === 'web'
        return (
          <>
            <div className="h-9 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
              <AppIcon name="auto_awesome" size={14} className="text-primary" />
              <span className="text-label font-semibold text-fg-primary">AI 文字提问</span>
              <span className="flex-1" />
              {aiMd.current && (
                <button
                  type="button"
                  onClick={() => onUpdateAiDraft(node.id, { editing: false })}
                  className="h-6 px-2 rounded-md text-caption text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
                >
                  返回结果
                </button>
              )}
              <button
                type="button"
                onClick={() => onRemoveNode(node.id)}
                className="w-6 h-6 flex items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
                title="移除节点"
              >
                <AppIcon name="close" size={13} />
              </button>
            </div>

            <div className="px-2 py-1.5 flex items-center flex-wrap gap-1 border-b border-border-subtle shrink-0" data-canvas-no-zoom data-canvas-no-drag>
              {cfg.inputs.map((inp) => {
                const src = byId.get(inp.nodeId)
                const title = src
                  ? src.type === 'file'
                    ? baseName(src.file)
                    : src.type === 'group'
                      ? src.label || '分组'
                      : src.type === 'link'
                        ? src.url
                        : src.text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 14) || '文本卡片'
                  : '引用缺失'
                return (
                  <span
                    key={inp.id}
                    className={`inline-flex items-center gap-0.5 h-5 pl-1.5 pr-0.5 rounded-md text-tiny border ${
                      src
                        ? 'bg-surface-subtle border-border-subtle text-fg-secondary'
                        : 'bg-surface-subtle border-danger text-danger'
                    }`}
                  >
                    <button
                      type="button"
                      className="truncate max-w-[100px] hover:underline"
                      onClick={() => src && onLocateNode(src.id)}
                      title="定位来源节点"
                    >
                      {title}
                    </button>
                    <button
                      type="button"
                      className="w-4 h-4 flex items-center justify-center rounded hover:bg-surface-hover"
                      onClick={() => onRemoveAiInput(node.id, inp.id)}
                      title="移除引用"
                    >
                      <AppIcon name="close" size={10} />
                    </button>
                  </span>
                )
              })}
              <button
                type="button"
                className="h-5 px-1.5 rounded-md border border-dashed border-border-subtle text-tiny text-fg-muted hover:text-primary hover:border-primary flex items-center gap-0.5"
                onClick={(e) => onAddAiInputClick(node.id, e.currentTarget)}
              >
                <AppIcon name="add" size={11} />
                <span>{cfg.inputs.length ? '' : '引用材料'}</span>
              </button>
            </div>

            <textarea
              data-canvas-no-zoom
              value={cfg.prompt}
              onChange={(e) => onUpdateAiDraft(node.id, { prompt: e.target.value })}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  e.currentTarget.blur()
                  onRunAiNode(node)
                }
              }}
              placeholder="输入问题或指令，Enter 运行 / Shift+Enter 换行…"
              className="flex-1 min-h-[56px] w-full resize-none px-3 py-2 text-label text-fg-primary bg-transparent outline-none select-text leading-relaxed"
            />

            {(cfg.output === 'file' || cfg.output === 'map') && (
              <div
                className="px-2.5 pb-1 flex items-center gap-1 text-tiny text-fg-muted shrink-0"
                data-canvas-no-zoom
                data-canvas-no-drag
              >
                <AppIcon name="folder" size={12} className="shrink-0 text-accent-amber" />
                <span className="truncate" title={formatOutputDir(cfg.output, cfg.outputDir)}>
                  保存到：{formatOutputDir(cfg.output, cfg.outputDir)}
                </span>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => onPickOutputDir?.(node.id, cfg.outputDir)}
                  className="text-primary hover:underline shrink-0"
                  title="选择输出文件夹"
                >
                  更改
                </button>
              </div>
            )}

            {aiMd.error && (
              <div className="px-2.5 pb-1 text-tiny text-warning flex items-center gap-1 shrink-0">
                <AppIcon name="warning" size={12} className="shrink-0" />
                <span className="truncate">{aiMd.error}</span>
              </div>
            )}

            <div className="px-2 py-1.5 border-t border-border-subtle flex items-center gap-1 shrink-0 relative" data-canvas-no-zoom data-canvas-no-drag>
              <button
                type="button"
                onClick={() => {
                  setOutputMenuOpen(false)
                  setModelMenuOpen((v) => !v)
                }}
                className="h-6 px-1.5 rounded-md hover:bg-surface-hover flex items-center gap-1 text-caption text-fg-primary max-w-[146px]"
                title="切换 API / 网页 AI"
              >
                <AppIcon name={isWeb ? 'public' : 'code'} size={12} className={isWeb ? 'text-success' : 'text-primary'} />
                <span className="truncate">{curTargetLabel}</span>
                <span className="text-tiny text-fg-muted shrink-0">{isWeb ? '网页' : 'API'}</span>
              </button>

              <span className="flex-1" />
              <button
                type="button"
                onClick={() => {
                  setModelMenuOpen(false)
                  setOutputMenuOpen((v) => !v)
                }}
                className="h-6 px-1.5 rounded-md hover:bg-surface-hover text-caption text-fg-secondary shrink-0"
              >
                {OUTPUT_LABELS[cfg.output]}
              </button>
              <button
                type="button"
                onClick={() => onRunAiNode(node)}
                className="h-6 px-2.5 rounded-md bg-primary-fill text-on-fill text-caption font-medium hover:opacity-90 flex items-center gap-1 shrink-0"
              >
                <AppIcon name="arrow_upward" size={12} />
                <span>{aiMd.error ? '重试' : '运行'}</span>
              </button>
            </div>
          </>
        )
      }

      // 已完成 AI 节点（不遮挡结果 + 底部可折叠微调栏）
      const cur = aiMd.current!
      const isMindmapFile = node.type === 'file' && node.file.toLowerCase().endsWith('.mindmap.md')
      const totalVersions = aiMd.history.length + 1
      const draftPrompt = aiMd.draft?.prompt ?? cur.prompt
      return (
        <>
          <div className="h-8 shrink-0 px-2.5 flex items-center gap-1.5 border-b border-border-subtle">
            <AppIcon
              name={cur.target.kind === 'web' ? 'public' : 'auto_awesome'}
              size={13}
              className={cur.target.kind === 'web' ? 'text-success' : 'text-primary'}
            />
            <span className="text-caption font-semibold text-fg-primary truncate">
              {node.type === 'file' ? baseName(node.file) : targetLabelOf(cur.target)}
            </span>
            <span className="text-tiny px-1.5 py-0.5 rounded-full bg-surface-active text-fg-muted shrink-0">
              {cur.target.kind === 'web' ? '网页' : 'API'}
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
            {node.type === 'file' && !fileMissing && (
              <button
                type="button"
                className="w-6 h-6 flex items-center justify-center rounded hover:bg-surface-hover text-fg-muted"
                onClick={() => onOpenFile(node.file)}
                title="在新标签页打开"
              >
                <AppIcon name="open_in_new" size={13} />
              </button>
            )}
            <button
              type="button"
              className="w-6 h-6 flex items-center justify-center rounded hover:bg-surface-hover text-fg-muted"
              onClick={onOpenRunsPopover}
              title="查看生成记录"
            >
              <AppIcon name="history" size={13} />
            </button>
          </div>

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
            renderMiniMindmap(filePreviewText)
          ) : (
            renderCardMarkdown(
              node.type === 'file' ? filePreviewText || `文件：${node.file}` : node.type === 'text' ? node.text : node.url,
              false,
              'p-3'
            )
          )}

          {aiMd.tweakOpen && (
            <div className="px-2 py-1.5 border-t border-border-subtle bg-surface-subtle shrink-0 flex flex-col gap-1" data-canvas-no-zoom data-canvas-no-drag>
              <textarea
                value={draftPrompt}
                onChange={(e) => onUpdateAiDraft(node.id, { prompt: e.target.value })}
                placeholder="微调指令（不遮挡上方结果）…"
                className="w-full min-h-[38px] max-h-[76px] resize-none rounded-md border border-border-subtle bg-surface-solid px-2 py-1 text-caption text-fg-primary outline-none select-text"
              />
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onUpdateAiDraft(node.id, { tweakOpen: false })}
                  className="h-5 px-1.5 rounded text-tiny text-fg-muted hover:bg-surface-hover"
                >
                  收起
                </button>
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => onRunAiNode(node)}
                  className="h-5 px-2 rounded bg-primary-fill text-on-fill text-tiny font-medium hover:opacity-90"
                >
                  重跑
                </button>
              </div>
            </div>
          )}

          <div className="h-8 shrink-0 px-2 border-t border-border-subtle bg-surface-subtle flex items-center gap-1 text-caption text-fg-muted">
            {totalVersions > 1 && (
              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  className="w-5 h-5 flex items-center justify-center rounded hover:bg-surface-hover"
                  onClick={() => onSwitchAiVersion(node.id, -1)}
                  title="上一版本"
                >
                  <AppIcon name="chevron_left" size={12} />
                </button>
                <span className="text-tiny tabular-nums">{totalVersions}版</span>
                <button
                  type="button"
                  className="w-5 h-5 flex items-center justify-center rounded hover:bg-surface-hover"
                  onClick={() => onSwitchAiVersion(node.id, 1)}
                  title="下一版本"
                >
                  <AppIcon name="chevron_right" size={12} />
                </button>
              </div>
            )}
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => onUpdateAiDraft(node.id, { tweakOpen: !aiMd.tweakOpen })}
              className="h-6 px-1.5 rounded hover:bg-surface-hover flex items-center gap-1 text-caption"
              title="展开/收起微调栏（不遮挡结果）"
            >
              <AppIcon name="tune" size={12} />
              <span>微调</span>
            </button>
            <button
              type="button"
              onClick={() => onContinueAiNode(node)}
              className="h-6 px-1.5 rounded hover:bg-surface-hover text-primary font-medium flex items-center gap-0.5 text-caption"
            >
              <span>继续</span>
            </button>
          </div>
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
            renderMiniMindmap(filePreviewText)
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
        className="flex-1 min-h-0 w-full resize-none p-3 text-label text-fg-primary bg-transparent outline-none select-text leading-relaxed"
      />
    ) : (
      <>
        {node.text ? (
          renderCardMarkdown(node.text, false, 'p-3')
        ) : (
          <div className="flex-1 min-h-0 p-3 text-label text-fg-muted leading-relaxed">
            双击编辑文本卡片…
          </div>
        )}
        {selected && (
          <div className="h-6 shrink-0 px-2 border-t border-border-subtle flex items-center justify-end gap-1">
            <button
              type="button"
              onClick={() => onConvertTextToDoc(node)}
              className="text-tiny text-fg-muted hover:text-primary px-1"
              title="将卡片转为独立 Markdown 文档并保留连线"
            >
              转为文档
            </button>
          </div>
        )}
      </>
    )
  }

  return (
    <div
      data-canvas-node-id={node.id}
      className={`group/card absolute rounded-xl border bg-surface-solid shadow-sm flex flex-col ${
        selected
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
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden rounded-[11px]">
        {renderCardBody()}
      </div>

      {/* AI 节点下拉菜单挂载于 overflow-hidden 外层，避免被卡片圆角边界裁切 */}
      {draftCfg && modelMenuOpen && (
        <div
          data-canvas-no-zoom
          data-canvas-no-drag
          role="menu"
          className="absolute bottom-10 left-1 z-popover w-64 max-h-64 overflow-auto rounded-xl border border-border-subtle bg-surface-solid p-1.5 text-label shadow-2xl"
        >
          <div className="px-2 py-1 text-tiny text-fg-muted font-medium">API 模型（优先）</div>
          {apiTargets.length === 0 ? (
            <div className="px-2 py-1.5 text-caption text-fg-muted leading-snug">
              尚未配置 API 模型（可在设置中添加，或先使用下方网页 AI）
            </div>
          ) : (
            apiTargets.map((t) => (
              <button
                key={`api:${t.target.kind === 'api' ? `${t.target.providerId}/${t.target.modelId}` : t.label}`}
                type="button"
                disabled={!t.available}
                onClick={() => {
                  onUpdateAiDraft(node.id, { target: t.target })
                  setModelMenuOpen(false)
                }}
                className="w-full px-2 py-1.5 rounded-lg text-left hover:bg-surface-hover disabled:opacity-40 flex items-center gap-1.5"
              >
                <span className="truncate flex-1 text-fg-primary">{t.label}</span>
                <span className="text-tiny text-fg-muted shrink-0">{t.disabledReason || (t.supportsVision ? '视觉' : '文本')}</span>
              </button>
            ))
          )}
          <div className="my-1 border-t border-border-subtle" />
          <div className="px-2 py-1 text-tiny text-fg-muted font-medium">网页 AI（可选）</div>
          {webTargets.length === 0 ? (
            <div className="px-2 py-1.5 text-caption text-fg-muted">暂无可用网页 AI 渠道</div>
          ) : (
            webTargets.map((t) => (
              <button
                key={`web:${t.label}`}
                type="button"
                disabled={!t.available}
                onClick={() => {
                  onUpdateAiDraft(node.id, { target: t.target })
                  setModelMenuOpen(false)
                }}
                className="w-full px-2 py-1.5 rounded-lg text-left hover:bg-surface-hover disabled:opacity-40 flex items-center gap-1.5"
              >
                <span className="truncate flex-1 text-fg-primary">{t.label}</span>
                <span className="text-tiny text-fg-muted shrink-0">{t.disabledReason || '排队'}</span>
              </button>
            ))
          )}
        </div>
      )}
      {draftCfg && outputMenuOpen && (
        <div
          data-canvas-no-zoom
          data-canvas-no-drag
          role="menu"
          className="absolute bottom-10 right-14 z-popover w-36 rounded-xl border border-border-subtle bg-surface-solid p-1 text-label shadow-2xl"
        >
          {(['text', 'file', 'map'] as const).map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => {
                onUpdateAiDraft(node.id, { output: opt })
                setOutputMenuOpen(false)
              }}
              className="w-full px-2 py-1.5 rounded-lg text-left hover:bg-surface-hover text-fg-primary"
            >
              {OUTPUT_LABELS[opt]}
            </button>
          ))}
        </div>
      )}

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
