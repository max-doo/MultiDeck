import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it, vi } from 'vitest'
import { AgentFileTransactions } from './AgentFileTransactions'
import type { FileChangeSessionState } from './AgentTurnFileTracker'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'multideck-file-transactions-'))
  const cwd = join(root, 'workspace')
  await mkdir(cwd)
  const activeSessions = new Map<string, FileChangeSessionState>()
  const transactions = new AgentFileTransactions(join(root, 'sessions'), join(root, 'agent'), id => activeSessions.get(id))
  const session = (id: string): FileChangeSessionState => {
    const entry: FileChangeSessionState = { cwd, session: { agent: { state: { messages: [{ role: 'user' }] } } } }
    activeSessions.set(id, entry)
    return entry
  }
  const write = async (id: string, active: FileChangeSessionState, path: string, content: string): Promise<void> => {
    const plan = await transactions.tracker.prepareWrite(cwd, 'write', { path, content })
    await transactions.tracker.executeTrackedTool(id, active, 'write', plan, undefined, async () => {
      await writeFile(join(cwd, path), content)
      return { isError: false }
    }, () => undefined)
  }
  const finalize = async (id: string, active: FileChangeSessionState): Promise<void> => {
    transactions.tracker.scheduleFinalizeTurnFileChanges(id, active)
    await active.pendingFileChangePersist
  }
  return { root, cwd, transactions, session, write, finalize }
}

it('同一用户回合续跑合并前后快照，分文件并发撤销和重做保留完整记录', async () => {
  const { root, cwd, transactions, session, write, finalize } = await fixture()
  try {
    const active = session('one')
    await writeFile(join(cwd, 'existing.txt'), 'original')
    await write('one', active, 'existing.txt', 'first')
    await finalize('one', active)
    await write('one', active, 'existing.txt', 'second')
    await write('one', active, 'new.txt', 'created')
    await finalize('one', active)

    const meta = await transactions.snapshots.loadFileChanges('one')
    expect(meta?.turnIndex).toBe(1)
    expect(meta?.files.map(file => file.path).sort()).toEqual(['existing.txt', 'new.txt'])
    expect(await transactions.snapshots.readBlob('one', meta!.blobs!['baseline:existing.txt'])).toEqual(Buffer.from('original'))
    expect(await transactions.snapshots.readBlob('one', meta!.blobs!['target:existing.txt'])).toEqual(Buffer.from('second'))
    expect(active.filesChangedPaths).toEqual(new Set(['existing.txt', 'new.txt']))

    expect(await Promise.all([
      transactions.revertFileChanges('one', ['existing.txt']),
      transactions.revertFileChanges('one', ['new.txt'])
    ])).toEqual([null, null])
    expect(await readFile(join(cwd, 'existing.txt'), 'utf8')).toBe('original')
    await expect(readFile(join(cwd, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await transactions.getFileChanges('one')).toMatchObject({ status: 'undone', fileStatus: { 'existing.txt': 'undone', 'new.txt': 'undone' } })

    expect(await Promise.all([
      transactions.reapplyFileChanges('one', ['new.txt']),
      transactions.reapplyFileChanges('one', ['existing.txt'])
    ])).toEqual([null, null])
    expect(await readFile(join(cwd, 'existing.txt'), 'utf8')).toBe('second')
    expect(await readFile(join(cwd, 'new.txt'), 'utf8')).toBe('created')
    expect(await transactions.getFileChanges('one')).toMatchObject({ status: 'applied', fileStatus: { 'existing.txt': 'applied', 'new.txt': 'applied' } })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('共享跨会话时间线，外部写回恰好与目标快照相同仍检查其他会话修改', async () => {
  const { root, cwd, transactions, session, write, finalize } = await fixture()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  try {
    const first = session('first')
    const second = session('second')
    const path = join(cwd, 'shared.txt')
    await writeFile(path, 'before')
    await write('first', first, 'shared.txt', 'first-version')
    await finalize('first', first)
    clock.mockReturnValue(2000)
    await write('second', second, 'shared.txt', 'second-version')
    await finalize('second', second)
    await writeFile(path, 'first-version')

    expect(await transactions.revertFileChanges('first')).toContain('跨会话冲突')
    expect(await readFile(path, 'utf8')).toBe('first-version')
    expect(await transactions.getFileChanges('first')).toMatchObject({ status: 'applied' })
  } finally {
    clock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

it('未知 Shell 扫描排除其他会话的显式文件写入，保留自己的真实修改', async () => {
  const { root, cwd, transactions, session, write, finalize } = await fixture()
  try {
    const shell = session('shell')
    const other = session('other')
    await writeFile(join(cwd, 'owned.txt'), 'old')
    await writeFile(join(cwd, 'foreign.txt'), 'old')
    const plan = await transactions.tracker.prepareWrite(cwd, 'powershell', {}, { files: [], gitDirs: [], complete: false })
    await transactions.tracker.executeTrackedTool('shell', shell, 'powershell', plan, undefined, async () => {
      await write('other', other, 'foreign.txt', 'different-session')
      await finalize('other', other)
      await writeFile(join(cwd, 'owned.txt'), 'shell content')
      return { isError: false }
    }, () => undefined)
    await finalize('shell', shell)
    const shellMeta = await transactions.getFileChanges('shell')
    expect(shellMeta?.files.map(file => file.path)).toEqual(['owned.txt'])
    expect(await transactions.revertFileChanges('shell')).toBeNull()
    expect(await readFile(join(cwd, 'owned.txt'), 'utf8')).toBe('old')
    expect(await readFile(join(cwd, 'foreign.txt'), 'utf8')).toBe('different-session')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
