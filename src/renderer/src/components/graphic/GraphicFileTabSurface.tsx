// 单个图示文件目标（.mindmap.md / .canvas / .drawio）的保活宿主：
// - 每个目标绑定独立的非 legacy workbench store（storeKey = hostKey + target.key）：
//   不劫持 KB 主 store 或其他标签的 activeFilePath，天然支持跨工作区混排；
// - 复用 WorkbenchSurfaceProvider 门控与 WorkbenchFileSurface 分类路由，
//   自动继承写租约只读跟随、自动防抖落盘与快捷键隔离；
// - 调用方以 key={target.key} 挂载本组件，并在关闭前调用 flushGraphicTabStore。

import { useEffect, useMemo, useRef, useState } from 'react'
import type { GraphicTarget } from '../../../../shared/utils/graphicTarget'
import { graphicTargetFileStem } from '../../../../shared/utils/graphicTarget'
import {
  disposeFilePaneStore,
  getOrCreateFilePaneStore,
  getWorkbenchPaneStore,
  useWorkbenchStore
} from '../../store/workbenchStore'
import {
  connectSurfaceStore,
  createSurfaceStoreApi,
  WorkbenchFilePaneProvider,
  WorkbenchSurfaceProvider
} from '../../store/workbenchPaneContext'
import WorkbenchFileSurface from '../workbench/WorkbenchFileSurface'
import { AppIcon } from '../icons/AppIcon'
import { flushGraphicTabStore, graphicTabStoreKey } from './graphicRuntime'

const liveTabMounts = new Map<string, symbol>()

function normalizeRootForCompare(value: string | null | undefined): string {
  return (value || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function GraphicTabBody({ target }: { target: GraphicTarget }): JSX.Element {
  const activeFileReadOnly = useWorkbenchStore((s) => s.activeFileReadOnly)
  const takeoverActiveFileLease = useWorkbenchStore((s) => s.takeoverActiveFileLease)
  const contentRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (contentRef.current) contentRef.current.inert = activeFileReadOnly
  }, [activeFileReadOnly])
  const initialized = useWorkbenchStore((s) => s.isInitialized)

  return (
    <div className="flex-1 min-h-0 h-full flex flex-col">
      {activeFileReadOnly && (
        <div className="px-3 py-1.5 border-b border-warning/30 bg-warning-tint/10 text-caption text-warning flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">其他面板正在编辑「{graphicTargetFileStem(target)}」，此处只读跟随</span>
          <button
            type="button"
            className="px-2 py-0.5 rounded bg-surface-solid text-primary hover:bg-surface-hover shrink-0"
            onClick={() => void takeoverActiveFileLease()}
          >
            接管编辑
          </button>
        </div>
      )}
      <div ref={contentRef} className="flex-1 min-h-0 flex flex-col" data-graphic-ready={initialized ? 'true' : 'false'}>
        <WorkbenchFileSurface isActive keepSaveHandlerActive />
      </div>
    </div>
  )
}

export default function GraphicFileTabSurface({
  hostKey,
  target,
  isActive,
  filePaneId,
  onOpenGraphicTarget
}: {
  hostKey: string
  target: GraphicTarget
  isActive: boolean
  /** 自由工作台传入非空 paneId（画布跨面板投递依赖非空判断）；KB 槽位省略。 */
  filePaneId?: string
  /** 图示宿主新标签打开回调：导图编辑器内生成新图时切到新标签而非劫持当前单文件 store。 */
  onOpenGraphicTarget?: (target: GraphicTarget) => void
}): JSX.Element {
  const storeKey = graphicTabStoreKey(hostKey, target.key)
  const storeApi = useMemo(() => getOrCreateFilePaneStore(storeKey), [storeKey])
  const surfaceApi = useMemo(() => createSurfaceStoreApi(storeApi, target.relativePath), [storeApi, target.relativePath])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [errorText, setErrorText] = useState('')

  useEffect(() => connectSurfaceStore(surfaceApi), [surfaceApi])

  useEffect(() => {
    let alive = true
    setStatus('loading')
    setErrorText('')
    void (async () => {
      const state = storeApi.getState()
      if (!state.isInitialized) {
        await state.initPaneWorkbench({ workspacePath: target.rootPath })
      } else if (normalizeRootForCompare(state.workspacePath) !== normalizeRootForCompare(target.rootPath)) {
        await state.setWorkspaceFolder(target.rootPath)
      }
      if (!alive) return
      const afterInit = storeApi.getState()
      if (normalizeRootForCompare(afterInit.workspacePath) !== normalizeRootForCompare(target.rootPath)) {
        setStatus('error')
        setErrorText(afterInit.error || '工作区打开失败，可能未授权或已被移除')
        return
      }
      if (afterInit.activeFilePath !== target.relativePath || afterInit.activeTabPath !== target.relativePath) {
        const opened = await afterInit.openFile(target.relativePath, { forcePermanent: true })
        if (!alive) return
        if (!opened && storeApi.getState().activeFilePath !== target.relativePath) {
          setStatus('error')
          setErrorText(storeApi.getState().error || '文件不存在或无法读取')
          return
        }
      }
      if (alive) setStatus('ready')
    })().catch((err) => {
      if (!alive) return
      setStatus('error')
      setErrorText(err instanceof Error ? err.message : String(err))
    })
    return () => {
      alive = false
    }
  }, [storeApi, target.rootPath, target.relativePath])

  // 卸载兜底：导图内部草稿在子组件卸载清理时异步 flush，延迟释放 owner/租约避免抢占落盘；
  // 若同 storeKey 已被新实例复用则跳过销毁。
  useEffect(() => {
    const mount = Symbol(storeKey)
    liveTabMounts.set(storeKey, mount)
    return () => {
      const captured = storeApi
      window.setTimeout(() => {
        if (liveTabMounts.get(storeKey) !== mount || getWorkbenchPaneStore(storeKey) !== captured) return
        void flushGraphicTabStore(storeKey, target).finally(() => {
          if (liveTabMounts.get(storeKey) === mount && getWorkbenchPaneStore(storeKey) === captured) {
            liveTabMounts.delete(storeKey)
            disposeFilePaneStore(storeKey)
          }
        })
      }, 600)
    }
    // 仅在宿主卸载时执行兜底；切换目标由父级 key={target.key} 触发重挂载
  }, [storeKey])

  return (
    <WorkbenchFilePaneProvider storeApi={storeApi} paneId={filePaneId} onOpenGraphicTarget={onOpenGraphicTarget}>
      <div
        className="flex-1 min-w-0 min-h-0 h-full flex-col overflow-hidden"
        style={{ display: isActive ? 'flex' : 'none' }}
        data-surface-hidden={isActive ? undefined : ''}
        data-graphic-target={target.key}
      >
        {status === 'error' ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 p-6 text-center text-fg-muted">
            <AppIcon name="error" size={28} className="text-warning" />
            <div className="text-body text-fg-primary">无法打开「{graphicTargetFileStem(target)}」</div>
            <div className="text-caption max-w-xs break-words">{errorText}</div>
          </div>
        ) : status === 'loading' ? (
          <div role="status" className="flex-1 flex items-center justify-center text-caption text-fg-muted">正在打开图示…</div>
        ) : (
          <WorkbenchSurfaceProvider api={surfaceApi} active={isActive}>
            <GraphicTabBody target={target} />
          </WorkbenchSurfaceProvider>
        )}
      </div>
    </WorkbenchFilePaneProvider>
  )
}
