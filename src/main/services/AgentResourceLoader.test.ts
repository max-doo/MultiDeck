import { mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { homedir, tmpdir } from 'os'
import { join, resolve } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const modulePromise = vi.hoisted(async () => {
  const vm = await import('node:vm')
  const nativeImport = vm.runInNewContext('(s) => import(s)', Object.create(null), {
    importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER
  }) as (s: string) => Promise<unknown>
  const NativeFunction = globalThis.Function
  globalThis.Function = new Proxy(NativeFunction, {
    construct(target, argArray) {
      if (argArray.length === 2 && argArray[0] === 's' && argArray[1] === 'return import(s)') {
        return nativeImport
      }
      return Reflect.construct(target, argArray)
    }
  })
  try {
    return await import('./AgentResourceLoader')
  } finally {
    globalThis.Function = NativeFunction
  }
})

async function createSkill(root: string, name: string, description: string): Promise<string> {
  const dir = join(root, name)
  await mkdir(dir, { recursive: true })
  const filePath = join(dir, 'SKILL.md')
  await writeFile(
    filePath,
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
    'utf8'
  )
  return filePath
}

describe('resolveSkillScanDirs', () => {
  let tempRoot: string
  let fakeHome: string
  let agentDir: string
  let bundledDir: string
  let extraDir: string
  let homeAgentsSkillsDir: string
  let workspaceDir: string
  let nestedDir: string

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'multideck-skill-scan-'))
    fakeHome = join(tempRoot, 'home')
    agentDir = join(fakeHome, 'AppData', 'Roaming', 'multideck', 'agent')
    bundledDir = join(tempRoot, 'bundled')
    extraDir = join(tempRoot, 'extra')
    homeAgentsSkillsDir = join(fakeHome, '.agents', 'skills')
    workspaceDir = join(fakeHome, 'projects', 'repo')
    nestedDir = join(workspaceDir, 'packages', 'app')

    await Promise.all([
      mkdir(join(agentDir, 'skills'), { recursive: true }),
      mkdir(bundledDir, { recursive: true }),
      mkdir(extraDir, { recursive: true }),
      mkdir(homeAgentsSkillsDir, { recursive: true }),
      mkdir(join(workspaceDir, '.git'), { recursive: true }),
      mkdir(join(workspaceDir, '.agents', 'skills'), { recursive: true }),
      mkdir(nestedDir, { recursive: true }),
      mkdir(join(nestedDir, '.pi', 'skills'), { recursive: true })
    ])
  })

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('excludes home ~/.agents/skills when not opted in, even when cwd is under home without .git', async () => {
    const { resolveSkillScanDirs } = await modulePromise
    const nonGitDir = join(fakeHome, 'notes')
    await mkdir(nonGitDir, { recursive: true })

    // 传入 host homedir 避免 tempRoot 位于宿主 AppData\Local\Temp 下时向上命中真实 ~/.agents/skills
    const dirs = resolveSkillScanDirs({
      cwd: nonGitDir,
      agentDir,
      extraSkillDirs: [],
      bundledSkillDirs: [bundledDir],
      homeDirs: [fakeHome, homedir()]
    })

    expect(dirs).toEqual([resolve(join(agentDir, 'skills')), resolve(bundledDir)])
    expect(dirs).not.toContain(resolve(homeAgentsSkillsDir))
  })

  it('includes home ~/.agents/skills when explicitly added to extraSkillDirs', async () => {
    const { resolveSkillScanDirs } = await modulePromise
    const dirs = resolveSkillScanDirs({
      cwd: nestedDir,
      agentDir,
      extraSkillDirs: [homeAgentsSkillsDir],
      bundledSkillDirs: [bundledDir],
      homeDirs: [fakeHome, homedir()]
    })

    expect(dirs).toEqual([
      resolve(join(agentDir, 'skills')),
      resolve(homeAgentsSkillsDir),
      resolve(join(nestedDir, '.pi', 'skills')),
      resolve(join(workspaceDir, '.agents', 'skills')),
      resolve(bundledDir)
    ])
  })

  it('preserves strict precedence order, git boundary, and path deduplication', async () => {
    const { resolveSkillScanDirs } = await modulePromise
    const outsideAgentsSkills = join(fakeHome, 'projects', '.agents', 'skills')
    await mkdir(outsideAgentsSkills, { recursive: true })

    const dupExtra = process.platform === 'win32' ? extraDir.toUpperCase() : extraDir
    const missingDir = join(tempRoot, 'does-not-exist')

    const dirs = resolveSkillScanDirs({
      cwd: nestedDir,
      agentDir,
      extraSkillDirs: [extraDir, dupExtra, missingDir, '   '],
      bundledSkillDirs: [bundledDir, join(agentDir, 'skills')],
      homeDirs: [fakeHome, homedir()]
    })

    expect(dirs).toEqual([
      resolve(join(agentDir, 'skills')),
      resolve(extraDir),
      resolve(join(nestedDir, '.pi', 'skills')),
      resolve(join(workspaceDir, '.agents', 'skills')),
      resolve(bundledDir)
    ])
    expect(dirs).not.toContain(resolve(outsideAgentsSkills))
  })
})

describe('AgentResourceLoader integration', () => {
  let tempRoot: string
  let fakeHome: string
  let origHome: string | undefined
  let origUserProfile: string | undefined

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'multideck-loader-skills-'))
    fakeHome = join(tempRoot, 'home')
    // 在 tempRoot 放 .git 截断向宿主 Temp 祖先目录的遍历，同时保留 fakeHome/.agents/skills 在遍历路径上
    await mkdir(join(tempRoot, '.git'), { recursive: true })
    origHome = process.env.HOME
    origUserProfile = process.env.USERPROFILE
    process.env.HOME = fakeHome
    if (process.platform === 'win32') process.env.USERPROFILE = fakeHome
  })

  afterEach(async () => {
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    if (origUserProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = origUserProfile
    await rm(tempRoot, { recursive: true, force: true })
  })

  it('ignores unchecked ~/.agents/skills and avoids shadowing bundled skills', async () => {
    const { AgentResourceLoader } = await modulePromise
    const agentDir = join(fakeHome, 'AppData', 'Roaming', 'multideck', 'agent')
    const homeAgentsSkills = join(fakeHome, '.agents', 'skills')
    const bundledDir = join(tempRoot, 'bundled')
    const extraDir = join(tempRoot, 'extra')

    await createSkill(join(agentDir, 'skills'), 'default-skill', 'from agent dir')
    await createSkill(homeAgentsSkills, 'cua-driver', 'global agents only')
    await createSkill(homeAgentsSkills, 'shared-skill', 'from agents dir')
    await createSkill(bundledDir, 'shared-skill', 'from bundled dir')
    await createSkill(extraDir, 'extra-skill', 'from extra dir')

    const uncheckedLoader = new AgentResourceLoader({
      cwd: agentDir,
      agentDir,
      extraSkillDirs: [extraDir],
      bundledSkillDirs: [bundledDir]
    })
    await uncheckedLoader.reload()

    const uncheckedSkills = uncheckedLoader.getSkills().skills
    expect(uncheckedSkills.map((s) => s.name).sort()).toEqual([
      'default-skill',
      'extra-skill',
      'shared-skill'
    ])
    expect(uncheckedSkills.find((s) => s.name === 'shared-skill')?.description).toBe(
      'from bundled dir'
    )

    const checkedLoader = new AgentResourceLoader({
      cwd: agentDir,
      agentDir,
      extraSkillDirs: [extraDir, homeAgentsSkills],
      bundledSkillDirs: [bundledDir]
    })
    await checkedLoader.reload()

    const checkedSkills = checkedLoader.getSkills().skills
    expect(checkedSkills.map((s) => s.name).sort()).toEqual([
      'cua-driver',
      'default-skill',
      'extra-skill',
      'shared-skill'
    ])
    expect(checkedSkills.find((s) => s.name === 'shared-skill')?.description).toBe(
      'from agents dir'
    )
  })
})
