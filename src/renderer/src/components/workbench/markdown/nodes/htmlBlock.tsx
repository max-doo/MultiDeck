/**
 * htmlBlock 自定义块 —— 契约表：content 'none' + props.html（verbatim）。
 *
 * 渲染语义：
 * - 支持容器型 HTML 块（如 `<div align="center">...</div>`、`<details>...</details>`）内混写 Markdown；
 * - 使用 `react-markdown` + `remark-gfm` + `rehype-raw` + 严格白名单 `rehypeSanitizeHtmlBlock`；
 * - <img> 走 `HtmlResolvedImage`（支持本地相对路径解析），<a> 走 `openWorkbenchHtmlHref`；
 * - 仅在可编辑态支持悬停「编辑 HTML」按钮或双击非交互区展开源码编辑，
 *   提交经 `editor.updateBlock` 进 undo 历史并保持未编辑块逐字节透传。
 *
 * 布局与隔离红线：
 * - 根元素必须 `w-full min-w-0 flex-1`（.bn-block-content 为 flex 容器，缺 flex-1 会塌陷靠左）；
 * - 源码编辑容器在捕获阶段拦下 copy/cut/paste/drop，防止 PM 把粘贴落到 NodeSelection 上替换整块；
 * - 保活视图切隐（!surfaceActive）时自动收口。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type AnchorHTMLAttributes,
  type ImgHTMLAttributes,
  type MouseEvent as ReactMouseEvent
} from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import type { ReactCustomBlockRenderProps } from '@blocknote/react'
import { createReactBlockSpec } from '@blocknote/react'
import { useSurfaceActive, useWorkbenchPaneStoreApi } from '../../../../store/workbenchPaneContext'
import { AppIcon } from '../../../icons/AppIcon'
import { isSafeHtmlUrl, rehypeSanitizeHtmlBlock } from './htmlBlockUtils'
import { openWorkbenchHtmlHref } from './htmlLinkNavigation'
import { HtmlResolvedImage } from './HtmlResolvedImage'

export const htmlBlockConfig = {
  type: 'htmlBlock' as const,
  propSchema: {
    html: { default: '' }
  },
  content: 'none' as const
}

const HTML_BLOCK_REMARK_PLUGINS = [remarkGfm]
const HTML_BLOCK_REHYPE_PLUGINS = [rehypeRaw, rehypeSanitizeHtmlBlock] as never

const INTERACTIVE_DBLCLICK_SELECTOR = 'a, summary, button, video, audio, textarea, input, select, [data-mc-image-src]'

/** 向 <a> 子树内的 <img> 透传外层链接地址，供图片悬停工具条/右键菜单展示「打开/复制目标链接」 */
const HtmlAnchorHrefContext = createContext<string | undefined>(undefined)

function HtmlBlockImage(props: MdImgProps): JSX.Element {
  const { node: _node, src, alt, title, width, height, className, style, loading, decoding, referrerPolicy, srcSet } = props
  const linkUrl = useContext(HtmlAnchorHrefContext)
  return (
    <HtmlResolvedImage
      src={typeof src === 'string' ? src : undefined}
      alt={typeof alt === 'string' ? alt : undefined}
      title={typeof title === 'string' ? title : undefined}
      width={width}
      height={height}
      className={className}
      style={style}
      loading={loading}
      decoding={decoding}
      referrerPolicy={referrerPolicy}
      srcSet={srcSet}
      inline
      cardStyle="auto"
      enableImageInteractions
      linkUrl={linkUrl}
    />
  )
}

function useEditBoxClipboardIsolation(ref: React.RefObject<HTMLElement | null>, active: boolean): void {
  useEffect(() => {
    if (!active) return
    const element = ref.current
    if (!element) return
    const stop = (event: Event): void => {
      event.stopPropagation()
    }
    for (const type of ['copy', 'cut', 'paste', 'drop']) {
      element.addEventListener(type, stop, true)
    }
    return () => {
      for (const type of ['copy', 'cut', 'paste', 'drop']) {
        element.removeEventListener(type, stop, true)
      }
    }
  }, [ref, active])
}

type MdImgProps = ImgHTMLAttributes<HTMLImageElement> & { node?: unknown }
type MdAnchorProps = AnchorHTMLAttributes<HTMLAnchorElement> & { node?: unknown }

function HtmlBlockPreview({ html, editable }: { html: string; editable: boolean }): JSX.Element {
  const wbStoreApi = useWorkbenchPaneStoreApi()
  const editableRef = useRef(editable)
  editableRef.current = editable

  const componentsRef = useRef<Components | null>(null)
  if (componentsRef.current === null) {
    componentsRef.current = {
      img: HtmlBlockImage,
      a: ({ node: _node, href, children, onClick, onAuxClick, target, rel, ...rest }: MdAnchorProps) => {
        const safeHref = typeof href === 'string' && isSafeHtmlUrl(href, 'href') ? href : undefined
        const openLink = (event: ReactMouseEvent<HTMLAnchorElement>): void => {
          if (!safeHref) return
          event.preventDefault()
          event.stopPropagation()
          openWorkbenchHtmlHref(safeHref, wbStoreApi)
        }
        return (
          <HtmlAnchorHrefContext.Provider value={safeHref}>
            <a
              {...rest}
              href={safeHref}
              target={safeHref ? target : undefined}
              rel={safeHref ? (rel ?? 'noopener noreferrer') : undefined}
              onClick={(event) => {
                onClick?.(event)
                if (!safeHref) {
                  event.preventDefault()
                  return
                }
                // 编辑态普通左键仅阻止 Electron 跳转、不 stopPropagation，
                // 让 ProseMirror 正常选中整个 htmlBlock；Ctrl/Cmd+点击或只读态直接打开链接。
                if (!editableRef.current || event.ctrlKey || event.metaKey) {
                  openLink(event)
                } else {
                  event.preventDefault()
                }
              }}
              onAuxClick={(event) => {
                onAuxClick?.(event)
                if (safeHref && event.button === 1) {
                  openLink(event)
                }
              }}
            >
              {children}
            </a>
          </HtmlAnchorHrefContext.Provider>
        )
      }
    }
  }

  return (
    <div className="mc-html-block">
      <ReactMarkdown
        remarkPlugins={HTML_BLOCK_REMARK_PLUGINS}
        rehypePlugins={HTML_BLOCK_REHYPE_PLUGINS}
        components={componentsRef.current}
        urlTransform={(url) => (isSafeHtmlUrl(url, 'href') || isSafeHtmlUrl(url, 'src') ? url : '')}
      >
        {html}
      </ReactMarkdown>
    </div>
  )
}

export function HtmlBlockRender(props: ReactCustomBlockRenderProps<typeof htmlBlockConfig>): JSX.Element {
  const { block, editor } = props
  const html = block.props.html
  const editable = editor.isEditable
  const surfaceActive = useSurfaceActive()

  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState(html)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const editBoxRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEditBoxClipboardIsolation(editBoxRef, isEditing)

  // 非编辑态下同步外部更新
  useEffect(() => {
    if (isEditing) return
    setDraft(html)
  }, [html, isEditing])

  // 打开源码编辑时聚焦并自适应高度
  useEffect(() => {
    if (!isEditing) return
    const ta = textareaRef.current
    if (!ta) return
    ta.focus()
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(Math.max(ta.scrollHeight, 84), 420)}px`
  }, [isEditing])

  const commit = useCallback(
    (nextHtml: string, refocus: boolean): void => {
      setIsEditing(false)
      if (editable && nextHtml !== html) {
        editor.updateBlock(block, { props: { html: nextHtml } })
      }
      if (refocus) editor.focus()
    },
    [block, editable, editor, html]
  )

  const cancel = useCallback(
    (refocus: boolean): void => {
      setDraft(html)
      setIsEditing(false)
      if (refocus) editor.focus()
    },
    [editor, html]
  )

  // 保活视图切隐时自动收口
  useEffect(() => {
    if (surfaceActive || !isEditing) return
    commit(draftRef.current, false)
  }, [surfaceActive, isEditing, commit])

  const openEdit = useCallback((): void => {
    if (!editable) return
    setDraft(html)
    setIsEditing(true)
  }, [editable, html])

  const handleDoubleClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>): void => {
      if (!editable || isEditing) return
      const target = event.target
      if (target instanceof Element && target.closest(INTERACTIVE_DBLCLICK_SELECTOR)) return
      event.preventDefault()
      event.stopPropagation()
      openEdit()
    },
    [editable, isEditing, openEdit]
  )

  const previewHtml = isEditing ? draft : html

  return (
    <div
      className="mc-html-block-host group relative w-full min-w-0 flex-1"
      onDoubleClick={handleDoubleClick}
    >
      <HtmlBlockPreview html={previewHtml} editable={editable} />

      {editable && !isEditing && (
        <button
          type="button"
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            openEdit()
          }}
          className="absolute top-1.5 right-1.5 z-10 inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-elevated/95 px-2 py-0.5 text-caption text-fg-muted opacity-0 shadow-sm backdrop-blur-sm transition-opacity hover:border-border-strong hover:text-fg-primary focus:opacity-100 group-hover:opacity-100"
          title="编辑 HTML 源码"
        >
          <AppIcon name="code" size={13} />
          <span>编辑 HTML</span>
        </button>
      )}

      {editable && isEditing && (
        <div
          ref={editBoxRef}
          className="mt-2 overflow-hidden rounded-lg border border-border-strong bg-surface-elevated shadow-sm"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-border-subtle bg-surface-subtle px-2.5 py-1.5 text-caption">
            <span className="inline-flex items-center gap-1 font-medium text-fg-secondary">
              <AppIcon name="code" size={14} />
              HTML 源码
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => cancel(true)}
                className="rounded px-2 py-0.5 text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg-primary"
              >
                取消 <span className="opacity-70">Esc</span>
              </button>
              <button
                type="button"
                onClick={() => commit(draftRef.current, true)}
                className="rounded bg-primary-fill px-2 py-0.5 font-medium text-on-fill transition-opacity hover:opacity-90"
              >
                完成 <span className="opacity-80">Ctrl+Enter</span>
              </button>
            </div>
          </div>
          <textarea
            ref={textareaRef}
            value={draft}
            spellCheck={false}
            onChange={(event) => {
              const next = event.target.value
              setDraft(next)
              event.target.style.height = 'auto'
              event.target.style.height = `${Math.min(Math.max(event.target.scrollHeight, 84), 420)}px`
            }}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Escape') {
                event.preventDefault()
                cancel(true)
              } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                commit(draftRef.current, true)
              }
            }}
            className="block w-full resize-y bg-surface-code p-2.5 font-mono text-caption leading-relaxed text-fg-primary outline-none"
          />
        </div>
      )}
    </div>
  )
}

export const htmlBlockSpec = createReactBlockSpec(htmlBlockConfig, {
  meta: {
    defining: true
  },
  experimental_keyboard: {},
  render: HtmlBlockRender
})
