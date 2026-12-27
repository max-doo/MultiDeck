/**
 * HTML 块与行内 HTML 内链接的统一打开路由。
 * 口径与 `plugins/linkInteractions.tsx` 的 `openHref` 一致：
 * - 本地相对路径文件链接 → 工作台 `openFile`
 * - `http:` / `https:` → 优先应用内浏览器路由（动态 import 避免 Node 单测引入 store 副作用），回退系统浏览器
 * - `mailto:` → 系统默认邮件客户端
 * - 其余协议或页内 `#` 锚点安全忽略
 */
import type { WorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { isWorkbenchLocalFileLink, resolveWorkbenchLocalFileLink } from '../../workbenchLinks'
import { isSafeHtmlUrl } from './htmlBlockUtils'

export function openWorkbenchHtmlHref(href: string, wbStoreApi: WorkbenchPaneStoreApi): void {
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('#')) return
  if (!isSafeHtmlUrl(trimmed, 'href')) return

  if (isWorkbenchLocalFileLink(trimmed)) {
    const state = wbStoreApi.getState()
    const localTarget = resolveWorkbenchLocalFileLink(trimmed, state.activeFilePath)
    if (localTarget) {
      void state.openFile(localTarget, { keepActiveOnMissing: true })
    }
    return
  }

  try {
    const url = new URL(trimmed, window.location.href)
    if (url.protocol === 'mailto:') {
      void window.api.openExternal(url.href).catch(() => {
        // ignore
      })
      return
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return
    void import('../../../../utils/browserOpenRouting')
      .then(({ openUrlInAppBrowser }) => {
        if (openUrlInAppBrowser(url.href, false).ok) return
        return window.api.openExternal(url.href).catch(() => {
          window.open(url.href, '_blank', 'noopener')
        })
      })
      .catch(() => {
        void window.api.openExternal(url.href).catch(() => {
          window.open(url.href, '_blank', 'noopener')
        })
      })
  } catch {
    // 无效 URL 安全忽略，不触发页面内导航
  }
}
