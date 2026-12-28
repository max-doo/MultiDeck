/**
 * 画布 AI 节点模型选择器：
 * - 交互结构对齐 AgentModelPicker（搜索 + 分段切换 + 分组列表 + 当前项勾选）；
 * - 仅写回画布节点的 CanvasAiTarget，不触碰全局 Agent 会话模型。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CanvasAiTarget, CanvasTargetOption } from '../../../../../shared/types/canvas'
import { AppIcon } from '../../icons/AppIcon'
import { SearchInput } from '../../ui/FormControls'
import { useAgentSessionStore } from '../../../store/agentSessionStore'
import { useAppStore } from '../../../store/appStore'

type TargetChannel = 'api' | 'web'

/** 网页 AI 平台的原始图标（复用已有平台 logo 资源，未知平台回退通用图标）。 */
export function usePlatformLogo(): (platformId: string) => string | undefined {
  const models = useAppStore((s) => s.models)
  return useMemo(() => {
    const map = new Map(models.map((m) => [m.id, m.logo]))
    return (platformId: string) => map.get(platformId)
  }, [models])
}

interface CanvasModelPickerProps {
  targets: readonly CanvasTargetOption[]
  value: CanvasAiTarget
  onSelect: (target: CanvasAiTarget) => void
  onClose: () => void
}

function isSameTarget(a: CanvasAiTarget, b: CanvasAiTarget): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === 'api' && b.kind === 'api') {
    return a.providerId === b.providerId && a.modelId === b.modelId
  }
  if (a.kind === 'web' && b.kind === 'web') return a.platformId === b.platformId
  return false
}

export function CanvasModelPicker({ targets, value, onSelect, onClose }: CanvasModelPickerProps): JSX.Element {
  const openAgentSettings = useAgentSessionStore((s) => s.openAgentSettings)
  const platformLogo = usePlatformLogo()
  const [channel, setChannel] = useState<TargetChannel>(value.kind)
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true })
  }, [])

  const apiTargets = useMemo(() => targets.filter((t) => t.channel === 'api'), [targets])
  const webTargets = useMemo(() => targets.filter((t) => t.channel === 'web'), [targets])

  const apiGroups = useMemo(() => {
    const q = query.trim().toLowerCase()
    const map = new Map<string, CanvasTargetOption[]>()
    for (const t of apiTargets) {
      const hit =
        !q ||
        t.label.toLowerCase().includes(q) ||
        (t.target.kind === 'api' && `${t.target.providerId}/${t.target.modelId}`.toLowerCase().includes(q))
      if (!hit) continue
      const providerId = t.target.kind === 'api' ? t.target.providerId : 'unknown'
      const list = map.get(providerId) ?? []
      list.push(t)
      map.set(providerId, list)
    }
    return Array.from(map.entries())
  }, [apiTargets, query])

  const filteredWebTargets = useMemo(() => {
    const q = query.trim().toLowerCase()
    return webTargets.filter(
      (t) =>
        !q ||
        t.label.toLowerCase().includes(q) ||
        (t.target.kind === 'web' && t.target.platformId.toLowerCase().includes(q))
    )
  }, [webTargets, query])

  const visibleCount = channel === 'api' ? apiGroups.reduce((sum, [, list]) => sum + list.length, 0) : filteredWebTargets.length

  return (
    <div
      className="flex flex-col w-80 max-w-full text-label bg-surface-solid"
      data-canvas-no-zoom
      data-canvas-no-drag
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="p-3 space-y-2.5 border-b border-border-subtle">
        <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg bg-surface-subtle" role="tablist" aria-label="模型来源">
          {(
            [
              { id: 'api', label: 'API', icon: 'code', count: apiTargets.length },
              { id: 'web', label: '网页', icon: 'public', count: webTargets.length }
            ] as const
          ).map((item) => {
            const active = channel === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setChannel(item.id)}
                className={`h-7 rounded-md text-caption font-medium flex items-center justify-center gap-1.5 transition-colors ${
                  active
                    ? 'bg-surface-solid text-fg-primary shadow-sm'
                    : 'text-fg-muted hover:text-fg-primary'
                }`}
              >
                <AppIcon name={item.icon} size={14} />
                <span>{item.label}</span>
                <span className="text-tiny text-fg-muted tabular-nums">{item.count}</span>
              </button>
            )
          })}
        </div>
        <SearchInput
          inputRef={searchRef}
          value={query}
          onChange={setQuery}
          placeholder={channel === 'api' ? '搜索模型、供应商…' : '搜索网页平台…'}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            if (query) setQuery('')
            else onClose()
          }}
        />
      </div>

      <div className="max-h-[280px] overflow-y-auto p-1.5 space-y-1.5" role="menu">
        {visibleCount === 0 ? (
          <div className="px-3 py-6 text-center space-y-3">
            <div className="text-caption text-fg-muted">
              {query.trim() ? '没有匹配的模型' : channel === 'api' ? '尚未配置可用的 API 模型' : '暂无网页 AI 平台'}
            </div>
            {channel === 'api' && (
              <button
                type="button"
                onClick={() => {
                  onClose()
                  openAgentSettings()
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-surface-subtle border border-border-subtle text-caption text-primary hover:bg-surface-hover"
              >
                <AppIcon name="key" size={14} />
                <span>打开模型供应商设置</span>
              </button>
            )}
          </div>
        ) : channel === 'api' ? (
          apiGroups.map(([providerId, items]) => (
            <div key={providerId} className="space-y-0.5">
              <div className="px-2 pt-1 pb-0.5 flex items-center justify-between text-tiny text-fg-muted font-medium">
                <span className="truncate">{providerId}</span>
                <span className="shrink-0 tabular-nums">{items.length}</span>
              </div>
              {items.map((t) => {
                const selected = isSameTarget(value, t.target)
                return (
                  <button
                    key={`${t.target.kind}:${t.target.kind === 'api' ? `${t.target.providerId}/${t.target.modelId}` : t.label}`}
                    type="button"
                    role="menuitem"
                    disabled={!t.available}
                    title={t.disabledReason || t.note}
                    onClick={() => {
                      onSelect(t.target)
                      onClose()
                    }}
                    className={`w-full px-2 py-2 rounded-lg text-left flex items-center gap-2 transition-colors disabled:opacity-45 ${
                      selected ? 'bg-primary-fill/10 font-medium' : 'hover:bg-surface-hover'
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-label text-fg-primary">{t.label}</span>
                    </span>
                    <span className="text-tiny text-fg-muted shrink-0">
                      {t.disabledReason || (t.supportsVision ? '视觉' : '文本')}
                    </span>
                    {selected && <AppIcon name="check" size={14} className="text-primary shrink-0" />}
                  </button>
                )
              })}
            </div>
          ))
        ) : (
          filteredWebTargets.map((t) => {
            const selected = isSameTarget(value, t.target)
            const logo = t.target.kind === 'web' ? platformLogo(t.target.platformId) : undefined
            return (
              <button
                key={t.target.kind === 'web' ? t.target.platformId : t.label}
                type="button"
                role="menuitem"
                disabled={!t.available}
                title={t.available ? '通过后台网页会话执行，同平台多个任务按顺序运行' : t.disabledReason}
                onClick={() => {
                  onSelect(t.target)
                  onClose()
                }}
                className={`w-full px-2 py-2 rounded-lg text-left flex items-center gap-2 transition-colors disabled:opacity-45 ${
                  selected ? 'bg-primary-fill/10 font-medium' : 'hover:bg-surface-hover'
                }`}
              >
                {logo ? (
                  <img src={logo} alt="" className="w-4 h-4 rounded object-contain shrink-0" draggable={false} />
                ) : (
                  <AppIcon name="public" size={14} className="text-success shrink-0" />
                )}
                <span className="min-w-0 flex-1 truncate text-label text-fg-primary">{t.label}</span>
                <span className="text-tiny text-fg-muted shrink-0">
                  {!t.available ? (t.disabledReason || '未登录') : t.signedIn === true ? '已登录' : '网页'}
                </span>
                {selected && <AppIcon name="check" size={14} className="text-primary shrink-0" />}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
