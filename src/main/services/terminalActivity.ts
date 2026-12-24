import type { TerminalProcessNode, TerminalShellId } from '../../shared/types/terminal'

export interface ProcessTableRow {
  pid: number
  ppid: number
  name: string
  commandLine: string
}

export interface TerminalSessionSnapshot {
  id: string
  pid: number
  shell: TerminalShellId | null
  executable: string
}

export type TerminalActivityInspection =
  | {
      ok: true
      totalCount: number
      activeCount: number
      activeProcessNames: string[]
    }
  | {
      ok: false
      totalCount: number
    }

const DEFAULT_PER_SESSION_CAP = 20
const MAX_DISPLAY_PROCESS_NAMES = 3

/**
 * 内存建树：ppid → children 索引后按会话 BFS 收集子孙（排除 shell 自身）。
 * 深度不限，seen 防环路与自引用，单会话上限 perSessionCap。
 */
export function buildDescendantProcessTrees(
  table: readonly ProcessTableRow[],
  roots: ReadonlyArray<{ sessionId: string; pid: number }>,
  perSessionCap = DEFAULT_PER_SESSION_CAP
): Record<string, TerminalProcessNode[]> {
  const result: Record<string, TerminalProcessNode[]> = {}
  for (const { sessionId } of roots) {
    result[sessionId] = []
  }
  if (roots.length === 0 || table.length === 0) return result

  const childrenByPpid = new Map<number, TerminalProcessNode[]>()
  for (const proc of table) {
    if (proc.ppid <= 0) continue
    const node: TerminalProcessNode = { pid: proc.pid, name: proc.name, commandLine: proc.commandLine }
    const list = childrenByPpid.get(proc.ppid)
    if (list) list.push(node)
    else childrenByPpid.set(proc.ppid, [node])
  }

  for (const { sessionId, pid } of roots) {
    const collected: TerminalProcessNode[] = []
    const queue = [...(childrenByPpid.get(pid) ?? [])]
    const seen = new Set<number>([pid])
    while (queue.length > 0 && collected.length < perSessionCap) {
      const node = queue.shift() as TerminalProcessNode
      if (seen.has(node.pid)) continue
      seen.add(node.pid)
      collected.push(node)
      for (const child of childrenByPpid.get(node.pid) ?? []) {
        if (!seen.has(child.pid)) queue.push(child)
      }
    }
    result[sessionId] = collected
  }
  return result
}

/**
 * 仅保留纯进程文件名（basename），剥离路径与 POSIX 登录 shell 前导 `-`。
 */
export function sanitizeProcessName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const segments = trimmed.split(/[\\/]/).filter((part) => part.length > 0)
  const base = (segments.length > 0 ? segments[segments.length - 1] : '').replace(/^-+/, '').trim()
  return base
}

/**
 * 检测终端会话活跃态：
 * - 自定义直启程序（shell === null）自身即运行任务，直接计入活跃；
 * - 标准 shell 存在且进程表查询失败（table === null）时返回 ok: false（fail-closed）；
 * - 空闲标准 shell（无子孙进程）不计入活跃。
 */
export function inspectTerminalActivity(
  sessions: readonly TerminalSessionSnapshot[],
  table: readonly ProcessTableRow[] | null
): TerminalActivityInspection {
  if (sessions.length === 0) {
    return {
      ok: true,
      totalCount: 0,
      activeCount: 0,
      activeProcessNames: []
    }
  }

  const customSessions = sessions.filter((s) => s.shell === null)
  const shellSessions = sessions.filter((s) => s.shell !== null)

  if (shellSessions.length > 0 && table === null) {
    return {
      ok: false,
      totalCount: sessions.length
    }
  }

  let activeCount = 0
  const activeProcessNames: string[] = []
  const seenNames = new Set<string>()
  const pushName = (raw: string): void => {
    const clean = sanitizeProcessName(raw)
    if (!clean) return
    const key = clean.toLowerCase()
    if (seenNames.has(key)) return
    seenNames.add(key)
    activeProcessNames.push(clean)
  }

  for (const session of customSessions) {
    activeCount += 1
    pushName(session.executable)
  }

  if (shellSessions.length > 0 && table !== null) {
    const trees = buildDescendantProcessTrees(
      table,
      shellSessions.map((s) => ({ sessionId: s.id, pid: s.pid })),
      DEFAULT_PER_SESSION_CAP
    )
    for (const session of shellSessions) {
      const nodes = trees[session.id] ?? []
      if (nodes.length === 0) continue
      activeCount += 1
      for (const node of nodes) {
        pushName(node.name)
      }
    }
  }

  return {
    ok: true,
    totalCount: sessions.length,
    activeCount,
    activeProcessNames
  }
}

export function formatTerminalUpdateBlocker(inspection: TerminalActivityInspection): string | null {
  if (!inspection.ok) {
    if (inspection.totalCount <= 0) return null
    return `有 ${inspection.totalCount} 个终端状态无法确认，请先处理终端`
  }
  if (inspection.activeCount <= 0) return null
  if (inspection.activeProcessNames.length > 0) {
    const preview = inspection.activeProcessNames.slice(0, MAX_DISPLAY_PROCESS_NAMES).join('、')
    const suffix = inspection.activeProcessNames.length > MAX_DISPLAY_PROCESS_NAMES ? ' 等' : ''
    return `有 ${inspection.activeCount} 个终端正在运行任务（${preview}${suffix}），请先停止后再安装`
  }
  return `有 ${inspection.activeCount} 个终端正在运行任务，请先停止后再安装`
}
