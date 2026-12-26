import { createHash } from 'crypto'
import { stat, readFile } from 'fs/promises'
import { join } from 'path'
import type { AgentFileSnapshot, AgentTurnFileChanges } from '../../../shared/types/agentRuntime'
import { resolveTrackedAbsolutePath } from '../agentFileChangeTracker'

export type FileChangeMeta = AgentTurnFileChanges & { cwd?: string; blobs?: Record<string, string>; updatedAt?: number }

interface PendingTurn {
  cwd: string
  pendingFileChangePersist?: Promise<void>
}

/** 只读视图。撤销/重做、写入锁和持久化仍由会话服务协调。 */
export class AgentFileSnapshots {
  constructor(
    private readonly sessionsDir: string,
    private readonly getActiveSession: (sessionId: string) => PendingTurn | undefined
  ) {}

  public async captureFileSnapshot(absolutePath: string): Promise<AgentFileSnapshot> {
    try {
      const info = await stat(absolutePath)
      const content = await readFile(absolutePath)
      const sha1 = createHash('sha1').update(content).digest('hex')
      return { path: absolutePath, mtimeMs: info.mtimeMs, size: info.size, sha1 }
    } catch {
      return { path: absolutePath, mtimeMs: null, size: null, sha1: null }
    }
  }

  public fileChangesDir(sessionId: string): string {
    return join(this.sessionsDir, sessionId, 'file-changes')
  }

  public async loadFileChanges(sessionId: string): Promise<FileChangeMeta | null> {
    try {
      const raw = await readFile(join(this.fileChangesDir(sessionId), 'index.json'), 'utf8')
      return JSON.parse(raw)
    } catch {
      return null
    }
  }

  public async readBlob(sessionId: string, name: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.fileChangesDir(sessionId), name))
    } catch {
      return null
    }
  }

  private async snapshotMatches(snapshot: AgentFileSnapshot, absolutePath: string): Promise<boolean> {
    const current = await this.captureFileSnapshot(absolutePath)
    if (snapshot.sha1 === null) return current.sha1 === null
    if (current.sha1 === null) return false
    return current.sha1 === snapshot.sha1
  }

  public async waitForFileChangePersist(sessionId: string): Promise<void> {
    const pending = this.getActiveSession(sessionId)?.pendingFileChangePersist
    if (pending) {
      await Promise.race([pending, new Promise<void>((r) => setTimeout(r, 3000))])
    }
  }

  public async getFileChanges(sessionId: string): Promise<AgentTurnFileChanges | null> {
    // Persist happens asynchronously after turn_end/agent_end; wait for the
    // in-flight write before reading, otherwise the renderer's mount-time query
    // races ahead of the disk write and the card never shows.
    await this.waitForFileChangePersist(sessionId)
    const meta = await this.loadFileChanges(sessionId)
    if (!meta) return null
    const { blobs: _blobs, ...rest } = meta
    return rest
  }

  public async checkFilesStale(
    sessionId: string,
    paths: string[],
    kind: 'baseline' | 'target'
  ): Promise<Record<string, boolean>> {
    const meta = await this.loadFileChanges(sessionId)
    const cwd = meta?.cwd ?? this.getActiveSession(sessionId)?.cwd ?? ''
    const snapshots = kind === 'baseline' ? meta?.baseline ?? {} : meta?.target ?? {}
    const otherSnapshots = kind === 'baseline' ? meta?.target ?? {} : meta?.baseline ?? {}
    const result: Record<string, boolean> = {}
    for (const p of paths) {
      const snap = snapshots[p]
      if (!snap) {
        result[p] = false
        continue
      }
      const abs = resolveTrackedAbsolutePath(cwd, p)
      const matches = await this.snapshotMatches(snap, abs)
      if (matches) {
        result[p] = false
        continue
      }
      // A file matching the OTHER snapshot end is not "stale" — it is already
      // at the state the operation would produce. The revert/reapply core
      // treats that as a satisfied no-op and converges the per-file status,
      // so blocking it in the UI would lock the user out of the only
      // recovery path (e.g. they manually restored the original content in
      // the editor: not-at-target but exactly-at-baseline).
      const other = otherSnapshots[p]
      if (other && (await this.snapshotMatches(other, abs))) {
        result[p] = false
        continue
      }
      result[p] = true
    }
    return result
  }
}
