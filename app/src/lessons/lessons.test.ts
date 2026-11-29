import { LESSON_TARGETS } from './targets'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LESSONS, isLessonActivation } from './definitions'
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
