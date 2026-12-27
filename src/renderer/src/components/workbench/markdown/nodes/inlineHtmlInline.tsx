/**
 * inlineHtml 自定义 inline（atom）—— 契约表：content 'none' + props.raw（verbatim）。
 *
 * 渲染语义：
 * - `<br>` / `<wbr>` 走快速路径直出对应标签；
 * - 其余单行行内 HTML 用 `DOMParser` 解析后按 `htmlBlockUtils` 同一份严格白名单递归转为 React 节点
 *   （零 `dangerouslySetInnerHTML`，无块级 `<p>` 包裹避免非法 DOM）；
 * - `<img>` 走 `HtmlResolvedImage`，`<a>` 走 `openWorkbenchHtmlHref`；
 * - 双击非 `<br>`/`<wbr>`（编辑态）弹出轻量源码编辑浮层，回写经 `setNodeMarkup` 进 undo 历史。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode
} from 'react'
import { createPortal } from 'react-dom'
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'
import { TextSelection } from '@tiptap/pm/state'
import { useSurfaceActive, useWorkbenchPaneStoreApi, type WorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import {
  ALLOWED_HTML_TAGS,
  DROP_WITH_CHILDREN_TAGS,
  isSafeHtmlUrl,
  parseInlineHtmlStyleToReact,
  sanitizeHtmlProperties
} from './htmlBlockUtils'
import { openWorkbenchHtmlHref } from './htmlLinkNavigation'
import { HtmlResolvedImage } from './HtmlResolvedImage'

export const inlineHtmlConfig = {
  type: 'inlineHtml' as const,
  propSchema: {
    raw: { default: '' }
  },
  content: 'none' as const
}

const BR_ONLY_RE = /^<br\s*\/?>$/i
const WBR_ONLY_RE = /^<wbr\s*\/?>$/i

interface InlinePmView {
  state: {
    doc: {
      content: { size: number }
      nodeAt: (pos: number) => {
        type: { name: string }
        attrs: Record<string, unknown>
        nodeSize: number
      } | null
    }
    tr: {
      setNodeMarkup: (pos: number, type: null, attrs: Record<string, unknown>) => InlinePmTr
      delete: (from: number, to: number) => InlinePmTr
    }
  }
  dispatch: (tr: InlinePmTr) => void
}

interface InlinePmTr {
  doc: { content: { size: number } }
  setSelection: (sel: unknown) => InlinePmTr
}

function getInlinePmView(
  editor: ReactCustomInlineContentRenderProps<typeof inlineHtmlConfig, StyleSchema>['editor']
): InlinePmView | null {
  const tt = (editor as unknown as { _tiptapEditor?: { view?: InlinePmView } })._tiptapEditor
  return tt?.view?.state ? tt.view : null
}

function readDomElementProps(element: HTMLElement): Record<string, unknown> {
  const raw: Record<string, unknown> = {}
  for (const attr of Array.from(element.attributes)) {
    raw[attr.name] = attr.value
  }
  return sanitizeHtmlProperties(element.tagName, raw)
}

function renderInlineDomNode(
  node: ChildNode,
  key: string,
  wbStoreApi: WorkbenchPaneStoreApi,
  editable: boolean
): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.nodeValue
  }
  if (!(node instanceof HTMLElement)) return null

  const tag = node.tagName.toLowerCase()
  if (DROP_WITH_CHILDREN_TAGS.has(tag)) return null

  const children = Array.from(node.childNodes).map((child, idx) =>
    renderInlineDomNode(child, `${key}-${idx}`, wbStoreApi, editable)
  )

  if (!ALLOWED_HTML_TAGS.has(tag)) {
    return <span key={key}>{children}</span>
  }

  const clean = readDomElementProps(node)
  const styleObj = typeof clean.style === 'string' ? parseInlineHtmlStyleToReact(clean.style) : undefined
  const commonProps: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(clean)) {
    if (k === 'style') {
      if (styleObj) commonProps.style = styleObj as CSSProperties
      continue
    }
    commonProps[k] = v
  }

  if (tag === 'br') return <br key={key} />
  if (tag === 'wbr') return <wbr key={key} />
  if (tag === 'img') {
    const src = typeof clean.src === 'string' ? clean.src : undefined
    return (
      <HtmlResolvedImage
        key={key}
        src={src}
        alt={typeof clean.alt === 'string' ? clean.alt : undefined}
        title={typeof clean.title === 'string' ? clean.title : undefined}
        width={typeof clean.width === 'string' || typeof clean.width === 'number' ? clean.width : undefined}
        height={typeof clean.height === 'string' || typeof clean.height === 'number' ? clean.height : undefined}
        className={typeof clean.className === 'string' ? clean.className : undefined}
        style={styleObj as CSSProperties | undefined}
        inline
      />
    )
  }
  if (tag === 'a') {
    const safeHref = typeof clean.href === 'string' && isSafeHtmlUrl(clean.href, 'href') ? clean.href : undefined
    return (
      <a
        key={key}
        {...commonProps}
        href={safeHref}
        target={safeHref ? (typeof clean.target === 'string' ? clean.target : '_blank') : undefined}
        rel={safeHref ? (typeof clean.rel === 'string' ? clean.rel : 'noopener noreferrer') : undefined}
        onClick={(event) => {
          event.preventDefault()
          if (!safeHref) return
          if (!editable || event.ctrlKey || event.metaKey) {
            event.stopPropagation()
            openWorkbenchHtmlHref(safeHref, wbStoreApi)
          }
        }}
        onAuxClick={(event) => {
          if (event.button !== 1 || !safeHref) return
          event.preventDefault()
          event.stopPropagation()
          openWorkbenchHtmlHref(safeHref, wbStoreApi)
        }}
      >
        {children}
      </a>
    )
  }
  if (tag === 'font') {
    const fontStyle: CSSProperties = { ...(styleObj as CSSProperties | undefined) }
    const color = node.getAttribute('color')
    if (color && !/url\s*\(|expression\s*\(/i.test(color)) fontStyle.color = color
    return (
      <span key={key} style={fontStyle} title={typeof clean.title === 'string' ? clean.title : undefined}>
        {children}
      </span>
    )
  }

  // 常用行内语义标签直接映射（其余容器标签退化为 span，避免行内嵌套块级元素）
  switch (tag) {
    case 'strong':
    case 'b':
      return <strong key={key} {...commonProps}>{children}</strong>
    case 'em':
    case 'i':
      return <em key={key} {...commonProps}>{children}</em>
    case 'u':
      return <u key={key} {...commonProps}>{children}</u>
    case 'ins':
      return <ins key={key} {...commonProps}>{children}</ins>
    case 'del':
      return <del key={key} {...commonProps}>{children}</del>
    case 's':
    case 'strike':
      return <s key={key} {...commonProps}>{children}</s>
    case 'mark':
      return <mark key={key} {...commonProps}>{children}</mark>
    case 'small':
      return <small key={key} {...commonProps}>{children}</small>
    case 'kbd':
      return <kbd key={key} {...commonProps}>{children}</kbd>
    case 'code':
      return <code key={key} {...commonProps}>{children}</code>
    case 'abbr':
      return <abbr key={key} {...commonProps}>{children}</abbr>
    case 'cite':
      return <cite key={key} {...commonProps}>{children}</cite>
    case 'q':
      return <q key={key} {...commonProps}>{children}</q>
    case 'samp':
      return <samp key={key} {...commonProps}>{children}</samp>
    case 'var':
      return <var key={key} {...commonProps}>{children}</var>
    case 'ruby':
      return <ruby key={key} {...commonProps}>{children}</ruby>
    case 'rt':
      return <rt key={key} {...commonProps}>{children}</rt>
    case 'rp':
      return <rp key={key} {...commonProps}>{children}</rp>
    case 'sub':
      return <sub key={key} {...commonProps}>{children}</sub>
    case 'sup':
      return <sup key={key} {...commonProps}>{children}</sup>
    default:
      return <span key={key} {...commonProps}>{children}</span>
  }
}

export function InlineHtmlRender(
  props: ReactCustomInlineContentRenderProps<typeof inlineHtmlConfig, StyleSchema>
): JSX.Element {
  const raw = props.inlineContent.props.raw
  const trimmed = raw.trim()
  const editable = props.editor.isEditable
  const surfaceActive = useSurfaceActive()
  const wbStoreApi = useWorkbenchPaneStoreApi()

  const spanRef = useRef<HTMLSpanElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState(raw)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const [anchorPos, setAnchorPos] = useState<{ left: number; top: number } | null>(null)

  const isBr = BR_ONLY_RE.test(trimmed)
  const isWbr = WBR_ONLY_RE.test(trimmed)

  const renderedChildren = useMemo<ReactNode>(() => {
    if (isBr || isWbr) return null
    if (typeof DOMParser === 'undefined') return raw
    const doc = new DOMParser().parseFromString(raw, 'text/html')
    return Array.from(doc.body.childNodes).map((child, idx) =>
      renderInlineDomNode(child, `ih-${idx}`, wbStoreApi, editable)
    )
  }, [raw, isBr, isWbr, wbStoreApi, editable])

  const commit = useCallback(
    (next: string, refocus: boolean): void => {
      setIsEditing(false)
      setAnchorPos(null)
      const view = getInlinePmView(props.editor)
      const pos = props.getPos()
      if (!view || typeof pos !== 'number') return
      const node = view.state.doc.nodeAt(pos)
      if (!node || node.type.name !== 'inlineHtml') return

      if (!next.trim()) {
        let tr = view.state.tr.delete(pos, pos + node.nodeSize)
        if (refocus) {
          tr = tr.setSelection(TextSelection.create(tr.doc as never, Math.min(pos, tr.doc.content.size)))
        }
        view.dispatch(tr)
      } else if (next !== raw) {
        let tr = view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, raw: next })
        if (refocus) {
          tr = tr.setSelection(
            TextSelection.create(tr.doc as never, Math.min(pos + node.nodeSize, tr.doc.content.size))
          )
        }
        view.dispatch(tr)
      } else if (refocus) {
        const afterPos = Math.min(pos + node.nodeSize, view.state.doc.content.size)
        const tr = view.state.tr as unknown as InlinePmTr
        view.dispatch(tr.setSelection(TextSelection.create(view.state.doc as never, afterPos)))
      }
      if (refocus) props.editor.focus()
    },
    [props, raw]
  )

  const cancel = useCallback(
    (refocus: boolean): void => {
      setDraft(raw)
      setIsEditing(false)
      setAnchorPos(null)
      if (refocus) props.editor.focus()
    },
    [props, raw]
  )

  useEffect(() => {
    if (!isEditing) return
    const input = inputRef.current
    if (input) {
      input.focus()
      input.select()
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (popoverRef.current?.contains(event.target as Node)) return
      commit(draftRef.current, false)
    }
    window.addEventListener('mousedown', onPointerDown, true)
    return () => window.removeEventListener('mousedown', onPointerDown, true)
  }, [isEditing, commit])

  useEffect(() => {
    if (!isEditing) return
    const el = popoverRef.current
    if (!el) return
    const stop = (event: Event): void => event.stopPropagation()
    for (const type of ['copy', 'cut', 'paste', 'drop']) {
      el.addEventListener(type, stop, true)
    }
    return () => {
      for (const type of ['copy', 'cut', 'paste', 'drop']) {
        el.removeEventListener(type, stop, true)
      }
    }
  }, [isEditing])

  useEffect(() => {
    if (surfaceActive || !isEditing) return
    commit(draftRef.current, false)
  }, [surfaceActive, isEditing, commit])

  if (isBr) return <br data-mc-inline-html-br="" />
  if (isWbr) return <wbr />

  const handleDoubleClick = (event: ReactMouseEvent<HTMLSpanElement>): void => {
    if (!editable) return
    event.preventDefault()
    event.stopPropagation()
    const rect = spanRef.current?.getBoundingClientRect()
    if (rect) {
      const width = 320
      const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8)
      const top = rect.bottom + 6 + 44 > window.innerHeight ? Math.max(8, rect.top - 48) : rect.bottom + 6
      setAnchorPos({ left, top })
    } else {
      setAnchorPos({ left: 24, top: 24 })
    }
    setDraft(raw)
    setIsEditing(true)
  }

  return (
    <>
      <span
        ref={spanRef}
        className="mc-inline-html"
        onDoubleClick={handleDoubleClick}
        title={editable ? '双击编辑 HTML' : undefined}
      >
        {renderedChildren}
      </span>
      {isEditing &&
        anchorPos &&
        createPortal(
          <div
            ref={popoverRef}
            className="md-solid-menu fixed z-50 flex w-[320px] items-center gap-1.5 rounded-lg p-1.5"
            style={{ left: anchorPos.left, top: anchorPos.top }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <input
              ref={inputRef}
              type="text"
              value={draft}
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation()
                if (event.key === 'Escape') {
                  event.preventDefault()
                  cancel(true)
                } else if (event.key === 'Enter') {
                  event.preventDefault()
                  commit(draftRef.current, true)
                }
              }}
              className="min-w-0 flex-1 rounded border border-border-subtle bg-surface-code px-2 py-1 font-mono text-caption text-fg-primary outline-none focus:border-primary"
            />
            <button
              type="button"
              onClick={() => commit(draftRef.current, true)}
              className="shrink-0 rounded bg-primary-fill px-2 py-1 text-caption font-medium text-on-fill hover:opacity-90"
            >
              确定
            </button>
          </div>,
          document.body
        )}
    </>
  )
}

export const inlineHtmlInlineSpec = createReactInlineContentSpec(inlineHtmlConfig, {
  render: InlineHtmlRender
})
