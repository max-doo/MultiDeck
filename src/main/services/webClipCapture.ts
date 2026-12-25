// 网页正文抓取/清洗引擎：web_fetch 工具与浏览器面板「发送到 AI / 保存笔记」共用。
//
// 与 webFetchTool 的关系：本模块只做「网络抓取 + 编码解析 + Webxtract/Defuddle 正文提取 +
// 诚实失败检测」，分页、存档落盘与工具消息格式由调用方负责。
import { createHash } from 'crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIPv4, isIPv6 } from 'node:net'
import { marked } from 'marked'

// new Function 逃逸 bundler 静态解析，运行时再由 Node 解析 pi/typebox/defuddle；
// 与 webSearchTool / imageGenTool / AgentSessionService.getPi() 同一模式。
// defuddle/node 子路径只导出 ESM 条件，主进程 CJS 产物下 require 会失败，必须动态 import。
const importEsm = new Function('s', 'return import(s)') as <T>(s: string) => Promise<T>

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
// 提取覆盖率低于该比例且页面本身文本丰富时视为可疑（只剩页脚/导航碎片的典型形态）；
// 不用固定长度阈值——短页面提取完整是合法的，固定阈值会造成系统性误报。
const LOW_COVERAGE_RATIO = 0.3
const LOW_COVERAGE_MIN_VISIBLE = 600

const BLOCK_PATTERNS = [
  /enable javascript/i,
  /javascript is required/i,
  /please enable cookies/i,
  /checking your browser/i,
  /verify you are human/i,
  /just a moment/i,
  /attention required/i,
  /access denied/i,
  /403 forbidden/i
]

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// ── SSRF 防护（web_fetch 专用，webclip 用户主动抓取豁免） ──
// 威胁模型：被抓取页面/上游搜索结果里的恶意指令诱导 Agent 抓取内网/云元数据地址，
// 审批闸门对此无效（用户看不懂 IP 字面量），必须结构性阻断。
// 覆盖：字面量 IP（含 WHATWG 归一化后的整数/十六进制变形）、DNS 解析结果含私网地址、
// 重定向每一跳重新校验。不防御 DNS rebinding（TOCTOU）——该攻击需要对手控制权威 DNS，
// 成本超出本威胁模型；dns.lookup 失败时放行（split-horizon 内网环境误伤不可接受，
// 且失败时 fetch 自身也会失败）。
const MAX_REDIRECT_HOPS = 8

class SsrfBlockedError extends Error {
  constructor(detail: string) {
    super(`目标地址指向内部网络或保留地址段，已按 SSRF 防护策略阻断（${detail}）`)
    this.name = 'SsrfBlockedError'
  }
}

// URL 解析器已做 WHATWG 归一化（0x7f000001/2130706433/0177.0.0.1 → 127.0.0.1，
// IPv6 压缩展开为 8 组十六进制），这里只需判断归一化后的字面量。
function isBlockedIpv4Literal(host: string): boolean {
  if (!isIPv4(host)) return false
  const octets = host.split('.').map((part) => parseInt(part, 10))
  const [a, b] = octets
  if (a === 0) return true // 0.0.0.0/8 "this network"
  if (a === 10) return true // RFC1918
  if (a === 127) return true // loopback
  if (a === 169 && b === 254) return true // link-local（含云元数据 169.254.169.254）
  if (a === 172 && b >= 16 && b <= 31) return true // RFC1918
  if (a === 192 && b === 168) return true // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT RFC6598
  if (a >= 224) return true // multicast + reserved + 255.255.255.255
  if (a === 192 && b === 0) return true // 192.0.0.0/24 IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true // benchmark
  if (a === 192 && b === 88 && octets[2] === 99) return true // 6to4 relay anycast（已弃用）
  return false
}

function parseIpv6Groups(host: string): number[] | null {
  if (!isIPv6(host)) return null
  // 展开 '::' 压缩并处理尾部嵌套 IPv4（如 ::ffff:127.0.0.1）。
  // isIPv6 已做语法校验，这里只做语义展开，输入合法的前提下不产生 null。
  const groups: number[] = []
  // 嵌套 IPv4 先转成两个十六进制组，再从串中剥离
  const v4Match = host.match(/(\d+\.\d+\.\d+\.\d+)$/)
  let body = host.toLowerCase()
  const queued: number[] = []
  if (v4Match) {
    const octets = v4Match[1].split('.').map((part) => parseInt(part, 10))
    queued.push(((octets[0] << 8) | octets[1]) & 0xffff, ((octets[2] << 8) | octets[3]) & 0xffff)
    body = body.slice(0, body.length - v4Match[1].length)
    if (body.endsWith(':') && !body.endsWith('::')) body = body.slice(0, -1)
  }
  const doubleColon = body.indexOf('::')
  const parseSide = (side: string): number[] =>
    side === '' ? [] : side.split(':').map((token) => parseInt(token, 16))
  if (doubleColon >= 0) {
    const head = parseSide(body.slice(0, doubleColon))
    const tail = parseSide(body.slice(doubleColon + 2))
    const zeros = 8 - head.length - tail.length - queued.length
    groups.push(...head, ...Array(Math.max(0, zeros)).fill(0), ...tail)
  } else {
    groups.push(...parseSide(body))
  }
  groups.push(...queued)
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g) || g < 0 || g > 0xffff)) return null
  return groups
}

function isBlockedIpv6Literal(host: string): boolean {
  const groups = parseIpv6Groups(host)
  if (!groups) return false
  // IPv4-mapped ::ffff:a.b.c.d → 按 IPv4 规则判定
  const isV4Mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff
  if (isV4Mapped) {
    const v4 = `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`
    return isBlockedIpv4Literal(v4)
  }
  // ::1 loopback、::/128 unspecified、::ffff:0:0/96 之外的全零/低值段
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] <= 1) return true
  const first = groups[0]
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true // ff00::/8 multicast
  // 6to4 (2002::/16) 与 Teredo (2001::/32) 可把公网隧道打到私网，保守起见一并阻断
  if (first === 0x2002) return true
  if (first === 0x2001 && groups[1] === 0) return true
  return false
}

function isBlockedIpLiteral(host: string): boolean {
  return isBlockedIpv4Literal(host) || isBlockedIpv6Literal(host.replace(/^\[|\]$/g, ''))
}

export async function assertPublicUrl(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new SsrfBlockedError(`协议 ${url.protocol} 不在允许范围`)
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isBlockedIpLiteral(url.hostname)) {
    throw new SsrfBlockedError(`${host} 为内部/保留地址字面量`)
  }
  if (isIPv4(host) || isIPv6(host)) return // 公网字面量，无需解析
  let addresses: { address: string; family: number }[]
  try {
    addresses = await dnsLookup(host, { all: true, verbatim: true })
  } catch {
    return // 解析失败放行：fetch 自身会以网络错误失败，split-horizon 环境不误伤
  }
  for (const record of addresses) {
    if (isBlockedIpLiteral(record.address)) {
      throw new SsrfBlockedError(`${host} 解析到内部/保留地址 ${record.address}`)
    }
  }
}

function isBinaryContentType(contentType: string): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase()
  if (!type) return false
  if (type.startsWith('text/')) return false
  if (type.includes('json') || type.includes('xml') || type.includes('html')) return false
  if (type === 'application/javascript' || type === 'application/x-javascript') return false
  return true
}

function detectBlockReason(text: string): string | null {
  const head = text.slice(0, 2000)
  for (const pattern of BLOCK_PATTERNS) {
    if (pattern.test(head)) {
      return '页面疑似返回了反爬/验证拦截内容'
    }
  }
  return null
}

export function slugifyUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    const base = `${u.hostname}${u.pathname}`.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return base.slice(0, 60) || 'page'
  } catch {
    return 'page'
  }
}

export function sha1Short(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 8)
}

// 从 content-type 头与 HTML <meta> 声明提取字符集；Node/Electron 为完整 ICU 构建，
// gbk/gb18030/big5 等 TextDecoder 标签原生可用，非法标签回退 utf-8。
// 硬编码 utf-8 会让 GBK 老站点中文静默乱码——比报错更糟。
function resolveCharset(contentType: string, rawBytes: Uint8Array): string {
  const fromHeader = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
  if (fromHeader) return normalizeCharset(fromHeader)
  // meta 声明只可能出现在头部，且 charset 声明本身是 ASCII 兼容字节，用 latin1 扫前 4KB 安全
  const head = new TextDecoder('latin1').decode(rawBytes.slice(0, 4096))
  const fromMeta =
    /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1] ??
    /<meta[^>]+content\s*=\s*["'][^"']*charset=([\w-]+)/i.exec(head)?.[1]
  if (fromMeta) return normalizeCharset(fromMeta)
  return 'utf-8'
}

function normalizeCharset(label: string): string {
  const normalized = label.trim().toLowerCase()
  // 常见误写纠正；其余交给 TextDecoder 自身校验，非法标签构造时抛错再回退
  if (normalized === 'gb2312') return 'gbk'
  try {
    new TextDecoder(normalized)
    return normalized
  } catch {
    return 'utf-8'
  }
}

export interface WebClipFetchResult {
  status: number
  finalUrl: string
  contentType: string
  buffer: Uint8Array
  truncatedDownload: boolean
}

export async function fetchWebPage(
  rawUrl: string,
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
  allowPrivateNetwork = false
): Promise<WebClipFetchResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onOuterAbort = () => controller.abort()
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true })
  try {
    const headers = {
      // Markdown-for-Agents 协商：支持的站点直接返回 Markdown，省去提取损耗
      Accept: 'text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.8, application/json;q=0.7, text/plain;q=0.6, */*;q=0.5',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      'User-Agent': BROWSER_UA
    }
    // 手动逐跳跟随重定向：每一跳（含初始 URL）都必须重新过 SSRF 校验，
    // 否则公网短链/开放重定向可以一步跳进内网绕过全部检查。
    let currentUrl = rawUrl
    let response: Response | null = null
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      const hopUrl = new URL(currentUrl)
      // 协议校验无条件执行（私网豁免只豁免地址段，不豁免 scheme 逃逸）；
      // 公网/私网地址段判定仅在未豁免时进行。
      if (hopUrl.protocol !== 'http:' && hopUrl.protocol !== 'https:') {
        throw new SsrfBlockedError(`重定向目标协议 ${hopUrl.protocol} 不在允许范围`)
      }
      if (!allowPrivateNetwork) {
        await assertPublicUrl(hopUrl)
      }
      const hopResponse = await fetch(hopUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers
      })
      const isRedirect = [301, 302, 303, 307, 308].includes(hopResponse.status)
      const location = hopResponse.headers.get('location')
      if (!isRedirect || !location) {
        response = hopResponse
        break
      }
      // 释放重定向响应体占用的连接资源
      void hopResponse.body?.cancel().catch(() => null)
      if (hop === MAX_REDIRECT_HOPS) {
        throw new Error(`重定向次数超过上限（${MAX_REDIRECT_HOPS}）`)
      }
      currentUrl = new URL(location, hopUrl).toString()
    }
    if (!response) {
      throw new Error('未能获得有效响应')
    }
    const contentType = response.headers.get('content-type') ?? ''
    const reader = response.body?.getReader()
    if (!reader) {
      throw new Error('响应没有可读取的内容流')
    }
    const chunks: Uint8Array[] = []
    let received = 0
    let truncatedDownload = false
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > MAX_RESPONSE_BYTES) {
        truncatedDownload = true
        chunks.push(value.slice(0, value.byteLength - (received - MAX_RESPONSE_BYTES)))
        void reader.cancel().catch(() => null)
        break
      }
      chunks.push(value)
    }
    const merged = new Uint8Array(Math.min(received, MAX_RESPONSE_BYTES))
    let written = 0
    for (const chunk of chunks) {
      merged.set(chunk, written)
      written += chunk.byteLength
    }
    return {
      status: response.status,
      finalUrl: response.url || rawUrl,
      contentType,
      buffer: merged,
      truncatedDownload
    }
  } finally {
    clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onOuterAbort)
  }
}

type HtmlExtraction = { title: string; markdown: string; description: string; extractor: string }

// Webxtract 的置信度未经校准，仅作为保守的回退信号，不当作正确率。
const MIN_WEBXTRACT_BODY_CONFIDENCE = 0.5
const compactText = (text: string): string => text.replace(/\s+/gu, '')

function mainRegion(document: ReturnType<typeof import('linkedom').parseHTML>['document']) {
  const articles = document.querySelectorAll('article')
  const mains = document.querySelectorAll('main, [role="main"]')
  // 多 article 常见于论坛/聚合页，不将其中一个条目误当作整页正文。
  if (articles.length > 1) return undefined
  return articles.length === 1 ? articles[0] : mains.length === 1 ? mains[0] : undefined
}

/**
 * 核验最终 Markdown（而非模型的 bodyText 中间结果）。富文本转换可能漏掉重复列表项；
 * 逐块按原顺序查找能检测重复、遗漏和乱序。无明确语义正文区域则保留 Defuddle。
 */
function preservesMainBlocks(document: ReturnType<typeof import('linkedom').parseHTML>['document'], renderedText: string, title: string): boolean {
  const main = mainRegion(document)
  if (!main) return false
  const body = compactText(renderedText)
  const headline = compactText(title)
  const selector = 'p, h1, h2, h3, h4, h5, h6, li, pre, blockquote, td, th, figcaption'
  const blocks = main.querySelectorAll(selector)
  if (blocks.length === 0 || blocks.length > 2000) return false
  let cursor = 0
  let checked = 0
  for (const block of blocks) {
    if (block.closest('nav, footer, aside, [hidden], [aria-hidden="true"], script, style, noscript')) continue
    if (block.querySelector(selector)) continue // 仅检查叶子块，避免嵌套列表被重复计数
    const text = compactText(block.textContent ?? '')
    if (!text || (block.tagName === 'H1' && text === headline)) continue
    const index = body.indexOf(text, cursor)
    if (index < 0) return false
    cursor = index + text.length
    checked += 1
  }
  return checked > 0
}

/** 纯本地提取：只分类原文块并转 Markdown；不调用生成式模型、不执行网页脚本。 */
async function extractWithWebxtract(
  rawHtml: string,
  finalUrl: string,
  document: ReturnType<typeof import('linkedom').parseHTML>['document'],
  visibleChars: number
): Promise<HtmlExtraction | null> {
  try {
    // 无法验证原文区域的页面直接使用旧引擎，避免额外解析和论坛误判。
    if (!mainRegion(document)) return null
    const { extract } = await importEsm<typeof import('webxtract')>('webxtract')
    const result = await extract(rawHtml, { url: finalUrl, formats: ['text', 'markdown'] })
    const markdown = result.markdown?.trim() ?? ''
    const bodyText = result.bodyText?.trim() ?? ''
    const title = result.title?.trim() ?? ''
    // 早期版本的富文本提取仍属实验性：仅对可信文章启用。
    // 文档、讨论、列表等非文章继续交给现有站点适配器。
    if (!result.isArticle || result.extractorType !== 'article' || !title || !bodyText || !markdown ||
        !Number.isFinite(result.bodyConfidence) || result.bodyConfidence < MIN_WEBXTRACT_BODY_CONFIDENCE ||
        detectBlockReason(markdown)) return null
    const coverage = visibleChars > 0 ? compactText(bodyText).length / visibleChars : 1
    if (visibleChars >= LOW_COVERAGE_MIN_VISIBLE && coverage < LOW_COVERAGE_RATIO) return null
    if (result.description && result.description.length > bodyText.length) return null
    // Markdown 只在无脚本的 DOM 中解析作文本核验，不执行或展示其 HTML。
    const { parseHTML } = await importEsm<typeof import('linkedom')>('linkedom')
    const rendered = parseHTML(`<html><body>${marked.parse(markdown, { async: false })}</body></html>`).document
    for (const node of rendered.querySelectorAll('script,style,noscript')) node.remove()
    if (!preservesMainBlocks(document, rendered.body.textContent ?? '', title)) return null
    return { title, markdown, description: result.description ?? '', extractor: 'webxtract' }
  } catch {
    // 安装/加载、HTML 大小或模型解析异常均不影响现有工具可用性。
    return null
  }
}

export interface WebClipCaptureSuccess {
  kind: 'ok'
  finalUrl: string
  title: string
  markdown: string
  extractor: string
  status: number
  warnings: string[]
  totalChars: number
}

export interface WebClipCaptureFailure {
  kind: 'error'
  error: string
  status?: number
  contentType?: string
}

export type WebClipCaptureResult = WebClipCaptureSuccess | WebClipCaptureFailure

/**
 * 抓取 URL 并提取正文为 Markdown。失败返回 kind:'error' 与面向用户的错误文案；
 * 成功返回正文 + 诚实失败警告列表（调用方自行决定是否展示）。
 */
export async function captureWebPage(
  rawUrl: string,
  options: { timeoutMs?: number; signal?: AbortSignal; allowPrivateNetwork?: boolean } = {}
): Promise<WebClipCaptureResult> {
  const timeoutMs = options.timeoutMs ?? 30000

  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawUrl)
  } catch {
    return { kind: 'error', error: `无效 URL: ${rawUrl}` }
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { kind: 'error', error: `仅支持 http/https URL，收到 ${parsedUrl.protocol}` }
  }

  let page: WebClipFetchResult
  try {
    page = await fetchWebPage(rawUrl, timeoutMs, options.signal, options.allowPrivateNetwork === true)
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      return { kind: 'error', error: err.message }
    }
    const msg = err instanceof Error ? err.message : String(err)
    if (options.signal?.aborted) return { kind: 'error', error: '已被取消' }
    if (msg.includes('abort')) return { kind: 'error', error: `抓取超时（${Math.round(timeoutMs / 1000)}s）或连接被中断` }
    return { kind: 'error', error: `网络请求失败: ${msg}` }
  }

  if (page.status >= 400) {
    return { kind: 'error', error: `HTTP ${page.status}（${page.finalUrl}）`, status: page.status }
  }

  if (isBinaryContentType(page.contentType)) {
    const type = page.contentType.split(';')[0].trim() || '未知类型'
    return {
      kind: 'error',
      error:
        `该 URL 返回的是二进制内容（${type}），无法提取正文。` +
        (type.includes('pdf') ? 'PDF 可尝试下载到本地后用文件工具阅读。' : '如需此文件可下载到本地。'),
      status: page.status,
      contentType: type
    }
  }

  const charset = resolveCharset(page.contentType, page.buffer)
  const rawText = new TextDecoder(charset).decode(page.buffer)
  const contentTypeLower = page.contentType.toLowerCase()
  const isHtml = contentTypeLower.includes('html') || contentTypeLower.includes('xhtml')
  const isJson = contentTypeLower.includes('json')

  let title = ''
  let markdown = ''
  let extractor = 'raw'
  let description = ''
  // 页面可见文本规模基线：用于提取覆盖率判定（短页面提取完整≠提取失败）。
  // 仅 HTML 分支在解析时填充。
  let visibleChars = 0

  if (isHtml) {
    try {
      const { parseHTML } = await importEsm<typeof import('linkedom')>('linkedom')
      const { document } = parseHTML(rawText)
      // 基线必须在任一提取器修改 DOM 前计算，避免低覆盖率判断被污染。
      try {
        const body = document.body
        visibleChars = compactText(body?.textContent ?? '').length
        for (const el of body?.querySelectorAll('script,style,noscript') ?? []) {
          if (!el.parentElement?.closest('script,style,noscript')) {
            visibleChars -= compactText(el.textContent ?? '').length
          }
        }
        visibleChars = Math.max(0, visibleChars)
      } catch {
        visibleChars = 0
      }

      const preferred = await extractWithWebxtract(rawText, page.finalUrl, document, visibleChars)
      if (preferred) {
        ({ title, markdown, description, extractor } = preferred)
      } else {
        // 保留原有 Defuddle DOM 兼容处理、站点特化与 Markdown 转换。
        const doc = document as unknown as Record<string, unknown> & { URL: string }
        if (!doc.styleSheets) doc.styleSheets = []
        const view = doc.defaultView as { getComputedStyle?: unknown } | undefined
        if (view && !view.getComputedStyle) view.getComputedStyle = () => ({ display: '' })
        doc.URL = page.finalUrl
        const mod = await importEsm<{ Defuddle: (input: unknown, url?: string, options?: Record<string, unknown>) => Promise<Record<string, unknown>> }>('defuddle/node')
        const result = await mod.Defuddle(doc, page.finalUrl, { markdown: true })
        markdown = typeof result.contentMarkdown === 'string' && result.contentMarkdown.trim()
          ? result.contentMarkdown
          : typeof result.content === 'string' ? result.content : ''
        title = typeof result.title === 'string' ? result.title : ''
        description = typeof result.description === 'string' ? result.description : ''
        extractor = typeof result.extractorType === 'string' ? result.extractorType : 'defuddle'
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { kind: 'error', error: `正文提取失败: ${msg}`, status: page.status }
    }
  } else if (isJson) {
    try {
      markdown = '```json\n' + JSON.stringify(JSON.parse(rawText), null, 2) + '\n```'
    } catch {
      markdown = rawText
    }
    title = parsedUrl.hostname
  } else {
    // text/markdown、text/plain 及未知文本类型直通
    markdown = rawText
    title = parsedUrl.hostname
  }

  markdown = markdown.trim()

  // 诚实失败检测：拦截页 / 提取覆盖率过低 / 只剩简介——明确告知而不是静默返回垃圾。
  // 不用固定长度阈值：短页面提取完整是合法的，误报会训练使用者忽略全部警告。
  const warnings: string[] = []
  const blockReason = detectBlockReason(markdown)
  if (blockReason) warnings.push(blockReason)
  if (isHtml) {
    const coverage = visibleChars > 0 ? markdown.replace(/\s+/g, '').length / visibleChars : 1
    if (markdown.length === 0) {
      if (visibleChars < LOW_COVERAGE_MIN_VISIBLE) {
        warnings.push('未提取到正文且页面本身几乎没有可见文本，该页面可能依赖 JavaScript 渲染（SPA），无法执行 JS')
      } else {
        warnings.push('页面有可见内容但未提取到正文，正文提取器在该站点上失效')
      }
    } else if (description && description.length > markdown.length) {
      warnings.push('提取内容比页面简介还短，疑似付费墙或需要登录')
    } else if (visibleChars >= LOW_COVERAGE_MIN_VISIBLE && coverage < LOW_COVERAGE_RATIO) {
      warnings.push(`提取内容仅覆盖页面可见文本的约 ${Math.round(coverage * 100)}%，可能只拿到了页面碎片（导航/页脚）或正文提取不完整`)
    }
  }
  if (page.truncatedDownload) {
    warnings.push(`响应体超过 ${Math.round(MAX_RESPONSE_BYTES / 1024 / 1024)}MB，下载已截断`)
  }

  return {
    kind: 'ok',
    finalUrl: page.finalUrl,
    title,
    markdown,
    extractor,
    status: page.status,
    warnings,
    totalChars: markdown.length
  }
}
