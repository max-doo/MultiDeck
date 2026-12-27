import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canvasDocKeyOf, useCanvasDocStore } from '../components/workbench/canvas/canvasDocStore'
import { registerCanvasHandle, requestAddExcerptToCanvas } from '../components/workbench/canvas/canvasCaptureBus'

const path = ['D:/test', 'draft.canvas'] as const
const key = 'd:/test::draft.canvas'
const store = useCanvasDocStore.getState
const entry = () => store().entries[key]
const read = vi.fn()
const save = vi.fn()
const data = (revision: string, content = '{}') => ({ success: true, data: { revision, content } })
const saved = (revision: string) => ({ success: true, data: { revision, saved: true } })
const edit = (id: string) => store().applyMutation(...path, (draft) => {
  draft.nodes.push({ id, type: 'text', text: id, x: 0, y: 0, width: 100, height: 90 })
})

beforeEach(() => {
  vi.useFakeTimers()
  read.mockResolvedValue(data('base'))
  vi.stubGlobal('window', { api: { platform: 'win32', workbench: {
    canvasRead: read,
    canvasSave: save,
    canvasRuns: async () => ({ success: true, data: [] })
  } } })
})

afterEach(() => {
  useCanvasDocStore.setState({ entries: {} })
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

describe('画布共享文档', () => {
  it('Windows 路径大小写归并，Linux 保留文件名大小写', () => {
    expect(canvasDocKeyOf('D:/test', 'A.canvas')).toBe(canvasDocKeyOf('d:/test', 'a.canvas'))
    vi.stubGlobal('window', { api: { platform: 'linux' } })
    expect(canvasDocKeyOf('/tmp/test', 'A.canvas')).not.toBe(canvasDocKeyOf('/tmp/test', 'a.canvas'))
  })

  it('同一毫秒提交两次修改，多个并发刷新等待最终版本，只串行写两次', async () => {
    await store().ensureLoaded(...path)
    let release!: () => void
    save.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve(saved('first'))
    })).mockResolvedValue(saved('last'))
    edit('one')
    const first = store().flushSave(...path)
    edit('two')
    const more = [store().flushSave(...path), store().flushSave(...path)]
    expect(save).toHaveBeenCalledTimes(1)
    release()
    expect(await Promise.all([first, ...more])).toEqual([true, true, true])
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1][3]).toBe('first')
    expect(JSON.parse(save.mock.calls[1][2]).nodes).toHaveLength(2)
    expect(entry()).toMatchObject({ revision: 'last', dirty: false, saving: false })
  })

  it('读失败不产生空白覆盖，原文件修复后可以重新加载', async () => {
    read.mockResolvedValueOnce({ success: false, error: '读取失败' })
    await store().ensureLoaded(...path)
    edit('ignored')
    await vi.advanceTimersByTimeAsync(800)
    expect(save).not.toHaveBeenCalled()
    expect(entry().dirty).toBe(false)
    await store().ensureLoaded(...path)
    expect(entry().loadError).toBeNull()
  })

  it('写入异常保留脏状态，重试成功后外部替换清空过期撤销历史', async () => {
    await store().ensureLoaded(...path)
    edit('local')
    save.mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(saved('new'))
    expect(await store().flushSave(...path)).toBe(false)
    expect(entry()).toMatchObject({ dirty: true, saving: false, saveError: 'Error: disk full' })
    expect(await store().flushSave(...path)).toBe(true)
    read.mockResolvedValue(data('external'))
    await store().handleExternalChange(...path)
    expect(store().undo(...path)).toBe(false)
    expect(entry().doc.nodes).toHaveLength(0)
  })

  it('冲突期间自动保存不能重试覆盖，重新加载失败仍保留本地改动', async () => {
    await store().ensureLoaded(...path)
    edit('local')
    read.mockResolvedValueOnce(data('other')).mockRejectedValueOnce(new Error('offline'))
    await store().handleExternalChange(...path)
    await store().resolveConflictReload(...path)
    await vi.advanceTimersByTimeAsync(800)
    expect(save).not.toHaveBeenCalled()
    expect(entry().doc.nodes[0].id).toBe('local')
    expect(entry().dirty).toBe(true)
  })

  it('先到终态后到启动响应不能使已取消任务复活', async () => {
    await store().ensureLoaded(...path)
    const meta = { runId: 'r', workspaceRoot: path[0], canvasPath: path[1], nodeId: 'n', clientRequestId: 'req', createdAt: 1 }
    store().applyRunEvent({ ...meta, seq: 2, phase: 'cancelled' })
    store().registerStartedRun({ ...meta, modelLabel: 'test', prompt: '', preview: '', phase: 'preparing', seq: 1, updatedAt: 1 })
    expect(entry().runs.r.phase).toBe('cancelled')
    expect(entry().activeRunByNode.n).toBeUndefined()
    save.mockResolvedValue(saved('done'))
    await store().flushSave(...path)
  })

  it('显式指定工作区时不向其他库投递摘录', () => {
    const addExcerpt = vi.fn()
    const unregister = registerCanvasHandle('a', {
      workspacePath: path[0], canvasPath: path[1], addFiles: vi.fn(), addExcerpt, lastActiveAt: 1
    })
    try {
      expect(requestAddExcerptToCanvas('text', { type: 'browser' }, 'D:/other')).toBe(false)
      expect(addExcerpt).not.toHaveBeenCalled()
      expect(requestAddExcerptToCanvas('text', { type: 'browser' }, path[0])).toBe(true)
      expect(addExcerpt).toHaveBeenCalledOnce()
    } finally {
      unregister()
    }
  })
})
