import * as THREE from 'three'
import {
  applyWalkthroughLook,
  computeWalkthroughMetrics,
  computeWalkthroughVelocity,
  directionFromYawPitch,
  easeOutCubic,
  yawPitchFromDirection,
  type CameraVec3,
  type WalkthroughMetrics
} from '../../src/shared/utils/previewExtCamera'

export interface WalkthroughControllerOptions {
  canvas: HTMLCanvasElement
  camera: THREE.PerspectiveCamera
  requestRender: () => void
  onExitRequest: () => void
  onStateChange?: () => void
  pickSurfaceAtNdc: (ndcX: number, ndcY: number) => THREE.Vector3 | null
}

export interface WalkthroughController {
  readonly active: boolean
  readonly locked: boolean
  readonly yaw: number
  readonly pitch: number
  readonly metrics: WalkthroughMetrics
  enable: (value: boolean, radius?: number, lengthUnit?: string) => void
  tick: (now: number) => boolean
  dispose: () => void
}

interface TeleportAnimation {
  startMs: number
  durationMs: number
  fromPos: THREE.Vector3
  toPos: THREE.Vector3
  fromPitch: number
  toPitch: number
}

const CLICK_DRAG_THRESHOLD_PX = 4
const LOOK_SENSITIVITY = 0.0022
const WHEEL_SPEED_STEP = 1.2
const MOVEMENT_SPIKE_DROP_PX = 350
const MOVEMENT_CLAMP_PX = 150
const UNLOCK_ESCAPE_GUARD_MS = 120
const TELEPORT_DURATION_MS = 260
const VELOCITY_DAMPING_RATE = 16

const PREVENT_DEFAULT_CODES = new Set([
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'AltLeft',
  'AltRight'
])

function formatSpeed(speed: number, metrics: WalkthroughMetrics): string {
  if (metrics.unitsPerMeter !== null) {
    const metersPerSec = speed / metrics.unitsPerMeter
    if (metersPerSec < 1) return `${metersPerSec.toFixed(2)} m/s`
    return `${metersPerSec.toFixed(1)} m/s`
  }
  const ratio = speed / Math.max(metrics.baseSpeed, 1e-9)
  return `${ratio.toFixed(1)}×`
}

function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

export function createWalkthroughController(options: WalkthroughControllerOptions): WalkthroughController {
  const { canvas, camera, requestRender, onExitRequest, onStateChange, pickSurfaceAtNdc } = options

  const hud = document.createElement('div')
  hud.dataset.walkthroughHud = '1'
  hud.style.cssText =
    'position:absolute;left:50%;bottom:14px;transform:translateX(-50%);pointer-events:none;' +
    'max-width:calc(100% - 24px);padding:6px 12px;border-radius:9999px;white-space:nowrap;' +
    'overflow:hidden;text-overflow:ellipsis;color:rgba(255,255,255,0.92);' +
    'background:rgba(17,24,39,0.82);backdrop-filter:blur(6px);' +
    'border:1px solid rgba(255,255,255,0.12);font:500 12px/16px system-ui,sans-serif;' +
    'font-variant-numeric:tabular-nums;z-index:10'

  const crosshair = document.createElement('div')
  crosshair.dataset.walkthroughCrosshair = '1'
  crosshair.style.cssText =
    'position:absolute;left:50%;top:50%;width:4px;height:4px;margin:-2px 0 0 -2px;' +
    'border-radius:9999px;pointer-events:none;background:rgba(255,255,255,0.85);' +
    'box-shadow:0 0 0 1px rgba(17,24,39,0.85);z-index:10'

  let active = false
  let locked = false
  let yaw = 0
  let pitch = 0
  let metrics: WalkthroughMetrics = computeWalkthroughMetrics(1)
  let speed = metrics.baseSpeed
  const velocity = new THREE.Vector3()
  const targetVelocity = new THREE.Vector3()
  const lookDirection = new THREE.Vector3()
  const lookTarget = new THREE.Vector3()
  const pressedCodes = new Set<string>()
  let lastTickMs = 0
  let lastUnlockMs = 0
  let pointerLockSkipFrames = 0
  let teleportAnim: TeleportAnimation | null = null

  let dragState: {
    pointerId: number
    button: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    moved: boolean
  } | null = null

  function updateHud(): void {
    if (!active) return
    const speedText = formatSpeed(speed, metrics)
    const hint = locked
      ? 'WASD 移动 · Q/E 升降 · Shift 加速 · 滚轮调速 · 双击/G 落位地面 · Esc 释放光标'
      : '点击画面锁定视角（或拖拽环视） · WASD 移动 · Q/E 升降 · Shift 加速 · 滚轮调速 · G 落位地面 · Esc 退出'
    hud.textContent = `${hint}  |  ${speedText}`
    crosshair.style.display = locked ? 'block' : 'none'
  }

  function applyCameraLook(): void {
    const dir = directionFromYawPitch(yaw, pitch)
    camera.up.set(0, 0, 1)
    lookTarget.set(camera.position.x + dir[0], camera.position.y + dir[1], camera.position.z + dir[2])
    camera.lookAt(lookTarget)
  }

  function clearInputs(): void {
    pressedCodes.clear()
    velocity.set(0, 0, 0)
    targetVelocity.set(0, 0, 0)
  }

  function triggerDropToSurface(): void {
    if (!active) return
    const hit = pickSurfaceAtNdc(0, 0)
    if (!hit) return
    teleportAnim = {
      startMs: performance.now(),
      durationMs: TELEPORT_DURATION_MS,
      fromPos: camera.position.clone(),
      toPos: new THREE.Vector3(hit.x, hit.y, hit.z + metrics.eyeHeight),
      fromPitch: pitch,
      toPitch: 0
    }
    velocity.set(0, 0, 0)
    lastTickMs = performance.now()
    requestRender()
  }

  function releasePointerLockIfHeld(): void {
    if (document.pointerLockElement === canvas) {
      try {
        document.exitPointerLock?.()
      } catch {
        // 忽略退出异常
      }
    }
  }

  function requestPointerLockSync(): void {
    if (!active || document.pointerLockElement === canvas) return
    if (typeof canvas.requestPointerLock !== 'function') return
    try {
      const result = canvas.requestPointerLock() as unknown as Promise<void> | undefined
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          // 沙箱或宿主限制时静默回退到拖拽环视
        })
      }
    } catch {
      // 同步异常时静默回退到拖拽环视
    }
  }

  function onPointerLockChange(): void {
    const isNowLocked = document.pointerLockElement === canvas
    if (locked && !isNowLocked) {
      lastUnlockMs = performance.now()
    }
    if (!locked && isNowLocked) {
      pointerLockSkipFrames = 1
    }
    locked = isNowLocked
    updateHud()
    onStateChange?.()
  }

  function onPointerLockError(): void {
    locked = false
    updateHud()
  }

  function onMouseMoveLocked(event: MouseEvent): void {
    if (!active || !locked) return
    if (pointerLockSkipFrames > 0) {
      pointerLockSkipFrames -= 1
      return
    }
    const rawDx = event.movementX
    const rawDy = event.movementY
    if (!Number.isFinite(rawDx) || !Number.isFinite(rawDy)) return
    // 过滤 Windows Electron Pointer Lock 偶发的光标跳变毛刺
    if (Math.abs(rawDx) > MOVEMENT_SPIKE_DROP_PX || Math.abs(rawDy) > MOVEMENT_SPIKE_DROP_PX) return
    const dx = clampValue(rawDx, -MOVEMENT_CLAMP_PX, MOVEMENT_CLAMP_PX)
    const dy = clampValue(rawDy, -MOVEMENT_CLAMP_PX, MOVEMENT_CLAMP_PX)
    if (dx === 0 && dy === 0) return
    teleportAnim = null
    const next = applyWalkthroughLook(yaw, pitch, dx, dy, LOOK_SENSITIVITY)
    yaw = next.yaw
    pitch = next.pitch
    applyCameraLook()
    requestRender()
  }

  function onPointerDown(event: PointerEvent): void {
    if (!active || locked || !event.isPrimary) return
    if (event.button !== 0 && event.button !== 2) return
    event.preventDefault()
    event.stopImmediatePropagation()
    dragState = {
      pointerId: event.pointerId,
      button: event.button,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false
    }
    try {
      canvas.setPointerCapture?.(event.pointerId)
    } catch {
      // 忽略 capture 失败
    }
  }

  function onPointerMoveDrag(event: PointerEvent): void {
    if (!active || !dragState || event.pointerId !== dragState.pointerId) return
    const dx = event.clientX - dragState.lastX
    const dy = event.clientY - dragState.lastY
    dragState.lastX = event.clientX
    dragState.lastY = event.clientY
    if (!dragState.moved) {
      if (
        Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY) <=
        CLICK_DRAG_THRESHOLD_PX
      ) {
        return
      }
      dragState.moved = true
    }
    teleportAnim = null
    const next = applyWalkthroughLook(yaw, pitch, dx, dy, LOOK_SENSITIVITY)
    yaw = next.yaw
    pitch = next.pitch
    applyCameraLook()
    requestRender()
  }

  function finishDrag(event: PointerEvent, cancelled: boolean): void {
    if (!dragState || event.pointerId !== dragState.pointerId) return
    const wasLeft = dragState.button === 0
    const wasMoved = dragState.moved
    try {
      canvas.releasePointerCapture?.(event.pointerId)
    } catch {
      // ignore
    }
    dragState = null
    if (active && !locked && !cancelled && wasLeft && !wasMoved) {
      requestPointerLockSync()
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (!active) return
    finishDrag(event, false)
  }

  function onPointerCancel(event: PointerEvent): void {
    finishDrag(event, true)
  }

  function onContextMenu(event: MouseEvent): void {
    if (!active) return
    event.preventDefault()
  }

  function onDoubleClick(event: MouseEvent): void {
    if (!active) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (locked) triggerDropToSurface()
  }

  function onWheel(event: WheelEvent): void {
    if (!active) return
    let deltaY = event.deltaY
    if (event.deltaMode === 1) deltaY *= 16
    else if (event.deltaMode === 2) deltaY *= 100
    if (Math.abs(deltaY) < 1e-6) return
    event.preventDefault()
    event.stopImmediatePropagation()
    const nextSpeed = deltaY < 0 ? speed * WHEEL_SPEED_STEP : speed / WHEEL_SPEED_STEP
    speed = clampValue(nextSpeed, metrics.minSpeed, metrics.maxSpeed)
    updateHud()
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (!active) return
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return
    }
    if (event.code === 'Escape') {
      if (locked) return
      if (performance.now() - lastUnlockMs < UNLOCK_ESCAPE_GUARD_MS) return
      event.preventDefault()
      event.stopImmediatePropagation()
      onExitRequest()
      return
    }
    if (event.code === 'KeyG' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      event.stopImmediatePropagation()
      triggerDropToSurface()
      return
    }
    if (PREVENT_DEFAULT_CODES.has(event.code)) {
      event.preventDefault()
    }
    if (
      event.code === 'KeyW' ||
      event.code === 'KeyA' ||
      event.code === 'KeyS' ||
      event.code === 'KeyD' ||
      event.code === 'KeyQ' ||
      event.code === 'KeyE' ||
      event.code === 'KeyC' ||
      event.code === 'Space' ||
      event.code === 'ArrowUp' ||
      event.code === 'ArrowDown' ||
      event.code === 'ArrowLeft' ||
      event.code === 'ArrowRight' ||
      event.code === 'ShiftLeft' ||
      event.code === 'ShiftRight' ||
      event.code === 'AltLeft' ||
      event.code === 'AltRight'
    ) {
      const hadInput = pressedCodes.size > 0
      pressedCodes.add(event.code)
      if (!hadInput) {
        lastTickMs = performance.now()
      }
      teleportAnim = null
      requestRender()
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    pressedCodes.delete(event.code)
  }

  function onWindowBlur(): void {
    if (!active) return
    clearInputs()
    dragState = null
  }

  function onVisibilityChange(): void {
    if (!active || document.visibilityState === 'visible') return
    clearInputs()
    dragState = null
    releasePointerLockIfHeld()
  }

  function bindEvents(): void {
    document.addEventListener('pointerlockchange', onPointerLockChange)
    document.addEventListener('pointerlockerror', onPointerLockError)
    document.addEventListener('mousemove', onMouseMoveLocked)
    document.addEventListener('visibilitychange', onVisibilityChange)
    canvas.addEventListener('pointerdown', onPointerDown, { capture: true })
    window.addEventListener('pointermove', onPointerMoveDrag)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    canvas.addEventListener('contextmenu', onContextMenu)
    canvas.addEventListener('dblclick', onDoubleClick, { capture: true })
    canvas.addEventListener('wheel', onWheel, { passive: false, capture: true })
    window.addEventListener('keydown', onKeyDown, { capture: true })
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onWindowBlur)
  }

  function unbindEvents(): void {
    document.removeEventListener('pointerlockchange', onPointerLockChange)
    document.removeEventListener('pointerlockerror', onPointerLockError)
    document.removeEventListener('mousemove', onMouseMoveLocked)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    canvas.removeEventListener('pointerdown', onPointerDown, { capture: true })
    window.removeEventListener('pointermove', onPointerMoveDrag)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerCancel)
    canvas.removeEventListener('contextmenu', onContextMenu)
    canvas.removeEventListener('dblclick', onDoubleClick, { capture: true })
    canvas.removeEventListener('wheel', onWheel, { capture: true })
    window.removeEventListener('keydown', onKeyDown, { capture: true })
    window.removeEventListener('keyup', onKeyUp)
    window.removeEventListener('blur', onWindowBlur)
  }

  function enable(value: boolean, radius?: number, lengthUnit?: string): void {
    if (value === active) return
    if (value) {
      active = true
      locked = document.pointerLockElement === canvas
      metrics = computeWalkthroughMetrics(radius ?? 1, lengthUnit)
      speed = metrics.baseSpeed
      clearInputs()
      teleportAnim = null
      dragState = null
      camera.getWorldDirection(lookDirection)
      const angles = yawPitchFromDirection([lookDirection.x, lookDirection.y, lookDirection.z])
      yaw = angles.yaw
      pitch = angles.pitch
      applyCameraLook()
      lastTickMs = performance.now()
      canvas.after(hud, crosshair)
      updateHud()
      bindEvents()
      requestRender()
      return
    }
    active = false
    teleportAnim = null
    dragState = null
    clearInputs()
    unbindEvents()
    releasePointerLockIfHeld()
    locked = false
    hud.remove()
    crosshair.remove()
  }

  function tick(now: number): boolean {
    if (!active) return false
    let keepRunning = false

    if (teleportAnim) {
      const elapsed = now - teleportAnim.startMs
      const t = teleportAnim.durationMs > 0 ? clampValue(elapsed / teleportAnim.durationMs, 0, 1) : 1
      const k = easeOutCubic(t)
      camera.position.lerpVectors(teleportAnim.fromPos, teleportAnim.toPos, k)
      pitch = teleportAnim.fromPitch + (teleportAnim.toPitch - teleportAnim.fromPitch) * k
      applyCameraLook()
      if (t >= 1) teleportAnim = null
      else keepRunning = true
      lastTickMs = now
      return keepRunning
    }

    const dt = Math.min(0.05, Math.max(0, (now - lastTickMs) / 1000))
    lastTickMs = now

    const forward =
      (pressedCodes.has('KeyW') || pressedCodes.has('ArrowUp') ? 1 : 0) -
      (pressedCodes.has('KeyS') || pressedCodes.has('ArrowDown') ? 1 : 0)
    const right =
      (pressedCodes.has('KeyD') || pressedCodes.has('ArrowRight') ? 1 : 0) -
      (pressedCodes.has('KeyA') || pressedCodes.has('ArrowLeft') ? 1 : 0)
    const up =
      (pressedCodes.has('KeyE') || pressedCodes.has('Space') ? 1 : 0) -
      (pressedCodes.has('KeyQ') || pressedCodes.has('KeyC') ? 1 : 0)
    const sprint = pressedCodes.has('ShiftLeft') || pressedCodes.has('ShiftRight')
    const slow = pressedCodes.has('AltLeft') || pressedCodes.has('AltRight')
    const effectiveSpeed = speed * (sprint ? 3 : 1) * (slow ? 0.25 : 1)

    const targetArr: CameraVec3 = computeWalkthroughVelocity({
      yaw,
      pitch,
      forward,
      right,
      up,
      speed: effectiveSpeed
    })
    targetVelocity.set(targetArr[0], targetArr[1], targetArr[2])
    const blend = dt > 0 ? 1 - Math.exp(-VELOCITY_DAMPING_RATE * dt) : 1
    velocity.lerp(targetVelocity, blend)

    if (velocity.lengthSq() > 0 && dt > 0) {
      camera.position.addScaledVector(velocity, dt)
      applyCameraLook()
    }

    const stopEps = Math.max(metrics.minSpeed * 0.01, 1e-5)
    if (pressedCodes.size > 0 || velocity.lengthSq() > stopEps * stopEps) {
      keepRunning = true
    } else {
      velocity.set(0, 0, 0)
    }
    return keepRunning
  }

  function dispose(): void {
    enable(false)
  }

  return {
    get active() {
      return active
    },
    get locked() {
      return locked
    },
    get yaw() {
      return yaw
    },
    get pitch() {
      return pitch
    },
    get metrics() {
      return metrics
    },
    enable,
    tick,
    dispose
  }
}
