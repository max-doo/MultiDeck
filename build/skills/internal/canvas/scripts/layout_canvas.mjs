#!/usr/bin/env node
/**
 * MultiDeck 确定性画布排版脚本（零第三方依赖）
 * 输入：逻辑图 JSON（--input <file> 或 stdin）
 * 输出：符合 JSON Canvas 1.0 + MultiDeck v3 的 .canvas 文件（无重叠、紧包分组、路径安全校验）
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const CANVAS_MAX_BYTES = 5 * 1024 * 1024

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--workspace') args.workspace = argv[++i]
    else if (a === '--output') args.output = argv[++i]
    else if (a === '--input') args.input = argv[++i]
  }
  return args
}

function fail(msg) {
  console.error(JSON.stringify({ ok: false, error: msg }))
  process.exit(1)
}

function isSafeRel(raw) {
  if (!raw || typeof raw !== 'string') return false
  if (/[\u0000-\u001f\u007f]/.test(raw)) return false
  if (/^[a-zA-Z]:[\\/]/.test(raw) || raw.startsWith('/') || raw.startsWith('\\')) return false
  const posix = raw.replace(/\\/g, '/')
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(posix)) return false
  if (posix.split('/').some((seg) => seg === '..' || seg === '')) return false
  return true
}

function resolveInside(workspaceRoot, relPath) {
  if (!isSafeRel(relPath)) fail(`非法工作区相对路径: ${relPath}`)
  const abs = path.resolve(workspaceRoot, relPath.replace(/\\/g, '/'))
  const rel = path.relative(workspaceRoot, abs)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    fail(`路径逃逸工作区边界: ${relPath}`)
  }
  return { abs, posix: rel.split(path.sep).join('/') }
}

function estimateSize(node) {
  if (node.type === 'ai') {
    return { width: 344, height: 248 }
  }
  if (node.type === 'file') {
    const ext = path.extname(node.file || '').toLowerCase()
    if (ext === '.canvas') return { width: 276, height: 170 }
    if (/\.(png|jpe?g|webp|gif|svg)$/i.test(ext)) return { width: 272, height: 204 }
    return { width: 268, height: 188 }
  }
  if (node.type === 'link') {
    return { width: 268, height: 120 }
  }
  const text = String(node.text || '')
  const lines = text.split('\n').reduce((acc, l) => acc + Math.max(1, Math.ceil(l.length / 18)), 0)
  return {
    width: Math.min(340, Math.max(248, text.length > 80 ? 300 : 256)),
    height: Math.min(340, Math.max(120, 48 + lines * 22))
  }
}

function shortId(prefix = 'n') {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`
}

function buildOutput() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.workspace || !args.output) {
    fail('用法: node layout_canvas.mjs --workspace <dir> --output <rel.canvas> [--input <spec.json>]')
  }
  const workspaceRoot = path.resolve(args.workspace)
  if (!fs.existsSync(workspaceRoot)) fail(`工作区不存在: ${workspaceRoot}`)
  if (!args.output.toLowerCase().endsWith('.canvas')) fail('输出文件必须以 .canvas 结尾')
  const outInfo = resolveInside(workspaceRoot, args.output)

  const rawSpec = args.input ? fs.readFileSync(path.resolve(args.input), 'utf8') : fs.readFileSync(0, 'utf8')
  let spec
  try {
    spec = JSON.parse(rawSpec.charCodeAt(0) === 0xfeff ? rawSpec.slice(1) : rawSpec)
  } catch (err) {
    fail(`逻辑图 JSON 解析失败: ${err.message}`)
  }
  if (!spec || typeof spec !== 'object' || !Array.isArray(spec.nodes)) {
    fail('spec.nodes 必须是数组')
  }

  const layout = spec.layout || 'left-to-right'
  const rawNodes = spec.nodes
  const rawGroups = Array.isArray(spec.groups) ? spec.groups : []
  const rawEdges = Array.isArray(spec.edges) ? spec.edges : []

  const nodeMap = new Map()
  const assigned = new Set()
  for (const rn of rawNodes) {
    const id = typeof rn.id === 'string' && rn.id.trim() ? rn.id.trim() : shortId('n')
    if (nodeMap.has(id)) fail(`重复节点 id: ${id}`)
    const size = estimateSize(rn)
    let filePosix
    if (rn.type === 'file') {
      filePosix = resolveInside(workspaceRoot, rn.file).posix
    }
    nodeMap.set(id, { raw: rn, id, filePosix, ...size, x: 0, y: 0 })
  }

  const groupsPlan = rawGroups.map((g, idx) => ({
    id: typeof g.id === 'string' && g.id.trim() ? g.id.trim() : shortId('g'),
    label: typeof g.label === 'string' ? g.label : `分组 ${idx + 1}`,
    color: typeof g.color === 'string' ? g.color : String((idx % 6) + 1),
    members: (Array.isArray(g.nodeIds) ? g.nodeIds : [])
      .filter((nid) => nodeMap.has(nid) && !assigned.has(nid))
      .map((nid) => {
        assigned.add(nid)
        return nodeMap.get(nid)
      })
  })).filter((g) => g.members.length > 0)

  const unassigned = [...nodeMap.values()].filter((n) => !assigned.has(n.id))
  if (unassigned.length > 0) {
    groupsPlan.push({
      id: shortId('g'),
      label: groupsPlan.length ? '其他节点' : '画布内容',
      color: '5',
      members: unassigned
    })
  }

  const PAD_X = 20
  const PAD_TOP = 24
  const PAD_BOTTOM = 20
  const ITEM_GAP = 18
  const GROUP_GAP_X = 64
  const GROUP_GAP_Y = 64

  // 先在组内竖向/双列排布成员，得出每组精确宽高
  const placedGroups = groupsPlan.map((g) => {
    const innerCols = g.members.length >= 5 ? 2 : 1
    let maxColW = 0
    const colHeights = new Array(innerCols).fill(PAD_TOP)
    const colX = new Array(innerCols).fill(PAD_X)
    if (innerCols === 2) {
      const w0 = Math.max(...g.members.filter((_, i) => i % 2 === 0).map((m) => m.width))
      colX[1] = PAD_X + w0 + ITEM_GAP
      maxColW = w0 + ITEM_GAP + Math.max(...g.members.filter((_, i) => i % 2 === 1).map((m) => m.width))
    } else {
      maxColW = Math.max(...g.members.map((m) => m.width))
    }
    const localOffsets = g.members.map((m, i) => {
      const col = i % innerCols
      const lx = colX[col]
      const ly = colHeights[col]
      colHeights[col] += m.height + ITEM_GAP
      return { member: m, lx, ly }
    })
    const height = Math.max(...colHeights) - ITEM_GAP + PAD_BOTTOM
    const width = maxColW + PAD_X * 2
    return { ...g, width, height, localOffsets, gx: 0, gy: 0 }
  })

  // 组间排布
  if (layout === 'section-grid') {
    const cols = placedGroups.length <= 1 ? 1 : 2
    const rowY = [0]
    let curX = 0
    let curRowMaxH = 0
    placedGroups.forEach((g, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      if (col === 0 && idx > 0) {
        rowY[row] = rowY[row - 1] + curRowMaxH + GROUP_GAP_Y
        curX = 0
        curRowMaxH = 0
      }
      g.gx = curX
      g.gy = rowY[row]
      curX += g.width + GROUP_GAP_X
      curRowMaxH = Math.max(curRowMaxH, g.height)
    })
  } else if (layout === 'hub-and-spoke' && placedGroups.length > 1) {
    const hub = placedGroups[0]
    hub.gx = 0
    hub.gy = 0
    let rightY = 0
    placedGroups.slice(1).forEach((g) => {
      g.gx = hub.width + GROUP_GAP_X + 36
      g.gy = rightY
      rightY += g.height + GROUP_GAP_Y
    })
    hub.gy = Math.max(0, Math.round((rightY - GROUP_GAP_Y - hub.height) / 2))
  } else {
    // left-to-right
    let curX = 0
    for (const g of placedGroups) {
      g.gx = curX
      g.gy = 0
      curX += g.width + GROUP_GAP_X
    }
  }

  const outNodes = []
  const outEdges = []

  // 先写分组，保证 z-order 在成员之下
  for (const g of placedGroups) {
    if (rawGroups.length > 0 || groupsPlan.length > 1) {
      outNodes.push({
        id: g.id,
        type: 'group',
        label: g.label,
        color: g.color,
        x: Math.round(g.gx),
        y: Math.round(g.gy),
        width: Math.round(g.width),
        height: Math.round(g.height)
      })
    }
    for (const { member, lx, ly } of g.localOffsets) {
      member.x = Math.round(g.gx + lx)
      member.y = Math.round(g.gy + ly)
    }
  }

  for (const m of nodeMap.values()) {
    const rn = m.raw
    if (rn.type === 'file') {
      outNodes.push({
        id: m.id,
        type: 'file',
        file: m.filePosix,
        x: m.x,
        y: m.y,
        width: m.width,
        height: m.height,
        ...(rawGroups.length > 0 ? { multideck: { groupId: placedGroups.find((g) => g.members.includes(m))?.id } } : {})
      })
    } else if (rn.type === 'link') {
      outNodes.push({
        id: m.id,
        type: 'link',
        url: String(rn.url || ''),
        x: m.x,
        y: m.y,
        width: m.width,
        height: m.height
      })
    } else if (rn.type === 'ai') {
      const inputs = (Array.isArray(rn.inputs) ? rn.inputs : [])
        .filter((iid) => nodeMap.has(iid) && iid !== m.id)
        .map((iid, idx) => {
          const inputId = `in_${m.id}_${idx}`
          outEdges.push({
            id: `e_${inputId}`,
            fromNode: iid,
            fromSide: 'right',
            toNode: m.id,
            toSide: 'left',
            multideck: { inputId, role: 'context' }
          })
          return { id: inputId, nodeId: iid, role: 'context', scope: 'full' }
        })
      outNodes.push({
        id: m.id,
        type: 'text',
        text: '',
        x: m.x,
        y: m.y,
        width: m.width,
        height: m.height,
        multideck: {
          kind: 'ai-node',
          modality: 'text',
          current: null,
          draft: {
            target: { kind: 'api', providerId: 'auto', modelId: 'default', label: '待选模型' },
            prompt: String(rn.prompt || ''),
            output: ['text', 'file', 'map'].includes(rn.output) ? rn.output : 'text',
            inputs
          },
          history: [],
          editing: true
        }
      })
    } else {
      outNodes.push({
        id: m.id,
        type: 'text',
        text: String(rn.text || ''),
        x: m.x,
        y: m.y,
        width: m.width,
        height: m.height,
        ...(typeof rn.color === 'string' ? { color: rn.color } : {})
      })
    }
  }

  rawEdges.forEach((re, idx) => {
    const fromNode = re.from || re.fromNode
    const toNode = re.to || re.toNode
    if (!nodeMap.has(fromNode) || !nodeMap.has(toNode)) return
    const a = nodeMap.get(fromNode)
    const b = nodeMap.get(toNode)
    const dx = (b.x + b.width / 2) - (a.x + a.width / 2)
    const dy = (b.y + b.height / 2) - (a.y + a.height / 2)
    const horiz = Math.abs(dx) >= Math.abs(dy)
    outEdges.push({
      id: typeof re.id === 'string' && re.id ? re.id : `rel_${idx + 1}_${shortId('e')}`,
      fromNode,
      fromSide: horiz ? (dx >= 0 ? 'right' : 'left') : (dy >= 0 ? 'bottom' : 'top'),
      toNode,
      toSide: horiz ? (dx >= 0 ? 'left' : 'right') : (dy >= 0 ? 'top' : 'bottom'),
      ...(typeof re.label === 'string' && re.label.trim() ? { label: re.label.trim() } : {})
    })
  })

  const doc = {
    nodes: outNodes,
    edges: outEdges,
    multideck: { version: 3 }
  }
  const serialized = `${JSON.stringify(doc, null, 2)}\n`
  if (Buffer.byteLength(serialized, 'utf8') > CANVAS_MAX_BYTES) {
    fail('生成的画布超过 5MB 上限')
  }

  fs.mkdirSync(path.dirname(outInfo.abs), { recursive: true })
  const tmp = `${outInfo.abs}.${crypto.randomUUID()}.tmp`
  fs.writeFileSync(tmp, serialized, 'utf8')
  fs.renameSync(tmp, outInfo.abs)

  console.log(JSON.stringify({
    ok: true,
    output: outInfo.posix,
    nodeCount: outNodes.filter((n) => n.type !== 'group').length,
    groupCount: outNodes.filter((n) => n.type === 'group').length,
    edgeCount: outEdges.length
  }))
}

buildOutput()
