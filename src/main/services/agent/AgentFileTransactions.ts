import { cp, mkdir, rm, unlink } from 'fs/promises'
import { existsSync } from 'fs'
import { join, resolve } from 'path'
import type { AgentTurnFileChanges } from '../../../shared/types/agentRuntime'
import { resolveTrackedAbsolutePath } from '../agentFileChangeTracker'
import { AgentWriteCoordinator, resourceKey, type ScanWindow } from '../agentWriteCoordinator'
import { AgentFileSnapshots, type FileChangeMeta } from './AgentFileSnapshots'
import { AgentTurnFileTracker, type FileChangeSessionState } from './AgentTurnFileTracker'
import { atomicWriteFile } from './agentFilePersistence'

/** Session-scoped file operations and the workspace-wide write coordinator.
 * All file mutations and scan exclusions use the same coordinator and timeline. */
export class AgentFileTransactions {
  private readonly writes = new AgentWriteCoordinator()
  readonly snapshots: AgentFileSnapshots
  readonly tracker: AgentTurnFileTracker

  constructor(
    sessionsDir: string,
    agentDir: string,
    private readonly getActiveSession: (sessionId: string) => FileChangeSessionState | undefined
  ) {
    this.snapshots = new AgentFileSnapshots(sessionsDir, getActiveSession)
    this.tracker = new AgentTurnFileTracker(agentDir, getActiveSession, this.snapshots, this.writes,
      (sessionId, cwd, paths) => this.recordWorkspaceWrites(sessionId, cwd, paths))
  }

  public cancelSession(sessionId: string): void {
    this.writes.cancelSession(sessionId)
  }

  public endScan(window?: ScanWindow): void {
    this.writes.endScan(window)
  }

  /** Retire an abandoned turn under the same lock as revert and history deletion. */
  public async retireRecord(sessionId: string): Promise<void> {
    await this.withFileOpsLock(sessionId, async () => {
      await rm(this.snapshots.fileChangesDir(sessionId), { recursive: true, force: true }).catch(() => undefined)
    })
  }

  /** Best-effort copy at the existing fork orchestration point. */
  public async copyRecord(sessionId: string, childSessionId: string): Promise<void> {
    try {
      const parentDir = this.snapshots.fileChangesDir(sessionId)
      const childDir = this.snapshots.fileChangesDir(childSessionId)
      if (existsSync(parentDir)) {
        await mkdir(childDir, { recursive: true })
        await cp(parentDir, childDir, { recursive: true })
      }
    } catch {
      // Best-effort; fork still succeeds without file-change history.
    }
  }

  // 跨会话文件写入时间线（回滚阻断用）：按 absKey 记录最近写入者；
  // 内存级、有界（2000 键 × 32 条），重启丢失后由内容校验兜底。
  private workspaceWriteTimeline = new Map<string, Array<{ sessionId: string; at: number; sha1: string | null }>>()

  private recordWorkspaceWrites(sessionId: string, cwd: string, paths: Array<{ path: string; sha1: string | null }>): void {
    const resolvedCwd = resolve(cwd)
    const now = Date.now()
    for (const item of paths) {
      const abs = resolveTrackedAbsolutePath(resolvedCwd, item.path)
      const posix = abs.replace(/\\/g, '/')
      const key = process.platform === 'win32' ? posix.toLowerCase() : posix
      let list = this.workspaceWriteTimeline.get(key)
      if (!list) {
        list = []
        this.workspaceWriteTimeline.set(key, list)
      }
      // 同会话同 sha 的连续重复记录折叠，保留时间线紧凑
      const last = list[list.length - 1]
      if (!last || last.sha1 !== item.sha1 || last.sessionId !== sessionId) {
        list.push({ sessionId, at: now, sha1: item.sha1 })
      } else {
        last.at = now
      }
      if (list.length > 32) list.splice(0, list.length - 32)
      if (this.workspaceWriteTimeline.size > 2000) {
        const oldest = this.workspaceWriteTimeline.keys().next().value
        if (oldest !== undefined) this.workspaceWriteTimeline.delete(oldest)
      }
    }
  }

  /**
   * 回滚前跨会话冲突检查：目标文件在本回合定稿（referenceAt）之后被其他会话
   * 写入过，且最新外部写入结果与当前文件内容不一致时，阻断静态覆盖。
   * 返回冲突文件清单（displayPath）；空数组表示无阻断。
   */
  private findForeignWriteConflicts(
    sessionId: string,
    cwd: string,
    referenceAt: number,
    files: Array<{ path: string; abs: string; currentSha1: string | null }>
  ): string[] {
    const resolvedCwd = resolve(cwd)
    const conflicts: string[] = []
    for (const file of files) {
      const abs = resolveTrackedAbsolutePath(resolvedCwd, file.path)
      const posix = abs.replace(/\\/g, '/')
      const key = process.platform === 'win32' ? posix.toLowerCase() : posix
      const list = this.workspaceWriteTimeline.get(key)
      if (!list) continue
      // 从最新往回找：参考时间之后、由其他会话写入的记录
      for (let i = list.length - 1; i >= 0; i--) {
        const entry = list[i]
        if (entry.at <= referenceAt) break
        if (entry.sessionId === sessionId) continue
        // 外部写入产物的 sha 与当前文件一致：说明那次外部写入就是现状，
        // 现状不匹配 target 时已被内容校验拦截；sha 一致且内容校验通过
        // （即外部写回等于 target）时不构成额外破坏，跳过。
        if (entry.sha1 !== null && entry.sha1 === file.currentSha1) break
        conflicts.push(file.path)
        break
      }
    }
    return conflicts
  }

  /**
   * 串行化会话文件操作，包括 file-changes 读改写以及分支复制和删除附件。
   * 两个侧栏实例可能共享同一记录，row-level busy 无法跨实例协调；
   * 无锁时并发 revert 会各自读到旧 meta，后写者静默覆盖前写者。
   * promise 链保证后者看到前者的写入，更新可组合。
   */
  private fileOpsChains = new Map<string, Promise<unknown>>()

  public async withFileOpsLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.fileOpsChains.get(sessionId) ?? Promise.resolve()
    const run = prev.catch(() => undefined).then(fn)
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    this.fileOpsChains.set(sessionId, tail)
    try {
      return await run
    } finally {
      if (this.fileOpsChains.get(sessionId) === tail) {
        this.fileOpsChains.delete(sessionId)
      }
    }
  }

  public getFileChanges(sessionId: string): Promise<AgentTurnFileChanges | null> {
    return this.snapshots.getFileChanges(sessionId)
  }

  public checkFilesStale(
    sessionId: string,
    paths: string[],
    kind: 'baseline' | 'target'
  ): Promise<Record<string, boolean>> {
    return this.snapshots.checkFilesStale(sessionId, paths, kind)
  }

  /**
   * Per-file revert state falls back to the record-level status for records
   * written before per-file undo existed.
   */
  private fileStatusOf(
    meta: AgentTurnFileChanges,
    path: string
  ): 'applied' | 'undone' {
    return meta.fileStatus?.[path] ?? meta.status
  }

  private recomputeRecordStatus(meta: AgentTurnFileChanges): void {
    const statuses: Record<string, 'applied' | 'undone'> = {}
    for (const f of meta.files) {
      statuses[f.path] = this.fileStatusOf(meta, f.path)
    }
    meta.fileStatus = statuses
    meta.status =
      meta.files.length > 0 && meta.files.every((f) => statuses[f.path] === 'undone')
        ? 'undone'
        : 'applied'
  }

  private async persistFileChangeMeta(
    sessionId: string,
    meta: AgentTurnFileChanges & { blobs?: Record<string, string>; cwd?: string; updatedAt?: number }
  ): Promise<void> {
    // Atomic write: readers (checkFilesStale/getFileChanges) do not hold the
    // file-ops lock, so a plain writeFile could be observed mid-truncation as
    // corrupt JSON. Temp+rename makes every reader see either the complete
    // old or the complete new record.
    await atomicWriteFile(
      join(this.snapshots.fileChangesDir(sessionId), 'index.json'),
      Buffer.from(JSON.stringify(meta, null, 2), 'utf8')
    )
  }

  /**
   * 回滚本回合文件修改（全部或指定 paths）。已撤销文件视为幂等 no-op，
   * 其撤销后内容是用户自己的编辑，绝不能再覆盖。
   * 必须经 `revertFileChanges` 包装器或已持有 `withFileOpsLock` 时调用。
   */
  public async revertFileChangesCore(sessionId: string, paths?: string[]): Promise<string | null> {
    const active = this.getActiveSession(sessionId)
    if (active?.isRunning) {
      return '任务正在运行，无法安全撤销，请先停止'
    }
    await this.snapshots.waitForFileChangePersist(sessionId)
    const meta = await this.snapshots.loadFileChanges(sessionId)
    if (!meta || meta.files.length === 0) return '没有可撤销的文件修改'
    let scope = meta.files
    if (paths && paths.length > 0) {
      const wanted = new Set(paths)
      scope = meta.files.filter((f) => wanted.has(f.path))
      if (scope.length === 0) return '所选文件不在本次修改记录中'
    }
    const pendingFiles = scope.filter((f) => this.fileStatusOf(meta, f.path) !== 'undone')
    if (pendingFiles.length === 0) {
      // Nothing left to revert in scope. Per-file invocations are silent
      // no-ops (the desired end state already holds); batch keeps the legacy error.
      return paths && paths.length > 0 ? null : '本次修改已被撤销'
    }
    const rawCwd = meta.cwd ?? active?.cwd ?? ''
    const cwd = rawCwd ? resolve(rawCwd) : ''
    if (!cwd) return '无法确定工作目录'
    const keys = await Promise.all(pendingFiles.map(file => resourceKey(resolveTrackedAbsolutePath(cwd, file.path))))
    return this.writes.run(sessionId, keys, undefined, () => undefined, async () => {
      if (active?.isRunning) return '任务正在运行，请先停止'
      this.writes.exclude(keys)
      const error = await this.revertLocked(sessionId, cwd, meta, pendingFiles)
      if (!error) for (const key of keys) active?.fileRevisions?.delete(key)
      return error
    })
  }

  private async revertLocked(
    sessionId: string, cwd: string, meta: FileChangeMeta, pendingFiles: AgentTurnFileChanges['files']
  ): Promise<string | null> {
    // Validate every in-scope file first, then apply. Files may legitimately
    // already match their baseline (user reverted one manually, or a previous
    // attempt failed partway) — treating that as satisfied instead of a
    // conflict keeps retries idempotent and prevents a partial failure from
    // deadlocking the user out of ever completing the revert.
    interface PlannedWrite {
      file: (typeof meta.files)[number]
      abs: string
      kind: 'write' | 'delete' | 'noop'
      content?: Buffer
      currentSha1?: string | null
    }
    const plan: PlannedWrite[] = []
    const blockers: string[] = []
    for (const file of pendingFiles) {
      const target = meta.target[file.path]
      const abs = resolveTrackedAbsolutePath(cwd, file.path)
      if (!target) {
        // A file without its post-turn snapshot cannot be validated against
        // the "unchanged since the turn" invariant — fail closed.
        blockers.push(`"${file.name}" 缺少修改后快照`)
        continue
      }
      const current = await this.snapshots.captureFileSnapshot(abs)
      const baseline = meta.baseline[file.path]
      const baselineSha = baseline?.sha1 ?? null
      if (current.sha1 === target.sha1) {
        if (baselineSha === null) {
          plan.push({ file, abs, kind: 'delete', currentSha1: current.sha1 })
        } else {
          if (file.noBaselineBlob) {
            blockers.push(`"${file.name}" 缺少修改前基线快照（命令修改或超大文件）`)
            continue
          }
          const blobName = meta.blobs?.[`baseline:${file.path}`]
          const content = blobName ? await this.snapshots.readBlob(sessionId, blobName) : null
          if (content === null) {
            blockers.push(`缺少 "${file.name}" 的基线快照`)
            continue
          }
          plan.push({ file, abs, kind: 'write', content, currentSha1: current.sha1 })
        }
        continue
      }
      if (current.sha1 === baselineSha) {
        plan.push({ file, abs, kind: 'noop' })
        continue
      }
      blockers.push(`文件 "${file.name}" 在此期间被外部修改`)
    }
    if (blockers.length > 0) {
      return `${blockers[0]}${blockers.length > 1 ? ` 等 ${blockers.length} 处问题` : ''}，无法安全撤销`
    }

    // 跨会话回滚阻断：内容校验通过但文件在本回合定稿后被另一 Agent 会话写入过
    // （且外部写入结果与当前文件不一致）时，阻断静态覆盖并给出冲突清单，
    // 保护并发工作成果不被静默回滚。
    const conflictTargets = plan
      .filter((item) => item.kind !== 'noop')
      .map((item) => ({
        path: item.file.path,
        abs: item.abs,
        currentSha1: item.currentSha1 ?? null
      }))
    const foreignConflicts = this.findForeignWriteConflicts(
      sessionId,
      cwd,
      meta.updatedAt ?? 0,
      conflictTargets
    )
    if (foreignConflicts.length > 0) {
      const preview = foreignConflicts.slice(0, 3).map((p) => `"${p}"`).join('、')
      return `检测到跨会话冲突：${preview}${foreignConflicts.length > 3 ? ` 等 ${foreignConflicts.length} 个文件` : ''} 在本回合后被另一 Agent 会话修改，已阻断撤销以保护并发成果`
    }

    // Each write is crash-atomic (temp + rename); failures are collected per
    // file. Successfully written files are still marked undone so the record
    // reflects the true per-file state; the retry then only revalidates the
    // remainder instead of deadlocking on files already reverted.
    const succeeded = new Set<string>()
    const failures: string[] = []
    for (const item of plan) {
      try {
        if (item.kind === 'noop') continue
        if (item.kind === 'delete') {
          await unlink(item.abs).catch((err: unknown) => {
            // Already gone counts as satisfied (idempotent retry); anything
            // else (locks, permissions) is a real failure the user must see.
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
          })
          succeeded.add(item.file.path)
          continue
        }
        await atomicWriteFile(item.abs, item.content!)
        succeeded.add(item.file.path)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        failures.push(`"${item.file.name}": ${msg}`)
      }
    }
    meta.fileStatus = meta.fileStatus ?? {}
    for (const item of plan) {
      if (item.kind === 'noop' || succeeded.has(item.file.path)) {
        meta.fileStatus[item.file.path] = 'undone'
      }
    }
    this.recomputeRecordStatus(meta)
    await this.persistFileChangeMeta(sessionId, meta)
    // 回滚本身也是工作区写入：计入时间线，供其他会话的回滚阻断参考。
    this.recordWorkspaceWrites(
      sessionId,
      cwd,
      plan
        .filter((item) => item.kind !== 'noop' && succeeded.has(item.file.path))
        .map((item) => ({ path: item.file.path, sha1: meta.baseline[item.file.path]?.sha1 ?? null }))
    )
    if (failures.length > 0) {
      return `部分文件撤销失败（${failures[0]}${failures.length > 1 ? ` 等 ${failures.length} 处` : ''}）。已成功的文件保持撤销状态，修复后可重试`
    }
    return null
  }

  public async revertFileChanges(sessionId: string, paths?: string[]): Promise<string | null> {
    return this.withFileOpsLock(sessionId, () => this.revertFileChangesCore(sessionId, paths))
  }

  /**
   * Reapply previously reverted changes — either all undone files, or only
   * the files given in `paths`. Files already at target are no-ops so partial
   * retries stay idempotent.
   */
  private async reapplyFileChangesCore(sessionId: string, paths?: string[]): Promise<string | null> {
    const active = this.getActiveSession(sessionId)
    if (active?.isRunning) {
      return '任务正在运行，无法安全恢复，请先停止'
    }
    await this.snapshots.waitForFileChangePersist(sessionId)
    const meta = await this.snapshots.loadFileChanges(sessionId)
    if (!meta || meta.files.length === 0) return '没有可恢复的文件修改'
    let scope = meta.files
    if (paths && paths.length > 0) {
      const wanted = new Set(paths)
      scope = meta.files.filter((f) => wanted.has(f.path))
      if (scope.length === 0) return '所选文件不在本次修改记录中'
    }
    const undoneFiles = scope.filter((f) => this.fileStatusOf(meta, f.path) === 'undone')
    if (undoneFiles.length === 0) {
      return paths && paths.length > 0 ? null : '本次修改尚未撤销'
    }
    const rawCwd = meta.cwd ?? active?.cwd ?? ''
    const cwd = rawCwd ? resolve(rawCwd) : ''
    if (!cwd) return '无法确定工作目录'
    const keys = await Promise.all(undoneFiles.map(file => resourceKey(resolveTrackedAbsolutePath(cwd, file.path))))
    return this.writes.run(sessionId, keys, undefined, () => undefined, async () => {
      if (active?.isRunning) return '任务正在运行，请先停止'
      this.writes.exclude(keys)
      const error = await this.reapplyLocked(sessionId, cwd, meta, undoneFiles)
      if (!error) for (const key of keys) active?.fileRevisions?.delete(key)
      return error
    })
  }

  private async reapplyLocked(
    sessionId: string, cwd: string, meta: FileChangeMeta, undoneFiles: AgentTurnFileChanges['files']
  ): Promise<string | null> {
    // Validate first, then apply — same idempotent semantics as revert:
    // files already at target count as satisfied so partial retries complete.
    interface PlannedWrite {
      file: (typeof meta.files)[number]
      abs: string
      kind: 'write' | 'delete' | 'noop'
      content?: Buffer
    }
    const plan: PlannedWrite[] = []
    const blockers: string[] = []
    for (const file of undoneFiles) {
      const baseline = meta.baseline[file.path]
      const abs = resolveTrackedAbsolutePath(cwd, file.path)
      const current = await this.snapshots.captureFileSnapshot(abs)
      const baselineSha = baseline?.sha1 ?? null
      const target = meta.target[file.path]
      if (!target) {
        blockers.push(`"${file.name}" 缺少修改后快照`)
        continue
      }
      if (current.sha1 === baselineSha) {
        if (target.sha1 === null) {
          plan.push({ file, abs, kind: 'delete' })
        } else {
          const blobName = meta.blobs?.[`target:${file.path}`]
          const content = blobName ? await this.snapshots.readBlob(sessionId, blobName) : null
          if (content === null) {
            blockers.push(`缺少 "${file.name}" 的目标快照`)
            continue
          }
          plan.push({ file, abs, kind: 'write', content })
        }
        continue
      }
      const targetSha = target?.sha1 ?? null
      if (current.sha1 === targetSha) {
        plan.push({ file, abs, kind: 'noop' })
        continue
      }
      blockers.push(`文件 "${file.name}" 在撤销后被外部修改`)
    }
    if (blockers.length > 0) {
      return `${blockers[0]}${blockers.length > 1 ? ` 等 ${blockers.length} 处问题` : ''}，无法安全恢复`
    }

    const succeeded = new Set<string>()
    const failures: string[] = []
    for (const item of plan) {
      try {
        if (item.kind === 'noop') continue
        if (item.kind === 'delete') {
          await unlink(item.abs).catch((err: unknown) => {
            if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
          })
          succeeded.add(item.file.path)
          continue
        }
        await atomicWriteFile(item.abs, item.content!)
        succeeded.add(item.file.path)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        failures.push(`"${item.file.name}": ${msg}`)
      }
    }
    meta.fileStatus = meta.fileStatus ?? {}
    for (const item of plan) {
      if (item.kind === 'noop' || succeeded.has(item.file.path)) {
        meta.fileStatus[item.file.path] = 'applied'
      }
    }
    this.recomputeRecordStatus(meta)
    await this.persistFileChangeMeta(sessionId, meta)
    // 恢复（reapply）同样计入时间线：静态覆盖写入对其他会话的回滚阻断可见。
    this.recordWorkspaceWrites(
      sessionId,
      cwd,
      plan
        .filter((item) => item.kind !== 'noop' && succeeded.has(item.file.path))
        .map((item) => ({ path: item.file.path, sha1: meta.target[item.file.path]?.sha1 ?? null }))
    )
    if (failures.length > 0) {
      return `部分文件恢复失败（${failures[0]}${failures.length > 1 ? ` 等 ${failures.length} 处` : ''}）。已成功的文件保持恢复状态，修复后可重试`
    }
    return null
  }

  public async reapplyFileChanges(sessionId: string, paths?: string[]): Promise<string | null> {
    return this.withFileOpsLock(sessionId, () => this.reapplyFileChangesCore(sessionId, paths))
  }

}
