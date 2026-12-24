import { describe, expect, it } from 'vitest'
import {
  buildWebSearchCandidates,
  normalizeWebSearchPlatform
} from '../../shared/utils/webSearchPlatform'

describe('normalizeWebSearchPlatform', () => {
  it('keeps auto and supported platform ids, rejects unknown values', () => {
    expect(normalizeWebSearchPlatform(undefined)).toBe('auto')
    expect(normalizeWebSearchPlatform('')).toBe('auto')
    expect(normalizeWebSearchPlatform('auto')).toBe('auto')
    expect(normalizeWebSearchPlatform('builtin')).toBe('builtin')
    expect(normalizeWebSearchPlatform(' perplexity ')).toBe('perplexity')
    expect(normalizeWebSearchPlatform('not-a-platform')).toBe('auto')
  })
})

describe('buildWebSearchCandidates', () => {
  const caps = [
    { id: 'arena', signedIn: true, busySignal: 'adapted' as const },
    { id: 'chatglm', signedIn: true, busySignal: 'adapted' as const, deepResearch: true },
    { id: 'perplexity', signedIn: true, busySignal: 'adapted' as const, deepResearch: true },
    { id: 'chatgpt', signedIn: true, busySignal: 'adapted' as const, deepResearch: true },
    { id: 'deepseek', signedIn: undefined, busySignal: 'adapted' as const },
    { id: 'qwen', signedIn: false, busySignal: 'adapted' as const, deepResearch: true },
    { id: 'yiyan', signedIn: true, busySignal: 'generic' as const }
  ]

  it('ranks auto candidates by search quality instead of alphabetical order, excluding guests', () => {
    expect(buildWebSearchCandidates('auto', caps)).toEqual([
      'perplexity',
      'chatgpt',
      'chatglm',
      'arena',
      'yiyan',
      'deepseek'
    ])
  })

  it('puts preferred platform first and keeps other usable platforms as cascade fallbacks', () => {
    expect(buildWebSearchCandidates('chatgpt', caps)[0]).toBe('chatgpt')
    expect(buildWebSearchCandidates('chatgpt', caps).slice(1)).toEqual([
      'perplexity',
      'chatglm',
      'arena',
      'yiyan',
      'deepseek'
    ])
  })

  it('prefers idle platforms over busy ones while keeping preferred platform first', () => {
    const withBusy = caps.map((c) =>
      c.id === 'perplexity' || c.id === 'chatgpt' ? { ...c, hasActiveTasks: c.id === 'chatgpt' } : c
    )
    expect(buildWebSearchCandidates('auto', withBusy)[0]).toBe('perplexity')
    expect(buildWebSearchCandidates('chatgpt', withBusy)[0]).toBe('chatgpt')
  })

  it('tries preferred platform first even when cached state says guest, then cascades', () => {
    const staleGuest = caps.map((c) => (c.id === 'chatgpt' ? { ...c, signedIn: false } : c))
    const result = buildWebSearchCandidates('chatgpt', staleGuest)
    expect(result[0]).toBe('chatgpt')
    expect(result).toContain('perplexity')
  })

  it('tries a supported preferred platform missing from capability list first', () => {
    expect(buildWebSearchCandidates('kimi', caps)[0]).toBe('kimi')
  })

  it('filters non-deep-research platforms for research mode and allows excluding current platform', () => {
    const result = buildWebSearchCandidates('auto', caps, { research: true, excludePlatforms: ['perplexity'] })
    expect(result).toEqual(['chatgpt', 'chatglm'])
  })
})
