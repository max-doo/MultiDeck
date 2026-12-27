import type { StoreApi } from 'zustand'
import type { WorkbenchStore, WorkbenchStoreState, WorkbenchStoreActions, WorkbenchAiAction } from './workbenchTypes'
import {
  demotePrimaryToCache, findOrphanPanelIds, insertIntoSecondary, positionAsPrimary,
  promoteLatestCacheEntry, touchInstance, type KbBrowserTabSnapshot, type KbPanelInstance, type KbPanelKind
} from './kbPanelLayout'
import { persistKbPanels, persistKbPanelsDebounced } from './workbenchPersistence'
import { useAppStore } from '../appStore'
import { nextFreeId } from '../../../../shared/utils/freeLayout'
import { runPanelDisposer } from '../../components/workbench/kbPanelDisposers'
import { KB_PRIMARY_WIDTH_MAX, KB_PRIMARY_WIDTH_MIN, type NarrowReconcileTrigger } from '../../utils/workbenchLayoutWidth'

/** 会话内 panelId 防撞计数（时间戳+计数双因子，重启后时间戳天然错位） */
let kbPanelSeqCounter = 0

function touchPanelRecord(
  set: (partial: Partial<WorkbenchStoreState> | ((state: WorkbenchStore) => Partial<WorkbenchStoreState>)) => void,
  panelId: string
): void {
  set((s) => {
    const panel = s.kbPanels[panelId]
    if (!panel) return {}
    return { kbPanels: { ...s.kbPanels, [panelId]: { ...panel, lastActiveAt: Date.now() } } }
  })
}

/**
 * 孤儿防护全量校验：每个实例必在 primary.current/cache/secondary.order 三者之一中可达。
 * 交换/收编/切换任何路径都不得产生无引用实例；发现即降级副栏尾部修复并告警。
 */
function repairOrphanPanels(
  get: () => WorkbenchStore,
  set: (partial: Partial<WorkbenchStoreState> | ((state: WorkbenchStore) => Partial<WorkbenchStoreState>)) => void
): void {
  const s = get()
  const orphans = findOrphanPanelIds(s.kbPrimary, s.kbSecondary, s.kbPanels)
  if (orphans.length === 0) return
  console.warn('[kb-panels] 检测到游离实例，降级收进副栏尾部：', orphans)
  set((state) => ({
    kbSecondary: {
      ...state.kbSecondary,
      order: [...state.kbSecondary.order, ...orphans],
      activeId: state.kbSecondary.activeId ?? orphans[0]
    }
  }))
}

type KbPanelActions = Pick<WorkbenchStoreActions,
  | 'openConversationInAiSidebar'
  | 'toggleSidebar'
  | 'createKbPanel'
  | 'disposePanel'
  | 'switchPrimaryType'
  | 'activateSecondaryPanel'
  | 'toggleSecondaryOpen'
  | 'setKbPrimaryWidth'
  | 'movePanelToPrimary'
  | 'movePanelToSecondary'
  | 'touchKbPanel'
  | 'setPanelPlatform'
  | 'routeKbPanel'
  | 'setPanelBrowser'
  | 'setPanelTerminal'
  | 'updateKbPanelGraphic'
  | 'openExternalInBrowserSlot'
  | 'tryOpenInBrowserSlot'
  | 'ensureBrowserPanel'
  | 'ensureTerminalPanel'
  | 'consumeConversationOpen'
  | 'askAi'
>

export function createKbPanelActions(
  set: StoreApi<WorkbenchStore>['setState'],
  get: StoreApi<WorkbenchStore>['getState'],
  isLegacy: boolean,
  storeSetPref: (key: string, value: unknown) => Promise<unknown>,
  reconcileNarrow: (trigger: NarrowReconcileTrigger) => void
): KbPanelActions {
  return {
    openConversationInAiSidebar: (platformId, url) => {
      // 面板只在 legacy（文档工作台）渲染；free 面板复用组件族时会取到本 store，
      // 必须拒绝路由——否则静默改写 legacy 面板清单且用户看不到任何落点。
      if (!isLegacy) return
      // 来源会话的平台由 URL 蕴含：路由落到该平台的 AI 实例（不存在则创建），
      // 主栏零打扰语义与「在侧边栏 AI 中提问」一致。
      const target = get().routeKbPanel('ai', { platform: platformId })
      if (!target) return
      set({ pendingConversationOpen: { platformId, url, token: Date.now(), target } })
    },

    toggleSidebar: (open) => {
      const next = typeof open === 'boolean' ? open : !get().sidebarOpen
      // 零实例时打开侧边栏需播种默认主栏面板（网页 AI），否则用户面对空白容器
      if (next && !get().kbPrimary.current && Object.keys(get().kbPanels).length === 0) {
        const fallbackPlatform = useAppStore.getState().models[0]?.id
        get().createKbPanel('ai', { platform: fallbackPlatform, place: 'primary' })
        set({ sidebarOpen: true })
        persistKbPanels(get, storeSetPref)
        reconcileNarrow('secondary-opened')
        return
      }
      set({ sidebarOpen: next })
      persistKbPanels(get, storeSetPref)
      reconcileNarrow(next ? 'secondary-opened' : 'secondary-closed')
    },

    // ── 面板实例操作（主/副双栏 redesign，路由矩阵见 dev-plan） ──

    createKbPanel: (kind, opts) => {
      if (!isLegacy) return null
      const state = get()
      // 全局查重：单例类型（浏览器/终端/导图）在任何路径都不可产生重复实例；
      // AI 面板不做同平台查重——平台是面板内可切换的会话身份而非实例身份，
      // 多开对照场景下出现同平台冗余实例是可接受的用户选择（可手动销毁）。
      // 命中时返回既有实例 id，不做位置变更（位置裁决归路由/切换调用方）。
      if (kind === 'browser' || kind === 'terminal' || kind === 'mindmap') {
        const existing = Object.values(state.kbPanels).find((p) => p.kind === kind)
        if (existing) return existing.id
      }
      const now = Date.now()
      const instance: KbPanelInstance = {
        id: `kbp-${now.toString(36)}-${(++kbPanelSeqCounter).toString(36)}`,
        kind,
        createdAt: now,
        lastActiveAt: now
      }
      if (kind === 'ai') {
        instance.platform = opts?.platform ?? useAppStore.getState().models[0]?.id
      }
      if (kind === 'agent') {
        instance.agentSessionKey = `kb-panel-${instance.id}`
      }
      const place = opts?.place ?? 'secondary'
      set((s) => {
        const next: Partial<WorkbenchStoreState> = {
          kbPanels: { ...s.kbPanels, [instance.id]: instance }
        }
        if (place === 'primary') {
          const positioned = positionAsPrimary(s, instance)
          next.kbPrimary = positioned.kbPrimary
          next.kbSecondary = positioned.kbSecondary
          next.sidebarOpen = true
        } else {
          // 副栏创建：激活之并展开副栏（路由/新建语义统一）
          const order = [...s.kbSecondary.order, instance.id]
          next.kbSecondary = { ...s.kbSecondary, order, activeId: instance.id, open: true }
          next.sidebarOpen = true
          next.secondaryAutoCollapsed = false
        }
        return next
      })
      persistKbPanels(get, storeSetPref)
      reconcileNarrow(place === 'secondary' ? 'secondary-opened' : 'resize')
      return instance.id
    },

    disposePanel: (panelId) => {
      if (!isLegacy) return
      const state = get()
      const panel = state.kbPanels[panelId]
      if (!panel) return
      // 销毁是显式动作而非 React 生命周期的副产品：先执行注册的清理器
      //（governor 注销/Agent 实例 store 清理/终端 PTY kill），再摘除引用。
      runPanelDisposer(panelId)
      set((s) => {
        const panels = { ...s.kbPanels }
        delete panels[panelId]
        const cache: Partial<Record<KbPanelKind, string>> = { ...s.kbPrimary.cache }
        for (const [kind, pid] of Object.entries(cache)) {
          if (pid === panelId) delete cache[kind as KbPanelKind]
        }
        const order = s.kbSecondary.order.filter((id) => id !== panelId)
        const activeId =
          s.kbSecondary.activeId === panelId ? order[order.length - 1] ?? null : s.kbSecondary.activeId
        const panelBrowser = { ...s.panelBrowser }
        delete panelBrowser[panelId]
        const panelTerminal = { ...s.panelTerminal }
        delete panelTerminal[panelId]
        return {
          kbPanels: panels,
          // 销毁主栏当前后从缓存递补最近活跃实例——主栏只要有可用面板就不停留空态
          kbPrimary: promoteLatestCacheEntry(
            {
              current: s.kbPrimary.current === panelId ? null : s.kbPrimary.current,
              cache
            },
            panels
          ),
          kbSecondary: { ...s.kbSecondary, order, activeId },
          panelBrowser,
          panelTerminal,
          focusFlash: s.focusFlash?.panelId === panelId ? null : s.focusFlash
        }
      })
      // 孤儿防护全量校验：每个实例必在 primary.current/cache/secondary.order 三者之一中可达，
      // 交换/收编/切换任何路径都不得产生无引用实例；发现即降级副栏尾部修复并告警。
      repairOrphanPanels(get, set)
      persistKbPanels(get, storeSetPref)
      reconcileNarrow('resize')
    },

    switchPrimaryType: (kind, opts) => {
      if (!isLegacy) return null
      const state = get()
      const currentId = state.kbPrimary.current
      const currentPanel = currentId ? state.kbPanels[currentId] : undefined
      if (currentPanel?.kind === kind) {
        // 已是目标类型：闪烁聚焦反馈即可（AI 平台粒度差异不强制新建）
        set({ focusFlash: { panelId: currentPanel.id, at: Date.now() } })
        return currentPanel.id
      }
      const cachedId = state.kbPrimary.cache[kind]
      const cachedPanel = cachedId ? state.kbPanels[cachedId] : undefined
      if (cachedPanel) {
        // 缓存命中：旧当前降级缓存（保活语义延续），恢复缓存实例为当前
        set((s) => {
          const base: WorkbenchStoreState = {
            ...s,
            kbPrimary: { ...s.kbPrimary, cache: { ...s.kbPrimary.cache } }
          }
          delete base.kbPrimary.cache[kind]
          const demoted = demotePrimaryToCache(base)
          demoted.kbPrimary.current = cachedPanel.id
          demoted.kbPrimary.cache[kind] = cachedPanel.id
          touchInstance(demoted, cachedPanel.id)
          return { kbPrimary: demoted.kbPrimary, kbSecondary: demoted.kbSecondary, kbPanels: demoted.kbPanels }
        })
        persistKbPanels(get, storeSetPref)
        set({ focusFlash: { panelId: cachedPanel.id, at: Date.now() } })
        return cachedPanel.id
      }
      // 未命中缓存 → 全局查重收编：AI 按平台、单例按类型、Agent 多实例按最近活跃。
      // 实例在副栏则收编升入主栏（AI 与单例同一套位置迁移语义，位置迁移非复制）。
      let adopted: KbPanelInstance | undefined
      if (kind === 'ai') {
        const platform = opts?.platform
        const pool = Object.values(state.kbPanels).filter(
          (p) => p.kind === 'ai' && (!platform || p.platform === platform) && state.kbSecondary.order.includes(p.id)
        )
        adopted = platform
          ? pool.find((p) => p.platform === platform)
          : pool.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
      } else if (kind === 'agent') {
        adopted = Object.values(state.kbPanels)
          .filter((p) => p.kind === 'agent' && state.kbSecondary.order.includes(p.id))
          .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
      } else {
        adopted = Object.values(state.kbPanels).find(
          (p) => p.kind === kind && state.kbSecondary.order.includes(p.id)
        )
      }
      if (adopted) {
        set((s) => {
          const positioned = positionAsPrimary(s, adopted as KbPanelInstance)
          touchInstance(positioned, (adopted as KbPanelInstance).id)
          return { kbPrimary: positioned.kbPrimary, kbSecondary: positioned.kbSecondary, kbPanels: positioned.kbPanels }
        })
        persistKbPanels(get, storeSetPref)
        reconcileNarrow('resize')
        set({ focusFlash: { panelId: adopted.id, at: Date.now() } })
        return adopted.id
      }
      // 都不存在：新建实例落主栏
      return get().createKbPanel(kind, { platform: opts?.platform, place: 'primary' })
    },

    activateSecondaryPanel: (panelId, opts) => {
      const state = get()
      if (!state.kbPanels[panelId] || !state.kbSecondary.order.includes(panelId)) return
      set((s) => ({
        kbSecondary: { ...s.kbSecondary, activeId: panelId, open: true },
        sidebarOpen: opts?.ensureSidebarVisible ? true : s.sidebarOpen,
        secondaryAutoCollapsed: false
      }))
      touchPanelRecord(set, panelId)
      persistKbPanels(get, storeSetPref)
      reconcileNarrow('secondary-opened')
    },

    toggleSecondaryOpen: (open) => {
      const next = typeof open === 'boolean' ? open : !get().kbSecondary.open
      set((s) => ({
        kbSecondary: { ...s.kbSecondary, open: next },
        secondaryAutoCollapsed: false
      }))
      persistKbPanels(get, storeSetPref)
      reconcileNarrow(next ? 'secondary-opened' : 'secondary-closed')
    },

    setKbPrimaryWidth: (width, persist = true) => {
      const clamped = Math.round(Math.min(KB_PRIMARY_WIDTH_MAX, Math.max(KB_PRIMARY_WIDTH_MIN, width)))
      set({ kbPrimaryWidth: clamped })
      if (persist) persistKbPanels(get, storeSetPref)
    },

    movePanelToPrimary: (panelId) => {
      if (!isLegacy) return
      const state = get()
      const panel = state.kbPanels[panelId]
      if (!panel || !state.kbSecondary.order.includes(panelId)) return
      const demotedId = state.kbPrimary.current
      // 交换语义（spec「双向保活」）：被换下的主栏面板补进 dock 原位——进缓存会让
      // 「移至主侧边栏」在用户视角变成单向吞并（demoted 面板从 dock 消失），违背菜单承诺
      const vacatedIndex = state.kbSecondary.order.indexOf(panelId)
      set((s) => {
        const positioned = positionAsPrimary(s, panel)
        touchInstance(positioned, panelId)
        if (demotedId && demotedId !== panelId && positioned.kbPanels[demotedId]) {
          // demoted 实例从缓存中取出（它不再是主栏轮换保活位），落到被移面板腾出的 dock 原位
          const cache = { ...positioned.kbPrimary.cache }
          for (const [kind, pid] of Object.entries(cache)) {
            if (pid === demotedId) delete cache[kind as KbPanelKind]
          }
          positioned.kbPrimary = { ...positioned.kbPrimary, cache }
          const order = positioned.kbSecondary.order.filter((id) => id !== demotedId)
          const insertAt = Math.min(Math.max(vacatedIndex, 0), order.length)
          order.splice(insertAt, 0, demotedId)
          positioned.kbSecondary = {
            ...positioned.kbSecondary,
            order,
            activeId: positioned.kbSecondary.activeId ?? demotedId
          }
        }
        return {
          kbPrimary: positioned.kbPrimary,
          kbSecondary: positioned.kbSecondary,
          kbPanels: positioned.kbPanels,
          // 交换不强制展开副栏：副栏折叠态下被降级实例进 dock（保持折叠），尊重用户的折叠意图
          focusFlash: demotedId ? { panelId: demotedId, at: Date.now() } : s.focusFlash
        }
      })
      persistKbPanels(get, storeSetPref)
      reconcileNarrow('resize')
    },


    movePanelToSecondary: (panelId) => {
      if (!isLegacy) return
      const state = get()
      const panel = state.kbPanels[panelId]
      if (!panel) return
      if (state.kbSecondary.order.includes(panelId)) {
        // 已在副栏：激活即可
        get().activateSecondaryPanel(panelId, { ensureSidebarVisible: true })
        return
      }
      const isCurrent = state.kbPrimary.current === panelId
      const inCache = Object.values(state.kbPrimary.cache).includes(panelId)
      if (!isCurrent && !inCache) return
      set((s) => {
        const cache = { ...s.kbPrimary.cache }
        for (const [kind, pid] of Object.entries(cache)) {
          if (pid === panelId) delete cache[kind as KbPanelKind]
        }
        const order = insertIntoSecondary(s.kbSecondary.order, panelId)
        const nextPrimary = promoteLatestCacheEntry(
          { current: isCurrent ? null : s.kbPrimary.current, cache },
          s.kbPanels
        )
        return {
          kbPrimary: nextPrimary,
          kbSecondary: { ...s.kbSecondary, order, activeId: panelId, open: true },
          sidebarOpen: true,
          secondaryAutoCollapsed: false
        }
      })
      touchPanelRecord(set, panelId)
      persistKbPanels(get, storeSetPref)
      reconcileNarrow('secondary-opened')
    },

    touchKbPanel: (panelId) => {
      touchPanelRecord(set, panelId)
    },

    setPanelPlatform: (panelId, platform) => {
      if (!isLegacy) return
      const panel = get().kbPanels[panelId]
      if (!panel || panel.kind !== 'ai' || panel.platform === platform) return
      set((s) => ({
        kbPanels: {
          ...s.kbPanels,
          [panelId]: { ...panel, platform, lastActiveAt: Date.now() }
        }
      }))
      persistKbPanels(get, storeSetPref)
    },

    routeKbPanel: (kind, opts) => {
      if (!isLegacy) return null
      const state = get()
      // 候选选择：AI 按平台；Agent 取最近活跃实例；单例取唯一实例。
      let candidate: KbPanelInstance | undefined
      if (kind === 'ai') {
        const pool = Object.values(state.kbPanels).filter(
          (p) => p.kind === 'ai' && p.id !== opts?.excludePanelId && (!opts?.platform || p.platform === opts.platform)
        )
        candidate = pool.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
      } else if (kind === 'agent') {
        candidate = Object.values(state.kbPanels)
          .filter((p) => p.kind === 'agent')
          .sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
      } else {
        candidate = Object.values(state.kbPanels).find((p) => p.kind === kind)
      }
      const chatRoute = kind === 'ai' || kind === 'agent'
      if (candidate) {
        // 实例位置 × 路由落点矩阵
        if (state.kbPrimary.current === candidate.id) {
          // 主栏当前：flash 聚焦
          set({ focusFlash: { panelId: candidate.id, at: Date.now() } })
          if (!state.sidebarOpen) {
            set({ sidebarOpen: true })
            persistKbPanels(get, storeSetPref)
          }
          touchPanelRecord(set, candidate.id)
          return candidate.id
        }
        if (state.kbSecondary.order.includes(candidate.id)) {
          // 副栏（激活中/非激活/折叠 dock-only）：激活之并展开副栏
          set({ focusFlash: { panelId: candidate.id, at: Date.now() } })
          get().activateSecondaryPanel(candidate.id, { ensureSidebarVisible: true })
          return candidate.id
        }
        const inCache = Object.values(state.kbPrimary.cache).includes(candidate.id)
        if (inCache) {
          if (chatRoute) {
            // AI/Agent 路由：迁移到副栏并激活——零打扰/可见性/身份唯一三者同时成立
            set((s) => {
              const cache = { ...s.kbPrimary.cache }
              for (const [k, pid] of Object.entries(cache)) {
                if (pid === candidate!.id) delete cache[k as KbPanelKind]
              }
              const order = s.kbSecondary.order.includes(candidate!.id)
                ? s.kbSecondary.order
                : [...s.kbSecondary.order, candidate!.id]
              return {
                kbPrimary: { ...s.kbPrimary, cache },
                kbSecondary: { ...s.kbSecondary, order, activeId: candidate!.id, open: true },
                sidebarOpen: true,
                secondaryAutoCollapsed: false,
                focusFlash: { panelId: candidate!.id, at: Date.now() }
              }
            })
            touchPanelRecord(set, candidate.id)
            persistKbPanels(get, storeSetPref)
            reconcileNarrow('secondary-opened')
            return candidate.id
          }
          // 导图/浏览器显式唤起：切回主栏当前——有意的打扰，内容归属主栏时必须可见
          return get().switchPrimaryType(kind)
        }
      }
      // 无候选实例时的处理：
      // - AI 平台路由（opts.platform 存在）且已有 AI 实例：复用最近活跃实例就地切换平台（面板内多平台保活，实例与位置不变）；
      // - 否则副栏创建并激活。
      if (kind === 'ai' && opts?.platform) {
        const pool = Object.values(state.kbPanels).filter((p) => p.kind === 'ai' && p.id !== opts?.excludePanelId)
        const fallback = pool.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
        if (fallback) {
          get().setPanelPlatform(fallback.id, opts.platform)
          return get().routeKbPanel(kind, { ...opts, platform: undefined })
        }
      }
      // 不存在：副栏创建并激活
      return get().createKbPanel(kind, { platform: opts?.platform, place: 'secondary' })
    },

    setPanelBrowser: (panelId, snapshot, persist = true) => {
      set((state) => ({ panelBrowser: { ...state.panelBrowser, [panelId]: snapshot } }))
      if (persist) persistKbPanelsDebounced(get, storeSetPref)
    },

    setPanelTerminal: (panelId, snapshot, persist = true) => {
      set((state) => ({ panelTerminal: { ...state.panelTerminal, [panelId]: snapshot } }))
      if (persist) persistKbPanelsDebounced(get, storeSetPref)
    },

    updateKbPanelGraphic: (panelId, target) => {
      const state = get()
      const panel = state.kbPanels[panelId]
      if (!panel || panel.kind !== 'mindmap') return
      set((s) => ({
        kbPanels: { ...s.kbPanels, [panelId]: { ...panel, graphicTarget: target } }
      }))
      persistKbPanelsDebounced(get, storeSetPref)
    },

    openExternalInBrowserSlot: (url) => {
      // 编辑区网页标签落地后：侧边栏装不下的外链统一兜底到编辑区新开网页标签，
      // 不再回退系统浏览器（自由组合文件面板与非 http(s) 网址仍返回 false 由调用方回退）。
      if (get().tryOpenInBrowserSlot(url)) return true
      if (!isLegacy) return false
      let href: string
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
        href = parsed.href
      } catch {
        return false
      }
      void get().openWebTab(href)
      return true
    },

    tryOpenInBrowserSlot: (url) => {
      if (!isLegacy) return false

      let href: string
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
        href = parsed.href
      } catch {
        return false
      }

      const panelId = get().ensureBrowserPanel()
      if (!panelId) {
        return false
      }

      const tab: KbBrowserTabSnapshot = {
        id: nextFreeId('tab'),
        url: href,
        title: '',
        isHibernated: false,
        hibernatedSnapshot: null
      }
      set((latest) => ({
        sidebarOpen: true,
        panelBrowser: {
          ...latest.panelBrowser,
          [panelId]: {
            tabs: [...(latest.panelBrowser[panelId]?.tabs ?? []), tab],
            activeTabId: tab.id
          }
        },
        focusFlash: { panelId, at: Date.now() }
      }))
      persistKbPanels(get, storeSetPref)
      return true
    },

    ensureBrowserPanel: () => {
      // 自由工作台文件面板复用同一 store 形状，但没有右侧面板容器；
      // 仅 legacy（文档工作台）实例提供面板创建。
      if (!isLegacy) return null
      // 已有浏览器单例：按位置矩阵激活/复用；否则创建
      return get().routeKbPanel('browser')
    },

    ensureTerminalPanel: () => {
      // 同 ensureBrowserPanel 的实例前提与位置矩阵语义；脚本运行编排经此落点
      if (!isLegacy) return null
      return get().routeKbPanel('terminal')
    },

    consumeConversationOpen: (token) =>
      set((state) =>
        state.pendingConversationOpen?.token === token ? { pendingConversationOpen: null } : state
      ),

    askAi: (text: string, actionType: WorkbenchAiAction, target?: string) => {
      const trimmed = text.trim()
      if (!trimmed) return

      let formattedPrompt = trimmed
      switch (actionType) {
        case 'explain':
          formattedPrompt = `请详细解释一下内容：\n\n"""\n${trimmed}\n"""`
          break
        case 'polish':
          formattedPrompt = `请对以下文本进行润色，优化行文逻辑：\n\n"""\n${trimmed}\n"""`
          break
        case 'summarize':
          formattedPrompt = `请提取并总结以下内容的关键要点：\n\n"""\n${trimmed}\n"""`
          break
        case 'ask':
        default:
          formattedPrompt = trimmed
          break
      }

      // 目标面板不是 AI 实例或不存在时，经面板路由矩阵定位 AI 实例
      //（主栏零打扰：命中主栏缓存实例迁移副栏激活）；缺省目标也走同一路由。
      let resolvedTarget = target
      const state = get()
      const targetPanel = resolvedTarget ? state.kbPanels[resolvedTarget] : undefined
      if (!targetPanel || targetPanel.kind !== 'ai' || !state.sidebarOpen) {
        resolvedTarget = get().routeKbPanel('ai') ?? undefined
        if (!resolvedTarget) return
      }

      // 通过 CustomEvent 通知 WorkbenchAiSidebar 注入文本；
      // 让出一个宏任务，等刚创建/切换的槽位实例挂载并绑定监听后再派发。
      window.setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('workbench:insert-prompt', {
            detail: { prompt: formattedPrompt, target: resolvedTarget }
          })
        )
      }, 0)
    },
  }
}
