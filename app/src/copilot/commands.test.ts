import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COPILOT_LIVE_TOOLS,
  CopilotCommandExecutor,
  executeCopilotToolCall,
  type CountCommandResult,
  type MeasureCommandResult,
} from './commands'
import { CopilotEventBus } from './events'
import type {
  CopilotEventMap,
  CopilotSceneAdapter,
  CopilotViewState,
  PartBoundsMm,
  PartManifest,
  SectionAxis,
} from './types'

function createSampleManifest(): PartManifest {
  return {
    modelId: '2cylinder-engine',
    displayName: '2-Cylinder Engine',
    version: 1,
    units: 'mm',
    parts: [
      {
        id: 'piston_left',
        nodeNames: ['Piston_L_Geo'],
        displayName: 'Left piston',
        function: 'Compresses air-fuel mixture in the left cylinder bore.',
        connectsTo: ['conrod_left', 'wrist_pin_left'],
        group: 'pistons',
        synonyms: ['piston 1', 'front piston'],
        verified: true,
      },
      {
        id: 'piston_right',
        nodeNames: ['Piston_R_Geo'],
        displayName: 'Right piston',
        function: 'Compresses air-fuel mixture in the right cylinder bore.',
        connectsTo: ['conrod_right', 'wrist_pin_right'],
        group: 'pistons',
        synonyms: ['piston 2', 'rear piston'],
        verified: true,
      },
      {
        id: 'crankshaft',
        nodeNames: ['Crankshaft_Main'],
        displayName: 'Crankshaft',
        function: 'Converts reciprocating piston motion into rotational torque.',
        connectsTo: ['conrod_left', 'conrod_right', 'gear_drive'],
        group: 'cranktrain',
        synonyms: ['crank shaft', 'main crank'],
        verified: true,
      },
      {
        id: 'wrist_pin_left',
        nodeNames: ['WristPin_L'],
        displayName: 'Left wrist pin',
        function: 'Pivots the left piston onto its connecting rod.',
        connectsTo: ['piston_left', 'conrod_left'],
        group: 'cranktrain',
        synonyms: ['gudgeon pin', 'left piston pin'],
        verified: true,
      },
      {
        id: 'gear_drive',
        nodeNames: ['TimingGear_Drive'],
        displayName: 'Drive gear',
        function: 'Drives the timing train at crankshaft speed.',
        connectsTo: ['crankshaft', 'gear_idler'],
        group: 'gears',
        synonyms: ['crank timing gear', 'primary pinion'],
        verified: true,
      },
      {
        id: 'gear_idler',
        nodeNames: ['TimingGear_Idler'],
        displayName: 'Idler gear',
        function: 'Transfers drive from the crankshaft gear to the camshaft gear.',
        connectsTo: ['gear_drive', 'gear_cam'],
        group: 'gears',
        synonyms: ['intermediate gear'],
        verified: true,
      },
      {
        id: 'gear_cam',
        nodeNames: ['TimingGear_Cam'],
        displayName: 'Cam gear',
        function: 'Rotates the camshaft at half crankshaft speed.',
        connectsTo: ['gear_idler', 'intake_valve'],
        group: 'gears',
        synonyms: ['camshaft timing wheel'],
        verified: true,
      },
      {
        id: 'intake_valve',
        nodeNames: ['Valve_Intake'],
        displayName: 'Intake valve',
        function: 'Admits fresh charge into the combustion chamber.',
        connectsTo: ['gear_cam', 'valve_spring'],
        group: 'valvetrain',
        synonyms: ['inlet poppet'],
        verified: true,
      },
      {
        id: 'exhaust_valve',
        nodeNames: ['Valve_Exhaust'],
        displayName: 'Exhaust valve',
        function: 'Vents burned exhaust gases from the cylinder head.',
        connectsTo: ['valve_spring'],
        group: 'valvetrain',
        synonyms: ['outlet poppet'],
        verified: true,
      },
      {
        id: 'crankcase',
        nodeNames: ['Housing_Crankcase'],
        displayName: 'Crankcase housing',
        function: 'Encloses and supports the crankshaft bearings and oil sump.',
        connectsTo: ['crankshaft'],
        group: 'housing',
        synonyms: ['engine block', 'lower casing'],
        verified: true,
      },
    ],
  }
}

function makeBounds(
  partId: string,
  minMm: [number, number, number],
  maxMm: [number, number, number]
): PartBoundsMm {
  return {
    partId,
    minMm,
    maxMm,
    centerMm: [
      (minMm[0] + maxMm[0]) / 2,
      (minMm[1] + maxMm[1]) / 2,
      (minMm[2] + maxMm[2]) / 2,
    ],
    sizeMm: [
      maxMm[0] - minMm[0],
      maxMm[1] - minMm[1],
      maxMm[2] - minMm[2],
    ],
  }
}

interface MockSceneOptions {
  focusHighlightsPart?: boolean
}

function createMockScene(manifest: PartManifest, options?: MockSceneOptions) {
  let activeManifest = manifest
  const allIds = () => activeManifest.parts.map((p) => p.id)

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

  const boundsByPart = new Map<string, PartBoundsMm>([
    // Axis-separated along X by 15 mm (maxX=10 vs minX=25); centers [5,5,5] & [35,5,5] => 30.0 mm
    ['piston_left', makeBounds('piston_left', [0, 0, 0], [10, 10, 10])],
    ['piston_right', makeBounds('piston_right', [25, 0, 0], [45, 10, 10])],
    // Diagonally separated from piston_left by dx_gap=3, dy_gap=4, dz_gap=0 => 5.0 mm clearance
    ['gear_drive', makeBounds('gear_drive', [13, 14, 0], [23, 24, 10])],
    // Overlapping piston_left => 0.0 mm surface clearance
    ['wrist_pin_left', makeBounds('wrist_pin_left', [8, 2, 2], [18, 12, 12])],
    // Fractional dimensions for 0.1 mm rounding validation
    ['intake_valve', makeBounds('intake_valve', [10.14, 20.26, -5.04], [14.39, 28.84, 3.12])],
    ['exhaust_valve', makeBounds('exhaust_valve', [17.78, 20.26, -5.04], [22.02, 28.84, 3.12])],
  ])

  const calls: Array<{ method: string; args: unknown[] }> = []
  let lastExplodeParts: string[] | undefined
  let lastFocusedPartId: string | null = null

  const recomputeVisible = () => {
    const ids = allIds()
    if (state.isolatedPartIds.length > 0) {
      const iso = new Set(state.isolatedPartIds)
      const hidden = new Set(state.hiddenPartIds)
      state.visiblePartIds = ids.filter((id) => iso.has(id) && !hidden.has(id))
      return
    }
    const hidden = new Set(state.hiddenPartIds)
    state.visiblePartIds = ids.filter((id) => !hidden.has(id))
  }

  const adapter: CopilotSceneAdapter = {
    explode(factor: number, partIds?: string[]) {
      calls.push({ method: 'explode', args: [factor, partIds] })
      state.explodeFactor = factor
      lastExplodeParts = partIds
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
      lastFocusedPartId = partId
      if (options?.focusHighlightsPart) {
        state.highlightedPartId = partId
      }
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
      recomputeVisible()
      lastExplodeParts = undefined
      lastFocusedPartId = null
    },
    select(partId: string | null) {
      calls.push({ method: 'select', args: [partId] })
      state.selectedPartId = partId
    },
    getPartBoundsMm(partId: string): PartBoundsMm | null {
      return boundsByPart.get(partId) ?? null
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
    getLastExplodeParts: () => lastExplodeParts,
    getLastFocusedPartId: () => lastFocusedPartId,
    switchModel(nextManifest: PartManifest) {
      activeManifest = nextManifest
      state.modelId = nextManifest.modelId
      state.modelTitle = nextManifest.displayName
      state.partCount = nextManifest.parts.length
      state.highlightedPartId = null
      state.selectedPartId = null
      state.isolatedPartIds = []
      state.hiddenPartIds = []
      state.visiblePartIds = allIds()
    },
  }
}

test('resolves exact id, case-insensitive displayName, synonyms, normalized/singularized tokens, and substrings', () => {
  const manifest = createSampleManifest()
  const { adapter } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)

  // Exact ID (including case-insensitive)
  const byId = executor.resolvePart('PISTON_LEFT')
  assert.equal(byId.status, 'matched')
  assert.equal(byId.part.id, 'piston_left')

  // Case-insensitive displayName
  const byName = executor.resolvePart('  rIgHt PiStOn ')
  assert.equal(byName.status, 'matched')
  assert.equal(byName.part.id, 'piston_right')

  // Exact synonym
  const bySynonym = executor.resolvePart('inlet poppet')
  assert.equal(bySynonym.status, 'matched')
  assert.equal(bySynonym.part.id, 'intake_valve')

  // Normalized / singularized / punctuation-stripped / reordered tokens
  const byPluralSyn = executor.resolvePart('gudgeon-pins')
  assert.equal(byPluralSyn.status, 'matched')
  assert.equal(byPluralSyn.part.id, 'wrist_pin_left')

  const byReordered = executor.resolvePart('piston left')
  assert.equal(byReordered.status, 'matched')
  assert.equal(byReordered.part.id, 'piston_left')

  const bySpaced = executor.resolvePart('crank shaft')
  assert.equal(bySpaced.status, 'matched')
  assert.equal(bySpaced.part.id, 'crankshaft')

  // Substring match
  const bySubstr = executor.resolvePart('intake')
  assert.equal(bySubstr.status, 'matched')
  assert.equal(bySubstr.part.id, 'intake_valve')
})

test('resolveParts handles groups, compact group names, single strings, arrays, and deduplication', () => {
  const manifest = createSampleManifest()
  const { adapter } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)

  const gears = executor.resolveParts('gears')
  assert.equal(gears.status, 'matched')
  assert.deepEqual(
    gears.parts.map((p) => p.id),
    ['gear_drive', 'gear_idler', 'gear_cam']
  )

  const valvetrain = executor.resolveParts('valve train')
  assert.equal(valvetrain.status, 'matched')
  assert.deepEqual(
    valvetrain.parts.map((p) => p.id),
    ['intake_valve', 'exhaust_valve']
  )

  // Deduplicate overlapping individual + group queries preserving first-seen order
  const combined = executor.resolveParts(['Left piston', 'pistons', 'piston 1'])
  assert.equal(combined.status, 'matched')
  assert.deepEqual(
    combined.parts.map((p) => p.id),
    ['piston_left', 'piston_right']
  )
})

test('unknown queries return top 4 closest displayName suggestions without mutating the scene', () => {
  const manifest = createSampleManifest()
  const { adapter, calls } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)

  const res = executor.highlight('left pstn')
  assert.equal(res.ok, false)
  assert.equal(res.command, 'highlight')
  assert.equal(res.error, 'Unknown part "left pstn"')
  assert.ok(Array.isArray(res.suggestions))
  assert.equal(res.suggestions.length, 4)
  assert.equal(res.suggestions[0], 'Left piston')
  assert.equal(calls.length, 0)

  // Partial failure in multi-part command aborts atomically before calling adapter
  const isoRes = executor.isolate(['Left piston', 'turbocharger'])
  assert.equal(isoRes.ok, false)
  assert.equal(isoRes.command, 'isolate')
  assert.equal(isoRes.error, 'Unknown part "turbocharger"')
  assert.equal(isoRes.suggestions?.length, 4)
  assert.equal(calls.length, 0)
})

test('singular commands reject ambiguous queries with matching displayName suggestions', () => {
  const manifest = createSampleManifest()
  const { adapter, calls } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)

  const highlightRes = executor.highlight('piston')
  assert.equal(highlightRes.ok, false)
  assert.equal(highlightRes.command, 'highlight')
  assert.equal(highlightRes.error, 'Multiple parts match "piston"')
  assert.deepEqual(highlightRes.suggestions, ['Left piston', 'Right piston'])

  const focusRes = executor.focus('valve')
  assert.equal(focusRes.ok, false)
  assert.equal(focusRes.command, 'focus')
  assert.equal(focusRes.error, 'Multiple parts match "valve"')
  assert.deepEqual(focusRes.suggestions, ['Intake valve', 'Exhaust valve'])

  const selectRes = executor.select('gear')
  assert.equal(selectRes.ok, false)
  assert.equal(selectRes.command, 'select')
  assert.equal(selectRes.error, 'Multiple parts match "gear"')
  assert.deepEqual(selectRes.suggestions, ['Drive gear', 'Idler gear', 'Cam gear'])

  assert.equal(calls.length, 0)
})

test('count returns exact manifest counts and displayNames for assembly, groups, and unmatched queries', () => {
  const manifest = createSampleManifest()
  const { adapter } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)

  const allRes = executor.count() as { ok: boolean; result?: CountCommandResult; caption?: string }
  assert.equal(allRes.ok, true)
  assert.equal(allRes.result?.query, null)
  assert.equal(allRes.result?.count, 10)
  assert.equal(allRes.result?.parts.length, 10)
  assert.equal(allRes.caption, 'count: 10 parts')

  const gearsRes = executor.count('gears') as { ok: boolean; result?: CountCommandResult; caption?: string }
  assert.equal(gearsRes.ok, true)
  assert.equal(gearsRes.result?.count, 3)
  assert.deepEqual(gearsRes.result?.parts, ['Drive gear', 'Idler gear', 'Cam gear'])
  assert.equal(gearsRes.caption, 'count: 3 (gears)')

  const missingRes = executor.count('spark plug')
  assert.equal(missingRes.ok, false)
  assert.equal(missingRes.error, 'Unknown part "spark plug"')
  assert.equal(missingRes.suggestions?.length, 4)
})

test('measure computes exact centerDistanceMm, AABB surfaceClearanceMm, deltaMm, and sizeMm rounded to 0.1 mm', () => {
  const manifest = createSampleManifest()
  const { adapter } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)

  // Axis-aligned separation: centers [5,5,5] and [35,5,5], X gap = 25 - 10 = 15 mm
  const pistons = executor.measure('Left piston', 'Right piston')
  assert.equal(pistons.ok, true)
  const pData = pistons.result as MeasureCommandResult
  assert.equal(pData.units, 'mm')
  assert.equal(pData.centerDistanceMm, 30)
  assert.equal(pData.surfaceClearanceMm, 15)
  assert.deepEqual(pData.deltaMm, [30, 0, 0])
  assert.deepEqual(pData.partA.sizeMm, [10, 10, 10])
  assert.deepEqual(pData.partB.sizeMm, [20, 10, 10])
  assert.equal(pistons.caption, 'measure: Left piston ↔ Right piston (30.0 mm)')

  // 3D diagonal AABB gap: dx_gap=3, dy_gap=4, dz_gap=0 => 5.0 mm surface clearance
  // Centers [5,5,5] and [18,19,5] => delta=[13,14,0], dist=hypot(13,14)=19.10497 -> 19.1 mm
  const diag = executor.measure('Left piston', 'Drive gear')
  assert.equal(diag.ok, true)
  const dData = diag.result as MeasureCommandResult
  assert.equal(dData.surfaceClearanceMm, 5)
  assert.deepEqual(dData.deltaMm, [13, 14, 0])
  assert.equal(dData.centerDistanceMm, 19.1)

  // Overlapping AABBs => 0.0 mm surface clearance
  const overlap = executor.measure('Left piston', 'Left wrist pin')
  assert.equal(overlap.ok, true)
  assert.equal((overlap.result as MeasureCommandResult).surfaceClearanceMm, 0)

  // Fractional coordinates rounded to 0.1 mm:
  // intake_valve: min=[10.14,20.26,-5.04], max=[14.39,28.84,3.12]
  //   center=[12.265, 24.55, -0.96], size=[4.25, 8.58, 8.16] -> rounded size=[4.3, 8.6, 8.2]
  // exhaust_valve: min=[17.78,20.26,-5.04], max=[22.02,28.84,3.12]
  //   center=[19.9, 24.55, -0.96], size=[4.24, 8.58, 8.16] -> rounded size=[4.2, 8.6, 8.2]
  //   dx = 7.635 -> 7.6, gapX = 17.78 - 14.39 = 3.39 -> 3.4
  const valves = executor.measure('Intake valve', 'Exhaust valve')
  assert.equal(valves.ok, true)
  const vData = valves.result as MeasureCommandResult
  assert.equal(vData.centerDistanceMm, 7.6)
  assert.equal(vData.surfaceClearanceMm, 3.4)
  assert.deepEqual(vData.deltaMm, [7.6, 0, 0])
  assert.deepEqual(vData.partA.sizeMm, [4.3, 8.6, 8.2])
  assert.deepEqual(vData.partB.sizeMm, [4.2, 8.6, 8.2])

  // Missing bounds returns clear error
  const noBounds = executor.measure('Left piston', 'Crankcase housing')
  assert.equal(noBounds.ok, false)
  assert.match(noBounds.error ?? '', /Bounds unavailable/i)
})

test('executes all CAD commands with clamping, validation, captions, and setManifest switching', () => {
  const manifest = createSampleManifest()
  const mock = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, mock.adapter)

  // explode clamps to [0, 1] and supports optional parts
  const expHigh = executor.explode(1.75)
  assert.equal(expHigh.ok, true)
  assert.equal(expHigh.caption, 'explode: 100%')
  assert.equal(mock.adapter.getState().explodeFactor, 1)

  const expLow = executor.explode(-0.4, 'pistons')
  assert.equal(expLow.ok, true)
  assert.equal(expLow.caption, 'explode: 0% (Left piston, Right piston)')
  assert.deepEqual(mock.getLastExplodeParts(), ['piston_left', 'piston_right'])

  // isolate / show / hide
  const iso = executor.isolate('pistons')
  assert.equal(iso.ok, true)
  assert.equal(iso.caption, 'isolate: Left piston, Right piston')
  assert.deepEqual(mock.adapter.getState().visiblePartIds, ['piston_left', 'piston_right'])

  const showRes = executor.show('Crankshaft')
  assert.equal(showRes.ok, true)
  assert.equal(showRes.caption, 'show: Crankshaft')
  assert.ok(mock.adapter.getState().visiblePartIds.includes('crankshaft'))

  const hideRes = executor.hide(['Left piston'])
  assert.equal(hideRes.ok, true)
  assert.equal(hideRes.caption, 'hide: Left piston')
  assert.ok(!mock.adapter.getState().visiblePartIds.includes('piston_left'))

  // highlight / focus / select
  const hl = executor.highlight('Crankshaft')
  assert.equal(hl.ok, true)
  assert.equal(hl.caption, 'highlight: Crankshaft')
  assert.equal(mock.adapter.getState().highlightedPartId, 'crankshaft')

  const hlClear = executor.highlight(null)
  assert.equal(hlClear.ok, true)
  assert.equal(hlClear.caption, 'highlight: none')
  assert.equal(mock.adapter.getState().highlightedPartId, null)

  const foc = executor.focus('Cam gear')
  assert.equal(foc.ok, true)
  assert.equal(foc.caption, 'focus: Cam gear')
  assert.equal(mock.getLastFocusedPartId(), 'gear_cam')

  const sel = executor.select('Intake valve')
  assert.equal(sel.ok, true)
  assert.equal(sel.caption, 'select: Intake valve')
  assert.equal(mock.adapter.getState().selectedPartId, 'intake_valve')

  const selClear = executor.select(null)
  assert.equal(selClear.ok, true)
  assert.equal(selClear.caption, 'select: none')
  assert.equal(mock.adapter.getState().selectedPartId, null)

  // section validates axis & clamps offset to [-1, 1]
  const badSec = executor.section('w' as SectionAxis, 0.2)
  assert.equal(badSec.ok, false)
  assert.deepEqual(badSec.suggestions, ['x', 'y', 'z'])

  const sec = executor.section('z', -2.5)
  assert.equal(sec.ok, true)
  assert.equal(sec.caption, 'section: Z @ -1')
  assert.deepEqual(mock.adapter.getState().section, { active: true, axis: 'z', offset: -1 })

  // getState
  const st = executor.getState()
  assert.equal(st.ok, true)
  assert.equal(st.command, 'get_state')
  assert.match(st.caption ?? '', /^state: 2-Cylinder Engine/)

  // reset
  const rst = executor.reset()
  assert.equal(rst.ok, true)
  assert.equal(rst.caption, 'reset: full assembly')
  assert.equal(mock.adapter.getState().explodeFactor, 0)
  assert.equal(mock.adapter.getState().visiblePartIds.length, 10)

  // setManifest swaps to another model cleanly
  const gearboxManifest: PartManifest = {
    modelId: 'gearbox-assy',
    displayName: 'Planetary Gearbox',
    version: 1,
    units: 'mm',
    parts: [
      {
        id: 'sun_gear',
        nodeNames: ['SunGear'],
        displayName: 'Sun gear',
        function: 'Central input gear.',
        connectsTo: ['planet_gear'],
        group: 'gears',
        synonyms: ['center gear'],
        verified: true,
      },
    ],
  }
  mock.switchModel(gearboxManifest)
  executor.setManifest(gearboxManifest)
  assert.equal(executor.getManifest().modelId, 'gearbox-assy')
  assert.equal(executor.count().result?.count, 1)
  assert.equal(executor.highlight('Left piston').ok, false)
  assert.equal(executor.highlight('Sun gear').ok, true)
})

test('emits commandExecuted on every command and partHighlighted only when highlight changes', () => {
  const manifest = createSampleManifest()
  const mock = createMockScene(manifest, { focusHighlightsPart: true })
  const bus = new CopilotEventBus()
  const executor = new CopilotCommandExecutor(manifest, mock.adapter, bus)

  const commands: Array<CopilotEventMap['commandExecuted']> = []
  const highlights: Array<CopilotEventMap['partHighlighted']> = []
  bus.on('commandExecuted', (e) => commands.push(e))
  bus.on('partHighlighted', (e) => highlights.push(e))

  executor.highlight('Crankshaft')
  // Duplicate highlight does not emit a redundant partHighlighted
  executor.highlight('Crankshaft')
  executor.focus('Drive gear')
  executor.reset()
  // Reset while already unhighlighted does not emit partHighlighted
  executor.reset()
  // Failed command still emits commandExecuted
  executor.highlight('nonexistent part')

  assert.equal(commands.length, 6)
  assert.equal(commands.at(-1)?.result.ok, false)
  assert.deepEqual(highlights, [
    { partId: 'crankshaft' },
    { partId: 'gear_drive' },
    { partId: null },
  ])
})

test('COPILOT_LIVE_TOOLS declares all 12 tools and executeCopilotToolCall dispatches them safely', () => {
  assert.deepEqual(
    COPILOT_LIVE_TOOLS.map((t) => t.name),
    [
      'explode',
      'isolate',
      'show',
      'hide',
      'highlight',
      'focus',
      'section',
      'reset',
      'select',
      'count',
      'measure',
      'get_state',
    ]
  )

  for (const tool of COPILOT_LIVE_TOOLS) {
    assert.ok(tool.name && tool.description, `Tool ${tool.name} needs name and description`)
    assert.ok(tool.parameters, `Tool ${tool.name} needs parameters schema`)
  }

  const manifest = createSampleManifest()
  const { adapter } = createMockScene(manifest)
  const executor = new CopilotCommandExecutor(manifest, adapter)

  assert.equal(executeCopilotToolCall(executor, 'explode', { factor: 0.5 }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'isolate', { parts: ['pistons'] }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'show', { parts: ['Crankshaft'] }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'hide', { parts: ['Crankshaft'] }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'highlight', { part: 'Drive gear' }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'highlight', { part: null }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'focus', { part: 'Idler gear' }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'section', { axis: 'y', offset: 0.25 }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'select', { part: 'Cam gear' }).ok, true)
  assert.equal(executeCopilotToolCall(executor, 'select', { part: null }).ok, true)

  const countCall = executeCopilotToolCall(executor, 'count', { groupOrQuery: 'gears' })
  assert.equal(countCall.ok, true)
  assert.equal((countCall.result as CountCommandResult).count, 3)

  const measureCall = executeCopilotToolCall(executor, 'measure', {
    partA: 'Left piston',
    partB: 'Right piston',
  })
  assert.equal(measureCall.ok, true)
  assert.equal((measureCall.result as MeasureCommandResult).centerDistanceMm, 30)

  const stateCall = executeCopilotToolCall(executor, 'get_state', {})
  assert.equal(stateCall.ok, true)
  assert.equal((stateCall.result as CopilotViewState).modelId, '2cylinder-engine')

  assert.equal(executeCopilotToolCall(executor, 'reset', {}).ok, true)

  const unknownCall = executeCopilotToolCall(executor, 'fly_away', {})
  assert.equal(unknownCall.ok, false)
  assert.equal(unknownCall.error, 'Unknown copilot command "fly_away"')
  assert.ok(unknownCall.suggestions?.includes('explode'))
})
