import { describe, expect, it } from 'vitest'
import { isPluginManagedSkillRelPath } from './backupService'

describe('backup plugin skill isolation', () => {
  it('matches plugin-managed skills by the first directory below agent/skills', () => {
    expect(isPluginManagedSkillRelPath('data/agent/skills/plugin-feishu/SKILL.md')).toBe(true)
    expect(isPluginManagedSkillRelPath('data/agent/skills/plugin-github/references/auth.md')).toBe(true)
    expect(isPluginManagedSkillRelPath('plugin-feishu/skills/lark-cli/SKILL.md')).toBe(true)
    expect(isPluginManagedSkillRelPath('data/agent/skills/plugin-feishu\\SKILL.md')).toBe(true)
  })

  it('keeps user skills and similarly named non-plugin directories', () => {
    expect(isPluginManagedSkillRelPath('data/agent/skills/docx/SKILL.md')).toBe(false)
    expect(isPluginManagedSkillRelPath('data/agent/skills/my-plugin-docx/SKILL.md')).toBe(false)
    expect(isPluginManagedSkillRelPath('data/agent/skills/plugin-assets/feishu/SKILL.md')).toBe(true)
    expect(isPluginManagedSkillRelPath('data/agent/settings.json')).toBe(false)
  })
})
