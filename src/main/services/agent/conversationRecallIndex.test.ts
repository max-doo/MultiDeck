import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ConversationRecallIndex, normalizeWorkspacePath } from './conversationRecallIndex'
import { WORKER_ORIGIN_CUSTOM_TYPE } from './sessionFormat'

function jsonl(entries: unknown[]): string {
  return entries.map((e) => JSON.stringify(e)).join('\n') + '\n'
}

describe('ConversationRecallIndex (SQLite FTS5 trigram)', () => {
  let rootDir = ''
  let sessionsDir = ''
  let dbPath = ''
  let index: ConversationRecallIndex

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), 'multideck-recall-idx-'))
    sessionsDir = join(rootDir, 'agent-sessions')
    dbPath = join(rootDir, 'agent-history-index.sqlite')
    const { mkdir } = await import('fs/promises')
    await mkdir(sessionsDir, { recursive: true })
    index = new ConversationRecallIndex(sessionsDir, undefined, dbPath)
  })

  afterEach(async () => {
    index.dispose()
    await rm(rootDir, { recursive: true, force: true })
  })

  it('matches 3-char Chinese trigram, 2-char Chinese LIKE fallback, and FTS special chars safely', async () => {
    const ws = join(rootDir, 'ws-a')
    await writeFile(
      join(sessionsDir, '2026-12-27T10-00-00_session-alpha-001.jsonl'),
      jsonl([
        { type: 'session', id: 'session-alpha-001', cwd: ws, timestamp: '2026-12-27T10:00:00.000Z' },
        { id: 'si1', parentId: null, type: 'session_info', name: '模块化农房方案' },
        { id: 'u1', parentId: 'si1', type: 'message', message: { role: 'user', content: '请调研模块化农房研究路线' } },
        { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '包含 foo-bar:baz*"quoted" 配置项' }], stopReason: 'stop' } }
      ]),
      'utf8'
    )

    await index.syncAll()
    const stats = index.getStats()
    expect(stats.state).toBe('idle')
    expect(stats.indexedSessions).toBe(1)

    const wsNorm = normalizeWorkspacePath(ws)
    const hit3 = index.search({ query: '农房研', cwdNorm: wsNorm, limit: 5 })
    expect(hit3.map((h) => h.sessionId)).toEqual(['session-alpha-001'])

    const hit2 = index.search({ query: '农房', cwdNorm: wsNorm, limit: 5 })
    expect(hit2.map((h) => h.sessionId)).toEqual(['session-alpha-001'])

    const hitSpecial = index.search({ query: 'foo-bar:baz*"quoted"', cwdNorm: wsNorm, limit: 5 })
    expect(hitSpecial.map((h) => h.sessionId)).toEqual(['session-alpha-001'])
  })

  it('excludes Worker sessions and updates/deletes incrementally', async () => {
    const ws = join(rootDir, 'ws-b')
    const fileA = join(sessionsDir, '2026-12-27T10-00-00_session-main-001.jsonl')
    const fileW = join(sessionsDir, '2026-12-27T10-01-00_session-worker-001.jsonl')

    await writeFile(
      fileA,
      jsonl([
        { type: 'session', id: 'session-main-001', cwd: ws, timestamp: '2026-12-27T10:00:00.000Z' },
        { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: '关键词初始状态' } }
      ]),
      'utf8'
    )
    await writeFile(
      fileW,
      jsonl([
        { type: 'session', id: 'session-worker-001', cwd: ws, timestamp: '2026-12-27T10:01:00.000Z' },
        { id: 'w1', parentId: null, type: 'custom', customType: WORKER_ORIGIN_CUSTOM_TYPE, data: { workerId: 'w-1' } },
        { id: 'u1', parentId: 'w1', type: 'message', message: { role: 'user', content: '关键词初始状态' } }
      ]),
      'utf8'
    )

    await index.syncAll()
    const wsNorm = normalizeWorkspacePath(ws)
    expect(index.search({ query: '初始状态', cwdNorm: wsNorm, limit: 5 }).map((h) => h.sessionId)).toEqual([
      'session-main-001'
    ])

    // Update fileA with new text
    await writeFile(
      fileA,
      jsonl([
        { type: 'session', id: 'session-main-001', cwd: ws, timestamp: '2026-12-27T10:00:00.000Z' },
        { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: '关键词更新后内容' } },
        { id: 'si', parentId: 'u1', type: 'session_info', name: '改名后的标题' }
      ]),
      'utf8'
    )
    await new Promise((r) => setTimeout(r, 20))
    await index.syncAll()
    expect(index.search({ query: '初始状态', cwdNorm: wsNorm, limit: 5 })).toHaveLength(0)
    const updated = index.search({ query: '更新后', cwdNorm: wsNorm, limit: 5 })
    expect(updated).toHaveLength(1)
    expect(updated[0].title).toBe('改名后的标题')

    // Delete fileA
    await rm(fileA)
    await index.syncAll()
    expect(index.getStats().indexedSessions).toBe(0)
  })

  it('recovers cleanly from a corrupted SQLite database file', async () => {
    const ws = join(rootDir, 'ws-c')
    await writeFile(
      join(sessionsDir, '2026-12-27T10-00-00_session-heal-001.jsonl'),
      jsonl([
        { type: 'session', id: 'session-heal-001', cwd: ws, timestamp: '2026-12-27T10:00:00.000Z' },
        { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: '数据库自愈测试' } }
      ]),
      'utf8'
    )
    index.dispose()
    await writeFile(dbPath, 'not a valid sqlite database!!!', 'utf8')

    index = new ConversationRecallIndex(sessionsDir, undefined, dbPath)
    await index.syncAll()
    const stats = index.getStats()
    expect(stats.state).toBe('idle')
    expect(stats.indexedSessions).toBe(1)
    expect(index.search({ query: '自愈测试', cwdNorm: normalizeWorkspacePath(ws), limit: 5 })).toHaveLength(1)
  })
})
