import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MindmapLibraryEntry } from '../../../../shared/types/notes'
import type { WorkbenchFileNode } from '../../../../shared/types/workbench'
import { createGraphicTarget, graphicKindOfPath, normalizeGraphicRootCompare, type GraphicTarget } from '../../../../shared/utils/graphicTarget'
import { activateWorkspaceOwnerAdapter, releaseWorkspaceOwnerAdapter } from '../free-workbench/workspaceOwnerAdapter'

export interface GraphicFileListItem {
  target: GraphicTarget
  vaultRoot: string
  vaultName: string
}

function flattenNodes(nodes: WorkbenchFileNode[], root: string, vaultName: string, canvas: GraphicFileListItem[], drawio: GraphicFileListItem[]): void {
  for (const node of nodes) {
    if (node.isDirectory) {
      if (node.children) flattenNodes(node.children, root, vaultName, canvas, drawio)
      continue
    }
    const kind = graphicKindOfPath(node.path)
    if (kind !== 'canvas' && kind !== 'drawio') continue
    const target = createGraphicTarget(root, node.path)
    if (!target) continue
    const item: GraphicFileListItem = { target, vaultRoot: root, vaultName }
    if (kind === 'canvas') canvas.push(item)
    else drawio.push(item)
  }
}

function vaultDisplayName(root: string): string {
  return root.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || root
}

/** 聚合三类图形库数据（导图库 IPC + 候选工作区文件树扫描），跟随 notes/fs 变更自动刷新。 */
export function useGraphicLibraryData(ownerKey: string, vaultCandidates: string[]) {
  const candidatesKey = useMemo(
    () => vaultCandidates.map((root) => normalizeGraphicRootCompare(root)).filter(Boolean).join('|'),
    [vaultCandidates]
  )
  const stableRoots = useMemo(() => {
    const seen = new Set<string>()
    const out: string[] = []
    for (const root of vaultCandidates) {
      const k = normalizeGraphicRootCompare(root)
      if (!root || seen.has(k)) continue
      seen.add(k)
      out.push(root)
    }
    return out
    // candidatesKey 已表达规范化后的集合
  }, [candidatesKey])

  const [globalEntries, setGlobalEntries] = useState<MindmapLibraryEntry[]>([])
  const [vaultGroups, setVaultGroups] = useState<Record<string, MindmapLibraryEntry[]>>({})
  const [defaultVaultRoot, setDefaultVaultRoot] = useState('')
  const [canvasFiles, setCanvasFiles] = useState<GraphicFileListItem[]>([])
  const [drawioFiles, setDrawioFiles] = useState<GraphicFileListItem[]>([])
  const [loading, setLoading] = useState(false)
  const [initialized, setInitialized] = useState(false)
  const seqRef = useRef(0)
  const ownerId = `gfx-lib-${ownerKey}`

  // 扫描根授权引用计数：保证 defaultVaultRoot / 跨工作区 readTree 通过主进程鉴权
  useEffect(() => {
    const roots = [...stableRoots]
    if (defaultVaultRoot && !roots.some((r) => normalizeGraphicRootCompare(r) === normalizeGraphicRootCompare(defaultVaultRoot))) {
      roots.push(defaultVaultRoot)
    }
    void Promise.all(roots.map((root) => activateWorkspaceOwnerAdapter(root, ownerId))).catch(() => {})
    return () => {
      for (const root of roots) void releaseWorkspaceOwnerAdapter(root, ownerId)
    }
  }, [stableRoots, defaultVaultRoot, ownerId])

  const refresh = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true)
    try {
      const roots = [...stableRoots]
      if (defaultVaultRoot && !roots.some((r) => normalizeGraphicRootCompare(r) === normalizeGraphicRootCompare(defaultVaultRoot))) {
        roots.push(defaultVaultRoot)
      }
      await Promise.all(roots.map(root => activateWorkspaceOwnerAdapter(root, ownerId)))
      if (seq !== seqRef.current) return
      const listPromise = window.api.mindmapLibraryList(roots.length ? roots : undefined)
      const treeResults = await Promise.all(
        roots.map(async (root) => {
          try {
            const res = await window.api.workbench.readTree(root)
            return { root, nodes: res.success && res.data ? res.data : [] }
          } catch {
            return { root, nodes: [] }
          }
        })
      )
      const listRes = await listPromise
      if (seq !== seqRef.current) return
      const discoveredDefaultRoot = listRes.success && listRes.data?.defaultVaultRoot ? listRes.data.defaultVaultRoot : ''
      if (listRes.success && listRes.data) {
        setGlobalEntries(listRes.data.global)
        setVaultGroups(listRes.data.vaults)
        if (discoveredDefaultRoot) setDefaultVaultRoot(discoveredDefaultRoot)
      }
      const nextCanvas: GraphicFileListItem[] = []
      const nextDrawio: GraphicFileListItem[] = []
      for (const { root, nodes } of treeResults) {
        flattenNodes(nodes, root, vaultDisplayName(root), nextCanvas, nextDrawio)
      }
      const sortByStem = (a: GraphicFileListItem, b: GraphicFileListItem): number =>
        a.target.relativePath.localeCompare(b.target.relativePath)
      nextCanvas.sort(sortByStem)
      nextDrawio.sort(sortByStem)
      setCanvasFiles(nextCanvas)
      setDrawioFiles(nextDrawio)
      if (roots.length > 0 || !discoveredDefaultRoot) {
        setInitialized(true)
      }
    } catch (error) {
      console.warn('[graphic-library] refresh failed', error)
      if (seq === seqRef.current) setInitialized(true)
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [stableRoots, defaultVaultRoot, ownerId])

  useEffect(() => {
    void refresh()
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = (): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => { timer = null; void refresh() }, 500)
    }
    const offNotes = window.api.onNotesChanged(schedule)
    const offFs = window.api.workbench.onFsChanged(schedule)
    return () => {
      offNotes()
      offFs()
      if (timer) clearTimeout(timer)
      seqRef.current++
    }
  }, [refresh])

  const allMindmaps = useMemo(() => [...globalEntries, ...Object.values(vaultGroups).flat()], [globalEntries, vaultGroups])
  const mindmapEntryByKey = useMemo(() => {
    const map = new Map<string, MindmapLibraryEntry>()
    for (const entry of allMindmaps) {
      const root = entry.location === 'vault' && entry.vaultRoot ? entry.vaultRoot : defaultVaultRoot
      if (!root || !entry.relativePath) continue
      const target = createGraphicTarget(root, entry.relativePath)
      if (target && !map.has(target.key)) map.set(target.key, entry)
    }
    return map
  }, [allMindmaps, defaultVaultRoot])

  return {
    globalEntries,
    vaultGroups,
    defaultVaultRoot,
    allMindmaps,
    mindmapEntryByKey,
    canvasFiles,
    drawioFiles,
    loading,
    initialized,
    refresh
  }
}

export type GraphicLibraryData = ReturnType<typeof useGraphicLibraryData>
