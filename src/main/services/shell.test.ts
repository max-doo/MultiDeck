import { describe, expect, it } from 'vitest'
import { fileReadingGuidancePrompt } from './agentGuidancePrompt'
import { DEFAULT_SHELL_TIMEOUT_SECONDS, shellEnvironmentPrompt, shellShimFunctionSnippet } from './shell'

describe('shellEnvironmentPrompt', () => {
  it('win32 + pwsh.exe: includes PowerShell glob hint without 5.1 && restriction or macOS hint', () => {
    const prompt = shellEnvironmentPrompt(
      'D:\\Repo',
      ['powershell'],
      () => 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      'win32'
    )
    expect(prompt).toContain('Command tool: powershell.')
    expect(prompt).toContain(`Default command timeout: ${DEFAULT_SHELL_TIMEOUT_SECONDS} seconds`)
    expect(prompt).toContain('PowerShell does not expand globs for native executables')
    expect(prompt).not.toContain('5.1')
    expect(prompt).not.toContain('&&')
    expect(prompt).not.toContain('BSD userland')
  })

  it('win32 + powershell.exe: includes both PowerShell glob hint and 5.1 &&/|| hint', () => {
    const prompt = shellEnvironmentPrompt(
      'D:\\Repo',
      ['powershell'],
      () => 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'win32'
    )
    expect(prompt).toContain('PowerShell does not expand globs for native executables')
    expect(prompt).toContain('Windows PowerShell 5.1 does not support && or ||.')
  })

  it('darwin + /bin/bash or empty executable: includes Bash 3.2 and BSD userland hint without PowerShell hint', () => {
    for (const exe of ['/bin/bash', '']) {
      const prompt = shellEnvironmentPrompt('/Users/dev/repo', ['bash'], () => exe, 'darwin')
      expect(prompt).toContain('Command tool: bash.')
      expect(prompt).toContain('Bash 3.2')
      expect(prompt).toContain('BSD userland')
      expect(prompt).not.toContain('PowerShell')
    }
  })

  it('darwin + homebrew bash: includes BSD userland hint without Bash 3.2 restriction', () => {
    const prompt = shellEnvironmentPrompt(
      '/Users/dev/repo',
      ['bash'],
      () => '/opt/homebrew/bin/bash',
      'darwin'
    )
    expect(prompt).toContain('BSD userland')
    expect(prompt).not.toContain('Bash 3.2')
  })

  it('linux + /bin/bash: omits Windows and macOS syntax hints', () => {
    const prompt = shellEnvironmentPrompt('/home/dev/repo', ['bash'], () => '/bin/bash', 'linux')
    expect(prompt).toContain('Command tool: bash.')
    expect(prompt).not.toContain('PowerShell')
    expect(prompt).not.toContain('BSD userland')
  })

  it('no matching shell tool: reports no command tool and emits no syntax hints', () => {
    const prompt = shellEnvironmentPrompt('D:\\Repo', ['read', 'grep'], () => 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'win32')
    expect(prompt).toContain('No command tool is available in this turn.')
    expect(prompt).not.toContain('Default command timeout')
    expect(prompt).not.toContain('PowerShell does not expand globs')
    expect(prompt).not.toContain('5.1')
  })
})

describe('fileReadingGuidancePrompt', () => {
  it('routes search, discovery, and listing to built-in grep/find/ls instead of command tool rg/findstr', () => {
    const prompt = fileReadingGuidancePrompt()
    expect(prompt).toContain('Use grep, find, and ls')
    expect(prompt).not.toContain('command tool (rg')
    expect(prompt).not.toContain('findstr')
  })
})

describe('shellShimFunctionSnippet', () => {
  it('win32 node: uses synchronous ProcessStartInfo with UseShellExecute=false and restores env var', () => {
    const snippet = shellShimFunctionSnippet('win32', 'node', "C:\\Program Files\\O'Brien\\MultiDeck.exe")
    expect(snippet).toContain('function node {')
    expect(snippet).toContain("[System.Diagnostics.ProcessStartInfo]::new('C:\\Program Files\\O''Brien\\MultiDeck.exe')")
    expect(snippet).toContain('$psi.UseShellExecute = $false')
    expect(snippet).toContain('foreach ($a in $args) { [void]$psi.ArgumentList.Add([string]$a) }')
    expect(snippet).toContain('$p.WaitForExit()')
    expect(snippet).toContain('$global:LASTEXITCODE = $p.ExitCode')
    expect(snippet).toContain('try {')
    expect(snippet).toContain('} finally {')
    expect(snippet).toContain('$env:ELECTRON_RUN_AS_NODE = $prev')
    expect(snippet).not.toContain('& \'')
    expect(snippet).not.toContain('ArgumentList.Add(\'cli')
  })

  it('win32 multideck: passes escaped bundle path before user args', () => {
    const snippet = shellShimFunctionSnippet('win32', 'multideck', 'C:\\App\\MultiDeck.exe', "C:\\App\\resources\\cli\\it's.js")
    const bundleIndex = snippet.indexOf("ArgumentList.Add('C:\\App\\resources\\cli\\it''s.js')")
    const argsIndex = snippet.indexOf('foreach ($a in $args)')
    expect(bundleIndex).toBeGreaterThan(-1)
    expect(argsIndex).toBeGreaterThan(bundleIndex)
  })

  it('posix node/multideck: uses command-scoped env assignment and escapes single quotes', () => {
    expect(shellShimFunctionSnippet('darwin', 'node', "/Applications/Multi's Deck.app/Contents/MacOS/MultiDeck")).toBe(
      "node() { ELECTRON_RUN_AS_NODE=1 '/Applications/Multi'\\''s Deck.app/Contents/MacOS/MultiDeck' \"$@\"; }"
    )
    expect(shellShimFunctionSnippet('linux', 'multideck', '/opt/md/MultiDeck', '/opt/md/cli.js')).toBe(
      'multideck() { ELECTRON_RUN_AS_NODE=1 \'/opt/md/MultiDeck\' \'/opt/md/cli.js\' "$@"; }'
    )
  })
})
