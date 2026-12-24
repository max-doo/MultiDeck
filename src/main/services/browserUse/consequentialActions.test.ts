import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockWebContentsMap = vi.hoisted(() => new Map<number, MockWebContents>())
const capturedHooks = vi.hoisted(
  () =>
    ({
      resolve: null,
      record: null
    }) as {
      resolve: ((toolName: string, args: Record<string, unknown>) => {
        domain: string
        sensitiveCategory: string | null
        consequential?: { category: string; matched: string; label: string } | null
        verdict: 'allow' | 'ask' | 'deny'
        reason?: string
        elementLabel?: string
      } | null) | null
      record: ((toolName: string, args: Record<string, unknown>, decision: 'allow' | 'always' | 'deny') => void) | null
    }
)

class MockWebContents extends EventEmitter {
  public destroyed = false
  public url = ''
  public title = ''
  public session = { on: vi.fn() }

  constructor(
    public readonly id: number,
    options?: { url?: string; title?: string }
  ) {
    super()
    this.url = options?.url ?? ''
    this.title = options?.title ?? ''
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
    return false
  }
  executeJavaScript(): Promise<unknown> {
    return Promise.resolve(null)
  }
  send(): void {
    // no-op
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

vi.mock('../PermissionEngine', () => ({
  registerBrowserPermissionHooks: (hooks: typeof capturedHooks) => {
    capturedHooks.resolve = hooks.resolve
    capturedHooks.record = hooks.record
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

import { detectConsequentialAction } from './consequentialActions'
import { BrowserUseService } from './BrowserUseService'
import type { DomSnapshot } from './serializerTypes'

describe('detectConsequentialAction', () => {
  it('detects genuine irreversible action buttons and short action links', () => {
    const buttonCases: Array<[string, string]> = [
      ['发布', 'publish'],
      ['确认发布', 'publish'],
      ['发表', 'publish'],
      ['立即购买', 'payment'],
      ['提交订单', 'payment'],
      ['立即支付', 'payment'],
      ['去结算', 'payment'],
      ['转账', 'payment'],
      ['删除', 'destructive'],
      ['永久删除', 'destructive'],
      ['同意授权', 'authorization'],
      ['确认买入', 'financial'],
      ['Pay now', 'payment'],
      ['Checkout', 'payment'],
      ['Delete', 'destructive'],
      ['Publish', 'publish'],
      ['Send message', 'publish']
    ]
    for (const [text, expectedCategory] of buttonCases) {
      const match = detectConsequentialAction({ tag: 'button', text })
      expect(match?.category, `button "${text}"`).toBe(expectedCategory)
    }

    // Short navigable action links stay protected
    expect(detectConsequentialAction({ tag: 'a', href: '/checkout', text: '去结算' })?.category).toBe('payment')
    expect(detectConsequentialAction({ tag: 'a', href: '/pay', text: '立即支付' })?.category).toBe('payment')
    expect(detectConsequentialAction({ tag: 'a', href: '/pay', text: 'Pay now' })?.category).toBe('payment')
    expect(detectConsequentialAction({ tag: 'a', href: '/delete', text: '删除' })?.category).toBe('destructive')

    // Non-navigable pseudo-button links behave like controls
    expect(detectConsequentialAction({ tag: 'a', href: '#', text: '删除' })?.category).toBe('destructive')
    expect(detectConsequentialAction({ tag: 'a', href: 'javascript:void(0)', text: '发布' })?.category).toBe('publish')

    // Mixed label: descriptive word stripped while real action word still triggers
    expect(detectConsequentialAction({ tag: 'button', text: '删除已发布文章' })?.category).toBe('destructive')

    // Plain string compatibility
    expect(detectConsequentialAction('确认发布')?.category).toBe('publish')
  })

  it('does not false-positive on article links, news headlines, metadata, or passive labels', () => {
    // Exact Toutiao screenshot regression case
    expect(
      detectConsequentialAction({
        tag: 'a',
        href: '/article/7722803125102379563/',
        text: '2026最硬核的声音，一次听够！',
        ariaLabel: '2026最硬核的声音，一次听够！，234阅读，2小时前发布'
      })
    ).toBeNull()

    // News / content links
    expect(detectConsequentialAction({ tag: 'a', href: '/news/1', text: '上海交大团队发布最新研究成果' })).toBeNull()
    expect(detectConsequentialAction({ tag: 'a', href: '/news/2', text: '微信支付新规' })).toBeNull()
    expect(detectConsequentialAction({ tag: 'a', href: '/docs/git', text: '如何删除本地分支' })).toBeNull()
    expect(detectConsequentialAction({ tag: 'a', href: '/account/shanghai', text: '上海发布' })).toBeNull()

    // Passive / status / settings controls
    for (const label of ['已发布', '发布时间', '支付方式', '支付宝', '授权管理', '已删除', 'Published 2 hours ago', 'Payment methods']) {
      expect(detectConsequentialAction({ tag: 'button', text: label }), `passive "${label}"`).toBeNull()
    }

    // Long content card div
    expect(
      detectConsequentialAction({
        tag: 'div',
        text: '这是一篇关于如何正确发布开源项目以及删除废弃分支并完成授权管理的完整长文本卡片摘要内容'
      })
    ).toBeNull()

    // AI pane exemption for send message
    expect(detectConsequentialAction({ tag: 'button', text: 'Send message' }, { isAiPane: true })).toBeNull()
  })
})

describe('BrowserUseService permission hook integration', () => {
  beforeEach(() => {
    mockWebContentsMap.clear()
    capturedHooks.resolve = null
    capturedHooks.record = null
  })

  it('allows clicking article links on an authorized domain and checks browser_type only when submit=true', () => {
    const data = new Map<string, unknown>([['productMode', 'workbench']])
    const store = {
      get: (key: string) => data.get(key),
      set: (key: string, value: unknown) => {
        data.set(key, value)
      }
    }
    const service = new BrowserUseService({
      store,
      getMainWindowWebContents: () => null
    })
    const wc = new MockWebContents(401, { url: 'https://www.toutiao.com/', title: '今日头条' })
    mockWebContentsMap.set(401, wc)
    service.registerPane('kb-browser-editor', 401, 'https://www.toutiao.com/', {
      kind: 'browser',
      surface: 'workbench'
    })

    const fakeSnapshot: DomSnapshot = {
      url: 'https://www.toutiao.com/',
      title: '今日头条',
      page: 1,
      totalPages: 1,
      viewport: { width: 1200, height: 800, scrollY: 0, docHeight: 2000 },
      stats: {
        nodesVisited: 10,
        interactiveCount: 2,
        outOfBandInteractiveCount: 0,
        llmTextChars: 100,
        approxTokens: 30,
        truncated: false,
        paginated: false,
        overThreshold: false,
        elapsedMs: 1
      },
      llmText: '[0]<a> 2026最硬核的声音\n[1]<textarea> 发布评论',
      elements: [
        {
          index: 0,
          tag: 'a',
          kind: 'tag',
          x: 100,
          y: 100,
          width: 300,
          height: 40,
          inViewport: true,
          xpath: '//a[1]',
          scopePath: [],
          href: '/article/7722803125102379563/',
          text: '2026最硬核的声音，一次听够！',
          ariaLabel: '2026最硬核的声音，一次听够！，234阅读，2小时前发布'
        },
        {
          index: 1,
          tag: 'textarea',
          kind: 'tag',
          x: 100,
          y: 200,
          width: 300,
          height: 80,
          inViewport: true,
          xpath: '//textarea[1]',
          scopePath: [],
          ariaLabel: '发布'
        }
      ]
    }
    ;(service as unknown as { storeSnapshot: (wcId: number, s: DomSnapshot) => DomSnapshot }).storeSnapshot(
      401,
      fakeSnapshot
    )

    // Session-allow toutiao.com
    capturedHooks.record?.('browser_navigate', { wcId: 401, url: 'https://www.toutiao.com/' }, 'allow')

    // Article link click with "2小时前发布" aria-label should be allowed without consequential block
    const clickVerdict = capturedHooks.resolve?.('browser_click', { wcId: 401, index: 0 })
    expect(clickVerdict?.consequential).toBeNull()
    expect(clickVerdict?.verdict).toBe('allow')

    // browser_type without submit=true should NOT trigger consequential block
    const typeNoSubmit = capturedHooks.resolve?.('browser_type', { wcId: 401, index: 1, text: 'hello', submit: false })
    expect(typeNoSubmit?.consequential).toBeNull()
    expect(typeNoSubmit?.verdict).toBe('allow')

    // browser_type with submit=true MUST trigger consequential confirmation
    const typeSubmit = capturedHooks.resolve?.('browser_type', { wcId: 401, index: 1, text: 'hello', submit: true })
    expect(typeSubmit?.consequential?.category).toBe('publish')
    expect(typeSubmit?.verdict).toBe('ask')
  })
})
