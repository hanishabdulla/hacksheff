import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Editor } from 'tldraw'
import { GoogleGenAI } from '@google/genai'
import { withAbort } from '../ai/cancellation'
import { AudioEngine } from '../ai/audioEngine'
import { ChalkSession } from '../ai/geminiSession'

test('cancellation settles an ignored SDK signal and consumes its late rejection', async () => {
  let rejectLate!: (error: Error) => void
  const upstream = new Promise<string>((_, reject) => { rejectLate = reject })
  const controller = new AbortController()
  const pending = withAbort(upstream, controller.signal)
  controller.abort(new DOMException('Superseded', 'AbortError'))
  await assert.rejects(pending, { name: 'AbortError' })
  rejectLate(new Error('Late upstream failure'))
  await Promise.resolve()
})

test('finished audio is isolated from the next recording buffer', async () => {
  const engine = new AudioEngine()
  const buffer = engine as unknown as { recordedChunks: Int16Array[] }
  buffer.recordedChunks = [new Int16Array([100, 200, 300])]
  const finished = engine.stopCapture()
  buffer.recordedChunks = [new Int16Array([-1000, -2000])]
  const wav = Buffer.from((await finished).wavBase64, 'base64')
  assert.deepEqual([wav.readInt16LE(44), wav.readInt16LE(46), wav.readInt16LE(48)], [100, 200, 300])
  assert.equal(wav.length, 50)
})

test('superseded explanation cannot apply late annotation tool calls', async () => {
  let resolveModel!: (value: unknown) => void
  const response = new Promise(resolve => { resolveModel = resolve })
  let writes = 0
  const audio = { stopPlayback() {}, speakTextFallback: async () => {} } as unknown as AudioEngine
  const session = new ChalkSession({
    apiKey: 'test-key', flashModel: 'test', imageModel: 'test', liveModel: null,
    voiceMode: 'turn', tutorStyle: 'explain', editor: { deleteShapes() { writes++ } } as unknown as Editor,
    audio, callbacks: { onOrbState() {}, onConnStatus() {}, onCaption() {}, onLog() {} },
  })
  session.ai = { models: { generateContent: () => response } } as unknown as GoogleGenAI
  const controller = new AbortController()
  const pending = session.sendSelectedPrompt('Explain this', {
    shapeIds: ['shape:a'], bounds: { x: 0, y: 0, w: 100, h: 100 }, imageDataUrl: 'data:image/png;base64,aW1hZ2U=',
  }, null, null, controller.signal)
  controller.abort(new DOMException('New drawing', 'AbortError'))
  await assert.rejects(pending, { name: 'AbortError' })
  resolveModel({ text: 'Old response', functionCalls: [{ name: 'clear_my_marks', args: {} }] })
  await Promise.resolve()
  assert.equal(writes, 0)
  session.disconnect()
})
