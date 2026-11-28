import * as THREE from 'three'
import type { SceneInput } from '../simulation/contracts'
import { normalizeScene } from '../simulation/validation'
import { createModelGraph, disposeModelGraph, modelBounds } from '../simulation/model-geometry'
/** One disposable renderer, sharing the exact authored geometry with the expanded workshop. */
export async function renderPreview(input: SceneInput): Promise<string> {
  const scene = normalizeScene(input)
  const renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
  })
  renderer.setSize(480, 560)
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
    (-half * 480) / 560,
    (half * 480) / 560,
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
    renderer.render(stage, camera)
    return renderer.domElement.toDataURL('image/png')
  } finally {
    disposeModelGraph(model)
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
