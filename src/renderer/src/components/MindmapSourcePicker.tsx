import { useEffect, useRef, useState } from 'react'
import { AppIcon } from './icons/AppIcon'
import { SearchInput } from './ui/FormControls'
import { useAppStore } from '../store/appStore'
import { noteConversationKey } from '../../../shared/utils/noteIdentity'
import type { WorkbenchFileNode } from '../../../shared/types/workbench'

export interface MindmapAiSource {
  paneId: string
  modelId: string
  modelName: string
  hibernated?: boolean
}

export interface MindmapWebSource {
  paneId: string
  tabId: string
  title: string
  url: string
  hibernated?: boolean
}

export interface SourcePickerItem {
  value: string
  label: string
  detail?: string
  searchText: string
  disabled?: boolean
  disabledTitle?: string
}

export interface SourcePickerDocGroup {
  root: string
  label: string
  items: SourcePickerItem[]
}

/** 库根比较规范化（win 大小写不敏感 + 统一正斜杠 + 去尾斜杠）。 */
export function normalizeMindmapRootKey(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function flattenMindmapTreeFiles(nodes: WorkbenchFileNode[], out: string[]): void {
  for (const node of nodes) {
    if (node.isDirectory) {
      if (node.children) flattenMindmapTreeFiles(node.children, out)
    } else {
      out.push(node.path)
    }
  }
}

export function mindmapVaultDisplayName(root: string): string {
  return root.split(/[/\\]/).filter(Boolean).pop() || root
}

/**
 * 文档生成来源的编码键：doc:<vaultRoot>\x01<relativePath>。
 * \x01（SOH）不能出现在任何平台的合法文件路径里，分割无歧义。
 */
export function encodeDocKey(vaultRoot: string, relativePath: string): string {
  return 'doc:' + vaultRoot + '\x01' + relativePath
}

export function decodeDocKey(key: string): { vaultRoot: string; relativePath: string } | null {
  if (!key.startsWith('doc:')) return null
  const body = key.slice(4)
  const sep = body.indexOf('\x01')
  if (sep < 0) return null
  return { vaultRoot: body.slice(0, sep), relativePath: body.slice(sep + 1) }
}

export function encodeWebKey(paneId: string, tabId: string): string {
  return 'web:' + paneId + '\x01' + tabId
}

function conversationKeySafe(url: string, title: string): string | null {
  try { return noteConversationKey(url, title) } catch { return null }
}

/** 会话来源导图的 live 面板匹配：按平台 host 初筛，再用面板当前页面身份与会话键比对。 */
export async function findLiveMindmapSourcePane(
  sourceUrl: string,
  aiSources: MindmapAiSource[],
  models: Array<{ id: string; url: string }>
): Promise<MindmapAiSource | undefined> {
  const sourceHost = (() => { try { return new URL(sourceUrl).host } catch { return '' } })()
  const sourceKey = conversationKeySafe(sourceUrl, '')
  for (const item of aiSources) {
    if (item.hibernated) continue
    const model = models.find(entry => entry.id === item.modelId)
    if (!model) continue
    try { if (new URL(model.url).host !== sourceHost) continue } catch { continue }
    const ref = useAppStore.getState().webviewRefs.get(item.paneId)
    if (!ref || ref.getWebContentsId() == null) continue
    const identity = await ref.getConversationIdentity()
    if (!identity) continue
    if (sourceKey && conversationKeySafe(identity.url, identity.title) !== sourceKey) continue
    return item
  }
  return undefined
}

function SourcePickerItemRow({
  item,
  selected,
  icon,
  onSelect
}: {
  item: SourcePickerItem
  selected: boolean
  icon?: string
  onSelect: () => void
}): JSX.Element {
  if (item.disabled) {
    return (
      <span
        className="flex w-full cursor-not-allowed select-none items-center gap-2 px-3 py-1.5 opacity-45"
        title={item.disabledTitle}
      >
        {icon && <AppIcon name={icon} size={14} className="shrink-0 text-fg-muted" />}
        <span className="min-w-0 flex-1 truncate text-sm text-fg-muted">{item.label}</span>
      </span>
    )
  }
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-surface-hover"
    >
      {icon && <AppIcon name={icon} size={14} className="shrink-0 text-fg-muted" />}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-sm ${selected ? 'text-primary' : 'text-fg-muted'}`}>
          {item.label}
        </span>
        {item.detail && <span className="block truncate text-caption text-fg-muted">{item.detail}</span>}
      </span>
      {selected && <AppIcon name="check" size={14} className="ml-auto shrink-0 text-primary" />}
    </button>
  )
}

export function MindmapSourcePicker({
  aiItems,
  webItems,
  docGroups,
  value,
  onSelect
}: {
  aiItems: SourcePickerItem[]
  webItems: SourcePickerItem[]
  docGroups: SourcePickerDocGroup[]
  value: string
  onSelect: (value: string) => void
}): JSX.Element {
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    // 菜单首帧带 invisible（等待 CustomDropdown 定位），此时无法聚焦；下一拍再取焦点。
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [])
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const matches = (item: SourcePickerItem): boolean =>
    !normalizedQuery || item.searchText.toLocaleLowerCase().includes(normalizedQuery)
  const filteredAis = aiItems.filter(matches)
  const filteredWebs = webItems.filter(matches)
  const filteredDocGroups = docGroups
    .map(group => ({ ...group, items: group.items.filter(matches) }))
    .filter(group => group.items.length > 0)
  const firstEnabled =
    filteredAis.find(item => !item.disabled) ||
    filteredWebs.find(item => !item.disabled) ||
    filteredDocGroups.flatMap(group => group.items).find(item => !item.disabled)
  const total = filteredAis.length + filteredWebs.length + filteredDocGroups.reduce((sum, group) => sum + group.items.length, 0)

  return (
    <div className="pb-1">
      <div className="sticky top-0 z-10 bg-surface-solid/95 px-2 pb-1.5 pt-1 backdrop-blur-sm">
        <SearchInput
          value={query}
          onChange={setQuery}
          inputRef={searchRef}
          placeholder="搜索来源"
          onKeyDown={event => {
            if (event.key !== 'Enter' || !firstEnabled) return
            event.preventDefault()
            onSelect(firstEnabled.value)
          }}
        />
      </div>
      <div className="py-0.5">
        {filteredAis.length > 0 && (
          <>
            <div className="px-3 pb-0.5 pt-1 text-caption text-fg-muted">网页 AI</div>
            {filteredAis.map(item => (
              <SourcePickerItemRow
                key={item.value}
                item={item}
                selected={value === item.value}
                icon="forum"
                onSelect={() => onSelect(item.value)}
              />
            ))}
          </>
        )}
        {filteredWebs.length > 0 && (
          <>
            <div className="px-3 pb-0.5 pt-1 text-caption text-fg-muted">浏览器网页</div>
            {filteredWebs.map(item => (
              <SourcePickerItemRow
                key={item.value}
                item={item}
                selected={value === item.value}
                icon="public"
                onSelect={() => onSelect(item.value)}
              />
            ))}
          </>
        )}
        {filteredDocGroups.map(group => (
          <div key={group.root}>
            <div className="flex items-center gap-1 px-3 pb-0.5 pt-1 text-caption text-fg-muted" title={group.root}>
              <AppIcon name="folder" size={12} className="shrink-0" />
              <span className="truncate">{group.label}</span>
            </div>
            {group.items.map(item => (
              <SourcePickerItemRow
                key={item.value}
                item={item}
                selected={value === item.value}
                onSelect={() => onSelect(item.value)}
              />
            ))}
          </div>
        ))}
        {total === 0 && (
          <div className="px-3 py-5 text-center text-caption text-fg-muted">没有匹配的来源</div>
        )}
      </div>
    </div>
  )
}
