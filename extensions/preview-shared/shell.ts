import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import type {
  WorkerCapabilities,
  WorkerLayer,
  WorkerLoadedMessage,
  WorkerOutboundMessage,
  WorkerStats,
  WorkerText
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

export function startPreviewShell(options: PreviewShellOptions): void {
  const bridge = window.__previewBridge
  if (!bridge) return

  const container = document.getElementById('app') ?? document.body
  const canvas = document.createElement('canvas')
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  canvas.style.display = 'block'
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
  interface LayerRenderEntry {
    group: THREE.Group
    meshMaterials: THREE.MeshStandardMaterial[]
    adaptiveMeshes: THREE.MeshStandardMaterial[]
    lineMaterial?: THREE.LineBasicMaterial
    adaptiveLine?: boolean
  }
  const layerGroups = new Map<string, LayerRenderEntry>()
  const textGroup = new THREE.Group()
  const textMaterials: THREE.SpriteMaterial[] = []
  let textLayerNames = new Set<string>()
  let rafId = 0

  scene.add(textGroup)
  // 光源只创建一次；每次加载模型只更新相对模型中心/半径的位置，避免多次打开后灯光叠加。
  const hemisphereLight = new THREE.HemisphereLight(0xffffff, 0x5a6472, 1.0)
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.0)
  const fillLight = new THREE.DirectionalLight(0xdbe6ff, 0.7)
  scene.add(hemisphereLight, keyLight, keyLight.target, fillLight, fillLight.target)

  // 拾取与选择：单击对象把旋转/缩放中心切到该对象包围盒中心，双击聚焦；
  // 未选中时滚轮朝光标位置缩放（Blender Zoom to Mouse / Rhino 滚轮手感）。
  let pickBoxes: Float32Array | null = null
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
  const pickHit = new THREE.Vector3()

  function sendEvent(payload: Record<string, unknown>): void {
    bridge?.sendToHost({ ...payload, loadToken: currentToken })
  }

  function activeCamera(): THREE.Camera {
    return mode === '2d' ? orthoCamera : perspectiveCamera
  }

  function requestRender(): void {
    if (rafId) return
    rafId = requestAnimationFrame(() => {
      rafId = 0
      try {
        renderer.render(scene, activeCamera())
      } catch {
        // 上下文丢失时忽略
      }
    })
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

  function clearSelection(restoreCenter = true): void {
    if (!selectedBox) return
    selectedBox = null
    selectionOutline.visible = false
    if (restoreCenter && controls) {
      controls.target.copy(center)
      controls.zoomToCursor = true
      controls.update()
    }
    requestRender()
  }

  function selectBox(box: THREE.Box3): void {
    selectedBox = box.clone()
    updateSelectionOutline()
    if (controls) {
      // 选中对象后围绕该对象中心旋转与缩放（不再把 target 拉向鼠标）
      controls.target.copy(selectedBox.getCenter(new THREE.Vector3()))
      controls.zoomToCursor = false
      controls.update()
    }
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
    let bestDistance = Infinity
    let bestBox: THREE.Box3 | null = null
    const box = new THREE.Box3()
    for (let index = 0; index + 5 < pickBoxes.length; index += 6) {
      box.min.set(pickBoxes[index], pickBoxes[index + 1], pickBoxes[index + 2])
      box.max.set(pickBoxes[index + 3], pickBoxes[index + 4], pickBoxes[index + 5])
      const hit = pickRaycaster.ray.intersectBox(box, pickHit)
      if (!hit) continue
      const distance = hit.distanceTo(pickRaycaster.ray.origin)
      if (distance < bestDistance) {
        bestDistance = distance
        bestBox = box.clone()
      }
    }
    return bestBox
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
      controls.update()
      requestRender()
      return
    }
    const fov = THREE.MathUtils.degToRad(perspectiveCamera.fov)
    const distance = (boxRadius / Math.sin(fov / 2)) * 1.35
    const direction = perspectiveCamera.position.clone().sub(controls.target).normalize()
    if (direction.lengthSq() < 1e-9) direction.copy(isoDirection())
    controls.target.copy(boxCenter)
    perspectiveCamera.position.copy(boxCenter).addScaledVector(direction, distance)
    perspectiveCamera.updateProjectionMatrix()
    controls.update()
    requestRender()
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
    for (const [name, entry] of layerGroups) {
      entry.group.visible = !hiddenLayers.has(name)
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
    if (controls) {
      controls.dispose()
      controls = null
    }
  }

  function attachControls(): void {
    disposeControls()
    const camera = activeCamera()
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
      controls.zoomToCursor = selectedBox === null
      controls.update()
    } else {
      perspectiveCamera.aspect = Math.max(1e-3, canvas.clientWidth / Math.max(1, canvas.clientHeight))
      perspectiveCamera.near = Math.max(radius / 1000, 0.0001)
      perspectiveCamera.far = radius * 1000
      perspectiveCamera.up.set(0, 0, 1)
      perspectiveCamera.position.copy(center).add(isoDirection().multiplyScalar(fitDistance()))
      perspectiveCamera.lookAt(center)
      perspectiveCamera.updateProjectionMatrix()
      controls = new OrbitControls(perspectiveCamera, canvas)
      controls.enableRotate = true
      controls.enableDamping = false
      controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }
      controls.target.copy(center)
      controls.zoomToCursor = selectedBox === null
      controls.update()
    }
    controls.addEventListener('change', requestRender)
    void camera
  }

  function isoDirection(): THREE.Vector3 {
    return new THREE.Vector3(1, -1, 0.8).normalize()
  }

  function fitDistance(): number {
    const fov = THREE.MathUtils.degToRad(perspectiveCamera.fov)
    return (radius / Math.sin(fov / 2)) * 1.1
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
    const pivot = controls.target.clone()
    const selectedRadius = selectedBox
      ? Math.max(selectedBox.getSize(new THREE.Vector3()).length() / 2, radius * 0.002)
      : null
    const distance =
      selectedRadius !== null
        ? (selectedRadius / Math.sin(THREE.MathUtils.degToRad(perspectiveCamera.fov) / 2)) * 1.35
        : fitDistance()
    const up = new THREE.Vector3(0, 0, 1)
    if (command === 'preset-top') {
      perspectiveCamera.up.set(0, 1, 0)
      perspectiveCamera.position.set(pivot.x, pivot.y, pivot.z + distance)
    } else if (command === 'preset-front') {
      perspectiveCamera.up.copy(up)
      perspectiveCamera.position.set(pivot.x, pivot.y - distance, pivot.z)
    } else if (command === 'preset-right') {
      perspectiveCamera.up.copy(up)
      perspectiveCamera.position.set(pivot.x + distance, pivot.y, pivot.z)
    } else {
      perspectiveCamera.up.copy(up)
      perspectiveCamera.position.copy(pivot).add(isoDirection().multiplyScalar(distance))
    }
    controls.target.copy(pivot)
    perspectiveCamera.lookAt(pivot)
    controls.update()
    requestRender()
  }

  function resetView(): void {
    selectedBox = null
    selectionOutline.visible = false
    attachControls()
    applyLayerVisibility()
    requestRender()
  }

  function clearScene(): void {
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
    pickBoxes = payload.picks && payload.picks.length >= 6 ? payload.picks : null
    selectedBox = null
    selectionOutline.visible = false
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
      bounds = new THREE.Box3(new THREE.Vector3(center.x - 1, center.y - 1, center.z - 1), new THREE.Vector3(center.x + 1, center.y + 1, center.z + 1))
    }
    const diagonal = radius * 2
    capabilities = payload.capabilities

    for (const layer of payload.layers) {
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
        group.add(new THREE.Mesh(geometry, material))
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
      layerGroups.set(layer.name, entry)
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

  let pointerDown: { x: number; y: number } | null = null
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button === 0 && event.isPrimary) pointerDown = { x: event.clientX, y: event.clientY }
  })
  canvas.addEventListener('pointerup', (event) => {
    if (!pointerDown || event.button !== 0) return
    const start = pointerDown
    pointerDown = null
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
    if (mode !== '3d' || !pickBoxes) return
    const picked = pickAtPointer(event.clientX, event.clientY)
    if (picked) selectBox(picked)
    else clearSelection(true)
  })
  canvas.addEventListener('dblclick', (event) => {
    if (mode !== '3d' || !pickBoxes) return
    const picked = pickAtPointer(event.clientX, event.clientY)
    if (!picked) return
    selectBox(picked)
    focusBox(picked)
  })
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && selectedBox) clearSelection(true)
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
          layers: payload.layers.map((layer: WorkerLayer) => ({ name: layer.name, color: layer.color })),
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
        for (const name of message.hiddenLayers) hiddenLayers.add(name)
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
