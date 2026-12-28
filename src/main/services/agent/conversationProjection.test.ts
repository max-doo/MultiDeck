import { describe, expect, it } from 'vitest'
import {
  extractConversationReferencesFromText,
  parseSessionIdReference
} from '../../../shared/utils/conversationRef'
import {
  buildBranchPath,
  projectConversationMessages,
  projectSessionTraceEvents,
  redactRecallText,
  type SessionEntryLike
} from './conversationProjection'

describe('conversationRef parsers', () => {
  it('extracts exact session IDs from bare IDs, URIs, mentions, and .jsonl paths', () => {
    const uuid = '12345678-1234-4123-8123-123456789abc'
    expect(parseSessionIdReference(uuid)).toBe(uuid)
    expect(parseSessionIdReference(`  "${uuid}"  `)).toBe(uuid)
    expect(parseSessionIdReference(`conversation://${uuid}`)).toBe(uuid)
    expect(parseSessionIdReference(`multideck://session/${uuid}`)).toBe(uuid)
    expect(parseSessionIdReference(`multideck://conversation/${uuid}`)).toBe(uuid)
    expect(parseSessionIdReference(`@conversation:${uuid}`)).toBe(uuid)
    expect(parseSessionIdReference(`@session:${uuid}`)).toBe(uuid)
    expect(
      parseSessionIdReference(
        `C:\\Users\\demo\\AppData\\Roaming\\MultiDeck\\history\\agent-sessions\\2026-12-27T15-00-00-000Z_${uuid}.jsonl`
      )
    ).toBe(uuid)
    expect(parseSessionIdReference(`/tmp/sessions/${uuid}.jsonl`)).toBe(uuid)
  })

  it('rejects fuzzy prefixes, wildcards, short strings, and invalid links', () => {
    expect(parseSessionIdReference('abc')).toBeNull()
    expect(parseSessionIdReference('12345678*.jsonl')).toBeNull()
    expect(parseSessionIdReference('conversation://bad id with spaces')).toBeNull()
    expect(parseSessionIdReference('../secret/not-a-session.txt')).toBeNull()
    expect(parseSessionIdReference('')).toBeNull()
  })

  it('scans free text for deduplicated conversation references', () => {
    const idA = 'aaaa1111-2222-3333-4444-555566667777'
    const idB = 'bbbb1111-2222-3333-4444-555566667777'
    const text = `参考 @conversation:${idA} 以及 conversation://${idB}，再看一次 @conversation:${idA}。`
    expect(extractConversationReferencesFromText(text)).toEqual([idA, idB])
  })
})

describe('redactRecallText', () => {
  it('masks common secrets, bearer tokens, PEM blocks, and inline base64 images', () => {
    const fakeKey = 'sk-proj-' + 'a1b2c3d4e5f6g7h8i9j0k1l2'
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'
    const fakePem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtest\n-----END RSA PRIVATE KEY-----'
    const fakeDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ'
    const raw = [
      `OPENAI_API_KEY=${fakeKey}`,
      `Authorization: Bearer ${fakeJwt}`,
      `password="super-secret-password-value-1234"`,
      fakePem,
      `inline=${fakeDataUrl}`
    ].join('\n')

    const redacted = redactRecallText(raw)
    expect(redacted).not.toContain(fakeKey)
    expect(redacted).not.toContain(fakeJwt)
    expect(redacted).not.toContain('super-secret-password-value-1234')
    expect(redacted).not.toContain('MIIEowIBAAKCAQEAtest')
    expect(redacted).not.toContain('iVBORw0KGgo')
    expect(redacted).toContain('[已脱敏私钥块]')
    expect(redacted).toContain('[已省略内联图片数据]')
  })
})

describe('buildBranchPath and projectConversationMessages', () => {
  it('retains pre-compaction messages and excludes abandoned rewind branches', () => {
    const entries: SessionEntryLike[] = [
      { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: '旧问题' } },
      { id: 'a1', parentId: 'u1', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '旧答案' }], stopReason: 'stop' } },
      { id: 'c1', parentId: 'a1', type: 'compaction', name: 'ignored-summary' },
      // Abandoned rewind branch off a1
      { id: 'u-bad', parentId: 'a1', type: 'message', message: { role: 'user', content: '被回退的分支' } },
      // Active branch continues from c1
      { id: 'u2', parentId: 'c1', type: 'message', message: { role: 'user', content: '新问题' } },
      { id: 'a2', parentId: 'u2', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: '新答案' }], stopReason: 'stop' } }
    ]

    const branch = buildBranchPath(entries)
    expect(branch.map((e) => e.id)).toEqual(['u1', 'a1', 'c1', 'u2', 'a2'])

    const projected = projectConversationMessages(branch, undefined, { redact: true })
    expect(projected.map((m) => ({ id: m.messageId, role: m.role, text: m.text }))).toEqual([
      { id: 'u1', role: 'user', text: '旧问题' },
      { id: 'a1', role: 'assistant', text: '旧答案' },
      { id: 'u2', role: 'user', text: '新问题' },
      { id: 'a2', role: 'assistant', text: '新答案' }
    ])
  })

  it('keeps only final assistant answer, collapses skills, strips thinking/tool payloads, and marks incomplete turns', () => {
    const skillText =
      '<skill name="pdf" location="/x/SKILL.md">\nReferences are relative to /x.\n\nbody\n</skill>\n\n帮我总结这个 PDF'
    const entries: SessionEntryLike[] = [
      {
        id: 'u1',
        type: 'message',
        message: {
          role: 'user',
          content: [
            { type: 'text', text: skillText },
            { type: 'image', data: 'base64secretdata', mimeType: 'image/png' }
          ]
        }
      },
      {
        id: 'a1-mid',
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'internal thoughts' },
            { type: 'text', text: '先查看文件…' },
            { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'a.pdf' } }
          ],
          stopReason: 'toolUse'
        }
      },
      {
        id: 'tr1',
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'tc1', toolName: 'read', content: 'huge raw tool output' }
      },
      {
        id: 'a1-final',
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '最终结论在这里。' }],
          stopReason: 'stop'
        }
      },
      {
        id: 'cm1',
        type: 'custom_message',
        customType: 'multideck:workbench_context',
        content: '<workbench_context active_file="secret.md" />'
      } as unknown as SessionEntryLike,
      {
        id: 'u2',
        type: 'message',
        message: { role: 'user', content: '第二轮被中断' }
      },
      {
        id: 'a2-abort',
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: '输出到一半' }],
          stopReason: 'aborted'
        }
      }
    ]

    const projected = projectConversationMessages(entries, undefined, { redact: true })
    expect(projected).toHaveLength(4)
    expect(projected[0].text).toBe('/skill:pdf 帮我总结这个 PDF')
    expect(projected[0].imageCount).toBe(1)
    expect(projected[1].text).toBe('最终结论在这里。')
    expect(projected[1].incomplete).toBe(false)
    expect(projected[3].text).toBe('输出到一半')
    expect(projected[3].incomplete).toBe(true)
    expect(JSON.stringify(projected)).not.toContain('internal thoughts')
    expect(JSON.stringify(projected)).not.toContain('huge raw tool output')
    expect(JSON.stringify(projected)).not.toContain('base64secretdata')
    expect(JSON.stringify(projected)).not.toContain('workbench_context')
  })
})

describe('projectSessionTraceEvents', () => {
  it('extracts redacted tool calls, results, and errors with anchors and filters', () => {
    const fakeToken = 'ghp_' + '1234567890abcdefghij1234567890'
    const entries: SessionEntryLike[] = [
      { id: 'u1', type: 'message', message: { role: 'user', content: '排查构建' } },
      {
        id: 'a1',
        type: 'message',
        message: {
          role: 'assistant',
          timestamp: 1000,
          content: [
            { type: 'thinking', thinking: 'must not appear' },
            { type: 'toolCall', id: 'tc1', name: 'bash', arguments: { command: 'pnpm build' } },
            { type: 'toolCall', id: 'tc2', name: 'read', arguments: { path: 'a.ts' } }
          ]
        }
      },
      {
        id: 'tr1',
        type: 'message',
        message: {
          role: 'toolResult',
          timestamp: 2000,
          toolCallId: 'tc1',
          toolName: 'bash',
          isError: true,
          content: [
            { type: 'text', text: `failed with token=${fakeToken}` },
            { type: 'image', data: 'abc', mimeType: 'image/png' }
          ]
        }
      },
      {
        id: 'a2',
        type: 'message',
        message: {
          role: 'assistant',
          timestamp: 3000,
          stopReason: 'error',
          errorMessage: 'upstream 500'
        }
      }
    ]

    const allEvents = projectSessionTraceEvents(entries)
    expect(allEvents).toHaveLength(4)
    expect(allEvents.every((e) => e.anchorMessageId === 'u1')).toBe(true)
    expect(allEvents[2].payloadText).not.toContain(fakeToken)
    expect(allEvents[2].imageCount).toBe(1)
    expect(JSON.stringify(allEvents)).not.toContain('must not appear')

    const onlyBash = projectSessionTraceEvents(entries, { toolName: 'BASH' })
    expect(onlyBash.map((e) => e.type)).toEqual(['tool_call', 'tool_result'])

    const onlyErrors = projectSessionTraceEvents(entries, {
      eventType: 'assistant_status',
      after: 2500
    })
    expect(onlyErrors).toHaveLength(1)
    expect(onlyErrors[0].status).toBe('error')
  })
})
