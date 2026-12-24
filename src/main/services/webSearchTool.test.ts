import { beforeEach, describe, expect, it, vi } from 'vitest'

const submitMock = vi.fn()
const getViewMock = vi.fn()
const getResultMock = vi.fn()
const listMock = vi.fn()
const capabilitiesMock = vi.fn()
const serpSearchMock = vi.fn()

vi.mock('./AgentTaskService', () => ({
  agentTaskService: {
    submit: (...args: unknown[]) => submitMock(...args),
    getView: (...args: unknown[]) => getViewMock(...args),
    getResult: (...args: unknown[]) => getResultMock(...args),
    list: (...args: unknown[]) => listMock(...args),
    capabilities: (...args: unknown[]) => capabilitiesMock(...args),
    cancel: vi.fn().mockResolvedValue(null)
  }
}))

vi.mock('./serpFallback', () => ({
  serpSearch: (...args: unknown[]) => serpSearchMock(...args),
  formatSerpAnswer: (_q: string, engine: string, results: Array<{ url: string }>) =>
    `SERP(${engine}):${results.map((r) => r.url).join(',')}`
}))

const createWebSearchToolPromise = vi.hoisted(async () => {
  const vm = await import('node:vm')
  const loader = vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER
  const nativeImport = vm.runInNewContext('(s) => import(s)', Object.create(null), {
    importModuleDynamically: loader
  }) as (s: string) => Promise<unknown>
  const NativeFunction = globalThis.Function
  globalThis.Function = new Proxy(NativeFunction, {
    construct(target, argArray) {
      if (argArray.length === 2 && argArray[1] === 'return import(s)') {
        return nativeImport
      }
      return Reflect.construct(target, argArray)
    }
  }) as unknown as FunctionConstructor
  try {
    return (await import('./webSearchTool')).createWebSearchTool
  } finally {
    globalThis.Function = NativeFunction
  }
})

async function runTool(params: Record<string, unknown>, defaultPlatform = 'auto') {
  const createWebSearchTool = await createWebSearchToolPromise
  const tool = (await createWebSearchTool({
    getDefaultPlatform: () => defaultPlatform
  })) as unknown as {
    execute: (
      id: string,
      params: Record<string, unknown>,
      signal?: AbortSignal
    ) => Promise<{ isError?: boolean; details?: Record<string, unknown>; structuredContent?: { platform: string } }>
  }
  return tool.execute('call-1', params, undefined)
}

describe('webSearchTool execute platform fallback', () => {
  beforeEach(() => {
    submitMock.mockReset()
    getViewMock.mockReset()
    getResultMock.mockReset()
    listMock.mockReset()
    capabilitiesMock.mockReset()
    serpSearchMock.mockReset()
    listMock.mockResolvedValue([])
    getResultMock.mockResolvedValue({ reply: '答案 https://example.com/a', replyFile: undefined })
  })

  it('uses configured default platform when caller omits platform or passes auto, then cascades on auth failure', async () => {
    capabilitiesMock.mockResolvedValue([
      { id: 'perplexity', signedIn: true, busySignal: 'adapted' },
      { id: 'chatgpt', signedIn: true, busySignal: 'adapted' }
    ])
    submitMock
      .mockResolvedValueOnce({ success: false, code: 'AUTH_REQUIRED', error: '未登录' })
      .mockResolvedValueOnce({ success: true, data: { taskId: 't2' } })
    getViewMock.mockResolvedValue({ taskId: 't2', phase: 'done', platform: 'chatgpt' })

    const res = await runTool({}, 'perplexity')
    expect(submitMock.mock.calls[0][0].platform).toBe('perplexity')
    expect(submitMock.mock.calls[1][0].platform).toBe('chatgpt')
    expect(res.structuredContent?.platform).toBe('chatgpt')
    expect(serpSearchMock).not.toHaveBeenCalled()

    submitMock.mockClear()
    submitMock.mockResolvedValueOnce({ success: true, data: { taskId: 't3' } })
    getViewMock.mockResolvedValue({ taskId: 't3', phase: 'done', platform: 'perplexity' })
    await runTool({ platform: 'auto' }, 'perplexity')
    expect(submitMock.mock.calls[0][0].platform).toBe('perplexity')
  })

  it('cascades when model explicitly specifies a platform that fails auth', async () => {
    capabilitiesMock.mockResolvedValue([
      { id: 'kimi', signedIn: true, busySignal: 'adapted' },
      { id: 'chatgpt', signedIn: true, busySignal: 'adapted' }
    ])
    submitMock
      .mockResolvedValueOnce({ success: false, code: 'AUTH_REQUIRED', error: 'kimi 未登录' })
      .mockResolvedValueOnce({ success: true, data: { taskId: 't4' } })
    getViewMock.mockResolvedValue({ taskId: 't4', phase: 'done', platform: 'chatgpt' })

    const res = await runTool({ platform: 'kimi' })
    expect(submitMock.mock.calls[0][0].platform).toBe('kimi')
    expect(submitMock.mock.calls[1][0].platform).toBe('chatgpt')
    expect(res.structuredContent?.platform).toBe('chatgpt')
  })

  it('falls back to SERP for non-research searches when all candidate platforms fail auth', async () => {
    capabilitiesMock.mockResolvedValue([
      { id: 'chatgpt', signedIn: true, busySignal: 'adapted' },
      { id: 'perplexity', signedIn: true, busySignal: 'adapted' }
    ])
    submitMock.mockResolvedValue({ success: false, code: 'AUTH_REQUIRED', error: '未登录' })
    serpSearchMock.mockResolvedValue({ engine: 'duckduckgo', results: [{ url: 'https://a.test', title: 'A', snippet: '' }] })

    const res = await runTool({}, 'perplexity')
    expect(submitMock).toHaveBeenCalledTimes(2)
    expect(serpSearchMock).toHaveBeenCalledOnce()
    expect(res.structuredContent?.platform).toBe('serp:duckduckgo')
  })

  it('does not use SERP for research=true and returns explicit error', async () => {
    capabilitiesMock.mockResolvedValue([
      { id: 'chatgpt', signedIn: true, deepResearch: true, busySignal: 'adapted' }
    ])
    submitMock.mockResolvedValue({ success: false, code: 'AUTH_REQUIRED', error: '未登录' })
    const res = await runTool({ research: true }, 'chatgpt')
    expect(res.isError).toBe(true)
    expect(serpSearchMock).not.toHaveBeenCalled()
  })

  it('builtin mode skips AI platforms entirely and returns SERP results directly', async () => {
    serpSearchMock.mockResolvedValue({ engine: 'bing', results: [{ url: 'https://b.test', title: 'B', snippet: 's' }] })
    const res = await runTool({}, 'builtin')
    expect(submitMock).not.toHaveBeenCalled()
    expect(capabilitiesMock).not.toHaveBeenCalled()
    expect(serpSearchMock).toHaveBeenCalledOnce()
    expect(res.structuredContent?.platform).toBe('serp:bing')
  })

  it('explicit platform=builtin overrides configured AI default platform', async () => {
    serpSearchMock.mockResolvedValue({ engine: 'duckduckgo', results: [{ url: 'https://c.test', title: 'C', snippet: 's' }] })
    const res = await runTool({ platform: 'builtin' }, 'chatgpt')
    expect(submitMock).not.toHaveBeenCalled()
    expect(res.structuredContent?.platform).toBe('serp:duckduckgo')
  })
})
