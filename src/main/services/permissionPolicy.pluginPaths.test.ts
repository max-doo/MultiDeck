import { mkdir, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decidePermission } from './permissionPolicy'

describe('permission policy plugin paths', () => {
  let workspaceRoot: string
  let agentDir: string

  beforeEach(async () => {
    workspaceRoot = await mkdtemp(join(tmpdir(), 'multideck-plugin-permission-'))
    agentDir = join(workspaceRoot, 'agent')
    await mkdir(join(agentDir, 'bin'), { recursive: true })
  })

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true })
  })

  it.each(['mcp.json', 'mcp-auth.json'])('asks before reading %s in auto mode', (fileName) => {
    const result = decidePermission({
      modeId: 'auto',
      toolName: 'read',
      args: { path: join(agentDir, fileName) },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true,
      protectedRoots: [join(agentDir, fileName)]
    })

    expect(result.decision).toBe('ask')
    expect(result.reasonCode).toBe('sensitive-read')
  })

  it.each(['auto', 'bypass', 'readonly'] as const)('hard-denies writes under agentDir/bin in %s mode', (modeId) => {
    const result = decidePermission({
      modeId,
      toolName: 'write',
      args: {
        path: join(agentDir, 'bin', 'lark-cli.exe'),
        content: 'test'
      },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true,
      protectedRoots: [join(agentDir, 'bin')]
    })

    expect(result.decision).toBe('deny')
    expect(result.reason).toContain('受保护目录')
  })

  it.each(['auto', 'bypass', 'readonly'] as const)('hard-denies writes to protected MCP config in %s mode', (modeId) => {
    const result = decidePermission({
      modeId,
      toolName: 'write',
      args: {
        path: join(agentDir, 'mcp-auth.json'),
        content: '{}'
      },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true,
      protectedRoots: [join(agentDir, 'mcp-auth.json')]
    })

    expect(result.decision).toBe('deny')
    expect(result.reason).toContain('受保护目录')
  })
})
