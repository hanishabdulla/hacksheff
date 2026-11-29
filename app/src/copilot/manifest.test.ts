import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildManifestPromptSummary,
  loadPartManifest,
  resolveNodeToPartId,
  validatePartManifest,
} from './manifest'

interface GlbJson {
  nodes: Array<{ mesh?: number; name?: string; children?: number[] }>
  meshes: Array<{ name?: string }>
}

const MODELS_DIR = resolve(fileURLToPath(new URL('../../public/models', import.meta.url)))
const ENGINE_MANIFEST_PATH = resolve(MODELS_DIR, '2cylinder-engine.parts.json')
const ENGINE_GLB_PATH = resolve(MODELS_DIR, '2CylinderEngine.glb')

const VERIFIED_GLTF_MESH_NAMES = new Set([
  'Piston_123-844_0_Parts_1',
  'rod_123-699_0_Parts_1',
  'Lifter_123-923_0_Parts_1',
  'Spring_Link__0_Parts_1',
])

function parseGlbJsonChunk(glbPath: string): GlbJson {
  const buf = readFileSync(glbPath)
  assert.equal(buf.toString('ascii', 0, 4), 'glTF', 'GLB header magic must be glTF')
  assert.equal(buf.readUInt32LE(4), 2, 'GLB version must be 2')
  const jsonLength = buf.readUInt32LE(12)
  assert.equal(buf.readUInt32LE(16), 0x4e4f534a, 'First GLB chunk must be JSON')
  const jsonText = buf.toString('utf8', 20, 20 + jsonLength)
  return JSON.parse(jsonText) as GlbJson
}

test('2cylinder-engine.parts.json validates and maps all 67 GLB mesh nodes with 0 duplicates and 0 orphans', () => {
  const rawManifest = JSON.parse(readFileSync(ENGINE_MANIFEST_PATH, 'utf8'))
  const manifest = validatePartManifest(rawManifest)

  assert.equal(manifest.modelId, '2cylinder-engine')
  assert.equal(manifest.version, 1)
  assert.equal(manifest.units, 'mm')

  const gltf = parseGlbJsonChunk(ENGINE_GLB_PATH)
  assert.equal(gltf.meshes.length, 29)

  const meshNodes = new Map<string, string>()
  for (let nodeIdx = 0; nodeIdx < gltf.nodes.length; nodeIdx++) {
    const node = gltf.nodes[nodeIdx]
    if (node.mesh === undefined) continue
    const meshName = gltf.meshes[node.mesh]?.name ?? ''
    meshNodes.set(`node_${nodeIdx}`, meshName)
  }
  assert.equal(meshNodes.size, 67, 'Expected 67 mesh nodes in 2CylinderEngine.glb')

  const seenMappedNodes = new Set<string>()
  const partIds = new Set(manifest.parts.map((p) => p.id))

  for (const part of manifest.parts) {
    assert.ok(part.nodeNames.length > 0, `Part ${part.id} must map at least one node`)
    assert.ok(
      !part.displayName.includes('UNVERIFIED'),
      `Part ${part.id} displayName must stay clean for speech`
    )

    for (const targetId of part.connectsTo) {
      assert.ok(partIds.has(targetId), `Part ${part.id} connectsTo unknown id "${targetId}"`)
      assert.notEqual(targetId, part.id, `Part ${part.id} must not connect to itself`)
    }

    if (!part.verified) {
      assert.ok(
        typeof part.notes === 'string' && part.notes.includes('UNVERIFIED'),
        `Unverified part ${part.id} must mention UNVERIFIED in notes`
      )
    }

    for (const nodeKey of part.nodeNames) {
      assert.ok(!seenMappedNodes.has(nodeKey), `Duplicate node mapping for ${nodeKey}`)
      assert.ok(meshNodes.has(nodeKey), `Mapped node ${nodeKey} is not a mesh node in the GLB`)
      seenMappedNodes.add(nodeKey)

      const gltfMeshName = meshNodes.get(nodeKey)!
      if (VERIFIED_GLTF_MESH_NAMES.has(gltfMeshName)) {
        assert.equal(
          part.verified,
          true,
          `Named mesh ${gltfMeshName} (${nodeKey}) should be verified: true`
        )
      } else {
        assert.ok(
          gltfMeshName === 'body' || gltfMeshName.startsWith('body_'),
          `Unexpected mesh name "${gltfMeshName}" on ${nodeKey}`
        )
        assert.equal(
          part.verified,
          false,
          `Guessed body mesh ${gltfMeshName} (${nodeKey}) must be verified: false`
        )
      }
    }
  }

  const unmapped = [...meshNodes.keys()].filter((nodeKey) => !seenMappedNodes.has(nodeKey))
  assert.deepEqual(unmapped, [], `Unmapped mesh nodes found: ${unmapped.join(', ')}`)
  assert.equal(seenMappedNodes.size, 67)
})

test('validatePartManifest rejects malformed schemas, duplicate nodes, and broken connections', () => {
  const validBase = JSON.parse(readFileSync(ENGINE_MANIFEST_PATH, 'utf8'))

  assert.throws(() => validatePartManifest(null), /object/i)
  assert.throws(() => validatePartManifest({ ...validBase, version: 2 }), /version/i)
  assert.throws(() => validatePartManifest({ ...validBase, units: 'cm' }), /units/i)
  assert.throws(() => validatePartManifest({ ...validBase, parts: [] }), /non-empty array/i)

  const dupPartId = structuredClone(validBase)
  dupPartId.parts[1].id = dupPartId.parts[0].id
  assert.throws(() => validatePartManifest(dupPartId), /duplicate part id/i)

  const dupNode = structuredClone(validBase)
  dupNode.parts[1].nodeNames.push(dupNode.parts[0].nodeNames[0])
  assert.throws(() => validatePartManifest(dupNode), /duplicate nodeName/i)

  const badConn = structuredClone(validBase)
  badConn.parts[0].connectsTo.push('does-not-exist')
  assert.throws(() => validatePartManifest(badConn), /unknown connectsTo target/i)

  const selfConn = structuredClone(validBase)
  selfConn.parts[0].connectsTo.push(selfConn.parts[0].id)
  assert.throws(() => validatePartManifest(selfConn), /cannot connect to itself/i)

  const badVerified = structuredClone(validBase)
  badVerified.parts[0].verified = 'yes'
  assert.throws(() => validatePartManifest(badVerified), /verified must be a boolean/i)
})

test('resolveNodeToPartId uses exact matching and resolves multi-node parts cleanly', () => {
  const manifest = validatePartManifest(JSON.parse(readFileSync(ENGINE_MANIFEST_PATH, 'utf8')))

  assert.equal(resolveNodeToPartId(manifest, 'node_72'), 'crankcase')
  assert.equal(resolveNodeToPartId(manifest, 'node_2'), 'left-piston')
  assert.equal(resolveNodeToPartId(manifest, 'node_26'), 'valve-springs')
  assert.equal(resolveNodeToPartId(manifest, 'node_78'), 'valve-lifters')
  assert.equal(resolveNodeToPartId(manifest, 'node_7'), null)
  assert.equal(resolveNodeToPartId(manifest, 'node_0'), null)
  assert.equal(resolveNodeToPartId(manifest, '  '), null)
})

test('loadPartManifest fetches /models/<id>.parts.json and returns null gracefully on failure', async () => {
  const validRaw = JSON.parse(readFileSync(ENGINE_MANIFEST_PATH, 'utf8'))
  const originalFetch = globalThis.fetch

  try {
    let requestedUrl = ''
    globalThis.fetch = (async (input: string | URL | Request) => {
      requestedUrl = String(input)
      return new Response(JSON.stringify(validRaw), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const loaded = await loadPartManifest('2cylinder-engine')
    assert.equal(requestedUrl, '/models/2cylinder-engine.parts.json')
    assert.ok(loaded)
    assert.equal(loaded.parts.length, validRaw.parts.length)

    globalThis.fetch = (async () => new Response('Not found', { status: 404 })) as typeof fetch
    assert.equal(await loadPartManifest('missing-model'), null)

    globalThis.fetch = (async () =>
      new Response('{"version": 99}', { status: 200 })) as typeof fetch
    assert.equal(await loadPartManifest('corrupt-model'), null)

    globalThis.fetch = (async () => {
      throw new Error('ECONNREFUSED')
    }) as typeof fetch
    assert.equal(await loadPartManifest('offline-model'), null)

    assert.equal(await loadPartManifest('../etc/passwd'), null)
    assert.equal(await loadPartManifest('   '), null)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('buildManifestPromptSummary produces plain-text engineering summary without node keys or geometry', () => {
  const manifest = validatePartManifest(JSON.parse(readFileSync(ENGINE_MANIFEST_PATH, 'utf8')))
  const summary = buildManifestPromptSummary(manifest)

  assert.ok(summary.includes('2-Cylinder Engine'))
  assert.ok(summary.includes('Group: reciprocating'))
  assert.ok(summary.includes('Left Piston (id: left-piston)'))
  assert.ok(summary.includes('Crankcase (id: crankcase) (unverified label)'))
  assert.ok(summary.includes('Connects to:'))
  assert.ok(!/node_\d+/.test(summary), 'Prompt summary must not leak internal node_* keys')
  assert.ok(!/\bbody(_\d+)?\b/.test(summary), 'Prompt summary must not leak raw body_* mesh names')
})
