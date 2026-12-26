import type { PluginView } from '../../../../../../shared/types/plugin'
import { AppIcon } from '../../../icons/AppIcon'
import { Button } from '../../../ui/FormControls'
import { ToggleSwitch } from '../../../ui/ToggleSwitch'
import {
  getCliSummary,
  PluginBrandIcon,
  PluginCarrierBadge,
  PluginStatusBadge
} from './pluginUi'

interface PluginInstalledRowProps {
  plugin: PluginView
  busyAction: string | null
  onConfigure: (plugin: PluginView) => void
  onToggle: (plugin: PluginView, enabled: boolean) => void
  onTest: (plugin: PluginView) => void
  onSetCapability: (plugin: PluginView, serverName: string, enabled: boolean) => void
  onUninstall: (plugin: PluginView) => void
  onOpenSkills: (plugin: PluginView) => void
  onOpenMcp: (plugin: PluginView) => void
}

export function PluginInstalledRow({
  plugin,
  busyAction,
  onConfigure,
  onToggle,
  onTest,
  onSetCapability,
  onUninstall,
  onOpenSkills,
  onOpenMcp
}: PluginInstalledRowProps): JSX.Element {
  const checked = plugin.enabled && plugin.status !== 'partial'
  const busy = busyAction !== null
  const cliSummary = getCliSummary(plugin)
  const needsAuth = plugin.status === 'needs_auth' || plugin.status === 'auth_expired'
  const hasSkills = plugin.manifest.skills.length > 0 || plugin.installedSkillNames.length > 0
  const hasMcp = (plugin.manifest.mcpServers?.length ?? 0) > 0

  return (
    <article className="rounded-xl glass-panel p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-panel text-fg-primary">
          <PluginBrandIcon icon={plugin.manifest.icon} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-body font-semibold text-fg-primary">{plugin.manifest.name}</h3>
            <PluginCarrierBadge carrier={plugin.manifest.carrier} />
            <PluginStatusBadge status={plugin.status} />
            {plugin.cliState?.updateAvailable && (
              <span className="shrink-0 rounded-full bg-info/10 px-2 py-0.5 text-tiny font-semibold text-info">
                有新版本
              </span>
            )}
          </div>
          <p className="mt-1 line-clamp-2 text-label text-fg-muted">{plugin.manifest.description}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <ToggleSwitch
            checked={checked}
            onChange={(enabled) => onToggle(plugin, enabled)}
            ariaLabel={`${checked ? '停用' : '启用'} ${plugin.manifest.name}`}
            disabled={busy}
          />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onConfigure(plugin)}
            disabled={busy}
          >
            {needsAuth ? '重新授权' : '配置'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onTest(plugin)}
            disabled={busy || plugin.status === 'disabled'}
          >
            {busyAction === 'test' ? '测试中…' : '测试连接'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-danger hover:bg-danger/10 hover:text-danger"
            onClick={() => onUninstall(plugin)}
            disabled={busy}
          >
            卸载
          </Button>
        </div>
      </div>

      {plugin.capabilities.length > 1 && (
        <div className="mt-3 overflow-hidden rounded-lg border border-border-subtle bg-surface-panel divide-y divide-border-subtle">
          {plugin.capabilities.map((capability) => {
            const capabilityBusy = busyAction === `capability:${capability.serverName}`
            return (
              <label
                key={capability.serverName}
                className={`flex items-center gap-2.5 px-3 py-2 ${
                  capability.configured ? 'cursor-pointer' : 'cursor-default'
                }`}
              >
                <input
                  type="checkbox"
                  checked={capability.enabled}
                  disabled={busy || capabilityBusy || !capability.configured}
                  onChange={(event) =>
                    onSetCapability(plugin, capability.serverName, event.target.checked)
                  }
                  className="rounded accent-primary"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-label font-medium text-fg-primary">
                      {capability.label}
                    </span>
                    {!capability.configured && (
                      <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">
                        待配置
                      </span>
                    )}
                    {capability.configured && !capability.authorized && (
                      <span className="shrink-0 rounded bg-warning-tint/10 px-1.5 py-0.5 text-tiny text-warning">
                        待授权
                      </span>
                    )}
                  </div>
                  {capability.lastError && (
                    <div className="mt-0.5 truncate text-caption text-danger" title={capability.lastError}>
                      {capability.lastError}
                    </div>
                  )}
                </div>
                {capability.toolCount > 0 && (
                  <span className="shrink-0 text-caption text-fg-muted">
                    {capability.toolCount} 个工具
                  </span>
                )}
              </label>
            )
          })}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-subtle pt-2.5 text-caption text-fg-muted">
        {plugin.toolCount > 0 && <span>{plugin.toolCount} 个工具</span>}
        {cliSummary && <span>{cliSummary}</span>}
        {plugin.lastError && (
          <span className="min-w-0 flex-1 truncate text-danger" title={plugin.lastError}>
            {plugin.lastError}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2">
          {hasSkills && (
            <button
              type="button"
              onClick={() => onOpenSkills(plugin)}
              className="inline-flex items-center gap-1 text-caption text-fg-muted transition-colors hover:text-primary"
            >
              <AppIcon name="bolt" size={14} />
              <span>查看 Skill</span>
            </button>
          )}
          {hasMcp && (
            <button
              type="button"
              onClick={() => onOpenMcp(plugin)}
              className="inline-flex items-center gap-1 text-caption text-fg-muted transition-colors hover:text-primary"
            >
              <AppIcon name="settings_2" size={14} />
              <span>高级 MCP 设置</span>
            </button>
          )}
        </span>
      </div>
    </article>
  )
}
