import { readFile, rm } from 'fs/promises'
import { basename, join, resolve } from 'path'
import { createHash } from 'crypto'
import type { AgentFileChangeStatus, AgentFileSnapshot, AgentTurnFileChanges } from '../../../shared/types/agentRuntime'
import {
  SHELL_TOOLS, UNKNOWN_SHELL_BASELINE_SHA1, canTrackShellFile, captureBaselineWithContent,
  computeLineDiffCounts, diffWorkspaceMetadata, notifyDiffReviewBaselineCapture,
  normalizeTrackedFilePath, resolveTrackedAbsolutePath, scanWorkspaceMetadata, type WorkspaceFileMeta
} from '../agentFileChangeTracker'
import {
  absoluteToolPath, fileRevision, gitResource, pathKey, resourceKey,
  type AgentWriteCoordinator, type ScanWindow, type ShellWrites
} from '../agentWriteCoordinator'
import type { AgentFileSnapshots } from './AgentFileSnapshots'
import { persistFileChanges } from './agentFilePersistence'

export interface FileChangeSessionState {
  cwd: string
  session: { agent: { state: { messages: ReadonlyArray<{ role?: string }> } } }
  isRunning?: boolean
  turnFileChanges?: AgentTurnFileChanges
  /** 会话生命周期内累计变更过的文件路径集合（跨回合去重并集）。
   *  Worker 完成通知的 <files_changed> 计数来源；shell 写入经
   *  finalizeAndPersistFileChanges 同一漏斗合并，天然覆盖。 */
  filesChangedPaths?: Set<string>
  fileChangeKeyMap?: Map<string, string>
  baselineContents?: Map<string, Buffer | null | undefined>
  /** Canonical displayPath → capture timestamp (ms) of the corresponding baseline,
   * used to order it against the pre-shell workspace scan. */
  baselineCapturedAt?: Map<string, number>
  fileRevisions?: Map<string, string>
  scanWindow?: ScanWindow
  shellScan?: Promise<Map<string, WorkspaceFileMeta> | null>
  /** Lightweight workspace metadata snapshot taken before the first non-read-only shell command in this user turn.
   * `undefined` = no non-read-only shell command yet; `null` = scan hit circuit breaker and was skipped. */
  preShellWorkspaceSnapshot?: Map<string, WorkspaceFileMeta> | null
  preShellScanStartedAt?: number
  shellWriteExecuted?: boolean
  /** Persist is async (blob writes); the renderer may query before it lands.
   * Track the in-flight write so getFileChanges can wait instead of returning null. */
  pendingFileChangePersist?: Promise<void>
  /** 1-based user-turn index (count of user messages in live transcript); persisted with the
   * file-change record so the renderer can pin the card to the right turn. */
  turnCounter?: number
}

export interface PreparedWrite {
  files: Array<{ path: string; key: string; revision: string }>
  writeHash?: string
  gitKeys: string[]
  scan: boolean
}

/** Per-user-turn tracking, shell attribution and asynchronous record finalization. */
export class AgentTurnFileTracker {
  constructor(
    private readonly agentDir: string,
    private readonly getActiveSession: (sessionId: string) => FileChangeSessionState | undefined,
    private readonly fileSnapshots: AgentFileSnapshots,
    private readonly writes: AgentWriteCoordinator,
    private readonly recordWorkspaceWrites: (sessionId: string, cwd: string, paths: Array<{ path: string; sha1: string | null }>) => void
  ) {}

  public async prepareWrite(
    cwd: string, tool: string, args: Record<string, unknown>, shell?: ShellWrites
  ): Promise<PreparedWrite> {
    let paths: string[] = []
    if (tool === 'write_memory') {
      paths = [args.target === 'global' ? join(this.agentDir, 'MEMORY.md')
        : join(args.target === 'rules' ? this.agentDir : cwd, 'AGENTS.md')]
      if (args.target === 'project' && typeof args.key === 'string' && /^[a-z0-9-]{1,64}$/.test(args.key)) {
        paths.push(join(cwd, '.multideck', 'memory', args.key + '.md'))
      }
    } else if (SHELL_TOOLS.has(tool)) {
      paths = (shell?.files ?? []).map(path => absoluteToolPath(cwd, path))
    } else {
      const raw = args.path ?? args.filePath ?? args.file_path
      if (typeof raw === 'string' && raw) {
        const path = raw.replace(/^@/, '').replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
        paths.push(absoluteToolPath(cwd, path))
      }
    }
    const files = await Promise.all([...new Set(paths)].map(async path => {
      const [key, revision] = await Promise.all([resourceKey(path), fileRevision(path)])
      return { path, key, revision }
    }))
    const gitKeys = await Promise.all((shell?.gitDirs ?? []).map(dir => gitResource(absoluteToolPath(cwd, dir))))
    const writeHash = tool === 'write' && typeof args.content === 'string'
      ? createHash('sha1').update(args.content).digest('hex') : undefined
    return { files, gitKeys, writeHash, scan: SHELL_TOOLS.has(tool) && !shell?.complete }
  }

  public async executeTrackedTool<T extends { isError?: boolean }>(
    sessionId: string, active: FileChangeSessionState, name: string,
    plan: PreparedWrite, signal: AbortSignal | undefined, execute: () => Promise<T>, reportWaiting: (waiting: boolean) => void
  ): Promise<T> {
    const { files, gitKeys, scan } = plan
    const { cwd } = active
    const revisions = active.fileRevisions ??= new Map<string, string>()
    if (name === 'read') {
      const result = await execute()
      if (!result.isError) for (const file of files) revisions.set(file.key, file.revision)
      return result
    }
    const keys = [...files.map(file => file.key), ...gitKeys]
    return this.writes.run(sessionId, keys, signal,
      reportWaiting, async () => {
        if (this.getActiveSession(sessionId) !== active) throw new Error('会话已结束')
        const tfc = this.ensureTurnFileChangeState(active)
        if (scan) {
          // 同批并发 Shell 共用一次扫描；不让第二条命令在基线完成前先落盘。
          if (!active.shellScan) {
            active.scanWindow = this.writes.beginScan(cwd, sessionId)
            active.preShellScanStartedAt = Date.now()
            active.shellScan = active.scanWindow.ambiguous
              ? Promise.resolve(null) : scanWorkspaceMetadata(cwd, { signal })
          }
          active.preShellWorkspaceSnapshot = await active.shellScan
          active.shellWriteExecuted = true
        }
        const tracked = name === 'write_memory' ? [] : files.filter(file =>
          !SHELL_TOOLS.has(name) || canTrackShellFile(cwd, file.path))
        const captures = await Promise.all(tracked.map(async file => ({
          norm: normalizeTrackedFilePath(cwd, file.path),
          before: await captureBaselineWithContent(file.path),
          capturedAt: Date.now()
        })))
        for (const file of files) {
          const current = await fileRevision(file.path)
          const expected = revisions.get(file.key) ?? file.revision
          if (name !== 'write_memory' && current !== expected) {
            throw new Error(`文件已被修改，请重新读取后再写入：${basename(file.path)}`)
          }
        }
        signal?.throwIfAborted()
        // 工具开始时登记，等待中的调用如果被取消不会污染其他扫描窗口。
        this.writes.exclude(files.flatMap(file => [file.key, pathKey(file.path)]), sessionId)
        const result = await execute()
        if (result.isError && !SHELL_TOOLS.has(name)) return result
        for (const file of files) revisions.set(file.key, await fileRevision(file.path))
        // 锁内记录实际结果，防止后一位写者的内容被当成本次写入的撤销目标。
        for (const { norm, before, capturedAt } of captures) {
          const target = await this.fileSnapshots.captureFileSnapshot(norm.absPath)
          if (before.snapshot.sha1 === target.sha1) continue
          // 无法预判路径的外部脚本可绕过文件队列，不能把其结果登记为本次 write。
          if (plan.writeHash && target.sha1 !== plan.writeHash) continue
          const display = active.fileChangeKeyMap?.get(norm.key) ?? norm.displayPath
          const previous = tfc.target[display]
          if (!tfc.baseline[display] || (previous && previous.sha1 !== before.snapshot.sha1)) {
            // 重新读取并接受其他写者的新版本后，撤销基线也必须从这个版本开始。
            active.fileChangeKeyMap?.set(norm.key, display)
            tfc.baseline[display] = before.snapshot
            active.baselineContents?.set(display, before.content)
            active.baselineCapturedAt?.set(display, capturedAt)
            tfc.files = tfc.files.filter(entry => entry.path !== display)
            tfc.files.push({
              path: display, name: norm.name, isNew: before.snapshot.sha1 === null,
              ...(before.tooLarge ? { noBaselineBlob: true } : {}), added: 0, deleted: 0
            })
            notifyDiffReviewBaselineCapture(cwd, norm, before.content, sessionId)
          }
          tfc.target[display] = target
        }
        return result
      })
  }

  public getLiveUserTurnCount(active: FileChangeSessionState): number {
    const msgs = active.session.agent.state.messages
    return msgs.filter((m) => m.role === 'user').length
  }

  public resetTurnFileChangeState(active: FileChangeSessionState, turnCounter?: number): void {
    active.turnCounter = turnCounter ?? this.getLiveUserTurnCount(active)
    active.turnFileChanges = { files: [], baseline: {}, target: {}, status: 'applied' }
    active.fileChangeKeyMap = new Map()
    active.baselineContents = new Map()
    active.baselineCapturedAt = new Map()
    active.shellScan = undefined
    active.scanWindow = undefined
    active.preShellWorkspaceSnapshot = undefined
    active.preShellScanStartedAt = undefined
    active.shellWriteExecuted = false
  }

  public ensureTurnFileChangeState(active: FileChangeSessionState): AgentTurnFileChanges {
    if (!active.turnFileChanges) {
      this.resetTurnFileChangeState(active)
    } else if (!active.turnCounter) {
      const count = this.getLiveUserTurnCount(active)
      if (count > 0) active.turnCounter = count
    }
    return active.turnFileChanges!
  }

  /**
   * Drain the active user-turn accumulator, merge any workspace changes from
   * non-read-only shell commands, filter out no-op / failed edits, compute
   * net line diffs, and persist the latest turn's record + blobs.
   */
  public scheduleFinalizeTurnFileChanges(sessionId: string, active: FileChangeSessionState): void {
    const tfc = active.turnFileChanges
    const scanWindow = active.scanWindow
    const keyMap = active.fileChangeKeyMap ?? new Map<string, string>()
    const baselineContents = active.baselineContents ?? new Map<string, Buffer | null | undefined>()
    const baselineCapturedAt = active.baselineCapturedAt ?? new Map<string, number>()
    const preShell = active.preShellWorkspaceSnapshot
    const preShellScanStartedAt = active.preShellScanStartedAt
    const shellWriteExecuted = Boolean(active.shellWriteExecuted)
    const turnIdx = active.turnCounter || this.getLiveUserTurnCount(active)
    const cwd = active.cwd

    active.turnFileChanges = undefined
    active.fileChangeKeyMap = undefined
    active.baselineContents = undefined
    active.baselineCapturedAt = undefined
    active.shellScan = undefined
    active.scanWindow = undefined
    active.preShellWorkspaceSnapshot = undefined
    active.preShellScanStartedAt = undefined
    active.shellWriteExecuted = false

    const hasTrackedWork = Boolean(tfc?.files.length || (shellWriteExecuted && preShell instanceof Map))
    if (!hasTrackedWork) return this.writes.endScan(scanWindow)

    const finalTfc: AgentTurnFileChanges = tfc ?? {
      files: [],
      baseline: {},
      target: {},
      status: 'applied'
    }

    const prevPersist = active.pendingFileChangePersist ?? Promise.resolve()
    active.pendingFileChangePersist = prevPersist
      .catch(() => undefined)
      .then(async () => {
        await this.finalizeAndPersistFileChanges(
          sessionId,
          cwd,
          finalTfc,
          keyMap,
          baselineContents,
          baselineCapturedAt,
          shellWriteExecuted ? preShell ?? null : null,
          preShellScanStartedAt,
          scanWindow,
          turnIdx > 0 ? turnIdx : undefined
        )
      })
      .finally(() => this.writes.endScan(scanWindow))
      .catch(() => undefined)
  }

  private async finalizeAndPersistFileChanges(
    sessionId: string,
    cwd: string,
    tfc: AgentTurnFileChanges,
    keyMap: Map<string, string>,
    baselineContents: Map<string, Buffer | null | undefined>,
    baselineCapturedAt: Map<string, number>,
    preShell: Map<string, WorkspaceFileMeta> | null,
    preShellScanStartedAt: number | undefined,
    scanWindow: ScanWindow | undefined,
    turnIndex?: number
  ): Promise<void> {
    const resolvedCwd = resolve(cwd)

    if (preShell && scanWindow && !scanWindow.ambiguous) {
      const postShell = await scanWorkspaceMetadata(resolvedCwd, { captureContent: false })
      if (postShell && !scanWindow.ambiguous) {
        const diff = diffWorkspaceMetadata(preShell, postShell)

        // Derive the pre-turn baseline for a scan-relative path from the
        // pre-shell scan. Returns revertible content when the scan captured
        // the file bytes; otherwise marks the baseline unknown (never guesses).
        const scanBaseline = (
          relPath: string,
          absPath: string
        ): { snapshot: AgentFileSnapshot; content: Buffer | null | undefined; revertible: boolean } => {
          const preMeta = preShell.get(relPath)
          if (!preMeta) {
            return {
              snapshot: { path: absPath, mtimeMs: null, size: null, sha1: null },
              content: null,
              revertible: true
            }
          }
          if (preMeta.content instanceof Buffer) {
            return {
              snapshot: {
                path: absPath,
                mtimeMs: preMeta.mtimeMs,
                size: preMeta.size,
                sha1: createHash('sha1').update(preMeta.content).digest('hex')
              },
              content: preMeta.content,
              revertible: true
            }
          }
          return {
            snapshot: {
              path: absPath,
              mtimeMs: preMeta.mtimeMs,
              size: preMeta.size,
              sha1: UNKNOWN_SHELL_BASELINE_SHA1
            },
            content: undefined,
            revertible: false
          }
        }

        const handleShellPath = async (
          relPath: string,
          kind: 'added' | 'modified' | 'deleted'
        ): Promise<void> => {
          const norm = normalizeTrackedFilePath(resolvedCwd, relPath)
          // 包括删除：另一个会话的直接写入、撤销都不能转为本次 Shell 的变更。
          if (scanWindow.ambiguous || scanWindow.excluded.has(pathKey(norm.absPath))) return
          const snap = await this.fileSnapshots.captureFileSnapshot(norm.absPath)
          if (scanWindow.ambiguous || scanWindow.excluded.has(pathKey(norm.absPath))) return
          const post = postShell.get(relPath)
          if (post ? snap.mtimeMs !== post.mtimeMs || snap.size !== post.size : snap.sha1 !== null) return
          const existingDisplay = keyMap.get(norm.key)
          if (existingDisplay) {
            // Already tracked by an explicit file tool in this turn — refresh target snapshot
            // in case a subsequent shell command modified or deleted the same file.
            tfc.target[existingDisplay] = snap

            // Decide whether the captured edit baseline predates the shell scan.
            // Baselines captured before the scan started are by definition the
            // pre-turn state. Baselines captured after the scan may have read
            // content already rewritten by a shell command — trusting them
            // would silently keep shell modifications across a revert, so
            // fall back to scan content when available, or block the revert.
            const capturedAt = baselineCapturedAt.get(existingDisplay)
            const predatesScan =
              capturedAt !== undefined &&
              preShellScanStartedAt !== undefined &&
              capturedAt < preShellScanStartedAt
            if (!predatesScan && kind !== 'added') {
              const fromScan = scanBaseline(relPath, norm.absPath)
              const filesEntry = tfc.files.find((f) => f.path === existingDisplay)
              if (fromScan.revertible && fromScan.content !== undefined) {
                tfc.baseline[existingDisplay] = fromScan.snapshot
                baselineContents.set(existingDisplay, fromScan.content)
              } else if (filesEntry) {
                filesEntry.noBaselineBlob = true
              }
            }
            return
          }

          keyMap.set(norm.key, norm.displayPath)
          if (kind === 'added') {
            tfc.baseline[norm.displayPath] = {
              path: norm.absPath,
              mtimeMs: null,
              size: null,
              sha1: null
            }
            baselineContents.set(norm.displayPath, null)
            tfc.target[norm.displayPath] = snap
            // Diff Review 审阅基线：shell 新建文件按创建型审阅捕获（null 基线）。
            notifyDiffReviewBaselineCapture(resolvedCwd, norm, null, sessionId)
            tfc.files.push({
              path: norm.displayPath,
              name: norm.name,
              isNew: true,
              added: 0,
              deleted: 0
            })
          } else if (kind === 'deleted') {
            const fromScan = scanBaseline(relPath, norm.absPath)
            tfc.baseline[norm.displayPath] = fromScan.snapshot
            baselineContents.set(norm.displayPath, fromScan.content)
            tfc.target[norm.displayPath] = {
              path: norm.absPath,
              mtimeMs: null,
              size: null,
              sha1: null
            }
            tfc.files.push({
              path: norm.displayPath,
              name: norm.name,
              isNew: false,
              isDeleted: true,
              ...(fromScan.revertible ? {} : { noBaselineBlob: true }),
              added: 0,
              deleted: 0
            })
          } else {
            if (snap.sha1 === null) return
            const fromScan = scanBaseline(relPath, norm.absPath)
            tfc.baseline[norm.displayPath] = fromScan.snapshot
            baselineContents.set(norm.displayPath, fromScan.content)
            tfc.target[norm.displayPath] = snap
            // Diff Review 审阅基线：shell 修改的 markdown 旁路捕获 pre-shell 扫描快照。
            // content 为 undefined（扫描预算熔断）时不创建记录（fail-closed）；
            // deleted 分支不捕获——文件已删除无审阅载体，记录由 list 惰性消亡清理。
            notifyDiffReviewBaselineCapture(resolvedCwd, norm, fromScan.content, sessionId)
            tfc.files.push({
              path: norm.displayPath,
              name: norm.name,
              isNew: false,
              ...(fromScan.revertible ? {} : { noBaselineBlob: true }),
              added: 0,
              deleted: 0
            })
          }
        }

        for (const p of diff.added) await handleShellPath(p, 'added')
        for (const p of diff.modified) await handleShellPath(p, 'modified')
        for (const p of diff.deleted) await handleShellPath(p, 'deleted')
      }
    }

    this.writes.endScan(scanWindow)
    const finalFiles: AgentTurnFileChanges['files'] = []
    const finalBaseline: Record<string, AgentFileSnapshot> = {}
    const finalTarget: Record<string, AgentFileSnapshot> = {}
    const targetContents = new Map<string, Buffer | null>()

    for (const entry of tfc.files) {
      const baseSnap = tfc.baseline[entry.path]
      if (!baseSnap) continue
      const abs = resolveTrackedAbsolutePath(resolvedCwd, entry.path)
      const targetSnap = tfc.target[entry.path] ?? (await this.fileSnapshots.captureFileSnapshot(abs))

      if (baseSnap.sha1 === targetSnap.sha1) continue

      const isNew = baseSnap.sha1 === null && targetSnap.sha1 !== null
      const isDeleted = baseSnap.sha1 !== null && targetSnap.sha1 === null

      let afterBuf: Buffer | null = null
      if (!isDeleted) {
        try {
          afterBuf = await readFile(abs)
        } catch {
          afterBuf = null
        }
      }
      // 读回内容与锁内快照不一致时，不能把后续写者的字节存为重做内容。
      if (!isDeleted && (!afterBuf || createHash('sha1').update(afterBuf).digest('hex') !== targetSnap.sha1)) continue
      targetContents.set(entry.path, afterBuf)

      const beforeBuf = baselineContents.get(entry.path)
      const counts =
        beforeBuf !== undefined
          ? computeLineDiffCounts(beforeBuf, afterBuf)
          : { added: entry.added, deleted: entry.deleted }

      finalBaseline[entry.path] = baseSnap
      finalTarget[entry.path] = targetSnap
      finalFiles.push({
        path: entry.path,
        name: entry.name,
        isNew,
        ...(isDeleted ? { isDeleted: true } : {}),
        ...(entry.noBaselineBlob ? { noBaselineBlob: true } : {}),
        added: counts.added,
        deleted: counts.deleted
      })
    }

    if (finalFiles.length === 0) return

    // 生命周期累计（跨回合去重）：完成通知的 files_changed 计数只反映
    // "动过哪些文件"，不随安全撤销/反向覆盖增减。
    const activeForCount = this.getActiveSession(sessionId)
    if (activeForCount) {
      if (!activeForCount.filesChangedPaths) activeForCount.filesChangedPaths = new Set()
      for (const file of finalFiles) activeForCount.filesChangedPaths.add(file.path)
    }

    const finalRecord: AgentTurnFileChanges = {
      turnIndex: turnIndex ?? tfc.turnIndex,
      files: finalFiles,
      baseline: finalBaseline,
      target: finalTarget,
      status: 'applied'
    }

    // 跨会话写入时间线：本回合实际产生的全部文件变更按目标快照 sha 记账，
    // 供其他会话回滚前做"之后被外部修改"的阻断检查。
    this.recordWorkspaceWrites(
      sessionId,
      resolvedCwd,
      finalFiles.map((file) => ({ path: file.path, sha1: finalTarget[file.path]?.sha1 ?? null }))
    )

    // 同 turnIndex 合并保护：手动暂停或换模型续跑走 sendCustomMessage（不新增 user 条目），
    // turnIndex 与暂停前相同。若暂停前与续跑后都改过文件，直接覆写目录会丢失首次暂停前的
    // .before 撤销基线与前置文件条目。
    // 注意：rewindToUserMessage 在 withFileOpsLock 内等待 pendingFileChangePersist，
    // 因此本函数绝不能再嵌套调用 withFileOpsLock（避免锁序反转死锁）；本链路本身由
    // pendingFileChangePersist 严格串行，且与 isRunning 互斥。
    const existing =
      finalRecord.turnIndex !== undefined ? await this.fileSnapshots.loadFileChanges(sessionId) : null
    if (existing && existing.turnIndex === finalRecord.turnIndex && existing.files.length > 0) {
      const existingBlobs = existing.blobs ?? {}
      const existingBaselineContents = new Map<string, Buffer | null | undefined>()
      const existingTargetContents = new Map<string, Buffer | null>()

      await Promise.all(
        existing.files.map(async (ef) => {
          const baseSnap = existing.baseline[ef.path]
          const beforeBlobName = existingBlobs[`baseline:${ef.path}`]
          if (beforeBlobName) {
            const buf = await this.fileSnapshots.readBlob(sessionId, beforeBlobName)
            if (buf !== null) existingBaselineContents.set(ef.path, buf)
          } else if (baseSnap && baseSnap.sha1 === null) {
            existingBaselineContents.set(ef.path, null)
          }
          const afterBlobName = existingBlobs[`target:${ef.path}`]
          if (afterBlobName) {
            const buf = await this.fileSnapshots.readBlob(sessionId, afterBlobName)
            existingTargetContents.set(ef.path, buf)
          } else {
            existingTargetContents.set(ef.path, null)
          }
        })
      )

      const mergedBaseline: Record<string, AgentFileSnapshot> = { ...existing.baseline }
      const mergedTarget: Record<string, AgentFileSnapshot> = { ...existing.target }
      const mergedBaselineContents = new Map<string, Buffer | null | undefined>(existingBaselineContents)
      const mergedTargetContents = new Map<string, Buffer | null>(existingTargetContents)
      const mergedFileStatus: Record<string, AgentFileChangeStatus> = {}
      const mergedFilesMap = new Map<string, AgentTurnFileChanges['files'][number]>()

      for (const ef of existing.files) {
        mergedFilesMap.set(ef.path, ef)
        mergedFileStatus[ef.path] = existing.fileStatus?.[ef.path] ?? existing.status
      }

      for (const nf of finalFiles) {
        const prevFile = mergedFilesMap.get(nf.path)
        if (!prevFile || mergedTarget[nf.path]?.sha1 !== finalBaseline[nf.path]?.sha1) {
          mergedFilesMap.set(nf.path, nf)
          mergedBaseline[nf.path] = finalBaseline[nf.path]
          mergedTarget[nf.path] = finalTarget[nf.path]
          mergedBaselineContents.set(nf.path, baselineContents.get(nf.path))
          mergedTargetContents.set(nf.path, targetContents.get(nf.path) ?? null)
          mergedFileStatus[nf.path] = 'applied'
          continue
        }

        const earliestBaseSnap = mergedBaseline[nf.path] ?? finalBaseline[nf.path]
        const latestTargetSnap = finalTarget[nf.path]
        if (earliestBaseSnap && latestTargetSnap && earliestBaseSnap.sha1 === latestTargetSnap.sha1) {
          // 续跑把文件改回了首次暂停前的原始状态：净变更归零，从记录中移除。
          mergedFilesMap.delete(nf.path)
          delete mergedBaseline[nf.path]
          delete mergedTarget[nf.path]
          mergedBaselineContents.delete(nf.path)
          mergedTargetContents.delete(nf.path)
          delete mergedFileStatus[nf.path]
          continue
        }

        const beforeBuf = mergedBaselineContents.get(nf.path)
        const afterBuf = targetContents.get(nf.path) ?? null
        mergedTarget[nf.path] = latestTargetSnap
        mergedTargetContents.set(nf.path, afterBuf)
        mergedFileStatus[nf.path] = 'applied'

        const isNew = earliestBaseSnap ? earliestBaseSnap.sha1 === null && latestTargetSnap.sha1 !== null : nf.isNew
        const isDeleted = earliestBaseSnap ? earliestBaseSnap.sha1 !== null && latestTargetSnap.sha1 === null : Boolean(nf.isDeleted)
        const counts =
          beforeBuf !== undefined
            ? computeLineDiffCounts(beforeBuf, afterBuf)
            : { added: nf.added, deleted: nf.deleted }

        mergedFilesMap.set(nf.path, {
          path: nf.path,
          name: nf.name,
          isNew,
          ...(isDeleted ? { isDeleted: true } : {}),
          ...(prevFile.noBaselineBlob ? { noBaselineBlob: true } : {}),
          added: counts.added,
          deleted: counts.deleted
        })
      }

      const mergedFiles = Array.from(mergedFilesMap.values())
      if (mergedFiles.length === 0) {
        await rm(this.fileSnapshots.fileChangesDir(sessionId), { recursive: true, force: true }).catch(() => undefined)
        return
      }

      const allUndone = mergedFiles.every((f) => mergedFileStatus[f.path] === 'undone')
      const mergedRecord: AgentTurnFileChanges = {
        turnIndex: finalRecord.turnIndex,
        files: mergedFiles,
        baseline: mergedBaseline,
        target: mergedTarget,
        fileStatus: mergedFileStatus,
        status: allUndone ? 'undone' : 'applied'
      }
      await persistFileChanges(
        this.fileSnapshots,
        sessionId,
        resolvedCwd,
        mergedRecord,
        mergedBaselineContents,
        mergedTargetContents,
        mergedFileStatus
      )
      return
    }

    await persistFileChanges(this.fileSnapshots, sessionId, resolvedCwd, finalRecord, baselineContents, targetContents)
  }

}
