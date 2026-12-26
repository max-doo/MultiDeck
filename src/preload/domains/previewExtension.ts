import { ipcRenderer } from 'electron'
import type {
  PreviewExtensionEvent,
  PreviewExtensionId,
  PreviewExtensionListResult,
  PreviewExtensionPrepareFileInput,
  PreviewExtensionPreparedFile
} from '../../shared/types/previewExtension'

interface PreviewExtResult<T = undefined> {
  success: boolean
  data?: T
  error?: string
}

export const previewExtensionApi = {
  previewExt: {
    list: (): Promise<PreviewExtResult<PreviewExtensionListResult>> => ipcRenderer.invoke('preview-ext:list'),
    refreshCatalog: (): Promise<PreviewExtResult<PreviewExtensionListResult>> =>
      ipcRenderer.invoke('preview-ext:refresh-catalog'),
    install: (id: PreviewExtensionId): Promise<PreviewExtResult<{ id: PreviewExtensionId; version: string }>> =>
      ipcRenderer.invoke('preview-ext:install', { id }),
    cancelInstall: (id: PreviewExtensionId): Promise<PreviewExtResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke('preview-ext:cancel-install', { id }),
    setEnabled: (id: PreviewExtensionId, enabled: boolean): Promise<PreviewExtResult<{ enabled: boolean }>> =>
      ipcRenderer.invoke('preview-ext:set-enabled', { id, enabled }),
    uninstall: (id: PreviewExtensionId): Promise<PreviewExtResult<{ uninstalled: boolean }>> =>
      ipcRenderer.invoke('preview-ext:uninstall', { id }),
    downloadDwgConverter: (id: PreviewExtensionId): Promise<PreviewExtResult<{ ready: boolean }>> =>
      ipcRenderer.invoke('preview-ext:download-dwg-converter', { id }),
    downloadBlenderRuntime: (): Promise<PreviewExtResult<{ ready: boolean; version?: string }>> =>
      ipcRenderer.invoke('preview-ext:download-blender-runtime'),
    cancelBlenderRuntime: (): Promise<PreviewExtResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke('preview-ext:cancel-blender-runtime'),
    setBlenderCustomPath: (
      path: string | null
    ): Promise<PreviewExtResult<{ ok: boolean; version?: string }>> =>
      ipcRenderer.invoke('preview-ext:set-blender-path', { path }),
    pickBlenderCustomPath: (): Promise<
      PreviewExtResult<{ ok: boolean; cancelled?: boolean; version?: string; path?: string }>
    > => ipcRenderer.invoke('preview-ext:pick-blender-path'),
    prepareBlendThumbnail: (input: {
      workspaceRoot: string
      relativePath: string
    }): Promise<PreviewExtResult<{ png: Uint8Array | null }>> =>
      ipcRenderer.invoke('preview-ext:prepare-blend-thumbnail', input),
    cancelBlendPrepare: (input: {
      workspaceRoot: string
      relativePath: string
    }): Promise<PreviewExtResult<{ cancelled: boolean }>> =>
      ipcRenderer.invoke('preview-ext:cancel-blend-prepare', input),
    prepareFile: (
      input: PreviewExtensionPrepareFileInput
    ): Promise<PreviewExtResult<PreviewExtensionPreparedFile>> => ipcRenderer.invoke('preview-ext:prepare-file', input),
    onEvent: (callback: (event: PreviewExtensionEvent) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: PreviewExtensionEvent): void => callback(payload)
      ipcRenderer.on('preview-ext:event', handler)
      return () => {
        ipcRenderer.removeListener('preview-ext:event', handler)
      }
    }
  }
}
