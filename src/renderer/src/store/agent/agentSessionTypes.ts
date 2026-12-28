import type {
  AgentForkOrigin,
  AgentTurnFileChanges
} from '../../../../shared/types/agentRuntime'
import type { AgentReferencedConversation } from '../../../../shared/types/agentRecall'
import type {
  AgentMessage,
  AgentSessionSummary,
  AgentApprovalRequest,
  AgentProviderInfo,
  AgentPermissionMode,
  AgentQueuedMessage,
  AgentSkill,
  AgentConfig,
  AgentAuthOperation,
  AgentAuthType,
  AgentFavoriteModel,
  AgentModelFallback,
  AgentModelConnectivityResult,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityTarget,
  AgentProviderQuota,
  AgentRetryState,
  AgentRuntimeSnapshot,
  AgentSessionStatus,
  AgentThinkingLevel,
  AgentWorkspaceLeaseEvent
} from '../../types/agent'
import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import type { WorkerRecord, WorkerChangedPayload, WorkerEventAttribution } from '../../../../shared/types/subagent'
import type { PiRawMessage } from '../../components/workbench/agent/piMessageConvert'

export interface PiEventPayload {
  type: string
  message?: PiRawMessage
  messages?: PiRawMessage[]
  toolCallId?: string
  toolName?: string
  args?: Record<string, unknown> | string
  partialResult?: unknown
  result?: unknown
  isError?: boolean
  durationMs?: number
  willRetry?: boolean
  success?: boolean
  finalError?: string
  attempt?: number
  maxAttempts?: number
  delayMs?: number
  errorMessage?: string
  aborted?: boolean
  /** 主进程在 prompt 同步失败时随 agent_end 合成的错误描述（流式错误走 message_end 的 errorMessage）。 */
  error?: string
  steering?: readonly string[]
  followUp?: readonly string[]
  steeringImages?: Array<Array<{ data: string; mimeType: string }> | undefined>
  followUpImages?: Array<Array<{ data: string; mimeType: string }> | undefined>
  reason?: string
  texts?: string[]
  /** queue_cleared：与 texts 按位对应的图片附件（内核队列不保留图片，主进程影子队列找回）。 */
  images?: Array<Array<{ data: string; mimeType: string }> | undefined>
  /** session_info_changed：会话显示名（pi session_info.name） */
  name?: string
}

export interface PiCompactionEventResult {
  summary?: string
  firstKeptEntryId?: string
  tokensBefore?: number
  estimatedTokensAfter?: number
}

/** 待发送图片附件：dataUrl 用于缩略图渲染与上传，name 仅为展示兜底。 */
export interface AgentImageAttachment {
  /** data URL（data:image/png;base64,...）或纯 base64，统一按 dataUrl 使用。 */
  dataUrl: string
  mimeType: string
  name?: string
}

/**
 * 实例级工作区快照：自由工作台 Agent 面板由宿主按 pane 注入；
 * undefined 表示「未注入，回退 legacy useWorkbenchStore 单例」。
 * 一旦注入（哪怕为 null），实例绝不回读全局工作台，保证多面板隔离。
 */
export interface AgentWorkspaceSnapshot {
  workspacePath: string | null
  fileTree: WorkbenchFileNode[]
  /** 同 vault 文件面板的当前文档；跨区/无文档时必须为 null */
  activeFilePath: string | null
  activeFileCategory?: string | null
  isDirty: boolean
}

/** 实例初始化参数：paneId 即 ownerId；pinSessions 为 true 时随面板挂载 pin 当前会话。 */
export interface AgentSessionStoreInitOptions {
  boundWorkspacePath?: string | null
  workspaceSnapshot?: AgentWorkspaceSnapshot | null
  pinSessions?: boolean
}

export interface AgentSessionState {
  /** 是否已有组件注册过 IPC 监听；防止重复订阅同一事件流 */
  listenersReady: boolean
  /** 实例键：自由工作台为 paneId，旧侧边栏为 'ai' | 'ai2'；同时作为主进程 ownerId。 */
  instanceKey: string
  currentSessionId: string | null
  currentCwd: string | null
  /** 显式绑定的工作区（自由工作台 vaultPath）；无注入时回退 legacy 全局工作台。 */
  boundWorkspacePath: string | null
  workspaceExplicitlyBound: boolean
  /** 注入式工作区快照；undefined = 未注入（legacy 回退） */
  workspaceSnapshot: AgentWorkspaceSnapshot | null | undefined
  /** 面板挂载时 pin 当前会话不被主进程空闲淘汰（自由工作台 true，旧侧边栏 false） */
  pinSessions: boolean
  /** 自由工作台注入的工作区切换执行器；未注入时回退 legacy setWorkspaceFolder 路径 */
  workspaceSwitchHandler: ((path: string) => void) | null
  sessions: AgentSessionSummary[]
  messages: AgentMessage[]
  isRunning: boolean
  runningSessionIds: Set<string>
  /** 自动重试退避态：按 sessionId 隔离（auto_retry_start / auto_retry_end 驱动）。 */
  retryingBySession: Record<string, AgentRetryState>
  /** 中途切模型生效时机提示（带递增 id 防定时器误清后续提示）。 */
  modelSwitchNotice: { text: string; id: number } | null
  /** 错误卡内「切换模型」请求计数：递增触发 Composer 打开模型选择器。 */
  modelPickerOpenRequest: number
  /** 文件或 Git 仓库写锁排队状态：sessionId → waiting/acquired（主进程 agent:workspace-lease 推送） */
  workspaceLeases: Record<string, AgentWorkspaceLeaseEvent>
  permissionMode: AgentPermissionMode
  pendingApprovals: AgentApprovalRequest[]
  /** 运行中已排队待投递的消息，按 sessionId 隔离（steer = 下回合插入, followUp = 本轮结束后发送） */
  queuedSteering: Record<string, AgentQueuedMessage[]>
  queuedFollowUp: Record<string, AgentQueuedMessage[]>
  /** 运行中发送但尚未收到主进程 queue_update / message_start 回执的短暂乐观占位 */
  optimisticQueued: Record<string, Array<AgentQueuedMessage & { id: string }>>
  activeModel: string
  activeProvider: string
  providers: AgentProviderInfo[]
  snapshot: AgentRuntimeSnapshot | null
  providerQuotas: Record<string, AgentProviderQuota>
  quotasLoading: boolean
  modelConnectivity: Record<string, AgentModelConnectivityResult>
  connectivityRun: AgentModelConnectivityRunInfo | null
  authOperations: Record<string, AgentAuthOperation>
  sessionStatus: AgentSessionStatus | null
  isCompacting: boolean
  snapshotLoading: boolean
  skills: AgentSkill[]
  agentConfig: AgentConfig | null
  composerInput: string
  attachments: string[]
  referencedConversations: AgentReferencedConversation[]
  imageAttachments: AgentImageAttachment[]
  /** Whether the agent should automatically receive the currently open workbench file as passive context. */
  activeDocContextEnabled: boolean
  settingsOpen: boolean
  branchUserEntries: Array<{ entryId: string; text: string }>
  fileChangesRecord: AgentTurnFileChanges | null
  forkOrigin: AgentForkOrigin | null
  /**
   * 失效工作区回看态：resume 一条 cwd 已失效（目录删除/改名/脱机）的会话后置位。
   * 置位期间 AgentCard 的工作区同步 effect 不得因 cwd !== workspacePath 清空消息；
   * 每个侧边栏实例各自持有独立副本，两侧回看互不影响。
   */
  foreignReview: boolean

  // ---- Worker（子 Agent）状态切片 ----
  /** 本实例父会话名下的 Worker 记录，workerId → record。worker-changed 事件驱动更新。 */
  workers: Record<string, WorkerRecord>
  /** Worker 事件镜像缓冲：workerId → 事件流副本（TranscriptDrawer 实时渲染用）。 */
  workerLiveEvents: Record<string, Array<PiEventPayload & WorkerEventAttribution>>

  // Actions
  setBoundWorkspacePath: (path: string | null) => void
  unbindWorkspace: () => void
  setWorkspaceSnapshot: (snapshot: AgentWorkspaceSnapshot | null | undefined) => void
  getWorkspacePath: () => string | null
  setWorkspaceSwitchHandler: (handler: ((path: string) => void) | null) => void
  setSessionId: (id: string | null) => void
  setForeignReview: (value: boolean) => void
  setResumeAfterSwitchCwd: (cwd: string | null) => void
  consumeResumeAfterSwitchCwd: (cwd: string | null | undefined) => boolean
  fetchFileChanges: (sessionId?: string) => Promise<void>
  setPermissionMode: (mode: AgentPermissionMode) => Promise<void>
  fetchPermissionMode: () => Promise<void>
  setComposerInput: (val: string) => void
  appendPromptText: (text: string) => void
  addAttachment: (path: string) => void
  mentionFile: (absPath: string) => void
  mentionConversation: (conv: AgentReferencedConversation) => void
  removeReferencedConversation: (sessionId: string) => void
  removeAttachment: (index: number) => void
  clearAttachments: () => void
  addImageAttachment: (img: AgentImageAttachment) => void
  removeImageAttachment: (index: number) => void
  setActiveDocContextEnabled: (enabled: boolean) => void
  toggleActiveDocContextEnabled: () => void
  setSettingsOpen: (open: boolean) => void
  refreshBranchEntries: () => Promise<void>

  initListeners: () => () => void
  fetchSessions: () => Promise<void>
  newSession: (cwd?: string) => Promise<string | null>
  createSession: (cwd?: string) => Promise<string | null>
  resumeSession: (sessionId: string) => Promise<boolean>
  deleteSession: (sessionId: string) => Promise<boolean>
  renameSession: (sessionId: string, name: string) => Promise<boolean>
  setSessionPinned: (sessionId: string, pinned: boolean) => Promise<boolean>
  prompt: (text: string, attachments?: string[]) => Promise<void>
  continueTask: () => Promise<void>
  abort: () => Promise<void>
  /** 关闭面板前的中断收口：终止本实例名下所有运行中/待确认会话 */
  abortForClose: () => Promise<void>
  requestOpenModelPicker: () => void
  clearModelSwitchNotice: () => void
  showModelFallbackNotice: (fallback: AgentModelFallback | null | undefined) => void
  cancelQueuedMessage: (kind: 'steer' | 'followUp', index: number) => Promise<void>
  rewindLastUserMessage: (options?: { revertFiles?: boolean }) => Promise<{ ok: boolean; error?: string }>
  forkSession: () => Promise<boolean>
  copyText: (text: string) => Promise<boolean>
  resolveApproval: (
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
    pattern?: string
  ) => Promise<void>
  fetchProviders: () => Promise<void>
  fetchSkills: (cwd?: string, force?: boolean) => Promise<void>
  setCredential: (
    providerId: string,
    cred: { type: 'api_key'; key: string; env?: string; baseUrl?: string }
  ) => Promise<{ ok: boolean; error?: string }>
  deleteCredential: (providerId: string) => Promise<boolean>
  setModel: (model: string, provider?: string) => Promise<{ ok: boolean; error?: string }>
  fetchSnapshot: (sessionId?: string) => Promise<void>
  fetchSessionStatus: (sessionId?: string) => Promise<void>
  setThinkingLevel: (level: AgentThinkingLevel) => Promise<boolean>
  compact: (instructions?: string) => Promise<boolean>
  setAutoCompaction: (enabled: boolean) => Promise<boolean>
  loginProvider: (providerId: string, type: AgentAuthType) => Promise<AgentAuthOperation | null>
  respondProviderAuth: (operationId: string, value: string) => Promise<boolean>
  cancelProviderAuth: (operationId: string) => Promise<boolean>
  logoutProvider: (providerId: string) => Promise<boolean>
  refreshProviderModels: (providerId: string) => Promise<boolean>
  ensureProviderModelsFresh: (providerId: string) => Promise<boolean>
  setProviderBaseUrl: (providerId: string, baseUrl: string | null) => Promise<boolean>
  setProviderDisabled: (providerId: string, disabled: boolean) => Promise<boolean>
  setModelFavorite: (providerId: string, modelId: string, favored: boolean) => Promise<boolean>
  removeRecentModels: (items: AgentFavoriteModel[]) => Promise<boolean>
  fetchProviderQuotas: (force?: boolean) => Promise<void>
  refreshProviderQuota: (providerId: string) => Promise<void>
  fetchModelConnectivity: () => Promise<void>
  testModelConnectivity: (targets: AgentModelConnectivityTarget[]) => Promise<AgentModelConnectivityRunInfo | null>
  cancelModelConnectivity: (runId?: string) => Promise<void>
  clearModelConnectivity: (providerId?: string) => Promise<void>
  openAgentSettings: () => void
  fetchConfig: () => Promise<void>
  setSkillDirs: (dirs: string[]) => Promise<boolean>
  setSkillEnabled: (name: string, enabled: boolean) => Promise<boolean>
  addAllowlist: (tool: string, pattern: string) => Promise<boolean>
  removeAllowlist: (id: string) => Promise<boolean>

  handleAgentEvent: (sessionId: string, event: PiEventPayload) => void
  handleWorkerChanged: (payload: WorkerChangedPayload) => void
  handleWorkerEvent: (workerId: string, event: PiEventPayload & WorkerEventAttribution) => void
  fetchWorkers: (sessionId?: string) => Promise<void>
  steerWorker: (workerId: string, message: string) => Promise<boolean>
  abortWorker: (workerId: string) => Promise<boolean>
  resumeWorker: (workerId: string, prompt: string) => Promise<boolean>
  fetchWorkerTranscript: (workerId: string) => Promise<unknown[] | null>
  /** Worker 过程抽屉：当前打开的 workerId（null 关闭）。面板级单例。 */
  workerDrawerId: string | null
  openWorkerDrawer: (workerId: string) => void
  closeWorkerDrawer: () => void
  handleApprovalRequest: (request: AgentApprovalRequest) => void
  handleWorkspaceLease: (payload: AgentWorkspaceLeaseEvent) => void
}

/**
 * 实例键：旧侧边栏为 'ai' | 'ai2'（保持既有调用方零改动），
 * 自由工作台 Agent 面板为 paneId（任意字符串）。
 */
export type AgentInstanceKey = string
