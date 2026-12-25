export type PluginCarrier = 'mcp' | 'cli'

export type PluginCategory = 'collaboration' | 'notes' | 'search' | 'dev_design' | 'automation'

export type PluginStatus =
  | 'not_installed'
  | 'keyless_ready'
  | 'needs_auth'
  | 'enabled'
  | 'partial'
  | 'disabled'
  | 'auth_expired'
  | 'error'

export interface AuthFieldSpec {
  key: string
  label: string
  target: 'header' | 'query' | 'env'
  targetName: string
  valueTemplate?: string
  optional?: boolean
  secret?: boolean
  helpUrl?: string
  placeholder?: string
}

export type AuthSpec =
  | { modeId: string; label?: string; kind: 'none'; urlOverride?: string }
  | {
      modeId: string
      label?: string
      kind: 'api-key'
      urlOverride?: string
      fields: AuthFieldSpec[]
      optionalCredentials?: boolean
    }
  | {
      modeId: string
      label?: string
      kind: 'paste-url'
      hint?: string
      helpUrl?: string
      expiresInDays?: number
    }
  | {
      modeId: string
      label?: string
      kind: 'oauth'
      urlOverride?: string
      oauth?: {
        clientRegistration?: 'auto' | 'dcr'
        scope?: string
        clientName?: string
      }
    }
  | { modeId: string; label?: string; kind: 'cli-interactive' }

export interface McpServerTemplate {
  serverName: string
  label: string
  type: 'stdio' | 'http'
  url?: string
  command?: string
  args?: string[]
  exposure: 'deferred' | 'direct'
}

export interface CliRuntimeAsset {
  url: string
  sha256: string
  archiveType: 'zip' | 'tar.gz'
  binaryRelPath: string
  /**
   * 'directory' 表示归档是完整目录包，整体解包到 agentDir/plugins/<id>/<version>/ 并保留
   * 可执行权限；缺省为单文件二进制包，只抽取 binaryRelPath 到 agentDir/bin/。
   */
  layout?: 'directory'
}

export interface CliRuntimeTemplate {
  binaryName: string
  pinnedVersion: string
  assets: Partial<Record<'win32-x64' | 'darwin-arm64' | 'darwin-x64' | 'linux-x64', CliRuntimeAsset>>
  probeCmd: string[]
  /** 需要交互登录的 CLI 才提供；缺省表示装好即就绪、无登录态。 */
  statusCmd?: string[]
  initCmd?: string[]
  loginCmd?: string[]
  logoutCmd?: string[]
}

export interface PluginManifest {
  id: string
  name: string
  vendor: string
  category: PluginCategory
  description: string
  icon: string
  carrier: PluginCarrier
  mcpServers?: McpServerTemplate[]
  cliRuntime?: CliRuntimeTemplate
  skills: string[]
  auth: AuthSpec
  dualAuth?: AuthSpec[]
  version: number
}

export interface PluginCapabilityView {
  serverName: string
  label: string
  configured: boolean
  enabled: boolean
  authorized: boolean
  authExpired: boolean
  toolCount: number
  lastError?: string
  authMode?: string
  configuredFields?: string[]
}

export interface PluginCliState {
  installed: boolean
  source: 'managed' | 'system' | 'none'
  version?: string
  configured?: boolean
  loggedIn?: boolean
  lastError?: string
}

export interface PluginView {
  manifest: PluginManifest
  installed: boolean
  status: PluginStatus
  activeAuthMode?: string
  enabled: boolean
  toolCount: number
  lastError?: string
  installedSkillNames: string[]
  capabilities: PluginCapabilityView[]
  cliState?: PluginCliState
}

export interface PluginInstallInput {
  id: string
  servers?: string[]
  authMode?: string
}

export interface PluginCredentialInput {
  id: string
  serverName: string
  authMode: string
  draftUrl?: string
  values?: Record<string, string | undefined>
}

export interface PluginTestConnectionInput {
  id: string
  serverName: string
  authMode?: string
  draftUrl?: string
  values?: Record<string, string | undefined>
}

export interface PluginTestConnectionResult {
  ok: boolean
  needsAuth?: boolean
  toolCount?: number
  sampleTools?: string[]
  error?: string
}

export interface PluginAuthEvent {
  pluginId: string
  serverName?: string
  channel: 'oauth' | 'cli'
  phase: 'started' | 'progress' | 'auth_url' | 'output' | 'completed' | 'cancelled' | 'error'
  message?: string
  authUrl?: string
  progressPercent?: number
}

export interface PluginListResult {
  plugins: PluginView[]
  mcpBridgeError?: string
}

export interface PluginInstallRecord {
  installedAt: number
  version: number
  authMode?: string
  credentialUpdatedAt?: Record<string, number>
  installedSkillNames: string[]
  managedBinary?: {
    fileName: string
    version: string
  }
}

export interface PluginCliActionInput {
  id: string
  action: 'install' | 'init' | 'login' | 'status' | 'logout'
  args?: Record<string, string>
}

export interface PluginOAuthInput {
  id: string
  serverName: string
}

export interface PluginSubmitOAuthRedirectInput extends PluginOAuthInput {
  url: string
}
