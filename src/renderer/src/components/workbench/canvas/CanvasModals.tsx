/**
 * 画布轻量浮层与弹窗：连线标注编辑、运行记录 Popover。
 */
import { useEffect, useState } from 'react'
import type { CanvasEdge, CanvasRunSnapshot } from '../../../../../shared/types/canvas'
import { AppIcon } from '../../icons/AppIcon'

interface CanvasEdgeModalProps {
  edge: CanvasEdge | null
  onClose: () => void
  onSave: (edgeId: string, label: string) => void
}

export function CanvasEdgeModal({ edge, onClose, onSave }: CanvasEdgeModalProps): JSX.Element | null {
  const [label, setLabel] = useState(edge?.label ?? '')
  useEffect(() => {
    setLabel(edge?.label ?? '')
  }, [edge?.id, edge?.label])
  if (!edge) return null

  return (
    <div
      className="fixed inset-0 z-modal flex items-center justify-center bg-black/20"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        data-canvas-no-zoom
        className="w-[min(420px,90vw)] bg-surface-solid border border-border-subtle rounded-2xl p-4 flex flex-col gap-3 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-body font-semibold text-fg-primary">编辑连线标注</h3>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover"
          >
            <AppIcon name="close" size={15} />
          </button>
        </div>
        <input
          autoFocus
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Enter') onSave(edge.id, label.trim())
            if (e.key === 'Escape') onClose()
          }}
          placeholder="例如：支持 / 矛盾 / 补充 / 细化…"
          className="h-9 px-3 rounded-lg border border-border-subtle bg-surface-subtle text-label text-fg-primary outline-none focus:border-primary"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded-lg border border-border-subtle bg-surface-subtle text-label text-fg-secondary"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onSave(edge.id, label.trim())}
            className="h-8 px-3 rounded-lg bg-primary-fill text-on-fill text-label font-medium"
          >
            保存
          </button>
        </div>
      </div>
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
