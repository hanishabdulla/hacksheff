import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { AIClient } from '../ai/service'
import { interpretDiagram, parseInterpretation } from './interpretation'
import { TutorConversation } from './conversation'

const failures = JSON.parse(readFileSync(new URL('./fixtures/audit-rejected-updates.json', import.meta.url), 'utf8'))
const selection = { shapeIds: ['shape:source'], bounds: { x: 0, y: 0, w: 400, h: 400 }, imageDataUrl: 'data:image/png;base64,aW1hZ2U=' }
const opts = { apiKey: '', model: 'gemini-flash-latest', selection, prompt: 'Update the source', useProxy: true }

test('all three actual audit failures remain rejected; one validation-aware correction recovers without relaxing physics', async () => {
  assert.equal(failures.length, 3)
  for (const bad of failures) {
    assert.throws(() => parseInterpretation(bad), /annotations\[0\]/)
    const fixed = structuredClone(bad)
    for (const a of fixed.scene.annotations) if (!a.targetId && !a.position) a.targetId = fixed.scene.objects[0].id
    const expected = parseInterpretation(fixed)
    const calls: any[] = []
    const client: AIClient = { models: { generateContent: async params => {
      calls.push(params)
      return { text: JSON.stringify(calls.length === 1 ? bad : fixed) } as any
    } } }
    const result = await interpretDiagram({ ...opts, client })
    assert.deepEqual(result, expected)
    assert.equal(calls.length, 2)
    const parts = calls[1].contents[0].parts
    assert.deepEqual(parts[1].inlineData, { mimeType: 'image/png', data: 'aW1hZ2U=' })
    assert.match(parts.at(-1).text, /annotations\[0\]/)
    assert.match(parts.at(-1).text, /physical object/)
  }
})

test('correction is bounded and still rejects invalid physical quantities', async () => {
  const bad = structuredClone(failures[0]); bad.scene.gravity = -9
  let calls = 0
  const client: AIClient = { models: { generateContent: async () => { calls++; return { text: JSON.stringify(bad) } as any } } }
  await assert.rejects(interpretDiagram({ ...opts, client }), /invalid scientific scene/)
  assert.equal(calls, 2)
})

test('tutoring context is bounded, scoped to page/source and excludes unrelated sessions', () => {
  const history = new TutorConversation()
  history.select('page:a', ['ink:a'])
  for (let i = 0; i < 8; i++) history.remember('question ' + i, 'hint ' + i)
  assert.equal(history.read().length, 8)
  history.select('page:a', ['ink:a', 'ink:new'])
  assert.equal(history.read().at(-1)?.text, 'hint 7')
  history.select('page:b', ['ink:a'])
  assert.deepEqual(history.read(), [])
  history.remember('private other-page question', 'answer')
  history.select('page:b', ['unrelated'])
  assert.deepEqual(history.read(), [])
})
