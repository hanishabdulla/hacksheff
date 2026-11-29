import * as THREE from 'three'
import { recordStage } from '../ai/diagnostics'
import type { SceneInput } from '../simulation/contracts'
import { normalizeScene } from '../simulation/validation'
import { createModelGraph, disposeModelGraph, modelBounds } from '../simulation/model-geometry'
import {
  getSharedPreviewRenderer,
  PREVIEW_HEIGHT,
  PREVIEW_WIDTH,
} from '../simulation/offscreen-renderer'

/** Shared offscreen renderer using the exact authored geometry as the expanded workshop. */
export async function renderPreview(input: SceneInput): Promise<string> {
  const started = performance.now()
  const scene = normalizeScene(input)
  const renderer = getSharedPreviewRenderer()
  renderer.setClearColor(0x000000, 0)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.12
  const stage = new THREE.Scene(),
    model = createModelGraph(scene)
  stage.add(model.root)
  stage.add(new THREE.HemisphereLight(0xffffff, 0x7d8594, 2.8))
  const key = new THREE.DirectionalLight(0xffffff, 4.2)
  key.position.set(-3, 5, 5)
  stage.add(key)
  const fill = new THREE.DirectionalLight(0xffffff, 2)
  fill.position.set(3, 1, -3)
  stage.add(fill)
  const bounds = modelBounds(scene),
    half = Math.max(bounds.size[1] * 0.6, bounds.size[0] * 0.7, 0.4)
  const camera = new THREE.OrthographicCamera(
    (-half * PREVIEW_WIDTH) / PREVIEW_HEIGHT,
    (half * PREVIEW_WIDTH) / PREVIEW_HEIGHT,
    half,
    -half,
    0.01,
    100
  )
  camera.position
    .fromArray(bounds.center)
    .add(new THREE.Vector3(0.2, 0.1, Math.max(5, bounds.radius * 5)))
  camera.lookAt(new THREE.Vector3(...bounds.center))
  try {
    renderer.clear()
    renderer.render(stage, camera)
    recordStage({ stage: 'preview-render', ms: performance.now() - started, outcome: 'ok', count: scene.objects.length })
    return renderer.domElement.toDataURL('image/png')
  } finally {
    disposeModelGraph(model)
  }
}
