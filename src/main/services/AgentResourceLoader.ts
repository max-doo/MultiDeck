import { existsSync, realpathSync } from 'fs'
import { join, dirname, resolve } from 'path'
import { homedir } from 'os'
import type {
  DefaultResourceLoader as DefaultResourceLoaderType,
  ResourceLoader,
  Skill,
  ResourceDiagnostic,
  InlineExtension
} from '@earendil-works/pi-coding-agent'
import { stripMemoryIndexRegion } from './memoryStore'

const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

export interface AgentResourceLoaderOptions {
  cwd: string
  agentDir?: string
  appendSystemPrompt?: string[]
  /** 用户显式勾选或自定义添加的附加 skill 目录（优先于项目内与随包目录）。 */
  extraSkillDirs?: string[]
  /** 随包内置 skill 目录（最低优先级，放在扫描序列末尾）。 */
  bundledSkillDirs?: string[]
  extensionFactories?: InlineExtension[]
  /** 用户禁用的 skill 名称列表：命中后在加载结果中整体剔除，prompt 与显式调用均不可见 */
  disabledSkillNames?: string[]
  /** 原生注入前剥离 AGENTS.md 的 multideck:memory-index 标记区。
   *  索引是会话内需保持新鲜的动态内容，走隐藏消息通道注入；
   *  原生链一旦冻结进 system prompt 就失去意义且双倍占上下文。 */
  stripMemoryIndex?: boolean
}

export interface ResolveSkillScanDirsOptions {
  cwd: string
  agentDir: string
  extraSkillDirs?: string[]
  bundledSkillDirs?: string[]
  /** 测试注入：覆盖用户 home 目录列表（默认同时覆盖 os.homedir() 与 process.env.HOME）。 */
  homeDirs?: string[]
}

function normalizeDirKey(dir: string): string {
  const resolved = resolve(dir)
  let canonical = resolved
  try {
    canonical = realpathSync(resolved)
  } catch {
    // 目录不存在或不可访问时退回 resolve 路径
  }
  const trimmed = canonical.replace(/[/\\]+$/, '')
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed
}

function findGitRepoRoot(startDir: string): string | null {
  for (let dir = resolve(startDir); ; ) {
    if (existsSync(join(dir, '.git'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * 收集工作区项目级 skill 目录（对齐 pi 内核约定：`.pi/skills` 与向上至 `.git` 根的 `.agents/skills`），
 * 但严格排除用户全局 `~/.agents/skills`——该目录仅在用户显式勾选（进入 extraSkillDirs）时加载。
 */
function collectProjectSkillDirs(cwd: string, excludedGlobalAgentsDirKeys: Set<string>): string[] {
  const resolvedCwd = resolve(cwd)
  const dirs: string[] = [join(resolvedCwd, '.pi', 'skills')]
  const gitRepoRoot = findGitRepoRoot(resolvedCwd)
  for (let dir = resolvedCwd; ; ) {
    const candidate = join(dir, '.agents', 'skills')
    if (!excludedGlobalAgentsDirKeys.has(normalizeDirKey(candidate))) {
      dirs.push(candidate)
    }
    if (gitRepoRoot && dir === gitRepoRoot) break
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirs
}

/**
 * 组装交给 pi 内核的有序 skill 扫描目录（搭配 `noSkills: true` 使用，彻底接管目录来源）。
 * 同名 skill 按“先扫描者获胜”去重，因此严格按以下优先级排列：
 * 1. 默认用户目录 `agentDir/skills`
 * 2. 用户勾选/自定义的 `extraSkillDirs`（显式勾选 `~/.agents/skills` 时从此进入）
 * 3. 项目级 `.pi/skills` 与祖先 `.agents/skills`（排除未勾选的用户全局 `~/.agents/skills`）
 * 4. 随包内置目录 `bundledSkillDirs`
 */
export function resolveSkillScanDirs(options: ResolveSkillScanDirsOptions): string[] {
  const rawHomeDirs =
    options.homeDirs ??
    [homedir(), process.env.HOME].filter((value): value is string => Boolean(value && value.trim()))
  const excludedGlobalAgentsDirKeys = new Set(
    rawHomeDirs.map((home) => normalizeDirKey(join(home, '.agents', 'skills')))
  )

  const ordered = [
    join(options.agentDir, 'skills'),
    ...(options.extraSkillDirs ?? []),
    ...collectProjectSkillDirs(options.cwd, excludedGlobalAgentsDirKeys),
    ...(options.bundledSkillDirs ?? [])
  ]

  const seen = new Set<string>()
  const result: string[] = []
  for (const rawDir of ordered) {
    const dir = rawDir.trim()
    if (!dir || !existsSync(dir)) continue
    const key = normalizeDirKey(dir)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(resolve(dir))
  }
  return result
}

export class AgentResourceLoader {
  private loader: DefaultResourceLoaderType | null = null
  readonly cwd: string
  readonly agentDir: string

  constructor(options: AgentResourceLoaderOptions) {
    this.cwd = options.cwd
    this.agentDir = options.agentDir ?? join(homedir(), '.pi', 'agent')
    this.appendSystemPromptExtra = options.appendSystemPrompt ?? []
    this.extraSkillDirs = options.extraSkillDirs ?? []
    this.bundledSkillDirs = options.bundledSkillDirs ?? []
    this.extensionFactories = options.extensionFactories ?? []
    this.disabledSkillNames = new Set(options.disabledSkillNames ?? [])
    this.stripMemoryIndexEnabled = options.stripMemoryIndex === true
  }

  private appendSystemPromptExtra: string[]
  private extraSkillDirs: string[]
  private bundledSkillDirs: string[]
  private extensionFactories: InlineExtension[]
  private disabledSkillNames: Set<string>
  private stripMemoryIndexEnabled: boolean

  private async ensureLoader(): Promise<DefaultResourceLoaderType> {
    if (this.loader) return this.loader

    const { DefaultResourceLoader } = await importEsm<typeof import('@earendil-works/pi-coding-agent')>(
      '@earendil-works/pi-coding-agent'
    )

    // 关闭内核默认自动发现（它会无条件扫描 ~/.agents/skills，忽略宿主勾选开关），
    // 改由 resolveSkillScanDirs 按严格优先级显式挂载。
    const additionalSkillPaths: string[] = resolveSkillScanDirs({
      cwd: this.cwd,
      agentDir: this.agentDir,
      extraSkillDirs: this.extraSkillDirs,
      bundledSkillDirs: this.bundledSkillDirs
    })
    const disabledSkillNames = this.disabledSkillNames

    this.loader = new DefaultResourceLoader({
      cwd: this.cwd,
      agentDir: this.agentDir,
      noSkills: true,
      additionalSkillPaths: additionalSkillPaths.length > 0 ? additionalSkillPaths : undefined,
      extensionFactories: this.extensionFactories.length > 0 ? this.extensionFactories : undefined,
      skillsOverride: disabledSkillNames.size
        ? (base) => ({
            skills: base.skills.filter((skill) => !disabledSkillNames.has(skill.name)),
            diagnostics: base.diagnostics
          })
        : undefined,
      appendSystemPromptOverride: this.appendSystemPromptExtra.length
        ? (base: string[]) => [...base, ...this.appendSystemPromptExtra]
        : undefined,
      agentsFilesOverride: this.stripMemoryIndexEnabled
        ? (base: { agentsFiles: Array<{ path: string; content: string }> }) => ({
            agentsFiles: base.agentsFiles.map((file) => ({
              path: file.path,
              content: stripMemoryIndexRegion(file.content)
            }))
          })
        : undefined
    })

    return this.loader
  }

  public async reload(): Promise<void> {
    const loader = await this.ensureLoader()
    await loader.reload()
  }

  public getRawLoader(): ResourceLoader {
    if (!this.loader) {
      throw new Error('AgentResourceLoader not initialized. Call reload() first.')
    }
    return this.loader
  }

  public getAgentsFiles(): Array<{ path: string; content: string }> {
    if (!this.loader) return []
    const res = this.loader.getAgentsFiles()
    return res.agentsFiles ?? []
  }

  public getSkills(): { skills: Skill[]; diagnostics: ResourceDiagnostic[] } {
    if (!this.loader) return { skills: [], diagnostics: [] }
    return this.loader.getSkills()
  }

  public getSystemPrompt(): string | undefined {
    return this.loader?.getSystemPrompt()
  }

  public getAppendSystemPrompt(): string[] {
    return this.loader?.getAppendSystemPrompt() ?? []
  }
}
