/**
 * Browser Use 跨进程共享类型：全量标签清单（active/background/hibernated/start-page）与标签切换回执。
 */

export type BrowserTabStatus = 'active' | 'background' | 'hibernated' | 'start-page'

export type BrowserTabHostKind = 'editor' | 'sidebar' | 'free'

export interface BrowserTabCatalogItem {
  paneId: string
  tabId: string
  hostKind: BrowserTabHostKind
  title: string
  url: string
  status: BrowserTabStatus
  /** 仅当该标签当前已挂载且为所属面板激活可见时存在 */
  wcId?: number
}

export interface BrowserTabsListReply {
  requestId: string
  tabs?: BrowserTabCatalogItem[]
  error?: string
}

export interface BrowserSelectTabReply {
  requestId: string
  paneId?: string
  tabId?: string
  wcId?: number
  url?: string
  title?: string
  startPage?: boolean
  error?: string
}

export interface BrowserListedTab extends BrowserTabCatalogItem {
  viewport?: string
}

export type BrowserSelectTabOutcome =
  | {
      ok: true
      paneId: string
      tabId: string
      wcId?: number
      url: string
      title: string
      startPage: boolean
      loadError?: string
    }
  | { ok: false; error: string }
