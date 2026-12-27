/**
 * 画布输出目录选择弹窗：
 * - 用于「文本卡片 → 独立 Markdown 文档」与 AI 节点文件 / 导图输出目录选择；
 * - 列出工作区目录树（根目录 + 各级文件夹），支持在当前选中目录下新建文件夹；
 * - 可选附带文件名输入（转为文档时使用）。
 */
import { useEffect, useMemo, useState } from 'react'
import type { WorkbenchFileNode } from '../../../../../shared/types/workbench'
import { AppIcon } from '../../icons/AppIcon'
import Modal from '../../ui/Modal'
import { Button } from '../../ui/FormControls'

interface DirOption {
  path: string
  label: string
  depth: number
}

const SKIPPED_TOP_DIRS = new Set(['.multideck', '.git', '.trash', 'node_modules'])

function collectDirOptions(tree: readonly WorkbenchFileNode[]): DirOption[] {
  const out: DirOption[] = [{ path: '', label: '工作区根目录', depth: 0 }]
  const walk = (nodes: readonly WorkbenchFileNode[], depth: number): void => {
    for (const node of nodes) {
      if (!node.isDirectory || node.isHiddenItem) continue
      const top = node.path.split('/')[0]
      if (SKIPPED_TOP_DIRS.has(top)) continue
      out.push({ path: node.path, label: node.name, depth })
      if (node.children?.length) walk(node.children, depth + 1)
    }
  }
  walk(tree, 1)
  return out
}

export interface CanvasFolderPickerModalProps {
  open: boolean
  title: string
  description?: string
  fileTree: readonly WorkbenchFileNode[]
  initialDir: string
  /** 可选文件名输入（转为文档时使用） */
  fileName?: {
    value: string
    onChange: (value: string) => void
    placeholder?: string
    suffix?: string
  }
  confirmLabel?: string
  /** 在当前选中目录下新建文件夹；不传则隐藏新建入口 */
  onCreateFolder?: (parentDir: string, name: string) => Promise<boolean>
  onCancel: () => void
  onConfirm: (dir: string) => void
}

export default function CanvasFolderPickerModal({
  open,
  title,
  description,
  fileTree,
  initialDir,
  fileName,
  confirmLabel = '确定',
  onCreateFolder,
  onCancel,
  onConfirm
}: CanvasFolderPickerModalProps): JSX.Element {
  const [selectedDir, setSelectedDir] = useState(initialDir)
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)

  const options = useMemo(() => collectDirOptions(fileTree), [fileTree])

  useEffect(() => {
    if (!open) return
    setSelectedDir(initialDir)
    setNewFolderName('')
    setLocalError(null)
  }, [open, initialDir])

  const selectedLabel =
    options.find((opt) => opt.path === selectedDir)?.label ?? (selectedDir || '工作区根目录')

  const handleCreateFolder = async (): Promise<void> => {
    if (!onCreateFolder) return
    const name = newFolderName.trim()
    if (!name) return
    if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') {
      setLocalError('文件夹名称不能包含 \\ / : * ? " < > |')
      return
    }
    setCreatingFolder(true)
    setLocalError(null)
    try {
      const ok = await onCreateFolder(selectedDir, name)
      if (!ok) {
        setLocalError('新建文件夹失败，请检查名称是否重复')
        return
      }
      setSelectedDir(selectedDir ? `${selectedDir}/${name}` : name)
      setNewFolderName('')
    } finally {
      setCreatingFolder(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onCancel}
      size="md"
      variant="glass"
      className="w-[420px] p-5 text-body"
    >
      {open && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            onConfirm(selectedDir)
          }}
          className="flex flex-col gap-3"
        >
          <div className="flex items-center justify-between font-semibold text-title text-fg-primary">
            <span>{title}</span>
            <button
              type="button"
              onClick={onCancel}
              aria-label="关闭"
              className="flex h-8 w-8 items-center justify-center rounded-full text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
            >
              <AppIcon name="close" size={19} />
            </button>
          </div>

          {description && (
            <p className="text-caption text-fg-muted leading-relaxed">{description}</p>
          )}

          {fileName && (
            <label className="flex flex-col gap-1 text-caption text-fg-muted">
              <span>文件名</span>
              <div className="flex items-center gap-1.5">
                <input
                  value={fileName.value}
                  onChange={(e) => fileName.onChange(e.target.value)}
                  placeholder={fileName.placeholder}
                  autoFocus
                  className="h-9 min-w-0 flex-1 rounded-lg border border-border-subtle bg-surface-solid px-2.5 text-body text-fg-primary outline-none focus:border-primary"
                />
                {fileName.suffix && (
                  <span className="shrink-0 text-label text-fg-muted">{fileName.suffix}</span>
                )}
              </div>
            </label>
          )}

          <div className="flex flex-col gap-1 text-caption text-fg-muted">
            <span>保存位置</span>
            <div
              role="listbox"
              aria-label="保存位置"
              className="max-h-[220px] overflow-y-auto rounded-lg border border-border-subtle bg-surface-subtle p-1"
            >
              {options.map((opt) => {
                const active = opt.path === selectedDir
                return (
                  <button
                    key={opt.path || '__root__'}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => setSelectedDir(opt.path)}
                    className={`w-full flex items-center gap-1.5 rounded-md py-1.5 pr-2 text-left text-body ${
                      active
                        ? 'bg-primary/10 text-primary font-medium'
                        : 'text-fg-primary hover:bg-surface-hover'
                    }`}
                    style={{ paddingLeft: 8 + opt.depth * 14 }}
                  >
                    <AppIcon
                      name={opt.path ? 'folder' : 'home'}
                      size={14}
                      className={opt.path ? 'shrink-0 text-accent-amber' : 'shrink-0 text-fg-muted'}
                    />
                    <span className="truncate">{opt.label}</span>
                    {active && <AppIcon name="check" size={14} className="ml-auto shrink-0" />}
                  </button>
                )
              })}
            </div>
            <span className="text-tiny text-fg-muted">
              当前：{selectedDir || selectedLabel}
            </span>
          </div>

          {onCreateFolder && (
            <div className="flex items-center gap-1.5">
              <input
                value={newFolderName}
                onChange={(e) => {
                  setNewFolderName(e.target.value)
                  if (localError) setLocalError(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void handleCreateFolder()
                  }
                }}
                placeholder="在当前位置新建文件夹…"
                className="h-8 min-w-0 flex-1 rounded-lg border border-border-subtle bg-surface-solid px-2.5 text-label text-fg-primary outline-none focus:border-primary"
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => void handleCreateFolder()}
                disabled={creatingFolder || !newFolderName.trim()}
              >
                新建
              </Button>
            </div>
          )}

          {localError && (
            <div className="text-caption text-danger flex items-center gap-1">
              <AppIcon name="warning" size={12} className="shrink-0" />
              <span>{localError}</span>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="secondary" onClick={onCancel}>
              取消
            </Button>
            <Button type="submit" variant="primary">
              {confirmLabel}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
