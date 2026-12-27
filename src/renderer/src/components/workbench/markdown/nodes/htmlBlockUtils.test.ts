/**
 * HTML 块/行内扫描器与白名单清洗器单测（Node 无 DOM 环境）。
 * 直接使用真实 `ReactMarkdown + remarkGfm + rehypeRaw + rehypeSanitizeHtmlBlock + renderToStaticMarkup`
 * 验证清洗效果，防止裸 rehype-raw 泄漏 XSS 载荷。
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import { describe, expect, it } from 'vitest'
import { parseMarkdownToIr } from '../core/irParse'
import { byteConcatInvariant } from '../core/irTestUtils'
import type { IrHtmlBlock, IrHtmlTableBlock } from '../core/irTypes'
import {
  isSafeHtmlUrl,
  matchInlineHtml,
  parseImageAttrDimensions,
  rehypeSanitizeHtmlBlock,
  sanitizeInlineStyle,
  scanHtmlBlockSpans
} from './htmlBlockUtils'

function renderSafeMarkdown(md: string): string {
  return renderToStaticMarkup(
    React.createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkGfm],
        rehypePlugins: [rehypeRaw, rehypeSanitizeHtmlBlock] as never,
        urlTransform: (url: string) => (isSafeHtmlUrl(url, 'href') || isSafeHtmlUrl(url, 'src') ? url : '')
      },
      md
    )
  )
}

describe('scanHtmlBlockSpans 块级扫描', () => {
  it('复刻截图 README 结构：div align=center + 混合 Markdown + 徽章 + 外部视频封面，满足拼接铁律', () => {
    const readme = [
      '# README',
      '',
      '<div align="center">',
      '',
      '<img src="docs/fablecut-banner.png" alt="FableCut" width="800">',
      '',
      '**A browser video editor**',
      '',
      '<a href="https://trendshift.io/repositories/77702" target="_blank" rel="noopener noreferrer">',
      '<img src="https://trendshift.io/api/badge.svg" width="250" height="55"/></a>',
      '',
      '[![Hacker News](https://img.shields.io/badge/HN-ff6600)](https://news.ycombinator.com/item?id=1)',
      '[![Docs](https://img.shields.io/badge/Docs-7b6cff)](https://fablecut.space/docs/)',
      '',
      '**English** · [简体中文](README.zh.md)',
      '',
      '</div>',
      '',
      '[![Watch: What is FableCut?](https://img.youtube.com/vi/abc/0.jpg)](https://youtu.be/abc)',
      '',
      'Zero npm dependencies. One `node server.js`. That is it.',
      ''
    ].join('\n')

    const { blocks, trailingGap } = parseMarkdownToIr(readme)
    expect(byteConcatInvariant(blocks, trailingGap)).toBe(readme)
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'htmlBlock', 'image', 'paragraph'])
    const htmlBlock = blocks[1] as IrHtmlBlock
    expect(htmlBlock.html.startsWith('<div align="center">')).toBe(true)
    expect(htmlBlock.html.endsWith('</div>')).toBe(true)
    expect(blocks[2]).toMatchObject({
      kind: 'image',
      src: 'https://img.youtube.com/vi/abc/0.jpg',
      linkUrl: 'https://youtu.be/abc'
    })
  })

  it('嵌套 div 正确配对到最外层闭合标签', () => {
    const md = '<div>\n  <div>inner</div>\n</div>\n\nafter\n'
    const { blocks } = parseMarkdownToIr(md)
    expect(blocks.map((b) => b.kind)).toEqual(['htmlBlock', 'paragraph'])
    expect((blocks[0] as IrHtmlBlock).html).toBe('<div>\n  <div>inner</div>\n</div>')
  })

  it('details 内含围栏代码块时，围栏内 </details> 不误触发闭合', () => {
    const md = '<details>\n<summary>代码</summary>\n\n```html\n</details>\n```\n\n</details>\n'
    const { blocks } = parseMarkdownToIr(md)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('htmlBlock')
    expect((blocks[0] as IrHtmlBlock).html).toBe(md.slice(0, -1))
  })

  it('多行 <img> 属性识别为 htmlBlock', () => {
    const md = '<img\n  src="docs/banner.png"\n  alt="Banner"\n  width="800"\n>\n'
    const { blocks } = parseMarkdownToIr(md)
    expect(blocks.map((b) => b.kind)).toEqual(['htmlBlock'])
  })

  it('独立 <a href="..."><img .../></a> 识别为 htmlBlock', () => {
    const md = '<a href="https://example.com"><img src="badge.png" width="120"/></a>\n'
    const { blocks } = parseMarkdownToIr(md)
    expect(blocks.map((b) => b.kind)).toEqual(['htmlBlock'])
  })

  it('未闭合标签安全回退，不吞并后续段落', () => {
    const md = '<div>\nhello\n\nworld\n'
    const { blocks } = parseMarkdownToIr(md)
    expect(blocks.every((b) => b.kind !== 'htmlBlock')).toBe(true)
  })

  it('<table> 继续归 htmlTable，不被 htmlBlock 抢占', () => {
    const md = '<table>\n<tr><td>x</td></tr>\n</table>\n'
    const { blocks } = parseMarkdownToIr(md)
    expect(blocks.map((b) => b.kind)).toEqual(['htmlTable'])
    expect((blocks[0] as IrHtmlTableBlock).kind).toBe('htmlTable')
  })

  it('同行尾随纯文本时回退为段落', () => {
    const md = '<p>hi</p> trailing\n'
    const { blocks } = parseMarkdownToIr(md)
    expect(blocks.map((b) => b.kind)).toEqual(['paragraph'])
  })

  it('独立危险标签（script/iframe/svg）不被扫描为 htmlBlock', () => {
    const lines = [{ text: '<script>alert(1)</script>' }, { text: '<iframe src="x"></iframe>' }]
    const spans = scanHtmlBlockSpans(lines, [false, false], new Set())
    expect(spans.size).toBe(0)
  })
})

describe('matchInlineHtml 行内匹配', () => {
  it('匹配常用行内标签、自闭合 br 与单行嵌套 span', () => {
    expect(matchInlineHtml('按 <kbd>Ctrl</kbd> 键')?.raw).toBe('<kbd>Ctrl</kbd>')
    expect(matchInlineHtml('a<br/>b')?.raw).toBe('<br/>')
    expect(matchInlineHtml('<span>a<span>b</span>c</span> tail')?.raw).toBe('<span>a<span>b</span>c</span>')
    expect(matchInlineHtml('icon <img src="a.png" width="16"> ok')?.raw).toBe('<img src="a.png" width="16">')
    expect(matchInlineHtml('<a href="https://a.com">go</a>')?.raw).toBe('<a href="https://a.com">go</a>')
  })

  it('跳过反斜杠转义、反引号 code span 与 sup/sub/自动链接/泛型', () => {
    expect(matchInlineHtml('\\<span>x</span>')).toBeNull()
    expect(matchInlineHtml('`<span>` and `</span>`')).toBeNull()
    expect(matchInlineHtml('H<sup>2</sup>O x<sub>1</sub>')).toBeNull()
    expect(matchInlineHtml('<https://example.com>')).toBeNull()
    expect(matchInlineHtml('Promise<T> and a < b > c')).toBeNull()
    expect(matchInlineHtml('<a>no href</a>')).toBeNull()
  })
})

describe('rehypeSanitizeHtmlBlock 白名单安全清洗', () => {
  it('剔除 script / style / iframe / svg / 事件处理器 / 危险协议', () => {
    const dirty = [
      '<div align="center" onclick="alert(1)" style="color: red; background-image: url(x); position: fixed">',
      '',
      '<img src="docs/banner.png" width="800" onerror="alert(1)">',
      '<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="svg">',
      '<img src="file:///etc/passwd" alt="file">',
      '<a href="javascript:alert(1)">js</a>',
      '<a href="java\tscript:alert(1)">jstab</a>',
      '<script>alert(1)</script>',
      '<style>body{display:none}</style>',
      '<iframe src="https://evil.example"></iframe>',
      '<svg onload="alert(1)"><circle r="10"/></svg>',
      '',
      '</div>'
    ].join('\n')

    const out = renderSafeMarkdown(dirty)
    expect(out).not.toContain('<script')
    expect(out).not.toContain('<style')
    expect(out).not.toContain('<iframe')
    expect(out).not.toContain('<svg')
    expect(out).not.toMatch(/\bonerror\b/i)
    expect(out).not.toMatch(/\bonclick\b/i)
    expect(out).not.toMatch(/\bonload\b/i)
    expect(out).not.toContain('javascript:')
    expect(out).not.toContain('data:image/svg+xml')
    expect(out).not.toContain('file:///')
    expect(out).not.toContain('background-image')
    expect(out).not.toContain('position')

    // 合法结构与属性完整保留
    expect(out).toContain('align="center"')
    expect(out).toContain('color:red')
    expect(out).toContain('src="docs/banner.png"')
    expect(out).toContain('width="800"')
  })

  it('isSafeHtmlUrl 与 sanitizeInlineStyle 边界行为', () => {
    expect(isSafeHtmlUrl('docs/banner.png', 'src')).toBe(true)
    expect(isSafeHtmlUrl('./README.md', 'href')).toBe(true)
    expect(isSafeHtmlUrl('https://example.com', 'href')).toBe(true)
    expect(isSafeHtmlUrl('mailto:a@b.com', 'href')).toBe(true)
    expect(isSafeHtmlUrl('workbench-file://abc', 'src')).toBe(true)
    expect(isSafeHtmlUrl('data:image/png;base64,AAAA', 'src')).toBe(true)
    expect(isSafeHtmlUrl('data:image/svg+xml;base64,AAAA', 'src')).toBe(false)
    expect(isSafeHtmlUrl('data:text/html;base64,AAAA', 'href')).toBe(false)
    expect(isSafeHtmlUrl('java\nscript:alert(1)', 'href')).toBe(false)
    expect(isSafeHtmlUrl('file:///c:/secret', 'src')).toBe(false)

    expect(sanitizeInlineStyle('color: #fff; font-weight: bold; position: fixed; content: "x"')).toBe(
      'color: #fff; font-weight: bold'
    )
    expect(sanitizeInlineStyle('display: inline-block; width: expression(1)')).toBe('display: inline-block')
    expect(sanitizeInlineStyle('display: grid')).toBeUndefined()
  })

  it('parseImageAttrDimensions 解析 Pandoc 属性宽高', () => {
    expect(parseImageAttrDimensions('{#fig-1 width=50% height="24"}')).toEqual({ width: '50%', height: '24' })
    expect(parseImageAttrDimensions("{width='200px'}")).toEqual({ width: '200px' })
    expect(parseImageAttrDimensions(undefined)).toEqual({})
  })
})
