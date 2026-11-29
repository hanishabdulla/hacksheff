import * as THREE from 'three'
import { splitMeshIntoIslands } from './islands'

export type CadFormat = 'step' | 'iges' | 'brep'

interface OcctNode {
  name: string
  meshes: number[]
  children: OcctNode[]
}

interface OcctMesh {
  name: string
  color?: [number, number, number]
  brep_faces?: Array<{ first: number; last: number; color?: [number, number, number] | null }>
  attributes: {
    position: { array: number[] }
    normal?: { array: number[] }
  }
  index: { array: number[] }
}

interface OcctResult {
  success: boolean
  root: OcctNode
  meshes: OcctMesh[]
}

const MAX_CAD_BYTES = 30 * 1024 * 1024
const CAD_TIMEOUT_MS = 30_000
const MAX_OCCT_CACHE_ENTRIES = 12

const occtCache = new Map<string, OcctResult>()

function hashCadBuffer(format: CadFormat, buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let hash = 0x811c9dc5
  const step = bytes.length > 2 * 1024 * 1024 ? Math.max(1, Math.floor(bytes.length / 262_144)) : 1
  for (let i = 0; i < bytes.length; i += step) {
    hash ^= bytes[i]
    hash = Math.imul(hash, 0x01000193)
  }
  return `${format}:${bytes.length}:${(hash >>> 0).toString(16)}`
}

export function clearCadTessellationCache(): void {
  occtCache.clear()
}

let worker: Worker | null = null
let nextReqId = 1
const pending = new Map<
  number,
  { resolve: (res: OcctResult) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }
>()

function resetWorker(reason: string): void {
  if (worker) {
    try {
      worker.terminate()
    } catch {
      /* ignore */
    }
    worker = null
  }
  for (const p of pending.values()) {
    clearTimeout(p.timer)
    p.reject(new Error(reason))
  }
  pending.clear()
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker('/occt/worker.js')
    worker.onmessage = (
      ev: MessageEvent<{ id: number; ok: boolean; result?: OcctResult; error?: string }>
    ) => {
      const entry = pending.get(ev.data.id)
      if (!entry) return
      pending.delete(ev.data.id)
      clearTimeout(entry.timer)
      if (ev.data.ok && ev.data.result) entry.resolve(ev.data.result)
      else entry.reject(new Error(ev.data.error ?? 'OpenCASCADE import failed'))
    }
    worker.onerror = (err) => {
      resetWorker(err.message || 'OpenCASCADE worker error')
    }
  }
  return worker
}

function runOcct(format: CadFormat, buffer: ArrayBuffer): Promise<OcctResult> {
  if (buffer.byteLength > MAX_CAD_BYTES) {
    return Promise.reject(new Error('CAD file exceeds the 30 MB browser limit.'))
  }
  const id = nextReqId++
  const w = getWorker()
  const params = {
    linearUnit: 'millimeter',
    linearDeflectionType: 'bounding_box_ratio',
    linearDeflection: 0.0018,
    angularDeflection: 0.32,
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        resetWorker('OpenCASCADE CAD import timed out.')
      }
    }, CAD_TIMEOUT_MS)
    pending.set(id, { resolve, reject, timer })
    w.postMessage({ id, format, buffer, params }, [buffer])
  })
}

function buildGeometry(om: OcctMesh): THREE.BufferGeometry {
  const geom = new THREE.BufferGeometry()
  const pos = new Float32Array(om.attributes.position.array)
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3))

  if (om.attributes.normal && om.attributes.normal.array.length === pos.length) {
    geom.setAttribute(
      'normal',
      new THREE.BufferAttribute(new Float32Array(om.attributes.normal.array), 3)
    )
  }

  const idx = om.index.array
  const maxIdx = pos.length / 3
  geom.setIndex(
    maxIdx > 65535
      ? new THREE.BufferAttribute(new Uint32Array(idx), 1)
      : new THREE.BufferAttribute(new Uint16Array(idx), 1)
  )

  if (!geom.attributes.normal) geom.computeVertexNormals()
  return geom
}

export interface CadImportOutput {
  group: THREE.Group
  brepFaceCount: number
}

export async function parseCadBuffer(
  format: CadFormat,
  buffer: ArrayBuffer,
  name: string
): Promise<CadImportOutput> {
  const cacheKey = hashCadBuffer(format, buffer)
  let res = occtCache.get(cacheKey)
  if (res) {
    // Refresh LRU order on cache hit
    occtCache.delete(cacheKey)
    occtCache.set(cacheKey, res)
  } else {
    res = await runOcct(format, buffer)
    if (res.success && res.meshes && res.meshes.length > 0) {
      if (occtCache.size >= MAX_OCCT_CACHE_ENTRIES) {
        const oldestKey = occtCache.keys().next().value
        if (oldestKey !== undefined) occtCache.delete(oldestKey)
      }
      occtCache.set(cacheKey, res)
    }
  }
  if (!res.success || !res.meshes || res.meshes.length === 0) {
    throw new Error(`OpenCASCADE could not tessellate ${name}`)
  }

  let brepFaceCount = 0
  const builtMeshes: THREE.Mesh[] = res.meshes.map((om, idx) => {
    brepFaceCount += om.brep_faces?.length ?? 0
    const geom = buildGeometry(om)
    const mesh = new THREE.Mesh(geom)
    mesh.name = om.name?.trim() || `Solid ${String(idx + 1).padStart(2, '0')}`
    return mesh
  })

  if (builtMeshes.length === 1) {
    const split = splitMeshIntoIslands(builtMeshes[0], name)
    if (split) return { group: split, brepFaceCount }
  }

  const used = new Set<number>()
  const buildNode = (node: OcctNode): THREE.Group => {
    const grp = new THREE.Group()
    if (node.name) grp.name = node.name.trim()
    for (const mIdx of node.meshes ?? []) {
      const m = builtMeshes[mIdx]
      if (!m) continue
      if (used.has(mIdx)) {
        const clone = new THREE.Mesh(m.geometry)
        clone.name = m.name
        grp.add(clone)
      } else {
        used.add(mIdx)
        grp.add(m)
      }
    }
    for (const child of node.children ?? []) grp.add(buildNode(child))
    return grp
  }

  const rootGroup = res.root ? buildNode(res.root) : new THREE.Group()
  rootGroup.name = name

  for (let i = 0; i < builtMeshes.length; i++) {
    if (!used.has(i)) rootGroup.add(builtMeshes[i])
  }

  return { group: rootGroup, brepFaceCount }
}
