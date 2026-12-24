/**
 * 决定性动作词表：识别 click/type 目标元素的不可逆后果。
 *
 * 域名×动作类型的权限粒度过粗（关注与发布都是 click），因此按快照中的元素文本
 * 做确定性分类。命中后即使域名已授权或处于 bypass 也仍逐次确认。
 *
 * 收录原则：只收不可逆或对外产生后果的动作；英文短词按单词边界、中文按子串匹配；
 * 倾向复合词（buy now/send message）以降低误报。
 */

export type ConsequentialCategory = 'payment' | 'publish' | 'destructive' | 'authorization' | 'financial'

export interface ConsequentialMatch {
  category: ConsequentialCategory
  matched: string
  label: string
}

interface VocabEntry {
  category: ConsequentialCategory
  label: string
  /** 中文子串与英文多词短语（统一小写比较）。 */
  terms: readonly string[]
  /** 需要英文单词边界匹配的短词条目（防止 payment 误命中 pay）。 */
  wordBoundaryTerms?: readonly string[]
}

const VOCAB: readonly VocabEntry[] = [
  {
    category: 'payment',
    label: '支付/订单',
    terms: [
      '支付', '付款', '确认订单', '提交订单', '立即购买', '立即抢购', '去结算', '结算', '转账', '汇款', '充值', '提现',
      'pay now', 'checkout', 'place order', 'confirm order', 'buy now', 'purchase', 'transfer money', 'send money', 'withdraw', 'top up'
    ],
    wordBoundaryTerms: ['pay']
  },
  {
    category: 'publish',
    label: '发布/外发',
    terms: [
      '发布', '发表', '发帖', '发推', '推文', '发送邮件', '发邮件', '寄出', '提交申请', '提交审核',
      'publish', 'post now', 'tweet', 'send email', 'send message', 'submit application', 'submit review'
    ]
  },
  {
    category: 'destructive',
    label: '删除/销毁',
    terms: [
      '删除', '删帖', '注销', '清空购物车', '永久删除', '彻底删除', '解除绑定', '解绑',
      'delete', 'remove permanently', 'deactivate', 'delete account', 'unbind', 'destroy'
    ]
  },
  {
    category: 'authorization',
    label: '授权/共享',
    terms: [
      '授权', '允许访问', '同意授权', '分享屏幕', '共享屏幕',
      'authorize', 'grant access', 'allow access', 'share screen', 'share location'
    ]
  },
  {
    category: 'financial',
    label: '交易/理财',
    terms: [
      '买入', '卖出', '确认买入', '确认卖出', '立即买入', '立即卖出',
      'buy shares', 'sell shares', 'buy stock', 'sell stock', 'place trade', 'confirm trade'
    ]
  }
]

export interface ConsequentialElementInput {
  text?: string | null
  ariaLabel?: string | null
  tag?: string | null
  href?: string | null
}

/** 英文单词边界匹配。 */
function matchesWordBoundary(text: string, term: string): boolean {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('\\b' + escaped + '\\b', 'i').test(text)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const CJK_RX = /[\u4e00-\u9fff]/
const CONTENT_METADATA_PATTERNS: readonly RegExp[] = [
  /\d+\s*(?:秒|分钟|小时|天|周|个月|年)前/,
  /\d+\s*(?:阅读|浏览|评论|赞|点赞|收藏|转发)/,
  /\d{4}[-/年]\d{1,2}/
]
const LINK_BLOCK_PUNCTUATION_RX = /[，。！？；：|·]/
const EDGE_DECORATION_RX = /^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu

/** 明显非操作语义的状态/时间/名词描述短语：先剥离再匹配词表，避免误伤同时保留其余真实动作词（如「删除已发布文章」仍命中「删除」）。 */
const DESCRIPTIVE_PHRASES: readonly string[] = [
  'authorization settings',
  'payment methods',
  'payment history',
  'payment settings',
  'payment method',
  'publish date',
  'published',
  'authorized',
  'deleted',
  'paid',
  '前发布',
  '发布于',
  '发布时间',
  '发布日期',
  '已发布',
  '未发布',
  '待发布',
  '发布会',
  '发布者',
  '发布人',
  '发表于',
  '已发表',
  '发表时间',
  '已支付',
  '未支付',
  '待支付',
  '支付方式',
  '支付设置',
  '支付密码',
  '支付记录',
  '支付协议',
  '支付说明',
  '支付宝',
  '微信支付',
  '已付款',
  '待付款',
  '未付款',
  '付款方式',
  '付款记录',
  '已结算',
  '结算方式',
  '结算记录',
  '转账记录',
  '充值记录',
  '提现记录',
  '已删除',
  '删除记录',
  '删除说明',
  '已注销',
  '注销说明',
  '已授权',
  '授权管理',
  '授权协议',
  '授权说明',
  '授权记录',
  '买入价',
  '卖出价',
  '买入记录',
  '卖出记录',
  '已买入',
  '已卖出'
]

function isNavigableLink(tag?: string | null, href?: string | null): boolean {
  if (!tag || tag.trim().toLowerCase() !== 'a') return false
  if (!href) return false
  const trimmed = href.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('#')) return false
  if (/^javascript:/i.test(trimmed)) return false
  return true
}

function normalizeLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

function stripDescriptivePhrases(text: string): string {
  let result = text
  for (const phrase of DESCRIPTIVE_PHRASES) {
    if (CJK_RX.test(phrase)) {
      if (result.includes(phrase)) result = result.split(phrase).join(' ')
    } else {
      const rx = new RegExp('\\b' + escapeRegExp(phrase) + '\\b', 'gi')
      result = result.replace(rx, ' ')
    }
  }
  return result.replace(/\s+/g, ' ').trim()
}

function looksLikeContentMetadata(text: string): boolean {
  if (CONTENT_METADATA_PATTERNS.some((rx) => rx.test(text))) return true
  if (text.includes('。')) return true
  const commas = text.match(/[，,]/g)
  return Boolean(commas && commas.length >= 2)
}

function matchLinkLabel(
  cleaned: string,
  options?: { isAiPane?: boolean }
): ConsequentialMatch | null {
  const trimmed = cleaned.replace(EDGE_DECORATION_RX, '').trim()
  if (!trimmed) return null
  const hasCjk = CJK_RX.test(trimmed)
  if (hasCjk ? trimmed.length > 12 : trimmed.length > 24) return null
  if (LINK_BLOCK_PUNCTUATION_RX.test(trimmed)) return null

  const wordCount = hasCjk ? 0 : trimmed.split(/\s+/).filter(Boolean).length

  for (const entry of VOCAB) {
    for (const term of entry.terms) {
      if (options?.isAiPane && term === 'send message') continue
      const lowerTerm = term.toLowerCase()
      const escaped = escapeRegExp(lowerTerm)
      if (CJK_RX.test(lowerTerm)) {
        const tightCjk = new RegExp(`^(?:立即|马上|确认|继续|前往|去|点击|一键|我要)?${escaped}(?:按钮|操作)?$`)
        if (tightCjk.test(trimmed)) {
          return { category: entry.category, matched: term, label: entry.label }
        }
      } else {
        if (trimmed === lowerTerm) {
          return { category: entry.category, matched: term, label: entry.label }
        }
        const prefixEn = new RegExp(`^(?:confirm|click to|go to|proceed to)\\s+${escaped}$`, 'i')
        if (prefixEn.test(trimmed)) {
          return { category: entry.category, matched: term, label: entry.label }
        }
        if (wordCount <= 3 && matchesWordBoundary(trimmed, lowerTerm)) {
          return { category: entry.category, matched: term, label: entry.label }
        }
      }
    }
    if (entry.wordBoundaryTerms) {
      for (const term of entry.wordBoundaryTerms) {
        const lowerTerm = term.toLowerCase()
        if (trimmed === lowerTerm || (wordCount <= 3 && matchesWordBoundary(trimmed, lowerTerm))) {
          return { category: entry.category, matched: term, label: entry.label }
        }
      }
    }
  }
  return null
}

function matchControlLabel(
  cleaned: string,
  options?: { isAiPane?: boolean }
): ConsequentialMatch | null {
  if (!cleaned) return null
  const hasCjk = CJK_RX.test(cleaned)
  if (hasCjk ? cleaned.length > 32 : cleaned.length > 64) return null

  for (const entry of VOCAB) {
    for (const term of entry.terms) {
      if (options?.isAiPane && term === 'send message') continue
      if (cleaned.includes(term.toLowerCase())) {
        return { category: entry.category, matched: term, label: entry.label }
      }
    }
    if (entry.wordBoundaryTerms) {
      for (const term of entry.wordBoundaryTerms) {
        if (matchesWordBoundary(cleaned, term.toLowerCase())) {
          return { category: entry.category, matched: term, label: entry.label }
        }
      }
    }
  }
  return null
}

/**
 * 在元素上下文（tag/href/text/ariaLabel）或纯文本中识别决定性动作。
 * 返回首个命中；无命中返回 null。
 * 当 options.isAiPane 为 true 时豁免 'send message'（允许 Web AI 面板纳入正常域名授权记忆）。
 */
export function detectConsequentialAction(
  input: string | ConsequentialElementInput | undefined | null,
  options?: { isAiPane?: boolean }
): ConsequentialMatch | null {
  if (!input) return null

  const structured: ConsequentialElementInput =
    typeof input === 'string' ? { text: input } : input
  const navigable = isNavigableLink(structured.tag, structured.href)
  const candidates = [structured.text, structured.ariaLabel]

  for (const raw of candidates) {
    if (!raw) continue
    const normalized = normalizeLabel(raw)
    if (!normalized) continue
    if (looksLikeContentMetadata(normalized)) continue
    const cleaned = stripDescriptivePhrases(normalized)
    if (!cleaned) continue
    const match = navigable
      ? matchLinkLabel(cleaned, options)
      : matchControlLabel(cleaned, options)
    if (match) return match
  }
  return null
}
