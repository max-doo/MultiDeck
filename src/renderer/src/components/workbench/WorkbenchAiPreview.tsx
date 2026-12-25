import { useCallback, useEffect, useMemo, useState } from 'react'
import { useWorkbenchStore, type ReaderBackgroundTheme } from '../../store/workbenchStore'
import { formatFileSize } from '../../utils/formatBytes'
import { AppIcon } from '../icons/AppIcon'
import FileTypeIcon from './FileTypeIcon'
import WorkbenchSendToAiButton from './WorkbenchSendToAiButton'
import WorkbenchPdfViewer from './WorkbenchPdfViewer'
import WorkbenchReaderThemePicker from './WorkbenchReaderThemePicker'
import { useAppearanceStore } from '../../store/appearanceStore'
import { resolveReaderTheme } from '../../../../shared/utils/readerTheme'
import { ReaderCanvasProvider } from './markdown/darkCanvasContext'
import {
  PreviewFallbackState,
  PreviewHeader,
  PreviewMetaPill,
  PreviewZoomControls
} from './WorkbenchPreviewChrome'

const AI_PREVIEW_MAX_BYTES = 200 * 1024 * 1024
const AI_NOT_PDF_COMPATIBLE_MARKER = 'AI_NOT_PDF_COMPATIBLE'
const AI_THEME_OPTIONS: ReaderBackgroundTheme[] = ['auto', 'light', 'dark']

export default function WorkbenchAiPreview(): JSX.Element {
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFileSize = useWorkbenchStore((s) => s.activeFileSize)
  const activeFileOversized = useWorkbenchStore((s) => s.activeFileOversized)
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const revealFile = useWorkbenchStore((s) => s.revealFile)
  const appTheme = useAppearanceStore((s) => s.resolvedTheme)

  const [bgTheme, setBgTheme] = useState<ReaderBackgroundTheme>('auto')
  const readerTheme = resolveReaderTheme(bgTheme, appTheme)

  const [reloadKey, setReloadKey] = useState(0)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [zoom, setZoom] = useState(1)

  useEffect(() => {
    setLoadState('loading')
    setLoadError('')
    setZoom(1)
  }, [activeFilePath])

  const ZOOM_MIN = 0.3
  const ZOOM_MAX = 3
  const ZOOM_STEP = 0.1
  const zoomStep = useCallback((direction: -1 | 1) => {
    setZoom((current) =>
      Math.min(
        ZOOM_MAX,
        Math.max(ZOOM_MIN, Math.round((current + direction * ZOOM_STEP) * 10) / 10)
      )
    )
  }, [])

  const oversized =
    activeFileOversized || (typeof activeFileSize === 'number' && activeFileSize > AI_PREVIEW_MAX_BYTES)
  const formattedSize = useMemo(() => formatFileSize(activeFileSize), [activeFileSize])

  const handleLoadState = useCallback((state: 'loading' | 'ready' | 'error', message?: string) => {
    setLoadState(state)
    if (state === 'error') setLoadError(message || '渲染 AI 文件失败')
    else if (state === 'ready') setLoadError('')
  }, [])

  const retryLoad = useCallback(() => {
    setLoadState('loading')
    setLoadError('')
    setReloadKey((k) => k + 1)
  }, [])

  const aiNode = useMemo(
    () => ({
      id: activeFilePath || 'preview.ai',
      name: activeFilePath?.split(/[/\\]/).pop() || 'preview.ai',
      path: activeFilePath || 'preview.ai',
      fullPath: activeFilePath || 'preview.ai',
      isDirectory: false,
      extension: '.ai'
    }),
    [activeFilePath]
  )

  const isNotPdfCompatible = loadError.includes(AI_NOT_PDF_COMPATIBLE_MARKER)
  const headerIconBtnClass =
    'w-8 h-8 flex items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary transition-colors'

  return (
    <ReaderCanvasProvider theme={readerTheme}>
      <div
        className="reader-canvas-surface flex-1 h-full flex flex-col overflow-hidden"
        data-reader-scope=""
        data-reader-theme={readerTheme.mode}
        data-reader-canvas={readerTheme.surface}
        data-ai-preview="true"
      >
        <PreviewHeader
          theme={readerTheme.mode}
          left={
            <>
              <FileTypeIcon node={aiNode} className="w-[19px] h-[19px]" />
              <span className="font-medium text-fg-primary truncate" title={activeFilePath || ''}>
                {activeFilePath}
              </span>
            </>
          }
          right={
            <>
              <PreviewZoomControls
                zoom={zoom}
                minZoom={ZOOM_MIN}
                maxZoom={ZOOM_MAX}
                onZoomOut={() => zoomStep(-1)}
                onZoomIn={() => zoomStep(1)}
                onReset={() => setZoom(1)}
              />

              <WorkbenchReaderThemePicker
                value={bgTheme}
                onChange={setBgTheme}
                options={AI_THEME_OPTIONS}
              />

              <div className="h-5 w-px mx-0.5 bg-surface-active" />

              <button
                type="button"
                onClick={retryLoad}
                className={headerIconBtnClass}
                title="刷新文档渲染"
              >
                <AppIcon name="refresh" size={19} />
              </button>

              <button
                type="button"
                onClick={() => {
                  if (activeFilePath) void openInSystem(activeFilePath)
                }}
                className={headerIconBtnClass}
                title="使用系统默认程序打开"
              >
                <AppIcon name="open_in_new" size={19} />
              </button>

              <button
                type="button"
                onClick={() => {
                  if (activeFilePath) void revealFile(activeFilePath)
                }}
                className={headerIconBtnClass}
                title="在系统资源管理器中定位"
              >
                <AppIcon name="folder_open" size={19} />
              </button>
            </>
          }
        />

        <div className="reader-canvas-surface flex-1 w-full h-full relative overflow-hidden">
          {oversized ? (
            <PreviewFallbackState
              icon={
                <div className="w-16 h-16 rounded-2xl bg-warning-tint/10 flex items-center justify-center text-warning mb-4">
                  <FileTypeIcon node={aiNode} className="w-[30px] h-[30px]" />
                </div>
              }
              title="AI 文件超出内嵌预览上限"
              description={
                <>
                  该文件大小为 <span className="font-semibold text-fg-primary">{formattedSize}</span>，超出工作台内嵌 200MB 预览上限。请在系统默认应用中打开查看。
                </>
              }
              actionLabel="在系统默认程序中打开"
              onAction={() => {
                if (activeFilePath) void openInSystem(activeFilePath)
              }}
            />
          ) : loadState === 'error' ? (
            isNotPdfCompatible ? (
              <PreviewFallbackState
                icon={
                  <div className="w-16 h-16 rounded-2xl bg-surface-active flex items-center justify-center mb-4">
                    <FileTypeIcon node={aiNode} className="w-[30px] h-[30px]" />
                  </div>
                }
                title="该 .ai 文件未包含 PDF 兼容预览数据"
                description="请在 Adobe Illustrator 保存时勾选“创建 PDF 兼容文件”以支持工作台内预览，或直接在系统默认程序中打开。"
                actionLabel="在系统默认程序中打开"
                onAction={() => {
                  if (activeFilePath) void openInSystem(activeFilePath)
                }}
              />
            ) : (
              <PreviewFallbackState
                icon={<AppIcon name="error" size={24} className="text-danger mb-2" />}
                title="未能加载 AI 预览数据或文件已损坏"
                description={loadError || '缺少可加载的文件路径'}
                actionLabel="重试"
                actionIcon="refresh"
                onAction={retryLoad}
                secondaryActionLabel="在系统默认程序中打开"
                secondaryAction={() => {
                  if (activeFilePath) void openInSystem(activeFilePath)
                }}
              />
            )
          ) : !workspacePath || !activeFilePath || !activeFileSize ? (
            <PreviewFallbackState
              icon={<AppIcon name="error" size={24} className="text-danger mb-2" />}
              title="未能加载 AI 预览数据"
              description="缺少可加载的文件路径或文件为空"
              actionLabel="在系统默认程序中打开"
              onAction={() => {
                if (activeFilePath) void openInSystem(activeFilePath)
              }}
            />
          ) : (
            <WorkbenchPdfViewer
              workspacePath={workspacePath}
              relativePath={activeFilePath}
              fileSize={activeFileSize}
              reloadKey={reloadKey}
              zoom={zoom}
              backgroundTheme={readerTheme.surface === 'paper' ? 'light' : readerTheme.surface}
              onZoomStep={zoomStep}
              onLoadState={handleLoadState}
              invertContent={false}
            />
          )}

          <div className="absolute bottom-3 right-3 z-dropdown flex items-center gap-2">
            <WorkbenchSendToAiButton />
            {formattedSize && (
              <PreviewMetaPill title={`大小 ${formattedSize}`}>
                <span className="whitespace-nowrap">{formattedSize}</span>
              </PreviewMetaPill>
            )}
          </div>
        </div>
      </div>
    </ReaderCanvasProvider>
  )
}
