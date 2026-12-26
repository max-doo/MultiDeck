import { app, dialog, BrowserWindow } from 'electron'
import type Store from 'electron-store'
import path from 'path'
import {
  realpath,
  stat,
  readFile as fsReadFile,
  writeFile as fsWriteFile,
  mkdir,
  rename
} from 'fs/promises'
import { randomUUID } from 'crypto'
import { type WorkbenchSelectFolderResult } from '../../../shared/types/workbench'
import { invalidateRepoCache } from '../gitService'
import { DEFAULT_GITIGNORE } from '../gitignoreService'
import type { DefaultWorkspaceInfo, WorkbenchWorkspaceSession } from '../../../shared/types/annotations'
import {
  WELCOME_NOTE_FILE_NAME,
  WELCOME_MINDMAP_DIR,
  WELCOME_MINDMAP_FILE_NAME,
  WELCOME_SHOWCASE_IMAGE_NAME,
  WELCOME_SHOWCASE_IMAGE_DATA_URL,
  buildWelcomeNoteContent,
  buildWelcomeMindmapContent as buildWelcomeMindmapContentFromTemplate,
  isLegacyWelcomeNote
} from '../welcomeContent'
import { LEGACY_WORKBENCH_OWNER } from '../../../shared/types/workspaceScope'
import {
  ASSETS_DIR_NAME,
  authorizeWorkspaceRoot,
  deauthorizeWorkspaceRoot,
  directoryWritable,
  isAuthorizedWorkspaceRoot,
  isDirectoryEmpty,
  normalizeWatchKey
} from './workspacePaths'
import { unwatchWorkspace, watchWorkspace } from './workspaceWatcher'
import { clearWorkspaceLinkCache, clearWorkspaceTagCache } from './workspaceIndex'

/**
 * 为新工作区补一份常规 .gitignore。
 * 已存在则完全不动：用户可能已按自己的仓库结构维护过规则。
 */
async function ensureDefaultGitignore(workspaceRoot: string): Promise<void> {
  const target = path.join(workspaceRoot, '.gitignore')
  try {
    await stat(target)
    return
  } catch {
    // 不存在才创建
  }
  await fsWriteFile(target, DEFAULT_GITIGNORE, 'utf-8')
}

// 多工作区注册池（引用计数）：owners 由前端按 paneId 登记，旧三栏归入
// LEGACY_WORKBENCH_OWNER；计数归零才回收（unwatch/缓存/noteManager/授权）。
// owner 按 IPC webContents 记账，渲染进程销毁时兜底清理。

export interface WorkspaceRegistration {
  root: string
  owners: Set<string>
  lastActiveAt: number
}

const workspaceRegistrations = new Map<string, WorkspaceRegistration>()
/** ownerId -> 归属的 webContentsId；销毁时按进程兜底清理。 */
const ownerWebContentsMap = new Map<string, number>()

type WorkspaceTeardownHook = (workspaceRoot: string) => void
const workspaceTeardownHooks: WorkspaceTeardownHook[] = []

/** 注册工作区回收钩子（如 noteManager.releaseWorkspace）；由 ipcHandlers 注入，避免循环依赖。 */
export function registerWorkspaceTeardownHook(hook: WorkspaceTeardownHook): void {
  workspaceTeardownHooks.push(hook)
}

function registrationKey(workspaceRoot: string): string {
  return normalizeWatchKey(workspaceRoot)
}

export function getWorkspaceRegistration(workspaceRoot: string): WorkspaceRegistration | undefined {
  return workspaceRegistrations.get(registrationKey(workspaceRoot))
}

export function isWorkspaceRegistered(workspaceRoot: string): boolean {
  const registration = workspaceRegistrations.get(registrationKey(workspaceRoot))
  return Boolean(registration && registration.owners.size > 0)
}

export function listWorkspaceRegistrations(): WorkspaceRegistration[] {
  return [...workspaceRegistrations.values()].filter((registration) => registration.owners.size > 0)
}

/** 最近活跃（按 lastActiveAt）的已注册工作区根，用于下载落盘等"聚焦工作区"推断。 */
export function mostRecentRegisteredWorkspaceRoot(): string | null {
  let best: WorkspaceRegistration | null = null
  for (const registration of workspaceRegistrations.values()) {
    if (registration.owners.size === 0) continue
    if (!best || registration.lastActiveAt > best.lastActiveAt) best = registration
  }
  return best?.root ?? null
}

/**
 * 工作区根完全回收：引用计数归零后调用。
 * 执行顺序保持与旧"关闭上一个工作区"一致，并追加解除协议授权。
 */
function teardownWorkspaceRegistration(registration: WorkspaceRegistration): void {
  unwatchWorkspace(registration.root)
  invalidateRepoCache(registration.root)
  clearWorkspaceTagCache(registration.root)
  clearWorkspaceLinkCache(registration.root)
  for (const hook of workspaceTeardownHooks) {
    try {
      hook(registration.root)
    } catch {
      // 单个 hook 失败不阻塞其余回收
    }
  }
  // 默认知识库（全局导图库宿主）的授权由 noteManager 常驻持有，
  // 注册池回收不能注销——否则默认库的文档生成/落盘在最后一个 owner 释放后全部失效。
  if (path.resolve(registration.root) !== path.resolve(canonicalDefaultWorkspacePath())) {
    deauthorizeWorkspaceRoot(registration.root)
  }
  workspaceRegistrations.delete(registrationKey(registration.root))
}

export interface ActivateWorkspaceOwnerResult {
  workspaceRoot: string
  owners: string[]
}

/**
 * 登记一个 owner 对工作区根的引用。首次引用负责授权 + watcher 建立；
 * 幂等（同一 owner 重复登记无副作用，仅刷新活跃时间）。
 */
export async function activateWorkspaceOwner(
  workspaceRoot: string,
  ownerId: string,
  webContentsId?: number
): Promise<ActivateWorkspaceOwnerResult> {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') throw new Error('非法的工作区根路径')
  if (!ownerId || typeof ownerId !== 'string') throw new Error('非法的 ownerId')
  const resolved = path.resolve(workspaceRoot)
  const info = await stat(resolved)
  if (!info.isDirectory()) throw new Error('工作区路径不是文件夹')
  if (!(await directoryWritable(resolved))) throw new Error('工作区不可写')

  const key = registrationKey(resolved)
  let registration = workspaceRegistrations.get(key)
  if (!registration) {
    registration = { root: resolved, owners: new Set(), lastActiveAt: 0 }
    workspaceRegistrations.set(key, registration)
  }
  registration.owners.add(ownerId)
  registration.lastActiveAt = Date.now()
  if (typeof webContentsId === 'number') ownerWebContentsMap.set(ownerId, webContentsId)

  authorizeWorkspaceRoot(resolved)
  invalidateRepoCache(resolved)
  watchWorkspace(resolved)
  return { workspaceRoot: resolved, owners: [...registration.owners] }
}

/** 仅刷新 owner 活跃时间（下载落盘的"聚焦/最近活跃"路由用）。 */
export function touchWorkspaceOwner(workspaceRoot: string, ownerId?: string): void {
  if (!workspaceRoot) return
  const registration = workspaceRegistrations.get(registrationKey(workspaceRoot))
  if (!registration) return
  if (!ownerId || registration.owners.has(ownerId)) {
    registration.lastActiveAt = Date.now()
  }
}

export interface ReleaseWorkspaceOwnerResult {
  workspaceRoot: string
  released: boolean
  owners: string[]
}

/**
 * 注销一个 owner 的引用；计数归零时执行完整回收。
 * 幂等：owner 不存在或根未注册时按未释放返回，不抛错（供销毁兜底使用）。
 */
export function releaseWorkspaceOwner(workspaceRoot: string, ownerId: string): ReleaseWorkspaceOwnerResult {
  const resolved = path.resolve(workspaceRoot)
  const registration = workspaceRegistrations.get(registrationKey(resolved))
  if (!registration || !registration.owners.has(ownerId)) {
    return { workspaceRoot: resolved, released: false, owners: registration ? [...registration.owners] : [] }
  }
  registration.owners.delete(ownerId)
  ownerWebContentsMap.delete(ownerId)
  if (registration.owners.size > 0) {
    return { workspaceRoot: resolved, released: false, owners: [...registration.owners] }
  }
  teardownWorkspaceRegistration(registration)
  return { workspaceRoot: resolved, released: true, owners: [] }
}

/** 释放某个 owner 名下所有工作区引用（webContents 销毁兜底）。返回实际发生完整回收的根。 */
export function releaseAllWorkspaceOwners(ownerId: string): string[] {
  const tornDown: string[] = []
  for (const registration of [...workspaceRegistrations.values()]) {
    if (!registration.owners.has(ownerId)) continue
    const result = releaseWorkspaceOwner(registration.root, ownerId)
    if (result.released) tornDown.push(registration.root)
  }
  ownerWebContentsMap.delete(ownerId)
  return tornDown
}

/** 渲染进程销毁兜底：清理其名下全部 owner 的工作区引用。 */
export function releaseWorkspaceOwnersForWebContents(webContentsId: number): void {
  const owners = [...ownerWebContentsMap.entries()]
    .filter(([, wcId]) => wcId === webContentsId)
    .map(([owner]) => owner)
  for (const ownerId of owners) {
    releaseAllWorkspaceOwners(ownerId)
  }
}

/** 查询某 owner 当前持有的根（legacy owner 单一持有语义的实现基础）。 */
export function workspaceRootsOfOwner(ownerId: string): string[] {
  const roots: string[] = []
  for (const registration of workspaceRegistrations.values()) {
    if (registration.owners.has(ownerId)) roots.push(registration.root)
  }
  return roots
}

/** 主动解除某 owner 对某根的引用但不触发归零检查之外的额外逻辑——internal use only. */
function releaseOwnerFromAllRoots(ownerId: string, exceptRoot?: string): void {
  for (const registration of [...workspaceRegistrations.values()]) {
    if (!registration.owners.has(ownerId)) continue
    if (exceptRoot && registrationKey(registration.root) === registrationKey(exceptRoot)) continue
    releaseWorkspaceOwner(registration.root, ownerId)
  }
}

export function legacyReleaseOtherRoots(ownerId: string, keepRoot: string): void {
  releaseOwnerFromAllRoots(ownerId, keepRoot)
}

export async function selectFolder(browserWindow?: BrowserWindow | null): Promise<WorkbenchSelectFolderResult | null> {
  const win = browserWindow || BrowserWindow.getFocusedWindow() || null
  const options: Electron.OpenDialogOptions = {
    title: '选择工作区目录',
    properties: ['openDirectory', 'createDirectory']
  }
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options)

  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null
  }

  const selectedPath = path.resolve(result.filePaths[0])
  // 只给空目录补默认 .gitignore；已有内容的目录可能属于其他项目，不擅自新增文件
  if (await isDirectoryEmpty(selectedPath)) {
    await ensureDefaultGitignore(selectedPath).catch(() => undefined)
  }
  return {
    path: selectedPath,
    name: path.basename(selectedPath)
  }
}

const DEFAULT_WORKSPACE_STORE_KEY = 'workbench_defaultWorkspacePath'
const DEFAULT_WORKSPACE_DIR_NAME = 'MultiDeck Vault'
const RECENT_WORKSPACES_STORE_KEY = 'workbench_recentWorkspaces'
const WORKBENCH_LAST_WORKSPACE_KEY = 'workbench_lastWorkspacePath'
const WORKSPACE_SETTINGS_DIR = '.multideck'
const WORKSPACE_SETTINGS_FILE = 'settings.json'
const DEFAULT_CONVERSATION_DIR = 'conversations'

/**
 * 最近一次激活的工作区根。
 * 注意：这只作为遗留兼容的"最后活跃"提示（下载落盘/捕获文档回落），
 * 不再是全局唯一锁——文件操作校验走 assertWorkspaceAccessible（授权/注册池），
 * 多个工作区可同时保持活跃。
 */
let activeWorkspaceRoot: string | null = null
let activeGeneration = 0
/** 工作区切换串行化：activate/close 都要跨 await 校验再落盘，不能并发交错。 */
let workspaceSwitchChain: Promise<unknown> = Promise.resolve()

function workspaceSwitchQueue<T>(operation: () => Promise<T>): Promise<T> {
  const next = workspaceSwitchChain.then(operation, operation)
  workspaceSwitchChain = next.then(() => undefined, () => undefined)
  return next
}

const rootKey = (workspaceRoot: string): string => {
  const resolved = path.resolve(workspaceRoot)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function samePhysicalPath(a: string, b: string): Promise<boolean> {
  const [realA, realB] = await Promise.all([
    realpath(a).catch(() => path.resolve(a)),
    realpath(b).catch(() => path.resolve(b))
  ])
  return rootKey(realA) === rootKey(realB)
}

export function canonicalDefaultWorkspacePath(): string {
  return path.resolve(app.getPath('documents'), DEFAULT_WORKSPACE_DIR_NAME)
}

export function getActiveWorkspaceRoot(): string | null {
  return activeWorkspaceRoot
}

export function getActiveGeneration(): number {
  return activeGeneration
}

/**
 * 多工作区时代的操作许可校验：目标根必须在注册池中（有 owner 引用）
 * 或已被显式授权（默认库、跨工作区移动/存文档目标等已知工作区）。
 * 取代旧的 assertActiveWorkspace 全局唯一根比较。
 */
export function assertWorkspaceAccessible(workspaceRoot: string): void {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new Error('非法的工作区根路径')
  }
  if (isWorkspaceRegistered(workspaceRoot)) return
  if (isAuthorizedWorkspaceRoot(workspaceRoot)) return
  throw new Error('工作区未激活或不在已知列表中')
}

/** assertWorkspaceAccessible 的布尔版本：捕获落盘等需要自行分流错误的调用方使用。 */
export function isWorkspaceAccessible(workspaceRoot: string): boolean {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return false
  return isWorkspaceRegistered(workspaceRoot) || isAuthorizedWorkspaceRoot(workspaceRoot)
}

export interface WorkspaceSettings {
  conversationDir: string
  warning?: string
}

function normalizeConversationDir(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!trimmed) return DEFAULT_CONVERSATION_DIR
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || path.isAbsolute(trimmed)) return null
  const segments = trimmed.split('/')
  if (segments.some(segment => !segment || segment === '.' || segment === '..')) return null
  // 任何层级的 .multideck/.git 都会把会话文档写进应用内部或版本库元数据，直接拒绝。
  if (segments.some(segment => segment === '.multideck' || segment === '.git')) return null
  return segments.join('/')
}

async function assertConversationDirSafe(workspaceRoot: string, relativeDir: string): Promise<void> {
  const safeRoot = path.resolve(workspaceRoot)
  const target = path.resolve(safeRoot, relativeDir)
  const rootPrefix = rootKey(safeRoot) + path.sep
  if (rootKey(target) !== rootKey(safeRoot) && !rootKey(target).startsWith(rootPrefix)) {
    throw new Error('会话目录必须位于工作区内')
  }
  try {
    const info = await stat(target)
    if (!info.isDirectory()) throw new Error('会话目录必须是文件夹')
    const real = await realpath(target)
    if (rootKey(real) !== rootKey(safeRoot) && !rootKey(real).startsWith(rootPrefix)) {
      throw new Error('会话目录不能通过符号链接逃逸工作区')
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export async function getWorkspaceSettings(workspaceRoot: string): Promise<WorkspaceSettings> {
  const filePath = path.join(workspaceRoot, WORKSPACE_SETTINGS_DIR, WORKSPACE_SETTINGS_FILE)
  let raw: unknown
  try {
    raw = JSON.parse(await fsReadFile(filePath, 'utf-8'))
  } catch {
    return { conversationDir: DEFAULT_CONVERSATION_DIR }
  }
  const value = (raw as { conversationDir?: unknown } | null)?.conversationDir
  const normalized = normalizeConversationDir(value)
  if (!normalized) {
    return {
      conversationDir: DEFAULT_CONVERSATION_DIR,
      warning: '会话目录配置无效，已回落到 conversations/'
    }
  }
  try {
    await assertConversationDirSafe(workspaceRoot, normalized)
    return { conversationDir: normalized }
  } catch {
    return {
      conversationDir: DEFAULT_CONVERSATION_DIR,
      warning: '会话目录不可用，已回落到 conversations/'
    }
  }
}

export async function setWorkspaceSettings(
  workspaceRoot: string,
  settings: { conversationDir?: unknown }
): Promise<WorkspaceSettings> {
  const normalized = normalizeConversationDir(settings.conversationDir)
  if (!normalized) throw new Error('会话目录必须是工作区内相对路径')
  await assertConversationDirSafe(workspaceRoot, normalized)
  const dir = path.join(workspaceRoot, WORKSPACE_SETTINGS_DIR)
  await mkdir(dir, { recursive: true })
  const filePath = path.join(dir, WORKSPACE_SETTINGS_FILE)
  let existing: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(await fsReadFile(filePath, 'utf-8'))
    if (parsed && typeof parsed === 'object') existing = parsed as Record<string, unknown>
  } catch {
    existing = {}
  }
  const next = { ...existing, conversationDir: normalized }
  const temporary = `${filePath}.${randomUUID()}.tmp`
  await fsWriteFile(temporary, JSON.stringify(next, null, 2), 'utf-8')
  await rename(temporary, filePath)
  return { conversationDir: normalized }
}

/**
 * 播种默认工作区的演示内容：示例图片、演示导图与欢迎文档。
 *
 * 图片和导图只在缺失时补写（用户可能已自行替换/编辑）；欢迎文档仅在仍是
 * 旧模板时刷新，已被用户实质修改的正文保持原样。
 */
async function seedDefaultWorkspaceContent(workspaceRoot: string): Promise<void> {
  const assetsDir = path.join(workspaceRoot, ASSETS_DIR_NAME)
  const imagePath = path.join(assetsDir, WELCOME_SHOWCASE_IMAGE_NAME)
  if (!(await pathExists(imagePath))) {
    await mkdir(assetsDir, { recursive: true })
    const base64 = WELCOME_SHOWCASE_IMAGE_DATA_URL.slice(WELCOME_SHOWCASE_IMAGE_DATA_URL.indexOf(',') + 1)
    await fsWriteFile(imagePath, Buffer.from(base64, 'base64'))
  }

  const mindmapPath = path.join(workspaceRoot, WELCOME_MINDMAP_DIR, WELCOME_MINDMAP_FILE_NAME)
  if (!(await pathExists(mindmapPath))) {
    await mkdir(path.dirname(mindmapPath), { recursive: true })
    await fsWriteFile(mindmapPath, buildWelcomeMindmapContentFromTemplate(), 'utf-8')
  }

  const welcomePath = path.join(workspaceRoot, WELCOME_NOTE_FILE_NAME)
  const current = await fsReadFile(welcomePath, 'utf-8').catch(() => null)
  if (current === null || isLegacyWelcomeNote(current)) {
    await fsWriteFile(welcomePath, buildWelcomeNoteContent(), 'utf-8')
  }
}

async function pathExists(target: string): Promise<boolean> {
  return stat(target).then(
    () => true,
    () => false
  )
}

/**
 * 定位（必要时创建）默认工作区。
 * - 已存在时直接返回原路径，不重建、不覆盖用户文件。
 * - 首次创建时写入欢迎笔记、示例图片与演示导图。
 * - 已经初始化过、但目录被删除时不静默重建：会话库不可用必须让调用方明确报错，
 *   否则捕捉和迁移会把数据写进一个用户以为已经删除的新目录。
 */
let confirmedDefaultWorkspacePath: string | null = null

export async function ensureDefaultWorkspace(
  store: Store<Record<string, unknown>>
): Promise<WorkbenchSelectFolderResult> {
  const defaultPath = canonicalDefaultWorkspacePath()
  const stored = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  if (confirmedDefaultWorkspacePath === defaultPath && stored === defaultPath) {
    const alive = await stat(defaultPath).then(
      info => info.isDirectory(),
      () => false
    )
    if (alive) {
      authorizeWorkspaceRoot(defaultPath)
      await seedDefaultWorkspaceContent(defaultPath)
      return { path: defaultPath, name: path.basename(defaultPath) }
    }
    confirmedDefaultWorkspacePath = null
    throw new Error('CONVERSATION_LIBRARY_UNAVAILABLE')
  }

  let initialized = typeof stored === 'string' && stored.length > 0
  if (typeof stored === 'string' && stored.length > 0 && !(await samePhysicalPath(stored, defaultPath))) {
    // 旧缓存只清理键，绝不删除旧目录内容。
    store.delete(DEFAULT_WORKSPACE_STORE_KEY)
    initialized = false
  }

  const existed = await stat(defaultPath).then(
    info => info.isDirectory(),
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    }
  )
  if (!existed) {
    if (initialized) throw new Error('CONVERSATION_LIBRARY_UNAVAILABLE')
    await mkdir(defaultPath, { recursive: true })
  }

  await seedDefaultWorkspaceContent(defaultPath)
  await ensureDefaultGitignore(defaultPath).catch(() => undefined)

  if (stored !== defaultPath) {
    store.set(DEFAULT_WORKSPACE_STORE_KEY, defaultPath)
  }
  confirmedDefaultWorkspacePath = defaultPath
  authorizeWorkspaceRoot(defaultPath)
  return { path: defaultPath, name: path.basename(defaultPath) }
}

export async function getDefaultWorkspaceInfo(
  store: Store<Record<string, unknown>>
): Promise<DefaultWorkspaceInfo> {
  const stored = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  const legacyPath = typeof stored === 'string' && stored.length > 0 && !(await samePhysicalPath(stored, canonicalDefaultWorkspacePath()))
    ? stored
    : undefined
  const workspace = await ensureDefaultWorkspace(store)
  return {
    path: workspace.path,
    writable: await directoryWritable(workspace.path),
    legacyPath
  }
}

export async function activateWorkspace(
  store: Store<Record<string, unknown>>,
  workspaceRoot: string
): Promise<WorkbenchWorkspaceSession> {
  return workspaceSwitchQueue(async () => {
    const resolved = path.resolve(workspaceRoot)
    // 旧三栏工作台等价语义：legacy owner 单一持有，激活新根时释放其对旧根的引用；
    // 新根先注册成功再释放旧根，避免同根重激活时先死后生。
    // 其他 owner（自由工作台各面板）的引用不受影响——多工作区并存。
    await activateWorkspaceOwner(resolved, LEGACY_WORKBENCH_OWNER)
    if (activeWorkspaceRoot && rootKey(activeWorkspaceRoot) !== rootKey(resolved)) {
      releaseWorkspaceOwner(activeWorkspaceRoot, LEGACY_WORKBENCH_OWNER)
    }
    // 防御性清扫：无论新旧根是否相同，保证 legacy owner 同一时刻只持有一个根。
    legacyReleaseOtherRoots(LEGACY_WORKBENCH_OWNER, resolved)
    activeWorkspaceRoot = resolved
    activeGeneration += 1
    store.set(WORKBENCH_LAST_WORKSPACE_KEY, resolved)
    return { activeWorkspaceRoot: resolved, generation: activeGeneration }
  })
}

export async function closeWorkspace(
  store: Store<Record<string, unknown>>,
  workspaceRoot: string,
  generation: number
): Promise<WorkbenchWorkspaceSession> {
  return workspaceSwitchQueue(async () => {
    if (!activeWorkspaceRoot) throw new Error('当前没有活动工作区')
    if (rootKey(workspaceRoot) !== rootKey(activeWorkspaceRoot)) throw new Error('只能关闭当前活动工作区')
    if (generation !== activeGeneration) throw new Error('工作区已切换，请刷新后重试')
    const defaultWorkspace = await ensureDefaultWorkspace(store)
    // await 期间可能已经有别的切换完成；落盘前再确认一次目标仍是同一个 root。
    if (!activeWorkspaceRoot || rootKey(workspaceRoot) !== rootKey(activeWorkspaceRoot) || generation !== activeGeneration) {
      throw new Error('工作区已切换，请刷新后重试')
    }
    if (rootKey(activeWorkspaceRoot) === rootKey(defaultWorkspace.path)) throw new Error('默认工作区不可关闭')
    if (!(await directoryWritable(defaultWorkspace.path))) throw new Error('默认工作区不可写，暂时无法关闭')
    const closingRoot = activeWorkspaceRoot
    // 释放 legacy owner 对关闭根的引用（归零才回收；自由工作台面板持有时资源保留），
    // 并激活默认工作区维持旧"关闭即回落默认库"语义。
    releaseWorkspaceOwner(closingRoot, LEGACY_WORKBENCH_OWNER)
    await activateWorkspaceOwner(defaultWorkspace.path, LEGACY_WORKBENCH_OWNER)
    activeWorkspaceRoot = defaultWorkspace.path
    activeGeneration += 1
    store.set(WORKBENCH_LAST_WORKSPACE_KEY, defaultWorkspace.path)
    return { activeWorkspaceRoot: defaultWorkspace.path, generation: activeGeneration }
  })
}

export function readLastWorkspacePath(store: Store<Record<string, unknown>>): string | null {
  const value = store.get(WORKBENCH_LAST_WORKSPACE_KEY)
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * 用户已知的全部工作区根：默认库 + 最近工作区 + 当前打开的工作区。
 * 只读枚举，不创建目录、不触发 ensureDefaultWorkspace。
 */
export function listKnownWorkspaceRoots(store: Store<Record<string, unknown>>): string[] {
  const roots: string[] = []
  const push = (value: unknown): void => {
    if (typeof value !== 'string' || !value.length) return
    const resolved = path.resolve(value)
    if (!roots.some(root => rootKey(root) === rootKey(resolved))) roots.push(resolved)
  }
  const storedDefault = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  push(typeof storedDefault === 'string' && storedDefault.length ? storedDefault : canonicalDefaultWorkspacePath())
  const recents = store.get(RECENT_WORKSPACES_STORE_KEY)
  if (Array.isArray(recents)) recents.forEach(push)
  push(activeWorkspaceRoot)
  return roots
}

/**
 * 只读推导默认库路径：与 listKnownWorkspaceRoots 的首位口径一致，
 * 不触发 ensureDefaultWorkspace（不会在查询时创建默认库目录）。
 */
export function peekDefaultWorkspacePath(store: Store<Record<string, unknown>>): string {
  const storedDefault = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  if (typeof storedDefault === 'string' && storedDefault.length) return path.resolve(storedDefault)
  return canonicalDefaultWorkspacePath()
}

/**
 * 判断目标根是否属于用户已知工作区：默认库或历史工作区列表。
 * 跨工作区写入只面向用户主动选择/使用过的目录，避免任意路径被当作移动目标。
 */
export async function isKnownWorkspaceRoot(
  store: Store<Record<string, unknown>>,
  targetRoot: string
): Promise<boolean> {
  if (!targetRoot || typeof targetRoot !== 'string') return false
  const resolved = path.resolve(targetRoot)
  const key = normalizeWatchKey(resolved)
  // 只做路径比对：这里不能触发 ensureDefaultWorkspace，否则一次移动会创建默认库与欢迎笔记。
  const storedDefault = store.get(DEFAULT_WORKSPACE_STORE_KEY)
  if (typeof storedDefault === 'string' && storedDefault.length > 0 &&
    normalizeWatchKey(path.resolve(storedDefault)) === key) return true
  if (normalizeWatchKey(canonicalDefaultWorkspacePath()) === key) return true
  const recents = store.get(RECENT_WORKSPACES_STORE_KEY)
  if (!Array.isArray(recents)) return false
  return recents.some(item =>
    typeof item === 'string' && item.length > 0 && normalizeWatchKey(path.resolve(item)) === key)
}
