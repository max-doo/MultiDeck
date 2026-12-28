/**
 * 选中 AI 文字节点时悬浮在卡片正下方的输入区（参照 infinite-canvas CanvasNodePromptPanel）：
 * - 独立于画布缩放层，保持 1:1 清晰文字与边缘防溢出；
 * - 卡片本体专注展示结果/空白态，所有提问、引用、模型选择、输出模式切换集中在此处。
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import type {
  CanvasAiNodeMultideck,
  CanvasAiOutputMode,
  CanvasAiTarget,
  CanvasNode,
  CanvasRunSnapshot,
  CanvasTargetOption
} from '../../../../../shared/types/canvas'
import { CANVAS_OUTPUT_DIR } from '../../../../../shared/types/canvas'
import { MINDMAPS_DIR } from '../../../../../shared/utils/mindmapFile'
import { AppIcon } from '../../icons/AppIcon'
import { AgentPopover } from '../agent/AgentPopover'
import { CanvasModelPicker, usePlatformLogo } from './CanvasModelPicker'

const OUTPUT_LABELS: Record<CanvasAiOutputMode, string> = {
  text: '文字卡片',
  file: 'Markdown',
  map: '思维导图',
  image: '图片',
  video: '视频'
}

const OUTPUT_ICONS: Record<'text' | 'file' | 'map', string> = {
  text: 'text_fields',
  file: 'description',
  map: 'diagram_flow_horizontal'
}

function baseName(p: string): string {
  return p.split('/').pop() || p
}

function targetLabelOf(target: CanvasAiTarget): string {
  return target.label || (target.kind === 'web' ? target.platformId : target.modelId)
}

function formatOutputDir(output: CanvasAiOutputMode, outputDir?: string): string {
  if (outputDir !== undefined) return outputDir || '工作区根目录'
  return output === 'map' ? MINDMAPS_DIR : CANVAS_OUTPUT_DIR
}

function sourceTitleOf(src: CanvasNode): string {
  if (src.type === 'file') return baseName(src.file)
  if (src.type === 'group') return src.label || '分组'
  if (src.type === 'link') return src.url
  return src.text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 16) || '文本卡片'
}

interface CanvasAiPromptPanelProps {
  node: CanvasNode
  byId: ReadonlyMap<string, CanvasNode>
  activeRun?: CanvasRunSnapshot
  availableTargets: readonly CanvasTargetOption[]
  style: CSSProperties
  autoFocus?: boolean
  onAutoFocused?: () => void
  onUpdateDraft: (
    nodeId: string,
    patch: {
      prompt?: string
      output?: CanvasAiOutputMode
      target?: CanvasAiTarget
      outputDir?: string
    }
  ) => void
  onRun: (node: CanvasNode) => void
  onCancelRun: (runId: string) => void
  onRemoveInput: (nodeId: string, inputId: string) => void
  onAddInputClick: (nodeId: string, anchorEl: HTMLElement) => void
  onLocateNode: (nodeId: string) => void
  onPickOutputDir?: (nodeId: string, currentDir?: string) => void
  onOpenRunsPopover: () => void
}

export function CanvasAiPromptPanel({
  node,
  byId,
  activeRun,
  availableTargets,
  style,
  autoFocus,
  onAutoFocused,
  onUpdateDraft,
  onRun,
  onCancelRun,
  onRemoveInput,
  onAddInputClick,
  onLocateNode,
  onPickOutputDir,
  onOpenRunsPopover
}: CanvasAiPromptPanelProps): JSX.Element | null {
  const platformLogo = usePlatformLogo()
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [outputMenuOpen, setOutputMenuOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const aiMd =
    node.multideck && 'kind' in node.multideck && node.multideck.kind === 'ai-node'
      ? (node.multideck as CanvasAiNodeMultideck)
      : null

  useEffect(() => {
    setModelMenuOpen(false)
    setOutputMenuOpen(false)
  }, [node.id])

  useEffect(() => {
    if (!autoFocus) return
    const frame = requestAnimationFrame(() => {
      textareaRef.current?.focus({ preventScroll: true })
      onAutoFocused?.()
    })
    return () => cancelAnimationFrame(frame)
  }, [autoFocus, node.id, onAutoFocused])

  const cfg = aiMd?.draft ?? aiMd?.current ?? null
  const promptText = cfg?.prompt ?? ''

  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(180, el.scrollHeight)}px`
  }, [node.id, promptText])

  if (!aiMd || aiMd.modality !== 'text' || !cfg) return null

  const isRunning = Boolean(activeRun && !['done', 'failed', 'cancelled'].includes(activeRun.phase))
  const hasContent = Boolean(aiMd.current)
  const isWeb = cfg.target.kind === 'web'
  const curLogo = cfg.target.kind === 'web' ? platformLogo(cfg.target.platformId) : undefined
  const canSubmit = Boolean(cfg.prompt.trim() || cfg.inputs.length > 0)
  const placeholder = hasContent
    ? '输入修改或追问指令（生成将保留历史版本），Enter 发送…'
    : '输入你想生成的内容，Enter 发送 / Shift+Enter 换行…'

  const submit = (): void => {
    if (isRunning && activeRun) {
      onCancelRun(activeRun.runId)
      return
    }
    if (!canSubmit) return
    onRun(node)
  }

  return (
    <div
      data-canvas-no-zoom
      data-canvas-no-drag
      data-canvas-ai-prompt={node.id}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="absolute z-popover max-w-[calc(100%-24px)] rounded-2xl border border-border-subtle bg-surface-solid p-2.5 shadow-xl flex flex-col gap-1.5"
    >
      {/* 参考内容条 */}
      <div className="flex items-center flex-wrap gap-1 min-h-[24px]">
        <span className="text-tiny text-fg-muted mr-0.5 shrink-0">参考</span>
        {cfg.inputs.map((inp) => {
          const src = byId.get(inp.nodeId)
          const title = src ? sourceTitleOf(src) : '引用缺失'
          return (
            <span
              key={inp.id}
              className={`inline-flex items-center gap-0.5 h-6 pl-2 pr-0.5 rounded-lg text-tiny border ${
                src
                  ? 'bg-surface-subtle border-border-subtle text-fg-secondary'
                  : 'bg-surface-subtle border-danger/50 text-danger'
              }`}
            >
              <button
                type="button"
                className="truncate max-w-[120px] hover:underline"
                onClick={() => src && onLocateNode(src.id)}
                title={src ? `定位：${title}` : '来源节点已删除'}
              >
                {title}
              </button>
              <button
                type="button"
                className="w-4 h-4 flex items-center justify-center rounded hover:bg-surface-hover"
                onClick={() => onRemoveInput(node.id, inp.id)}
                title="移除参考"
                aria-label="移除参考"
              >
                <AppIcon name="close" size={10} />
              </button>
            </span>
          )
        })}
        <button
          type="button"
          className="h-6 px-1.5 rounded-lg border border-dashed border-border-subtle text-tiny text-fg-muted hover:text-primary hover:border-primary flex items-center gap-0.5 transition-colors"
          onClick={(e) => onAddInputClick(node.id, e.currentTarget)}
          title="引用画布中的其他卡片"
        >
          <AppIcon name="add" size={12} />
          {cfg.inputs.length === 0 && <span>添加</span>}
        </button>
      </div>

      {/* 提问输入区（高度随内容自然伸缩，不固定占空间） */}
      <textarea
        ref={textareaRef}
        value={cfg.prompt}
        onChange={(e) => {
          onUpdateDraft(node.id, { prompt: e.target.value })
          const el = e.currentTarget
          el.style.height = 'auto'
          el.style.height = `${Math.min(180, el.scrollHeight)}px`
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            submit()
          }
        }}
        rows={2}
        placeholder={placeholder}
        className="w-full min-h-[44px] max-h-[180px] resize-none overflow-y-auto rounded-xl bg-transparent px-1.5 py-0.5 text-body text-fg-primary outline-none select-text leading-relaxed placeholder:text-fg-muted"
      />

      {/* 输出目录（仅文档/导图） */}
      {(cfg.output === 'file' || cfg.output === 'map') && (
        <div className="px-1 flex items-center gap-1 text-tiny text-fg-muted">
          <AppIcon name="folder" size={12} className="shrink-0 text-accent-amber" />
          <span className="truncate" title={formatOutputDir(cfg.output, cfg.outputDir)}>
            保存到：{formatOutputDir(cfg.output, cfg.outputDir)}
          </span>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => onPickOutputDir?.(node.id, cfg.outputDir)}
            className="text-primary hover:underline shrink-0"
          >
            更改
          </button>
        </div>
      )}

      {/* 错误提示（仅失败时） */}
      {aiMd.error && (
        <div className="px-1 text-tiny text-warning flex items-center gap-1">
          <AppIcon name="warning" size={12} className="shrink-0" />
          <span className="truncate">{aiMd.error}</span>
        </div>
      )}

      {/* 底部控制行：模型选择 + 输出模式 + 发送/停止 */}
      <div className="pt-0.5 flex items-center gap-1.5 min-w-0">
        <div className="relative min-w-0 max-w-[180px] shrink">
          <button
            type="button"
            onClick={() => {
              setOutputMenuOpen(false)
              setModelMenuOpen((v) => !v)
            }}
            className="h-8 px-2 rounded-full border border-border-subtle bg-surface-subtle hover:bg-surface-hover flex items-center gap-1 text-caption text-fg-primary max-w-full min-w-0 transition-colors"
            title="切换 API / 网页 AI 模型"
            aria-expanded={modelMenuOpen}
          >
            {curLogo ? (
              <img src={curLogo} alt="" className="w-3.5 h-3.5 rounded object-contain shrink-0" draggable={false} />
            ) : (
              <AppIcon name={isWeb ? 'public' : 'code'} size={13} className={isWeb ? 'text-success shrink-0' : 'text-primary shrink-0'} />
            )}
            <span className="truncate">{targetLabelOf(cfg.target)}</span>
            <AppIcon name="expand_more" size={13} className="text-fg-muted shrink-0" />
          </button>
          <AgentPopover
            open={modelMenuOpen}
            onClose={() => setModelMenuOpen(false)}
            align="left"
            placement="top"
            className="w-80 max-w-[calc(100vw-24px)]"
          >
            <CanvasModelPicker
              targets={availableTargets}
              value={cfg.target}
              onSelect={(target) => onUpdateDraft(node.id, { target })}
              onClose={() => setModelMenuOpen(false)}
            />
          </AgentPopover>
        </div>

        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => {
              setModelMenuOpen(false)
              setOutputMenuOpen((v) => !v)
            }}
            className="h-8 px-2.5 rounded-full border border-border-subtle bg-surface-subtle hover:bg-surface-hover flex items-center gap-1 text-caption text-fg-secondary transition-colors"
            title="选择生成结果类型"
            aria-expanded={outputMenuOpen}
          >
            <AppIcon
              name={OUTPUT_ICONS[cfg.output === 'file' || cfg.output === 'map' ? cfg.output : 'text']}
              size={13}
              className="shrink-0"
            />
            <span>{OUTPUT_LABELS[cfg.output]}</span>
            <AppIcon name="expand_more" size={13} className="text-fg-muted shrink-0" />
          </button>
          <AgentPopover
            open={outputMenuOpen}
            onClose={() => setOutputMenuOpen(false)}
            align="left"
            placement="top"
            className="w-40"
          >
            <div className="p-1 text-label" role="menu">
              {(['text', 'file', 'map'] as const).map((opt) => {
                const active = cfg.output === opt
                return (
                  <button
                    key={opt}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onUpdateDraft(node.id, { output: opt })
                      setOutputMenuOpen(false)
                    }}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center gap-2 transition-colors ${
                      active ? 'bg-primary-fill/10 text-primary font-medium' : 'text-fg-primary hover:bg-surface-hover'
                    }`}
                  >
                    <AppIcon name={OUTPUT_ICONS[opt]} size={13} className="shrink-0" />
                    <span className="flex-1">{OUTPUT_LABELS[opt]}</span>
                    {active && <AppIcon name="check" size={13} className="shrink-0" />}
                  </button>
                )
              })}
            </div>
          </AgentPopover>
        </div>

        <span className="flex-1" />

        {hasContent && (
          <button
            type="button"
            onClick={onOpenRunsPopover}
            className="w-8 h-8 rounded-full hover:bg-surface-hover flex items-center justify-center text-fg-muted hover:text-fg-primary shrink-0"
            title="查看生成记录"
            aria-label="查看生成记录"
          >
            <AppIcon name="history" size={15} />
          </button>
        )}

        <button
          type="button"
          onClick={submit}
          disabled={!isRunning && !canSubmit}
          aria-label={isRunning ? '停止生成' : '生成'}
          title={isRunning ? '停止生成' : aiMd.error ? '重试生成' : '生成 (Enter)'}
          className={`h-8 shrink-0 rounded-full flex items-center justify-center gap-1 transition-opacity disabled:opacity-40 ${
            isRunning
              ? 'px-3 bg-danger text-on-fill text-caption font-medium'
              : 'w-8 bg-primary-fill text-on-fill hover:opacity-90'
          }`}
        >
          {isRunning ? (
            <>
              <AppIcon name="progress_activity" size={13} className="animate-spin" />
              <span>停止</span>
            </>
          ) : (
            <AppIcon name="arrow_upward" size={16} />
          )}
        </button>
      </div>
    </div>
  )
}
