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
  command: 'reset-view' | 'zoom-in' | 'zoom-out' | 'zoom-100' | 'toggle-checkerboard' | 'page-prev' | 'page-next'
}

interface ThemeMessage {
  type: 'set-theme'
  loadToken: string
  theme: 'light' | 'dark'
}

type HostMessage = LoadMessage | CommandMessage | ThemeMessage

interface WorkerLoadedMessage {
  type: 'loaded'
  token: string
  width: number
  height: number
  docWidth: number
  docHeight: number
  colorMode: string
  bitsPerChannel: number
  pageIndex: number
  pageCount: number
  bitmap?: ImageBitmap
  rgbaBuffer?: ArrayBuffer
  warnings: string[]
}

interface WorkerPageResultMessage {
  type: 'page-result'
  token: string
  pageIndex: number
  width?: number
  height?: number
  docWidth?: number
  docHeight?: number
  refused?: boolean
  runtimeWarning: string | null
  bitmap?: ImageBitmap
  rgbaBuffer?: ArrayBuffer
}

interface WorkerProgressMessage {
  type: 'progress'
  token: string
  message: string
  percent?: number
}

interface WorkerErrorMessage {
  type: 'error'
  token: string
  message: string
}

type WorkerOutbound =
  | WorkerLoadedMessage
  | WorkerPageResultMessage
  | WorkerProgressMessage
  | WorkerErrorMessage

const ZOOM_MIN = 0.05
const ZOOM_MAX = 16
const ZOOM_STEP_FACTOR = 1.25
const VIEW_PADDING_PX = 24

function startTiffPreview(): void {
  const bridge = window.__previewBridge
  if (!bridge) return

  const container = document.getElementById('app') ?? document.body
  const canvas = document.createElement('canvas')
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  canvas.style.display = 'block'
  canvas.style.cursor = 'grab'
  container.appendChild(canvas)

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  let theme: 'light' | 'dark' = 'dark'
  let checkerboard = true
  let runtimeWarning: string | null = null
  let currentToken = ''
  let worker: Worker | null = null

  let currentBitmap: ImageBitmap | null = null
  let fallbackCanvas: HTMLCanvasElement | null = null
  let imageWidth = 0
  let imageHeight = 0
  let docWidth = 0
  let docHeight = 0
  let pageIndex = 0
  let pendingPageIndex = 0
  let pageCount = 1

  let viewWidth = 1
  let viewHeight = 1
  let dpr = 1
  let scale = 1
  let offsetX = 0
  let offsetY = 0

  let isDragging = false
  let dragStartX = 0
  let dragStartY = 0
  let dragOriginX = 0
  let dragOriginY = 0

  let lightPattern: CanvasPattern | null = null
  let darkPattern: CanvasPattern | null = null
  let viewStateTimer: number | null = null

  function getCheckerPattern(): CanvasPattern | null {
    const cached = theme === 'dark' ? darkPattern : lightPattern
    if (cached) return cached
    const tile = document.createElement('canvas')
    tile.width = 16
    tile.height = 16
    const tCtx = tile.getContext('2d')
    if (!tCtx) return null
    const a = theme === 'dark' ? '#242830' : '#ffffff'
    const b = theme === 'dark' ? '#1b1e24' : '#e5e7eb'
    tCtx.fillStyle = a
    tCtx.fillRect(0, 0, 16, 16)
    tCtx.fillStyle = b
    tCtx.fillRect(0, 0, 8, 8)
    tCtx.fillRect(8, 8, 8, 8)
    const pattern = ctx.createPattern(tile, 'repeat')
    if (theme === 'dark') darkPattern = pattern
    else lightPattern = pattern
    return pattern
  }

  function clearDrawable(): void {
    if (currentBitmap) {
      currentBitmap.close()
      currentBitmap = null
    }
    fallbackCanvas = null
  }

  function setDrawable(width: number, height: number, bitmap?: ImageBitmap, rgbaBuffer?: ArrayBuffer): void {
    clearDrawable()
    imageWidth = width
    imageHeight = height
    if (bitmap) {
      currentBitmap = bitmap
      return
    }
    if (rgbaBuffer) {
      const off = document.createElement('canvas')
      off.width = width
      off.height = height
      const oCtx = off.getContext('2d')
      if (oCtx) {
        const clamped = new Uint8ClampedArray(rgbaBuffer)
        oCtx.putImageData(new ImageData(clamped, width, height), 0, 0)
      }
      fallbackCanvas = off
    }
  }

  function emitViewStateImmediate(): void {
    if (viewStateTimer !== null) {
      window.clearTimeout(viewStateTimer)
      viewStateTimer = null
    }
    if (!currentToken) return
    bridge.sendToHost({
      type: 'view-state',
      loadToken: currentToken,
      mode: '2d',
      wireframe: false,
      zoom: scale,
      checkerboard,
      runtimeWarning,
      pageIndex,
      ...(docWidth > 0 && docHeight > 0 ? { width: docWidth, height: docHeight } : {})
    })
  }

  function scheduleEmitViewState(): void {
    if (viewStateTimer !== null) return
    viewStateTimer = window.setTimeout(() => {
      viewStateTimer = null
      emitViewStateImmediate()
    }, 50)
  }

  function resizeCanvas(): void {
    const rect = container.getBoundingClientRect()
    viewWidth = Math.max(1, rect.width)
    viewHeight = Math.max(1, rect.height)
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.max(1, Math.round(viewWidth * dpr))
    canvas.height = Math.max(1, Math.round(viewHeight * dpr))
    render()
  }

  function centerAtScale(nextScale: number): void {
    scale = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, nextScale))
    offsetX = (viewWidth - imageWidth * scale) / 2
    offsetY = (viewHeight - imageHeight * scale) / 2
    render()
    scheduleEmitViewState()
  }

  function computeFitScale(): number {
    if (imageWidth <= 0 || imageHeight <= 0) return 1
    const availW = Math.max(64, viewWidth - VIEW_PADDING_PX * 2)
    const availH = Math.max(64, viewHeight - VIEW_PADDING_PX * 2)
    const fit = Math.min(1, availW / imageWidth, availH / imageHeight)
    return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, fit))
  }

  function fitView(): void {
    centerAtScale(computeFitScale())
  }

  function zoomAround(targetScale: number, anchorX: number, anchorY: number): void {
    const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, targetScale))
    if (Math.abs(clamped - scale) < 1e-6) return
    const imgX = (anchorX - offsetX) / scale
    const imgY = (anchorY - offsetY) / scale
    scale = clamped
    offsetX = anchorX - imgX * scale
    offsetY = anchorY - imgY * scale
    render()
    scheduleEmitViewState()
  }

  function requestPageStep(delta: -1 | 1): void {
    if (!worker || !currentToken || pageCount <= 1) return
    const next = Math.max(0, Math.min(pageCount - 1, pendingPageIndex + delta))
    if (next === pendingPageIndex) return
    pendingPageIndex = next
    worker.postMessage({
      type: 'render-page',
      token: currentToken,
      pageIndex: next
    })
  }

  function render(): void {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = theme === 'dark' ? '#15171c' : '#f3f4f6'
    ctx.fillRect(0, 0, viewWidth, viewHeight)

    const source = currentBitmap ?? fallbackCanvas
    if (!source || imageWidth <= 0 || imageHeight <= 0) return

    const drawX = offsetX
    const drawY = offsetY
    const drawW = imageWidth * scale
    const drawH = imageHeight * scale

    ctx.save()
    ctx.shadowColor = theme === 'dark' ? 'rgba(0, 0, 0, 0.45)' : 'rgba(15, 23, 42, 0.16)'
    ctx.shadowBlur = 18
    ctx.shadowOffsetY = 4
    ctx.fillStyle = checkerboard ? (theme === 'dark' ? '#1b1e24' : '#ffffff') : '#ffffff'
    ctx.fillRect(drawX, drawY, drawW, drawH)
    ctx.restore()

    if (checkerboard) {
      const pattern = getCheckerPattern()
      if (pattern) {
        ctx.save()
        ctx.beginPath()
        ctx.rect(drawX, drawY, drawW, drawH)
        ctx.clip()
        ctx.fillStyle = pattern
        ctx.fillRect(drawX, drawY, drawW, drawH)
        ctx.restore()
      }
    } else {
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(drawX, drawY, drawW, drawH)
    }

    ctx.imageSmoothingEnabled = scale < 2
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, drawX, drawY, drawW, drawH)
  }

  function disposeWorker(): void {
    if (worker) {
      worker.terminate()
      worker = null
    }
  }

  function handleLoad(message: LoadMessage): void {
    currentToken = message.loadToken
    theme = message.theme
    checkerboard = true
    runtimeWarning = null
    imageWidth = 0
    imageHeight = 0
    docWidth = 0
    docHeight = 0
    pageIndex = 0
    pendingPageIndex = 0
    pageCount = 1
    disposeWorker()
    clearDrawable()
    render()

    const raw = message.data
    if (!(raw instanceof Uint8Array) || raw.byteLength === 0) {
      bridge.sendToHost({
        type: 'error',
        loadToken: currentToken,
        message: '未收到有效的文件字节数据'
      })
      return
    }

    // 防止 IPC 共享底层池视图（byteOffset !== 0）导致 Transferable 越界或数据错误。
    const exactBuffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
    const token = currentToken
    const nextWorker = new Worker('./parser.worker.js')
    worker = nextWorker

    nextWorker.onmessage = (event: MessageEvent<WorkerOutbound>) => {
      const payload = event.data
      if (!payload || payload.token !== currentToken) {
        if ('bitmap' in payload && payload.bitmap) payload.bitmap.close()
        return
      }
      if (payload.type === 'progress') {
        bridge.sendToHost({
          type: 'progress',
          loadToken: token,
          message: payload.message,
          ...(payload.percent === undefined ? {} : { percent: payload.percent })
        })
        return
      }
      if (payload.type === 'error') {
        bridge.sendToHost({ type: 'error', loadToken: token, message: payload.message })
        return
      }
      if (payload.type === 'loaded') {
        runtimeWarning = null
        docWidth = payload.docWidth
        docHeight = payload.docHeight
        pageIndex = payload.pageIndex
        pendingPageIndex = payload.pageIndex
        pageCount = payload.pageCount
        setDrawable(payload.width, payload.height, payload.bitmap, payload.rgbaBuffer)
        resizeCanvas()
        fitView()
        bridge.sendToHost({
          type: 'loaded',
          loadToken: token,
          layers: [],
          stats: {
            entities: payload.pageCount,
            triangles: 0,
            segments: 0,
            texts: 0,
            width: payload.docWidth,
            height: payload.docHeight,
            colorMode: payload.colorMode,
            bitsPerChannel: payload.bitsPerChannel,
            pageCount: payload.pageCount
          },
          warnings: payload.warnings,
          capabilities: {
            twoD: true,
            threeD: false,
            texts: false,
            canvas2d: true
          }
        })
        emitViewStateImmediate()
        return
      }
      if (payload.type === 'page-result') {
        runtimeWarning = payload.runtimeWarning
        if (!payload.refused && payload.width && payload.height && (payload.bitmap || payload.rgbaBuffer)) {
          pageIndex = payload.pageIndex
          pendingPageIndex = payload.pageIndex
          if (payload.docWidth && payload.docHeight) {
            docWidth = payload.docWidth
            docHeight = payload.docHeight
          }
          setDrawable(payload.width, payload.height, payload.bitmap, payload.rgbaBuffer)
          fitView()
        } else {
          pendingPageIndex = pageIndex
        }
        emitViewStateImmediate()
      }
    }

    nextWorker.onerror = () => {
      if (token !== currentToken) return
      bridge.sendToHost({ type: 'error', loadToken: token, message: 'TIFF 解析线程异常终止' })
    }

    nextWorker.postMessage(
      {
        type: 'parse',
        token,
        bytes: exactBuffer,
        fileName: message.fileName
      },
      [exactBuffer]
    )
  }

  function handleCommand(message: CommandMessage): void {
    if (message.loadToken !== currentToken) return
    const cx = viewWidth / 2
    const cy = viewHeight / 2
    switch (message.command) {
      case 'reset-view':
        fitView()
        break
      case 'zoom-in':
        zoomAround(scale * ZOOM_STEP_FACTOR, cx, cy)
        break
      case 'zoom-out':
        zoomAround(scale / ZOOM_STEP_FACTOR, cx, cy)
        break
      case 'zoom-100':
        zoomAround(1, cx, cy)
        break
      case 'toggle-checkerboard':
        checkerboard = !checkerboard
        render()
        emitViewStateImmediate()
        break
      case 'page-prev':
        requestPageStep(-1)
        break
      case 'page-next':
        requestPageStep(1)
        break
    }
  }

  bridge.onHostMessage((raw) => {
    if (!raw || typeof raw !== 'object') return
    const message = raw as HostMessage
    if (message.type === 'load') {
      handleLoad(message)
    } else if (message.type === 'command') {
      handleCommand(message)
    } else if (message.type === 'set-theme') {
      if (message.loadToken !== currentToken) return
      theme = message.theme === 'light' ? 'light' : 'dark'
      render()
    }
  })

  canvas.addEventListener(
    'wheel',
    (event) => {
      if (imageWidth <= 0 || imageHeight <= 0) return
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      const anchorX = event.clientX - rect.left
      const anchorY = event.clientY - rect.top
      const deltaModeScale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1
      const delta = event.deltaY * deltaModeScale
      if (delta === 0) return
      const factor = Math.pow(1.0015, -delta)
      zoomAround(scale * factor, anchorX, anchorY)
    },
    { passive: false }
  )

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || imageWidth <= 0 || imageHeight <= 0) return
    isDragging = true
    dragStartX = event.clientX
    dragStartY = event.clientY
    dragOriginX = offsetX
    dragOriginY = offsetY
    canvas.style.cursor = 'grabbing'
    canvas.setPointerCapture(event.pointerId)
  })

  canvas.addEventListener('pointermove', (event) => {
    if (!isDragging) return
    offsetX = dragOriginX + (event.clientX - dragStartX)
    offsetY = dragOriginY + (event.clientY - dragStartY)
    render()
  })

  const endDrag = (event: PointerEvent): void => {
    if (!isDragging) return
    isDragging = false
    canvas.style.cursor = 'grab'
    if (canvas.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId)
    }
  }
  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)

  canvas.addEventListener('dblclick', (event) => {
    if (imageWidth <= 0 || imageHeight <= 0) return
    const rect = canvas.getBoundingClientRect()
    const fit = computeFitScale()
    if (Math.abs(scale - 1) < 0.02) {
      fitView()
    } else if (Math.abs(scale - fit) < 0.02 && fit < 0.98) {
      zoomAround(1, event.clientX - rect.left, event.clientY - rect.top)
    } else {
      zoomAround(1, event.clientX - rect.left, event.clientY - rect.top)
    }
  })

  window.addEventListener('keydown', (event) => {
    if (pageCount <= 1) return
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault()
      requestPageStep(-1)
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault()
      requestPageStep(1)
    }
  })

  const resizeObserver = new ResizeObserver(() => resizeCanvas())
  resizeObserver.observe(container)
  resizeCanvas()
  bridge.sendToHost({ type: 'ready', loadToken: '' })
}

startTiffPreview()
