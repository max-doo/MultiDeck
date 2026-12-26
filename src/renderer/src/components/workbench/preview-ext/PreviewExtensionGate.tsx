import { useCallback, useEffect } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { PreviewFallbackState } from '../WorkbenchPreviewChrome'
import { FileExtensionIcon } from '../FileTypeIcon'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import {
  cancelPreviewExtensionInstall,
  installPreviewExtension,
  loadPreviewExtensions,
  setPreviewExtensionEnabled,
  usePreviewExtensionsStore
} from '../../../store/previewExtensionStore'
import type { PreviewExtensionId } from '../../../../../shared/types/previewExtension'
import { PreviewExtensionSurface } from './PreviewExtensionSurface'

interface PreviewExtensionGateProps {
  extensionId: PreviewExtensionId
  workspacePath: string
  relativePath: string
}

function formatMegabytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '—'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function fileNameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const index = normalized.lastIndexOf('/')
  return index >= 0 ? normalized.slice(index + 1) : normalized
}

function extOfPath(path: string, fallback: string): string {
  const normalized = path.replace(/\\/g, '/')
  const base = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot) : fallback
}

export function PreviewExtensionGate({
  extensionId,
  workspacePath,
  relativePath
}: PreviewExtensionGateProps): JSX.Element {
  const openInSystem = useWorkbenchStore((s) => s.openInSystem)
  const { items, loaded, progress, errors } = usePreviewExtensionsStore()
  const item = items.find((entry) => entry.id === extensionId)
  const error = errors[extensionId]
  const installProgress = progress[extensionId]

  useEffect(() => {
    void loadPreviewExtensions(false)
  }, [])

  const openExternally = useCallback(() => {
    void openInSystem(relativePath)
  }, [openInSystem, relativePath])

  const fileName = fileNameOf(relativePath)
  const extLabel = extOfPath(relativePath, `.${extensionId.replace('preview-', '')}`)

  if (!item) {
    return (
      <PreviewFallbackState
        icon={<FileExtensionIcon extension={extLabel} size={24} />}
        title={loaded ? '预览扩展信息不可用' : '正在读取预览扩展…'}
        description={loaded ? '未能读取扩展状态，可在设置中刷新目录后重试。' : undefined}
        actionLabel={loaded ? '用系统默认程序打开' : undefined}
        onAction={loaded ? openExternally : undefined}
      />
    )
  }

  if (!item.supportedOnPlatform) {
    return (
      <PreviewFallbackState
        icon={<FileExtensionIcon extension={extLabel} size={24} />}
        title={`预览 ${extLabel} 文件需要安装预览扩展`}
        description={item.platformNote ?? '当前系统暂不支持该预览扩展。'}
        secondaryActionLabel="用系统默认程序打开"
        secondaryAction={openExternally}
      />
    )
  }

  if (item.status !== 'not_installed' && item.enabled) {
    return (
      <PreviewExtensionSurface
        key={`${extensionId}@${item.installedVersion ?? ''}`}
        extensionId={extensionId}
        version={item.installedVersion ?? '0.0.0'}
        workspacePath={workspacePath}
        relativePath={relativePath}
        fileName={fileName}
      />
    )
  }

  if (item.status === 'not_installed') {
    if (installProgress && !error) {
      const percent = installProgress.totalBytes
        ? Math.min(100, Math.round(((installProgress.receivedBytes ?? 0) / installProgress.totalBytes) * 100))
        : 0
      return (
        <PreviewFallbackState
          icon={<AppIcon name="cloud_download" size={24} />}
          title={`正在安装 ${item.displayName}`}
          description={installProgress.phase === 'downloading' ? `下载中 ${percent}%` : installProgress.phase === 'verifying' ? '正在校验安装包' : installProgress.phase === 'extracting' ? '正在解压安装包' : '正在完成安装'}
          actionLabel="取消安装"
          actionIcon="close"
          onAction={() => void cancelPreviewExtensionInstall(extensionId)}
          secondaryActionLabel="用系统默认程序打开"
          secondaryAction={openExternally}
        />
      )
    }
    return (
      <PreviewFallbackState
        icon={<FileExtensionIcon extension={extLabel} size={24} />}
        title={`预览 ${extLabel} 文件需要安装预览扩展`}
        description={
          error
            ? `安装失败：${error}`
            : extensionId === 'preview-blend'
              ? `官方扩展 · 扩展包约 ${formatMegabytes(item.downloadSizeBytes)} · 调用本机 Blender 渲染${item.note ? ` · ${item.note}` : ''}`
              : `官方扩展 · 约 ${formatMegabytes(item.downloadSizeBytes)} · 仅本地解析${item.note ? ` · ${item.note}` : ''}`
        }
        actionLabel={error ? '重试安装' : '安装预览扩展'}
        actionIcon="download"
        onAction={() => void installPreviewExtension(extensionId)}
        secondaryActionLabel="用系统默认程序打开"
        secondaryAction={openExternally}
      />
    )
  }

  // installed but disabled（或 needs_update 且禁用）
  return (
    <PreviewFallbackState
      icon={<FileExtensionIcon extension={extLabel} size={24} />}
      title={`${item.displayName}已禁用`}
      description={error ?? `启用后即可预览 ${extLabel} 文件。`}
      actionLabel="启用并预览"
      actionIcon="visibility"
      onAction={() => void setPreviewExtensionEnabled(extensionId, true)}
      secondaryActionLabel="用系统默认程序打开"
      secondaryAction={openExternally}
    />
  )
}
