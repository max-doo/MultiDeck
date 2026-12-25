import rhino3dmFactory from 'rhino3dm'
import { extractRhinoGeometry } from './extract'

async function parse(payload: { bytes: ArrayBuffer }): Promise<void> {
  ;(self as unknown as { postMessage: (message: unknown) => void }).postMessage({
    type: 'progress',
    message: '正在加载 Rhino 解析内核…'
  })
  const response = await fetch('./rhino3dm.wasm')
  if (!response.ok) throw new Error(`无法加载 rhino3dm.wasm (${response.status})`)
  const wasmBinary = await response.arrayBuffer()
  // esbuild 打包为 classic IIFE 后 import.meta.url 不可用，emscripten 默认的
  // `new URL("rhino3dm.wasm", import.meta.url)` 会抛 Invalid URL；显式提供 locateFile
  // 解析到 worker 同目录，同时仍用 wasmBinary 直接实例化（不发额外请求）。
  const rhino = await (
    rhino3dmFactory as unknown as (options: {
      wasmBinary: ArrayBuffer
      locateFile: (file: string) => string
    }) => Promise<any>
  )({
    wasmBinary,
    locateFile: (file: string) => new URL(file, (self as unknown as { location: Location }).location.href).href
  })
  ;(self as unknown as { postMessage: (message: unknown) => void }).postMessage({
    type: 'progress',
    message: '正在解析 3DM 模型…',
    percent: 0
  })
  let lastPercent = -1
  const result = extractRhinoGeometry(rhino, new Uint8Array(payload.bytes), (percent) => {
    if (percent === lastPercent) return
    lastPercent = percent
    ;(self as unknown as { postMessage: (message: unknown) => void }).postMessage({
      type: 'progress',
      message: '正在解析 3DM 模型…',
      percent
    })
  })
  const transfer: Transferable[] = []
  for (const layer of result.layers) {
    if (layer.segments && layer.segments.byteLength > 0) transfer.push(layer.segments.buffer)
    if (layer.triangles && layer.triangles.byteLength > 0) transfer.push(layer.triangles.buffer)
    for (const part of layer.parts ?? []) {
      if (part.triangles && part.triangles.byteLength > 0) transfer.push(part.triangles.buffer)
    }
  }
  if (result.picks && result.picks.byteLength > 0) transfer.push(result.picks.buffer)
  if (result.pickLayers && result.pickLayers.byteLength > 0) transfer.push(result.pickLayers.buffer)
  ;(self as unknown as { postMessage: (message: unknown, transfer?: Transferable[]) => void }).postMessage(result, transfer)
}

self.onmessage = (event: MessageEvent) => {
  const data = event.data
  if (!data || data.type !== 'parse') return
  void parse(data).catch((error: unknown) => {
    ;(self as unknown as { postMessage: (message: unknown) => void }).postMessage({
      type: 'error',
      message: error instanceof Error ? error.message : String(error)
    })
  })
}
