import { useEffect, useMemo, useState } from 'react'
import CustomDropdown from '../../CustomDropdown'
import { AppIcon } from '../../icons/AppIcon'
import { useAppStore } from '../../../store/appStore'
import { WEB_SEARCH_SUPPORTED_PLATFORM_IDS } from '../../../../../shared/utils/webSearchPlatform'

const SUPPORTED_SET = new Set<string>(WEB_SEARCH_SUPPORTED_PLATFORM_IDS)

const BUTTON_CLASS =
  'flex h-9 w-full items-center justify-between gap-2 rounded-lg border border-border-subtle bg-surface-subtle px-3 text-label text-fg-primary transition-colors hover:border-primary/40 hover:bg-surface-solid focus:border-primary focus:bg-surface-solid focus:outline-none disabled:cursor-not-allowed disabled:opacity-50'

export function AgentWebSearchSettings(): JSX.Element {
  const models = useAppStore((s) => s.models)
  const [platform, setPlatform] = useState('auto')
  const [authMap, setAuthMap] = useState<Record<string, { signedIn?: boolean }>>({})
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      const res = await window.api.agentGetWebSearchPlatform()
      if (cancelled) return
      if (res.success && res.data) setPlatform(res.data.platform)
      else setError(res.error || '无法读取联网搜索平台设置')
      setLoaded(true)
      const authRes = await window.api.getPlatformAuthStates().catch(() => null)
      if (!cancelled && authRes?.success && authRes.data) {
        setAuthMap(authRes.data)
      }
    }
    void load().catch(() => {
      if (!cancelled) {
        setError('无法读取联网搜索平台设置')
        setLoaded(true)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  const platformMeta = useMemo(() => {
    const map = new Map<string, { name: string; logo?: string }>()
    for (const model of models) map.set(model.id, { name: model.name, logo: model.logo })
    return map
  }, [models])

  const orderedIds = useMemo(() => {
    const knownOrder = models.map((m) => m.id).filter((id) => SUPPORTED_SET.has(id))
    const seen = new Set(knownOrder)
    const extras = Object.keys(authMap).filter((id) => !seen.has(id) && SUPPORTED_SET.has(id))
    return [...knownOrder, ...extras]
  }, [models, authMap])

  const selectedLabel =
    platform === 'auto'
      ? '自动（默认）'
      : platform === 'builtin'
        ? '内置网页搜索'
        : platformMeta.get(platform)?.name ?? platform

  const handleSelect = async (next: string): Promise<void> => {
    const previous = platform
    setPlatform(next)
    setSaving(true)
    setError(null)
    try {
      const res = await window.api.agentSetWebSearchPlatform(next)
      if (res.success && res.data) setPlatform(res.data.platform)
      else {
        setPlatform(previous)
        setError(res.error || '无法保存联网搜索平台设置')
      }
    } catch {
      setPlatform(previous)
      setError('无法保存联网搜索平台设置')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-body font-medium text-fg-primary">联网搜索平台</div>
          <div className="mt-0.5 text-caption text-fg-muted">
            {platform === 'builtin'
              ? '不经 AI 平台综合，直接返回搜索结果链接'
              : '不可用时自动切换其他已登录平台'}
          </div>
        </div>
        <div className="w-56 shrink-0">
          <CustomDropdown
            value={platform}
            onChange={(value) => void handleSelect(value)}
            disabled={!loaded || saving}
            dropdownWidth="w-64 right-0"
            buttonClassName={BUTTON_CLASS}
            options={[
              { value: 'auto', label: '自动（默认）' },
              { value: 'builtin', label: '内置网页搜索' },
              ...orderedIds.map((id) => ({
                value: id,
                label: platformMeta.get(id)?.name ?? id,
                logo: platformMeta.get(id)?.logo,
                signedIn: authMap[id]?.signedIn
              }))
            ]}
            renderButton={() => (
              <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
                {platform === 'builtin' && (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-fg-muted">
                    <AppIcon name="public" size={14} />
                  </span>
                )}
                {platform !== 'auto' && platform !== 'builtin' && platformMeta.get(platform)?.logo && (
                  <img
                    src={platformMeta.get(platform)!.logo}
                    alt=""
                    className="h-4 w-4 shrink-0 rounded-xs object-contain"
                  />
                )}
                <span className="min-w-0 flex-1 truncate">{selectedLabel}</span>
              </span>
            )}
            renderOption={(option, isSelected, onSelect) => (
              <button
                key={option.value}
                type="button"
                onClick={onSelect}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-label transition-colors hover:bg-surface-hover"
              >
                {option.value === 'auto' || option.value === 'builtin' ? (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-fg-muted">
                    <AppIcon name={option.value === 'auto' ? 'auto_awesome' : 'public'} size={14} />
                  </span>
                ) : option.logo ? (
                  <img src={option.logo} alt="" className="h-4 w-4 shrink-0 rounded-xs object-contain" />
                ) : (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-fg-muted">
                    <AppIcon name="public" size={14} />
                  </span>
                )}
                <span className={`min-w-0 flex-1 truncate ${isSelected ? 'text-primary' : 'text-fg-primary'}`}>
                  {option.label}
                </span>
                {option.value !== 'auto' && option.value !== 'builtin' && (
                  <span
                    className={`shrink-0 text-caption ${
                      option.signedIn === true
                        ? 'text-success'
                        : option.signedIn === false
                          ? 'text-fg-muted'
                          : 'text-fg-subtle'
                    }`}
                  >
                    {option.signedIn === true ? '已登录' : option.signedIn === false ? '未登录' : ''}
                  </span>
                )}
                <span className="flex w-3.5 shrink-0 items-center justify-center text-primary">
                  {isSelected && <AppIcon name="check" size={14} />}
                </span>
              </button>
            )}
          />
        </div>
      </div>
      {error && (
        <div className="mt-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-label text-danger">
          {error}
        </div>
      )}
    </div>
  )
}
