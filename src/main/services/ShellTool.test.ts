import { describe, expect, it, vi } from 'vitest'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { ShellTool } from './ShellTool'

function makeFakeDefinition(calls: Array<Record<string, unknown>>): ToolDefinition {
  const inner: ToolDefinition = {
    name: 'powershell',
    label: 'powershell',
    description:
      'Execute a PowerShell command in the current working directory. Returns stdout and stderr. Optionally provide a timeout in seconds.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        timeout: { type: 'number', description: 'Timeout in seconds (optional, no default timeout)' }
      },
      required: ['command']
    },
    execute: async (_toolCallId, params) => {
      calls.push(params as Record<string, unknown>)
      return { content: [{ type: 'text', text: 'ok' }], details: undefined }
    }
  }
  return inner
}

const ctx = {} as Parameters<ToolDefinition['execute']>[4]

describe('ShellTool.withDefaultTimeout', () => {
  it('applies 180s default when timeout is omitted and leaves caller args untouched', async () => {
    const calls: Array<Record<string, unknown>> = []
    const base = makeFakeDefinition(calls)
    const wrapped = ShellTool.withDefaultTimeout(base, 180)
    const args = { command: 'node probe.js' }

    await wrapped.execute('t1', args, undefined, undefined, ctx)

    expect(calls).toEqual([{ command: 'node probe.js', timeout: 180 }])
    expect(args).toEqual({ command: 'node probe.js' })
  })

  it('prefers explicit timeout over default and does not swallow invalid 0', async () => {
    const calls: Array<Record<string, unknown>> = []
    const wrapped = ShellTool.withDefaultTimeout(makeFakeDefinition(calls), 180)

    await wrapped.execute('t2', { command: 'npm run build', timeout: 600 }, undefined, undefined, ctx)
    await wrapped.execute('t3', { command: 'bad', timeout: 0 }, undefined, undefined, ctx)

    expect(calls).toEqual([
      { command: 'npm run build', timeout: 600 },
      { command: 'bad', timeout: 0 }
    ])
  })

  it('updates tool and parameter descriptions without mutating original schema', () => {
    const propsOf = (d: ToolDefinition) =>
      (d.parameters as { properties: Record<string, { description?: string }> }).properties
    const calls: Array<Record<string, unknown>> = []
    const base = makeFakeDefinition(calls)
    const baseTimeoutDesc = propsOf(base).timeout.description

    const wrapped = ShellTool.withDefaultTimeout(base, 180)
    const wrappedTimeoutDesc = propsOf(wrapped).timeout.description

    expect(wrapped.description).toContain('default 180s')
    expect(wrapped.description).toContain('Default timeout is 180 seconds')
    expect(wrapped.description).not.toContain('Optionally provide a timeout in seconds.')
    expect(wrappedTimeoutDesc).toContain('default 180')
    expect(baseTimeoutDesc).toBe('Timeout in seconds (optional, no default timeout)')
  })

  it('forwards onUpdate and signal to inner execute', async () => {
    const base = makeFakeDefinition([])
    const spy = vi.spyOn(base, 'execute')
    const wrapped = ShellTool.withDefaultTimeout(base, 180)
    const onUpdate = vi.fn()
    const signal = new AbortController().signal

    await wrapped.execute('t4', { command: 'echo hi' }, signal, onUpdate, ctx)

    expect(spy).toHaveBeenCalledWith(
      't4',
      { command: 'echo hi', timeout: 180 },
      signal,
      onUpdate,
      ctx
    )
  })
})
