import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import type { WorldScene } from '../worlds/contracts'
import {
  clearVault,
  listVaultEntries,
  MAX_VAULT_ENTRIES,
  MAX_WIDGET_HTML,
  removeVaultEntry,
  saveVaultEntry,
  VAULT_KEY,
  type VaultStorage,
} from './offlineVault'
import { cachePolicy, offlineStatus, OFFLINE_STATUS_LABEL, type CachePolicy } from './offlinePolicy'

class MemoryStorage implements VaultStorage {
  data = new Map<string, string>()
  constructor(private quota = Infinity) {}
  getItem(key: string) {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string) {
    if (value.length > this.quota) {
      const error = new Error('The quota has been exceeded.')
      error.name = 'QuotaExceededError'
      throw error
    }
    this.data.set(key, value)
  }
  removeItem(key: string) {
    this.data.delete(key)
  }
}

const scene = (id: string, title = 'Single pendulum'): WorldScene => ({
  version: 1,
  id,
  title,
  gravity: 9.81,
  objects: [
    { kind: 'anchor', id: 'anchor', position: [0, 0, 0] },
    { kind: 'bob', id: 'bob-1', position: [0, -1, 0], mass: 1, radius: 0.12, color: '#2277aa' },
  ],
  connections: [{ kind: 'rod', id: 'rod-1', from: 'anchor', to: 'bob-1', length: 1 }],
  assumptions: ['Earth gravity.'],
})

test('saves, lists, removes and clears world, CAD and widget entries', () => {
  const storage = new MemoryStorage()
  assert.deepEqual(listVaultEntries(storage), [])
  const world = saveVaultEntry({ kind: 'world', scene: scene('pendulum-a') }, storage, 1)
  const cad = saveVaultEntry(
    { kind: 'cad', catalogId: 'gearbox-assy', title: 'Gearbox assembly · 3D' },
    storage,
    2
  )
  const widget = saveVaultEntry(
    { kind: 'widget', title: 'Energy bars', html: '<div>KE + PE</div>' },
    storage,
    3
  )
  assert.ok(world && cad && widget)
  const entries = listVaultEntries(storage)
  assert.deepEqual(
    entries.map((e) => [e.kind, e.title, e.savedAt]),
    [
      ['widget', 'Energy bars', 3],
      ['cad', 'Gearbox assembly · 3D', 2],
      ['world', 'Single pendulum', 1],
    ]
  )
  const saved = entries[2]
  assert.equal(saved.kind, 'world')
  if (saved.kind === 'world') assert.deepEqual(saved.scene, scene('pendulum-a'))

  assert.equal(removeVaultEntry(cad.id, storage), true)
  assert.equal(removeVaultEntry('missing', storage), false)
  assert.deepEqual(
    listVaultEntries(storage).map((e) => e.kind),
    ['widget', 'world']
  )
  assert.equal(clearVault(storage), true)
  assert.deepEqual(listVaultEntries(storage), [])
  assert.equal(storage.getItem(VAULT_KEY), null)
})

test('deduplicates by scene id, catalog id and widget content, moving the refresh to the front', () => {
  const storage = new MemoryStorage()
  const first = saveVaultEntry({ kind: 'world', scene: scene('pendulum-a', 'Old title') }, storage, 1)
  saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'Gearbox' }, storage, 2)
  const again = saveVaultEntry(
    { kind: 'world', scene: { ...scene('pendulum-a', 'New title'), gravity: 3.7 } },
    storage,
    3
  )
  assert.equal(first!.id, again!.id)
  saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'Gearbox' }, storage, 4)
  saveVaultEntry({ kind: 'widget', title: 'Graph', html: '<p>a</p>' }, storage, 5)
  saveVaultEntry({ kind: 'widget', title: 'Graph', html: '<p>a</p>' }, storage, 6)
  saveVaultEntry({ kind: 'widget', title: 'Graph', html: '<p>b</p>' }, storage, 7)
  const entries = listVaultEntries(storage)
  assert.deepEqual(
    entries.map((e) => [e.kind, e.savedAt]),
    [
      ['widget', 7],
      ['widget', 6],
      ['cad', 4],
      ['world', 3],
    ]
  )
  const world = entries[3]
  assert.ok(world.kind === 'world' && world.scene.gravity === 3.7 && world.title === 'New title')
})

test('bounds the vault and rejects invalid or oversized input', () => {
  const storage = new MemoryStorage()
  for (let i = 0; i < MAX_VAULT_ENTRIES + 5; i++)
    saveVaultEntry({ kind: 'cad', catalogId: `model-${i}`, title: `Model ${i}` }, storage, i)
  const entries = listVaultEntries(storage)
  assert.equal(entries.length, MAX_VAULT_ENTRIES)
  assert.equal(entries[0].title, `Model ${MAX_VAULT_ENTRIES + 4}`)
  assert.equal(entries.at(-1)!.title, 'Model 5')

  const empty = new MemoryStorage()
  const invalid = [
    { kind: 'world', scene: { ...scene('x'), gravity: -1 } },
    { kind: 'world', scene: null },
    { kind: 'cad', catalogId: '../models/secret', title: 'x' },
    { kind: 'cad', catalogId: '', title: 'x' },
    { kind: 'widget', title: 'x', html: '   ' },
    { kind: 'widget', title: 'x', html: 'a'.repeat(MAX_WIDGET_HTML + 1) },
    { kind: 'script', title: 'x' },
  ]
  for (const input of invalid)
    assert.equal(saveVaultEntry(input as never, empty), null, JSON.stringify(input).slice(0, 60))
  assert.deepEqual(listVaultEntries(empty), [])
  const long = saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'x'.repeat(500) }, empty)
  assert.equal(long!.title.length, 80)
})

test('recovers from corrupt storage, quota errors and unavailable storage without throwing', () => {
  const storage = new MemoryStorage()
  storage.setItem(VAULT_KEY, '{not json')
  assert.deepEqual(listVaultEntries(storage), [])
  assert.equal(storage.getItem(VAULT_KEY), null)
  assert.ok(saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'Gearbox' }, storage))
  assert.equal(listVaultEntries(storage).length, 1)

  storage.setItem(VAULT_KEY, JSON.stringify({ version: 2, entries: [] }))
  assert.deepEqual(listVaultEntries(storage), [])

  // Individually invalid rows are dropped; valid neighbours survive.
  storage.setItem(
    VAULT_KEY,
    JSON.stringify({
      version: 1,
      entries: [
        { kind: 'world', id: 'w', title: 'Bad', savedAt: 1, scene: { nope: true } },
        { kind: 'cad', id: 'c', title: 'Gearbox', savedAt: 2, catalogId: 'gearbox-assy' },
        'garbage',
        null,
      ],
    })
  )
  assert.deepEqual(
    listVaultEntries(storage).map((e) => e.title),
    ['Gearbox']
  )

  // A small quota sheds the oldest entries so the newest save still lands.
  const tight = new MemoryStorage(700)
  for (let i = 0; i < 10; i++)
    saveVaultEntry({ kind: 'cad', catalogId: `model-${i}`, title: `Model ${i}` }, tight, i)
  const kept = listVaultEntries(tight)
  assert.ok(kept.length > 0 && kept.length < 10)
  assert.equal(kept[0].title, 'Model 9')

  const full = new MemoryStorage(0)
  assert.equal(saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'x' }, full), null)

  const blocked: VaultStorage = {
    getItem: () => {
      throw new Error('SecurityError')
    },
    setItem: () => {
      throw new Error('SecurityError')
    },
    removeItem: () => {
      throw new Error('SecurityError')
    },
  }
  assert.deepEqual(listVaultEntries(blocked), [])
  assert.equal(saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'x' }, blocked), null)
  assert.equal(removeVaultEntry('x', blocked), false)
  assert.equal(clearVault(blocked), false)
  assert.deepEqual(listVaultEntries(null), [])
  assert.equal(saveVaultEntry({ kind: 'cad', catalogId: 'gearbox-assy', title: 'x' }, null), null)
})

const ORIGIN = 'https://chalk.test'
const policyCases: Array<[string, string, string | undefined, CachePolicy]> = [
  ['GET', '/api/gemini', undefined, 'bypass'],
  ['GET', '/api/live-token', undefined, 'bypass'],
  ['POST', '/api/gemini', undefined, 'bypass'],
  ['POST', '/models/GearboxAssy.glb', undefined, 'bypass'],
  ['PUT', '/assets/index.js', undefined, 'bypass'],
  ['GET', 'https://generativelanguage.googleapis.com/v1beta/models/x', undefined, 'bypass'],
  ['GET', 'https://cdn.example.com/models/GearboxAssy.glb', undefined, 'bypass'],
  ['GET', '/@vite/client', undefined, 'bypass'],
  ['GET', '/@fs/Users/x/node_modules/a.js', undefined, 'bypass'],
  ['GET', '/@react-refresh', undefined, 'bypass'],
  ['GET', '/src/main.tsx', undefined, 'bypass'],
  ['GET', '/node_modules/.vite/deps/react.js?v=1', undefined, 'bypass'],
  ['GET', '/sw.js?build=abc', undefined, 'bypass'],
  ['GET', '/asset-manifest.json', undefined, 'bypass'],
  ['GET', '/unknown.txt', undefined, 'bypass'],
  ['GET', '/', 'navigate', 'network-first'],
  ['GET', '/?page=2', 'navigate', 'network-first'],
  ['GET', '/index.html', undefined, 'network-first'],
  ['GET', '/manifest.webmanifest', undefined, 'network-first'],
  ['GET', '/assets/index-B0eMYNHa.js', undefined, 'cache-first'],
  ['GET', '/models/GearboxAssy.glb', undefined, 'cache-first'],
  ['GET', '/models/MechanicalAssembly.step', undefined, 'cache-first'],
  ['GET', '/mediapipe/hand_landmarker.task', undefined, 'cache-first'],
  ['GET', '/mediapipe/wasm/vision_wasm_internal.wasm', undefined, 'cache-first'],
  ['GET', '/occt/worker.js', undefined, 'cache-first'],
  ['GET', '/occt/occt-import-js.wasm', undefined, 'cache-first'],
  ['GET', '/icons/icon-192.png', undefined, 'cache-first'],
]

test('caching policy never touches APIs, non-GET, cross-origin or dev-server paths', () => {
  for (const [method, path, mode, expected] of policyCases)
    assert.equal(
      cachePolicy({ method, url: new URL(path, ORIGIN).href, origin: ORIGIN, mode }),
      expected,
      `${method} ${path}`
    )
  assert.equal(cachePolicy({ method: 'GET', url: '::bad', origin: 'not-an-origin' }), 'bypass')
})

test('footer status is honest about connectivity and service-worker readiness', () => {
  assert.equal(OFFLINE_STATUS_LABEL[offlineStatus(false, true)], 'Offline mode · local tools ready')
  assert.equal(OFFLINE_STATUS_LABEL[offlineStatus(false, false)], 'Offline mode · local tools ready')
  assert.equal(OFFLINE_STATUS_LABEL[offlineStatus(true, true)], 'Offline ready')
  assert.equal(OFFLINE_STATUS_LABEL[offlineStatus(true, false)], 'Saved on this device')
})

/** Evaluates public/sw.js against an in-memory Cache Storage. */
function loadServiceWorker(options: { failing?: string[]; existing?: Record<string, string[]> } = {}) {
  const listeners = new Map<string, (event: any) => void>()
  const stores = new Map<string, Map<string, Response>>()
  for (const [name, urls] of Object.entries(options.existing ?? {}))
    stores.set(name, new Map(urls.map((url) => [url, new Response(url)])))
  const keyOf = (input: string | Request) => new URL(typeof input === 'string' ? input : input.url, ORIGIN).href
  const open = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map())
    const store = stores.get(name)!
    return {
      async add(request: Request) {
        if (options.failing?.some((path) => request.url.endsWith(path))) throw new TypeError('404')
        store.set(keyOf(request), new Response('ok'))
      },
      async put(input: string | Request, response: Response) {
        store.set(keyOf(input), response)
      },
      async match(input: string | Request) {
        return store.get(keyOf(input))
      },
    }
  }
  const caches = {
    open: async (name: string) => open(name),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (input: string | Request) => {
      for (const store of stores.values()) {
        const hit = store.get(keyOf(input))
        if (hit) return hit
      }
    },
  }
  let skipped = false
  let claimed = false
  const self: Record<string, unknown> = {
    location: new URL('/sw.js?build=test-build', ORIGIN),
    addEventListener: (type: string, listener: (event: any) => void) => listeners.set(type, listener),
    skipWaiting: async () => {
      skipped = true
    },
    clients: {
      claim: async () => {
        claimed = true
      },
    },
  }
  const fetch = async (input: string | Request) => {
    const url = keyOf(input)
    if (url.endsWith('/lessons/audio/manifest.json')) return Response.json({version:1,clips:{lesson:{url:'/lessons/audio/pendulum-restoring.wav'},external:{url:'https://evil.example/voice.wav'}}})
    if (url.endsWith('/tldraw/asset-manifest.json')) return Response.json({ files: ['/tldraw/fonts/Shantell_Sans-Informal_Regular.woff2', '/tldraw/icons/icon/0_merged.svg', '/tldraw/embed-icons/tldraw.png', 'https://evil.example/x.js'] })
    if (url.endsWith('/asset-manifest.json'))
      return Response.json({ files: ['/assets/index-abc.js', '/assets/load-def.js', 'https://evil.example/x.js'] })
    return new Response('network')
  }
  const context = vm.createContext({ self, caches, fetch, URL, Request, Response, setTimeout, clearTimeout, Promise })
  vm.runInContext(readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8'), context)
  return {
    listeners,
    stores,
    policy: self.chalkCachePolicy as typeof cachePolicy,
    state: () => ({ skipped, claimed }),
  }
}

test('public/sw.js applies the same policy as offlinePolicy.ts', () => {
  const sw = loadServiceWorker()
  assert.equal(typeof sw.policy, 'function')
  for (const [method, path, mode] of policyCases) {
    const info = { method, url: new URL(path, ORIGIN).href, origin: ORIGIN, mode }
    assert.equal(sw.policy(info), cachePolicy(info), `${method} ${path}`)
  }
})

test('service worker installs required shell/builds, avoids large optional downloads and cleans old caches', async () => {
  const sw = loadServiceWorker({
    failing: ['/models/LinkRods.step', '/mediapipe/wasm/vision_wasm_internal.wasm'],
    existing: { 'chalk-shell-old-build': ['https://chalk.test/'], 'other-app-cache': ['x'] },
  })
  let installing: Promise<unknown> | undefined
  sw.listeners.get('install')!({ waitUntil: (p: Promise<unknown>) => (installing = p) })
  await installing
  assert.equal(sw.state().skipped, false, 'Do not force activation over an open notebook')
  const shell = [...sw.stores.get('chalk-shell-test-build')!.keys()].map((u) => new URL(u).pathname)
  const statics = [...sw.stores.get('chalk-static-test-build')!.keys()].map((u) => new URL(u).pathname)
  for (const path of ['/', '/index.html', '/manifest.webmanifest', '/assets/index-abc.js', '/assets/load-def.js'])
    assert.ok(shell.includes(path), path)
  assert.ok(!shell.some((path) => path.endsWith('x.js')))
  assert.ok(shell.includes('/tldraw/embed-icons/tldraw.png'), 'Notebook embed icons are available after disconnected reload')
  assert.ok(statics.includes('/fonts/Caveat.ttf'))
  assert.ok(statics.includes('/models/2CylinderEngine.glb'), 'Prepared engine is bundled for offline lessons')
  assert.ok(statics.includes('/lessons/audio/pendulum-restoring.wav'), 'Prepared narration is cached independently of the bounded voice history')
  assert.ok(!statics.some(path => path.includes('evil')), 'Manifest cannot introduce external assets')
  for (const path of ['/mediapipe/hand_landmarker.task', '/models/GearboxAssy.glb', '/occt/occt-import-js.wasm'])
    assert.ok(!statics.includes(path), 'Large optional assets download only on use: ' + path)

  let activating: Promise<unknown> | undefined
  sw.listeners.get('activate')!({ waitUntil: (p: Promise<unknown>) => (activating = p) })
  await activating
  assert.equal(sw.state().claimed, true)
  assert.deepEqual([...sw.stores.keys()].sort(), ['chalk-shell-test-build', 'chalk-static-test-build', 'other-app-cache'])
})

test('service worker fetch handler leaves API, non-GET and cross-origin requests to the network', async () => {
  const sw = loadServiceWorker()
  const handle = sw.listeners.get('fetch')!
  const responded = (request: Request) => {
    let used = false
    handle({ request, respondWith: () => (used = true), waitUntil: () => {} })
    return used
  }
  assert.equal(responded(new Request(`${ORIGIN}/api/gemini`)), false)
  assert.equal(responded(new Request(`${ORIGIN}/api/gemini`, { method: 'POST', body: '{}' })), false)
  assert.equal(responded(new Request('https://generativelanguage.googleapis.com/v1beta/models')), false)
  assert.equal(responded(new Request(`${ORIGIN}/src/App.tsx`)), false)
  assert.equal(responded(new Request(`${ORIGIN}/models/GearboxAssy.glb`, { headers: { Range: 'bytes=0-9' } })), false)
  assert.equal(responded(new Request(`${ORIGIN}/models/GearboxAssy.glb`)), true)
  assert.equal(responded(new Request(`${ORIGIN}/assets/index-abc.js`)), true)
})


test('failed required offline shell install does not activate an incomplete worker', async () => {
  const sw = loadServiceWorker({ failing: ['/assets/load-def.js'] })
  let pending: Promise<unknown> | undefined
  sw.listeners.get('install')!({ waitUntil: (p: Promise<unknown>) => { pending = p } })
  await assert.rejects(pending!)
  assert.equal(sw.state().skipped, false)
})
