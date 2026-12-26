import type {
  AuthSpec,
  PluginCapabilityView,
  PluginCarrier,
  PluginCategory,
  PluginManifest,
  PluginStatus,
  PluginView
} from '../../../../../../shared/types/plugin'
import { pluginBrandAsset } from '../../../../assets/plugins'
import { AppIcon } from '../../../icons/AppIcon'

export const PLUGIN_CATEGORY_OPTIONS: Array<{ value: PluginCategory | 'all'; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'collaboration', label: '办公协作' },
  { value: 'notes', label: '笔记与知识库' },
  { value: 'search', label: '检索与抓取' },
  { value: 'dev_design', label: '开发与设计' },
  { value: 'automation', label: '桌面与自动化' },
  { value: 'media', label: '创作与媒体' }
]

export const PLUGIN_STATUS_META: Record<PluginStatus, { label: string; className: string }> = {
  not_installed: { label: '未安装', className: 'bg-surface-hover text-fg-muted' },
  keyless_ready: { label: '免密钥可用', className: 'bg-info/10 text-info' },
  needs_auth: { label: '待授权', className: 'bg-warning-tint/10 text-warning' },
  enabled: { label: '已启用', className: 'bg-success/10 text-success' },
  partial: { label: '部分启用', className: 'bg-warning-tint/10 text-warning' },
  disabled: { label: '已停用', className: 'bg-surface-hover text-fg-muted' },
  auth_expired: { label: '授权已到期', className: 'bg-danger/10 text-danger' },
  error: { label: '连接异常', className: 'bg-danger/10 text-danger' }
}

export const PLUGIN_CARRIER_LABELS: Record<PluginCarrier, string> = {
  mcp: '远程 MCP',
  cli: '官方 CLI'
}

export interface PluginOwnership {
  pluginId: string
  pluginName: string
}

const HIDDEN_STATUS_BADGES = new Set<PluginStatus>(['not_installed', 'enabled', 'disabled'])

export function PluginStatusBadge({ status }: { status: PluginStatus }): JSX.Element | null {
  if (HIDDEN_STATUS_BADGES.has(status)) return null
  const meta = PLUGIN_STATUS_META[status]
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-tiny font-semibold ${meta.className}`}>
      {meta.label}
    </span>
  )
}

export function PluginCarrierBadge({ carrier }: { carrier: PluginCarrier }): JSX.Element {
  return (
    <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">
      {PLUGIN_CARRIER_LABELS[carrier]}
    </span>
  )
}

export function getAuthSpecs(manifest: PluginManifest): AuthSpec[] {
  return [manifest.auth, ...(manifest.dualAuth ?? [])]
}

export function getDefaultAuthMode(plugin: PluginView): string {
  if (plugin.activeAuthMode && getAuthSpecs(plugin.manifest).some((spec) => spec.modeId === plugin.activeAuthMode)) {
    return plugin.activeAuthMode
  }
  return plugin.manifest.auth.modeId
}

export function isKeylessInstallable(plugin: PluginView): boolean {
  const auth = plugin.manifest.auth
  return auth.kind === 'none' || (auth.kind === 'api-key' && auth.optionalCredentials === true)
}

export function getPluginServerEntries(plugin: PluginView): PluginCapabilityView[] {
  if (plugin.capabilities.length > 0) return plugin.capabilities
  return (plugin.manifest.mcpServers ?? []).map((server) => ({
    serverName: server.serverName,
    label: server.label,
    configured: false,
    enabled: false,
    authorized: false,
    authExpired: false,
    toolCount: 0
  }))
}

export function getServerLabel(plugin: PluginView, serverName: string): string {
  return (
    plugin.capabilities.find((capability) => capability.serverName === serverName)?.label ??
    plugin.manifest.mcpServers?.find((server) => server.serverName === serverName)?.label ??
    serverName
  )
}

export function getCliSummary(plugin: PluginView): string | null {
  const state = plugin.cliState
  if (!state) return null
  if (!state.installed) return state.lastError || 'CLI 未安装'
  const source = state.source === 'managed' ? '受管' : state.source === 'system' ? '本机' : ''
  const version = state.version ? ` ${state.version}` : ''
  const requiresLogin = Boolean(plugin.manifest.cliRuntime?.statusCmd)
  const hasInit = Boolean(plugin.manifest.cliRuntime?.initCmd)
  const login = !requiresLogin
    ? ''
    : state.loggedIn
      ? '已登录'
      : hasInit && !state.configured
        ? '待初始化'
        : '待登录'
  const update = state.updateAvailable && state.latestVersion ? `有新版本 ${state.latestVersion}` : ''
  return [`${source} CLI${version}`.trim(), login, update, state.lastError].filter(Boolean).join(' · ')
}

export function PluginBrandIcon({
  icon,
  size = 20,
  className = ''
}: {
  icon: string
  size?: number
  className?: string
}): JSX.Element {
  const asset = pluginBrandAsset(icon)
  if (asset?.kind === 'svg') {
    return (
      <span
        aria-hidden
        className={`inline-flex shrink-0 items-center justify-center text-fg-primary [&>svg]:h-full [&>svg]:w-full ${className}`}
        style={{ width: size, height: size }}
        dangerouslySetInnerHTML={{ __html: asset.markup }}
      />
    )
  }
  if (asset?.kind === 'img') {
    return (
      <img
        src={asset.src}
        alt=""
        draggable={false}
        className={`shrink-0 object-contain ${className}`}
        style={{ width: size, height: size }}
      />
    )
  }
  return <AppIcon name={icon || 'extension'} size={size} className={className} />
}
