import { LESSON_TARGETS } from './targets'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LESSONS, isLessonActivation, identifyBuiltInLesson } from './definitions'
import { clearlyNonEnglish } from '../ai/language'
import { INITIAL_WEIGHTS, solveDijkstra, validateWeights } from './dijkstra'
test('universal activation normalizes case, punctuation and whitespace; other questions stay live',()=>{
 assert(isLessonActivation('  Explain THIS page, to me!  '));assert(!isLessonActivation('Explain this equation to me'));assert(!isLessonActivation('Do not explain this page to me'))
 assert.equal(Object.keys(LESSONS).length,5)
 for(const lesson of Object.values(LESSONS)){assert.equal(lesson.version,1);assert(lesson.segments.length>=4);assert(!clearlyNonEnglish(lesson.result));for(const segment of lesson.segments){assert(segment.text.length>100);assert(!clearlyNonEnglish(segment.text));for(const action of segment.actions){assert(action.at>=0&&action.at<=1);assert(LESSON_TARGETS[lesson.id][action.target]);if(action.toTarget)assert(LESSON_TARGETS[lesson.id][action.toTarget])}}}
})
test('Dijkstra derives distances and changed route from actual editable weights',()=>{
 const before=solveDijkstra({...INITIAL_WEIGHTS});assert.equal(before.cost,10);assert.deepEqual(before.path,['A','C','B','D','E']);assert.deepEqual(before.distances,{A:0,B:3,C:2,D:8,E:10})
 const after=solveDijkstra({...INITIAL_WEIGHTS,'b-d':20});assert.equal(after.cost,12);assert.deepEqual(after.path,['A','C','E']);assert.equal(after.distances.D,10)
 assert.throws(()=>validateWeights({...INITIAL_WEIGHTS,'b-d':-1}));assert.throws(()=>validateWeights({...INITIAL_WEIGHTS,'b-d':NaN}));assert.equal(solveDijkstra({...INITIAL_WEIGHTS,'a-c':0}).cost,8)
})
test('English guard preserves notation, code and short proper nouns',()=>{
 assert(!clearlyNonEnglish('F = −kx, τ = Fr sin(φ), θ and Δ, print(42). Kyoto 東京.'));assert(clearlyNonEnglish('これは英語ではない長い説明です。'))
})

test('five authored storyboards reserve readable teaching ink without covering the model card', async () => {
 const { LESSON_NOTE_SLOTS, LESSON_MODEL_POSITIONS } = await import('./targets')
 const { storyboard } = await import('./storyboards')
 const insidePaper = (box: { x: number; y: number; w: number; h: number }, label: string) => {
  assert([box.x, box.y, box.w, box.h].every(Number.isFinite), `${label}: finite geometry`)
  assert(box.w > 0 && box.h > 0 && box.x >= 0 && box.y >= 0 && box.x + box.w <= 960 && box.y + box.h <= 1320, `${label}: page bounds`)
 }
 for (const lesson of Object.values(LESSONS)) {
  const actions = lesson.segments.flatMap(segment => segment.actions), notes = actions.filter(action => action.kind === 'note')
  assert(actions.length >= 20 && actions.length <= 35, `${lesson.id}: useful visual density`)
  assert(notes.length >= 6 && notes.length <= 10, `${lesson.id}: substantial handwriting`)
  assert.equal(new Set(actions.map(action => action.id)).size, actions.length, `${lesson.id}: unique persistent identities`)
  assert(new Set(actions.map(action => action.kind)).size >= 4, `${lesson.id}: varied teaching marks`)
  assert.equal(new Set(notes.map(action => JSON.stringify(action.geometry.noteBox))).size, notes.length, `${lesson.id}: notes have independent space`)
  for (const segment of lesson.segments) {
   assert.deepEqual(storyboard(lesson.id, segment.id, segment.text).actions, segment.actions, `${lesson.id}/${segment.id}: deterministic authoring`)
   const beats = segment.beats!
   assert(beats.length >= 3, 'Long passages must have conceptual sentence beats')
   assert.equal(beats[0].at, 0); assert.equal(beats.at(-1)!.end, 1)
   assert.equal(beats.map(beat => beat.text).join(' ').replace(/\s+/g, ' ').trim(), segment.text.replace(/\s+/g, ' ').trim(), 'Beat captions retain the exact prepared narration')
   for (let index = 0; index < beats.length; index++) {
    const beat = beats[index]
    assert(beat.text.trim() && beat.at >= 0 && beat.end > beat.at && beat.end <= 1)
    if (index) assert.equal(beat.at, beats[index - 1].end, 'No gaps or reordered conceptual beats')
   }
   for (const action of segment.actions) {
    assert(action.id.startsWith(`${lesson.id}-${segment.id}-`), 'IDs survive scene reconstruction and are scoped to their segment')
    assert(Number.isInteger(action.beat) && action.beat! >= 0 && action.beat! < beats.length, `${action.id}: valid sentence binding`)
    const cue = beats[action.beat!]
    assert(action.at >= cue.at && action.at <= cue.end, `${action.id}: fallback cue belongs to its sentence`)
    const box = action.geometry.bounds, card = LESSON_MODEL_POSITIONS[lesson.id]
    insidePaper(box, action.id)
    assert(!(box.x < card.x + card.w && box.x + box.w > card.x && box.y < card.y + card.h && box.y + box.h > card.y), `${action.id}: model launch card stays clear`)
    if (action.kind === 'note') {
     assert(action.text?.trim() && action.text.length <= 180)
     assert(action.geometry.noteBox && LESSON_NOTE_SLOTS[lesson.id].some(slot => JSON.stringify(slot) === JSON.stringify(action.geometry.noteBox)), `${action.id}: no playback whitespace search`)
     assert(action.geometry.fontSize! >= 18 && action.geometry.fontSize! <= 24, `${action.id}: readable authored handwriting size`)
    }
    if (['sketch', 'freehand', 'arrow'].includes(action.kind)) assert(action.geometry.paths?.length, `${action.id}: explicit pen trajectories`)
    for (const path of action.geometry.paths || []) {
     assert(path.length >= 2 && path.length <= 1024, `${action.id}: bounded drawable stroke`)
     for (const point of path) {
      assert.equal(point.length, 2)
      assert(point.every(Number.isFinite) && point[0] >= 0 && point[0] <= 960 && point[1] >= 0 && point[1] <= 1320, `${action.id}: finite page-space point`)
      assert(point[0] >= box.x && point[0] <= box.x + box.w && point[1] >= box.y && point[1] <= box.y + box.h, `${action.id}: pen stays inside its authored bounds`)
     }
    }
   }
  }
 }
})

test('shared lesson clock excludes pauses and resumes outstanding work once', async () => {
 const { LessonPlayback } = await import('./playback')
 let now = 0
 const clock = new LessonPlayback(() => now), states: boolean[] = [], signal = new AbortController().signal
 const unsubscribe = clock.subscribe(paused => states.push(paused))
 assert.equal(clock.activeTime(), 0)
 now = 100; clock.pause(); clock.pause()
 assert(clock.paused); assert.equal(clock.activeTime(), 100)
 let resumed = 0
 const waiting = clock.wait(signal).then(() => { resumed++ })
 now = 1100; await Promise.resolve()
 assert.equal(resumed, 0, 'No pending drawing/cursor work advances during a pause')
 assert.equal(clock.activeTime(), 100)
 clock.resume(); clock.resume(); await waiting
 assert.equal(resumed, 1); assert.equal(clock.activeTime(), 100)
 now = 1400; assert.equal(clock.activeTime(), 400)
 assert.deepEqual(states, [false, true, false])
 unsubscribe(); clock.pause(); now = 2000; clock.resume()
 assert.deepEqual(states, [false, true, false], 'Disposed playback listeners stay detached')
 await clock.wait(signal)
})

test('canceling while paused rejects waits immediately and leaves no stale resume task', async () => {
 const { LessonPlayback } = await import('./playback')
 const clock = new LessonPlayback(() => 100), controller = new AbortController()
 clock.pause()
 let advanced = false
 const blocked = clock.wait(controller.signal).then(() => { advanced = true })
 controller.abort(new DOMException('Student canceled the lesson', 'AbortError'))
 await assert.rejects(blocked, { name: 'AbortError' })
 clock.resume(); await Promise.resolve()
 assert.equal(advanced, false)
 assert.throws(() => clock.wait(controller.signal), { name: 'AbortError' })
})

test('spoken activation accepts polite transcription without consuming other requests', () => {
 for (const text of ['Explain this page to me.', 'Please explain this page to me', 'Can you explain this page to me, please?', 'Could you please explain this page to me?']) assert(isLessonActivation(text), text)
 for (const text of ['Do not explain this page to me', 'Why does explain this page to me not work?', 'Explain this equation to me', 'Can you explain this page to me and delete it?']) assert(!isLessonActivation(text), text)
})
test('legacy lesson recognition requires the built-in source wording, not a topic keyword', () => {
 assert.equal(identifyBuiltInLesson(['Simple harmonic motion', 'The simple pendulum', 'Assume a massless, rigid link.']), 'pendulum')
 assert.equal(identifyBuiltInLesson(['Motion through gears', 'Driver: 20 teeth', 'Driven: 40 teeth']), 'gears')
 assert.equal(identifyBuiltInLesson(["Dijkstra's shortest path", 'Weighted graph example (source = A)', 'Edge relaxation rule:']), 'dijkstra')
 assert.equal(identifyBuiltInLesson(['Piston & crankshaft assembly', 'Six interlocking parts — mechanical assembly order matters!', '2D CAD cross-section (circle & tap 3D)']), 'piston')
 assert.equal(identifyBuiltInLesson(['Two-cylinder engine', 'Opposed cylinders · conceptual section', 'Rods → crankshaft']), 'engine')
 assert.equal(identifyBuiltInLesson(['My pendulum', 'T = 2π√(L/g)']), null)
 assert.equal(identifyBuiltInLesson(['Simple harmonic motion', 'The simple pendulum']), null)
 assert.equal(identifyBuiltInLesson(['Motion through gears', 'Driver: 20 teeth', 'Driven: 40 teeth', 'Two-cylinder engine', 'Opposed cylinders · conceptual section', 'Rods → crankshaft']), null)
})

test('concise narration keeps ordered core cues, every final writing cue and the launch introduction', async () => {
 const {conciseBeats}=await import('./concise')
 for(const lesson of Object.values(LESSONS))for(const segment of lesson.segments){
  const brief=conciseBeats(segment)
  assert.equal(brief[0].text,segment.beats![0].text)
  assert(brief.length<segment.beats!.length)
  for(let i=1;i<brief.length;i++)assert(brief[i].index>brief[i-1].index)
  if(segment.id==='launch')assert.equal(brief.length,2)
  else assert.equal(brief.at(-1)!.index,segment.beats!.length-1)
 }
})
