import { Vector3, type Camera } from 'three'
import { indexGeometry, snapAt, type Snap } from './measureSnap'
import type { WorkerLayer, WorkerLoadedMessage } from './types'

const format = (value: number): string =>
  value > 0 && value < 0.001 ? value.toPrecision(3) : String(Number(value.toFixed(3)))

export function measureLabel(a: Vector3, b: Vector3, planar: boolean, unit: string, yUp: boolean): string {
  const dx = Math.abs(b.x - a.x)
  const dy = Math.abs(b.y - a.y)
  const dz = planar ? 0 : Math.abs(b.z - a.z)
  const distance = format(Math.hypot(dx, dy, dz)) + ' ' + unit
  const axes = yUp ? [dx, dz, dy] : [dx, dy, dz]
  return distance + '\n' + axes.slice(0, planar ? 2 : 3).map((v, i) => 'Δ' + 'XYZ'[i] + ' ' + format(v)).join('   ')
}

/** 两次单击量一段；拖拽与滚轮仍由原相机控制器处理。 */
export function createTapeMeasure(
  canvas: HTMLCanvasElement,
  camera: () => Camera,
  hidden: Set<string>,
  yUp: boolean,
  isPlanar?: () => boolean
) {
  const overlay = document.createElement('canvas')
  overlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none'
  const ctx = overlay.getContext('2d')!
  const label = document.createElement('div')
  label.style.cssText = 'position:absolute;pointer-events:none;white-space:pre;text-align:center;' +
    'color:white;background:rgba(17,24,39,.92);padding:4px 8px;border-radius:6px;' +
    'font:500 12px/18px system-ui,sans-serif;font-variant-numeric:tabular-nums'
  let layers: WorkerLayer[] = []
  let instances: WorkerLoadedMessage['instanced']
  let index: ReturnType<typeof indexGeometry> | null = null
  let unit = ''
  let active = false
  let start: Vector3 | null = null
  let end: Vector3 | null = null
  let hover: Snap | null = null
  let pending = 0

  function draw(): void {
    if (!active) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    if (overlay.width !== canvas.width || overlay.height !== canvas.height) {
      overlay.width = canvas.width
      overlay.height = canvas.height
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, height)
    label.hidden = true
    const view = camera()
    const project = (p: Vector3 | null) => {
      if (!p) return null
      const v = p.clone().project(view)
      if (Math.abs(v.z) > 1) return null
      return v.set((1 + v.x) * width / 2, (1 - v.y) * height / 2, v.z)
    }
    const a = project(start)
    const target = end ?? hover?.point ?? null
    const b = project(target)
    const cursor = project(hover?.point ?? null)
    const show = (text: string, x: number, y: number): void => {
      label.textContent = text
      label.hidden = false
      const w = label.offsetWidth
      const h = label.offsetHeight
      label.style.left = Math.max(4, Math.min(width - w - 4, x - w / 2)) + 'px'
      label.style.top = Math.max(4, Math.min(height - h - 4, y < h + 14 ? y + 14 : y - h - 12)) + 'px'
    }
    function stroke(): void {
      ctx.lineWidth = 4
      ctx.strokeStyle = '#111827'
      ctx.stroke()
      ctx.lineWidth = 2
      ctx.strokeStyle = '#ffda55'
      ctx.stroke()
    }
    if (a && b && start && target) {
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.lineTo(b.x, b.y)
      stroke()
      if (a.distanceTo(b) > 0 || end) {
        const planar = isPlanar ? isPlanar() : view.type === 'OrthographicCamera'
        const text = measureLabel(start, target, planar, unit, yUp)
        const hint = !end && hover && hover.kind !== '平面' ? hover.kind + '  ' : ''
        show(hint + text, (a.x + b.x) / 2, (a.y + b.y) / 2)
      }
    } else if (cursor && hover && hover.kind !== '平面') {
      show(hover.kind, cursor.x, cursor.y)
    }
    for (const p of [a, end ? b : null]) {
      if (!p) continue
      ctx.beginPath()
      ctx.arc(p.x, p.y, 3, 0, 2 * Math.PI)
      ctx.fillStyle = '#ffda55'
      ctx.fill()
      stroke()
    }
    if (cursor && hover) {
      const { x, y } = cursor
      ctx.beginPath()
      if (hover.kind === '端点') ctx.rect(x - 5, y - 5, 10, 10)
      else if (hover.kind === '中点') {
        ctx.moveTo(x, y - 6)
        ctx.lineTo(x + 6, y + 5)
        ctx.lineTo(x - 6, y + 5)
        ctx.closePath()
      } else ctx.arc(x, y, 5, 0, 2 * Math.PI)
      stroke()
    }
  }

  function clearHover(): void {
    cancelAnimationFrame(pending)
    pending = 0
    hover = null
  }
  function reset(): void {
    clearHover()
    start = end = null
    draw()
  }
  function enable(value: boolean): void {
    active = value
    canvas.style.cursor = active ? 'crosshair' : ''
    if (active) {
      canvas.after(overlay, label)
      index ??= indexGeometry(layers, instances)
    } else {
      label.remove()
      overlay.remove()
      overlay.width = 0
    }
    reset()
  }
  function pick(x: number, y: number): Snap | null {
    const rect = canvas.getBoundingClientRect()
    if (!index || !rect.width || !rect.height) return null
    const view = camera()
    view.updateMatrixWorld()
    const planar = isPlanar ? isPlanar() : view.type === 'OrthographicCamera'
    return snapAt(index, hidden, view, planar, rect.width, rect.height,
      x - rect.left, y - rect.top)
  }

  canvas.addEventListener('pointermove', (event) => {
    if (!active) return
    clearHover()
    if (event.buttons) {
      draw()
      return
    }
    pending = requestAnimationFrame(() => {
      pending = 0
      hover = pick(event.clientX, event.clientY)
      draw()
    })
  })
  canvas.addEventListener('pointerleave', () => {
    clearHover()
    draw()
  })
  return {
    get active() { return active },
    load(next: WorkerLayer[], lengthUnit?: string, instanced?: WorkerLoadedMessage['instanced']) {
      enable(false)
      layers = next
      instances = instanced
      unit = lengthUnit ?? '模型单位'
      index = null
    },
    enable,
    reset,
    cameraChanged() {
      clearHover()
      draw()
    },
    click(x: number, y: number) {
      clearHover()
      const snap = pick(x, y)
      if (!snap) return draw()
      if (!start || end) {
        start = snap.point
        end = null
      } else if (!start.equals(snap.point)) {
        end = snap.point
      }
      draw()
    },
    escape() {
      if (start) reset()
      else enable(false)
    }
  }
}
