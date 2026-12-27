import { describe, expect, it } from 'vitest'
import type { AgentApprovalRequest, AgentSessionSummary } from '../../types/agent'
import { applyAgentTaskRunningEvent, applyAgentTaskSnapshot, beginAgentTaskSnapshot, buildAgentTaskRows, formatAgentTaskElapsed, useGlobalAgentTaskStore } from './agentTaskCenter'
const base = (id: string, cwd: string, isRunning?: boolean): AgentSessionSummary => ({ id, title: id, cwd, isRunning, createdAt: 1, updatedAt: 2, runStartedAt: isRunning ? 1000 : undefined })
const approval = (id:string): AgentApprovalRequest => ({ sessionId:id, requestId:'request-'+id, toolCallId:'call-'+id, toolName:'bash', args:{}, reason:'needs review' })

describe('cross-workspace task center', () => {
  it('deduplicates ids, prioritizes approval, includes current and foreign working directories', () => {
    const summaries = [base('a','D:/a',true),base('b','D:/b',true),base('c','D:/c',false)]
    const tasks = buildAgentTaskRows({a:{id:'a',running:true,summary:summaries[0]},b:{id:'b',running:true}}, summaries,new Map([['b',[approval('b'),approval('b')]]]))
    expect(tasks.map(t=>[t.id,t.state,t.cwd])).toEqual([['b','approval','D:/b'],['a','running','D:/a']])
    expect(tasks[0].pendingApprovalCount).toBe(2)
  })
  it('keeps actual pending approval if running event has not been observed, removes it when settled', () => {
    const entries = {}
    const pending = new Map([['p', [approval('p')]]])
    expect(buildAgentTaskRows(entries,[base('p','D:/p')],pending)[0]).toMatchObject({id:'p',state:'approval',cwd:'D:/p'})
    expect(buildAgentTaskRows(entries,[base('p','D:/p')],new Map())).toEqual([])
  })
  it('rejects stale snapshot resurrecting a completed or cancelled task', () => {
    applyAgentTaskSnapshot([],beginAgentTaskSnapshot())
    const older = beginAgentTaskSnapshot()
    applyAgentTaskRunningEvent('a',true,1000)
    applyAgentTaskRunningEvent('a',false,2000)
    applyAgentTaskSnapshot([base('a','D:/a',true)],older)
    expect(useGlobalAgentTaskStore.getState().entries).toEqual({})
  })
  it('preserves start event against stale snapshot, correctly settles subsequent snapshot', () => {
    applyAgentTaskSnapshot([],beginAgentTaskSnapshot())
    const older = beginAgentTaskSnapshot()
    applyAgentTaskRunningEvent('b',true,1234)
    applyAgentTaskSnapshot([],older)
    expect(useGlobalAgentTaskStore.getState().entries.b.startedAt).toBe(1234)
    const newer = beginAgentTaskSnapshot()
    applyAgentTaskSnapshot([base('b','D:/b',true)],newer)
    expect(useGlobalAgentTaskStore.getState().entries.b.startedAt).toBe(1000)
    applyAgentTaskSnapshot([base('b','D:/b',false)],beginAgentTaskSnapshot())
    expect(useGlobalAgentTaskStore.getState().entries).toEqual({})
  })
  it('uses real run start time only; missing start renders no elapsed estimate', () => {
    expect(formatAgentTaskElapsed(undefined,1000)).toBeNull()
    expect(formatAgentTaskElapsed(1000,27000)).toBe('26 秒')
    expect(formatAgentTaskElapsed(1000,121000)).toBe('2 分钟')
  })
})
