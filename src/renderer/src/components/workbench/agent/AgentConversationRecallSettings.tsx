import { useCallback, useEffect, useMemo, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import type { AgentConversationRecallConfigView } from '../../../types/agent'
import { baseName, normalizePath } from './agentRenderUtils'

const STATE_LABELS: Record<
  AgentConversationRecallConfigView['indexStats']['state'],
  { label: string; className: string }
> = {
  idle: { label: '就绪', className: 'bg-success/10 text-success' },
  indexing: { label: '索引中', className: 'bg-primary-fill/10 text-primary' },
  partial: { label: '部分完成', className: 'bg-warning-tint/15 text-warning' },
  degraded: { label: '降级扫描', className: 'bg-danger/10 text-danger' }
}

export function AgentConversationRecallSettings(): JSX.Element {
  const sessions = useAgentSessionStore((s) => s.sessions)
  const [config, setConfig] = useState<AgentConversationRecallConfigView | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [rebuilding, setRebuilding] = useState(false)
  const [customPath, setCustomPath] = useState('')
  const [error, setError] = useState<string | null>(null)

  const loadConfig = useCallback(async () => {
    setError(null)
    try {
      const res = await window.api.agentGetRecallConfig?.()
      if (!res) {
        setError('历史检索设置接口未就绪')
        return
      }
      if (res.success && res.data) {
        setConfig(res.data)
      } else {
        setError(res.error || '无法读取历史检索设置')
      }
    } catch {
      setError('无法读取历史检索设置')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  const updateConfig = useCallback(
    async (patch: { allowCrossWorkspace?: boolean; excludedWorkspaces?: string[] }) => {
      if (!window.api.agentSetRecallConfig) return
      setSaving(true)
      setError(null)
      try {
        const res = await window.api.agentSetRecallConfig(patch)
        if (res.success && res.data) {
          setConfig(res.data)
        } else {
          setError(res.error || '保存设置失败')
        }
      } catch {
        setError('保存设置失败')
      } finally {
        setSaving(false)
      }
    },
    []
  )

  const handleRebuildIndex = useCallback(async () => {
    if (!window.api.agentRebuildRecallIndex || rebuilding) return
    setRebuilding(true)
    setError(null)
    try {
      const res = await window.api.agentRebuildRecallIndex()
      if (res.success && res.data) {
        setConfig((prev) => (prev ? { ...prev, indexStats: res.data! } : prev))
      } else {
        setError(res.error || '重建索引失败')
      }
    } catch {
      setError('重建索引失败')
    } finally {
      setRebuilding(false)
    }
  }, [rebuilding])

  const excludedNorms = useMemo(
    () => new Set((config?.excludedWorkspaces ?? []).map((p) => normalizePath(p))),
    [config?.excludedWorkspaces]
  )

  const knownWorkspaces = useMemo(() => {
    const map = new Map<string, string>()
    for (const s of sessions) {
      if (!s.cwd?.trim()) continue
      const norm = normalizePath(s.cwd)
      if (!map.has(norm) && !excludedNorms.has(norm)) {
        map.set(norm, s.cwd.trim())
      }
    }
    return [...map.values()].sort((a, b) => baseName(a).localeCompare(baseName(b), 'zh-CN'))
  }, [sessions, excludedNorms])

  const handleAddExcluded = useCallback(
    (pathToAdd: string) => {
      const trimmed = pathToAdd.trim()
      if (!trimmed || !config) return
      const norm = normalizePath(trimmed)
      if (excludedNorms.has(norm)) {
        setCustomPath('')
        return
      }
      setCustomPath('')
      void updateConfig({ excludedWorkspaces: [...config.excludedWorkspaces, trimmed] })
    },
    [config, excludedNorms, updateConfig]
  )

  const handleRemoveExcluded = useCallback(
    (pathToRemove: string) => {
      if (!config) return
      const targetNorm = normalizePath(pathToRemove)
      void updateConfig({
        excludedWorkspaces: config.excludedWorkspaces.filter((p) => normalizePath(p) !== targetNorm)
      })
    },
    [config, updateConfig]
  )

  if (loading && !config) {
    return (
      <div className="flex items-center gap-2 text-label text-fg-muted">
        <AppIcon name="progress_activity" size={14} className="animate-spin" />
        <span>正在读取历史对话检索设置…</span>
      </div>
    )
  }

  const stateMeta = config
    ? STATE_LABELS[config.indexStats.state] ?? STATE_LABELS.idle
    : STATE_LABELS.idle

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-body font-medium text-fg-primary">允许跨工作区检索历史对话</div>
          <div className="mt-0.5 text-caption text-fg-muted">
            默认仅检索当前工作区历史；开启后 Agent 可在全部未排除工作区中搜索。输入框使用{' '}
            <span className="font-mono">@对话</span> 显式引用的会话不受此开关限制（排除工作区除外）。
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={Boolean(config?.allowCrossWorkspace)}
          disabled={!config || saving}
          onClick={() => void updateConfig({ allowCrossWorkspace: !config?.allowCrossWorkspace })}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${
            config?.allowCrossWorkspace ? 'bg-primary-fill' : 'bg-surface-active'
          }`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-surface-solid shadow-sm transition-transform ${
              config?.allowCrossWorkspace ? 'left-[22px]' : 'left-0.5'
            }`}
          />
        </button>
      </div>

      <div className="border-t border-border-subtle pt-4">
        <div className="text-body font-medium text-fg-primary">排除的工作区</div>
        <div className="mt-0.5 text-caption text-fg-muted">
          被排除的工作区既不会被跨工作区搜索命中，也不会响应显式引用或 ID 读取。
        </div>

        {(config?.excludedWorkspaces.length ?? 0) > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {config!.excludedWorkspaces.map((ws) => (
              <span
                key={ws}
                title={ws}
                className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-subtle px-2.5 py-1 text-caption text-fg-primary"
              >
                <AppIcon name="folder" size={12} className="shrink-0 text-fg-muted" />
                <span className="truncate font-mono">{baseName(ws)}</span>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleRemoveExcluded(ws)}
                  className="rounded p-0.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-primary"
                  aria-label={`移除排除工作区 ${ws}`}
                >
                  <AppIcon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="mt-2.5 flex items-center gap-2">
          <input
            type="text"
            value={customPath}
            onChange={(e) => setCustomPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                handleAddExcluded(customPath)
              }
            }}
            placeholder="输入要排除的工作区绝对路径，按 Enter 添加"
            className="h-9 min-w-0 flex-1 rounded-lg border border-border-subtle bg-surface-subtle px-3 font-mono text-caption text-fg-primary placeholder:text-fg-muted/60 focus:border-primary focus:bg-surface-solid focus:outline-none"
          />
          <button
            type="button"
            disabled={saving || !customPath.trim()}
            onClick={() => handleAddExcluded(customPath)}
            className="h-9 shrink-0 rounded-lg border border-border-subtle bg-surface-solid px-3 text-label text-fg-primary transition-colors hover:bg-surface-hover disabled:opacity-40"
          >
            添加
          </button>
        </div>

        {knownWorkspaces.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-fg-muted">快速排除：</span>
            {knownWorkspaces.slice(0, 6).map((ws) => (
              <button
                key={ws}
                type="button"
                disabled={saving}
                onClick={() => handleAddExcluded(ws)}
                title={ws}
                className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-subtle px-2 py-0.5 text-caption text-fg-secondary transition-colors hover:border-primary/40 hover:text-primary"
              >
                <AppIcon name="add" size={10} />
                <span>{baseName(ws)}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="border-t border-border-subtle pt-4 flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-body font-medium text-fg-primary">本地检索索引</span>
            <span className={`rounded-full px-2 py-0.5 text-tiny font-medium ${stateMeta.className}`}>
              {stateMeta.label}
            </span>
          </div>
          <div className="mt-0.5 text-caption text-fg-muted tabular-nums">
            {config
              ? `已索引 ${config.indexStats.indexedSessions} 个会话 · ${config.indexStats.indexedMessages} 条消息`
              : '未初始化'}
            {config?.indexStats.degradedReason ? `（${config.indexStats.degradedReason}）` : ''}
          </div>
        </div>
        <button
          type="button"
          disabled={rebuilding || !config}
          onClick={() => void handleRebuildIndex()}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-solid px-3 text-label text-fg-primary transition-colors hover:bg-surface-hover disabled:opacity-50"
        >
          <AppIcon
            name={rebuilding ? 'progress_activity' : 'refresh'}
            size={14}
            className={rebuilding ? 'animate-spin' : ''}
          />
          <span>{rebuilding ? '重建中…' : '重建索引'}</span>
        </button>
      </div>

      <div className="rounded-lg border border-border-subtle bg-surface-subtle px-3 py-2 text-caption text-fg-muted leading-relaxed">
        隐私说明：召回的历史对话摘录及按需读取的执行记录会作为不可信参考上下文发送给当前选择的模型供应商。索引仅保存在应用私有数据目录中，且在索引与返回前会对常见密钥、令牌与内联图片数据进行脱敏。
      </div>

      {error && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-label text-danger">
          {error}
        </div>
      )}
    </div>
  )
}
