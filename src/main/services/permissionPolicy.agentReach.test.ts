import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { analyzeBashCommand } from './commandAnalyzer/bashAnalyzer'
import { analyzePowerShellAst } from './commandAnalyzer/psAstAnalyzer'
import { decidePermission } from './permissionPolicy'

const workspaceRoot = join('d:', 'workspace')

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
        elems: [
          { kind: 'arg' as const, val: cmd, argType: 'StringConstantExpressionAst' },
          ...args.map((arg) =>
            arg.startsWith('-')
              ? { kind: 'param' as const, name: arg.replace(/^-+/, '') }
              : { kind: 'arg' as const, val: arg, argType: 'StringConstantExpressionAst' }
          )
        ]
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

describe('Agent Reach CLI permission guardrails', () => {
  it.each([
    'agent-reach',
    'agent-reach help',
    'agent-reach --help',
    'agent-reach version',
    'agent-reach channels',
    'agent-reach channels xiaohongshu',
    'agent-reach doctor',
    'agent-reach -v doctor',
    'agent-reach browser status',
    'agent-reach browser profiles',
    'agent-reach skill',
    'agent-reach add --help'
  ])('Bash auto 模式下离线只读元命令免询问: %s', (command) => {
    expect(bashDecision('auto', command).decision).toBe('allow')
  })

  it.each([
    ['agent-reach', ['version']],
    ['agent-reach.cmd', ['channels']],
    ['agent-reach', ['doctor']],
    ['agent-reach', ['browser', 'status']],
    ['agent-reach', ['browser', 'profiles']],
    ['agent-reach', ['skill']]
  ])('PowerShell auto 模式下离线只读元命令免询问: %s %j', (cmd, args) => {
    expect(psDecision('auto', cmd, args).decision).toBe('allow')
  })

  it.each([
    'agent-reach read https://example.com',
    'agent-reach check github',
    'agent-reach github search python',
    'agent-reach v2ex hot',
    'agent-reach youtube subtitle https://youtu.be/abc'
  ])('网络/浏览器查询在 auto 下询问、在 bypass 下放行: %s', (command) => {
    expect(bashDecision('auto', command).decision).toBe('ask')
    expect(bashDecision('bypass', command).decision).toBe('allow')
  })

  it.each([
    'agent-reach add xiaohongshu',
    'agent-reach remove v2ex',
    'agent-reach login xiaohongshu',
    'agent-reach logout xiaohongshu',
    'agent-reach configure groq-key',
    'agent-reach setup',
    'agent-reach update',
    'agent-reach uninstall',
    'agent-reach skill link ~/.claude/skills',
    'agent-reach skill unlink ~/.claude/skills',
    'agent-reach browser setup',
    'agent-reach browser use default',
    'agent-reach xiaoyuzhou transcribe https://example.com/ep'
  ])('Bash bypass 模式下环境/凭据/生命周期/付费转录命令必须弹窗确认: %s', (command) => {
    expect(bashDecision('bypass', command).decision).toBe('ask')
  })

  it.each([
    ['agent-reach', ['add', 'xiaohongshu']],
    ['agent-reach.cmd', ['remove', 'v2ex']],
    ['agent-reach', ['login', 'bilibili']],
    ['agent-reach', ['logout', 'bilibili']],
    ['agent-reach', ['configure', 'proxy']],
    ['agent-reach', ['setup']],
    ['agent-reach', ['update']],
    ['agent-reach', ['uninstall']],
    ['agent-reach', ['skill', 'link', 'C:\\tmp\\skills']],
    ['agent-reach', ['skill', 'unlink', 'C:\\tmp\\skills']],
    ['agent-reach', ['browser', 'setup']],
    ['agent-reach', ['browser', 'use', 'p1']],
    ['agent-reach', ['xiaoyuzhou', 'transcribe', 'https://example.com/ep']]
  ])('PowerShell bypass 模式下高风险命令必须弹窗确认: %s %j', (cmd, args) => {
    expect(psDecision('bypass', cmd, args).decision).toBe('ask')
  })

  it('AST 不可用时复合命令兜底仍拦截 bypass 高风险命令', () => {
    const result = decidePermission({
      modeId: 'bypass',
      toolName: 'powershell',
      args: { command: 'echo ok; agent-reach add xiaohongshu' },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true
    })
    expect(result.decision).toBe('ask')
  })

  it('~/.agent-reach 目录纳入保护根拒绝 read', () => {
    const reachRoot = join('c:', 'Users', 'tester', '.agent-reach')
    const result = decidePermission({
      modeId: 'bypass',
      toolName: 'read',
      args: { path: join(reachRoot, 'config.yaml') },
      sessionId: 'session',
      cwd: workspaceRoot,
      workspaceRoot,
      interactive: true,
      protectedRoots: [reachRoot]
    })
    expect(result.decision).toBe('deny')
  })
})
