/**
 * 画布内「添加工作区文件」选择弹窗：
 * - 来源工作区可选（当前画布工作区 / 已打开与历史工作区 / 本机任意文件夹），不改动工作台当前工作区；
 * - 弹窗内独立懒加载 readDirectory + 文件名/路径搜索 + 多选文件/文件夹；
 * - 跨工作区文件确认时先复制一份到画布所在目录再插入，保证画布相对路径引用有效。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { WorkbenchFileNode } from '../../../../../shared/types/workbench'
import { isDefaultWorkbenchFolderPath } from '../../../../../shared/utils/workbenchDefaultFolders'
import { useWorkbenchStore } from '../../../store/workbenchStore'
import { sameWorkspacePath } from '../../../store/workbench/workbenchPureHelpers'
import { AppIcon } from '../../icons/AppIcon'
import Modal, { ModalFooter, ModalHeader } from '../../ui/Modal'
import { Button, SearchInput } from '../../ui/FormControls'

export interface CanvasFilePickerModalProps {
  open: boolean
  /** 当前画布所在工作区根路径（画布文件卡片最终归属的工作区） */
  workspaceRoot: string
  /** 当前画布相对路径：避免把当前画布本身作为文件卡片加进去 */
  excludePath?: string
  onClose: () => void
  onConfirm: (nodes: WorkbenchFileNode[]) => void
}

function visibleNodes(nodes: readonly WorkbenchFileNode[]): WorkbenchFileNode[] {
  return nodes.filter((n) => !n.isHiddenItem)
}

function normalizeRoot(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

function isSameRoot(a: string, b: string): boolean {
  return sameWorkspacePath(a, b)
}

function rootName(p: string): string {
  const parts = normalizeRoot(p).split('/')
  return parts[parts.length - 1] || p
}

function joinRootFile(root: string, rel: string): string {
  return `${normalizeRoot(root)}/${rel.replace(/\\/g, '/')}`
}

function pushUniqueRoot(list: string[], candidate: string): string[] {
  if (!candidate || list.some((r) => isSameRoot(r, candidate))) return list
  return [...list, candidate]
}

/** 工作区路径显示名：只取末级目录名，完整路径放 tooltip */
function displayRootName(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean)
  return parts[parts.length - 1] || p
}

export default function CanvasFilePickerModal({
  open,
  workspaceRoot,
  excludePath,
  onClose,
  onConfirm
}: CanvasFilePickerModalProps): JSX.Element {
  const [sourceRoot, setSourceRoot] = useState(workspaceRoot)
  const [customRoots, setCustomRoots] = useState<string[]>([])
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false)
  const sourceMenuRef = useRef<HTMLDivElement | null>(null)
  const defaultWorkspacePath = useWorkbenchStore((s) => s.defaultWorkspacePath)
  const recentWorkspaces = useWorkbenchStore((s) => s.recentWorkspaces)
  const [rootChildren, setRootChildren] = useState<WorkbenchFileNode[]>([])
  const [dirCache, setDirCache] = useState<Record<string, WorkbenchFileNode[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Map<string, WorkbenchFileNode>>(new Map())
  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<WorkbenchFileNode[]>([])
  const [searching, setSearching] = useState(false)
  const [loadingRoot, setLoadingRoot] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ownerIdRef = useRef(`canvas-file-picker-${Math.random().toString(36).slice(2, 10)}`)

  // 每次打开回到画布所在工作区
  useEffect(() => {
    if (!open) return
    setSourceRoot(workspaceRoot)
    setSourceMenuOpen(false)
  }, [open, workspaceRoot])

  // 来源下拉打开期间：Esc 只收起菜单（捕获阶段拦截，避免触发外层 Modal 关闭），点击外部收起
  useEffect(() => {
    if (!sourceMenuOpen) return
    const onKeyDownCapture = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setSourceMenuOpen(false)
      }
    }
    const onMouseDown = (e: MouseEvent): void => {
      if (sourceMenuRef.current && e.target instanceof Node && !sourceMenuRef.current.contains(e.target)) {
        setSourceMenuOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDownCapture, true)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      window.removeEventListener('keydown', onKeyDownCapture, true)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [sourceMenuOpen])

  // 为来源工作区登记临时 owner 引用（获得读取授权），关闭弹窗或切换来源时释放；不改变全局 activeWorkspaceRoot
  useEffect(() => {
    if (!open || !sourceRoot) return
    let disposed = false
    let activated = false
    const releaseOwner = (): void => {
      void window.api.workbench
        .releaseWorkspaceOwner(sourceRoot, ownerIdRef.current)
        .catch(() => undefined)
    }

    setSelected(new Map())
    setExpanded(new Set())
    setDirCache({})
    setRootChildren([])
    setQuery('')
    setSearchResults([])
    setError(null)
    setLoadingRoot(true)

    window.api.workbench
      .activateWorkspaceOwner(sourceRoot, ownerIdRef.current)
      .then((res) => {
        if (!res.success) throw new Error(res.error || '无法访问所选工作区')
        activated = true
        if (disposed) {
          releaseOwner()
          return null
        }
        return window.api.workbench.readDirectory(sourceRoot, '')
      })
      .then((res) => {
        if (disposed || !res) return
        if (res.success && res.data) {
          const children = visibleNodes(res.data.children)
          setRootChildren(children)
          setDirCache({ '': children })
        } else {
          setError(res.error || '读取工作区目录失败')
        }
      })
      .catch((err: unknown) => {
        if (!disposed) setError(err instanceof Error ? err.message : '读取工作区目录失败')
      })
      .finally(() => {
        if (!disposed) setLoadingRoot(false)
      })

    return () => {
      disposed = true
      if (activated) releaseOwner()
    }
  }, [open, sourceRoot])

  useEffect(() => {
    const q = query.trim()
    if (!open || !q || !sourceRoot) {
      setSearchResults([])
      setSearching(false)
      return
    }
    let cancelled = false
    setSearching(true)
    const timer = window.setTimeout(() => {
      window.api.workbench
        .search(sourceRoot, q)
        .then((res) => {
          if (cancelled) return
          if (res.success && res.data) {
            const byPath = new Map<string, WorkbenchFileNode>()
            const rows = [...res.data].sort(
              (a, b) => (b.matchType === 'filename' ? 1 : 0) - (a.matchType === 'filename' ? 1 : 0)
            )
            for (const item of rows) {
              const rel = item.filePath.replace(/\\/g, '/')
              if (byPath.has(rel)) continue
              byPath.set(rel, {
                id: rel,
                name: item.fileName,
                path: rel,
                fullPath: joinRootFile(sourceRoot, rel),
                isDirectory: false
              })
            }
            setSearchResults(Array.from(byPath.values()).slice(0, 150))
          }
          setSearching(false)
        })
        .catch(() => {
          if (!cancelled) setSearching(false)
        })
    }, 200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, query, sourceRoot])

  const isCurrentSource = isSameRoot(sourceRoot, workspaceRoot)
  const isExternalSource = !isCurrentSource
  const currentExcludePath = isCurrentSource ? excludePath : undefined

  // 候选来源与工作区切换菜单同源：预设默认工作区 + 最近工作区 + 画布所在工作区 + 本次手动选过的其他目录
  const sourceOptions = useMemo(() => {
    let list: string[] = []
    if (workspaceRoot) list = pushUniqueRoot(list, workspaceRoot)
    if (defaultWorkspacePath) list = pushUniqueRoot(list, defaultWorkspacePath)
    for (const r of recentWorkspaces) list = pushUniqueRoot(list, r)
    for (const r of customRoots) list = pushUniqueRoot(list, r)
    list = pushUniqueRoot(list, sourceRoot)
    return list
  }, [workspaceRoot, defaultWorkspacePath, recentWorkspaces, customRoots, sourceRoot])

  const handlePickOtherFolder = async (): Promise<void> => {
    setError(null)
    setSourceMenuOpen(false)
    const res = await window.api.workbench.selectFolder().catch(() => null)
    const path = res?.data?.path
    if (!path) return
    setCustomRoots((prev) => pushUniqueRoot(prev, path))
    setSourceRoot(path)
  }

  const loadDir = async (relPath: string): Promise<void> => {
    if (dirCache[relPath] || loadingDirs.has(relPath)) return
    setLoadingDirs((prev) => new Set(prev).add(relPath))
    try {
      const res = await window.api.workbench.readDirectory(sourceRoot, relPath)
      if (res.success && res.data) {
        const children = visibleNodes(res.data.children)
        setDirCache((prev) => ({ ...prev, [relPath]: children }))
      }
    } catch {
      // 单层读取失败保持未展开子项，主区域错误提示由初始加载负责
    } finally {
      setLoadingDirs((prev) => {
        const next = new Set(prev)
        next.delete(relPath)
        return next
      })
    }
  }

  const toggleExpand = (node: WorkbenchFileNode): void => {
    const willExpand = !expanded.has(node.path)
    setExpanded((prev) => {
      const next = new Set(prev)
      if (willExpand) next.add(node.path)
      else next.delete(node.path)
      return next
    })
    if (willExpand) void loadDir(node.path)
  }

  const toggleSelect = (node: WorkbenchFileNode): void => {
    if (!node.isDirectory && node.path.replace(/\\/g, '/') === currentExcludePath) return
    setSelected((prev) => {
      const next = new Map(prev)
      if (next.has(node.path)) next.delete(node.path)
      else next.set(node.path, node)
      return next
    })
  }

  const handleConfirm = async (): Promise<void> => {
    if (selected.size === 0 || confirming) return
    setConfirming(true)
    setError(null)
    try {
      const chosen = Array.from(selected.values())
      const folderPaths = chosen
        .filter((n) => n.isDirectory)
        .map((n) => n.path.replace(/\\/g, '/'))
      // 已选中父文件夹时跳过其子文件，避免重复落卡/重复导入
      const topLevel = chosen.filter((node) => {
        const rel = node.path.replace(/\\/g, '/')
        return node.isDirectory || !folderPaths.some((dir) => rel.startsWith(`${dir}/`))
      })

      if (!isExternalSource) {
        const resolved: WorkbenchFileNode[] = []
        for (const node of topLevel) {
          if (node.isDirectory) {
            const res = await window.api.workbench.readDirectory(sourceRoot, node.path)
            if (!res.success || !res.data) throw new Error(res.error || `读取文件夹 ${node.name} 失败`)
            resolved.push({ ...node, children: visibleNodes(res.data.children) })
          } else {
            resolved.push(node)
          }
        }
        onConfirm(resolved)
        onClose()
        return
      }

      // 跨工作区：画布文件卡片按画布工作区相对路径解析，先复制到画布所在目录再引用副本
      const sourceAbsPaths = topLevel.map((node) =>
        node.fullPath || joinRootFile(sourceRoot, node.path)
      )
      const excludeDir = excludePath?.includes('/')
        ? excludePath.slice(0, excludePath.lastIndexOf('/'))
        : ''
      const targetDir = isDefaultWorkbenchFolderPath(excludeDir) ? '' : excludeDir
      const importRes = await window.api.workbench.importExternalPaths(
        workspaceRoot,
        targetDir,
        sourceAbsPaths
      )
      if (!importRes.success || !importRes.data) {
        throw new Error(importRes.error || '跨工作区复制文件失败')
      }
      const { imported, failed } = importRes.data
      const importedNodes: WorkbenchFileNode[] = []
      for (const rel of imported) {
        const normalizedRel = rel.replace(/\\/g, '/')
        const dirRes = await window.api.workbench.readDirectory(workspaceRoot, normalizedRel).catch(() => null)
        if (dirRes?.success && dirRes.data) {
          importedNodes.push({
            id: normalizedRel,
            name: rootName(normalizedRel),
            path: normalizedRel,
            fullPath: joinRootFile(workspaceRoot, normalizedRel),
            isDirectory: true,
            children: visibleNodes(dirRes.data.children)
          })
        } else {
          importedNodes.push({
            id: normalizedRel,
            name: normalizedRel.split('/').pop() || normalizedRel,
            path: normalizedRel,
            fullPath: joinRootFile(workspaceRoot, normalizedRel),
            isDirectory: false
          })
        }
      }
      if (importedNodes.length === 0 && failed.length > 0) {
        throw new Error(`部分文件未能复制：${failed[0].error || failed[0].path}`)
      }
      if (importedNodes.length > 0) {
        onConfirm(importedNodes)
        onClose()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加文件失败')
    } finally {
      setConfirming(false)
    }
  }

  const renderNodeRow = (node: WorkbenchFileNode, depth: number): ReactNode => {
    const isDir = node.isDirectory
    const rel = node.path.replace(/\\/g, '/')
    const isSelf = !isDir && rel === currentExcludePath
    const isExpanded = expanded.has(node.path)
    const isLoading = loadingDirs.has(node.path)
    const children = dirCache[node.path]

    return (
      <div key={`${depth}:${rel}`}>
        <div
          className={`flex items-center gap-1.5 rounded-lg pr-2 py-1 hover:bg-surface-hover ${
            selected.has(node.path) ? 'bg-primary-fill/10' : ''
          }`}
          style={{ paddingLeft: `${depth * 18 + 6}px` }}
        >
          {isDir ? (
            <button
              type="button"
              onClick={() => toggleExpand(node)}
              className="w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg-primary shrink-0"
              aria-label={isExpanded ? `收起 ${node.name}` : `展开 ${node.name}`}
            >
              <AppIcon
                name={isLoading ? 'progress_activity' : 'chevron_right'}
                size={14}
                className={isLoading ? 'animate-spin' : isExpanded ? 'rotate-90' : ''}
              />
            </button>
          ) : (
            <span className="w-5 shrink-0" />
          )}
          <input
            type="checkbox"
            checked={selected.has(node.path)}
            disabled={isSelf}
            onChange={() => toggleSelect(node)}
            onClick={(e) => e.stopPropagation()}
            className="accent-primary shrink-0"
            aria-label={`选择 ${node.name}`}
          />
          <button
            type="button"
            disabled={isSelf}
            onClick={() => (isDir ? toggleExpand(node) : toggleSelect(node))}
            className="min-w-0 flex-1 flex items-center gap-1.5 text-left py-0.5 disabled:cursor-default"
          >
            <AppIcon
              name={isDir ? (isExpanded ? 'folder_open' : 'folder') : 'description'}
              size={16}
              className={`shrink-0 ${isDir ? 'text-accent-amber' : 'text-fg-muted'}`}
            />
            <span className="truncate text-label text-fg-primary">{node.name}</span>
            {isSelf && <span className="text-tiny text-fg-muted shrink-0">当前画布</span>}
          </button>
        </div>
        {isDir && isExpanded && children && children.map((child) => renderNodeRow(child, depth + 1))}
      </div>
    )
  }

  const searchingMode = Boolean(query.trim())

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      variant="glass"
      closeOnBackdrop={!confirming}
      closeOnEscape={!confirming}
    >
      <ModalHeader
        title="添加工作区文件"
        icon="note_add"
        onClose={onClose}
      />
      <div className="p-3 space-y-2 border-b border-border-subtle shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-caption text-fg-muted shrink-0">来源工作区</span>
          <div ref={sourceMenuRef} className="relative flex-1 min-w-0">
            <button
              type="button"
              disabled={confirming}
              aria-expanded={sourceMenuOpen}
              aria-haspopup="menu"
              onClick={() => setSourceMenuOpen((v) => !v)}
              title={sourceRoot}
              className="w-full h-8 px-2.5 rounded-lg border border-border-subtle bg-surface-subtle hover:bg-surface-hover flex items-center gap-2 text-left text-label text-fg-primary focus:border-primary focus:outline-none"
            >
              <AppIcon
                name={isSameRoot(sourceRoot, defaultWorkspacePath ?? '') ? 'home' : 'folder'}
                size={15}
                className={`shrink-0 ${
                  isSameRoot(sourceRoot, defaultWorkspacePath ?? '') ? 'text-primary' : 'text-accent-amber'
                }`}
              />
              <span className="min-w-0 flex-1 truncate font-medium">{displayRootName(sourceRoot)}</span>
              {isCurrentSource && (
                <span className="shrink-0 rounded-full bg-primary-fill/12 px-1.5 py-0.5 text-tiny text-primary">当前画布</span>
              )}
              <AppIcon name="unfold_more" size={14} className="shrink-0 text-fg-muted" />
            </button>
            {sourceMenuOpen && (
              <div
                role="menu"
                aria-label="选择来源工作区"
                className="absolute left-0 right-0 top-full mt-1.5 z-dropdown bg-surface-solid border border-border-subtle rounded-xl shadow-lg overflow-hidden"
              >
                <div className="max-h-[240px] overflow-y-auto p-1.5 space-y-0.5">
                  {sourceOptions.map((root) => {
                    const isSelected = isSameRoot(root, sourceRoot)
                    const isCanvasRoot = isSameRoot(root, workspaceRoot)
                    const isPreset = Boolean(defaultWorkspacePath && isSameRoot(root, defaultWorkspacePath))
                    return (
                      <button
                        key={root}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setSourceMenuOpen(false)
                          if (!isSelected) setSourceRoot(root)
                        }}
                        title={root}
                        className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                          isSelected ? 'bg-primary-fill/10' : 'hover:bg-surface-hover'
                        }`}
                      >
                        <AppIcon
                          name={isPreset ? 'home' : 'folder'}
                          size={17}
                          className={`shrink-0 ${isPreset ? 'text-primary' : 'text-accent-amber'}`}
                        />
                        <span className="min-w-0 flex-1 truncate text-body font-medium text-fg-primary">
                          {displayRootName(root)}
                        </span>
                        {isPreset && (
                          <span className="shrink-0 rounded-full bg-primary-fill/15 px-1.5 py-0.5 text-tiny font-semibold text-primary">预设</span>
                        )}
                        {isCanvasRoot && !isPreset && (
                          <span className="shrink-0 rounded-full bg-primary-fill/12 px-1.5 py-0.5 text-tiny text-primary">当前画布</span>
                        )}
                        {isSelected && <AppIcon name="check" size={16} className="shrink-0 text-primary" />}
                      </button>
                    )
                  })}
                </div>
                <div className="border-t border-border-subtle p-2">
                  <button
                    type="button"
                    onClick={() => void handlePickOtherFolder()}
                    className="flex w-full h-8 items-center justify-center gap-1.5 rounded-lg bg-primary-fill px-3 text-label font-medium text-on-fill shadow-sm transition-colors hover:bg-primary-fill/90"
                  >
                    <AppIcon name="folder_open" size={15} />
                    <span>打开本地文件夹…</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        <SearchInput value={query} onChange={setQuery} placeholder="搜索所选来源中的文件名或路径…" />
      </div>
      <div className="flex-1 min-h-[320px] max-h-[50vh] overflow-y-auto p-2">
        {error && (
          <div role="alert" className="mx-1 mb-2 px-2.5 py-2 rounded-lg bg-danger/10 text-caption text-danger">
            {error}
          </div>
        )}
        {searchingMode ? (
          searching ? (
            <div className="py-10 text-center text-label text-fg-muted">正在搜索…</div>
          ) : searchResults.length === 0 ? (
            <div className="py-10 text-center text-label text-fg-muted">没有找到匹配的文件</div>
          ) : (
            <div className="space-y-0.5">{searchResults.map((node) => renderNodeRow(node, 0))}</div>
          )
        ) : loadingRoot ? (
          <div className="py-10 text-center text-label text-fg-muted">正在读取目录…</div>
        ) : rootChildren.length === 0 && !error ? (
          <div className="py-10 text-center text-label text-fg-muted">该来源中暂无可添加的文件</div>
        ) : (
          <div className="space-y-0.5">{rootChildren.map((node) => renderNodeRow(node, 0))}</div>
        )}
      </div>
      <ModalFooter className="justify-between py-3">
        <span className="text-caption text-fg-muted">
          {selected.size > 0
            ? `已选择 ${selected.size} 项${isExternalSource ? '（跨工作区复制后插入）' : ''}`
            : '点击左侧勾选框选择多项'}
        </span>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" disabled={confirming} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={selected.size === 0 || confirming}
            onClick={() => void handleConfirm()}
          >
            {confirming ? '正在处理…' : `添加到画布${selected.size > 0 ? ` (${selected.size})` : ''}`}
          </Button>
        </div>
      </ModalFooter>
    </Modal>
  )
}
