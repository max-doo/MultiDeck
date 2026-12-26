import type { AgentSessionEvent } from '@earendil-works/pi-coding-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSessionEvents } from './AgentSessionEvents'
import { resolveQueuedText, type QueueDisplayState } from './sessionMessages'

function setup(queue?: QueueDisplayState) {
  const send = vi.fn()
  const getSessionStatus = vi.fn(() => null)
  const events = new AgentSessionEvents({
    sessionsDir: '',
    getWebContents: () => ({ send, isDestroyed: () => false }),
    getQueue: () => queue,
    getSessionStatus
  })
  return { events, send, getSessionStatus }
}

describe('会话事件转发', () => {
  afterEach(() => { vi.useRealTimers() })

  it('同一会话仅保留最后一次更新，结束前刷出，销毁时取消其他定时器', () => {
    vi.useFakeTimers()
    const { events, send, getSessionStatus } = setup()
    const update = { type: 'message_update' } as AgentSessionEvent
    const latest = { ...update }
    events.forward('a', update)
    events.forward('a', latest)
    events.forward('b', update)
    expect(send).not.toHaveBeenCalled()
    events.forward('a', { type: 'agent_end', messages: [], willRetry: false })
    expect(send.mock.calls[0][1].event).toBe(latest)
    expect(send.mock.calls[1][1].event.type).toBe('agent_end')
    expect(getSessionStatus).toHaveBeenCalledExactlyOnceWith('a')
    events.dispose()
    vi.advanceTimersByTime(100)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('Worker 消息归到父会话，保留来源且不推送父会话状态', () => {
    const { events, send, getSessionStatus } = setup()
    events.forward('child', { type: 'agent_end', messages: [], willRetry: false }, {
      emitSessionId: 'parent',
      attribution: {
        workerId: 'w', workerSessionId: 'child',
        workerMeta: { type: 'worker', parentSessionId: 'parent', description: 'test' }
      }
    })
    expect(send).toHaveBeenCalledWith('agent:event', {
      sessionId: 'parent',
      event: expect.objectContaining({ workerId: 'w', workerSessionId: 'child' })
    })
    expect(getSessionStatus).not.toHaveBeenCalled()
  })

  it('队列缩短后图片仍匹配，预览不消费待还原的原始输入', () => {
    const images = [{ data: 'YQ==', mimeType: 'image/png' }]
    const queue = {
      pendingRawUserInputs: [{ rawInput: 'original', matchesExpanded: (s: string) => s === 'expanded' }],
      queuedShadowSteer: [{ text: 'first' }, { text: 'expanded', images }]
    }
    const { events, send } = setup(queue)
    events.forward('a', { type: 'queue_update', steering: ['expanded'], followUp: [] })
    expect(send.mock.calls[0][1].event).toMatchObject({ steering: ['original'], steeringImages: [images] })
    expect(queue.pendingRawUserInputs).toHaveLength(1)
    expect(resolveQueuedText(queue, 'expanded', true)).toBe('original')
    expect(queue.pendingRawUserInputs).toHaveLength(0)
  })
})
