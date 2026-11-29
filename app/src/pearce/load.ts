import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { toCreasedNormals, mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { parseCadBuffer, type CadFormat } from './cad'
import { splitMeshIntoIslands } from './islands'
import {
  DEFAULT_DIAGRAM_PARAMS,
  analyzeDiagram,
  build3DFromDiagram,
  decodeImageDataUrl,
  type Diagram2DParams,
} from './diagram2d'
import type { ModelCatalogItem, ModelFormat } from './types'
import type { PartManifest, PartManifestEntry } from '../copilot/types'
import { APPEARANCE_PALETTE, isAppearanceToken, type AppearanceToken } from './parametric3d'
import {
  getSharedPreviewRenderer,
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
} from '../simulation/offscreen-renderer'

export const MODEL_CATALOG: ModelCatalogItem[] = [
  {
    id: '2cylinder-engine',
    name: '2-Cylinder engine',
    format: 'GLB',
    url: '/models/2CylinderEngine.glb',
    credit: 'Khronos · CC-BY 4.0',
  },
  {
    id: 'gearbox-assy',
    name: 'Gearbox assembly',
    format: 'GLB',
    url: '/models/GearboxAssy.glb',
    credit: 'Khronos · CC-BY 4.0',
  },
  {
    id: 'mechanical-assembly-step',
    name: 'Mechanical assembly',
    format: 'STEP',
    url: '/models/MechanicalAssembly.step',
    credit: 'STEP AP214 · OpenCASCADE',
  },
  {
    id: 'ball-bearing-iges',
    name: 'Ball bearing',
    format: 'IGES',
    url: '/models/BallBearing.iges',
    credit: 'IGES CAD · OpenCASCADE',
  },
  {
    id: 'link-rods-step',
    name: 'Link rods',
    format: 'STEP',
    url: '/models/LinkRods.step',
    credit: 'STEP CAD · OpenCASCADE',
  },
]

export interface LoadedModelResult {
  root: THREE.Group
  name: string
  format: ModelFormat
  triangleCount: number
  brepFaceCount: number
  mmPerUnit: number
  hasRealUnits: boolean
  envelopeMm: [number, number, number]
}

export function normalizeModel(
  raw: THREE.Object3D,
  name: string,
  format: ModelFormat,
  hasRealUnits: boolean,
  brepFaceCount = 0
): LoadedModelResult {
  raw.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(raw)
  const center = box.getCenter(new THREE.Vector3())
  const rawSize = box.getSize(new THREE.Vector3())
  const sphere = box.getBoundingSphere(new THREE.Sphere())
  const radius = Math.max(sphere.radius, 1e-4)

  const wrapper = new THREE.Group()
  wrapper.name = name

  const scale = 1.0 / radius
  raw.position.sub(center).multiplyScalar(scale)
  raw.scale.multiplyScalar(scale)
  wrapper.add(raw)
  wrapper.updateMatrixWorld(true)

  let triangleCount = 0
  wrapper.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const g = (obj as THREE.Mesh).geometry
      if (g.index) triangleCount += Math.round(g.index.count / 3)
      else if (g.attributes.position) triangleCount += Math.round(g.attributes.position.count / 3)
    }
  })

  const mmPerUnit = hasRealUnits ? radius : 100
  const envelopeMm: [number, number, number] = hasRealUnits
    ? [rawSize.x, rawSize.y, rawSize.z]
    : [rawSize.x * scale * 100, rawSize.y * scale * 100, rawSize.z * scale * 100]

  return {
    root: wrapper,
    name,
    format,
    triangleCount,
    brepFaceCount,
    mmPerUnit,
    hasRealUnits,
    envelopeMm,
  }
}

function createGLTFLoader(manager?: THREE.LoadingManager): GLTFLoader {
  const loader = new GLTFLoader(manager)
  loader.setMeshoptDecoder(MeshoptDecoder)
  return loader
}

function extToCadFormat(ext: string): CadFormat | null {
  if (ext === 'step' || ext === 'stp') return 'step'
  if (ext === 'iges' || ext === 'igs') return 'iges'
  if (ext === 'brep' || ext === 'brp') return 'brep'
  return null
}

function cadFormatToLabel(fmt: CadFormat): ModelFormat {
  if (fmt === 'step') return 'STEP'
  if (fmt === 'iges') return 'IGES'
  return 'BREP'
}

function annotateGltfNodeNames(
  scene: THREE.Object3D,
  associations?: { get(key: THREE.Object3D): { nodes?: number; meshes?: number } | undefined }
): void {
  if (!associations) return
  scene.traverse((obj) => {
    const assoc = associations.get(obj)
    if (assoc && typeof assoc.nodes === 'number') {
      obj.userData.gltfNodeName = `node_${assoc.nodes}`
      obj.userData.gltfNodeIndex = assoc.nodes
      if (!obj.name || obj.name.startsWith('mesh_')) {
        obj.name = `node_${assoc.nodes}`
      }
    }
  })
}

function flipWindingNonIndexed(geom: THREE.BufferGeometry): void {
  const pos = geom.attributes.position
  const norm = geom.attributes.normal
  if (!pos) return
  for (let i = 0; i + 2 < pos.count; i += 3) {
    const i1 = i + 1
    const i2 = i + 2
    const tx = pos.getX(i1)
    const ty = pos.getY(i1)
    const tz = pos.getZ(i1)
    pos.setXYZ(i1, pos.getX(i2), pos.getY(i2), pos.getZ(i2))
    pos.setXYZ(i2, tx, ty, tz)
    if (norm) {
      const nx = norm.getX(i1)
      const ny = norm.getY(i1)
      const nz = norm.getZ(i1)
      norm.setXYZ(i1, norm.getX(i2), norm.getY(i2), norm.getZ(i2))
      norm.setXYZ(i2, nx, ny, nz)
    }
  }
}

/**
 * Merges leaf meshes matching a logical part manifest into one mesh per manifest entry,
 * drastically reducing draw calls while preserving part identity for highlight, explode, and picking.
 */
export function mergeLogicalParts(
  root: THREE.Object3D,
  manifest: PartManifest,
  disposeSourceGeometries = false
): THREE.Group {
  root.updateMatrixWorld(true)
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const relMatrix = new THREE.Matrix4()

  const nameToEntry = new Map<string, PartManifestEntry>()
  for (const entry of manifest.parts) {
    for (const nodeName of entry.nodeNames) {
      nameToEntry.set(nodeName, entry)
    }
  }

  const buckets = new Map<string, { entry: PartManifestEntry; geoms: THREE.BufferGeometry[] }>()
  for (const entry of manifest.parts) {
    buckets.set(entry.id, { entry, geoms: [] })
  }
  const unassignedMeshes: THREE.Mesh[] = []

  const resolveEntry = (mesh: THREE.Mesh): PartManifestEntry | null => {
    let curr: THREE.Object3D | null = mesh
    while (curr) {
      const gltfName = typeof curr.userData?.gltfNodeName === 'string' ? curr.userData.gltfNodeName : ''
      if (gltfName && nameToEntry.has(gltfName)) return nameToEntry.get(gltfName)!
      if (curr.name && nameToEntry.has(curr.name)) return nameToEntry.get(curr.name)!
      if (curr === root) break
      curr = curr.parent
    }
    return null
  }

  const sourceGeoms = new Set<THREE.BufferGeometry>()
  root.traverse((obj) => {
    if (
      !(obj as THREE.Mesh).isMesh ||
      obj.name === '__pearce_cap' ||
      obj.name === '__pearce_edges'
    ) {
      return
    }
    const mesh = obj as THREE.Mesh
    sourceGeoms.add(mesh.geometry)
    const entry = resolveEntry(mesh)
    if (!entry) {
      unassignedMeshes.push(mesh)
      return
    }

    const geom = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()
    for (const attrName of Object.keys(geom.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal') {
        geom.deleteAttribute(attrName)
      }
    }
    relMatrix.multiplyMatrices(invRoot, mesh.matrixWorld)
    geom.applyMatrix4(relMatrix)
    if (relMatrix.determinant() < 0) {
      flipWindingNonIndexed(geom)
    }
    if (!geom.attributes.normal) {
      geom.computeVertexNormals()
    }
    buckets.get(entry.id)!.geoms.push(geom)
  })

  const mergedGroup = new THREE.Group()
  mergedGroup.name = root.name
  mergedGroup.userData = { ...root.userData, mergedFromManifest: manifest.modelId }

  for (const { entry, geoms } of buckets.values()) {
    if (geoms.length === 0) continue
    const mergedGeom = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false)
    if (geoms.length > 1) {
      for (const g of geoms) g.dispose()
    }
    if (!mergedGeom) continue
    const partMesh = new THREE.Mesh(mergedGeom)
    partMesh.name = entry.displayName
    partMesh.userData.manifestPartId = entry.id
    partMesh.userData.manifestDisplayName = entry.displayName
    partMesh.userData.partGroup = entry.group
    partMesh.userData.partFunction = entry.function
    mergedGroup.add(partMesh)
  }

  for (const mesh of unassignedMeshes) {
    const geom = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone()
    for (const attrName of Object.keys(geom.attributes)) {
      if (attrName !== 'position' && attrName !== 'normal') {
        geom.deleteAttribute(attrName)
      }
    }
    relMatrix.multiplyMatrices(invRoot, mesh.matrixWorld)
    geom.applyMatrix4(relMatrix)
    if (relMatrix.determinant() < 0) {
      flipWindingNonIndexed(geom)
    }
    if (!geom.attributes.normal) geom.computeVertexNormals()
    const clone = new THREE.Mesh(geom)
    clone.name = mesh.name
    clone.userData = { ...mesh.userData }
    mergedGroup.add(clone)
  }

  if (disposeSourceGeometries) {
    for (const g of sourceGeoms) g.dispose()
  }

  mergedGroup.updateMatrixWorld(true)
  return mergedGroup
}

export async function loadModelFromUrl(url: string, name: string): Promise<LoadedModelResult> {
  const ext = url.split('?')[0].split('.').pop()?.toLowerCase() ?? ''
  const cadFmt = extToCadFormat(ext)
  if (cadFmt) {
    const resp = await fetch(url)
    if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ${url}`)
    const buf = await resp.arrayBuffer()
    const { group, brepFaceCount } = await parseCadBuffer(cadFmt, buf, name)
    return normalizeModel(group, name, cadFormatToLabel(cadFmt), true, brepFaceCount)
  }
  const loader = createGLTFLoader()
  const gltf = await loader.loadAsync(url)
  annotateGltfNodeNames(gltf.scene, gltf.parser?.associations)
  return normalizeModel(gltf.scene, name, ext === 'gltf' ? 'GLTF' : 'GLB', false, 0)
}

export async function loadModelsFromFiles(files: FileList | File[]): Promise<LoadedModelResult> {
  const list = Array.from(files)
  if (list.length === 0) throw new Error('No files provided.')

  const primary =
    list.find((f) => /\.(step|stp|iges|igs|brep|brp|glb|gltf|stl|obj)$/i.test(f.name)) ?? list[0]
  const ext = primary.name.split('.').pop()?.toLowerCase() ?? ''
  const displayName = primary.name.replace(/\.[^.]+$/, '')

  const cadFmt = extToCadFormat(ext)
  if (cadFmt) {
    const buf = await primary.arrayBuffer()
    const { group, brepFaceCount } = await parseCadBuffer(cadFmt, buf, displayName)
    return normalizeModel(group, displayName, cadFormatToLabel(cadFmt), true, brepFaceCount)
  }

  if (ext === 'glb') {
    const buf = await primary.arrayBuffer()
    const loader = createGLTFLoader()
    const gltf = await loader.parseAsync(buf, '')
    annotateGltfNodeNames(gltf.scene, gltf.parser?.associations)
    return normalizeModel(gltf.scene, displayName, 'GLB', false, 0)
  }

  if (ext === 'gltf') {
    const blobUrls = new Map<string, string>()
    for (const f of list) {
      const url = URL.createObjectURL(f)
      blobUrls.set(f.name, url)
      blobUrls.set(f.name.toLowerCase(), url)
    }
    const manager = new THREE.LoadingManager()
    manager.setURLModifier((reqUrl) => {
      const clean = decodeURIComponent(reqUrl.split('/').pop() ?? reqUrl)
      return blobUrls.get(clean) ?? blobUrls.get(clean.toLowerCase()) ?? reqUrl
    })
    try {
      const loader = createGLTFLoader(manager)
      const gltf = await loader.loadAsync(blobUrls.get(primary.name)!)
      annotateGltfNodeNames(gltf.scene, gltf.parser?.associations)
      return normalizeModel(gltf.scene, displayName, 'GLTF', false, 0)
    } finally {
      for (const u of blobUrls.values()) URL.revokeObjectURL(u)
    }
  }

  if (ext === 'stl') {
    const buf = await primary.arrayBuffer()
    const rawGeom = new STLLoader().parse(buf)
    const creased = toCreasedNormals(rawGeom, Math.PI / 6)
    rawGeom.dispose()
    const mesh = new THREE.Mesh(creased)
    mesh.name = displayName
    const split = splitMeshIntoIslands(mesh, displayName)
    if (split) return normalizeModel(split, displayName, 'STL', false, 0)
    const group = new THREE.Group()
    group.add(mesh)
    return normalizeModel(group, displayName, 'STL', false, 0)
  }

  if (ext === 'obj') {
    const text = await primary.text()
    const obj = new OBJLoader().parse(text)
    return normalizeModel(obj, displayName, 'OBJ', false, 0)
  }

  throw new Error(`Unsupported format .${ext}`)
}

/**
 * Converts a 2D image dataUrl (uploaded JPG/PNG or cropped Chalk drawing) into a 3D solid group.
 */
export async function synthesizeDiagramFromDataUrl(
  dataUrl: string,
  name: string,
  overrides?: Partial<Diagram2DParams>
): Promise<{ group: THREE.Group; recommendedMode: Diagram2DParams['mode']; holes: number }> {
  const src = await decodeImageDataUrl(dataUrl, name)
  const baseParams: Diagram2DParams = { ...DEFAULT_DIAGRAM_PARAMS, ...overrides }
  const analysis = analyzeDiagram(src.gray, src.width, src.height, baseParams)
  const finalParams: Diagram2DParams = {
    ...baseParams,
    mode: overrides?.mode ?? analysis.recommendedMode,
  }
  const group = build3DFromDiagram(analysis, finalParams, src.name)
  return { group, recommendedMode: analysis.recommendedMode, holes: analysis.holeCount }
}

/**
 * One-shot transparent 3D preview renderer matching Chalk's warm-paper ink aesthetic.
 * Renders floating 3D geometry with alpha=0 so it sits cleanly on the notebook paper.
 */
export function renderObjectToTransparentPng(sourceRoot: THREE.Object3D): string {
  const renderer = getSharedPreviewRenderer()
  renderer.setClearColor(0x000000, 0)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.NeutralToneMapping
  renderer.toneMappingExposure = 1.0

  const stage = new THREE.Scene()
  stage.add(new THREE.HemisphereLight(0xfffdf8, 0xb8c0cc, 2.2))
  const key = new THREE.DirectionalLight(0xffffff, 2.4)
  key.position.set(-3.2, 4.8, 4.2)
  stage.add(key)
  const rim = new THREE.DirectionalLight(0xdce6f5, 1.2)
  rim.position.set(3.5, 2.0, -4.0)
  stage.add(rim)

  const clone = sourceRoot.clone(true)
  const solidMat = new THREE.MeshStandardMaterial({
    color: 0xf7f5ef,
    metalness: 0.14,
    roughness: 0.56,
    polygonOffset: true,
    polygonOffsetFactor: 1.5,
    polygonOffsetUnits: 1.5,
  })
  const tokenMats = new Map<AppearanceToken, THREE.MeshStandardMaterial>()
  const getTokenPreviewMat = (token: AppearanceToken): THREE.MeshStandardMaterial => {
    const existing = tokenMats.get(token)
    if (existing) return existing
    const style = APPEARANCE_PALETTE[token]
    // Offscreen preview stage has no environment map; clamp metalness so metallic parts stay bright.
    const mat = new THREE.MeshStandardMaterial({
      color: style.hex,
      metalness: Math.min(0.32, style.paperMetalness),
      roughness: Math.max(0.32, style.paperRoughness),
      polygonOffset: true,
      polygonOffsetFactor: 1.5,
      polygonOffsetUnits: 1.5,
      transparent: Boolean(style.transparent),
      opacity: style.transparent ? (style.opacity ?? 0.34) : 1,
      depthWrite: !style.transparent,
      side: style.transparent ? THREE.DoubleSide : THREE.FrontSide,
    })
    tokenMats.set(token, mat)
    return mat
  }
  const edgeMat = new THREE.LineBasicMaterial({
    color: 0x30343b,
    transparent: true,
    opacity: 0.78,
  })
  const disposableGeoms: THREE.BufferGeometry[] = []

  const meshes: THREE.Mesh[] = []
  clone.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && o.name !== '__pearce_cap' && o.name !== '__pearce_edges') {
      meshes.push(o as THREE.Mesh)
    }
  })

  for (const m of meshes) {
    const token = m.userData?.chalkAppearance
    m.material = isAppearanceToken(token) ? getTokenPreviewMat(token) : solidMat
    const triCount = m.geometry.index
      ? m.geometry.index.count / 3
      : (m.geometry.attributes.position?.count ?? 0) / 3
    if (token !== 'glass' && triCount > 0 && triCount <= 120_000) {
      const eg = new THREE.EdgesGeometry(m.geometry, 28)
      disposableGeoms.push(eg)
      m.add(new THREE.LineSegments(eg, edgeMat))
    }
  }

  const pivot = new THREE.Group()
  clone.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(clone)
  const center = box.getCenter(new THREE.Vector3())
  const sphere = box.getBoundingSphere(new THREE.Sphere())
  const s = 1 / Math.max(sphere.radius, 1e-4)
  clone.position.sub(center).multiplyScalar(s)
  clone.scale.multiplyScalar(s)
  pivot.add(clone)
  pivot.rotation.set(0.32, -0.56, 0)
  stage.add(pivot)

  const camera = new THREE.PerspectiveCamera(28, PREVIEW_WIDTH / PREVIEW_HEIGHT, 0.05, 50)
  camera.position.set(0, 0.25, 4.9)
  camera.lookAt(0, 0, 0)

  try {
    renderer.clear()
    renderer.render(stage, camera)
    return renderer.domElement.toDataURL('image/png')
  } finally {
    solidMat.dispose()
    edgeMat.dispose()
    for (const mat of tokenMats.values()) mat.dispose()
    for (const g of disposableGeoms) g.dispose()
  }
}
