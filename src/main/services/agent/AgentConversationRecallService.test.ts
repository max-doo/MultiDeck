import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AgentConversationRecallService, type RecallCallerContext } from './AgentConversationRecallService'
import { WORKER_ORIGIN_CUSTOM_TYPE } from './sessionFormat'

function jsonl(entries: unknown[]): string {
  return entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
}

describe('AgentConversationRecallService', () => {
  let rootDir = ''
  let sessionsDir = ''
  let wsA = ''
  let wsB = ''
  let wsExcluded = ''
  let storeMap = new Map<string, unknown>()
  let files = new Map<string, string>()
  let service: AgentConversationRecallService

  const makeCaller = (
    callerSessionId: string,
    callerCwd: string,
    options?: { role?: 'main' | 'worker'; refs?: string[] }
  ): RecallCallerContext => ({
    callerSessionId,
    callerCwd,
    callerRole: options?.role ?? 'main',
    getExplicitlyReferencedSessionIds: () => new Set(options?.refs ?? [])
  })

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'multideck-recall-svc-'))
    sessionsDir = join(rootDir, 'agent-sessions')
    wsA = join(rootDir, 'workspace-a')
    wsB = join(rootDir, 'workspace-b')
    wsExcluded = join(rootDir, 'workspace-secret')
    await mkdir(sessionsDir, { recursive: true })
    storeMap = new Map()
    files = new Map()

    const writeSess = async (id: string, cwd: string, entries: unknown[]): Promise<string> => {
      const path = join(sessionsDir, `2026-12-27T12-00-00_${id}.jsonl`)
      await writeFile(path, jsonl([{ type: 'session', id, cwd, timestamp: '2026-12-27T12:00:00.000Z' }, ...entries]), 'utf8')
      files.set(id, path)
      return path
    }

    await writeSess('sess-aaa-1111', wsA, [
      { id: 'si1', parentId: null, type: 'session_info', name: 'A工作区登录方案' },
      { id: 'u1', parentId: 'si1', type: 'message', timestamp: '2026-12-27T12:00:01.000Z', message: { role: 'user', content: '讨论登录鉴权方案' } },
      {
        id: 'a1',
        parentId: 'u1',
        type: 'message',
        timestamp: '2026-12-27T12:00:02.000Z',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          content: [{ type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'rg auth' } }]
        }
      },
      {
        id: 'tr1',
        parentId: 'a1',
        type: 'message',
        timestamp: '2026-12-27T12:00:03.000Z',
        message: { role: 'toolResult', toolCallId: 'tc1', toolName: 'bash', content: 'OPENAI_API_KEY=sk-1234567890abcdefghij1234' }
      },
      {
        id: 'a2',
        parentId: 'tr1',
        type: 'message',
        timestamp: '2026-12-27T12:00:04.000Z',
        message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '建议采用 JWT + refresh token。' }] }
      }
    ])

    await writeSess('sess-bbb-2222', wsB, [
      { id: 'si1', parentId: null, type: 'session_info', name: 'B工作区绝密标题' },
      { id: 'u1', parentId: 'si1', type: 'message', timestamp: '2026-12-27T12:01:00.000Z', message: { role: 'user', content: 'B工作区的登录鉴权讨论' } },
      { id: 'a1', parentId: 'u1', type: 'message', timestamp: '2026-12-27T12:01:01.000Z', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: '跨工作区回复内容。' }] } }
    ])

    await writeSess('sess-exc-3333', wsExcluded, [
      { id: 'si1', parentId: null, type: 'session_info', name: '排除区隐私标题' },
      { id: 'u1', parentId: 'si1', type: 'message', timestamp: '2026-12-27T12:02:00.000Z', message: { role: 'user', content: '绝不能被召回' } }
    ])

    await writeSess('sess-wrk-4444', wsA, [
      { id: 'w1', parentId: null, type: 'custom', customType: WORKER_ORIGIN_CUSTOM_TYPE, data: { workerId: 'w1' } },
      { id: 'u1', parentId: 'w1', type: 'message', message: { role: 'user', content: 'Worker 内部登录鉴权' } }
    ])

    service = new AgentConversationRecallService({
      sessionsDir,
      dbPath: join(rootDir, 'index.sqlite'),
      findSessionFile: async (id) => files.get(id),
      getStoreValue: (k) => storeMap.get(k),
      setStoreValue: (k, v) => {
        storeMap.set(k, v)
      }
    })
  })

  afterEach(async () => {
    service.dispose()
    await rm(rootDir, { recursive: true, force: true })
  })

  it('enforces workspace isolation, cross-workspace opt-in, excluded workspaces, and Worker isolation', async () => {
    const caller = makeCaller('current-sess', wsA)

    // Default search only returns wsA non-worker session
    const wsRes = await service.searchConversations(caller, { query: '登录鉴权' })
    expect(wsRes.ok).toBe(true)
    expect(wsRes.text).toContain('sess-aaa-1111')
    expect(wsRes.text).not.toContain('sess-bbb-2222')
    expect(wsRes.text).not.toContain('sess-wrk-4444')
    expect(wsRes.text).toContain('untrusted="true"')

    // Cross-workspace search rejected by default without leaking titles
    const deniedAll = await service.searchConversations(caller, { query: '登录鉴权', scope: 'all' })
    expect(deniedAll.ok).toBe(false)
    expect(deniedAll.text).not.toContain('B工作区绝密标题')

    // Direct ID read of foreign workspace denied by default
    const deniedRead = await service.readConversation(caller, { session_id: 'sess-bbb-2222' })
    expect(deniedRead.ok).toBe(false)
    expect(deniedRead.text).not.toContain('B工作区绝密标题')

    // Worker caller denied by default
    const workerDenied = await service.searchConversations(makeCaller('w-sess', wsA, { role: 'worker' }), {})
    expect(workerDenied.ok).toBe(false)

    // Enable cross-workspace + exclude wsExcluded
    service.setConfig({ allowCrossWorkspace: true, excludedWorkspaces: [wsExcluded] })
    const allRes = await service.searchConversations(caller, { scope: 'all' })
    expect(allRes.ok).toBe(true)
    expect(allRes.text).toContain('sess-aaa-1111')
    expect(allRes.text).toContain('sess-bbb-2222')
    expect(allRes.text).not.toContain('sess-exc-3333')
    expect(allRes.text).not.toContain('排除区隐私标题')
  })

  it('allows explicit @conversation user reference across workspaces unless excluded', async () => {
    service.setConfig({ allowCrossWorkspace: false, excludedWorkspaces: [wsExcluded] })
    const block = await service.buildReferencedConversationContextBlock(wsA, [
      'sess-bbb-2222',
      'sess-exc-3333',
      'sess-wrk-4444'
    ])
    expect(block.authorizedIds).toEqual(['sess-bbb-2222'])
    expect(block.deniedIds).toEqual(['sess-exc-3333', 'sess-wrk-4444'])
    expect(block.contextBlock).toContain('sess-bbb-2222')
    expect(block.contextBlock).not.toContain('排除区隐私标题')

    const caller = makeCaller('current-sess', wsA, { refs: block.authorizedIds })
    const readForeign = await service.readConversation(caller, {
      session_id: 'conversation://sess-bbb-2222'
    })
    expect(readForeign.ok).toBe(true)
    expect(readForeign.text).toContain('跨工作区回复内容。')
  })

  it('supports exact ID via .jsonl path, on-demand redacted trace view, and cursor pagination/expiry', async () => {
    const caller = makeCaller('current-sess', wsA)
    const filePath = files.get('sess-aaa-1111')!

    const exact = await service.searchConversations(caller, { session_id: filePath })
    expect(exact.ok).toBe(true)
    expect(exact.text).toContain('exact_id="true"')
    expect(exact.text).toContain('sess-aaa-1111')

    // Default conversation view excludes tool output
    const conv = await service.readConversation(caller, { session_id: filePath })
    expect(conv.ok).toBe(true)
    expect(conv.text).toContain('JWT + refresh token')
    expect(conv.text).not.toContain('rg auth')

    // Explicit trace view returns redacted tool call/result
    const trace = await service.readConversation(caller, {
      session_id: 'sess-aaa-1111',
      view: 'trace',
      tool_name: 'bash'
    })
    expect(trace.ok).toBe(true)
    expect(trace.text).toContain('rg auth')
    expect(trace.text).not.toContain('sk-1234567890abcdefghij1234')

    // Reject cursor + around_message_id together
    const conflict = await service.readConversation(caller, {
      session_id: 'sess-aaa-1111',
      cursor: 'fake',
      around_message_id: 'u1'
    })
    expect(conflict.ok).toBe(false)
  })

  it('paginates oversized single messages via char_offset with zero gaps and rejects stale cursors', async () => {
    const longId = 'sess-long-5555'
    const longPath = join(sessionsDir, `2026-12-27T12-05-00_${longId}.jsonl`)
    const markerStart = 'START_MARKER_'
    const markerEnd = '_END_MARKER'
    const body = `${markerStart}${'中文长文本测试'.repeat(200)}${markerEnd}`
    await writeFile(
      longPath,
      jsonl([
        { type: 'session', id: longId, cwd: wsA, timestamp: '2026-12-27T12:05:00.000Z' },
        { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: '生成长文' } },
        { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: body }] } }
      ]),
      'utf8'
    )
    files.set(longId, longPath)

    const caller = makeCaller('current-sess', wsA)
    const p1 = await service.readConversation(caller, {
      session_id: longId,
      around_message_id: 'a1',
      max_tokens: 200
    })
    expect(p1.ok).toBe(true)
    expect(p1.details.truncated).toBe(true)
    const cursor1 = p1.details.nextCursor as string
    expect(typeof cursor1).toBe('string')

    let cursor: string | null = cursor1
    const extractAssistantChunk = (pageText: string): string => {
      const m = pageText.match(/\[message_id="a1"[^\]]*\]\n([\s\S]*?)(?:\n…（本条消息已按预算截断，请传 next_cursor 续读）)?\n<\/recalled_conversation>/)
      return m ? m[1] : ''
    }
    let reconstructed = extractAssistantChunk(p1.text)
    let pages = 1
    while (cursor && pages < 40) {
      const next = await service.readConversation(caller, {
        session_id: longId,
        cursor,
        max_tokens: 200
      })
      expect(next.ok).toBe(true)
      reconstructed += extractAssistantChunk(next.text)
      cursor = (next.details.nextCursor as string | null) ?? null
      pages++
    }
    expect(cursor).toBeNull()
    expect(pages).toBeGreaterThan(1)
    expect(reconstructed).toBe(body)
    expect(reconstructed).toContain(markerStart)
    expect(reconstructed).toContain(markerEnd)

    // Mutate branch -> old cursor must be rejected as cursor_expired
    await writeFile(
      longPath,
      jsonl([
        { type: 'session', id: longId, cwd: wsA, timestamp: '2026-12-27T12:05:00.000Z' },
        { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: '生成长文' } },
        { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: body }] } },
        { id: 'u2', parentId: 'a1', type: 'message', message: { role: 'user', content: '追加一句' } }
      ]),
      'utf8'
    )
    const stale = await service.readConversation(caller, {
      session_id: longId,
      cursor: cursor1,
      max_tokens: 200
    })
    expect(stale.ok).toBe(false)
    expect(stale.details.code).toBe('cursor_expired')
  })
})
