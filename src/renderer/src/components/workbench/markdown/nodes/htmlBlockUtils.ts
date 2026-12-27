/**
 * HTML 块/行内扫描器与严格白名单安全清洗器（纯函数，无 DOM/React/store 依赖）。
 *
 * 设计红线：
 * - 渲染进程 CSP 允许 `script-src 'self' 'unsafe-inline'` 且持有 `window.api`，
 *   所有 HTML 渲染必须经过本模块的白名单清洗，禁止裸 `rehype-raw` 或 `dangerouslySetInnerHTML`。
 * - 扫描器按「宁可漏判退回文本，绝不误吞后续文档」原则设计：
 *   未闭合标签、独立危险标签（script/style/iframe/svg 等）、带尾随纯文本的块标签一律回退。
 * - `<table>` 继续归既有 `htmlTable` 块（保留单元格内联编辑），不在此处抢占。
 */

// —————————————————————————————— 标签与属性白名单 ——————————————————————————————

/** 块级 HTML 配对容器标签（明确排除 table / 注释 / script / style / iframe / svg / form 等） */
export const HTML_BLOCK_CONTAINER_TAGS: ReadonlySet<string> = new Set([
  'div',
  'details',
  'summary',
  'section',
  'article',
  'aside',
  'header',
  'footer',
  'nav',
  'main',
  'figure',
  'figcaption',
  'picture',
  'center',
  'p',
  'blockquote',
  'pre',
  'ul',
  'ol',
  'dl',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'video',
  'audio',
  'fieldset',
  'address',
  'hgroup',
  'dialog'
])

/** 独立空元素行标签（块级 HTML 识别） */
const STANDALONE_VOID_BLOCK_TAGS: ReadonlySet<string> = new Set(['img', 'hr', 'br'])

/** HTML 空元素集合（扫描结束符与闭合判定用） */
const VOID_HTML_TAGS: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr'
])

/** 单行行内 HTML 允许的配对标签（明确排除 sup/sub，保留既有节点） */
const INLINE_PAIRED_HTML_TAGS: ReadonlySet<string> = new Set([
  'u',
  'ins',
  'del',
  's',
  'strike',
  'b',
  'strong',
  'i',
  'em',
  'kbd',
  'mark',
  'small',
  'abbr',
  'cite',
  'q',
  'code',
  'span',
  'font',
  'a'
])

/** 严格展示白名单标签 */
export const ALLOWED_HTML_TAGS: ReadonlySet<string> = new Set([
  'div',
  'span',
  'p',
  'br',
  'wbr',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  'ins',
  'del',
  's',
  'strike',
  'mark',
  'small',
  'sub',
  'sup',
  'kbd',
  'code',
  'pre',
  'abbr',
  'cite',
  'q',
  'samp',
  'var',
  'ruby',
  'rt',
  'rp',
  'font',
  'a',
  'img',
  'picture',
  'source',
  'figure',
  'figcaption',
  'video',
  'audio',
  'track',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'blockquote',
  'details',
  'summary',
  'section',
  'article',
  'aside',
  'header',
  'footer',
  'nav',
  'main',
  'center',
  'address',
  'hgroup',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col'
])

/** 必须连子树一并剔除的危险或非展示标签 */
export const DROP_WITH_CHILDREN_TAGS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'noscript',
  'template',
  'svg',
  'math',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'base',
  'meta',
  'link',
  'title',
  'head'
])

const GLOBAL_ALLOWED_ATTRS: ReadonlySet<string> = new Set([
  'align',
  'class',
  'className',
  'dir',
  'hidden',
  'id',
  'lang',
  'style',
  'title',
  'valign'
])

const TAG_ALLOWED_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(['href', 'target', 'rel', 'name', 'download']),
  img: new Set(['src', 'srcset', 'alt', 'width', 'height', 'loading', 'decoding', 'referrerpolicy']),
  source: new Set(['src', 'srcset', 'type', 'media', 'sizes']),
  video: new Set(['src', 'poster', 'width', 'height', 'controls', 'loop', 'muted', 'preload', 'playsinline']),
  audio: new Set(['src', 'controls', 'loop', 'muted', 'preload']),
  track: new Set(['src', 'kind', 'srclang', 'label', 'default']),
  details: new Set(['open']),
  ol: new Set(['start', 'type', 'reversed']),
  li: new Set(['value']),
  td: new Set(['colspan', 'rowspan', 'align', 'valign', 'width', 'height', 'scope']),
  th: new Set(['colspan', 'rowspan', 'align', 'valign', 'width', 'height', 'scope']),
  col: new Set(['span', 'width', 'align']),
  colgroup: new Set(['span', 'width', 'align']),
  font: new Set(['color', 'size', 'face']),
  q: new Set(['cite']),
  blockquote: new Set(['cite']),
  ins: new Set(['cite', 'datetime']),
  del: new Set(['cite', 'datetime']),
  code: new Set(['class', 'className'])
}

/** HAST / React 属性规范化映射（key 统一小写） */
const ATTR_CANONICAL_NAME: Readonly<Record<string, string>> = {
  class: 'className',
  classname: 'className',
  colspan: 'colSpan',
  rowspan: 'rowSpan',
  srcset: 'srcSet',
  referrerpolicy: 'referrerPolicy',
  playsinline: 'playsInline',
  srclang: 'srcLang',
  datetime: 'dateTime'
}

/** 安全 CSS 属性白名单（严禁 position/z-index/transform/pointer-events/content/background-image） */
const ALLOWED_STYLE_PROPS: ReadonlySet<string> = new Set([
  'color',
  'background-color',
  'font-weight',
  'font-style',
  'font-size',
  'font-family',
  'text-align',
  'text-decoration',
  'vertical-align',
  'line-height',
  'letter-spacing',
  'white-space',
  'width',
  'max-width',
  'min-width',
  'height',
  'max-height',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border',
  'border-radius',
  'display',
  'justify-content',
  'align-items',
  'gap',
  'flex-wrap',
  'opacity'
])

const ALLOWED_DISPLAY_VALUES: ReadonlySet<string> = new Set([
  'inline',
  'inline-block',
  'block',
  'flex',
  'inline-flex',
  'none'
])

const DANGEROUS_CSS_VALUE_RE = /url\s*\(|expression\s*\(|@import|javascript:|behavior:|-moz-binding/i
// eslint-disable-next-line no-control-regex
const ASCII_CONTROL_RE = /[\u0000-\u001f\u007f]+/g
const SAFE_DATA_BITMAP_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,/i
const URL_SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/

// —————————————————————————————— URL / Style / 属性清洗 ——————————————————————————————

function stripControlChars(value: string): string {
  return value.replace(ASCII_CONTROL_RE, '').trim()
}

/**
 * 校验 HTML 中 href / src URL 是否安全。
 * - 相对路径（无 scheme:）放行（供本地相对路径图片解析与工作台文件跳转使用）；
 * - href 仅放行 http: / https: / mailto:；
 * - src 仅放行 http: / https: / workbench-file: 及安全位图 base64 data URI（禁止 svg/html/file/javascript）。
 */
export function isSafeHtmlUrl(url: string, kind: 'href' | 'src'): boolean {
  const cleaned = stripControlChars(url)
  if (!cleaned) return false
  if (cleaned.startsWith('//')) {
    return kind === 'href' || kind === 'src'
  }
  const schemeMatch = URL_SCHEME_RE.exec(cleaned)
  if (!schemeMatch) {
    // 相对路径（docs/a.png、./a.md、../x、/a、#sec、?q=1）
    return true
  }
  const scheme = schemeMatch[1].toLowerCase()
  if (kind === 'href') {
    return scheme === 'http' || scheme === 'https' || scheme === 'mailto'
  }
  if (scheme === 'http' || scheme === 'https' || scheme === 'workbench-file') {
    return true
  }
  if (scheme === 'data') {
    return SAFE_DATA_BITMAP_RE.test(cleaned)
  }
  return false
}

function sanitizeSrcSet(value: string): string | undefined {
  const candidates = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const kept: string[] = []
  for (const candidate of candidates) {
    const spaceIdx = candidate.search(/\s/)
    const urlPart = spaceIdx === -1 ? candidate : candidate.slice(0, spaceIdx)
    const descriptor = spaceIdx === -1 ? '' : candidate.slice(spaceIdx)
    if (isSafeHtmlUrl(urlPart, 'src')) {
      kept.push(stripControlChars(urlPart) + descriptor)
    }
  }
  return kept.length > 0 ? kept.join(', ') : undefined
}

/** 清洗内联 CSS 字符串；无安全声明时返回 undefined */
export function sanitizeInlineStyle(css: string): string | undefined {
  if (!css || typeof css !== 'string') return undefined
  const out: string[] = []
  for (const rawDecl of css.split(';')) {
    const colonIdx = rawDecl.indexOf(':')
    if (colonIdx <= 0) continue
    const prop = rawDecl.slice(0, colonIdx).trim().toLowerCase()
    const val = rawDecl.slice(colonIdx + 1).trim()
    if (!prop || !val) continue
    if (!ALLOWED_STYLE_PROPS.has(prop)) continue
    if (DANGEROUS_CSS_VALUE_RE.test(val)) continue
    if (prop === 'display' && !ALLOWED_DISPLAY_VALUES.has(val.toLowerCase())) continue
    out.push(`${prop}: ${val}`)
  }
  return out.length > 0 ? out.join('; ') : undefined
}

/** 将清洗后的内联 CSS 转换为 React style 对象（kebab-case → camelCase） */
export function parseInlineHtmlStyleToReact(css: string): Record<string, string> | undefined {
  const sanitized = sanitizeInlineStyle(css)
  if (!sanitized) return undefined
  const style: Record<string, string> = {}
  for (const decl of sanitized.split(';')) {
    const colonIdx = decl.indexOf(':')
    if (colonIdx <= 0) continue
    const prop = decl.slice(0, colonIdx).trim().toLowerCase()
    const val = decl.slice(colonIdx + 1).trim()
    if (!prop || !val) continue
    const camel = prop.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())
    style[camel] = val
  }
  return Object.keys(style).length > 0 ? style : undefined
}

/** 从 Pandoc 图片属性串（如 `{#fig-1 width=50% height="24"}`）提取可选 width / height */
export function parseImageAttrDimensions(attrs: string | undefined): {
  width?: string
  height?: string
} {
  if (!attrs) return {}
  const widthMatch = /\bwidth\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s}]+))/i.exec(attrs)
  const heightMatch = /\bheight\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s}]+))/i.exec(attrs)
  const width = (widthMatch?.[1] ?? widthMatch?.[2] ?? widthMatch?.[3])?.trim()
  const height = (heightMatch?.[1] ?? heightMatch?.[2] ?? heightMatch?.[3])?.trim()
  return {
    ...(width ? { width } : {}),
    ...(height ? { height } : {})
  }
}

/**
 * 清洗单个 HAST 元素的 properties 对象。
 * 忽略大小写匹配白名单属性，强制拒绝所有 on* 事件属性、srcdoc、formaction、xmlns。
 */
export function sanitizeHtmlProperties(
  tagName: string,
  properties: Record<string, unknown>
): Record<string, unknown> {
  const lowerTag = tagName.toLowerCase()
  const tagSpecific = TAG_ALLOWED_ATTRS[lowerTag]
  const out: Record<string, unknown> = {}

  for (const [rawKey, rawValue] of Object.entries(properties)) {
    if (rawValue === undefined || rawValue === null) continue
    const lowerKey = rawKey.toLowerCase()

    // 坚决拒绝事件处理器与危险注入属性
    if (
      lowerKey.startsWith('on') ||
      lowerKey === 'srcdoc' ||
      lowerKey === 'formaction' ||
      lowerKey === 'xmlns'
    ) {
      continue
    }

    const isAllowed =
      GLOBAL_ALLOWED_ATTRS.has(rawKey) ||
      GLOBAL_ALLOWED_ATTRS.has(lowerKey) ||
      tagSpecific?.has(lowerKey) === true ||
      tagSpecific?.has(rawKey) === true
    if (!isAllowed) continue

    const canonical = ATTR_CANONICAL_NAME[lowerKey] ?? lowerKey

    if (lowerKey === 'href') {
      if (typeof rawValue === 'string' && isSafeHtmlUrl(rawValue, 'href')) {
        out[canonical] = stripControlChars(rawValue)
      }
      continue
    }

    if (lowerKey === 'src' || lowerKey === 'poster' || lowerKey === 'cite') {
      const urlKind = lowerKey === 'cite' ? 'href' : 'src'
      if (typeof rawValue === 'string' && isSafeHtmlUrl(rawValue, urlKind)) {
        out[canonical] = stripControlChars(rawValue)
      }
      continue
    }

    if (lowerKey === 'srcset') {
      if (typeof rawValue === 'string') {
        const cleanSet = sanitizeSrcSet(rawValue)
        if (cleanSet) out[canonical] = cleanSet
      }
      continue
    }

    if (lowerKey === 'style') {
      if (typeof rawValue === 'string') {
        const cleanStyle = sanitizeInlineStyle(rawValue)
        if (cleanStyle) out.style = cleanStyle
      } else if (typeof rawValue === 'object' && !Array.isArray(rawValue)) {
        const cssText = Object.entries(rawValue as Record<string, unknown>)
          .filter((entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number')
          .map(([k, v]) => `${k.replace(/[A-Z]/g, (ch) => '-' + ch.toLowerCase())}: ${v}`)
          .join('; ')
        const cleanStyle = sanitizeInlineStyle(cssText)
        if (cleanStyle) out.style = cleanStyle
      }
      continue
    }

    if (canonical === 'className' && Array.isArray(rawValue)) {
      const classes = rawValue.filter((v): v is string => typeof v === 'string')
      if (classes.length > 0) out.className = classes
      continue
    }

    if (lowerKey === 'align') {
      if (typeof rawValue === 'string') {
        const alignVal = rawValue.trim().toLowerCase()
        if (alignVal === 'left' || alignVal === 'center' || alignVal === 'right' || alignVal === 'justify') {
          out.align = alignVal
        }
      }
      continue
    }

    if (typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean') {
      out[canonical] = rawValue
    }
  }

  return out
}

// —————————————————————————————— HAST rehype 清洗插件 ——————————————————————————————

interface HastNode {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
  value?: string
}

function sanitizeHastChildren(children: HastNode[]): HastNode[] {
  const result: HastNode[] = []
  for (const child of children) {
    if (!child || typeof child !== 'object') continue
    if (child.type === 'raw' || child.type === 'comment' || child.type === 'doctype') {
      continue
    }
    if (child.type === 'text') {
      result.push(child)
      continue
    }
    if (child.type === 'element' && typeof child.tagName === 'string') {
      const tag = child.tagName.toLowerCase()
      if (DROP_WITH_CHILDREN_TAGS.has(tag)) {
        continue
      }
      const nextChildren = Array.isArray(child.children) ? sanitizeHastChildren(child.children) : []
      if (!ALLOWED_HTML_TAGS.has(tag)) {
        // 未知非危险标签：剥壳保留清洗后的子节点
        result.push(...nextChildren)
        continue
      }
      const cleanProps = sanitizeHtmlProperties(tag, child.properties ?? {})
      result.push({
        type: 'element',
        tagName: tag,
        properties: cleanProps,
        children: nextChildren
      })
      continue
    }
    if (Array.isArray(child.children)) {
      result.push(...sanitizeHastChildren(child.children))
    }
  }
  return result
}

/**
 * 自定义 rehype 安全清洗插件（直接接在 `rehypeRaw` 之后）。
 * - 删除 raw / comment / doctype 节点与 DROP_WITH_CHILDREN_TAGS 整棵子树；
 * - 未知非危险标签剥壳保留子节点；
 * - 白名单标签逐属性经 `sanitizeHtmlProperties` 清洗。
 */
export function rehypeSanitizeHtmlBlock(): (tree: HastNode) => void {
  return (tree: HastNode): void => {
    if (Array.isArray(tree.children)) {
      tree.children = sanitizeHastChildren(tree.children)
    }
  }
}

// —————————————————————————————— 块级 HTML 扫描 ——————————————————————————————

const OPEN_BLOCK_TAG_RE = /^\s{0,3}<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>/]|$)/
const FENCE_LINE_RE = /^\s{0,3}(`{3,}|~{3,})/
const MAX_OPEN_TAG_SPAN_LINES = 20

/** 查找从 startIndex 起当前行内（或跨行）开标签闭合 `>` 的位置，尊重引号属性 */
function findTagCloseInLines(
  lines: readonly { text: string }[],
  startLine: number,
  startCol: number,
  maxLine: number
): { line: number; col: number; selfClosing: boolean } | null {
  let quote: '"' | "'" | null = null
  for (let lineIdx = startLine; lineIdx <= maxLine && lineIdx < lines.length; lineIdx++) {
    const text = lines[lineIdx].text
    if (lineIdx > startLine && text.trim() === '') return null
    const colStart = lineIdx === startLine ? startCol : 0
    for (let col = colStart; col < text.length; col++) {
      const ch = text[col]
      if (quote) {
        if (ch === quote) quote = null
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        continue
      }
      if (ch === '>') {
        // 向前跳过空白判断是否 `/>` 自闭合
        let k = col - 1
        let kLine = lineIdx
        while (kLine >= startLine) {
          const lineStr = lines[kLine].text
          while (k >= (kLine === startLine ? startCol : 0) && (lineStr[k] === ' ' || lineStr[k] === '\t')) {
            k--
          }
          if (k >= (kLine === startLine ? startCol : 0)) {
            return { line: lineIdx, col, selfClosing: lineStr[k] === '/' }
          }
          kLine--
          if (kLine >= startLine) k = lines[kLine].text.length - 1
        }
        return { line: lineIdx, col, selfClosing: false }
      }
    }
  }
  return null
}

/** 计算单行内行内反引号 code span 的字符区间（避免代码中 `</div>` 误触发闭合） */
function inlineBacktickRanges(text: string): Array<[number, number]> {
  const runs: Array<{ index: number; len: number }> = []
  let i = 0
  while (i < text.length) {
    if (text[i] === '`') {
      let len = 1
      while (i + len < text.length && text[i + len] === '`') len++
      runs.push({ index: i, len })
      i += len
    } else {
      i++
    }
  }
  const ranges: Array<[number, number]> = []
  let openIdx = 0
  while (openIdx < runs.length) {
    const opener = runs[openIdx]
    // 跳过反斜杠转义的反引号
    let backslashes = 0
    for (let b = opener.index - 1; b >= 0 && text[b] === '\\'; b--) backslashes++
    if (backslashes % 2 === 1) {
      openIdx++
      continue
    }
    let closeIdx = -1
    for (let c = openIdx + 1; c < runs.length; c++) {
      if (runs[c].len === opener.len) {
        closeIdx = c
        break
      }
    }
    if (closeIdx === -1) {
      openIdx++
      continue
    }
    ranges.push([opener.index, runs[closeIdx].index + runs[closeIdx].len])
    openIdx = closeIdx + 1
  }
  return ranges
}

function inRanges(pos: number, ranges: ReadonlyArray<[number, number]>): boolean {
  return ranges.some(([start, end]) => pos >= start && pos < end)
}

/** 校验单行闭合标签之后的尾随文本是否为空白或仅含完整闭合的 HTML 标签/注释 */
function isTrailingOnlyCompleteHtml(trailing: string): boolean {
  let i = 0
  const len = trailing.length
  const stack: string[] = []

  while (i < len) {
    while (i < len && /\s/.test(trailing[i])) i++
    if (i >= len) break
    if (trailing[i] !== '<') return false

    // HTML 注释
    if (trailing.startsWith('<!--', i)) {
      const endComment = trailing.indexOf('-->', i + 4)
      if (endComment === -1) return false
      i = endComment + 3
      continue
    }

    // 闭合标签
    if (trailing[i + 1] === '/') {
      const m = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/.exec(trailing.slice(i))
      if (!m) return false
      const closeTag = m[1].toLowerCase()
      if (stack.length === 0 || stack[stack.length - 1] !== closeTag) return false
      stack.pop()
      i += m[0].length
      continue
    }

    // 开标签 / 自闭合标签 / 空元素
    const openMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)(?=[\s>/]|$)/.exec(trailing.slice(i))
    if (!openMatch) return false
    const tag = openMatch[1].toLowerCase()
    let quote: '"' | "'" | null = null
    let gt = -1
    for (let k = i + openMatch[0].length; k < len; k++) {
      const ch = trailing[k]
      if (quote) {
        if (ch === quote) quote = null
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        continue
      }
      if (ch === '>') {
        gt = k
        break
      }
    }
    if (gt === -1) return false
    const tagBody = trailing.slice(i, gt).trimEnd()
    const selfClosing = tagBody.endsWith('/') || VOID_HTML_TAGS.has(tag)
    if (!selfClosing) stack.push(tag)
    i = gt + 1
  }

  return stack.length === 0
}

/**
 * 扫描块级 HTML 区间，返回 `startLine → endLine` 映射。
 * - `inFenceAtLine` 跳过外层围栏代码块内的行；
 * - `occupiedLines` 跳过 `htmlTable` 已占用的行。
 */
export function scanHtmlBlockSpans(
  lines: readonly { text: string }[],
  inFenceAtLine: readonly boolean[],
  occupiedLines: ReadonlySet<number>
): Map<number, number> {
  const result = new Map<number, number>()
  const len = lines.length

  for (let i = 0; i < len; i++) {
    if (inFenceAtLine[i] || occupiedLines.has(i)) continue
    const lineText = lines[i].text
    const match = OPEN_BLOCK_TAG_RE.exec(lineText)
    if (!match) continue

    const rawTag = match[1]
    const tag = rawTag.toLowerCase()

    // 独立空元素行：<img ...> / <hr> / <br>
    if (STANDALONE_VOID_BLOCK_TAGS.has(tag)) {
      const openEndCol = match.index + match[0].length
      const maxEndLine = Math.min(len - 1, i + MAX_OPEN_TAG_SPAN_LINES)
      const closeInfo = findTagCloseInLines(lines, i, openEndCol, maxEndLine)
      if (!closeInfo) continue
      const trailing = lines[closeInfo.line].text.slice(closeInfo.col + 1)
      if (!isTrailingOnlyCompleteHtml(trailing)) continue
      result.set(i, closeInfo.line)
      i = closeInfo.line
      continue
    }

    // 独立 <a> 包裹 <img> 或跨多行的 <a>...</a>
    if (tag === 'a') {
      const openStart = lineText.indexOf('<', match.index)
      if (!/^\s{0,3}<a\s/i.test(lineText)) continue
      const openEndCol = match.index + match[0].length
      const maxEndLine = Math.min(len - 1, i + MAX_OPEN_TAG_SPAN_LINES)
      const openClose = findTagCloseInLines(lines, i, openEndCol, maxEndLine)
      if (!openClose || openClose.selfClosing) continue

      let endLine = -1
      let afterClose = ''
      for (let cursor = openClose.line; cursor < len; cursor++) {
        if (occupiedLines.has(cursor) && cursor > i) break
        const curText = lines[cursor].text
        if (cursor > i && curText.trim() === '') break
        const searchFrom = cursor === openClose.line ? openClose.col + 1 : 0
        const closeMatch = /<\/a\s*>/i.exec(curText.slice(searchFrom))
        if (closeMatch) {
          endLine = cursor
          afterClose = curText.slice(searchFrom + closeMatch.index + closeMatch[0].length)
          break
        }
      }
      if (endLine < 0) continue
      if (!isTrailingOnlyCompleteHtml(afterClose)) continue
      const snippet =
        endLine === i
          ? lineText.slice(openStart, lineText.length - afterClose.length)
          : lines
              .slice(i, endLine + 1)
              .map((l) => l.text)
              .join('\n')
      if (endLine > i || /<img(?=[\s>/])/i.test(snippet)) {
        result.set(i, endLine)
        i = endLine
      }
      continue
    }

    // 配对容器标签（table 及 script/style/iframe/svg/form 等不在集合内）
    if (!HTML_BLOCK_CONTAINER_TAGS.has(tag)) continue

    const openEndCol = match.index + match[0].length
    const maxOpenEnd = Math.min(len - 1, i + MAX_OPEN_TAG_SPAN_LINES)
    const openClose = findTagCloseInLines(lines, i, openEndCol, maxOpenEnd)
    if (!openClose) continue

    if (openClose.selfClosing) {
      const trailing = lines[openClose.line].text.slice(openClose.col + 1)
      if (!isTrailingOnlyCompleteHtml(trailing)) continue
      result.set(i, openClose.line)
      i = openClose.line
      continue
    }

    let depth = 1
    let fence: { char: string; length: number } | null = null
    let matchedEndLine = -1
    let trailingAfterClose = ''
    const tagTokenRe = new RegExp(`<!--|<(\\/?)${tag}(?=[\\s>/]|$)`, 'gi')
    let inHtmlComment = false

    let cursor = openClose.line
    let startCol = openClose.col + 1

    while (cursor < len) {
      if (cursor > i && occupiedLines.has(cursor)) break
      const curText = lines[cursor].text

      // 跟踪块内围栏代码块（跳过首行开标签之后的同尾部分）
      if (cursor > openClose.line) {
        const fenceMatch = FENCE_LINE_RE.exec(curText)
        if (fenceMatch) {
          const marker = fenceMatch[1]
          if (!fence) fence = { char: marker[0], length: marker.length }
          else if (marker[0] === fence.char && marker.length >= fence.length) fence = null
          cursor++
          startCol = 0
          continue
        }
        if (fence) {
          cursor++
          startCol = 0
          continue
        }
      }

      const codeRanges = inlineBacktickRanges(curText)
      let col = startCol
      let advancedLine = false

      while (col < curText.length) {
        if (inHtmlComment) {
          const endIdx = curText.indexOf('-->', col)
          if (endIdx === -1) break
          inHtmlComment = false
          col = endIdx + 3
          continue
        }

        tagTokenRe.lastIndex = col
        const tok = tagTokenRe.exec(curText)
        if (!tok) break
        if (inRanges(tok.index, codeRanges)) {
          col = tok.index + 1
          continue
        }
        if (tok[0] === '<!--') {
          inHtmlComment = true
          col = tok.index + 4
          continue
        }
        const isClosing = tok[1] === '/'
        if (isClosing) {
          const closeGt = curText.indexOf('>', tok.index + tok[0].length)
          if (closeGt === -1) {
            col = tok.index + tok[0].length
            continue
          }
          const between = curText.slice(tok.index + tok[0].length, closeGt)
          if (!/^\s*$/.test(between)) {
            col = tok.index + 1
            continue
          }
          depth--
          col = closeGt + 1
          if (depth === 0) {
            matchedEndLine = cursor
            trailingAfterClose = curText.slice(closeGt + 1)
            break
          }
        } else {
          const nestedClose = findTagCloseInLines(
            lines,
            cursor,
            tok.index + tok[0].length,
            Math.min(len - 1, cursor + MAX_OPEN_TAG_SPAN_LINES)
          )
          if (!nestedClose) {
            col = tok.index + tok[0].length
            continue
          }
          if (!nestedClose.selfClosing) {
            depth++
          }
          if (nestedClose.line > cursor) {
            cursor = nestedClose.line
            startCol = nestedClose.col + 1
            advancedLine = true
            break
          }
          col = nestedClose.col + 1
        }
      }

      if (depth === 0) break
      if (advancedLine) continue
      cursor++
      startCol = 0
    }

    if (depth === 0 && matchedEndLine >= i && isTrailingOnlyCompleteHtml(trailingAfterClose)) {
      result.set(i, matchedEndLine)
      i = matchedEndLine
    }
  }

  return result
}

// —————————————————————————————— 单行行内 HTML 匹配 ——————————————————————————————

export interface InlineHtmlMatch {
  startIndex: number
  endIndex: number
  raw: string
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) backslashes++
  return backslashes % 2 === 1
}

function findSingleLineTagClose(text: string, from: number): { gt: number; selfClosing: boolean } | null {
  let quote: '"' | "'" | null = null
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '>') {
      let k = i - 1
      while (k >= from && (text[k] === ' ' || text[k] === '\t')) k--
      return { gt: i, selfClosing: k >= from && text[k] === '/' }
    }
  }
  return null
}

/**
 * 在单行文本中查找最早的未转义行内 HTML 匹配（不含换行）。
 * - 空元素：`<br>` / `<wbr>` / `<img ... src=...>`
 * - 配对行内标签：白名单 `INLINE_PAIRED_HTML_TAGS`（排除 `sup`/`sub`/`<!-- -->`）
 * - `<a>` 要求开标签含 `href=`
 * - 跳过反斜杠转义 `\<` 及反引号 code span 内的字符
 */
export function matchInlineHtml(text: string): InlineHtmlMatch | null {
  if (!text.includes('<')) return null
  const codeRanges = inlineBacktickRanges(text)
  const openRe = /<([a-zA-Z][a-zA-Z0-9]*)(?=[\s>/])/g
  let m: RegExpExecArray | null

  while ((m = openRe.exec(text)) !== null) {
    const start = m.index
    if (isEscapedAt(text, start) || inRanges(start, codeRanges)) continue

    const tag = m[1].toLowerCase()

    // 空元素：<br> / <wbr> / <img ... src=...>
    if (tag === 'br' || tag === 'wbr') {
      const close = findSingleLineTagClose(text, start + m[0].length)
      if (!close) continue
      const attrs = text.slice(start + m[0].length, close.selfClosing ? close.gt - 1 : close.gt)
      if (attrs.trim() !== '' && attrs.trim() !== '/') continue
      return { startIndex: start, endIndex: close.gt + 1, raw: text.slice(start, close.gt + 1) }
    }

    if (tag === 'img') {
      const close = findSingleLineTagClose(text, start + m[0].length)
      if (!close) continue
      const attrs = text.slice(start + m[0].length, close.gt)
      if (!/\bsrc\s*=/i.test(attrs)) continue
      return { startIndex: start, endIndex: close.gt + 1, raw: text.slice(start, close.gt + 1) }
    }

    if (!INLINE_PAIRED_HTML_TAGS.has(tag)) continue

    const openClose = findSingleLineTagClose(text, start + m[0].length)
    if (!openClose || openClose.selfClosing) continue

    const openAttrs = text.slice(start + m[0].length, openClose.gt)
    if (tag === 'a' && !/\bhref\s*=/i.test(openAttrs)) continue

    // 匹配同标签平衡闭合（跳过 code span）
    let depth = 1
    const pairRe = new RegExp(`<(\\/?)${tag}(?=[\\s>/])`, 'gi')
    pairRe.lastIndex = openClose.gt + 1
    let tok: RegExpExecArray | null
    while ((tok = pairRe.exec(text)) !== null) {
      if (inRanges(tok.index, codeRanges)) {
        pairRe.lastIndex = tok.index + 1
        continue
      }
      if (tok[1] === '/') {
        const endGt = text.indexOf('>', tok.index + tok[0].length)
        if (endGt === -1) break
        const between = text.slice(tok.index + tok[0].length, endGt)
        if (!/^\s*$/.test(between)) {
          pairRe.lastIndex = tok.index + 1
          continue
        }
        depth--
        if (depth === 0) {
          return {
            startIndex: start,
            endIndex: endGt + 1,
            raw: text.slice(start, endGt + 1)
          }
        }
        pairRe.lastIndex = endGt + 1
      } else {
        const nestedOpen = findSingleLineTagClose(text, tok.index + tok[0].length)
        if (!nestedOpen) {
          pairRe.lastIndex = tok.index + tok[0].length
          continue
        }
        if (tag === 'a') {
          // <a> 不允许合法嵌套，避免跨链接吞并
          depth = -1
          break
        }
        if (!nestedOpen.selfClosing) depth++
        pairRe.lastIndex = nestedOpen.gt + 1
      }
    }
  }

  return null
}
