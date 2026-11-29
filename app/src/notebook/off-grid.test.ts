import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isOffGrid, OFF_GRID_KEY, setOffGrid, toggleOffGrid, type OffGridStorage } from './offGrid'
import { OFFLINE_STATUS_LABEL, offlineStatus } from './offlinePolicy'
import {
  audioCacheKey,
  cacheAudioExplanation,
  clearAudioCache,
  getCachedAudioExplanation,
  importCachedAudioExplanations,
  listCachedAudioExplanations,
  normalizeAudioText,
} from './audioCache'
import { recognizeSimulationFromInk } from '../simulation/localRecognition'
import { validateScientificScene } from '../simulation/validation'
import type { InkRecord } from '../pearce/vectorLift'
import {
  exportPortableNotebook,
  importPortableNotebook,
  parsePortableNotebook,
  PORTABLE_NOTEBOOK_FORMAT,
  PORTABLE_NOTEBOOK_VERSION,
} from './portableNotebook'
import { listVaultEntries, saveVaultEntry, type VaultStorage } from './offlineVault'
import type { Editor, TLEditorSnapshot } from 'tldraw'

class MemoryStorage implements OffGridStorage, VaultStorage {
  data = new Map<string, string>()
  getItem(key: string) {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.data.set(key, value)
  }
  removeItem(key: string) {
    this.data.delete(key)
  }
}

test('Off-Grid mode persists, toggles, and takes precedence in footer status', () => {
  const storage = new MemoryStorage()
  assert.equal(isOffGrid(storage), false)
  assert.equal(offlineStatus(true, true, false), 'offline-ready')

  assert.equal(setOffGrid(true, storage), true)
  assert.equal(storage.getItem(OFF_GRID_KEY), '1')
  assert.equal(isOffGrid(storage), true)
  assert.equal(offlineStatus(true, true, true), 'off-grid')
  assert.equal(OFFLINE_STATUS_LABEL['off-grid'], 'Off-Grid · local only')

  assert.equal(toggleOffGrid(storage), false)
  assert.equal(isOffGrid(storage), false)
  assert.equal(storage.getItem(OFF_GRID_KEY), null)
})

test('audioCache stores, retrieves normalized text, deduplicates, and round-trips imports', async () => {
  await clearAudioCache()
  const sampleB64 = Buffer.from('ID3-mock-mp3-audio-payload').toString('base64')
  const text = 'The period of a simple pendulum depends on length and gravity.'
  const alignment = {
    characters: [...'Period'],
    character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4, 0.5],
    character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6],
  }

  const saved = await cacheAudioExplanation(text, sampleB64, alignment, 1000)
  assert.ok(saved)
  assert.equal(saved.key, audioCacheKey(text))
  assert.equal(normalizeAudioText('  Hello   world \n '), 'Hello world')

  // Whitespace-normalized cache hit works identically.
  const hit = await getCachedAudioExplanation('  The period   of a simple pendulum depends on length and gravity. ')
  assert.ok(hit)
  assert.equal(hit.audioBase64, sampleB64)
  assert.deepEqual(hit.alignment, alignment)

  // Invalid base64 is rejected cleanly.
  assert.equal(await cacheAudioExplanation('bad', '$$not-base64$$'), null)

  // Export & import onto a clean cache.
  const exported = await listCachedAudioExplanations()
  assert.equal(exported.length, 1)
  await clearAudioCache()
  assert.equal((await listCachedAudioExplanations()).length, 0)

  const importedCount = await importCachedAudioExplanations([...exported, { bad: true }])
  assert.equal(importedCount, 1)
  const restored = await getCachedAudioExplanation(text)
  assert.ok(restored)
  assert.equal(restored.audioBase64, sampleB64)
  await clearAudioCache()
})

test('local diagram recognition builds validated Physics Workshop scenes for pendulum, gears, and spring', () => {
  // 1. Simple pendulum sketch (angled rod + red bob + handwritten L = 1.4 m)
  const pendulumInk: InkRecord[] = [
    {
      id: 'ceiling',
      kind: 'line',
      pts: [
        [200, 100],
        [360, 100],
      ],
      bounds: { x: 200, y: 100, w: 160, h: 2 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'rod',
      kind: 'line',
      pts: [
        [280, 100],
        [370, 290],
      ],
      bounds: { x: 280, y: 100, w: 90, h: 190 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'bob',
      kind: 'ellipse',
      pts: [],
      bounds: { x: 350, y: 270, w: 40, h: 40 },
      closed: true,
      filled: true,
      color: 'red',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'label',
      kind: 'text',
      pts: [],
      bounds: { x: 180, y: 320, w: 120, h: 24 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
      text: 'Simple pendulum L = 1.4 m',
    },
  ]
  const pendulumResult = recognizeSimulationFromInk(pendulumInk, 'Simulate this pendulum')
  assert.ok(pendulumResult)
  assert.equal(pendulumResult.family, 'pendulum')
  const validatedPendulum = validateScientificScene(pendulumResult.scene)
  assert.equal(validatedPendulum.version, 2)
  assert.equal(validatedPendulum.connections[0].kind, 'rod')
  if (validatedPendulum.connections[0].kind === 'rod') {
    assert.equal(validatedPendulum.connections[0].length, 1.4)
  }
  const bobObj = validatedPendulum.objects.find((o) => o.kind === 'bob')
  assert.ok(bobObj && bobObj.kind === 'bob')
  assert.equal(bobObj.color, '#c84b31')
  assert.ok(bobObj.position[0] > 0.2, 'Preserves rightward release angle from sketch')

  // 2. External spur gear train (20T driver + 40T driven + 90 rpm label)
  const gearInk: InkRecord[] = [
    {
      id: 'gear-a',
      kind: 'ellipse',
      pts: [],
      bounds: { x: 100, y: 200, w: 80, h: 80 },
      closed: true,
      filled: false,
      color: 'blue',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'gear-b',
      kind: 'ellipse',
      pts: [],
      bounds: { x: 180, y: 160, w: 160, h: 160 },
      closed: true,
      filled: false,
      color: 'red',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'gear-note',
      kind: 'text',
      pts: [],
      bounds: { x: 100, y: 340, w: 220, h: 24 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
      text: 'Meshing spur gears: 20T driver at 90 rpm into 40T output',
    },
  ]
  const gearResult = recognizeSimulationFromInk(gearInk, 'Simulate these gears')
  assert.ok(gearResult)
  assert.equal(gearResult.family, 'gears')
  const validatedGears = validateScientificScene(gearResult.scene)
  assert.equal(validatedGears.objects.length, 2)
  assert.equal(validatedGears.connections.length, 1)
  const [g1, g2] = validatedGears.objects
  assert.ok(g1.kind === 'gear' && g2.kind === 'gear')
  assert.equal(g1.teeth, 20)
  assert.equal(g2.teeth, 40)
  assert.equal(g1.rpm, 90)
  assert.equal(g1.driver, true)
  assert.equal(g2.driver, false)

  // 3. Spring-mass oscillator (zigzag coil + hanging block)
  const springInk: InkRecord[] = [
    {
      id: 'coil',
      kind: 'draw',
      pts: [
        [200, 100],
        [220, 118],
        [180, 136],
        [220, 154],
        [180, 172],
        [220, 190],
        [180, 208],
        [200, 226],
      ],
      bounds: { x: 180, y: 100, w: 40, h: 126 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'mass',
      kind: 'rectangle',
      pts: [],
      bounds: { x: 170, y: 226, w: 60, h: 48 },
      closed: true,
      filled: true,
      color: 'blue',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'spring-label',
      kind: 'text',
      pts: [],
      bounds: { x: 250, y: 180, w: 140, h: 24 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
      text: 'Spring k = 45 N/m, m = 2 kg',
    },
  ]
  const springResult = recognizeSimulationFromInk(springInk, 'Simulate spring')
  assert.ok(springResult)
  assert.equal(springResult.family, 'spring')
  const validatedSpring = validateScientificScene(springResult.scene)
  assert.equal(validatedSpring.connections[0].kind, 'spring')
  if (validatedSpring.connections[0].kind === 'spring') {
    assert.equal(validatedSpring.connections[0].stiffness, 45)
  }

  // 4. Unrelated text does not falsely trigger recognition
  const randomInk: InkRecord[] = [
    {
      id: 'note-only',
      kind: 'text',
      pts: [],
      bounds: { x: 40, y: 40, w: 200, h: 30 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
      text: 'Meeting agenda for Friday',
    },
  ]
  assert.equal(recognizeSimulationFromInk(randomInk), null)
})

test('portable notebook export/import preserves pages, simulation specs, 3D model assets, vault & cached audio', async () => {
  await clearAudioCache()
  const sourceVault = new MemoryStorage()
  const destVault = new MemoryStorage()

  const pendulumScene = recognizeSimulationFromInk([
    {
      id: 'rod',
      kind: 'line',
      pts: [
        [200, 100],
        [260, 260],
      ],
      bounds: { x: 200, y: 100, w: 60, h: 160 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'solid',
      size: 'm',
    },
    {
      id: 'bob',
      kind: 'ellipse',
      pts: [],
      bounds: { x: 242, y: 242, w: 36, h: 36 },
      closed: true,
      filled: true,
      color: 'red',
      dash: 'solid',
      size: 'm',
    },
  ])!.scene

  saveVaultEntry({ kind: 'world', scene: pendulumScene }, sourceVault, 10)
  saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'Gearbox · 3D' }, sourceVault, 20)

  const cachedClip = await cacheAudioExplanation(
    'Increasing rod length increases the period.',
    Buffer.from('fake-mp3-data').toString('base64'),
    null,
    30
  )
  assert.ok(cachedClip)

  const sampleSnapshot: TLEditorSnapshot = {
    document: {
      store: {
        'page:p1': { id: 'page:p1', typeName: 'page', name: 'Mechanics' },
        'page:p2': { id: 'page:p2', typeName: 'page', name: 'CAD Piston' },
        'shape:sim1': {
          id: 'shape:sim1',
          typeName: 'shape',
          type: 'attachment',
          parentId: 'page:p1',
          props: {
            title: pendulumScene.title,
            mode: 'simulation',
            scene: JSON.stringify(pendulumScene),
            assets: '[]',
          },
          meta: {},
        },
        'shape:cad1': {
          id: 'shape:cad1',
          typeName: 'shape',
          type: 'attachment',
          parentId: 'page:p2',
          props: {
            title: 'Reciprocating Piston Assembly',
            mode: 'inspection',
            scene: '',
            assets: JSON.stringify([
              {
                version: 1,
                kind: 'parametric',
                destination: 'new',
                assets: [],
                parametricSpec: {
                  version: 1,
                  title: 'Reciprocating Piston Assembly',
                  units: 'generic',
                  parts: [
                    {
                      id: 'piston-head',
                      name: 'Piston Head',
                      primitive: 'cylinder',
                      params: { radiusTop: 0.4, radiusBottom: 0.4, height: 0.5 },
                      position: [0, 0.5, 0],
                      rotation: [0, 0, 0],
                      appearance: 'steel',
                    },
                  ],
                },
                status: 'ready',
              },
            ]),
          },
          meta: { chalkCad: { explode: 0.5 } },
        },
      },
      schema: { schemaVersion: 2, sequences: {} },
    },
    session: { version: 0, currentPageId: 'page:p1' },
  } as unknown as TLEditorSnapshot

  let loadedSnapshot: TLEditorSnapshot | null = null
  const makeMockEditor = (snapshot: TLEditorSnapshot): Editor =>
    ({
      getSnapshot: () => structuredClone(snapshot),
      loadSnapshot: (next: TLEditorSnapshot) => {
        loadedSnapshot = structuredClone(next)
      },
      getPages: () => {
        const s = (loadedSnapshot ?? snapshot) as unknown as {
          document: { store: Record<string, { typeName?: string }> }
        }
        return Object.values(s.document.store).filter((r) => r.typeName === 'page')
      },
    }) as unknown as Editor

  // Export on "Laptop A"
  const exported = await exportPortableNotebook(makeMockEditor(sampleSnapshot), {
    title: 'Physics + CAD Study Pack',
    vaultStorage: sourceVault,
  })
  assert.equal(exported.format, PORTABLE_NOTEBOOK_FORMAT)
  assert.equal(exported.version, PORTABLE_NOTEBOOK_VERSION)
  assert.equal(exported.simulations.length, 1)
  assert.equal(exported.simulations[0].scene.family, 'pendulum')
  assert.equal(exported.modelAssets.length, 1)
  assert.equal(exported.modelAssets[0].assets[0].kind, 'parametric')
  assert.deepEqual(exported.modelAssets[0].cadState, { explode: 0.5 })
  assert.equal(exported.vault.length, 2)
  assert.equal(exported.audioCache.length, 1)

  // Transfer as raw JSON file bytes to "Laptop B" (empty cache & empty vault)
  const wireJson = JSON.stringify(exported)
  await clearAudioCache()
  assert.equal((await listCachedAudioExplanations()).length, 0)

  const parsed = parsePortableNotebook(wireJson)
  const destEditor = makeMockEditor(sampleSnapshot)
  const summary = await importPortableNotebook(destEditor, parsed, { vaultStorage: destVault })

  assert.equal(summary.title, 'Physics + CAD Study Pack')
  assert.equal(summary.pages, 2)
  assert.equal(summary.simulations, 1)
  assert.equal(summary.modelAssets, 1)
  assert.equal(summary.vault, 2)
  assert.equal(summary.audioClips, 1)
  assert.ok(loadedSnapshot)
  assert.equal(listVaultEntries(destVault).length, 2)

  // Cached audio explanation is now playable on Laptop B without internet!
  const transferredAudio = await getCachedAudioExplanation(
    'Increasing rod length increases the period.'
  )
  assert.ok(transferredAudio)
  assert.equal(transferredAudio.audioBase64, Buffer.from('fake-mp3-data').toString('base64'))

  // Rejects corrupt / non-markr files cleanly
  assert.throws(() => parsePortableNotebook(''), /empty/i)
  assert.throws(() => parsePortableNotebook('{not valid json'), /valid \.markr\.json/i)
  assert.throws(() => parsePortableNotebook(JSON.stringify({ format: 'other', version: 1 })), /not a markr/i)
  assert.throws(
    () => parsePortableNotebook(JSON.stringify({ format: PORTABLE_NOTEBOOK_FORMAT, version: 99 })),
    /Unsupported notebook version/i
  )

  await clearAudioCache()
})
