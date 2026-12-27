import { useAppStore } from '../appStore'
import { KB_PRIMARY_WIDTH_MAX, KB_PRIMARY_WIDTH_MIN } from '../../utils/workbenchLayoutWidth'
import type {
  KbBrowserTabSnapshot, KbPanelInstance, KbPanelKind, KbPanelsSnapshot, KbPrimaryState,
  KbSecondaryState, KbSidebarSlot, KbSidebarSlotsSnapshot, KbSlotId, KbTerminalSlotSnapshot
} from './kbPanelLayout'
import type { WorkbenchStoreState } from './workbenchTypes'
import { sanitizeGraphicTarget } from '../../../../shared/utils/graphicTarget'

interface KbPanelPreferences {
  savedKbPanels: KbPanelsSnapshot | null
  savedSidebarSlots: KbSidebarSlotsSnapshot | null
  savedSidebarModel: string | null
  savedSidebar2Model: string | null
  savedAiSidebar2Open: boolean | null
  savedRightPane: string | null
  savedRightCollapsed: boolean | null
}

type RestoredKbPanels = Partial<Pick<WorkbenchStoreState,
  'kbPanels' | 'kbPrimary' | 'kbSecondary' | 'panelBrowser' | 'panelTerminal' | 'sidebarOpen' | 'kbPrimaryWidth'
>>

/** 恢复当前实例模型，兼容旧槽位快照和更早的四个布局键。 */
export function restoreKbPanelPreferences({
  savedKbPanels,
  savedSidebarSlots,
  savedSidebarModel,
  savedSidebar2Model,
  savedAiSidebar2Open,
  savedRightPane,
  savedRightCollapsed
}: KbPanelPreferences): RestoredKbPanels {
  const updates: RestoredKbPanels = {}
  const resolvedDualAi = typeof savedAiSidebar2Open === 'boolean' ? savedAiSidebar2Open : false
  // ── 侧边栏面板实例恢复（主/副双栏 redesign 迁移） ──
  // 读取顺序：新键 workbench_kbPanels 优先；缺失时从旧槽位键 workbench_sidebarSlots 迁移，
  // 再缺失时从更早的四键（rightPane/isAiSidebar2Open/sidebarModelId×2）等价构造后迁移。
  // 旧键冻结不再写入，仅作首次迁移读取；值里的 local-agent 迁移为 agent 类型实例。
  const legacyModelToType = (modelId: string | null | undefined): KbPanelKind =>
    modelId === 'local-agent' ? 'agent' : 'ai'

  // 槽位快照 → 面板实例的迁移核心（两条旧键路径共用）：
  // slot1 → 主栏 current；slot2 → 副栏首个面板。
  // Agent 会话连续性：slot1 agent 继承 instanceKey 'ai'，slot2 继承 'ai2'——
  // 主进程 agent_pane_prefs/pin 全按 ownerId 持久化，迁移后进行中的会话/记忆完整连续。
  // 去重（新模型不变量）：单例类型同类型双开取先者弃后者；同平台双 AI 保留先者。
  const migrateSlotsToPanels = (
    slots: KbSidebarSlot[],
    aiModel: Partial<Record<KbSlotId, string>>,
    browser: Partial<Record<KbSlotId, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }>> | undefined,
    terminal: Partial<Record<KbSlotId, KbTerminalSlotSnapshot>> | undefined,
    open: boolean
  ): void => {
    const models = useAppStore.getState().models
    const fallbackPlatform = models[0]?.id ?? 'chatgpt'
    const panels: Record<string, KbPanelInstance> = {}
    const browserSlices: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }> = {}
    const terminalSlices: Record<string, KbTerminalSlotSnapshot> = {}
    const primary: KbPrimaryState = { current: null, cache: {} }
    const secondary: KbSecondaryState = { order: [], activeId: null, open: true }
    const migrationNotes: string[] = []
    const now = Date.now()
    interface SlotCandidate {
      slotId: KbSlotId
      instance: KbPanelInstance
      browserSnap?: { tabs: KbBrowserTabSnapshot[]; activeTabId: string }
      terminalSnap?: KbTerminalSlotSnapshot
    }
    const candidates: SlotCandidate[] = []
    slots.forEach((slot, index) => {
      const panelId = `kbp-migrated-${slot.id}`
      const instance: KbPanelInstance = {
        id: panelId,
        kind: slot.type,
        createdAt: now,
        lastActiveAt: now - index
      }
      if (slot.type === 'ai') {
        const modelId = aiModel[slot.id]
        instance.platform =
          modelId && models.some((m) => m.id === modelId) ? modelId : fallbackPlatform
      }
      if (slot.type === 'agent') {
        instance.agentSessionKey = slot.id === 'slot2' ? 'ai2' : 'ai'
      }
      candidates.push({
        slotId: slot.id,
        instance,
        browserSnap: browser?.[slot.id],
        terminalSnap: terminal?.[slot.id]
      })
    })
    // 去重扫描：按候选顺序，单例同类型后者丢弃；
    // 同平台双 AI 不去重——平台非实例身份（面板内可切换），双 AI 在新模型下合法
    const accepted: SlotCandidate[] = []
    const seenSingletonKinds = new Set<string>()
    for (const candidate of candidates) {
      const kind = candidate.instance.kind
      if (kind === 'browser' || kind === 'terminal' || kind === 'mindmap') {
        if (seenSingletonKinds.has(kind)) {
          migrationNotes.push(`丢弃重复单例「${kind}」（${candidate.slotId}，旧模型允许同类型双开）`)
          continue
        }
        seenSingletonKinds.add(kind)
      }
      accepted.push(candidate)
    }
    for (const candidate of accepted) {
      panels[candidate.instance.id] = candidate.instance
      if (candidate.browserSnap) browserSlices[candidate.instance.id] = candidate.browserSnap
      if (candidate.terminalSnap) terminalSlices[candidate.instance.id] = candidate.terminalSnap
    }
    // 落位：首位候选入主栏 current；其余按序入副栏。
    // slot1 被去重丢弃而 slot2 存活的边缘场景下，slot2 提升为主栏
    //（其 agent 键继承 'ai2' 不变，会话连续性保持）
    const [first, ...rest] = accepted
    if (first) primary.current = first.instance.id
    for (const item of rest) {
      secondary.order.push(item.instance.id)
    }
    secondary.activeId = rest.length > 0 ? rest[rest.length - 1].instance.id : null
    if (migrationNotes.length > 0) {
      console.warn('[kb-panels] 槽位→面板迁移去重：', migrationNotes)
    }
    updates.kbPanels = panels
    updates.kbPrimary = primary
    updates.kbSecondary = secondary
    updates.panelBrowser = browserSlices
    updates.panelTerminal = terminalSlices
    updates.sidebarOpen = open
  }

  if (
    savedKbPanels &&
    savedKbPanels.version === 1 &&
    savedKbPanels.panels &&
    typeof savedKbPanels.panels === 'object'
  ) {
    // 新键直读：形状校验后落位；内容快照按实例 id 对齐过滤（防游离数据）
    const panels: Record<string, KbPanelInstance> = {}
    for (const [id, raw] of Object.entries(savedKbPanels.panels)) {
      if (!raw || typeof raw !== 'object') continue
      const kind = (raw as KbPanelInstance).kind
      if (kind !== 'ai' && kind !== 'agent' && kind !== 'browser' && kind !== 'mindmap' && kind !== 'terminal') continue
      panels[id] = {
        id,
        kind,
        platform: typeof (raw as KbPanelInstance).platform === 'string' ? (raw as KbPanelInstance).platform : undefined,
        agentSessionKey:
          typeof (raw as KbPanelInstance).agentSessionKey === 'string'
            ? (raw as KbPanelInstance).agentSessionKey
            : undefined,
        graphicTarget:
          kind === 'mindmap' ? sanitizeGraphicTarget((raw as KbPanelInstance).graphicTarget) : undefined,
        createdAt: typeof (raw as KbPanelInstance).createdAt === 'number' ? (raw as KbPanelInstance).createdAt : Date.now(),
        lastActiveAt:
          typeof (raw as KbPanelInstance).lastActiveAt === 'number' ? (raw as KbPanelInstance).lastActiveAt : Date.now()
      }
    }
    // 位置引用对齐过滤：不可达的实例引用剔除；游离实例（不在任何位置）降级收进副栏尾部
    const primary: KbPrimaryState = {
      current: savedKbPanels.primary?.current && panels[savedKbPanels.primary.current] ? savedKbPanels.primary.current : null,
      cache: {}
    }
    const rawCache = savedKbPanels.primary?.cache ?? {}
    for (const [kind, pid] of Object.entries(rawCache)) {
      if (pid && panels[pid] && panels[pid].kind === kind && pid !== primary.current) {
        primary.cache[kind as KbPanelKind] = pid
      }
    }
    const cachedIds = Object.values(primary.cache).filter((pid): pid is string => typeof pid === 'string')
    const order = (savedKbPanels.secondary?.order ?? []).filter(
      (pid) => panels[pid] && pid !== primary.current && !cachedIds.includes(pid)
    )
    const reachable = new Set<string>([primary.current ?? '', ...cachedIds, ...order])
    for (const id of Object.keys(panels)) {
      if (!reachable.has(id)) {
        console.warn(`[kb-panels] 恢复发现游离实例 ${id}，降级收进副栏尾部`)
        order.push(id)
      }
    }
    const activeId =
      savedKbPanels.secondary?.activeId && order.includes(savedKbPanels.secondary.activeId)
        ? savedKbPanels.secondary.activeId
        : order[order.length - 1] ?? null
    const browserSlices: Record<string, { tabs: KbBrowserTabSnapshot[]; activeTabId: string }> = {}
    for (const [pid, snap] of Object.entries(savedKbPanels.browser ?? {})) {
      if (panels[pid] && Array.isArray(snap?.tabs) && typeof snap.activeTabId === 'string') browserSlices[pid] = snap
    }
    const terminalSlices: Record<string, KbTerminalSlotSnapshot> = {}
    for (const [pid, snap] of Object.entries(savedKbPanels.terminal ?? {})) {
      if (panels[pid] && Array.isArray(snap?.tabs) && typeof snap.activeTabId === 'string') terminalSlices[pid] = snap
    }
    updates.kbPanels = panels
    updates.kbPrimary = primary
    updates.kbSecondary = {
      order,
      activeId,
      open: savedKbPanels.secondary?.open !== false
    }
    updates.panelBrowser = browserSlices
    updates.panelTerminal = terminalSlices
    updates.sidebarOpen = savedKbPanels.open !== false
    if (typeof savedKbPanels.primaryWidth === 'number') {
      updates.kbPrimaryWidth = Math.round(
        Math.min(KB_PRIMARY_WIDTH_MAX, Math.max(KB_PRIMARY_WIDTH_MIN, savedKbPanels.primaryWidth))
      )
    }
  } else if (
    savedSidebarSlots &&
    savedSidebarSlots.version === 1 &&
    Array.isArray(savedSidebarSlots.slots) &&
    savedSidebarSlots.slots.length > 0
  ) {
    const slots = savedSidebarSlots.slots
      .filter((s): s is KbSidebarSlot =>
        !!s &&
        (s.id === 'slot1' || s.id === 'slot2') &&
        (s.type === 'ai' || s.type === 'agent' || s.type === 'browser' || s.type === 'mindmap' || s.type === 'terminal')
      )
      .slice(0, 2)
    if (slots.length > 0) {
      console.log('[kb-panels] 从旧槽位快照迁移到面板实例模型')
      migrateSlotsToPanels(
        slots,
        savedSidebarSlots.aiModel ?? {},
        savedSidebarSlots.browser,
        savedSidebarSlots.terminal,
        savedSidebarSlots.open !== false
      )
    }
  } else {
    const legacySlots: KbSidebarSlot[] = []
    const legacyAiModel: Partial<Record<KbSlotId, string>> = {}
    const primaryModel = typeof savedSidebarModel === 'string' && savedSidebarModel ? savedSidebarModel : null
    const secondaryModel = typeof savedSidebar2Model === 'string' && savedSidebar2Model ? savedSidebar2Model : null
    const primaryOpen =
      savedRightPane === 'ai' || savedRightPane === 'mindmap'
        ? true
        : savedRightPane === 'annotations'
          ? false
          : typeof savedRightCollapsed === 'boolean'
            ? !savedRightCollapsed
            : savedRightPane !== null
    if (savedRightPane === 'mindmap') {
      legacySlots.push({ id: 'slot1', type: 'mindmap' })
    } else {
      legacySlots.push({ id: 'slot1', type: legacyModelToType(primaryModel) })
    }
    if (primaryModel && legacySlots[0].type === 'ai') legacyAiModel.slot1 = primaryModel
    if (resolvedDualAi) {
      const secondaryType = legacyModelToType(secondaryModel)
      legacySlots.push({ id: 'slot2', type: secondaryType })
      if (secondaryModel && secondaryType === 'ai') legacyAiModel.slot2 = secondaryModel
    }
    if (legacySlots.length > 0) {
      console.log('[kb-panels] 从旧四键布局迁移到面板实例模型')
      migrateSlotsToPanels(legacySlots, legacyAiModel, undefined, undefined, primaryOpen || resolvedDualAi)
    }
  }
  return updates
}
