/**
 * Pure shared helpers for canonical `@conversation:<id>` mentions and
 * `conversation://<id>` links across main and renderer processes.
 */

export const CONVERSATION_MENTION_PREFIX = '@conversation:'
export const CONVERSATION_LINK_PREFIX = 'conversation://'
export const SESSION_ID_BODY_RE = /^[A-Za-z0-9_-]{8,128}$/

const TRAILING_PUNCT_RE = /[.,;:!?)\]'’”）】]+$/u

export function formatConversationMentionToken(sessionId: string): string {
  return `${CONVERSATION_MENTION_PREFIX}${sessionId}`
}

export function formatConversationLink(sessionId: string): string {
  return `${CONVERSATION_LINK_PREFIX}${sessionId}`
}

/**
 * Extract an exact canonical session ID from user input / links / `.jsonl` paths.
 * Strictly exact-match only (never fuzzy prefix matching, rejects path traversal).
 */
export function parseSessionIdReference(raw: string): string | null {
  if (typeof raw !== 'string') return null
  let value = raw.trim()
  if (!value) return null

  // Strip paired surrounding wrappers (quotes, backticks, angle brackets)
  while (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")) ||
      (value.startsWith('`') && value.endsWith('`')) ||
      (value.startsWith('<') && value.endsWith('>')))
  ) {
    value = value.slice(1, -1).trim()
  }
  value = value.replace(TRAILING_PUNCT_RE, '').trim()
  if (!value) return null

  // 1. URI forms: conversation://<id>, multideck://conversation/<id>, multideck://session/<id>
  const uriMatch = /^(?:conversation:\/\/|multideck:\/\/(?:conversation|session)\/)([^/?#\s]+)(?:[/?#].*)?$/i.exec(value)
  if (uriMatch) {
    const candidate = uriMatch[1].replace(TRAILING_PUNCT_RE, '')
    return SESSION_ID_BODY_RE.test(candidate) ? candidate : null
  }

  // 2. Mention forms: @conversation:<id>, @session:<id>
  const mentionMatch = /^@(?:conversation|session):([^\s/?#]+)$/i.exec(value)
  if (mentionMatch) {
    const candidate = mentionMatch[1].replace(TRAILING_PUNCT_RE, '')
    return SESSION_ID_BODY_RE.test(candidate) ? candidate : null
  }

  // 3. `.jsonl` filename or path (e.g. `.../2026-12-27T..._<id>.jsonl` or `<id>.jsonl`)
  if (/\.jsonl$/i.test(value)) {
    // Reject obvious wildcards or query markers
    if (/[*?]/.test(value)) return null
    const segments = value.split(/[\\/]/)
    const basename = segments[segments.length - 1]
    if (!basename) return null
    const stem = basename.slice(0, -'.jsonl'.length)
    if (!stem) return null
    const underscoreIdx = stem.lastIndexOf('_')
    const candidate = underscoreIdx >= 0 ? stem.slice(underscoreIdx + 1) : stem
    return SESSION_ID_BODY_RE.test(candidate) ? candidate : null
  }

  // 4. Bare session ID (no separators, spaces, wildcards, or dots)
  if (SESSION_ID_BODY_RE.test(value)) {
    return value
  }
  return null
}

const CONVERSATION_REF_SCAN_RE =
  /(?:@conversation:|conversation:\/\/)([A-Za-z0-9_-]{8,128})/gi

/**
 * Scan free text for canonical `@conversation:<id>` and `conversation://<id>` references.
 * Returns deduplicated session IDs in appearance order.
 */
export function extractConversationReferencesFromText(text: string): string[] {
  if (!text) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const match of text.matchAll(CONVERSATION_REF_SCAN_RE)) {
    const id = match[1]?.replace(TRAILING_PUNCT_RE, '')
    if (!id || !SESSION_ID_BODY_RE.test(id)) continue
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * Remove `@conversation:<id>` tokens from composer plain text while leaving
 * surrounding semantic whitespace intact.
 */
export function removeConversationMention(input: string, sessionId: string): string {
  if (!input || !sessionId) return input
  const esc = sessionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`@conversation:${esc}\\s*`, 'gi')
  return input.replace(re, '').replace(/[ \t]{2,}/g, ' ').replace(/^[ \t]+|[ \t]+$/g, '')
}
