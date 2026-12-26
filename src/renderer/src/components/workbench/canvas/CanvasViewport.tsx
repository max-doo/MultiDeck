/**
 * 无限画布视口组件（React 18）：
 * 移植自 D:\Project\infinite-canvas (MIT, 63f6c59) packages/workbench/src/components/canvas/infinite-canvas.tsx
 * 改造点：
 * - 按 isActive 严格门控窗口级键盘监听，防止隐藏标签/双窗格串键
 * - setPointerCapture 容错包裹，兼容合成事件与边缘指针释放
 * - 滚轮缩放与内部长文滚动通过 [data-canvas-no-zoom] 分流（Ctrl/Cmd+滚轮仍缩放画布）
 */
import { useEffect, useRef, useState, type DragEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react'

export interface CanvasViewportState {
  x: number
  y: number
  k: number
}

interface CanvasViewportProps {
  containerRef: RefObject<HTMLDivElement>
  viewport: CanvasViewportState
  isActive: boolean
  onViewportChange: (next: CanvasViewportState) => void
  onCanvasPointerDown?: (event: PointerEvent<HTMLDivElement>) => void
  onCanvasDeselect?: () => void
  onCanvasDoubleClick?: (event: MouseEvent<HTMLDivElement>) => void
  onContextMenu?: (event: MouseEvent<HTMLDivElement>) => void
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void
  onDrop?: (event: DragEvent<HTMLDivElement>) => void
  children: ReactNode
}

const NAVIGATION_BOUNDARY = "[data-canvas-no-zoom],[role='dialog'],[role='alertdialog'],[role='menu'],[role='listbox']"

function shouldBlockCanvasWheel(target: Element): boolean {
  const modalOrMenu = target.closest("[role='dialog'],[role='alertdialog'],[role='menu'],[role='listbox']")
  if (modalOrMenu) return true
  let cur: Element | null = target
  while (cur) {
    if (cur.hasAttribute('data-canvas-no-zoom')) {
      const canScrollY = cur.scrollHeight > cur.clientHeight + 1
      const canScrollX = cur.scrollWidth > cur.clientWidth + 1
      if (canScrollY || canScrollX) return true
    }
    cur = cur.parentElement
  }
  return false
}

export function CanvasViewport({
  containerRef,
  viewport,
  isActive,
  onViewportChange,
  onCanvasPointerDown,
  onCanvasDeselect,
  onCanvasDoubleClick,
  onContextMenu,
  onDragOver,
  onDrop,
  children
}: CanvasViewportProps): JSX.Element {
  const panState = useRef({
    isPanning: false,
    button: 0,
    startX: 0,
    startY: 0,
    initialX: 0,
    initialY: 0,
    hasMoved: false,
    startedOnBackground: false
  })
  const suppressContextMenuRef = useRef(false)
  const scaleRef = useRef(viewport.k)
  const frameRef = useRef<number | null>(null)
  const nextViewportRef = useRef<CanvasViewportState | null>(null)
  const [isSpacePressed, setIsSpacePressed] = useState(false)
  const [isPanning, setIsPanning] = useState(false)

  useEffect(() => {
    scaleRef.current = viewport.k
  }, [viewport.k])

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    }
  }, [])

  useEffect(() => {
    if (!isActive) {
      setIsSpacePressed(false)
      setIsPanning(false)
      panState.current.isPanning = false
      return
    }
    let spaceHeld = false
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'Space') return
      const target = event.target instanceof Element ? event.target : null
      if (
        event.repeat ||
        target?.closest("button,input,textarea,select,[contenteditable='true'],[data-canvas-shortcuts-ignore],[role='dialog'],[role='menu']")
      ) {
        return
      }
      if (!spaceHeld) {
        spaceHeld = true
        setIsSpacePressed(true)
      }
      event.preventDefault()
    }
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'Space' && spaceHeld) {
        event.preventDefault()
        spaceHeld = false
        setIsSpacePressed(false)
      }
    }
    const onBlur = (): void => {
      spaceHeld = false
      setIsSpacePressed(false)
      panState.current.isPanning = false
      setIsPanning(false)
      document.body.style.cursor = ''
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [isActive])

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>): void => {
    const target = event.target instanceof Element ? event.target : null
    if (!target || !event.currentTarget.contains(target)) return
    const zoomModifier = event.ctrlKey || event.metaKey
    if (!zoomModifier && shouldBlockCanvasWheel(target)) return

    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect) return
    const delta = -event.deltaY
    const factor = Math.pow(1.14, delta / 100)
    const newScale = Math.min(Math.max(viewport.k * factor, 0.08), 4)
    const mouseX = event.clientX - rect.left
    const mouseY = event.clientY - rect.top
    const worldX = (mouseX - viewport.x) / viewport.k
    const worldY = (mouseY - viewport.y) / viewport.k
    onViewportChange({
      x: mouseX - worldX * newScale,
      y: mouseY - worldY * newScale,
      k: newScale
    })
  }

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const preventWheelScroll = (event: WheelEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (!(event.ctrlKey || event.metaKey) && target && shouldBlockCanvasWheel(target)) return
      event.preventDefault()
    }
    container.addEventListener('wheel', preventWheelScroll, { passive: false })
    return () => container.removeEventListener('wheel', preventWheelScroll)
  }, [containerRef])

  useEffect(() => {
    const onPointerMove = (event: globalThis.PointerEvent): void => {
      if (!panState.current.isPanning) return
      const dx = event.clientX - panState.current.startX
      const dy = event.clientY - panState.current.startY
      if (Math.hypot(dx, dy) > 3) {
        panState.current.hasMoved = true
        if (panState.current.button === 2) {
          suppressContextMenuRef.current = true
        }
      }
      nextViewportRef.current = {
        x: panState.current.initialX + dx,
        y: panState.current.initialY + dy,
        k: scaleRef.current
      }
      if (frameRef.current !== null) return
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = null
        if (nextViewportRef.current) onViewportChange(nextViewportRef.current)
      })
    }
    const onPointerUp = (): void => {
      if (!panState.current.isPanning) return
      if (!panState.current.hasMoved && panState.current.startedOnBackground && panState.current.button === 0) {
        onCanvasDeselect?.()
      }
      panState.current.isPanning = false
      setIsPanning(false)
      document.body.style.cursor = ''
      if (suppressContextMenuRef.current) {
        window.setTimeout(() => {
          suppressContextMenuRef.current = false
        }, 0)
      }
    }
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      document.body.style.cursor = ''
    }
  }, [onCanvasDeselect, onViewportChange])

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    const target = event.target instanceof Element ? event.target : null
    if (!target || !event.currentTarget.contains(target)) return
    if (target.closest("[role='dialog'],[role='alertdialog'],[role='menu'],[role='listbox'],input,textarea,select,[contenteditable='true'],[data-canvas-no-drag]")) {
      return
    }
    const isBackground = !target.closest('[data-canvas-node-id],[data-canvas-edge-id]')
    const shouldPan =
      event.button === 2 ||
      event.button === 1 ||
      (event.button === 0 && isSpacePressed)
    if (shouldPan) {
      if (event.button === 2) {
        suppressContextMenuRef.current = false
      }
      event.preventDefault()
      event.stopPropagation()
      try {
        event.currentTarget.setPointerCapture(event.pointerId)
      } catch {
        // 合成事件或已失效 pointerId 允许回退到 window 监听
      }
      panState.current = {
        isPanning: true,
        button: event.button,
        startX: event.clientX,
        startY: event.clientY,
        initialX: viewport.x,
        initialY: viewport.y,
        hasMoved: false,
        startedOnBackground: isBackground
      }
      setIsPanning(true)
      document.body.style.cursor = 'grabbing'
      return
    }
    if (event.button === 0 && isBackground && !target.closest(NAVIGATION_BOUNDARY)) {
      onCanvasPointerDown?.(event)
    }
  }

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    if (suppressContextMenuRef.current) {
      suppressContextMenuRef.current = false
      event.preventDefault()
      event.stopPropagation()
      return
    }
    onContextMenu?.(event)
  }

  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>): void => {
    const target = event.target instanceof Element ? event.target : null
    if (!target || !event.currentTarget.contains(target) || target.closest(NAVIGATION_BOUNDARY)) return
    if (target.closest('[data-canvas-node-id],[data-canvas-edge-id]')) return
    onCanvasDoubleClick?.(event)
  }

  const gridSize = (viewport.k < 0.5 ? 44 : 22) * viewport.k
  const dotSize = viewport.k < 0.14 ? 0.8 : 1.15
  const cursor = isPanning ? 'grabbing' : isSpacePressed ? 'grab' : 'default'

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 overflow-hidden bg-surface-subtle select-none"
      style={{ cursor, touchAction: 'none' }}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onWheel={handleWheel}
      onContextMenu={handleContextMenu}
      onDragOver={(e) => {
        e.preventDefault()
        onDragOver?.(e)
      }}
      onDrop={onDrop}
    >
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: `radial-gradient(circle, rgba(120, 138, 168, 0.34) ${dotSize}px, transparent ${dotSize + 0.2}px)`,
          backgroundSize: `${gridSize}px ${gridSize}px`,
          backgroundPosition: `${viewport.x % gridSize}px ${viewport.y % gridSize}px`
        }}
      />
      <div
        className="absolute top-0 left-0 w-px h-px"
        style={{
          transformOrigin: '0 0',
          transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`
        }}
      >
        {children}
      </div>
    </div>
  )
}
