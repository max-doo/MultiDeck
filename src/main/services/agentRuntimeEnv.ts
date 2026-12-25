import { app } from 'electron'
import { existsSync } from 'fs'
import { delimiter, dirname, join } from 'path'
import type Store from 'electron-store'

function pathEnvKey(): string {
  return Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
}

function samePathEntry(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

function prependPath(dir: string): void {
  if (!existsSync(dir)) return
  const key = pathEnvKey()
  const current = process.env[key] ?? ''
  const entries = current.split(delimiter).filter(Boolean)
  if (entries.some((entry) => samePathEntry(entry, dir))) return
  process.env[key] = [dir, current].filter(Boolean).join(delimiter)
}

function getAgentRuntimeDir(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'runtime')
    : join(app.getAppPath(), 'build', 'runtime')
}

/** 受管 CLI（目录包）安装后把其目录前置进 PATH；目录不存在时忽略。 */
export function addManagedRuntimePath(dir: string): void {
  prependPath(dir)
}

/** 停用或卸载受管 CLI 时从 PATH 移除其目录，避免停用后仍能被 shell 解析到。 */
export function removeManagedRuntimePath(dir: string): void {
  const key = pathEnvKey()
  const current = process.env[key]
  if (!current) return
  const entries = current.split(delimiter).filter(Boolean)
  const next = entries.filter((entry) => !samePathEntry(entry, dir))
  if (next.length === entries.length) return
  process.env[key] = next.join(delimiter)
}

/** 托管 CLI 首次落盘后调用，使当前进程后续创建的 Agent shell 立即看到该目录。 */
export function ensureAgentBinPath(agentDir: string): void {
  prependPath(join(agentDir, 'bin'))
}

/**
 * Agent 运行时环境注入（启动早期调用一次，幂等）。
 *
 * 内核 shell spawn 经 `getShellEnv()` 展开主进程 `process.env`，因此这里设置的
 * PATH 与 MULTIDECK_* 变量会通达所有 Agent shell。
 *
 * 三件套：
 * - PATH 前置 shim 目录（仅打包版）：resources/runtime/bin 里的 node.cmd 提供
 *   嵌套 shell 兜底入口；顶层 powershell 的 node 函数由 AgentSessionService 的
 *   spawnHook 注入，不依赖 PATH。
 * - MULTIDECK_AGENT_DIR：与 AgentSessionService 的 agentDir 完全同口径——
 *   dirname(store.path)/agent。禁止用 app.getPath('userData') 推导，确保与 store cwd 一致。
 * - MULTIDECK_RUNTIME_DIR：skill 共享脚本（ensure-python.mjs）的家。
 *   打包版 resources/runtime；dev 版仓库 build/runtime（由 prepare-runtime 生成）。
 * - PATH 前置 fd / rg 随包目录（resources/runtime/search-tools/<platform>-<arch>）：
 *   Agent 的 find / grep 工具经内核 ensureTool 解析二进制，解析顺序是"内核私有 bin
 *   目录 → 系统 PATH"。MultiDeck 不写内核私有目录（用户可能同时在用 pi CLI，
 *   写进去会互相污染），只把随包目录前置进 PATH；find/grep 的 spawn 不传 env，
 *   继承主进程环境，commandExists 同样读 process.env.PATH，因此 PATH 命中即可。
 *   目录按平台+架构分（mac 同时产出 x64 与 arm64），这里只取当前 process.arch 那一份。
 * - Computer Use 的 cua-driver 不再随包：内置 CLI 插件按需下载到 agentDir/plugins，
 *   安装或启用后由插件生命周期把受管目录前置进 PATH，停用或卸载时移除。
 *
 * ELECTRON_RUN_AS_NODE 绝不在这里设置——写进 process.env 会被 Chromium 子进程
 * 继承导致整个应用退化，它只能存在于 spawnHook/shim 的子进程作用域。
 */
export function initAgentRuntimeEnv(store: Store<Record<string, unknown>>): void {
  const agentDir = join(dirname(store.path), 'agent')
  process.env.MULTIDECK_AGENT_DIR = agentDir
  // CUA Driver 0.85 默认发送 content-free telemetry；DO_NOT_TRACK 是它支持的
  // 标准退出开关，不需要改写用户全局 ~/.cua-driver/config.json。
  if (process.env.DO_NOT_TRACK === undefined) process.env.DO_NOT_TRACK = '1'

  const runtimeDir = getAgentRuntimeDir()
  process.env.MULTIDECK_RUNTIME_DIR = runtimeDir

  const searchToolsDir = join(runtimeDir, 'search-tools', `${process.platform}-${process.arch}`)
  // 随包二进制优先于系统同名命令：版本与校验值由 prepare-runtime 钉死，
  // 用户 PATH 里的旧版 fd/rg 不应改变 find/grep 的行为。
  prependPath(searchToolsDir)
  prependPath(join(agentDir, 'bin'))

  if (app.isPackaged) {
    const shimDir = join(runtimeDir, 'bin')
    prependPath(shimDir)
  }
}

/**
 * 打包版 Agent shell 中可用的应用自身可执行文件路径。
 * spawnHook 用它构造 node 函数（ELECTRON_RUN_AS_NODE 模式）。
 * dev 返回 null——开发机用系统 node，不注入。
 */
export function getBundledNodeHostExe(): string | null {
  if (!app.isPackaged) return null
  return existsSync(process.execPath) ? process.execPath : null
}

/**
 * multideck CLI bundle（resources/cli/index.js 或 dev 的 out/cli/index.js）路径。
 * 侧边 Agent 的 spawnHook 用它注入 multideck 函数——CLI 本体是应用内部能力的
 * 命令行形态，multideck-cli skill（外部 agent 的文档）不在侧边 Agent 挂载范围，
 * 但命令入口必须在 shell 中可达，multi-ai-review 的扇出战法依赖它。
 * dev 与打包统一走 ELECTRON_RUN_AS_NODE + process.execPath（dev 下它就是
 * electron 二进制，本身就是 node 宿主），不存在时返回 null。
 */
export function getCliBundlePath(): string | null {
  const candidate = app.isPackaged
    ? join(process.resourcesPath, 'cli', 'index.js')
    : join(app.getAppPath(), 'out', 'cli', 'index.js')
  return existsSync(candidate) ? candidate : null
}
