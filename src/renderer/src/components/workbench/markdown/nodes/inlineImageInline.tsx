/**
 * inlineImage 自定义 inline（atom）—— 契约表：content 'none' + props src/alt/title/attrs/angleSrc。
 *
 * 渲染语义：
 * - 用于行内混排图片 `![alt](src)` 与徽章/封面图片链接 `[![alt](img)](url)`（嵌套在 `mcLink` 内）；
 * - 复用 `HtmlResolvedImage` 完成本地相对路径解析、等比缩放、内容大图卡片样式与灯箱/右键包装器；
 * - 支持解析可选 Pandoc `attrs` 中的 `width=` / `height=`；
 * - BlockNote 对 `content: 'none'` 的自定义 inline 默认置 `selectable: false`：
 *   此处显式接管普通左键 `mousedown`，选中图片原子自身（或仅含此图的 `mcLink` 整体），
 *   保留 `Ctrl/Cmd+左键` 与中键交给链接交互层打开。
 */
import { useCallback, type MouseEvent as ReactMouseEvent } from 'react'
import type { StyleSchema } from '@blocknote/core'
import type { ReactCustomInlineContentRenderProps } from '@blocknote/react'
import { createReactInlineContentSpec } from '@blocknote/react'
import { TextSelection } from '@tiptap/pm/state'
import { parseImageAttrDimensions } from './htmlBlockUtils'
import { HtmlResolvedImage } from './HtmlResolvedImage'

export const inlineImageConfig = {
  type: 'inlineImage' as const,
  propSchema: {
    src: { default: '' },
    alt: { default: '' },
    title: { default: undefined, type: 'string' as const },
    attrs: { default: undefined, type: 'string' as const },
    angleSrc: { default: undefined, type: 'boolean' as const }
  },
  content: 'none' as const
}

interface InlinePmView {
  state: {
    doc: {
      nodeAt: (pos: number) => { nodeSize: number } | null
      resolve: (pos: number) => {
        parent: { type: { name: string }; childCount: number }
        before: () => number
        after: () => number
      }
    }
    tr: {
      setSelection: (sel: unknown) => unknown
    }
  }
  dispatch: (tr: unknown) => void
}

function getInlinePmView(
  editor: ReactCustomInlineContentRenderProps<typeof inlineImageConfig, StyleSchema>['editor']
): InlinePmView | null {
  const tt = (editor as unknown as { _tiptapEditor?: { editorView?: InlinePmView | null; view?: InlinePmView } })
    ._tiptapEditor
  if (tt?.editorView?.state) return tt.editorView
  try {
    return tt?.view?.state ? tt.view : null
  } catch {
    return null
  }
}

export function InlineImageRender(
  props: ReactCustomInlineContentRenderProps<typeof inlineImageConfig, StyleSchema>
): JSX.Element {
  const { src, alt, title, attrs } = props.inlineContent.props
  const dims = parseImageAttrDimensions(attrs)

  const handleMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLSpanElement>): void => {
      // 仅接管普通左键单击；Ctrl/Cmd+点击 与中键继续交给 MarkdownLinkInteractions 打开链接
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return
      const view = getInlinePmView(props.editor)
      const pos = props.getPos()
      if (!view || typeof pos !== 'number') return
      const node = view.state.doc.nodeAt(pos)
      if (!node) return

      let from = pos
      let to = pos + node.nodeSize
      try {
        const $pos = view.state.doc.resolve(pos)
        if ($pos.parent.type.name === 'mcLink' && $pos.parent.childCount === 1) {
          from = $pos.before()
          to = $pos.after()
        }
      } catch {
        // 回退选中图片原子自身
      }

      event.preventDefault()
      const tr = view.state.tr.setSelection(TextSelection.create(view.state.doc as never, from, to))
      view.dispatch(tr)
      props.editor.focus()
    },
    [props]
  )

  return (
    <span className="mc-inline-img-wrap inline-block align-middle" onMouseDown={handleMouseDown}>
      <HtmlResolvedImage
        src={src}
        alt={alt}
        title={title}
        width={dims.width}
        height={dims.height}
        inline
        className="mc-inline-img"
        cardStyle="auto"
        enableImageInteractions
      />
    </span>
  )
}

export const inlineImageInlineSpec = createReactInlineContentSpec(inlineImageConfig, {
  render: InlineImageRender
})
