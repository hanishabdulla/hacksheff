import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TLRecord } from 'tldraw'
import {
  MAX_AUTO_CHECKPOINTS,
  __resetPromptsForTests,
  checkpointTitle,
  checkpointsToPrune,
  describeSummary,
  diffRecords,
  hasChanges,
  noteAiPrompt,
  recentAiPrompt,
} from './history/historyCore'

const page = (id: string) => ({ id, typeName: 'page', name: id, index: 'a1', meta: {} }) as unknown as TLRecord
const shape = (id: string, type = 'draw', extra: Record<string, unknown> = {}) =>
  ({ id: `shape:${id}`, typeName: 'shape', type, parentId: 'page:1', x: 0, y: 0, props: {}, meta: {}, ...extra }) as unknown as TLRecord

test('diff counts strokes, other items, erasures, edits, pages and AI changes', () => {
  const before = [page('page:1'), shape('a'), shape('b'), shape('t', 'text')]
  const after = [
    page('page:1'),
    page('page:2'),
    shape('a'),
    shape('t', 'text', { x: 40 }), // edited
    shape('c'), // new stroke
    shape('d', 'highlight'), // new stroke
    shape('img', 'image'), // new item
    shape('ai1', 'chalk-mark', { meta: { ai: true } }), // AI annotation
  ]
  const s = diffRecords(before, after)
  assert.deepEqual(s, { added: 4, removed: 1, edited: 1, strokesAdded: 2, aiShapes: 1, pagesAdded: 1, pagesRemoved: 0 })
  assert.equal(describeSummary(s), '+2 strokes · +2 items · 1 erased · 1 edited · +1 page')
  assert.ok(hasChanges(s))
  assert.ok(!hasChanges(diffRecords(after, after)))
  assert.equal(describeSummary(diffRecords(after, after)), 'No changes')
})

test('AI changes are linked to the question that caused them (streaming voice collapses to one prompt)', () => {
  __resetPromptsForTests()
  const t = 1_000_000
  noteAiPrompt('why does the', 'voice', t)
  noteAiPrompt('why does the pendulum slow down', 'voice', t + 900)
  noteAiPrompt('why does the pendulum slow down?', 'voice', t + 1500)
  assert.deepEqual(recentAiPrompt(t + 5000), { text: 'why does the pendulum slow down?', source: 'voice', at: t + 1500 })
  noteAiPrompt('explain this circuit', 'explore', t + 30_000)
  assert.equal(recentAiPrompt(t + 31_000)?.text, 'explain this circuit')
  assert.equal(recentAiPrompt(t + 10 * 60_000), null, 'stale prompts are not attributed')
})

test('retention prunes oldest autosaves but never named, AI or restore checkpoints', () => {
  const list = [
    ...Array.from({ length: MAX_AUTO_CHECKPOINTS + 10 }, (_, i) => ({ id: `auto${i}`, createdAt: 1000 + i, kind: 'auto' as const })),
    { id: 'manual-old', createdAt: 1, kind: 'manual' as const },
    { id: 'ai-old', createdAt: 2, kind: 'ai' as const },
  ]
  const doomed = checkpointsToPrune(list)
  assert.equal(doomed.length, 10)
  assert.ok(doomed.every((id) => id.startsWith('auto')))
  assert.ok(doomed.includes('auto0') && !doomed.includes(`auto${MAX_AUTO_CHECKPOINTS + 9}`))
})

test('checkpoint titles prefer the user message, then kind, then the change summary', () => {
  const summary = diffRecords([], [shape('x')])
  assert.equal(checkpointTitle({ kind: 'manual', message: 'Before exam revision', summary }), 'Before exam revision')
  assert.equal(checkpointTitle({ kind: 'ai', message: '', summary }), 'markr annotated')
  assert.equal(checkpointTitle({ kind: 'auto', message: '', summary }), '+1 stroke')
})
