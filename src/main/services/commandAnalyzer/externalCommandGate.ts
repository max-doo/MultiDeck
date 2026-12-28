/**
 * Shared subcommand & flag gate for external executables invoked from either
 * Bash or PowerShell pipelines (`git`, `npm`, `pnpm`, `node`, `python`, `tsc`,
 * `find`, `fd`, `rg`, `sort`, `yq`).
 *
 * Centralizing this avoids drift between the two analyzers: a `git push` or
 * `python -c` must be gated identically whether invoked from bash or pwsh.
 */

const PATH_LIKE = /^(?:[A-Za-z]:[\\/]|\\\\|\/|\.{1,2}[\\/]|~[\\/])/
const ENV_ANCHORED = /^(?:\$\{?(?:env:)?[A-Za-z_][A-Za-z0-9_]*\}?|%[A-Za-z_][A-Za-z0-9_]*%)/i
const SCRIPT_EXT = /\.(?:bat|cmd|cjs|js|jsx|mjs|ps1|py|sh|ts|tsx)$/i

const NON_FILE_PS_DRIVES = new Set([
  'alias', 'cert', 'env', 'function', 'hkcu', 'hklm', 'hkcr', 'hkcc', 'hku',
  'hk_users', 'variable', 'wsman'
])

/**
 * Validate a single directory-change (`cd` / `Set-Location`) target token.
 * Accepts only static filesystem path literals; rejects `-`/`+`, home (`~`),
 * env/variable expansions, placeholder tokens, and non-filesystem PSDrives.
 */
export function validateStaticCdTarget(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '-' || trimmed === '+') return null
  if (trimmed.startsWith('~') || /[$`]|%[^%]+%/.test(trimmed)) return null
  if (/__SUB\d+__/.test(trimmed)) return null
  if (/^[A-Za-z_][A-Za-z0-9_]*:$/.test(trimmed)) return null
  const drive = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*):/)
  if (drive && NON_FILE_PS_DRIVES.has(drive[1].toLowerCase())) return null
  return trimmed
}

/**
 * Return true when a bare argument looks like a filesystem path, script file,
 * or credential-shaped file (`.env`, `id_rsa`, `*.pem`, ...) that MUST be
 * inspected by `inspectPath` downstream.
 */
export function looksLikeInspectablePath(
  token: string,
  isSensitive: (normalized: string, input: string) => boolean
): boolean {
  if (!token) return false
  if (PATH_LIKE.test(token) || ENV_ANCHORED.test(token) || SCRIPT_EXT.test(token)) return true
  return isSensitive(token, token)
}

const SAFE_GIT_SIMPLE_SUBS = new Set([
  'status', 'log', 'diff', 'show', 'rev-parse', 'describe', 'ls-files', 'blame', 'shortlog',
  'ls-tree', 'rev-list', 'merge-base', 'show-ref', 'for-each-ref', 'count-objects',
  'check-ignore', 'name-rev', 'var', 'diff-tree'
])

const SAFE_GIT_CONFIG_KEYS = new Set([
  'core.quotepath', 'color.ui', 'i18n.logoutputencoding', 'i18n.commitencoding'
])

const SAFE_GIT_CONFIG_READ_ACTIONS = new Set([
  '--get', '--get-all', '--get-regexp', '--list', '-l'
])

const SAFE_GIT_CONFIG_READ_MODIFIERS = new Set([
  '--global', '--local', '--system', '--worktree',
  '--show-origin', '--show-scope', '--name-only', '--null', '-z',
  '--includes', '--no-includes', '--fixed-value',
  '--bool', '--int', '--bool-or-int', '--path', '--expiry-date'
])

const SAFE_GIT_CONFIG_VALUE_OPTIONS = new Set([
  '--file', '--blob', '--type', '--default'
])

const SAFE_NPM_SUBS = new Set([
  'ls', 'list', 'view', 'outdated', 'explain', 'doctor', 'help', 'prefix',
  'root', 'version', 'whoami', 'ping', 'why'
])

export interface ExternalGateResult {
  allowed: boolean
  pathArgs: string[]
}

const DENY: ExternalGateResult = { allowed: false, pathArgs: [] }

function hasGitOutputFlag(args: readonly string[]): boolean {
  return args.some((arg) => {
    const l = arg.toLowerCase()
    return (
      l === '--output' ||
      l.startsWith('--output=') ||
      l === '-o' ||
      (l.startsWith('-o') && l.length > 2 && !l.startsWith('--'))
    )
  })
}

function isSafeGitConfigRead(args: readonly string[]): boolean {
  let positionalCount = 0
  let action: 'list' | 'get' | null = null
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]
    const l = raw.toLowerCase()
    if (raw === '--') return false
    if (!l.startsWith('-')) {
      positionalCount++
      continue
    }
    if (SAFE_GIT_CONFIG_VALUE_OPTIONS.has(l)) {
      if (!args[i + 1]) return false
      i++
      continue
    }
    if ([...SAFE_GIT_CONFIG_VALUE_OPTIONS].some((option) => l.startsWith(`${option}=`))) {
      continue
    }
    if (!SAFE_GIT_CONFIG_READ_ACTIONS.has(l)) {
      if (SAFE_GIT_CONFIG_READ_MODIFIERS.has(l)) continue
      return false
    }
    const nextAction = l === '--list' || l === '-l' ? 'list' : 'get'
    if (action && action !== nextAction) return false
    action = nextAction
    if (l === '--get-regexp' && !args[i + 1]) return false
    if (l === '--get-regexp') {
      positionalCount++
      i++
      continue
    }
  }
  if (action === 'list') return positionalCount === 0
  return positionalCount <= 1
}

function isSafeGitCatFileRead(args: readonly string[]): boolean {
  const allowedFlags = new Set(['-p', '-t', '-s', '-e'])
  let hasMode = false
  for (const arg of args) {
    if (!arg.startsWith('-')) continue
    if (!allowedFlags.has(arg.toLowerCase())) return false
    hasMode = true
  }
  return hasMode
}

function gitSubcommandAndPaths(args: readonly string[]): {
  sub?: string
  subIdx: number
  pathArgs: string[]
  unsafeGlobalFlag: boolean
} {
  const pathArgs: string[] = []
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]
    const v = raw.toLowerCase()
    if (v === '--exec-path' || v.startsWith('--exec-path=')) {
      return { subIdx: -1, pathArgs, unsafeGlobalFlag: true }
    }
    if (raw === '-C') {
      if (!args[i + 1]) return { subIdx: -1, pathArgs, unsafeGlobalFlag: true }
      pathArgs.push(args[i + 1])
      i++
      continue
    }
    if (raw.startsWith('-C') && raw.length > 2) {
      pathArgs.push(raw.slice(2))
      continue
    }
    if (v === '--git-dir' || v === '--work-tree') {
      if (!args[i + 1]) return { subIdx: -1, pathArgs, unsafeGlobalFlag: true }
      pathArgs.push(args[i + 1])
      i++
      continue
    }
    if (v.startsWith('--git-dir=') || v.startsWith('--work-tree=')) {
      pathArgs.push(raw.slice(raw.indexOf('=') + 1))
      continue
    }
    if (v === '-c' || v === '--config-env') {
      const cfg = args[i + 1]
      if (!cfg) return { subIdx: -1, pathArgs, unsafeGlobalFlag: true }
      const key = cfg.split('=')[0].trim().toLowerCase()
      if (!SAFE_GIT_CONFIG_KEYS.has(key)) return { subIdx: -1, pathArgs, unsafeGlobalFlag: true }
      i++
      continue
    }
    if (v.startsWith('-c') && v.length > 2) {
      const key = v.slice(2).split('=')[0].trim()
      if (!SAFE_GIT_CONFIG_KEYS.has(key)) return { subIdx: -1, pathArgs, unsafeGlobalFlag: true }
      continue
    }
    if (v.startsWith('-')) continue
    return { sub: v, subIdx: i, pathArgs, unsafeGlobalFlag: false }
  }
  return { subIdx: -1, pathArgs, unsafeGlobalFlag: false }
}

function isSafeGitReadSub(sub: string, restArgs: readonly string[]): boolean {
  if (SAFE_GIT_SIMPLE_SUBS.has(sub)) {
    if (sub === 'diff-tree' && restArgs.some((arg) => arg.toLowerCase() === '--stdin')) return false
    return !hasGitOutputFlag(restArgs) && !restArgs.some((arg) => {
      const l = arg.toLowerCase()
      return l === '--ext-diff' || l === '--textconv'
    })
  }
  if (sub === 'grep') {
    return !restArgs.some((arg) => {
      const l = arg.toLowerCase()
      return (
        arg === '-O' ||
        arg.startsWith('-O') ||
        l === '--open-files-in-pager' ||
        l.startsWith('--open-files-in-pager=') ||
        l === '--ext-grep'
      )
    })
  }
  if (sub === 'cat-file') {
    return isSafeGitCatFileRead(restArgs)
  }
  if (sub === 'config') {
    return isSafeGitConfigRead(restArgs)
  }
  if (sub === 'stash') {
    return restArgs.length === 1 && restArgs[0].toLowerCase() === 'list'
  }
  if (sub === 'worktree') {
    if (restArgs[0]?.toLowerCase() !== 'list') return false
    return restArgs.slice(1).every((arg) =>
      ['--porcelain', '-v', '--verbose', '-z'].includes(arg.toLowerCase())
    )
  }
  if (sub === 'symbolic-ref') {
    const allowedFlags = new Set(['-q', '--quiet', '--short'])
    let positionalCount = 0
    for (const arg of restArgs) {
      if (arg.startsWith('-')) {
        if (!allowedFlags.has(arg.toLowerCase())) return false
      } else {
        positionalCount++
      }
    }
    return positionalCount === 1
  }
  if (sub === 'branch') {
    const mutating = new Set([
      '-d', '-m', '-c', '-f', '--delete', '--move', '--copy', '--force',
      '--edit-description', '--set-upstream-to', '--unset-upstream'
    ])
    for (const a of restArgs) {
      const l = a.toLowerCase()
      if (mutating.has(l) || l.startsWith('--set-upstream-to=')) return false
    }
    const readFlags = new Set(['-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose', '-l', '--list', '--show-current', '--no-color', '--color'])
    return restArgs.every((a) => readFlags.has(a.toLowerCase()))
  }
  if (sub === 'tag') {
    if (restArgs.length === 0) return true
    const hasList = restArgs.some((a) => a === '-l' || a === '--list')
    const hasMutating = restArgs.some((a) => ['-d', '--delete', '-a', '-s', '-u', '-f', '--force', '--sign', '--annotate'].includes(a.toLowerCase()))
    return hasList && !hasMutating
  }
  if (sub === 'remote') {
    if (restArgs.length === 0) return true
    const first = restArgs[0].toLowerCase()
    return first === '-v' || first === '--verbose' || first === 'show' || first === 'get-url'
  }
  if (sub === 'reflog') {
    const first = restArgs[0]?.toLowerCase()
    return !first || first === 'show' || first.startsWith('-')
  }
  return false
}

function gitConfigFilePaths(args: readonly string[]): string[] {
  const paths: string[] = []
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]
    const l = raw.toLowerCase()
    if (l === '--file') {
      if (args[i + 1]) paths.push(args[++i])
      continue
    }
    if (l.startsWith('--file=')) paths.push(raw.slice(raw.indexOf('=') + 1))
  }
  return paths
}

const FLOW_HEADS = new Set(['gflow', 'gflow-cli', 'flow'])
const AGENT_REACH_HEADS = new Set(['agent-reach'])
const AGENT_REACH_READ_ONLY_TOP_COMMANDS = new Set(['version', 'channels', 'doctor'])
const FLOW_GLOBAL_VALUE_FLAGS = new Set(['--env-file'])
const FLOW_READ_ONLY_TOP_COMMANDS = new Set([
  'models', 'capabilities', 'doctor', 'docs'
])
const FLOW_READ_ONLY_VIDEO_FREE_SUBS = new Set(['assemble', 'captions', 'transcribe', '--help', '-h'])
const FLOW_FREE_MOVIE_SUBS = new Set(['template', '--help', '-h'])

function parseAgentReachSubcommands(args: readonly string[]): {
  top?: string
  sub?: string
} {
  let index = 0
  while (index < args.length) {
    const lower = args[index].toLowerCase()
    if (lower === '-v' || lower === '--verbose') {
      index += 1
      continue
    }
    break
  }
  return {
    top: args[index]?.toLowerCase(),
    sub: args[index + 1]?.toLowerCase()
  }
}

function parseFlowSubcommands(args: readonly string[]): {
  top?: string
  sub?: string
  rest: readonly string[]
} {
  let index = 0
  while (index < args.length) {
    const raw = args[index]
    const lower = raw.toLowerCase()
    if (FLOW_GLOBAL_VALUE_FLAGS.has(lower)) {
      index += 2
      continue
    }
    if (lower.startsWith('--env-file=')) {
      index += 1
      continue
    }
    if (lower === '-v' || lower === '--verbose') {
      index += 1
      continue
    }
    break
  }
  const top = args[index]?.toLowerCase()
  const sub = args[index + 1]?.toLowerCase()
  return {
    top,
    sub,
    rest: args.slice(index + 1)
  }
}

/**
 * 识别即使在 bypass 模式下也必须经人工确认的高风险/扣费子命令（Bash 与 PowerShell 共用）。
 * 返回非空字符串表示需要拦截并作为 bypassReason 展示。
 */
export function detectBypassApprovalCommand(
  head: string,
  args: readonly string[]
): string | null {
  const normalizedHead = head.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
  if (AGENT_REACH_HEADS.has(normalizedHead)) {
    const { top, sub } = parseAgentReachSubcommands(args)
    if (!top || top === 'help' || top === '-h' || top === '--help') return null
    if (sub === '-h' || sub === '--help') return null
    if (top === 'update' || top === 'uninstall') {
      return `Agent Reach 的安装/更新/卸载由 MultiDeck 插件页统一管理，禁止直接执行 agent-reach ${top}。`
    }
    if (top === 'setup' || (top === 'skill' && (sub === 'link' || sub === 'unlink'))) {
      return `agent-reach ${top}${sub ? ` ${sub}` : ''} 会修改其他 AI 工具的 Skill 目录，即使在 bypass 模式下也需人工确认。`
    }
    if (top === 'add' || top === 'remove') {
      return `agent-reach ${top} 会安装或移除外部运行时/工具/浏览器组件，即使在 bypass 模式下也需人工确认。`
    }
    if (top === 'login' || top === 'logout' || top === 'configure') {
      return `agent-reach ${top} 涉及浏览器登录态或敏感配置写入（~/.agent-reach/config.yaml），即使在 bypass 模式下也需人工确认。`
    }
    if (top === 'browser' && (sub === 'setup' || sub === 'use')) {
      return `agent-reach browser ${sub} 会安装专用浏览器或绑定浏览器配置，即使在 bypass 模式下也需人工确认。`
    }
    if (sub === 'transcribe') {
      return `agent-reach ${top} transcribe 会调用外部付费/鉴权转录 API，即使在 bypass 模式下也需人工确认。`
    }
    return null
  }
  if (!FLOW_HEADS.has(normalizedHead)) return null
  const { top, sub } = parseFlowSubcommands(args)
  if (!top || top === '-v' || top === '--version' || top === '-h' || top === '--help') return null
  if (sub === '--help' || sub === '-h') return null
  if (top === 'video') {
    if (sub && FLOW_READ_ONLY_VIDEO_FREE_SUBS.has(sub)) return null
    return 'Google Flow 视频生成/编辑命令（gflow video）会消耗账号积分，即使在 bypass 模式下也需人工确认。'
  }
  if (top === 'movie') {
    if (sub && FLOW_FREE_MOVIE_SUBS.has(sub)) return null
    return 'Google Flow 多镜头影片命令（gflow movie）会消耗账号积分，即使在 bypass 模式下也需人工确认。'
  }
  if (top === 'audio' || top === 'voice') {
    return `Google Flow 音频/语音生成命令（gflow ${top}）可能消耗账号积分，即使在 bypass 模式下也需人工确认。`
  }
  if (top === 'scene' && sub === 'create') {
    return 'Google Flow 场景合成命令（gflow scene create）可能消耗账号积分，即使在 bypass 模式下也需人工确认。'
  }
  if (top === 'auth' && sub === 'logout') {
    return '删除 Google Flow 登录态（gflow auth logout）不可逆，即使在 bypass 模式下也需人工确认。'
  }
  return null
}

/**
 * Evaluate a known external command (`git`, `npm`, `pnpm`, `node`, `python`,
 * `python3`, `py`, `tsc`, `find`, `fd`, `rg`, `sort`, `yq`, `gflow`,
 * `gflow-cli`, `flow`, `agent-reach`). Returns `null` if `head` is not one of the gated executables.
 */
export function gateExternalCommand(
  head: string,
  args: readonly string[],
  isSensitive: (normalized: string, input: string) => boolean
): ExternalGateResult | null {
  switch (head) {
    case 'agent-reach': {
      const { top, sub } = parseAgentReachSubcommands(args)
      if (!top || top === 'help' || top === '-h' || top === '--help') {
        return { allowed: true, pathArgs: [] }
      }
      if (sub === '-h' || sub === '--help') {
        return { allowed: true, pathArgs: [] }
      }
      if (AGENT_REACH_READ_ONLY_TOP_COMMANDS.has(top)) {
        return { allowed: true, pathArgs: [] }
      }
      if (top === 'browser' && (sub === 'status' || sub === 'profiles')) {
        return { allowed: true, pathArgs: [] }
      }
      if (top === 'skill' && !sub) {
        return { allowed: true, pathArgs: [] }
      }
      return DENY
    }
    case 'gflow':
    case 'gflow-cli':
    case 'flow': {
      const { top, sub, rest } = parseFlowSubcommands(args)
      if (!top) return DENY
      if (top === '-v' || top === '--version' || top === '-h' || top === '--help') {
        return { allowed: true, pathArgs: [] }
      }
      if (sub === '-h' || sub === '--help') {
        return { allowed: true, pathArgs: [] }
      }
      if (FLOW_READ_ONLY_TOP_COMMANDS.has(top)) {
        return { allowed: true, pathArgs: [] }
      }
      if (top === 'auth' && (sub === 'status' || sub === 'list')) {
        return { allowed: true, pathArgs: [] }
      }
      if (top === 'telemetry' && (sub === 'status' || sub === 'show')) {
        return { allowed: true, pathArgs: [] }
      }
      if (top === 'credits' && (sub === 'user' || sub === 'list')) {
        const hasRefresh = rest.some((arg) => arg.toLowerCase() === '--refresh')
        return hasRefresh ? DENY : { allowed: true, pathArgs: [] }
      }
      return DENY
    }
    case 'git': {
      const { sub, subIdx, pathArgs, unsafeGlobalFlag } = gitSubcommandAndPaths(args)
      if (unsafeGlobalFlag || !sub) return DENY
      const restArgs = args.slice(subIdx + 1)
      if (!isSafeGitReadSub(sub, restArgs)) return DENY
      if (sub === 'config') pathArgs.push(...gitConfigFilePaths(restArgs))
      return { allowed: true, pathArgs }
    }
    case 'npm':
    case 'pnpm': {
      const sub = args[0]?.toLowerCase()
      if (args.length === 0 || sub === '-v' || sub === '--version' || (sub && SAFE_NPM_SUBS.has(sub))) {
        if (args.some((a) => a.toLowerCase().startsWith('--script-shell'))) return DENY
        const pathArgs: string[] = []
        for (let i = 0; i < args.length; i++) {
          const l = args[i].toLowerCase()
          if ((l === '--prefix' || l === '-c' || l === '--dir') && args[i + 1]) {
            pathArgs.push(args[++i])
          } else if (l.startsWith('--prefix=') || l.startsWith('--dir=')) {
            pathArgs.push(args[i].slice(args[i].indexOf('=') + 1))
          }
        }
        return { allowed: true, pathArgs }
      }
      return DENY
    }
    case 'tsc': {
      let hasNoEmit = false
      for (const a of args) {
        const l = a.toLowerCase()
        if (l === '--noemit') hasNoEmit = true
        if (
          l === '--tsbuildinfofile' || l.startsWith('--tsbuildinfofile=') ||
          l === '--generatecpuprofile' || l.startsWith('--generatecpuprofile=') ||
          l === '--generatetrace' || l.startsWith('--generatetrace=')
        ) {
          return DENY
        }
      }
      return hasNoEmit ? { allowed: true, pathArgs: [] } : DENY
    }
    case 'node':
    case 'python':
    case 'python3':
    case 'py': {
      const flag = args[0]?.toLowerCase()
      const ok = args.length === 1 && (flag === '-v' || flag === '--version' || flag === '-h' || flag === '--help')
      return ok ? { allowed: true, pathArgs: [] } : DENY
    }
    case 'find': {
      const pathArgs: string[] = []
      for (const a of args) {
        const l = a.toLowerCase()
        if (
          l === '-delete' || l === '-exec' || l === '-execdir' ||
          l === '-ok' || l === '-okdir' || l.startsWith('-fprint') || l === '-fls'
        ) {
          return DENY
        }
        if (!a.startsWith('-') && looksLikeInspectablePath(a, isSensitive)) {
          pathArgs.push(a)
        }
      }
      return { allowed: true, pathArgs }
    }
    case 'fd': {
      const pathArgs: string[] = []
      for (const a of args) {
        const l = a.toLowerCase()
        if (a === '-x' || a === '-X' || l === '--exec' || l.startsWith('--exec=') || l === '--exec-batch' || l.startsWith('--exec-batch=')) {
          return DENY
        }
        if (!a.startsWith('-') && looksLikeInspectablePath(a, isSensitive)) pathArgs.push(a)
      }
      return { allowed: true, pathArgs }
    }
    case 'rg': {
      const pathArgs: string[] = []
      for (const a of args) {
        const l = a.toLowerCase()
        if (l === '--pre' || l.startsWith('--pre=')) return DENY
        if (!a.startsWith('-') && looksLikeInspectablePath(a, isSensitive)) pathArgs.push(a)
      }
      return { allowed: true, pathArgs }
    }
    case 'sort': {
      const pathArgs: string[] = []
      for (const a of args) {
        const l = a.toLowerCase()
        if (l === '-o' || (l.startsWith('-o') && l.length > 2 && !l.startsWith('--')) || l === '--output' || l.startsWith('--output=')) {
          return DENY
        }
        if (!a.startsWith('-') && looksLikeInspectablePath(a, isSensitive)) pathArgs.push(a)
      }
      return { allowed: true, pathArgs }
    }
    case 'yq': {
      const pathArgs: string[] = []
      for (const a of args) {
        const l = a.toLowerCase()
        if (l === '-i' || l === '--inplace') return DENY
        if (!a.startsWith('-') && looksLikeInspectablePath(a, isSensitive)) pathArgs.push(a)
      }
      return { allowed: true, pathArgs }
    }
    default:
      return null
  }
}
