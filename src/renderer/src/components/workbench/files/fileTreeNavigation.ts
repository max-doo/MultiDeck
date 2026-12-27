import type { WorkbenchFileNode } from '../../../../../shared/types/workbench'

export interface StickyTrackableRow {
  kind: 'node' | 'inlineCreate' | 'loading' | 'truncated' | 'empty'
  node?: WorkbenchFileNode
  level: number
  isExpanded?: boolean
  ancestorPaths: readonly string[]
  ancestorRowIndices: readonly number[]
  subtreeLastIdx: number
}

export interface RowGeometry {
  offsetTop: number
  offsetHeight: number
}

export interface StickyFolderItem {
  rowIndex: number
  node: WorkbenchFileNode
  level: number
  ancestorPaths: readonly string[]
  top: number
  height: number
}

function findRowIndexAtY(
  count: number,
  getGeometry: (index: number) => RowGeometry | null,
  y: number
): number {
  let lo = 0
  let hi = count - 1
  let result = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const geom = getGeometry(mid)
    if (!geom) return -1
    if (geom.offsetTop <= y) {
      result = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return result
}

/**
 * 计算当前 scrollTop 顶部需要吸顶展示的祖先目录栈（含滑出时的平滑上推偏移）。
 */
export function computeStickyFolders(
  rows: readonly StickyTrackableRow[],
  getGeometry: (index: number) => RowGeometry | null,
  scrollTop: number,
  maxSticky = 4
): StickyFolderItem[] {
  if (rows.length === 0 || scrollTop <= 0) return []

  const sticky: StickyFolderItem[] = []
  let stickyHeight = 0

  for (let d = 0; d < maxSticky; d += 1) {
    const pinY = scrollTop + stickyHeight
    const idx = findRowIndexAtY(rows.length, getGeometry, pinY)
    if (idx < 0) break

    const row = rows[idx]
    let folderRowIdx: number | undefined

    if (row.level > d) {
      folderRowIdx = row.ancestorRowIndices[d]
    } else if (
      row.level === d &&
      row.kind === 'node' &&
      row.node?.isDirectory &&
      row.isExpanded
    ) {
      const geom = getGeometry(idx)
      if (!geom || geom.offsetTop >= pinY) break
      folderRowIdx = idx
    } else {
      break
    }

    if (folderRowIdx === undefined) break
    const folderRow = rows[folderRowIdx]
    if (!folderRow?.node) break

    const folderGeom = getGeometry(folderRowIdx)
    const lastGeom = getGeometry(folderRow.subtreeLastIdx)
    if (!folderGeom || !lastGeom) break

    const subEndY = lastGeom.offsetTop + lastGeom.offsetHeight
    if (subEndY <= pinY) break

    const pushY = Math.min(0, subEndY - (pinY + folderGeom.offsetHeight))
    sticky.push({
      rowIndex: folderRowIdx,
      node: folderRow.node,
      level: folderRow.level,
      ancestorPaths: folderRow.ancestorPaths,
      top: stickyHeight + pushY,
      height: folderGeom.offsetHeight
    })
    stickyHeight += folderGeom.offsetHeight
    if (pushY < 0) break
  }

  return sticky
}
