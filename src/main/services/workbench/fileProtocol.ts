import path from 'path'
import { workspaceRootHash } from '../../../shared/utils/workspaceRootHash'
import { listWorkspaceRegistrations } from './workspaceRegistry'
import { assertSafePath, authorizedWorkspaceRootsForProtocol } from './workspacePaths'

export const WORKBENCH_FILE_SCHEME = 'workbench-file'

/**
 * 把 workspace 内的绝对路径转成可加载的 workbench-file:// URL。
 * 约定：workbench-file://local/[<rootHash>/]<encodeURIComponent 的各路径段，正斜杠分隔>
 * 路径放进 pathname 而非 query：HTML 预览中的相对路径资源（./style.css、<script src>）
 * 由 Chromium 按目录层级自然解析到同 workspace 内文件，仍然走白名单校验。
 * 文件属于某个已注册工作区时携带 <rootHash> 作用域段；未注册根回退旧格式（协议层
 * 对旧格式保持遍历授权根的兼容解析）。
 */
export function toWorkbenchFileUrl(absolutePath: string): string {
  const normalized = path.resolve(absolutePath)
  const encoded = normalized
    .split(path.sep)
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  const scopedRoot = findContainingRegisteredRoot(normalized)
  if (scopedRoot) {
    return `${WORKBENCH_FILE_SCHEME}://local/${workspaceRootHash(scopedRoot)}/${encoded}`
  }
  return `${WORKBENCH_FILE_SCHEME}://local/${encoded}`
}

/** 查找包含目标绝对路径的已注册工作区根；多个根嵌套时取最长前缀（最内层）。 */
function findContainingRegisteredRoot(absolutePath: string): string | null {
  const isWin = process.platform === 'win32'
  const targetCmp = isWin ? absolutePath.toLowerCase() : absolutePath
  const sep = path.sep
  let best: string | null = null
  for (const registration of listWorkspaceRegistrations()) {
    if (registration.owners.size === 0) continue
    const rootCmp = isWin ? registration.root.toLowerCase() : registration.root
    const rootPrefix = rootCmp.endsWith(sep) ? rootCmp : rootCmp + sep
    if (targetCmp !== rootCmp && !targetCmp.startsWith(rootPrefix)) continue
    if (!best || registration.root.length > best.length) best = registration.root
  }
  return best
}

/**
 * 解析 workbench-file:// 请求并校验落在已授权工作区根目录内。
 * 命中返回真实绝对路径，否则返回 null。
 * 兼容两类旧格式：
 *  - ?path= query 承载完整绝对路径（早期 PDF 预览）；
 *  - 无 rootHash 段的 pathname（存量 markdown 图片/附件引用全部是旧格式）。
 * 新格式首段为 13 位 rootHash：命中注册池则严格按该根校验，防止父子嵌套
 * 工作区前缀错位与跨区 fetch；首段不是任何已注册根的哈希时整体按旧格式解析。
 */
export async function resolveWorkbenchFileRequest(requestUrl: string): Promise<string | null> {
  try {
    const url = new URL(requestUrl)
    if (url.protocol !== `${WORKBENCH_FILE_SCHEME}:`) return null
    if (url.hostname === 'epub') return null
    const encoded = url.searchParams.get('path')
    // 旧格式：query 承载完整绝对路径；新格式：pathname 各段 encodeURIComponent + 正斜杠。
    // Windows 盘符路径段首字符为 '/'（/D:/...），resolve 前需剥掉；POSIX 保留前导 '/'
    const pathname = decodeURIComponent(url.pathname)

    // 作用域格式：/hhhhhlllll/<segments>（rootHash 8+5 位十六进制）
    const scopedMatch = /^\/([0-9a-f]{13})(\/.*)?$/i.exec(pathname)
    if (scopedMatch && !encoded) {
      const hash = scopedMatch[1].toLowerCase()
      const rest = scopedMatch[2] ?? '/'
      for (const registration of listWorkspaceRegistrations()) {
        if (registration.owners.size === 0) continue
        if (workspaceRootHash(registration.root) !== hash) continue
        const normalizedPath =
          process.platform === 'win32' ? rest.replace(/^\/+(?=[a-zA-Z]:)/, '') : rest
        const targetPath = path.resolve(normalizedPath)
        const rel = path.relative(registration.root, targetPath)
        if (rel.startsWith('..') || path.isAbsolute(rel)) return null
        try {
          return await assertSafePath(registration.root, rel)
        } catch {
          return null
        }
      }
      // 13 位十六进制段但没有命中注册池：可能是已关闭工作区的过期 URL，
      // 也可能是旧格式路径巧合形态；落入旧格式遍历（历史兼容优先）。
    }

    const normalizedPath =
      process.platform === 'win32' ? pathname.replace(/^\/+(?=[a-zA-Z]:)/, '') : pathname
    const targetPath = encoded ? path.resolve(encoded) : path.resolve(normalizedPath)

    const isWin = process.platform === 'win32'
    const targetCmp = isWin ? targetPath.toLowerCase() : targetPath

    for (const root of authorizedWorkspaceRootsForProtocol()) {
      const rootCmp = isWin ? root.toLowerCase() : root
      const sep = path.sep
      const rootPrefix = rootCmp.endsWith(sep) ? rootCmp : rootCmp + sep
      if (targetCmp === rootCmp || targetCmp.startsWith(rootPrefix)) {
        const rel = path.relative(root, targetPath)
        try {
          return await assertSafePath(root, rel)
        } catch {
          return null
        }
      }
    }
    return null
  } catch {
    return null
  }
}
