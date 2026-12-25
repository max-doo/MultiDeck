import { mkdir, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { delimiter, join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => process.cwd()
  }
}))

import { addManagedRuntimePath, ensureAgentBinPath, removeManagedRuntimePath } from './agentRuntimeEnv'

function pathKey(): string {
  return Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
}

describe('ensureAgentBinPath', () => {
  let tempRoot: string
  let originalPath: string | undefined
  let envKey: string

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'multideck-agent-bin-'))
    envKey = pathKey()
    originalPath = process.env[envKey]
  })

  afterEach(async () => {
    if (originalPath === undefined) delete process.env[envKey]
    else process.env[envKey] = originalPath
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('prepends the managed bin directory once and supports hot creation', async () => {
    const basePath = join(tempRoot, 'existing')
    process.env[envKey] = basePath
    const agentDir = join(tempRoot, 'agent')
    const binDir = join(agentDir, 'bin')

    ensureAgentBinPath(agentDir)
    expect(process.env[envKey]).toBe(basePath)

    await mkdir(binDir, { recursive: true })
    ensureAgentBinPath(agentDir)
    ensureAgentBinPath(agentDir)

    const entries = (process.env[envKey] ?? '').split(delimiter).filter(Boolean)
    expect(entries[0]).toBe(binDir)
    expect(entries.filter((entry) => entry.toLowerCase() === binDir.toLowerCase())).toHaveLength(1)
    expect(entries).toContain(basePath)
  })

  it('adds and removes a managed CLI directory from PATH at runtime', async () => {
    const basePath = join(tempRoot, 'existing')
    const managedDir = join(tempRoot, 'plugins', 'computer-use', '0.85.0')
    await mkdir(managedDir, { recursive: true })
    process.env[envKey] = basePath

    addManagedRuntimePath(managedDir)
    addManagedRuntimePath(managedDir)
    let entries = (process.env[envKey] ?? '').split(delimiter).filter(Boolean)
    expect(entries[0]).toBe(managedDir)
    expect(entries.filter((entry) => entry.toLowerCase() === managedDir.toLowerCase())).toHaveLength(1)

    removeManagedRuntimePath(managedDir)
    entries = (process.env[envKey] ?? '').split(delimiter).filter(Boolean)
    expect(entries).toEqual([basePath])
  })
})
