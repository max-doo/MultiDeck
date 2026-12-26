import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../../icons/AppIcon'
import { PreviewFallbackState, PreviewHeader, PreviewZoomControls } from '../WorkbenchPreviewChrome'
import { FileExtensionIcon } from '../FileTypeIcon'
import { useAppearanceStore } from '../../../store/appearanceStore'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import {
  cancelBlenderRuntimeDownloadExtension,
  downloadBlenderRuntimeExtension,
  downloadDwgConverterExtension,
  pickBlenderPathExtension,
  usePreviewExtensionsStore
} from '../../../store/previewExtensionStore'
import {
  PREVIEW_EXTENSION_GUEST_EVENT,
  PREVIEW_EXTENSION_GUEST_HOST_MESSAGE,
  PREVIEW_EXTENSION_LOAD_TIMEOUT_MS,
  parsePreviewGuestEvent,
  type PreviewExtensionBlenderRuntimeInfo,
  type PreviewExtensionDwgConverterInfo,
  type PreviewExtensionGuestEvent,
  type PreviewGuestCapabilities,
  type PreviewGuestLayer,
  type PreviewGuestStats,
  type PreviewExtensionId,
  type PreviewExtensionPreparedFile,
  type PreviewViewCommand,
  type PreviewThemeMode
} from '../../../../../shared/types/previewExtension'
import {
  DEFAULT_SUN_AZIMUTH_DEG,
  DEFAULT_SUN_ELEVATION_DEG
} from '../../../../../shared/utils/previewExtCamera'

type SurfacePhase = 'loading' | 'ready' | 'error' | 'needs-converter' | 'needs-blender'

interface PreviewExtensionSurfaceProps {
  extensionId: PreviewExtensionId
  version: string
  workspacePath: string
  relativePath: string
  fileName: string
}

const toolbarButtonClass =
  'flex h-7 items-center gap-1 rounded-md px-2 text-label font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:cursor-default disabled:opacity-40'
const iconBtnClass =
  'flex h-7 w-7 items-center justify-center rounded-md text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:cursor-default disabled:opacity-40'
const iconBtnActiveClass =
  'bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary'
const segmentedTrackClass =
  'inline-flex items-center gap-0.5 rounded-lg border border-border-subtle bg-surface-subtle p-0.5'
const segmentedItemClass =
  'inline-flex h-6 items-center justify-center gap-1 rounded-md px-1.5 text-label font-medium transition-colors disabled:cursor-default disabled:opacity-40'
const segmentedActiveClass = 'bg-surface-elevated text-fg-primary shadow-sm'
const segmentedIdleClass = 'text-fg-muted hover:text-fg-primary'

const CANVAS_ZOOM_MIN = 0.05
const CANVAS_ZOOM_MAX = 16

function extOfPath(path: string, fallback: string): string {
  const normalized = path.replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot) : fallback
}

function isSameStringSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a)
  const setB = new Set(b)
  if (setA.size !== setB.size) return false
  for (const entry of setA) {
    if (!setB.has(entry)) return false
  }
  return true
}

// CAD 图纸（DXF 及其转换来源 DWG）固定深色画布 + 亮色线条，模拟 CAD 工作区观感。
const CAD_DARK_EXTENSION_IDS: ReadonlySet<PreviewExtensionId> = new Set(['preview-dxf', 'preview-dwg'])

function createLoadToken(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // 降级到时间戳随机串
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`
}

export function PreviewExtensionSurface({
  extensionId,
  version,
  workspacePath,
  relativePath,
  fileName
}: PreviewExtensionSurfaceProps): JSX.Element {
  const appTheme = useAppearanceStore((s) => s.resolvedTheme)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const { items, converterProgress } = usePreviewExtensionsStore()
  const item = items.find((entry) => entry.id === extensionId)

  const [phase, setPhase] = useState<SurfacePhase>('loading')
  const [message, setMessage] = useState('正在读取文件…')
  const [progressPercent, setProgressPercent] = useState<number | null>(null)
  const [elapsedSec, setElapsedSec] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [slow, setSlow] = useState(false)
  const [layers, setLayers] = useState<PreviewGuestLayer[]>([])
  const [hiddenLayers, setHiddenLayers] = useState<string[]>([])
  const [defaultHiddenLayers, setDefaultHiddenLayers] = useState<string[]>([])
  const [layerMenuPosition, setLayerMenuPosition] = useState<{ top: number; right: number } | null>(null)
  const [displayMenuPosition, setDisplayMenuPosition] = useState<{ top: number; right: number } | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [runtimeWarning, setRuntimeWarning] = useState<string | null>(null)
  const [stats, setStats] = useState<PreviewGuestStats | null>(null)
  const [capabilities, setCapabilities] = useState<PreviewGuestCapabilities>({
    twoD: item?.twoD ?? true,
    threeD: item?.threeD ?? true,
    texts: false,
    canvas2d: false
  })
  const [viewMode, setViewMode] = useState<'2d' | '3d'>(item?.twoD ? '2d' : '3d')
  const [wireframe, setWireframe] = useState(false)
  const [measuring, setMeasuring] = useState(false)
  const [walkthrough, setWalkthrough] = useState(false)
  const [skyEnabled, setSkyEnabled] = useState(true)
  const [projection, setProjection] = useState<'perspective' | 'ortho'>('perspective')
  const [shadowsEnabled, setShadowsEnabled] = useState(false)
  const [sunAzimuth, setSunAzimuth] = useState(DEFAULT_SUN_AZIMUTH_DEG)
  const [sunElevation, setSunElevation] = useState(DEFAULT_SUN_ELEVATION_DEG)
  const [textVisible, setTextVisible] = useState(true)
  const [zoom, setZoom] = useState(1)
  const [checkerboard, setCheckerboard] = useState(true)
  const [pageIndex, setPageIndex] = useState(0)
  const [pageDimensions, setPageDimensions] = useState<{ width: number; height: number } | null>(null)
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null)
  const [thumbnailOnly, setThumbnailOnly] = useState(false)
  const [converter, setConverter] = useState<
    PreviewExtensionDwgConverterInfo | PreviewExtensionBlenderRuntimeInfo | null
  >(null)
  const [blendRuntime, setBlendRuntime] = useState<PreviewExtensionBlenderRuntimeInfo | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [webviewEpoch, setWebviewEpoch] = useState(0)
  const [convertedFromDwg, setConvertedFromDwg] = useState(false)
  const [convertedBadge, setConvertedBadge] = useState(false)

  const webviewRef = useRef<Electron.WebviewTag | null>(null)
  const layerButtonRef = useRef<HTMLButtonElement | null>(null)
  const layerMenuRef = useRef<HTMLDivElement | null>(null)
  const displayButtonRef = useRef<HTMLButtonElement | null>(null)
  const displayMenuRef = useRef<HTMLDivElement | null>(null)
  const tokenRef = useRef('')
  const domReadyRef = useRef(false)
  const pendingLoadRef = useRef<Record<string, unknown> | null>(null)
  const timerRef = useRef<number | null>(null)
  const r12TriedRef = useRef(false)
  const convertedFromDwgRef = useRef(false)
  const themeRef = useRef<PreviewThemeMode>(appTheme === 'dark' ? 'dark' : 'light')
  const thumbnailUrlRef = useRef<string | null>(null)
  const guestEventHandlerRef = useRef<(raw: unknown) => void>(() => undefined)

  const surfaceTheme: PreviewThemeMode =
    CAD_DARK_EXTENSION_IDS.has(extensionId) || appTheme === 'dark' ? 'dark' : 'light'
  themeRef.current = surfaceTheme

  useEffect(() => {
    if (phase !== 'loading') {
      setElapsedSec(0)
      return
    }
    const startedAt = Date.now()
    setElapsedSec(0)
    const timer = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - startedAt) / 1000))
    }, 500)
    return () => window.clearInterval(timer)
  }, [phase])

  const revokeThumbnail = useCallback(() => {
    if (thumbnailUrlRef.current) {
      URL.revokeObjectURL(thumbnailUrlRef.current)
      thumbnailUrlRef.current = null
    }
    setThumbnailUrl(null)
  }, [])

  const flushPendingLoad = useCallback(() => {
    const webview = webviewRef.current
    const pending = pendingLoadRef.current
    if (!webview || !domReadyRef.current || !pending) return
    const token = pending.loadToken
    if (token !== tokenRef.current) return
    pendingLoadRef.current = null
    try {
      webview.send(PREVIEW_EXTENSION_GUEST_HOST_MESSAGE, pending)
    } catch {
      setPhase('error')
      setError('无法向预览进程发送文件数据')
    }
  }, [])

  // 兜底处理 dom-ready 早于监听器挂载的竞态（例如从转换器确认卡片切回预览时
  // webview 重新挂载、页面在同源协议下瞬间就绪）。webview 已有 URL 即说明 guest 已附加。
  const markWebviewReadyAndFlush = useCallback(() => {
    const webview = webviewRef.current
    if (!webview) return
    if (!domReadyRef.current) {
      try {
        const url = typeof webview.getURL === 'function' ? webview.getURL() : ''
        if (url) domReadyRef.current = true
      } catch {
        // guest 尚未附加
      }
    }
    if (domReadyRef.current) flushPendingLoad()
  }, [flushPendingLoad])

  const sendCommand = useCallback((command: PreviewViewCommand) => {
    const webview = webviewRef.current
    const token = tokenRef.current
    if (!webview || !domReadyRef.current || !token) return
    try {
      webview.send(PREVIEW_EXTENSION_GUEST_HOST_MESSAGE, { type: 'command', loadToken: token, command })
    } catch {
      // guest 已销毁
    }
  }, [])

  const sendSun = useCallback((azimuth: number, elevation: number) => {
    setSunAzimuth(azimuth)
    setSunElevation(elevation)
    const webview = webviewRef.current
    const token = tokenRef.current
    if (!webview || !domReadyRef.current || !token) return
    try {
      webview.send(PREVIEW_EXTENSION_GUEST_HOST_MESSAGE, {
        type: 'set-sun',
        loadToken: token,
        azimuth,
        elevation
      })
    } catch {
      // guest 已销毁
    }
  }, [])

  const loadFile = useCallback(
    async (revision?: 'r12') => {
      const token = createLoadToken()
      tokenRef.current = token
      setMeasuring(false)
      setWalkthrough(false)
      setProjection('perspective')
      setShadowsEnabled(false)
      setTextVisible(true)
      setDisplayMenuPosition(null)
      setLayerMenuPosition(null)
      domReadyRef.current = domReadyRef.current && webviewRef.current !== null
      pendingLoadRef.current = null
      setError(null)
      setSlow(false)
      setPhase('loading')
      setMessage(extensionId === 'preview-dwg' ? '正在准备 DWG 预览…' : '正在读取文件…')
      if (extensionId === 'preview-blend') setMessage('正在生成 Blender 三维预览…')
      setProgressPercent(null)
      setElapsedSec(0)
      setWarnings([])
      setRuntimeWarning(null)
      setStats(null)
      setLayers([])
      setHiddenLayers([])
      setDefaultHiddenLayers([])
      setZoom(1)
      setCheckerboard(true)
      setPageIndex(0)
      setPageDimensions(null)
      setThumbnailOnly(false)
      revokeThumbnail()
      if (timerRef.current) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setSlow(true), PREVIEW_EXTENSION_LOAD_TIMEOUT_MS)
      let response: { success: boolean; data?: PreviewExtensionPreparedFile; error?: string }
      try {
        response = await window.api.previewExt.prepareFile({
          workspaceRoot: workspacePath,
          relativePath,
          extensionId,
          dwgRevision: revision
        })
      } catch (err) {
        response = { success: false, error: err instanceof Error ? err.message : String(err) }
      }
      if (tokenRef.current !== token) return
      if (!response.success || !response.data) {
        if (timerRef.current) window.clearTimeout(timerRef.current)
        setPhase('error')
        setError(response.error ?? '读取文件失败')
        return
      }
      const prepared = response.data
      if (prepared.needsConverter) {
        if (timerRef.current) window.clearTimeout(timerRef.current)
        if (prepared.converterKind === 'blender-runtime') {
          setBlendRuntime(prepared.converter as PreviewExtensionBlenderRuntimeInfo)
          if (prepared.blendThumbnailPng && prepared.blendThumbnailPng.byteLength > 0) {
            const blob = new Blob([new Uint8Array(prepared.blendThumbnailPng)], { type: 'image/png' })
            const url = URL.createObjectURL(blob)
            thumbnailUrlRef.current = url
            setThumbnailUrl(url)
          } else {
            const thumbRes = await window.api.previewExt.prepareBlendThumbnail({
              workspaceRoot: workspacePath,
              relativePath
            })
            if (tokenRef.current !== token) return
            if (thumbRes.success && thumbRes.data?.png && thumbRes.data.png.byteLength > 0) {
              const blob = new Blob([new Uint8Array(thumbRes.data.png)], { type: 'image/png' })
              const url = URL.createObjectURL(blob)
              thumbnailUrlRef.current = url
              setThumbnailUrl(url)
            }
          }
          setPhase('needs-blender')
          return
        }
        setConverter(prepared.converter)
        setPhase('needs-converter')
        return
      }
      if (prepared.convertedFromDwg) {
        convertedFromDwgRef.current = true
        setConvertedFromDwg(true)
      }
      if (prepared.convertedFromBlend) {
        setConvertedFromDwg(false)
        setConvertedBadge(true)
        setBlendRuntime(null)
      }
      if (prepared.blendFallbackThumbnail && prepared.bytes.byteLength > 0) {
        const blob = new Blob([new Uint8Array(prepared.bytes)], { type: 'image/png' })
        const url = URL.createObjectURL(blob)
        thumbnailUrlRef.current = url
        setThumbnailUrl(url)
        setThumbnailOnly(true)
        setPhase('ready')
        setWarnings(prepared.warnings ?? [])
        if (timerRef.current) window.clearTimeout(timerRef.current)
        return
      }
      if (prepared.warnings && prepared.warnings.length > 0) setWarnings(prepared.warnings)
      setMessage(prepared.convertedFromDwg ? '正在解析转换后的 DXF…' : '正在解析模型…')
      setProgressPercent(null)
      pendingLoadRef.current = {
        type: 'load',
        loadToken: token,
        fileName: prepared.fileName,
        data: prepared.bytes,
        theme: themeRef.current
      }
      markWebviewReadyAndFlush()
      flushPendingLoad()
    },
    [extensionId, relativePath, workspacePath, flushPendingLoad, markWebviewReadyAndFlush, revokeThumbnail]
  )

  guestEventHandlerRef.current = (raw: unknown) => {
    const token = tokenRef.current
    if (!token) return
    const event: PreviewExtensionGuestEvent | null = parsePreviewGuestEvent(raw, token)
    if (!event) return
    switch (event.type) {
      case 'ready':
        break
      case 'progress':
        setMessage(event.message)
        setProgressPercent(event.percent ?? null)
        break
      case 'thumbnail': {
        const blob = new Blob([event.data], { type: event.mimeType })
        const url = URL.createObjectURL(blob)
        if (thumbnailUrlRef.current) URL.revokeObjectURL(thumbnailUrlRef.current)
        thumbnailUrlRef.current = url
        setThumbnailUrl(url)
        break
      }
      case 'loaded': {
        if (timerRef.current) window.clearTimeout(timerRef.current)
        setSlow(false)
        setLayers(event.layers)
        const initialHidden = event.layers
          .filter((layer) => layer.defaultHidden === true)
          .map((layer) => layer.id ?? layer.name)
        setDefaultHiddenLayers(initialHidden)
        setHiddenLayers(initialHidden)
        setRuntimeWarning(null)
        if (event.warnings.length > 0) setWarnings((prev) => [...prev, ...event.warnings])
        setStats(event.stats)
        setCapabilities(event.capabilities)
        setThumbnailOnly(event.thumbnailOnly === true)
        if (event.thumbnailOnly !== true) revokeThumbnail()
        if (event.capabilities.twoD && !event.capabilities.threeD) setViewMode('2d')
        else if (event.capabilities.threeD && !event.capabilities.twoD) setViewMode('3d')
        setPhase('ready')
        setMessage('')
        setProgressPercent(null)
        break
      }
      case 'view-state':
        setViewMode(event.mode)
        setWireframe(event.wireframe)
        setMeasuring(event.measuring === true)
        setWalkthrough(event.walkthrough === true)
        if (event.skyEnabled !== undefined) setSkyEnabled(event.skyEnabled)
        if (event.projection !== undefined) setProjection(event.projection)
        if (event.shadowsEnabled !== undefined) setShadowsEnabled(event.shadowsEnabled)
        if (event.sunAzimuth !== undefined) setSunAzimuth(event.sunAzimuth)
        if (event.sunElevation !== undefined) setSunElevation(event.sunElevation)
        if (event.textVisible !== undefined) setTextVisible(event.textVisible)
        if (event.zoom !== undefined) setZoom(event.zoom)
        if (event.checkerboard !== undefined) setCheckerboard(event.checkerboard)
        if (event.runtimeWarning !== undefined) setRuntimeWarning(event.runtimeWarning)
        if (event.pageIndex !== undefined) setPageIndex(event.pageIndex)
        if (event.width !== undefined && event.height !== undefined) {
          setPageDimensions({ width: event.width, height: event.height })
        }
        break
      case 'error': {
        if (timerRef.current) window.clearTimeout(timerRef.current)
        if (convertedFromDwgRef.current && !r12TriedRef.current) {
          r12TriedRef.current = true
          setMessage('解析失败，尝试降级为 R12 转换…')
          void loadFile('r12')
          return
        }
        setPhase('error')
        setError(event.message)
        setProgressPercent(null)
        break
      }
    }
  }

  // 每次重试/版本变化重新读取文件
  useEffect(() => {
    r12TriedRef.current = false
    convertedFromDwgRef.current = false
    setConvertedFromDwg(false)
    setConvertedBadge(false)
    setPhase('loading')
    domReadyRef.current = false
    void loadFile()
    return () => {
      tokenRef.current = ''
      if (timerRef.current) window.clearTimeout(timerRef.current)
    }
  }, [attempt, webviewEpoch, loadFile])

  useEffect(() => {
    return () => {
      if (thumbnailUrlRef.current) URL.revokeObjectURL(thumbnailUrlRef.current)
      thumbnailUrlRef.current = null
    }
  }, [])

  // 主题切换：已加载后只发 set-theme，不重载文件
  useEffect(() => {
    const webview = webviewRef.current
    const token = tokenRef.current
    if (!webview || !domReadyRef.current || !token) return
    try {
      webview.send(PREVIEW_EXTENSION_GUEST_HOST_MESSAGE, {
        type: 'set-theme',
        loadToken: token,
        theme: surfaceTheme
      })
    } catch {
      // guest 尚未就绪时由下一次 load 携带主题
    }
  }, [surfaceTheme])

  // 转换器下载完成（toolsReady 变化）后自动重新读取
  useEffect(() => {
    if (phase === 'needs-converter' && item?.toolsReady) {
      setAttempt((value) => value + 1)
    }
  }, [item?.toolsReady, phase])

  // 便携版 Blender 下载完成后自动重新尝试三维预览
  useEffect(() => {
    if (phase === 'needs-blender' && item?.blender && item.blender.runtimeStatus !== 'missing' && !item.blender.portableDownloading) {
      setAttempt((value) => value + 1)
    }
  }, [item?.blender?.runtimeStatus, item?.blender?.portableDownloading, phase])

  useEffect(() => {
    if (extensionId !== 'preview-blend') return
    return () => {
      void window.api.previewExt.cancelBlendPrepare({ workspaceRoot: workspacePath, relativePath })
    }
  }, [extensionId, workspacePath, relativePath])

  // <webview> 事件订阅（卸载节点即销毁 guest 与 Worker）。
  // 转换器确认卡片阶段不渲染 webview，切回加载态时 webview 会重新挂载，
  // 因此依赖必须是“是否挂载了 webview”而不是单一的 never-terminated 布尔。
  const webviewMounted = phase !== 'needs-converter' && phase !== 'needs-blender'
  useEffect(() => {
    if (!webviewMounted) return
    const webview = webviewRef.current
    if (!webview) return
    domReadyRef.current = false
    const onDomReady = (): void => {
      domReadyRef.current = true
      flushPendingLoad()
    }
    const onStopLoading = (): void => {
      if (!domReadyRef.current) domReadyRef.current = true
      flushPendingLoad()
    }
    const onIpcMessage = (event: Event): void => {
      const message = event as Electron.IpcMessageEvent
      if (message.channel !== PREVIEW_EXTENSION_GUEST_EVENT) return
      guestEventHandlerRef.current(message.args?.[0])
    }
    const onFailLoad = (event: Event): void => {
      const details = event as Electron.DidFailLoadEvent
      if (!details.isMainFrame || details.errorCode === -3) return
      if (timerRef.current) window.clearTimeout(timerRef.current)
      setPhase('error')
      setError(details.errorDescription || `预览页面加载失败 (${details.errorCode})`)
    }
    const onRenderGone = (event: Event): void => {
      const details = (event as unknown as { details?: { reason?: string } }).details
      if (tokenRef.current === '') return
      if (timerRef.current) window.clearTimeout(timerRef.current)
      setPhase('error')
      setError(`预览进程已退出${details?.reason ? `（${details.reason}）` : ''}`)
    }
    webview.addEventListener('dom-ready', onDomReady)
    webview.addEventListener('did-stop-loading', onStopLoading)
    webview.addEventListener('ipc-message', onIpcMessage)
    webview.addEventListener('did-fail-load', onFailLoad)
    webview.addEventListener('render-process-gone', onRenderGone)
    // 监听器挂载前 dom-ready 可能已经触发，立即补一次就绪检查
    markWebviewReadyAndFlush()
    return () => {
      webview.removeEventListener('dom-ready', onDomReady)
      webview.removeEventListener('did-stop-loading', onStopLoading)
      webview.removeEventListener('ipc-message', onIpcMessage)
      webview.removeEventListener('did-fail-load', onFailLoad)
      webview.removeEventListener('render-process-gone', onRenderGone)
    }
  }, [webviewMounted, webviewEpoch, flushPendingLoad, markWebviewReadyAndFlush])

  const openExternally = useCallback(() => {
    void openInSystem(relativePath)
  }, [openInSystem, relativePath])

  const retry = useCallback(() => {
    r12TriedRef.current = false
    convertedFromDwgRef.current = false
    setConvertedFromDwg(false)
    setWebviewEpoch((value) => value + 1)
    setAttempt((value) => value + 1)
  }, [])

  // 图层与显示设置菜单渲染到 document.body：<webview> 是独立的原生合成层，留在工具栏内的
  // 普通绝对定位浮层会被视口盖住。fixed + portal 才能稳定浮在预览之上。
  useEffect(() => {
    if (!layerMenuPosition && !displayMenuPosition) return
    const closeAll = (): void => {
      setLayerMenuPosition(null)
      setDisplayMenuPosition(null)
    }
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (!target) return
      if (layerMenuRef.current?.contains(target) || layerButtonRef.current?.contains(target)) return
      if (displayMenuRef.current?.contains(target) || displayButtonRef.current?.contains(target)) return
      closeAll()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') closeAll()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', closeAll)
    window.addEventListener('scroll', closeAll, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', closeAll)
      window.removeEventListener('scroll', closeAll, true)
    }
  }, [layerMenuPosition, displayMenuPosition])

  const toggleLayerMenu = useCallback(() => {
    setDisplayMenuPosition(null)
    if (layerMenuPosition) {
      setLayerMenuPosition(null)
      return
    }
    const rect = layerButtonRef.current?.getBoundingClientRect()
    if (!rect) return
    setLayerMenuPosition({
      top: Math.round(rect.bottom + 6),
      right: Math.max(8, Math.round(window.innerWidth - rect.right))
    })
  }, [layerMenuPosition])

  const toggleDisplayMenu = useCallback(() => {
    setLayerMenuPosition(null)
    if (displayMenuPosition) {
      setDisplayMenuPosition(null)
      return
    }
    const rect = displayButtonRef.current?.getBoundingClientRect()
    if (!rect) return
    setDisplayMenuPosition({
      top: Math.round(rect.bottom + 6),
      right: Math.max(8, Math.round(window.innerWidth - rect.right))
    })
  }, [displayMenuPosition])

  const applyHiddenLayers = useCallback((next: string[]) => {
    setHiddenLayers(next)
    const webview = webviewRef.current
    const token = tokenRef.current
    if (webview && domReadyRef.current && token) {
      try {
        webview.send(PREVIEW_EXTENSION_GUEST_HOST_MESSAGE, { type: 'set-layers', loadToken: token, hiddenLayers: next })
      } catch {
        // guest 已销毁
      }
    }
  }, [])

  const toggleLayer = useCallback(
    (layerKey: string) => {
      setHiddenLayers((prev) => {
        const next = prev.includes(layerKey) ? prev.filter((entry) => entry !== layerKey) : [...prev, layerKey]
        const webview = webviewRef.current
        const token = tokenRef.current
        if (webview && domReadyRef.current && token) {
          try {
            webview.send(PREVIEW_EXTENSION_GUEST_HOST_MESSAGE, { type: 'set-layers', loadToken: token, hiddenLayers: next })
          } catch {
            // guest 已销毁
          }
        }
        return next
      })
    },
    []
  )

  const converterState = converterProgress[extensionId]

  if (phase === 'needs-blender' && blendRuntime) {
    const downloading = Boolean(converterState) || item?.blender?.portableDownloading === true
    const percent = converterState?.totalBytes
      ? Math.min(100, Math.round(((converterState.receivedBytes ?? 0) / converterState.totalBytes) * 100))
      : 0
    const phaseLabel =
      converterState?.phase === 'downloading'
        ? `下载中 ${percent}%`
        : converterState?.phase === 'verifying'
          ? '正在校验 SHA-256'
          : converterState?.phase === 'extracting'
            ? '正在解压便携版'
            : '正在准备'
    return (
      <div className="flex-1 h-full min-h-0 flex flex-col" data-preview-ext={extensionId}>
        <PreviewHeader
          theme={appTheme === 'dark' ? 'dark' : 'light'}
          left={
            <>
              <FileExtensionIcon extension=".blend" size={16} />
              <span className="truncate text-body font-medium text-fg-primary" title={fileName}>{fileName}</span>
            </>
          }
          right={
            <button type="button" className={toolbarButtonClass} title="用系统默认程序打开" onClick={openExternally}>
              <AppIcon name="open_in_new" size={15} />
            </button>
          }
        />
        {blendRuntime.lastError && (
          <div className="border-b border-border-subtle bg-surface-chrome px-3 py-1.5 text-caption text-fg-muted">
            {blendRuntime.lastError}
          </div>
        )}
        <div className="relative flex-1 min-h-0">
          {thumbnailUrl && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface-solid p-4">
              <img src={thumbnailUrl} alt="内嵌预览图" className="max-h-full max-w-full object-contain opacity-45" />
            </div>
          )}
          <div className="absolute inset-0 flex items-center justify-center bg-surface-solid/35 px-6 text-center">
            <div className="max-w-md rounded-xl border border-border-subtle bg-surface-elevated p-5 shadow-lg">
              <PreviewFallbackState
                icon={<AppIcon name="cloud_download" size={24} />}
                title="未检测到 Blender"
                description={`下载官方便携版 Blender ${blendRuntime.portableVersion}（约 ${(blendRuntime.portableDownloadSizeBytes / 1024 / 1024).toFixed(0)} MB）用于生成三维预览，或指定已安装的 blender.exe。${downloading ? ` 当前状态：${phaseLabel}` : ''}`}
                actionLabel={downloading ? '取消下载' : '下载官方便携版'}
                actionIcon={downloading ? 'close' : 'download'}
                onAction={() => {
                  if (downloading) void cancelBlenderRuntimeDownloadExtension()
                  else void downloadBlenderRuntimeExtension()
                }}
                secondaryActionLabel="指定 Blender 路径"
                secondaryAction={() => void pickBlenderPathExtension()}
              />
              <div className="mt-3 flex justify-center">
                <button
                  type="button"
                  className="text-caption text-fg-muted hover:text-primary"
                  onClick={() => void window.api.openExternal(blendRuntime.portableHomepage)}
                >
                  Blender 官方下载页 · GPL-3.0
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (phase === 'needs-converter' && converter && 'downloadSizeBytes' in converter) {
    const downloading = Boolean(converterState)
    const percent = converterState?.totalBytes
      ? Math.min(100, Math.round(((converterState.receivedBytes ?? 0) / converterState.totalBytes) * 100))
      : 0
    return (
      <div className="flex-1 h-full min-h-0 flex flex-col" data-preview-ext={extensionId}>
        <PreviewFallbackState
          icon={<AppIcon name="cloud_download" size={24} />}
          title="预览 DWG 需要 GNU LibreDWG 转换器"
          description={
            <span>
              {`将下载 GNU LibreDWG 官方原包（约 ${(converter.downloadSizeBytes / 1024 / 1024).toFixed(1)} MB），并本地提取转换工具。`}
              {` ${converter.licenseNote}`}
              {' '}
              <button
                type="button"
                className="text-primary hover:underline"
                onClick={() => void window.api.openExternal(converter.homepage)}
              >
                官方项目
              </button>
              {downloading
                ? ` · ${converterState?.phase === 'downloading' ? `下载中 ${percent}%` : converterState?.phase === 'verifying' ? '校验中' : '解压中'}`
                : ''}
            </span>
          }
          actionLabel={downloading ? '正在准备转换器…' : '下载并安装转换器'}
          actionIcon="download"
          onAction={() => {
            if (downloading) return
            void downloadDwgConverterExtension(extensionId)
          }}
          secondaryActionLabel="用系统默认程序打开"
          secondaryAction={openExternally}
        />
      </div>
    )
  }

  const webviewSrc = `workbench-file://preview-ext/${extensionId}/${version}/index.html`
  const fileExt = extOfPath(relativePath, `.${extensionId.replace('preview-', '')}`)
  const isCanvas2d = capabilities.canvas2d === true
  const showOverlay = (phase !== 'ready' || thumbnailOnly) && phase !== 'needs-blender'
  const mergedWarnings = Array.from(
    new Set([...warnings, ...(runtimeWarning ? [runtimeWarning] : [])])
  )
  const layersModified = !isSameStringSet(hiddenLayers, defaultHiddenLayers)
  const activeWidth = pageDimensions?.width ?? stats?.width
  const activeHeight = pageDimensions?.height ?? stats?.height
  const pageCount = stats?.pageCount ?? 0
  const canvasStatsLabel =
    isCanvas2d && activeWidth && activeHeight
      ? [
          `${activeWidth} × ${activeHeight}`,
          stats?.colorMode
            ? `${stats.colorMode}${stats.bitsPerChannel ? ` ${stats.bitsPerChannel}位` : ''}`
            : null,
          pageCount > 1 ? `${pageCount} 页` : null
        ]
          .filter(Boolean)
          .join(' · ')
      : null
  const statusText =
    phase === 'loading'
      ? [
          message || '正在加载…',
          progressPercent !== null ? `${progressPercent}%` : null,
          slow ? '加载较慢，请稍候…' : null,
          elapsedSec >= 2 ? `${elapsedSec} 秒` : null
        ]
          .filter(Boolean)
          .join(' · ')
      : phase === 'error'
        ? error ?? '预览失败'
        : ''
  const shadowsSupported = (stats?.triangles ?? 0) > 0 && !wireframe
  const displayCustomized = wireframe || shadowsEnabled || projection === 'ortho' || !skyEnabled

  return (
    <div className="flex-1 h-full min-h-0 flex flex-col overflow-hidden bg-surface-solid" data-preview-ext={extensionId}>
      <PreviewHeader
        theme={appTheme === 'dark' ? 'dark' : 'light'}
        left={
          <>
            <FileExtensionIcon extension={fileExt} size={16} />
            <span className="truncate text-body font-medium text-fg-primary" title={fileName}>
              {fileName}
            </span>
            {item?.beta && (
              <span className="rounded border border-border-subtle px-1.5 py-0.5 text-caption text-fg-muted">Beta</span>
            )}
            {convertedFromDwg && (
              <span className="text-caption text-fg-muted">已转换</span>
            )}
            {convertedBadge && !thumbnailOnly && (
              <span className="text-caption text-fg-muted">已转换</span>
            )}
            {stats && phase === 'ready' && !thumbnailOnly && (
              <span className="hidden text-caption text-fg-muted sm:inline">
                {canvasStatsLabel ??
                  (stats.triangles > 0 ? `${stats.triangles.toLocaleString()} 面` : `${stats.segments.toLocaleString()} 段`)}
              </span>
            )}
          </>
        }
        right={
          <>
            {isCanvas2d && phase === 'ready' && !thumbnailOnly && (
              <>
                {pageCount > 1 && (
                  <>
                    <button
                      type="button"
                      className={toolbarButtonClass}
                      title="上一页"
                      disabled={pageIndex <= 0}
                      onClick={() => sendCommand('page-prev')}
                    >
                      <AppIcon name="chevron_left" size={15} />
                    </button>
                    <span className="min-w-[44px] text-center text-caption tabular-nums text-fg-muted">
                      {`${pageIndex + 1} / ${pageCount}`}
                    </span>
                    <button
                      type="button"
                      className={toolbarButtonClass}
                      title="下一页"
                      disabled={pageIndex >= pageCount - 1}
                      onClick={() => sendCommand('page-next')}
                    >
                      <AppIcon name="chevron_right" size={15} />
                    </button>
                    <div className="mx-1 h-4 w-px bg-border-subtle" />
                  </>
                )}
                <PreviewZoomControls
                  zoom={zoom}
                  minZoom={CANVAS_ZOOM_MIN}
                  maxZoom={CANVAS_ZOOM_MAX}
                  onZoomOut={() => sendCommand('zoom-out')}
                  onZoomIn={() => sendCommand('zoom-in')}
                  onReset={() => sendCommand('zoom-100')}
                  resetTitle="实际像素 (100%)"
                />
                <button
                  type="button"
                  className={iconBtnClass}
                  title="适应窗口"
                  aria-label="适应窗口"
                  onClick={() => sendCommand('reset-view')}
                >
                  <AppIcon name="fit_screen" size={15} />
                </button>
                <button
                  type="button"
                  className={`${iconBtnClass} ${checkerboard ? iconBtnActiveClass : ''}`}
                  title="切换透明网格背景"
                  aria-label="透明网格背景"
                  aria-pressed={checkerboard}
                  onClick={() => sendCommand('toggle-checkerboard')}
                >
                  <AppIcon name="grid_4x4" size={15} />
                </button>
              </>
            )}
            {!isCanvas2d && capabilities.twoD && capabilities.threeD && phase === 'ready' && (
              <div className={segmentedTrackClass} role="group" aria-label="视图维度">
                <button
                  type="button"
                  className={`${segmentedItemClass} ${viewMode === '2d' ? segmentedActiveClass : segmentedIdleClass}`}
                  aria-pressed={viewMode === '2d'}
                  title="2D 平面视图"
                  onClick={() => sendCommand('view-2d')}
                >
                  2D
                </button>
                <button
                  type="button"
                  className={`${segmentedItemClass} ${viewMode === '3d' ? segmentedActiveClass : segmentedIdleClass}`}
                  aria-pressed={viewMode === '3d'}
                  title="3D 立体视图"
                  onClick={() => sendCommand('view-3d')}
                >
                  3D
                </button>
              </div>
            )}
            {!isCanvas2d && viewMode === '3d' && capabilities.threeD && phase === 'ready' && !thumbnailOnly && (
              <div className={segmentedTrackClass} role="group" aria-label="导航模式">
                <button
                  type="button"
                  className={`${segmentedItemClass} w-7 px-0 ${!walkthrough ? segmentedActiveClass : segmentedIdleClass}`}
                  aria-label="轨道视角"
                  aria-pressed={!walkthrough}
                  title="轨道视角"
                  onClick={() => {
                    if (walkthrough) sendCommand('toggle-walkthrough')
                    webviewRef.current?.focus()
                  }}
                >
                  <AppIcon name="orbit" size={15} />
                </button>
                <button
                  type="button"
                  className={`${segmentedItemClass} w-7 px-0 ${walkthrough ? segmentedActiveClass : segmentedIdleClass}`}
                  aria-label="漫游模式"
                  aria-pressed={walkthrough}
                  title={walkthrough ? '退出漫游 · Esc' : '漫游模式（WASD 移动）'}
                  onClick={() => {
                    if (!walkthrough) sendCommand('toggle-walkthrough')
                    webviewRef.current?.focus()
                  }}
                >
                  <AppIcon name="directions_walk" size={15} />
                </button>
              </div>
            )}
            {!isCanvas2d && phase === 'ready' && !thumbnailOnly && (
              <div className="mx-0.5 h-4 w-px bg-border-subtle" />
            )}
            {capabilities.measure && phase === 'ready' && !thumbnailOnly && (
              <button
                type="button"
                className={`${iconBtnClass} ${measuring ? iconBtnActiveClass : ''}`}
                aria-label="卷尺"
                aria-pressed={measuring}
                title={measuring ? '退出卷尺 · Esc' : '卷尺测距'}
                onClick={() => {
                  sendCommand('toggle-measure')
                  webviewRef.current?.focus()
                }}
              >
                <AppIcon name="straighten" size={15} />
              </button>
            )}
            {!isCanvas2d && capabilities.texts && viewMode === '2d' && phase === 'ready' && !thumbnailOnly && (
              <button
                type="button"
                className={`${iconBtnClass} ${textVisible ? iconBtnActiveClass : ''}`}
                aria-label="文字标注"
                aria-pressed={textVisible}
                title={textVisible ? '隐藏文字标注' : '显示文字标注'}
                onClick={() => sendCommand('toggle-text')}
              >
                <AppIcon name="text_fields" size={15} />
              </button>
            )}
            {!isCanvas2d && viewMode === '3d' && capabilities.threeD && phase === 'ready' && !thumbnailOnly && (
              <div className="relative">
                <button
                  ref={displayButtonRef}
                  type="button"
                  className={`${iconBtnClass} ${displayMenuPosition || displayCustomized ? iconBtnActiveClass : ''}`}
                  aria-label="显示与视图设置"
                  aria-expanded={displayMenuPosition !== null}
                  title="显示与视图设置（投影 / 线框 / 天空 / 阴影）"
                  onClick={toggleDisplayMenu}
                >
                  <AppIcon name="tune" size={15} />
                </button>
                {displayMenuPosition &&
                  createPortal(
                    <div
                      ref={displayMenuRef}
                      role="dialog"
                      aria-label="显示与视图设置"
                      data-preview-display-menu="true"
                      className="liquid-glass-menu fixed z-popover w-64 rounded-xl border border-border-subtle p-2.5 text-fg-primary shadow-lg"
                      style={{ top: displayMenuPosition.top, right: displayMenuPosition.right }}
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-label font-medium text-fg-secondary">投影</span>
                          <div className={segmentedTrackClass} role="group" aria-label="投影模式">
                            <button
                              type="button"
                              className={`${segmentedItemClass} px-2 ${projection === 'perspective' ? segmentedActiveClass : segmentedIdleClass}`}
                              aria-pressed={projection === 'perspective'}
                              title="透视投影 (P)"
                              onClick={() => sendCommand('set-projection-perspective')}
                            >
                              <AppIcon name="view_in_ar" size={14} />
                              <span>透视</span>
                            </button>
                            <button
                              type="button"
                              className={`${segmentedItemClass} px-2 ${projection === 'ortho' ? segmentedActiveClass : segmentedIdleClass}`}
                              aria-pressed={projection === 'ortho'}
                              title="正交投影 (P)"
                              onClick={() => sendCommand('set-projection-ortho')}
                            >
                              <AppIcon name="orthographic" size={14} />
                              <span>正交</span>
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-label font-medium text-fg-secondary">渲染</span>
                          <div className={segmentedTrackClass} role="group" aria-label="渲染模式">
                            <button
                              type="button"
                              className={`${segmentedItemClass} px-2 ${!wireframe ? segmentedActiveClass : segmentedIdleClass}`}
                              aria-pressed={!wireframe}
                              onClick={() => { if (wireframe) sendCommand('toggle-wireframe') }}
                            >
                              <AppIcon name="view_in_ar" size={14} />
                              <span>实体</span>
                            </button>
                            <button
                              type="button"
                              className={`${segmentedItemClass} px-2 ${wireframe ? segmentedActiveClass : segmentedIdleClass}`}
                              aria-pressed={wireframe}
                              onClick={() => { if (!wireframe) sendCommand('toggle-wireframe') }}
                            >
                              <AppIcon name="grid_4x4" size={14} />
                              <span>线框</span>
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="my-2.5 border-t border-border-subtle" />

                      <div className="space-y-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={skyEnabled}
                          onClick={() => sendCommand('toggle-sky')}
                          className="flex w-full items-center justify-between rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-surface-hover"
                        >
                          <span className="flex items-center gap-2 text-label text-fg-primary">
                            <AppIcon name="wb_twilight" size={14} className="text-fg-secondary" />
                            <span>天空与地面</span>
                          </span>
                          <span
                            className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${skyEnabled ? 'bg-primary-fill' : 'bg-border-strong'}`}
                          >
                            <span
                              className={`inline-block h-3 w-3 rounded-full bg-on-fill shadow-sm transition-transform ${skyEnabled ? 'translate-x-3.5' : 'translate-x-0.5'}`}
                            />
                          </span>
                        </button>

                        <div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={shadowsEnabled && shadowsSupported}
                            disabled={!shadowsSupported}
                            onClick={() => sendCommand('toggle-shadows')}
                            className="flex w-full items-center justify-between rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-surface-hover disabled:cursor-default disabled:opacity-45 disabled:hover:bg-transparent"
                          >
                            <span className="flex items-center gap-2 text-label text-fg-primary">
                              <AppIcon name="shadows" size={14} className="text-fg-secondary" />
                              <span>太阳阴影</span>
                            </span>
                            <span
                              className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${shadowsEnabled && shadowsSupported ? 'bg-primary-fill' : 'bg-border-strong'}`}
                            >
                              <span
                                className={`inline-block h-3 w-3 rounded-full bg-on-fill shadow-sm transition-transform ${shadowsEnabled && shadowsSupported ? 'translate-x-3.5' : 'translate-x-0.5'}`}
                              />
                            </span>
                          </button>
                          {!shadowsSupported && (
                            <p className="px-1.5 pt-0.5 text-caption text-fg-muted">仅 3D 实体可用</p>
                          )}
                        </div>

                        {shadowsEnabled && shadowsSupported && (
                          <div className="space-y-2 rounded-lg border border-border-subtle bg-surface-subtle p-2">
                            <div className="flex items-center justify-between">
                              <span className="text-caption font-medium text-fg-secondary">太阳角度</span>
                              <button
                                type="button"
                                className="flex h-5 w-5 items-center justify-center rounded text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
                                title="复位默认日照角度"
                                aria-label="复位默认日照角度"
                                onClick={() => sendSun(DEFAULT_SUN_AZIMUTH_DEG, DEFAULT_SUN_ELEVATION_DEG)}
                              >
                                <AppIcon name="restart_alt" size={12} />
                              </button>
                            </div>
                            <label className="block space-y-1">
                              <div className="flex items-center justify-between text-caption text-fg-muted">
                                <span>方位</span>
                                <span className="tabular-nums text-fg-secondary">{Math.round(sunAzimuth)}°</span>
                              </div>
                              <input
                                type="range"
                                min={0}
                                max={360}
                                step={5}
                                value={sunAzimuth}
                                onChange={(event) => sendSun(Number(event.target.value), sunElevation)}
                                className="h-1.5 w-full cursor-pointer accent-primary"
                              />
                            </label>
                            <label className="block space-y-1">
                              <div className="flex items-center justify-between text-caption text-fg-muted">
                                <span>高度</span>
                                <span className="tabular-nums text-fg-secondary">{Math.round(sunElevation)}°</span>
                              </div>
                              <input
                                type="range"
                                min={10}
                                max={85}
                                step={2}
                                value={sunElevation}
                                onChange={(event) => sendSun(sunAzimuth, Number(event.target.value))}
                                className="h-1.5 w-full cursor-pointer accent-primary"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    </div>,
                    document.body
                  )}
              </div>
            )}
            {layers.length > 0 && phase === 'ready' && !thumbnailOnly && (
              <div className="relative">
                <button
                  ref={layerButtonRef}
                  type="button"
                  className={`${toolbarButtonClass} px-1.5 ${layerMenuPosition ? iconBtnActiveClass : ''}`}
                  title="图层"
                  aria-label="图层"
                  aria-expanded={layerMenuPosition !== null}
                  onClick={toggleLayerMenu}
                >
                  <AppIcon name="layers" size={15} />
                  <span className="tabular-nums text-caption">{layers.length}</span>
                  <AppIcon name="expand_more" size={12} />
                </button>
                {layerMenuPosition &&
                  createPortal(
                    <div
                      ref={layerMenuRef}
                      role="menu"
                      data-preview-layer-menu="true"
                      className="liquid-glass-menu fixed z-popover max-h-72 w-60 overflow-auto rounded-xl border border-border-subtle p-1 shadow-lg"
                      style={{ top: layerMenuPosition.top, right: layerMenuPosition.right }}
                    >
                      {layersModified && (
                        <button
                          type="button"
                          onClick={() => applyHiddenLayers(defaultHiddenLayers)}
                          className="mb-1 flex w-full items-center justify-between rounded-md border-b border-border-subtle px-2 py-1.5 text-left text-caption font-medium text-primary hover:bg-surface-hover"
                        >
                          <span>还原默认图层状态</span>
                          <AppIcon name="restart_alt" size={12} />
                        </button>
                      )}
                      {layers.map((layer) => {
                        const layerKey = layer.id ?? layer.name
                        const visible = !hiddenLayers.includes(layerKey)
                        const indentPx = isCanvas2d ? (layer.depth ?? 0) * 12 : 0
                        return (
                          <button
                            key={layerKey}
                            type="button"
                            onClick={() => toggleLayer(layerKey)}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-label text-fg-primary hover:bg-surface-hover"
                            style={indentPx > 0 ? { paddingLeft: `${8 + indentPx}px` } : undefined}
                          >
                            <AppIcon name={visible ? 'visibility' : 'visibility_off'} size={14} />
                            {layer.isGroup && (
                              <AppIcon name="folder" size={12} className="shrink-0 text-fg-muted" />
                            )}
                            {!isCanvas2d && (
                              <span
                                className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm border border-border-subtle"
                                style={{ backgroundColor: `rgb(${layer.color[0]}, ${layer.color[1]}, ${layer.color[2]})` }}
                              />
                            )}
                            <span className="truncate">{layer.name}</span>
                          </button>
                        )
                      })}
                    </div>,
                    document.body
                  )}
              </div>
            )}
            <div className="mx-0.5 h-4 w-px bg-border-subtle" />
            {!isCanvas2d && phase === 'ready' && !thumbnailOnly && (
              <button
                type="button"
                className={iconBtnClass}
                title="适应窗口 / 重置视角 (F)"
                aria-label="适应窗口 / 重置视角"
                onClick={() => sendCommand('reset-view')}
              >
                <AppIcon name="fit_screen" size={15} />
              </button>
            )}
            <button
              type="button"
              className={iconBtnClass}
              title="用系统默认程序打开"
              aria-label="用系统默认程序打开"
              onClick={openExternally}
            >
              <AppIcon name="open_in_new" size={15} />
            </button>
          </>
        }
      />

      {mergedWarnings.length > 0 && (
        <div className="flex items-start gap-2 border-b border-border-subtle bg-surface-chrome px-3 py-1.5 text-caption text-fg-muted">
          <AppIcon name="warning" size={14} className="mt-0.5 shrink-0" />
          <span className="line-clamp-2">{mergedWarnings.join(' · ')}</span>
        </div>
      )}

      <div className="relative flex-1 min-h-0">
        <webview
          key={`${extensionId}-${version}-${webviewEpoch}`}
          ref={webviewRef}
          src={webviewSrc}
          partition="preview-ext"
          className="h-full w-full border-0 bg-surface-solid"
        />

        {thumbnailUrl && (thumbnailOnly || phase !== 'ready') && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-surface-solid p-4">
            <img src={thumbnailUrl} alt="内嵌预览图" className="max-h-full max-w-full object-contain" />
            {thumbnailOnly && (
              <div className="text-caption text-fg-muted">当前显示内嵌预览图</div>
            )}
          </div>
        )}

        {showOverlay && !(thumbnailUrl && (thumbnailOnly || phase !== 'ready')) && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface-solid/90 px-6 text-center">
            {phase === 'error' ? (
              <PreviewFallbackState
                icon={<AppIcon name="warning" size={24} />}
                title="预览失败"
                description={statusText}
                actionLabel="重试"
                actionIcon="refresh"
                onAction={retry}
                secondaryActionLabel="用系统默认程序打开"
                secondaryAction={openExternally}
              />
            ) : (
              <div className="flex flex-col items-center gap-2 text-fg-muted">
                <AppIcon name="progress_activity" size={20} className="animate-spin text-primary" />
                <span className="text-label">{statusText}</span>
                <div className="h-1 w-48 overflow-hidden rounded-full bg-border-subtle">
                  {progressPercent !== null ? (
                    <div
                      className="h-full rounded-full bg-primary-fill transition-[width] duration-200"
                      style={{ width: `${Math.max(progressPercent, 4)}%` }}
                    />
                  ) : (
                    <div className="h-full rounded-full bg-primary-fill download-indeterminate-bar" />
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
