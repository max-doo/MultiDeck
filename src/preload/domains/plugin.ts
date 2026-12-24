import { ipcRenderer } from 'electron'
import type {
  PluginAuthEvent,
  PluginCliActionInput,
  PluginCredentialInput,
  PluginInstallInput,
  PluginListResult,
  PluginOAuthInput,
  PluginSubmitOAuthRedirectInput,
  PluginTestConnectionInput,
  PluginTestConnectionResult,
  PluginView
} from '../../shared/types/plugin'

interface PluginResult<T = undefined> {
  success: boolean
  data?: T
  error?: string
}

export const pluginApi = {
  pluginList: (): Promise<PluginResult<PluginListResult>> =>
    ipcRenderer.invoke('plugin:list'),
  pluginInstall: (input: PluginInstallInput): Promise<PluginResult<{ plugin: PluginView }>> =>
    ipcRenderer.invoke('plugin:install', input),
  pluginUninstall: (id: string): Promise<PluginResult<Record<string, never>>> =>
    ipcRenderer.invoke('plugin:uninstall', { id }),
  pluginSetEnabled: (id: string, enabled: boolean): Promise<PluginResult<{ plugin: PluginView }>> =>
    ipcRenderer.invoke('plugin:set-enabled', { id, enabled }),
  pluginSetCapability: (
    id: string,
    serverName: string,
    enabled: boolean
  ): Promise<PluginResult<{ plugin: PluginView }>> =>
    ipcRenderer.invoke('plugin:set-capability', { id, serverName, enabled }),
  pluginSetCredential: (
    input: PluginCredentialInput
  ): Promise<PluginResult<{ plugin: PluginView }>> =>
    ipcRenderer.invoke('plugin:set-credential', input),
  pluginTestConnection: (
    input: PluginTestConnectionInput
  ): Promise<PluginResult<PluginTestConnectionResult>> =>
    ipcRenderer.invoke('plugin:test-connection', input),
  pluginStartOAuth: (input: PluginOAuthInput): Promise<PluginResult<Record<string, never>>> =>
    ipcRenderer.invoke('plugin:start-oauth', input),
  pluginCancelOAuth: (input: PluginOAuthInput): Promise<PluginResult<Record<string, never>>> =>
    ipcRenderer.invoke('plugin:cancel-oauth', input),
  pluginSubmitOAuthRedirect: (
    input: PluginSubmitOAuthRedirectInput
  ): Promise<PluginResult<Record<string, never>>> =>
    ipcRenderer.invoke('plugin:submit-oauth-redirect', input),
  pluginCliAction: (input: PluginCliActionInput): Promise<PluginResult<{ state?: unknown }>> =>
    ipcRenderer.invoke('plugin:cli-action', input),
  pluginCancelCliAction: (id: string): Promise<PluginResult<Record<string, never>>> =>
    ipcRenderer.invoke('plugin:cancel-cli-action', { id }),
  onPluginAuthEvent: (cb: (event: PluginAuthEvent) => void): (() => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: PluginAuthEvent): void => cb(payload)
    ipcRenderer.on('plugin:auth-event', handler)
    return () => { ipcRenderer.removeListener('plugin:auth-event', handler) }
  }
}
