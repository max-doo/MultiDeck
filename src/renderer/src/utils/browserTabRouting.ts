// Browser Use 全量标签枚举与切换的渲染层落地（browseruse:list-tabs / browseruse:select-tab）。
//
// 仅渲染层持有后台/休眠/起始页标签的完整状态（主进程 BrowserUseService 只登记当前可见且激活的 webview）。
// 切换时严守等待者先于激活的时序：先同步挂 waitForNextBrowserUsePaneWcId，再触发 activateTab /
// webActivateTab / routeKbPanel，避免快路径登记发生在等待者挂接之前。
import type { BrowserSelectTabReply, BrowserTabCatalogItem, BrowserTabStatus } from '../../../shared/types/browserUse'
import { useAppStore } from '../store/appStore'
import { useFreeWorkbenchStore } from '../store/freeWorkbenchStore'
import {
  useWorkbenchStore,
  EDITOR_BROWSER_PANE_KEY,
  isWebTabPath,
  webTabIdOf,
  webTabPathOf
} from '../store/workbenchStore'
import { createKbBrowserBinding, kbBrowserPaneKey } from '../components/workbench/panels/browser/kbBrowserPanelStore'
import {
  getBrowserUsePaneWcId,
  waitForBrowserUsePaneWcId,
  waitForNextBrowserUsePaneWcId
} from '../services/browserUseBridge'

const WAIT_WCID_TIMEOUT_MS = 6000

function tabStatus(
  url: string,
  visibleAndActive: boolean,
  isHibernated: boolean | undefined
): BrowserTabStatus {
  if (!url) return 'start-page'
  if (visibleAndActive) return 'active'
  if (isHibernated) return 'hibernated'
  return 'background'
}

export function listBrowserTabsInApp(): { ok: true; tabs: BrowserTabCatalogItem[] } | { ok: false; error: string } {
  const { currentPage, productMode } = useAppStore.getState()
  if (currentPage !== 'main') {
    return { ok: false, error: '主界面未就绪' }
  }

  if (productMode === 'workbench') {
    const state = useWorkbenchStore.getState()
    const tabs: BrowserTabCatalogItem[] = []

    const editorVisible = isWebTabPath(state.activeTabPath)
    for (const openTab of state.openTabs) {
      if (!isWebTabPath(openTab.path)) continue
      const tab = state.editorWebTabs[webTabIdOf(openTab.path)]
      if (!tab) continue
      const status = tabStatus(tab.url, editorVisible && state.editorWebActiveId === tab.id, tab.isHibernated)
      const wcId = status === 'active' ? getBrowserUsePaneWcId(EDITOR_BROWSER_PANE_KEY) : undefined
      tabs.push({
        paneId: EDITOR_BROWSER_PANE_KEY,
        tabId: tab.id,
        hostKind: 'editor',
        title: tab.title || '',
        url: tab.url || '',
        status,
        ...(wcId !== undefined ? { wcId } : {})
      })
    }

    for (const panel of Object.values(state.kbPanels)) {
      if (panel.kind !== 'browser') continue
      const panelVisible =
        state.sidebarOpen &&
        (state.kbPrimary.current === panel.id ||
          (state.kbSecondary.open && state.kbSecondary.activeId === panel.id))
      const paneId = kbBrowserPaneKey(panel.id)
      const browser = state.panelBrowser[panel.id]
      for (const tab of browser?.tabs ?? []) {
        const status = tabStatus(tab.url, panelVisible && browser.activeTabId === tab.id, tab.isHibernated)
        const wcId = status === 'active' ? getBrowserUsePaneWcId(paneId) : undefined
        tabs.push({
          paneId,
          tabId: tab.id,
          hostKind: 'sidebar',
          title: tab.title || '',
          url: tab.url || '',
          status,
          ...(wcId !== undefined ? { wcId } : {})
        })
      }
    }

    return { ok: true, tabs }
  }

  if (productMode === 'free_workbench') {
    const state = useFreeWorkbenchStore.getState()
    const tabs: BrowserTabCatalogItem[] = []
    for (const pane of Object.values(state.panes)) {
      if (pane.type !== 'web') continue
      for (const tab of pane.tabs) {
        const status = tabStatus(tab.url, pane.activeTabId === tab.id, tab.isHibernated)
        const wcId = status === 'active' ? getBrowserUsePaneWcId(pane.id) : undefined
        tabs.push({
          paneId: pane.id,
          tabId: tab.id,
          hostKind: 'free',
          title: tab.title || '',
          url: tab.url || '',
          status,
          ...(wcId !== undefined ? { wcId } : {})
        })
      }
    }
    return { ok: true, tabs }
  }

  return { ok: false, error: '当前模式不支持应用内浏览器' }
}

export async function selectBrowserTabInApp(
  paneId: string,
  tabId: string
): Promise<Omit<BrowserSelectTabReply, 'requestId'>> {
  const { currentPage, productMode } = useAppStore.getState()
  if (currentPage !== 'main') {
    return { paneId, tabId, error: '主界面未就绪，请切回工作台页面' }
  }

  if (productMode === 'workbench') {
    const state = useWorkbenchStore.getState()

    if (paneId === EDITOR_BROWSER_PANE_KEY) {
      const tab = state.editorWebTabs[tabId]
      const tabPath = webTabPathOf(tabId)
      if (!tab || !state.openTabs.some((t) => t.path === tabPath)) {
        return { paneId, tabId, error: `未找到编辑区网页标签: ${tabId}` }
      }
      if (!tab.url) {
        await state.activateTab(tabPath)
        return { paneId, tabId, startPage: true, title: tab.title || '', url: '' }
      }

      const alreadyVisibleAndActive =
        isWebTabPath(state.activeTabPath) && state.editorWebActiveId === tabId
      if (alreadyVisibleAndActive) {
        const wcId =
          getBrowserUsePaneWcId(EDITOR_BROWSER_PANE_KEY) ??
          (await waitForBrowserUsePaneWcId(EDITOR_BROWSER_PANE_KEY, WAIT_WCID_TIMEOUT_MS))
        if (wcId === null) {
          return { paneId, tabId, error: 'webview 就绪超时' }
        }
        return { paneId, tabId, wcId, url: tab.url, title: tab.title || '' }
      }

      const wcIdPromise = waitForNextBrowserUsePaneWcId(EDITOR_BROWSER_PANE_KEY, WAIT_WCID_TIMEOUT_MS)
      const activated = await state.activateTab(tabPath)
      if (!activated) {
        return { paneId, tabId, error: '编辑区网页标签激活失败' }
      }
      const wcId = await wcIdPromise
      if (wcId === null) {
        return { paneId, tabId, error: 'webview 就绪超时' }
      }
      return { paneId, tabId, wcId, url: tab.url, title: tab.title || '' }
    }

    if (paneId.startsWith('kb-panel-')) {
      const panelId = paneId.slice('kb-panel-'.length)
      const panel = state.kbPanels[panelId]
      const browser = state.panelBrowser[panelId]
      const tab = browser?.tabs.find((t) => t.id === tabId)
      if (!panel || panel.kind !== 'browser' || !browser || !tab) {
        return { paneId, tabId, error: `未找到侧边栏浏览器标签: ${paneId} / ${tabId}` }
      }

      const showPanel = (): void => {
        state.routeKbPanel('browser')
        if (!useWorkbenchStore.getState().sidebarOpen) {
          useWorkbenchStore.getState().toggleSidebar(true)
        }
      }

      if (!tab.url) {
        showPanel()
        createKbBrowserBinding(panelId).actions.webActivateTab(tabId)
        return { paneId, tabId, startPage: true, title: tab.title || '', url: '' }
      }

      const panelVisible =
        state.sidebarOpen &&
        (state.kbPrimary.current === panel.id ||
          (state.kbSecondary.open && state.kbSecondary.activeId === panel.id))
      const alreadyVisibleAndActive = panelVisible && browser.activeTabId === tabId
      if (alreadyVisibleAndActive) {
        const wcId =
          getBrowserUsePaneWcId(paneId) ?? (await waitForBrowserUsePaneWcId(paneId, WAIT_WCID_TIMEOUT_MS))
        if (wcId === null) {
          return { paneId, tabId, error: 'webview 就绪超时' }
        }
        return { paneId, tabId, wcId, url: tab.url, title: tab.title || '' }
      }

      const wcIdPromise = waitForNextBrowserUsePaneWcId(paneId, WAIT_WCID_TIMEOUT_MS)
      showPanel()
      createKbBrowserBinding(panelId).actions.webActivateTab(tabId)
      const wcId = await wcIdPromise
      if (wcId === null) {
        return { paneId, tabId, error: 'webview 就绪超时' }
      }
      return { paneId, tabId, wcId, url: tab.url, title: tab.title || '' }
    }

    return { paneId, tabId, error: '指定的 paneId 不属于当前文档工作台' }
  }

  if (productMode === 'free_workbench') {
    const state = useFreeWorkbenchStore.getState()
    const pane = state.panes[paneId]
    if (!pane || pane.type !== 'web') {
      return { paneId, tabId, error: `未找到浏览器面板: ${paneId}` }
    }
    const tab = pane.tabs.find((t) => t.id === tabId)
    if (!tab) {
      return { paneId, tabId, error: `未找到浏览器标签: ${paneId} / ${tabId}` }
    }

    const surfacePane = (): void => {
      if (state.maximizedPaneId && state.maximizedPaneId !== paneId) {
        state.toggleMaximize(state.maximizedPaneId)
      }
      state.setFocusedPane(paneId)
    }

    if (!tab.url) {
      surfacePane()
      state.webActivateTab(paneId, tabId)
      return { paneId, tabId, startPage: true, title: tab.title || '', url: '' }
    }

    const alreadyActive = pane.activeTabId === tabId
    if (alreadyActive) {
      surfacePane()
      const wcId =
        getBrowserUsePaneWcId(paneId) ?? (await waitForBrowserUsePaneWcId(paneId, WAIT_WCID_TIMEOUT_MS))
      if (wcId === null) {
        return { paneId, tabId, error: 'webview 就绪超时' }
      }
      return { paneId, tabId, wcId, url: tab.url, title: tab.title || '' }
    }

    const wcIdPromise = waitForNextBrowserUsePaneWcId(paneId, WAIT_WCID_TIMEOUT_MS)
    surfacePane()
    state.webActivateTab(paneId, tabId)
    const wcId = await wcIdPromise
    if (wcId === null) {
      return { paneId, tabId, error: 'webview 就绪超时' }
    }
    return { paneId, tabId, wcId, url: tab.url, title: tab.title || '' }
  }

  return { paneId, tabId, error: '当前模式不支持应用内浏览器' }
}
