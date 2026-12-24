import { describe, expect, it } from 'vitest'
import {
  buildDescendantProcessTrees,
  formatTerminalUpdateBlocker,
  inspectTerminalActivity,
  sanitizeProcessName,
  type ProcessTableRow,
  type TerminalSessionSnapshot
} from './terminalActivity'

describe('terminalActivity', () => {
  it('无终端会话时返回空闲且不阻塞', () => {
    const inspection = inspectTerminalActivity([], null)
    expect(inspection).toEqual({
      ok: true,
      totalCount: 0,
      activeCount: 0,
      activeProcessNames: []
    })
    expect(formatTerminalUpdateBlocker(inspection)).toBeNull()
  })

  it('多个空闲标准 shell 不计为活跃且不阻塞更新', () => {
    const sessions: TerminalSessionSnapshot[] = [
      { id: 's1', pid: 100, shell: 'powershell', executable: 'powershell.exe' },
      { id: 's2', pid: 200, shell: 'cmd', executable: 'cmd.exe' },
      { id: 's3', pid: 300, shell: 'pwsh', executable: 'pwsh.exe' },
      { id: 's4', pid: 400, shell: 'zsh', executable: '/bin/zsh' }
    ]
    const table: ProcessTableRow[] = [
      { pid: 100, ppid: 10, name: 'powershell.exe', commandLine: '' },
      { pid: 200, ppid: 10, name: 'cmd.exe', commandLine: '' },
      { pid: 300, ppid: 10, name: 'pwsh.exe', commandLine: '' },
      { pid: 400, ppid: 10, name: '-zsh', commandLine: '-zsh' },
      { pid: 500, ppid: 10, name: 'conhost.exe', commandLine: '' }
    ]
    const inspection = inspectTerminalActivity(sessions, table)
    expect(inspection).toEqual({
      ok: true,
      totalCount: 4,
      activeCount: 0,
      activeProcessNames: []
    })
    expect(formatTerminalUpdateBlocker(inspection)).toBeNull()
  })

  it('混合空闲与运行中 shell 时仅计活跃会话并按 BFS 顺序大小写不敏感去重', () => {
    const sessions: TerminalSessionSnapshot[] = [
      { id: 'idle', pid: 100, shell: 'powershell', executable: 'powershell.exe' },
      { id: 'busy-1', pid: 200, shell: 'powershell', executable: 'powershell.exe' },
      { id: 'busy-2', pid: 300, shell: 'cmd', executable: 'cmd.exe' }
    ]
    const table: ProcessTableRow[] = [
      { pid: 100, ppid: 1, name: 'powershell.exe', commandLine: '' },
      { pid: 200, ppid: 1, name: 'powershell.exe', commandLine: '' },
      { pid: 201, ppid: 200, name: 'pnpm.exe', commandLine: 'pnpm dev' },
      { pid: 202, ppid: 201, name: 'node.exe', commandLine: 'node vite' },
      { pid: 203, ppid: 202, name: 'vite.exe', commandLine: 'vite' },
      { pid: 300, ppid: 1, name: 'cmd.exe', commandLine: '' },
      { pid: 301, ppid: 300, name: 'NODE.EXE', commandLine: 'node script.js' },
      { pid: 302, ppid: 300, name: 'PING.EXE', commandLine: 'ping 127.0.0.1' }
    ]
    const inspection = inspectTerminalActivity(sessions, table)
    expect(inspection).toEqual({
      ok: true,
      totalCount: 3,
      activeCount: 2,
      activeProcessNames: ['pnpm.exe', 'node.exe', 'vite.exe', 'PING.EXE']
    })
    expect(formatTerminalUpdateBlocker(inspection)).toBe(
      '有 2 个终端正在运行任务（pnpm.exe、node.exe、vite.exe 等），请先停止后再安装'
    )
  })

  it('存在环路或自引用 ppid === pid 时 BFS 不死循环', () => {
    const table: ProcessTableRow[] = [
      { pid: 100, ppid: 100, name: 'self.exe', commandLine: '' },
      { pid: 101, ppid: 100, name: 'a.exe', commandLine: '' },
      { pid: 102, ppid: 101, name: 'b.exe', commandLine: '' },
      { pid: 101, ppid: 102, name: 'a.exe', commandLine: '' }
    ]
    const trees = buildDescendantProcessTrees(table, [{ sessionId: 's1', pid: 100 }])
    expect(trees.s1.map((n) => n.pid)).toEqual([101, 102])
  })

  it('自定义直启程序会话无子进程也视为活跃且仅保留 basename', () => {
    const sessions: TerminalSessionSnapshot[] = [
      { id: 'custom-1', pid: 500, shell: null, executable: 'C:\\Tools\\claude.exe' }
    ]
    const inspection = inspectTerminalActivity(sessions, [])
    expect(inspection).toEqual({
      ok: true,
      totalCount: 1,
      activeCount: 1,
      activeProcessNames: ['claude.exe']
    })
    expect(formatTerminalUpdateBlocker(inspection)).toBe(
      '有 1 个终端正在运行任务（claude.exe），请先停止后再安装'
    )
  })

  it('标准 shell 存在且进程表查询失败时 fail-closed 拦截', () => {
    const sessions: TerminalSessionSnapshot[] = [
      { id: 's1', pid: 100, shell: 'powershell', executable: 'powershell.exe' },
      { id: 's2', pid: 200, shell: null, executable: 'C:\\Tools\\claude.exe' }
    ]
    const inspection = inspectTerminalActivity(sessions, null)
    expect(inspection).toEqual({
      ok: false,
      totalCount: 2
    })
    expect(formatTerminalUpdateBlocker(inspection)).toBe(
      '有 2 个终端状态无法确认，请先处理终端'
    )
  })

  it('进程名展示数量控制与空进程名兜底', () => {
    expect(
      formatTerminalUpdateBlocker({
        ok: true,
        totalCount: 3,
        activeCount: 2,
        activeProcessNames: ['a.exe', 'b.exe', 'c.exe']
      })
    ).toBe('有 2 个终端正在运行任务（a.exe、b.exe、c.exe），请先停止后再安装')

    expect(
      formatTerminalUpdateBlocker({
        ok: true,
        totalCount: 4,
        activeCount: 2,
        activeProcessNames: ['a.exe', 'b.exe', 'c.exe', 'd.exe']
      })
    ).toBe('有 2 个终端正在运行任务（a.exe、b.exe、c.exe 等），请先停止后再安装')

    expect(
      formatTerminalUpdateBlocker({
        ok: true,
        totalCount: 1,
        activeCount: 1,
        activeProcessNames: []
      })
    ).toBe('有 1 个终端正在运行任务，请先停止后再安装')

    expect(formatTerminalUpdateBlocker({ ok: false, totalCount: 0 })).toBeNull()
  })

  it('sanitizeProcessName 剥离路径与前导 - 且不包含分隔符', () => {
    expect(sanitizeProcessName('C:\\Tools\\bin\\claude.exe')).toBe('claude.exe')
    expect(sanitizeProcessName('/usr/local/bin/node')).toBe('node')
    expect(sanitizeProcessName('-zsh')).toBe('zsh')
    expect(sanitizeProcessName('  /bin/-bash  ')).toBe('bash')
    expect(sanitizeProcessName('///')).toBe('')
    expect(sanitizeProcessName('   ')).toBe('')
  })
})
