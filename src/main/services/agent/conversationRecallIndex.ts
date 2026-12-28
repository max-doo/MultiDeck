/**
 * Rebuildable local SQLite FTS5 (`trigram`) index for Agent conversation recall.
 * Uses Electron 45's built-in `node:sqlite` (zero new production dependencies).
 * Zero Electron imports so Node Vitest tests run against real temp JSONL dirs.
 */

import { existsSync, rmSync } from 'fs'
import { mkdir, readdir, stat } from 'fs/promises'
import { createRequire } from 'module'
import { dirname, join, resolve } from 'path'
import type { AgentConversationRecallIndexStats } from '../../../shared/types/agentRecall'
import {
  buildLiveSessionSnapshot,
  loadDiskSessionSnapshot,
  redactRecallText,
  type SessionSnapshot
} from './conversationProjection'

const INDEX_SCHEMA_VERSION = '1'
const INDEX_FILENAME = 'agent-history-index.sqlite'
const SYNC_YIELD_EVERY_FILES = 2
const SYNC_YIELD_AFTER_MS = 8
const MAX_TERMS = 8
const MAX_DEGRADED_SCAN_FILES = 60

interface SqliteStatementLike {
  run(...params: unknown[]): unknown
  get(...params: unknown[]): Record<string, unknown> | undefined
  all(...params: unknown[]): Array<Record<string, unknown>>
}

interface SqliteDatabaseLike {
  exec(sql: string): void
  prepare(sql: string): SqliteStatementLike
  close(): void
}

interface SqliteModuleLike {
  DatabaseSync: new (path: string) => SqliteDatabaseLike
}

export interface IndexedSessionSummary {
  sessionId: string
  filePath: string
  cwd: string
  cwdNorm: string
  title: string
  isWorker: boolean
  leafId: string | null
  branchHash: string
  createdAt: number
  updatedAt: number
  messageCount: number
  firstUserPreview: string
  lastAssistantPreview: string
}

export interface IndexSearchOptions {
  query?: string
  /** Already normalized workspace path filter; omitted when searching authorized multi-workspace sets. */
  cwdNorm?: string
  /** Normalized workspace paths that must never appear in results. */
  excludedCwdNorms?: string[]
  excludeSessionId?: string
  after?: number
  before?: number
  limit: number
  /** Extra sessions explicitly authorized even if outside `cwdNorm` (still obeys `excludedCwdNorms`). */
  includeSessionIds?: string[]
}

export interface IndexSearchHit {
  sessionId: string
  title: string
  cwd: string
  cwdNorm: string
  updatedAt: number
  createdAt: number
  messageCount: number
  anchorMessageId: string | null
  anchorRole: 'user' | 'assistant' | null
  anchorTimestamp: number
  snippet: string
  hitCount: number
  score: number
  matchKind: 'title' | 'content' | 'recent'
}

export interface RecallIndexLiveProvider {
  getLiveSnapshot: (sessionId: string) => SessionSnapshot | null
  listLiveSessionIds: () => string[]
}

export function normalizeWorkspacePath(p: string | null | undefined): string {
  if (!p || !p.trim()) return ''
  return resolve(p.trim()).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

function escapeFtsPhrase(term: string): string {
  return `"${term.replace(/"/g, '""')}"`
}

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, MAX_TERMS)
}

function isCorruptionError(err: unknown): boolean {
  const msg = err instanceof Error ? `${(err as { code?: string }).code ?? ''} ${err.message}` : String(err)
  return /SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database|malformed/i.test(
    msg
  )
}

function buildFocusedSnippet(text: string, terms: string[], maxChars = 280): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  if (clean.length <= maxChars) return clean

  const lower = clean.toLowerCase()
  let hitPos = -1
  for (const term of terms) {
    const idx = lower.indexOf(term.toLowerCase())
    if (idx >= 0 && (hitPos < 0 || idx < hitPos)) {
      hitPos = idx
    }
  }

  if (hitPos < 0) {
    return `${clean.slice(0, maxChars - 1)}…`
  }
  const half = Math.floor((maxChars - 2) / 2)
  const start = Math.max(0, hitPos - half)
  const end = Math.min(clean.length, start + maxChars - 2)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < clean.length ? '…' : ''
  return `${prefix}${clean.slice(start, end)}${suffix}`
}

function loadSqliteModule(): SqliteModuleLike | null {
  try {
    const req = createRequire(import.meta.url)
    const mod = req('node:sqlite') as Partial<SqliteModuleLike> | null
    if (mod && typeof mod.DatabaseSync === 'function') {
      return { DatabaseSync: mod.DatabaseSync }
    }
    return null
  } catch {
    return null
  }
}

export class ConversationRecallIndex {
  private readonly dbPath: string
  private readonly sqliteModule: SqliteModuleLike | null
  private db: SqliteDatabaseLike | null = null
  private degradedReason: string | undefined
  private state: AgentConversationRecallIndexStats['state'] = 'idle'
  private lastSyncAt: number | null = null
  private dirtySessionIds = new Set<string>()
  private syncTimer: ReturnType<typeof setTimeout> | null = null
  private activeSyncPromise: Promise<void> | null = null
  private needsResync = false
  private disposed = false

  constructor(
    private readonly sessionsDir: string,
    private readonly liveProvider?: RecallIndexLiveProvider,
    explicitDbPath?: string
  ) {
    this.dbPath = explicitDbPath ?? join(dirname(sessionsDir), INDEX_FILENAME)
    this.sqliteModule = loadSqliteModule()
    if (!this.sqliteModule) {
      this.state = 'degraded'
      this.degradedReason = 'node:sqlite unavailable'
    }
  }

  public getDbPath(): string {
    return this.dbPath
  }

  public getStats(): AgentConversationRecallIndexStats {
    if (!this.sqliteModule) {
      return {
        state: 'degraded',
        indexedSessions: 0,
        indexedMessages: 0,
        lastSyncAt: this.lastSyncAt,
        dbPath: this.dbPath,
        degradedReason: this.degradedReason
      }
    }
    let indexedSessions = 0
    let indexedMessages = 0
    try {
      const db = this.ensureOpen()
      if (db) {
        const sRow = db.prepare('SELECT COUNT(*) AS cnt FROM sessions WHERE is_worker = 0').get()
        const mRow = db.prepare('SELECT COUNT(*) AS cnt FROM messages').get()
        indexedSessions = Number(sRow?.cnt ?? 0)
        indexedMessages = Number(mRow?.cnt ?? 0)
      }
    } catch {
      // Keep stats resilient even if DB temporarily failed to open
    }
    return {
      state: this.state,
      indexedSessions,
      indexedMessages,
      lastSyncAt: this.lastSyncAt,
      dbPath: this.dbPath,
      ...(this.degradedReason ? { degradedReason: this.degradedReason } : {})
    }
  }

  private ensureOpen(): SqliteDatabaseLike | null {
    if (this.disposed) return null
    if (!this.sqliteModule) {
      this.state = 'degraded'
      this.degradedReason = 'node:sqlite unavailable'
      return null
    }
    if (this.db) return this.db

    try {
      return this.openAndInitDatabase()
    } catch (err) {
      if (isCorruptionError(err)) {
        this.resetDatabaseFiles()
        try {
          return this.openAndInitDatabase()
        } catch (retryErr) {
          this.state = 'degraded'
          this.degradedReason = retryErr instanceof Error ? retryErr.message : String(retryErr)
          return null
        }
      }
      this.state = 'degraded'
      this.degradedReason = err instanceof Error ? err.message : String(err)
      return null
    }
  }

  private openAndInitDatabase(): SqliteDatabaseLike {
    const mod = this.sqliteModule
    if (!mod) throw new Error('node:sqlite unavailable')
    const dir = dirname(this.dbPath)
    // Lazy mkdirSync avoided; mkdir called in async sync, here handle existing dir or recreate via fs.mkdirSync
    if (!existsSync(dir)) {
      const req = createRequire(import.meta.url)
      const fs = req('fs') as { mkdirSync: (p: string, opts: { recursive: boolean }) => void }
      fs.mkdirSync(dir, { recursive: true })
    }
    const db = new mod.DatabaseSync(this.dbPath)
    try {
      db.exec('PRAGMA journal_mode = WAL;')
      db.exec('PRAGMA synchronous = NORMAL;')
      db.exec('PRAGMA busy_timeout = 5000;')
      db.exec('PRAGMA temp_store = MEMORY;')
      this.initSchema(db)
      // Validate FTS5 virtual table is readable
      db.prepare('SELECT rowid FROM messages_fts LIMIT 1').get()
      this.db = db
      this.degradedReason = undefined
      if (this.state === 'degraded') this.state = 'idle'
      return db
    } catch (err) {
      try {
        db.close()
      } catch {
        // ignore close failure
      }
      throw err
    }
  }

  private initSchema(db: SqliteDatabaseLike): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS index_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    const row = db.prepare('SELECT value FROM index_meta WHERE key = ?').get('schema_version')
    if (row && String(row.value) !== INDEX_SCHEMA_VERSION) {
      db.exec(`
        DROP TABLE IF EXISTS messages_fts;
        DROP TABLE IF EXISTS messages;
        DROP TABLE IF EXISTS sessions;
      `)
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        file_path TEXT NOT NULL,
        cwd TEXT NOT NULL,
        cwd_norm TEXT NOT NULL,
        title TEXT NOT NULL,
        is_worker INTEGER NOT NULL DEFAULT 0,
        mtime_ms INTEGER NOT NULL,
        file_size INTEGER NOT NULL,
        leaf_id TEXT,
        branch_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        message_count INTEGER NOT NULL,
        first_user_preview TEXT NOT NULL DEFAULT '',
        last_assistant_preview TEXT NOT NULL DEFAULT '',
        indexed_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_cwd_updated ON sessions (cwd_norm, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sessions_updated ON sessions (updated_at DESC);

      CREATE TABLE IF NOT EXISTS messages (
        session_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        message_id TEXT NOT NULL,
        role TEXT NOT NULL,
        timestamp INTEGER NOT NULL,
        text TEXT NOT NULL,
        incomplete INTEGER NOT NULL DEFAULT 0,
        image_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, message_id)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session_seq ON messages (session_id, seq);

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        session_id UNINDEXED,
        message_id UNINDEXED,
        role UNINDEXED,
        title,
        body,
        tokenize='trigram'
      );
    `)
    db.prepare(
      'INSERT INTO index_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    ).run('schema_version', INDEX_SCHEMA_VERSION)
  }

  private resetDatabaseFiles(): void {
    if (this.db) {
      try {
        this.db.close()
      } catch {
        // ignore
      }
      this.db = null
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        rmSync(`${this.dbPath}${suffix}`, { force: true })
      } catch {
        // ignore
      }
    }
  }

  private runWithCorruptionRecovery<T>(fn: (db: SqliteDatabaseLike) => T, fallback: T): T {
    const db = this.ensureOpen()
    if (!db) return fallback
    try {
      return fn(db)
    } catch (err) {
      if (isCorruptionError(err)) {
        this.resetDatabaseFiles()
        const reopened = this.ensureOpen()
        if (!reopened) return fallback
        try {
          this.scheduleBackgroundSync(0)
          return fn(reopened)
        } catch {
          return fallback
        }
      }
      return fallback
    }
  }

  public markDirty(sessionId: string): void {
    if (!sessionId || this.disposed) return
    this.dirtySessionIds.add(sessionId)
    this.scheduleBackgroundSync(150)
  }

  public removeSession(sessionId: string): void {
    if (!sessionId) return
    this.dirtySessionIds.delete(sessionId)
    this.runWithCorruptionRecovery((db) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('DELETE FROM messages_fts WHERE session_id = ?').run(sessionId)
        db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId)
        db.prepare('DELETE FROM sessions WHERE session_id = ?').run(sessionId)
        db.exec('COMMIT')
      } catch (err) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // ignore
        }
        throw err
      }
    }, undefined)
  }

  public scheduleBackgroundSync(delayMs = 50): void {
    if (this.disposed || !this.sqliteModule) return
    if (this.syncTimer) return
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null
      void this.syncAll()
    }, delayMs)
    if (typeof this.syncTimer.unref === 'function') {
      this.syncTimer.unref()
    }
  }

  private upsertSnapshot(
    db: SqliteDatabaseLike,
    snapshot: SessionSnapshot,
    mtimeMs: number,
    fileSize: number
  ): void {
    if (snapshot.isWorker) {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('DELETE FROM messages_fts WHERE session_id = ?').run(snapshot.sessionId)
        db.prepare('DELETE FROM messages WHERE session_id = ?').run(snapshot.sessionId)
        db.prepare('DELETE FROM sessions WHERE session_id = ?').run(snapshot.sessionId)
        db.exec('COMMIT')
      } catch (err) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // ignore
        }
        throw err
      }
      return
    }

    const firstUser = snapshot.messages.find((m) => m.role === 'user')
    const lastAssistant = [...snapshot.messages].reverse().find((m) => m.role === 'assistant')
    const firstUserPreview = firstUser ? redactRecallText(firstUser.text).replace(/\s+/g, ' ').slice(0, 220) : ''
    const lastAssistantPreview = lastAssistant
      ? redactRecallText(lastAssistant.text).replace(/\s+/g, ' ').slice(0, 220)
      : ''
    const cwdNorm = normalizeWorkspacePath(snapshot.cwd)
    const now = Date.now()

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('DELETE FROM messages_fts WHERE session_id = ?').run(snapshot.sessionId)
      db.prepare('DELETE FROM messages WHERE session_id = ?').run(snapshot.sessionId)
      db.prepare(`
        INSERT INTO sessions (
          session_id, file_path, cwd, cwd_norm, title, is_worker,
          mtime_ms, file_size, leaf_id, branch_hash,
          created_at, updated_at, message_count,
          first_user_preview, last_assistant_preview, indexed_at
        ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          file_path = excluded.file_path,
          cwd = excluded.cwd,
          cwd_norm = excluded.cwd_norm,
          title = excluded.title,
          is_worker = 0,
          mtime_ms = excluded.mtime_ms,
          file_size = excluded.file_size,
          leaf_id = excluded.leaf_id,
          branch_hash = excluded.branch_hash,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at,
          message_count = excluded.message_count,
          first_user_preview = excluded.first_user_preview,
          last_assistant_preview = excluded.last_assistant_preview,
          indexed_at = excluded.indexed_at
      `).run(
        snapshot.sessionId,
        snapshot.filePath,
        snapshot.cwd,
        cwdNorm,
        snapshot.title,
        mtimeMs,
        fileSize,
        snapshot.leafId,
        snapshot.branchHash,
        snapshot.createdAt,
        snapshot.updatedAt,
        snapshot.messages.length,
        firstUserPreview,
        lastAssistantPreview,
        now
      )

      const insertMsg = db.prepare(`
        INSERT INTO messages (session_id, seq, message_id, role, timestamp, text, incomplete, image_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      const insertFts = db.prepare(`
        INSERT INTO messages_fts (session_id, message_id, role, title, body)
        VALUES (?, ?, ?, ?, ?)
      `)

      for (const msg of snapshot.messages) {
        insertMsg.run(
          snapshot.sessionId,
          msg.seq,
          msg.messageId,
          msg.role,
          msg.timestamp,
          msg.text,
          msg.incomplete ? 1 : 0,
          msg.imageCount
        )
        insertFts.run(
          snapshot.sessionId,
          msg.messageId,
          msg.role,
          snapshot.title,
          msg.text
        )
      }
      db.exec('COMMIT')
    } catch (err) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // ignore
      }
      throw err
    }
  }

  private async yieldToLoop(): Promise<void> {
    await new Promise<void>((resolveYield) => setImmediate(resolveYield))
  }

  /**
   * Perform a bounded sync before search queries so freshly written/dirty
   * sessions are immediately searchable while huge histories remain non-blocking.
   */
  public async ensureSyncedWithBudget(maxMs = 250): Promise<'idle' | 'partial' | 'degraded'> {
    if (this.disposed) return 'partial'
    if (!this.sqliteModule) return 'degraded'
    const db = this.ensureOpen()
    if (!db) return 'degraded'

    const started = Date.now()
    let hasMore = false

    // 1. Always refresh explicitly dirty sessions first (including live snapshots).
    if (this.dirtySessionIds.size > 0) {
      const dirtyBatch = [...this.dirtySessionIds]
      this.dirtySessionIds.clear()
      for (const sessionId of dirtyBatch) {
        if (this.disposed) return 'partial'
        await this.syncSingleSessionById(db, sessionId)
      }
    }

    // 2. Scan files up to budget to catch new/changed/deleted sessions.
    await mkdir(this.sessionsDir, { recursive: true }).catch(() => undefined)
    let files: string[] = []
    try {
      files = (await readdir(this.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
    } catch {
      files = []
    }

    const existingRows = db
      .prepare('SELECT session_id, file_path, mtime_ms, file_size FROM sessions')
      .all()
    const byPath = new Map<string, { sessionId: string; mtimeMs: number; fileSize: number }>()
    const currentPaths = new Set<string>()
    for (const file of files) {
      currentPaths.add(join(this.sessionsDir, file))
    }
    for (const row of existingRows) {
      const filePath = String(row.file_path ?? '')
      const sessionId = String(row.session_id ?? '')
      if (!currentPaths.has(filePath)) {
        const live = this.liveProvider?.getLiveSnapshot(sessionId)
        if (!live) {
          this.removeSession(sessionId)
        }
        continue
      }
      byPath.set(filePath, {
        sessionId,
        mtimeMs: Number(row.mtime_ms ?? 0),
        fileSize: Number(row.file_size ?? 0)
      })
    }

    let processed = 0
    for (const file of files) {
      if (this.disposed) return 'partial'
      if (Date.now() - started >= maxMs) {
        hasMore = true
        break
      }
      const fullPath = join(this.sessionsDir, file)
      try {
        const info = await stat(fullPath)
        if (!info.isFile()) continue
        const prev = byPath.get(fullPath)
        if (prev && prev.mtimeMs === Math.floor(info.mtimeMs) && prev.fileSize === info.size) {
          continue
        }
        const snapshot = await loadDiskSessionSnapshot(fullPath, info.mtimeMs)
        if (snapshot) {
          this.upsertSnapshot(db, snapshot, Math.floor(info.mtimeMs), info.size)
          processed++
        }
      } catch {
        // Skip transient unreadable files
      }
      if (processed > 0 && processed % SYNC_YIELD_EVERY_FILES === 0) {
        await this.yieldToLoop()
      }
    }

    if (hasMore) {
      this.state = 'partial'
      this.scheduleBackgroundSync(20)
      return 'partial'
    }

    this.lastSyncAt = Date.now()
    this.state = 'idle'
    return 'idle'
  }

  private async syncSingleSessionById(db: SqliteDatabaseLike, sessionId: string): Promise<void> {
    const live = this.liveProvider?.getLiveSnapshot(sessionId)
    if (live) {
      let mtimeMs = 0
      let fileSize = 0
      if (live.filePath) {
        try {
          const info = await stat(live.filePath)
          mtimeMs = Math.floor(info.mtimeMs)
          fileSize = info.size
        } catch {
          // live session might not have flushed yet
        }
      }
      this.upsertSnapshot(db, live, mtimeMs, fileSize)
      return
    }

    // Locate disk file for non-active session
    const row = db
      .prepare('SELECT file_path FROM sessions WHERE session_id = ?')
      .get(sessionId)
    const knownPath = row ? String(row.file_path ?? '') : ''
    if (knownPath && existsSync(knownPath)) {
      try {
        const info = await stat(knownPath)
        const snap = await loadDiskSessionSnapshot(knownPath, info.mtimeMs)
        if (snap) {
          this.upsertSnapshot(db, snap, Math.floor(info.mtimeMs), info.size)
          return
        }
      } catch {
        // fall through
      }
    }

    try {
      const files = (await readdir(this.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
      files.sort((a, b) => (a.includes(sessionId) ? 0 : 1) - (b.includes(sessionId) ? 0 : 1))
      for (const file of files) {
        const fullPath = join(this.sessionsDir, file)
        const info = await stat(fullPath).catch(() => null)
        if (!info?.isFile()) continue
        const snap = await loadDiskSessionSnapshot(fullPath, info.mtimeMs)
        if (snap && snap.sessionId === sessionId) {
          this.upsertSnapshot(db, snap, Math.floor(info.mtimeMs), info.size)
          return
        }
      }
    } catch {
      // ignore
    }
  }

  public async syncAll(): Promise<void> {
    if (this.disposed || !this.sqliteModule) return
    if (this.activeSyncPromise) {
      this.needsResync = true
      return this.activeSyncPromise
    }

    const run = async (): Promise<void> => {
      do {
        this.needsResync = false
        this.state = 'indexing'
        const db = this.ensureOpen()
        if (!db) return

        try {
          await mkdir(this.sessionsDir, { recursive: true }).catch(() => undefined)
          const files = (await readdir(this.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
          const currentPaths = new Set(files.map((f) => join(this.sessionsDir, f)))

          const existingRows = db
            .prepare('SELECT session_id, file_path, mtime_ms, file_size FROM sessions')
            .all()
          const byPath = new Map<string, { sessionId: string; mtimeMs: number; fileSize: number }>()
          for (const row of existingRows) {
            const filePath = String(row.file_path ?? '')
            const sessionId = String(row.session_id ?? '')
            if (!currentPaths.has(filePath)) {
              const live = this.liveProvider?.getLiveSnapshot(sessionId)
              if (!live) this.removeSession(sessionId)
              continue
            }
            byPath.set(filePath, {
              sessionId,
              mtimeMs: Number(row.mtime_ms ?? 0),
              fileSize: Number(row.file_size ?? 0)
            })
          }

          // Refresh any explicitly dirty session IDs first
          if (this.dirtySessionIds.size > 0) {
            const dirtyBatch = [...this.dirtySessionIds]
            this.dirtySessionIds.clear()
            for (const sessionId of dirtyBatch) {
              if (this.disposed) return
              await this.syncSingleSessionById(db, sessionId)
            }
          }

          let sliceStart = Date.now()
          let sinceYield = 0
          for (const file of files) {
            if (this.disposed) return
            const fullPath = join(this.sessionsDir, file)
            try {
              const info = await stat(fullPath)
              if (!info.isFile()) continue
              const prev = byPath.get(fullPath)
              if (prev && prev.mtimeMs === Math.floor(info.mtimeMs) && prev.fileSize === info.size) {
                continue
              }
              const snapshot = await loadDiskSessionSnapshot(fullPath, info.mtimeMs)
              if (snapshot) {
                this.upsertSnapshot(db, snapshot, Math.floor(info.mtimeMs), info.size)
              }
            } catch {
              // ignore transient unreadable files
            }
            sinceYield++
            if (sinceYield >= SYNC_YIELD_EVERY_FILES || Date.now() - sliceStart >= SYNC_YIELD_AFTER_MS) {
              await this.yieldToLoop()
              sliceStart = Date.now()
              sinceYield = 0
            }
          }

          // Sync any live sessions not yet flushed to disk
          if (this.liveProvider) {
            for (const id of this.liveProvider.listLiveSessionIds()) {
              if (this.disposed) return
              const live = this.liveProvider.getLiveSnapshot(id)
              if (!live || live.messages.length === 0) continue
              this.upsertSnapshot(db, live, 0, 0)
            }
          }

          this.lastSyncAt = Date.now()
          this.state = 'idle'
        } catch (err) {
          if (isCorruptionError(err)) {
            this.resetDatabaseFiles()
            this.needsResync = true
          } else {
            this.state = 'degraded'
            this.degradedReason = err instanceof Error ? err.message : String(err)
          }
        }
      } while (this.needsResync && !this.disposed)
    }

    this.activeSyncPromise = run().finally(() => {
      this.activeSyncPromise = null
    })
    return this.activeSyncPromise
  }

  public async rebuildAll(): Promise<AgentConversationRecallIndexStats> {
    if (this.activeSyncPromise) {
      await this.activeSyncPromise.catch(() => undefined)
    }
    if (!this.sqliteModule) {
      return this.getStats()
    }
    this.resetDatabaseFiles()
    this.dirtySessionIds.clear()
    await this.syncAll()
    return this.getStats()
  }

  public getSessionSummary(sessionId: string): IndexedSessionSummary | null {
    return this.runWithCorruptionRecovery((db) => {
      const row = db
        .prepare(`
          SELECT session_id, file_path, cwd, cwd_norm, title, is_worker,
                 leaf_id, branch_hash, created_at, updated_at, message_count,
                 first_user_preview, last_assistant_preview
          FROM sessions
          WHERE session_id = ?
        `)
        .get(sessionId)
      if (!row) return null
      return {
        sessionId: String(row.session_id),
        filePath: String(row.file_path),
        cwd: String(row.cwd),
        cwdNorm: String(row.cwd_norm),
        title: String(row.title),
        isWorker: Number(row.is_worker) === 1,
        leafId: row.leaf_id ? String(row.leaf_id) : null,
        branchHash: String(row.branch_hash),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
        messageCount: Number(row.message_count),
        firstUserPreview: String(row.first_user_preview ?? ''),
        lastAssistantPreview: String(row.last_assistant_preview ?? '')
      }
    }, null)
  }

  public search(options: IndexSearchOptions): IndexSearchHit[] {
    if (!this.sqliteModule) return []
    return this.runWithCorruptionRecovery((db) => this.executeSearch(db, options), [])
  }

  private buildScopeClause(
    options: IndexSearchOptions,
    sessionAlias: string
  ): { sql: string; params: unknown[] } {
    const clauses: string[] = [`${sessionAlias}.is_worker = 0`]
    const params: unknown[] = []

    if (options.excludedCwdNorms && options.excludedCwdNorms.length > 0) {
      const placeholders = options.excludedCwdNorms.map(() => '?').join(', ')
      clauses.push(`${sessionAlias}.cwd_norm NOT IN (${placeholders})`)
      params.push(...options.excludedCwdNorms)
    }

    if (options.cwdNorm) {
      if (options.includeSessionIds && options.includeSessionIds.length > 0) {
        const placeholders = options.includeSessionIds.map(() => '?').join(', ')
        clauses.push(`(${sessionAlias}.cwd_norm = ? OR ${sessionAlias}.session_id IN (${placeholders}))`)
        params.push(options.cwdNorm, ...options.includeSessionIds)
      } else {
        clauses.push(`${sessionAlias}.cwd_norm = ?`)
        params.push(options.cwdNorm)
      }
    }

    if (options.excludeSessionId) {
      clauses.push(`${sessionAlias}.session_id != ?`)
      params.push(options.excludeSessionId)
    }
    if (options.after !== undefined) {
      clauses.push(`${sessionAlias}.updated_at >= ?`)
      params.push(options.after)
    }
    if (options.before !== undefined) {
      clauses.push(`${sessionAlias}.updated_at <= ?`)
      params.push(options.before)
    }

    return { sql: clauses.join(' AND '), params }
  }

  private executeSearch(db: SqliteDatabaseLike, options: IndexSearchOptions): IndexSearchHit[] {
    const limit = Math.max(1, Math.min(50, options.limit))
    const rawQuery = (options.query ?? '').trim()
    const scope = this.buildScopeClause(options, 's')

    if (!rawQuery) {
      const rows = db
        .prepare(`
          SELECT s.session_id, s.title, s.cwd, s.cwd_norm, s.updated_at, s.created_at,
                 s.message_count, s.first_user_preview, s.last_assistant_preview
          FROM sessions s
          WHERE ${scope.sql}
          ORDER BY s.updated_at DESC
          LIMIT ?
        `)
        .all(...scope.params, limit)
      return rows.map((r) => ({
        sessionId: String(r.session_id),
        title: String(r.title),
        cwd: String(r.cwd),
        cwdNorm: String(r.cwd_norm),
        updatedAt: Number(r.updated_at),
        createdAt: Number(r.created_at),
        messageCount: Number(r.message_count),
        anchorMessageId: null,
        anchorRole: null,
        anchorTimestamp: Number(r.updated_at),
        snippet: String(r.first_user_preview || r.last_assistant_preview || '').slice(0, 280),
        hitCount: 0,
        score: 0,
        matchKind: 'recent'
      }))
    }

    const terms = tokenizeQuery(rawQuery)
    const ftsTerms = terms.filter((t) => t.length >= 3)
    const shortTerms = terms.filter((t) => t.length < 3)

    const hitBySession = new Map<string, IndexSearchHit>()
    const rawQueryLower = rawQuery.toLowerCase()

    // 1. Always score title hits first so short titles or exact title phrases rank high.
    const titleWhereParts: string[] = [scope.sql]
    const titleParams: unknown[] = [...scope.params]
    for (const term of terms) {
      titleWhereParts.push(`s.title LIKE ? ESCAPE '\\'`)
      titleParams.push(`%${escapeLikePattern(term)}%`)
    }
    const titleRows = db
      .prepare(`
        SELECT s.session_id, s.title, s.cwd, s.cwd_norm, s.updated_at, s.created_at,
               s.message_count, s.first_user_preview, s.last_assistant_preview
        FROM sessions s
        WHERE ${titleWhereParts.join(' AND ')}
        ORDER BY s.updated_at DESC
        LIMIT ?
      `)
      .all(...titleParams, limit * 3)

    for (const r of titleRows) {
      const sessionId = String(r.session_id)
      const title = String(r.title)
      const exactTitle = title.toLowerCase() === rawQueryLower ? 100 : 50
      hitBySession.set(sessionId, {
        sessionId,
        title,
        cwd: String(r.cwd),
        cwdNorm: String(r.cwd_norm),
        updatedAt: Number(r.updated_at),
        createdAt: Number(r.created_at),
        messageCount: Number(r.message_count),
        anchorMessageId: null,
        anchorRole: null,
        anchorTimestamp: Number(r.updated_at),
        snippet: String(r.first_user_preview || r.last_assistant_preview || '').slice(0, 280),
        hitCount: 1,
        score: exactTitle,
        matchKind: 'title'
      })
    }

    // 2. Content search: FTS5 trigram for >=3-char terms + parameterized LIKE for <3-char terms.
    let contentRows: Array<Record<string, unknown>> = []
    if (ftsTerms.length > 0) {
      const matchExpr = ftsTerms.map(escapeFtsPhrase).join(' ')
      const likeClauses: string[] = []
      const likeParams: unknown[] = []
      for (const st of shortTerms) {
        likeClauses.push(`(s.title LIKE ? ESCAPE '\\' OR m.text LIKE ? ESCAPE '\\')`)
        const pat = `%${escapeLikePattern(st)}%`
        likeParams.push(pat, pat)
      }
      const extraWhere = likeClauses.length > 0 ? `AND ${likeClauses.join(' AND ')}` : ''
      contentRows = db
        .prepare(`
          SELECT s.session_id, s.title, s.cwd, s.cwd_norm, s.updated_at, s.created_at,
                 s.message_count, m.message_id, m.role, m.timestamp, m.text,
                 bm25(messages_fts, 0.0, 0.0, 0.0, 4.0, 1.0) AS rank
          FROM messages_fts
          JOIN messages m ON m.session_id = messages_fts.session_id AND m.message_id = messages_fts.message_id
          JOIN sessions s ON s.session_id = messages_fts.session_id
          WHERE messages_fts MATCH ? AND ${scope.sql} ${extraWhere}
          ORDER BY rank ASC, m.timestamp DESC
          LIMIT 160
        `)
        .all(matchExpr, ...scope.params, ...likeParams)
    } else if (shortTerms.length > 0) {
      const likeClauses: string[] = []
      const likeParams: unknown[] = []
      for (const st of shortTerms) {
        likeClauses.push(`(s.title LIKE ? ESCAPE '\\' OR m.text LIKE ? ESCAPE '\\')`)
        const pat = `%${escapeLikePattern(st)}%`
        likeParams.push(pat, pat)
      }
      contentRows = db
        .prepare(`
          SELECT s.session_id, s.title, s.cwd, s.cwd_norm, s.updated_at, s.created_at,
                 s.message_count, m.message_id, m.role, m.timestamp, m.text,
                 0.0 AS rank
          FROM messages m
          JOIN sessions s ON s.session_id = m.session_id
          WHERE ${scope.sql} AND ${likeClauses.join(' AND ')}
          ORDER BY m.timestamp DESC
          LIMIT 160
        `)
        .all(...scope.params, ...likeParams)
    }

    for (const r of contentRows) {
      const sessionId = String(r.session_id)
      const rankVal = Number(r.rank ?? 0)
      // bm25 returns negative values where smaller (more negative) is better.
      const contentScore = 20 + Math.max(0, -rankVal)
      const msgText = String(r.text ?? '')
      const snippet = buildFocusedSnippet(msgText, terms)
      const existing = hitBySession.get(sessionId)
      if (!existing) {
        hitBySession.set(sessionId, {
          sessionId,
          title: String(r.title),
          cwd: String(r.cwd),
          cwdNorm: String(r.cwd_norm),
          updatedAt: Number(r.updated_at),
          createdAt: Number(r.created_at),
          messageCount: Number(r.message_count),
          anchorMessageId: String(r.message_id),
          anchorRole: String(r.role) === 'assistant' ? 'assistant' : 'user',
          anchorTimestamp: Number(r.timestamp),
          snippet,
          hitCount: 1,
          score: contentScore,
          matchKind: 'content'
        })
      } else {
        existing.hitCount += 1
        if (!existing.anchorMessageId) {
          existing.anchorMessageId = String(r.message_id)
          existing.anchorRole = String(r.role) === 'assistant' ? 'assistant' : 'user'
          existing.anchorTimestamp = Number(r.timestamp)
          if (snippet) existing.snippet = snippet
        }
        existing.score = Math.max(existing.score, contentScore) + 0.25
      }
    }

    const sorted = [...hitBySession.values()].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score
      return b.updatedAt - a.updatedAt
    })
    return sorted.slice(0, limit)
  }

  /**
   * Bounded fallback scan when `node:sqlite` is unavailable (degraded mode).
   */
  public async degradedScan(options: IndexSearchOptions): Promise<IndexSearchHit[]> {
    const terms = tokenizeQuery(options.query ?? '')
    const lowerTerms = terms.map((t) => t.toLowerCase())
    const excluded = new Set(options.excludedCwdNorms ?? [])
    const includeIds = new Set(options.includeSessionIds ?? [])
    const results: IndexSearchHit[] = []

    let files: string[] = []
    try {
      files = (await readdir(this.sessionsDir)).filter((f) => f.endsWith('.jsonl'))
    } catch {
      return []
    }

    const withStats = await Promise.all(
      files.slice(0, MAX_DEGRADED_SCAN_FILES).map(async (f) => {
        const fullPath = join(this.sessionsDir, f)
        const info = await stat(fullPath).catch(() => null)
        return info?.isFile() ? { fullPath, mtimeMs: info.mtimeMs } : null
      })
    )
    const valid = withStats
      .filter((x): x is { fullPath: string; mtimeMs: number } => x !== null)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)

    for (const item of valid) {
      const snap = await loadDiskSessionSnapshot(item.fullPath, item.mtimeMs)
      if (!snap || snap.isWorker) continue
      const cwdNorm = normalizeWorkspacePath(snap.cwd)
      if (excluded.has(cwdNorm)) continue
      if (options.cwdNorm && cwdNorm !== options.cwdNorm && !includeIds.has(snap.sessionId)) continue
      if (options.excludeSessionId && snap.sessionId === options.excludeSessionId) continue
      if (options.after !== undefined && snap.updatedAt < options.after) continue
      if (options.before !== undefined && snap.updatedAt > options.before) continue

      if (lowerTerms.length === 0) {
        const firstUser = snap.messages.find((m) => m.role === 'user')
        results.push({
          sessionId: snap.sessionId,
          title: snap.title,
          cwd: snap.cwd,
          cwdNorm,
          updatedAt: snap.updatedAt,
          createdAt: snap.createdAt,
          messageCount: snap.messages.length,
          anchorMessageId: null,
          anchorRole: null,
          anchorTimestamp: snap.updatedAt,
          snippet: firstUser ? firstUser.text.slice(0, 280) : '',
          hitCount: 0,
          score: 0,
          matchKind: 'recent'
        })
      } else {
        const titleLower = snap.title.toLowerCase()
        const titleMatch = lowerTerms.every((t) => titleLower.includes(t))
        let bestMsg = null as (typeof snap.messages)[number] | null
        let hitCount = titleMatch ? 1 : 0
        for (const m of snap.messages) {
          const textLower = m.text.toLowerCase()
          if (lowerTerms.every((t) => titleLower.includes(t) || textLower.includes(t))) {
            hitCount++
            if (!bestMsg) bestMsg = m
          }
        }
        if (hitCount > 0) {
          results.push({
            sessionId: snap.sessionId,
            title: snap.title,
            cwd: snap.cwd,
            cwdNorm,
            updatedAt: snap.updatedAt,
            createdAt: snap.createdAt,
            messageCount: snap.messages.length,
            anchorMessageId: bestMsg?.messageId ?? null,
            anchorRole: bestMsg?.role ?? null,
            anchorTimestamp: bestMsg?.timestamp ?? snap.updatedAt,
            snippet: bestMsg ? buildFocusedSnippet(bestMsg.text, terms) : snap.title,
            hitCount,
            score: titleMatch ? 50 : 20,
            matchKind: titleMatch ? 'title' : 'content'
          })
        }
      }
      if (results.length >= options.limit * 2) break
    }

    return results
      .sort((a, b) => (b.score !== a.score ? b.score - a.score : b.updatedAt - a.updatedAt))
      .slice(0, options.limit)
  }

  public dispose(): void {
    this.disposed = true
    if (this.syncTimer) {
      clearTimeout(this.syncTimer)
      this.syncTimer = null
    }
    if (this.db) {
      try {
        this.db.close()
      } catch {
        // ignore
      }
      this.db = null
    }
  }
}

export { buildLiveSessionSnapshot }
