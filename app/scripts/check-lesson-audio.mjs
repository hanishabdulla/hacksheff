/** Read-only asset verification. Run: npx tsx scripts/check-lesson-audio.mjs. Never calls Gemini. */
import { LESSONS } from '../src/lessons/definitions.ts'
import { clearlyNonEnglish } from '../src/ai/language.ts'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const root = new URL('../', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('public/lessons/audio/manifest.json', root), 'utf8'))
assert.equal(manifest.version, 1)
const normalize = text => text.replace(/\s+/g, ' ').trim()
const expected = Object.values(LESSONS).flatMap(lesson => [...lesson.segments, { id: 'result', text: lesson.result }].map(segment => ({ lessonId: lesson.id, ...segment })))
assert.equal(Object.keys(manifest.clips).length, expected.length, 'The manifest must describe exactly the current prepared passages')
const rows = []
let cueCount = 0
for (const segment of expected) {
 const key = `${segment.lessonId}:${segment.id}`, clip = manifest.clips[key]
 assert(clip, `Missing packaged audio: ${key}`)
 assert.equal(clip.lessonId, segment.lessonId); assert.equal(clip.segmentId, segment.id)
 assert.equal(clip.text, segment.text, `Outdated prepared narration: ${key}`)
 assert.equal(clip.textHash, createHash('sha256').update(segment.text).digest('hex'), `Outdated narration hash: ${key}`)
 assert.equal(clip.url, `/lessons/audio/${segment.lessonId}-${segment.id}.wav`, `Only this exact bundled asset may be loaded: ${key}`)
 assert.equal(clip.provider, 'Gemini Live'); assert.equal(clip.sampleRate, 24000)
 assert(typeof clip.transcript === 'string' && clip.transcript.trim() && !clearlyNonEnglish(clip.transcript), `English native-audio transcript: ${key}`)
 const bytes = await readFile(new URL(`public${clip.url}`, root))
 assert.equal(bytes.subarray(0, 4).toString(), 'RIFF'); assert.equal(bytes.subarray(8, 12).toString(), 'WAVE')
 assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, `${key}: complete RIFF file`)
 assert.equal(bytes.readUInt32LE(40) + 44, bytes.length, `${key}: complete PCM payload`)
 assert.equal(bytes.readUInt16LE(20), 1); assert.equal(bytes.readUInt16LE(22), 1)
 assert.equal(bytes.readUInt32LE(24), 24000); assert.equal(bytes.readUInt16LE(34), 16)
 const duration = (bytes.length - 44) / 48000
 assert(Math.abs(duration - clip.duration) < 1e-6, `${key}: duration must come from actual PCM, not estimated speech time`)
 const beats = segment.beats?.length ? segment.beats : [{ text: segment.text }]
 assert.equal(clip.cues.length, beats.length, `${key}: every conceptual beat has a caption cue`)
 let previousEnd = 0
 for (let index = 0; index < clip.cues.length; index++) {
  const cue = clip.cues[index]
  assert.equal(normalize(cue.text), normalize(beats[index].text), `${key}: cue text/order matches the authored sentence`)
  assert(Number.isFinite(cue.start) && Number.isFinite(cue.end) && cue.start >= 0 && cue.end > cue.start && cue.end <= duration + .001, `${key}: bounded real-audio cue time`)
  assert(Math.abs(cue.start - previousEnd) < .001, `${key}: caption cues are contiguous and ordered`)
  previousEnd = cue.end; cueCount++
 }
 assert(Math.abs(previousEnd - duration) < .001, `${key}: final caption reaches the actual audio ending`)
 assert.equal(normalize(clip.cues.map(cue => cue.text).join(' ')), normalize(segment.text), `${key}: captions cover the complete prepared passage`)
 let square = 0, samples = 0
 for (let offset = 44; offset + 1 < bytes.length; offset += 32) { const value = bytes.readInt16LE(offset) / 32768; square += value * value; samples++ }
 const rms = Math.sqrt(square / samples)
 assert(rms > .0005, `${key}: narration must contain audible PCM rather than a silent fixture`)
 rows.push({ key, bytes: bytes.length, duration, rms, model: clip.model, voice: clip.voice })
}
console.log(JSON.stringify({
 clips: rows.length, sentenceCues: cueCount, bytes: rows.reduce((n, row) => n + row.bytes, 0), seconds: rows.reduce((n, row) => n + row.duration, 0),
 models: [...new Set(rows.map(row => row.model))], voices: [...new Set(rows.map(row => row.voice))],
 currentNarrationHashes: true, actualPcmDurations: true, cueTextOrderTimes: true, nonSilentEnglishAudio: true, regenerated: 0,
 cueTiming: 'Authored sentence beats aligned to local PCM pauses; not provider word timestamps.',
}, null, 2))
