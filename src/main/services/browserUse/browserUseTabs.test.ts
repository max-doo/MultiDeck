import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'

const mockWebContentsMap = vi.hoisted(() => new Map<number, MockWebContents>())

class MockWebContents extends EventEmitter {
  public destroyed = false
  public url = ''
  public title = ''
  public loading = false
  public sent: Array<{ channel: string; payload: unknown }> = []

  constructor(
    public readonly id: number,
    options?: { url?: string; title?: string; loading?: boolean }
  ) {
    super()
    this.url = options?.url ?? ''
    this.title = options?.title ?? ''
    this.loading = options?.loading ?? false
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  getURL(): string {
    return this.url
  }

  getTitle(): string {
    return this.title
  }

  isLoading(): boolean {
    return this.loading
  }

  executeJavaScript(script: string): Promise<unknown> {
    if (script.includes('window.innerWidth')) {
      return Promise.resolve({ vw: 1200, vh: 800 })
    }
    return Promise.resolve(null)
  }

  send(channel: string, payload: unknown): void {
    this.sent.push({ channel, payload })
  }

  session = {
    on: vi.fn()
  }
}

vi.mock('electron', () => ({
  default: {
    webContents: {
      fromId: (id: number) => mockWebContentsMap.get(id)
    }
  },
  webContents: {
    fromId: (id: number) => mockWebContentsMap.get(id)
  }
}))

vi.mock('../AutomationService', () => ({
  automationService: {
    getPlatformSelectors: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock('../ImageDownloadService', () => ({
  hasActiveNativeDownloadContext: () => false
}))

vi.mock('../workbenchDownloadService', () => ({
  safeFileName: (name: string) => name,
  uniquePath: (dir: string, name: string) => `${dir}/${name}`
}))

import { BrowserUseService, surfaceOfPane } from './BrowserUseService'

function createStore(initial: Record<string, unknown>) {
  const data = new Map<string, unknown>(Object.entries(initial))
  return {
    get: (key: string) => data.get(key),
    set: (key: string, value: unknown) => {
      data.set(key, value)
    }
  }
}

describe('surfaceOfPane', () => {
  it('maps editor, sidebar kb-panel-*, and legacy kb-browser-* panes to workbench', () => {
    expect(surfaceOfPane('kb-browser-editor')).toBe('workbench')
    expect(surfaceOfPane('kb-panel-p1')).toBe('workbench')
    expect(surfaceOfPane('kb-browser-slot1')).toBe('workbench')
    expect(surfaceOfPane('pane-1')).toBe('free')
  })
})

describe('BrowserUseService listAllTabs & selectTab', () => {
  let mainWc: MockWebContents | null
  let service: BrowserUseService
  let store: ReturnType<typeof createStore>

  beforeEach(() => {
    mockWebContentsMap.clear()
    mainWc = new MockWebContents(1)
    store = createStore({ productMode: 'workbench' })
    service = new BrowserUseService({
      store,
      getMainWindowWebContents: () => (mainWc as unknown as WebContents) ?? null
    })
  })

  it('reconciles renderer tab inventory with live registered panes and omits bogus wcId', async () => {
    const editorWc = new MockWebContents(101, {
      url: 'https://example.com/live',
      title: 'Live Example'
    })
    const aiWc = new MockWebContents(102, {
      url: 'https://chatgpt.com/',
      title: 'ChatGPT'
    })
    const freeWc = new MockWebContents(103, {
      url: 'https://free.example.com/',
      title: 'Free Pane'
    })
    const sidebarWc = new MockWebContents(104, {
      url: 'https://sidebar.example.com/',
      title: 'Sidebar Live'
    })
    mockWebContentsMap.set(101, editorWc)
    mockWebContentsMap.set(102, aiWc)
    mockWebContentsMap.set(103, freeWc)
    mockWebContentsMap.set(104, sidebarWc)

    service.registerPane('kb-browser-editor', 101, 'https://example.com/', {
      kind: 'browser',
      surface: 'workbench'
    })
    service.registerPane('kb-panel-ai1', 102, 'https://chatgpt.com/', {
      kind: 'ai',
      surface: 'workbench',
      label: 'ChatGPT'
    })
    service.registerPane('pane-1', 103, 'https://free.example.com/', {
      kind: 'browser',
      surface: 'free'
    })
    // Deliberately omit explicit surface to verify kb-panel-* fallback classifies as workbench
    service.registerPane('kb-panel-browser1', 104, 'https://sidebar.example.com/', {
      kind: 'browser'
    })

    const promise = service.listAllTabs()
    expect(mainWc?.sent).toHaveLength(1)
    expect(mainWc?.sent[0].channel).toBe('browseruse:list-tabs')
    const req = mainWc?.sent[0].payload as { requestId: string }

    service.handleTabsListed({
      requestId: req.requestId,
      tabs: [
        {
          paneId: 'kb-browser-editor',
          tabId: 'tab-active',
          hostKind: 'editor',
          title: 'Stale Title',
          url: 'https://example.com/',
          status: 'active',
          wcId: 101
        },
        {
          paneId: 'kb-browser-editor',
          tabId: 'tab-bg',
          hostKind: 'editor',
          title: 'Toutiao',
          url: 'https://www.toutiao.com/',
          status: 'background'
        },
        {
          paneId: 'kb-browser-editor',
          tabId: 'tab-hibernated',
          hostKind: 'editor',
          title: 'Old Doc',
          url: 'https://docs.example.com/',
          status: 'hibernated'
        },
        {
          paneId: 'kb-browser-editor',
          tabId: 'tab-start',
          hostKind: 'editor',
          title: '',
          url: '',
          status: 'start-page'
        },
        {
          paneId: 'kb-panel-unregistered',
          tabId: 'tab-ghost',
          hostKind: 'sidebar',
          title: 'Ghost',
          url: 'https://ghost.example.com/',
          status: 'active',
          wcId: 999
        },
        {
          paneId: 'kb-panel-browser1',
          tabId: 'tab-sidebar',
          hostKind: 'sidebar',
          title: 'Sidebar',
          url: 'https://sidebar.example.com/',
          status: 'active',
          wcId: 104
        }
      ]
    })

    const result = await promise
    expect(result.fallbackUsed).toBe(false)
    expect(result.aiPanes.map((p) => p.wcId)).toEqual([102])
    expect(result.browserTabs).toEqual([
      {
        paneId: 'kb-browser-editor',
        tabId: 'tab-active',
        hostKind: 'editor',
        title: 'Live Example',
        url: 'https://example.com/live',
        status: 'active',
        wcId: 101,
        viewport: '1200x800'
      },
      {
        paneId: 'kb-browser-editor',
        tabId: 'tab-bg',
        hostKind: 'editor',
        title: 'Toutiao',
        url: 'https://www.toutiao.com/',
        status: 'background'
      },
      {
        paneId: 'kb-browser-editor',
        tabId: 'tab-hibernated',
        hostKind: 'editor',
        title: 'Old Doc',
        url: 'https://docs.example.com/',
        status: 'hibernated'
      },
      {
        paneId: 'kb-browser-editor',
        tabId: 'tab-start',
        hostKind: 'editor',
        title: '',
        url: '',
        status: 'start-page'
      },
      {
        paneId: 'kb-panel-unregistered',
        tabId: 'tab-ghost',
        hostKind: 'sidebar',
        title: 'Ghost',
        url: 'https://ghost.example.com/',
        status: 'background'
      },
      {
        paneId: 'kb-panel-browser1',
        tabId: 'tab-sidebar',
        hostKind: 'sidebar',
        title: 'Sidebar Live',
        url: 'https://sidebar.example.com/',
        status: 'active',
        wcId: 104,
        viewport: '1200x800'
      }
    ])
  })

  it('falls back to registered active browser panes when main window is unavailable', async () => {
    const editorWc = new MockWebContents(201, {
      url: 'https://fallback.example.com/',
      title: 'Fallback Page'
    })
    mockWebContentsMap.set(201, editorWc)
    service.registerPane('kb-browser-editor', 201, 'https://fallback.example.com/', {
      kind: 'browser',
      surface: 'workbench'
    })
    mainWc = null

    const result = await service.listAllTabs()
    expect(result.fallbackUsed).toBe(true)
    expect(result.browserTabs).toEqual([
      {
        paneId: 'kb-browser-editor',
        tabId: '',
        hostKind: 'editor',
        title: 'Fallback Page',
        url: 'https://fallback.example.com/',
        status: 'active',
        wcId: 201,
        viewport: '1200x800'
      }
    ])
  })

  it('selectTab handles start-page, live tab selection, errors, and unsupported productMode', async () => {
    store.set('productMode', 'multi_ai')
    const unsupported = await service.selectTab('kb-browser-editor', 'tab-1')
    expect(unsupported.ok).toBe(false)

    store.set('productMode', 'workbench')

    // Start-page reply
    const startPromise = service.selectTab('kb-browser-editor', 'tab-start')
    const startReq = mainWc?.sent[0].payload as { requestId: string }
    service.handleTabSelected({
      requestId: startReq.requestId,
      paneId: 'kb-browser-editor',
      tabId: 'tab-start',
      startPage: true,
      title: '',
      url: ''
    })
    expect(await startPromise).toEqual({
      ok: true,
      paneId: 'kb-browser-editor',
      tabId: 'tab-start',
      url: '',
      title: '',
      startPage: true
    })

    // Normal tab selection updates lastTargetWcId and returns live url/title
    const targetWc = new MockWebContents(301, {
      url: 'https://www.toutiao.com/',
      title: '今日头条',
      loading: false
    })
    mockWebContentsMap.set(301, targetWc)
    service.registerPane('kb-browser-editor', 301, 'https://www.toutiao.com/', {
      kind: 'browser',
      surface: 'workbench'
    })

    const selectPromise = service.selectTab('kb-browser-editor', 'tab-toutiao')
    const selectReq = mainWc?.sent[1].payload as { requestId: string; paneId: string; tabId: string }
    expect(selectReq.paneId).toBe('kb-browser-editor')
    expect(selectReq.tabId).toBe('tab-toutiao')
    service.handleTabSelected({
      requestId: selectReq.requestId,
      paneId: 'kb-browser-editor',
      tabId: 'tab-toutiao',
      wcId: 301,
      url: 'https://www.toutiao.com/',
      title: '今日头条'
    })
    const selected = await selectPromise
    expect(selected).toEqual({
      ok: true,
      paneId: 'kb-browser-editor',
      tabId: 'tab-toutiao',
      wcId: 301,
      url: 'https://www.toutiao.com/',
      title: '今日头条',
      startPage: false
    })

    // Verify lastTargetWcId updated by resolving implicitly
    const implicit = await service.resolveTarget(undefined, false)
    expect(implicit.ok).toBe(true)
    if (implicit.ok) expect(implicit.target.wcId).toBe(301)

    // Error reply
    const errPromise = service.selectTab('kb-browser-editor', 'missing-tab')
    const errReq = mainWc?.sent[2].payload as { requestId: string }
    service.handleTabSelected({
      requestId: errReq.requestId,
      paneId: 'kb-browser-editor',
      tabId: 'missing-tab',
      error: '未找到编辑区网页标签: missing-tab'
    })
    expect(await errPromise).toEqual({
      ok: false,
      error: '未找到编辑区网页标签: missing-tab'
    })
  })
})
