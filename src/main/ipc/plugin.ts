import { ipcMain } from 'electron'
import type { IpcContext } from './context'
import type {
  PluginCliActionInput,
  PluginCredentialInput,
  PluginInstallInput,
  PluginOAuthInput,
  PluginSubmitOAuthRedirectInput,
  PluginTestConnectionInput
} from '../../shared/types/plugin'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function registerPluginIpc(context: IpcContext): void {
  const service = context.pluginService

  ipcMain.handle('plugin:list', async () => {
    try {
      return { success: true, data: await service.list() }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:install', async (_event, input: PluginInstallInput) => {
    try {
      return { success: true, data: { plugin: await service.install(input) } }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:uninstall', async (_event, input: { id: string }) => {
    try {
      await service.uninstall(input.id)
      return { success: true, data: {} }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:set-enabled', async (_event, input: { id: string; enabled: boolean }) => {
    try {
      return { success: true, data: { plugin: await service.setEnabled(input.id, input.enabled) } }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:set-capability', async (
    _event,
    input: { id: string; serverName: string; enabled: boolean }
  ) => {
    try {
      return {
        success: true,
        data: { plugin: await service.setCapability(input.id, input.serverName, input.enabled) }
      }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:set-credential', async (_event, input: PluginCredentialInput) => {
    try {
      return { success: true, data: { plugin: await service.setCredential(input) } }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:test-connection', async (_event, input: PluginTestConnectionInput) => {
    try {
      return { success: true, data: await service.testConnection(input) }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:start-oauth', async (_event, input: PluginOAuthInput) => {
    try {
      await service.startOAuth(input)
      return { success: true, data: {} }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:cancel-oauth', async (_event, input: PluginOAuthInput) => {
    try {
      await service.cancelOAuth(input)
      return { success: true, data: {} }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:submit-oauth-redirect', async (
    _event,
    input: PluginSubmitOAuthRedirectInput
  ) => {
    try {
      await service.submitOAuthRedirect(input)
      return { success: true, data: {} }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:cli-action', async (_event, input: PluginCliActionInput) => {
    try {
      return { success: true, data: await service.cliAction(input) }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })

  ipcMain.handle('plugin:cancel-cli-action', async (_event, input: { id: string }) => {
    try {
      await service.cancelCliAction(input.id)
      return { success: true, data: {} }
    } catch (error) {
      return { success: false, error: errorMessage(error) }
    }
  })
}
