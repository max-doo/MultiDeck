import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  AuthFieldSpec,
  PluginAuthEvent,
  PluginCredentialInput,
  PluginTestConnectionInput,
  PluginTestConnectionResult,
  PluginView
} from '../../../../../../shared/types/plugin'
import { AppIcon } from '../../../icons/AppIcon'
import { Button, WORKBENCH_COMPACT_INPUT_CLASS } from '../../../ui/FormControls'
import Modal, { ModalFooter, ModalHeader } from '../../../ui/Modal'
import {
  getAuthSpecs,
  getDefaultAuthMode,
  getPluginServerEntries,
  PluginBrandIcon
} from './pluginUi'

const INPUT_CLASS = `${WORKBENCH_COMPACT_INPUT_CLASS} text-label`

interface OAuthState {
  running: boolean
  authUrl?: string
  callbackUrl: string
  submitting?: boolean
  callbackSubmitted?: boolean
  message?: string
  error?: string
}

type CliStep = 'install' | 'init' | 'login' | 'status' | 'done'

interface PluginSetupModalProps {
  plugin: PluginView
  busy?: boolean
  onClose: () => void
  onChanged: (plugin?: PluginView) => void | Promise<void>
  onCompleted: () => void | Promise<void>
}

const CLI_GRID_CLASS_BY_COUNT: Record<number, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4'
}

function cliStepsFor(plugin: PluginView): Array<{ id: Exclude<CliStep, 'done'>; label: string }> {
  const runtime = plugin.manifest.cliRuntime
  const steps: Array<{ id: Exclude<CliStep, 'done'>; label: string }> = [
    { id: 'install', label: '安装 CLI' }
  ]
  if (!runtime) return steps
  if (runtime.initCmd?.length) steps.push({ id: 'init', label: '初始化应用' })
  if (runtime.loginCmd?.length) steps.push({ id: 'login', label: '浏览器授权' })
  if (runtime.statusCmd?.length) steps.push({ id: 'status', label: '验证登录态' })
  return steps
}

function cliNeedsLogin(plugin: PluginView): boolean {
  const runtime = plugin.manifest.cliRuntime
  return Boolean(runtime && (runtime.statusCmd?.length || runtime.initCmd?.length || runtime.loginCmd?.length))
}

function initialCliStep(plugin: PluginView): CliStep {
  const state = plugin.cliState
  const runtime = plugin.manifest.cliRuntime
  if (!state?.installed) return 'install'
  if (!cliNeedsLogin(plugin)) return 'done'
  if (runtime?.initCmd?.length && !state.configured) return 'init'
  if (runtime?.loginCmd?.length && !state.loggedIn) return 'login'
  if (runtime?.statusCmd?.length && !state.loggedIn) return 'status'
  return 'done'
}

function nextCliStep(plugin: PluginView, completed: Exclude<CliStep, 'done'>): CliStep {
  const steps = cliStepsFor(plugin)
  const index = steps.findIndex((step) => step.id === completed)
  if (index < 0 || index + 1 >= steps.length) return 'done'
  return steps[index + 1].id
}

function fieldInputValue(
  values: Record<string, string | undefined>,
  key: string
): string {
  return values[key] ?? ''
}

export function PluginSetupModal({
  plugin,
  busy = false,
  onClose,
  onChanged,
  onCompleted
}: PluginSetupModalProps): JSX.Element {
  const authSpecs = useMemo(() => getAuthSpecs(plugin.manifest), [plugin.manifest])
  const serverEntries = useMemo(() => getPluginServerEntries(plugin), [plugin])
  const [authMode, setAuthMode] = useState(() => getDefaultAuthMode(plugin))
  const [valuesByServer, setValuesByServer] = useState<Record<string, Record<string, string | undefined>>>({})
  const [selectedServers, setSelectedServers] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      serverEntries.map((entry) => [entry.serverName, serverEntries.length === 1 || entry.configured])
    )
  )
  const [draftUrls, setDraftUrls] = useState<Record<string, string>>({})
  const [revealedFields, setRevealedFields] = useState<Record<string, boolean>>({})
  const [testResults, setTestResults] = useState<Record<string, PluginTestConnectionResult | undefined>>({})
  const [oauthStates, setOauthStates] = useState<Record<string, OAuthState>>(() =>
    Object.fromEntries(serverEntries.map((entry) => [entry.serverName, { running: false, callbackUrl: '' }]))
  )
  const [cliStep, setCliStep] = useState<CliStep>(() => initialCliStep(plugin))
  const [cliPhase, setCliPhase] = useState<'idle' | 'running' | 'cancelling' | 'finishing'>('idle')
  const cliRequest = useRef<symbol | null>(null)
  const cliRunning = cliPhase !== 'idle'
  const [cliMessage, setCliMessage] = useState('')
  const [cliError, setCliError] = useState('')
  const [cliProgress, setCliProgress] = useState<number | undefined>()
  const [cliAuthUrl, setCliAuthUrl] = useState('')
  const [working, setWorking] = useState(false)
  const [actionError, setActionError] = useState('')

  const authSpec = authSpecs.find((spec) => spec.modeId === authMode) ?? plugin.manifest.auth
  const modalBusy =
    busy ||
    working ||
    cliRunning ||
    Object.values(oauthStates).some((state) => state.running)

  const openAuthUrl = (url: string | undefined): void => {
    if (!url) return
    void window.api.openExternal(url).catch(() => undefined)
  }

  useEffect(() => {
    return window.api.onPluginAuthEvent((event: PluginAuthEvent) => {
      if (event.pluginId !== plugin.manifest.id) return
      if (event.channel === 'cli') {
        // 进程结束后主进程仍要同步技能、检查登录态。仅原始 IPC 回执可以解锁向导。
        if (!cliRequest.current) return
        if (event.phase === 'started') {
          setCliError('')
          setCliMessage(event.message ?? '')
        } else if (event.phase === 'progress') {
          setCliMessage(event.message ?? '')
          setCliProgress(event.progressPercent)
        } else if (event.phase === 'auth_url') {
          setCliAuthUrl(event.authUrl ?? '')
          setCliMessage(event.message ?? '')
        } else if (event.phase === 'output') {
          setCliMessage(event.message ?? '')
        } else if (event.phase === 'completed' || event.phase === 'cancelled' || event.phase === 'error') {
          setCliPhase('finishing')
          setCliProgress(undefined)
          setCliMessage('')
          setCliAuthUrl('')
        }
        return
      }

      const serverName = event.serverName ?? serverEntries[0]?.serverName
      if (!serverName) return
      setOauthStates((previous) => {
        const current = previous[serverName] ?? { running: false, callbackUrl: '' }
        if (event.phase === 'started') {
          return {
            ...previous,
            [serverName]: {
              ...current,
              running: true,
              submitting: false,
              callbackSubmitted: false,
              error: undefined,
              message: event.message
            }
          }
        }
        if (event.phase === 'progress') {
          return { ...previous, [serverName]: { ...current, running: true, message: event.message } }
        }
        if (event.phase === 'auth_url') {
          return {
            ...previous,
            [serverName]: { ...current, running: true, authUrl: event.authUrl, message: event.message }
          }
        }
        if (event.phase === 'completed') {
          return {
            ...previous,
            [serverName]: {
              ...current,
              running: false,
              submitting: false,
              callbackSubmitted: false,
              error: undefined,
              message: event.message ?? '授权完成'
            }
          }
        }
        if (event.phase === 'cancelled') {
          return {
            ...previous,
            [serverName]: { ...current, running: false, submitting: false, callbackSubmitted: false, message: '已取消' }
          }
        }
        if (event.phase === 'error') {
          return {
            ...previous,
            [serverName]: {
              ...current,
              running: false,
              submitting: false,
              callbackSubmitted: false,
              error: event.message ?? '授权失败'
            }
          }
        }
        return previous
      })
      if (event.phase === 'completed') {
        void (async () => {
          await onChanged()
          if (serverEntries.length === 1) await onCompleted()
        })()
      }
    })
  }, [plugin.manifest.id, serverEntries, onChanged, onCompleted])

  const patchValues = (
    serverName: string,
    key: string,
    value: string | undefined
  ): void => {
    setValuesByServer((previous) => ({
      ...previous,
      [serverName]: { ...(previous[serverName] ?? {}), [key]: value }
    }))
  }

  const buildTestInput = (serverName: string): PluginTestConnectionInput => {
    const values = valuesByServer[serverName] ?? {}
    const draftUrl = draftUrls[serverName]?.trim()
    return {
      id: plugin.manifest.id,
      serverName,
      authMode,
      ...(draftUrl ? { draftUrl } : {}),
      ...(Object.keys(values).length > 0 ? { values } : {})
    }
  }

  const testServer = async (serverName: string): Promise<void> => {
    setWorking(true)
    setActionError('')
    try {
      const response = await window.api.pluginTestConnection(buildTestInput(serverName))
      if (response.success && response.data) {
        setTestResults((previous) => ({ ...previous, [serverName]: response.data }))
      } else {
        setTestResults((previous) => ({
          ...previous,
          [serverName]: { ok: false, error: response.error || '测试失败' }
        }))
      }
    } catch (error) {
      setTestResults((previous) => ({
        ...previous,
        [serverName]: { ok: false, error: error instanceof Error ? error.message : '测试失败' }
      }))
    } finally {
      setWorking(false)
    }
  }

  const testAllServers = async (): Promise<void> => {
    for (const entry of serverEntries) {
      await testServer(entry.serverName)
    }
  }

  const saveCredential = async (): Promise<void> => {
    setWorking(true)
    setActionError('')
    try {
      let latest: PluginView | undefined
      if (authSpec.kind === 'api-key') {
        for (const entry of serverEntries) {
          const values = valuesByServer[entry.serverName] ?? {}
          const input: PluginCredentialInput = {
            id: plugin.manifest.id,
            serverName: entry.serverName,
            authMode,
            ...(Object.keys(values).length > 0 ? { values } : {})
          }
          const response = await window.api.pluginSetCredential(input)
          if (!response.success) {
            setActionError(response.error || '保存失败')
            return
          }
          latest = response.data?.plugin
        }
      } else if (authSpec.kind === 'paste-url') {
        const targets = serverEntries.filter((entry) => {
          if (selectedServers[entry.serverName] === false) return false
          return Boolean(draftUrls[entry.serverName]?.trim()) || entry.configured
        })
        if (targets.length === 0) {
          setActionError('请至少填写一个接入链接')
          return
        }
        for (const entry of targets) {
          const draftUrl = draftUrls[entry.serverName]?.trim()
          if (!draftUrl && !entry.configured) continue
          const input: PluginCredentialInput = {
            id: plugin.manifest.id,
            serverName: entry.serverName,
            authMode,
            ...(draftUrl ? { draftUrl } : {})
          }
          const response = await window.api.pluginSetCredential(input)
          if (!response.success) {
            setActionError(response.error || '保存失败')
            return
          }
          latest = response.data?.plugin
        }
      }
      await onChanged(latest)
      await onCompleted()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '保存失败')
    } finally {
      setWorking(false)
    }
  }

  const startOAuth = async (serverName: string): Promise<void> => {
    setActionError('')
    setOauthStates((previous) => ({
      ...previous,
      [serverName]: {
        ...(previous[serverName] ?? { callbackUrl: '' }),
        running: true,
        submitting: false,
        callbackSubmitted: false,
        error: undefined,
        message: '正在打开授权页面…'
      }
    }))
    try {
      const response = await window.api.pluginStartOAuth({ id: plugin.manifest.id, serverName })
      if (!response.success) {
        setOauthStates((previous) => ({
          ...previous,
          [serverName]: {
            ...(previous[serverName] ?? { callbackUrl: '' }),
            running: false,
            error: response.error || '无法开始授权'
          }
        }))
      }
    } catch (error) {
      setOauthStates((previous) => ({
        ...previous,
        [serverName]: {
          ...(previous[serverName] ?? { callbackUrl: '' }),
          running: false,
          error: error instanceof Error ? error.message : '无法开始授权'
        }
      }))
    }
  }

  const cancelOAuth = async (serverName: string): Promise<void> => {
    try {
      const response = await window.api.pluginCancelOAuth({ id: plugin.manifest.id, serverName })
      if (!response.success) setActionError(response.error || '取消授权失败')
    } finally {
      setOauthStates((previous) => ({
        ...previous,
        [serverName]: {
          ...(previous[serverName] ?? { callbackUrl: '' }),
          running: false,
          submitting: false,
          callbackSubmitted: false,
          message: '已取消'
        }
      }))
    }
  }

  const submitOAuthRedirect = async (serverName: string): Promise<void> => {
    const current = oauthStates[serverName]
    const url = current?.callbackUrl.trim()
    if (!url || current?.submitting || current?.callbackSubmitted) return
    setActionError('')
    setOauthStates((previous) => ({
      ...previous,
      [serverName]: {
        ...(previous[serverName] ?? { running: true, callbackUrl: '' }),
        submitting: true,
        error: undefined
      }
    }))
    try {
      const response = await window.api.pluginSubmitOAuthRedirect({
        id: plugin.manifest.id,
        serverName,
        url
      })
      if (!response.success) {
        setOauthStates((previous) => ({
          ...previous,
          [serverName]: {
            ...(previous[serverName] ?? { running: true, callbackUrl: '' }),
            submitting: false,
            error: response.error || '回调链接无效'
          }
        }))
      } else {
        setOauthStates((previous) => ({
          ...previous,
          [serverName]: {
            ...(previous[serverName] ?? { running: true, callbackUrl: '' }),
            callbackUrl: '',
            submitting: false,
            callbackSubmitted: true,
            message: '回调已提交，正在完成登录…'
          }
        }))
      }
    } catch (error) {
      setOauthStates((previous) => ({
        ...previous,
        [serverName]: {
          ...(previous[serverName] ?? { running: true, callbackUrl: '' }),
          submitting: false,
          error: error instanceof Error ? error.message : '回调提交失败'
        }
      }))
    }
  }

  const runCliAction = async (action: 'install' | 'init' | 'login' | 'status' | 'logout'): Promise<void> => {
    if (cliRequest.current) return
    cliRequest.current = Symbol(action)
    setCliPhase('running')
    setCliError('')
    setCliMessage('')
    setCliAuthUrl('')
    setCliProgress(undefined)
    try {
      const response = await window.api.pluginCliAction({ id: plugin.manifest.id, action })
      setCliPhase('finishing')
      setCliMessage('')
      setCliError('')
      if (!response.success) {
        if (response.error === '操作已取消') setCliMessage('已取消')
        else setCliError(response.error || 'CLI 操作失败')
        return
      }
      await onChanged()
      setCliMessage('操作完成')
      if (action === 'logout') {
        const runtime = plugin.manifest.cliRuntime
        setCliStep(runtime?.loginCmd?.length ? 'login' : 'done')
      } else if (action === 'install') {
        const nextState = response.data?.state as { loggedIn?: boolean } | undefined
        setCliStep(nextState?.loggedIn ? 'done' : nextCliStep(plugin, action))
      } else {
        setCliStep(nextCliStep(plugin, action))
      }
    } catch (error) {
      setCliMessage('')
      setCliError(error instanceof Error ? error.message : 'CLI 操作失败')
    } finally {
      cliRequest.current = null
      setCliProgress(undefined)
      setCliAuthUrl('')
      setCliPhase('idle')
    }
  }

  const cancelCliAction = async (): Promise<void> => {
    const request = cliRequest.current
    if (!request || cliPhase !== 'running') return
    setCliPhase('cancelling')
    setCliError('')
    try {
      const response = await window.api.pluginCancelCliAction(plugin.manifest.id)
      if (!response.success) throw new Error(response.error || '取消操作失败')
    } catch (error) {
      if (cliRequest.current !== request) return
      setCliError(error instanceof Error ? error.message : '取消操作失败')
      setCliPhase((phase) => phase === 'cancelling' ? 'running' : phase)
    }
  }

  const renderModeSwitch = (): JSX.Element | null => {
    if (authSpecs.length <= 1) return null
    return (
      <div className="flex flex-wrap items-center gap-1 rounded-lg bg-surface-subtle p-0.5">
        {authSpecs.map((spec) => (
          <button
            key={spec.modeId}
            type="button"
            onClick={() => {
              setAuthMode(spec.modeId)
              setActionError('')
            }}
            disabled={modalBusy}
            className={`rounded-md px-2.5 py-1 text-caption transition-colors disabled:opacity-50 ${
              authMode === spec.modeId
                ? 'bg-surface-elevated font-medium text-fg-primary shadow-sm'
                : 'text-fg-muted hover:text-fg-primary'
            }`}
          >
            {spec.label || (spec.kind === 'oauth' ? '登录账号' : spec.kind === 'api-key' ? '填写 API Key' : '免密钥')}
          </button>
        ))}
      </div>
    )
  }

  const renderField = (serverName: string, field: AuthFieldSpec): JSX.Element => {
    const values = valuesByServer[serverName] ?? {}
    const value = fieldInputValue(values, field.key)
    const revealKey = `${serverName}:${field.key}`
    const revealed = revealedFields[revealKey] === true
    const entry = serverEntries.find((item) => item.serverName === serverName)
    const configured = authSpec.kind === 'api-key'
      ? entry?.configuredFields?.includes(field.key) ??
        (entry?.configured === true && plugin.activeAuthMode === authMode)
      : entry?.configured ?? false
    return (
      <div key={field.key} className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label className="text-caption font-medium text-fg-muted" htmlFor={`plugin-field-${revealKey}`}>
            {field.label}
            {field.optional && <span className="ml-1 text-fg-subtle">可选</span>}
          </label>
          <div className="flex items-center gap-1">
            {field.helpUrl && (
              <button
                type="button"
                onClick={() => void window.api.openExternal(field.helpUrl ?? '').catch(() => undefined)}
                className="inline-flex items-center gap-1 text-caption text-fg-muted transition-colors hover:text-primary"
              >
                <span>获取</span>
                <AppIcon name="open_in_new" size={12} />
              </button>
            )}
            {(configured || values[field.key] !== undefined) && (
              <button
                type="button"
                onClick={() => patchValues(serverName, field.key, '')}
                disabled={modalBusy}
                className="text-caption text-fg-muted transition-colors hover:text-danger disabled:opacity-40"
              >
                清除
              </button>
            )}
          </div>
        </div>
        <div className="relative">
          <input
            id={`plugin-field-${revealKey}`}
            type={field.secret !== false && !revealed ? 'password' : 'text'}
            value={value}
            onChange={(event) => patchValues(serverName, field.key, event.target.value)}
            disabled={modalBusy}
            autoComplete="off"
            placeholder={
              configured && values[field.key] === undefined
                ? '已配置，留空保持不变'
                : field.placeholder || '输入密钥'
            }
            className={`w-full font-mono ${INPUT_CLASS} ${field.secret !== false ? 'pr-10' : ''}`}
          />
          {field.secret !== false && (
            <button
              type="button"
              onClick={() =>
                setRevealedFields((previous) => ({ ...previous, [revealKey]: !revealed }))
              }
              aria-label={revealed ? '隐藏密钥' : '显示密钥'}
              className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-primary"
            >
              <AppIcon name={revealed ? 'visibility_off' : 'visibility'} size={16} />
            </button>
          )}
        </div>
      </div>
    )
  }

  const renderTestResult = (serverName: string): JSX.Element | null => {
    const result = testResults[serverName]
    if (!result) return null
    if (result.ok) {
      return (
        <div className="flex items-center gap-1.5 text-caption text-success">
          <AppIcon name="check_circle" size={14} />
          <span>
            连接成功{result.toolCount !== undefined ? ` · ${result.toolCount} 个工具` : ''}
          </span>
        </div>
      )
    }
    return (
      <div className="flex items-start gap-1.5 text-caption text-danger">
        <AppIcon name="error" size={14} className="mt-px" />
        <span>{result.needsAuth ? result.error || '需要完成授权' : result.error || '连接失败'}</span>
      </div>
    )
  }

  const renderApiKey = (): JSX.Element => {
    const fields = authSpec.kind === 'api-key' ? authSpec.fields : []
    return (
      <div className="space-y-4">
        {authSpec.kind === 'api-key' && authSpec.optionalCredentials && (
          <div className="rounded-lg border border-border-subtle bg-surface-subtle px-3 py-2 text-caption text-fg-muted">
            留空可使用免密钥额度；填写 API Key 可解锁完整能力。
          </div>
        )}
        {serverEntries.map((entry) => (
          <div key={entry.serverName} className="space-y-3 rounded-lg border border-border-subtle bg-surface-panel p-3">
            {serverEntries.length > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-label font-medium text-fg-primary">{entry.label}</span>
                {!entry.configured && (
                  <span className="rounded bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">待配置</span>
                )}
              </div>
            )}
            {fields.map((field) => renderField(entry.serverName, field))}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void testServer(entry.serverName)}
                disabled={modalBusy}
              >
                测试连接
              </Button>
              {renderTestResult(entry.serverName)}
            </div>
          </div>
        ))}
      </div>
    )
  }

  const renderPasteUrl = (): JSX.Element => (
    <div className="space-y-4">
      <div className="rounded-lg border border-border-subtle bg-surface-subtle px-3 py-2 text-caption text-fg-muted">
        {authSpec.kind === 'paste-url' && authSpec.hint
          ? authSpec.hint
          : '可只配置需要使用的子能力。'}
        {authSpec.kind === 'paste-url' && authSpec.expiresInDays
          ? ` 接入链接有效期约 ${authSpec.expiresInDays} 天。`
          : ''}
      </div>
      {serverEntries.map((entry) => {
        const selected = selectedServers[entry.serverName] !== false
        const url = draftUrls[entry.serverName] ?? ''
        return (
          <div key={entry.serverName} className="space-y-2 rounded-lg border border-border-subtle bg-surface-panel p-3">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-label font-medium text-fg-primary">
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={modalBusy}
                  onChange={(event) =>
                    setSelectedServers((previous) => ({
                      ...previous,
                      [entry.serverName]: event.target.checked
                    }))
                  }
                  className="rounded accent-primary"
                />
                <span>{entry.label}</span>
              </label>
              {authSpec.kind === 'paste-url' && authSpec.helpUrl && (
                <button
                  type="button"
                  onClick={() => void window.api.openExternal(authSpec.helpUrl ?? '').catch(() => undefined)}
                  className="inline-flex items-center gap-1 text-caption text-fg-muted transition-colors hover:text-primary"
                >
                  <span>去生成接入链接</span>
                  <AppIcon name="open_in_new" size={12} />
                </button>
              )}
            </div>
            {selected && (
              <>
                <input
                  type="text"
                  value={url}
                  onChange={(event) =>
                    setDraftUrls((previous) => ({
                      ...previous,
                      [entry.serverName]: event.target.value
                    }))
                  }
                  disabled={modalBusy}
                  placeholder={entry.configured ? '留空保持不变' : '粘贴接入链接'}
                  className={`w-full font-mono ${INPUT_CLASS}`}
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void testServer(entry.serverName)}
                    disabled={modalBusy}
                  >
                    测试连接
                  </Button>
                  {renderTestResult(entry.serverName)}
                </div>
              </>
            )}
          </div>
        )
      })}
    </div>
  )

  const renderOAuth = (): JSX.Element => (
    <div className="space-y-4">
      <div className="text-caption text-fg-muted">
        授权会在系统浏览器完成，凭证保存在本机。若无法自动回调，可粘贴浏览器地址栏中的完整回调链接。
      </div>
      {serverEntries.map((entry) => {
        const state = oauthStates[entry.serverName] ?? { running: false, callbackUrl: '' }
        return (
          <div key={entry.serverName} className="space-y-3 rounded-lg border border-border-subtle bg-surface-panel p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-label font-medium text-fg-primary">{entry.label}</span>
                {entry.authExpired && (
                  <span className="rounded-full bg-danger/10 px-1.5 py-0.5 text-tiny font-semibold text-danger">
                    授权已到期
                  </span>
                )}
                {entry.authorized && !entry.authExpired && (
                  <span className="rounded-full bg-success/10 px-1.5 py-0.5 text-tiny font-semibold text-success">
                    已授权
                  </span>
                )}
              </div>
              {state.running ? (
                <Button variant="secondary" size="sm" onClick={() => void cancelOAuth(entry.serverName)}>
                  取消
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={() => void startOAuth(entry.serverName)} disabled={modalBusy}>
                  打开浏览器授权
                </Button>
              )}
            </div>
            {state.message && <div className="text-caption text-fg-muted">{state.message}</div>}
            {state.error && (
              <div className="flex items-start gap-1.5 text-caption text-danger">
                <AppIcon name="error" size={14} className="mt-px" />
                <span>{state.error}</span>
              </div>
            )}
            {state.authUrl && (
              <button
                type="button"
                onClick={() => openAuthUrl(state.authUrl)}
                className="inline-flex items-center gap-1 text-caption text-primary transition-colors hover:opacity-80"
              >
                <span>重新打开授权页</span>
                <AppIcon name="open_in_new" size={12} />
              </button>
            )}
            <div className="space-y-1.5">
              <div className="text-caption font-medium text-fg-muted">粘贴回调链接</div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={state.callbackUrl}
                  onChange={(event) =>
                    setOauthStates((previous) => ({
                      ...previous,
                      [entry.serverName]: {
                        ...(previous[entry.serverName] ?? { running: false, callbackUrl: '' }),
                        callbackUrl: event.target.value
                      }
                    }))
                  }
                  disabled={busy || working || state.submitting || state.callbackSubmitted}
                  placeholder="http://127.0.0.1:..."
                  className={`min-w-0 flex-1 font-mono ${INPUT_CLASS}`}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void submitOAuthRedirect(entry.serverName)}
                  disabled={
                    busy ||
                    working ||
                    !state.callbackUrl.trim() ||
                    state.submitting ||
                    state.callbackSubmitted
                  }
                >
                  {state.submitting ? '提交中…' : state.callbackSubmitted ? '已提交' : '提交'}
                </Button>
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )

  const renderCli = (): JSX.Element => {
    const runtime = plugin.manifest.cliRuntime
    const steps = cliStepsFor(plugin)
    const needsLogin = cliNeedsLogin(plugin)
    const hasInit = Boolean(runtime?.initCmd?.length)
    const binaryName = runtime?.binaryName || 'CLI'
    const gridClass = CLI_GRID_CLASS_BY_COUNT[steps.length] ?? 'grid-cols-3'
    const currentIndex = cliStep === 'done' ? steps.length : steps.findIndex((step) => step.id === cliStep)
    const activeStep = cliStep === 'done' ? null : cliStep
    const bypassWarning =
      runtime?.bypassWarning ||
      `bypass 模式下，Shell 通道中的 ${binaryName} 会被自动放行；高风险操作不会再次确认。`
    const setupHint =
      runtime?.setupHint ||
      (hasInit ? `首次初始化需在${plugin.manifest.vendor}开放平台创建个人应用；本机已安装的 ${binaryName} 会自动复用。` : '')
    const updateAvailable = Boolean(plugin.cliState?.installed && plugin.cliState?.updateAvailable && plugin.cliState?.latestVersion)
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-lg border border-border-subtle bg-surface-panel p-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface-subtle text-fg-primary">
            <PluginBrandIcon icon={plugin.manifest.icon} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-label font-medium text-fg-primary">
              {binaryName}
              {runtime?.pinnedVersion ? ` ${runtime.pinnedVersion}` : ''}
            </div>
            <div className="text-caption text-fg-muted">
              {plugin.cliState?.installed
                ? `${plugin.cliState.source === 'managed' ? '受管安装' : '复用本机安装'}${plugin.cliState.version ? ` · ${plugin.cliState.version}` : ''}`
                : '尚未安装'}
            </div>
          </div>
          {updateAvailable && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void runCliAction('install')}
              disabled={modalBusy}
            >
              更新至 {plugin.cliState?.latestVersion}
            </Button>
          )}
        </div>
        {needsLogin && (
          <div className={`grid ${gridClass} gap-2`}>
            {steps.map((step, index) => {
              const complete = index < currentIndex
              const active = step.id === activeStep
              return (
                <div
                  key={step.id}
                  className={`rounded-lg border px-2 py-2 text-center ${
                    active
                      ? 'border-primary/40 bg-primary-fill/10 text-primary'
                      : complete
                        ? 'border-success/30 bg-success/10 text-success'
                        : 'border-border-subtle bg-surface-subtle text-fg-muted'
                  }`}
                >
                  <div className="flex items-center justify-center gap-1 text-tiny font-semibold">
                    {complete ? <AppIcon name="check" size={12} /> : <span>{index + 1}</span>}
                  </div>
                  <div className="mt-1 text-caption">{step.label}</div>
                </div>
              )
            })}
          </div>
        )}
        <div className="rounded-lg border border-warning/30 bg-warning-tint/10 px-3 py-2 text-caption text-warning">
          {bypassWarning}
        </div>
        {setupHint && (
          <div className="text-caption text-fg-muted">
            {setupHint}
          </div>
        )}
        {cliMessage && <div className="text-caption text-fg-muted">{cliMessage}</div>}
        {cliProgress !== undefined && (
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-active">
            <div className="h-full rounded-full bg-primary-fill" style={{ width: `${Math.max(0, Math.min(100, cliProgress))}%` }} />
          </div>
        )}
        {cliError && (
          <div className="flex items-start gap-1.5 text-caption text-danger">
            <AppIcon name="error" size={14} className="mt-px" />
            <span>{cliError}</span>
          </div>
        )}
        {cliAuthUrl && (
          <button
            type="button"
            onClick={() => openAuthUrl(cliAuthUrl)}
            className="inline-flex items-center gap-1 text-caption text-primary transition-colors hover:opacity-80"
          >
            <span>重新打开授权页</span>
            <AppIcon name="open_in_new" size={12} />
          </button>
        )}
      </div>
    )
  }

  const renderNone = (): JSX.Element => (
    <div className="space-y-4">
      <div className="rounded-lg border border-border-subtle bg-surface-subtle px-3 py-2 text-caption text-fg-muted">
        无需密钥即可使用，也可以切换为账号或 API Key 模式。
      </div>
      {serverEntries.map((entry) => (
        <div key={entry.serverName} className="flex flex-wrap items-center gap-2 rounded-lg border border-border-subtle bg-surface-panel p-3">
          <span className="text-label font-medium text-fg-primary">{entry.label}</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void testServer(entry.serverName)}
            disabled={modalBusy}
          >
            测试连接
          </Button>
          {renderTestResult(entry.serverName)}
        </div>
      ))}
    </div>
  )

  const renderBody = (): JSX.Element => {
    if (plugin.manifest.carrier === 'cli' && plugin.manifest.cliRuntime) return renderCli()
    if (authSpec.kind === 'api-key') return renderApiKey()
    if (authSpec.kind === 'paste-url') return renderPasteUrl()
    if (authSpec.kind === 'oauth') return renderOAuth()
    if (authSpec.kind === 'cli-interactive') return renderCli()
    return renderNone()
  }

  const renderFooter = (): JSX.Element => {
    const isCredentialForm = authSpec.kind === 'api-key' || authSpec.kind === 'paste-url'
    if (plugin.manifest.carrier === 'cli' && plugin.manifest.cliRuntime) {
      const runtime = plugin.manifest.cliRuntime
      const needsLogin = cliNeedsLogin(plugin)
      return (
        <ModalFooter>
          {needsLogin && plugin.cliState?.loggedIn && (
            <Button
              variant="ghost"
              size="sm"
              className="mr-auto"
              onClick={() => void runCliAction('logout')}
              disabled={modalBusy}
            >
              退出登录
            </Button>
          )}
          {cliRunning ? (
            <Button variant="secondary" size="sm" disabled={cliPhase !== 'running'} onClick={() => void cancelCliAction()}>
              {cliPhase === 'finishing' ? '更新状态…' : cliPhase === 'cancelling' ? '取消中…' : '取消操作'}
            </Button>
          ) : (
            <>
              <Button variant="secondary" size="sm" onClick={() => void onClose()} disabled={modalBusy}>
                关闭
              </Button>
              {cliStep === 'done' ? (
                <Button variant="primary" size="sm" onClick={() => void onCompleted()} disabled={modalBusy}>
                  完成
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={() => void runCliAction(cliStep)} disabled={modalBusy}>
                  {cliStep === 'install'
                    ? '下载并安装'
                    : cliStep === 'init'
                      ? '初始化应用'
                      : cliStep === 'login'
                        ? runtime.loginLabel || '打开浏览器授权'
                        : '验证登录态'}
                </Button>
              )}
            </>
          )}
        </ModalFooter>
      )
    }
    return (
      <ModalFooter>
        <Button variant="secondary" size="sm" onClick={() => void onClose()} disabled={modalBusy}>
          取消
        </Button>
        {authSpec.kind === 'none' && serverEntries.length > 0 && (
          <Button variant="primary" size="sm" onClick={() => void testAllServers()} disabled={modalBusy}>
            测试连接
          </Button>
        )}
        {isCredentialForm && (
          <Button variant="primary" size="sm" onClick={() => void saveCredential()} disabled={modalBusy}>
            {working ? '保存中…' : '保存'}
          </Button>
        )}
      </ModalFooter>
    )
  }

  return (
    <Modal
      open
      onClose={() => {
        if (!modalBusy) void onClose()
      }}
      variant="glass"
      size="lg"
      backdrop="none"
      closeOnBackdrop={!modalBusy}
      closeOnEscape={!modalBusy}
      ariaLabelledBy="plugin-setup-title"
    >
      <ModalHeader
        title={<span id="plugin-setup-title">{plugin.manifest.name}</span>}
        subtitle={plugin.manifest.vendor}
        iconNode={<PluginBrandIcon icon={plugin.manifest.icon} size={20} />}
        onClose={modalBusy ? undefined : () => void onClose()}
      />
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {renderModeSwitch()}
        {renderBody()}
        {actionError && (
          <div className="flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
            <AppIcon name="error" size={14} className="mt-px" />
            <span>{actionError}</span>
          </div>
        )}
      </div>
      {renderFooter()}
    </Modal>
  )
}
