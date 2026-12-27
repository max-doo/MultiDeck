export type ShellToolName = 'powershell' | 'bash'

/**
 * Fallback command timeout (seconds) applied when the model omits `timeout`.
 * Prevents runaway/infinite-loop scripts from blocking a session indefinitely;
 * explicit `timeout` from the model always wins.
 */
export const DEFAULT_SHELL_TIMEOUT_SECONDS = 180

export function shellToolForPlatform(platform: NodeJS.Platform = process.platform): ShellToolName {
  return platform === 'win32' ? 'powershell' : 'bash'
}

export function excludedShellTools(platform: NodeJS.Platform = process.platform): ShellToolName[] {
  return [shellToolForPlatform(platform) === 'powershell' ? 'bash' : 'powershell']
}

/**
 * `tools` modifiers passed to `createAgentSession` so the platform shell tool is
 * activated on top of pi's default set (read/bash/edit/write). The pi default
 * list never includes `powershell`, so on Windows it must be added explicitly;
 * the other shell tool is removed via `excludeTools`.
 *
 * `+tool_search` 同理：pi 的 tool-search 扩展注册时 defaultActive=false，
 * 必须显式激活才可用。它是 deferred 工具（browser_* 等）的唯一发现入口，
 * 目录提示见 extensions/deferredToolsCatalog.ts。
 *
 * `+ls/+find/+grep`：与 Worker 会话的工具面保持一致（subagentTypes 的
 * BASE_READONLY_TOOLS 已包含三者，scout 角色提示词更明确要求"先用 ls/find/grep
 * 摸清目录结构"）。主会话缺失这三者会让模型在两套工具语义间摇摆，并诱发它编造
 * 不存在的工具名（实测出现过调用 `glob`）。三者的二进制由 prepare-runtime 随包
 * 分发、agentRuntimeEnv 前置进 PATH，见各自模块注释。
 */
export function shellToolModifiers(platform: NodeJS.Platform = process.platform): string[] {
  return [`+${shellToolForPlatform(platform)}`, '+tool_search', '+ls', '+find', '+grep']
}

/**
 * spawnHook 注入的 `node` / `multideck` shell 函数片段。
 *
 * Windows PowerShell 下不能用 `& $exe @args` 直接调 MultiDeck.exe / electron.exe：
 * 它们是 GUI 子系统可执行文件，PowerShell 会异步拉起而不等待退出（`$LASTEXITCODE` 也为空），
 * 导致 `powershell.exe -Command` 在脚本尚未跑完时提前退出，pi 内核在 shell 退出 100ms 无新输出后
 * 销毁 stdio 流——长脚本只回开头几行甚至完全无输出，串联命令也会乱序并发。
 * 改用 `ProcessStartInfo`（UseShellExecute=false 直接继承底层 stdio 句柄、ArgumentList 原生转义
 * 参数、`WaitForExit` 同步等待）规避上述问题；`$env:ELECTRON_RUN_AS_NODE` 在 try/finally 中恢复，
 * 避免进程级环境变量泄漏给后续 `npm test` 等子进程。
 * POSIX shell 的 `VAR=1 cmd` 前缀本身是命令级作用域且 shell 会同步等待，沿用原函数形式。
 */
export function shellShimFunctionSnippet(
  platform: NodeJS.Platform,
  name: 'node' | 'multideck',
  exe: string,
  bundlePath?: string
): string {
  if (platform === 'win32') {
    const escapedExe = exe.replace(/'/g, "''")
    const bundleArgLine = bundlePath
      ? `    $psi.ArgumentList.Add('${bundlePath.replace(/'/g, "''")}')`
      : null
    return [
      `function ${name} {`,
      '  $prev = $env:ELECTRON_RUN_AS_NODE',
      "  $env:ELECTRON_RUN_AS_NODE = '1'",
      '  try {',
      `    $psi = [System.Diagnostics.ProcessStartInfo]::new('${escapedExe}')`,
      '    $psi.UseShellExecute = $false',
      ...(bundleArgLine ? [bundleArgLine] : []),
      '    foreach ($a in $args) { [void]$psi.ArgumentList.Add([string]$a) }',
      '    $p = [System.Diagnostics.Process]::Start($psi)',
      '    $p.WaitForExit()',
      '    $global:LASTEXITCODE = $p.ExitCode',
      '  } finally {',
      '    $env:ELECTRON_RUN_AS_NODE = $prev',
      '  }',
      '}'
    ].join('\n')
  }
  const escapedExe = exe.replace(/'/g, `'\\''`)
  const escapedBundle = bundlePath ? ` '${bundlePath.replace(/'/g, `'\\''`)}'` : ''
  return `${name}() { ELECTRON_RUN_AS_NODE=1 '${escapedExe}'${escapedBundle} "$@"; }`
}

/**
 * High-frequency cross-shell syntax facts injected into `<environment>` only
 * when the platform shell tool is active (never a full shell tutorial).
 */
function shellSyntaxHint(platform: NodeJS.Platform, executable?: string): string {
  if (platform === 'win32') {
    const base = executable?.split(/[\\/]/).pop()?.toLowerCase()
    const globNote = 'PowerShell does not expand globs for native executables (e.g. pass a dir + -g "*.md" to rg, not path/*.md)'
    return base === 'powershell.exe'
      ? `${globNote}; Windows PowerShell 5.1 does not support && or ||.`
      : `${globNote}.`
  }
  if (platform === 'darwin') {
    return !executable || executable === '/bin/bash'
      ? "macOS /bin/bash is Bash 3.2 with BSD userland (no Bash 4+ syntax or GNU-only flags like sed -i without '' / grep -P)."
      : "macOS ships BSD userland (avoid GNU-only flags like sed -i without '' or grep -P)."
  }
  return ''
}

/**
 * Fresh execution facts for the model, independent of saved prompts and history.
 * Tells the model which shell syntax to emit (PowerShell vs bash) and flags
 * high-frequency cross-shell traps (without turning into a shell tutorial).
 * `resolveExecutable` should return the real resolved path from
 * `getPowerShellConfig()` / `getShellConfig()`.
 */
export function shellEnvironmentPrompt(
  cwd: string,
  tools: readonly string[],
  resolveExecutable?: () => string,
  platform: NodeJS.Platform = process.platform
): string {
  const os = platform === 'win32' ? 'Windows' : platform === 'darwin' ? 'macOS' : platform === 'linux' ? 'Linux' : platform
  const shellTool = shellToolForPlatform(platform)
  const hasShell = tools.includes(shellTool)
  const executable = hasShell ? resolveExecutable?.() : undefined
  const hint = hasShell ? shellSyntaxHint(platform, executable) : ''
  return (
    `<environment>\nOperating system: ${os} (${platform}).\nWorking directory: ${cwd}.\n` +
    `Path style: ${platform === 'win32' ? 'Windows' : 'POSIX'}.\n` +
    (hasShell
      ? `Command tool: ${shellTool}.` +
        (executable ? ` Executable: ${executable}.` : '') +
        ` Use command syntax supported by ${executable || shellTool}.\n` +
        `Default command timeout: ${DEFAULT_SHELL_TIMEOUT_SECONDS} seconds (pass the timeout parameter in seconds to override, e.g. for long builds or tests).\n` +
        (hint ? `${hint}\n` : '')
      : 'No command tool is available in this turn.\n') +
    '</environment>'
  )
}
