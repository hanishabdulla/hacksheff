import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repairViteCache } from './viteCache.mjs'

test('repairs incomplete optimized dependencies and chunks, preserving unrelated files', () => {
  const root = mkdtempSync(join(tmpdir(), 'markr-vite-cache-'))
  try {
    for (const group of ['optimized', 'chunks']) {
      mkdirSync(join(root, 'deps'), { recursive: true })
      writeFileSync(join(root, 'keep.txt'), 'keep')
      writeFileSync(join(root, 'deps', '_metadata.json'), JSON.stringify({ [group]: { three: { file: 'missing.js' } } }))
      assert.equal(repairViteCache(root), true)
      assert.equal(existsSync(join(root, 'deps')), false)
      assert.equal(existsSync(join(root, 'keep.txt')), true)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})
test('retains a complete dependency cache and accepts first startup', () => {
  const root = mkdtempSync(join(tmpdir(), 'markr-vite-cache-'))
  try {
    assert.equal(repairViteCache(root), false)
    mkdirSync(join(root, 'deps'))
    writeFileSync(join(root, 'deps', 'three.js'), 'export {}')
    writeFileSync(join(root, 'deps', '_metadata.json'), JSON.stringify({ optimized: { three: { file: 'three.js' } } }))
    assert.equal(repairViteCache(root), false)
    assert.equal(existsSync(join(root, 'deps', 'three.js')), true)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
