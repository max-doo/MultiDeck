import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  PluginCategory,
  PluginListResult,
  PluginTestConnectionResult,
  PluginView
} from '../../../../../shared/types/plugin'
import { AppIcon } from '../../icons/AppIcon'
import { Button, SearchInput } from '../../ui/FormControls'
import Modal, { ModalFooter, ModalHeader } from '../../ui/Modal'
import { AgentMcpSettings } from './AgentMcpSettings'
import { PluginInstalledRow } from './plugins/PluginInstalledRow'
import { PluginMarketCard } from './plugins/PluginMarketCard'
import { PluginSetupModal } from './plugins/PluginSetupModal'
import {
  getDefaultAuthMode,
  getPluginServerEntries,
  isKeylessInstallable,
  PLUGIN_CATEGORY_OPTIONS,
  type PluginOwnership
} from './plugins/pluginUi'

export type PluginViewMode = 'discover' | 'installed' | 'custom-mcp'

export interface PluginViewRequest {
  view: PluginViewMode
  nonce: number
}

interface AgentPluginsSettingsProps {
  active?: boolean
  refreshNonce?: number
  viewRequest?: PluginViewRequest | null
  onSkillsMutated?: () => void
  onNavigateSkills?: () => void
}

const VIEW_OPTIONS: Array<{ id: PluginViewMode; label: string }> = [
  { id: 'discover', label: '发现' },
  { id: 'installed', label: '已安装' },
  { id: 'custom-mcp', label: '自定义 MCP' }
]

function matchesQuery(plugin: PluginView, query: string): boolean {
  if (!query) return true
  const text = [
    plugin.manifest.name,
    plugin.manifest.vendor,
    plugin.manifest.description,
    plugin.manifest.id
  ].join(' ').toLowerCase()
  return text.includes(query)
}

export function AgentPluginsSettings({
  active = true,
  refreshNonce = 0,
  viewRequest = null,
  onSkillsMutated,
  onNavigateSkills
}: AgentPluginsSettingsProps): JSX.Element {
  const [plugins, setPlugins] = useState<PluginView[]>([])
  const [loading, setLoading] = useState(true)
  const [bridgeError, setBridgeError] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [view, setView] = useState<PluginViewMode>('discover')
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState<PluginCategory | 'all'>('all')
  const [busyByPlugin, setBusyByPlugin] = useState<Record<string, string>>({})
  const [setupPluginId, setSetupPluginId] = useState<string | null>(null)
  const [uninstallPluginId, setUninstallPluginId] = useState<string | null>(null)
  const [mcpServerNames, setMcpServerNames] = useState<string[]>([])
  const [externalAddNonce, setExternalAddNonce] = useState(0)
  const [mcpRefreshNonce, setMcpRefreshNonce] = useState(0)
  const [focusServerName, setFocusServerName] = useState<string | null>(null)
  const handledViewRequest = useRef(0)
  const noticeTimerRef = useRef<number | null>(null)

  const clearNotice = useCallback((): void => {
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = null
    }
    setNotice('')
  }, [])

  const showNotice = useCallback((message: string): void => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    setNotice(message)
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null
      setNotice('')
    }, 3200)
  }, [])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  const updatePlugin = useCallback((updated: PluginView): void => {
    setPlugins((previous) => {
      const exists = previous.some((plugin) => plugin.manifest.id === updated.manifest.id)
      return exists
        ? previous.map((plugin) => (plugin.manifest.id === updated.manifest.id ? updated : plugin))
        : [...previous, updated]
    })
  }, [])

  const refreshPlugins = useCallback(async (): Promise<void> => {
    try {
      const response = await window.api.pluginList()
      if (response.success && response.data) {
        const data: PluginListResult = response.data
        setPlugins(data.plugins)
        setBridgeError(data.mcpBridgeError ?? null)
        setError('')
      } else if (!response.success) {
        setError(response.error || '插件列表加载失败')
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '插件列表加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  const refreshMcpServers = useCallback(async (): Promise<void> => {
    try {
      const response = await window.api.mcpListServers()
      if (response.success && response.data) {
        setMcpServerNames(
          response.data.servers
            .map((server) => (typeof server.name === 'string' ? server.name : ''))
            .filter((name) => name.length > 0)
        )
      }
    } catch {
      // MCP 内核不可用时仍保留插件列表
    }
  }, [])

  const refreshAll = useCallback(async (): Promise<void> => {
    await Promise.all([refreshPlugins(), refreshMcpServers()])
  }, [refreshPlugins, refreshMcpServers])

  useEffect(() => {
    if (!active) return
    void refreshAll()
  }, [active, refreshNonce, refreshAll])

  useEffect(() => {
    return window.api.onPluginAuthEvent((event) => {
      if (event.phase !== 'completed' && event.phase !== 'cancelled' && event.phase !== 'error') return
      void refreshAll()
      if (event.phase === 'completed') {
        onSkillsMutated?.()
        setMcpRefreshNonce((previous) => previous + 1)
      }
    })
  }, [onSkillsMutated, refreshAll])

  useEffect(() => {
    if (!viewRequest || viewRequest.nonce === handledViewRequest.current) return
    handledViewRequest.current = viewRequest.nonce
    setView(viewRequest.view)
  }, [viewRequest])

  const pluginOwnedMap = useMemo<Record<string, PluginOwnership>>(() => {
    const result: Record<string, PluginOwnership> = {}
    for (const plugin of plugins) {
      if (!plugin.installed) continue
      for (const server of plugin.manifest.mcpServers ?? []) {
        result[server.serverName] = {
          pluginId: plugin.manifest.id,
          pluginName: plugin.manifest.name
        }
      }
    }
    return result
  }, [plugins])

  const installedPlugins = useMemo(
    () => plugins.filter((plugin) => plugin.installed),
    [plugins]
  )
  const customMcpCount = mcpServerNames.filter((name) => !pluginOwnedMap[name]).length
  const query = search.trim().toLowerCase()
  const visibleMarket = plugins.filter(
    (plugin) =>
      (category === 'all' || plugin.manifest.category === category) &&
      matchesQuery(plugin, query)
  )
  const visibleInstalled = installedPlugins.filter((plugin) => matchesQuery(plugin, query))
  const setupPlugin = plugins.find((plugin) => plugin.manifest.id === setupPluginId) ?? null
  const uninstallPlugin = plugins.find((plugin) => plugin.manifest.id === uninstallPluginId) ?? null

  const setBusy = (pluginId: string, action: string | null): void => {
    setBusyByPlugin((previous) => {
      const next = { ...previous }
      if (action) next[pluginId] = action
      else delete next[pluginId]
      return next
    })
  }

  const finishMutation = async (): Promise<void> => {
    await Promise.all([refreshPlugins(), refreshMcpServers()])
    setMcpRefreshNonce((previous) => previous + 1)
    onSkillsMutated?.()
  }

  const handleInstall = async (plugin: PluginView): Promise<void> => {
    if (plugin.manifest.carrier === 'cli' || !isKeylessInstallable(plugin)) {
      setSetupPluginId(plugin.manifest.id)
      return
    }
    setError('')
    clearNotice()
    setBusy(plugin.manifest.id, 'install')
    try {
      const response = await window.api.pluginInstall({
        id: plugin.manifest.id,
        authMode: getDefaultAuthMode(plugin)
      })
      if (!response.success) {
        setError(response.error || '安装失败')
        return
      }
      if (response.data?.plugin) updatePlugin(response.data.plugin)
      await finishMutation()
      showNotice('插件已安装，新会话自动生效')
    } catch (installError) {
      setError(installError instanceof Error ? installError.message : '安装失败')
    } finally {
      setBusy(plugin.manifest.id, null)
    }
  }

  const handleToggle = async (plugin: PluginView, enabled: boolean): Promise<void> => {
    setError('')
    clearNotice()
    setBusy(plugin.manifest.id, 'toggle')
    try {
      const response = await window.api.pluginSetEnabled(plugin.manifest.id, enabled)
      if (!response.success) {
        setError(response.error || '操作失败')
        return
      }
      if (response.data?.plugin) updatePlugin(response.data.plugin)
      await finishMutation()
      showNotice(enabled ? '插件已启用，新会话自动生效' : '插件已停用')
    } catch (toggleError) {
      setError(toggleError instanceof Error ? toggleError.message : '操作失败')
    } finally {
      setBusy(plugin.manifest.id, null)
    }
  }

  const handleSetCapability = async (
    plugin: PluginView,
    serverName: string,
    enabled: boolean
  ): Promise<void> => {
    setError('')
    setBusy(plugin.manifest.id, `capability:${serverName}`)
    try {
      const response = await window.api.pluginSetCapability(plugin.manifest.id, serverName, enabled)
      if (!response.success) {
        setError(response.error || '更新子能力失败')
        return
      }
      if (response.data?.plugin) updatePlugin(response.data.plugin)
      await finishMutation()
    } catch (capabilityError) {
      setError(capabilityError instanceof Error ? capabilityError.message : '更新子能力失败')
    } finally {
      setBusy(plugin.manifest.id, null)
    }
  }

  const handleTest = async (plugin: PluginView): Promise<void> => {
    setError('')
    clearNotice()
    setBusy(plugin.manifest.id, 'test')
    try {
      if (plugin.manifest.carrier === 'cli' || plugin.manifest.mcpServers?.length === 0) {
        const response = await window.api.pluginCliAction({ id: plugin.manifest.id, action: 'status' })
        if (!response.success) {
          setError(response.error || 'CLI 状态检查失败')
        } else {
          showNotice('CLI 状态已更新')
          await refreshPlugins()
        }
        return
      }
      const entries = getPluginServerEntries(plugin)
      const configuredEntries = entries.filter((entry) => entry.configured)
      const testEntries = configuredEntries.length > 0 ? configuredEntries : entries
      const results: Array<{ serverName: string; result: PluginTestConnectionResult }> = []
      for (const entry of testEntries) {
        const response = await window.api.pluginTestConnection({
          id: plugin.manifest.id,
          serverName: entry.serverName,
          authMode: getDefaultAuthMode(plugin)
        })
        results.push({
          serverName: entry.serverName,
          result: response.success && response.data
            ? response.data
            : { ok: false, error: response.error || '连接失败' }
        })
      }
      const failed = results.find(({ result }) => !result.ok)
      if (failed) {
        setError(failed.result.error || `${failed.serverName} 连接失败`)
      } else {
        const toolCount = results.reduce((sum, { result }) => sum + (result.toolCount ?? 0), 0)
        showNotice(`连接正常${toolCount > 0 ? ` · ${toolCount} 个工具` : ''}`)
      }
      await refreshPlugins()
    } catch (testError) {
      setError(testError instanceof Error ? testError.message : '连接测试失败')
    } finally {
      setBusy(plugin.manifest.id, null)
    }
  }

  const handleUninstall = async (): Promise<void> => {
    if (!uninstallPlugin) return
    const pluginId = uninstallPlugin.manifest.id
    setError('')
    setBusy(pluginId, 'uninstall')
    try {
      const response = await window.api.pluginUninstall(pluginId)
      if (!response.success) {
        setError(response.error || '卸载失败')
        return
      }
      setUninstallPluginId(null)
      await finishMutation()
      showNotice('插件已卸载')
    } catch (uninstallError) {
      setError(uninstallError instanceof Error ? uninstallError.message : '卸载失败')
    } finally {
      setBusy(pluginId, null)
    }
  }

  const handleSetupChanged = useCallback(async (updated?: PluginView): Promise<void> => {
    if (updated) updatePlugin(updated)
    else await refreshPlugins()
    await refreshMcpServers()
    setMcpRefreshNonce((previous) => previous + 1)
    onSkillsMutated?.()
  }, [onSkillsMutated, refreshMcpServers, refreshPlugins, updatePlugin])

  const handleSetupCompleted = useCallback(async (): Promise<void> => {
    await refreshAll()
    setMcpRefreshNonce((previous) => previous + 1)
    onSkillsMutated?.()
    setSetupPluginId(null)
    showNotice('配置已保存，新会话自动生效')
  }, [onSkillsMutated, refreshAll])

  const handleOpenMcp = (plugin: PluginView): void => {
    const targetServer =
      plugin.capabilities.find((capability) => capability.configured)?.serverName ??
      plugin.manifest.mcpServers?.[0]?.serverName ??
      null
    setFocusServerName(targetServer)
    setMcpRefreshNonce((previous) => previous + 1)
    setView('custom-mcp')
  }

  const openCustomMcpAdd = (): void => {
    setView('custom-mcp')
    setExternalAddNonce((previous) => previous + 1)
  }

  const renderMcpHeader = ({
    canAdd,
    openAddForm
  }: {
    canAdd: boolean
    openAddForm: () => void
  }): JSX.Element => (
    <div className="mb-3 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-title font-semibold text-fg-primary">自定义 MCP 服务器</h3>
        <p className="mt-0.5 text-caption text-fg-muted">手动接入外部 MCP；由插件托管的底层服务器已折叠在下方。</p>
      </div>
      {canAdd && (
        <Button variant="secondary" size="sm" onClick={openAddForm}>
          <AppIcon name="add" size={14} />
          <span>添加</span>
        </Button>
      )}
    </div>
  )

  return (
    <div className="space-y-4 text-label">
      {bridgeError && (
        <div className="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning-tint/10 px-3 py-2 text-caption text-warning">
          <AppIcon name="warning" size={14} className="mt-px shrink-0" />
          <span>MCP 内核加载失败：{bridgeError}</span>
        </div>
      )}
      {error && (
        <div className="flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
          <AppIcon name="error" size={14} className="mt-px shrink-0" />
          <span>{error}</span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center gap-0.5 rounded-lg bg-surface-subtle p-0.5">
          {VIEW_OPTIONS.map((option) => {
            const count =
              option.id === 'installed'
                ? installedPlugins.length
                : option.id === 'custom-mcp'
                  ? customMcpCount
                  : null
            const isActive = view === option.id
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => setView(option.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`h-8 whitespace-nowrap rounded-md px-3 text-label font-medium transition-colors ${
                  isActive
                    ? 'bg-surface-elevated text-fg-primary shadow-sm'
                    : 'text-fg-muted hover:text-fg-primary'
                }`}
              >
                {option.label}{count !== null ? ` (${count})` : ''}
              </button>
            )
          })}
        </div>
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="搜索插件或服务器"
          className="min-w-40 max-w-xs flex-1"
        />
        <Button variant="secondary" size="sm" onClick={openCustomMcpAdd}>
          <AppIcon name="add" size={14} />
          <span>自定义 MCP</span>
        </Button>
      </div>

      <div className={view === 'discover' ? 'space-y-4' : 'hidden'} aria-hidden={view !== 'discover'}>
        <div className="flex flex-wrap items-center gap-1.5">
          {PLUGIN_CATEGORY_OPTIONS.map((option) => {
            const isActive = category === option.value
            return (
              <button
                key={option.value}
                type="button"
                onClick={() => setCategory(option.value)}
                className={`rounded-full px-2.5 py-1 text-caption transition-colors ${
                  isActive
                    ? 'bg-surface-elevated font-medium text-fg-primary shadow-sm'
                    : 'bg-surface-subtle text-fg-muted hover:text-fg-primary'
                }`}
              >
                {option.label}
              </button>
            )
          })}
        </div>
        {loading ? (
          <div className="px-1 py-4 text-caption text-fg-muted">加载中…</div>
        ) : visibleMarket.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong px-3 py-8 text-center text-caption text-fg-muted">
            没有匹配的插件
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            {visibleMarket.map((plugin) => (
              <PluginMarketCard
                key={plugin.manifest.id}
                plugin={plugin}
                busy={Boolean(busyByPlugin[plugin.manifest.id])}
                onInstall={(target) => void handleInstall(target)}
                onConfigure={(target) => setSetupPluginId(target.manifest.id)}
                onToggle={(target, enabled) => void handleToggle(target, enabled)}
              />
            ))}
          </div>
        )}
      </div>

      <div className={view === 'installed' ? 'space-y-3' : 'hidden'} aria-hidden={view !== 'installed'}>
        {loading ? (
          <div className="px-1 py-4 text-caption text-fg-muted">加载中…</div>
        ) : visibleInstalled.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border-strong px-3 py-8 text-center text-caption text-fg-muted">
            {installedPlugins.length === 0 ? '尚未安装插件' : '没有匹配的已安装插件'}
          </div>
        ) : (
          visibleInstalled.map((plugin) => (
            <PluginInstalledRow
              key={plugin.manifest.id}
              plugin={plugin}
              busyAction={busyByPlugin[plugin.manifest.id] ?? null}
              onConfigure={(target) => setSetupPluginId(target.manifest.id)}
              onToggle={(target, enabled) => void handleToggle(target, enabled)}
              onTest={(target) => void handleTest(target)}
              onSetCapability={(target, serverName, enabled) =>
                void handleSetCapability(target, serverName, enabled)
              }
              onUninstall={(target) => setUninstallPluginId(target.manifest.id)}
              onOpenSkills={() => onNavigateSkills?.()}
              onOpenMcp={handleOpenMcp}
            />
          ))
        )}
      </div>

      <div className={view === 'custom-mcp' ? '' : 'hidden'} aria-hidden={view !== 'custom-mcp'}>
        <div className="rounded-xl glass-panel p-4">
          <AgentMcpSettings
            active={active && view === 'custom-mcp'}
            refreshNonce={refreshNonce + mcpRefreshNonce}
            externalAddNonce={externalAddNonce}
            searchQuery={search}
            pluginOwnedMap={pluginOwnedMap}
            focusServerName={focusServerName}
            onManagePlugin={() => setView('installed')}
            onMutated={() => {
              void refreshPlugins()
              void refreshMcpServers()
              setMcpRefreshNonce((previous) => previous + 1)
            }}
            renderHeader={renderMcpHeader}
          />
        </div>
      </div>

      {setupPlugin && (
        <PluginSetupModal
          key={setupPlugin.manifest.id}
          plugin={setupPlugin}
          onClose={() => setSetupPluginId(null)}
          onChanged={handleSetupChanged}
          onCompleted={handleSetupCompleted}
        />
      )}

      {uninstallPlugin && (
        <Modal
          open
          onClose={() => {
            if (!busyByPlugin[uninstallPlugin.manifest.id]) setUninstallPluginId(null)
          }}
          variant="glass"
          size="sm"
          backdrop="none"
          closeOnBackdrop={!busyByPlugin[uninstallPlugin.manifest.id]}
          closeOnEscape={!busyByPlugin[uninstallPlugin.manifest.id]}
        >
          <ModalHeader
            title={`卸载 ${uninstallPlugin.manifest.name}`}
            icon="delete"
            iconClassName="text-danger"
            onClose={
              busyByPlugin[uninstallPlugin.manifest.id]
                ? undefined
                : () => setUninstallPluginId(null)
            }
          />
          <div className="space-y-3 p-4 text-label text-fg-muted">
            <p>将移除以下插件数据：</p>
            <ul className="list-disc space-y-1 pl-5 text-caption">
              <li>MCP 配置与本地凭证</li>
              <li>插件安装的 Skill 与启用状态</li>
              <li>受管 CLI 二进制与插件记录</li>
            </ul>
            <p className="text-caption">不会删除系统 PATH 中的命令。</p>
          </div>
          <ModalFooter>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setUninstallPluginId(null)}
              disabled={Boolean(busyByPlugin[uninstallPlugin.manifest.id])}
            >
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => void handleUninstall()}
              disabled={Boolean(busyByPlugin[uninstallPlugin.manifest.id])}
            >
              {busyByPlugin[uninstallPlugin.manifest.id] === 'uninstall' ? '卸载中…' : '卸载'}
            </Button>
          </ModalFooter>
        </Modal>
      )}

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="notification-popup pointer-events-none fixed bottom-6 left-1/2 z-popover flex -translate-x-1/2 items-center gap-2 rounded-xl border border-border-subtle bg-surface-panel px-4 py-2.5 text-label text-fg-primary shadow-float backdrop-blur-md"
        >
          <AppIcon name="check_circle" size={16} className="shrink-0 text-success" />
          <span>{notice}</span>
        </div>
      )}
    </div>
  )
}
