import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { IpcContext } from './context'
import {
  isPreviewExtensionId,
  type PreviewExtensionId,
  type PreviewExtensionPrepareFileInput
} from '../../shared/types/previewExtension'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function assertMainWindowSender(context: IpcContext, event: IpcMainInvokeEvent): void {
  const mainWindow = context.getMainWindow()
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error('仅主窗口可调用预览扩展接口')
  }
}

function parseExtensionId(input: unknown): PreviewExtensionId {
  const id = (input as { id?: unknown } | null)?.id
  if (!isPreviewExtensionId(id)) throw new Error('未知的预览扩展')
  return id
}

export function registerPreviewExtensionIpc(context: IpcContext): void {
  const service = context.previewExtensionService

  const handle = <T>(
    channel: string,
    run: (input: unknown) => Promise<T> | T
  ): void => {
    ipcMain.handle(channel, async (event, input: unknown) => {
      try {
        assertMainWindowSender(context, event)
        return { success: true, data: await run(input) }
      } catch (error) {
        return { success: false, error: errorMessage(error) }
      }
    })
  }

  handle('preview-ext:list', () => service.list())
  handle('preview-ext:refresh-catalog', () => service.refreshCatalog())
  handle('preview-ext:install', (input) => service.install(parseExtensionId(input)))
  handle('preview-ext:cancel-install', (input) => service.cancelInstall(parseExtensionId(input)))
  handle('preview-ext:set-enabled', (input) => {
    const payload = input as { id?: unknown; enabled?: unknown } | null
    return service.setEnabled(parseExtensionId(input), payload?.enabled === true)
  })
  handle('preview-ext:uninstall', (input) => service.uninstall(parseExtensionId(input)))
  handle('preview-ext:download-dwg-converter', (input) =>
    service.downloadDwgConverter(parseExtensionId(input))
  )
  handle('preview-ext:download-blender-runtime', () => service.downloadBlenderRuntime())
  handle('preview-ext:cancel-blender-runtime', () => service.cancelBlenderRuntimeDownload())
  handle('preview-ext:set-blender-path', (input) => {
    const value = (input as { path?: unknown } | null)?.path
    if (value !== null && typeof value !== 'string') throw new Error('Blender 路径参数无效')
    return service.setBlenderCustomPath(value)
  })
  handle('preview-ext:pick-blender-path', async () => {
    const win = context.getMainWindow()
    const options: Electron.OpenDialogOptions = {
      title: '选择 Blender 可执行文件 (blender.exe)',
      properties: ['openFile'],
      filters: [{ name: 'Blender 可执行文件', extensions: ['exe'] }]
    }
    const result = win && !win.isDestroyed()
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options)
    const selected = result.canceled ? null : (result.filePaths[0] ?? null)
    if (!selected) return { ok: false, cancelled: true }
    const resultInfo = await service.setBlenderCustomPath(selected)
    return { ...resultInfo, path: selected }
  })
  handle('preview-ext:prepare-blend-thumbnail', (input) => {
    const payload = input as { workspaceRoot?: unknown; relativePath?: unknown } | null
    if (!payload || typeof payload.workspaceRoot !== 'string' || typeof payload.relativePath !== 'string') {
      throw new Error('缩略图请求参数无效')
    }
    return service.prepareBlendThumbnail({
      workspaceRoot: payload.workspaceRoot,
      relativePath: payload.relativePath
    })
  })
  handle('preview-ext:cancel-blend-prepare', (input) => {
    const payload = input as { workspaceRoot?: unknown; relativePath?: unknown } | null
    if (!payload || typeof payload.workspaceRoot !== 'string' || typeof payload.relativePath !== 'string') {
      throw new Error('取消请求参数无效')
    }
    return service.cancelBlendPreparation({
      workspaceRoot: payload.workspaceRoot,
      relativePath: payload.relativePath
    })
  })
  handle('preview-ext:prepare-file', (input) => {
    const payload = input as Partial<PreviewExtensionPrepareFileInput> | null
    if (
      !payload ||
      typeof payload.workspaceRoot !== 'string' ||
      typeof payload.relativePath !== 'string' ||
      !isPreviewExtensionId(payload.extensionId)
    ) {
      throw new Error('预览请求参数无效')
    }
    return service.prepareFile({
      workspaceRoot: payload.workspaceRoot,
      relativePath: payload.relativePath,
      extensionId: payload.extensionId,
      dwgRevision: payload.dwgRevision === 'r12' ? 'r12' : undefined
    })
  })
}
