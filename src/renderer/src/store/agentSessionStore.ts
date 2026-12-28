import { applyAgentTaskSnapshot, beginAgentTaskSnapshot } from './agent/agentTaskCenter'
import { createStore, useStore } from 'zustand'
import type { StoreApi } from 'zustand'
import { createContext, createElement, useContext, useMemo } from 'react'
import type { ReactNode } from 'react'
import { useWorkbenchStore } from './workbenchStore'
import { useFreeWorkbenchStore } from './freeWorkbenchStore'
import { useAppStore } from './appStore'
import { useAgentSettingsDialogStore } from './agentSettingsDialogStore'
import {
  dedupePathsByAbsolute,
  extractMentionTokens,
  isFileMentioned,
  mentionTokenMatchesPath,
  normalizePath,
  removeFileMention,
  resolveAbsolute,
  toMentionToken
} from '../components/workbench/agent/filePathUtils'
import {
  buildReferencedConversationMeta,
  insertConversationMentionText,
  mergeReferencedConversations,
  reconcileReferencedConversations,
  removeConversationMentionText
} from './agent/agentRecallHelpers'
import { extractConversationReferencesFromText } from '../../../shared/utils/conversationRef'
import type { AgentEditorContext, AgentForkOrigin } from '../../../shared/types/agentRuntime'
import type {
  AgentMessage,
  AgentApprovalRequest,
  AgentPermissionMode,
  AgentQueuedMessage,
  PiContentPart,
  AgentActiveModel,
  AgentAuthOperation
} from '../types/agent'
import { isWorkerActive } from '../../../shared/types/subagent'
import type { WorkerRecord } from '../../../shared/types/subagent'
import { convertPiMessages, describeAgentError } from '../components/workbench/agent/piMessageConvert'
import type { PiRawMessage } from '../components/workbench/agent/piMessageConvert'
import { modelSupportsImageInput } from '../components/workbench/agent/agentModelCapabilityUtils'
import {
  clearSnapshotUsage,
  finalizeActiveAssistant,
  getSelectedProviderModel,
  hasSelectableModel,
  isNoAvailableModelError,
  isQuotaMapEqual,
  normalizeWorkspaceKey,
  sanitizeSnapshotForSession,
  toQueuedImages
} from './agent/agentMessageHelpers'
import { approvalSessionIdOf, upsertApprovalRequest } from './agent/agentApprovalHelpers'
import {
  emitAgentMutation,
  getOrCreateAgentSessionStore,
  noteSessionOwnership,
  reconcilePinnedSessions,
  reconcileUnreadSnapshot,
  refreshGlobalPendingApprovals,
  registeredAgentSessionStores,
  reportSessionViewed,
  sessionOwnerKey,
  useGlobalPendingApprovalsStore
} from './agent/agentSessionRegistry'
import type {
  AgentSessionState,
  AgentWorkspaceSnapshot,
  AgentSessionStoreInitOptions,
  AgentInstanceKey
} from './agent/agentSessionTypes'
import { getAgentApi } from './agent/agentApi'
import { createAgentEventHandler } from './agent/agentSessionEvents'
import { ensureAgentDispatcher } from './agent/agentSessionDispatcher'

export { approvalSessionIdOf }
export {
  disposeAgentSessionStore,
  refreshGlobalPendingApprovals,
  reportSessionViewed,
  useGlobalPendingApprovalsStore
} from './agent/agentSessionRegistry'
export type {
  AgentSessionState,
  AgentImageAttachment,
  AgentWorkspaceSnapshot,
  AgentSessionStoreInitOptions,
  AgentInstanceKey
} from './agent/agentSessionTypes'

/**
 * 为单个 Agent 实例（旧侧边栏 'ai'/'ai2' 或自由工作台 paneId）创建独立的会话 store。
 * 各实例持有一份完整副本：会话绑定、消息时间线、输入框草稿、附件与审批队列互不串扰。
 * IPC 事件不在实例内注册——统一由模块级中央 Dispatcher 按 sessionId 归属精确派发。
 */
function createAgentSessionStore(
  instanceKey: string,
  initOptions?: AgentSessionStoreInitOptions
): StoreApi<AgentSessionState> {
  // IPC 订阅簿记、技能拉取去重与工作区切换标记均为实例私有：
  // 共享簿记会让一侧的 mount/unmount 拆掉另一侧仍在使用的事件通道，
  // 共享 cwd 标记会让一侧的跨工作区恢复误吞另一侧的同步重置。
  let ipcListenerRefs = 0
  let lastSkillsKey: string | undefined
  let skillsFetchInFlight: { key: string; promise: Promise<void> } | null = null
  let resumeAfterSwitchCwd: string | null = null
  let modelSwitchNoticeSeq = 0
  // 队列长度缩短（内核 drain）后紧随一条 message_start(user)：用于区分"队列出队投递"与
  // "LLM 阶段打断直发/并发竞态"，避免误消后续乐观占位。
  const pendingDrainedDeliveries = new Map<string, number>()
  // 运行中正在等待 agentPrompt IPC 返回的发送次数：避免 tryInterruptSteer 内部
  // abort 触发的 agent_end/agent_settled 过早清掉仍在途的乐观占位气泡。
  const inFlightQueuedPromptCount = new Map<string, number>()

  const resolveEditorContext = (
    instanceState: AgentSessionState,
    cwd: string | null | undefined,
    fullPrompt = '',
    attachList: string[] = []
  ): AgentEditorContext | undefined => {
    // 文档感知上下文：严格同区隔离——注入快照存在时必须 docVault == 当前 cwd，
    // 跨区文档绝对不注入；未注入（legacy 侧边栏）回退全局 workbench 单例。
    const docSource =
      instanceState.workspaceSnapshot !== undefined
        ? instanceState.workspaceSnapshot
        : {
            workspacePath: useWorkbenchStore.getState().workspacePath,
            fileTree: [],
            activeFilePath: useWorkbenchStore.getState().activeFilePath,
            activeFileCategory: useWorkbenchStore.getState().activeFileCategory,
            isDirty: useWorkbenchStore.getState().isDirty
          }
    const docVaultMatches =
      docSource !== null &&
      docSource.workspacePath !== null &&
      cwd !== null &&
      cwd !== undefined &&
      cwd !== '' &&
      normalizePath(docSource.workspacePath) === normalizePath(cwd)
    if (!instanceState.activeDocContextEnabled || !docSource?.activeFilePath || !docVaultMatches) {
      return undefined
    }
    const baseDir = cwd || docSource.workspacePath || ''
    const activeAbs = baseDir
      ? resolveAbsolute(baseDir, docSource.activeFilePath)
      : docSource.activeFilePath
    const alreadyMentioned =
      (fullPrompt && isFileMentioned(fullPrompt, activeAbs, baseDir)) ||
      attachList.some((p) => {
        const abs = baseDir ? resolveAbsolute(baseDir, p) : p
        return normalizePath(abs) === normalizePath(activeAbs)
      })
    if (alreadyMentioned) return undefined
    return {
      activeFilePath: docSource.activeFilePath,
      category: docSource.activeFileCategory ?? null,
      isDirty: docSource.isDirty
    }
  }

  return createStore<AgentSessionState>()((set, get) => ({
  listenersReady: false,
  instanceKey,
  currentSessionId: null,
  currentCwd: null,
  boundWorkspacePath: initOptions?.boundWorkspacePath ?? null,
  workspaceExplicitlyBound: initOptions?.boundWorkspacePath !== undefined,
  workspaceSnapshot: initOptions?.workspaceSnapshot,
  pinSessions: initOptions?.pinSessions === true,
  workspaceSwitchHandler: null,
  sessions: [],
  messages: [],
  isRunning: false,
  runningSessionIds: new Set<string>(),
  retryingBySession: {},
  modelSwitchNotice: null,
  modelPickerOpenRequest: 0,
  workspaceLeases: {},
  permissionMode: 'auto',
  pendingApprovals: [],
  queuedSteering: {},
  queuedFollowUp: {},
  optimisticQueued: {},
  activeModel: '',
  activeProvider: '',
  providers: [],
  snapshot: null,
  providerQuotas: {},
  quotasLoading: false,
  modelConnectivity: {},
  connectivityRun: null,
  authOperations: {},
  sessionStatus: null,
  isCompacting: false,
  snapshotLoading: false,
  skills: [],
  agentConfig: null,
  composerInput: '',
  attachments: [],
  referencedConversations: [],
  imageAttachments: [],
  activeDocContextEnabled: true,
  settingsOpen: false,
  branchUserEntries: [],
  fileChangesRecord: null,
  forkOrigin: null,
  foreignReview: false,
  workers: {},
  workerLiveEvents: {},

  setBoundWorkspacePath: (path) => {
    set({ boundWorkspacePath: path, workspaceExplicitlyBound: true })
  },
  unbindWorkspace: () => {
    set({ boundWorkspacePath: null, workspaceExplicitlyBound: false, workspaceSnapshot: undefined })
  },
  setWorkspaceSnapshot: (snapshot) => {
    set({ workspaceSnapshot: snapshot })
  },
  setWorkspaceSwitchHandler: (handler) => {
    set({ workspaceSwitchHandler: handler })
  },
  getWorkspacePath: () => {
    const s = get()
    if (s.workspaceExplicitlyBound) return s.boundWorkspacePath
    return useWorkbenchStore.getState().workspacePath
  },

  setSessionId: (id) => {
    const prevId = get().currentSessionId
    set((s) => ({
      currentSessionId: id,
      isRunning: id ? s.runningSessionIds.has(id) : false,
      ...(id !== prevId
        ? {
            fileChangesRecord: null,
            forkOrigin: null,
            // Worker 注册表严格归属单个父会话：切换即清空，避免上一个会话的
            // 后台 Worker 泄漏到新会话的 Fleet 指示器里（跨会话串台）。
            workers: {},
            workerLiveEvents: {},
            workerDrawerId: null
          }
        : {})
    }))
    noteSessionOwnership(id, instanceKey)
    reconcilePinnedSessions(instanceKey, id, prevId)
    if (id && id !== prevId) {
      void get().fetchFileChanges(id)
    }
  },
  setForeignReview: (value) => set({ foreignReview: value }),
  setResumeAfterSwitchCwd: (cwd) => {
    resumeAfterSwitchCwd = cwd
  },
  consumeResumeAfterSwitchCwd: (cwd) => {
    if (!resumeAfterSwitchCwd || !cwd) return false
    if (normalizePath(resumeAfterSwitchCwd) === normalizePath(cwd)) {
      resumeAfterSwitchCwd = null
      return true
    }
    return false
  },
  fetchFileChanges: async (sessionId) => {
    const targetId = sessionId ?? get().currentSessionId
    if (!targetId) {
      set({ fileChangesRecord: null })
      return
    }
    try {
      const res = await window.api.agentGetFileChanges(targetId)
      if (get().currentSessionId !== targetId) return
      if (res.success && res.data && res.data.files.length > 0) {
        set({ fileChangesRecord: res.data })
      } else {
        set({ fileChangesRecord: null })
      }
    } catch {
      if (get().currentSessionId === targetId) {
        set({ fileChangesRecord: null })
      }
    }
  },
  refreshBranchEntries: async () => {
    const sessionId = get().currentSessionId
    if (!sessionId) {
      set({ branchUserEntries: [] })
      return
    }
    try {
      const res = await getAgentApi().agentListBranchUserEntries(sessionId)
      set({ branchUserEntries: res.success && res.data ? res.data : [] })
    } catch {
      set({ branchUserEntries: [] })
    }
  },

  setPermissionMode: async (mode) => {
    set({ permissionMode: mode })
    const sessionId = get().currentSessionId
    try {
      // Always persist on main side — even before a session exists, so the
      // mode is picked up by the next newSession / resumeSession.
      await getAgentApi().agentSetPermissionMode(sessionId ?? '', mode, instanceKey)
    } catch (err) {
      console.warn('[agentSessionStore] Failed to sync permission mode:', err)
    }
  },
  fetchPermissionMode: async () => {
    try {
      const res = await getAgentApi().agentGetPermissionMode(get().currentSessionId ?? undefined, instanceKey)
      if (res.success && res.data) {
        const normalized: AgentPermissionMode =
          res.data === 'auto' || res.data === 'bypass' ? res.data : 'auto'
        set({ permissionMode: normalized })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchPermissionMode error:', err)
    }
  },

  /**
   * 输入框文本更新入口。除了保存文本外，还按当前文本中的 @token
   * 与 attachments 做反向对账：用户删掉某个 @file 时，对应附件 chip
   * 一并移除；用户手动补 @file 时，对应路径重新登记为附件。
   * 这样 chip 与文本互为单一事实来源，不会出现两边脱节。
   */
  setComposerInput: (val) =>
    set((s) => {
      if (s.composerInput === val) return s
      const nextRefs = reconcileReferencedConversations(val, s.referencedConversations, s.sessions)
      const refsChanged = nextRefs !== s.referencedConversations
      if (s.attachments.length === 0) {
        return refsChanged
          ? { composerInput: val, referencedConversations: nextRefs }
          : { composerInput: val }
      }
      const workspacePath = get().getWorkspacePath()
      const tokens = extractMentionTokens(val)
      const attachments = s.attachments.filter((path) =>
        tokens.some((token) => mentionTokenMatchesPath(token, path, workspacePath))
      )
      const unchanged =
        attachments.length === s.attachments.length &&
        attachments.every((p, i) => p === s.attachments[i])
      if (unchanged && !refsChanged) return { composerInput: val }
      return {
        composerInput: val,
        ...(unchanged ? {} : { attachments }),
        ...(refsChanged ? { referencedConversations: nextRefs } : {})
      }
    }),

  appendPromptText: (text) =>
    set((s) => ({
      composerInput: s.composerInput ? `${s.composerInput} ${text}` : text
    })),

  addAttachment: (path) =>
    set((s) => {
      const key = normalizePath(path)
      if (s.attachments.some((p) => normalizePath(p) === key)) return s
      return { attachments: [...s.attachments, path] }
    }),

  /**
   * 文件拖入 / @ 引用统一入口：登记附件并把 `@<path>` token 追加到输入框。
   * 工作区内文件用相对路径 token（与 @-mention 一致），外部文件用绝对路径，
   * 保证 token 文本在消息气泡与 pi 端 prompt 中都能还原出同一引用。
   * 同一文件（附件或输入框已有 @token）重复触发时保持现状，不再重复插入。
   */
  mentionFile: (absPath) =>
    set((s) => {
      if (!absPath) return s
      const workspacePath = get().getWorkspacePath()
      const token = toMentionToken(absPath, workspacePath)
      const key = normalizePath(absPath)
      const alreadyAttached = s.attachments.some((p) => normalizePath(p) === key)
      const alreadyMentioned = isFileMentioned(s.composerInput, absPath, workspacePath)
      if (alreadyAttached && alreadyMentioned) return s
      const baseInput = s.composerInput.trim().length === 0 ? '' : s.composerInput
      const needsSpace = baseInput.length > 0 && !/[\s@]$/.test(baseInput)
      const composerInput = alreadyMentioned
        ? s.composerInput
        : `${baseInput}${needsSpace ? ' ' : ''}@${token} `
      return {
        attachments: alreadyAttached ? s.attachments : [...s.attachments, absPath],
        composerInput
      }
    }),

  mentionConversation: (conv) =>
    set((s) => {
      if (!conv?.sessionId) return s
      const meta = buildReferencedConversationMeta(conv.sessionId, s.sessions, [
        ...s.referencedConversations,
        conv
      ])
      const composerInput = insertConversationMentionText(s.composerInput, conv.sessionId)
      const referencedConversations = mergeReferencedConversations(
        s.referencedConversations,
        [meta]
      )
      return { composerInput, referencedConversations }
    }),

  removeReferencedConversation: (sessionId) =>
    set((s) => ({
      composerInput: removeConversationMentionText(s.composerInput, sessionId),
      referencedConversations: s.referencedConversations.filter((c) => c.sessionId !== sessionId)
    })),

  removeAttachment: (index) =>
    set((s) => {
      const target = s.attachments[index]
      const workspacePath = get().getWorkspacePath()
      const composerInput = target
        ? removeFileMention(s.composerInput, target, workspacePath)
        : s.composerInput
      return {
        attachments: s.attachments.filter((_, i) => i !== index),
        composerInput
      }
    }),

  clearAttachments: () =>
    set((s) => {
      const workspacePath = get().getWorkspacePath()
      let composerInput = s.composerInput
      for (const path of s.attachments) {
        composerInput = removeFileMention(composerInput, path, workspacePath)
      }
      return { attachments: [], composerInput }
    }),

  addImageAttachment: (img) =>
    set((s) => {
      if (!img?.dataUrl) return s
      // 同一 base64 去重，避免重复粘贴/拖入同一张图。
      if (s.imageAttachments.some((x) => x.dataUrl === img.dataUrl)) return s
      return { imageAttachments: [...s.imageAttachments, img] }
    }),

  removeImageAttachment: (index) =>
    set((s) => ({
      imageAttachments: s.imageAttachments.filter((_, i) => i !== index)
    })),

  setActiveDocContextEnabled: (enabled) => set({ activeDocContextEnabled: enabled }),
  toggleActiveDocContextEnabled: () =>
    set((s) => ({ activeDocContextEnabled: !s.activeDocContextEnabled })),

  setSettingsOpen: (open) => set({ settingsOpen: open }),

  initListeners: () => {
    ipcListenerRefs += 1
    // 全局只注册一套 window.api.onAgent* 监听（模块级中央 Dispatcher），
    // 实例内不再各自订阅；多次 mount 仅补拉数据，cleanup 只维护引用计数，
    // 最后一个挂载点卸载时把 listenersReady 复位（事件仍由 dispatcher 路由，
    // 实例数据始终鲜活，重新挂载无需重建通道）。
    ensureAgentDispatcher()
    if (ipcListenerRefs > 1) {
      // 同一实例的多个挂载点：仍刷新一次会话数据，避免长时间后台期间错过列表
      void get().fetchSessions()
      void refreshGlobalPendingApprovals()
      return () => {
        ipcListenerRefs -= 1
        if (ipcListenerRefs <= 0) {
          ipcListenerRefs = 0
          set({ listenersReady: false })
        }
      }
    }
    set({ listenersReady: true })

    // Load active model / providers / sessions initially
    void get().fetchProviders()
    void get().fetchSessions()
    void refreshGlobalPendingApprovals()
    void get().fetchSkills(get().getWorkspacePath() ?? undefined)
    void get().fetchSnapshot()
    void get().fetchPermissionMode()
    const api = getAgentApi()
    void api.agentListAuthOperations?.().then((res) => {
      if (res.success && res.data) {
        const map: Record<string, AgentAuthOperation> = {}
        for (const operation of res.data) map[operation.id] = operation
        set({ authOperations: map })
      }
    }).catch(() => undefined)

    return () => {
      ipcListenerRefs -= 1
      if (ipcListenerRefs <= 0) {
        ipcListenerRefs = 0
        set({ listenersReady: false })
      }
    }
  },

  fetchSessions: async () => {
    try {
      const api = getAgentApi()
      const requestedAt = Date.now()
      const taskSnapshotRevision = beginAgentTaskSnapshot()
      const [res, unreadRes] = await Promise.all([
        api.agentListSessions(),
        api.agentListUnreadSessions?.().catch(() => null) ?? Promise.resolve(null)
      ])
      if (res.success && res.data) {
        applyAgentTaskSnapshot(res.data, taskSnapshotRevision)
        const rawUnread = new Set(unreadRes?.success && Array.isArray(unreadRes.data) ? unreadRes.data : [])
        const unread = reconcileUnreadSnapshot(rawUnread, requestedAt)
        // isRunning 取后端快照与本地 runningSessionIds 的并集：
        // - 后端快照覆盖"侧栏挂载前已在跑"的会话；
        // - 本地 set 覆盖"agent_start 已到达但后端 listSessions 时序滞后"的会话。
        const running = get().runningSessionIds
        const sessions = res.data.map((item) => ({
          ...item,
          isRunning: item.isRunning === true || running.has(item.id),
          unread: unread.has(item.id)
        }))
        // 后端报告在跑但本地 set 缺失的会话，补进 set，
        // 保持 setSessionId/resumeSession 派生的顶层 isRunning 正确。
        let runningNext: Set<string> | null = null
        for (const item of sessions) {
          if (item.isRunning && !running.has(item.id)) {
            runningNext ??= new Set(running)
            runningNext.add(item.id)
          }
        }
        set(runningNext ? { sessions, runningSessionIds: runningNext } : { sessions })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchSessions error:', err)
    }
  },

  // Reset to a draft state without touching the backend: the real session is
  // created lazily on the first `prompt`. This avoids accumulating empty
  // sessions in the history list.
  newSession: async (cwd) => {
    const activeWorkspace = get().getWorkspacePath()
    const targetCwd = cwd || activeWorkspace || null
    const state = get()
    if (
      state.currentSessionId === null &&
      state.currentCwd === targetCwd &&
      state.messages.length === 0 &&
      state.pendingApprovals.length === 0 &&
      state.fileChangesRecord === null &&
      state.sessionStatus === null &&
      !state.isCompacting &&
      (state.snapshot?.context ?? null) === null &&
      (state.snapshot?.stats ?? null) === null &&
      !state.foreignReview
    ) {
      return null
    }
    const prevSessionId = state.currentSessionId
    set((s) => ({
      currentSessionId: null,
      currentCwd: targetCwd,
      messages: [],
      isRunning: false,
      pendingApprovals: [],
      composerInput: '',
      attachments: [],
      referencedConversations: [],
      branchUserEntries: [],
      fileChangesRecord: null,
      forkOrigin: null,
      foreignReview: false,
      sessionStatus: null,
      isCompacting: false,
      snapshot: clearSnapshotUsage(s.snapshot),
      // 新建会话即与旧会话脱离：Worker 注册表必须一并清空，
      // 否则上一个会话仍在后台运行的 Worker 会继续显示在新会话里。
      workers: {},
      workerLiveEvents: {},
      workerDrawerId: null
    }))
    // 进入草稿态即与旧会话脱离挂载关系：pin 必须同步释放，
    // 否则 pinned 会话永久豁免主进程 idle 淘汰（豁免检查不看归属只看 pin 集合），
    // 用户「新建会话后未发消息」每发生一次就泄漏一个完整会话实体。
    // 下次 prompt 惰性 createSession 时会重新 pin 新会话，语义完整闭环。
    reconcilePinnedSessions(instanceKey, null, prevSessionId)
    return null
  },

  createSession: async (cwd) => {
    try {
      const activeWorkspace = get().getWorkspacePath()
      const targetCwd = cwd || activeWorkspace || undefined
      const res = await getAgentApi().agentNewSession(targetCwd, {
        ownerId: instanceKey,
        pinned: get().pinSessions || undefined
      })
      if (res.success && res.data?.sessionId) {
        const sessionId = res.data.sessionId
        const prevSessionId = get().currentSessionId
        noteSessionOwnership(sessionId, instanceKey)
        set((s) => ({
          currentSessionId: sessionId,
          currentCwd: targetCwd || null,
          messages: [],
          isRunning: false,
          pendingApprovals: [],
          composerInput: '',
          attachments: [],
          referencedConversations: [],
          branchUserEntries: [],
          fileChangesRecord: null,
          forkOrigin: null,
          foreignReview: false,
          sessionStatus: null,
          isCompacting: false,
          // 后端权威模式覆盖显示态：底部标签必须与审批实际取值同源，
          // 与 resumeSession 的恢复逻辑对称。
          permissionMode:
            res.data?.permissionMode === 'auto' || res.data?.permissionMode === 'bypass'
              ? res.data.permissionMode
              : s.permissionMode,
          snapshot: clearSnapshotUsage(s.snapshot),
          // 新会话 id 必然不同于旧会话，Worker 注册表随之清空。
          workers: {},
          workerLiveEvents: {},
          workerDrawerId: null
        }))
        reconcilePinnedSessions(instanceKey, sessionId, prevSessionId)
        void get().fetchSessions()
        void get().fetchSnapshot(sessionId)
        void get().fetchSessionStatus(sessionId)
        emitAgentMutation({ kind: 'sessions-changed' })
        return sessionId
      }
      if (isNoAvailableModelError(res.error)) {
        get().requestOpenModelPicker()
        void get().fetchSnapshot()
      }
    } catch (err) {
      console.error('[agentSessionStore] createSession error:', err)
    }
    return null
  },

  resumeSession: async (sessionId: string) => {
    try {
      const res = await getAgentApi().agentResumeSession(sessionId, {
        ownerId: instanceKey,
        pinned: get().pinSessions || undefined
      })
      if (res.success) {
        const rawData = res.data as {
          messages?: PiRawMessage[]
          model?: string
          provider?: string
          cwd?: string
          permissionMode?: string
          forkOrigin?: AgentForkOrigin
          /** 主进程报告该会话是否仍在运行（恢复发生在长任务 mid-flight 时为 true） */
          isRunning?: boolean
          pendingApprovals?: AgentApprovalRequest[]
          queuedSteering?: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }>
          queuedFollowUp?: Array<{ text: string; images?: Array<{ data: string; mimeType: string }> }>
        } | null
        // 后端权威运行态：resume 命中仍 active 的会话时为 true。
        // 典型场景：渲染层 HMR/重载或切换会话时，image_gen 这类 60-90s 长任务
        // 还在主进程里跑；此时恢复的 assistant 消息若有未出结果的 tool-call，
        // 必须还原为 running，而不是 complete，否则 UI 出现假成功/停止闪烁。
        const backendRunning = rawData?.isRunning === true
        let restoredApprovals: AgentApprovalRequest[]
        if (Array.isArray(rawData?.pendingApprovals)) {
          useGlobalPendingApprovalsStore.getState().mergeForSession(sessionId, rawData.pendingApprovals)
          restoredApprovals = rawData.pendingApprovals
        } else {
          restoredApprovals = useGlobalPendingApprovalsStore
            .getState()
            .items.filter((r) => approvalSessionIdOf(r) === sessionId)
        }
        // pi 原始消息 → 渲染序列的归一化管线与 worker transcript 装配共用
        // piMessageConvert 单一实现，口径漂移即全部漂移、修复即全部修复。
        const restoredMessages: AgentMessage[] =
          rawData?.messages && Array.isArray(rawData.messages)
            ? convertPiMessages(rawData.messages, backendRunning)
            : []
        const restoredSteering: AgentQueuedMessage[] = (rawData?.queuedSteering ?? []).map((item) => ({
          text: item.text,
          images: toQueuedImages(item.images)
        }))
        const restoredFollowUp: AgentQueuedMessage[] = (rawData?.queuedFollowUp ?? []).map((item) => ({
          text: item.text,
          images: toQueuedImages(item.images)
        }))

        const previousSessionId = get().currentSessionId
        noteSessionOwnership(sessionId, instanceKey)
        pendingDrainedDeliveries.delete(sessionId)
        set((s) => {
          const nextOpt = { ...s.optimisticQueued }
          delete nextOpt[sessionId]
          // 运行中恢复同一会话：主进程快照取自 agent.state.messages，流式中的
          // assistant（message_end 之前）与在途 tool 部分结果都不在其中，整段覆盖
          // 会丢内容。内存时间线由实时事件喂大，此时比快照更完整，保留它。
          // 非运行态 / 换会话 / 空 store（HMR 重载）仍走整段覆盖，由快照校正。
          const keepLiveTimeline =
            backendRunning && s.currentSessionId === sessionId && s.messages.length > 0
          return {
            currentSessionId: sessionId,
            currentCwd: rawData?.cwd || null,
            messages: keepLiveTimeline ? s.messages : restoredMessages,
            pendingApprovals: restoredApprovals,
            fileChangesRecord: null,
            forkOrigin: rawData?.forkOrigin ?? null,
            sessionStatus: null,
            isCompacting: false,
            snapshot: clearSnapshotUsage(s.snapshot),
            activeModel: rawData?.model || s.activeModel,
            activeProvider: rawData?.provider || s.activeProvider,
            permissionMode: rawData?.permissionMode === 'auto' || rawData?.permissionMode === 'bypass'
              ? rawData.permissionMode
              : 'auto',
            isRunning: backendRunning || s.runningSessionIds.has(sessionId),
            runningSessionIds: backendRunning
              ? new Set(s.runningSessionIds).add(sessionId)
              : s.runningSessionIds,
            queuedSteering: { ...s.queuedSteering, [sessionId]: restoredSteering },
            queuedFollowUp: { ...s.queuedFollowUp, [sessionId]: restoredFollowUp },
            optimisticQueued: nextOpt,
            // 切换到另一条会话：先清空 Worker 注册表，再由下方 fetchWorkers
            // 拉取目标会话的权威快照——中间态不得残留上一条会话的 Worker。
            workers: {},
            workerLiveEvents: {},
            workerDrawerId: null
          }
        })
        reconcilePinnedSessions(instanceKey, sessionId, previousSessionId)
        // 明确"查看"动作：恢复会话成功即用户已打开这条对话，清除未读蓝点。
        reportSessionViewed(sessionId)
        // isRunning is derived from runningSessionIds — populated by live events.
        void get().fetchSnapshot(sessionId)
        void get().fetchSessionStatus(sessionId)
        void get().fetchFileChanges(sessionId)
        // 会话名下的 Worker 注册表随会话恢复同步（跨重启冻结态基线 + 心跳遗漏兜底）。
        void get().fetchWorkers(sessionId)
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] resumeSession error:', err)
    }
    return false
  },

  deleteSession: async (sessionId: string) => {
    try {
      const res = await getAgentApi().agentDeleteSession(sessionId)
      if (!res.success) {
        console.error('[agentSessionStore] deleteSession error:', res.error)
        return false
      }

      const wasCurrent = get().currentSessionId === sessionId
      const currentForkOrigin = get().forkOrigin
      pendingDrainedDeliveries.delete(sessionId)
      inFlightQueuedPromptCount.delete(sessionId)
      set((s) => {
        const queuedSteering = { ...s.queuedSteering }
        const queuedFollowUp = { ...s.queuedFollowUp }
        const optimisticQueued = { ...s.optimisticQueued }
        delete queuedSteering[sessionId]
        delete queuedFollowUp[sessionId]
        delete optimisticQueued[sessionId]
        return {
          sessions: s.sessions.filter((item) => item.id !== sessionId),
          queuedSteering,
          queuedFollowUp,
          optimisticQueued,
          ...(currentForkOrigin?.parentSessionId === sessionId
            ? { forkOrigin: { ...currentForkOrigin, parentExists: false } }
            : {})
        }
      })

      if (wasCurrent) {
        // Back to a draft state; a fresh session is created lazily on next prompt.
        set((s) => ({
          currentSessionId: null,
          messages: [],
          isRunning: false,
          pendingApprovals: [],
          fileChangesRecord: null,
          forkOrigin: null,
          sessionStatus: null,
          isCompacting: false,
          snapshot: clearSnapshotUsage(s.snapshot)
        }))
      }
      useGlobalPendingApprovalsStore.getState().settle({ sessionId })
      emitAgentMutation({ kind: 'session-deleted', sessionId })
      return true
    } catch (err) {
      console.error('[agentSessionStore] deleteSession error:', err)
      return false
    }
  },

  renameSession: async (sessionId: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return false
    try {
      const res = await getAgentApi().agentRenameSession(sessionId, trimmed)
      if (!res.success) {
        console.error('[agentSessionStore] renameSession error:', res.error)
        return false
      }
      const title = trimmed.slice(0, 48)
      set((s) => ({
        sessions: s.sessions.map((item) => {
          if (item.id === sessionId) return { ...item, title, name: trimmed }
          if (item.parentSessionId === sessionId) return { ...item, parentSessionTitle: title }
          return item
        }),
        forkOrigin:
          s.forkOrigin?.parentSessionId === sessionId
            ? { ...s.forkOrigin, parentSessionTitle: title }
            : s.forkOrigin
      }))
      emitAgentMutation({ kind: 'session-renamed', sessionId, title, name: trimmed })
      return true
    } catch (err) {
      console.error('[agentSessionStore] renameSession error:', err)
      return false
    }
  },

  setSessionPinned: async (sessionId: string, pinned: boolean) => {
    try {
      const res = await getAgentApi().agentSetSessionPinned(sessionId, pinned)
      if (!res.success) {
        console.error('[agentSessionStore] setSessionPinned error:', res.error)
        return false
      }
      set((s) => ({
        sessions: s.sessions.map((item) =>
          item.id === sessionId ? { ...item, pinned } : item
        )
      }))
      emitAgentMutation({ kind: 'session-pinned', sessionId, pinned })
      return true
    } catch (err) {
      console.error('[agentSessionStore] setSessionPinned error:', err)
      return false
    }
  },

  prompt: async (text: string, attachments?: string[]) => {
    const trimmed = text.trim()
    const state = get()
    const imageAttachments = state.imageAttachments
    if (!trimmed && imageAttachments.length === 0) return
    if (!hasSelectableModel(state)) {
      state.requestOpenModelPicker()
      void state.fetchSnapshot()
      return
    }
    const selectedModel = getSelectedProviderModel(state)
    if (imageAttachments.length > 0 && selectedModel && !modelSupportsImageInput(selectedModel)) {
      state.requestOpenModelPicker()
      return
    }
    const draftText = text
    const draftAttachments = get().attachments
    const draftReferencedConversations = get().referencedConversations
    let sessionId = get().currentSessionId
    const activeWorkspace = get().getWorkspacePath()
    const currentCwd = get().currentCwd

    // If workspace changed or no session exists, initiate session for active workspace
    if (!sessionId || (activeWorkspace && currentCwd && currentCwd !== activeWorkspace)) {
      sessionId = await get().createSession(activeWorkspace || undefined)
      if (!sessionId) return
    }

    // 附件按绝对路径去重（cwd 兜底工作区），避免同一文件经绝对/相对两种
    // 形态同时到达 agent。
    const cwd = get().currentCwd || activeWorkspace
    const attachList = dedupePathsByAbsolute(attachments || get().attachments, cwd)
    let fullPrompt = trimmed
    if (attachList.length > 0) {
      const pending = attachList.filter((p) => !isFileMentioned(fullPrompt, p, cwd))
      if (pending.length > 0) {
        const paths = pending.map((p) => `@${p}`).join(' ')
        fullPrompt = `${fullPrompt} ${paths}`
      }
    }

    // 运行中发送不再提前往 messages 塞乐观蓝气泡：排队气泡与主进程队列单一真相源
    // 保持一致，避免“上方胶囊 + 对话流蓝气泡”重复显示及撤回后幽灵气泡残留。
    const wasRunning = get().runningSessionIds.has(sessionId)
    const editorContext = resolveEditorContext(get(), cwd, fullPrompt, attachList)
    const promptReferencedConversations = mergeReferencedConversations(
      draftReferencedConversations,
      extractConversationReferencesFromText(fullPrompt).map((id) =>
        buildReferencedConversationMeta(id, get().sessions, draftReferencedConversations)
      )
    )
    const images = imageAttachments.map((img) => ({
      data: img.dataUrl.includes(',') ? img.dataUrl.split(',', 2)[1] : img.dataUrl,
      mimeType: img.mimeType
    }))

    if (wasRunning) {
      const optimisticId = `opt_q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const optimisticItem: AgentQueuedMessage & { id: string } = {
        id: optimisticId,
        text: fullPrompt,
        images: imageAttachments.length > 0
          ? imageAttachments.map((img) => ({ dataUrl: img.dataUrl, mimeType: img.mimeType }))
          : undefined
      }
      inFlightQueuedPromptCount.set(sessionId, (inFlightQueuedPromptCount.get(sessionId) ?? 0) + 1)
      set((s) => ({
        optimisticQueued: {
          ...s.optimisticQueued,
          [sessionId]: [...(s.optimisticQueued[sessionId] ?? []), optimisticItem]
        },
        composerInput: '',
        attachments: [],
        referencedConversations: [],
        imageAttachments: []
      }))

      const rollbackOptimisticToComposer = (): void => {
        set((s) => {
          const list = s.optimisticQueued[sessionId] ?? []
          const removed = list.some((item) => item.id === optimisticId)
          const filtered = list.filter((item) => item.id !== optimisticId)
          const nextOpt = { ...s.optimisticQueued }
          if (filtered.length > 0) nextOpt[sessionId] = filtered
          else delete nextOpt[sessionId]
          if (!removed || s.currentSessionId !== sessionId) {
            return { optimisticQueued: nextOpt }
          }
          const restoredImages = (optimisticItem.images ?? []).map((img) => ({
            dataUrl: img.dataUrl,
            mimeType: img.mimeType
          }))
          return {
            optimisticQueued: nextOpt,
            attachments: [...draftAttachments, ...s.attachments].filter(
              (path, index, list) =>
                list.findIndex((candidate) => normalizePath(candidate) === normalizePath(path)) === index
            ),
            referencedConversations: mergeReferencedConversations(
              promptReferencedConversations,
              s.referencedConversations
            ),
            ...(restoredImages.length > 0
              ? {
                  imageAttachments: [...restoredImages, ...s.imageAttachments].filter(
                    (image, index, list) =>
                      list.findIndex((candidate) => candidate.dataUrl === image.dataUrl) === index
                  )
                }
              : {}),
            ...(optimisticItem.text
              ? {
                  composerInput: s.composerInput
                    ? `${s.composerInput}\n\n${optimisticItem.text}`
                    : optimisticItem.text
                }
              : {})
          }
        })
      }

      try {
        const res = await getAgentApi().agentPrompt(
          sessionId,
          fullPrompt || ' ',
          attachList,
          'steer',
          images.length > 0 ? images : undefined,
          editorContext,
          promptReferencedConversations.length > 0 ? promptReferencedConversations : undefined
        )
        if (!res.success) {
          rollbackOptimisticToComposer()
          if (isNoAvailableModelError(res.error)) {
            get().requestOpenModelPicker()
            void get().fetchSnapshot()
          }
        }
      } catch {
        rollbackOptimisticToComposer()
      } finally {
        const rem = (inFlightQueuedPromptCount.get(sessionId) ?? 1) - 1
        if (rem <= 0) inFlightQueuedPromptCount.delete(sessionId)
        else inFlightQueuedPromptCount.set(sessionId, rem)
      }
      return
    }

    const imageParts: PiContentPart[] = imageAttachments.map((img) => ({
      type: 'image',
      data: img.dataUrl,
      mimeType: img.mimeType
    }))
    const userMsg: AgentMessage = {
      id: `msg_u_${Date.now()}`,
      role: 'user',
      content: [...imageParts, { type: 'text', text: fullPrompt }],
      status: 'complete',
      createdAt: Date.now(),
      timestamp: Date.now(),
      _awaitingEcho: true
    }

    const assistantMsg: AgentMessage = {
      id: `msg_a_${Date.now()}`,
      role: 'assistant',
      content: [],
      status: 'running',
      createdAt: Date.now()
    }

    set((s) => ({
      messages: [...s.messages, userMsg, assistantMsg],
      runningSessionIds: new Set(s.runningSessionIds).add(sessionId),
      isRunning: s.currentSessionId === sessionId ? true : s.isRunning,
      composerInput: '',
      attachments: [],
      referencedConversations: [],
      imageAttachments: []
    }))

    try {
      const res = await getAgentApi().agentPrompt(
        sessionId,
        fullPrompt || ' ',
        attachList,
        undefined,
        images.length > 0 ? images : undefined,
        editorContext,
        promptReferencedConversations.length > 0 ? promptReferencedConversations : undefined
      )
      if (!res.success) {
        if (isNoAvailableModelError(res.error)) {
          set((s) => ({
            runningSessionIds: (() => {
              const next = new Set(s.runningSessionIds)
              next.delete(sessionId)
              return next
            })(),
            isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
            messages: s.messages.filter((m) => m.id !== userMsg.id && m.id !== assistantMsg.id),
            composerInput: s.composerInput.trim()
              ? draftText
                ? `${draftText}\n\n${s.composerInput}`
                : s.composerInput
              : draftText,
            attachments: [...draftAttachments, ...s.attachments].filter(
              (path, index, list) =>
                list.findIndex((candidate) => normalizePath(candidate) === normalizePath(path)) === index
            ),
            referencedConversations: mergeReferencedConversations(
              promptReferencedConversations,
              s.referencedConversations
            ),
            imageAttachments: [...imageAttachments, ...s.imageAttachments].filter(
              (image, index, list) =>
                list.findIndex((candidate) => candidate.dataUrl === image.dataUrl) === index
            )
          }))
          get().requestOpenModelPicker()
          void get().fetchSnapshot()
          return
        }
        set((s) => ({
          runningSessionIds: (() => {
            const next = new Set(s.runningSessionIds)
            next.delete(sessionId)
            return next
          })(),
          isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id
              ? {
                  ...m,
                  status: 'error',
                  error: res.error || '执行出错',
                  content: [{ type: 'text', text: `错误: ${res.error || '执行失败'}` }]
                }
              : m.id === userMsg.id
                ? { ...m, status: 'error', error: res.error || '发送失败', _awaitingEcho: false }
                : m
          )
        }))
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err)
      set((s) => ({
        runningSessionIds: (() => {
          const next = new Set(s.runningSessionIds)
          next.delete(sessionId)
          return next
        })(),
        isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
        messages: s.messages.map((m) =>
          m.id === assistantMsg.id
            ? {
                ...m,
                status: 'error',
                error: errorMsg,
                content: [{ type: 'text', text: `异常: ${errorMsg}` }]
              }
            : m.id === userMsg.id
              ? { ...m, status: 'error', error: errorMsg, _awaitingEcho: false }
              : m
        )
      }))
    }
  },

  continueTask: async () => {
    const state = get()
    const sessionId = state.currentSessionId
    if (!sessionId || state.isRunning || state.isCompacting) return
    if (!hasSelectableModel(state)) {
      state.requestOpenModelPicker()
      void state.fetchSnapshot()
      return
    }
    const cwd = state.currentCwd || state.getWorkspacePath()
    const editorContext = resolveEditorContext(state, cwd)

    set((s) => {
      const next = new Set(s.runningSessionIds)
      next.add(sessionId)
      const retrying = { ...s.retryingBySession }
      delete retrying[sessionId]
      return {
        runningSessionIds: next,
        isRunning: s.currentSessionId === sessionId ? true : s.isRunning,
        retryingBySession: retrying,
        sessions: s.sessions.map((item) =>
          item.id === sessionId ? { ...item, isRunning: true } : item
        )
      }
    })

    const rollback = (errorText?: string): void => {
      const readable = errorText ? describeAgentError(errorText) : ''
      set((s) => {
        const next = new Set(s.runningSessionIds)
        next.delete(sessionId)
        const msgs =
          s.currentSessionId === sessionId && readable
            ? finalizeActiveAssistant(
                s.messages,
                (m) => ({ ...m, status: 'error' as const, error: readable }),
                readable
              )
            : s.messages
        return {
          runningSessionIds: next,
          isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
          sessions: s.sessions.map((item) =>
            item.id === sessionId ? { ...item, isRunning: false } : item
          ),
          messages: msgs
        }
      })
    }

    try {
      const res = await getAgentApi().agentContinue(sessionId, editorContext)
      if (!res.success) {
        if (isNoAvailableModelError(res.error)) {
          rollback()
          get().requestOpenModelPicker()
          void get().fetchSnapshot()
        } else {
          rollback(res.error || '继续任务失败')
        }
      }
    } catch (err) {
      rollback(err instanceof Error ? err.message : String(err))
    }
  },

  abort: async () => {
    const sessionId = get().currentSessionId
    if (!sessionId) return
    try {
      await getAgentApi().agentAbort(sessionId)
      set((s) => {
        const retrying = { ...s.retryingBySession }
        delete retrying[sessionId]
        return {
          runningSessionIds: (() => {
            const next = new Set(s.runningSessionIds)
            next.delete(sessionId)
            return next
          })(),
          isRunning: s.currentSessionId === sessionId ? false : s.isRunning,
          retryingBySession: retrying,
          pendingApprovals: [],
          messages: finalizeActiveAssistant(s.messages, (m) => ({ ...m, status: 'aborted' as const }))
        }
      })
      // 主进程 cancelPendingApprovalsForSession 不产生推送：广播让其他实例
      // 同步清掉同一批审批卡，否则对侧栏残留点击无效的幽灵审批。
      useGlobalPendingApprovalsStore.getState().settle({ sessionId })
      emitAgentMutation({ kind: 'approvals-cancelled', sessionId })
    } catch (err) {
      console.warn('[agentSessionStore] abort error:', err)
    }
  },

  abortForClose: async () => {
    const state = get()
    const targets = new Set(state.runningSessionIds)
    if (state.currentSessionId) targets.add(state.currentSessionId)
    // 待审批可能归属 Worker 子会话：中断父会话才能连同审批链一起收口。
    for (const request of state.pendingApprovals) {
      targets.add((request as unknown as { parentSessionId?: string }).parentSessionId ?? request.sessionId)
    }
    if (targets.size === 0) return
    const api = getAgentApi()
    await Promise.all(
      [...targets].map(async (sessionId) => {
        try {
          await api.agentAbort(sessionId)
        } catch (err) {
          console.warn('[agentSessionStore] abortForClose error:', err)
        }
        useGlobalPendingApprovalsStore.getState().settle({ sessionId })
        emitAgentMutation({ kind: 'approvals-cancelled', sessionId })
      })
    )
  },

  requestOpenModelPicker: () => {
    set((s) => ({ modelPickerOpenRequest: s.modelPickerOpenRequest + 1 }))
  },

  clearModelSwitchNotice: () => {
    set({ modelSwitchNotice: null })
  },
  showModelFallbackNotice: (fallback) => {
    if (!fallback) return
    const nextNoticeId = ++modelSwitchNoticeSeq
    set({
      modelSwitchNotice: {
        text: `${fallback.fromModelName} 已不可用，已切换到 ${fallback.toModelName}`,
        id: nextNoticeId
      }
    })
    setTimeout(() => {
      if (get().modelSwitchNotice?.id === nextNoticeId) {
        set({ modelSwitchNotice: null })
      }
    }, 4500)
  },
  cancelQueuedMessage: async (kind, index) => {
    const sessionId = get().currentSessionId
    if (!sessionId) return
    try {
      const res = await getAgentApi().agentCancelQueued(sessionId, kind, index)
      if (!res.success || !res.data?.cancelled) return
      const cancelledText = res.data.text ?? ''
      const recoveredImages = toQueuedImages(res.data.images) ?? []
      if (!cancelledText && recoveredImages.length === 0) return
      set((s) => {
        if (s.currentSessionId !== sessionId) return s
        const nextInput = cancelledText
          ? (s.composerInput ? `${s.composerInput}\n\n${cancelledText}` : cancelledText)
          : s.composerInput
        return {
          ...(recoveredImages.length > 0
            ? { imageAttachments: [...s.imageAttachments, ...recoveredImages] }
            : {}),
          ...(cancelledText
            ? {
                composerInput: nextInput,
                referencedConversations: reconcileReferencedConversations(
                  nextInput,
                  s.referencedConversations,
                  s.sessions
                )
              }
            : {})
        }
      })
    } catch (err) {
      console.warn('[agentSessionStore] cancelQueuedMessage error:', err)
    }
  },

  /**
   * Rewind the conversation by one step: the leaf moves to the parent of the
   * most recent user message, that prompt text goes back into the composer,
   * and the local timeline is trimmed so the abandoned branch is no longer
   * shown. When the abandoned turn produced file changes, the caller passes
   * `revertFiles: true` to roll them back through the same validated revert
   * path as the changed-files card; a failed revert aborts the whole rewind
   * so conversation and file state never disagree about what happened.
   */
  rewindLastUserMessage: async (options?: { revertFiles?: boolean }) => {
    const sessionId = get().currentSessionId
    if (!sessionId || get().runningSessionIds.has(sessionId)) {
      return { ok: false, error: '任务正在运行，无法撤回' }
    }
    try {
      const res = await getAgentApi().agentRewind(sessionId, undefined, options?.revertFiles)
      if (!res.success || !res.data) {
        console.warn('[agentSessionStore] rewind failed:', res.error)
        return { ok: false, error: res.error || '撤回失败' }
      }
      const editorText = res.data.editorText ?? ''
      // 撤回消息携带的图片附件随文本一并交还输入框，
      // 与 cancelQueuedMessage 的恢复语义保持一致。
      const recoveredImages = toQueuedImages(res.data.images) ?? []
      // Trim the local timeline back to just before the last user message so
      // the abandoned branch (user prompt + assistant reply + tool calls) is
      // no longer rendered. The entries stay in the session file.
      set((s) => {
        const msgs = [...s.messages]
        let cut = -1
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === 'user') {
            cut = i
            break
          }
        }
        const nextMessages = cut >= 0 ? msgs.slice(0, cut) : msgs
        const remainingRenderable = nextMessages.filter(
          (m) => m.role === 'user' || m.role === 'assistant'
        ).length
        const nextForkOrigin =
          s.forkOrigin && s.forkOrigin.inheritedMessageCount !== undefined
            ? {
                ...s.forkOrigin,
                inheritedMessageCount: Math.min(s.forkOrigin.inheritedMessageCount, remainingRenderable)
              }
            : s.forkOrigin
        return {
          messages: nextMessages,
          forkOrigin: nextForkOrigin,
          composerInput: editorText,
          referencedConversations: reconcileReferencedConversations(editorText, [], s.sessions),
          ...(recoveredImages.length > 0
            ? { imageAttachments: [...s.imageAttachments, ...recoveredImages] }
            : {}),
          pendingApprovals: []
        }
      })
      void get().fetchSessionStatus(sessionId)
      void get().fetchFileChanges(sessionId)
      return { ok: true }
    } catch (err) {
      console.warn('[agentSessionStore] rewind error:', err)
      return { ok: false, error: err instanceof Error ? err.message : '撤回失败' }
    }
  },

  /**
   * Fork the current session at its latest position: the full conversation
   * (including the selected turn's assistant reply) is copied into a new
   * session file, the UI switches to it, and the original stays in history.
   */
  forkSession: async () => {
    const sessionId = get().currentSessionId
    if (!sessionId || get().runningSessionIds.has(sessionId)) return false
    try {
      const res = await getAgentApi().agentForkSession(sessionId)
      if (!res.success || !res.data) {
        console.warn('[agentSessionStore] fork failed:', res.error)
        return false
      }
      const ok = await get().resumeSession(res.data.sessionId)
      if (!ok) return false
      if (res.data.forkOrigin) {
        set({ forkOrigin: res.data.forkOrigin })
      }
      void get().fetchSessions()
      emitAgentMutation({ kind: 'sessions-changed' })
      return true
    } catch (err) {
      console.warn('[agentSessionStore] fork error:', err)
      return false
    }
  },

  copyText: async (text: string) => {
    if (!text) return false
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch (err) {
      console.warn('[agentSessionStore] copy failed:', err)
      return false
    }
  },

  resolveApproval: async (requestId, decision, pattern) => {
    try {
      await getAgentApi().agentResolveApproval(requestId, decision, pattern)
      const resolved = get().pendingApprovals.find((r) => r.requestId === requestId)
      set((s) => ({
        pendingApprovals: s.pendingApprovals.filter((r) => r.requestId !== requestId)
      }))
      useGlobalPendingApprovalsStore.getState().settle({ requestId })
      emitAgentMutation({ kind: 'approval-resolved', requestId, sessionId: resolved?.sessionId })
    } catch (err) {
      console.error('[agentSessionStore] resolveApproval error:', err)
    }
  },

  fetchProviders: async () => {
    try {
      const api = getAgentApi()
      const [provRes, activeRes] = await Promise.all([
        api.agentListProviders(),
        api.agentGetActiveModel()
      ])
      if (provRes.success && provRes.data) {
        set({ providers: provRes.data })
      }
      if (activeRes.success && activeRes.data) {
        set({
          activeModel: activeRes.data.modelId,
          activeProvider: activeRes.data.providerId
        })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchProviders error:', err)
    }
  },

  fetchSkills: async (cwd, force = false) => {
    const key = normalizeWorkspaceKey(cwd)
    if (!force) {
      if (skillsFetchInFlight?.key === key) {
        return skillsFetchInFlight.promise
      }
      if (lastSkillsKey === key) {
        return
      }
    }
    const promise = (async () => {
      try {
        const res = await getAgentApi().agentListSkills(cwd)
        if (res.success && res.data) {
          lastSkillsKey = key
          set({ skills: res.data })
        }
      } catch (err) {
        console.warn('[agentSessionStore] fetchSkills error:', err)
      } finally {
        if (skillsFetchInFlight?.key === key) {
          skillsFetchInFlight = null
        }
      }
    })()
    skillsFetchInFlight = { key, promise }
    return promise
  },

  setCredential: async (providerId, cred) => {
    try {
      const res = await getAgentApi().agentSetCredential(providerId, cred)
      if (res.success) {
        await get().fetchProviders()
        void get().fetchSnapshot()
        emitAgentMutation({ kind: 'providers-changed' })
        return { ok: true }
      }
      return { ok: false, error: res.error || '保存 API Key 失败' }
    } catch (err) {
      console.error('[agentSessionStore] setCredential error:', err)
      return { ok: false, error: err instanceof Error ? err.message : '保存 API Key 失败' }
    }
  },

  deleteCredential: async (providerId) => {
    try {
      const res = await getAgentApi().agentDeleteCredential(providerId)
      if (res.success) {
        await get().fetchProviders()
        void get().fetchSnapshot()
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] deleteCredential error:', err)
    }
    return false
  },

  setModel: async (model, provider) => {
    const sessionId = get().currentSessionId || ''
    try {
      const res = await getAgentApi().agentSetModel(sessionId, model, provider, instanceKey)
      if (res.success) {
        const appliedTiming = res.data?.appliedTiming
        const targetProvider = provider || get().activeProvider
        const providers = get().snapshot?.providers ?? []
        const foundModel = providers
          .find((p) => p.id === targetProvider)
          ?.models.find((m) => m.id === model)
        const modelLabel = foundModel?.name || model

        let noticeText: string | null = null
        if (appliedTiming === 'next_message') {
          noticeText = `已切换至 ${modelLabel}，将在下一条消息生效`
        }
        const nextNoticeId = noticeText ? ++modelSwitchNoticeSeq : 0

        set({
          activeModel: model,
          activeProvider: targetProvider,
          modelSwitchNotice: noticeText ? { text: noticeText, id: nextNoticeId } : null
        })
        if (noticeText) {
          setTimeout(() => {
            if (get().modelSwitchNotice?.id === nextNoticeId) {
              set({ modelSwitchNotice: null })
            }
          }, 4500)
        }
        void get().fetchSnapshot()
        void get().fetchSessionStatus()
        return { ok: true }
      }
      return { ok: false, error: res.error || '切换模型失败' }
    } catch (err) {
      console.error('[agentSessionStore] setModel error:', err)
      return { ok: false, error: err instanceof Error ? err.message : '切换模型失败' }
    }
  },

  fetchSnapshot: async (sessionId) => {
    const hasSnapshot = Boolean(get().snapshot && get().snapshot!.providers.length > 0)
    if (!hasSnapshot) {
      set({ snapshotLoading: true })
    }
    const requestedSessionId = sessionId ?? get().currentSessionId ?? ''
    try {
      const res = await getAgentApi().agentGetRuntimeSnapshot(requestedSessionId, instanceKey)
      if (res.success && res.data) {
        const snapshotData = res.data
        set((s) => {
          const activeSessionId = s.currentSessionId ?? ''
          const sameSession = activeSessionId === requestedSessionId
          return {
            snapshot: sameSession
              ? sanitizeSnapshotForSession(snapshotData, s.currentSessionId)
              : { ...snapshotData, context: null, stats: null },
            ...(sameSession
              ? {
                  activeModel: snapshotData.active.modelId,
                  activeProvider: snapshotData.active.providerId,
                  ...(s.currentSessionId && s.sessionStatus
                    ? { sessionStatus: { ...s.sessionStatus, active: snapshotData.active } }
                    : {})
                }
              : {}),
            ...(s.snapshotLoading ? { snapshotLoading: false } : {})
          }
        })
        if ((get().currentSessionId ?? '') === requestedSessionId && snapshotData.modelFallback) {
          get().showModelFallbackNotice(snapshotData.modelFallback)
        }
      } else if (get().snapshotLoading) {
        set({ snapshotLoading: false })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchSnapshot error:', err)
      if (get().snapshotLoading) {
        set({ snapshotLoading: false })
      }
    }
  },

  fetchSessionStatus: async (sessionId) => {
    const requestedSessionId = sessionId ?? get().currentSessionId
    if (!requestedSessionId) {
      set({ sessionStatus: null })
      return
    }
    try {
      const res = await getAgentApi().agentGetSessionStatus(requestedSessionId, instanceKey)
      if (res.success && get().currentSessionId === requestedSessionId) {
        const status = res.data ?? null
        set({
          sessionStatus: status,
          isCompacting: status?.compaction?.isCompacting ?? false,
          ...(status?.active
            ? {
                activeModel: status.active.modelId,
                activeProvider: status.active.providerId
              }
            : {})
        })
        if (res.data?.modelFallback) get().showModelFallbackNotice(res.data.modelFallback)
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchSessionStatus error:', err)
    }
  },

  setThinkingLevel: async (level) => {
    const sessionId = get().currentSessionId ?? ''
    try {
      const res = await getAgentApi().agentSetThinkingLevel(sessionId, level, instanceKey)
      if (res.success && res.data) {
        set((s) => ({
          sessionStatus:
            s.currentSessionId === (sessionId || null) && s.sessionStatus
              ? { ...s.sessionStatus, active: res.data as AgentActiveModel }
              : s.sessionStatus
        }))
        void get().fetchSnapshot()
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setThinkingLevel error:', err)
    }
    return false
  },

  compact: async (instructions) => {
    const sessionId = get().currentSessionId
    if (!sessionId) return false
    if (!hasSelectableModel(get())) {
      get().requestOpenModelPicker()
      void get().fetchSnapshot()
      return false
    }
    try {
      const res = await getAgentApi().agentCompact(sessionId, instructions)
      if (res.success) {
        void get().fetchSessionStatus(sessionId)
        return true
      }
      if (isNoAvailableModelError(res.error)) {
        get().requestOpenModelPicker()
        void get().fetchSnapshot()
      }
    } catch (err) {
      console.error('[agentSessionStore] compact error:', err)
    }
    return false
  },

  setAutoCompaction: async (enabled) => {
    const sessionId = get().currentSessionId
    if (!sessionId) return false
    try {
      const res = await getAgentApi().agentSetAutoCompaction(sessionId, enabled)
      if (res.success) {
        if (res.data) {
          set({
            sessionStatus: res.data,
            activeModel: res.data.active.modelId,
            activeProvider: res.data.active.providerId
          })
        }
        else void get().fetchSessionStatus(sessionId)
        if (res.data?.modelFallback) get().showModelFallbackNotice(res.data.modelFallback)
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setAutoCompaction error:', err)
    }
    return false
  },

  loginProvider: async (providerId, type) => {
    try {
      const res = await getAgentApi().agentLoginProvider(providerId, type)
      if (res.success && res.data) {
        set((s) => ({ authOperations: { ...s.authOperations, [res.data!.id]: res.data! } }))
        return res.data
      }
      if (res.error) {
        const failed: AgentAuthOperation = {
          id: `error:${providerId}`,
          providerId,
          providerName: providerId,
          type,
          status: 'error',
          events: [],
          error: res.error
        }
        set((s) => ({ authOperations: { ...s.authOperations, [failed.id]: failed } }))
        return failed
      }
    } catch (err) {
      console.error('[agentSessionStore] loginProvider error:', err)
    }
    return null
  },

  respondProviderAuth: async (operationId, value) => {
    try {
      const res = await getAgentApi().agentRespondProviderAuth(operationId, value)
      if (res.success && res.data) {
        set((s) => ({ authOperations: { ...s.authOperations, [res.data!.id]: res.data! } }))
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] respondProviderAuth error:', err)
    }
    return false
  },

  cancelProviderAuth: async (operationId) => {
    try {
      const res = await getAgentApi().agentCancelProviderAuth(operationId)
      if (res.success && res.data) {
        set((s) => ({ authOperations: { ...s.authOperations, [res.data!.id]: res.data! } }))
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] cancelProviderAuth error:', err)
    }
    return false
  },

  logoutProvider: async (providerId) => {
    try {
      const res = await getAgentApi().agentLogoutProvider(providerId)
      if (res.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        void get().fetchSnapshot()
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] logoutProvider error:', err)
    }
    return false
  },

  refreshProviderModels: async (providerId) => {
    try {
      const res = await getAgentApi().agentRefreshProviderModels(providerId)
      if (res.success && res.data) {
        // 目录刷新返回的是被动快照（active 为空），不能整份覆盖，否则会清掉
        // 当前会话的 active 模型；只更新目录相关字段，active 由后续快照补齐。
        const catalog = res.data
        set((s) =>
          s.snapshot
            ? {
                snapshot: {
                  ...s.snapshot,
                  providers: catalog.providers,
                  favorites: catalog.favorites,
                  recent: catalog.recent
                }
              }
            : s
        )
        void get().fetchSnapshot()
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] refreshProviderModels error:', err)
    }
    return false
  },

  ensureProviderModelsFresh: async (providerId) => {
    try {
      const res = await getAgentApi().agentRefreshProviderModels(providerId, { mode: 'stale' })
      return Boolean(res.success)
    } catch {
      return false
    }
  },

  setProviderBaseUrl: async (providerId, baseUrl) => {
    try {
      const res = await getAgentApi().agentSetProviderBaseUrl?.(providerId, baseUrl)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setProviderBaseUrl error:', err)
    }
    return false
  },

  setProviderDisabled: async (providerId, disabled) => {
    try {
      const res = await getAgentApi().agentSetProviderDisabled?.(providerId, disabled)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        void get().fetchSnapshot()
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setProviderDisabled error:', err)
    }
    return false
  },

  setModelFavorite: async (providerId, modelId, favored) => {
    try {
      const res = await getAgentApi().agentSetModelFavorite?.(providerId, modelId, favored)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setModelFavorite error:', err)
    }
    return false
  },

  removeRecentModels: async (items) => {
    try {
      const res = await getAgentApi().agentRemoveRecentModels?.(items)
      if (res?.success && res.data) {
        const snapshot = res.data
        set((s) => ({ snapshot: sanitizeSnapshotForSession(snapshot, s.currentSessionId) }))
        emitAgentMutation({ kind: 'providers-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] removeRecentModels error:', err)
    }
    return false
  },

  fetchProviderQuotas: async (force = false) => {
    set({ quotasLoading: true })
    try {
      const res = await getAgentApi().agentGetProviderQuotas?.({ force })
      if (res?.success && res.data) {
        const nextQuotas = res.data
        if (!isQuotaMapEqual(get().providerQuotas, nextQuotas)) {
          set({ providerQuotas: nextQuotas })
        }
      }
    } catch (err) {
      console.error('[agentSessionStore] fetchProviderQuotas error:', err)
    } finally {
      set({ quotasLoading: false })
    }
  },

  refreshProviderQuota: async (providerId) => {
    try {
      const res = await getAgentApi().agentRefreshProviderQuota?.(providerId)
      if (res?.success && res.data) {
        set((s) => ({
          providerQuotas: { ...s.providerQuotas, [providerId]: res.data! }
        }))
      }
    } catch (err) {
      console.error('[agentSessionStore] refreshProviderQuota error:', err)
    }
  },

  fetchModelConnectivity: async () => {
    try {
      const res = await getAgentApi().agentGetModelConnectivity?.()
      if (res?.success && res.data) {
        set({
          modelConnectivity: res.data.results ?? {},
          connectivityRun: res.data.activeRun ?? null
        })
      }
    } catch (err) {
      console.error('[agentSessionStore] fetchModelConnectivity error:', err)
    }
  },

  testModelConnectivity: async (targets) => {
    try {
      const res = await getAgentApi().agentTestModelConnectivity?.(targets)
      if (res?.success && res.data) {
        if (targets.length > 1 && res.data.running) {
          set({ connectivityRun: res.data })
        }
        return res.data
      }
    } catch (err) {
      console.error('[agentSessionStore] testModelConnectivity error:', err)
    }
    return null
  },

  cancelModelConnectivity: async (runId) => {
    try {
      await getAgentApi().agentCancelModelConnectivity?.(runId)
    } catch (err) {
      console.error('[agentSessionStore] cancelModelConnectivity error:', err)
    }
  },

  clearModelConnectivity: async (providerId) => {
    try {
      await getAgentApi().agentClearModelConnectivity?.(providerId)
    } catch (err) {
      console.error('[agentSessionStore] clearModelConnectivity error:', err)
    }
  },

  openAgentSettings: () => {
    useAgentSettingsDialogStore.getState().open()
  },

  fetchConfig: async () => {
    try {
      const res = await getAgentApi().agentGetConfig()
      if (res.success && res.data) {
        set({ agentConfig: res.data })
      }
    } catch (err) {
      console.warn('[agentSessionStore] fetchConfig error:', err)
    }
  },

  setSkillDirs: async (dirs) => {
    try {
      const res = await getAgentApi().agentSetSkillDirs(dirs)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) void get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setSkillDirs error:', err)
    }
    return false
  },

  addAllowlist: async (tool, pattern) => {
    try {
      const res = await getAgentApi().agentAllowlistAdd(tool, pattern)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) void get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] addAllowlist error:', err)
    }
    return false
  },

  setSkillEnabled: async (name, enabled) => {
    try {
      const res = await getAgentApi().agentSetSkillEnabled(name, enabled)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) await get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] setSkillEnabled error:', err)
    }
    return false
  },

  removeAllowlist: async (id) => {
    try {
      const res = await getAgentApi().agentAllowlistRemove(id)
      if (res.success) {
        lastSkillsKey = undefined
        await get().fetchConfig()
        const ws = get().getWorkspacePath()
        if (ws) void get().fetchSkills(ws, true)
        emitAgentMutation({ kind: 'config-changed' })
        return true
      }
    } catch (err) {
      console.error('[agentSessionStore] removeAllowlist error:', err)
    }
    return false
  },

  handleAgentEvent: createAgentEventHandler(set, get, pendingDrainedDeliveries, inFlightQueuedPromptCount),

  // ---- Worker（子 Agent）动作实现 ----

  handleWorkerChanged: (payload) => {
    // 归属在 dispatcher 已按 parentSessionId 路由；这里只做记录合并。
    const worker = payload.worker
    if (!worker || !worker.id) return
    // 二次归属校验：dispatcher 路由失败时会退化为"广播到全部实例"
    // （routeSessionStores 找不到归属实例时的兜底），此时本实例可能持有
    // 另一个会话的 currentSessionId——直接合并会把他人 Worker 写进本会话切片。
    // 严格相等：草稿态（currentSessionId 为 null）不接受任何 Worker 记录，
    // 否则上一个会话的后台 Worker 会随广播重新写回刚清空的切片。
    const currentSessionId = get().currentSessionId
    if (payload.parentSessionId !== currentSessionId) return
    set((s) => {
      if (payload.kind === 'removed') {
        if (!(worker.id in s.workers)) return s
        const next = { ...s.workers }
        delete next[worker.id]
        const events = { ...s.workerLiveEvents }
        delete events[worker.id]
        return { workers: next, workerLiveEvents: events }
      }
      return { workers: { ...s.workers, [worker.id]: worker } }
    })
    // 终态幽灵审批兜底清理：用户主动停止以外的终局路径（error/turn 耗尽/系统 abort）
    // 服务端解挂审批同样无推送——借 worker-changed 终态广播收敛本地副本。
    // 与用户停止路径（abortWorker 内的即时清理+跨实例广播）互补：这里是
    // 广播驱动的兜底，自然覆盖所有实例，无需重复 emit。
    const terminal = !isWorkerActive(worker)
    if (terminal && payload.kind !== 'removed') {
      useGlobalPendingApprovalsStore.getState().settle({ workerId: worker.id })
      set((s) => {
        const next = s.pendingApprovals.filter((r) => r.workerId !== worker.id)
        return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
      })
    }
  },

  handleWorkerEvent: (workerId, event) => {
    // 事件镜像缓冲：供 TranscriptDrawer 实时渲染。运行在父会话名下的
    // worker 事件不影响父会话自身消息流，故在 dispatcher 处分流到这里。
    // 归属校验：dispatcher 路由失败时会广播到全部实例，事件携带的 workerMeta
    // 是唯一权威归属；与他会话不符的事件直接丢弃，避免缓冲里混入他人 Worker 过程。
    const currentSessionId = get().currentSessionId
    const parentSessionId = event.workerMeta?.parentSessionId
    if (currentSessionId === null) return
    if (parentSessionId && parentSessionId !== currentSessionId) return
    // 归属不明的兜底：只缓冲本会话切片里已登记的 Worker 事件。缓冲仅用于触发
    // transcript 重取（打开抽屉时本就全量拉取），丢弃未知 Worker 的早期事件无副作用。
    if (!(workerId in get().workers)) return
    // 缓冲 cap 防长会话内存膨胀——超出后丢弃中段（保留头尾，UI 可重新拉全量）。
    const CAP = 500
    set((s) => {
      const prev = s.workerLiveEvents[workerId]
      const next = prev ? [...prev, event] : [event]
      const trimmed =
        next.length > CAP
          ? [...next.slice(0, 50), ...next.slice(-(CAP - 50))]
          : next
      return { workerLiveEvents: { ...s.workerLiveEvents, [workerId]: trimmed } }
    })
  },

  fetchWorkers: async (sessionId) => {
    const targetId = sessionId ?? get().currentSessionId
    if (!targetId) return
    const api = getAgentApi() as unknown as {
      agentWorkerList?: (sid: string) => Promise<{ success: boolean; data?: WorkerRecord[]; error?: string }>
    }
    if (typeof api.agentWorkerList !== 'function') return
    try {
      const res = await api.agentWorkerList(targetId)
      // 会话守卫：异步返回期间用户可能已切换会话，迟到结果不得覆盖新会话状态。
      if (get().currentSessionId !== targetId) return
      if (!res.success || !res.data) return
      const byId: Record<string, WorkerRecord> = {}
      for (const rec of res.data) {
        if (rec && rec.id) byId[rec.id] = rec
      }
      set({ workers: byId })
    } catch {
      // 内核未接线（'worker service not wired'）等失败静默——worker 是增强能力，
      // 不应因缺少内核而干扰父会话正常使用。
    }
  },

  steerWorker: async (workerId, message) => {
    const api = getAgentApi() as unknown as {
      agentWorkerSteer?: (id: string, msg: string) => Promise<{ success: boolean; error?: string }>
    }
    if (typeof api.agentWorkerSteer !== 'function') return false
    try {
      const res = await api.agentWorkerSteer(workerId, message)
      return res.success === true
    } catch {
      return false
    }
  },

  abortWorker: async (workerId) => {
    const api = getAgentApi() as unknown as {
      agentWorkerAbort?: (id: string) => Promise<{ success: boolean; error?: string }>
    }
    if (typeof api.agentWorkerAbort !== 'function') return false
    try {
      const res = await api.agentWorkerAbort(workerId)
      if (res.success === true) {
        // 服务端 cancelPendingApprovalsForWorker 解挂无推送：本地按 workerId
        // 归因清掉该 worker 的幽灵审批卡（主流与抽屉镜像同源驱动，双边同步消失）。
        // 与 abort 的 approvals-cancelled 同模式，跨实例广播防对侧栏残留死卡。
        set((s) => {
          const next = s.pendingApprovals.filter((r) => r.workerId !== workerId)
          return next.length === s.pendingApprovals.length ? s : { pendingApprovals: next }
        })
        useGlobalPendingApprovalsStore.getState().settle({ workerId })
        emitAgentMutation({ kind: 'approvals-cancelled', workerId })
      }
      return res.success === true
    } catch {
      return false
    }
  },

  resumeWorker: async (workerId, prompt) => {
    const api = getAgentApi() as unknown as {
      agentWorkerResume?: (id: string, p: string) => Promise<{ success: boolean; error?: string }>
    }
    if (typeof api.agentWorkerResume !== 'function') return false
    try {
      const res = await api.agentWorkerResume(workerId, prompt)
      return res.success === true
    } catch {
      return false
    }
  },

  fetchWorkerTranscript: async (workerId) => {
    const api = getAgentApi() as unknown as {
      agentWorkerTranscript?: (id: string) => Promise<{ success: boolean; data?: unknown[]; error?: string }>
    }
    if (typeof api.agentWorkerTranscript !== 'function') return null
    try {
      const res = await api.agentWorkerTranscript(workerId)
      return res.success && res.data ? res.data : null
    } catch {
      return null
    }
  },

  workerDrawerId: null,
  openWorkerDrawer: (workerId) => {
    set({ workerDrawerId: workerId })
  },
  closeWorkerDrawer: () => {
    set({ workerDrawerId: null })
  },

  handleApprovalRequest: (request) => {
    set((s) => ({ pendingApprovals: upsertApprovalRequest(s.pendingApprovals, request) }))
  },

  handleWorkspaceLease: (payload) => {
    set((s) => {
      // acquired/agent_end 语义下清理排队提示；waiting 覆盖为最新状态。
      const next = { ...s.workspaceLeases }
      if (payload.status === 'waiting') {
        next[payload.sessionId] = payload
      } else {
        delete next[payload.sessionId]
      }
      return { workspaceLeases: next }
    })
  }
  }))
}

// ---------------------------------------------------------------------------
// 系统通知点击深链：agent:open-session → 在正确的宿主面板里打开对应会话。
// 模块级常驻监听（不依赖任何实例挂载）——用户可能在应用刚启动、
// 侧边栏从未打开过时点击通知。
// ---------------------------------------------------------------------------

/** 从实例缓存或后端列表解析会话 cwd（跨工作区恢复裁决需要）。 */
async function resolveSessionCwd(sessionId: string): Promise<string | null> {
  for (const store of registeredAgentSessionStores()) {
    const hit = store.getState().sessions.find((item) => item.id === sessionId)
    if (hit?.cwd) return hit.cwd
  }
  try {
    const res = await getAgentApi().agentListSessions()
    if (res.success && res.data) {
      return res.data.find((item) => item.id === sessionId)?.cwd ?? null
    }
  } catch {
    // best-effort
  }
  return null
}

/**
 * 自由工作台路由：在 agent 面板中打开会话。
 * 优先复用归属/同 vault 面板，其次任意 agent 面板（必要时重绑 vault），
 * 最后新建面板。跨工作区会话直接恢复——自由面板的文档感知有跨区隔离兜底，
 * 会话归属 cwd 才是工作现场的决定因素。
 */
async function openSessionInFreeHost(sessionId: string, cwd: string | null): Promise<boolean> {
  const free = useFreeWorkbenchStore.getState()
  const ownerKey = sessionOwnerKey(sessionId)
  const agentPanes = Object.values(free.panes).filter((pane) => pane.type === 'agent')
  let pane =
    agentPanes.find(candidate => candidate.sessionId === sessionId) ??
    (ownerKey && free.panes[ownerKey]?.type === 'agent' ? free.panes[ownerKey] : undefined) ??
    agentPanes.find((candidate) => cwd && candidate.vaultPath && normalizePath(candidate.vaultPath) === normalizePath(cwd)) ??
    agentPanes[0]
  if (!pane) {
    free.addPane('agent')
    const after = useFreeWorkbenchStore.getState()
    pane = Object.values(after.panes).filter((candidate) => candidate.type === 'agent').slice(-1)[0]
    if (!pane) return false
  }
  if (free.maximizedPaneId && free.maximizedPaneId !== pane.id) free.toggleMaximize(free.maximizedPaneId)
  free.setFocusedPane(pane.id)
  const store = getAgentSessionStore(pane.id as AgentInstanceKey, {
    boundWorkspacePath: pane.vaultPath ?? cwd ?? null,
    pinSessions: true
  })
  // A pane already displaying this exact session is ready; don't reload its
  // live token stream. Otherwise restore first, and bind its actual returned cwd.
  const ok = store.getState().currentSessionId === sessionId || await store.getState().resumeSession(sessionId)
  if (!ok) return false
  const actualCwd = store.getState().currentCwd || cwd
  if (actualCwd && (!pane.vaultPath || normalizePath(pane.vaultPath) !== normalizePath(actualCwd))) {
    store.getState().setBoundWorkspacePath(actualCwd)
    useFreeWorkbenchStore.getState().updateAgentPane(pane.id, { vaultPath: actualCwd, sessionId })
  }
  return true
}

/**
 * legacy 知识库侧边栏路由：面板路由矩阵揭示 agent 面板后恢复会话。
 * 跨工作区会话复用历史弹窗的恢复序列（切工作区 → resume），
 * 用户取消切换时尊重其选择（不打开），目录失效降级只读回看。
 */
async function openSessionInLegacyHost(sessionId: string, cwd: string | null): Promise<boolean> {
  const workbench = useWorkbenchStore.getState()
  const panelId = workbench.routeKbPanel('agent')
  if (!panelId) return false
  const panel = useWorkbenchStore.getState().kbPanels[panelId]
  if (!panel) return false
  const instanceKey = (panel.agentSessionKey ?? `kb-panel-${panel.id}`) as AgentInstanceKey
  const store = getAgentSessionStore(instanceKey)
  const state = store.getState()
  const workspacePath = state.workspaceExplicitlyBound
    ? state.boundWorkspacePath
    : useWorkbenchStore.getState().workspacePath
  // 同工作区（或查不到 cwd 的退化场景）直接恢复。
  if (!cwd || normalizePath(cwd) === normalizePath(workspacePath)) {
    return state.resumeSession(sessionId)
  }
  // 跨工作区：先切换工作台到会话工作区，再恢复。
  state.setResumeAfterSwitchCwd(cwd)
  const result = await useWorkbenchStore.getState().setWorkspaceFolder(cwd)
  if (result === 'switched') {
    state.setForeignReview(false)
    return state.resumeSession(sessionId)
  }
  state.setResumeAfterSwitchCwd(null)
  // 用户因未保存编辑取消切换：尊重其选择，不打开（蓝点保留，可稍后自行查看）。
  if (result === 'cancelled') return false
  // 目录失效：只读回看，不切工作区。
  state.setForeignReview(true)
  return state.resumeSession(sessionId)
}

export async function openAgentTaskSession(sessionId: string, knownCwd?: string): Promise<void> {
  if (!sessionId) return
  // 已有实例正在展示该会话（可能在被遮挡的面板里）：经宿主路由揭示即可，
  // 恢复幂等——resumeSession 会把最新消息与工作区状态重新拉齐。
  const cwd = knownCwd || await resolveSessionCwd(sessionId)
  const productMode = useAppStore.getState().productMode
  try {
    if (productMode === 'free_workbench') {
      await openSessionInFreeHost(sessionId, cwd)
    } else {
      await openSessionInLegacyHost(sessionId, cwd)
    }
  } catch (err) {
    console.warn('[agentSessionStore] openSessionFromNotification error:', err)
  }
  // 无论成败都尝试清一次未读：成功打开时清除是本分；
  // 失败（如取消切工作区）时保留标记才有意义，因此只在成功后由 resumeSession 的
  // reportSessionViewed 自然清除，这里不额外处理。
}

// HMR 下模块重求值：注册表存 window 防重复订阅（旧监听残留会导致一次点击重复打开）。
const openSessionListenerKey = '__agentOpenSessionListenerRegistered'

function ensureOpenSessionListener(): void {
  if (typeof window === 'undefined') return
  const w = window as unknown as Record<string, boolean>
  if (w[openSessionListenerKey]) return
  w[openSessionListenerKey] = true
  const api = getAgentApi()
  if (typeof api.onAgentOpenSession === 'function') {
    api.onAgentOpenSession(({ sessionId }) => {
      void openAgentTaskSession(sessionId)
    })
  }
}

ensureOpenSessionListener()

/** 按实例键提供独立 Agent 会话 store。 */
export function getAgentSessionStore(
  instanceKey: AgentInstanceKey,
  initOptions?: AgentSessionStoreInitOptions
): StoreApi<AgentSessionState> {
  return getOrCreateAgentSessionStore(instanceKey, initOptions, createAgentSessionStore)
}

// 开发态调试/验收钩子：vite 下 CDP 裸 import() 会拿到幻影模块副本
//（agentSessionStore 传递依赖 workbenchStore，幻影副本初始化即崩），
// pin/实例生命周期行为验证必须经应用真实加载路径暴露的同一注册表。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __getAgentSessionStore?: typeof getAgentSessionStore }).__getAgentSessionStore =
    getAgentSessionStore
}

/**
 * AgentCard 渲染树内的 store 上下文。WorkbenchAiSidebar 按自己的实例键提供，
 * 树外消费方（设置页、历史抽屉、全局弹窗）回落到主实例。
 */
const AgentSessionStoreContext = createContext<StoreApi<AgentSessionState>>(getAgentSessionStore('ai'))

export function AgentSessionStoreProvider({
  instanceKey,
  children
}: {
  instanceKey: AgentInstanceKey
  children: ReactNode
}): JSX.Element {
  const store = getAgentSessionStore(instanceKey)
  return createElement(AgentSessionStoreContext.Provider, { value: store }, children)
}

export function useAgentSessionStore<T>(selector: (state: AgentSessionState) => T): T {
  const store = useContext(AgentSessionStoreContext)
  return useStore(store, selector)
}

/** 供命令式场景（事件回调、非 React 上下文）取当前实例的 store 句柄。 */
export function useAgentSessionApi(): StoreApi<AgentSessionState> {
  return useContext(AgentSessionStoreContext)
}

/**
 * 实例工作区路径 hook：显式绑定时以实例自身绑定为准（脱离全局工作台），
 * 未绑定的 legacy 侧边栏实例回退 useWorkbenchStore 单例（旧行为零回归）。
 */
export function useAgentWorkspacePath(): string | null {
  const legacyPath = useWorkbenchStore((s) => s.workspacePath)
  return useAgentSessionStore((s) => (s.workspaceExplicitlyBound ? s.boundWorkspacePath : legacyPath))
}

/**
 * 实例工作区快照 hook（文件树/当前文档/脏标记）：
 * 显式绑定的实例只消费注入快照——未注入或注入为 null 时视为「无文档」，
 * 绝不回退全局工作台，这是跨区文档感知隔离的渲染层兜底；
 * legacy 实例直读全局 workbench store，与改造前一致。
 */
export function useAgentWorkspaceSnapshot(): AgentWorkspaceSnapshot {
  const legacyWorkspacePath = useWorkbenchStore((s) => s.workspacePath)
  const legacyFileTree = useWorkbenchStore((s) => s.fileTree)
  const legacyActiveFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const legacyCategory = useWorkbenchStore((s) => s.activeFileCategory)
  const legacyDirty = useWorkbenchStore((s) => s.isDirty)
  const boundPath = useAgentSessionStore((s) => s.boundWorkspacePath)
  const explicitlyBound = useAgentSessionStore((s) => s.workspaceExplicitlyBound)
  const injected = useAgentSessionStore((s) => s.workspaceSnapshot)
  return useMemo(() => {
    if (explicitlyBound) {
      if (injected) return injected
      return {
        workspacePath: boundPath,
        fileTree: [],
        activeFilePath: null,
        activeFileCategory: null,
        isDirty: false
      }
    }
    return {
      workspacePath: legacyWorkspacePath,
      fileTree: legacyFileTree,
      activeFilePath: legacyActiveFilePath,
      activeFileCategory: legacyCategory,
      isDirty: legacyDirty
    }
  }, [
    explicitlyBound,
    injected,
    boundPath,
    legacyWorkspacePath,
    legacyFileTree,
    legacyActiveFilePath,
    legacyCategory,
    legacyDirty
  ])
}

// 开发态调试/验收钩子：与 __workbenchStore 同理，CDP 行为验证必须经由
// 应用真实加载路径拿到同一个 store 实例，否则裸 import() 是幻影副本。
// import.meta.env.DEV 在生产构建被静态替换为 false，分支被 tree-shake 剔除。
if (import.meta.env.DEV && typeof window !== 'undefined') {
  const devWindow = window as unknown as { __getAgentSessionStore?: typeof getAgentSessionStore }
  devWindow.__getAgentSessionStore = getAgentSessionStore
}
