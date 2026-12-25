import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AppIcon } from '../../icons/AppIcon'
import { PreviewFallbackState, PreviewHeader, PreviewZoomControls } from '../WorkbenchPreviewChrome'
import { FileExtensionIcon } from '../FileTypeIcon'
import { useAppearanceStore } from '../../../store/appearanceStore'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import {
  downloadDwgConverterExtension,
  usePreviewExtensionsStore
} from '../../../store/previewExtensionStore'
import {
  PREVIEW_EXTENSION_GUEST_EVENT,
  PREVIEW_EXTENSION_GUEST_HOST_MESSAGE,
  PREVIEW_EXTENSION_LOAD_TIMEOUT_MS,
  parsePreviewGuestEvent,
  type PreviewExtensionDwgConverterInfo,
  type PreviewExtensionGuestEvent,
  type PreviewGuestLayer,
  type PreviewGuestStats,
  type PreviewExtensionId,
  type PreviewExtensionPreparedFile,
  type PreviewViewCommand,
  type PreviewThemeMode
} from '../../../../../shared/types/previewExtension'

type SurfacePhase = 'loading' | 'ready' | 'error' | 'needs-converter'

interface PreviewExtensionSurfaceProps {
  extensionId: PreviewExtensionId
  version: string
  workspacePath: string
  relativePath: string
  fileName: string
}

const toolbarButtonClass =
  'flex h-7 items-center gap-1 rounded-md px-2 text-label font-medium text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:cursor-default disabled:opacity-40'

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
  const [warnings, setWarnings] = useState<string[]>([])
  const [runtimeWarning, setRuntimeWarning] = useState<string | null>(null)
  const [stats, setStats] = useState<PreviewGuestStats | null>(null)
  const [capabilities, setCapabilities] = useState<{
    twoD: boolean
    threeD: boolean
    texts: boolean
    canvas2d?: boolean
  }>({
    twoD: item?.twoD ?? true,
    threeD: item?.threeD ?? true,
    texts: false,
    canvas2d: false
  })
  const [viewMode, setViewMode] = useState<'2d' | '3d'>(item?.twoD ? '2d' : '3d')
  const [wireframe, setWireframe] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [checkerboard, setCheckerboard] = useState(true)
  const [pageIndex, setPageIndex] = useState(0)
  const [pageDimensions, setPageDimensions] = useState<{ width: number; height: number } | null>(null)
  const [thumbnailUrl, setThumbnailUrl] = useState<string | null>(null)
  const [thumbnailOnly, setThumbnailOnly] = useState(false)
  const [converter, setConverter] = useState<PreviewExtensionDwgConverterInfo | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [webviewEpoch, setWebviewEpoch] = useState(0)
  const [convertedFromDwg, setConvertedFromDwg] = useState(false)

  const webviewRef = useRef<Electron.WebviewTag | null>(null)
  const layerButtonRef = useRef<HTMLButtonElement | null>(null)
  const layerMenuRef = useRef<HTMLDivElement | null>(null)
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

  const loadFile = useCallback(
    async (revision?: 'r12') => {
      const token = createLoadToken()
      tokenRef.current = token
      domReadyRef.current = domReadyRef.current && webviewRef.current !== null
      pendingLoadRef.current = null
      setError(null)
      setSlow(false)
      setPhase('loading')
      setMessage(extensionId === 'preview-dwg' ? '正在准备 DWG 预览…' : '正在读取文件…')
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
        setConverter(prepared.converter)
        setPhase('needs-converter')
        return
      }
      if (prepared.convertedFromDwg) {
        convertedFromDwgRef.current = true
        setConvertedFromDwg(true)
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

  // <webview> 事件订阅（卸载节点即销毁 guest 与 Worker）。
  // 转换器确认卡片阶段不渲染 webview，切回加载态时 webview 会重新挂载，
  // 因此依赖必须是“是否挂载了 webview”而不是单一的 never-terminated 布尔。
  const webviewMounted = phase !== 'needs-converter'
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

  // 图层菜单渲染到 document.body：<webview> 是独立的原生合成层，留在工具栏内的
  // 普通绝对定位浮层会被视口盖住。fixed + portal 才能稳定浮在预览之上。
  useEffect(() => {
    if (!layerMenuPosition) return
    const close = (): void => setLayerMenuPosition(null)
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target as Node | null
      if (!target) return
      if (layerMenuRef.current?.contains(target)) return
      if (layerButtonRef.current?.contains(target)) return
      close()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [layerMenuPosition])

  const toggleLayerMenu = useCallback(() => {
    if (layerMenuPosition) {
      setLayerMenuPosition(null)
      return
    }
    const rect = layerButtonRef.current?.getBoundingClientRect()
    if (!rect) return
    setLayerMenuPosition({
      top: Math.round(rect.bottom + 4),
      right: Math.max(8, Math.round(window.innerWidth - rect.right))
    })
  }, [layerMenuPosition])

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

  if (phase === 'needs-converter' && converter) {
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
  const showOverlay = phase !== 'ready' || thumbnailOnly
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
  const presetButtons: Array<{ command: PreviewViewCommand; label: string }> = [
    { command: 'preset-top', label: '俯视' },
    { command: 'preset-front', label: '前视' },
    { command: 'preset-right', label: '右视' },
    { command: 'preset-iso', label: '等轴测' }
  ]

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
                  className={toolbarButtonClass}
                  title="适应窗口"
                  onClick={() => sendCommand('reset-view')}
                >
                  <AppIcon name="center_focus_strong" size={15} />
                </button>
                <button
                  type="button"
                  className={`${toolbarButtonClass} ${checkerboard ? 'bg-surface-hover text-fg-primary' : ''}`}
                  title="切换透明网格背景"
                  onClick={() => sendCommand('toggle-checkerboard')}
                >
                  <AppIcon name="grid_4x4" size={15} />
                </button>
              </>
            )}
            {!isCanvas2d && capabilities.twoD && capabilities.threeD && phase === 'ready' && (
              <button
                type="button"
                className={toolbarButtonClass}
                onClick={() => sendCommand(viewMode === '2d' ? 'view-3d' : 'view-2d')}
              >
                <AppIcon name={viewMode === '2d' ? 'grid_4x4' : 'crop_square'} size={15} />
                <span>{viewMode === '2d' ? '3D' : '2D'}</span>
              </button>
            )}
            {!isCanvas2d && viewMode === '3d' && capabilities.threeD && phase === 'ready' && (
              <>
                {presetButtons.map((preset) => (
                  <button
                    key={preset.command}
                    type="button"
                    className={`${toolbarButtonClass} hidden md:flex`}
                    onClick={() => sendCommand(preset.command)}
                  >
                    {preset.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={`${toolbarButtonClass} ${wireframe ? 'bg-surface-hover text-fg-primary' : ''}`}
                  title="线框 / 面片"
                  onClick={() => sendCommand('toggle-wireframe')}
                >
                  <AppIcon name="grid_4x4" size={15} />
                </button>
              </>
            )}
            {!isCanvas2d && phase === 'ready' && !thumbnailOnly && (
              <button type="button" className={toolbarButtonClass} title="重置视图" onClick={() => sendCommand('reset-view')}>
                <AppIcon name="center_focus_strong" size={15} />
              </button>
            )}
            {!isCanvas2d && capabilities.texts && viewMode === '2d' && phase === 'ready' && (
              <button type="button" className={toolbarButtonClass} title="文字标注" onClick={() => sendCommand('toggle-text')}>
                <AppIcon name="text_fields" size={15} />
              </button>
            )}
            {layers.length > 0 && phase === 'ready' && !thumbnailOnly && (
              <div className="relative">
                <button
                  ref={layerButtonRef}
                  type="button"
                  className={toolbarButtonClass}
                  title="图层"
                  aria-expanded={layerMenuPosition !== null}
                  onClick={toggleLayerMenu}
                >
                  <AppIcon name="format_list_bulleted" size={15} />
                  <span>{layers.length}</span>
                  <AppIcon name="expand_more" size={13} />
                </button>
                {layerMenuPosition &&
                  createPortal(
                    <div
                      ref={layerMenuRef}
                      role="menu"
                      data-preview-layer-menu="true"
                      className="fixed z-popover max-h-72 w-60 overflow-auto rounded-lg border border-border-subtle bg-surface-elevated p-1 shadow-lg"
                      style={{ top: layerMenuPosition.top, right: layerMenuPosition.right }}
                    >
                      {layersModified && (
                        <button
                          type="button"
                          onClick={() => applyHiddenLayers(defaultHiddenLayers)}
                          className="mb-1 flex w-full items-center justify-between rounded-md border-b border-border-subtle px-2 py-1.5 text-left text-caption font-medium text-primary hover:bg-surface-hover"
                        >
                          <span>还原默认图层状态</span>
                          <AppIcon name="restart_alt" size={13} />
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
                              <AppIcon name="folder" size={13} className="shrink-0 text-fg-muted" />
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
            <button type="button" className={toolbarButtonClass} title="用系统默认程序打开" onClick={openExternally}>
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
