import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { send, trashItem, execFile } = vi.hoisted(() => ({
  send: vi.fn(),
  trashItem: vi.fn(),
  execFile: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  dialog: {},
  shell: { trashItem },
  BrowserWindow: {
    getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: { isDestroyed: () => false, send }
    }]
  },
  nativeImage: {}
}))

vi.mock('child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('child_process')>(),
  execFile
}))

import * as wb from '../workbenchService'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'workbench-service-test-'))
  roots.push(root)
  return realpath(root)
}

afterEach(async () => {
  for (const registration of wb.listWorkspaceRegistrations()) {
    for (const owner of registration.owners) wb.releaseWorkspaceOwner(registration.root, owner)
  }
  wb.unwatchAllWorkspaces()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  vi.resetAllMocks()
})

describe('workbench service facade', () => {
  it('shares owner references and revokes scoped and legacy URLs on last release', async () => {
    const root = await makeRoot()
    const note = path.join(root, 'a note.md')
    await writeFile(note, 'note')
    const legacyUrl = wb.toWorkbenchFileUrl(note)
    const queryUrl = `workbench-file://local/?path=${encodeURIComponent(note)}`
    expect(await wb.resolveWorkbenchFileRequest(legacyUrl)).toBeNull()
    expect(() => wb.assertWorkspaceAccessible(root)).toThrow(/工作区未激活/)

    await wb.activateWorkspaceOwner(root, 'first', 1)
    await wb.activateWorkspaceOwner(root, 'second', 2)
    const scopedUrl = wb.toWorkbenchFileUrl(note)
    expect(scopedUrl).not.toBe(legacyUrl)
    expect(wb.getWorkspaceRegistration(root)?.owners).toEqual(new Set(['first', 'second']))
    expect(wb.isWorkspaceAccessible(root)).toBe(true)
    for (const url of [scopedUrl, legacyUrl, queryUrl]) {
      expect(await wb.resolveWorkbenchFileRequest(url)).toBe(note)
    }

    wb.releaseWorkspaceOwnersForWebContents(1)
    expect(wb.getWorkspaceRegistration(root)?.owners).toEqual(new Set(['second']))
    expect(await wb.resolveWorkbenchFileRequest(scopedUrl)).toBe(note)
    wb.releaseWorkspaceOwnersForWebContents(2)
    expect(wb.isWorkspaceRegistered(root)).toBe(false)
    expect(wb.isAuthorizedWorkspaceRoot(root)).toBe(false)
    expect(wb.isWorkspaceAccessible(root)).toBe(false)
    for (const url of [scopedUrl, legacyUrl, queryUrl]) {
      expect(await wb.resolveWorkbenchFileRequest(url)).toBeNull()
    }
  })

  it('does not let a scoped URL reach a different authorized workspace', async () => {
    const root = await makeRoot()
    const child = path.join(root, 'child')
    await mkdir(child)
    const outerNote = path.join(root, 'outer.md')
    const innerNote = path.join(child, 'inner.md')
    await writeFile(outerNote, 'outer')
    await writeFile(innerNote, 'inner')
    await wb.activateWorkspaceOwner(root, 'outer')
    await wb.activateWorkspaceOwner(child, 'inner')

    const outerUrl = wb.toWorkbenchFileUrl(outerNote)
    const innerUrl = wb.toWorkbenchFileUrl(innerNote)
    const scopePattern = /^(workbench-file:\/\/local\/[0-9a-f]{13})(\/.*)$/i
    const innerScope = scopePattern.exec(innerUrl)?.[1]
    const outerPath = scopePattern.exec(outerUrl)?.[2]
    expect(innerScope).toBeDefined()
    expect(outerPath).toBeDefined()
    expect(await wb.resolveWorkbenchFileRequest(innerUrl)).toBe(innerNote)
    expect(await wb.resolveWorkbenchFileRequest(`${innerScope}${outerPath}`)).toBeNull()

    wb.releaseWorkspaceOwner(child, 'inner')
    expect(await wb.resolveWorkbenchFileRequest(innerUrl)).toBeNull()
    expect(await wb.resolveWorkbenchFileRequest(outerUrl)).toBe(outerNote)
  })

  it('allows new in-workspace paths and rejects traversal and symlink escapes', async () => {
    const root = await makeRoot()
    const outside = await makeRoot()
    const outsideNote = path.join(outside, 'existing.md')
    await writeFile(outsideNote, 'outside')
    await symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

    expect(await wb.assertSafePath(root, 'folder/new.md')).toBe(path.join(root, 'folder', 'new.md'))
    await expect(wb.writeFile(root, '../outside.md', 'escape')).rejects.toThrow(/越权/)
    await expect(wb.writeFile(root, 'linked/existing.md', 'escape')).rejects.toThrow(/符号链接逃逸/)
    await expect(wb.writeFile(root, 'linked/subdir/new.md', 'escape')).rejects.toThrow(/符号链接逃逸/)
    await expect(stat(path.join(outside, 'subdir'))).rejects.toHaveProperty('code', 'ENOENT')
    expect(await readFile(outsideNote, 'utf8')).toBe('outside')
  })

  it('preserves writes, attachment rename and delete behavior through the facade', async () => {
    const root = await makeRoot()
    await wb.activateWorkspaceOwner(root, 'editor')
    await wb.createNode(root, 'note.md', 'file')
    const note = path.join(root, 'note.md')
    await writeFile(note, '\uFEFForiginal')
    await wb.writeFile(root, 'note.md', '![image](assets/note.md/image.png)')
    expect(await readFile(note, 'utf8')).toBe('\uFEFF![image](assets/note.md/image.png)')

    await mkdir(path.join(root, 'assets', 'note.md'), { recursive: true })
    const imagePath = path.join(root, 'assets', 'note.md', 'image.png')
    const imageBytes = new Uint8Array([0, 1, 2, 255])
    await wb.writeRawFileBytes(root, 'assets/note.md/image.png', imageBytes)
    await expect(wb.writeFile(root, 'assets/note.md/image.png', 'text')).rejects.toThrow(/禁止将纯文本/)
    expect(await readFile(imagePath)).toEqual(Buffer.from(imageBytes))

    await wb.renameNode(root, 'note.md', 'renamed.md')
    const renamedImage = path.join(root, 'assets', 'renamed.md', 'image.png')
    expect(await readFile(path.join(root, 'renamed.md'), 'utf8')).toContain('assets/renamed.md/image.png')
    expect(await readFile(renamedImage)).toEqual(Buffer.from(imageBytes))
    await expect(wb.deleteNode(root, '.multideck/annotations')).rejects.toThrow(/受管/)
    expect(trashItem).not.toHaveBeenCalled()
    trashItem.mockImplementation((filePath: string) => rm(filePath, { recursive: true, force: true }))
    await wb.deleteNode(root, 'renamed.md')
    expect(trashItem.mock.calls).toEqual([
      [path.join(root, 'renamed.md')],
      [path.join(root, 'assets', 'renamed.md')]
    ])
    await expect(stat(renamedImage)).rejects.toHaveProperty('code', 'ENOENT')
  })

  it('serializes concurrent imports without overwriting a sibling copy', async () => {
    const root = await makeRoot()
    const external = await makeRoot()
    const sourcePath = path.join(external, 'data.txt')
    await writeFile(sourcePath, 'copied content')
    const copies = await Promise.all([
      wb.importExternalPaths(root, '', [sourcePath]),
      wb.importExternalPaths(root, '', [sourcePath])
    ])
    expect(copies.flatMap((result) => result.failed)).toEqual([])
    const names = copies.flatMap((result) => result.imported).sort()
    expect(names).toEqual(['data-1.txt', 'data.txt'])
    for (const name of names) expect(await readFile(path.join(root, name), 'utf8')).toBe('copied content')
  })

  it('validates clipboard paths before invoking the system clipboard', async () => {
    const root = await makeRoot()
    await expect(wb.copyNodesToClipboard(root, ['../outside.md'])).rejects.toThrow(/越权/)
    expect(await wb.copyNodesToClipboard(root, [])).toEqual({ copied: 0, imageCopied: false })
    expect(execFile).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform !== 'win32')('passes cut intent and clears only the matching clipboard list', async () => {
    const root = await makeRoot()
    const note = path.join(root, 'note.md')
    await writeFile(note, 'note')
    execFile.mockImplementation((
      _command: string,
      args: string[],
      _options: unknown,
      callback: (error: Error | null, output: { stdout: string; stderr: string }) => void
    ) => {
      const script = path.basename(args[args.indexOf('-File') + 1])
      const stdout = script === 'read-clipboard.ps1' ? JSON.stringify({ paths: [note], move: true }) : ''
      callback(null, { stdout, stderr: '' })
    })

    expect(await wb.copyNodesToClipboard(root, ['note.md'], { move: true })).toEqual({ copied: 1, imageCopied: false })
    const [command, args] = execFile.mock.calls[0]
    expect(command).toBe('powershell')
    expect(args).toContain('-Move')
    expect(args[args.indexOf('-PathsJson') + 1]).toBe(JSON.stringify([note]))
    expect(await wb.readClipboardFileDrop()).toEqual({ paths: [note], move: true })

    execFile.mockClear()
    await wb.clearClipboardFileDropIfMatches([path.join(root, 'other.md')])
    expect(execFile).toHaveBeenCalledTimes(1)
    await wb.clearClipboardFileDropIfMatches([note])
    expect(execFile.mock.calls.map(([, callArgs]) => path.basename(callArgs[callArgs.indexOf('-File') + 1])))
      .toEqual(['read-clipboard.ps1', 'read-clipboard.ps1', 'clear-clipboard.ps1'])
  })
})
