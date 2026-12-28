import { describe, expect, it } from 'vitest'
import {
  insertConversationMentionText,
  mergeReferencedConversations,
  reconcileReferencedConversations,
  removeConversationMentionText
} from './agentRecallHelpers'

describe('agentRecallHelpers', () => {
  const sessions = [
    { id: 'sess-1111-aaaa', title: '农房方案讨论', cwd: 'D:\\ws\\a', updatedAt: 100 },
    { id: 'sess-2222-bbbb', title: '登录鉴权设计', cwd: 'D:\\ws\\b', updatedAt: 200 }
  ]

  it('inserts and removes @conversation:<id> tokens cleanly without duplication', () => {
    const first = insertConversationMentionText('请参考', 'sess-1111-aaaa')
    expect(first).toBe('请参考 @conversation:sess-1111-aaaa ')
    const dup = insertConversationMentionText(first, 'sess-1111-aaaa')
    expect(dup).toBe(first)
    const removed = removeConversationMentionText(first, 'sess-1111-aaaa')
    expect(removed).toBe('请参考')
  })

  it('reconciles referencedConversations with composer text and falls back for unknown IDs', () => {
    const reconciled = reconcileReferencedConversations(
      '对比 @conversation:sess-1111-aaaa 和 conversation://sess-unknown-9999',
      [],
      sessions
    )
    expect(reconciled).toEqual([
      { sessionId: 'sess-1111-aaaa', title: '农房方案讨论', cwd: 'D:\\ws\\a', updatedAt: 100 },
      { sessionId: 'sess-unknown-9999', title: '对话 sess-unk' }
    ])

    const cleared = reconcileReferencedConversations('纯文本没有引用', reconciled, sessions)
    expect(cleared).toEqual([])
  })

  it('deduplicates merged referenced conversations preserving first entry', () => {
    const merged = mergeReferencedConversations(
      [{ sessionId: 'sess-1111-aaaa', title: '原标题' }],
      [
        { sessionId: 'sess-1111-aaaa', title: '新标题' },
        { sessionId: 'sess-2222-bbbb', title: '登录鉴权设计' }
      ]
    )
    expect(merged).toEqual([
      { sessionId: 'sess-1111-aaaa', title: '原标题' },
      { sessionId: 'sess-2222-bbbb', title: '登录鉴权设计' }
    ])
  })
})
