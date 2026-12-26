import { useEffect } from 'react'
import { AppIcon } from './icons/AppIcon'
import { FileExtensionIcon } from './workbench/FileTypeIcon'
import {
  cancelBlenderRuntimeDownloadExtension,
  clearBlenderCustomPathExtension,
  downloadBlenderRuntimeExtension,
  cancelPreviewExtensionInstall,
  downloadDwgConverterExtension,
  installPreviewExtension,
  loadPreviewExtensions,
  pickBlenderPathExtension,
  setPreviewExtensionEnabled,
  uninstallPreviewExtension,
  usePreviewExtensionsStore
} from '../store/previewExtensionStore'
import type { PreviewExtensionView } from '../../../shared/types/previewExtension'

function formatMegabytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '—'
  return `${(bytes / 1024 / 1024).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`
}

function formatPercent(received = 0, total?: number): number {
  if (!total || total <= 0) return 0
  return Math.max(0, Math.min(100, Math.round((received / total) * 100)))
}

const secondaryButtonClass =
  'flex h-7 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-subtle px-2.5 text-label font-medium text-fg-primary transition-colors hover:border-primary/40 hover:text-primary disabled:cursor-default disabled:opacity-50'
const primaryButtonClass =
  'flex h-7 items-center gap-1.5 rounded-lg bg-primary-fill px-2.5 text-label font-medium text-on-fill transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-50'

function ExtensionCard({ item }: { item: PreviewExtensionView }): JSX.Element {
  const { progress, converterProgress, errors } = usePreviewExtensionsStore()
  const installProgress = progress[item.id]
  const converting = converterProgress[item.id]
  const error = errors[item.id]
  const installing = Boolean(installProgress) && !error
  const formats = item.extensions.join(' / ').replace(/\./g, '').toUpperCase()
  const extension = item.extensions[0] ?? ''
  const percent = formatPercent(installProgress?.receivedBytes, installProgress?.totalBytes)
  const busy = installing || Boolean(converting)

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border-subtle bg-surface-panel p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex flex-wrap items-center gap-1.5">
            <FileExtensionIcon extension={extension} size={20} className="mr-0.5" />
            <span className="text-body font-medium text-fg-primary">{item.displayName}</span>
            <span className="rounded border border-border-subtle px-1.5 py-0.5 text-caption text-fg-muted">{formats}</span>
            {item.beta && (
              <span className="rounded border border-border-subtle px-1.5 py-0.5 text-caption text-fg-muted">Beta</span>
            )}
            {item.experimental && (
              <span className="rounded border border-border-subtle px-1.5 py-0.5 text-caption text-fg-muted">实验性</span>
            )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          {!item.supportedOnPlatform && (
            <span className="text-caption text-fg-muted">{item.platformNote ?? '当前系统暂不支持'}</span>
          )}

          {item.supportedOnPlatform && item.status === 'not_installed' && !installing && (
            <button
              type="button"
              className={primaryButtonClass}
              disabled={busy}
              onClick={() => void installPreviewExtension(item.id)}
            >
              <AppIcon name="download" size={14} />
              <span>安装</span>
            </button>
          )}

          {installing && (
            <>
              <span className="w-16 text-right text-caption tabular-nums text-fg-muted">
                {installProgress?.phase === 'downloading' ? `${percent}%` : '安装中'}
              </span>
              <button
                type="button"
                className={secondaryButtonClass}
                onClick={() => void cancelPreviewExtensionInstall(item.id)}
              >
                取消
              </button>
            </>
          )}

          {item.status !== 'not_installed' && !installing && (
            <>
              {item.status === 'needs_update' && item.supportedOnPlatform && (
                <button
                  type="button"
                  className={primaryButtonClass}
                  disabled={busy}
                  onClick={() => void installPreviewExtension(item.id)}
                >
                  <AppIcon name="refresh" size={14} />
                  <span>更新</span>
                </button>
              )}
              <button
                type="button"
                role="switch"
                aria-checked={item.enabled}
                title={item.enabled ? '禁用' : '启用'}
                disabled={busy}
                onClick={() => void setPreviewExtensionEnabled(item.id, !item.enabled)}
                className={`flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-label font-medium transition-colors ${
                  item.enabled
                    ? 'border-primary/40 bg-primary/10 text-primary'
                    : 'border-border-subtle bg-surface-subtle text-fg-muted hover:text-fg-primary'
                }`}
              >
                <AppIcon name={item.enabled ? 'visibility' : 'visibility_off'} size={14} />
                <span>{item.enabled ? '已启用' : '已禁用'}</span>
              </button>
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={busy}
                onClick={() => void uninstallPreviewExtension(item.id)}
              >
                <AppIcon name="delete" size={14} />
                <span>卸载</span>
              </button>
            </>
          )}

          {item.id === 'preview-dwg' && item.status !== 'not_installed' && item.enabled && !item.toolsReady && (
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={busy}
              onClick={() => void downloadDwgConverterExtension(item.id)}
            >
              <AppIcon name="cloud_download" size={14} />
              <span>下载转换器</span>
            </button>
          )}
          {item.id === 'preview-blend' && item.status !== 'not_installed' && item.enabled && item.blender && (
            <>
              {item.blender.runtimeStatus === 'missing' || item.blender.portableDownloading ? (
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() =>
                    item.blender?.portableDownloading
                      ? void cancelBlenderRuntimeDownloadExtension()
                      : void downloadBlenderRuntimeExtension()
                  }
                >
                  <AppIcon name={item.blender.portableDownloading ? 'close' : 'cloud_download'} size={14} />
                  <span>{item.blender.portableDownloading ? '取消下载' : '下载便携版'}</span>
                </button>
              ) : null}
              <button
                type="button"
                className={secondaryButtonClass}
                disabled={busy}
                title="选择 blender.exe"
                onClick={() => void pickBlenderPathExtension()}
              >
                <AppIcon name="folder_open" size={14} />
                <span>指定路径</span>
              </button>
              {item.blender.runtimeSource === 'custom' && (
                <button
                  type="button"
                  className={secondaryButtonClass}
                  disabled={busy}
                  onClick={() => void clearBlenderCustomPathExtension()}
                >
                  恢复自动
                </button>
              )}
            </>
          )}
        </div>
      </div>
      <div className="text-caption text-fg-muted">
        {item.description}
        {item.note ? ` · ${item.note}` : ''}
      </div>
      <div className="text-caption text-fg-muted">
        {item.status === 'not_installed'
          ? `安装包约 ${formatMegabytes(item.downloadSizeBytes)} · 仅本地解析`
          : `已安装 ${item.installedVersion ?? ''} · 单文件上限 ${formatMegabytes(item.fileSizeLimitBytes)}`}
        {item.status === 'needs_update' && item.availableVersion
          ? ` · 可更新至 ${item.availableVersion}`
          : ''}
      </div>
      {item.id === 'preview-blend' && item.blender && (
        <div className="text-caption text-fg-muted">
          {item.blender.runtimeStatus === 'missing'
            ? `未检测到 Blender 运行时 · 可下载官方便携版（约 ${formatMegabytes(item.blender.portableDownloadSizeBytes)}）`
            : `已检测到 Blender ${item.blender.runtimeVersion ?? ''}（${
                item.blender.runtimeSource === 'portable'
                  ? '官方便携版'
                  : item.blender.runtimeSource === 'custom'
                    ? '自定义路径'
                    : '本机安装'
              }）`}
        </div>
      )}

      {installing && installProgress && (
        <div className="h-1 w-full overflow-hidden rounded-full bg-surface-active">
          <div
            className="h-full rounded-full bg-primary-fill transition-[width] duration-200"
            style={{ width: `${installProgress.phase === 'downloading' ? percent : 100}%` }}
          />
        </div>
      )}
      {converting && (
        <div className="text-caption text-fg-muted">
          {item.id === 'preview-blend'
            ? converting.phase === 'downloading'
              ? `正在下载便携版 Blender ${formatPercent(converting.receivedBytes, converting.totalBytes)}%`
              : converting.phase === 'verifying'
                ? '正在校验便携版哈希'
                : '正在解压便携版'
            : converting.phase === 'downloading'
              ? `正在下载 DWG 转换器 ${formatPercent(converting.receivedBytes, converting.totalBytes)}%`
              : converting.phase === 'verifying'
                ? '正在校验转换器哈希'
                : '正在解压转换器'}
        </div>
      )}
      {error && <div className="text-caption text-fg-muted">{error}</div>}
      {item.id === 'preview-dwg' && item.converter && item.status !== 'not_installed' && !item.toolsReady && (
        <div className="text-caption text-fg-muted">
          {`转换器下载约 ${formatMegabytes(item.converter.downloadSizeBytes)} · ${item.converter.licenseNote}`}
        </div>
      )}
    </div>
  )
}

export function PreviewExtensionsSettings(): JSX.Element {
  const { items, catalog, loading, loaded } = usePreviewExtensionsStore()
  useEffect(() => {
    void loadPreviewExtensions(false)
  }, [])

  return (
    <div className="space-y-3 rounded-xl glass-panel p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0 text-caption text-fg-muted">
          {catalog.error
            ? `目录更新失败：${catalog.error}`
            : catalog.updatedAt
              ? `目录更新于 ${new Date(catalog.updatedAt).toLocaleString()}`
              : '安装包按需从官方发布下载'}
        </div>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={loading}
          onClick={() => void loadPreviewExtensions(true)}
        >
          <AppIcon name="sync" size={14} />
          <span>刷新目录</span>
        </button>
      </div>
      {!loaded && loading && <div className="text-caption text-fg-muted">正在读取预览扩展…</div>}
      <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
        {items.map((item) => (
          <ExtensionCard key={item.id} item={item} />
        ))}
      </div>
    </div>
  )
}
