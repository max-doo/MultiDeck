/**
 * 画布内轻量 Markmap 思维导图预览组件：
 * - 默认只读非交互模式：不拦截外层无限画布的滚轮缩放与右键平移；
 * - 显式开启 interactive 模式后（对齐 infinite-canvas interactionToggle）：
 *   仅在卡片内部进行滚轮缩放与拖拽平移，并显示迷你控制条（-/适配/+/退出）。
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Markmap, globalCSS } from 'markmap-view'
import type { INode } from 'markmap-common'
import { parseMarkdownToTree, type MindNode } from '../../../utils/mindmapTree'
import { renderMindmapInlineFormat } from '../../../utils/mindmapInlineFormat'
import mindmapCSS from '../../../styles/localMindmap.css?inline'
import { AppIcon } from '../../icons/AppIcon'

const STYLE_TAG_ID = 'mc-canvas-markmap-styles'
const MIN_MAP_ZOOM = 0.25
const MAX_MAP_ZOOM = 4

function ensureMarkmapStyles(): void {
  if (typeof document === 'undefined') return
  if (document.getElementById(STYLE_TAG_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_TAG_ID
  style.textContent = `${globalCSS}\n${mindmapCSS}`
  document.head.appendChild(style)
}

function stripFrontmatter(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
}

function toMarkmapNode(node: MindNode, depth: number): INode {
  const levelClass = depth === 0 ? 'mm-node-root' : depth === 1 ? 'mm-node-l1' : 'mm-node-l2'
  const contentHtml = `<span class="mm-node-item ${levelClass}" data-node-id="${node.id}"><span class="mm-node-title">${renderMindmapInlineFormat(node.content)}</span></span>`
  return {
    content: contentHtml,
    payload: { fold: node.fold ? 1 : 0 },
    state: {},
    children: node.fold ? [] : node.children.map((child) => toMarkmapNode(child, depth + 1))
  } as unknown as INode
}

interface D3NodeDatum {
  content?: string
  state?: { rect?: { x: number; y: number; width: number; height: number } }
}

interface D3LinkData {
  source?: D3NodeDatum
  target?: D3NodeDatum
}

interface NodeMetric {
  width: number
  height: number
  level: number
}

function extractNodeId(content: string | undefined): string | null {
  if (!content) return null
  const match = content.match(/data-node-id="([^"]+)"/)
  return match ? match[1] : null
}

function convertLinksToStep(svg: SVGSVGElement): void {
  const metrics = new Map<string, NodeMetric>()
  svg.querySelectorAll<HTMLElement>('.mm-node-item').forEach((el) => {
    const id = el.getAttribute('data-node-id')
    if (!id) return
    // offsetWidth/offsetHeight 不受 Markmap 内部缩放或外层无限画布 transform: scale(...) 影响
    const level = el.classList.contains('mm-node-root') ? 0 : el.classList.contains('mm-node-l1') ? 1 : 2
    metrics.set(id, {
      width: el.offsetWidth,
      height: el.offsetHeight,
      level
    })
  })

  svg.querySelectorAll<SVGPathElement>('path.markmap-link').forEach((path) => {
    const data = (path as unknown as { __data__?: D3LinkData }).__data__
    if (!data?.source?.state?.rect || !data?.target?.state?.rect) return
    const src = data.source.state.rect
    const tgt = data.target.state.rect
    const srcId = extractNodeId(data.source.content)
    const tgtId = extractNodeId(data.target.content)
    const srcMetric = srcId ? metrics.get(srcId) : undefined
    const tgtMetric = tgtId ? metrics.get(tgtId) : undefined
    const realSrcWidth = srcMetric && srcMetric.width > 0 ? srcMetric.width : src.width
    const realSrcHeight = srcMetric && srcMetric.height > 0 ? srcMetric.height : src.height
    const realTgtHeight = tgtMetric && tgtMetric.height > 0 ? tgtMetric.height : tgt.height
    const srcLevel = srcMetric?.level ?? 2
    const tgtLevel = tgtMetric?.level ?? 2
    const x1 = Math.round(src.x + realSrcWidth + (srcLevel <= 1 ? -1 : -2))
    const y1 = Math.round(src.y + realSrcHeight / 2)
    const x2 = Math.round(tgt.x + (tgtLevel === 1 ? 1 : 2))
    const y2 = Math.round(tgt.y + realTgtHeight / 2)
    if (Math.abs(y1 - y2) < 1.5) {
      path.setAttribute('d', `M${x1},${y1}L${x2},${y2}`)
      return
    }
    const midX = Math.round((x1 + x2) / 2)
    path.setAttribute('d', `M${x1},${y1}L${midX},${y1}L${midX},${y2}L${x2},${y2}`)
  })
}

interface CanvasMindmapPreviewProps {
  markdown: string
  interactive?: boolean
  onExitInteractive?: () => void
}

export const CanvasMindmapPreview = memo(function CanvasMindmapPreview({
  markdown,
  interactive = false,
  onExitInteractive
}: CanvasMindmapPreviewProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const markmapRef = useRef<Markmap | null>(null)
  const lastSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const viewRef = useRef<{ x: number; y: number; k: number }>({ x: 0, y: 0, k: 1 })
  const panRef = useRef<{ pointerId: number; startX: number; startY: number; origX: number; origY: number } | null>(null)
  const [panning, setPanning] = useState(false)

  const tree = useMemo(() => {
    const clean = stripFrontmatter(markdown)
    return parseMarkdownToTree(clean || '# 思维导图\n')
  }, [markdown])

  const applyView = useCallback((next: { x: number; y: number; k: number }) => {
    viewRef.current = next
    markmapRef.current?.g.attr('transform', `translate(${next.x},${next.y}) scale(${next.k})`)
  }, [])

  const fitView = useCallback(() => {
    const mm = markmapRef.current
    const svg = svgRef.current
    const container = containerRef.current
    if (!mm || !svg || !container) return
    const { x1, y1, x2, y2 } = mm.state.rect
    const w = container.clientWidth
    const h = container.clientHeight
    if (w <= 0 || h <= 0 || ![x1, y1, x2, y2].every(Number.isFinite) || x2 <= x1 || y2 <= y1) return
    const treeW = x2 - x1
    const treeH = y2 - y1
    const fitRatio = 0.9
    const k = Math.min((w / treeW) * fitRatio, (h / treeH) * fitRatio, 1.6)
    const x = (w - treeW * k) / 2 - x1 * k
    const y = (h - treeH * k) / 2 - y1 * k
    lastSizeRef.current = { w: Math.round(w), h: Math.round(h) }
    applyView({ x, y, k })
    convertLinksToStep(svg)
  }, [applyView])

  const zoomBy = useCallback(
    (factor: number, localX?: number, localY?: number) => {
      const container = containerRef.current
      if (!container) return
      const cur = viewRef.current
      const nextK = Math.min(MAX_MAP_ZOOM, Math.max(MIN_MAP_ZOOM, cur.k * factor))
      if (nextK === cur.k) return
      const cx = localX ?? container.clientWidth / 2
      const cy = localY ?? container.clientHeight / 2
      const nextX = cx - ((cx - cur.x) * nextK) / cur.k
      const nextY = cy - ((cy - cur.y) * nextK) / cur.k
      applyView({ x: nextX, y: nextY, k: nextK })
    },
    [applyView]
  )

  useEffect(() => {
    ensureMarkmapStyles()
    const svg = svgRef.current
    const container = containerRef.current
    if (!svg || !container) return

    let cancelled = false
    let fitRaf: number | null = null

    if (!markmapRef.current) {
      const mm = Markmap.create(svg, {
        autoFit: false,
        duration: 0,
        fitRatio: 0.9,
        initialExpandLevel: -1,
        color: () => 'var(--mm-link)',
        paddingX: 0,
        spacingHorizontal: 24,
        spacingVertical: 6
      })
      mm.zoom.filter(() => false)
      markmapRef.current = mm
    }

    const mm = markmapRef.current
    void mm.setData(toMarkmapNode(tree, 0)).then(() => {
      if (cancelled || markmapRef.current !== mm) return
      requestAnimationFrame(() => {
        if (cancelled || markmapRef.current !== mm) return
        fitView()
      })
    })

    const ro = new ResizeObserver(() => {
      const w = Math.round(container.clientWidth)
      const h = Math.round(container.clientHeight)
      if (w === lastSizeRef.current.w && h === lastSizeRef.current.h) return
      if (fitRaf !== null) cancelAnimationFrame(fitRaf)
      fitRaf = requestAnimationFrame(fitView)
    })
    ro.observe(container)

    return () => {
      cancelled = true
      if (fitRaf !== null) cancelAnimationFrame(fitRaf)
      ro.disconnect()
    }
  }, [tree, fitView])

  useEffect(() => {
    return () => {
      markmapRef.current?.destroy()
      markmapRef.current = null
    }
  }, [])

  // 仅在显式开启交互模式时拦截滚轮，按容器本地坐标以鼠标为中心缩放导图。
  useEffect(() => {
    const el = containerRef.current
    if (!interactive || !el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const localX = ((e.clientX - rect.left) / rect.width) * el.clientWidth
      const localY = ((e.clientY - rect.top) / rect.height) * el.clientHeight
      const factor = Math.pow(1.14, -e.deltaY / 100)
      zoomBy(factor, localX, localY)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [interactive, zoomBy])

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!interactive) return
    if ((e.target as Element).closest('button')) return
    e.stopPropagation()
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // 容错处理合成事件或边缘释放
    }
    panRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: viewRef.current.x,
      origY: viewRef.current.y
    }
    setPanning(true)
  }

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const pan = panRef.current
    const el = containerRef.current
    if (!interactive || !pan || pan.pointerId !== e.pointerId || !el) return
    e.stopPropagation()
    const rect = el.getBoundingClientRect()
    const scaleX = rect.width > 0 ? el.clientWidth / rect.width : 1
    const scaleY = rect.height > 0 ? el.clientHeight / rect.height : 1
    applyView({
      x: pan.origX + (e.clientX - pan.startX) * scaleX,
      y: pan.origY + (e.clientY - pan.startY) * scaleY,
      k: viewRef.current.k
    })
  }

  const handlePointerEnd = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!panRef.current || panRef.current.pointerId !== e.pointerId) return
    e.stopPropagation()
    panRef.current = null
    setPanning(false)
  }

  return (
    <div
      ref={containerRef}
      {...(interactive ? { 'data-canvas-no-zoom': '', 'data-canvas-no-drag': '' } : {})}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onDoubleClick={(e) => {
        if (interactive) e.stopPropagation()
      }}
      className={`flex-1 min-h-0 w-full h-full relative overflow-hidden select-none bg-surface-solid ${
        interactive
          ? panning
            ? 'pointer-events-auto cursor-grabbing'
            : 'pointer-events-auto cursor-grab'
          : 'pointer-events-none'
      }`}
    >
      <svg ref={svgRef} className="markmap block w-full h-full pointer-events-none" />
      {interactive && (
        <div
          data-canvas-no-zoom
          data-canvas-no-drag
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute right-2 bottom-2 z-10 flex items-center gap-0.5 rounded-lg border border-border-subtle bg-surface-solid/95 p-0.5 shadow-md"
        >
          <button
            type="button"
            onClick={() => zoomBy(1 / 1.2)}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-surface-hover text-fg-primary"
            title="缩小导图"
          >
            <AppIcon name="zoom_out" size={13} />
          </button>
          <button
            type="button"
            onClick={fitView}
            className="h-6 px-1.5 flex items-center justify-center rounded hover:bg-surface-hover text-tiny text-fg-secondary"
            title="适配导图"
          >
            <AppIcon name="fit_screen" size={12} />
          </button>
          <button
            type="button"
            onClick={() => zoomBy(1.2)}
            className="w-6 h-6 flex items-center justify-center rounded hover:bg-surface-hover text-fg-primary"
            title="放大导图"
          >
            <AppIcon name="zoom_in" size={13} />
          </button>
          {onExitInteractive && (
            <>
              <div className="w-px h-3.5 bg-border-subtle mx-0.5" />
              <button
                type="button"
                onClick={onExitInteractive}
                className="h-6 px-1.5 flex items-center gap-0.5 rounded hover:bg-surface-hover text-tiny text-primary font-medium"
                title="退出导图交互 (Esc)"
              >
                <span>完成</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
})
