import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CopilotCommandExecutor } from './commands'
import { CopilotEventBus } from './events'
import { validatePartManifest } from './manifest'
import {
  answerOfflinePartQuery,
  OFFLINE_QUICK_CHIPS,
  OfflineVoiceFallback,
  runOfflineChipAction,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from './offlineFallback'
import type {
  CopilotSceneAdapter,
  CopilotViewState,
  PartManifest,
  SectionAxis,
} from './types'

const ENGINE_MANIFEST_PATH = resolve(
  fileURLToPath(new URL('../../public/models/2cylinder-engine.parts.json', import.meta.url))
)

function loadRealEngineManifest(): PartManifest {
  const raw = JSON.parse(readFileSync(ENGINE_MANIFEST_PATH, 'utf8')) as unknown
  return validatePartManifest(raw)
}

function createMockScene(manifest: PartManifest) {
  const allIds = manifest.parts.map((p) => p.id)

  const state: CopilotViewState = {
    modelId: manifest.modelId,
    modelTitle: manifest.displayName,
    interactionMode: 'VIEW',
    renderMode: 'paper',
    explodeFactor: 0,
    section: { active: false, axis: 'y', offset: 0 },
    selectedPartId: null,
    highlightedPartId: null,
    isolatedPartIds: [],
    hiddenPartIds: [],
    visiblePartIds: [...allIds],
    partCount: manifest.parts.length,
  }

  let focusedPartId: string | null = null
  let resetCount = 0

  const recomputeVisible = () => {
    if (state.isolatedPartIds.length > 0) {
      const iso = new Set(state.isolatedPartIds)
      const hidden = new Set(state.hiddenPartIds)
      state.visiblePartIds = allIds.filter((id) => iso.has(id) && !hidden.has(id))
      return
    }
    const hidden = new Set(state.hiddenPartIds)
    state.visiblePartIds = allIds.filter((id) => !hidden.has(id))
  }

  const adapter: CopilotSceneAdapter = {
    explode(factor: number) {
      state.explodeFactor = factor
    },
    isolate(partIds: string[]) {
      state.isolatedPartIds = [...partIds]
      state.hiddenPartIds = allIds.filter((id) => !partIds.includes(id))
      recomputeVisible()
    },
    show(partIds: string[]) {
      const toShow = new Set(partIds)
      state.hiddenPartIds = state.hiddenPartIds.filter((id) => !toShow.has(id))
      recomputeVisible()
    },
    hide(partIds: string[]) {
      for (const id of partIds) {
        if (!state.hiddenPartIds.includes(id)) state.hiddenPartIds.push(id)
      }
      recomputeVisible()
    },
    highlight(partId: string | null) {
      state.highlightedPartId = partId
    },
    focus(partId: string) {
      focusedPartId = partId
      state.highlightedPartId = partId
    },
    section(axis: SectionAxis, offset: number) {
      state.section = { active: true, axis, offset }
    },
    reset() {
      resetCount += 1
      focusedPartId = null
      state.explodeFactor = 0
      state.section = { active: false, axis: 'y', offset: 0 }
      state.selectedPartId = null
      state.highlightedPartId = null
      state.isolatedPartIds = []
      state.hiddenPartIds = []
      state.visiblePartIds = [...allIds]
    },
    select(partId: string | null) {
      state.selectedPartId = partId
      state.highlightedPartId = partId
    },
    getPartBoundsMm() {
      return null
    },
    getState() {
      return {
        ...state,
        section: { ...state.section },
        isolatedPartIds: [...state.isolatedPartIds],
        hiddenPartIds: [...state.hiddenPartIds],
        visiblePartIds: [...state.visiblePartIds],
      }
    },
  }

  return {
    adapter,
    get state() {
      return state
    },
    get focusedPartId() {
      return focusedPartId
    },
    get resetCount() {
      return resetCount
    },
  }
}

function withNoNetworkFetch<T>(fn: () => T): T {
  const originalFetch = globalThis.fetch
  let fetchCalls = 0
  globalThis.fetch = (async () => {
    fetchCalls += 1
    throw new Error('Unexpected network request in offline mode')
  }) as typeof fetch

  try {
    const result = fn()
    assert.equal(fetchCalls, 0, 'Offline operations must make zero network requests')
    return result
  } finally {
    globalThis.fetch = originalFetch
  }
}

test('OFFLINE_QUICK_CHIPS aligns with 2cylinder-engine.parts.json IDs and labels', () => {
  const manifest = loadRealEngineManifest()
  const manifestIds = new Set(manifest.parts.map((p) => p.id))

  assert.deepEqual(
    OFFLINE_QUICK_CHIPS.map((c) => [c.id, c.label]),
    [
      ['tour', 'Break it down'],
      ['explode', 'Explode 65%'],
      ['assemble', 'Reassemble'],
      ['section', 'Section cut'],
      ['crankshaft', 'Crankshaft'],
      ['pistons', 'Pistons'],
      ['camshaft', 'Camshaft & Timing'],
      ['reset', 'Reset'],
    ]
  )

  for (const chip of OFFLINE_QUICK_CHIPS) {
    for (const partId of chip.partIds ?? []) {
      assert.ok(manifestIds.has(partId), `Chip "${chip.id}" references valid manifest ID "${partId}"`)
    }
  }
})

test('runOfflineChipAction executes every chip deterministically with manifest-grounded narration and zero fetch', () => {
  const manifest = loadRealEngineManifest()
  const scene = createMockScene(manifest)
  const bus = new CopilotEventBus()
  const executor = new CopilotCommandExecutor(manifest, scene.adapter, bus)

  withNoNetworkFetch(() => {
    const tourOutcome = runOfflineChipAction('tour', executor, manifest)
    assert.equal(tourOutcome.commandResult.ok, true)
    assert.equal(scene.state.explodeFactor, 0.65)
    assert.match(tourOutcome.narration, /2-Cylinder Engine/)
    assert.match(tourOutcome.narration, /65%/)

    const assembleOutcome = runOfflineChipAction('assemble', executor, manifest)
    assert.equal(assembleOutcome.commandResult.ok, true)
    assert.equal(scene.state.explodeFactor, 0)
    assert.match(assembleOutcome.narration, /Reassembled/i)

    const explodeOutcome = runOfflineChipAction('explode', executor, manifest)
    assert.equal(explodeOutcome.commandResult.ok, true)
    assert.equal(scene.state.explodeFactor, 0.65)
    assert.match(explodeOutcome.narration, /65%/)

    const sectionOutcome = runOfflineChipAction('section', executor, manifest)
    assert.equal(sectionOutcome.commandResult.ok, true)
    assert.deepEqual(scene.state.section, { active: true, axis: 'y', offset: 0 })
    assert.match(sectionOutcome.narration, /Y cross-section/i)

    const crankshaftOutcome = runOfflineChipAction('crankshaft', executor, manifest)
    assert.equal(crankshaftOutcome.commandResult.ok, true)
    assert.equal(crankshaftOutcome.partId, 'crankshaft')
    assert.equal(scene.focusedPartId, 'crankshaft')
    assert.match(crankshaftOutcome.narration, /Crankshaft:/)
    assert.match(crankshaftOutcome.narration, /rotational torque/i)
    assert.match(crankshaftOutcome.narration, /Connects to Crankcase, Crankshaft Timing Gear, Left Connecting Rod, and Right Connecting Rod\./)

    const pistonsOutcome = runOfflineChipAction('pistons', executor, manifest)
    assert.equal(pistonsOutcome.commandResult.ok, true)
    assert.deepEqual(scene.state.isolatedPartIds, ['left-piston', 'right-piston'])
    assert.deepEqual(scene.state.visiblePartIds, ['left-piston', 'right-piston'])
    assert.match(pistonsOutcome.narration, /Left Piston and Right Piston/)
    assert.match(pistonsOutcome.narration, /Reciprocates inside the left cylinder bore/i)
    assert.match(pistonsOutcome.narration, /Connects to/i)

    const camshaftOutcome = runOfflineChipAction('camshaft', executor, manifest)
    assert.equal(camshaftOutcome.commandResult.ok, true)
    assert.equal(camshaftOutcome.partId, 'camshaft')
    assert.equal(scene.focusedPartId, 'camshaft')
    assert.deepEqual(scene.state.isolatedPartIds, [
      'camshaft',
      'camshaft-timing-gear',
      'crankshaft-timing-gear',
    ])
    assert.match(camshaftOutcome.narration, /Camshaft:/)
    assert.match(camshaftOutcome.narration, /half crankshaft speed/i)
    assert.match(camshaftOutcome.narration, /Connects to Crankcase, Camshaft Timing Gear, and Valve Lifters\./)

    const resetOutcome = runOfflineChipAction('reset', executor, manifest)
    assert.equal(resetOutcome.commandResult.ok, true)
    assert.equal(scene.resetCount, 1)
    assert.equal(scene.state.explodeFactor, 0)
    assert.equal(scene.state.section.active, false)
    assert.deepEqual(scene.state.isolatedPartIds, [])
    assert.equal(scene.state.visiblePartIds.length, manifest.parts.length)
    assert.match(resetOutcome.narration, /Reset 2-Cylinder Engine/i)

    const unknownOutcome = runOfflineChipAction('nonexistent-chip', executor, manifest)
    assert.equal(unknownOutcome.commandResult.ok, false)
    assert.ok((unknownOutcome.commandResult.suggestions ?? []).includes('crankshaft'))
    assert.match(unknownOutcome.narration, /Unknown quick action/i)

    const nullManifestExplode = runOfflineChipAction('explode', executor, null)
    assert.equal(nullManifestExplode.commandResult.ok, true)
    assert.match(nullManifestExplode.narration, /65%/)
  })
})

test('answerOfflinePartQuery focuses matched parts, handles intents, and returns suggestions for unknown parts', () => {
  const manifest = loadRealEngineManifest()
  const scene = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, scene.adapter)

  withNoNetworkFetch(() => {
    const directRes = answerOfflinePartQuery('crankshaft', manifest, executor)
    assert.equal(directRes.commandResult.ok, true)
    assert.equal(directRes.partId, 'crankshaft')
    assert.equal(scene.focusedPartId, 'crankshaft')
    assert.match(directRes.narration, /Crankshaft:/)
    assert.match(directRes.narration, /Connects to/i)

    const synonymRes = answerOfflinePartQuery('spark plug', manifest, executor)
    assert.equal(synonymRes.commandResult.ok, true)
    assert.equal(synonymRes.partId, 'left-spark-plug')
    assert.equal(scene.focusedPartId, 'left-spark-plug')
    assert.match(synonymRes.narration, /Left Spark Plug:/)
    assert.match(synonymRes.narration, /high-voltage electrical arc/i)
    assert.match(synonymRes.narration, /Left Cylinder Head/)

    const questionRes = answerOfflinePartQuery('What does the camshaft do?', manifest, executor)
    assert.equal(questionRes.commandResult.ok, true)
    assert.equal(questionRes.partId, 'camshaft')
    assert.equal(scene.focusedPartId, 'camshaft')
    assert.match(questionRes.narration, /Camshaft:/)
    assert.match(questionRes.narration, /valve lifters/i)

    const groupRes = answerOfflinePartQuery('pistons', manifest, executor)
    assert.equal(groupRes.commandResult.ok, true)
    assert.ok(scene.state.isolatedPartIds.includes('left-piston'))
    assert.ok(scene.state.isolatedPartIds.includes('right-piston'))
    assert.match(groupRes.narration, /Left Piston/)

    const explodeIntent = answerOfflinePartQuery('explode 80%', manifest, executor)
    assert.equal(explodeIntent.commandResult.ok, true)
    assert.equal(scene.state.explodeFactor, 0.8)
    assert.match(explodeIntent.narration, /80%/)

    const assembleIntent = answerOfflinePartQuery('reassemble', manifest, executor)
    assert.equal(assembleIntent.commandResult.ok, true)
    assert.equal(scene.state.explodeFactor, 0)

    const sectionIntent = answerOfflinePartQuery('section cut x 0.25', manifest, executor)
    assert.equal(sectionIntent.commandResult.ok, true)
    assert.deepEqual(scene.state.section, { active: true, axis: 'x', offset: 0.25 })

    const countAllIntent = answerOfflinePartQuery('how many parts are in this engine?', manifest, executor)
    assert.equal(countAllIntent.commandResult.ok, true)
    assert.equal(manifest.parts.length, 23)
    assert.match(countAllIntent.narration, new RegExp(`${manifest.parts.length} parts`))

    const countFilteredIntent = answerOfflinePartQuery('how many cylinder barrels', manifest, executor)
    assert.equal(countFilteredIntent.commandResult.ok, true)
    assert.match(countFilteredIntent.narration, /2 matching parts/)
    assert.match(countFilteredIntent.narration, /Left Cylinder Barrel/)

    const isolateIntent = answerOfflinePartQuery('isolate valve lifters', manifest, executor)
    assert.equal(isolateIntent.commandResult.ok, true)
    assert.deepEqual(scene.state.isolatedPartIds, ['valve-lifters'])

    const resetIntent = answerOfflinePartQuery('reset view', manifest, executor)
    assert.equal(resetIntent.commandResult.ok, true)
    assert.equal(scene.state.section.active, false)
    assert.deepEqual(scene.state.isolatedPartIds, [])

    const unknownRes = answerOfflinePartQuery('turbocharger', manifest, executor)
    assert.equal(unknownRes.commandResult.ok, false)
    assert.equal(unknownRes.partId, undefined)
    assert.match(unknownRes.commandResult.error ?? '', /Unknown part/i)
    assert.ok((unknownRes.commandResult.suggestions ?? []).length > 0)
    assert.match(unknownRes.narration, /couldn't find "turbocharger"/i)
    assert.match(unknownRes.narration, /Try asking about/i)

    const emptyRes = answerOfflinePartQuery('   ', manifest, executor)
    assert.equal(emptyRes.commandResult.ok, false)
    assert.ok((emptyRes.commandResult.suggestions ?? []).length > 0)

    const nullManifestMatch = answerOfflinePartQuery('crankshaft', null, executor)
    assert.equal(nullManifestMatch.commandResult.ok, true)
    assert.equal(nullManifestMatch.partId, 'crankshaft')
    assert.match(nullManifestMatch.narration, /Focused on Crankshaft/i)
  })
})

test('OfflineVoiceFallback speaks, cancels prior utterances, stops synchronously <= 150ms, and supports caption-only mode', () => {
  withNoNetworkFetch(() => {
    const captions: string[] = []
    const spokenUtterances: SpeechUtteranceLike[] = []
    let cancelCount = 0

    const mockSynth: SpeechSynthesisLike = {
      speak(utterance) {
        spokenUtterances.push(utterance)
      },
      cancel() {
        cancelCount += 1
      },
    }

    const voice = new OfflineVoiceFallback({
      synthesis: mockSynth,
      onCaption: (text) => captions.push(text),
    })

    assert.equal(voice.isSpeechSupported, true)
    assert.equal(voice.isSpeaking, false)

    let firstEnded = false
    voice.speak('Crankshaft rotates to drive the connecting rods.', () => {
      firstEnded = true
    })

    assert.equal(voice.isSpeaking, true)
    assert.equal(spokenUtterances.length, 1)
    assert.equal(cancelCount, 1, 'speak() calls stop() first to cancel any prior utterance')
    assert.equal(captions[0], 'Crankshaft rotates to drive the connecting rods.')

    let secondEnded = false
    voice.speak('Camshaft rotates at half crankshaft speed.', () => {
      secondEnded = true
    })

    assert.equal(cancelCount, 2)
    assert.equal(spokenUtterances.length, 2)
    // Stale callback from first utterance must be ignored after cancellation
    spokenUtterances[0].onend?.()
    assert.equal(firstEnded, false)
    assert.equal(voice.isSpeaking, true)

    const stopStart = performance.now()
    voice.stop()
    const stopElapsedMs = performance.now() - stopStart

    assert.ok(stopElapsedMs <= 150, `Expected synchronous stop <= 150ms, got ${stopElapsedMs}ms`)
    assert.equal(voice.isSpeaking, false)
    assert.equal(cancelCount, 3)

    // Stale callback after stop() must not trigger onEnd or mark speaking true
    spokenUtterances[1].onend?.()
    assert.equal(secondEnded, false)
    assert.equal(voice.isSpeaking, false)

    // Natural utterance completion invokes onEnd and resets speaking state
    let thirdEnded = false
    voice.speak('Left Spark Plug ignites the charge.', () => {
      thirdEnded = true
    })
    assert.equal(voice.isSpeaking, true)
    spokenUtterances[2].onend?.()
    assert.equal(thirdEnded, true)
    assert.equal(voice.isSpeaking, false)

    // Default Node environment without window.speechSynthesis degrades cleanly to caption-only mode
    const nodeCaptions: string[] = []
    const captionOnly = new OfflineVoiceFallback({ onCaption: (text) => nodeCaptions.push(text) })
    assert.equal(captionOnly.isSpeechSupported, false)
    assert.equal(captionOnly.isSpeaking, false)

    let captionOnlyEnded = false
    captionOnly.speak('Caption fallback remains active off-grid.', () => {
      captionOnlyEnded = true
    })
    assert.equal(captionOnly.isSpeaking, false)
    assert.equal(captionOnlyEnded, true)
    assert.equal(captionOnly.lastCaption, 'Caption fallback remains active off-grid.')
    assert.deepEqual(nodeCaptions, ['Caption fallback remains active off-grid.'])
    captionOnly.stop()
    assert.equal(captionOnly.isSpeaking, false)

    // Explicit null disables synthesis cleanly
    const nullSynthVoice = new OfflineVoiceFallback(null)
    assert.equal(nullSynthVoice.isSpeechSupported, false)
    nullSynthVoice.speak('Silent caption')
    assert.equal(nullSynthVoice.lastCaption, 'Silent caption')
    nullSynthVoice.stop()
    assert.equal(nullSynthVoice.isSpeaking, false)

    // Throwing synthesis methods in restricted environments never throw
    const restrictedVoice = new OfflineVoiceFallback({
      speak() {
        throw new Error('Speech synthesis blocked by sandbox')
      },
      cancel() {
        throw new Error('Speech cancel blocked by sandbox')
      },
    })
    let restrictedEnded = false
    assert.doesNotThrow(() => {
      restrictedVoice.speak('Fallback text survives sandbox error.', () => {
        restrictedEnded = true
      })
      restrictedVoice.stop()
    })
    assert.equal(restrictedEnded, true)
    assert.equal(restrictedVoice.isSpeaking, false)
  })
})
