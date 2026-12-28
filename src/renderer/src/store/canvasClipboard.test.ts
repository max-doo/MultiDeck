import { describe, expect, it } from 'vitest'
import type { CanvasDocument, CanvasNode } from '../../../shared/types/canvas'
import {
  cloneCanvasClipboard, decodeCanvasClipboard, encodeCanvasClipboard, expandCanvasSelection
} from '../../../shared/utils/canvasClipboard'
import { createEmptyCanvasDocument, parseCanvasDocument, serializeCanvasDocument } from '../../../shared/utils/canvasFile'

const group = (id: string, x = 0, y = 0, width = 500, height = 500): CanvasNode => ({
  id, type: 'group', x, y, width, height
})
const text = (id: string, x = 20, y = 20): CanvasNode => ({
  id, type: 'text', text: id, x, y, width: 100, height: 90
})
const makeId = () => {
  let n = 0
  return (prefix: string) => `${prefix}_${++n}`
}
function decode(doc: CanvasDocument, ids: string[], token = 'vault-1') {
  return decodeCanvasClipboard(encodeCanvasClipboard(doc, new Set(ids), token)!)!
}

describe('Canvas internal clipboard', () => {
  it('copies a group with nested groups, explicit members, relative spacing, internal edges and new IDs', () => {
    const doc: CanvasDocument = {
      nodes: [
        group('root'), group('sub', 10, 10, 230, 230),
        { ...text('a', 30, 40), multideck: { groupId: 'sub' } },
        { ...text('member', 650, 30), multideck: { groupId: 'root' } },
        text('outside', 800, 800)
      ],
      edges: [{ id: 'e', fromNode: 'a', toNode: 'member', label: '关联', fromEnd: 'arrow', toEnd: 'none', color:'3', multideck: { lineStyle: 'solid' } },
        { id:'external', fromNode:'a', toNode:'outside' }]
    }
    expect([...expandCanvasSelection(doc.nodes, new Set(['root']))].sort()).toEqual(['a','member','root','sub'])
    const decoded = decode(doc, ['root'])
    const result = cloneCanvasClipboard(decoded, doc, 'vault-1', { x: 1200, y: 1400 }, makeId())
    expect(result.nodes).toHaveLength(4)
    expect(result.edges).toHaveLength(1)
    const [root, sub, a, member] = result.nodes
    expect(root.id).not.toBe('root')
    expect(sub.x - root.x).toBe(10)
    expect(a.x - root.x).toBe(30)
    expect(a.y - root.y).toBe(40)
    expect(a.multideck?.groupId).toBe(sub.id)
    expect(member.multideck?.groupId).toBe(root.id)
    expect(result.edges[0]).toMatchObject({ fromNode: a.id, toNode: member.id, label: '关联', fromEnd: 'arrow', toEnd: 'none', color:'3', multideck: { lineStyle: 'solid' } })
    expect(result.edges[0].id).not.toBe('e')
    expect(doc.nodes[2].multideck?.groupId).toBe('sub')
    // Repeated paste, even with a deterministic allocator reusing names, never collides.
    const destination = { nodes: [...doc.nodes, ...result.nodes], edges: [...doc.edges, ...result.edges] }
    const again = cloneCanvasClipboard(decoded, destination, 'vault-1', { x: 1200, y: 1400 }, makeId())
    expect(new Set([...destination.nodes, ...destination.edges, ...again.nodes, ...again.edges].map(x=>x.id)).size)
      .toBe(destination.nodes.length + destination.edges.length + again.nodes.length + again.edges.length)
  })

  it('remaps current, draft, history and AI input edges, omits out-of-selection dependencies', () => {
    const config = {
      target: {kind:'api' as const, providerId:'p', modelId:'m'},
      output:'text' as const, prompt:'test', inputs:[
        {id:'i1',nodeId:'source',role:'context' as const,digest:'old'},
        {id:'i2',nodeId:'external',role:'context' as const}
      ]
    }
    const ai: CanvasNode = { ...text('ai', 200, 200), type:'text', text:'prior output', multideck:{
      kind:'ai-node', modality:'text', current:{...config, versionId:'v1',text:'prior output'},
      draft:{...config}, history:[{...config, versionId:'v0'}], editing:true, error:'prior run failed'
    }}
    const doc: CanvasDocument = { nodes:[text('source'), text('external', 700, 700), ai],
      edges:[{id:'derived',fromNode:'source',toNode:'ai',multideck:{inputId:'i1',role:'context'}}] }
    const result = cloneCanvasClipboard(decode(doc,['source','ai']),createEmptyCanvasDocument(),'vault-1',{x:0,y:0},makeId())
    const md=result.nodes[1].multideck
    expect(md && 'kind' in md && md.kind).toBe('ai-node')
    if (!md || !('kind' in md) || md.kind !== 'ai-node') throw new Error('AI node lost')
    expect(md.error).toBeUndefined()
    const i=md.current!.inputs[0]
    expect(i.id).not.toBe('i1')
    expect(i.nodeId).toBe(result.nodes[0].id)
    expect(i.digest).toBe('old')
    expect(md.history[0].inputs).toEqual([i])
    expect(md.draft!.inputs).toEqual([i])
    expect(result.edges[0].multideck?.inputId).toBe(i.id)
    expect(result.droppedReferences).toBe(3)
    expect(md.current?.text).toBe('prior output')
  })

  it('drops group links to uncopied groups, preserves same-workspace file/subcanvas refs, and disallows cross-workspace refs', () => {
    const doc: CanvasDocument = { nodes:[group('root'), {
      id:'file', type:'file', file:'Nested/Diagram.canvas', x:30,y:30,width:100,height:100,multideck:{groupId:'root'}
    }], edges:[] }
    const decoded=decode(doc,['file'])
    const result=cloneCanvasClipboard(decoded,createEmptyCanvasDocument(),'vault-1',{x:0,y:0},makeId())
    expect(result.nodes[0]).toMatchObject({file:'Nested/Diagram.canvas'})
    expect(result.nodes[0].multideck?.groupId).toBeUndefined()
    expect(()=>cloneCanvasClipboard(decoded,createEmptyCanvasDocument(),'other',{x:0,y:0},makeId())).toThrow('同工作区')
    expect(cloneCanvasClipboard(decode({nodes:[text('x')],edges:[]},['x']),createEmptyCanvasDocument(),'other',{x:0,y:0},makeId()).nodes).toHaveLength(1)
  })

  it('rejects malformed clipboard envelopes without treating ordinary JSON or URLs as internal cards', () => {
    expect(decodeCanvasClipboard('https://example.com')).toBeNull()
    expect(decodeCanvasClipboard('{"nodes":[]}')).toBeNull()
    expect(()=>decodeCanvasClipboard('MultiDeck Canvas Clipboard v1\n{')).toThrow('无效')
    expect(encodeCanvasClipboard({nodes:[],edges:[]},new Set(), 'vault-1')).toBeNull()
    const doc={nodes:[{...text('bad'), type:'file' as const, file:'../unsafe'}],edges:[]}
    expect(()=>decode(doc,['bad'])).toThrow('无效')
  })

  it('retains JSON Canvas edge fields and custom line style in app format; strips only extensions in plain export', () => {
    const doc:CanvasDocument={
      nodes:[text('a'),text('b',300,400)],
      edges:[{id:'edge',fromNode:'a',toNode:'b',fromSide:'bottom',toSide:'top',fromEnd:'arrow',toEnd:'none',label:'依赖',color:'#1234ab',multideck:{lineStyle:'dotted'},extras:{custom:'kept'}}]
    }
    const parsed=parseCanvasDocument(serializeCanvasDocument(doc))
    expect(parsed.ok).toBe(true)
    if(!parsed.ok) throw new Error('parse failed')
    expect(parsed.doc.edges[0]).toEqual(doc.edges[0])
    const plain=JSON.parse(serializeCanvasDocument(doc,{plain:true}))
    expect(plain.edges[0]).toEqual({id:'edge',fromNode:'a',toNode:'b',fromSide:'bottom',toSide:'top',fromEnd:'arrow',toEnd:'none',label:'依赖',color:'#1234ab'})
    expect(parseCanvasDocument(serializeCanvasDocument(doc,{plain:true})).ok).toBe(true)
  })
})
