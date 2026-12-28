import { mkdir, readFile, rm } from 'fs/promises'
import { existsSync } from 'fs'
import { join, dirname, basename, resolve } from 'path'
import { homedir } from 'os'
import { BrowserWindow, Notification, shell, type WebContents } from 'electron'
import type Store from 'electron-store'
import { showAndFocusWindow } from '../webviewManager'
import {
  extractRawUserText,
  extractImageParts,
  extractTextParts,
  extractUserText,
  loadRawUserInputsFromSession,
  resolveOriginalUserText,
  resolveQueuedText,
  type PendingRawUserInput,
  type QueuedShadowMessage,
  sanitizeMessagesForDisplay
} from './agent/sessionMessages'
import {
  AgentModelCatalog,
  type ProviderListItem,
  type ResolvedModelCandidate,
  type ScopedModelPair
} from './agent/AgentModelCatalog'
import { AgentProviderService } from './agent/AgentProviderService'
import { AgentFileTransactions } from './agent/AgentFileTransactions'
import type { FileChangeSessionState, PreparedWrite } from './agent/AgentTurnFileTracker'
import { AgentSessionEvents } from './agent/AgentSessionEvents'
import { AgentNotificationManager } from './agent/AgentNotificationManager'
import { AgentWorkspaceConfigService, type SkillListItem } from './agent/AgentWorkspaceConfigService'
import { AgentSessionNamingService } from './agent/AgentSessionNamingService'
import {
  AgentModelApprovalCoordinator,
  type ModelApprovalVerdictResult
} from './agent/AgentModelApprovalCoordinator'
import {
  AgentSessionHistoryService,
  type HistoryActiveSessionHandle,
  type HistorySessionManagerLike
} from './agent/AgentSessionHistoryService'
import {
  FORK_ORIGIN_CUSTOM_TYPE,
  USER_RAW_INPUT_CUSTOM_TYPE,
  WORKER_ORIGIN_CUSTOM_TYPE,
  type ForkOriginCustomData,
  type SessionListItem,
  type UserRawInputCustomData,
  type WorkerOriginCustomData
} from './agent/sessionFormat'

export type { SessionListItem, WorkerOriginCustomData }
import type {
  createAgentSession as createAgentSessionFn,
  createMcpExtension as createMcpExtensionFn,
  createToolSearchExtension as createToolSearchExtensionFn,
  InlineExtension,
  ModelRegistry as ModelRegistryType,
  ModelRuntime as ModelRuntimeType,
  SessionManager as SessionManagerType,
  SettingsManager as SettingsManagerType,
  AgentSession,
  AgentSessionEvent
} from '@earendil-works/pi-coding-agent'
import type { AnyModel, Model, Api, ThinkingLevel } from '@earendil-works/pi-ai'
import { PermissionEngine, type PermissionMode, type ApprovalRequest, type ApprovalAttribution, type ApprovalSettledEvent } from './PermissionEngine'
import { parseMode, registerMcpToolResolver } from './permissionPolicy'
import { AgentResourceLoader } from './AgentResourceLoader'
import { AgentSessionAssets } from './AgentSessionAssets'
import { getBundledSkillsRoot } from './bundledSkills'
import { getBundledNodeHostExe, getCliBundlePath } from './agentRuntimeEnv'
import { CuaDriverHost, getCuaDriverSocketPath } from './CuaDriverHost'
import { resolveCuaDriverBinary } from './cuaDriverRuntime'
import { ComputerUseIndicator } from './ComputerUseIndicator'
import { DEFAULT_SHELL_TIMEOUT_SECONDS, excludedShellTools, shellEnvironmentPrompt, shellShimFunctionSnippet, shellToolForPlatform, shellToolModifiers } from './shell'
import { createWebSearchTool } from './webSearchTool'
import { normalizeWebSearchPlatform, WEB_SEARCH_PLATFORM_STORE_KEY } from '../../shared/utils/webSearchPlatform'
import { createWebFetchTool } from './webFetchTool'
import { createImageGenTool } from './imageGenTool'
import { createWebAiTools } from './webAiTools'
import { archiveNormalizedBrowserScreenshots, createBrowserUseTools, getBrowserUseService } from './browserUse'
import { ShellTool } from './ShellTool'
import { MAGPIE_PROVIDER } from './customGatewayProvider'
import { formatModelListing, type ModelListingParams } from './modelListing'
import {
  type ModelApprovalConfig,
  type ModelApprovalConfigView,
  type ModelApprovalTestResult
} from '../../shared/types/modelApproval'
import {
  parseModelRef,
  type SessionNamingConfig,
  type SessionNamingConfigView,
  type SessionNamingTestResult,
  type SessionNamingBatchResult
} from '../../shared/types/sessionNaming'
import { ModelConnectivityService } from './modelConnectivityService'
import { createContextCompressionExtension, DEFAULT_COMPRESSION_CONFIG, type CompressionConfig } from '../extensions/contextCompression'
import { createDeferredToolsCatalogExtension } from '../extensions/deferredToolsCatalog'
import { createMcpEnabledGuardExtension } from '../extensions/mcpEnabledGuard'
import { createSystemPromptTrimExtension } from '../extensions/systemPromptTrim'
import { createWorkbenchContextExtension } from '../extensions/workbenchContext'
import {
  createReferencedConversationsExtension,
  REFERENCED_SESSION_GRANTS_CUSTOM_TYPE
} from '../extensions/referencedConversations'
import {
  conversationRecallGuidancePrompt,
  fileReadingGuidancePrompt,
  workerDelegationGuidancePrompt
} from './agentGuidancePrompt'
import { AgentConversationRecallService } from './agent/AgentConversationRecallService'
import { buildLiveSessionSnapshot } from './agent/conversationProjection'
import { createConversationRecallTools } from './conversationRecallTools'
import { extractConversationReferencesFromText } from '../../shared/utils/conversationRef'
import type {
  AgentConversationPickerHit,
  AgentConversationPickerQuery,
  AgentConversationRecallConfig,
  AgentConversationRecallConfigView,
  AgentConversationRecallIndexStats,
  AgentReferencedConversation
} from '../../shared/types/agentRecall'
import { SubagentService, type ChildAssemblyParams, type ChildSessionHandle, type ParentHandle } from './SubagentService'
import { createParentWorkerTools } from './subagentTools'
import type { WorkerChangedPayload, WorkerMeta } from '../../shared/types/subagent'
import { createMemorySnapshotExtension, MEMORY_SNAPSHOT_FORCE_REINJECT } from '../extensions/memorySnapshot'
import { memorySystemPrompt, workerMemoryGuidancePrompt } from './memoryPrompt'
import { createMemoryTool } from './memoryTool'
import { McpConfigService } from './McpConfigService'
import { ensureMcpKernelBridge, type KernelMcpCredentialStore } from './mcpKernelBridge'
import { createMcpCredentialStore } from './mcpCredentialStore'
import {
  closeMcpTransports,
  createRegisteredTransportFactory,
  drainPendingMcpCloses,
  isMcpNotification,
  loadNormalizedMcpConfig,
  mcpLogPath,
  normalizeMcpNotification
} from './mcpSupport'
import type {
  AgentActiveModel,
  AgentAuthOperation,
  AgentAuthType,
  AgentContextUsage,
  AgentCustomGatewaySpec,
  AgentEditorContext,
  AgentForkOrigin,
  AgentGatewayTestResult,
  AgentGlobalMemoryEntry,
  AgentModelFallback,
  AgentModelConnectivityEvent,
  AgentModelConnectivityRunInfo,
  AgentModelConnectivityState,
  AgentModelConnectivityTarget,
  AgentProviderQuota,
  AgentRuntimeSnapshot,
  AgentSessionStats,
  AgentSessionStatus,
  AgentThinkingLevel
} from '../../shared/types/agentRuntime'
import type { AgentTurnFileChanges } from '../../shared/types/agentRuntime'
import {
  AGENT_NO_AVAILABLE_MODEL_MESSAGE,
  type AgentFavoriteModel
} from '../../shared/types/agentRuntime'
import { FILE_MUTATION_TOOLS, SHELL_TOOLS } from './agentFileChangeTracker'
import type { ShellWrites } from './agentWriteCoordinator'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

interface PiModule {
  createAgentSession: typeof createAgentSessionFn
  createMcpExtension: typeof createMcpExtensionFn
  createToolSearchExtension: typeof createToolSearchExtensionFn
  ModelRegistry: typeof ModelRegistryType
  ModelRuntime: typeof ModelRuntimeType
  SessionManager: typeof SessionManagerType
  SettingsManager: typeof SettingsManagerType
}

export interface ActiveSessionEntry extends FileChangeSessionState {
  session: AgentSession
  cwd: string
  permissionMode: PermissionMode
  modelId: string
  providerId: string
  /** 连续运行期间选择的模型；只在下一条用户消息或暂停后显式继续前应用。 */
  nextMessageModel?: ScopedModelPair
  /** 与待生效模型配套的思考强度；运行期间不写回当前 session。 */
  nextMessageThinkingLevel?: AgentThinkingLevel
  createdAt: number
  updatedAt: number
  title?: string
  /** 首个用户回合用于 AI 命名的原始输入（rewind 复用）；rewind 到首轮后清空。 */
  firstUserTurnText?: string
  /** 是否已尝试过 AI 命名（无论成败，每会话只尝试一次，失败保留截断兜底）。 */
  titleGenerationAttempted?: boolean
  /** 生成中的竞态守卫：仅用于防止重复并发触发。 */
  titleGenerationInFlight?: boolean
  isRunning?: boolean
  /** 实际运行起点，未运行或未记录时不显示持续时间。 */
  runStartedAt?: number
  pendingApprovalCount?: number
  /** 自动模式下被审批模型连续拒绝的次数；达到上限后本会话不再走模型审批，
   *  灰色地带回到人工确认（防止被劫持/过度主动的 agent 反复冲撞同一边界）。 */
  consecutiveModelDenials?: number
  /** Short-lived approval verdict cache for identical low-risk checks. */
  modelApprovalCache?: Map<string, { allowed: boolean; at: number }>
  unsubscribe: () => void
  waitingWrites?: Map<string, string>
  /** Active workbench file snapshot staged by prompt() and consumed on before_agent_start. */
  pendingEditorContext?: AgentEditorContext | null
  /** Last workbench context injected into this session's LLM transcript (for diff-only append). */
  lastInjectedEditorContext?: AgentEditorContext | null
  /** Explicit `@conversation` session IDs authorized by the user for this session. */
  explicitlyReferencedSessionIds?: Set<string>
  /** Compact metadata block for user-referenced conversations staged for before_agent_start. */
  pendingReferencedConversationsBlock?: string | null
  /** Last memory snapshot hash injected into this session's transcript (content-addressed re-injection). */
  lastInjectedMemoryHash?: string | null
  /** Pending skill-expanded prompts awaiting delivery/persistence, used to restore exact raw user text. */
  pendingRawUserInputs?: PendingRawUserInput[]
  /** User message entryId -> original raw prompt text before skill expansion. */
  rawUserInputByEntryId?: Map<string, string>
  /** 手动压缩请求已排队：等待当前 run 在 agent_settled 边界结束后执行。 */
  pendingManualCompact?: { instructions?: string }
  /** 压缩执行期间到达的用户消息，compaction_end 后按序补发。 */
  pendingCompactionPrompts?: PendingCompactionPrompt[]
  /** 压缩后补发队列正在投递中（避免重入）。 */
  compactionPromptsDraining?: boolean
  /** 正在 prompt() 管线中、尚未确认进入运行态的投递计数。
   *  pi 的 isIdle 看不见 preflight 窗口，flush 压缩前必须一并复查。 */
  promptIngress?: number
  /** 会话执行相位：llm = LLM 流式生成中；tools = 工具执行中；
   *  settling = 回合间窗口（prepareRequest/压缩前/beforeSettle/重试退避等）。
   *  相位决定追加输入走中断式 steer 还是内核边界注入。 */
  agentPhase?: 'llm' | 'tools' | 'settling'
  /** 当前正在流式生成的 assistant 消息已产出的可见文本（中断打捞用）。 */
  latestPartialText?: string
  /** 与内核 steering/followUp 队列按位镜像的影子队列：
   *  内核队列只存文本，图片附件需在 abort 恢复/单条撤回时找回。 */
  queuedShadowSteer?: QueuedShadowMessage[]
  queuedShadowFollowUp?: QueuedShadowMessage[]
  /** 运行中追加输入的串行化链：中断式 steer 内含 abort→settle→重发窗口，
   *  并发提交必须排队，否则两条消息会各自 abort 互相踩踏。 */
  interruptChain?: Promise<void>
  /** 手动暂停或退避中断时的断点上下文快照（必须在 session.abort() 前同步捕获）。 */
  interruptCheckpoint?: {
    phase: 'llm' | 'tools' | 'settling'
    partialText: string
    modelId: string
    providerId: string
    abortedAt: number
  }
  /** 取消单条排队消息期间抑制 clearQueue/requeue 产生的中间 queue_update 抖动。 */
  suppressQueueUpdates?: boolean
  /** Worker（子 Agent）会话标记：淘汰豁免 + 不作为父会话喂养 subagentService 事件。
   *  独立于 pinnedSessions（那是 UI 挂载语义），retention/销毁由内核统一驱动。 */
  workerOwned?: { workerId: string }
  /** 本 run 内最近一次 assistant 失败消息的错误文本（agent_start 时清零）；
   *  完成系统通知据此区分"完成"与"出错"。重试成功的中间失败会被后续 stop 覆盖。 */
  runLastErrorMessage?: string
}

export interface AgentActiveWorkSummary {
  busySessions: number
  workers: number
  approvals: number
  compaction: number
  queued: number
}

export interface CancelQueuedResult {
  cancelled: boolean
  text?: string
  images?: Array<{ data: string; mimeType: string }>
}

/** wireSession 的 Worker 接线上下文：审批/事件归因路由所需的绑定参数。 */
interface WorkerWireContext {
  workerId: string
  parentSessionId: string
  workerMeta: WorkerMeta
}

export type { ProviderListItem }

const COMPRESSION_STORE_KEY = 'agent_compression'

const MAX_IDLE_ACTIVE_SESSIONS = 4
const MODEL_FALLBACK_NOTICE_TTL_MS = 30_000

type ModelPrefLayer = 'session' | 'pane' | 'legacy'

interface ResolvedActiveModel extends ScopedModelPair {
  modelName: string
  model: Model<Api> | undefined
}

interface PendingModelFallbackNotice {
  fallback: AgentModelFallback
  queuedAt: number
}

/** 压缩进行期间收到的用户消息：pi 此时会硬拒绝 prompt()，
 *  先暂存完整入参，待 compaction_end 后按序补发。 */
interface PendingCompactionPrompt {
  kind?: 'prompt' | 'continue'
  promptText: string
  attachments?: string[]
  streamingBehavior?: 'steer' | 'followUp'
  images?: Array<{ data: string; mimeType: string }>
  editorContext?: AgentEditorContext
  referencedConversations?: AgentReferencedConversation[]
}

/**
 * SubagentService 宿主接口（结构化约定，避免主进程服务间循环依赖）。
 * 内核 worker 实现 SubagentService 时对齐本接口；接线层 setSubagentHost 注入。
 * listWorkers/getWorkerTranscript 的返回元素是 WorkerRecord/消息对象，
 * 此处用 unknown[] 保持解耦——类型契约见 src/shared/types/subagent.ts。
 */
export interface SubagentHostApi {
  listWorkers(parentSessionId: string): Promise<unknown[]>
  getWorkerTranscript(workerId: string): Promise<unknown[]>
  steerWorker(workerId: string, message: string, source: 'user' | 'agent'): Promise<void>
  abortWorker(workerId: string): Promise<void>
  resumeWorker(workerId: string, prompt: string): Promise<unknown>
}

export type CustomGatewaySpec = AgentCustomGatewaySpec

export class AgentSessionService {
  private sessionsDir: string
  private readonly sessionAssets: AgentSessionAssets
  private agentDir: string
  private skillDirCandidates: string[]
  private permissionEngine: PermissionEngine
  private notificationManager: AgentNotificationManager
  private workspaceConfigService: AgentWorkspaceConfigService
  private sessionNamingService: AgentSessionNamingService
  private modelApprovalCoordinator: AgentModelApprovalCoordinator
  private historyService: AgentSessionHistoryService
  private readonly recallService: AgentConversationRecallService
  private readonly providers: AgentProviderService
  private readonly catalog: AgentModelCatalog
  private connectivityService: ModelConnectivityService
  private mcpConfigService: McpConfigService
  private cuaDriverHost: CuaDriverHost
  private computerUseIndicator: ComputerUseIndicator
  private flowProxyResolver: (() => Promise<string | null>) | null = null
  private cachedFlowProxyUrl: string | null = null
  private agentReachProxyResolver: (() => Promise<string | null>) | null = null
  private cachedAgentReachProxyUrl: string | null = null
  private mcpCredentialStore: KernelMcpCredentialStore | null = null
  private mcpBridgeError: string | null = null
  private defaultBaseUrls = new Map<string, string>()
  private pi: PiModule | null = null
  private modelRuntime: ModelRuntimeType | null = null
  private modelRegistry: ModelRegistryType | null = null
  private deviceSettingsManager: SettingsManagerType | null = null
  private activeSessions = new Map<string, ActiveSessionEntry>()
  private modelMutationChains = new Map<string, Promise<void>>()
  /** 模型失效自动回退的一次性提示：按作用域暂存，由下一次带作用域的快照/状态读取交付给 UI。 */
  private pendingModelFallbackNotices = new Map<string, PendingModelFallbackNotice>()
  private readonly fileTransactions: AgentFileTransactions
  private readonly events: AgentSessionEvents
  /** UI 挂载中（pinned）的会话：不被 MAX_IDLE_ACTIVE_SESSIONS 空闲淘汰。 */
  private pinnedSessions = new Set<string>()
  private readonly HISTORY_PINNED_SESSIONS_KEY = 'agent_pinned_history_session_ids'

  /**
   * Worker（子 Agent）会话列表过滤开关。默认 false 保持现状行为；
   * SubagentService 接线后由集成层置 true——此后 listSessions 不再把
   * 带 worker_origin 标记的内部会话暴露给 HistoryDrawer。
   */
  private workerSessionsHidden = false

  /** 启用/停用 Worker 会话的列表过滤（接线层调用）。 */
  public setWorkerSessionsHidden(hidden: boolean): void {
    this.workerSessionsHidden = hidden
  }

  /** Worker（子 Agent）内核。构造时创建——deps 全部闭包引用 this，
   *  实际装配在派发时才发生，与 modelRuntime 初始化时序解耦。 */
  private readonly subagentService: SubagentService
  /** workerId → worker 自己的 pi 会话 id：内核释放会话后补记集成侧条目的反向索引。 */
  private readonly workerIdToSessionId = new Map<string, string>()

  // Worker（子 Agent）宿主占位：SubagentService 接线时注入。
  private subagentHost: SubagentHostApi | null = null

  /** 由集成层接线调用：注入 SubagentService 实例（结构化类型，避免内核循环依赖）。 */
  public setSubagentHost(host: SubagentHostApi): void {
    this.subagentHost = host
  }

  /** Worker 内核是否已接线。 */
  public hasSubagentHost(): boolean {
    return this.subagentHost != null
  }

  private requireSubagentHost(): SubagentHostApi {
    if (!this.subagentHost) {
      throw new Error('worker service not wired')
    }
    return this.subagentHost
  }

  /** IPC 委托：列出父会话名下的 Worker 记录。 */
  public async workerList(parentSessionId: string): Promise<unknown[]> {
    return this.requireSubagentHost().listWorkers(parentSessionId)
  }

  /** IPC 委托：加载 Worker 完整 transcript（与 sanitizeMessagesForDisplay 同构）。 */
  public async workerTranscript(workerId: string): Promise<unknown[]> {
    return this.requireSubagentHost().getWorkerTranscript(workerId)
  }

  /** IPC 委托：用户直达转向（主 Agent 的 steer 在进程内直连内核，不经此路径）。 */
  public async workerSteer(workerId: string, message: string): Promise<void> {
    await this.requireSubagentHost().steerWorker(workerId, message, 'user')
  }

  /** IPC 委托：停止运行中/排队中的 Worker。 */
  public async workerAbort(workerId: string): Promise<void> {
    await this.requireSubagentHost().abortWorker(workerId)
  }

  /** IPC 委托：用户经 UI 触发的续跑（主要用于回答 ask_parent 挂起）。 */
  public async workerResume(workerId: string, prompt: string): Promise<unknown> {
    return this.requireSubagentHost().resumeWorker(workerId, prompt)
  }

  // SubagentService 集成：deps 实现与宿主适配

  /** Worker 会话查询入口（集成侧其他方法需要注册表视图时使用）。 */
  public getSubagentService(): SubagentService {
    return this.subagentService
  }

  public getActiveWorkSummary(): AgentActiveWorkSummary {
    let busySessions = 0
    let approvals = 0
    let compaction = 0
    let queued = 0
    for (const [sessionId, entry] of this.activeSessions) {
      if (this.isSessionBusyEntry(entry, sessionId)) busySessions += 1
      approvals += entry.pendingApprovalCount ?? 0
      if (
        entry.session.isCompacting ||
        (entry.pendingCompactionPrompts?.length ?? 0) > 0 ||
        entry.compactionPromptsDraining
      ) {
        compaction += 1
      }
      queued +=
        (entry.queuedShadowSteer?.length ?? 0) +
        (entry.queuedShadowFollowUp?.length ?? 0) +
        (entry.pendingManualCompact ? 1 : 0)
    }
    return {
      busySessions,
      workers: this.subagentService.getActiveWorkCount(),
      approvals,
      compaction,
      queued
    }
  }

  /**
   * Worker 子会话装配：
   * 进程内 createAgentSession，复用父会话 modelRuntime/settingsManager 形态，
   * 会话文件落同一 sessionsDir，wireSession 同款接线（审批归因/事件归因）。
   */
  private async assembleWorkerChild(params: ChildAssemblyParams): Promise<ChildSessionHandle> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }
    const { SessionManager, createAgentSession } = await this.getPi()

    const cwd = params.cwd
    const sessionManager = SessionManager.create(cwd, this.sessionsDir, undefined, this.sessionAssets.imageCodec(() => true))
    const workerSessionId = sessionManager.getSessionId()
    const saveAsset = this.sessionAssets.forSession(workerSessionId, true)

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    // 系统提示词装配：身份层 = pi 基座 + env/阅读/记忆指引（与父会话同款
    // 前缀，复用推理引擎前缀缓存）；元信息层 = active_agent；角色层 =
    // <agent_instructions>。上下文层省略（cwd 恒等于父会话）。
    const workerSystemEntries = [
      envPrompt,
      fileReadingGuidancePrompt(),
      workerMemoryGuidancePrompt(),
      '<active_agent name="worker"/>',
      `<agent_instructions>\n${params.roleInstructions}\n</agent_instructions>`
    ]

    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: workerSystemEntries,
      extraSkillDirs: this.workspaceConfigService.getExtraSkillDirs(),
      bundledSkillDirs: this.workspaceConfigService.getBundledSkillDirs(),
      // 与主会话同款剥离：worker 经共享 buildCompressionExtensions 同样收到
      // 新鲜的 <memory_snapshot> 索引区，原生链再冻结一份就是双倍上下文。
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(workerSessionId, cwd)
    })
    await resourceLoader.reload()

    const modelObj = this.resolveWorkerModelObject(params)

    // customTools：父会话同款工厂产物 + 内核预构的子侧协议工具（notify/ask）。
    // 严格 allowlist 语义下 customTools 同样被 tools 过滤，这里先自行过滤——
    // 防御 pi 语义漂移的显式边界（幂等：正确实现下过滤是 no-op）。
    const shellToolDef = await this.shellCustomTool(cwd)
    const factoryTools = [
      await createWebSearchTool({ getDefaultPlatform: () => this.getWebSearchPlatform() }),
      await createWebFetchTool(saveAsset),
      await createImageGenTool(cwd),
      shellToolDef as unknown,
      ...(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), cwd, true, workerSessionId)) as unknown[],
      ...(await createWebAiTools(cwd)) as unknown[]
    ]
    const allCustom = [...factoryTools, ...(params.childToolDefinitions as unknown[])]
    const customTools = params.tools === null
      ? allCustom
      : allCustom.filter((tool) => {
          const name = (tool as { name?: string }).name
          return typeof name === 'string' && (params.tools as readonly string[]).includes(name)
        })

    const { session } = await createAgentSession({
      cwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(params.parentSessionId, this.ownerOfSession(params.parentSessionId)),
      sessionManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(cwd, this.agentDir),
      excludeTools: [...excludedShellTools(), ...params.excludeTools],
      tools: params.tools === null ? shellToolModifiers() : [...params.tools],
      customTools: customTools as never[]
    })

    await this.bindMcpExtensions(workerSessionId, session)

    // permissionMode 快照：派发时父会话的模式，不随父会话后续切换变化。
    const parentEntry = this.activeSessions.get(params.parentSessionId)
    const parentMode = parentEntry?.permissionMode ?? this.resolvePermissionMode(params.parentSessionId, undefined)

    this.wireSession(workerSessionId, session, cwd, parentMode, {
      workerId: params.workerId,
      parentSessionId: params.parentSessionId,
      workerMeta: {
        type: params.workerType.id,
        description: params.description,
        parentSessionId: params.parentSessionId
      }
    })
    this.workerIdToSessionId.set(params.workerId, workerSessionId)

    // worker_origin 身份条目：不写 pi header.parentSession——
    // 那是 fork 血统；自定义条目是 HistoryDrawer 过滤与级联清理的唯一事实源。
    try {
      session.sessionManager.appendCustomEntry(WORKER_ORIGIN_CUSTOM_TYPE, {
        workerId: params.workerId,
        parentSessionId: params.parentSessionId,
        workerType: params.workerType.id,
        description: params.description
      } satisfies WorkerOriginCustomData)
    } catch {
      // Best-effort：过滤失效最坏是 worker 会话出现在列表，装配本身不失败。
    }

    return {
      session,
      workerSessionId,
      outputFile: sessionManager.getSessionFile(),
      model: modelObj
        ? {
            providerId: (modelObj as { provider?: string }).provider ?? '',
            modelId: modelObj.id,
            name: (modelObj as { name?: string }).name
          }
        : undefined
    }
  }

  /** Worker 模型解析：完整 "provider/model" 覆盖优先，查不到或不合法回退继承父会话模型。 */
  private resolveWorkerModelObject(params: ChildAssemblyParams): Model<Api> | undefined {
    const raw = params.modelId?.trim()
    if (raw) {
      const slashIdx = raw.indexOf('/')
      if (slashIdx > 0 && slashIdx < raw.length - 1) {
        const providerId = raw.slice(0, slashIdx)
        const modelId = raw.slice(slashIdx + 1)
        const hit = this.modelRegistry?.find(providerId, modelId)
        if (hit) return hit as unknown as Model<Api>
      }
    }
    const parentOwner = this.ownerOfSession(params.parentSessionId)
    return this.getActiveModelObject(params.parentSessionId, parentOwner) as unknown as Model<Api> | undefined
  }

  /**
   * list_models 工具后端：为指定父会话装配模型清单文本。
   * 活跃模型与 Worker 继承走完全相同的解析路径（getActiveModelObject + 会话 owner），
   * 因此首行就是"不传 model 时 Worker 实际会用什么"的准确答案。
   * 清单只含已启用供应商中已配置凭证的 chat 模型（snapshot 语义），与收藏/最近
   * 共用同一份过滤，保证列出的每个 ID 都能直接被 subagent 的 model 参数使用。
   */
  public describeAvailableModels(parentSessionId: string, params: ModelListingParams): string {
    const runtime = this.modelRuntime
    if (!runtime) return 'Agent 运行时尚未初始化，无法查询模型清单。'
    const parentOwner = this.ownerOfSession(parentSessionId)
    const active = this.getActiveModelObject(parentSessionId, parentOwner) as unknown as Model<Api> | undefined
    const disabled = this.catalog.getDisabledProviderIds()
    const models = runtime.getAvailableSnapshot().filter((model) => !disabled.has(model.provider))
    return formatModelListing(
      {
        active,
        activeProviderId: active?.provider ?? '',
        models,
        favorites: this.getFavoriteModels(),
        recent: this.catalog.getRecentModels()
      },
      params
    )
  }

  /**
   * ParentHandle：通知汇点 + 压缩状态查询。惰性解析——父会话不在内存
   * （被淘汰/未恢复）返回 undefined，内核据此拒绝派发并放弃通知投递。
   */
  private buildParentHandle(parentSessionId: string): ParentHandle | undefined {
    const active = this.activeSessions.get(parentSessionId)
    if (!active) return undefined
    const cwd = active.cwd
    return {
      sessionId: parentSessionId,
      cwd,
      sendCustomMessage: (message, options) => {
        // 句柄生成后父会话可能已被淘汰：逐次复查。followUp 投递不可召回，
        // 向已销毁会话投递不如丢失（丢失可在 resume 后由后续通知覆盖）。
        const entry = this.activeSessions.get(parentSessionId)
        if (!entry) return
        void entry.session.sendCustomMessage(message, options).catch((err) => {
          console.error('[subagent] parent sendCustomMessage failed:', err)
        })
      },
      isCompacting: () => this.activeSessions.get(parentSessionId)?.session.isCompacting ?? true,
      hasPendingCompactionWork: () => {
        const entry = this.activeSessions.get(parentSessionId)
        if (!entry) return true
        return Boolean(
          entry.pendingManualCompact ||
          (entry.pendingCompactionPrompts?.length ?? 0) > 0 ||
          entry.compactionPromptsDraining
        )
      }
    }
  }

  /**
   * worker-changed 广播 + 集成侧维护钩子：
   * ① 内核释放 worker 会话（retention sweep / 销毁级联）后，集成侧条目补记清理——
   *    pi 会话 dispose 内核已做，这里只摘 activeSessions/索引；
   * ② 渲染层按 parentSessionId 路由订阅。
   * usage 心跳内核侧已 1s 节流（emitUsageThrottled），此处直接转发不再叠加节流。
   */
  private handleWorkerChanged(payload: WorkerChangedPayload): void {
    if (payload.worker.sessionReleased || payload.kind === 'removed') {
      this.cleanupWorkerSessionEntry(payload.worker.id, payload.worker.workerSessionId)
    }
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:worker-changed', payload)
    }
  }

  /** 摘除 worker 会话的集成侧簿记（不重复 dispose——pi 会话生命周期归内核）。
   *  定位顺序：① payload 快照里的 workerSessionId（'removed' 时会话仍挂在记录上）；
   *  ② workerIdToSessionId 反查（retention sweep 释放后快照已丢 session 引用）；
   *  ③ activeSessions 按 workerOwned 扫描兜底（前两者的时序竞争安全网）。 */
  private cleanupWorkerSessionEntry(workerId: string, workerSessionIdHint?: string): void {
    const candidates = new Set<string>()
    if (workerSessionIdHint) candidates.add(workerSessionIdHint)
    const mapped = this.workerIdToSessionId.get(workerId)
    if (mapped) candidates.add(mapped)
    for (const [id, entry] of this.activeSessions.entries()) {
      if (entry.workerOwned?.workerId === workerId) candidates.add(id)
    }
    this.workerIdToSessionId.delete(workerId)
    for (const workerSessionId of candidates) {
      const entry = this.activeSessions.get(workerSessionId)
      if (!entry) continue
      this.events.clearPendingMessageUpdate(workerSessionId)
      this.fileTransactions.endScan(entry.scanWindow)
      this.fileTransactions.cancelSession(workerSessionId)
      // pi dispose 不会关闭 MCP transport，需在释放 worker 前显式关闭。
      void closeMcpTransports(workerSessionId)
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(workerSessionId)
      this.computerUseIndicator.end(workerSessionId)
      getBrowserUseService()?.endControlSession(workerSessionId)
    }
  }

  /**
   * SubagentHostApi 适配：内核接口（同步 abort/spawn 形态 resume、无 transcript）
   * 与占位契约（async/独立 resume/含 transcript）之间的桥。失败语义统一 throw——
   * IPC handler 的 try/catch 转成 { success:false, error } 呈现给用户。
   */
  private createSubagentHostAdapter(): SubagentHostApi {
    const service = this.subagentService
    return {
      listWorkers: (parentSessionId) =>
        Promise.resolve(service.listByParent(parentSessionId).map((entry) => service.toRecord(entry))),
      getWorkerTranscript: (workerId) => this.loadWorkerTranscript(workerId),
      steerWorker: async (workerId, message, source) => {
        const result = await service.steerWorker(workerId, message, source)
        if (!result.ok) throw new Error(result.text)
      },
      abortWorker: (workerId) => {
        if (!service.getWorker(workerId)) throw new Error(`找不到 Worker：${workerId}`)
        service.abortWorker(workerId)
        return Promise.resolve()
      },
      resumeWorker: (workerId, prompt) => {
        const entry = service.getWorker(workerId)
        if (!entry) throw new Error(`找不到 Worker：${workerId}`)
        // 用户经 UI 续跑（回答 ask_parent 等）按后台语义执行：
        // 完成时父会话收到通知并整合答案——用户不是收集载体。
        const outcome = service.spawnWorker({
          parentSessionId: entry.parentSessionId,
          workerType: entry.type,
          prompt,
          resumeWorkerId: workerId,
          runInBackground: true
        })
        if (outcome.error) throw new Error(outcome.error)
        return Promise.resolve({ workerId: outcome.workerId, status: outcome.status, notes: outcome.notes })
      }
    }
  }

  /**
   * Worker 生命周期累计变更文件数（跨回合去重并集大小）。
   * 内核在 finishRun 时快照；仅活会话有账（文件变更簿记本就只挂在内存条目上，
   * 释放/淘汰后不再增长，快照值已在此前固化）。
   */
  private workerFilesChangedCount(workerId: string): number | undefined {
    const candidates = new Set<string>()
    const mapped = this.workerIdToSessionId.get(workerId)
    if (mapped) candidates.add(mapped)
    for (const [id, entry] of this.activeSessions.entries()) {
      if (entry.workerOwned?.workerId === workerId) candidates.add(id)
    }
    let count: number | undefined
    for (const id of candidates) {
      const size = this.activeSessions.get(id)?.filesChangedPaths?.size
      if (size !== undefined && (count === undefined || size > count)) count = size
    }
    return count
  }

  /**
   * 终局文件计数必须等 pendingFileChangePersist 落账；同步读取会漏掉
   * 快速结束 worker 的末轮变更。两遍读取防链在 await 期间被重置，
   * 1500ms 超时兜底，计数缺位优于终局悬挂。
   */
  private async waitWorkerFilesChanged(workerId: string): Promise<number | undefined> {
    const candidates = new Set<string>()
    const mapped = this.workerIdToSessionId.get(workerId)
    if (mapped) candidates.add(mapped)
    for (const [id, entry] of this.activeSessions.entries()) {
      if (entry.workerOwned?.workerId === workerId) candidates.add(id)
    }
    const settle = async (sessionId: string): Promise<void> => {
      for (let pass = 0; pass < 2; pass++) {
        const pending = this.activeSessions.get(sessionId)?.pendingFileChangePersist
        if (!pending) return
        await Promise.race([pending.catch(() => undefined), new Promise<void>((r) => setTimeout(r, 1500))])
      }
    }
    await Promise.all([...candidates].map((id) => settle(id)))
    return this.workerFilesChangedCount(workerId)
  }

  /**
   * Worker transcript 加载，与 sanitizeMessagesForDisplay 同构。
   * 活会话走内存（agent.state.messages）；已释放会话从 outputFile 磁盘只读解析。
   * 内核不做跨重启映射持久化——注册表丢失即 404，UI 隐藏查看入口。
   */
  private async loadWorkerTranscript(workerId: string): Promise<unknown[]> {
    const workerEntry = this.subagentService.getWorker(workerId)
    if (!workerEntry) throw new Error(`找不到 Worker：${workerId}`)

    const liveHandle = workerEntry.session
    if (liveHandle && !workerEntry.sessionReleased) {
      const active = this.activeSessions.get(liveHandle.workerSessionId)
      if (active) return sanitizeMessagesForDisplay(active)
    }

    const outputFile = workerEntry.outputFile
    if (!outputFile || !existsSync(outputFile)) {
      throw new Error(`Worker ${workerId} 的过程记录不可用（会话未落盘或已清理）`)
    }
    const { SessionManager } = await this.getPi()
    const manager = SessionManager.open(outputFile, this.sessionsDir, undefined, this.sessionAssets.imageCodec())
    const entries = manager.buildContextEntries()
    // 只取 message 条目。磁盘 custom_message（worker 通报/预算警告等）不重建——
    // 渲染层 convertPiMessages 硬过滤非 user/assistant 角色，role:'custom' 永远
    // 到不了渲染层，重建是死代码。
    return entries
      .filter((entry) => entry.type === 'message')
      .map((entry) => {
        return (entry as { message: unknown }).message
      })
  }

  /**
   * 父会话三工具（subagent/worker_result/worker_steer）工厂：
   * 按 sessionId 闭包绑定派发委托——工具 execute 在 pi 并行工具管线内运行，
   * 前台等待可以交还给后台通知通道，让父 Agent 先处理用户的插入消息。
   */
  private async createParentWorkerToolSet(parentSessionId: string): Promise<unknown[]> {
    const service = this.subagentService
    const tools = await createParentWorkerTools({
      quotaSummary: () => service.quotaSummaryText(),
      spawn: (params) => service.spawnWorker({ ...params, parentSessionId }),
      waitForResult: (workerId, signal) => {
        // 并行工具可能在用户消息入队后才获批并启动，也要交还当前工具回合。
        if (this.activeSessions.get(parentSessionId)?.session.getSteeringMessages().length) {
          service.continueForegroundWorkersInBackground(parentSessionId)
        }
        return service.waitForResult(workerId, signal)
      },
      getResult: (workerId) => service.getResult(workerId),
      steer: (workerId, message) => service.steerWorker(workerId, message, 'agent'),
      listModels: (params) => this.describeAvailableModels(parentSessionId, params)
    })
    return tools as unknown[]
  }

  private async createRecallToolSet(sessionId: string, cwd: string): Promise<unknown[]> {
    const tools = await createConversationRecallTools(this.recallService, {
      callerSessionId: sessionId,
      callerCwd: cwd,
      callerRole: 'main',
      getExplicitlyReferencedSessionIds: () =>
        this.activeSessions.get(sessionId)?.explicitlyReferencedSessionIds ?? new Set<string>()
    })
    return tools as unknown[]
  }

  private loadExplicitlyReferencedSessionIds(sessionManager: HistorySessionManagerLike): Set<string> {
    const grants = new Set<string>()
    try {
      for (const entry of sessionManager.getBranch()) {
        if (entry.type === 'custom' && entry.customType === REFERENCED_SESSION_GRANTS_CUSTOM_TYPE) {
          const data = entry.data as { sessionIds?: unknown } | undefined
          if (Array.isArray(data?.sessionIds)) {
            for (const id of data.sessionIds) {
              if (typeof id === 'string' && id.trim()) grants.add(id.trim())
            }
          }
        }
      }
    } catch {
      // Best-effort grant hydration
    }
    return grants
  }

  private async stageReferencedConversations(
    active: ActiveSessionEntry,
    promptText: string,
    referencedConversations?: AgentReferencedConversation[]
  ): Promise<void> {
    const textIds = extractConversationReferencesFromText(promptText)
    const explicitIds = (referencedConversations ?? []).map((r) => r.sessionId).filter(Boolean)
    const combined = [...new Set([...explicitIds, ...textIds])]
    if (combined.length === 0) {
      active.pendingReferencedConversationsBlock = null
      return
    }
    const result = await this.recallService.buildReferencedConversationContextBlock(
      active.cwd,
      combined
    )
    if (result.authorizedIds.length > 0) {
      active.explicitlyReferencedSessionIds ??= new Set()
      const newlyAdded: string[] = []
      for (const id of result.authorizedIds) {
        if (!active.explicitlyReferencedSessionIds.has(id)) {
          active.explicitlyReferencedSessionIds.add(id)
          newlyAdded.push(id)
        }
      }
      if (newlyAdded.length > 0) {
        try {
          active.session.sessionManager.appendCustomEntry(REFERENCED_SESSION_GRANTS_CUSTOM_TYPE, {
            sessionIds: newlyAdded
          })
        } catch {
          // Best-effort persistence across resume/fork
        }
      }
    }
    active.pendingReferencedConversationsBlock = result.contextBlock
  }

  public getConversationRecallConfig(): AgentConversationRecallConfigView {
    return this.recallService.getConfigView()
  }

  public setConversationRecallConfig(
    patch: Partial<AgentConversationRecallConfig>
  ): AgentConversationRecallConfigView {
    return this.recallService.setConfig(patch)
  }

  public rebuildConversationRecallIndex(): Promise<AgentConversationRecallIndexStats> {
    return this.recallService.rebuildIndex()
  }

  public searchConversationsForPicker(
    params: AgentConversationPickerQuery
  ): Promise<AgentConversationPickerHit[]> {
    return this.recallService.searchForPicker(params)
  }

  // 会话/面板级配置持久化：按 会话级 → 面板级 → 旧全局 回落，
  // 迁移期仍写入旧全局键，保证老会话可恢复。
  private readScoped<T>(
    key: 'currentSessionId' | 'permissionMode' | 'providerId' | 'modelId' | 'thinkingLevel',
    sessionId?: string,
    ownerId?: string
  ): T | undefined {
    if (sessionId) {
      const scoped = this.store.get(`agent_session_prefs.${sessionId}.${key}`)
      if (scoped !== undefined) return scoped as T
    }
    if (ownerId) {
      const scoped = this.store.get(`agent_pane_prefs.${ownerId}.${key}`)
      if (scoped !== undefined) return scoped as T
    }
    return undefined
  }

  private writeSessionPref(key: 'currentSessionId' | 'permissionMode' | 'providerId' | 'modelId' | 'thinkingLevel', sessionId: string, value: unknown): void {
    this.store.set(`agent_session_prefs.${sessionId}.${key}`, value)
  }

  /** ownerId 存在写面板级并写会话级；两者都缺失时仅内存生效、不落盘。
   *  旧全局键（agent_permission_mode 等）不携带归属信息，写入会跨面板互相污染，
   *  因此彻底切断写入路径；存量旧全局值仅由读取侧作为面板隔离前的最后兜底
   *  （resolvePermissionMode / resolveThinkingLevel / getActiveModelObject 的只读回落）。 */
  private writeConfigPref(
    key: 'permissionMode' | 'providerId' | 'modelId' | 'thinkingLevel',
    value: unknown,
    sessionId?: string,
    ownerId?: string
  ): void {
    if (sessionId) this.writeSessionPref(key, sessionId, value)
    if (ownerId) {
      this.store.set(`agent_pane_prefs.${ownerId}.${key}`, value)
    }
  }

  private writeCurrentSession(sessionId: string, ownerId?: string): void {
    if (ownerId) {
      this.store.set(`agent_pane_prefs.${ownerId}.currentSessionId`, sessionId)
      return
    }
    this.store.set('agent_current_session', sessionId)
  }

  /** 读取 thinking level：会话级 → 面板级 → 旧全局 → 默认。 */
  private resolveThinkingLevel(sessionId?: string, ownerId?: string): ThinkingLevel {
    const scoped = this.readScoped<string>('thinkingLevel', sessionId, ownerId)
    const legacy = scoped ?? (this.store.get('agent_thinking_level') as string | undefined)
    const levels: AgentThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    return typeof legacy === 'string' && levels.includes(legacy as AgentThinkingLevel)
      ? (legacy as ThinkingLevel)
      : 'medium'
  }

  private resolvePermissionMode(sessionId?: string, ownerId?: string): PermissionMode {
    const scoped = this.readScoped<string>('permissionMode', sessionId, ownerId)
    const stored = scoped ?? (this.store.get('agent_permission_mode') as string | undefined)
    if (typeof stored !== 'string') return 'auto'
    return parseMode(stored)
  }

  private reportWaiting(sessionId: string, active: ActiveSessionEntry, id: string, name: string, waiting: boolean): void {
    active.waitingWrites ??= new Map()
    if (waiting) active.waitingWrites.set(id, name)
    else active.waitingWrites.delete(id)
    const toolName = active.waitingWrites.values().next().value
    const wc = this.getWebContents()
    if (!wc || wc.isDestroyed()) return
    try {
      wc.send('agent:workspace-lease', {
        sessionId, cwd: active.cwd, status: toolName ? 'waiting' : 'acquired', toolName
      })
    } catch {
      // 关闭窗口时通知可能失败，不影响资源交接。
    }
  }

  constructor(
    private store: Store<Record<string, unknown>>,
    private getWebContents: () => WebContents | null
  ) {
    const isDev = basename(store.path).includes('-dev')
    const baseDir = join(dirname(store.path), 'history', ...(isDev ? ['dev'] : []))
    this.sessionsDir = join(baseDir, 'agent-sessions')
    this.sessionAssets = new AgentSessionAssets(this.sessionsDir)
    // Agent config lives in the app's own data directory (multideck/agent/),
    // not pi's default ~/.pi/agent — keeps credentials, models, settings and
    // global skills self-contained. AgentResourceLoader sets `noSkills: true`
    // and mounts `agentDir/skills`, opted-in extraSkillDirs, project-local
    // dirs (excluding unchecked ~/.agents/skills), and bundled skills explicitly.
    this.agentDir = join(dirname(store.path), 'agent')
    // Optional extra global-skill roots the user can opt into. Presets follow
    // common agent-skill conventions; any custom absolute path is allowed.
    this.skillDirCandidates = [
      join(this.agentDir, 'skills'),
      join(homedir(), '.agents', 'skills'),
      join(homedir(), '.claude', 'skills'),
      join(homedir(), '.pi', 'agent', 'skills')
    ]

    this.fileTransactions = new AgentFileTransactions(this.sessionsDir, this.agentDir, (id) => this.activeSessions.get(id))
    this.events = new AgentSessionEvents({
      sessionsDir: this.sessionsDir,
      getWebContents,
      getSessionStatus: (id) => this.getSessionStatus(id),
      getQueue: (id) => this.activeSessions.get(id)
    })

    this.catalog = new AgentModelCatalog({
      store,
      getRuntime: () => this.modelRuntime,
      getRegistry: () => this.modelRegistry,
      listCustomGateways: () => this.listCustomGateways(),
      defaultBaseUrls: this.defaultBaseUrls,
      getRuntimeSnapshot: () => this.getRuntimeSnapshot(),
      onChanged: () => this.sendRuntimeChanged('refresh')
    })

    this.workspaceConfigService = new AgentWorkspaceConfigService({
      store,
      agentDir: this.agentDir,
      skillDirCandidates: this.skillDirCandidates,
      getFallbackCwd: () => this.activeSessions.values().next().value?.cwd ?? process.cwd(),
      getBundledSkillsRoot: () => getBundledSkillsRoot()
    })

    this.historyService = new AgentSessionHistoryService({
      sessionsDir: this.sessionsDir,
      getPi: () => this.getPi(),
      getActiveSession: (sessionId) => this.activeSessions.get(sessionId),
      listActiveSessions: () => this.activeSessions.entries(),
      getWorkerSessionsHidden: () => this.workerSessionsHidden,
      getPendingApprovalCount: (sessionId) => this.permissionEngine.getPendingApprovalCount(sessionId),
      readHistoryPinnedSessionIds: () => this.readHistoryPinnedSessionIds(),
      readNextMessageModel: (sessionId) => this.readNextMessageModel(sessionId),
      extractUserText,
      loadRawUserInputsFromSession
    })

    this.recallService = new AgentConversationRecallService({
      sessionsDir: this.sessionsDir,
      findSessionFile: (sessionId) => this.findSessionFile(sessionId),
      getStoreValue: (key) => this.store.get(key),
      setStoreValue: (key, value) => {
        this.store.set(key, value)
      },
      liveProvider: {
        getLiveSnapshot: (sessionId) => {
          const active = this.activeSessions.get(sessionId)
          if (!active || active.workerOwned) return null
          try {
            const sm = active.session.sessionManager
            const branch = sm.getBranch()
            return buildLiveSessionSnapshot({
              sessionId,
              filePath: sm.getSessionFile() ?? '',
              cwd: active.cwd,
              title: active.title,
              sessionName: sm.getSessionName(),
              branch,
              leafId: sm.getLeafId() ?? null,
              rawInputs: active.rawUserInputByEntryId,
              createdAt: active.createdAt,
              updatedAt: active.updatedAt,
              isRunning: Boolean(active.isRunning || active.session.isStreaming)
            })
          } catch {
            return null
          }
        },
        listLiveSessionIds: () => {
          const ids: string[] = []
          for (const [id, entry] of this.activeSessions.entries()) {
            if (!entry.workerOwned) ids.push(id)
          }
          return ids
        }
      }
    })

    this.sessionNamingService = new AgentSessionNamingService({
      store,
      sessionsDir: this.sessionsDir,
      getPi: () => this.getPi(),
      getModelRegistry: () => this.modelRegistry,
      findConfiguredModel: (ref) => this.findConfiguredModel(ref),
      levelsForModel: (model) => this.catalog.levelsForModel(model),
      resolveThinkingLevelForModel: (model, configured, preferred) =>
        this.resolveThinkingLevelForModel(model, configured, preferred),
      withTimeout: (promise, ms, label) => this.withTimeout(promise, ms, label),
      getActiveSession: (sessionId) => this.activeSessions.get(sessionId),
      extractUserText,
      findSessionFile: (sessionId) => this.findSessionFile(sessionId),
      listSessions: () => this.listSessions(),
      onSessionRenamed: (sessionId) => this.recallService.markSessionDirty(sessionId)
    })

    this.modelApprovalCoordinator = new AgentModelApprovalCoordinator({
      store,
      getModelRegistry: () => this.modelRegistry,
      findConfiguredModel: (ref) => this.findConfiguredModel(ref),
      levelsForModel: (model) => this.catalog.levelsForModel(model),
      resolveThinkingLevelForModel: (model, configured, preferred) =>
        this.resolveThinkingLevelForModel(model, configured, preferred),
      withTimeout: (promise, ms, label) => this.withTimeout(promise, ms, label),
      getActiveSession: (sessionId) => this.activeSessions.get(sessionId),
      extractUserText
    })

    this.notificationManager = new AgentNotificationManager({
      store,
      getWebContents,
      focusWindow: (win) => showAndFocusWindow(win),
      getActiveSessionTitle: (sessionId) => this.activeSessions.get(sessionId)?.title,
      resolveLiveSessionTitle: (sessionId) => {
        const active = this.activeSessions.get(sessionId)
        return active ? this.resolveLiveSessionTitle(sessionId, active) : '新会话'
      },
      extractTextParts,
      isNotificationSupported: () => Notification.isSupported(),
      createNotification: (options) => new Notification(options),
      windowFromWebContents: (wc) => BrowserWindow.fromWebContents(wc)
    })

    this.permissionEngine = new PermissionEngine(
      store,
      (req: ApprovalRequest) => {
        this.sendApprovalRequest(req)
        this.maybeNotifyApprovalRequired(req)
      },
      async () => {
        // Adapter for the AST helper: reuse pi's own shell detector and
        // translate {shell,args} → {exe,args}.
        await this.resolveShellConfigForPrompt()
        const cfg = this.piShellConfig
        // Fall back to the Windows-bundled powershell.exe when pi's detector
        // fails (no pwsh on PATH, dev env quirk) — AST helper must not die
        // just because the optional shell was undetected.
        const shell =
          cfg?.shell ||
          (process.platform === 'win32'
            ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
            : '/bin/sh')
        const args =
          cfg?.args ??
          (process.platform === 'win32'
            ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']
            : ['-c'])
        if (!shell) throw new Error('shell unavailable')
        return { exe: shell, args }
      },
      [
        join(this.agentDir, 'auth.json'),
        join(this.agentDir, 'models.json'),
        join(this.agentDir, 'mcp.json'),
        join(this.agentDir, 'mcp-auth.json'),
        join(this.agentDir, 'bin'),
        join(this.agentDir, 'plugins'),
        ...(this.flowProfileProtectedRoots()),
        ...(this.agentReachProtectedRoots()),
        this.store.path,
        join(dirname(this.store.path), 'Partitions')
      ],
      (event: ApprovalSettledEvent) => {
        this.sendApprovalSettled(event)
      }
    )
    this.connectivityService = new ModelConnectivityService({
      findModel: (providerId, modelId) =>
        this.modelRegistry?.find(providerId, modelId) as Model<Api> | undefined,
      hasConfiguredAuth: (model) => this.modelRegistry?.hasConfiguredAuth(model) ?? false,
      getApiKeyAndHeaders: (model) =>
        this.modelRegistry
          ? this.modelRegistry.getApiKeyAndHeaders(model)
          : Promise.resolve({ ok: false, error: '模型目录尚未就绪' }),
      resolveThinkingLevel: (model) => this.resolveThinkingLevelForModel(model, null, 'off'),
      streamSimple: (model, context, options) => {
        if (!this.modelRegistry) throw new Error('模型目录尚未就绪')
        return this.modelRegistry.streamSimple(model, context, options)
      },
      onEvent: (event) => this.sendModelConnectivityUpdated(event)
    })
    this.providers = new AgentProviderService({
      store,
      agentDir: this.agentDir,
      getRuntime: () => this.modelRuntime,
      getRegistry: () => this.modelRegistry,
      catalog: this.catalog,
      defaultBaseUrls: this.defaultBaseUrls,
      refreshActiveSessionModels: (providerId, skipRunning) => this.refreshActiveSessionModels(providerId, skipRunning),
      clearConnectivityResults: (providerId) => this.connectivityService.clearResults(providerId),
      getRuntimeSnapshot: () => this.getRuntimeSnapshot(),
      getDeviceId: () => this.getOrCreateDeviceId(),
      onRuntimeChanged: (reason) => this.sendRuntimeChanged(reason),
      onAuthOperation: (operation) => this.sendAuthOperation(operation),
      onQuotaUpdated: (quota) => this.sendProviderQuotaUpdated(quota),
      openExternalUrl: (url) => shell.openExternal(url)
    })
    this.mcpConfigService = new McpConfigService(this.agentDir, store)
    this.cuaDriverHost = new CuaDriverHost(
      () => resolveCuaDriverBinary(),
      getCuaDriverSocketPath(this.agentDir)
    )
    this.computerUseIndicator = new ComputerUseIndicator()

    // ---- SubagentService（Worker 内核）接线 ----
    this.migrateWorkerConcurrencyConfig()
    // deps 全部闭包懒取 this 状态：构造时 modelRuntime 尚未初始化，
    // 派发路径（assembleChild）触发时 init 必然已完成（newSession 前置保证）。
    this.subagentService = new SubagentService({
      assembleChild: (params) => this.assembleWorkerChild(params),
      getParentHandle: (parentSessionId) => this.buildParentHandle(parentSessionId),
      emitChanged: (payload) => this.handleWorkerChanged(payload),
      // 全局执行槽位（前后台合计）：config 键沿用 agent_worker_max_concurrent，
      // 不设 UI；非法值回落默认值，并夹紧到 1-16 的合理区间。
      maxConcurrent: (() => {
        const raw = Number(this.store.get('agent_worker_max_concurrent'))
        if (!Number.isFinite(raw) || raw < 1) return undefined
        return Math.min(16, Math.max(1, Math.floor(raw)))
      })(),
      getWorkerFilesChanged: (workerId) => this.workerFilesChangedCount(workerId),
      waitWorkerFilesChanged: (workerId) => this.waitWorkerFilesChanged(workerId),
      cancelWorkerApprovals: (workerId) => this.permissionEngine.cancelPendingApprovalsForWorker(workerId)
    })
    this.setSubagentHost(this.createSubagentHostAdapter())
    // 接线完成即启用 Worker 会话的列表过滤——此后 worker_origin
    // 会话不再出现在 HistoryDrawer。
    this.setWorkerSessionsHidden(true)
    this.migrateInvertedSessionPrefs()
  }

  /**
   * agent_worker_max_concurrent 旧语义只限制后台并发；新语义是前后台共享的
   * 全局执行槽位。首次升级按旧值 +2 迁移，避免已有用户的后台容量缩水；迁移后
   * 用户显式写入的值一律按新语义解释，不再重复加码。
   */
  private migrateWorkerConcurrencyConfig(): void {
    const FLAG = 'agent_worker_concurrency_total_migrated_v1'
    try {
      if (this.store.get(FLAG) === true) return
      const raw = this.store.get('agent_worker_max_concurrent')
      if (raw !== undefined) {
        const value = Number(raw)
        if (Number.isFinite(value) && value >= 1) {
          this.store.set('agent_worker_max_concurrent', Math.min(16, Math.max(1, Math.floor(value) + 2)))
        }
      }
      this.store.set(FLAG, true)
    } catch {
      // 配置迁移失败不阻断服务启动：读取侧仍会做合法值回落与夹紧。
    }
  }

  /**
   * 一次性迁移：回收 writeSessionPref 参数倒置（(key, value, sessionId) 误序）
   * 在 agent_session_prefs 中制造的污染数据。倒置写入的结构是
   * `<偏好值>.<prefKey> = <会话UUID>`——外层键才是用户当时的真实偏好值，
   * 叶子 UUID 才是会话 id，因此扁平垃圾键可以无损回填（仅当目标 UUID 尚缺该键时）：
   *   "bypass" => { permissionMode: "01a2430b-..." }  ⇒  01a2430b.permissionMode = 'bypass'
   * 回填后删除垃圾键。嵌套垃圾（modelId 含 `.` 被 electron-store 点号路径拆出的
   * 多层结构）无法可靠还原，直接删除。合法的 UUID 键一律不动（含 readonly 残留值）。
   */
  private migrateInvertedSessionPrefs(): void {
    const FLAG = 'agent_session_prefs_inversion_migrated_v1'
    try {
      if (this.store.get(FLAG) === true) return
      const raw = this.store.get('agent_session_prefs')
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        this.store.set(FLAG, true)
        return
      }
      const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      const PERMISSION_VALUES = new Set(['auto', 'bypass', 'readonly', 'default', 'full', 'restricted'])
      const THINKING_VALUES = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
      const isValidPrefValue = (prefKey: string, outerKey: string): boolean => {
        if (!outerKey || /\s/.test(outerKey) || outerKey.includes('.')) return false
        if (prefKey === 'permissionMode') return PERMISSION_VALUES.has(outerKey)
        if (prefKey === 'thinkingLevel') return THINKING_VALUES.has(outerKey)
        // providerId/modelId 是自由文本（如 magpie、workbuddy/deepseek-v4.1-flash），
        // 只排除空白与点号（点号键会被拆成嵌套结构，不可能以扁平形态出现）。
        return true
      }
      const prefs = raw as Record<string, unknown>
      let restored = 0
      let dropped = 0
      for (const [outerKey, entry] of Object.entries(prefs)) {
        if (UUID_RX.test(outerKey)) continue
        if (
          entry &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          Object.keys(entry as Record<string, unknown>).length === 1
        ) {
          const [prefKey, leaf] = Object.entries(entry as Record<string, unknown>)[0]
          if (
            ['permissionMode', 'thinkingLevel', 'providerId', 'modelId'].includes(prefKey) &&
            typeof leaf === 'string' &&
            UUID_RX.test(leaf) &&
            isValidPrefValue(prefKey, outerKey) &&
            this.store.get(`agent_session_prefs.${leaf}.${prefKey}`) === undefined
          ) {
            this.store.set(`agent_session_prefs.${leaf}.${prefKey}`, outerKey)
            restored++
          } else {
            dropped++
          }
        } else {
          dropped++
        }
        this.store.delete(`agent_session_prefs.${outerKey}`)
      }
      if (restored > 0 || dropped > 0) {
        console.log(`[agent] session prefs inversion migration: restored=${restored} dropped=${dropped}`)
      }
      this.store.set(FLAG, true)
    } catch (err) {
      // 迁移失败不阻断启动；未设置完成标记时下次启动重试（回填/删除均幂等）。
      console.error('[agent] session prefs inversion migration failed:', err)
    }
  }

  private async getPi(): Promise<PiModule> {
    if (!this.pi) {
      const mod = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
        '@earendil-works/pi-coding-agent'
      )
      this.pi = {
        createAgentSession: mod.createAgentSession,
        createMcpExtension: mod.createMcpExtension,
        createToolSearchExtension: mod.createToolSearchExtension,
        ModelRegistry: mod.ModelRegistry,
        ModelRuntime: mod.ModelRuntime,
        SessionManager: mod.SessionManager,
        SettingsManager: mod.SettingsManager
      }
    }
    return this.pi
  }

  private compressionDir(): string {
    return join(this.agentDir, 'compression')
  }

  /**
   * 绑定 MCP 扩展。print 模式把内核启动/重连诊断转成可桥接的 notify；
   * 绑定失败只禁用本会话的 MCP，不阻断会话创建。
   */
  private async bindMcpExtensions(sessionId: string, session: AgentSession): Promise<void> {
    try {
      const mcpService = this.mcpConfigService
      const uiContext = {
        select: async () => undefined,
        confirm: async () => false,
        input: async () => undefined,
        notify: (message: string, type?: 'info' | 'warning' | 'error') => {
          if (!isMcpNotification(message)) {
            console.log(`[ext-notify] ${type ?? 'info'}: ${message}`)
            return
          }
          mcpService.recordNotification(normalizeMcpNotification(message, type ?? 'info', sessionId))
        },
        onTerminalInput: () => () => undefined,
        setStatus: () => undefined,
        setWorkingMessage: () => undefined,
        setWorkingVisible: () => undefined,
        setWorkingIndicator: () => undefined,
        setHiddenThinkingLabel: () => undefined,
        setWidget: () => undefined,
        setFooter: () => undefined,
        setHeader: () => undefined,
        setTitle: () => undefined,
        custom: async () => undefined,
        pasteToEditor: () => undefined,
        setEditorText: () => undefined,
        getEditorText: () => '',
        editor: async () => undefined,
        addAutocompleteProvider: () => undefined,
        setEditorComponent: () => undefined,
        getEditorComponent: () => undefined
      }
      await session.bindExtensions({ uiContext: uiContext as never, mode: 'print' })
    } catch (err) {
      console.error('[mcp] bindExtensions failed, MCP disabled for this session:', err)
    }
  }

  /** 单点构建会话扩展；MCP 未就绪时仅跳过 MCP，其余扩展照常工作。 */
  private async buildSessionExtensions(sessionId: string, cwd: string) {
    const cfg = this.getCompressionConfig()

    // MCP/tool-search 工厂（可选，桥接失败时为空数组）。
    // 顺序约束：写 systemPromptOptions.sections 的扩展（MCP 的 <mcp_servers>、
    // deferredToolsCatalog 的 <deferred_tools>）必须全部排在 system-prompt-trim
    // 之前——trim 把渲染结果冻结为 forceSystemPrompt，排在它之后的 sections
    // 写入永远不会进入模型可见的提示词（死信）。因此数组按三段显式组装：
    // [pre-trim sections 写入者] + [trim] + [其余 hidden-message 扩展]。
    let mcpFactories: InlineExtension[] = []
    if (!this.mcpBridgeError) {
      try {
        const [bridge, pi] = await Promise.all([ensureMcpKernelBridge(), this.getPi()])
        const agentDir = this.agentDir
        const mcpService = this.mcpConfigService
        mcpFactories = [
          pi.createMcpExtension({
            // 归一化配置并回报快照；安全边界见 loadNormalizedMcpConfig。
            loadConfig: () => {
              const normalized = loadNormalizedMcpConfig(bridge, agentDir, cwd)
              mcpService.recordSnapshot({
                serverNames: normalized.servers.map((entry) => entry.name),
                adjustedServers: normalized.adjustedServers,
                errors: normalized.errors
              })
              // 桥接层的手工收窄类型与内核完整类型在 auth.provider 可空上有差异，
              // 运行时对象完全一致——深导入边界按设计以 never 收窄。
              return normalized as never
            },
            logPath: mcpLogPath(agentDir),
            credentials: this.mcpCredentialStore as never,
            // transport 登记到会话，dispose 前统一关闭。
            createTransport: createRegisteredTransportFactory(bridge, sessionId) as never,
            openUrl: (url: string) => {
              void shell.openExternal(url)
            }
          }) as InlineExtension,
          pi.createToolSearchExtension() as InlineExtension
        ]
      } catch (err) {
        console.error('[mcp] session extension build failed, MCP disabled for this session:', err)
      }
    }

    const factories = [
      createContextCompressionExtension(cfg, this.compressionDir()),
      // 目录必须在 trim 之前注册：trim 将渲染结果冻结为 forceSystemPrompt，
      // 排在 trim 之后的 sections 写入永远不会进入模型可见的提示词。
      createDeferredToolsCatalogExtension(),
      createMcpEnabledGuardExtension((serverName) => this.mcpConfigService.isServerEnabled(serverName)),
      ...mcpFactories,
      createSystemPromptTrimExtension(),
      createWorkbenchContextExtension({
        consumePending: () => {
          const entry = this.activeSessions.get(sessionId)
          if (!entry) return undefined
          const pending = entry.pendingEditorContext
          entry.pendingEditorContext = undefined
          return pending
        },
        getLastInjected: () => this.activeSessions.get(sessionId)?.lastInjectedEditorContext,
        setLastInjected: (ctx) => {
          const entry = this.activeSessions.get(sessionId)
          if (entry) entry.lastInjectedEditorContext = ctx
        }
      }),
      // 记忆快照动态注入（docs/agent/agent-memory-design.md 通道三）：
      // 隐藏 custom message，内容寻址哈希刷新，压缩后重注。
      createMemorySnapshotExtension(this.agentDir, cwd, {
        getLastHash: () => this.activeSessions.get(sessionId)?.lastInjectedMemoryHash,
        setLastHash: (hash) => {
          const entry = this.activeSessions.get(sessionId)
          if (entry) entry.lastInjectedMemoryHash = hash
        }
      }),
      createReferencedConversationsExtension({
        consumePendingBlock: () => {
          const entry = this.activeSessions.get(sessionId)
          if (!entry) return undefined
          const block = entry.pendingReferencedConversationsBlock
          entry.pendingReferencedConversationsBlock = undefined
          return block
        }
      })
    ]

    return factories
  }

  private piShellConfig: { shell: string; args?: string[] } | null = null

  /**
   * Build a shell ToolDefinition whose exec goes through ShellTool so output
   * gets redacted before it reaches the model. `customTools` overrides the
   * built-in definition of the same name, so registering `powershell` here
   * replaces pi's default implementation while `tools`/`excludeTools` keep
   * the activation/exclusion shape unchanged.
   */
  private async shellCustomTool(cwd: string) {
    const mod = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
      '@earendil-works/pi-coding-agent'
    )
    const operations = ShellTool.createBashOperations(
      join(this.sessionsDir, 'shell-audit.log')
    )
    // 打包版注入 node 函数：skill 的 JS 脚本链（docx/pptx 等）依赖 node 命令，
    // 而普通用户机器没有 Node。Electron 本体在 ELECTRON_RUN_AS_NODE=1 下就是
    // 完整 Node 解释器，spawnHook 向每条 shell 命令前部注入函数定义（片段由
    // shellShimFunctionSnippet 生成：同步等待 GUI 子系统宿主退出、透传退出码、
    // 恢复环境变量），绝不写进主进程 process.env（会被 Chromium 子进程继承导致应用退化）。
    // dev 用系统 node，不注入。
    const nodeHostExe = getBundledNodeHostExe()
    // multideck CLI 入口注入：dev 与打包统一——host 是 process.execPath（dev 下即
    // electron 二进制，同为 ELECTRON_RUN_AS_NODE 宿主），bundle 是 resources/cli/index.js
    // 或 out/cli/index.js。CLI 是应用内部能力的命令行形态，multi-ai-review 的
    // 扇出战法依赖 shell 里 multideck 可达；multideck-cli skill 文档不挂载给侧边
    // Agent（外部 agent 专属），但入口接线与文档归属是两件事。
    const cliBundle = getCliBundlePath()
    const multideckHostExe = cliBundle && existsSync(process.execPath) ? process.execPath : null
    const needsHook =
      nodeHostExe !== null ||
      (multideckHostExe !== null && cliBundle !== null) ||
      this.flowProxyResolver !== null ||
      this.agentReachProxyResolver !== null
    const spawnHook = needsHook
      ? (context: { command: string; cwd: string; env: NodeJS.ProcessEnv }) => {
          const lines: string[] = []
          if (nodeHostExe) {
            lines.push(shellShimFunctionSnippet(process.platform, 'node', nodeHostExe))
          }
          if (multideckHostExe && cliBundle) {
            lines.push(shellShimFunctionSnippet(process.platform, 'multideck', multideckHostExe, cliBundle))
          }
          let nextEnv = context.env
          if (this.cachedFlowProxyUrl && /\b(?:gflow|gflow-cli)(?:\.cmd|\.exe)?\b/i.test(context.command)) {
            const envCopy: NodeJS.ProcessEnv = { ...context.env }
            let changed = false
            for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'GFLOW_CLI_BROWSER_PROXY']) {
              if (!envCopy[key] || !envCopy[key]?.trim()) {
                envCopy[key] = this.cachedFlowProxyUrl
                changed = true
              }
            }
            if (changed) nextEnv = envCopy
          }
          if (this.cachedAgentReachProxyUrl && /\bagent-reach(?:\.cmd|\.exe)?\b/i.test(context.command)) {
            const envCopy: NodeJS.ProcessEnv = nextEnv === context.env ? { ...context.env } : nextEnv
            let changed = false
            for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) {
              if (!envCopy[key] || !envCopy[key]?.trim()) {
                envCopy[key] = this.cachedAgentReachProxyUrl
                changed = true
              }
            }
            if (changed) nextEnv = envCopy
          }
          if (lines.length === 0 && nextEnv === context.env) return context
          return {
            ...context,
            env: nextEnv,
            ...(lines.length > 0 ? { command: lines.join('\n') + '\n' + context.command } : {})
          }
        }
      : undefined
    // createPowerShellToolDefinition returns a ToolDefinition specialized to the
    // shell schema; customTools expects the wider ToolDefinition<TSchema>, so
    // widen via `unknown`. Runtime behavior is unaffected.
    const definition = ShellTool.withDefaultTimeout(
      shellToolForPlatform() === 'powershell'
        ? mod.createPowerShellToolDefinition(cwd, { operations, spawnHook })
        : mod.createBashToolDefinition(cwd, { operations, spawnHook }),
      DEFAULT_SHELL_TIMEOUT_SECONDS
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return definition as any
  }

  private async resolveShellConfigForPrompt(): Promise<void> {
    if (this.piShellConfig !== null) return
    try {
      const mod = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
        '@earendil-works/pi-coding-agent'
      )
      this.piShellConfig =
        shellToolForPlatform() === 'powershell' ? mod.getPowerShellConfig() : mod.getShellConfig()
    } catch {
      this.piShellConfig = { shell: '' }
    }
  }

  private resolveShellExecutable(): string | undefined {
    const shell = this.piShellConfig?.shell
    return shell ? shell : undefined
  }

  public async init(): Promise<void> {
    await mkdir(this.sessionsDir, { recursive: true })
    void this.sessionAssets.purgeStaleStaging().catch(() => undefined)

    this.catalog.seedDefaultDisabledProviders()

    // MCP 桥接失败只禁用 MCP，不阻断 Agent 服务；错误留给设置页诊断。
    try {
      await this.mcpConfigService.init()
      const bridge = await ensureMcpKernelBridge()
      this.mcpCredentialStore = createMcpCredentialStore(bridge, this.agentDir)
    } catch (err) {
      this.mcpBridgeError = err instanceof Error ? err.message : String(err)
      console.error('[mcp] kernel bridge init failed:', err)
    }

    // 权限注解从任一活跃会话的同名工具读取，信任状态取配置服务。
    registerMcpToolResolver((server, tool) => {
      const needle = `mcp__${server}__${tool}`.toLowerCase()
      for (const entry of this.activeSessions.values()) {
        try {
          const hit = entry.session.getAllTools().find((t) => t.name.toLowerCase() === needle)
          if (hit) {
            const annotations = hit.annotations as
              | { readOnlyHint?: boolean; destructiveHint?: boolean }
              | undefined
            return {
              readOnly: annotations?.readOnlyHint === true,
              destructive: annotations?.destructiveHint === true,
              trusted: this.mcpConfigService.isServerTrusted(server)
            }
          }
        } catch {
          // 会话已销毁等竞态：跳过该会话继续找
        }
      }
      return null
    })

    const { ModelRuntime, ModelRegistry } = await this.getPi()

    this.modelRuntime = await ModelRuntime.create({
      authPath: join(this.agentDir, 'auth.json'),
      modelsPath: join(this.agentDir, 'models.json')
    })
    this.modelRegistry = new ModelRegistry(this.modelRuntime)

    await this.providers.initialize()
    this.recallService.scheduleInitialSync(1500)
  }

  /** 安装级稳定设备 ID（pi 内核要求 UUID）；持久化到 agentDir/settings.json 的全局 deviceId 字段。 */
  private getOrCreateDeviceId(): string {
    if (!this.pi) throw new Error('Agent 运行时尚未初始化')
    this.deviceSettingsManager ??= this.pi.SettingsManager.create(this.agentDir, this.agentDir)
    return this.deviceSettingsManager.getOrCreateDeviceId()
  }

  public listCustomGateways(): CustomGatewaySpec[] {
    return this.providers.listCustomGateways()
  }

  public addCustomGateway(spec: CustomGatewaySpec): Promise<void> {
    return this.providers.addCustomGateway(spec)
  }

  public removeCustomGateway(providerId: string): Promise<void> {
    return this.providers.removeCustomGateway(providerId)
  }

  public testGatewayConnection(spec: {
    providerId?: string
    name?: string
    baseUrl: string
    apiKey?: string
    api?: CustomGatewaySpec['api']
    balanceUrl?: string
    balancePath?: string
  }): Promise<AgentGatewayTestResult> {
    return this.providers.testGatewayConnection(spec)
  }

  private refreshActiveSessionModels(providerId: string, skipRunning = false): void {
    const runtime = this.modelRuntime
    if (!runtime) return
    for (const entry of this.activeSessions.values()) {
      const current = entry.session.model
      if (!current || current.provider !== providerId) continue
      // 后台自动刷新不能中途替换运行中会话的模型对象：run 期间上下文用量与
      // 续请求都读同一份模型元数据，换引用会让统计与续跑出现不一致。
      if (skipRunning && this.isAgentRunActive(entry)) continue
      const refreshed = runtime.getModel(providerId, current.id)
      if (refreshed && refreshed !== current) {
        entry.session.agent.state.model = refreshed
      }
    }
  }

  private sendApprovalRequest(request: ApprovalRequest): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:approval-request', request)
    }
  }

  private sendApprovalSettled(event: ApprovalSettledEvent): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:approval-settled', event)
    }
  }

  private sendAuthOperation(operation: AgentAuthOperation): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:provider-auth-changed', { operation })
    }
  }

  private sendRuntimeChanged(reason: 'login' | 'logout' | 'refresh' | 'model'): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:runtime-changed', { reason })
    }
  }

  public getFileChanges(sessionId: string): Promise<AgentTurnFileChanges | null> {
    return this.fileTransactions.getFileChanges(sessionId)
  }

  public checkFilesStale(
    sessionId: string,
    paths: string[],
    kind: 'baseline' | 'target'
  ): Promise<Record<string, boolean>> {
    return this.fileTransactions.checkFilesStale(sessionId, paths, kind)
  }

  public revertFileChanges(sessionId: string, paths?: string[]): Promise<string | null> {
    return this.fileTransactions.revertFileChanges(sessionId, paths)
  }

  public reapplyFileChanges(sessionId: string, paths?: string[]): Promise<string | null> {
    return this.fileTransactions.reapplyFileChanges(sessionId, paths)
  }

  /** 会话 -> 归属面板（owner）映射：未声明 ownerId 的旧路径无记录，读取自动回落全局。 */
  private sessionOwners = new Map<string, string>()

  private bindSessionOwner(sessionId: string, ownerId?: string): void {
    if (ownerId) this.sessionOwners.set(sessionId, ownerId)
  }

  private ownerOfSession(sessionId?: string): string | undefined {
    return sessionId ? this.sessionOwners.get(sessionId) : undefined
  }

  public pinSession(sessionId: string): void {
    this.pinnedSessions.add(sessionId)
  }

  public unpinSession(sessionId: string): void {
    this.pinnedSessions.delete(sessionId)
  }

  private readHistoryPinnedSessionIds(): Set<string> {
    const raw = this.store.get(this.HISTORY_PINNED_SESSIONS_KEY)
    if (!Array.isArray(raw)) return new Set()
    return new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))
  }

  private writeHistoryPinnedSessionIds(sessionIds: Set<string>): void {
    this.store.set(this.HISTORY_PINNED_SESSIONS_KEY, Array.from(sessionIds))
  }

  /** 历史列表置顶：只持久化展示优先级，不改变会话运行态或保留策略。 */
  public setSessionHistoryPinned(sessionId: string, pinned: boolean): void {
    const ids = this.readHistoryPinnedSessionIds()
    if (pinned) ids.add(sessionId)
    else ids.delete(sessionId)
    this.writeHistoryPinnedSessionIds(ids)
  }

  private getActiveModelObject(sessionId?: string, ownerId?: string): Model<Api> | undefined {
    return this.resolveActiveModelSelection(sessionId, ownerId).model
  }

  private readModelPrefPair(prefix: string): ScopedModelPair | null {
    const providerId = this.store.get(`${prefix}providerId`)
    const modelId = this.store.get(`${prefix}modelId`)
    if (typeof providerId !== 'string' || typeof modelId !== 'string' || !providerId || !modelId) return null
    return { providerId, modelId }
  }

  private readModelPrefLayers(sessionId?: string, ownerId?: string): {
    session: ScopedModelPair | null
    pane: ScopedModelPair | null
    legacy: ScopedModelPair | null
  } {
    const legacyProvider = this.store.get('agent_active_provider')
    const legacyModel = this.store.get('agent_active_model')
    const legacy =
      typeof legacyProvider === 'string' && legacyProvider && typeof legacyModel === 'string' && legacyModel
        ? { providerId: legacyProvider, modelId: legacyModel }
        : null
    return {
      session: sessionId ? this.readModelPrefPair(`agent_session_prefs.${sessionId}.`) : null,
      pane: ownerId ? this.readModelPrefPair(`agent_pane_prefs.${ownerId}.`) : null,
      legacy
    }
  }

  private writeModelPref(
    layer: ModelPrefLayer,
    pair: ScopedModelPair,
    sessionId?: string,
    ownerId?: string
  ): void {
    if (layer === 'session') {
      if (!sessionId) return
      this.writeSessionPref('providerId', sessionId, pair.providerId)
      this.writeSessionPref('modelId', sessionId, pair.modelId)
      return
    }
    if (layer === 'pane') {
      if (!ownerId) return
      this.store.set(`agent_pane_prefs.${ownerId}.providerId`, pair.providerId)
      this.store.set(`agent_pane_prefs.${ownerId}.modelId`, pair.modelId)
      return
    }
    this.store.set('agent_active_provider', pair.providerId)
    this.store.set('agent_active_model', pair.modelId)
  }

  private readNextMessageModel(sessionId?: string): ScopedModelPair | null {
    if (!sessionId) return null
    const active = this.activeSessions.get(sessionId)
    if (active?.nextMessageModel) return active.nextMessageModel
    const providerId = this.store.get(`agent_session_prefs.${sessionId}.nextMessageProviderId`)
    const modelId = this.store.get(`agent_session_prefs.${sessionId}.nextMessageModelId`)
    if (typeof providerId !== 'string' || typeof modelId !== 'string' || !providerId || !modelId) return null
    return { providerId, modelId }
  }

  private writeNextMessageModel(
    sessionId: string,
    active: ActiveSessionEntry | undefined,
    pair: ScopedModelPair
  ): void {
    if (active) active.nextMessageModel = pair
    this.store.set(`agent_session_prefs.${sessionId}.nextMessageProviderId`, pair.providerId)
    this.store.set(`agent_session_prefs.${sessionId}.nextMessageModelId`, pair.modelId)
  }

  private readNextMessageThinkingLevel(sessionId?: string): AgentThinkingLevel | undefined {
    if (!sessionId) return undefined
    const active = this.activeSessions.get(sessionId)
    if (active?.nextMessageThinkingLevel) return active.nextMessageThinkingLevel
    const stored = this.store.get(`agent_session_prefs.${sessionId}.nextMessageThinkingLevel`)
    return typeof stored === 'string' ? (stored as AgentThinkingLevel) : undefined
  }

  private writeNextMessageThinkingLevel(
    sessionId: string,
    active: ActiveSessionEntry | undefined,
    level: AgentThinkingLevel
  ): void {
    if (active) active.nextMessageThinkingLevel = level
    this.store.set(`agent_session_prefs.${sessionId}.nextMessageThinkingLevel`, level)
  }

  private clearNextMessageModel(sessionId: string, active?: ActiveSessionEntry): void {
    if (active) active.nextMessageModel = undefined
    if (active) active.nextMessageThinkingLevel = undefined
    this.store.delete(`agent_session_prefs.${sessionId}.nextMessageProviderId`)
    this.store.delete(`agent_session_prefs.${sessionId}.nextMessageModelId`)
    this.store.delete(`agent_session_prefs.${sessionId}.nextMessageThinkingLevel`)
  }

  /** 当前 run 是否仍连续占用模型；手动暂停后这些标记都会归零。 */
  private isAgentRunActive(entry: ActiveSessionEntry): boolean {
    return Boolean(
      entry.isRunning ||
        entry.session.isStreaming ||
        entry.session.isRetrying ||
        entry.session.isCompacting ||
        (entry.promptIngress ?? 0) > 0 ||
        (entry.pendingApprovalCount ?? 0) > 0
    )
  }

  private withModelMutation<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.modelMutationChains.get(sessionId) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.modelMutationChains.set(sessionId, tail)
    void tail.finally(() => {
      if (this.modelMutationChains.get(sessionId) === tail) {
        this.modelMutationChains.delete(sessionId)
      }
    })
    return run
  }

  /** 在空闲会话真正启动下一条用户消息前，原子应用运行期间暂存的模型选择。 */
  private applyNextMessageModel(sessionId: string, active: ActiveSessionEntry): Promise<void> {
    return this.withModelMutation(sessionId, () => this.applyNextMessageModelLocked(sessionId, active))
  }

  private async applyNextMessageModelLocked(sessionId: string, active: ActiveSessionEntry): Promise<void> {
    const target = this.readNextMessageModel(sessionId)
    if (!target) return
    const hit = this.catalog.pickAvailableModel(target.providerId, target.modelId, this.catalog.getAvailableModelKeys())
    if (!hit) {
      if (this.readNextMessageThinkingLevel(sessionId)) {
        this.writeConfigPref(
          'thinkingLevel',
          active.session.thinkingLevel,
          sessionId,
          this.ownerOfSession(sessionId)
        )
      }
      this.clearNextMessageModel(sessionId, active)
      this.sendRuntimeChanged('model')
      return
    }
    const pendingThinking = this.readNextMessageThinkingLevel(sessionId)
    const current = active.session.model
    if (!current || current.provider !== hit.providerId || current.id !== hit.modelId) {
      await active.session.setModel(hit.model, { persist: true })
    }
    if (pendingThinking) {
      active.session.setThinkingLevel(pendingThinking as ThinkingLevel, { persist: true })
    }
    this.writeConfigPref(
      'thinkingLevel',
      active.session.thinkingLevel,
      sessionId,
      this.ownerOfSession(sessionId)
    )
    active.providerId = hit.providerId
    active.modelId = hit.modelId
    this.writeSessionPref('providerId', sessionId, hit.providerId)
    this.writeSessionPref('modelId', sessionId, hit.modelId)
    this.clearNextMessageModel(sessionId, active)
    this.sendRuntimeChanged('model')
  }

  private findActiveSessionId(session: AgentSession): string | undefined {
    for (const [id, entry] of this.activeSessions) {
      if (entry.session === session) return id
    }
    return undefined
  }

  private queueModelFallbackNotice(
    sessionId: string | undefined,
    ownerId: string | undefined,
    fallback: AgentModelFallback
  ): void {
    const key = sessionId ? `session:${sessionId}` : ownerId ? `owner:${ownerId}` : 'global'
    if (this.pendingModelFallbackNotices.size >= 64 && !this.pendingModelFallbackNotices.has(key)) {
      let oldestKey: string | null = null
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [existingKey, entry] of this.pendingModelFallbackNotices) {
        if (entry.queuedAt < oldestAt) {
          oldestAt = entry.queuedAt
          oldestKey = existingKey
        }
      }
      if (oldestKey) this.pendingModelFallbackNotices.delete(oldestKey)
    }
    this.pendingModelFallbackNotices.set(key, { fallback, queuedAt: Date.now() })
  }

  /** 只在带作用域的读取里消费提示；主进程内部的无作用域快照读取不能吞掉给 UI 的提示。 */
  private consumeModelFallbackNotice(sessionId?: string, ownerId?: string): AgentModelFallback | null {
    const now = Date.now()
    for (const [key, entry] of this.pendingModelFallbackNotices) {
      if (now - entry.queuedAt > MODEL_FALLBACK_NOTICE_TTL_MS) this.pendingModelFallbackNotices.delete(key)
    }
    const keys = sessionId
      ? [`session:${sessionId}`, ...(ownerId ? [`owner:${ownerId}`] : [])]
      : ownerId
        ? [`owner:${ownerId}`]
        : []
    for (const key of keys) {
      const entry = this.pendingModelFallbackNotices.get(key)
      if (!entry) continue
      this.pendingModelFallbackNotices.delete(key)
      return entry.fallback
    }
    return null
  }

  /**
   * 解析当前应生效的模型：活跃会话模型 > 会话偏好 > 面板偏好 > 旧全局偏好。
   * 失效的持久化选择会被解析为可用回退模型并写回原作用域，同时登记一次性提示；
   * 无任何可用模型时返回空选择（UI 显示「选择模型」并禁止发送）。
   */
  private resolveActiveModelSelection(
    sessionId?: string,
    ownerId?: string,
    persistFallback = true
  ): ResolvedActiveModel {
    const runtime = this.modelRuntime
    const empty: ResolvedActiveModel = { providerId: '', modelId: '', modelName: '', model: undefined }
    if (!runtime) return empty

    const session = this.resolveSession(sessionId)
    const effectiveSessionId = sessionId ?? (session ? this.findActiveSessionId(session) : undefined)
    const resolvedOwner = ownerId ?? (effectiveSessionId ? this.ownerOfSession(effectiveSessionId) : undefined)
    const availableKeys = this.catalog.getAvailableModelKeys()
    const prefs = this.readModelPrefLayers(effectiveSessionId, resolvedOwner)

    const toActiveModel = (hit: ResolvedModelCandidate): ResolvedActiveModel => ({
      providerId: hit.providerId,
      modelId: hit.modelId,
      modelName: hit.name,
      model: hit.model
    })
    const queueFallback = (
      hit: ResolvedModelCandidate,
      stale: ScopedModelPair,
      staleName?: string
    ): ResolvedActiveModel => {
      if (stale.providerId !== hit.providerId || stale.modelId !== hit.modelId) {
        this.queueModelFallbackNotice(effectiveSessionId, resolvedOwner, {
          fromProviderId: stale.providerId,
          fromModelId: stale.modelId,
          fromModelName: this.catalog.modelDisplayName(stale.providerId, stale.modelId, staleName),
          toProviderId: hit.providerId,
          toModelId: hit.modelId,
          toModelName: hit.name
        })
      }
      return toActiveModel(hit)
    }

    // 1) 活跃会话内存中的模型是真正会用于下一次请求的模型，优先校验它。
    const activeModel = session?.model as (Model<Api> & { name?: string }) | undefined
    if (activeModel?.provider && activeModel.id) {
      const activePair: ScopedModelPair = { providerId: activeModel.provider, modelId: activeModel.id }
      const activeAvailable = this.catalog.pickAvailableModel(activePair.providerId, activePair.modelId, availableKeys)
      if (activeAvailable) {
        const sessionPref = prefs.session
        if (
          persistFallback &&
          effectiveSessionId &&
          (!sessionPref || !this.catalog.pickAvailableModel(sessionPref.providerId, sessionPref.modelId, availableKeys))
        ) {
          this.writeModelPref('session', activePair, effectiveSessionId, resolvedOwner)
        }
        return toActiveModel(activeAvailable)
      }

      // 上一次解析可能已经把目标写进会话偏好，但尚未异步应用到活动会话对象。
      // 此时直接沿用该有效目标，避免同一次回退在后续读取中被重复提示。
      const resolvedSessionTarget = this.catalog.pickAvailableModel(
        prefs.session?.providerId,
        prefs.session?.modelId,
        availableKeys
      )
      if (resolvedSessionTarget) return toActiveModel(resolvedSessionTarget)

      const fallbackHit = this.catalog.pickFallbackModel(activePair, availableKeys)
      if (!fallbackHit) return empty
      if (!persistFallback) return toActiveModel(fallbackHit)
      const target: ScopedModelPair = { providerId: fallbackHit.providerId, modelId: fallbackHit.modelId }
      // 活动会话失效只修该会话自己的持久化选择，面板与旧全局键可能属于其他用途。
      if (effectiveSessionId) {
        this.writeModelPref('session', target, effectiveSessionId, resolvedOwner)
      } else if (resolvedOwner) {
        this.writeModelPref('pane', target, effectiveSessionId, resolvedOwner)
      } else {
        this.writeModelPref('legacy', target, effectiveSessionId, resolvedOwner)
      }
      return queueFallback(fallbackHit, activePair, activeModel.name)
    }

    // 2) 无活跃会话（草稿/未恢复）时按 会话 → 面板 → 旧全局 的优先级读取已保存选择。
    const storedLayers = (
      [
        { layer: 'session' as const, pair: prefs.session },
        { layer: 'pane' as const, pair: prefs.pane },
        { layer: 'legacy' as const, pair: prefs.legacy }
      ]
    ).filter(
      (entry): entry is { layer: ModelPrefLayer; pair: ScopedModelPair } => Boolean(entry.pair)
    )
    const authoritative = storedLayers[0]
    if (!authoritative) {
      const first = this.catalog.pickFallbackModel(null, availableKeys)
      return first ? toActiveModel(first) : empty
    }
    const authoritativeAvailable = this.catalog.pickAvailableModel(
      authoritative.pair.providerId,
      authoritative.pair.modelId,
      availableKeys
    )
    if (authoritativeAvailable) return toActiveModel(authoritativeAvailable)

    const fallbackHit = this.catalog.pickFallbackModel(authoritative.pair, availableKeys)
    if (!fallbackHit) return empty
    if (!persistFallback) return toActiveModel(fallbackHit)
    const target: ScopedModelPair = { providerId: fallbackHit.providerId, modelId: fallbackHit.modelId }
    // 草稿/未恢复态只回退并写回实际命中的权威层，不顺手覆盖面板、全局或新会话层。
    this.writeModelPref(authoritative.layer, target, effectiveSessionId, resolvedOwner)
    return queueFallback(fallbackHit, authoritative.pair)
  }

  /**
   * 发送/继续/压缩前校正活动会话模型：目录刷新后会话仍持有已退役模型对象时，
   * 先把它绑到统一解析出的可用模型上，避免请求打到死模型或由 pi 内核静默挑选。
   */
  private async ensureActiveSessionModel(sessionId: string): Promise<void> {
    const entry = this.activeSessions.get(sessionId)
    const runtime = this.modelRuntime
    if (!entry) return
    if (!runtime) throw new Error(AGENT_NO_AVAILABLE_MODEL_MESSAGE)
    const resolved = this.resolveActiveModelSelection(sessionId, this.ownerOfSession(sessionId))
    if (!resolved.providerId || !resolved.modelId || !resolved.model) {
      throw new Error(AGENT_NO_AVAILABLE_MODEL_MESSAGE)
    }
    const current = entry.session.model
    if (current && current.provider === resolved.providerId && current.id === resolved.modelId) {
      entry.providerId = resolved.providerId
      entry.modelId = resolved.modelId
      return
    }
    await entry.session.setModel(resolved.model, { persist: true })
    entry.providerId = resolved.providerId
    entry.modelId = resolved.modelId
    this.writeSessionPref('providerId', sessionId, resolved.providerId)
    this.writeSessionPref('modelId', sessionId, resolved.modelId)
  }

  private flowProfileProtectedRoots(): string[] {
    if (process.platform === 'win32') {
      return process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'ffroliva', 'gflow-cli')] : []
    }
    if (process.platform === 'darwin') {
      return [join(homedir(), 'Library', 'Application Support', 'gflow-cli')]
    }
    return [join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'gflow-cli')]
  }

  public setFlowProxyResolver(resolver: () => Promise<string | null>): void {
    this.flowProxyResolver = resolver
    void this.refreshFlowProxyUrl()
  }

  private async refreshFlowProxyUrl(): Promise<void> {
    if (!this.flowProxyResolver) return
    try {
      this.cachedFlowProxyUrl = await this.flowProxyResolver()
    } catch {
      this.cachedFlowProxyUrl = null
    }
  }

  private isFlowCliCommand(toolName: string, args: Record<string, unknown>): boolean {
    if (!SHELL_TOOLS.has(toolName)) return false
    const command = args.command ?? args.cmd ?? args.script
    return typeof command === 'string' && /\b(?:gflow|gflow-cli)(?:\.cmd|\.exe)?\b/i.test(command)
  }

  private agentReachProtectedRoots(): string[] {
    const roots = new Set<string>([join(homedir(), '.agent-reach')])
    const explicitHome = process.env.HOME?.trim()
    if (explicitHome) roots.add(join(resolve(explicitHome), '.agent-reach'))
    return [...roots]
  }

  public setAgentReachProxyResolver(resolver: () => Promise<string | null>): void {
    this.agentReachProxyResolver = resolver
    void this.refreshAgentReachProxyUrl()
  }

  private async refreshAgentReachProxyUrl(): Promise<void> {
    if (!this.agentReachProxyResolver) return
    try {
      this.cachedAgentReachProxyUrl = await this.agentReachProxyResolver()
    } catch {
      this.cachedAgentReachProxyUrl = null
    }
  }

  private isAgentReachCliCommand(toolName: string, args: Record<string, unknown>): boolean {
    if (!SHELL_TOOLS.has(toolName)) return false
    const command = args.command ?? args.cmd ?? args.script
    return typeof command === 'string' && /\bagent-reach(?:\.cmd|\.exe)?\b/i.test(command)
  }

  private isCuaDriverCommand(toolName: string, args: Record<string, unknown>): boolean {
    if (!SHELL_TOOLS.has(toolName)) return false
    const command = args.command ?? args.cmd ?? args.script
    return typeof command === 'string' && /\bcua-driver(?:\.exe)?\b/i.test(command)
  }

  private wireSession(
    sessionId: string,
    session: AgentSession,
    cwd: string,
    permissionMode: PermissionMode = 'auto',
    worker?: WorkerWireContext
  ): ActiveSessionEntry {
    archiveNormalizedBrowserScreenshots(session.agent, (bytes, mimeType) => this.sessionAssets.saveImage(sessionId, bytes, mimeType))
    // Worker 会话的审批按父会话路由（渲染层按父会话实例呈现归因头），
    // 归因字段让审批卡片能标明"来自 Worker xxx"；父会话的审批无归因字段。
    const approvalSessionId = worker?.parentSessionId ?? sessionId
    const approvalAttribution: ApprovalAttribution | undefined = worker
      ? { workerId: worker.workerId, workerSessionId: sessionId, workerMeta: { ...worker.workerMeta } }
      : undefined
    // pi 先依次准备整批工具，再并行 execute。准备期间持锁会让反序批次互等。
    const prepared = new Map<string, PreparedWrite>()
    const wrapped = new WeakSet<object>()
    session.agent.beforeToolCall = async (context, signal) => {
      const active = this.activeSessions.get(sessionId)
      const currentMode = active?.permissionMode ?? 'auto'

      const toolName = (context.toolCall.name || '').toLowerCase()
      const args = (context.args as Record<string, unknown>) ?? {}


      const activeBefore = this.activeSessions.get(sessionId)
      if (activeBefore) {
        activeBefore.pendingApprovalCount = (activeBefore.pendingApprovalCount ?? 0) + 1
      }
      let shellWrites: ShellWrites | undefined
      let check: Awaited<ReturnType<PermissionEngine['checkOrRequestApproval']>>
      try {
        // 三段式审批管线：规则评估（硬性拒绝/白名单/AST 分析）→ 灰色地带优先走
        // 模型审批（自动模式且已启用时）→ 模型不可判/出错/超时回落人工确认。
        // 人工专属豁免（决定性浏览器动作）不进入模型审批。全放行下的人工确认
        // 卡可附带仅解释调用，但它发生在卡片发出之后，不参与这里的放行判定。
        const evaluation = await this.permissionEngine.checkToolPermissionAsync(
          currentMode,
          context.toolCall.name,
          args,
          cwd
        )
        shellWrites = evaluation.shellWrites
        if (evaluation.allowed) {
          check = { allowed: true, readOnlyCommand: evaluation.readOnlyCommand }
        } else if (!evaluation.needsApproval) {
          check = { allowed: false, reason: evaluation.reason, readOnlyCommand: evaluation.readOnlyCommand }
        } else {
          // 模型裁决三态：approve 直接放行；deny 理由喂回 agent 换路重试；
          // ask（不确定）转人工并携带模型撰写的影响解释；null = 模型不可用/
          // 失败/超时，回落人工但无模型解释。readOnlyCommand 来自规则管线的
          // AST 分析，模型裁决不覆盖该事实。
          let resolved: Awaited<ReturnType<PermissionEngine['checkOrRequestApproval']>> | null = null
          let modelExplanation: string | undefined
          let modelFallbackReason: string | undefined
          if (parseMode(currentMode) === 'auto' && !evaluation.humanOnly) {
            const modelVerdict = await this.tryModelApproval(sessionId, {
              toolName,
              args,
              toolCallId: context.toolCall.id,
              cwd
            })
            if (modelVerdict?.kind === 'approve') {
              resolved = { allowed: true, readOnlyCommand: evaluation.readOnlyCommand }
            } else if (modelVerdict?.kind === 'deny') {
              resolved = { allowed: false, reason: modelVerdict.reason, readOnlyCommand: evaluation.readOnlyCommand }
            } else if (modelVerdict?.kind === 'ask') {
              modelExplanation = modelVerdict.explanation
            } else if (modelVerdict?.kind === 'fallback') {
              modelFallbackReason = modelVerdict.reason
            }
          }
          check =
            resolved ??
            (await this.permissionEngine.requestHumanApproval({
              sessionId: approvalSessionId,
              toolCallId: context.toolCall.id,
              toolName: context.toolCall.name,
              args,
              check: evaluation,
              attribution: approvalAttribution,
              ...(modelExplanation ? { modelExplanation } : {}),
              ...(modelFallbackReason ? { modelFallbackReason } : {}),
              ...(parseMode(currentMode) === 'bypass' && !modelExplanation
                ? {
                    explain: () =>
                      this.explainApproval(sessionId, {
                        toolName,
                        args,
                        cwd,
                        toolCallId: context.toolCall.id
                      })
                  }
                : {})
            }))
        }
      } finally {
        const activeAfter = this.activeSessions.get(sessionId)
        if (activeAfter && activeAfter.pendingApprovalCount) {
          activeAfter.pendingApprovalCount = Math.max(0, activeAfter.pendingApprovalCount - 1)
        }
      }


      if (!check.allowed) {
        return {
          block: true,
          reason: check.reason || 'Action denied by security policy or user'
        }
      }

      if (!active || signal?.aborted) return { block: true, reason: '会话已结束' }
      if (this.isFlowCliCommand(toolName, args)) {
        await this.refreshFlowProxyUrl()
      }
      if (this.isAgentReachCliCommand(toolName, args)) {
        await this.refreshAgentReachProxyUrl()
      }
      if (this.isCuaDriverCommand(toolName, args)) {
        const ready = await this.cuaDriverHost.start()
        if (!ready) {
          return { block: true, reason: 'Computer Use 运行时未就绪' }
        }
        this.computerUseIndicator.begin(sessionId)
      }
      if (toolName === 'read' || FILE_MUTATION_TOOLS.has(toolName) || toolName === 'write_memory' ||
          (SHELL_TOOLS.has(toolName) && !check.readOnlyCommand)) {
        const tool = context.context.tools?.find(item => item.name === context.toolCall.name)
        if (!tool) return { block: true, reason: '找不到待执行工具' }
        const plan = await this.fileTransactions.tracker.prepareWrite(cwd, toolName, args, shellWrites)
        prepared.set(context.toolCall.id, plan)
        if (!wrapped.has(tool)) {
          const execute = tool.execute.bind(tool)
          tool.execute = async (id, params, abort, update) => {
            const pending = prepared.get(id)
            const run = () => execute(id, params, abort, update)
            if (!pending) {
              if (SHELL_TOOLS.has(toolName) || toolName === 'read') return run()
              throw new Error('缺少写入上下文，请重试')
            }
            prepared.delete(id)
            return this.fileTransactions.tracker.executeTrackedTool(sessionId, active, toolName, pending, abort, run,
              waiting => this.reportWaiting(sessionId, active, id, toolName, waiting))
          }
          wrapped.add(tool)
        }
      }

      return undefined
    }

    const unsubscribe = session.subscribe((event: AgentSessionEvent) => {
      const active = this.activeSessions.get(sessionId)
      if (active) {
        active.updatedAt = Date.now()
        // 执行相位追踪：决定追加输入走中断式 steer（llm 生成期）还是
        // 内核边界注入（tools/settling）。phase 只在 assistant 消息生命周期
        // 与工具执行边界切换；user/toolResult 的 message_start/end 不影响。
        if (event.type === 'message_start') {
          const role = (event.message as { role?: string } | undefined)?.role
          if (role === 'assistant') {
            active.agentPhase = 'llm'
            active.latestPartialText = ''
          }
        } else if (event.type === 'message_update') {
          if (active.agentPhase === 'llm') {
            active.latestPartialText = extractTextParts(
              (event.message as { content?: unknown } | undefined)?.content
            )
          }
        } else if (event.type === 'message_end') {
          const role = (event.message as { role?: string } | undefined)?.role
          if (role === 'assistant') {
            active.agentPhase = 'settling'
          }
        } else if (event.type === 'tool_execution_start') {
          active.agentPhase = 'tools'
        } else if (event.type === 'agent_end' || event.type === 'agent_settled') {
          active.agentPhase = 'settling'
          active.latestPartialText = ''
        }
        if (event.type === 'agent_start') {
          active.runStartedAt ??= Date.now()
          active.isRunning = true
          // Flush any leftover accumulator from a previous abnormal run, then start fresh
          // for this user prompt run. Individual LLM tool loops (`turn_start`/`turn_end`)
          // accumulate into this same record instead of overwriting it.
          this.fileTransactions.tracker.scheduleFinalizeTurnFileChanges(sessionId, active)
          this.fileTransactions.tracker.resetTurnFileChangeState(active)
          active.runLastErrorMessage = undefined
        } else if (event.type === 'agent_end' || event.type === 'agent_settled') {
          const willRetry =
            event.type === 'agent_end' && Boolean((event as { willRetry?: boolean }).willRetry)
          if (!willRetry) {
            active.isRunning = false
            active.runStartedAt = undefined
            prepared.clear()
            this.fileTransactions.cancelSession(sessionId)
            this.computerUseIndicator.end(sessionId)
            getBrowserUseService()?.endControlSession(sessionId)
            this.fileTransactions.tracker.scheduleFinalizeTurnFileChanges(sessionId, active)
          }
          if (event.type === 'agent_end' && active.providerId) {
            this.providers.invalidateQuota(active.providerId)
            void this.refreshProviderQuota(active.providerId, false).catch(() => undefined)
          }
          if (event.type === 'agent_settled') {
            // agent_settled 是自动压缩/重试/续跑全部结束后的唯一干净边界，
            // 在这里执行排队的手动压缩不会打断任何执行中的回合。
            this.flushPendingManualCompact(sessionId, active)
            setImmediate(() => {
              const entry = this.activeSessions.get(sessionId)
              if (entry) this.pumpCompactionPromptQueue(sessionId, entry)
            })
          }
        }
        if (event.type === 'message_end' && event.message.role === 'assistant') {
          const assistantMsg = event.message as { stopReason?: string; errorMessage?: string }
          if (assistantMsg.stopReason === 'error' && assistantMsg.errorMessage) {
            active.runLastErrorMessage = assistantMsg.errorMessage
          } else if (assistantMsg.stopReason !== 'error') {
            // 同 run 内后续回合成功（排队 followUp/续跑）覆盖中间失败：
            // 通知按 run 的最终结局判定，重试成功的中间错误不报警。
            active.runLastErrorMessage = undefined
          }
        }
        if (event.type === 'agent_settled' && !worker) {
          this.maybeNotifyRunSettled(sessionId, active, Boolean((event as { aborted?: boolean }).aborted))
          this.recallService.markSessionDirty(sessionId)
        }
        if (event.type === 'compaction_end') {
          // 自动压缩路径在 finally 才清理控制器（emit compaction_end 在前），
          // 同步起泵会把"压缩仍在进行"误判为重试链而永久搁置；推迟一个宏任务，
          // 让内核 finally 先落地。手动压缩虽先清后 emit，同走此路径无妨。
          setImmediate(() => {
            const entry = this.activeSessions.get(sessionId)
            if (entry) this.pumpCompactionPromptQueue(sessionId, entry)
          })
        }
        if (event.type === 'message_end' && event.message.role === 'user') {
          let resolvedUserText: string | undefined
          if (active.pendingRawUserInputs && active.pendingRawUserInputs.length > 0) {
            const msgText = extractRawUserText(event.message.content)
            const idx = active.pendingRawUserInputs.findIndex((item) => item.matchesExpanded(msgText))
            if (idx >= 0) {
              const [matched] = active.pendingRawUserInputs.splice(idx, 1)
              resolvedUserText = matched.rawInput
              // 内核在 _emit 同步通知订阅者之后才 appendMessage 落盘——此刻
              // getLeafId() 读到的是上一条 entry，按键记录会整体错位一位
              // （rewind/回看还原落空，退化为 collapseExpandedSkillBlocks 兜底，
              //  对 interrupt 的 XML 包装完全失效）。延迟到 setImmediate：
              // 落盘在同 tick 内紧随其后完成，此时 leaf 恰为该 user entry。
              // 用内容比对兜底，投递事件密集交错时错位会被识别并放弃记录，
              // 宁可不记也不错记（错记会把 raw 文本安到别人的气泡上）。
              const deferredText = msgText
              const deferredRaw = matched.rawInput
              const deferredActive = active
              setImmediate(() => {
                if (this.activeSessions.get(sessionId) !== deferredActive) return
                const leafId = deferredActive.session.sessionManager.getLeafId()
                if (!leafId) return
                const leafEntry = deferredActive.session.sessionManager.getEntry(leafId)
                if (!leafEntry || leafEntry.type !== 'message' || leafEntry.message.role !== 'user') return
                const leafText = extractRawUserText(leafEntry.message.content)
                if (leafText !== deferredText) return
                deferredActive.rawUserInputByEntryId ??= new Map()
                deferredActive.rawUserInputByEntryId.set(leafId, deferredRaw)
                try {
                  deferredActive.session.sessionManager.appendCustomEntry(USER_RAW_INPUT_CUSTOM_TYPE, {
                    entryId: leafId,
                    rawText: deferredRaw
                  } satisfies UserRawInputCustomData)
                } catch {
                  // Best-effort; in-memory map & collapseExpandedSkillBlocks cover fallback.
                }
              })
            }
          }
          if (!active.title) {
            const text = resolvedUserText ?? extractUserText(event.message.content)
            if (text) {
              active.title = text
              // 截断标题先行落位（失败兜底），随后异步尝试 AI 命名覆盖。
              active.firstUserTurnText = text
              this.maybeGenerateSessionTitle(sessionId, active, text)
            }
          }
          // Keep turnCounter aligned with live user messages. If a steering/follow-up
          // user message arrives mid-run after files were already mutated, finalize the
          // previous user turn first so each user prompt owns its own change set.
          const userCount = this.fileTransactions.tracker.getLiveUserTurnCount(active)
          const hasWork =
            Boolean(active.turnFileChanges && active.turnFileChanges.files.length > 0) ||
            Boolean(active.shellWriteExecuted)
          if (hasWork && active.turnCounter && userCount > active.turnCounter) {
            this.fileTransactions.tracker.scheduleFinalizeTurnFileChanges(sessionId, active)
            this.fileTransactions.tracker.resetTurnFileChangeState(active, userCount)
          } else if (userCount > 0) {
            active.turnCounter = userCount
          }
        }

        if (event.type === 'turn_start') {
          // Do NOT reset `turnFileChanges` on `turn_start`: a single user prompt often
          // spans many LLM tool-call turns (`turn_start` → `turn_end`), and all edits
          // across those sub-turns belong to the same user-visible reply.
          this.fileTransactions.tracker.ensureTurnFileChangeState(active)
        } else if (event.type === 'tool_execution_end') {
          prepared.delete(event.toolCallId)
        }
      }

      // 父会话生命周期喂养：通知闸门的时序与压缩防线依赖这些信号；
      // 按 sessionId 精确路由。Worker 会话不喂养——当前不支持嵌套派发。
      if (!worker) {
        if (event.type === 'agent_start') {
          this.subagentService.onParentAgentStart(sessionId)
        } else if (event.type === 'agent_settled') {
          this.subagentService.onParentAgentSettled(sessionId)
        } else if (event.type === 'compaction_end') {
          this.subagentService.onParentCompactionEnd(sessionId)
        }
      }

      if (worker) {
        this.events.forward(sessionId, event, {
          emitSessionId: worker.parentSessionId,
          attribution: {
            workerId: worker.workerId,
            workerSessionId: sessionId,
            workerMeta: { ...worker.workerMeta }
          }
        })
      } else {
        this.events.forward(sessionId, event)
      }
    })

    const entry: ActiveSessionEntry = {
      session,
      cwd,
      permissionMode,
      modelId: session.model?.id ?? '',
      providerId: (session.model as { provider?: string } | undefined)?.provider ?? '',
      nextMessageModel: this.readNextMessageModel(sessionId) ?? undefined,
      nextMessageThinkingLevel: this.readNextMessageThinkingLevel(sessionId),
      createdAt: Date.now(),
      updatedAt: Date.now(),
      unsubscribe,
      rawUserInputByEntryId: loadRawUserInputsFromSession(session.sessionManager),
      explicitlyReferencedSessionIds: worker
        ? undefined
        : this.loadExplicitlyReferencedSessionIds(session.sessionManager)
    }
    if (worker) {
      entry.workerOwned = { workerId: worker.workerId }
    }

    this.computerUseIndicator.end(sessionId)
    getBrowserUseService()?.endControlSession(sessionId)
    this.activeSessions.delete(sessionId)
    this.activeSessions.set(sessionId, entry)
    this.evictIdleSessions(sessionId)
    return entry
  }

  private touchActiveSession(sessionId: string): ActiveSessionEntry | undefined {
    const entry = this.activeSessions.get(sessionId)
    if (entry) {
      this.activeSessions.delete(sessionId)
      this.activeSessions.set(sessionId, entry)
    }
    return entry
  }

  /** 忙碌会话不可被淘汰：正在运行、有待审批、正在执行压缩（会写会话文件）、
   *  有暂存待补发的用户消息，或正处于 prompt 入站管线中。
   *  名下有活跃 Worker 的父会话同样不可淘汰：完成通知靠内存中的父会话投递——
   *  会话对象被 dispose 后 followUp 注入永久丢失（磁盘可恢复但注入时机已过）。 */
  private isSessionBusyEntry(entry: ActiveSessionEntry, sessionId?: string): boolean {
    if (!entry.workerOwned) {
      for (const worker of this.subagentService.listByParent(sessionId ?? '')) {
        if (worker.currentRun.active) return true
      }
    }
    return (
      !!entry.isRunning ||
      entry.session.isRetrying ||
      (entry.pendingApprovalCount ?? 0) > 0 ||
      entry.session.isCompacting ||
      (entry.pendingCompactionPrompts?.length ?? 0) > 0 ||
      !!entry.compactionPromptsDraining ||
      (entry.promptIngress ?? 0) > 0
    )
  }

  private evictIdleSessions(protectSessionId?: string): void {
    let idleCount = 0
    for (const [id, entry] of this.activeSessions.entries()) {
      const busy = this.isSessionBusyEntry(entry, id)
      // pinned（UI 挂载中）与 worker 会话不占空闲额度也不被淘汰：
      // worker 常态 idle 等 resume，入池即成首选淘汰对象，retention 承诺形同虚设；
      // 其生命周期由内核 retention sweep / 父会话销毁级联统一管理。
      if (!busy && !this.pinnedSessions.has(id) && !entry.workerOwned) idleCount++
    }
    if (idleCount <= MAX_IDLE_ACTIVE_SESSIONS) return

    for (const [id, entry] of this.activeSessions.entries()) {
      if (idleCount <= MAX_IDLE_ACTIVE_SESSIONS) break
      if (id === protectSessionId) continue
      if (this.pinnedSessions.has(id)) continue
      if (entry.workerOwned) continue
      const busy = this.isSessionBusyEntry(entry, id)
      if (busy) continue
      this.events.clearPendingMessageUpdate(id)
      this.fileTransactions.endScan(entry.scanWindow)
      this.fileTransactions.cancelSession(id)
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
      // dispose 不会关闭 MCP transport。
      void closeMcpTransports(id)
      try {
        entry.session.dispose()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(id)
      this.computerUseIndicator.end(id)
      getBrowserUseService()?.endControlSession(id)
      idleCount--
    }
  }

  public async newSession(cwd?: string, options?: { ownerId?: string; pinned?: boolean }): Promise<{ sessionId: string; permissionMode: PermissionMode }> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }
    await mkdir(this.sessionsDir, { recursive: true })

    const { SessionManager, createAgentSession } = await this.getPi()

    const resolvedCwd = cwd && cwd.trim() ? cwd.trim() : process.cwd()
    const sessionManager = SessionManager.create(resolvedCwd, this.sessionsDir, undefined, this.sessionAssets.imageCodec(() => true))
    const sessionId = sessionManager.getSessionId()
    const saveAsset = this.sessionAssets.forSession(sessionId, true)
    const modelObj = this.getActiveModelObject(sessionId, options?.ownerId)
    if (!modelObj) throw new Error(AGENT_NO_AVAILABLE_MODEL_MESSAGE)

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(resolvedCwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    const resourceLoader = new AgentResourceLoader({
      cwd: resolvedCwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt(), workerDelegationGuidancePrompt(), conversationRecallGuidancePrompt()],
      extraSkillDirs: this.workspaceConfigService.getExtraSkillDirs(),
      bundledSkillDirs: this.workspaceConfigService.getBundledSkillDirs(),
      disabledSkillNames: this.workspaceConfigService.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(sessionId, resolvedCwd)
    })
    await resourceLoader.reload()

    const { session } = await createAgentSession({
      cwd: resolvedCwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
      sessionManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(resolvedCwd, this.agentDir),
      excludeTools: excludedShellTools(),
      tools: shellToolModifiers(),
      customTools: [await createWebSearchTool({ getDefaultPlatform: () => this.getWebSearchPlatform() }), await createWebFetchTool(saveAsset), await createImageGenTool(resolvedCwd), await createMemoryTool(resolvedCwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), resolvedCwd, true, sessionId))
        .concat(await createWebAiTools(resolvedCwd) as never[])
        .concat(await this.createParentWorkerToolSet(sessionId) as never[])
        .concat(await this.createRecallToolSet(sessionId, resolvedCwd) as never[])
    })

    await this.bindMcpExtensions(sessionId, session)

    const wiredEntry = this.wireSession(sessionId, session, resolvedCwd, this.resolvePermissionMode(sessionId, options?.ownerId))
    this.bindSessionOwner(sessionId, options?.ownerId)
    // 会话创建即固化会话级配置快照：后续面板切换不影响其他会话的恢复
    // 注意 writeSessionPref 参数顺序为 (key, sessionId, value)——历史上此处
    // 误写为 (key, value, sessionId)，导致快照从未落盘且污染 agent_session_prefs
    // （偏好值成为外层键、会话 id 成为叶子值），启动时的迁移例程负责回收存量垃圾。
    this.writeSessionPref('permissionMode', sessionId, this.resolvePermissionMode(sessionId, options?.ownerId))
    this.writeSessionPref('thinkingLevel', sessionId, this.resolveThinkingLevel(sessionId, options?.ownerId))
    if (modelObj) {
      this.writeSessionPref('providerId', sessionId, (modelObj as { provider?: string }).provider ?? '')
      this.writeSessionPref('modelId', sessionId, modelObj.id)
    }
    this.writeCurrentSession(sessionId, options?.ownerId)
    if (options?.pinned) this.pinnedSessions.add(sessionId)

    // 返回权威 permissionMode：渲染层创建会话后以此覆盖显示态，
    // 与 resumeSession 路径对称，避免 UI 内存态与审批实际取值脱钩。
    return { sessionId, permissionMode: wiredEntry.permissionMode }
  }

  public async resumeSession(sessionId: string, options?: { ownerId?: string; pinned?: boolean }): Promise<Record<string, unknown>> {
    if (!this.modelRegistry || !this.modelRuntime) {
      await this.init()
    }

    if (options?.pinned) this.pinnedSessions.add(sessionId)

    const existing = this.touchActiveSession(sessionId)
    if (existing) {
      // Worker 会话由内核统一管理生命周期（resume 语义是 spawnWorker 续跑），
      // 普通 resume 一旦接线会装配父侧三工具且无 worker 上下文——突破防递归边界。
      if (existing.workerOwned) {
        throw new Error('该会话是 Worker（子 Agent）内部会话，不支持直接恢复；请通过 Worker 继续运行入口操作')
      }
      const forkOrigin = await this.resolveForkOrigin(existing.session.sessionManager)
      this.writeCurrentSession(sessionId, options?.ownerId)
      const activeModel = this.getActiveModelInfo(sessionId, options?.ownerId)
      const liveSteering = existing.session.getSteeringMessages()
      const liveFollowUp = existing.session.getFollowUpMessages()
      if (existing.queuedShadowSteer && existing.queuedShadowSteer.length > liveSteering.length) {
        existing.queuedShadowSteer = existing.queuedShadowSteer.slice(existing.queuedShadowSteer.length - liveSteering.length)
      }
      if (existing.queuedShadowFollowUp && existing.queuedShadowFollowUp.length > liveFollowUp.length) {
        existing.queuedShadowFollowUp = existing.queuedShadowFollowUp.slice(existing.queuedShadowFollowUp.length - liveFollowUp.length)
      }
      return {
        sessionId,
        messages: sanitizeMessagesForDisplay(existing),
        permissionMode: existing.permissionMode,
        model: activeModel.modelId,
        provider: activeModel.providerId,
        cwd: existing.cwd,
        thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
        pinned: this.pinnedSessions.has(sessionId),
        // 会话是否仍在主进程内存中运行（如恢复发生在长任务 mid-flight）。
        // 渲染层恢复消息时需要它来决定 assistant 条目该标 running 还是 complete，
        // 否则运行中的 image_gen/web_search 工具会被恢复成"已完成但无结果"的假成功。
        isRunning: existing.isRunning === true,
        pendingApprovals: this.permissionEngine.getPendingApprovals(sessionId),
        forkOrigin,
        queuedSteering: liveSteering.map((t, i) => ({
          text: resolveQueuedText(existing, t, false),
          images: existing.queuedShadowSteer?.[i]?.images
        })),
        queuedFollowUp: liveFollowUp.map((t, i) => ({
          text: resolveQueuedText(existing, t, false),
          images: existing.queuedShadowFollowUp?.[i]?.images
        }))
      }
    }

    const { SessionManager, createAgentSession } = await this.getPi()

    const sessionFile = await this.findSessionFile(sessionId)

    if (!sessionFile) {
      throw new Error(`Session ${sessionId} not found on disk`)
    }

    const sessionManager = SessionManager.open(sessionFile, this.sessionsDir, undefined, this.sessionAssets.imageCodec())
    const cwd = sessionManager.getCwd() || process.cwd()
    const externalImages = this.sessionAssets.usesImageReferences(sessionManager.getHeader())
    const saveAsset = this.sessionAssets.forSession(sessionId, externalImages)

    // 同上防线的磁盘分支：经会话文件路径迂回恢复 worker 会话时，
    // wireSession 没有 worker 上下文，会装上父侧派发工具形成嵌套派发。
    if (this.inspectWorkerOriginState(sessionManager)) {
      throw new Error('该会话是 Worker（子 Agent）内部会话，不支持直接恢复；请通过 Worker 继续运行入口操作')
    }

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')

    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt(), workerDelegationGuidancePrompt(), conversationRecallGuidancePrompt()],
      extraSkillDirs: this.workspaceConfigService.getExtraSkillDirs(),
      bundledSkillDirs: this.workspaceConfigService.getBundledSkillDirs(),
      disabledSkillNames: this.workspaceConfigService.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(sessionId, cwd)
    })
    await resourceLoader.reload()

    // 恢复会话的模型/思考强度以会话级持久化为准（多面板互不覆盖），
    // 其次面板级，最后才是旧全局键——修复"恢复旧会话被当前全局模型覆盖"的串扰。
    const modelObj = this.getActiveModelObject(sessionId, options?.ownerId)

    const { session } = await createAgentSession({
      cwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
      sessionManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(cwd, this.agentDir),
      excludeTools: excludedShellTools(),
      tools: shellToolModifiers(),
      customTools: [await createWebSearchTool({ getDefaultPlatform: () => this.getWebSearchPlatform() }), await createWebFetchTool(saveAsset), await createImageGenTool(cwd), await createMemoryTool(cwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), cwd, externalImages, sessionId))
        .concat(await createWebAiTools(cwd) as never[])
        .concat(await this.createParentWorkerToolSet(sessionId) as never[])
        .concat(await this.createRecallToolSet(sessionId, cwd) as never[])
    })

    await this.bindMcpExtensions(sessionId, session)

    const entry = this.wireSession(sessionId, session, cwd, this.resolvePermissionMode(sessionId, options?.ownerId))
    this.bindSessionOwner(sessionId, options?.ownerId)
    this.writeCurrentSession(sessionId, options?.ownerId)
    const forkOrigin = await this.resolveForkOrigin(session.sessionManager)

    return {
      sessionId,
      messages: sanitizeMessagesForDisplay(entry),
      permissionMode: entry.permissionMode,
      model: entry.modelId,
      provider: entry.providerId,
      cwd: entry.cwd,
      thinkingLevel: this.resolveThinkingLevel(sessionId, options?.ownerId),
      pinned: this.pinnedSessions.has(sessionId),
      isRunning: false,
      pendingApprovals: this.permissionEngine.getPendingApprovals(sessionId),
      forkOrigin
    }
  }

  /**
   * pi-coding-agent 的 `_expandSkillCommand` 仅识别消息开头且以空格分隔的单个 `/skill:name`。
   * 当用户在已有文本/附件后输入 `/` 选择 skill、skill 后紧跟换行、或一条消息包含多个 skill 时，
   * 在此统一前置（单个）或展开（多个）已加载的 skill，保证任意位置触发的 skill 都能生效。
   * 同时返回匹配器，用于把展开后的消息关联回原始用户输入（供撤回、队列恢复、历史回看使用）。
   */
  private async normalizeSkillCommands(
    session: AgentSession,
    text: string
  ): Promise<{
    prompt: string
    pendingRawInput?: PendingRawUserInput
  }> {
    const skills = session.resourceLoader?.getSkills?.().skills ?? []
    if (!skills.length || !text.includes('/skill:')) return { prompt: text }

    const skillMap = new Map(skills.map((s) => [s.name, s]))
    const hits: Array<{ skill: (typeof skills)[number]; start: number; end: number }> = []
    for (const match of text.matchAll(/(?:^|\s)(\/skill:([^\s/]+))(?=\s|$)/g)) {
      const token = match[1]
      const name = match[2]
      const skill = skillMap.get(name)
      if (!skill) continue
      const start = match.index + (match[0].length - token.length)
      hits.push({ skill, start, end: start + token.length })
    }
    if (hits.length === 0) return { prompt: text }

    const stripRanges = (src: string, ranges: Array<{ start: number; end: number }>): string => {
      let out = ''
      let cursor = 0
      for (const r of ranges) {
        let before = src.slice(cursor, r.start)
        const afterStart = r.end
        const nextChar = src[afterStart]
        if (/[ \t]+$/.test(before) && (nextChar === ' ' || nextChar === '\t' || nextChar === '\n' || nextChar === '\r' || nextChar === undefined)) {
          before = before.replace(/[ \t]+$/, '')
        }
        out += before
        cursor = afterStart
        if ((out === '' || out.endsWith('\n')) && (src[cursor] === ' ' || src[cursor] === '\t')) {
          while (src[cursor] === ' ' || src[cursor] === '\t') cursor++
        }
      }
      out += src.slice(cursor)
      return out.trim()
    }

    const rest = stripRanges(text, hits)
    if (hits.length === 1) {
      const skill = hits[0].skill
      const cmd = `/skill:${skill.name}`
      const isAlreadyLeading =
        hits[0].start === 0 && (hits[0].end === text.length || text[hits[0].end] === ' ')
      const prompt = isAlreadyLeading ? text : rest ? `${cmd} ${rest}` : cmd
      const expectedHead = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n`
      const expectedTail = rest ? `\n</skill>\n\n${rest}` : '\n</skill>'
      return {
        prompt,
        pendingRawInput: {
          rawInput: text,
          matchesExpanded: (expanded: string) =>
            expanded.startsWith(expectedHead) &&
            (expanded.endsWith(expectedTail) || expanded.includes(`${expectedTail}\n\n`))
        }
      }
    }

    const blocks: string[] = []
    const unexpanded: string[] = []
    for (const { skill } of hits) {
      try {
        const raw = await readFile(skill.filePath, 'utf-8')
        const body = raw.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
        blocks.push(
          `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`
        )
      } catch {
        unexpanded.push(`/skill:${skill.name}`)
      }
    }
    const bodyText = [...unexpanded, rest].filter(Boolean).join(' ')
    if (blocks.length === 0) return { prompt: bodyText || text }
    const expandedPrompt = bodyText ? `${blocks.join('\n\n')}\n\n${bodyText}` : blocks.join('\n\n')
    return {
      prompt: expandedPrompt,
      pendingRawInput: {
        rawInput: text,
        matchesExpanded: (expanded: string) =>
          expanded === expandedPrompt || expanded.startsWith(`${expandedPrompt}\n\n`)
      }
    }
  }

  public async prompt(
    sessionId: string,
    promptText: string,
    attachments?: string[],
    streamingBehavior?: 'steer' | 'followUp',
    images?: Array<{ data: string; mimeType: string }>,
    editorContext?: AgentEditorContext,
    referencedConversations?: AgentReferencedConversation[]
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }

    if (!active) {
      throw new Error(`Cannot prompt inactive session: ${sessionId}`)
    }

    // 压缩执行期间 pi 会硬拒绝 prompt()（"Cannot submit a prompt while compaction is in progress"），
    // 用户消息不能丢：暂存完整入参，待 compaction_end 后按序补发。
    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({ promptText, attachments, streamingBehavior, images, editorContext, referencedConversations })
      return
    }

    // 全部输入统一串行化入链（空链时立即执行，微任务延迟可忽略）：
    // 中断式 steer 内含 abort→settled→重发窗口，并发提交若不打散，两条消息
    // 会各自触发 abort 互相踩踏；preflight 窗口（isStreaming 尚未置位）同理。
    // promptLocked 在执行点重新评估 isStreaming/压缩/相位，时序竞争全部收敛。
    const run = (active.interruptChain ?? Promise.resolve()).then(() =>
      this.promptLocked(sessionId, promptText, attachments, streamingBehavior, images, editorContext, referencedConversations)
    )
    active.interruptChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** prompt() 的串行临界区内核：在 mutex 保护下评估相位并分派。
   *  压缩判断在这里复查——链上等待期间压缩可能已经开始。 */
  private async promptLocked(
    sessionId: string,
    promptText: string,
    attachments?: string[],
    streamingBehavior?: 'steer' | 'followUp',
    images?: Array<{ data: string; mimeType: string }>,
    editorContext?: AgentEditorContext,
    referencedConversations?: AgentReferencedConversation[]
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }
    if (!active) {
      throw new Error(`Cannot prompt inactive session: ${sessionId}`)
    }

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({ promptText, attachments, streamingBehavior, images, editorContext, referencedConversations })
      return
    }

    const runActive = this.isAgentRunActive(active)
    const steerCanApplyBeforeDispatch =
      streamingBehavior === 'steer' &&
      !active.session.isRetrying &&
      active.agentPhase !== 'llm'
    if (!runActive || steerCanApplyBeforeDispatch) {
      await this.applyNextMessageModel(sessionId, active)
    }
    await this.ensureActiveSessionModel(sessionId)

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({ promptText, attachments, streamingBehavior, images, editorContext, referencedConversations })
      return
    }

    // 相位分派：LLM 流式生成期间， steer 语义应是"打断当前生成、立即介入"——
    // 内核边界注入要等到当前回合自然结束，长回答场景下实质等同排队，
    // 违背用户 steer 意图。工具执行期则相反：工具调用必须原子完成
    // （截断会产生孤儿 toolCall，下一轮 API 直接拒绝）。Worker 的前台等待
    // 可独立转交后台，工具正常返回后由内核在回合边界注入消息。
    const canInterruptForSteer =
      streamingBehavior !== 'followUp' &&
      ((active.session.isStreaming && active.agentPhase === 'llm') || active.session.isRetrying)
    if (canInterruptForSteer) {
      const interrupted = await this.tryInterruptSteer(sessionId, active, promptText, attachments, images, editorContext, referencedConversations)
      if (interrupted) return
    }
    if (
      streamingBehavior === 'steer' &&
      !active.session.isRetrying &&
      this.readNextMessageModel(sessionId)
    ) {
      await this.applyNextMessageModel(sessionId, active)
      await this.ensureActiveSessionModel(sessionId)
    }

    const activePath = typeof editorContext?.activeFilePath === 'string' ? editorContext.activeFilePath.trim() : ''
    active.interruptCheckpoint = undefined
    active.pendingEditorContext = activePath
      ? {
          activeFilePath: activePath,
          ...(editorContext?.category ? { category: editorContext.category } : {}),
          isDirty: Boolean(editorContext?.isDirty)
        }
      : null

    await this.stageReferencedConversations(active, promptText, referencedConversations)

    // 入站计数：从这里到 run 真正启动（或失败）的窗口内，pi 的 isIdle 始终为 true，
    // 挂起的手动压缩若只看 isIdle 会在 preflight 中途与即将到来的 run 并发。
    active.promptIngress = (active.promptIngress ?? 0) + 1
    try {
      await this.dispatchPrompt(sessionId, active, promptText, attachments, streamingBehavior, images)
    } catch (err) {
      this.releasePromptIngress(sessionId, active)
      throw err
    }
  }

  /** prompt() 管线计数递减；归零时若有挂起的手动压缩，补一次 flush 调度——
   *  preflight 失败的 prompt 不会产生新的 agent_settled，压缩意图不能因此搁浅。 */
  private releasePromptIngress(sessionId: string, active: ActiveSessionEntry): void {
    active.promptIngress = Math.max(0, (active.promptIngress ?? 0) - 1)
    if (active.promptIngress === 0 && active.pendingManualCompact) {
      this.flushPendingManualCompact(sessionId, active)
    }
  }

  private async dispatchPrompt(
    sessionId: string,
    active: ActiveSessionEntry,
    promptText: string,
    attachments: string[] | undefined,
    streamingBehavior: 'steer' | 'followUp' | undefined,
    images: Array<{ data: string; mimeType: string }> | undefined
  ): Promise<void> {
    let finalPrompt = promptText
    if (attachments && attachments.length > 0) {
      const unreferenced = attachments.filter((filePath) => !promptText.includes(filePath))
      if (unreferenced.length > 0) {
        finalPrompt = `${finalPrompt}\n\n${unreferenced.map((f) => `@${f}`).join(' ')}`
      }
    }
    const normalized = await this.normalizeSkillCommands(active.session, finalPrompt)
    finalPrompt = normalized.prompt
    const pendingEntry = normalized.pendingRawInput
    if (pendingEntry) {
      active.pendingRawUserInputs ??= []
      active.pendingRawUserInputs.push(pendingEntry)
    }

    // If the agent is already streaming and the caller didn't specify how to
    // queue, default to steer (inject at next turn boundary) — covers the
    // resume-a-running-session window where the renderer's optimistic
    // runningSessionIds hasn't caught up yet.
    const behavior =
      streamingBehavior ?? (active.session.isStreaming ? 'steer' : undefined)

    const imageParts =
      images && images.length > 0
        ? images.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
        : undefined
    // 内核队列只存文本，图片附件靠影子队列找回（abort 恢复/单条撤回）。
    // clearQueue/prompt 会同步触发 _emitQueueUpdate，因此影子必须在 prompt 前入队，失败时回滚。
    const willQueue = active.session.isStreaming && (behavior === 'steer' || behavior === 'followUp')
    const shadow: QueuedShadowMessage | null = willQueue ? { text: finalPrompt, images } : null
    if (shadow) {
      if (behavior === 'steer') {
        active.queuedShadowSteer ??= []
        active.queuedShadowSteer.push(shadow)
      } else {
        active.queuedShadowFollowUp ??= []
        active.queuedShadowFollowUp.push(shadow)
      }
    }
    // 内核 prompt() 的 promise 在 idle 路径下直到整个 run 结束（agent_settled 发射完毕）
    // 才 settle；ingress 因此覆盖 preflight 与整个 run，时序上 release 先于 flush 的
    // setImmediate 执行，恰好正确。
    const submission = active.session.prompt(finalPrompt, {
      streamingBehavior: behavior,
      images: imageParts,
      preflightResult: (disposition) => {
        if (behavior === 'steer' && disposition === 'queued') {
          this.subagentService.continueForegroundWorkersInBackground(sessionId)
        }
      }
    })
    submission.then(
      () => this.releasePromptIngress(sessionId, active),
      () => this.releasePromptIngress(sessionId, active)
    )
    submission.catch((err: Error) => {
      if (shadow) {
        const list = behavior === 'steer' ? active.queuedShadowSteer : active.queuedShadowFollowUp
        const sIdx = list?.indexOf(shadow) ?? -1
        if (list && sIdx >= 0) list.splice(sIdx, 1)
      }
      if (pendingEntry && active?.pendingRawUserInputs) {
        const idx = active.pendingRawUserInputs.indexOf(pendingEntry)
        if (idx >= 0) active.pendingRawUserInputs.splice(idx, 1)
      }
      console.error(`[AgentSessionService] Error during prompt for session ${sessionId}:`, err)
      const errorText = err instanceof Error ? err.message : String(err)
      this.maybeNotifyRunFailed(sessionId, errorText)
      this.events.forward(sessionId, {
        type: 'agent_end',
        messages: active!.session.agent.state.messages,
        willRetry: false,
        // 同步失败（No API key / 参数错误等）不会产出 assistant 消息，
        // 流式事件的 errorMessage 链路整段缺席；错误必须随 agent_end 透给渲染层，
        // 否则该层只能把占位消息标成 complete，UI 表现为无提示的空回复。
        error: errorText
      } as AgentSessionEvent & { error: string })
    })
  }

  // ==========================================================================
  // 完成系统通知与未读标记（已委派至 AgentNotificationManager）
  // ==========================================================================

  public getNotifyConfig(): { enabled: boolean } {
    return this.notificationManager.getNotifyConfig()
  }

  public setNotifyEnabled(enabled: boolean): { enabled: boolean } {
    return this.notificationManager.setNotifyEnabled(enabled)
  }

  public getWebSearchPlatform(): string {
    return normalizeWebSearchPlatform(this.store.get(WEB_SEARCH_PLATFORM_STORE_KEY))
  }

  public setWebSearchPlatform(platform: unknown): { platform: string } {
    if (platform !== undefined && (typeof platform !== 'string' || normalizeWebSearchPlatform(platform) !== platform.trim())) {
      throw new Error('不支持的联网搜索平台')
    }
    const normalized = normalizeWebSearchPlatform(platform)
    this.store.set(WEB_SEARCH_PLATFORM_STORE_KEY, normalized)
    return { platform: normalized }
  }

  public listUnreadSessionIds(): string[] {
    return this.notificationManager.listUnreadSessionIds()
  }

  public markUnread(sessionId: string): void {
    this.notificationManager.markUnread(sessionId)
  }

  /** 渲染层确认会话进入视野（点开/恢复/已展示且 settle 到达）后回报清除。 */
  public clearUnread(sessionId: string): void {
    this.notificationManager.clearUnread(sessionId)
  }

  private maybeNotifyRunSettled(sessionId: string, active: ActiveSessionEntry, aborted: boolean): void {
    this.notificationManager.maybeNotifyRunSettled(sessionId, active, aborted)
  }

  private maybeNotifyRunFailed(sessionId: string, errorText: string): void {
    this.notificationManager.maybeNotifyRunFailed(sessionId, errorText)
  }

  private maybeNotifyApprovalRequired(req: ApprovalRequest): void {
    this.notificationManager.maybeNotifyApprovalRequired(req)
  }

  /** 中断打捞包装的上限：部分内容只用于让模型知道"被打断前写到哪"，
   *  全文保留会挤占后续上下文预算；截断在字符边界即可（模型只需语义线索）。 */
  private static readonly INTERRUPT_SALVAGE_CAP = 4000
  private static readonly CONTINUE_CUSTOM_TYPE = 'multideck:continue_interrupted'

  private buildContinueInstruction(
    checkpoint: ActiveSessionEntry['interruptCheckpoint'] | undefined,
    active: ActiveSessionEntry
  ): string {
    const partial = (checkpoint?.partialText ?? '').trim()
    let body: string
    if (checkpoint?.phase === 'llm' && partial.length > 0) {
      const salvage =
        partial.length > AgentSessionService.INTERRUPT_SALVAGE_CAP
          ? `${partial.slice(0, AgentSessionService.INTERRUPT_SALVAGE_CAP)}…`
          : partial
      body =
        `<interrupted_partial_response>\n${salvage}\n</interrupted_partial_response>\n\n` +
        `用户在你输出过程中暂停了任务，以上是暂停前已经产出的部分内容。请直接从断点衔接完成剩余回答或工具调用，不要从头重复已经写出的内容。`
    } else if (checkpoint?.phase === 'tools') {
      body =
        `上一轮在工具执行或等待确认阶段被用户暂停，部分工具结果可能标记为 Operation aborted。` +
        `请根据上下文中已完成的工具结果与当前工作区实际状态，从断点继续完成任务，不要重复已完成且已生效的操作。`
    } else {
      body =
        `上一轮任务被中止或未能完成。请结合完整对话历史与当前工作区现状，直接继续完成尚未完成的任务，不要从头重复已完成的工作。`
    }

    if (
      checkpoint &&
      (checkpoint.modelId !== active.modelId || checkpoint.providerId !== active.providerId)
    ) {
      body += `\n\n（注意：用户已在暂停/切换期间更换了模型，请基于已有上下文与工作区现状无缝接力完成任务。）`
    }
    return body
  }

  /**
   * 断点续跑：对手动暂停（或报错换模型后）的会话发起一轮隐藏续跑消息，
   * 不产生可见 user 气泡，不改动 turnCounter。
   */
  public async continueSession(
    sessionId: string,
    editorContext?: AgentEditorContext
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }
    if (!active) {
      throw new Error(`Cannot continue inactive session: ${sessionId}`)
    }

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({
        kind: 'continue',
        promptText: '',
        editorContext
      })
      return
    }

    const run = (active.interruptChain ?? Promise.resolve()).then(() =>
      this.continueSessionLocked(sessionId, editorContext)
    )
    active.interruptChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async continueSessionLocked(
    sessionId: string,
    editorContext?: AgentEditorContext
  ): Promise<void> {
    let active = this.touchActiveSession(sessionId)
    if (!active) {
      await this.resumeSession(sessionId)
      active = this.touchActiveSession(sessionId)
    }
    if (!active) {
      throw new Error(`Cannot continue inactive session: ${sessionId}`)
    }

    if (active.session.isCompacting) {
      active.pendingCompactionPrompts ??= []
      active.pendingCompactionPrompts.push({
        kind: 'continue',
        promptText: '',
        editorContext
      })
      return
    }

    if (this.isAgentRunActive(active)) {
      return
    }

    await this.applyNextMessageModel(sessionId, active)
    await this.ensureActiveSessionModel(sessionId)

    const activePath = typeof editorContext?.activeFilePath === 'string' ? editorContext.activeFilePath.trim() : ''
    active.pendingEditorContext = activePath
      ? {
          activeFilePath: activePath,
          ...(editorContext?.category ? { category: editorContext.category } : {}),
          isDirty: Boolean(editorContext?.isDirty)
        }
      : null

    const checkpoint = active.interruptCheckpoint
    active.interruptCheckpoint = undefined
    const instruction = this.buildContinueInstruction(checkpoint, active)
    const modelSwitched = Boolean(
      checkpoint && (checkpoint.modelId !== active.modelId || checkpoint.providerId !== active.providerId)
    )

    active.promptIngress = (active.promptIngress ?? 0) + 1
    try {
      // 严禁 await submission：空闲态下 sendCustomMessage(triggerTurn:true) 直到整轮
      // agent run 结束（agent_settled 发射完毕）才 settle，await 会阻塞 IPC 返回。
      const submission = active.session.sendCustomMessage(
        {
          customType: AgentSessionService.CONTINUE_CUSTOM_TYPE,
          content: instruction,
          display: false,
          details: {
            phase: checkpoint?.phase ?? 'unknown',
            modelSwitched
          }
        },
        { triggerTurn: true }
      )
      submission.then(
        () => this.releasePromptIngress(sessionId, active),
        () => this.releasePromptIngress(sessionId, active)
      )
      submission.catch((err: Error) => {
        console.error(`[AgentSessionService] continueSession failed for session ${sessionId}:`, err)
        this.events.forward(sessionId, {
          type: 'agent_end',
          messages: active.session.agent.state.messages,
          willRetry: false,
          error: err instanceof Error ? err.message : String(err)
        } as AgentSessionEvent & { error: string })
      })
    } catch (err) {
      this.releasePromptIngress(sessionId, active)
      throw err
    }
  }

  /**
   * 中断式 steer：abort 当前流式生成或重试退避，把已产出内容作为用户新指令
   * 的前缀重新发起一轮。返回 true 表示已接管；false 表示条件已变化，调用方
   * 回退到内核边界注入。
   *
   * abort 只发生在 LLM 生成期，未入库内容不会留下截断 toolCall；打捞文本
   * 必须包装进用户消息以保留“接着写”的前缀语义，但不进入 UI 气泡。
   */
  private async tryInterruptSteer(
    sessionId: string,
    active: ActiveSessionEntry,
    promptText: string,
    attachments: string[] | undefined,
    images: Array<{ data: string; mimeType: string }> | undefined,
    editorContext?: AgentEditorContext,
    referencedConversations?: AgentReferencedConversation[]
  ): Promise<boolean> {
    // 只打断纯生成：一旦本回合已经发起过工具调用，说明 LLM 正在编排动作链，
    // 打断会把用户意图插进半成品计划中间，且工具批通常很快完成——不值得。
    // 纯生成的判定用相位即可：llm 相位从 assistant message_start 起算，
    // 任何 tool_execution_start 都会先把它翻转为 tools。
    const isRetrying = active.session.isRetrying
    if ((active.agentPhase !== 'llm' || !active.session.isStreaming) && !isRetrying) return false

    const partial = (active.latestPartialText ?? '').trim()

    // 先暂存内核队列里尚未投递的排队消息（steering/followUp）：
    // abort() 的恢复路径会把它们弹回输入框，但中断是实现细节而非用户停止——
    // 这些消息承载的是用户已确认的逐条执行意图，必须在重发 run 里继续排队。
    // clearQueue 与内核 drain 都是同步段，无交错窗口；影子按位一并取出。
    let heldSteering: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
    let heldFollowUp: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
    try {
      const shadowSteer = [...(active.queuedShadowSteer ?? [])]
      const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
      const queued = active.session.clearQueue()
      active.queuedShadowSteer = []
      active.queuedShadowFollowUp = []
      heldSteering = queued.steering.map((text, i) => ({ text, images: shadowSteer[i]?.images }))
      heldFollowUp = queued.followUp.map((text, i) => ({ text, images: shadowFollowUp[i]?.images }))
    } catch {
      // clearQueue best-effort：失败则落入 abort 的常规恢复路径，不丢消息。
    }

    // 复用完整 abort 流程（写锁释放/审批取消/文件变更收尾），与手动停止
    // 走完全相同的收尾路径，避免双份维护带来的漂移。
    this.subagentService.detachBackgroundWorkersFromCaller(sessionId)
    await this.abort(sessionId)

    // abort 后相位已复位；abort 本身也可能触发新的压缩（收尾路径副作用），
    // 此时重发必然被内核硬拒——走压缩暂存队列，compaction_end 后按序补发。
    const entry = this.activeSessions.get(sessionId)
    if (!entry) return true

    // 文档感知上下文与常规路径同期待：重发 run 的 before_agent_start 会消费它。
    entry.interruptCheckpoint = undefined
    const activePath = typeof editorContext?.activeFilePath === 'string' ? editorContext.activeFilePath.trim() : ''
    entry.pendingEditorContext = activePath
      ? {
          activeFilePath: activePath,
          ...(editorContext?.category ? { category: editorContext.category } : {}),
          isDirty: Boolean(editorContext?.isDirty)
        }
      : null

    if (entry.session.isCompacting) {
      entry.pendingCompactionPrompts ??= []
      entry.pendingCompactionPrompts.push({
        promptText,
        attachments,
        streamingBehavior: 'steer',
        images,
        editorContext,
        referencedConversations
      })
      // 暂存的排队消息不丢：追加到压缩队列尾部，compaction_end 后按序补发。
      // steering 先于 followUp 恢复投递顺序（与内核注入优先级一致）。
      for (const item of heldSteering) {
        entry.pendingCompactionPrompts.push({
          promptText: item.text,
          attachments: undefined,
          streamingBehavior: 'steer',
          images: item.images,
          editorContext: undefined
        })
      }
      for (const item of heldFollowUp) {
        entry.pendingCompactionPrompts.push({
          promptText: item.text,
          attachments: undefined,
          streamingBehavior: 'followUp',
          images: item.images,
          editorContext: undefined
        })
      }
      return true
    }
    await this.applyNextMessageModel(sessionId, entry)
    await this.ensureActiveSessionModel(sessionId)
    // abort 窗口内 run 恰好自然结束/相位翻转：内容与上下文仍然有效，
    // 中断语义已无法兑现（生成已完成），退回常规边界注入更诚实。
    // 但"run 已结束"本身就是 steer 的最佳落点——直接重新发起新 run 即可，
    // 这正是下面重发路径的行为，无需回退。

    let finalPrompt = promptText
    if (attachments && attachments.length > 0) {
      const unreferenced = attachments.filter((filePath) => !finalPrompt.includes(filePath))
      if (unreferenced.length > 0) {
        finalPrompt = `${finalPrompt}\n\n${unreferenced.map((f) => `@${f}`).join(' ')}`
      }
    }
    await this.stageReferencedConversations(entry, promptText, referencedConversations)

    const normalized = await this.normalizeSkillCommands(entry.session, finalPrompt)
    finalPrompt = normalized.prompt

    if (partial.length > 0) {
      const salvage = partial.length > AgentSessionService.INTERRUPT_SALVAGE_CAP
        ? `${partial.slice(0, AgentSessionService.INTERRUPT_SALVAGE_CAP)}…`
        : partial
      finalPrompt =
        `<interrupted_partial_response>\n${salvage}\n</interrupted_partial_response>\n\n` +
        `（以上是你在回答中被这条消息打断前已经写出的部分内容，请结合它继续，不要简单重复。）\n\n${finalPrompt}`
    }

    const pendingEntry = {
      rawInput: promptText,
      matchesExpanded: (expanded: string) =>
        normalized.pendingRawInput
          ? expanded.endsWith(normalized.prompt) || expanded === normalized.prompt
          : expanded.endsWith(finalPrompt) || expanded === finalPrompt
    }
    entry.pendingRawUserInputs ??= []
    entry.pendingRawUserInputs.push(pendingEntry)

    entry.promptIngress = (entry.promptIngress ?? 0) + 1
    try {
      const imageParts =
        images && images.length > 0
          ? images.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
          : undefined
      const submission = entry.session.prompt(finalPrompt, { images: imageParts })
      submission.then(
        () => this.releasePromptIngress(sessionId, entry),
        () => this.releasePromptIngress(sessionId, entry)
      )
      submission.catch((err: Error) => {
        const idx = entry.pendingRawUserInputs?.indexOf(pendingEntry) ?? -1
        if (idx >= 0) entry.pendingRawUserInputs?.splice(idx, 1)
        console.error(`[AgentSessionService] interrupt-steer reprompt failed for session ${sessionId}:`, err)
        this.events.forward(sessionId, {
          type: 'agent_end',
          messages: entry.session.agent.state.messages,
          willRetry: false,
          error: err instanceof Error ? err.message : String(err)
        } as AgentSessionEvent & { error: string })
      })
    } catch (err) {
      this.releasePromptIngress(sessionId, entry)
      throw err
    }

    // 重发已受理：把暂存的排队消息按原序重新入队（steering 先于 followUp，
    // 与内核注入优先级一致）。重发 run 此刻处于 preflight/生成早期，
    // isStreaming 即将或已经置位，steer/followUp 公开 API 正常排队。
    // 失败兜底弹回输入框——消息绝不静默丢失。
    // 必须 await：链项要覆盖整个重入队段，否则游离的 fire-and-forget 循环
    // 会与后续入链的 steer/cancel 交错，破坏"按用户键入先后"的顺序语义。
    if (heldSteering.length > 0 || heldFollowUp.length > 0) {
      await (async () => {
        // 重发 run 的 preflight 期间 isStreaming 尚未置位，立刻 steer 会被
        // 内核拒绝；等待运行真正开始（超时兜底，与压缩泵同一宽容策略）。
        await this.waitForRunStart(entry.session)
        const failed: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }> = []
        for (const item of heldSteering) {
          const shadowEntry: QueuedShadowMessage = { text: item.text, images: item.images }
          entry.queuedShadowSteer ??= []
          entry.queuedShadowSteer.push(shadowEntry)
          try {
            const imageParts = item.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
            await entry.session.steer(item.text, imageParts)
          } catch {
            const idx = entry.queuedShadowSteer.indexOf(shadowEntry)
            if (idx >= 0) entry.queuedShadowSteer.splice(idx, 1)
            failed.push(item)
          }
        }
        for (const item of heldFollowUp) {
          const shadowEntry: QueuedShadowMessage = { text: item.text, images: item.images }
          entry.queuedShadowFollowUp ??= []
          entry.queuedShadowFollowUp.push(shadowEntry)
          try {
            const imageParts = item.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
            await entry.session.followUp(item.text, imageParts)
          } catch {
            const idx = entry.queuedShadowFollowUp.indexOf(shadowEntry)
            if (idx >= 0) entry.queuedShadowFollowUp.splice(idx, 1)
            failed.push(item)
          }
        }
        if (failed.length > 0) {
          this.events.forward(sessionId, {
            type: 'queue_cleared',
            texts: failed.map((f) => resolveQueuedText(entry, f.text, false)),
            images: failed.map((f) => f.images)
          })
        }
      })()
    }
    return true
  }

  /**
   * 撤回单条排队消息（尚未投递的 kernel steering/followUp）。
   * 内核无逐条删除 API，实现为 clearQueue + 按序重新入队；clearQueue 与
   * drain 都是同步段。必须走 prompt 串行链，避免与中断式 steer 的队列
   * 操作交错。
   */
  public async cancelQueuedMessage(sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<CancelQueuedResult> {
    const active0 = this.activeSessions.get(sessionId)
    if (!active0) return { cancelled: false }
    const run: Promise<CancelQueuedResult> = (active0.interruptChain ?? Promise.resolve()).then(() =>
      this.cancelQueuedLocked(sessionId, kind, index)
    )
    active0.interruptChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async cancelQueuedLocked(sessionId: string, kind: 'steer' | 'followUp', index: number): Promise<CancelQueuedResult> {
    const active = this.activeSessions.get(sessionId)
    if (!active || !active.session.isStreaming) return { cancelled: false }
    if (index < 0) return { cancelled: false }

    // 必须在 clearQueue() 前快照影子队列：内核 clearQueue 会同步触发 _emitQueueUpdate([])，
    // 若后取则已被长度对齐裁空。同时抑制中间重排产生的多次 queue_update，退出时统一派发一次。
    const shadowSteer = [...(active.queuedShadowSteer ?? [])]
    const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
    active.suppressQueueUpdates = true
    try {
      const queued = active.session.clearQueue()
      const sourceArr = kind === 'steer' ? queued.steering : queued.followUp
      if (index >= sourceArr.length) {
        // 索引越界说明目标已被投递；把清出来的条目原样恢复，避免误伤其他消息。
        await this.requeueRecovered(active, queued, shadowSteer, shadowFollowUp)
        return { cancelled: false }
      }

      const cancelledRaw = sourceArr[index]
      const cancelledText = resolveQueuedText(active, cancelledRaw, true)
      const cancelledImages = (kind === 'steer' ? shadowSteer[index] : shadowFollowUp[index])?.images

      // 影子队列按位同步丢弃；clearQueue 后影子整体清空，按新队列重建。
      active.queuedShadowSteer = []
      active.queuedShadowFollowUp = []

      const keptSteer = queued.steering.filter((_, i) => i !== (kind === 'steer' ? index : -1))
      const keptFollowUp = queued.followUp.filter((_, i) => i !== (kind === 'followUp' ? index : -1))
      try {
        for (let i = 0; i < keptSteer.length; i++) {
          const shadow = shadowSteer[kind === 'steer' && i >= index ? i + 1 : i]
          const imageParts = shadow?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
          const shadowEntry: QueuedShadowMessage = { text: keptSteer[i], images: shadow?.images }
          active.queuedShadowSteer.push(shadowEntry)
          try {
            await active.session.steer(keptSteer[i], imageParts)
          } catch (err) {
            const sIdx = active.queuedShadowSteer.indexOf(shadowEntry)
            if (sIdx >= 0) active.queuedShadowSteer.splice(sIdx, 1)
            throw err
          }
        }
        for (let i = 0; i < keptFollowUp.length; i++) {
          const shadow = shadowFollowUp[kind === 'followUp' && i >= index ? i + 1 : i]
          const imageParts = shadow?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
          const shadowEntry: QueuedShadowMessage = { text: keptFollowUp[i], images: shadow?.images }
          active.queuedShadowFollowUp.push(shadowEntry)
          try {
            await active.session.followUp(keptFollowUp[i], imageParts)
          } catch (err) {
            const sIdx = active.queuedShadowFollowUp.indexOf(shadowEntry)
            if (sIdx >= 0) active.queuedShadowFollowUp.splice(sIdx, 1)
            throw err
          }
        }
      } catch (err) {
        console.warn(`[AgentSessionService] requeue after cancel failed for session ${sessionId}:`, err)
      }
      return { cancelled: true, text: cancelledText, images: cancelledImages }
    } finally {
      active.suppressQueueUpdates = false
      if (this.activeSessions.get(sessionId) === active) {
        this.events.forward(sessionId, {
          type: 'queue_update',
          steering: [...active.session.getSteeringMessages()],
          followUp: [...active.session.getFollowUpMessages()],
          reason: 'cancelled'
        })
      }
    }
  }

  /** clearQueue 结果按原样重新入队（cancel 越界时的无损恢复路径）。 */
  private async requeueRecovered(
    active: ActiveSessionEntry,
    queued: { steering: string[]; followUp: string[] },
    shadowSteer: QueuedShadowMessage[],
    shadowFollowUp: QueuedShadowMessage[]
  ): Promise<void> {
    active.queuedShadowSteer = []
    active.queuedShadowFollowUp = []
    for (let i = 0; i < queued.steering.length; i++) {
      const imageParts = shadowSteer[i]?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
      const shadowEntry: QueuedShadowMessage = { text: queued.steering[i], images: shadowSteer[i]?.images }
      active.queuedShadowSteer.push(shadowEntry)
      try {
        await active.session.steer(queued.steering[i], imageParts)
      } catch (err) {
        const sIdx = active.queuedShadowSteer.indexOf(shadowEntry)
        if (sIdx >= 0) active.queuedShadowSteer.splice(sIdx, 1)
        throw err
      }
    }
    for (let i = 0; i < queued.followUp.length; i++) {
      const imageParts = shadowFollowUp[i]?.images?.map((img) => ({ type: 'image' as const, data: img.data, mimeType: img.mimeType }))
      const shadowEntry: QueuedShadowMessage = { text: queued.followUp[i], images: shadowFollowUp[i]?.images }
      active.queuedShadowFollowUp.push(shadowEntry)
      try {
        await active.session.followUp(queued.followUp[i], imageParts)
      } catch (err) {
        const sIdx = active.queuedShadowFollowUp.indexOf(shadowEntry)
        if (sIdx >= 0) active.queuedShadowFollowUp.splice(sIdx, 1)
        throw err
      }
    }
  }

  public async abort(sessionId: string): Promise<void> {
    this.permissionEngine.cancelPendingApprovalsForSession(sessionId)
    const active = this.activeSessions.get(sessionId)
    if (active) {
      // 必须在 session.abort() 前同步捕获断点快照：abort 触发的 agent_end/agent_settled
      // 会立即清空 active.latestPartialText 并复位 agentPhase。
      if (active.isRunning || active.session.isStreaming || active.session.isRetrying) {
        active.interruptCheckpoint = {
          phase: active.agentPhase ?? 'settling',
          partialText: active.latestPartialText ?? '',
          modelId: active.modelId,
          providerId: active.providerId,
          abortedAt: Date.now()
        }
      }
      // 只移除等待项，执行中的资源由 execute 的 finally 在实际停写后释放。
      this.fileTransactions.cancelSession(sessionId)
      await active.session.abort()
      this.fileTransactions.tracker.scheduleFinalizeTurnFileChanges(sessionId, active)

      // Recover queued (not yet delivered) steering/follow-up texts back to
      // the composer AFTER abort succeeded, so a failed abort doesn't lose them.
      // followUp 先于 steering 排列：followUp 通常先于 steering 键入（运行早期
      // 排队等待），steering 是后到的打断指令，按键入先后恢复最符合用户记忆。
      // 图片附件从影子队列找回（内核队列只存文本）。
      try {
        const shadowSteer = [...(active.queuedShadowSteer ?? [])]
        const shadowFollowUp = [...(active.queuedShadowFollowUp ?? [])]
        const queued = active.session.clearQueue()
        active.queuedShadowSteer = []
        active.queuedShadowFollowUp = []
        const texts = [...queued.followUp, ...queued.steering]
          .filter(Boolean)
          .map((t) => resolveQueuedText(active, t, true))
        const images: Array<Array<{ data: string; mimeType: string }> | undefined> = [
          ...queued.followUp.map((_, i) => shadowFollowUp[i]?.images),
          ...queued.steering.map((_, i) => shadowSteer[i]?.images)
        ]
        if (texts.length > 0) {
          this.events.forward(sessionId, {
            type: 'queue_cleared',
            texts,
            images
          })
        }
      } catch {
        // clearQueue is best-effort; never let it mask the abort result.
      }
    }
  }

  /**
   * 撤回指定用户消息之前的对话，并把原文交回输入框。pi 会话是 append-only
   * 树，默认只移动 leaf；只有 `revertFiles` 才回滚已落盘文件，废弃分支仍
   * 保留在会话文件中。
   *
   * 只允许撤回当前分支最近一条用户消息，确保一次只退一步。请求回滚文件
   * 时复用 changed-files 卡片的校验路径；回滚失败则中止撤回，避免会话状态
   * 与工作区不一致。
   */
  public async rewindToUserMessage(
    sessionId: string,
    options?: { entryId?: string; revertFiles?: boolean }
  ): Promise<{ editorText: string; images?: Array<{ data: string; mimeType: string }> }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) {
      throw new Error(`Session ${sessionId} is not active`)
    }
    if (active.isRunning) {
      throw new Error('任务正在运行，无法撤回')
    }
    const session = active.session
    const sessionManager = session.sessionManager

    // 目标：显式 entryId，否则当前分支最后一条用户消息（仅支持退一步）。
    let targetId = options?.entryId
    let targetEntry = targetId ? sessionManager.getEntry(targetId) : undefined
    if (!targetEntry) {
      const branch = sessionManager.getBranch()
      for (let i = branch.length - 1; i >= 0; i--) {
        const entry = branch[i]
        if (entry.type === 'message' && entry.message.role === 'user') {
          targetId = entry.id
          targetEntry = entry
          break
        }
      }
    }
    if (!targetId || !targetEntry || targetEntry.type !== 'message' || targetEntry.message.role !== 'user') {
      throw new Error('没有可撤回的用户消息')
    }

    // 只允许最近一条用户消息，禁止越过更早回合。
    const branch = sessionManager.getBranch()
    const lastUserEntry = [...branch]
      .reverse()
      .find((e) => e.type === 'message' && e.message.role === 'user')
    if (!lastUserEntry || lastUserEntry.id !== targetId) {
      throw new Error('当前版本仅支持撤回最近一条用户消息')
    }

    // 目标用户消息在分支上的序号即 file-change tracker 的 turn index；
    // rewind 后的新回合会复用同一序号，因此必须在撤回时 retire 旧记录，
    // 否则旧卡片会挂到错误回合。
    const abandonedTurnIndex = branch
      .slice(0, branch.indexOf(lastUserEntry) + 1)
      .filter((e) => e.type === 'message' && e.message.role === 'user').length

    // 记录读取、可选回滚和最终判定都在 file-ops 锁内完成：既等待刚结束
    // 回合的异步落账，也避免与用户触发的 row-level revert 交叉。
    const recordMatchesAbandonedTurn = await this.fileTransactions.withFileOpsLock(sessionId, async () => {
      await this.fileTransactions.snapshots.waitForFileChangePersist(sessionId)
      const record = await this.fileTransactions.snapshots.loadFileChanges(sessionId)
      const matches =
        record !== null &&
        record.files.length > 0 &&
        (record.turnIndex === undefined ? true : record.turnIndex === abandonedTurnIndex)

      if (!options?.revertFiles || !matches) {
        return matches
      }
      // 已撤销文件是满足态 no-op：撤销后写入属于用户编辑，不能再覆盖；
      // 整轮都已撤销时无需校验，目标状态已经成立。
      const revertError = await this.fileTransactions.revertFileChangesCore(sessionId)
      if (revertError && revertError !== '本次修改已被撤销') {
        throw new Error(`文件回滚失败，已取消撤回：${revertError}`)
      }
      return matches
    })

    if (options?.revertFiles && !recordMatchesAbandonedTurn) {
      // 明确请求回滚却无记录时不能静默跳过，否则工作区状态与用户选择不符；
      // 直接失败，让用户显式选择“只撤回对话”。
      throw new Error('本轮没有可回滚的文件修改记录，已取消撤回')
    }

    const result = await session.navigateTree(targetId, {})
    if (result.cancelled) {
      throw new Error('撤回被取消')
    }
    active.interruptCheckpoint = undefined
    active.lastInjectedEditorContext = undefined
    this.recallService.markSessionDirty(sessionId)
    // rewind 改写历史后 append-only 假设失效，记忆快照注入状态置为 force：
    // 下一回合无论内容是否变化都按当前真实状态强制重注一次，
    // 覆盖"残留旧快照但哈希巧合相同/记忆已清空"的全部剧本。
    active.lastInjectedMemoryHash = MEMORY_SNAPSHOT_FORCE_REINJECT
    // rewind 改写历史后，压缩语义已变化：丢掉运行中排队的手动压缩意图，
    // 由用户在新历史基础上重新决定。
    if (active.pendingManualCompact) {
      active.pendingManualCompact = undefined
      this.pushSessionStatus(sessionId)
    }

    if (recordMatchesAbandonedTurn) {
      // 旧回合已离开可见时间线，新回合会复用 turn index，因此无论是否回滚
      // 文件都要 retire 记录。通过 file-ops 链删除目录，保证在排队的
      // row-level revert 之后执行，避免并发 meta 写入命中 ENOENT。
      await this.fileTransactions.retireRecord(sessionId)
    }

    if (abandonedTurnIndex === 1) {
      active.title = undefined
      // rewind 回首轮：重置命名状态，新一轮首条用户消息会重新触发 AI 命名。
      active.firstUserTurnText = undefined
      active.titleGenerationAttempted = false
    }

    const editorText = resolveOriginalUserText(
      active,
      targetId,
      (targetEntry as { message: { content: unknown } }).message.content,
      result.editorText
    )
    // 图片附件随消息内容块完整保留在 transcript 中，撤回时与文本一并交还，
    // 与 cancelQueuedMessage 的恢复语义保持一致。
    const images = extractImageParts(
      (targetEntry as { message: { content: unknown } }).message.content
    )
    return { editorText, images: images.length > 0 ? images : undefined }
  }

  /**
   * 在指定 leaf（缺省当前 leaf）处分叉会话；新会话包含该点之前的完整历史，
   * 所选回合的 assistant 回复保留在分支内，这一点与 rewind 不同。
   *
   * `createBranchedSession()` 会原地改写 manager，不能跑在活动会话上；
   * 先对当前会话文件开临时 manager，再执行分叉。
   */
  public async forkSessionAtLeaf(
    sessionId: string,
    leafId?: string
  ): Promise<{ sessionId: string; forkOrigin: AgentForkOrigin }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) {
      throw new Error(`Session ${sessionId} is not active`)
    }

    const { SessionManager, createAgentSession } = await this.getPi()
    const cwd = active.cwd

    const { forkedManager, targetLeafId } = await this.fileTransactions.withFileOpsLock(sessionId, async () => {
      const liveManager = active.session.sessionManager
      const sourceFile = liveManager.getSessionFile()
      const forkImagePaths = new Map<string, string>()
      let scratchManager = liveManager
      if (liveManager.isPersisted()) {
        if (!sourceFile || !existsSync(sourceFile)) {
          throw new Error('原会话尚未保存到磁盘，无法创建分支')
        }
        const codec = this.sessionAssets.imageCodec((id) => id !== sessionId, forkImagePaths)
        scratchManager = SessionManager.open(sourceFile, this.sessionsDir, undefined, codec)
      }

      const targetLeafId = leafId ?? scratchManager.getLeafId()
      if (!targetLeafId) {
        const forkedManager = SessionManager.create(cwd, this.sessionsDir, undefined, this.sessionAssets.imageCodec(() => true))
        forkedManager.newSession(sourceFile ? { parentSession: sourceFile } : undefined)
        return { forkedManager, targetLeafId }
      }

      try {
        const forkedPath = scratchManager.createBranchedSession(targetLeafId)
        if (!forkedPath) throw new Error('创建分支会话失败')
        const forkId = scratchManager.getSessionId()
        await this.sessionAssets.copyForFork(sessionId, forkId, forkedPath, scratchManager.getEntries(), forkImagePaths)
        // Reopen so the live branch sees the rebased paths as well.
        return { forkedManager: SessionManager.open(forkedPath, this.sessionsDir, undefined, this.sessionAssets.imageCodec()), targetLeafId }
      } catch (error) {
        const forkedPath = scratchManager.getSessionFile()
        const forkId = scratchManager.getSessionId()
        if (forkedPath && forkedPath !== sourceFile && forkId !== sessionId) {
          try {
            await rm(forkedPath, { force: true })
            await this.sessionAssets.removeSessionAssets(forkId)
          } catch {
            // Keep assets if the partial fork file could not be removed.
          }
        }
        throw error
      }
    })

    const newSessionId = forkedManager.getSessionId()
    const saveAsset = this.sessionAssets.forSession(newSessionId, true)

    await this.resolveShellConfigForPrompt()
    const shellTool = shellToolForPlatform()
    const envPrompt = shellEnvironmentPrompt(cwd, [shellTool], () => this.resolveShellExecutable() ?? '')
    const resourceLoader = new AgentResourceLoader({
      cwd,
      agentDir: this.agentDir,
      appendSystemPrompt: [envPrompt, fileReadingGuidancePrompt(), memorySystemPrompt(), workerDelegationGuidancePrompt(), conversationRecallGuidancePrompt()],
      extraSkillDirs: this.workspaceConfigService.getExtraSkillDirs(),
      bundledSkillDirs: this.workspaceConfigService.getBundledSkillDirs(),
      disabledSkillNames: this.workspaceConfigService.getDisabledSkills(),
      stripMemoryIndex: true,
      extensionFactories: await this.buildSessionExtensions(newSessionId, cwd)
    })
    await resourceLoader.reload()

    // 分支会话的模型/思考强度继承父会话的会话级配置，不被其他面板的全局偏好串扰
    const parentOwnerForModel = this.ownerOfSession(sessionId)
    const modelObj = this.getActiveModelObject(sessionId, parentOwnerForModel)
    const { session: forkedSession } = await createAgentSession({
      cwd,
      agentDir: this.agentDir,
      modelRuntime: this.modelRuntime ?? undefined,
      model: modelObj,
      thinkingLevel: this.resolveThinkingLevel(sessionId, parentOwnerForModel),
      sessionManager: forkedManager,
      resourceLoader: resourceLoader.getRawLoader(),
      settingsManager: (await this.getPi()).SettingsManager.create(cwd, this.agentDir),
      excludeTools: excludedShellTools(),
      tools: shellToolModifiers(),
      customTools: [await createWebSearchTool({ getDefaultPlatform: () => this.getWebSearchPlatform() }), await createWebFetchTool(saveAsset), await createImageGenTool(cwd), await createMemoryTool(cwd, this.agentDir), await this.shellCustomTool(cwd && cwd.trim() ? cwd : process.cwd())]
        .concat(await createBrowserUseTools(saveAsset, join(this.agentDir, 'browser-shots', 'downloads'), cwd, true, newSessionId))
        .concat(await createWebAiTools(cwd) as never[])
        .concat(await this.createParentWorkerToolSet(newSessionId) as never[])
        .concat(await this.createRecallToolSet(newSessionId, cwd) as never[])
    })

    await this.bindMcpExtensions(newSessionId, forkedSession)

    const forkedEntry = this.wireSession(newSessionId, forkedSession, cwd, active.permissionMode)
    // 分支会话继承父会话的面板归属与 pinned 状态
    const parentOwner = this.ownerOfSession(sessionId)
    this.bindSessionOwner(newSessionId, parentOwner)
    // 分支会话同样固化会话级配置快照（值与内存继承保持一致，取自父会话
    // active entry / 父会话级解析结果）——否则 fork 被空闲淘汰后 resume 会
    // 回落到面板/旧全局键，与创建时的实际执行模式脱钩。
    this.writeSessionPref('permissionMode', newSessionId, active.permissionMode)
    this.writeSessionPref('thinkingLevel', newSessionId, this.resolveThinkingLevel(sessionId, parentOwner))
    if (modelObj) {
      this.writeSessionPref('providerId', newSessionId, (modelObj as { provider?: string }).provider ?? '')
      this.writeSessionPref('modelId', newSessionId, modelObj.id)
    }
    if (this.pinnedSessions.has(sessionId)) this.pinnedSessions.add(newSessionId)
    this.writeCurrentSession(newSessionId, parentOwner)

    // Carry over the parent's file-change record so the fork can undo/redo
    // work that happened before the fork point.
    await this.fileTransactions.copyRecord(sessionId, newSessionId)

    // Keep the forked session title clean (do not append a "分支" suffix that
    // gets clipped by narrow headers/48-char truncation); lineage is tracked via
    // pi's header.parentSession + a non-context custom entry.
    const sourceTitle = this.resolveLiveSessionTitle(sessionId, active)
    forkedEntry.title = sourceTitle

    try {
      forkedSession.sessionManager.appendCustomEntry(FORK_ORIGIN_CUSTOM_TYPE, {
        parentSessionId: sessionId,
        parentSessionTitle: sourceTitle,
        forkAfterEntryId: targetLeafId ?? undefined,
        forkedAt: Date.now()
      } satisfies ForkOriginCustomData)
    } catch {
      // Best-effort; header.parentSession still preserves lineage.
    }

    const inheritedMessageCount = this.countRenderableContextMessages(forkedSession.sessionManager)
    this.recallService.markSessionDirty(newSessionId)
    const forkOrigin: AgentForkOrigin = {
      parentSessionId: sessionId,
      parentSessionTitle: sourceTitle,
      inheritedMessageCount,
      parentExists: true
    }

    return { sessionId: newSessionId, forkOrigin }
  }

  /**
   * List the user messages on the current branch of an active session, mapped
   * to their session-entry ids. The renderer needs these ids to bind
   * rewind/fork actions to concrete bubbles. Only entries on the active
   * branch are returned, so ids always resolve after navigation.
   */
  public listBranchUserEntries(sessionId: string): Array<{ entryId: string; text: string }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) return []
    const branch = active.session.sessionManager.getBranch()
    const result: Array<{ entryId: string; text: string }> = []
    for (const entry of branch) {
      if (entry.type === 'message' && entry.message.role === 'user') {
        const text =
          active.rawUserInputByEntryId?.get(entry.id) ?? extractUserText(entry.message.content)
        if (text) result.push({ entryId: entry.id, text })
      }
    }
    return result
  }

  public async deleteSession(sessionId: string): Promise<void> {
    this.events.clearPendingMessageUpdate(sessionId)
    this.fileTransactions.cancelSession(sessionId)
    this.pinnedSessions.delete(sessionId)
    this.sessionOwners.delete(sessionId)
    // 会话删除后未读标记失去意义，一并清除（幂等：不在集合时不发广播）。
    this.clearUnread(sessionId)

    // Worker 级联：先收集名下 worker 的会话文件位置（注册表随后即被内核清空），
    // onParentDestroyed 级联 abort + 释放会话，最后连同会话文件一并删除——
    // 孤儿文件永久占盘，没有独立 GC。
    const ownedWorkers = this.subagentService.listByParent(sessionId)
    const workerFiles = ownedWorkers
      .map((worker) => worker.outputFile)
      .filter((file): file is string => typeof file === 'string' && file.length > 0)
    const workerSessionIds = ownedWorkers
      .map((worker) => worker.session?.workerSessionId ?? this.workerIdToSessionId.get(worker.id))
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
    await this.subagentService.onParentDestroyed(sessionId)

    const active = this.activeSessions.get(sessionId)
    if (active) {
      try {
        await active.session.abort()
      } catch {
        // intentionally ignored
      }
      this.fileTransactions.endScan(active.scanWindow)
      active.unsubscribe()
      // dispose 不会关闭 MCP transport。
      void closeMcpTransports(sessionId)
      try {
        active.session.dispose()
      } catch {
        // intentionally ignored
      }
      this.activeSessions.delete(sessionId)
      this.computerUseIndicator.end(sessionId)
      getBrowserUseService()?.endControlSession(sessionId)
    }

    const sessionFile = await this.fileTransactions.withFileOpsLock(sessionId, async () => {
      const file = await this.findSessionFile(sessionId)
      if (file) {
        this.historyService.invalidateSessionCache({ filePath: file })
        const removed = await rm(file, { force: true }).then(() => true, () => false)
        if (removed) await this.sessionAssets.removeSessionAssets(sessionId).catch(() => undefined)
      }
      this.historyService.invalidateSessionCache({ sessionId })
      return file
    })

    // worker 会话文件级联删除（best-effort，找不到/占用不阻塞父会话删除）。
    for (const workerFile of workerFiles) {
      if (!workerFile || workerFile === sessionFile) continue
      this.historyService.invalidateSessionCache({ filePath: workerFile })
      await rm(workerFile, { force: true }).catch(() => undefined)
    }
    // worker 的会话级目录（file-changes 撤销数据 / event-timeline 调试日志）：
    // 磁盘无独立 GC，生命周期跟随父会话——文件已删目录犹存同样是孤儿占盘。
    for (const workerSessionId of workerSessionIds) {
      this.historyService.invalidateSessionCache({ sessionId: workerSessionId })
      this.recallService.removeSession(workerSessionId)
      await rm(join(this.sessionsDir, workerSessionId), { recursive: true, force: true }).catch(() => undefined)
    }
    this.recallService.removeSession(sessionId)

    const current = this.store.get('agent_current_session')
    if (current === sessionId) {
      this.store.delete('agent_current_session')
    }
    // 会话删除后其持久化配置随之失效（文件已删，恢复无望）
    this.store.delete(`agent_session_prefs.${sessionId}`)
    const pinnedHistorySessionIds = this.readHistoryPinnedSessionIds()
    if (pinnedHistorySessionIds.delete(sessionId)) {
      this.writeHistoryPinnedSessionIds(pinnedHistorySessionIds)
    }
  }

  // ── 会话历史、缓存、导出、重命名与溯源（已委派至 AgentSessionHistoryService）──

  public getSessionExport(
    sessionId: string
  ): Promise<{ filePath: string | null; transcript: string }> {
    return this.historyService.getSessionExport(sessionId)
  }

  private findSessionFile(sessionId: string): Promise<string | undefined> {
    return this.historyService.findSessionFile(sessionId)
  }

  public async renameSession(sessionId: string, name: string): Promise<void> {
    await this.historyService.renameSession(sessionId, name)
    this.recallService.markSessionDirty(sessionId)
  }

  private resolveLiveSessionTitle(sessionId: string, active: HistoryActiveSessionHandle): string {
    return this.historyService.resolveLiveSessionTitle(sessionId, active)
  }

  private countRenderableContextMessages(sessionManager: HistorySessionManagerLike): number {
    return this.historyService.countRenderableContextMessages(sessionManager)
  }

  private inspectWorkerOriginState(sessionManager: HistorySessionManagerLike): boolean {
    return this.historyService.inspectWorkerOriginState(sessionManager)
  }

  private resolveForkOrigin(sessionManager: HistorySessionManagerLike): Promise<AgentForkOrigin | undefined> {
    return this.historyService.resolveForkOrigin(sessionManager)
  }

  public listSessions(): Promise<SessionListItem[]> {
    return this.historyService.listSessions()
  }

  public resolveApproval(
    requestId: string,
    decision: 'allow' | 'always' | 'deny',
    pattern?: string
  ): boolean {
    return this.permissionEngine.resolveApproval(requestId, decision, pattern)
  }

  public getPendingApprovals(sessionId?: string): ApprovalRequest[] {
    return this.permissionEngine.getPendingApprovals(sessionId)
  }

  public setPermissionMode(sessionId: string, mode: PermissionMode, ownerId?: string): void {
    // Normalize legacy aliases ('full'/'restricted'/'default'→'auto',
    // 'readonly' preserved) so the persisted value round-trips cleanly.
    const normalized = parseMode(mode)
    this.writeConfigPref('permissionMode', normalized, sessionId, ownerId ?? this.ownerOfSession(sessionId))
    const active = this.activeSessions.get(sessionId)
    if (active) {
      active.permissionMode = normalized
    }
  }

  public getPermissionMode(sessionId?: string, ownerId?: string): PermissionMode {
    if (sessionId) {
      const active = this.activeSessions.get(sessionId)
      if (active) return active.permissionMode
    }
    // ownerId 优先取显式参数：内存归属表（bindSessionOwner）重启即失，
    // 草稿态/重启后读取必须靠调用方显式传入才能定位面板级偏好键。
    return this.resolvePermissionMode(sessionId, ownerId ?? this.ownerOfSession(sessionId))
  }

  public setModel(
    sessionId: string,
    modelId: string,
    providerId?: string,
    ownerId?: string
  ): Promise<{ appliedTiming: 'immediate' | 'next_message' }> {
    return this.withModelMutation(sessionId, () =>
      this.setModelLocked(sessionId, modelId, providerId, ownerId)
    )
  }

  private async setModelLocked(
    sessionId: string,
    modelId: string,
    providerId?: string,
    ownerId?: string
  ): Promise<{ appliedTiming: 'immediate' | 'next_message' }> {
    if (!this.modelRuntime) {
      await this.init()
    }
    const runtime = this.modelRuntime
    if (!runtime) throw new Error('Agent 运行时尚未初始化')
    const effectiveOwner = ownerId ?? this.ownerOfSession(sessionId)
    const prov =
      providerId ||
      this.readScoped<string>('providerId', sessionId, effectiveOwner) ||
      (this.store.get('agent_active_provider') as string) ||
      this.catalog.firstEnabledModel()?.providerId ||
      ''
    if (this.catalog.isProviderDisabled(prov)) {
      throw new Error(`供应商 ${prov} 已停用`)
    }
    const modelObj = runtime.getModel(prov, modelId)
    if (!modelObj) {
      throw new Error(`找不到模型 ${prov}:${modelId}`)
    }
    if (!this.catalog.getAvailableModelKeys().has(`${prov}:${modelId}`)) {
      throw new Error(`模型 ${modelObj.name || modelId} 当前不可用，请检查该供应商的登录状态或刷新模型目录`)
    }

    const active = this.activeSessions.get(sessionId)
    if (active) {
      const current = active.session.model
      const targetAlreadyActive =
        Boolean(current) && current.provider === prov && current.id === modelId
      const runActive = this.isAgentRunActive(active)

      if (runActive && targetAlreadyActive) {
        // 运行中切回当前模型只取消待切换选择，不能再次触碰底层 session.model。
        if (active.nextMessageThinkingLevel) {
          this.writeConfigPref('thinkingLevel', active.session.thinkingLevel, sessionId, effectiveOwner)
        }
        this.clearNextMessageModel(sessionId, active)
        this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
        this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
        this.catalog.pushRecentModel(prov, modelId)
        this.sendRuntimeChanged('model')
        return { appliedTiming: 'immediate' }
      }
      if (runActive) {
        // 连续运行内不改底层 session.model；工具续请求、重试与压缩继续使用当前模型。
        if (active.nextMessageThinkingLevel) {
          this.writeConfigPref('thinkingLevel', active.session.thinkingLevel, sessionId, effectiveOwner)
        }
        this.clearNextMessageModel(sessionId, active)
        this.writeNextMessageModel(sessionId, active, { providerId: prov, modelId })
        this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
        this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
        this.catalog.pushRecentModel(prov, modelId)
        this.sendRuntimeChanged('model')
        return { appliedTiming: 'next_message' }
      }

      await active.session.setModel(modelObj, { persist: true })
      active.modelId = modelId
      active.providerId = prov
      this.writeConfigPref('thinkingLevel', active.session.thinkingLevel, sessionId, effectiveOwner)
      this.clearNextMessageModel(sessionId, active)
      this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
      this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
      this.catalog.pushRecentModel(prov, modelId)
    } else {
      if (sessionId) this.clearNextMessageModel(sessionId)
      this.writeConfigPref('providerId', prov, sessionId, effectiveOwner)
      this.writeConfigPref('modelId', modelId, sessionId, effectiveOwner)
      this.catalog.pushRecentModel(prov, modelId)
    }
    this.sendRuntimeChanged('model')
    return { appliedTiming: 'immediate' }
  }

  public getRuntimeSnapshot(sessionId?: string, ownerId?: string): AgentRuntimeSnapshot {
    const providers = this.catalog.buildProviders()
    const status = this.getSessionStatus(sessionId, ownerId)
    const active = status?.active ?? this.getActiveModelInfo(sessionId, ownerId)
    return {
      providers,
      active,
      modelFallback: status?.modelFallback ?? null,
      favorites: this.getFavoriteModels(),
      recent: this.catalog.getRecentModels(),
      context: status?.context ?? null,
      stats: status?.stats ?? null
    }
  }

  public getSessionStatus(sessionId?: string, ownerId?: string): AgentSessionStatus | null {
    const resolvedOwner = ownerId ?? this.ownerOfSession(sessionId)
    // 无作用域的内部读取（例如刷新流程里顺手取的全局快照）不消费提示，留给 UI 的下一次作用域读取。
    const hasExplicitScope = sessionId !== undefined || ownerId !== undefined
    const active = this.getActiveModelInfo(sessionId, resolvedOwner, hasExplicitScope)
    const modelFallback = hasExplicitScope ? this.consumeModelFallbackNotice(sessionId, resolvedOwner) : null
    const session = this.resolveSession(sessionId)
    if (!session) {
      return { active, modelFallback, context: null, stats: null, compaction: null }
    }
    let context: AgentContextUsage | null = null
    try {
      const usage = session.getContextUsage()
      context = usage ? { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent } : null
    } catch {
      context = null
    }
    let stats: AgentSessionStats | null = null
    try {
      const raw = session.getSessionStats()
      stats = {
        input: raw.tokens.input,
        output: raw.tokens.output,
        cacheRead: raw.tokens.cacheRead,
        cacheWrite: raw.tokens.cacheWrite,
        total: raw.tokens.total,
        cost: raw.cost
      }
    } catch {
      stats = null
    }
    let compaction: AgentSessionStatus['compaction'] = null
    try {
      const cs = session.settingsManager?.getCompactionSettings(session.model ?? undefined)
      compaction = {
        enabled: session.autoCompactionEnabled,
        isCompacting: session.isCompacting,
        reserveTokens: cs?.reserveTokens ?? 0,
        keepRecentTokens: cs?.keepRecentTokens ?? 0,
        manualPending: Boolean(this.activeSessions.get(sessionId ?? '')?.pendingManualCompact)
      }
    } catch {
      compaction = null
    }
    return { active, modelFallback, context, stats, compaction }
  }

  public async compactSession(
    sessionId: string,
    instructions?: string
  ): Promise<{ state: 'started' | 'queued' | 'cancelled' | 'already-compacting' }> {
    const active = this.activeSessions.get(sessionId)
    if (!active) throw new Error(`Cannot compact inactive session: ${sessionId}`)
    if (active.session.isCompacting) return { state: 'already-compacting' }
    // 再次点击 = 取消排队，构成开关语义。
    if (active.pendingManualCompact) {
      active.pendingManualCompact = undefined
      this.pushSessionStatus(sessionId)
      return { state: 'cancelled' }
    }
    // 空闲时立即执行；运行中只登记意图，在 agent_settled 边界执行——
    // 与自动压缩/Claude Code 的回合边界语义一致，绝不打断执行中的回合。
    if (active.session.isIdle) {
      await this.ensureActiveSessionModel(sessionId)
      await active.session.compact(instructions)
      return { state: 'started' }
    }
    active.pendingManualCompact = { instructions }
    this.pushSessionStatus(sessionId)
    return { state: 'queued' }
  }

  /** 在 agent_settled 边界调度排队的手动压缩。
   *  "Nothing to compact"/"Already compacted" 是良性结果（自动压缩已先行处理），静默吞掉。 */
  private flushPendingManualCompact(sessionId: string, active: ActiveSessionEntry): void {
    const pending = active.pendingManualCompact
    if (!pending) return
    // compact() 的第一个 await（abort()）会挂起执行，控制器赋值落在后续微任务里；
    // 若同步就地启动，同一轮 settled 同步段内_deferredSettledActions 中的 prompt 会穿透
    // pi 的压缩守卫，造成新 run 与压缩真并发。因此延迟到本轮事件循环之后，并复查会话状态。
    setImmediate(() => {
      if (this.activeSessions.get(sessionId) !== active) return
      if (active.session.isCompacting) {
        // 压缩已在进行（例如自动压缩抢先），意图已满足，直接消化掉排队。
        if (active.pendingManualCompact === pending) {
          active.pendingManualCompact = undefined
          this.pushSessionStatus(sessionId)
        }
        return
      }
      if (!active.session.isIdle || (active.promptIngress ?? 0) > 0) {
        // 新消息抢先开始了下一轮 run（或正在 preflight 入站窗口内）：
        // 压缩意图重新挂起，等下一次 agent_settled / ingress 归零。
        return
      }
      if (active.pendingManualCompact !== pending) {
        // 用户在等待窗口内取消了排队。
        return
      }
      void (async () => {
        try {
          await this.ensureActiveSessionModel(sessionId)
        } catch (err) {
          if (this.activeSessions.get(sessionId) !== active || active.pendingManualCompact !== pending) return
          active.pendingManualCompact = undefined
          console.error(`[AgentSessionService] deferred compact model unavailable for session ${sessionId}:`, err)
          this.pushSessionStatus(sessionId)
          return
        }
        if (this.activeSessions.get(sessionId) !== active || active.pendingManualCompact !== pending) return
        if (active.session.isCompacting) {
          active.pendingManualCompact = undefined
          this.pushSessionStatus(sessionId)
          return
        }
        if (!active.session.isIdle || (active.promptIngress ?? 0) > 0) {
          // 校验模型期间新回合抢先开始：保留排队意图，等下一次 settled 再执行。
          return
        }
        active.pendingManualCompact = undefined
        try {
          await active.session.compact(pending.instructions)
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          if (!/Nothing to compact|Already compacted/i.test(msg)) {
            console.error(`[AgentSessionService] deferred compact failed for session ${sessionId}:`, err)
          }
        } finally {
          this.pushSessionStatus(sessionId)
        }
      })()
    })
  }

  private pushSessionStatus(sessionId: string): void {
    const wc = this.getWebContents()
    if (!wc || wc.isDestroyed()) return
    const status = this.getSessionStatus(sessionId)
    if (status) {
      wc.send('agent:session-status', { sessionId, status })
    }
  }

  /** compaction_end 后按序补发压缩期间暂存的用户消息。
   *  首条在空闲态正常启动 run；后续条目若会话已在运行则按 followUp 投递，
   *  否则等待前一条真正进入运行态再提交——避免同一 tick 内连发两条
   *  双双落在 preflight 窗口里引发并发 run。 */
  private pumpCompactionPromptQueue(sessionId: string, active: ActiveSessionEntry): void {
    if (active.compactionPromptsDraining) return
    if (!active.pendingCompactionPrompts || active.pendingCompactionPrompts.length === 0) return
    active.compactionPromptsDraining = true
    void (async () => {
      let completedNormally = false
      let deferredForPendingModel = false
      try {
        let first = true
        while (active.pendingCompactionPrompts && active.pendingCompactionPrompts.length > 0) {
          if (this.activeSessions.get(sessionId) !== active) break
          // 压缩失败重试链可能紧接启动新一轮压缩：此时 prompt() 会把消息重新入队，
          // 必须退出等下一次 compaction_end，否则在同一线程内自旋。
          if (active.session.isCompacting) return
          if (this.readNextMessageModel(sessionId) && this.isAgentRunActive(active)) {
            // 待切换模型不能在旧 run 的 followUp 里被消费；等 agent_settled 后从空闲态重放。
            deferredForPendingModel = true
            break
          }
          // 窥视而非移位：投递失败时条目留在队首不丢失，但也不再自动重试
          // （持久性失败会造成热循环），仅等下一次 compaction_end 再触发；
          // 直发路径不重泵—— normalizeSkillCommands/resume 持久失败时直发同样失败，
          // 用户能感知，不值得为低概率边角追加复杂度。
          const item = active.pendingCompactionPrompts[0]
          if (!item) break
          if (!first) {
            if (!active.session.isStreaming) {
              await this.waitForRunStart(active.session)
              if (this.activeSessions.get(sessionId) !== active) break
            }
          }
          first = false
          // 暂存消息是空闲态产生的，运行中一律按 followUp 按序排队——
          // 不用原始 steer：那会打断前一条消息的回合，违背用户按序发送的意图。
          if (item.kind === 'continue') {
            if (!active.session.isStreaming && !active.isRunning) {
              await this.continueSession(sessionId, item.editorContext)
            }
          } else {
            const replayBehavior = active.session.isStreaming ? ('followUp' as const) : item.streamingBehavior
            await this.prompt(sessionId, item.promptText, item.attachments, replayBehavior, item.images, item.editorContext, item.referencedConversations)
          }
          // 投递成功才出队；若期间被压缩拦截重新入队（重试链竞态），新副本在队尾，
          // 此处 shift 掉的仍是队首原本，消息总量不变。
          if (active.pendingCompactionPrompts[0] === item) {
            active.pendingCompactionPrompts.shift()
          }
        }
        completedNormally = true
      } catch (err) {
        console.error(`[AgentSessionService] compaction prompt replay failed for session ${sessionId}:`, err)
      } finally {
        active.compactionPromptsDraining = false
        // 仅在正常跑完（队空或中途压缩重启）时收尾；异常路径不自动重试，避免热循环。
        if (
          completedNormally &&
          !deferredForPendingModel &&
          !active.session.isCompacting &&
          active.pendingCompactionPrompts &&
          active.pendingCompactionPrompts.length > 0
        ) {
          this.pumpCompactionPromptQueue(sessionId, active)
        }
      }
    })()
  }

  /** 等待会话真正进入运行态；超时兜底放行（慢 preflight / 启动失败均不阻塞后续补发）。 */
  private async waitForRunStart(session: AgentSession, timeoutMs = 5000): Promise<void> {
    const start = Date.now()
    while (!session.isStreaming && Date.now() - start < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
  }

  public setAutoCompaction(sessionId: string, enabled: boolean): AgentSessionStatus | null {
    const active = this.activeSessions.get(sessionId)
    if (!active) return null
    active.session.setAutoCompactionEnabled(enabled)
    return this.getSessionStatus(sessionId)
  }

  public getCompressionConfig(): CompressionConfig {
    const stored = this.store.get(COMPRESSION_STORE_KEY) as Partial<CompressionConfig> | undefined
    return { ...DEFAULT_COMPRESSION_CONFIG, ...(stored && typeof stored === 'object' ? stored : {}) }
  }

  public setCompressionConfig(patch: Partial<CompressionConfig>): CompressionConfig {
    const next = { ...this.getCompressionConfig(), ...patch }
    this.store.set(COMPRESSION_STORE_KEY, next)
    return next
  }

  // ── 会话 AI 自动命名（已委派至 AgentSessionNamingService）──────────────────

  public getSessionNamingConfig(): SessionNamingConfigView {
    return this.sessionNamingService.getSessionNamingConfig()
  }

  public setSessionNamingModel(
    modelOverride: string | null,
    thinkingLevel?: AgentThinkingLevel | null
  ): SessionNamingConfig {
    return this.sessionNamingService.setSessionNamingModel(modelOverride, thinkingLevel)
  }

  public generateSessionTitle(sessionId: string): Promise<string> {
    return this.sessionNamingService.generateSessionTitle(sessionId)
  }

  public nameUntitledSessions(excludeSessionId?: string): Promise<SessionNamingBatchResult> {
    return this.sessionNamingService.nameUntitledSessions(excludeSessionId)
  }

  private maybeGenerateSessionTitle(
    sessionId: string,
    active: ActiveSessionEntry,
    firstUserText: string
  ): void {
    this.sessionNamingService.maybeGenerateSessionTitle(sessionId, active, firstUserText)
  }

  public testSessionNamingModel(): Promise<SessionNamingTestResult> {
    return this.sessionNamingService.testSessionNamingModel()
  }

  private withTimeout<T>(promise: Promise<T>, ms: number, label = 'model call timed out'): Promise<T> {
    return new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => rejectPromise(new Error(label)), ms)
      promise.then(
        (value) => { clearTimeout(timer); resolvePromise(value) },
        (err) => { clearTimeout(timer); rejectPromise(err) }
      )
    })
  }

  // ---------------------------------------------------------------------------
  // 模型审批与操作解释（已委派至 AgentModelApprovalCoordinator）
  // ---------------------------------------------------------------------------

  public getModelApprovalConfig(): ModelApprovalConfigView {
    return this.modelApprovalCoordinator.getModelApprovalConfig()
  }

  public setModelApprovalConfig(patch: {
    modelOverride?: string | null
    thinkingLevel?: AgentThinkingLevel | null
  }): ModelApprovalConfig {
    return this.modelApprovalCoordinator.setModelApprovalConfig(patch)
  }

  /** 按 `providerId/modelId` 查运行时模型；未配置或不可解析时返回 undefined。 */
  private findConfiguredModel(ref: string | null): Model<Api> | undefined {
    if (!ref || !this.modelRegistry) return undefined
    const parsed = parseModelRef(ref)
    if (!parsed) return undefined
    return this.modelRegistry.find(parsed.providerId, parsed.modelId) as Model<Api> | undefined
  }

  /**
   * 解析后台调用的思考强度：用户显式选择且模型支持则直接用；
   * 否则按任务偏好回落（审批 low、命名 off），再不支持取模型最低档。
   * 档位集合来自模型元数据（levelsForModel），不做跨模型硬编码。
   */
  private resolveThinkingLevelForModel(
    model: Model<Api> | undefined,
    configured: AgentThinkingLevel | null,
    preferred: AgentThinkingLevel
  ): AgentThinkingLevel {
    const levels = this.catalog.levelsForModel(model)
    if (configured && levels.includes(configured)) return configured
    if (levels.includes(preferred)) return preferred
    if (levels.includes('off')) return 'off'
    return levels[0] ?? 'off'
  }

  private clampThinkingLevelForModel(
    level: AgentThinkingLevel,
    levels: AgentThinkingLevel[]
  ): AgentThinkingLevel {
    if (levels.length === 0 || levels.includes(level)) return level
    const order: AgentThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
    const index = order.indexOf(level)
    if (index >= 0) {
      for (let candidate = index + 1; candidate < order.length; candidate++) {
        if (levels.includes(order[candidate])) return order[candidate]
      }
      for (let candidate = index - 1; candidate >= 0; candidate--) {
        if (levels.includes(order[candidate])) return order[candidate]
      }
    }
    return levels[0]
  }

  private explainApproval(
    sessionId: string,
    params: { toolName: string; args: Record<string, unknown>; cwd: string; toolCallId?: string }
  ): Promise<string | null> {
    return this.modelApprovalCoordinator.explainApproval(sessionId, params)
  }

  private tryModelApproval(
    sessionId: string,
    params: { toolName: string; args: Record<string, unknown>; cwd: string; toolCallId?: string }
  ): Promise<ModelApprovalVerdictResult> {
    return this.modelApprovalCoordinator.tryModelApproval(sessionId, params)
  }

  public testModelApproval(): Promise<ModelApprovalTestResult> {
    return this.modelApprovalCoordinator.testModelApproval()
  }

  public setThinkingLevel(
    sessionId: string,
    level: AgentThinkingLevel,
    ownerId?: string
  ): Promise<AgentActiveModel> {
    return this.withModelMutation(sessionId, () => this.setThinkingLevelLocked(sessionId, level, ownerId))
  }

  private async setThinkingLevelLocked(
    sessionId: string,
    level: AgentThinkingLevel,
    ownerId?: string
  ): Promise<AgentActiveModel> {
    const effectiveOwner = ownerId ?? this.ownerOfSession(sessionId)
    const active = this.activeSessions.get(sessionId)
    const pendingTarget = active ? this.readNextMessageModel(sessionId) : null
    const pendingTargetHit = pendingTarget
      ? this.catalog.pickAvailableModel(pendingTarget.providerId, pendingTarget.modelId, this.catalog.getAvailableModelKeys())
      : null
    if (active && pendingTargetHit) {
      // 待生效模型已接管下一次请求的配置，思考强度也只能随它保存，不能改写旧 session。
      const normalized = this.clampThinkingLevelForModel(level, this.catalog.levelsForModel(pendingTargetHit.model))
      this.writeNextMessageThinkingLevel(sessionId, active, normalized)
      this.writeConfigPref('thinkingLevel', normalized, sessionId, effectiveOwner)
      return this.getActiveModelInfo(sessionId, effectiveOwner)
    }
    await this.ensureActiveSessionModel(sessionId)
    const session = this.resolveSession(sessionId)
    if (!session) {
      // No live session yet: remember the choice so the next session starts with it.
      // The SDK clamps it to the model's supported levels when the session is created.
      this.writeConfigPref('thinkingLevel', level, sessionId, effectiveOwner)
      return this.getActiveModelInfo(sessionId, effectiveOwner)
    }
    session.setThinkingLevel(level as ThinkingLevel, { persist: true })
    this.writeConfigPref('thinkingLevel', session.thinkingLevel, sessionId, effectiveOwner)
    return this.getActiveModelInfo(sessionId, effectiveOwner)
  }

  public startProviderLogin(providerId: string, type: AgentAuthType): AgentAuthOperation {
    return this.providers.startProviderLogin(providerId, type)
  }

  public respondProviderAuth(operationId: string, value: string): AgentAuthOperation {
    return this.providers.respondProviderAuth(operationId, value)
  }

  public cancelProviderAuth(operationId: string): AgentAuthOperation {
    return this.providers.cancelProviderAuth(operationId)
  }

  public listAuthOperations(): AgentAuthOperation[] {
    return this.providers.listAuthOperations()
  }

  public logoutProvider(providerId: string): Promise<AgentRuntimeSnapshot> {
    return this.providers.logoutProvider(providerId)
  }

  public refreshProviderModels(
    providerId: string,
    options: { mode?: 'force' | 'stale'; syncRemoteCatalog?: boolean } = {}
  ): Promise<AgentRuntimeSnapshot> {
    return this.providers.refreshProviderModels(providerId, options)
  }

  public getProviderQuotas(
    providerIds?: string[],
    force = false
  ): Promise<Record<string, AgentProviderQuota>> {
    return this.providers.getProviderQuotas(providerIds, force)
  }

  public refreshProviderQuota(providerId: string, force = true): Promise<AgentProviderQuota | null> {
    return this.providers.refreshProviderQuota(providerId, force)
  }

  private sendProviderQuotaUpdated(quota: AgentProviderQuota): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:provider-quota-updated', { quota })
    }
  }

  public getModelConnectivityState(): AgentModelConnectivityState {
    return this.connectivityService.getState()
  }

  public testModelConnectivity(targets: AgentModelConnectivityTarget[]): AgentModelConnectivityRunInfo {
    return this.connectivityService.startTest(targets)
  }

  public cancelModelConnectivity(runId?: string): void {
    this.connectivityService.cancelTest(runId)
  }

  public clearModelConnectivity(providerId?: string): void {
    this.connectivityService.clearResults(providerId)
  }

  private sendModelConnectivityUpdated(event: AgentModelConnectivityEvent): void {
    const wc = this.getWebContents()
    if (wc && !wc.isDestroyed()) {
      wc.send('agent:model-connectivity-updated', event)
    }
  }

  /** 仅向主进程内画布生成服务暴露受限的单次调用接口，不暴露完整注册表给渲染层。 */
  public getCanvasApiHost(): {
    listApiModels: () => Array<{
      providerId: string
      modelId: string
      name: string
      supportsVision: boolean
      contextWindow: number
      maxTokens: number
      configured: boolean
    }>
    findModel: (providerId: string, modelId: string) => Model<Api> | undefined
    hasConfiguredAuth: (model: Model<Api>) => boolean
    getApiKeyAndHeaders: (model: Model<Api>) => Promise<{ ok: boolean; error?: string }>
    resolveThinkingLevel: (model: Model<Api>) => 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
    streamSimple: (
      model: Model<Api>,
      context: Parameters<ModelRegistryType['streamSimple']>[1],
      options: Parameters<ModelRegistryType['streamSimple']>[2]
    ) => ReturnType<ModelRegistryType['streamSimple']>
  } {
    return {
      listApiModels: () => {
        if (!this.modelRegistry) return []
        return this.modelRegistry.getAll().map((model) => ({
          providerId: model.provider,
          modelId: model.id,
          name: model.name || model.id,
          supportsVision: Array.isArray(model.input) && model.input.includes('image'),
          contextWindow: typeof model.contextWindow === 'number' ? model.contextWindow : 128000,
          maxTokens: typeof model.maxTokens === 'number' ? model.maxTokens : 4096,
          configured: this.modelRegistry?.hasConfiguredAuth(model as Model<Api>) ?? false
        }))
      },
      findModel: (providerId, modelId) =>
        this.modelRegistry?.find(providerId, modelId) as Model<Api> | undefined,
      hasConfiguredAuth: (model) => this.modelRegistry?.hasConfiguredAuth(model) ?? false,
      getApiKeyAndHeaders: (model) =>
        this.modelRegistry
          ? this.modelRegistry.getApiKeyAndHeaders(model)
          : Promise.resolve({ ok: false, error: '模型目录尚未就绪' }),
      resolveThinkingLevel: (model) => this.resolveThinkingLevelForModel(model, null, 'off'),
      streamSimple: (model, context, options) => {
        if (!this.modelRegistry) throw new Error('模型目录尚未就绪')
        return this.modelRegistry.streamSimple(model, context, options)
      }
    }
  }

  public setProviderBaseUrl(providerId: string, baseUrl: string | null): Promise<AgentRuntimeSnapshot> {
    return this.providers.setProviderBaseUrl(providerId, baseUrl)
  }

  public async dispose(): Promise<void> {
    // Worker 内核先关闭（abort 全部运行中 Worker + dispose 子会话）：
    // 顺序不可逆——下方循环会 dispose 全部 activeSessions，内核再碰已销毁
    // 的 pi 会话会产生噪音错误。退出路径给 worker 与 transport 清理各 5s
    // 上限，避免正常退出被个别僵死进程无限拖住。
    const withTimeout = (task: Promise<unknown>): Promise<void> =>
      Promise.race([
        task.then(() => undefined),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 5000)
          if (typeof timer.unref === 'function') timer.unref()
        })
      ])
    await withTimeout(this.subagentService.shutdown().catch(() => undefined))
    this.events.dispose()
    const transportCloses = [...this.activeSessions.keys()].map((sessionId) =>
      closeMcpTransports(sessionId).catch(() => undefined)
    )
    await withTimeout(Promise.all(transportCloses))
    // worker 级联清理的 close 是 fire-and-forget 且条目已摘除，不在上方批量
    // 收集范围内；经 pendingCloses 登记统一收拢，否则 stdio 子进程随退出泄漏。
    await withTimeout(drainPendingMcpCloses())
    for (const entry of this.activeSessions.values()) {
      try {
        entry.unsubscribe()
      } catch {
        // intentionally ignored
      }
      // MCP transport 已在上方统一等待关闭；此处只销毁会话本体。
      try {
        entry.session.dispose()
      } catch {
        // intentionally ignored
      }
    }
    this.activeSessions.clear()
    getBrowserUseService()?.endAllControlSessions()
    this.historyService.clearCaches()
    this.recallService.dispose()
    await withTimeout(this.computerUseIndicator.dispose())
    await withTimeout(this.cuaDriverHost.dispose())
    this.providers.dispose()
    this.connectivityService.dispose()
    this.permissionEngine.dispose()
    void this.modelRuntime?.settleCredentialWrites().catch(() => undefined)
  }

  private resolveSession(sessionId?: string): AgentSession | null {
    if (sessionId !== undefined) {
      return sessionId ? (this.activeSessions.get(sessionId)?.session ?? null) : null
    }
    const current = this.store.get('agent_current_session')
    if (typeof current === 'string') {
      const entry = this.activeSessions.get(current)
      if (entry) return entry.session
    }
    return this.activeSessions.values().next().value?.session ?? null
  }

  private getActiveModelInfo(sessionId?: string, ownerId?: string, persistFallback = true): AgentActiveModel {
    // ownerId 缺失时回落到会话归属表：草稿态（尚无 sessionId）下调用方必须
    // 显式传入，否则面板级偏好像写进黑洞——写入与读取解析不对称。
    const resolvedOwner = ownerId ?? this.ownerOfSession(sessionId)
    const session = this.resolveSession(sessionId)
    const nextMessage = this.readNextMessageModel(sessionId)
    const nextMessageHit = nextMessage
      ? this.catalog.pickAvailableModel(nextMessage.providerId, nextMessage.modelId, this.catalog.getAvailableModelKeys())
      : null
    const resolved = nextMessageHit
      ? {
          providerId: nextMessageHit.providerId,
          modelId: nextMessageHit.modelId,
          modelName: nextMessageHit.name,
          model: nextMessageHit.model
        }
      : this.resolveActiveModelSelection(sessionId, resolvedOwner, persistFallback)
    const { providerId, modelId, model } = resolved
    const modelName = resolved.modelName || modelId

    let availableThinkingLevels: AgentThinkingLevel[] = []
    let supportsThinking = false
    let thinkingLevel: AgentThinkingLevel = this.resolveThinkingLevel(sessionId, resolvedOwner) as AgentThinkingLevel
    const sessionModelMatches = Boolean(
      session?.model && providerId && session.model.provider === providerId && session.model.id === modelId
    )
    if (session && sessionModelMatches) {
      try {
        availableThinkingLevels = session.getAvailableThinkingLevels() as AgentThinkingLevel[]
        supportsThinking = session.supportsThinking()
        thinkingLevel = session.thinkingLevel as AgentThinkingLevel
      } catch {
        availableThinkingLevels = []
      }
    }
    if (!availableThinkingLevels.length) {
      availableThinkingLevels = this.catalog.levelsForModel(model)
      supportsThinking = availableThinkingLevels.length > 1 || Boolean(model?.reasoning)
      thinkingLevel = this.clampThinkingLevelForModel(thinkingLevel, availableThinkingLevels)
    }

    return {
      providerId,
      modelId,
      modelName,
      thinkingLevel,
      availableThinkingLevels,
      supportsThinking
    }
  }

  public getFavoriteModels(): AgentFavoriteModel[] {
    return this.catalog.getFavoriteModels()
  }

  public setProviderDisabled(providerId: string, disabled: boolean): AgentRuntimeSnapshot {
    return this.catalog.setProviderDisabled(providerId, disabled)
  }

  public setModelFavorite(providerId: string, modelId: string, favored: boolean): AgentRuntimeSnapshot {
    return this.catalog.setModelFavorite(providerId, modelId, favored)
  }

  public removeRecentModels(items: AgentFavoriteModel[]): AgentRuntimeSnapshot {
    return this.catalog.removeRecentModels(items)
  }

  public listProviders(): ProviderListItem[] {
    return this.catalog.listProviders()
  }

  public async listSkills(cwd?: string): Promise<SkillListItem[]> {
    return this.workspaceConfigService.listSkills(cwd)
  }

  public getDisabledSkills(): string[] {
    return this.workspaceConfigService.getDisabledSkills()
  }

  public setSkillDisabled(name: string, disabled: boolean): void {
    this.workspaceConfigService.setSkillDisabled(name, disabled)
  }

  /** 全局规则文件路径：pi 内核按 agentDir 加载 AGENTS.md 注入所有会话 */
  public getGlobalRulesPath(): string {
    return this.workspaceConfigService.getGlobalRulesPath()
  }

  public async readGlobalRules(): Promise<{ path: string; content: string }> {
    return this.workspaceConfigService.readGlobalRules()
  }

  public async writeGlobalRules(content: string): Promise<void> {
    return this.workspaceConfigService.writeGlobalRules(content)
  }

  public async readGlobalMemory(): Promise<{
    path: string
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }> {
    return this.workspaceConfigService.readGlobalMemory()
  }

  public async writeGlobalMemory(input: {
    preamble: string
    entries: AgentGlobalMemoryEntry[]
  }): Promise<{ lines: number }> {
    return this.workspaceConfigService.writeGlobalMemory(input)
  }

  public setCredential(
    providerId: string,
    cred: { type: 'api_key'; key: string; env?: string }
  ): Promise<void> {
    return this.providers.setCredential(providerId, cred)
  }

  public deleteCredential(providerId: string): Promise<void> {
    return this.providers.deleteCredential(providerId)
  }

  public getActiveModel(): { providerId: string; modelId: string; baseUrl?: string } {
    const storedProvider = (this.store.get('agent_active_provider') as string) || ''
    const storedModel = (this.store.get('agent_active_model') as string) || ''
    const availableKeys = this.catalog.getAvailableModelKeys()
    let picked = this.catalog.pickAvailableModel(storedProvider, storedModel, availableKeys)
    if (!picked) {
      const fallback = this.catalog.firstEnabledModel()
      picked = fallback ? this.catalog.pickAvailableModel(fallback.providerId, fallback.modelId, availableKeys) : null
    }
    const prov = picked?.providerId ?? ''
    const mod = picked?.modelId ?? ''
    const modelObj = picked?.model as (AnyModel & { baseUrl?: string }) | undefined

    return {
      providerId: prov,
      modelId: mod,
      baseUrl:
        modelObj?.baseUrl ?? (prov === MAGPIE_PROVIDER.providerId ? this.providers.getMagpieBaseUrl() : undefined)
    }
  }


  public getAgentDir(): string {
    return this.agentDir
  }

  public getMcpCredentialStore(): KernelMcpCredentialStore | null {
    return this.mcpCredentialStore
  }

  public getSkillDirCandidates(): Array<{ path: string; exists: boolean; isDefault: boolean }> {
    return this.workspaceConfigService.getSkillDirCandidates()
  }

  public getExtraSkillDirs(): string[] {
    return this.workspaceConfigService.getExtraSkillDirs()
  }

  public setExtraSkillDirs(dirs: string[]): void {
    this.workspaceConfigService.setExtraSkillDirs(dirs)
  }

  public getAllowlist(): ReturnType<PermissionEngine['getAllowlist']> {
    return this.permissionEngine.getAllowlist()
  }

  public addAllowlistEntry(tool: string, pattern: string): ReturnType<PermissionEngine['addAllowlistEntry']> {
    return this.permissionEngine.addAllowlistEntry(tool, pattern)
  }

  public removeAllowlistEntry(id: string): void {
    this.permissionEngine.removeAllowlistEntry(id)
  }

  public getMcpConfigService(): McpConfigService {
    return this.mcpConfigService
  }

  /** 插件停用、卸载或重装前停掉应用私有 CUA daemon；同一会话内之后仍可再次启动。 */
  public async stopCuaDriverHost(): Promise<void> {
    await this.cuaDriverHost.stop()
  }

  public getMcpBridgeError(): string | null {
    return this.mcpBridgeError
  }

  /** 归并“工具当前可用”而非“连接实时在线”的服务器统计。 */
  public getMcpServerUsage(): Record<string, { toolCount: number; sessionCount: number }> {
    const usageByServer = new Map<string, { tools: Set<string>; sessions: Set<string> }>()
    // 先用已配置服务器名匹配命名空间，避免把含单下划线的名字按 __ 切错；
    // 已删除配置的运行中会话退化为最后一个 __ 前的部分。
    let namespaces: string[] = []
    try {
      namespaces = this.mcpConfigService
        .listServers()
        .map((server) => server.name.replace(/-/g, '_').toLowerCase())
        .sort((a, b) => b.length - a.length)
    } catch {
      // 桥接未就绪时仅退化切分，可用性统计不因此整体失败。
    }
    const attributeServer = (name: string): string | null => {
      const rest = name.slice('mcp__'.length)
      for (const namespace of namespaces) {
        if (rest.startsWith(`${namespace}__`)) return namespace
      }
      const sep = rest.lastIndexOf('__')
      return sep > 0 ? rest.slice(0, sep) : null
    }
    for (const [sessionId, entry] of this.activeSessions.entries()) {
      try {
        for (const tool of entry.session.getAllTools()) {
          const name = tool.name.toLowerCase()
          if (!name.startsWith('mcp__')) continue
          // hidden 档位的工具同样注册在册但不可达（内核 registerTool 语义），
          // 统计口径是"工具可用"而非"工具存在"，必须按 exposure 过滤。
          if ((tool as { exposure?: string }).exposure === 'hidden') continue
          const server = attributeServer(name)
          if (!server) continue
          const stats = usageByServer.get(server) ?? { tools: new Set<string>(), sessions: new Set<string>() }
          usageByServer.set(server, stats)
          stats.tools.add(name)
          stats.sessions.add(sessionId)
        }
      } catch {
        // 会话销毁竞态：跳过
      }
    }
    const usage: Record<string, { toolCount: number; sessionCount: number }> = {}
    for (const [server, stats] of usageByServer) {
      usage[server] = { toolCount: stats.tools.size, sessionCount: stats.sessions.size }
    }
    return usage
  }

  public listMcpServers(): Array<Record<string, unknown>> {
    const usage = this.getMcpServerUsage()
    return this.mcpConfigService.listServers().map((view) => {
      const key = view.name.toLowerCase().replace(/[^a-z0-9_]/g, '_')
      const stats = usage[key]
      // 任一活跃会话工具可用即覆盖历史 notify 失败，避免修复后错误一直粘滞。
      return {
        ...view,
        ...(stats && stats.toolCount > 0 ? { lastError: undefined } : {}),
        toolCount: stats?.toolCount ?? 0,
        sessionCount: stats?.sessionCount ?? 0
      }
    })
  }
}
