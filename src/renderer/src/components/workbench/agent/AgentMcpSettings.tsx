import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentIpcApi, McpServerInput, McpServerView } from '../../../types/agent'
import { useAppStore } from '../../../store/appStore'
import { AppIcon } from '../../icons/AppIcon'
import { Button } from '../../ui/FormControls'
import Modal, { ModalFooter, ModalHeader } from '../../ui/Modal'
import { ToggleSwitch } from '../../ui/ToggleSwitch'
import type { PluginOwnership } from './plugins/pluginUi'

function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}

const INPUT_CLASS =
  'h-9 w-full rounded-lg border border-border-subtle bg-surface-input px-2.5 text-label text-fg-primary placeholder:text-fg-subtle focus:border-primary focus:outline-none disabled:opacity-50'
const TEXTAREA_CLASS =
  'w-full resize-y rounded-lg border border-border-subtle bg-surface-input px-2.5 py-2 text-label text-fg-primary placeholder:text-fg-subtle focus:border-primary focus:outline-none'

const EXPOSURE_OPTIONS: Array<{ value: McpServerInput['exposure']; label: string; hint: string }> = [
  { value: 'direct', label: '直接可用', hint: '工具直接列给模型' },
  { value: 'deferred', label: '按需加载', hint: '模型搜索后按需激活，适合工具较多的服务器' },
  { value: 'hidden', label: '停用工具', hint: '保持连接但不向模型暴露工具' }
]

const EXPOSURE_LABELS: Record<string, string> = {
  direct: '直接可用',
  deferred: '按需加载',
  hidden: '停用工具'
}

interface KvRow {
  key: string
  value: string
}

interface ServerFormState {
  name: string
  type: 'stdio' | 'http'
  command: string
  args: string[]
  env: KvRow[]
  cwd: string
  url: string
  headers: KvRow[]
  exposure: McpServerInput['exposure']
  toolExposureText: string
}

function emptyForm(): ServerFormState {
  return {
    name: '',
    type: 'stdio',
    command: '',
    args: [],
    env: [],
    cwd: '',
    url: '',
    headers: [],
    exposure: 'deferred',
    toolExposureText: ''
  }
}

function recordToRows(record: Record<string, unknown> | undefined): KvRow[] {
  if (!record) return []
  return Object.entries(record).map(([key, value]) => ({ key, value: String(value) }))
}

function formFromServer(server: McpServerView): ServerFormState {
  const config = server.config as {
    command?: string
    args?: string[]
    env?: Record<string, unknown>
    cwd?: string
    url?: string
    headers?: Record<string, unknown>
    toolExposure?: Record<string, unknown>
  }
  return {
    name: server.name,
    type: server.type,
    command: config.command ?? '',
    args: Array.isArray(config.args) ? [...config.args] : [],
    env: recordToRows(config.env),
    cwd: config.cwd ?? '',
    url: config.url ?? '',
    headers: recordToRows(config.headers),
    exposure: EXPOSURE_LABELS[server.exposure] ? (server.exposure as McpServerInput['exposure']) : 'deferred',
    toolExposureText: config.toolExposure ? JSON.stringify(config.toolExposure, null, 2) : ''
  }
}

function parseToolExposureText(text: string): { value?: Record<string, string>; error?: string } {
  const trimmed = text.trim()
  // 空文本语义是"清除全部覆盖"（{}），而非"不提交该字段"——后者会保留旧值。
  if (!trimmed) return { value: {} }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { error: '必须是对象，如 {"read_*": "hidden"}' }
    }
    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== 'string' || !EXPOSURE_LABELS[value]) {
        return { error: `"${key}" 的档位必须是 direct/deferred/hidden` }
      }
      result[key] = value
    }
    return { value: result }
  } catch {
    return { error: 'JSON 格式不正确' }
  }
}

function rowsToRecord(rows: KvRow[]): Record<string, string> {
  const record: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    if (key) record[key] = row.value
  }
  return record
}

type ServerStatus = 'off' | 'err' | 'ok' | 'idle'

function statusOf(server: McpServerView): { key: ServerStatus; label: string } {
  if (!server.enabled) return { key: 'off', label: '已禁用' }
  if (server.toolCount > 0) return { key: 'ok', label: '已连接' }
  if (server.lastError) return { key: 'err', label: '连接失败' }
  if (server.exposure === 'hidden') return { key: 'idle', label: '工具已停用' }
  return { key: 'idle', label: '未激活' }
}

const STATUS_DOT_CLASS: Record<ServerStatus, string> = {
  off: 'bg-surface-active',
  err: 'bg-danger-fill',
  ok: 'bg-success-fill',
  idle: 'bg-warning-fill'
}

const FORM_LABEL_CLASS = 'mb-1.5 block text-label font-medium text-fg-secondary'
const ADD_ROW_BUTTON_CLASS =
  'inline-flex items-center gap-1 rounded-md border border-dashed border-border-strong px-2.5 py-1 text-caption text-fg-muted transition-colors hover:border-primary/50 hover:text-primary'
const DELETE_ROW_BUTTON_CLASS =
  'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-muted/60 transition-colors hover:bg-danger/10 hover:text-danger'

function StringListEditor({
  rows,
  onChange,
  addLabel,
  placeholder
}: {
  rows: string[]
  onChange: (rows: string[]) => void
  addLabel: string
  placeholder?: string
}): JSX.Element {
  const update = (index: number, value: string): void => {
    onChange(rows.map((row, i) => (i === index ? value : row)))
  }
  return (
    <div className="space-y-1.5">
      {rows.map((row, index) => (
        <div key={index} className="flex items-center gap-1.5">
          <input
            type="text"
            value={row}
            placeholder={placeholder}
            onChange={(e) => update(index, e.target.value)}
            className={`min-w-0 flex-1 font-mono ${INPUT_CLASS}`}
          />
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
            title="移除"
            className={DELETE_ROW_BUTTON_CLASS}
          >
            <AppIcon name="delete" size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...rows, ''])}
        className={ADD_ROW_BUTTON_CLASS}
      >
        <AppIcon name="add" size={12} />
        <span>{addLabel}</span>
      </button>
    </div>
  )
}

function KvListEditor({
  rows,
  onChange,
  keyPlaceholder,
  valuePlaceholder,
  addLabel
}: {
  rows: KvRow[]
  onChange: (rows: KvRow[]) => void
  keyPlaceholder: string
  valuePlaceholder: string
  addLabel: string
}): JSX.Element {
  const update = (index: number, partial: Partial<KvRow>): void => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...partial } : row)))
  }
  return (
    <div className="space-y-1.5">
      {rows.map((row, index) => (
        <div key={index} className="flex items-center gap-1.5">
          <input
            type="text"
            value={row.key}
            onChange={(e) => update(index, { key: e.target.value })}
            placeholder={keyPlaceholder}
            className={`w-[38%] shrink-0 font-mono ${INPUT_CLASS}`}
          />
          <input
            type="text"
            value={row.value}
            onChange={(e) => update(index, { value: e.target.value })}
            placeholder={valuePlaceholder}
            className={`min-w-0 flex-1 font-mono ${INPUT_CLASS}`}
          />
          <button
            type="button"
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
            title="移除"
            className={DELETE_ROW_BUTTON_CLASS}
          >
            <AppIcon name="delete" size={14} />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => onChange([...rows, { key: '', value: '' }])}
        className={ADD_ROW_BUTTON_CLASS}
      >
        <AppIcon name="add" size={12} />
        <span>{addLabel}</span>
      </button>
    </div>
  )
}

function SegmentedControl<T extends string>({
  options,
  value,
  onChange
}: {
  options: Array<{ value: T; label: string; hint?: string }>
  value: T
  onChange: (value: T) => void
}): JSX.Element {
  return (
    <div className="inline-flex h-9 items-center gap-0.5 rounded-lg border border-border-subtle bg-surface-subtle p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          title={option.hint}
          onClick={() => onChange(option.value)}
          className={`h-full whitespace-nowrap rounded-md px-3 text-label transition-colors ${
            value === option.value
              ? 'bg-surface-elevated font-medium text-fg-primary shadow-sm'
              : 'text-fg-muted hover:text-fg-primary'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

interface AgentMcpSettingsProps {
  renderHeader?: (header: { canAdd: boolean; openAddForm: () => void }) => JSX.Element
  pluginOwnedMap?: Record<string, PluginOwnership>
  onManagePlugin?: (pluginId: string) => void
  externalAddNonce?: number
  onMutated?: () => void
  focusServerName?: string | null
  active?: boolean
  refreshNonce?: number
  searchQuery?: string
}

export function AgentMcpSettings({
  renderHeader,
  pluginOwnedMap = {},
  onManagePlugin,
  externalAddNonce = 0,
  onMutated,
  focusServerName = null,
  active = true,
  refreshNonce = 0,
  searchQuery = ''
}: AgentMcpSettingsProps): JSX.Element {
  const [servers, setServers] = useState<McpServerView[]>([])
  const [configErrors, setConfigErrors] = useState<string[]>([])
  const [bridgeError, setBridgeError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [actionError, setActionError] = useState<string | null>(null)
  const [formMode, setFormMode] = useState<'closed' | 'add' | 'edit'>('closed')
  const [form, setForm] = useState<ServerFormState>(emptyForm)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [expandedError, setExpandedError] = useState<string | null>(null)
  const [expandedLog, setExpandedLog] = useState<string | null>(null)
  const [logLines, setLogLines] = useState<Record<string, string[]>>({})
  const [showPluginServers, setShowPluginServers] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const settingsVisible = useAppStore((s) => s.currentPage === 'settings')
  const effectiveActive = settingsVisible && active
  const containerRef = useRef<HTMLDivElement>(null)
  const handledExternalAdd = useRef(0)
  const handledFocus = useRef<string | null>(null)
  const [focusedServer, setFocusedServer] = useState<string | null>(focusServerName)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const res = await getAgentApi().mcpListServers()
      if (res.success && res.data) {
        setServers(res.data.servers)
        setConfigErrors(res.data.configErrors ?? [])
        setBridgeError(res.data.bridgeError)
      }
    } catch {
      // 轮询失败保持当前快照，不打断编辑
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!effectiveActive) return undefined
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => window.clearInterval(timer)
  }, [effectiveActive, refresh])

  useEffect(() => {
    if (refreshNonce <= 0) return
    void refresh()
  }, [refresh, refreshNonce])

  useEffect(() => {
    if (externalAddNonce <= 0 || externalAddNonce === handledExternalAdd.current) return
    handledExternalAdd.current = externalAddNonce
    if (formMode !== 'closed') return
    setForm(emptyForm())
    setFormError(null)
    setShowAdvanced(false)
    setFormMode('add')
  }, [externalAddNonce, formMode])

  useEffect(() => {
    setFocusedServer(focusServerName)
    if (!focusServerName) {
      handledFocus.current = null
      return undefined
    }
    if (pluginOwnedMap[focusServerName]) {
      setShowPluginServers(true)
    }
    if (!effectiveActive || handledFocus.current === focusServerName) return undefined
    const timer = window.setTimeout(() => {
      const row = Array.from(containerRef.current?.querySelectorAll<HTMLElement>('[data-mcp-server]') ?? [])
        .find((element) => element.dataset.mcpServer === focusServerName)
      if (!row) return
      handledFocus.current = focusServerName
      row.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }, 60)
    return () => window.clearTimeout(timer)
  }, [effectiveActive, focusServerName, pluginOwnedMap, servers])

  const openAddForm = (): void => {
    setForm(emptyForm())
    setFormError(null)
    setShowAdvanced(false)
    setFormMode('add')
  }

  const openEditForm = (server: McpServerView): void => {
    const nextForm = formFromServer(server)
    setForm(nextForm)
    setFormError(null)
    setShowAdvanced(nextForm.toolExposureText.trim().length > 0)
    setFormMode('edit')
  }

  const handleSave = async (): Promise<void> => {
    const toolExposureParsed = parseToolExposureText(form.toolExposureText)
    if (toolExposureParsed.error) {
      setShowAdvanced(true)
      setFormError(`工具级覆盖：${toolExposureParsed.error}`)
      return
    }
    const input: McpServerInput = {
      name: form.name.trim(),
      type: form.type,
      exposure: form.exposure,
      ...(toolExposureParsed.value !== undefined ? { toolExposure: toolExposureParsed.value } : {}),
      ...(form.type === 'stdio'
        ? {
            command: form.command.trim(),
            args: form.args.map((arg) => arg.trim()).filter((arg) => arg.length > 0),
            env: rowsToRecord(form.env),
            cwd: form.cwd.trim() || undefined
          }
        : {
            url: form.url.trim(),
            headers: rowsToRecord(form.headers)
          })
    }
    setSaving(true)
    setFormError(null)
    try {
      const res = await getAgentApi().mcpUpsertServer(input)
      if (!res.success) {
        setFormError(res.error || '保存失败')
      } else {
        setFormMode('closed')
        await refresh()
        onMutated?.()
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleToggleEnabled = async (server: McpServerView): Promise<void> => {
    setBusyKey(`enable:${server.name}`)
    setActionError(null)
    const res = await getAgentApi().mcpSetServerEnabled(server.name, !server.enabled)
    if (!res.success) setActionError(res.error || '操作失败')
    await refresh()
    if (res.success) onMutated?.()
    setBusyKey(null)
  }

  const handleToggleTrusted = async (server: McpServerView): Promise<void> => {
    setBusyKey(`trust:${server.name}`)
    setActionError(null)
    const res = await getAgentApi().mcpSetServerTrusted(server.name, !server.trusted)
    if (!res.success) setActionError(res.error || '操作失败')
    await refresh()
    if (res.success) onMutated?.()
    setBusyKey(null)
  }

  const handleRemove = async (server: McpServerView): Promise<void> => {
    setBusyKey(`remove:${server.name}`)
    setActionError(null)
    const res = await getAgentApi().mcpRemoveServer(server.name)
    if (!res.success) setActionError(res.error || '删除失败')
    await refresh()
    if (res.success) onMutated?.()
    setBusyKey(null)
  }

  const toggleLog = async (server: McpServerView): Promise<void> => {
    if (expandedLog === server.name) {
      setExpandedLog(null)
      return
    }
    setExpandedLog(server.name)
    if (!logLines[server.name]) {
      const res = await getAgentApi().mcpGetServerLog(server.name)
      if (res.success && res.data) {
        setLogLines((prev) => ({ ...prev, [server.name]: res.data ?? [] }))
      }
    }
  }

  const renderFormModal = (): JSX.Element => {
    const patch = (partial: Partial<ServerFormState>): void => setForm((prev) => ({ ...prev, ...partial }))
    const currentExposureHint = EXPOSURE_OPTIONS.find((option) => option.value === form.exposure)?.hint
    const closeForm = (): void => {
      if (!saving) setFormMode('closed')
    }
    return (
      <Modal
        open={formMode !== 'closed'}
        onClose={closeForm}
        variant="glass"
        size="lg"
        backdrop="none"
        closeOnBackdrop={!saving}
        closeOnEscape={!saving}
      >
        <ModalHeader
          title={formMode === 'edit' ? `编辑 ${form.name}` : '添加自定义 MCP 服务器'}
          subtitle="配置修改后新会话生效，进行中的会话不受影响"
          icon={form.type === 'stdio' ? 'terminal' : 'public'}
          onClose={saving ? undefined : closeForm}
        />
        <div className="max-h-[65vh] space-y-4 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <label className={FORM_LABEL_CLASS}>名称</label>
              <input
                type="text"
                value={form.name}
                onChange={(e) => patch({ name: e.target.value })}
                disabled={formMode === 'edit'}
                placeholder="字母、数字、-、_"
                className={`font-mono ${INPUT_CLASS}`}
              />
            </div>
            <div>
              <label className={FORM_LABEL_CLASS}>类型</label>
              <SegmentedControl
                value={form.type}
                onChange={(type) => patch({ type })}
                options={[
                  { value: 'stdio', label: '本地命令' },
                  { value: 'http', label: '远程 HTTP' }
                ]}
              />
            </div>
          </div>

          {form.type === 'stdio' ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className={FORM_LABEL_CLASS}>启动命令</label>
                  <input
                    type="text"
                    value={form.command}
                    onChange={(e) => patch({ command: e.target.value })}
                    placeholder="npx"
                    className={`font-mono ${INPUT_CLASS}`}
                  />
                </div>
                <div>
                  <label className={FORM_LABEL_CLASS}>
                    工作目录 <span className="font-normal text-fg-muted">（可选）</span>
                  </label>
                  <input
                    type="text"
                    value={form.cwd}
                    onChange={(e) => patch({ cwd: e.target.value })}
                    placeholder="默认继承当前工作区"
                    className={`font-mono ${INPUT_CLASS}`}
                  />
                </div>
              </div>
              <div>
                <label className={FORM_LABEL_CLASS}>参数</label>
                <StringListEditor
                  rows={form.args}
                  onChange={(args) => patch({ args })}
                  addLabel="添加参数"
                  placeholder="例如 -y 或 @scope/pkg"
                />
              </div>
              <div>
                <label className={FORM_LABEL_CLASS}>环境变量</label>
                <KvListEditor
                  rows={form.env}
                  onChange={(env) => patch({ env })}
                  keyPlaceholder="键"
                  valuePlaceholder="值"
                  addLabel="添加环境变量"
                />
              </div>
            </>
          ) : (
            <>
              <div>
                <label className={FORM_LABEL_CLASS}>服务地址</label>
                <input
                  type="text"
                  value={form.url}
                  onChange={(e) => patch({ url: e.target.value })}
                  placeholder="https://example.com/mcp"
                  className={`font-mono ${INPUT_CLASS}`}
                />
              </div>
              <div>
                <label className={FORM_LABEL_CLASS}>请求头</label>
                <KvListEditor
                  rows={form.headers}
                  onChange={(headers) => patch({ headers })}
                  keyPlaceholder="键"
                  valuePlaceholder="值"
                  addLabel="添加请求头"
                />
              </div>
            </>
          )}

          <div>
            <label className={FORM_LABEL_CLASS}>工具暴露</label>
            <SegmentedControl value={form.exposure} onChange={(exposure) => patch({ exposure })} options={EXPOSURE_OPTIONS} />
            {currentExposureHint && (
              <p className="mt-1.5 text-caption text-fg-muted">{currentExposureHint}</p>
            )}
          </div>

          <div className="border-t border-border-subtle pt-3">
            <button
              type="button"
              onClick={() => setShowAdvanced((previous) => !previous)}
              className="flex items-center gap-1 text-caption font-medium text-fg-muted transition-colors hover:text-fg-primary"
            >
              <AppIcon name={showAdvanced ? 'expand_more' : 'chevron_right'} size={14} />
              <span>高级：工具级覆盖</span>
              {form.toolExposureText.trim() && !showAdvanced && (
                <span className="ml-1 rounded bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-secondary">已配置</span>
              )}
            </button>
            {showAdvanced && (
              <div className="mt-2">
                <textarea
                  value={form.toolExposureText}
                  onChange={(e) => patch({ toolExposureText: e.target.value })}
                  placeholder={'{"read_*": "direct", "write_*": "hidden"}'}
                  rows={form.toolExposureText.trim() ? Math.min(6, form.toolExposureText.split('\n').length + 1) : 3}
                  spellCheck={false}
                  className={`font-mono ${TEXTAREA_CLASS}`}
                />
                <p className="mt-1 text-caption text-fg-muted">
                  按工具名模式覆盖默认暴露档位，可选值：direct / deferred / hidden。
                </p>
              </div>
            )}
          </div>

          {formError && (
            <div className="flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-caption text-danger">
              <AppIcon name="error" size={14} className="mt-px shrink-0" />
              <span>{formError}</span>
            </div>
          )}
        </div>
        <ModalFooter>
          <Button variant="secondary" size="sm" onClick={closeForm} disabled={saving}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => void handleSave()}
            disabled={saving || !form.name.trim()}
          >
            {saving ? '保存中…' : formMode === 'edit' ? '保存修改' : '添加服务器'}
          </Button>
        </ModalFooter>
      </Modal>
    )
  }

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const allCustomCount = servers.filter((server) => !pluginOwnedMap[server.name]).length
  const visibleServers = normalizedQuery
    ? servers.filter((server) => {
        const config = server.config as { url?: string; command?: string }
        return [server.name, config.url, config.command]
          .filter((value): value is string => typeof value === 'string')
          .some((value) => value.toLowerCase().includes(normalizedQuery))
      })
    : servers
  const customServers = visibleServers.filter((server) => !pluginOwnedMap[server.name])
  const pluginServers = visibleServers.filter((server) => Boolean(pluginOwnedMap[server.name]))
  const pluginSectionExpanded =
    showPluginServers ||
    (Boolean(normalizedQuery) && customServers.length === 0 && pluginServers.length > 0)

  const renderServerRow = (server: McpServerView): JSX.Element => {
    const status = statusOf(server)
    const busy = busyKey !== null && busyKey.endsWith(`:${server.name}`)
    const owner = pluginOwnedMap[server.name]
    return (
      <div
        key={server.name}
        data-mcp-server={server.name}
        className={`px-3 py-2 transition-colors ${focusedServer === server.name ? 'bg-primary-fill/5' : ''}`}
      >
        <div className="flex items-center gap-2.5">
          <AppIcon
            name={server.type === 'stdio' ? 'terminal' : 'public'}
            size={14}
            className="shrink-0 text-fg-muted"
            title={server.type === 'stdio' ? '本地命令' : '远程 HTTP'}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-fg-primary">{server.name}</span>
              {owner && (
                <button
                  type="button"
                  onClick={() => onManagePlugin?.(owner.pluginId)}
                  className="shrink-0 rounded bg-primary-fill/10 px-1.5 py-0.5 text-tiny text-primary transition-colors hover:bg-primary-fill/15"
                  title="返回插件管理"
                >
                  由 {owner.pluginName} 托管
                </button>
              )}
              <span className="shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-tiny text-fg-muted">
                {EXPOSURE_LABELS[server.exposure] ?? server.exposure}
              </span>
              {server.exposureAdjusted && (
                <span
                  title="配置中的 codemode 档位在当前版本不可用，已按 deferred 生效"
                  className="shrink-0 rounded bg-warning-tint/10 px-1.5 py-0.5 text-tiny text-warning"
                >
                  已调整
                </span>
              )}
              {server.toolCount > 0 && (
                <span className="shrink-0 rounded bg-success/10 px-1.5 py-0.5 text-tiny text-success">
                  {server.toolCount} 个工具
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleToggleTrusted(server)}
            disabled={busy}
            title={server.trusted ? '取消信任' : '标记信任'}
            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
              server.trusted
                ? 'text-warning hover:bg-warning-tint/10'
                : 'text-fg-muted/60 hover:bg-surface-hover hover:text-fg-muted'
            }`}
          >
            <AppIcon name={server.trusted ? 'verified_user' : 'shield_alert'} size={14} />
          </button>
          <button
            type="button"
            onClick={() => openEditForm(server)}
            disabled={busy}
            title="编辑"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-primary disabled:opacity-40"
          >
            <AppIcon name="edit" size={14} />
          </button>
          {!owner && (
            <button
              type="button"
              onClick={() => void handleRemove(server)}
              disabled={busy}
              title="删除配置"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-40"
            >
              <AppIcon name="delete" size={14} />
            </button>
          )}
          <ToggleSwitch
            checked={server.enabled}
            onChange={() => void handleToggleEnabled(server)}
            ariaLabel={`启用 ${server.name}`}
            disabled={busy}
          />
        </div>
        <div className="mt-1 flex items-center gap-1.5 pl-6">
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_CLASS[status.key]}`} />
          {server.enabled && server.lastError ? (
            <button
              type="button"
              onClick={() => setExpandedError(expandedError === server.name ? null : server.name)}
              className="flex items-center gap-1 text-caption text-danger transition-colors hover:text-danger"
            >
              <span>{status.label}</span>
              <AppIcon name={expandedError === server.name ? 'expand_less' : 'expand_more'} size={12} />
            </button>
          ) : (
            <span className="text-caption text-fg-muted/80">{status.label}</span>
          )}
          {server.enabled && (
            <button
              type="button"
              onClick={() => void toggleLog(server)}
              className="ml-auto text-caption text-fg-muted/70 transition-colors hover:text-primary"
            >
              日志
            </button>
          )}
        </div>
        {expandedError === server.name && (
          <div className="mt-1.5 space-y-1 rounded-lg bg-danger/[0.06] px-2.5 py-2">
            {server.lastError && (
              <div className="font-mono text-caption text-danger">{server.lastError}</div>
            )}
            {server.configErrors.map((err) => (
              <div key={err} className="font-mono text-caption text-danger">{err}</div>
            ))}
          </div>
        )}
        {expandedLog === server.name && (
          <div className="mt-1.5 max-h-32 overflow-y-auto rounded-lg bg-surface-subtle px-2.5 py-2">
            {(logLines[server.name] ?? []).length === 0 ? (
              <div className="text-caption text-fg-muted/60">暂无日志</div>
            ) : (
              (logLines[server.name] ?? []).map((line, index) => (
                <div key={index} className="whitespace-pre-wrap break-all font-mono text-tiny text-fg-muted">
                  {line}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div ref={containerRef} className="space-y-3 text-label">
      {bridgeError && (
        <div className="flex items-start gap-1.5 rounded-lg border border-warning/30 bg-warning-tint/10 px-3 py-2 text-caption text-warning">
          <AppIcon name="warning" size={14} className="mt-px shrink-0" />
          <span>MCP 内核加载失败：{bridgeError}</span>
        </div>
      )}
      {configErrors.length > 0 && (
        <div className="flex items-start gap-1.5 rounded-lg border border-danger/30 bg-danger/[0.08] px-3 py-2 text-caption text-danger">
          <AppIcon name="error" size={14} className="mt-px shrink-0" />
          <div className="min-w-0">
            {configErrors.map((error) => (
              <div key={error} className="break-all font-mono">{error}</div>
            ))}
          </div>
        </div>
      )}
      {actionError && (
        <div className="flex items-center gap-1.5 text-caption text-danger">
          <AppIcon name="error" size={12} />
          <span>{actionError}</span>
        </div>
      )}
      {renderHeader?.({ canAdd: true, openAddForm })}

      {loading ? (
        <div className="px-1 py-2 text-caption text-fg-muted">加载中…</div>
      ) : allCustomCount === 0 && !normalizedQuery ? (
        <button
          type="button"
          onClick={openAddForm}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-border-strong px-3 py-5 text-label text-fg-muted transition-colors hover:border-primary/40 hover:text-primary"
        >
          <AppIcon name="add" size={14} />
          <span>添加自定义 MCP 服务器</span>
        </button>
      ) : customServers.length === 0 ? (
        pluginServers.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border-strong px-3 py-6 text-center text-caption text-fg-muted">
            没有匹配的 MCP 服务器
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-border-strong px-3 py-4 text-center text-caption text-fg-muted">
            没有匹配的自定义 MCP 服务器
          </div>
        )
      ) : (
        <div className="overflow-hidden rounded-lg border border-border-subtle bg-surface-panel divide-y divide-border-subtle">
          {customServers.map(renderServerRow)}
        </div>
      )}

      {!loading && pluginServers.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-border-subtle bg-surface-subtle">
          <button
            type="button"
            onClick={() => setShowPluginServers((previous) => !previous)}
            aria-expanded={pluginSectionExpanded}
            className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover"
          >
            <AppIcon
              name={pluginSectionExpanded ? 'expand_more' : 'chevron_right'}
              size={14}
              className="shrink-0 text-fg-muted"
            />
            <span className="text-label font-medium text-fg-secondary">
              由插件托管的底层服务器 ({pluginServers.length})
            </span>
            <span className="ml-auto text-caption text-fg-muted/80">
              仅排错或调整暴露策略时使用
            </span>
          </button>
          {pluginSectionExpanded && (
            <div className="border-t border-border-subtle bg-surface-panel divide-y divide-border-subtle">
              {pluginServers.map(renderServerRow)}
            </div>
          )}
        </div>
      )}

      <div className="px-1 text-caption text-fg-muted/80">配置修改后新会话生效，进行中的会话不受影响</div>

      {renderFormModal()}
    </div>
  )
}
