/** Internal canvas clipboard. A text envelope interoperates with native Ctrl/Cmd+V
 * without replacing normal image, URL and text paste. Workspace tokens are ephemeral.
 */
import {
  CANVAS_MAX_BYTES,
  type CanvasAiConfig,
  type CanvasAiInputRef,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasNode
} from '../types/canvas'
import {
  computeNodesBounds,
  findNonOverlappingPosition,
  groupContainsNode,
  isRecord,
  isSafeCanvasRelativePath,
  parseCanvasDocument,
  serializeCanvasDocument
} from './canvasFile'

const PREFIX = 'MultiDeck Canvas Clipboard v1\n'
const sizeOf = (value: string): number => new TextEncoder().encode(value).byteLength
type Subgraph = Pick<CanvasDocument, 'nodes' | 'edges'>

export function expandCanvasSelection(
  nodes: readonly CanvasNode[],
  selectedIds: ReadonlySet<string>
): Set<string> {
  const ids = new Set(nodes.filter((n) => selectedIds.has(n.id)).map((n) => n.id))
  const groups = nodes.filter((n) => n.type === 'group' && ids.has(n.id))
  const visited = new Set<string>()
  while (groups.length) {
    const group = groups.pop()!
    if (visited.has(group.id)) continue
    visited.add(group.id)
    for (const node of nodes) {
      if (node.id === group.id) continue
      if (node.multideck?.groupId !== group.id && !groupContainsNode(group, node)) continue
      ids.add(node.id)
      if (node.type === 'group' && !visited.has(node.id)) groups.push(node)
    }
  }
  return ids
}

export function selectedCanvasGraph(doc: CanvasDocument, selectedIds: ReadonlySet<string>): Subgraph {
  const ids = expandCanvasSelection(doc.nodes, selectedIds)
  return {
    nodes: doc.nodes.filter((n) => ids.has(n.id)),
    edges: doc.edges.filter((e) => ids.has(e.fromNode) && ids.has(e.toNode))
  }
}

export function encodeCanvasClipboard(doc: CanvasDocument, selectedIds: ReadonlySet<string>, workspaceToken: string): string | null {
  const graph = selectedCanvasGraph(doc, selectedIds)
  if (!graph.nodes.length) return null
  const text = PREFIX + JSON.stringify({
    workspaceToken,
    graph: JSON.parse(serializeCanvasDocument(graph)) as unknown
  })
  if (sizeOf(text) > CANVAS_MAX_BYTES) throw new Error('复制内容超过画布大小限制')
  return text
}

interface DecodedClipboard {
  workspaceToken: string
  graph: Subgraph
}

/** null means regular clipboard data; malformed internal data never falls through as a text card. */
export function decodeCanvasClipboard(text: string): DecodedClipboard | null {
  if (!text.startsWith(PREFIX)) return null
  if (sizeOf(text) > CANVAS_MAX_BYTES) throw new Error('画布剪贴板内容过大')
  let envelope: unknown
  try { envelope = JSON.parse(text.slice(PREFIX.length)) } catch { throw new Error('画布剪贴板内容无效') }
  if (!isRecord(envelope) || typeof envelope.workspaceToken !== 'string' || !isRecord(envelope.graph)) {
    throw new Error('画布剪贴板格式无效')
  }
  const parsed = parseCanvasDocument(JSON.stringify(envelope.graph))
  if (!parsed.ok || !parsed.doc.nodes.length) throw new Error('画布剪贴板包含无效节点或连线')
  return { workspaceToken: envelope.workspaceToken, graph: parsed.doc }
}

function localPaths(node: CanvasNode): string[] {
  const paths: string[] = []
  if (node.type === 'file') paths.push(node.file)
  if (node.type === 'group' && node.background) paths.push(node.background)
  const md = node.multideck
  if (md && 'kind' in md && md.kind === 'excerpt' && md.source.type === 'file' && md.source.path) paths.push(md.source.path)
  if (md && 'kind' in md && md.kind === 'ai-node') {
    const configs = [md.current, md.draft, ...md.history]
    for (const cfg of configs) if (cfg?.outputDir) paths.push(cfg.outputDir)
    for (const version of [md.current, ...md.history]) if (version?.file) paths.push(version.file)
  }
  return paths
}

interface PasteResult extends Subgraph {
  droppedReferences: number
}

/**
 * Clone a subgraph into the current document, retaining relative layout and file references
 * only within the same workspace. ID mappings are allocated before cloning any references.
 * Historical AI output is kept; dependencies outside the copied graph are not silently
 * rebound to similarly named or identically numbered nodes.
 */
export function cloneCanvasClipboard(
  decoded: DecodedClipboard,
  destination: CanvasDocument,
  workspaceToken: string,
  preferred: { x: number; y: number },
  makeId: (prefix: string) => string
): PasteResult {
  const source = decoded.graph
  const paths = source.nodes.flatMap(localPaths)
  if (paths.some((p) => !isSafeCanvasRelativePath(p))) throw new Error('剪贴板含不安全的工作区路径')
  if (paths.length && decoded.workspaceToken !== workspaceToken) {
    throw new Error('含文件引用的卡片仅支持同工作区粘贴，请先导入相应文件')
  }

  const usedIds = new Set([...destination.nodes.map((n) => n.id), ...destination.edges.map((e) => e.id)])
  const nextId = (prefix: string): string => {
    for (let i = 0; i < 64; i++) {
      const id = makeId(prefix)
      if (id && !usedIds.has(id)) { usedIds.add(id); return id }
    }
    throw new Error('无法生成唯一画布标识')
  }
  const nodeMap = new Map(source.nodes.map((n) => [n.id, nextId('n')]))
  const inputMap = new Map<string, Map<string, string>>()
  const bounds = computeNodesBounds(source.nodes)
  const pos = findNonOverlappingPosition(destination.nodes, bounds.width, bounds.height, preferred)
  let droppedReferences = 0

  const nodes = source.nodes.map((old) => {
    const node = JSON.parse(JSON.stringify(old)) as CanvasNode
    node.id = nodeMap.get(old.id)!
    node.x = Math.round(pos.x + old.x - bounds.x)
    node.y = Math.round(pos.y + old.y - bounds.y)
    const md = node.multideck
    if (md?.groupId) {
      const parent = nodeMap.get(md.groupId)
      if (parent) md.groupId = parent
      else delete md.groupId
    }
    if (md && 'kind' in md && md.kind === 'ai-node') {
      const inputs = new Map<string, string>()
      inputMap.set(old.id, inputs)
      const remap = (cfg: CanvasAiConfig): void => {
        const remapped: CanvasAiInputRef[] = []
        for (const input of cfg.inputs) {
          const id = nodeMap.get(input.nodeId)
          if (!id) { droppedReferences++; continue }
          let mapped = inputs.get(input.id)
          if (!mapped) { mapped = nextId('in'); inputs.set(input.id, mapped) }
          // A historical digest contains the old node ID. Keep it so copied output
          // remains conservatively stale, rather than claiming it was regenerated.
          remapped.push({ ...input, id: mapped, nodeId: id })
        }
        cfg.inputs = remapped
      }
      for (const cfg of [md.current, md.draft, ...md.history]) if (cfg) remap(cfg)
      delete md.error
    }
    return node
  })
  const edges: CanvasEdge[] = []
  for (const old of source.edges) {
    const fromNode = nodeMap.get(old.fromNode)
    const toNode = nodeMap.get(old.toNode)
    if (!fromNode || !toNode) continue
    const edge = JSON.parse(JSON.stringify(old)) as CanvasEdge
    if (edge.multideck?.inputId) {
      const mapped = inputMap.get(old.toNode)?.get(edge.multideck.inputId)
      if (!mapped) { droppedReferences++; continue }
      edge.multideck.inputId = mapped
    }
    edge.id = nextId('edge')
    edge.fromNode = fromNode
    edge.toNode = toNode
    edges.push(edge)
  }
  if (sizeOf(serializeCanvasDocument({ ...destination, nodes: [...destination.nodes, ...nodes], edges: [...destination.edges, ...edges] })) > CANVAS_MAX_BYTES) {
    throw new Error('粘贴后画布会超过大小限制')
  }
  return { nodes, edges, droppedReferences }
}
