import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CopilotCommandExecutor } from './commands'
import { CopilotEventBus } from './events'
import { validatePartManifest } from './manifest'
import {
  TOUR_ALLOWED_COMMANDS,
  TOUR_INTERRUPT_PROMPT,
  TourPlayer,
  loadTourScript,
  validateTourScript,
  type TourPlayerState,
} from './tour'
import type {
  CopilotEventMap,
  CopilotSceneAdapter,
  CopilotViewState,
  PartBoundsMm,
  PartManifest,
  SectionAxis,
} from './types'

const MODELS_DIR = resolve(fileURLToPath(new URL('../../public/models', import.meta.url)))
const ENGINE_MANIFEST_PATH = resolve(MODELS_DIR, '2cylinder-engine.parts.json')
const ENGINE_TOUR_PATH = resolve(MODELS_DIR, '2cylinder-engine.tour.json')

function loadRealEngineFixtures() {
  const manifestRaw = JSON.parse(readFileSync(ENGINE_MANIFEST_PATH, 'utf8'))
  const manifest = validatePartManifest(manifestRaw)
  const tourRaw = JSON.parse(readFileSync(ENGINE_TOUR_PATH, 'utf8'))
  const script = validateTourScript(tourRaw, manifest)
  return { manifest, tourRaw, script }
}

function createMockScene(manifest: PartManifest) {
  const allIds = () => manifest.parts.map((part) => part.id)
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
    visiblePartIds: allIds(),
    partCount: manifest.parts.length,
  }

  let focusedPartId: string | null = null
  const calls: Array<{ method: string; args: unknown[] }> = []

  const recomputeVisible = () => {
    const ids = allIds()
    const hidden = new Set(state.hiddenPartIds)
    if (state.isolatedPartIds.length > 0) {
      const isolated = new Set(state.isolatedPartIds)
      state.visiblePartIds = ids.filter((id) => isolated.has(id) && !hidden.has(id))
      return
    }
    state.visiblePartIds = ids.filter((id) => !hidden.has(id))
  }

  const adapter: CopilotSceneAdapter = {
    explode(factor: number, partIds?: string[]) {
      calls.push({ method: 'explode', args: [factor, partIds] })
      state.explodeFactor = factor
    },
    isolate(partIds: string[]) {
      calls.push({ method: 'isolate', args: [partIds] })
      state.isolatedPartIds = [...partIds]
      state.hiddenPartIds = allIds().filter((id) => !partIds.includes(id))
      recomputeVisible()
    },
    show(partIds: string[]) {
      calls.push({ method: 'show', args: [partIds] })
      const toShow = new Set(partIds)
      state.hiddenPartIds = state.hiddenPartIds.filter((id) => !toShow.has(id))
      if (state.isolatedPartIds.length > 0) {
        for (const id of partIds) {
          if (!state.isolatedPartIds.includes(id)) state.isolatedPartIds.push(id)
        }
      }
      recomputeVisible()
    },
    hide(partIds: string[]) {
      calls.push({ method: 'hide', args: [partIds] })
      for (const id of partIds) {
        if (!state.hiddenPartIds.includes(id)) state.hiddenPartIds.push(id)
      }
      recomputeVisible()
    },
    highlight(partId: string | null) {
      calls.push({ method: 'highlight', args: [partId] })
      state.highlightedPartId = partId
    },
    focus(partId: string) {
      calls.push({ method: 'focus', args: [partId] })
      focusedPartId = partId
    },
    section(axis: SectionAxis, offset: number) {
      calls.push({ method: 'section', args: [axis, offset] })
      state.section = { active: true, axis, offset }
    },
    reset() {
      calls.push({ method: 'reset', args: [] })
      state.explodeFactor = 0
      state.section = { active: false, axis: 'y', offset: 0 }
      state.selectedPartId = null
      state.highlightedPartId = null
      state.isolatedPartIds = []
      state.hiddenPartIds = []
      focusedPartId = null
      recomputeVisible()
    },
    select(partId: string | null) {
      calls.push({ method: 'select', args: [partId] })
      state.selectedPartId = partId
    },
    getPartBoundsMm(): PartBoundsMm | null {
      return null
    },
    getState(): CopilotViewState {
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
    calls,
    getFocusedPartId: () => focusedPartId,
  }
}

test('2cylinder-engine.tour.json validates against 2cylinder-engine.parts.json with 6 clean pedagogical steps', () => {
  const { manifest, script } = loadRealEngineFixtures()
  const manifestPartIds = new Set(manifest.parts.map((p) => p.id))

  assert.equal(script.modelId, '2cylinder-engine')
  assert.equal(script.title, 'How a 2-Cylinder Engine Works')
  assert.equal(script.version, 1)
  assert.deepEqual(
    script.steps.map((s) => s.id),
    [
      'overview',
      'crankcase-crankshaft',
      'pistons-rods',
      'timing-camshaft',
      'valvetrain',
      'section-cut',
    ]
  )

  for (const step of script.steps) {
    assert.ok(step.commands.length > 0, `Step ${step.id} should execute at least one command`)
    assert.ok(!/node_\d+/.test(step.say), `Step ${step.id} say must not leak node_* keys`)
    assert.ok(!/\bbody(_\d+)?\b/i.test(step.say), `Step ${step.id} say must not leak body_* names`)
    assert.ok(!/UNVERIFIED/.test(step.say), `Step ${step.id} say must not contain UNVERIFIED`)

    if (step.partId !== undefined) {
      assert.ok(manifestPartIds.has(step.partId), `Unknown step.partId "${step.partId}"`)
    }
    for (const cmd of step.commands) {
      assert.ok(TOUR_ALLOWED_COMMANDS.has(cmd.name), `Disallowed command "${cmd.name}"`)
    }
  }
})

test('validateTourScript enforces schema, command shapes, manifest part IDs, and immutability', () => {
  const { manifest, tourRaw } = loadRealEngineFixtures()

  assert.throws(() => validateTourScript(null), /object/i)
  assert.throws(() => validateTourScript([]), /object/i)
  assert.throws(() => validateTourScript({ ...tourRaw, version: 2 }), /version/i)
  assert.throws(() => validateTourScript({ ...tourRaw, steps: [] }), /non-empty array/i)

  const dupStepId = structuredClone(tourRaw)
  dupStepId.steps[1].id = dupStepId.steps[0].id
  assert.throws(() => validateTourScript(dupStepId, manifest), /duplicate step id/i)

  const unknownCommand = structuredClone(tourRaw)
  unknownCommand.steps[0].commands.push({ name: 'measure', args: { partA: 'crankshaft', partB: 'camshaft' } })
  assert.throws(() => validateTourScript(unknownCommand, manifest), /not an allowed command/i)

  const badExplode = structuredClone(tourRaw)
  badExplode.steps[1].commands[1].args.factor = 1.5
  assert.throws(() => validateTourScript(badExplode, manifest), /factor/i)

  const badSectionAxis = structuredClone(tourRaw)
  badSectionAxis.steps[5].commands[1].args.axis = 'w'
  assert.throws(() => validateTourScript(badSectionAxis, manifest), /axis/i)

  const badSectionOffset = structuredClone(tourRaw)
  badSectionOffset.steps[5].commands[1].args.offset = -1.2
  assert.throws(() => validateTourScript(badSectionOffset, manifest), /offset/i)

  const emptyIsolate = structuredClone(tourRaw)
  emptyIsolate.steps[2].commands[1].args.parts = []
  assert.throws(() => validateTourScript(emptyIsolate, manifest), /non-empty/i)

  const missingFocusPart = structuredClone(tourRaw)
  missingFocusPart.steps[2].commands[2].args = {}
  assert.throws(() => validateTourScript(missingFocusPart, manifest), /part/i)

  const unknownStepPart = structuredClone(tourRaw)
  unknownStepPart.steps[1].partId = 'flux-capacitor'
  assert.throws(() => validateTourScript(unknownStepPart, manifest), /unknown part id/i)

  const unknownCmdPart = structuredClone(tourRaw)
  unknownCmdPart.steps[2].commands[1].args.parts.push('turbo-encabulator')
  assert.throws(() => validateTourScript(unknownCmdPart, manifest), /unknown part id/i)

  const validNullHighlight = structuredClone(tourRaw)
  validNullHighlight.steps[0].commands.push({ name: 'highlight', args: { part: null } })
  validNullHighlight.steps[0].commands.push({ name: 'select', args: { part: null } })
  const validated = validateTourScript(validNullHighlight, manifest)
  assert.equal(validated.steps[0].commands[1].args.part, null)

  // Mutating input after validation does not mutate returned script
  validNullHighlight.steps[2].commands[1].args.parts.push('mutated')
  assert.ok(!(validated.steps[2].commands[1].args.parts as string[]).includes('mutated'))
})

test('loadTourScript fetches /models/<id>.tour.json and returns null gracefully on invalid or missing data', async () => {
  const { manifest, tourRaw } = loadRealEngineFixtures()
  let requestedUrl = ''

  const okFetch = (async (input: string | URL | Request) => {
    requestedUrl = String(input)
    return new Response(JSON.stringify(tourRaw), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch

  const loaded = await loadTourScript('2cylinder-engine', okFetch, manifest)
  assert.equal(requestedUrl, '/models/2cylinder-engine.tour.json')
  assert.ok(loaded)
  assert.equal(loaded.steps.length, 6)

  const notFoundFetch = (async () => new Response('Missing', { status: 404 })) as typeof fetch
  assert.equal(await loadTourScript('missing-engine', notFoundFetch, manifest), null)

  const malformedJsonFetch = (async () => new Response('{not json', { status: 200 })) as typeof fetch
  assert.equal(await loadTourScript('broken-json', malformedJsonFetch, manifest), null)

  const badPartPayload = structuredClone(tourRaw)
  badPartPayload.steps[1].partId = 'nonexistent-part'
  const badPartFetch = (async () =>
    new Response(JSON.stringify(badPartPayload), { status: 200 })) as typeof fetch
  assert.equal(await loadTourScript('bad-parts', badPartFetch, manifest), null)

  const throwingFetch = (async () => {
    throw new Error('Network unreachable')
  }) as typeof fetch
  assert.equal(await loadTourScript('offline', throwingFetch, manifest), null)

  assert.equal(await loadTourScript('../etc/passwd', okFetch, manifest), null)
  assert.equal(await loadTourScript('a/b', okFetch, manifest), null)
  assert.equal(await loadTourScript('   ', okFetch, manifest), null)
})

test('TourPlayer executes all 6 real tour steps via CopilotCommandExecutor, emits events, and supports back/pause/interrupt/resume/stop', () => {
  const { manifest, script } = loadRealEngineFixtures()
  const { adapter, getFocusedPartId } = createMockScene(manifest)
  const events = new CopilotEventBus()
  const executor = new CopilotCommandExecutor(manifest, adapter, events)

  const timeline: string[] = []
  const tourStepEvents: Array<CopilotEventMap['tourStep']> = []
  const narrationEvents: Array<CopilotEventMap['narration']> = []
  const commandEvents: Array<CopilotEventMap['commandExecuted']> = []
  const speechCalls: Array<{ text: string; onEnd?: () => void }> = []
  const stateUpdates: TourPlayerState[] = []
  let stopSpeechCount = 0
  let clockMs = 1000

  events.on('tourStep', (payload) => {
    tourStepEvents.push(payload)
    timeline.push(`event:tourStep:${payload.index}`)
  })
  events.on('narration', (payload) => {
    narrationEvents.push(payload)
    timeline.push(`event:narration:${payload.startMs}`)
  })
  events.on('commandExecuted', (payload) => {
    commandEvents.push(payload)
  })

  const player = new TourPlayer({
    script,
    executor,
    events,
    now: () => {
      clockMs += 100
      return clockMs
    },
    speak: (text, onEnd) => {
      speechCalls.push({ text, onEnd })
      timeline.push(`speak:${speechCalls.length}`)
    },
    stopSpeech: () => {
      stopSpeechCount += 1
      timeline.push(`stopSpeech:${stopSpeechCount}`)
    },
  })

  const unsubscribe = player.subscribe((state) => {
    stateUpdates.push(state)
    timeline.push(`state:${state.status}:${state.stepIndex}`)
  })

  // Initial idle state
  const initial = player.getState()
  assert.equal(initial.status, 'idle')
  assert.equal(initial.stepIndex, -1)
  assert.equal(initial.totalSteps, 6)
  assert.equal(initial.currentStep, null)
  assert.equal(initial.prompt, null)

  assert.throws(() => player.goTo(-1), RangeError)
  assert.throws(() => player.goTo(6), RangeError)

  // Step through all 6 steps: start() + next() x5
  const visitedStates: TourPlayerState[] = [player.start()]
  for (let i = 0; i < 5; i += 1) {
    visitedStates.push(player.next())
  }

  for (let i = 0; i < script.steps.length; i += 1) {
    const st = visitedStates[i]
    const expectedStep = script.steps[i]
    assert.equal(st.status, 'playing')
    assert.equal(st.stepIndex, i)
    assert.equal(st.currentStep?.id, expectedStep.id)
    assert.equal(st.lastCommandResults.length, expectedStep.commands.length)
    for (const cmdResult of st.lastCommandResults) {
      assert.equal(
        cmdResult.ok,
        true,
        `Command "${cmdResult.command}" failed in step "${expectedStep.id}": ${cmdResult.error}`
      )
      assert.equal(cmdResult.error, undefined)
    }

    assert.equal(tourStepEvents[i].index, i)
    assert.deepEqual(tourStepEvents[i].step, expectedStep)
    assert.equal(narrationEvents[i].text, expectedStep.say)
    assert.equal(narrationEvents[i].partId, expectedStep.partId)
    assert.equal(narrationEvents[i].startMs, 1100 + i * 100)
    assert.equal(speechCalls[i].text, expectedStep.say)
  }

  assert.equal(commandEvents.every((c) => c.result.ok), true)

  // Verify final cutaway state at step 5 (section-cut)
  const cutawayScene = adapter.getState()
  assert.deepEqual(cutawayScene.section, { active: true, axis: 'y', offset: 0 })
  assert.equal(cutawayScene.highlightedPartId, 'left-cylinder-barrel')
  assert.equal(cutawayScene.explodeFactor, 0)
  assert.equal(cutawayScene.visiblePartIds.length, manifest.parts.length)

  // next() from final step completes tour and stops speech synchronously
  const stopCountBeforeComplete = stopSpeechCount
  const completed = player.next()
  assert.equal(completed.status, 'completed')
  assert.equal(stopSpeechCount, stopCountBeforeComplete + 1)
  assert.equal(player.next().status, 'completed')

  // back() from completed returns to step 5, then back() again moves to step 4 (valvetrain)
  const backToCut = player.back()
  assert.equal(backToCut.status, 'playing')
  assert.equal(backToCut.stepIndex, 5)
  const backToValves = player.back()
  assert.equal(backToValves.status, 'playing')
  assert.equal(backToValves.stepIndex, 4)
  assert.equal(backToValves.currentStep?.id, 'valvetrain')
  assert.equal(adapter.getState().section.active, false)
  assert.deepEqual(adapter.getState().isolatedPartIds, [
    'camshaft',
    'valve-lifters',
    'valve-springs',
    'left-valves-and-guides',
    'left-rocker-assembly',
  ])
  assert.equal(getFocusedPartId(), 'valve-lifters')
  assert.ok(backToValves.lastCommandResults.every((r) => r.ok))

  // goTo(2) jumps to pistons-rods
  const pistonsState = player.goTo(2)
  assert.equal(pistonsState.stepIndex, 2)
  assert.equal(pistonsState.currentStep?.id, 'pistons-rods')
  assert.deepEqual(adapter.getState().isolatedPartIds, [
    'left-piston',
    'right-piston',
    'left-connecting-rod',
    'right-connecting-rod',
    'crankshaft',
  ])
  assert.equal(getFocusedPartId(), 'left-piston')

  // pause() stops speech synchronously and resume() restores playing at step 2
  const stopBeforePause = stopSpeechCount
  const paused = player.pause()
  assert.equal(stopSpeechCount, stopBeforePause + 1)
  assert.equal(paused.status, 'paused')
  assert.equal(paused.stepIndex, 2)
  assert.equal(paused.prompt, null)

  const speechCountBeforePauseResume = speechCalls.length
  const resumedFromPause = player.resume()
  assert.equal(resumedFromPause.status, 'playing')
  assert.equal(resumedFromPause.stepIndex, 2)
  assert.equal(speechCalls.length, speechCountBeforePauseResume + 1)
  assert.equal(speechCalls[speechCalls.length - 1].text, script.steps[2].say)

  // interrupt() stops speech synchronously FIRST and sets "Shall I carry on?"
  const staleOnEnd = speechCalls[speechCalls.length - 1].onEnd
  const timelineMark = timeline.length
  const stopBeforeInterrupt = stopSpeechCount
  const interrupted = player.interrupt()
  assert.equal(stopSpeechCount, stopBeforeInterrupt + 1)
  assert.equal(interrupted.status, 'interrupted')
  assert.equal(interrupted.stepIndex, 2)
  assert.equal(interrupted.interruptedStepIndex, 2)
  assert.equal(interrupted.prompt, TOUR_INTERRUPT_PROMPT)
  assert.equal(TOUR_INTERRUPT_PROMPT, 'Shall I carry on?')
  assert.equal(timeline[timelineMark], `stopSpeech:${stopSpeechCount}`)
  assert.equal(timeline[timelineMark + 1], 'state:interrupted:2')

  // Stale onEnd callback fired after interrupt must be ignored
  staleOnEnd?.()
  assert.equal(player.getState().status, 'interrupted')
  assert.equal(player.getState().stepIndex, 2)

  // Simulate barge-in user command changing highlight during interruption
  const bargeIn = executor.highlight('left-spark-plug')
  assert.equal(bargeIn.ok, true)
  assert.equal(adapter.getState().highlightedPartId, 'left-spark-plug')

  // resume() restores step 2, clears prompt, re-emits narration & speech, and restores scene
  const narrationsBeforeResume = narrationEvents.length
  const speechBeforeResume = speechCalls.length
  const resumed = player.resume()
  assert.equal(resumed.status, 'playing')
  assert.equal(resumed.stepIndex, 2)
  assert.equal(resumed.interruptedStepIndex, null)
  assert.equal(resumed.prompt, null)
  assert.equal(narrationEvents.length, narrationsBeforeResume + 1)
  assert.equal(narrationEvents[narrationEvents.length - 1].text, script.steps[2].say)
  assert.equal(narrationEvents[narrationEvents.length - 1].partId, 'left-piston')
  assert.equal(speechCalls.length, speechBeforeResume + 1)
  assert.equal(adapter.getState().highlightedPartId, null)
  assert.deepEqual(adapter.getState().isolatedPartIds, [
    'left-piston',
    'right-piston',
    'left-connecting-rod',
    'right-connecting-rod',
    'crankshaft',
  ])
  assert.equal(getFocusedPartId(), 'left-piston')

  // next() continues cleanly to step 3 without losing place
  const step3 = player.next()
  assert.equal(step3.status, 'playing')
  assert.equal(step3.stepIndex, 3)
  assert.equal(step3.currentStep?.id, 'timing-camshaft')

  // stop() stops speech synchronously and resets to idle
  const stopBeforeStop = stopSpeechCount
  const stopped = player.stop()
  assert.equal(stopSpeechCount, stopBeforeStop + 1)
  assert.equal(stopped.status, 'idle')
  assert.equal(stopped.stepIndex, -1)
  assert.equal(stopped.currentStep, null)
  assert.equal(stopped.interruptedStepIndex, null)
  assert.equal(stopped.prompt, null)
  assert.deepEqual(stopped.lastCommandResults, [])

  // Unsubscribe stops receiving future updates
  const countAfterStop = stateUpdates.length
  unsubscribe()
  player.start()
  assert.equal(stateUpdates.length, countAfterStop)
})

test('TourPlayer autoAdvance respects interruption tokens and advances only when active', () => {
  const { manifest, script } = loadRealEngineFixtures()
  const { adapter } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)
  const pendingCallbacks: Array<() => void> = []

  const player = new TourPlayer({
    script,
    executor,
    autoAdvance: true,
    speak: (_text, onEnd) => {
      if (onEnd) pendingCallbacks.push(onEnd)
    },
    stopSpeech: () => {},
  })

  player.start()
  assert.equal(player.getState().stepIndex, 0)
  assert.equal(pendingCallbacks.length, 1)

  // Normal onEnd advances when playing
  pendingCallbacks[0]()
  assert.equal(player.getState().stepIndex, 1)
  assert.equal(pendingCallbacks.length, 2)

  // Interrupt invalidates callback 1
  player.interrupt()
  pendingCallbacks[1]()
  assert.equal(player.getState().status, 'interrupted')
  assert.equal(player.getState().stepIndex, 1)
  assert.equal(pendingCallbacks.length, 2)
})
