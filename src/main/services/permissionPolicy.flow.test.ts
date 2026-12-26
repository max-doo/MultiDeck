import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { analyzeBashCommand } from './commandAnalyzer/bashAnalyzer'
import { analyzePowerShellAst } from './commandAnalyzer/psAstAnalyzer'
import { decidePermission } from './permissionPolicy'

const workspaceRoot = join('d:', 'workspace')
const agentDir = join('c:', 'Users', 'tester', 'AppData', 'Roaming', 'MultiDeck', 'agent')

function bashDecision(modeId: 'auto' | 'bypass', command: string) {
  const verdict = analyzeBashCommand(command)
  return decidePermission(
    {
      modeId,
      toolName: 'bash',
      args: { command },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true
    },
    verdict
  )
}

function psDecision(modeId: 'auto' | 'bypass', cmd: string, args: string[]) {
  const full = [cmd, ...args].join(' ')
  const verdict = analyzePowerShellAst({
    status: 'ok',
    nodes: [
      {
        type: 'CommandAst',
        text: full,
        cmd,
        op: 'Unknown',
        elems: args.map((arg) =>
          arg.startsWith('-')
            ? { kind: 'param' as const, name: arg.replace(/^-+/, '') }
            : { kind: 'arg' as const, val: arg, argType: 'StringConstantExpressionAst' }
        )
      }
    ]
  })
  return decidePermission(
    {
      modeId,
      toolName: 'powershell',
      args: { command: full },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true
    },
    verdict
  )
}

describe('Flow CLI permission guardrails', () => {
  it.each([
    'gflow --version',
    'gflow auth status',
    'gflow credits user --json',
    'gflow models',
    'gflow capabilities',
    'gflow doctor',
    'gflow telemetry status'
  ])('Bash auto 模式下只读命令免询问: %s', (command) => {
    expect(bashDecision('auto', command).decision).toBe('allow')
  })

  it('gflow video assemble 本地免积分命令在 bypass 下放行（auto 下询问）', () => {
    expect(bashDecision('auto', 'gflow video assemble clip1.mp4 clip2.mp4').decision).toBe('ask')
    expect(bashDecision('bypass', 'gflow video assemble clip1.mp4 clip2.mp4').decision).toBe('allow')
  })

  it.each([
    ['gflow', ['video', 't2v', 'a cat walking']],
    ['gflow.cmd', ['video', 'i2v', 'in.png', 'pan left']],
    ['gflow', ['movie', 'run', 'movie.toml']],
    ['gflow', ['audio', 'generate', 'cue.toml']],
    ['gflow', ['voice', 'tts', 'hello']],
    ['gflow', ['scene', 'create', 'wf1']],
    ['gflow', ['auth', 'logout', '--yes']]
  ])('PowerShell bypass 模式下扣费/不可逆命令必须弹窗确认: %s %j', (cmd, args) => {
    const result = psDecision('bypass', cmd, args)
    expect(result.decision).toBe('ask')
  })

  it.each([
    'gflow video t2v "a cat walking"',
    'gflow movie run movie.toml',
    'gflow voice tts "hello"',
    'gflow scene create wf1',
    'gflow auth logout --yes'
  ])('Bash bypass 模式下扣费/不可逆命令必须弹窗确认: %s', (command) => {
    expect(bashDecision('bypass', command).decision).toBe('ask')
  })

  it('PowerShell bypass 模式下免费生图放行，auto 模式下询问', () => {
    expect(psDecision('auto', 'gflow', ['image', 't2i', 'apple']).decision).toBe('ask')
    expect(psDecision('bypass', 'gflow', ['image', 't2i', 'apple']).decision).toBe('allow')
  })

  it('AST 不可用时复合命令兜底仍拦截 bypass 扣费命令', () => {
    const result = decidePermission({
      modeId: 'bypass',
      toolName: 'powershell',
      args: { command: 'echo start; gflow video t2v "demo"' },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true
    })
    expect(result.decision).toBe('ask')
  })

  it('credits --refresh 不再视为纯只读命令', () => {
    expect(bashDecision('auto', 'gflow credits user --refresh --json').decision).toBe('ask')
    expect(psDecision('auto', 'gflow', ['credits', 'user', '--refresh']).decision).toBe('ask')
  })

  it('Flow Profile 与受管 plugins 目录纳入保护根', () => {
    const flowProfile = join('c:', 'Users', 'tester', 'AppData', 'Local', 'ffroliva', 'gflow-cli')
    const result = decidePermission({
      modeId: 'bypass',
      toolName: 'read',
      args: { path: join(flowProfile, 'profile_default', 'Default', 'Network', 'Cookies') },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true,
      protectedRoots: [join(agentDir, 'plugins'), flowProfile]
    })
    expect(result.decision).toBe('deny')
  })
})
