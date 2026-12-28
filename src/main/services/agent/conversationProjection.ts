/**
 * Pure conversation projection, secret redaction, branch loading, and on-demand
 * trace extraction for Agent cross-session history recall.
 * Zero Electron imports so Node Vitest tests run directly.
 */

import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import { createInterface } from 'readline'
import { redactShellOutput } from '../redact'
import {
  USER_RAW_INPUT_CUSTOM_TYPE,
  WORKER_ORIGIN_CUSTOM_TYPE,
  collapseExpandedSkillBlocks,
  type UserRawInputCustomData
} from './sessionFormat'

export interface SessionEntryLike {
  id?: string
  parentId?: string | null
  type?: string
  timestamp?: string
  customType?: string
  name?: string
  data?: unknown
  cwd?: string
  parentSession?: string
  message?: {
    role?: string
    content?: unknown
    timestamp?: number
    stopReason?: string
    errorMessage?: string
    toolCallId?: string
    toolName?: string
    isError?: boolean
  }
}

export interface ProjectedMessage {
  seq: number
  messageId: string
  role: 'user' | 'assistant'
  timestamp: number
  text: string
  incomplete: boolean
  imageCount: number
}

export type TraceEventType = 'tool_call' | 'tool_result' | 'assistant_status'

export interface ProjectedTraceEvent {
  eventId: string
  seq: number
  type: TraceEventType
  timestamp: number
  anchorMessageId: string
  toolCallId?: string
  toolName?: string
  status?: string
  isError?: boolean
  imageCount?: number
  payloadText: string
}

export interface SessionSnapshot {
  sessionId: string
  filePath: string
  cwd: string
  title: string
  isWorker: boolean
  leafId: string | null
  branchHash: string
  createdAt: number
  updatedAt: number
  branch: SessionEntryLike[]
  rawInputs: Map<string, string>
  messages: ProjectedMessage[]
}

const DATA_IMAGE_BASE64_RE = /data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=]{16,}/gi
const PEM_PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g
const EXTRA_SECRET_ASSIGN_RE =
  /\b(api[_-]?key|secret|password|passwd|token)(\s*[:=]\s*["']?)([A-Za-z0-9_+./=-]{16,})(["']?)/gi

function maskInlineSecret(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length <= 8) return '[redacted]'
  return `${trimmed.slice(0, 4)}…[redacted]…${trimmed.slice(-4)}`
}

/**
 * Redact high-confidence secrets and inline base64 images before indexing or
 * returning recalled text/trace payloads to a model.
 */
export function redactRecallText(text: string): string {
  if (!text) return text
  const withoutDataUrls = text.replace(DATA_IMAGE_BASE64_RE, '[已省略内联图片数据]')
  const withoutPem = withoutDataUrls.replace(PEM_PRIVATE_KEY_BLOCK_RE, '[已脱敏私钥块]')
  const baseRedacted = redactShellOutput(withoutPem)
  return baseRedacted.replace(
    EXTRA_SECRET_ASSIGN_RE,
    (match, name: string, sep: string, value: string, trailingQuote: string) => {
      if (value.includes('[redacted]')) return match
      return `${name}${sep}${maskInlineSecret(value)}${trailingQuote}`
    }
  )
}

function parseEntryTimestamp(entry: SessionEntryLike, fallback: number): number {
  if (typeof entry.message?.timestamp === 'number' && Number.isFinite(entry.message.timestamp)) {
    return entry.message.timestamp
  }
  if (typeof entry.timestamp === 'string') {
    const parsed = Date.parse(entry.timestamp)
    if (!Number.isNaN(parsed)) return parsed
  }
  return fallback
}

function extractVisibleText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const typed = part as { type?: string; text?: unknown }
    if (typed.type === 'text' && typeof typed.text === 'string') {
      parts.push(typed.text)
    }
  }
  return parts.join('').trim()
}

function countImageParts(content: unknown): number {
  if (!Array.isArray(content)) return 0
  let count = 0
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    if ((part as { type?: string }).type === 'image') count++
  }
  return count
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined) return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function extractToolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return safeStringify(content)
  const parts: string[] = []
  for (const part of content) {
    if (!part || typeof part !== 'object') continue
    const typed = part as { type?: string; text?: unknown }
    if (typed.type === 'text' && typeof typed.text === 'string') {
      parts.push(typed.text)
    } else if (typed.type === 'image') {
      parts.push('[已省略工具返回图片]')
    }
  }
  return parts.join('\n')
}

/**
 * Walk `parentId` from `leafId` (default: last entry) back to the root.
 * Preserves pre-compaction messages while excluding abandoned rewind branches.
 */
export function buildBranchPath(
  entries: SessionEntryLike[],
  leafId?: string | null
): SessionEntryLike[] {
  if (entries.length === 0) return []
  const byId = new Map<string, SessionEntryLike>()
  for (const entry of entries) {
    if (typeof entry.id === 'string' && entry.id) {
      byId.set(entry.id, entry)
    }
  }

  let leaf: SessionEntryLike | undefined
  if (leafId === null) return []
  if (typeof leafId === 'string' && leafId) {
    leaf = byId.get(leafId)
  }
  leaf ??= entries[entries.length - 1]
  if (!leaf) return []

  const path: SessionEntryLike[] = []
  const visited = new Set<string>()
  let current: SessionEntryLike | undefined = leaf
  while (current) {
    if (typeof current.id === 'string' && current.id) {
      if (visited.has(current.id)) break
      visited.add(current.id)
    }
    path.push(current)
    current =
      typeof current.parentId === 'string' && current.parentId
        ? byId.get(current.parentId)
        : undefined
  }
  path.reverse()
  return path
}

export function computeBranchHash(
  leafId: string | null,
  branchLength: number,
  lastTimestamp: number,
  title: string
): string {
  return createHash('sha256')
    .update(`${leafId ?? 'empty'}:${branchLength}:${lastTimestamp}:${title}`)
    .digest('hex')
    .slice(0, 16)
}

export interface ProjectConversationOptions {
  redact: boolean
  /** Exclude the trailing in-progress assistant turn while a session is streaming. */
  excludeInProgressLastAssistant?: boolean
}

/**
 * Unified conversation projection shared by:
 * - UI transcript export (`buildExportTranscript`, redact=false)
 * - SQLite FTS5 indexing (`redact=true`)
 * - `read_conversation(view="conversation")` (`redact=true`)
 *
 * Excludes system prompts, hidden `custom_message`, thinking/reasoning blocks,
 * tool calls/results, compaction summaries, and base64 image bodies.
 */
export function projectConversationMessages(
  entries: SessionEntryLike[],
  rawInputs?: Map<string, string>,
  options: ProjectConversationOptions = { redact: true }
): ProjectedMessage[] {
  const out: ProjectedMessage[] = []
  let seq = 0

  interface AssistantTurnCandidate {
    entryId: string
    timestamp: number
    text: string
    imageCount: number
    stopReason?: string
    errorMessage?: string
    hasToolCall: boolean
  }

  let pendingAssistants: AssistantTurnCandidate[] = []
  let hasSeenUserInTurn = false

  const flushAssistants = (isTrailingTurn: boolean): void => {
    if (pendingAssistants.length === 0) {
      hasSeenUserInTurn = false
      return
    }
    if (!hasSeenUserInTurn) {
      pendingAssistants = []
      return
    }
    if (isTrailingTurn && options.excludeInProgressLastAssistant) {
      pendingAssistants = []
      hasSeenUserInTurn = false
      return
    }

    // Pick the last assistant entry with non-empty visible text in this turn.
    let chosen: AssistantTurnCandidate | null = null
    let chosenIdx = -1
    for (let i = pendingAssistants.length - 1; i >= 0; i--) {
      if (pendingAssistants[i].text) {
        chosen = pendingAssistants[i]
        chosenIdx = i
        break
      }
    }

    const last = pendingAssistants[pendingAssistants.length - 1]
    const endedWithErrorOrAbort =
      last.stopReason === 'error' || last.stopReason === 'aborted'
    const endedMidTool =
      last.hasToolCall && (last.stopReason === 'toolUse' || !chosen || chosenIdx < pendingAssistants.length - 1)

    if (chosen) {
      // Do not mislabel earlier pre-tool commentary as a completed final answer
      // when the turn actually stopped mid-tool or with error/abort.
      const incomplete =
        endedWithErrorOrAbort ||
        endedMidTool ||
        (chosenIdx < pendingAssistants.length - 1 && (endedWithErrorOrAbort || last.hasToolCall))
      const rawText = options.redact ? redactRecallText(chosen.text) : chosen.text
      out.push({
        seq: seq++,
        messageId: chosen.entryId,
        role: 'assistant',
        timestamp: chosen.timestamp,
        text: rawText,
        incomplete,
        imageCount: chosen.imageCount
      })
    } else if (endedWithErrorOrAbort) {
      const reason = last.stopReason === 'aborted' ? 'aborted' : 'error'
      const detail = last.errorMessage ? `: ${options.redact ? redactRecallText(last.errorMessage) : last.errorMessage}` : ''
      out.push({
        seq: seq++,
        messageId: last.entryId,
        role: 'assistant',
        timestamp: last.timestamp,
        text: `[回复未完成 (${reason})${detail}]`,
        incomplete: true,
        imageCount: 0
      })
    }

    pendingAssistants = []
    hasSeenUserInTurn = false
  }

  for (const entry of entries) {
    if (entry.type !== 'message') continue
    const role = entry.message?.role
    if (role === 'user') {
      flushAssistants(false)
      const entryId = typeof entry.id === 'string' && entry.id ? entry.id : `user-${seq}`
      const recorded = entry.id ? rawInputs?.get(entry.id) : undefined
      const rawText = recorded ?? collapseExpandedSkillBlocks(extractVisibleText(entry.message?.content))
      const imageCount = countImageParts(entry.message?.content)
      if (!rawText && imageCount === 0) continue

      const baseText = rawText
        ? (options.redact ? redactRecallText(rawText) : rawText)
        : `[附带 ${imageCount} 张图片]`
      out.push({
        seq: seq++,
        messageId: entryId,
        role: 'user',
        timestamp: parseEntryTimestamp(entry, 0),
        text: baseText,
        incomplete: false,
        imageCount
      })
      hasSeenUserInTurn = true
      continue
    }

    if (role === 'assistant' && hasSeenUserInTurn) {
      const entryId = typeof entry.id === 'string' && entry.id ? entry.id : `assistant-${seq}`
      const content = entry.message?.content
      const hasToolCall =
        Array.isArray(content) &&
        content.some(
          (part) =>
            !!part && typeof part === 'object' && (part as { type?: string }).type === 'toolCall'
        )
      pendingAssistants.push({
        entryId,
        timestamp: parseEntryTimestamp(entry, 0),
        text: extractVisibleText(content),
        imageCount: countImageParts(content),
        stopReason: entry.message?.stopReason,
        errorMessage: entry.message?.errorMessage,
        hasToolCall
      })
    }
  }

  flushAssistants(true)
  return out
}

export interface TraceFilterOptions {
  toolName?: string
  eventType?: TraceEventType
  after?: number
  before?: number
}

/**
 * Extract authorized, redacted execution trace events on demand from an active
 * branch. Never indexed in SQLite; excludes system prompts, thinking blocks,
 * hidden custom messages, raw JSONL lines, and base64 payloads.
 */
export function projectSessionTraceEvents(
  entries: SessionEntryLike[],
  filters: TraceFilterOptions = {}
): ProjectedTraceEvent[] {
  const out: ProjectedTraceEvent[] = []
  let seq = 0
  let currentAnchorMessageId = ''
  const toolFilter = filters.toolName?.trim().toLowerCase() || ''

  const matchesFilters = (ev: Omit<ProjectedTraceEvent, 'seq'>): boolean => {
    if (filters.eventType && ev.type !== filters.eventType) return false
    if (toolFilter && (ev.toolName ?? '').toLowerCase() !== toolFilter) return false
    if (filters.after !== undefined && ev.timestamp < filters.after) return false
    if (filters.before !== undefined && ev.timestamp > filters.before) return false
    return true
  }

  for (const entry of entries) {
    if (entry.type !== 'message') continue
    const role = entry.message?.role
    const entryId = typeof entry.id === 'string' && entry.id ? entry.id : `entry-${seq}`
    const timestamp = parseEntryTimestamp(entry, 0)

    if (role === 'user') {
      currentAnchorMessageId = entryId
      continue
    }

    if (role === 'assistant') {
      const content = entry.message?.content
      if (Array.isArray(content)) {
        for (let i = 0; i < content.length; i++) {
          const part = content[i]
          if (!part || typeof part !== 'object') continue
          const typed = part as {
            type?: string
            id?: unknown
            name?: unknown
            arguments?: unknown
            args?: unknown
          }
          if (typed.type !== 'toolCall') continue
          const toolName = typeof typed.name === 'string' ? typed.name : 'unknown'
          const toolCallId = typeof typed.id === 'string' ? typed.id : undefined
          const rawArgs = typed.arguments !== undefined ? typed.arguments : typed.args
          const ev: Omit<ProjectedTraceEvent, 'seq'> = {
            eventId: `${entryId}:tc:${i}`,
            type: 'tool_call',
            timestamp,
            anchorMessageId: currentAnchorMessageId || entryId,
            toolCallId,
            toolName,
            payloadText: redactRecallText(safeStringify(rawArgs))
          }
          if (matchesFilters(ev)) out.push({ ...ev, seq: seq++ })
        }
      }

      if (entry.message?.stopReason === 'error' || entry.message?.stopReason === 'aborted') {
        const status = entry.message.stopReason
        const ev: Omit<ProjectedTraceEvent, 'seq'> = {
          eventId: `${entryId}:st`,
          type: 'assistant_status',
          timestamp,
          anchorMessageId: currentAnchorMessageId || entryId,
          status,
          isError: status === 'error',
          payloadText: redactRecallText(entry.message.errorMessage || status)
        }
        if (matchesFilters(ev)) out.push({ ...ev, seq: seq++ })
      }
      continue
    }

    if (role === 'toolResult') {
      const toolName =
        typeof entry.message?.toolName === 'string' ? entry.message.toolName : undefined
      const toolCallId =
        typeof entry.message?.toolCallId === 'string' ? entry.message.toolCallId : undefined
      const imageCount = countImageParts(entry.message?.content)
      const ev: Omit<ProjectedTraceEvent, 'seq'> = {
        eventId: `${entryId}:tr`,
        type: 'tool_result',
        timestamp,
        anchorMessageId: currentAnchorMessageId || entryId,
        toolCallId,
        toolName,
        isError: Boolean(entry.message?.isError),
        imageCount: imageCount > 0 ? imageCount : undefined,
        payloadText: redactRecallText(extractToolResultText(entry.message?.content))
      }
      if (matchesFilters(ev)) out.push({ ...ev, seq: seq++ })
    }
  }

  return out
}

function resolveSnapshotTitle(
  branch: SessionEntryLike[],
  allSessionName: string | undefined,
  messages: ProjectedMessage[]
): string {
  let branchName: string | undefined
  for (const entry of branch) {
    if (entry.type === 'session_info' && typeof entry.name === 'string') {
      const trimmed = entry.name.trim()
      branchName = trimmed || undefined
    }
  }
  const chosen = branchName || allSessionName?.trim()
  if (chosen) return redactRecallText(chosen).slice(0, 48)
  const firstUser = messages.find((m) => m.role === 'user')
  if (firstUser?.text) return firstUser.text.replace(/\s+/g, ' ').trim().slice(0, 48)
  return '新会话'
}

/**
 * Load a `.jsonl` session file and reconstruct its active branch snapshot.
 * Malformed lines (e.g., partial crash writes) are skipped safely.
 */
export async function loadDiskSessionSnapshot(
  filePath: string,
  fallbackMtimeMs = 0
): Promise<SessionSnapshot | null> {
  const stream = createReadStream(filePath, { encoding: 'utf8' })
  const rl = createInterface({ input: stream, crlfDelay: Infinity })

  let header: { id: string; cwd: string; timestamp?: string } | null = null
  const entries: SessionEntryLike[] = []
  const rawInputs = new Map<string, string>()
  let latestSessionName: string | undefined
  let sawWorkerMarker = false

  try {
    for await (const line of rl) {
      if (!line.trim()) continue
      let parsed: SessionEntryLike
      try {
        parsed = JSON.parse(line) as SessionEntryLike
      } catch {
        continue
      }
      if (!header) {
        if (parsed.type !== 'session' || typeof parsed.id !== 'string' || !parsed.id) {
          return null
        }
        header = {
          id: parsed.id,
          cwd: typeof parsed.cwd === 'string' ? parsed.cwd : '',
          timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined
        }
        continue
      }
      entries.push(parsed)
      if (parsed.type === 'session_info' && typeof parsed.name === 'string') {
        const trimmed = parsed.name.trim()
        latestSessionName = trimmed || undefined
      } else if (parsed.type === 'custom' && parsed.customType === WORKER_ORIGIN_CUSTOM_TYPE) {
        sawWorkerMarker = true
      } else if (parsed.type === 'custom' && parsed.customType === USER_RAW_INPUT_CUSTOM_TYPE) {
        const data = parsed.data as UserRawInputCustomData | undefined
        if (typeof data?.entryId === 'string' && typeof data.rawText === 'string') {
          rawInputs.set(data.entryId, data.rawText)
        }
      }
    }
  } catch {
    return null
  } finally {
    rl.close()
    stream.destroy()
  }

  if (!header) return null
  const branch = buildBranchPath(entries)
  const leafId = branch.length > 0 && typeof branch[branch.length - 1].id === 'string'
    ? (branch[branch.length - 1].id ?? null)
    : null

  const isWorker =
    sawWorkerMarker ||
    branch.some((e) => e.type === 'custom' && e.customType === WORKER_ORIGIN_CUSTOM_TYPE)

  const messages = projectConversationMessages(branch, rawInputs, { redact: true })
  const title = resolveSnapshotTitle(branch, latestSessionName, messages)

  const headerTime = header.timestamp ? Date.parse(header.timestamp) : NaN
  const createdAt = !Number.isNaN(headerTime) ? headerTime : fallbackMtimeMs
  let lastTimestamp = createdAt
  for (const entry of branch) {
    lastTimestamp = Math.max(lastTimestamp, parseEntryTimestamp(entry, 0))
  }
  const updatedAt = lastTimestamp > 0 ? lastTimestamp : fallbackMtimeMs
  const branchHash = computeBranchHash(leafId, branch.length, updatedAt, title)

  return {
    sessionId: header.id,
    filePath,
    cwd: header.cwd,
    title,
    isWorker,
    leafId,
    branchHash,
    createdAt,
    updatedAt,
    branch,
    rawInputs,
    messages
  }
}

export interface LiveSnapshotInput {
  sessionId: string
  filePath: string
  cwd: string
  title?: string
  sessionName?: string
  branch: SessionEntryLike[]
  leafId: string | null
  rawInputs?: Map<string, string>
  createdAt: number
  updatedAt: number
  isRunning?: boolean
}

export function buildLiveSessionSnapshot(input: LiveSnapshotInput): SessionSnapshot {
  const isWorker = input.branch.some(
    (e) => e.type === 'custom' && e.customType === WORKER_ORIGIN_CUSTOM_TYPE
  )
  const rawInputs = input.rawInputs ?? new Map<string, string>()
  const messages = projectConversationMessages(input.branch, rawInputs, {
    redact: true,
    excludeInProgressLastAssistant: Boolean(input.isRunning)
  })
  const title = resolveSnapshotTitle(
    input.branch,
    input.sessionName || input.title,
    messages
  )
  let lastTimestamp = input.updatedAt || input.createdAt
  for (const entry of input.branch) {
    lastTimestamp = Math.max(lastTimestamp, parseEntryTimestamp(entry, 0))
  }
  const branchHash = computeBranchHash(input.leafId, input.branch.length, lastTimestamp, title)

  return {
    sessionId: input.sessionId,
    filePath: input.filePath,
    cwd: input.cwd,
    title,
    isWorker,
    leafId: input.leafId,
    branchHash,
    createdAt: input.createdAt,
    updatedAt: lastTimestamp,
    branch: input.branch,
    rawInputs,
    messages
  }
}
