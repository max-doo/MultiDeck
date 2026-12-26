import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { expect, it } from 'vitest'
import { AgentFileSnapshots } from './AgentFileSnapshots'

it('文件匹配任一端均可恢复，第三方变更标记为过期，公开结果隐藏 blob 索引', async () => {
  const root = await mkdtemp(join(tmpdir(), 'multideck-snapshots-'))
  try {
    const file = join(root, 'note.md')
    const snapshots = new AgentFileSnapshots(root, () => ({ cwd: root }))
    expect(await snapshots.getFileChanges('s')).toBeNull()
    const baseline = await snapshots.captureFileSnapshot(file)
    await writeFile(file, 'after')
    const target = await snapshots.captureFileSnapshot(file)
    const dir = snapshots.fileChangesDir('s')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'index.json'), JSON.stringify({
      baseline: { 'note.md': baseline }, target: { 'note.md': target },
      status: 'applied', files: [], blobs: { 'target:note.md': 'after' }
    }))
    expect(await snapshots.getFileChanges('s')).not.toHaveProperty('blobs')
    const stale = () => snapshots.checkFilesStale('s', ['note.md'], 'baseline')
    expect(await stale()).toEqual({ 'note.md': false })
    await writeFile(file, 'external')
    expect(await stale()).toEqual({ 'note.md': true })
    await rm(file)
    expect(await stale()).toEqual({ 'note.md': false })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
