export const WEB_SEARCH_PLATFORM_STORE_KEY = 'agent_web_search_platform'

export const WEB_SEARCH_SUPPORTED_PLATFORM_IDS = [
  'chatgpt',
  'gemini',
  'claude',
  'deepseek',
  'grok',
  'qwen',
  'kimi',
  'doubao',
  'perplexity',
  'chatglm',
  'yiyan',
  'yuanbao',
  'arena'
] as const

const SUPPORTED_PLATFORM_SET = new Set<string>(WEB_SEARCH_SUPPORTED_PLATFORM_IDS)

export function normalizeWebSearchPlatform(value: unknown): string {
  if (typeof value !== 'string') return 'auto'
  const trimmed = value.trim()
  if (trimmed === 'auto' || trimmed === 'builtin' || SUPPORTED_PLATFORM_SET.has(trimmed)) return trimmed
  return 'auto'
}

export interface WebSearchCandidateItem {
  id: string
  signedIn?: boolean
  deepResearch?: boolean
  busySignal?: 'adapted' | 'generic'
  hasActiveTasks?: boolean
}

const SEARCH_QUALITY_PRIORITY = [
  'perplexity',
  'chatgpt',
  'gemini',
  'grok',
  'claude',
  'kimi',
  'qwen',
  'deepseek',
  'doubao',
  'yuanbao',
  'chatglm',
  'yiyan',
  'arena'
]

function priorityIndex(id: string): number {
  const index = SEARCH_QUALITY_PRIORITY.indexOf(id)
  return index === -1 ? SEARCH_QUALITY_PRIORITY.length : index
}

/**
 * 候选顺序：显式/偏好平台置顶 → 已登录优先于未知 → 空闲优先 → 适配停止信号优先 → 搜索质量顺序。
 */
export function buildWebSearchCandidates(
  preferredPlatform: string,
  items: readonly WebSearchCandidateItem[],
  options: { research?: boolean; excludePlatforms?: readonly string[] } = {}
): string[] {
  const preferred = normalizeWebSearchPlatform(preferredPlatform)
  const excluded = new Set(options.excludePlatforms ?? [])
  const research = options.research === true

  const pool = items.filter((item) => {
    if (item.id === preferred) return true
    if (item.signedIn === false) return false
    if (research && !item.deepResearch) return false
    return true
  })

  const sorted = [...pool].sort((a, b) => {
    if (preferred !== 'auto') {
      if (a.id === preferred && b.id !== preferred) return -1
      if (b.id === preferred && a.id !== preferred) return 1
    }
    const aSignedIn = a.signedIn === true ? 0 : 1
    const bSignedIn = b.signedIn === true ? 0 : 1
    if (aSignedIn !== bSignedIn) return aSignedIn - bSignedIn
    const aBusy = a.hasActiveTasks === true ? 1 : 0
    const bBusy = b.hasActiveTasks === true ? 1 : 0
    if (aBusy !== bBusy) return aBusy - bBusy
    const aAdapted = a.busySignal === 'adapted' ? 0 : 1
    const bAdapted = b.busySignal === 'adapted' ? 0 : 1
    if (aAdapted !== bAdapted) return aAdapted - bAdapted
    const rankDiff = priorityIndex(a.id) - priorityIndex(b.id)
    if (rankDiff !== 0) return rankDiff
    return a.id.localeCompare(b.id)
  })

  const result = sorted.map((item) => item.id).filter((id) => !excluded.has(id))
  if (preferred !== 'auto' && !result.includes(preferred) && !excluded.has(preferred)) {
    result.unshift(preferred)
  }
  return result
}
