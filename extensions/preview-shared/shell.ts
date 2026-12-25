import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import {
  easeOutCubic,
  orbitCameraAroundPivot,
  selectBestPickBox,
  zoomCameraAroundPivot,
  type CameraVec3
} from '../../src/shared/utils/previewExtCamera'
import type {
  WorkerLayer,
  WorkerLoadedMessage,
  WorkerOutboundMessage,
  WorkerStats,
  WorkerText,
  WorkerCapabilities
} from './types'

interface LoadMessage {
  type: 'load'
  loadToken: string
  fileName: string
  data: Uint8Array
  theme: 'light' | 'dark'
}

interface CommandMessage {
  type: 'command'
  loadToken: string
  command:
    | 'view-2d'
    | 'view-3d'
    | 'preset-top'
    | 'preset-front'
    | 'preset-right'
    | 'preset-iso'
    | 'reset-view'
    | 'toggle-wireframe'
    | 'toggle-text'
}

interface LayerMessage {
  type: 'set-layers'
  loadToken: string
  hiddenLayers: string[]
}

interface ThemeMessage {
  type: 'set-theme'
  loadToken: string
  theme: 'light' | 'dark'
}

type HostMessage = LoadMessage | CommandMessage | LayerMessage | ThemeMessage

export interface PreviewShellOptions {
  id: string
  defaultMode: '2d' | '3d'
}

const MAX_TEXT_SPRITES = 400
const TEXT_CANVAS_FONT = '48px sans-serif'
// 自适应线色用于线稿与文字；自适应面色用于网格，避免纯黑/纯白图层在浅色背景上变成
// 一团黑或直接隐身，并让受光后的明暗层次可见。
const ADAPTIVE_LINE_COLOR: Record<'light' | 'dark', number> = { light: 0x111111, dark: 0xffffff }
const ADAPTIVE_MESH_COLOR: Record<'light' | 'dark', number> = { light: 0xb8c2cf, dark: 0xcfd6e0 }
const DAMPING_FACTOR = 0.08
const CLICK_DRAG_THRESHOLD_PX = 4
const MAX_CLIP_RATIO = 100_000
const MAX_RAYCAST_TRIANGLES = 400_000

interface CameraAnimation {
  startMs: number
  durationMs: number
  fromPos: THREE.Vector3
  toPos: THREE.Vector3
  fromTarget: THREE.Vector3
  toTarget: THREE.Vector3
}

export function startPreviewShell(options: PreviewShellOptions): void {
  const bridge = window.__previewBridge
  if (!bridge) return

  const container = document.getElementById('app') ?? document.body
  const canvas = document.createElement('canvas')
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  canvas.style.display = 'block'
  canvas.dataset.selected = '0'
  container.appendChild(canvas)

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  const scene = new THREE.Scene()
  let theme: 'light' | 'dark' = 'dark'
  let mode: '2d' | '3d' = options.defaultMode
  let wireframe = false
  let textVisible = true
  let capabilities: WorkerCapabilities = { twoD: true, threeD: true, texts: true }
  let bounds = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))
  let center = new THREE.Vector3(0, 0, 0)
  let radius = 1
  let currentToken = ''
  let worker: Worker | null = null
  let controls: OrbitControls | null = null
  let perspectiveCamera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000)
  let orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000)
  const hiddenLayers = new Set<string>()
  let layerKeys: string[] = []

  interface LayerRenderEntry {
    group: THREE.Group
    meshMaterials: THREE.MeshStandardMaterial[]
    adaptiveMeshes: THREE.MeshStandardMaterial[]
    lineMaterial?: THREE.LineBasicMaterial
    adaptiveLine?: boolean
  }
  const layerGroups = new Map<string, LayerRenderEntry>()
  const pickableMeshes: Array<{ mesh: THREE.Mesh; layerKey: string }> = []
  const textGroup = new THREE.Group()
  const textMaterials: THREE.SpriteMaterial[] = []
  let textLayerNames = new Set<string>()
  let rafId = 0
  let isUpdatingControls = false
  let activeAnim: CameraAnimation | null = null
  let pivotOrbitVelYaw = 0
  let pivotOrbitVelPitch = 0
  let pivotOrbitingActive = false

  scene.add(textGroup)
  // 光源只创建一次；每次加载模型只更新相对模型中心/半径的位置，避免多次打开后灯光叠加。
  const hemisphereLight = new THREE.HemisphereLight(0xffffff, 0x5a6472, 1.0)
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.0)
  const fillLight = new THREE.DirectionalLight(0xdbe6ff, 0.7)
  scene.add(hemisphereLight, keyLight, keyLight.target, fillLight, fillLight.target)

  // 拾取与选择：单击只高亮对象（零画面跳动）；拖拽/滚轮时围绕选中对象做 Z-up 刚体轨道旋转与等比缩放；
  // 双击或 F 键平滑聚焦选中对象；Esc 或单击空白取消选中（零画面跳动）。
  let pickBoxes: Float32Array | null = null
  let pickLayers: Uint16Array | null = null
  let selectedBox: THREE.Box3 | null = null
  const selectionOutline = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    new THREE.LineBasicMaterial({ color: 0x2f80ed, depthTest: false, transparent: true, opacity: 0.95 })
  )
  selectionOutline.visible = false
  selectionOutline.renderOrder = 999
  scene.add(selectionOutline)
  const pickRaycaster = new THREE.Raycaster()
  const pickNdc = new THREE.Vector2()

  function sendEvent(payload: Record<string, unknown>): void {
    bridge?.sendToHost({ ...payload, loadToken: currentToken })
  }

  function activeCamera(): THREE.Camera {
    return mode === '2d' ? orthoCamera : perspectiveCamera
  }

  function isoDirection(): THREE.Vector3 {
    return new THREE.Vector3(1, -1, 0.8).normalize()
  }

  function fitDistance(): number {
    const fov = THREE.MathUtils.degToRad(perspectiveCamera.fov)
    return (radius / Math.sin(fov / 2)) * 1.1
  }

  function syncCameraClipPlanes(): void {
    if (mode !== '3d') return
    const pivot = selectedBox ? selectedBox.getCenter(new THREE.Vector3()) : center
    const dist = Math.max(perspectiveCamera.position.distanceTo(pivot), radius * 0.001, 1e-4)
    const nextNear = Math.max(Math.min(radius / 500, dist / 200), 1e-4)
    const nextFar = Math.min(nextNear * MAX_CLIP_RATIO, Math.max(radius * 50, dist + radius * 10))
    const nearChanged = Math.abs(nextNear - perspectiveCamera.near) / Math.max(perspectiveCamera.near, 1e-6) > 0.01
    const farChanged = Math.abs(nextFar - perspectiveCamera.far) / Math.max(perspectiveCamera.far, 1e-6) > 0.01
    if (nearChanged || farChanged) {
      perspectiveCamera.near = nextNear
      perspectiveCamera.far = nextFar
      perspectiveCamera.updateProjectionMatrix()
    }
  }

  function cancelCameraMotion(): void {
    activeAnim = null
    pivotOrbitVelYaw = 0
    pivotOrbitVelPitch = 0
  }

  function applyCameraPose3d(pos: CameraVec3, target: CameraVec3): void {
    if (!controls) return
    perspectiveCamera.up.set(0, 0, 1)
    perspectiveCamera.position.set(pos[0], pos[1], pos[2])
    controls.target.set(target[0], target[1], target[2])
    perspectiveCamera.lookAt(controls.target)
    syncCameraClipPlanes()
    isUpdatingControls = true
    try {
      controls.update()
    } finally {
      isUpdatingControls = false
    }
  }

  function startCameraAnimation(toPos: THREE.Vector3, toTarget: THREE.Vector3, durationMs: number): void {
    if (mode !== '3d' || !controls) return
    cancelCameraMotion()
    activeAnim = {
      startMs: performance.now(),
      durationMs,
      fromPos: perspectiveCamera.position.clone(),
      toPos: toPos.clone(),
      fromTarget: controls.target.clone(),
      toTarget: toTarget.clone()
    }
    requestRender()
  }

  function renderTick(now: number): void {
    rafId = 0
    let keepRunning = false

    if (mode === '3d' && controls) {
      if (activeAnim) {
        const elapsed = now - activeAnim.startMs
        const t = activeAnim.durationMs > 0 ? Math.min(1, elapsed / activeAnim.durationMs) : 1
        const k = easeOutCubic(t)
        const nextPos = activeAnim.fromPos.clone().lerp(activeAnim.toPos, k)
        const nextTarget = activeAnim.fromTarget.clone().lerp(activeAnim.toTarget, k)
        applyCameraPose3d(
          [nextPos.x, nextPos.y, nextPos.z],
          [nextTarget.x, nextTarget.y, nextTarget.z]
        )
        if (t >= 1) {
          activeAnim = null
        } else {
          keepRunning = true
        }
      } else if (
        !pivotOrbitingActive &&
        selectedBox &&
        (Math.abs(pivotOrbitVelYaw) > 1e-5 || Math.abs(pivotOrbitVelPitch) > 1e-5)
      ) {
        const stepYaw = pivotOrbitVelYaw * DAMPING_FACTOR
        const stepPitch = pivotOrbitVelPitch * DAMPING_FACTOR
        pivotOrbitVelYaw *= 1 - DAMPING_FACTOR
        pivotOrbitVelPitch *= 1 - DAMPING_FACTOR
        const pivotVec = selectedBox.getCenter(new THREE.Vector3())
        const next = orbitCameraAroundPivot({
          position: [perspectiveCamera.position.x, perspectiveCamera.position.y, perspectiveCamera.position.z],
          target: [controls.target.x, controls.target.y, controls.target.z],
          pivot: [pivotVec.x, pivotVec.y, pivotVec.z],
          deltaYaw: stepYaw,
          deltaPitch: stepPitch
        })
        applyCameraPose3d(next.position, next.target)
        keepRunning = Math.abs(pivotOrbitVelYaw) > 1e-5 || Math.abs(pivotOrbitVelPitch) > 1e-5
      } else if (controls.enableDamping && !pivotOrbitingActive) {
        isUpdatingControls = true
        let changed = false
        try {
          changed = controls.update()
        } finally {
          isUpdatingControls = false
        }
        if (changed) {
          syncCameraClipPlanes()
          keepRunning = true
        }
      }
    }

    try {
      renderer.render(scene, activeCamera())
    } catch {
      // 上下文丢失时忽略
    }

    if (keepRunning) requestRender()
  }

  function requestRender(): void {
    if (rafId) return
    rafId = requestAnimationFrame(renderTick)
  }

  function updateSelectionOutline(): void {
    if (!selectedBox) {
      selectionOutline.visible = false
      return
    }
    const boxCenter = selectedBox.getCenter(new THREE.Vector3())
    const boxSize = selectedBox.getSize(new THREE.Vector3())
    const epsilon = Math.max(radius * 0.001, 1e-6)
    selectionOutline.position.copy(boxCenter)
    selectionOutline.scale.set(
      Math.max(boxSize.x, epsilon),
      Math.max(boxSize.y, epsilon),
      Math.max(boxSize.z, epsilon)
    )
    selectionOutline.visible = true
  }

  function clearSelection(): void {
    if (!selectedBox) return
    selectedBox = null
    pivotOrbitVelYaw = 0
    pivotOrbitVelPitch = 0
    pivotOrbitingActive = false
    selectionOutline.visible = false
    canvas.dataset.selected = '0'
    requestRender()
  }

  function selectBox(box: THREE.Box3): void {
    selectedBox = box.clone()
    pivotOrbitVelYaw = 0
    pivotOrbitVelPitch = 0
    updateSelectionOutline()
    canvas.dataset.selected = '1'
    requestRender()
  }

  function pickAtPointer(clientX: number, clientY: number): THREE.Box3 | null {
    if (!pickBoxes || pickBoxes.length < 6) return null
    const rect = canvas.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    pickNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    )
    pickRaycaster.setFromCamera(pickNdc, activeCamera())
    const hiddenLayerIndices = new Set<number>()
    for (let i = 0; i < layerKeys.length; i += 1) {
      if (hiddenLayers.has(layerKeys[i])) hiddenLayerIndices.add(i)
    }
    const rayOrigin: CameraVec3 = [
      pickRaycaster.ray.origin.x,
      pickRaycaster.ray.origin.y,
      pickRaycaster.ray.origin.z
    ]
    const rayDir: CameraVec3 = [
      pickRaycaster.ray.direction.x,
      pickRaycaster.ray.direction.y,
      pickRaycaster.ray.direction.z
    ]

    // 快速可见 AABB 预检：完全没命中任何可见包围盒时跳过网格射线求交
    const preIndex = selectBestPickBox({
      boxes: pickBoxes,
      pickLayers,
      hiddenLayerIndices,
      rayOrigin,
      rayDir
    })
    if (preIndex < 0) return null

    const candidates: Array<{ mesh: THREE.Mesh; tris: number }> = []
    for (const entry of pickableMeshes) {
      if (hiddenLayers.has(entry.layerKey)) continue
      const geom = entry.mesh.geometry
      const hitsBounds = geom.boundingBox
        ? pickRaycaster.ray.intersectsBox(geom.boundingBox)
        : geom.boundingSphere
          ? pickRaycaster.ray.intersectsSphere(geom.boundingSphere)
          : true
      if (!hitsBounds) continue
      const posAttr = geom.attributes.position
      const tris = posAttr ? posAttr.count / 3 : 0
      candidates.push({ mesh: entry.mesh, tris })
    }
    candidates.sort((a, b) => a.tris - b.tris)
    const raycastMeshes: THREE.Mesh[] = []
    let budgetUsed = 0
    for (const candidate of candidates) {
      if (budgetUsed + candidate.tris > MAX_RAYCAST_TRIANGLES) continue
      raycastMeshes.push(candidate.mesh)
      budgetUsed += candidate.tris
    }
    const hits = raycastMeshes.length > 0 ? pickRaycaster.intersectObjects(raycastMeshes, false) : []
    const surfaceHit: CameraVec3 | null =
      hits.length > 0 ? [hits[0].point.x, hits[0].point.y, hits[0].point.z] : null

    const bestIndex = selectBestPickBox({
      boxes: pickBoxes,
      pickLayers,
      hiddenLayerIndices,
      rayOrigin,
      rayDir,
      surfaceHit
    })
    if (bestIndex < 0) return null
    const base = bestIndex * 6
    return new THREE.Box3(
      new THREE.Vector3(pickBoxes[base], pickBoxes[base + 1], pickBoxes[base + 2]),
      new THREE.Vector3(pickBoxes[base + 3], pickBoxes[base + 4], pickBoxes[base + 5])
    )
  }

  function focusBox(box: THREE.Box3): void {
    if (!controls) return
    const boxCenter = box.getCenter(new THREE.Vector3())
    const boxSize = box.getSize(new THREE.Vector3())
    const boxRadius = Math.max(boxSize.length() / 2, radius * 0.002, 1e-6)
    if (mode === '2d') {
      orthoCamera.zoom = Math.min(200, Math.max(0.05, radius / boxRadius))
      const offset = boxCenter.clone().sub(center)
      controls.target.copy(boxCenter)
      orthoCamera.position.add(offset)
      orthoCamera.updateProjectionMatrix()
      isUpdatingControls = true
      try {
        controls.update()
      } finally {
        isUpdatingControls = false
      }
      requestRender()
      return
    }
    const fov = THREE.MathUtils.degToRad(perspectiveCamera.fov)
    const distance = (boxRadius / Math.sin(fov / 2)) * 1.35
    const direction = perspectiveCamera.position.clone().sub(controls.target).normalize()
    if (direction.lengthSq() < 1e-9) direction.copy(isoDirection())
    const toPos = boxCenter.clone().addScaledVector(direction, distance)
    startCameraAnimation(toPos, boxCenter, 260)
  }

  function setBackground(): void {
    scene.background = new THREE.Color(theme === 'dark' ? 0x15171c : 0xffffff)
  }

  function applyTheme(): void {
    setBackground()
    const line = ADAPTIVE_LINE_COLOR[theme]
    const mesh = ADAPTIVE_MESH_COLOR[theme]
    for (const entry of layerGroups.values()) {
      if (entry.adaptiveLine) entry.lineMaterial?.color.setHex(line)
      for (const material of entry.adaptiveMeshes) material.color.setHex(mesh)
    }
    for (const material of textMaterials) material.color.setHex(line)
    requestRender()
  }

  function applyWireframe(): void {
    for (const entry of layerGroups.values()) {
      for (const material of entry.meshMaterials) material.wireframe = wireframe
    }
    requestRender()
  }

  function applyLayerVisibility(): void {
    for (const [key, entry] of layerGroups) {
      entry.group.visible = !hiddenLayers.has(key)
    }
    if (mode === '2d' && textVisible) {
      for (const child of textGroup.children) child.visible = !hiddenLayers.has(child.userData.layer as string)
    }
    requestRender()
  }

  function applyTextVisibility(): void {
    textGroup.visible = mode === '2d' && textVisible
    requestRender()
  }

  function disposeControls(): void {
    cancelCameraMotion()
    pivotOrbitingActive = false
    if (controls) {
      controls.dispose()
      controls = null
    }
  }

  function attachControls(): void {
    disposeControls()
    if (mode === '2d') {
      orthoCamera.left = -radius * 1.15
      orthoCamera.right = radius * 1.15
      orthoCamera.top = radius * 1.15
      orthoCamera.bottom = -radius * 1.15
      orthoCamera.zoom = 1
      // near/far 必须随模型尺寸缩放：相机在 center.z + 4r 处俯视，固定 ±100000
      // 会在大坐标图纸（r > 25000）上把整幅线稿裁出视锥之外。
      orthoCamera.near = -radius * 20
      orthoCamera.far = radius * 20
      orthoCamera.up.set(0, 1, 0)
      orthoCamera.position.set(center.x, center.y, center.z + radius * 4)
      orthoCamera.lookAt(center)
      orthoCamera.updateProjectionMatrix()
      controls = new OrbitControls(orthoCamera, canvas)
      controls.enableRotate = false
      controls.enableDamping = false
      controls.screenSpacePanning = true
      controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
      controls.target.copy(center)
      controls.zoomToCursor = true
      controls.update()
    } else {
      perspectiveCamera.aspect = Math.max(1e-3, canvas.clientWidth / Math.max(1, canvas.clientHeight))
      perspectiveCamera.up.set(0, 0, 1)
      perspectiveCamera.position.copy(center).add(isoDirection().multiplyScalar(fitDistance()))
      perspectiveCamera.lookAt(center)
      perspectiveCamera.near = Math.max(radius / 500, 1e-4)
      perspectiveCamera.far = Math.min(perspectiveCamera.near * MAX_CLIP_RATIO, radius * 50)
      perspectiveCamera.updateProjectionMatrix()
      controls = new OrbitControls(perspectiveCamera, canvas)
      controls.enableRotate = true
      controls.enableDamping = true
      controls.dampingFactor = DAMPING_FACTOR
      controls.screenSpacePanning = true
      controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
      controls.target.copy(center)
      controls.zoomToCursor = true
      controls.update()
      syncCameraClipPlanes()
    }
    controls.addEventListener('start', () => {
      cancelCameraMotion()
    })
    controls.addEventListener('change', () => {
      if (isUpdatingControls) return
      syncCameraClipPlanes()
      requestRender()
    })
  }

  function setMode(nextMode: '2d' | '3d'): void {
    const allowed = nextMode === '2d' ? capabilities.twoD : capabilities.threeD
    mode = allowed ? nextMode : nextMode === '2d' ? '3d' : '2d'
    attachControls()
    applyTextVisibility()
    applyLayerVisibility()
    sendEvent({ type: 'view-state', mode, wireframe })
    requestRender()
  }

  function preset(command: 'preset-top' | 'preset-front' | 'preset-right' | 'preset-iso'): void {
    if (mode !== '3d' || !controls) return
    const pivot = selectedBox ? selectedBox.getCenter(new THREE.Vector3()) : center.clone()
    const selectedRadius = selectedBox
      ? Math.max(selectedBox.getSize(new THREE.Vector3()).length() / 2, radius * 0.002)
      : null
    const distance =
      selectedRadius !== null
        ? (selectedRadius / Math.sin(THREE.MathUtils.degToRad(perspectiveCamera.fov) / 2)) * 1.35
        : fitDistance()
    // 始终保持 Z-up (0, 0, 1)，避免修改 camera.up 破坏 OrbitControls 缓存的 _quat。
    // 俯视偏移极小 -Y 分量使 +Y 稳定朝向屏幕上方且无奇异点。
    perspectiveCamera.up.set(0, 0, 1)
    let toPos: THREE.Vector3
    if (command === 'preset-top') {
      toPos = new THREE.Vector3(pivot.x, pivot.y - distance * 0.001, pivot.z + distance)
    } else if (command === 'preset-front') {
      toPos = new THREE.Vector3(pivot.x, pivot.y - distance, pivot.z)
    } else if (command === 'preset-right') {
      toPos = new THREE.Vector3(pivot.x + distance, pivot.y, pivot.z)
    } else {
      toPos = pivot.clone().add(isoDirection().multiplyScalar(distance))
    }
    startCameraAnimation(toPos, pivot, 240)
  }

  function resetView(): void {
    clearSelection()
    if (mode === '2d' || !controls) {
      attachControls()
      applyLayerVisibility()
      requestRender()
      return
    }
    const toPos = center.clone().add(isoDirection().multiplyScalar(fitDistance()))
    startCameraAnimation(toPos, center.clone(), 240)
  }

  function clearScene(): void {
    cancelCameraMotion()
    for (const entry of layerGroups.values()) {
      scene.remove(entry.group)
      entry.group.traverse((object) => {
        const mesh = object as THREE.Mesh
        mesh.geometry?.dispose?.()
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined
        if (Array.isArray(material)) material.forEach((item) => item.dispose())
        else material?.dispose?.()
      })
    }
    layerGroups.clear()
    layerKeys = []
    pickableMeshes.length = 0
    for (const child of [...textGroup.children]) {
      textGroup.remove(child)
      const sprite = child as THREE.Sprite
      sprite.material?.map?.dispose?.()
      sprite.material?.dispose?.()
    }
    textMaterials.length = 0
    textLayerNames = new Set()
  }

  function stopWorker(): void {
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.terminate()
      worker = null
    }
  }

  function buildTextSprite(text: WorkerText, diagonal: number): THREE.Sprite {
    const spriteCanvas = document.createElement('canvas')
    const context = spriteCanvas.getContext('2d')
    const content = text.text.slice(0, 200)
    const font = TEXT_CANVAS_FONT
    let width = 64
    if (context) {
      context.font = font
      width = Math.max(16, Math.ceil(context.measureText(content).width) + 16)
    }
    spriteCanvas.width = width
    spriteCanvas.height = 72
    if (context) {
      context.font = font
      context.textBaseline = 'middle'
      context.fillStyle = theme === 'dark' ? '#ffffff' : '#111111'
      context.fillText(content, 8, 36)
    }
    const texture = new THREE.CanvasTexture(spriteCanvas)
    texture.minFilter = THREE.LinearFilter
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false })
    textMaterials.push(material)
    const sprite = new THREE.Sprite(material)
    const height = text.height > 0 && Number.isFinite(text.height) ? text.height * 1.25 : diagonal * 0.02
    const clampedHeight = Math.max(diagonal * 0.004, Math.min(diagonal * 0.4, height))
    sprite.scale.set((clampedHeight * spriteCanvas.width) / spriteCanvas.height, clampedHeight, 1)
    sprite.position.set(text.x, text.y, text.z)
    sprite.userData.layer = text.layer ?? ''
    return sprite
  }

  function buildScene(payload: WorkerLoadedMessage): void {
    clearScene()
    hiddenLayers.clear()
    pickBoxes = payload.picks && payload.picks.length >= 6 ? payload.picks : null
    pickLayers = payload.pickLayers && payload.pickLayers.length > 0 ? payload.pickLayers : null
    selectedBox = null
    selectionOutline.visible = false
    canvas.dataset.selected = '0'
    if (payload.bounds) {
      bounds = new THREE.Box3(
        new THREE.Vector3(payload.bounds[0], payload.bounds[1], payload.bounds[2]),
        new THREE.Vector3(payload.bounds[3], payload.bounds[4], payload.bounds[5])
      )
    } else {
      bounds = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1))
    }
    const size = bounds.getSize(new THREE.Vector3())
    center = bounds.getCenter(new THREE.Vector3())
    radius = Math.max(size.length() / 2, 1e-6)
    if (size.length() < 1e-9) {
      radius = 1
      bounds = new THREE.Box3(
        new THREE.Vector3(center.x - 1, center.y - 1, center.z - 1),
        new THREE.Vector3(center.x + 1, center.y + 1, center.z + 1)
      )
    }
    const diagonal = radius * 2
    capabilities = payload.capabilities

    for (const layer of payload.layers) {
      const layerKey = layer.id ?? layer.name
      layerKeys.push(layerKey)
      if (layer.defaultHidden === true) hiddenLayers.add(layerKey)
      const group = new THREE.Group()
      group.name = layer.name
      const entry: LayerRenderEntry = {
        group,
        meshMaterials: [],
        adaptiveMeshes: []
      }
      const layerColor = new THREE.Color().setRGB(
        layer.color[0] / 255,
        layer.color[1] / 255,
        layer.color[2] / 255
      ).getHex()
      const lineColor = layer.adaptive ? ADAPTIVE_LINE_COLOR[theme] : layerColor
      const meshColor = layer.adaptive ? ADAPTIVE_MESH_COLOR[theme] : layerColor
      if (layer.segments && layer.segments.length > 0) {
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(layer.segments, 3))
        const material = new THREE.LineBasicMaterial({ color: lineColor })
        entry.lineMaterial = material
        entry.adaptiveLine = layer.adaptive === true
        group.add(new THREE.LineSegments(geometry, material))
      }
      const addMeshPart = (
        triangles: Float32Array,
        color: number,
        adaptive: boolean,
        roughness = 0.9,
        metalness = 0,
        opacity = 1
      ): void => {
        const geometry = new THREE.BufferGeometry()
        geometry.setAttribute('position', new THREE.BufferAttribute(triangles, 3))
        geometry.computeVertexNormals()
        geometry.computeBoundingBox()
        geometry.computeBoundingSphere()
        const material = new THREE.MeshStandardMaterial({
          color,
          roughness: Math.min(1, Math.max(0.05, roughness)),
          metalness: Math.min(1, Math.max(0, metalness)),
          transparent: opacity < 1,
          opacity: Math.min(1, Math.max(0.15, opacity)),
          side: THREE.DoubleSide,
          wireframe,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1
        })
        entry.meshMaterials.push(material)
        if (adaptive) entry.adaptiveMeshes.push(material)
        const mesh = new THREE.Mesh(geometry, material)
        group.add(mesh)
        pickableMeshes.push({ mesh, layerKey })
      }
      if (layer.parts && layer.parts.length > 0) {
        for (const part of layer.parts) {
          if (!part.triangles || part.triangles.length === 0) continue
          const partColor = part.adaptive
            ? ADAPTIVE_MESH_COLOR[theme]
            : new THREE.Color().setRGB(part.color[0] / 255, part.color[1] / 255, part.color[2] / 255).getHex()
          addMeshPart(
            part.triangles,
            partColor,
            part.adaptive === true,
            part.roughness,
            part.metalness,
            part.opacity
          )
        }
      } else if (layer.triangles && layer.triangles.length > 0) {
        addMeshPart(layer.triangles, meshColor, layer.adaptive === true)
      }
      layerGroups.set(layerKey, entry)
      scene.add(group)
    }

    for (const text of payload.texts.slice(0, MAX_TEXT_SPRITES)) {
      const sprite = buildTextSprite(text, diagonal)
      textGroup.add(sprite)
      if (text.layer) textLayerNames.add(text.layer)
    }

    hemisphereLight.position.set(center.x, center.y, center.z + radius * 3)
    keyLight.position.set(center.x + radius * 1.2, center.y - radius * 1.6, center.z + radius * 2.2)
    keyLight.target.position.copy(center)
    fillLight.position.set(center.x - radius * 1.6, center.y + radius * 1.2, center.z + radius * 0.8)
    fillLight.target.position.copy(center)

    if (mode === '2d' && !capabilities.twoD && capabilities.threeD) mode = '3d'
    if (mode === '3d' && !capabilities.threeD && capabilities.twoD) mode = '2d'
    attachControls()
    applyTextVisibility()
    applyLayerVisibility()
    setBackground()
    requestRender()
  }

  function resize(): void {
    const width = Math.max(1, container.clientWidth || window.innerWidth || 1)
    const height = Math.max(1, container.clientHeight || window.innerHeight || 1)
    renderer.setSize(width, height, false)
    perspectiveCamera.aspect = width / height
    perspectiveCamera.updateProjectionMatrix()
    const span = radius * 1.15
    orthoCamera.left = -span * (width / height)
    orthoCamera.right = span * (width / height)
    orthoCamera.top = span
    orthoCamera.bottom = -span
    orthoCamera.updateProjectionMatrix()
    requestRender()
  }

  new ResizeObserver(() => resize()).observe(container)
  resize()

  let normalPointerDown: { x: number; y: number } | null = null
  let pivotDrag: {
    pointerId: number
    startX: number
    startY: number
    lastX: number
    lastY: number
    moved: boolean
  } | null = null

  function finishPivotDrag(clientX: number, clientY: number, cancelled: boolean): void {
    if (!pivotDrag) return
    const wasMoved = pivotDrag.moved
    pivotDrag = null
    pivotOrbitingActive = false
    window.removeEventListener('pointermove', onPivotPointerMove)
    window.removeEventListener('pointerup', onPivotPointerUp)
    window.removeEventListener('pointercancel', onPivotPointerCancel)
    if (!cancelled && !wasMoved && mode === '3d' && pickBoxes) {
      const picked = pickAtPointer(clientX, clientY)
      if (picked) selectBox(picked)
      else clearSelection()
    } else if (wasMoved) {
      requestRender()
    }
  }

  function onPivotPointerMove(event: PointerEvent): void {
    if (!pivotDrag || event.pointerId !== pivotDrag.pointerId || !selectedBox || !controls) return
    const dx = event.clientX - pivotDrag.lastX
    const dy = event.clientY - pivotDrag.lastY
    pivotDrag.lastX = event.clientX
    pivotDrag.lastY = event.clientY
    if (!pivotDrag.moved) {
      if (Math.hypot(event.clientX - pivotDrag.startX, event.clientY - pivotDrag.startY) <= CLICK_DRAG_THRESHOLD_PX) {
        return
      }
      pivotDrag.moved = true
    }
    const height = Math.max(1, canvas.clientHeight)
    const twoPi = Math.PI * 2
    const deltaYaw = -(twoPi * dx * controls.rotateSpeed) / height
    const deltaPitch = -(twoPi * dy * controls.rotateSpeed) / height
    pivotOrbitVelYaw += deltaYaw
    pivotOrbitVelPitch += deltaPitch
    const stepYaw = pivotOrbitVelYaw * DAMPING_FACTOR
    const stepPitch = pivotOrbitVelPitch * DAMPING_FACTOR
    pivotOrbitVelYaw *= 1 - DAMPING_FACTOR
    pivotOrbitVelPitch *= 1 - DAMPING_FACTOR
    const pivotVec = selectedBox.getCenter(new THREE.Vector3())
    const next = orbitCameraAroundPivot({
      position: [perspectiveCamera.position.x, perspectiveCamera.position.y, perspectiveCamera.position.z],
      target: [controls.target.x, controls.target.y, controls.target.z],
      pivot: [pivotVec.x, pivotVec.y, pivotVec.z],
      deltaYaw: stepYaw,
      deltaPitch: stepPitch
    })
    applyCameraPose3d(next.position, next.target)
    requestRender()
  }

  function onPivotPointerUp(event: PointerEvent): void {
    if (!pivotDrag || event.pointerId !== pivotDrag.pointerId) return
    finishPivotDrag(event.clientX, event.clientY, false)
  }

  function onPivotPointerCancel(event: PointerEvent): void {
    if (!pivotDrag || event.pointerId !== pivotDrag.pointerId) return
    finishPivotDrag(event.clientX, event.clientY, true)
  }

  canvas.addEventListener(
    'pointerdown',
    (event) => {
      cancelCameraMotion()
      if (
        mode === '3d' &&
        event.button === 0 &&
        event.isPrimary &&
        selectedBox &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.stopImmediatePropagation()
        pivotOrbitingActive = true
        pivotDrag = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY,
          moved: false
        }
        window.addEventListener('pointermove', onPivotPointerMove)
        window.addEventListener('pointerup', onPivotPointerUp)
        window.addEventListener('pointercancel', onPivotPointerCancel)
        return
      }
      if (event.button === 0 && event.isPrimary && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        normalPointerDown = { x: event.clientX, y: event.clientY }
      }
    },
    { capture: true }
  )

  canvas.addEventListener('pointerup', (event) => {
    if (!normalPointerDown || event.button !== 0) return
    const start = normalPointerDown
    normalPointerDown = null
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_DRAG_THRESHOLD_PX) return
    if (mode !== '3d' || !pickBoxes) return
    const picked = pickAtPointer(event.clientX, event.clientY)
    if (picked) selectBox(picked)
    else clearSelection()
  })

  canvas.addEventListener(
    'wheel',
    (event) => {
      cancelCameraMotion()
      if (mode !== '3d' || !selectedBox || !controls) return
      let deltaY = event.deltaY
      if (event.deltaMode === 1) deltaY *= 16
      else if (event.deltaMode === 2) deltaY *= 100
      if (Math.abs(deltaY) < 1e-6) return
      const normalizedDelta = Math.abs(deltaY * 0.01)
      const zoomScale = Math.pow(0.95, controls.zoomSpeed * normalizedDelta)
      const scale = deltaY < 0 ? zoomScale : 1 / zoomScale
      const pivotVec = selectedBox.getCenter(new THREE.Vector3())
      const next = zoomCameraAroundPivot({
        position: [perspectiveCamera.position.x, perspectiveCamera.position.y, perspectiveCamera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        pivot: [pivotVec.x, pivotVec.y, pivotVec.z],
        scale,
        minDistance: Math.max(radius * 0.0005, 1e-4),
        maxDistance: Math.max(radius * 100, 10)
      })
      if (!next) return
      event.preventDefault()
      event.stopImmediatePropagation()
      applyCameraPose3d(next.position, next.target)
      requestRender()
    },
    { passive: false, capture: true }
  )

  canvas.addEventListener('dblclick', (event) => {
    if (mode !== '3d' || !pickBoxes) return
    const picked = pickAtPointer(event.clientX, event.clientY)
    if (!picked) return
    selectBox(picked)
    focusBox(picked)
  })

  window.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return
    }
    if (event.key === 'Escape' && selectedBox) {
      clearSelection()
    } else if (
      (event.key === 'f' || event.key === 'F') &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      if (selectedBox) focusBox(selectedBox)
      else resetView()
    }
  })

  function handleWorkerMessage(event: MessageEvent): void {
    const payload = event.data as WorkerOutboundMessage
    if (!payload || typeof payload !== 'object') return
    try {
      if (payload.type === 'progress') {
        sendEvent({ type: 'progress', message: payload.message, percent: payload.percent })
      } else if (payload.type === 'thumbnail') {
        sendEvent({ type: 'thumbnail', mimeType: payload.mimeType, data: payload.data })
      } else if (payload.type === 'error') {
        sendEvent({ type: 'error', message: payload.message, code: payload.code })
      } else if (payload.type === 'loaded') {
        buildScene(payload)
        sendEvent({
          type: 'loaded',
          layers: payload.layers.map((layer: WorkerLayer) => ({
            ...(layer.id !== undefined ? { id: layer.id } : {}),
            name: layer.name,
            color: layer.color,
            ...(layer.defaultHidden === true ? { defaultHidden: true } : {})
          })),
          stats: payload.stats as WorkerStats,
          warnings: payload.warnings,
          capabilities: payload.capabilities,
          thumbnailOnly: payload.thumbnailOnly === true
        })
        sendEvent({ type: 'view-state', mode, wireframe })
      }
    } catch (error) {
      sendEvent({ type: 'error', message: error instanceof Error ? error.message : '渲染场景失败' })
    }
  }

  function handleLoad(message: LoadMessage): void {
    stopWorker()
    clearScene()
    currentToken = message.loadToken
    theme = message.theme === 'light' ? 'light' : 'dark'
    hiddenLayers.clear()
    setBackground()
    sendEvent({ type: 'ready' })
    worker = new Worker('./parser.worker.js')
    worker.onmessage = handleWorkerMessage
    worker.onerror = (event) => {
      sendEvent({ type: 'error', message: event.message || '解析进程异常退出' })
    }
    const bytes = message.data instanceof Uint8Array ? message.data : new Uint8Array(message.data as ArrayBuffer)
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const fileName = message.fileName
    worker.postMessage({ type: 'parse', bytes: buffer, theme, fileName }, [buffer])
    sendEvent({ type: 'progress', message: '正在解析…' })
  }

  function handleCommand(message: CommandMessage): void {
    if (message.loadToken !== currentToken) return
    switch (message.command) {
      case 'view-2d':
        setMode('2d')
        break
      case 'view-3d':
        setMode('3d')
        break
      case 'preset-top':
      case 'preset-front':
      case 'preset-right':
      case 'preset-iso':
        preset(message.command)
        break
      case 'reset-view':
        resetView()
        break
      case 'toggle-wireframe':
        wireframe = !wireframe
        applyWireframe()
        sendEvent({ type: 'view-state', mode, wireframe })
        break
      case 'toggle-text':
        textVisible = !textVisible
        applyTextVisibility()
        break
    }
  }

  bridge.onHostMessage((raw) => {
    if (!raw || typeof raw !== 'object') return
    const message = raw as HostMessage
    try {
      if (message.type === 'load') {
        handleLoad(message)
      } else if (message.type === 'command') {
        handleCommand(message)
      } else if (message.type === 'set-layers') {
        if (message.loadToken !== currentToken) return
        hiddenLayers.clear()
        for (const key of message.hiddenLayers) hiddenLayers.add(key)
        applyLayerVisibility()
      } else if (message.type === 'set-theme') {
        if (message.loadToken !== currentToken) return
        theme = message.theme === 'light' ? 'light' : 'dark'
        applyTheme()
      }
    } catch (error) {
      sendEvent({ type: 'error', message: error instanceof Error ? error.message : '预览初始化失败' })
    }
  })

  void options
}
