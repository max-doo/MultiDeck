import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

// The production native ESM loader uses new Function(import). Vitest's VM lacks its
// dynamic import callback; run the real entry points in Node to exercise the actual packages.
it('shared web capture passes native Node integration assertions', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--test', resolve('src/main/services/webClipCapture.node-test.ts')], { encoding: 'utf8', timeout: 30000 })
  expect(result.status, `${result.stdout}\n${result.stderr}\n${result.error ?? ''}`).toBe(0)
})
