/**
 * 纯函数工具：.canvas (JSON Canvas 1.0 + MultiDeck v3) 解析、校验、V1/V2 迁移、
 * 通用副本导出、几何与依赖摘要计算。零 DOM 依赖。
 */
import {
  MULTIDECK_CANVAS_VERSION,
  type CanvasAiConfig,
  type CanvasAiInputRef,
  type CanvasAiModality,
  type CanvasAiOutputMode,
  type CanvasAiTarget,
  type CanvasAiVersion,
  type CanvasColor,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasEnd,
  type CanvasFileNode,
  type CanvasGroupNode,
  type CanvasInputRole,
  type CanvasLinkNode,
  type CanvasNode,
  type CanvasNodeMultideck,
  type CanvasParseResult,
  type CanvasSide,
  type CanvasTextNode
} from '../types/canvas'

const VALID_SIDES = new Set<CanvasSide>(['top', 'right', 'bottom', 'left'])
const VALID_ENDS = new Set<CanvasEnd>(['none', 'arrow'])
const VALID_BG_STYLES = new Set(['cover', 'ratio', 'repeat'])
const VALID_OUTPUT_MODES = new Set<CanvasAiOutputMode>(['text', 'file', 'map', 'image', 'video'])
const VALID_MODALITIES = new Set<CanvasAiModality>(['text', 'image', 'video'])
const VALID_ROLES = new Set<CanvasInputRole>([
  'context',
  'prompt',
  'ref_image',
  'style_ref',
  'first_frame',
  'last_frame',
  'video',
  'audio'
])

const NODE_KNOWN_KEYS = new Set([
  'id',
  'type',
  'x',
  'y',
  'width',
  'height',
  'color',
  'text',
  'file',
  'subpath',
  'url',
  'label',
  'background',
  'backgroundStyle',
  'multideck'
])

const EDGE_KNOWN_KEYS = new Set([
  'id',
  'fromNode',
  'fromSide',
  'fromEnd',
  'toNode',
  'toSide',
  'toEnd',
  'color',
  'label',
  'multideck'
])

const DOC_KNOWN_KEYS = new Set(['nodes', 'edges', 'multideck'])

// 大小写折叠只用于 Windows，避免不同文件共享历史、保存队列或生成结果。
export function canvasPathKey(value: string, platform: string): string {
  const normalized = value.replace(/\\/g, '/').replace(/\/+$/, '')
  return platform === 'win32' ? normalized.toLowerCase() : normalized
}

export function createEmptyCanvasDocument(): CanvasDocument {
  return {
    nodes: [],
    edges: [],
    multideck: { version: MULTIDECK_CANVAS_VERSION }
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function isSafeCanvasRelativePath(rawPath: string): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false
  if (hasControlChar(rawPath)) return false
  if (/^[a-zA-Z]:[\\/]/.test(rawPath) || rawPath.startsWith('/') || rawPath.startsWith('\\')) return false
  const posix = rawPath.replace(/\\/g, '/')
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(posix)) return false
  const segments = posix.split('/')
  if (segments.some((s) => s === '..')) return false
  return true
}

function collectExtras(
  source: Record<string, unknown>,
  knownKeys: Set<string>
): Record<string, unknown> | undefined {
  const extras: Record<string, unknown> = {}
  let count = 0
  for (const [k, v] of Object.entries(source)) {
    if (!knownKeys.has(k)) {
      extras[k] = v
      count++
    }
  }
  return count > 0 ? extras : undefined
}

function normalizeLegacyModelToTarget(modelName: string): CanvasAiTarget {
  const lower = modelName.toLowerCase()
  if (['chatgpt', 'gemini', '豆包', 'doubao', 'kimi', 'qwen', 'yuanbao', 'grok'].includes(lower)) {
    const platformId = lower === '豆包' ? 'doubao' : lower
    return { kind: 'web', platformId, label: modelName }
  }
  return { kind: 'api', providerId: 'custom', modelId: modelName, label: modelName }
}

function normalizeTarget(raw: unknown): CanvasAiTarget | null {
  if (typeof raw === 'string' && raw.trim()) {
    return normalizeLegacyModelToTarget(raw.trim())
  }
  if (!isRecord(raw)) return null
  if (raw.kind === 'web' && typeof raw.platformId === 'string' && raw.platformId.trim()) {
    return {
      kind: 'web',
      platformId: raw.platformId.trim(),
      ...(typeof raw.label === 'string' ? { label: raw.label } : {})
    }
  }
  if (
    raw.kind === 'api' &&
    typeof raw.providerId === 'string' &&
    raw.providerId.trim() &&
    typeof raw.modelId === 'string' &&
    raw.modelId.trim()
  ) {
    return {
      kind: 'api',
      providerId: raw.providerId.trim(),
      modelId: raw.modelId.trim(),
      ...(typeof raw.label === 'string' ? { label: raw.label } : {})
    }
  }
  return null
}

function normalizeInputs(raw: unknown, warnings: string[], nodeId: string): CanvasAiInputRef[] {
  if (!Array.isArray(raw)) return []
  const out: CanvasAiInputRef[] = []
  raw.forEach((item, index) => {
    if (typeof item === 'string' && item.trim()) {
      out.push({
        id: `in_${nodeId}_${index}`,
        nodeId: item.trim(),
        role: 'context',
        scope: 'full'
      })
      return
    }
    if (isRecord(item) && typeof item.nodeId === 'string' && item.nodeId.trim()) {
      const role = typeof item.role === 'string' && VALID_ROLES.has(item.role as CanvasInputRole)
        ? (item.role as CanvasInputRole)
        : 'context'
      out.push({
        id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `in_${nodeId}_${index}`,
        nodeId: item.nodeId.trim(),
        role,
        ...(typeof item.scope === 'string' ? { scope: item.scope } : {}),
        ...(typeof item.digest === 'string' ? { digest: item.digest } : {})
      })
      return
    }
    warnings.push(`节点 ${nodeId} 存在无法识别的输入引用 #${index + 1}，已跳过`)
  })
  return out
}

function normalizeConfig(raw: Record<string, unknown>, warnings: string[], nodeId: string): CanvasAiConfig {
  const target = normalizeTarget(raw.target ?? raw.model) ?? {
    kind: 'api',
    providerId: 'unknown',
    modelId: 'unassigned',
    label: '待选择模型'
  }
  const outputRaw = typeof raw.output === 'string' ? raw.output : 'text'
  const output: CanvasAiOutputMode = VALID_OUTPUT_MODES.has(outputRaw as CanvasAiOutputMode)
    ? (outputRaw as CanvasAiOutputMode)
    : 'text'
  return {
    target,
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    output,
    inputs: normalizeInputs(raw.inputs, warnings, nodeId),
    ...(isRecord(raw.options) ? { options: raw.options } : {})
  }
}

function normalizeVersion(raw: unknown, warnings: string[], nodeId: string, fallbackId: string): CanvasAiVersion | null {
  if (!isRecord(raw)) return null
  const cfg = normalizeConfig(raw, warnings, nodeId)
  return {
    versionId: typeof raw.versionId === 'string' && raw.versionId.trim() ? raw.versionId : fallbackId,
    ...cfg,
    ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
    ...(typeof raw.file === 'string' ? { file: raw.file } : {}),
    ...(typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? { createdAt: raw.createdAt } : {})
  }
}

function normalizeNodeMultideck(
  rawNode: Record<string, unknown>,
  rawMd: unknown,
  nodeId: string,
  warnings: string[],
  versionHint: 'plain' | 'v1' | 'v2' | 'v3'
): { multideck?: CanvasNodeMultideck; migrated?: 'v1' | 'v2' } {
  if (!isRecord(rawMd)) return {}
  const groupId = typeof rawMd.groupId === 'string' && rawMd.groupId.trim() ? rawMd.groupId.trim() : undefined

  if (rawMd.kind === 'excerpt' && isRecord(rawMd.source)) {
    const src = rawMd.source
    const srcType = src.type === 'file' || src.type === 'web-ai' || src.type === 'browser' || src.type === 'session'
      ? src.type
      : 'file'
    return {
      multideck: {
        kind: 'excerpt',
        source: {
          type: srcType,
          ...(typeof src.path === 'string' ? { path: src.path } : {}),
          ...(typeof src.platform === 'string' ? { platform: src.platform } : {}),
          ...(typeof src.url === 'string' ? { url: src.url } : {}),
          ...(typeof src.capturedAt === 'string' ? { capturedAt: src.capturedAt } : {}),
          ...(typeof src.title === 'string' ? { title: src.title } : {})
        },
        ...(groupId ? { groupId } : {})
      }
    }
  }

  // V3 standard ai-node
  if (rawMd.kind === 'ai-node') {
    const modality: CanvasAiModality =
      typeof rawMd.modality === 'string' && VALID_MODALITIES.has(rawMd.modality as CanvasAiModality)
        ? (rawMd.modality as CanvasAiModality)
        : 'text'
    const current = normalizeVersion(rawMd.current, warnings, nodeId, 'v1')
    const draft = isRecord(rawMd.draft) ? normalizeConfig(rawMd.draft, warnings, nodeId) : null
    const history: CanvasAiVersion[] = Array.isArray(rawMd.history)
      ? rawMd.history
          .map((h, i) => normalizeVersion(h, warnings, nodeId, `h${i + 1}`))
          .filter((h): h is CanvasAiVersion => h !== null)
      : []
    return {
      multideck: {
        kind: 'ai-node',
        modality,
        current,
        draft,
        history,
        ...(rawMd.editing === true ? { editing: true } : {}),
        ...(rawMd.tweakOpen === true ? { tweakOpen: true } : {}),
        ...(typeof rawMd.error === 'string' && rawMd.error ? { error: rawMd.error } : {}),
        ...(rawMd.needsReview === true ? { needsReview: true } : {}),
        ...(groupId ? { groupId } : {})
      }
    }
  }

  // V2 prototype migration: kind: 'ai-text' | 'ai-image', versions[], index, editing
  if (rawMd.kind === 'ai-text' || rawMd.kind === 'ai-image' || Array.isArray(rawMd.versions)) {
    const modality: CanvasAiModality = rawMd.kind === 'ai-image' || rawMd.output === 'image' ? 'image' : 'text'
    const versions = Array.isArray(rawMd.versions)
      ? rawMd.versions
          .map((v, i) => normalizeVersion(v, warnings, nodeId, `v${i + 1}`))
          .filter((v): v is CanvasAiVersion => v !== null)
      : []
    const idx = typeof rawMd.index === 'number' && Number.isInteger(rawMd.index) ? rawMd.index : versions.length - 1
    const current = idx >= 0 && idx < versions.length ? versions[idx] : null
    const history = versions.filter((_, i) => i !== idx)
    const draft = rawMd.editing === true || !current ? normalizeConfig(rawMd, warnings, nodeId) : null
    return {
      migrated: 'v2',
      multideck: {
        kind: 'ai-node',
        modality,
        current,
        draft,
        history,
        editing: rawMd.editing === true || !current,
        needsReview: true,
        ...(groupId ? { groupId } : {})
      }
    }
  }

  // V1 prototype migration: only model/prompt/inputs
  if (typeof rawMd.model === 'string' || typeof rawMd.prompt === 'string' || versionHint === 'v1') {
    const cfg = normalizeConfig(rawMd, warnings, nodeId)
    const hasContent =
      (typeof rawNode.text === 'string' && rawNode.text.length > 0) ||
      (typeof rawNode.file === 'string' && rawNode.file.length > 0)
    const current: CanvasAiVersion | null = hasContent
      ? {
          versionId: 'v1',
          ...cfg,
          ...(typeof rawNode.text === 'string' ? { text: rawNode.text } : {}),
          ...(typeof rawNode.file === 'string' ? { file: rawNode.file } : {})
        }
      : null
    return {
      migrated: 'v1',
      multideck: {
        kind: 'ai-node',
        modality: 'text',
        current,
        draft: current ? null : cfg,
        history: [],
        editing: !current,
        needsReview: true,
        ...(groupId ? { groupId } : {})
      }
    }
  }

  if (groupId) {
    return { multideck: { groupId } }
  }
  return {}
}

export function parseCanvasDocument(raw: string): CanvasParseResult {
  let parsed: unknown
  try {
    const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
    parsed = JSON.parse(clean)
  } catch (err) {
    return {
      ok: false,
      error: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
      raw
    }
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: '画布文件根节点必须是 JSON 对象', raw }
  }
  if (parsed.nodes !== undefined && !Array.isArray(parsed.nodes)) {
    return { ok: false, error: '画布 nodes 字段必须是数组', raw }
  }
  if (parsed.edges !== undefined && !Array.isArray(parsed.edges)) {
    return { ok: false, error: '画布 edges 字段必须是数组', raw }
  }

  const warnings: string[] = []
  const rawMd = isRecord(parsed.multideck) ? parsed.multideck : undefined
  const versionNum = typeof rawMd?.version === 'number' ? rawMd.version : undefined

  if (versionNum !== undefined && versionNum > MULTIDECK_CANVAS_VERSION) {
    return {
      ok: false,
      error: `画布扩展版本 (${versionNum}) 高于当前应用支持版本 (${MULTIDECK_CANVAS_VERSION})，已进入只读保护`,
      raw
    }
  }

  let migratedFrom: 'plain' | 'v1' | 'v2' | undefined =
    versionNum === undefined ? 'plain' : versionNum === 1 ? 'v1' : versionNum === 2 ? 'v2' : undefined
  const versionHint = versionNum === 1 ? 'v1' : versionNum === 2 ? 'v2' : versionNum === 3 ? 'v3' : 'plain'

  const nodes: CanvasNode[] = []
  const seenIds = new Set<string>()
  const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes : []

  for (let i = 0; i < rawNodes.length; i++) {
    const item = rawNodes[i]
    if (!isRecord(item)) {
      return { ok: false, error: `nodes[${i}] 不是合法对象`, raw }
    }
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : ''
    if (!id) return { ok: false, error: `nodes[${i}] 缺少有效 id`, raw }
    if (seenIds.has(id)) return { ok: false, error: `发现重复节点 id: ${id}`, raw }
    seenIds.add(id)

    const x = Number(item.x)
    const y = Number(item.y)
    const width = Number(item.width)
    const height = Number(item.height)
    if (![x, y, width, height].every((v) => Number.isFinite(v))) {
      return { ok: false, error: `节点 ${id} 坐标或尺寸非法`, raw }
    }
    if (width <= 0 || height <= 0) {
      return { ok: false, error: `节点 ${id} 宽高必须为正数`, raw }
    }

    const base = {
      id,
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
      ...(typeof item.color === 'string' ? { color: item.color as CanvasColor } : {})
    }
    const { multideck, migrated } = normalizeNodeMultideck(item, item.multideck, id, warnings, versionHint)
    if (migrated && (!migratedFrom || migratedFrom === 'plain')) {
      migratedFrom = migrated
    }
    const extras = collectExtras(item, NODE_KNOWN_KEYS)

    if (item.type === 'text') {
      const node: CanvasTextNode = {
        ...base,
        type: 'text',
        text: typeof item.text === 'string' ? item.text : '',
        ...(multideck ? { multideck } : {}),
        ...(extras ? { extras } : {})
      }
      nodes.push(node)
    } else if (item.type === 'file') {
      const file = typeof item.file === 'string' ? item.file.replace(/\\/g, '/') : ''
      if (!isSafeCanvasRelativePath(file)) {
        return { ok: false, error: `节点 ${id} 包含非法文件路径: ${file}`, raw }
      }
      const node: CanvasFileNode = {
        ...base,
        type: 'file',
        file,
        ...(typeof item.subpath === 'string' ? { subpath: item.subpath } : {}),
        ...(multideck ? { multideck } : {}),
        ...(extras ? { extras } : {})
      }
      nodes.push(node)
    } else if (item.type === 'link') {
      const url = typeof item.url === 'string' ? item.url : ''
      const node: CanvasLinkNode = {
        ...base,
        type: 'link',
        url,
        ...(multideck ? { multideck } : {}),
        ...(extras ? { extras } : {})
      }
      nodes.push(node)
    } else if (item.type === 'group') {
      const bgStyle =
        typeof item.backgroundStyle === 'string' && VALID_BG_STYLES.has(item.backgroundStyle)
          ? (item.backgroundStyle as 'cover' | 'ratio' | 'repeat')
          : undefined
      if (typeof item.background === 'string' && item.background && !isSafeCanvasRelativePath(item.background)) {
        warnings.push(`分组 ${id} 的背景路径不安全，已忽略`)
      }
      const node: CanvasGroupNode = {
        ...base,
        type: 'group',
        ...(typeof item.label === 'string' ? { label: item.label } : {}),
        ...(typeof item.background === 'string' && isSafeCanvasRelativePath(item.background)
          ? { background: item.background.replace(/\\/g, '/') }
          : {}),
        ...(bgStyle ? { backgroundStyle: bgStyle } : {}),
        ...(multideck ? { multideck } : {}),
        ...(extras ? { extras } : {})
      }
      nodes.push(node)
    } else {
      return { ok: false, error: `节点 ${id} 使用未知类型: ${String(item.type)}`, raw }
    }
  }

  const edges: CanvasEdge[] = []
  const edgeIds = new Set<string>()
  const rawEdges = Array.isArray(parsed.edges) ? parsed.edges : []
  for (let i = 0; i < rawEdges.length; i++) {
    const item = rawEdges[i]
    if (!isRecord(item)) return { ok: false, error: `edges[${i}] 不是合法对象`, raw }
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : ''
    if (!id) return { ok: false, error: `edges[${i}] 缺少有效 id`, raw }
    if (edgeIds.has(id)) return { ok: false, error: `发现重复连线 id: ${id}`, raw }
    edgeIds.add(id)

    const fromNode = typeof item.fromNode === 'string' ? item.fromNode : ''
    const toNode = typeof item.toNode === 'string' ? item.toNode : ''
    if (!seenIds.has(fromNode) || !seenIds.has(toNode)) {
      return { ok: false, error: `连线 ${id} 引用了不存在的节点端点`, raw }
    }
    const fromSide =
      typeof item.fromSide === 'string' && VALID_SIDES.has(item.fromSide as CanvasSide)
        ? (item.fromSide as CanvasSide)
        : undefined
    const toSide =
      typeof item.toSide === 'string' && VALID_SIDES.has(item.toSide as CanvasSide)
        ? (item.toSide as CanvasSide)
        : undefined
    const fromEnd =
      typeof item.fromEnd === 'string' && VALID_ENDS.has(item.fromEnd as CanvasEnd)
        ? (item.fromEnd as CanvasEnd)
        : undefined
    const toEnd =
      typeof item.toEnd === 'string' && VALID_ENDS.has(item.toEnd as CanvasEnd)
        ? (item.toEnd as CanvasEnd)
        : undefined

    let edgeMd: CanvasEdge['multideck']
    if (isRecord(item.multideck)) {
      const inputId =
        typeof item.multideck.inputId === 'string'
          ? item.multideck.inputId
          : item.multideck.input === true
            ? `legacy_${id}`
            : undefined
      const role =
        typeof item.multideck.role === 'string' && VALID_ROLES.has(item.multideck.role as CanvasInputRole)
          ? (item.multideck.role as CanvasInputRole)
          : undefined
      if (inputId || role) {
        edgeMd = {
          ...(inputId ? { inputId } : {}),
          ...(role ? { role } : {})
        }
      }
    }

    const extras = collectExtras(item, EDGE_KNOWN_KEYS)
    edges.push({
      id,
      fromNode,
      ...(fromSide ? { fromSide } : {}),
      ...(fromEnd ? { fromEnd } : {}),
      toNode,
      ...(toSide ? { toSide } : {}),
      ...(toEnd ? { toEnd } : {}),
      ...(typeof item.color === 'string' ? { color: item.color as CanvasColor } : {}),
      ...(typeof item.label === 'string' ? { label: item.label } : {}),
      ...(edgeMd ? { multideck: edgeMd } : {}),
      ...(extras ? { extras } : {})
    })
  }

  const docExtras = collectExtras(parsed, DOC_KNOWN_KEYS)
  const mdExtras = rawMd ? collectExtras(rawMd, new Set(['version'])) : undefined

  return {
    ok: true,
    doc: {
      nodes,
      edges,
      multideck: {
        version: MULTIDECK_CANVAS_VERSION,
        ...(mdExtras ? { extras: mdExtras } : {})
      },
      ...(docExtras ? { extras: docExtras } : {})
    },
    warnings,
    ...(migratedFrom ? { migratedFrom } : {})
  }
}

export function serializeCanvasDocument(
  doc: CanvasDocument,
  options?: { plain?: boolean }
): string {
  const plain = options?.plain === true
  const outNodes = doc.nodes.map((node) => {
    const base: Record<string, unknown> = {
      id: node.id,
      type: node.type
    }
    if (node.type === 'text') {
      base.text = plain && !node.text && node.multideck && 'kind' in node.multideck && node.multideck.kind === 'ai-node'
        ? '[AI 草稿]'
        : node.text
    } else if (node.type === 'file') {
      base.file = node.file
      if (node.subpath !== undefined) base.subpath = node.subpath
    } else if (node.type === 'link') {
      base.url = node.url
    } else if (node.type === 'group') {
      if (node.label !== undefined) base.label = node.label
      if (node.background !== undefined) base.background = node.background
      if (node.backgroundStyle !== undefined) base.backgroundStyle = node.backgroundStyle
    }
    base.x = Math.round(node.x)
    base.y = Math.round(node.y)
    base.width = Math.max(1, Math.round(node.width))
    base.height = Math.max(1, Math.round(node.height))
    if (node.color !== undefined) base.color = node.color
    if (!plain && node.extras) {
      Object.assign(base, node.extras)
    }
    if (!plain && node.multideck) {
      base.multideck = node.multideck
    }
    return base
  })

  const outEdges = doc.edges.map((edge) => {
    const base: Record<string, unknown> = {
      id: edge.id,
      fromNode: edge.fromNode
    }
    if (edge.fromSide !== undefined) base.fromSide = edge.fromSide
    if (edge.fromEnd !== undefined) base.fromEnd = edge.fromEnd
    base.toNode = edge.toNode
    if (edge.toSide !== undefined) base.toSide = edge.toSide
    if (edge.toEnd !== undefined) base.toEnd = edge.toEnd
    if (edge.color !== undefined) base.color = edge.color
    if (edge.label !== undefined) base.label = edge.label
    if (!plain && edge.extras) {
      Object.assign(base, edge.extras)
    }
    if (!plain && edge.multideck) {
      base.multideck = edge.multideck
    }
    return base
  })

  const root: Record<string, unknown> = {
    nodes: outNodes,
    edges: outEdges
  }
  if (!plain && doc.extras) {
    Object.assign(root, doc.extras)
  }
  if (!plain) {
    root.multideck = {
      version: MULTIDECK_CANVAS_VERSION,
      ...(doc.multideck?.extras ?? {})
    }
  }
  return `${JSON.stringify(root, null, 2)}\n`
}

// ---------------- 纯几何与依赖摘要 ----------------

export interface CanvasRect {
  x: number
  y: number
  width: number
  height: number
}

export function computeNodesBounds(nodes: readonly CanvasRect[]): CanvasRect {
  if (nodes.length === 0) return { x: 0, y: 0, width: 0, height: 0 }
  const minX = Math.min(...nodes.map((n) => n.x))
  const minY = Math.min(...nodes.map((n) => n.y))
  const maxX = Math.max(...nodes.map((n) => n.x + n.width))
  const maxY = Math.max(...nodes.map((n) => n.y + n.height))
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

export function groupContainsNode(group: CanvasRect, node: CanvasRect): boolean {
  return (
    group.x <= node.x &&
    group.y <= node.y &&
    group.x + group.width >= node.x + node.width &&
    group.y + group.height >= node.y + node.height
  )
}

export function rectsOverlap(a: CanvasRect, b: CanvasRect, padding = 0): boolean {
  return (
    a.x < b.x + b.width + padding &&
    a.x + a.width + padding > b.x &&
    a.y < b.y + b.height + padding &&
    a.y + a.height + padding > b.y
  )
}

export function findNonOverlappingPosition(
  existingNodes: readonly CanvasNode[],
  width: number,
  height: number,
  preferred?: { x: number; y: number },
  gap = 24
): { x: number; y: number } {
  const blockers = existingNodes.filter((n) => n.type !== 'group')
  let x = preferred ? Math.round(preferred.x) : 0
  let y = preferred ? Math.round(preferred.y) : 0
  if (!preferred && blockers.length > 0) {
    const b = computeNodesBounds(blockers)
    x = Math.round(b.x)
    y = Math.round(b.y + b.height + gap)
  }
  const baseX = x
  const baseY = y
  for (let i = 0; i < 60; i++) {
    const candidate: CanvasRect = { x, y, width, height }
    if (!blockers.some((m) => rectsOverlap(candidate, m, gap))) {
      return { x, y }
    }
    const col = (i + 1) % 3
    const row = Math.floor((i + 1) / 3)
    x = baseX + col * (Math.max(width, 280) + gap)
    y = baseY + row * (Math.max(height, 180) + gap)
  }
  return { x: baseX, y: baseY + 64 }
}

export function isAiCanvasNode(node: CanvasNode | undefined): boolean {
  return Boolean(node?.multideck && 'kind' in node.multideck && node.multideck.kind === 'ai-node')
}

export function computeInputDigest(content: string, nodeId: string, role: CanvasInputRole = 'context'): string {
  const raw = `${nodeId}\0${role}\0${content}`
  let h = 2166136261
  for (let i = 0; i < raw.length; i++) {
    h = Math.imul(h ^ raw.charCodeAt(i), 16777619)
  }
  return (h >>> 0).toString(16)
}

export function computeNodeStaleState(
  node: CanvasNode,
  allNodes: readonly CanvasNode[],
  resolveContent: (target: CanvasNode) => string | null
): 'fresh' | 'stale' | 'missing' {
  if (!node.multideck || !('kind' in node.multideck) || node.multideck.kind !== 'ai-node') {
    return 'fresh'
  }
  const current = node.multideck.current
  if (!current) return 'fresh'
  const byId = new Map(allNodes.map((n) => [n.id, n]))
  for (const inp of current.inputs) {
    const src = byId.get(inp.nodeId)
    if (!src) return 'missing'
    const text = resolveContent(src)
    if (text === null) return 'missing'
    if (inp.digest && computeInputDigest(text, inp.nodeId, inp.role ?? 'context') !== inp.digest) {
      return 'stale'
    }
  }
  return 'fresh'
}

export function wouldCreateAiCycle(
  nodes: readonly CanvasNode[],
  sourceNodeId: string,
  targetAiNodeId: string
): boolean {
  if (sourceNodeId === targetAiNodeId) return true
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const visited = new Set<string>()
  const stack = [sourceNodeId]
  while (stack.length > 0) {
    const cur = stack.pop()!
    if (cur === targetAiNodeId) return true
    if (visited.has(cur)) continue
    visited.add(cur)
    const node = byId.get(cur)
    if (!node?.multideck || !('kind' in node.multideck) || node.multideck.kind !== 'ai-node') continue
    const cfg = node.multideck.editing && node.multideck.draft ? node.multideck.draft : node.multideck.current
    for (const inp of cfg?.inputs ?? []) {
      stack.push(inp.nodeId)
    }
  }
  return false
}
