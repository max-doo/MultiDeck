/**
 * 画布轻量浮层与弹窗：连线标注编辑、运行记录 Popover。
 */
import { useEffect, useState } from 'react'
import type { CanvasEdge, CanvasEnd, CanvasLineStyle, CanvasRunSnapshot, CanvasSide } from '../../../../../shared/types/canvas'
import { AppIcon } from '../../icons/AppIcon'

export type CanvasEdgeEdit = Pick<CanvasEdge, 'label' | 'fromSide' | 'toSide' | 'fromEnd' | 'toEnd' | 'color'> & {
  lineStyle: CanvasLineStyle
}

interface CanvasEdgeModalProps {
  edge: CanvasEdge | null
  onClose: () => void
  onSave: (edgeId: string, edit: CanvasEdgeEdit) => void
  onDelete?: (edgeId: string) => void
}

const SIDE_OPTIONS = [
  ['', '自动'], ['top', '上'], ['right', '右'], ['bottom', '下'], ['left', '左']
] as const
const EDGE_COLORS = [
  ['1', '红色', '#ef6666'], ['2', '橙色', '#f59d55'], ['3', '黄色', '#eab308'],
  ['4', '绿色', '#22c55e'], ['5', '蓝色', '#3b82f6'], ['6', '紫色', '#8b5cf6']
] as const
const FIELD_CLASS = 'h-9 w-full min-w-0 px-2 rounded-lg border border-border-subtle bg-surface-subtle text-label text-fg-primary outline-none focus:border-primary'

export function CanvasEdgeModal({ edge, onClose, onSave, onDelete }: CanvasEdgeModalProps): JSX.Element | null {
  const [label, setLabel] = useState('')
  const [fromSide, setFromSide] = useState<CanvasSide | ''>('')
  const [toSide, setToSide] = useState<CanvasSide | ''>('')
  const [fromEnd, setFromEnd] = useState<CanvasEnd>('none')
  const [toEnd, setToEnd] = useState<CanvasEnd>('arrow')
  const [color, setColor] = useState('')
  const [lineStyle, setLineStyle] = useState<CanvasLineStyle>('dashed')
  useEffect(() => {
    setLabel(edge?.label ?? '')
    setFromSide(edge?.fromSide ?? '')
    setToSide(edge?.toSide ?? '')
    setFromEnd(edge?.fromEnd ?? 'none')
    setToEnd(edge?.toEnd ?? 'arrow')
    setColor(edge?.color ?? '')
    setLineStyle(edge?.multideck?.lineStyle ?? 'dashed')
  }, [edge])
  if (!edge) return null

  const swatch = EDGE_COLORS.find(([id]) => id === color)?.[2] ?? (/^#[0-9a-f]{6}$/i.test(color) ? color : '#8294ae')
  return (
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-black/20"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="编辑连线"
        data-canvas-no-zoom
        className="w-[min(420px,90vw)] max-h-[90vh] overflow-y-auto bg-surface-solid border border-border-subtle rounded-2xl p-4 flex flex-col gap-3 shadow-2xl"
        onSubmit={(e) => {
          e.preventDefault()
          onSave(edge.id, {
            label: label.trim() || undefined,
            fromSide: fromSide || undefined,
            toSide: toSide || undefined,
            fromEnd,
            toEnd,
            color: color || undefined,
            lineStyle
          })
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') { e.stopPropagation(); onClose() }
        }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-body font-semibold text-fg-primary">编辑连线</h3>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover"
          >
            <AppIcon name="close" size={15} />
          </button>
        </div>
        <label className="flex flex-col gap-1 text-label text-fg-secondary">
          标签
          <input
            autoFocus
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="例如：支持 / 矛盾 / 补充 / 细化…"
            className={FIELD_CLASS}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-1 text-label text-fg-secondary">
            起点位置
            <select className={FIELD_CLASS} value={fromSide} onChange={(e) => setFromSide(e.target.value as CanvasSide | '')}>
              {SIDE_OPTIONS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-label text-fg-secondary">
            终点位置
            <select className={FIELD_CLASS} value={toSide} onChange={(e) => setToSide(e.target.value as CanvasSide | '')}>
              {SIDE_OPTIONS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-label text-fg-secondary">
            起点箭头
            <select className={FIELD_CLASS} value={fromEnd} onChange={(e) => setFromEnd(e.target.value as CanvasEnd)}>
              <option value="none">无</option><option value="arrow">箭头</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-label text-fg-secondary">
            终点箭头
            <select className={FIELD_CLASS} value={toEnd} onChange={(e) => setToEnd(e.target.value as CanvasEnd)}>
              <option value="none">无</option><option value="arrow">箭头</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-label text-fg-secondary">
            线型
            <select className={FIELD_CLASS} value={lineStyle} onChange={(e) => setLineStyle(e.target.value as CanvasLineStyle)}>
              <option value="dashed">虚线</option>
              <option value="solid">实线</option>
              <option value="dotted">点线</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-label text-fg-secondary">
            颜色
            <div className="flex gap-1">
              <select className={FIELD_CLASS} value={color} onChange={(e) => setColor(e.target.value)}>
                <option value="">默认</option>
                {EDGE_COLORS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
                {color && !EDGE_COLORS.some(([id]) => id === color) && <option value={color}>自定义</option>}
              </select>
              <input aria-label="自定义连线颜色" type="color" value={swatch} onChange={(e) => setColor(e.target.value)} className="w-9 h-9 shrink-0 rounded-lg bg-surface-subtle border border-border-subtle p-1 cursor-pointer" />
            </div>
          </label>
        </div>
        <div className="flex items-center gap-2">
          {onDelete && (
            <button
              type="button"
              onClick={() => onDelete(edge.id)}
              className="h-8 px-3 rounded-lg border border-danger/30 bg-surface-subtle text-label text-danger hover:bg-danger/10"
            >
              删除连线
            </button>
          )}
          <span className="flex-1" />
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-lg border border-border-subtle bg-surface-subtle text-label text-fg-secondary"
          >
            取消
          </button>
          <button
            type="submit"
            className="h-8 px-3 rounded-lg bg-primary-fill text-on-fill text-label font-medium"
          >
            保存
          </button>
        </div>
      </form>
    </div>
  )
}

interface CanvasRunsPopoverProps {
  open: boolean
  runs: readonly CanvasRunSnapshot[]
  onClose: () => void
  onJumpNode: (nodeId: string) => void
  onCancelRun: (runId: string) => void
}

export function CanvasRunsPopover({
  open,
  runs,
  onClose,
  onJumpNode,
  onCancelRun
}: CanvasRunsPopoverProps): JSX.Element | null {
  if (!open) return null
  return (
    <div
      data-canvas-no-zoom
      className="absolute top-11 right-2 z-popover w-80 max-h-96 overflow-auto rounded-xl border border-border-subtle bg-surface-solid p-2 shadow-xl flex flex-col gap-1.5"
    >
      <div className="flex items-center justify-between px-1 py-0.5">
        <span className="text-caption font-semibold text-fg-primary">本画布生成记录</span>
        <button
          type="button"
          onClick={onClose}
          className="w-5 h-5 flex items-center justify-center rounded hover:bg-surface-hover text-fg-muted"
        >
          <AppIcon name="close" size={12} />
        </button>
      </div>
      {runs.length === 0 ? (
        <div className="py-5 text-center text-caption text-fg-muted">暂无运行记录</div>
      ) : (
        runs.map((run) => {
          const running = !['done', 'failed', 'cancelled'].includes(run.phase)
          return (
            <div
              key={run.runId}
              className="rounded-lg border border-border-subtle bg-surface-solid p-2 flex flex-col gap-1 hover:border-primary transition-colors"
            >
              <div className="flex items-center gap-1.5 text-caption">
                <span className="font-semibold text-fg-primary truncate flex-1">{run.modelLabel}</span>
                <span
                  className={`text-tiny px-1.5 py-0.5 rounded-full ${
                    running
                      ? 'bg-surface-active text-primary'
                      : run.phase === 'done'
                        ? 'bg-surface-active text-accent-green'
                        : 'bg-warning-tint/10 text-warning'
                  }`}
                >
                  {running ? '运行中' : run.phase === 'done' ? '完成' : run.phase === 'cancelled' ? '已停止' : '失败'}
                </span>
              </div>
              <div className="text-tiny text-fg-muted truncate">{run.prompt || run.statusText}</div>
              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    onJumpNode(run.nodeId)
                    onClose()
                  }}
                  className="text-tiny text-primary hover:underline"
                >
                  定位节点
                </button>
                {running && (
                  <button
                    type="button"
                    onClick={() => onCancelRun(run.runId)}
                    className="text-tiny text-danger hover:underline"
                  >
                    停止
                  </button>
                )}
              </div>
            </div>
          )
        })
      )}
    </div>
  )
}
