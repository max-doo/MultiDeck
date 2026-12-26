import * as THREE from 'three'
import { viewDirectionFromCubeVector, type CameraVec3 } from '../../src/shared/utils/previewExtCamera'

export interface ViewCubeOptions {
  canvas: HTMLCanvasElement
  container: HTMLElement
  requestRender: () => void
  onSelectDirection: (direction: CameraVec3) => void
  onDragOrbit: (dx: number, dy: number) => void
  onResetView: () => void
  onToggleProjection: () => void
}

export interface ViewCubeController {
  setTheme: (theme: 'light' | 'dark') => void
  setVisible: (visible: boolean) => void
  setProjection: (projection: 'perspective' | 'ortho') => void
  render: (renderer: THREE.WebGLRenderer, mainCamera: THREE.Camera) => void
  dispose: () => void
}

const CUBE_VIEW_SIZE = 104
const CUBE_MARGIN_TOP = 10
const CUBE_MARGIN_RIGHT = 10
const CLICK_DRAG_THRESHOLD_PX = 4
const EDGE_ZONE = 0.28
const CUBE_CAM_DIST = 3.8

const CUBE_PALETTES = {
  light: {
    faceBg: '#f4f6f9',
    faceBorder: '#cbd5e1',
    faceText: '#1f2937',
    edgeLine: 0x94a3b8,
    ringColor: 0x94a3b8,
    ringOpacity: 0.38,
    pillBg: 'rgba(255, 255, 255, 0.84)',
    pillBorder: 'rgba(15, 23, 42, 0.12)',
    pillText: '#334155',
    pillHover: 'rgba(15, 23, 42, 0.08)',
    ambIntensity: 1.55,
    keyIntensity: 0.9
  },
  dark: {
    faceBg: '#232934',
    faceBorder: '#3c4657',
    faceText: '#e5ebf5',
    edgeLine: 0x526078,
    ringColor: 0x64748b,
    ringOpacity: 0.36,
    pillBg: 'rgba(24, 28, 36, 0.78)',
    pillBorder: 'rgba(255, 255, 255, 0.12)',
    pillText: 'rgba(229, 235, 245, 0.92)',
    pillHover: 'rgba(255, 255, 255, 0.12)',
    ambIntensity: 1.35,
    keyIntensity: 1.05
  }
} as const

// Three.js BoxGeometry 6 个面的顺序：+X, -X, +Y, -Y, +Z, -Z。
// 旋转角按 Z-up 右手系校准，确保环视各立面与俯仰面时汉字正立不侧躺。
const FACE_SPECS: ReadonlyArray<{ label: string; rotation: number }> = [
  { label: '右', rotation: -Math.PI / 2 },
  { label: '左', rotation: Math.PI / 2 },
  { label: '后', rotation: Math.PI },
  { label: '前', rotation: 0 },
  { label: '顶', rotation: 0 },
  { label: '底', rotation: Math.PI }
]

const HOME_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3 10.5L12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/>' +
  '</svg>'

function drawFaceCanvas(label: string, rotation: number, theme: 'light' | 'dark'): HTMLCanvasElement {
  const palette = CUBE_PALETTES[theme]
  const size = 256
  const faceCanvas = document.createElement('canvas')
  faceCanvas.width = size
  faceCanvas.height = size
  const ctx = faceCanvas.getContext('2d')
  if (!ctx) return faceCanvas
  ctx.fillStyle = palette.faceBg
  ctx.fillRect(0, 0, size, size)
  ctx.strokeStyle = palette.faceBorder
  ctx.lineWidth = 8
  ctx.strokeRect(4, 4, size - 8, size - 8)
  ctx.save()
  ctx.translate(size / 2, size / 2)
  ctx.rotate(rotation)
  ctx.fillStyle = palette.faceText
  ctx.font = '600 92px system-ui, "Noto Sans SC", "Microsoft YaHei", sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, 0, 4)
  ctx.restore()
  return faceCanvas
}

function quantizeCubeHit(point: THREE.Vector3): [number, number, number] {
  const axis = (v: number): number => {
    if (v > EDGE_ZONE) return 1
    if (v < -EDGE_ZONE) return -1
    return 0
  }
  const nx = axis(point.x)
  const ny = axis(point.y)
  const nz = axis(point.z)
  if (nx === 0 && ny === 0 && nz === 0) {
    const ax = Math.abs(point.x)
    const ay = Math.abs(point.y)
    const az = Math.abs(point.z)
    if (ax >= ay && ax >= az) return [point.x >= 0 ? 1 : -1, 0, 0]
    if (ay >= ax && ay >= az) return [0, point.y >= 0 ? 1 : -1, 0]
    return [0, 0, point.z >= 0 ? 1 : -1]
  }
  return [nx, ny, nz]
}

function highlightTransformForRegion(
  nx: number,
  ny: number,
  nz: number
): { pos: [number, number, number]; scale: [number, number, number] } {
  const span = (n: number): { c: number; s: number } => {
    if (n > 0) return { c: 0.365, s: 0.29 }
    if (n < 0) return { c: -0.365, s: 0.29 }
    return { c: 0, s: 0.56 }
  }
  const sx = span(nx)
  const sy = span(ny)
  const sz = span(nz)
  return {
    pos: [sx.c, sy.c, sz.c],
    scale: [sx.s, sy.s, sz.s]
  }
}

export function createViewCube(options: ViewCubeOptions): ViewCubeController {
  const { canvas, container, requestRender, onSelectDirection, onDragOrbit, onResetView, onToggleProjection } =
    options

  const cubeScene = new THREE.Scene()
  const cubeCamera = new THREE.PerspectiveCamera(34, 1, 0.1, 20)
  cubeCamera.up.set(0, 0, 1)

  const ambLight = new THREE.AmbientLight(0xffffff, CUBE_PALETTES.dark.ambIntensity)
  const keyLight = new THREE.DirectionalLight(0xffffff, CUBE_PALETTES.dark.keyIntensity)
  keyLight.position.set(2.2, -2.6, 3.6)
  cubeScene.add(ambLight, keyLight)

  const boxGeom = new THREE.BoxGeometry(1, 1, 1)
  const faceMaterials = FACE_SPECS.map((spec) => {
    const tex = new THREE.CanvasTexture(drawFaceCanvas(spec.label, spec.rotation, 'dark'))
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 4
    return new THREE.MeshStandardMaterial({
      map: tex,
      roughness: 0.72,
      metalness: 0.04
    })
  })
  const cubeMesh = new THREE.Mesh(boxGeom, faceMaterials)
  cubeScene.add(cubeMesh)

  const edgesGeom = new THREE.EdgesGeometry(boxGeom)
  const edgesMat = new THREE.LineBasicMaterial({ color: CUBE_PALETTES.dark.edgeLine })
  const edgesLines = new THREE.LineSegments(edgesGeom, edgesMat)
  cubeScene.add(edgesLines)

  const ringGeom = new THREE.RingGeometry(0.76, 0.81, 48)
  const ringMat = new THREE.MeshBasicMaterial({
    color: CUBE_PALETTES.dark.ringColor,
    transparent: true,
    opacity: CUBE_PALETTES.dark.ringOpacity,
    side: THREE.DoubleSide,
    depthWrite: false
  })
  const compassRing = new THREE.Mesh(ringGeom, ringMat)
  compassRing.position.set(0, 0, -0.58)
  cubeScene.add(compassRing)

  const axisOrigin = new THREE.Vector3(-0.56, -0.56, -0.56)
  const axisLen = 0.42
  const xLineGeom = new THREE.BufferGeometry().setFromPoints([
    axisOrigin,
    axisOrigin.clone().add(new THREE.Vector3(axisLen, 0, 0))
  ])
  const yLineGeom = new THREE.BufferGeometry().setFromPoints([
    axisOrigin,
    axisOrigin.clone().add(new THREE.Vector3(0, axisLen, 0))
  ])
  const zLineGeom = new THREE.BufferGeometry().setFromPoints([
    axisOrigin,
    axisOrigin.clone().add(new THREE.Vector3(0, 0, axisLen))
  ])
  const xLineMat = new THREE.LineBasicMaterial({ color: 0xef4444 })
  const yLineMat = new THREE.LineBasicMaterial({ color: 0x22c55e })
  const zLineMat = new THREE.LineBasicMaterial({ color: 0x3b82f6 })
  cubeScene.add(
    new THREE.Line(xLineGeom, xLineMat),
    new THREE.Line(yLineGeom, yLineMat),
    new THREE.Line(zLineGeom, zLineMat)
  )

  const highlightGeom = new THREE.BoxGeometry(1, 1, 1)
  const highlightMat = new THREE.MeshBasicMaterial({
    color: 0x3b82f6,
    transparent: true,
    opacity: 0.42,
    depthWrite: false
  })
  const highlightMesh = new THREE.Mesh(highlightGeom, highlightMat)
  highlightMesh.visible = false
  cubeScene.add(highlightMesh)

  // 微控制条（复位等轴测 + 透视/正交切换标牌）
  const controlsBar = document.createElement('div')
  controlsBar.dataset.viewcubeControls = '1'
  controlsBar.style.cssText =
    `position:absolute;top:${CUBE_MARGIN_TOP + CUBE_VIEW_SIZE + 2}px;right:${CUBE_MARGIN_RIGHT + 2}px;` +
    'display:flex;align-items:center;gap:4px;z-index:8;user-select:none'

  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.title = '复位等轴测 (F)'
  resetBtn.setAttribute('aria-label', '复位等轴测')
  resetBtn.innerHTML = HOME_SVG

  const projBtn = document.createElement('button')
  projBtn.type = 'button'
  projBtn.dataset.viewcubeProjection = 'perspective'
  projBtn.title = '切换透视 / 正交投影 (P)'
  projBtn.setAttribute('aria-label', '切换透视或正交投影')
  projBtn.textContent = '透视'

  const baseBtnCss =
    'height:22px;border-radius:9999px;display:inline-flex;align-items:center;justify-content:center;' +
    'cursor:pointer;backdrop-filter:blur(6px);transition:background-color 140ms ease;' +
    'font:500 11px/1 system-ui,"Noto Sans SC",sans-serif;border-width:1px;border-style:solid'
  resetBtn.style.cssText = `${baseBtnCss};width:22px;padding:0`
  projBtn.style.cssText = `${baseBtnCss};padding:0 8px`

  controlsBar.append(resetBtn, projBtn)
  container.appendChild(controlsBar)

  let currentTheme: 'light' | 'dark' = 'dark'
  let visible = true
  let hoveredRegionKey = ''
  let hoveredRegion: [number, number, number] | null = null
  const raycaster = new THREE.Raycaster()
  const ndc = new THREE.Vector2()
  const camDir = new THREE.Vector3()
  const prevViewport = new THREE.Vector4()
  const prevScissor = new THREE.Vector4()
  let savedCursor = ''
  let cursorApplied = false

  function applyBarTheme(): void {
    const palette = CUBE_PALETTES[currentTheme]
    for (const btn of [resetBtn, projBtn]) {
      btn.style.backgroundColor = palette.pillBg
      btn.style.borderColor = palette.pillBorder
      btn.style.color = palette.pillText
    }
  }
  applyBarTheme()

  const attachBtnHover = (btn: HTMLButtonElement): void => {
    btn.addEventListener('mouseenter', () => {
      btn.style.backgroundColor = CUBE_PALETTES[currentTheme].pillHover
    })
    btn.addEventListener('mouseleave', () => {
      btn.style.backgroundColor = CUBE_PALETTES[currentTheme].pillBg
    })
  }
  attachBtnHover(resetBtn)
  attachBtnHover(projBtn)

  resetBtn.addEventListener('click', (event) => {
    event.stopPropagation()
    onResetView()
  })
  projBtn.addEventListener('click', (event) => {
    event.stopPropagation()
    onToggleProjection()
  })

  function localNdcFromEvent(event: PointerEvent): { inside: boolean; x: number; y: number } {
    const rect = canvas.getBoundingClientRect()
    const left = rect.right - CUBE_MARGIN_RIGHT - CUBE_VIEW_SIZE
    const top = rect.top + CUBE_MARGIN_TOP
    const rx = event.clientX - left
    const ry = event.clientY - top
    const inside = rx >= 0 && rx <= CUBE_VIEW_SIZE && ry >= 0 && ry <= CUBE_VIEW_SIZE
    return {
      inside,
      x: (rx / CUBE_VIEW_SIZE) * 2 - 1,
      y: -(ry / CUBE_VIEW_SIZE) * 2 + 1
    }
  }

  function pickRegion(event: PointerEvent): [number, number, number] | null {
    if (!visible) return null
    const local = localNdcFromEvent(event)
    if (!local.inside) return null
    ndc.set(local.x, local.y)
    raycaster.setFromCamera(ndc, cubeCamera)
    const hits = raycaster.intersectObject(cubeMesh, false)
    if (hits.length === 0) return null
    return quantizeCubeHit(hits[0].point)
  }

  function setHoveredRegion(region: [number, number, number] | null): void {
    const key = region ? `${region[0]},${region[1]},${region[2]}` : ''
    if (key === hoveredRegionKey) return
    hoveredRegionKey = key
    hoveredRegion = region
    if (!region) {
      highlightMesh.visible = false
      if (cursorApplied) {
        canvas.style.cursor = savedCursor
        cursorApplied = false
      }
      requestRender()
      return
    }
    const tf = highlightTransformForRegion(region[0], region[1], region[2])
    highlightMesh.position.set(tf.pos[0], tf.pos[1], tf.pos[2])
    highlightMesh.scale.set(tf.scale[0], tf.scale[1], tf.scale[2])
    highlightMesh.visible = true
    if (!cursorApplied) {
      savedCursor = canvas.style.cursor
      cursorApplied = true
    }
    canvas.style.cursor = 'pointer'
    requestRender()
  }

  let drag: {
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    moved: boolean
    region: [number, number, number]
  } | null = null

  function onPointerMove(event: PointerEvent): void {
    if (drag) {
      if (event.pointerId !== drag.pointerId) return
      const dx = event.clientX - drag.lastX
      const dy = event.clientY - drag.lastY
      drag.lastX = event.clientX
      drag.lastY = event.clientY
      if (!drag.moved) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= CLICK_DRAG_THRESHOLD_PX) {
          return
        }
        drag.moved = true
      }
      onDragOrbit(dx, dy)
      return
    }
    if (!visible) return
    setHoveredRegion(pickRegion(event))
  }

  function onPointerDown(event: PointerEvent): void {
    if (!visible || !event.isPrimary || event.button !== 0) return
    const region = pickRegion(event)
    if (!region) return
    event.preventDefault()
    event.stopImmediatePropagation()
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      moved: false,
      region
    }
    try {
      canvas.setPointerCapture?.(event.pointerId)
    } catch {
      // ignore
    }
  }

  function finishDrag(event: PointerEvent, cancelled: boolean): void {
    if (!drag || event.pointerId !== drag.pointerId) return
    const { moved, region } = drag
    drag = null
    try {
      canvas.releasePointerCapture?.(event.pointerId)
    } catch {
      // ignore
    }
    if (!cancelled && !moved) {
      onSelectDirection(viewDirectionFromCubeVector(region[0], region[1], region[2]))
    }
  }

  function onPointerUp(event: PointerEvent): void {
    finishDrag(event, false)
  }

  function onPointerCancel(event: PointerEvent): void {
    finishDrag(event, true)
  }

  function onPointerLeave(): void {
    if (!drag) setHoveredRegion(null)
  }

  canvas.addEventListener('pointerdown', onPointerDown, { capture: true })
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
  window.addEventListener('pointercancel', onPointerCancel)
  canvas.addEventListener('pointerleave', onPointerLeave)

  return {
    setTheme(theme) {
      currentTheme = theme
      const palette = CUBE_PALETTES[theme]
      ambLight.intensity = palette.ambIntensity
      keyLight.intensity = palette.keyIntensity
      edgesMat.color.setHex(palette.edgeLine)
      ringMat.color.setHex(palette.ringColor)
      ringMat.opacity = palette.ringOpacity
      faceMaterials.forEach((mat, index) => {
        const spec = FACE_SPECS[index]
        const nextTex = new THREE.CanvasTexture(drawFaceCanvas(spec.label, spec.rotation, theme))
        nextTex.colorSpace = THREE.SRGBColorSpace
        nextTex.anisotropy = 4
        mat.map?.dispose()
        mat.map = nextTex
        mat.needsUpdate = true
      })
      applyBarTheme()
    },
    setVisible(nextVisible) {
      visible = nextVisible
      controlsBar.style.display = nextVisible ? 'flex' : 'none'
      if (!nextVisible) {
        drag = null
        setHoveredRegion(null)
      }
    },
    setProjection(projection) {
      projBtn.dataset.viewcubeProjection = projection
      projBtn.textContent = projection === 'ortho' ? '正交' : '透视'
    },
    render(renderer, mainCamera) {
      if (!visible) return
      const cssWidth = canvas.clientWidth
      const cssHeight = canvas.clientHeight
      if (cssWidth < CUBE_VIEW_SIZE + 24 || cssHeight < CUBE_VIEW_SIZE + 48) return

      // ViewCube 相机始终位于主相机反视线方向，保持与主视角严格同步。
      mainCamera.getWorldDirection(camDir)
      cubeCamera.up.set(0, 0, 1)
      cubeCamera.position.copy(camDir).negate().normalize().multiplyScalar(CUBE_CAM_DIST)
      cubeCamera.lookAt(0, 0, 0)
      cubeCamera.updateMatrixWorld()

      const vx = Math.max(0, cssWidth - CUBE_MARGIN_RIGHT - CUBE_VIEW_SIZE)
      const vy = Math.max(0, cssHeight - CUBE_MARGIN_TOP - CUBE_VIEW_SIZE)
      const prevAutoClear = renderer.autoClear
      const prevScissorTest = renderer.getScissorTest()
      renderer.getViewport(prevViewport)
      renderer.getScissor(prevScissor)

      renderer.autoClear = false
      renderer.setScissorTest(true)
      renderer.setViewport(vx, vy, CUBE_VIEW_SIZE, CUBE_VIEW_SIZE)
      renderer.setScissor(vx, vy, CUBE_VIEW_SIZE, CUBE_VIEW_SIZE)
      renderer.clearDepth()
      renderer.render(cubeScene, cubeCamera)

      renderer.setViewport(prevViewport)
      renderer.setScissor(prevScissor)
      renderer.setScissorTest(prevScissorTest)
      renderer.autoClear = prevAutoClear
      void hoveredRegion
    },
    dispose() {
      canvas.removeEventListener('pointerdown', onPointerDown, { capture: true })
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      controlsBar.remove()
      boxGeom.dispose()
      edgesGeom.dispose()
      edgesMat.dispose()
      ringGeom.dispose()
      ringMat.dispose()
      xLineGeom.dispose()
      yLineGeom.dispose()
      zLineGeom.dispose()
      xLineMat.dispose()
      yLineMat.dispose()
      zLineMat.dispose()
      highlightGeom.dispose()
      highlightMat.dispose()
      for (const mat of faceMaterials) {
        mat.map?.dispose()
        mat.dispose()
      }
    }
  }
}
