/**
 * 画布连线 SVG 渲染层：
 * - 普通边：支持选中、端点、箭头、线型、颜色与标签编辑
 * - AI 引用边：实线强调色（从 AI 节点显式 inputs 实时派生）
 */
import { useId } from 'react'
import type { CanvasEdge, CanvasNode, CanvasSide } from '../../../../../shared/types/canvas'

interface CanvasEdgesProps {
  nodes: readonly CanvasNode[]
  edges: readonly CanvasEdge[]
  selectedNodeIds: ReadonlySet<string>
  selectedEdgeId: string | null
  wirePreview: {
    fromX: number
    fromY: number
    fromDx: number
    fromDy: number
    toX: number
    toY: number
  } | null
  onSelectEdge: (edgeId: string) => void
  onDoubleClickEdge: (edge: CanvasEdge) => void
}

const SIDE_VECTORS: Record<CanvasSide, readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  top: [0, -1],
  bottom: [0, 1]
}

const COLOR_MAP: Record<string, string> = {
  '1': '#ef6666',
  '2': '#f59d55',
  '3': '#eab308',
  '4': '#22c55e',
  '5': '#3b82f6',
  '6': '#8b5cf6'
}

export function nodeMid(n: CanvasNode): { x: number; y: number } {
  return { x: n.x + n.width / 2, y: n.y + n.height / 2 }
}

export function nearestSide(n: CanvasNode, p: { x: number; y: number }): CanvasSide {
  const c = nodeMid(n)
  const dx = p.x - c.x
  const dy = p.y - c.y
  return Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : dy > 0 ? 'bottom' : 'top'
}

export function anchorOf(
  n: CanvasNode,
  side: CanvasSide
): { x: number; y: number; dx: number; dy: number } {
  const [dx, dy] = SIDE_VECTORS[side]
  const c = nodeMid(n)
  return {
    x: c.x + dx * (n.width / 2),
    y: c.y + dy * (n.height / 2),
    dx,
    dy
  }
}

function bezierPath(
  a: { x: number; y: number; dx: number; dy: number },
  b: { x: number; y: number; dx: number; dy: number }
): string {
  const t = Math.min(180, Math.max(40, Math.hypot(a.x - b.x, a.y - b.y) * 0.42))
  return `M ${a.x} ${a.y} C ${a.x + t * a.dx} ${a.y + t * a.dy} ${b.x + t * b.dx} ${b.y + t * b.dy} ${b.x} ${b.y}`
}

function resolveColor(c: string | undefined, fallback: string): string {
  if (!c) return fallback
  return COLOR_MAP[c] ?? (/^#[0-9a-f]{6}$/i.test(c) ? c : fallback)
}

export function findDerivedAiInput(
  nodes: readonly CanvasNode[],
  edgeId: string | null
): { nodeId: string; inputId: string } | null {
  if (!edgeId || !edgeId.startsWith('ref:')) return null
  for (const node of nodes) {
    if (!node.multideck || !('kind' in node.multideck) || node.multideck.kind !== 'ai-node') continue
    const cfg = node.multideck.draft ?? node.multideck.current
    if (!cfg) continue
    for (const inp of cfg.inputs) {
      if (`ref:${node.id}:${inp.id}` === edgeId) {
        return { nodeId: node.id, inputId: inp.id }
      }
    }
  }
  return null
}

export function CanvasEdges({
  nodes,
  edges,
  selectedNodeIds,
  selectedEdgeId,
  wirePreview,
  onSelectEdge,
  onDoubleClickEdge
}: CanvasEdgesProps): JSX.Element {
  const markerId = `mc-canvas-arrow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const byId = new Map(nodes.map((n) => [n.id, n]))

  const derivedAiEdges: Array<{
    id: string
    fromNode: string
    toNode: string
    fromSide?: CanvasSide
    toSide?: CanvasSide
    role?: string
    isRef: true
  }> = []

  for (const node of nodes) {
    if (!node.multideck || !('kind' in node.multideck) || node.multideck.kind !== 'ai-node') continue
    const cfg = node.multideck.draft ?? node.multideck.current
    if (!cfg) continue
    for (const inp of cfg.inputs) {
      const src = byId.get(inp.nodeId)
      if (!src) continue
      derivedAiEdges.push({
        id: `ref:${node.id}:${inp.id}`,
        fromNode: src.id,
        toNode: node.id,
        fromSide: nearestSide(src, nodeMid(node)),
        toSide: nearestSide(node, nodeMid(src)),
        role: inp.role,
        isRef: true
      })
    }
  }

  const ordinaryEdges = edges.filter((e) => !e.multideck?.inputId)

  return (
    <svg
      className="absolute top-0 left-0 w-px h-px overflow-visible pointer-events-none"
      style={{ zIndex: 1 }}
    >
      <defs>
        <marker
          id={markerId}
          markerWidth="7"
          markerHeight="7"
          refX="6"
          refY="3.5"
          orient="auto-start-reverse"
        >
          <path d="M0 0L7 3.5L0 7" fill="context-stroke" />
        </marker>
      </defs>

      {[...ordinaryEdges.map((e) => ({ edge: e, isRef: false as const })), ...derivedAiEdges.map((e) => ({ edge: e, isRef: true as const }))].map(
        ({ edge, isRef }) => {
          const from = byId.get(edge.fromNode)
          const to = byId.get(edge.toNode)
          if (!from || !to) return null
          const start = anchorOf(from, edge.fromSide ?? nearestSide(from, nodeMid(to)))
          const end = anchorOf(to, edge.toSide ?? nearestSide(to, nodeMid(from)))
          const d = bezierPath(start, end)
          const isSelected = selectedEdgeId === edge.id
          const hasRole = isRef && edge.role && edge.role !== 'context'
          const stroke = isSelected
            ? 'rgb(var(--color-primary-rgb))'
            : isRef
              ? hasRole
                ? 'rgb(124, 58, 237)'
                : selectedNodeIds.has(to.id)
                  ? 'rgb(var(--color-primary-rgb))'
                  : 'rgba(99, 132, 185, 0.72)'
              : resolveColor('color' in edge ? edge.color : undefined, 'rgba(130, 148, 174, 0.78)')
          const label = !isRef ? edge.label : hasRole ? edge.role : undefined
          const lineStyle = !isRef ? edge.multideck?.lineStyle : undefined
          const dash = isRef || lineStyle === 'solid' ? undefined : lineStyle === 'dotted' ? '1.5 4' : '5 4'
          // A cubic curve's midpoint includes both outward-facing control points.
          const t = Math.min(180, Math.max(40, Math.hypot(start.x - end.x, start.y - end.y) * 0.42))
          const labelX = (start.x + end.x) / 2 + (3 / 8) * t * (start.dx + end.dx)
          const labelY = (start.y + end.y) / 2 + (3 / 8) * t * (start.dy + end.dy) + 4

          return (
            <g
              key={edge.id}
              data-canvas-edge-id={edge.id}
              className="pointer-events-auto"
              onPointerDown={(ev) => {
                if (ev.button !== 0) return
                ev.stopPropagation()
                onSelectEdge(edge.id)
              }}
              onDoubleClick={(ev) => {
                if (isRef) return
                ev.stopPropagation()
                onDoubleClickEdge(edge as CanvasEdge)
              }}
            >
              <path
                d={d}
                fill="none"
                stroke="transparent"
                strokeWidth={14}
                vectorEffect="non-scaling-stroke"
                style={{ cursor: 'pointer', pointerEvents: 'stroke' }}
              />
              <path
                d={d}
                fill="none"
                stroke={stroke}
                strokeWidth={isSelected ? 2.6 : isRef ? 1.9 : 1.6}
                strokeDasharray={dash}
                strokeLinecap={lineStyle === 'dotted' ? 'round' : undefined}
                pointerEvents="none"
                markerEnd={!isRef && edge.toEnd === 'none' ? undefined : `url(#${markerId})`}
                markerStart={!isRef && edge.fromEnd === 'arrow' ? `url(#${markerId})` : undefined}
              />
              {label && (
                <text
                  x={labelX}
                  y={labelY}
                  textAnchor="middle"
                  fontSize="11"
                  fill="rgb(var(--color-fg-secondary-rgb))"
                  stroke="rgb(var(--color-surface-rgb))"
                  strokeWidth={5}
                  paintOrder="stroke"
                >
                  {label}
                </text>
              )}
            </g>
          )
        }
      )}

      {wirePreview && (
        <path
          d={bezierPath(
            { x: wirePreview.fromX, y: wirePreview.fromY, dx: wirePreview.fromDx, dy: wirePreview.fromDy },
            { x: wirePreview.toX, y: wirePreview.toY, dx: 0, dy: 0 }
          )}
          fill="none"
          stroke="rgb(var(--color-primary-rgb))"
          strokeWidth={2}
          strokeDasharray="6 4"
          pointerEvents="none"
        />
      )}
    </svg>
  )
}
