import { describe, expect, it } from 'vitest'
import {
  SURFACE_KEEPALIVE_LARGE_IMAGE_BYTES,
  SURFACE_KEEPALIVE_MD_BYTES_LIMIT,
  SURFACE_KEEPALIVE_MD_BLOCK_LIMIT,
  SURFACE_KEEPALIVE_MD_HIDDEN_LIMIT,
  SURFACE_KEEPALIVE_PDF_BYTES_LIMIT,
  SURFACE_KEEPALIVE_PDF_HIDDEN_LIMIT,
  syncSurfaceEntries
} from '../surfaceKeepAlive'

interface FakeApi {
  category: string
  size: number
  blocks: number
  dirty?: boolean
}

function sync(
  cache: Map<string, { filePath: string; api: FakeApi | null; hiddenOrder: number }>,
  activeSurfacePath: string,
  entries: Record<string, FakeApi>
) {
  return syncSurfaceEntries(cache, {
    activeSurfacePath,
    openTabPaths: Object.keys(entries),
    mruTabOrder: Object.keys(entries),
    keepAliveEnabled: true,
    readFrozen: (api) => {
      const value = api as FakeApi
      return { activeFileCategory: value.category, activeFileSize: value.size, isDirty: value.dirty === true }
    },
    readMarkdownBlockCount: (api) => (api as FakeApi).blocks
  }, (filePath) => entries[filePath])
}

describe('surfaceKeepAlive markdown rollout limits', () => {
  it('keeps only one small markdown surface', () => {
    const cache = new Map<string, { filePath: string; api: FakeApi | null; hiddenOrder: number }>()
    const entries = {
      'a.md': { category: 'markdown', size: 120_000, blocks: 400 },
      'b.md': { category: 'markdown', size: 130_000, blocks: 500 },
      'c.md': { category: 'markdown', size: 140_000, blocks: 600 }
    }
    sync(cache, 'a.md', entries)
    const surfaces = sync(cache, 'b.md', entries)
    const hidden = surfaces.filter((surface) => surface.filePath !== 'b.md')
    expect(hidden).toHaveLength(SURFACE_KEEPALIVE_MD_HIDDEN_LIMIT)
  })

  it('does not retain oversized or block-heavy markdown', () => {
    const cache = new Map<string, { filePath: string; api: FakeApi | null; hiddenOrder: number }>()
    const entries = {
      'small.md': { category: 'markdown', size: 120_000, blocks: 400 },
      'large.md': { category: 'markdown', size: SURFACE_KEEPALIVE_MD_BYTES_LIMIT + 1, blocks: 400 },
      'dense.md': { category: 'markdown', size: 120_000, blocks: SURFACE_KEEPALIVE_MD_BLOCK_LIMIT + 1 }
    }
    sync(cache, 'small.md', entries)
    sync(cache, 'large.md', entries)
    sync(cache, 'dense.md', entries)
    expect([...cache.keys()]).toEqual(['small.md', 'dense.md'])
    expect(cache.has('large.md')).toBe(false)
  })

  it('caps pdf, large images, pptx, epub, archive, and other hidden surfaces', () => {
    const cache = new Map<string, { filePath: string; api: FakeApi | null; hiddenOrder: number }>()
    const entries: Record<string, FakeApi> = {
      'big.pdf': { category: 'pdf', size: SURFACE_KEEPALIVE_PDF_BYTES_LIMIT + 1, blocks: 0 },
      'p1.pdf': { category: 'pdf', size: 1024, blocks: 0 },
      'p2.pdf': { category: 'pdf', size: 1024, blocks: 0 },
      'huge.png': { category: 'image', size: SURFACE_KEEPALIVE_LARGE_IMAGE_BYTES + 1, blocks: 0 },
      'a.epub': { category: 'epub', size: 1024, blocks: 0 },
      'b.epub': { category: 'epub', size: 1024, blocks: 0 },
      'a.zip': { category: 'archive', size: 1024, blocks: 0 },
      'b.zip': { category: 'archive', size: 1024, blocks: 0 },
      'a.pptx': { category: 'document', size: 1024, blocks: 0 },
      'b.pptx': { category: 'document', size: 1024, blocks: 0 },
      'a.3dm': { category: 'other', size: 1024, blocks: 0 },
      'b.3dm': { category: 'other', size: 1024, blocks: 0 },
      'current.md': { category: 'markdown', size: 1024, blocks: 10 }
    }
    for (const file of Object.keys(entries)) {
      sync(cache, file, entries)
    }
    const hiddenKeys = [...cache.keys()].filter((k) => k !== 'current.md')
    expect(cache.has('big.pdf')).toBe(false)
    expect(cache.has('huge.png')).toBe(false)
    expect(hiddenKeys.filter((k) => k.endsWith('.pdf')).length).toBeLessThanOrEqual(SURFACE_KEEPALIVE_PDF_HIDDEN_LIMIT)
    expect(hiddenKeys.filter((k) => k.endsWith('.epub')).length).toBeLessThanOrEqual(1)
    expect(hiddenKeys.filter((k) => k.endsWith('.zip')).length).toBeLessThanOrEqual(1)
    expect(hiddenKeys.filter((k) => k.endsWith('.pptx')).length).toBeLessThanOrEqual(1)
    expect(hiddenKeys.filter((k) => k.endsWith('.3dm')).length).toBeLessThanOrEqual(1)
  })
})
