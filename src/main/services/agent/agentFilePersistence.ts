import { mkdir, rename, rm, unlink, writeFile } from 'fs/promises'
import { dirname, join, resolve } from 'path'
import { createHash } from 'crypto'
import type { AgentFileChangeStatus, AgentTurnFileChanges } from '../../../shared/types/agentRuntime'
import type { AgentFileSnapshots } from './AgentFileSnapshots'

export async function persistFileChanges(
  fileSnapshots: AgentFileSnapshots,
  sessionId: string,
  cwd: string,
  tfc: AgentTurnFileChanges,
  baselineContents: Map<string, Buffer | null | undefined>,
  targetContents: Map<string, Buffer | null>,
  fileStatusOverride?: Record<string, AgentFileChangeStatus>
): Promise<void> {
  const resolvedCwd = resolve(cwd)
  const dir = fileSnapshots.fileChangesDir(sessionId)
  // Only keep the latest turn's blobs — clear stale blobs from earlier turns
  // so an old `.before` file can never be reused for a newer edit.
  await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  await mkdir(dir, { recursive: true })

  const blobName = (path: string, kind: 'before' | 'after'): string =>
    `${createHash('sha1').update(path).digest('hex').slice(0, 16)}.${kind}`

  const blobs: Record<string, string> = {}
  await Promise.all(
    tfc.files.map(async (file) => {
      const beforeBuf = baselineContents.get(file.path)
      if (beforeBuf instanceof Buffer) {
        const name = blobName(file.path, 'before')
        await writeFile(join(dir, name), beforeBuf)
        blobs[`baseline:${file.path}`] = name
      }

      const afterBuf = targetContents.get(file.path)
      if (afterBuf instanceof Buffer) {
        const name = blobName(file.path, 'after')
        await writeFile(join(dir, name), afterBuf)
        blobs[`target:${file.path}`] = name
      }
    })
  )

  const metaPath = join(dir, 'index.json')
  const resolvedFileStatus: Record<string, AgentFileChangeStatus> =
    fileStatusOverride ?? Object.fromEntries(tfc.files.map((f) => [f.path, 'applied' as const]))
  const meta = {
    cwd: resolvedCwd,
    turnIndex: tfc.turnIndex,
    files: tfc.files,
    baseline: tfc.baseline,
    target: tfc.target,
    fileStatus: resolvedFileStatus,
    status: tfc.status,
    blobs,
    updatedAt: Date.now()
  }
  // Same atomic-write requirement as persistFileChangeMeta: readers are
  // lock-free and must never observe a truncated index.json.
  await atomicWriteFile(metaPath, Buffer.from(JSON.stringify(meta, null, 2), 'utf8'))
}

/**
 * Crash-atomic file write: the content first lands in a sibling temp file,
 * then a same-directory rename atomically replaces the target. On Windows,
 * renaming over an existing file is atomic, so a crash mid-operation can
 * never leave the user's file half-written — it is either fully old or
 * fully new.
 */
export async function atomicWriteFile(absolutePath: string, content: Buffer): Promise<void> {
  await mkdir(dirname(absolutePath), { recursive: true })
  const tmp = `${absolutePath}.multideck-revert-${process.pid}-${Date.now()}.tmp`
  try {
    await writeFile(tmp, content)
    await rename(tmp, absolutePath)
  } catch (err) {
    await unlink(tmp).catch(() => undefined)
    throw err
  }
}

