import type { PluginView } from '../../../../../../shared/types/plugin'
import { ToggleSwitch } from '../../../ui/ToggleSwitch'
import { Button } from '../../../ui/FormControls'
import {
  PluginBrandIcon,
  PluginCarrierBadge,
  PluginStatusBadge
} from './pluginUi'

interface PluginMarketCardProps {
  plugin: PluginView
  busy: boolean
  onInstall: (plugin: PluginView) => void
  onConfigure: (plugin: PluginView) => void
  onToggle: (plugin: PluginView, enabled: boolean) => void
}

export function PluginMarketCard({
  plugin,
  busy,
  onInstall,
  onConfigure,
  onToggle
}: PluginMarketCardProps): JSX.Element {
  const checked = plugin.enabled && plugin.status !== 'partial'
  return (
    <article className="rounded-xl glass-panel p-4">
      <div className="flex items-start gap-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-panel text-fg-primary">
          <PluginBrandIcon icon={plugin.manifest.icon} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="truncate text-body font-semibold text-fg-primary">{plugin.manifest.name}</h3>
            <PluginCarrierBadge carrier={plugin.manifest.carrier} />
          </div>
          <div className="mt-1 flex items-center gap-1.5">
            <span className="truncate text-caption text-fg-muted">{plugin.manifest.vendor}</span>
            <PluginStatusBadge status={plugin.status} />
          </div>
          <p className="mt-2 line-clamp-2 text-label text-fg-muted">{plugin.manifest.description}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {plugin.installed ? (
            <>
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
                配置
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={() => onInstall(plugin)}
              disabled={busy}
            >
              {busy ? '处理中…' : '安装'}
            </Button>
          )}
        </div>
      </div>
      {plugin.lastError && (
        <div className="mt-3 truncate text-caption text-danger" title={plugin.lastError}>
          {plugin.lastError}
        </div>
      )}
    </article>
  )
}
