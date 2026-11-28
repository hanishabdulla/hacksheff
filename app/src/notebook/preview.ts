import * as THREE from 'three'
import type { WorldScene } from '../worlds/contracts'
/** A one-shot renderer of the authored graph only. Alpha=0; no floor, stand or environment. */
export async function renderPreview(scene: WorldScene): Promise<string> {
  const renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: true,
    preserveDrawingBuffer: true,
  })
  renderer.setSize(480, 560)
  renderer.setClearColor(0x000000, 0)
  const stage = new THREE.Scene()
  const group = new THREE.Group()
  stage.add(group)
  stage.add(new THREE.HemisphereLight(0xffffff, 0x858c99, 3))
  const light = new THREE.DirectionalLight(0xffffff, 4)
  light.position.set(-3, 6, 5)
  stage.add(light)
  const material = new THREE.MeshStandardMaterial({
    color: '#555b64',
    metalness: 0.45,
    roughness: 0.38,
  })
  for (const object of scene.objects) {
    const mesh = new THREE.Mesh(
      object.kind === 'bob'
        ? new THREE.SphereGeometry(object.radius, 40, 24)
        : new THREE.BoxGeometry(0.65, 0.06, 0.18),
      object.kind === 'bob'
        ? new THREE.MeshStandardMaterial({ color: object.color, metalness: 0.18, roughness: 0.24 })
        : material
    )
    mesh.position.fromArray(object.position)
    group.add(mesh)
  }
  for (const connection of scene.connections) {
    const a = new THREE.Vector3(...scene.objects.find((o) => o.id === connection.from)!.position)
    const b = new THREE.Vector3(...scene.objects.find((o) => o.id === connection.to)!.position)
    const direction = b.clone().sub(a)
    const rod = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.012, direction.length(), 12),
      material
    )
    rod.position.copy(a).add(b).multiplyScalar(0.5)
    rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize())
    group.add(rod)
  }
  const bounds = new THREE.Box3().setFromObject(group)
  const center = bounds.getCenter(new THREE.Vector3()),
    size = bounds.getSize(new THREE.Vector3())
  const half = Math.max(size.y * 0.65, size.x * 0.8, 0.7)
  const camera = new THREE.OrthographicCamera(
    (-half * 480) / 560,
    (half * 480) / 560,
    half,
    -half,
    0.01,
    100
  )
  camera.position.copy(center).add(new THREE.Vector3(0.18, 0.1, 5))
  camera.lookAt(center)
  try {
    renderer.render(stage, camera)
    return renderer.domElement.toDataURL('image/png')
  } finally {
    group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose()
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.dispose()
      }
    })
    renderer.dispose()
    renderer.forceContextLoss()
  }
}
