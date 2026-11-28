import * as THREE from 'three'

const PREVIEW_WIDTH = 480
const PREVIEW_HEIGHT = 560

let sharedRenderer: THREE.WebGLRenderer | null = null
let sharedLost = false

function attachLossListener(renderer: THREE.WebGLRenderer) {
  const onLost = (event: Event) => {
    event.preventDefault()
    sharedLost = true
  }
  const onRestored = () => {
    sharedLost = false
  }
  renderer.domElement.addEventListener('webglcontextlost', onLost, false)
  renderer.domElement.addEventListener('webglcontextrestored', onRestored, false)
}

/**
 * Reuses a single offscreen WebGLRenderer across thumbnail renders so iPadOS Safari's
 * strict active WebGL context limit (~8) is never exhausted by repeated slider edits or
 * attachment creations.
 */
export function getSharedPreviewRenderer(): THREE.WebGLRenderer {
  if (sharedRenderer && (sharedLost || sharedRenderer.getContext().isContextLost())) {
    try {
      sharedRenderer.dispose()
    } catch {
      /* ignore disposal error on lost context */
    }
    sharedRenderer = null
    sharedLost = false
  }
  if (!sharedRenderer) {
    sharedRenderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'default',
    })
    sharedRenderer.setPixelRatio(1)
    sharedRenderer.setSize(PREVIEW_WIDTH, PREVIEW_HEIGHT, false)
    sharedRenderer.outputColorSpace = THREE.SRGBColorSpace
    attachLossListener(sharedRenderer)
  }
  return sharedRenderer
}

export function disposeObjectTree(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>()
  const materials = new Set<THREE.Material>()
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry && typeof mesh.geometry.dispose === 'function') {
      geometries.add(mesh.geometry)
    }
    if (mesh.material) {
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const m of list) {
        if (m && typeof m.dispose === 'function') materials.add(m)
      }
    }
  })
  for (const g of geometries) g.dispose()
  for (const m of materials) m.dispose()
}

export { PREVIEW_WIDTH, PREVIEW_HEIGHT }
