import { useSyncExternalStore } from 'react'
import type {
  PreviewExtensionCatalogState,
  PreviewExtensionEvent,
  PreviewExtensionId,
  PreviewExtensionListResult,
  PreviewExtensionProgressPhase,
  PreviewExtensionView
} from '../../../shared/types/previewExtension'

export interface PreviewExtensionProgressState {
  phase: PreviewExtensionProgressPhase | 'downloading' | 'verifying' | 'extracting'
  receivedBytes?: number
  totalBytes?: number
}

export interface PreviewExtensionStoreState {
  items: PreviewExtensionView[]
  catalog: PreviewExtensionCatalogState
  loaded: boolean
  loading: boolean
  errors: Partial<Record<PreviewExtensionId, string>>
  progress: Partial<Record<PreviewExtensionId, PreviewExtensionProgressState>>
  converterProgress: Partial<Record<PreviewExtensionId, PreviewExtensionProgressState>>
}

const INITIAL_STATE: PreviewExtensionStoreState = {
  items: [],
  catalog: { updatedAt: null },
  loaded: false,
  loading: false,
  errors: {},
  progress: {},
  converterProgress: {}
}

let state: PreviewExtensionStoreState = INITIAL_STATE
const listeners = new Set<() => void>()
let subscribed = false
let pendingLoad: { refresh: boolean; promise: Promise<void> } | null = null
let loadSeq = 0

function setState(patch: Partial<PreviewExtensionStoreState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

function applyListResult(result: PreviewExtensionListResult, resetProgress: boolean): void {
  setState({
    items: result.items,
    catalog: result.catalog,
    loaded: true,
    loading: false,
    ...(resetProgress ? { progress: {}, converterProgress: {} } : {})
  })
}

function updateItem(item: PreviewExtensionView): void {
  const exists = state.items.some((entry) => entry.id === item.id)
  setState({ items: exists ? state.items.map((entry) => (entry.id === item.id ? item : entry)) : [...state.items, item] })
}

function handleEvent(event: PreviewExtensionEvent): void {
  switch (event.type) {
    case 'state-changed':
      updateItem(event.item)
      break
    case 'install-progress':
      setState({ progress: { ...state.progress, [event.id]: event } })
      break
    case 'install-finished': {
      const nextProgress = { ...state.progress }
      if (event.ok || event.cancelled) delete nextProgress[event.id]
      const nextErrors = { ...state.errors }
      if (event.ok) delete nextErrors[event.id]
      else nextErrors[event.id] = event.error ?? '安装失败'
      setState({ progress: nextProgress, errors: nextErrors })
      if (event.item) updateItem(event.item)
      else if (event.ok) void loadPreviewExtensions(false)
      break
    }
    case 'converter-progress':
      setState({ converterProgress: { ...state.converterProgress, [event.id]: event } })
      break
    case 'converter-finished': {
      const next = { ...state.converterProgress }
      delete next[event.id]
      setState({ converterProgress: next })
      if (!event.ok && !event.item) {
        setState({ errors: { ...state.errors, [event.id]: event.error ?? '转换器准备失败' } })
      }
      if (event.ok) {
        setState({ errors: { ...state.errors, [event.id]: undefined } })
      }
      if (event.item) updateItem(event.item)
      break
    }
    case 'catalog-updated':
      setState({
        catalog: event.catalog,
        ...(event.items ? { items: event.items, loaded: true } : {})
      })
      break
    case 'close-preview':
      break
  }
}

function ensureSubscribed(): void {
  if (subscribed) return
  subscribed = true
  window.api.previewExt.onEvent(handleEvent)
}

export async function loadPreviewExtensions(refresh: boolean): Promise<void> {
  ensureSubscribed()
  if (pendingLoad && (!refresh || pendingLoad.refresh)) return pendingLoad.promise
  const seq = ++loadSeq
  setState({ loading: true })
  const promise = (async () => {
    try {
      const response = refresh
        ? await window.api.previewExt.refreshCatalog()
        : await window.api.previewExt.list()
      if (seq !== loadSeq) return
      if (response.success && response.data) {
        applyListResult(response.data, false)
      } else {
        setState({ loaded: true, loading: false, catalog: { ...state.catalog, error: response.error ?? '读取扩展列表失败' } })
      }
    } catch (error) {
      if (seq !== loadSeq) return
      setState({
        loaded: true,
        loading: false,
        catalog: { ...state.catalog, error: error instanceof Error ? error.message : String(error) }
      })
    } finally {
      if (seq === loadSeq) pendingLoad = null
    }
  })()
  pendingLoad = { refresh, promise }
  return promise
}

export async function installPreviewExtension(id: PreviewExtensionId): Promise<void> {
  ensureSubscribed()
  setState({ errors: { ...state.errors, [id]: undefined }, progress: { ...state.progress, [id]: { phase: 'downloading' } } })
  const response = await window.api.previewExt.install(id)
  if (!response.success) {
    setState({ errors: { ...state.errors, [id]: response.error ?? '安装失败' } })
  }
}

export async function cancelPreviewExtensionInstall(id: PreviewExtensionId): Promise<void> {
  await window.api.previewExt.cancelInstall(id)
}

export async function setPreviewExtensionEnabled(id: PreviewExtensionId, enabled: boolean): Promise<void> {
  ensureSubscribed()
  const response = await window.api.previewExt.setEnabled(id, enabled)
  if (!response.success) {
    setState({ errors: { ...state.errors, [id]: response.error ?? '操作失败' } })
  }
}

export async function uninstallPreviewExtension(id: PreviewExtensionId): Promise<void> {
  ensureSubscribed()
  const response = await window.api.previewExt.uninstall(id)
  if (!response.success) {
    setState({ errors: { ...state.errors, [id]: response.error ?? '卸载失败' } })
  }
}

export async function downloadDwgConverterExtension(id: PreviewExtensionId): Promise<void> {
  ensureSubscribed()
  setState({ errors: { ...state.errors, [id]: undefined } })
  const response = await window.api.previewExt.downloadDwgConverter(id)
  if (!response.success) {
    setState({ errors: { ...state.errors, [id]: response.error ?? '转换器下载失败' } })
  }
}

export async function downloadBlenderRuntimeExtension(): Promise<void> {
  ensureSubscribed()
  const id: PreviewExtensionId = 'preview-blend'
  setState({
    errors: { ...state.errors, [id]: undefined },
    converterProgress: { ...state.converterProgress, [id]: { phase: 'downloading' } }
  })
  const response = await window.api.previewExt.downloadBlenderRuntime()
  const next = { ...state.converterProgress }
  delete next[id]
  setState({ converterProgress: next })
  if (!response.success) {
    setState({ errors: { ...state.errors, [id]: response.error ?? '便携版 Blender 下载失败' } })
  }
}

export async function cancelBlenderRuntimeDownloadExtension(): Promise<void> {
  await window.api.previewExt.cancelBlenderRuntime()
}

export async function pickBlenderPathExtension(): Promise<void> {
  ensureSubscribed()
  const response = await window.api.previewExt.pickBlenderCustomPath()
  if (!response.success && response.error) {
    setState({ errors: { ...state.errors, 'preview-blend': response.error } })
  }
}

export async function clearBlenderCustomPathExtension(): Promise<void> {
  ensureSubscribed()
  const response = await window.api.previewExt.setBlenderCustomPath(null)
  if (!response.success) {
    setState({ errors: { ...state.errors, 'preview-blend': response.error ?? '重置失败' } })
  }
}

function subscribe(listener: () => void): () => void {
  ensureSubscribed()
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): PreviewExtensionStoreState {
  return state
}

export function usePreviewExtensionsStore(): PreviewExtensionStoreState {
  return useSyncExternalStore(subscribe, getSnapshot)
}

export function getPreviewExtensionItem(id: PreviewExtensionId): PreviewExtensionView | undefined {
  return state.items.find((item) => item.id === id)
}
