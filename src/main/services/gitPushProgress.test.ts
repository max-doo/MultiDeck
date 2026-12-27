import { describe, expect, it } from 'vitest'
import { createGitPushProgressParser, stripGitPushProgress } from './gitPushProgress'

describe('Git push progress', () => {
  it('parses real carriage-return updates split across chunks; percentages are stage-specific', () => {
    const events: unknown[] = []
    const parse = createGitPushProgressParser(progress => events.push(progress))
    parse('Enumerating objects: 12, done.\r\nCounting objects: 2')
    parse('5% (3/12)\rCounting objects: 25% (3/12)\rCompressing objects: 100% (5/5), done.\n')
    parse('Writing objects: 40% (4/10)\rWriting objects: 100% (10/10), 1 MiB, done.\n')
    parse('remote: Resolving deltas: 100% (2/2), done.\n')
    expect(events).toEqual([
      { stage: 'counting', percent: undefined }, { stage: 'counting', percent: 25 },
      { stage: 'compressing', percent: 100 }, { stage: 'uploading', percent: 40 },
      { stage: 'uploading', percent: 100 }, { stage: 'confirming' },
      { stage: 'remote', percent: 100 }
    ])
  })

  it('retains the actual rejection message after progress lines', () => {
    expect(stripGitPushProgress('Delta compression using up to 16 threads\nWriting objects: 100% (1/1), done.\rTotal 3 (delta 0), reused 0\nremote: Permission denied\nerror: failed to push some refs'))
      .toBe('remote: Permission denied\nerror: failed to push some refs')
  })

  it('ignores arbitrary stderr and invalid percentages rather than forwarding remote text', () => {
    const events: unknown[] = []
    const parse = createGitPushProgressParser(progress => events.push(progress))
    parse('fatal: example error\nremote: arbitrary notice\nWriting objects: 999%\r')
    expect(events).toEqual([])
    parse('Writing objects: 0% (0/2)\rWriting objects: 50% (1/2)\r')
    expect(events).toEqual([{ stage: 'uploading', percent: 0 }, { stage: 'uploading', percent: 50 }])
  })
})
