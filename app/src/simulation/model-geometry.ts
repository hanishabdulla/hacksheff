import { recordStage } from '../ai/diagnostics'
import * as THREE from 'three'
import type { ScientificObject, ScientificScene, SimulationSnapshot, Vector3 } from './contracts'

const UP = new THREE.Vector3(0, 1, 0)
export interface ModelGraph {
  root: THREE.Group
  objects: Map<string, THREE.Group>
  connections: Map<string, THREE.Group>
  scene: ScientificScene
}

function material(color: string, metalness = 0.25, roughness = 0.28) {
  return new THREE.MeshPhysicalMaterial({
    color,
    metalness,
    roughness,
    clearcoat: 0.24,
    clearcoatRoughness: 0.22,
  })
}
function mesh(geometry: THREE.BufferGeometry, mat: THREE.Material, id: string) {
  const item = new THREE.Mesh(geometry, mat)
  item.castShadow = true
  item.receiveShadow = true
  item.userData.objectId = id
  return item
}

/** Involute-flank spur profile. Pitch radius and tooth count come from the interpreted diagram. */
export function gearGeometry(radius: number, teeth: number, thickness: number) {
  const module = (2 * radius) / teeth
  const pressure = Math.PI / 9
  const base = radius * Math.cos(pressure)
  const root = Math.max(radius * 0.4, radius - 1.25 * module)
  const outer = radius + module
  const halfPitch = Math.PI / teeth
  const halfTooth = Math.PI / (2 * teeth)
  const involute = (r: number) => {
    const a = Math.acos(Math.min(1, base / Math.max(base, r)))
    return Math.tan(a) - a
  }
  const pitchInv = involute(radius)
  const flank = (r: number) => halfTooth + pitchInv - involute(r)
  const shape = new THREE.Shape()
  let first = true
  const point = (r: number, a: number) => {
    const x = r * Math.cos(a),
      y = r * Math.sin(a)
    if (first) {
      shape.moveTo(x, y)
      first = false
    } else shape.lineTo(x, y)
  }
  for (let tooth = 0; tooth < teeth; tooth++) {
    const angle = (tooth * 2 * Math.PI) / teeth
    point(root, angle - halfPitch)
    point(root, angle - flank(Math.max(root, base)))
    for (let s = 0; s <= 5; s++) {
      const r = Math.max(root, base) + ((outer - Math.max(root, base)) * s) / 5
      point(r, angle - flank(r))
    }
    for (let s = 5; s >= 0; s--) {
      const r = Math.max(root, base) + ((outer - Math.max(root, base)) * s) / 5
      point(r, angle + flank(r))
    }
    point(root, angle + flank(Math.max(root, base)))
    point(root, angle + halfPitch)
  }
  shape.closePath()
  const bore = new THREE.Path()
  bore.absarc(0, 0, Math.min(root * 0.3, radius * 0.19), 0, Math.PI * 2, true)
  shape.holes.push(bore)
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: Math.min(module * 0.1, thickness * 0.08),
    bevelThickness: Math.min(module * 0.08, thickness * 0.06),
    curveSegments: 32,
  })
  geometry.translate(0, 0, -thickness / 2)
  geometry.computeVertexNormals()
  return geometry
}

function signature(object: ScientificObject) {
  switch (object.kind) {
    case 'anchor':
      return 'anchor'
    case 'bob':
      return `bob:${object.radius}`
    case 'gear':
      return `gear:${object.radius}:${object.teeth}:${object.thickness}`
    case 'block':
      return `block:${object.size.join(':')}`
  }
}
function constructObject(object: ScientificObject, group: THREE.Group) {
  const color = object.color || '#8c9299'
  if (object.kind === 'anchor') {
    const support = mesh(
      new THREE.BoxGeometry(0.65, 0.055, 0.16),
      material(color, 0.5, 0.35),
      object.id
    )
    support.position.y = 0.0275
    group.add(support)
  } else if (object.kind === 'bob') {
    group.add(
      mesh(new THREE.SphereGeometry(object.radius, 56, 36), material(color, 0.16, 0.22), object.id)
    )
  } else if (object.kind === 'gear') {
    group.add(
      mesh(
        gearGeometry(object.radius, object.teeth, object.thickness),
        material(color, 0.72, 0.3),
        object.id
      )
    )
    // A shallow machined lip belongs to the same gear body; no invented axle, bearing or stand.
    const ring = mesh(
      new THREE.TorusGeometry(object.radius * 0.25, Math.min(object.radius * 0.025, 0.012), 10, 56),
      material(color, 0.78, 0.25),
      object.id
    )
    ring.position.z = object.thickness / 2
    group.add(ring)
  } else {
    const geometry = new THREE.BoxGeometry(...object.size)
    group.add(mesh(geometry, material(color, 0.22, 0.32), object.id))
  }
  if (object.kind === 'bob') {
    const hit = mesh(
      new THREE.SphereGeometry(object.radius * 1.5, 16, 12),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
      object.id
    )
    hit.userData.hitOnly = true
    hit.castShadow = false
    hit.receiveShadow = false
    group.add(hit)
  }
}
function disposeTree(group: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>(),
    materials = new Set<THREE.Material>()
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      geometries.add(o.geometry)
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m)
    }
  })
  for (const g of geometries) g.dispose()
  for (const m of materials) m.dispose()
}
function clearChildren(group: THREE.Group) {
  for (const child of [...group.children]) {
    disposeTree(child)
    group.remove(child)
  }
}
function opacity(group: THREE.Group, value: number) {
  group.traverse((o) => {
    if (o instanceof THREE.Mesh && !o.userData.hitOnly) {
      const mats = Array.isArray(o.material) ? o.material : [o.material]
      for (const m of mats) {
        m.opacity = value
        m.transparent = value < 1
      }
    }
  })
}

export function createModelGraph(scene: ScientificScene): ModelGraph {
  const started = performance.now()
  const model = {
    root: new THREE.Group(),
    objects: new Map<string, THREE.Group>(),
    connections: new Map<string, THREE.Group>(),
    scene,
  }
  model.root.name = 'authored-scientific-model'
  reconcileModelGraph(model, scene, false)
  applyModelSnapshot(
    model,
    {
      time: 0,
      positions: Object.fromEntries(scene.objects.map((o) => [o.id, o.position])),
      rotations: {},
      measurements: {},
    },
    0
  )
  recordStage({ stage: 'geometry', ms: performance.now() - started, outcome: 'ok', count: scene.objects.length })
  return model
}
/** Retained object groups keep identity. Only changed geometry is rebuilt; deleted bodies fade out. */
export function reconcileModelGraph(model: ModelGraph, scene: ScientificScene, animate = true) {
  const ids = new Set(scene.objects.map((o) => o.id))
  for (const [id, group] of model.objects)
    if (!ids.has(id)) {
      model.objects.delete(id)
      if (animate) {
        group.userData.retiring = true
        group.userData.progress = 1
      } else {
        model.root.remove(group)
        disposeTree(group)
      }
    }
  for (const object of scene.objects) {
    let group = model.objects.get(object.id)
    if (!group) {
      group = new THREE.Group()
      group.name = `world-${object.kind}-${object.id}`
      group.userData.objectId = object.id
      group.userData.progress = animate ? 0 : 1
      model.objects.set(object.id, group)
      model.root.add(group)
    }
    const nextSignature = signature(object)
    if (group.userData.signature !== nextSignature) {
      clearChildren(group)
      constructObject(object, group)
      group.userData.signature = nextSignature
    }
    const color = object.color || '#8c9299'
    group.traverse((o) => {
      if (o instanceof THREE.Mesh && !o.userData.hitOnly) {
        for (const mat of Array.isArray(o.material) ? o.material : [o.material])
          if (mat instanceof THREE.MeshStandardMaterial) mat.color.set(color)
      }
    })
    group.position.fromArray(object.position)
  }
  const connectionIds = new Set(scene.connections.filter((c) => c.kind !== 'mesh').map((c) => c.id))
  for (const [id, group] of model.connections)
    if (!connectionIds.has(id)) {
      model.connections.delete(id)
      model.root.remove(group)
      disposeTree(group)
    }
  for (const connection of scene.connections)
    if (connection.kind !== 'mesh') {
      let group = model.connections.get(connection.id)
      if (!group) {
        group = new THREE.Group()
        group.name = `world-connection-${connection.id}`
        model.connections.set(connection.id, group)
        model.root.add(group)
      }
      if (group.userData.kind !== connection.kind) {
        clearChildren(group)
        if (connection.kind === 'spring') {
          class Coil extends THREE.Curve<THREE.Vector3> {
            constructor() {
              super()
            }
            getPoint(t: number, target = new THREE.Vector3()) {
              return target.set(
                0.075 * Math.cos(t * Math.PI * 18),
                t,
                0.075 * Math.sin(t * Math.PI * 18)
              )
            }
          }
          group.add(
            mesh(
              new THREE.TubeGeometry(new Coil(), 180, 0.009, 8, false),
              material('#aeb3bb', 0.78, 0.26),
              connection.id
            )
          )
        } else
          group.add(
            mesh(
              new THREE.CylinderGeometry(
                connection.kind === 'rope' ? 0.008 : 0.012,
                connection.kind === 'rope' ? 0.008 : 0.012,
                1,
                18
              ),
              material(
                connection.kind === 'rope' ? '#9c9b96' : '#a1a8b1',
                connection.kind === 'rope' ? 0.03 : 0.7,
                connection.kind === 'rope' ? 0.75 : 0.28
              ),
              connection.id
            )
          )
        group.userData.kind = connection.kind
      }
    }
  model.scene = scene
  model.root.userData.gearPhases = gearPhases(scene)
}

/** Mesh phase aligns a tooth with its neighbour's space; runtime angular velocities supply motion. */
export function gearPhases(scene: ScientificScene) {
  const phases = new Map<string, number>()
  for (const root of scene.objects.filter((o) => o.kind === 'gear' && o.driver)) {
    phases.set(root.id, 0)
    const queue = [root.id]
    while (queue.length) {
      const id = queue.shift()!,
        a = scene.objects.find((o) => o.id === id)!
      if (a.kind !== 'gear') continue
      for (const c of scene.connections.filter(
        (c) => c.kind === 'mesh' && (c.from === id || c.to === id)
      )) {
        const b = scene.objects.find((o) => o.id === (c.from === id ? c.to : c.from))!
        if (b.kind !== 'gear' || phases.has(b.id)) continue
        const angle = Math.atan2(b.position[1] - a.position[1], b.position[0] - a.position[0])
        phases.set(
          b.id,
          angle + Math.PI - (Math.PI - a.teeth * (angle - phases.get(id)!)) / b.teeth
        )
        queue.push(b.id)
      }
    }
  }
  return phases
}
const from = new THREE.Vector3(),
  to = new THREE.Vector3(),
  direction = new THREE.Vector3()
export function applyModelSnapshot(model: ModelGraph, snapshot: SimulationSnapshot, dt: number) {
  const phases =
    model.scene.family === 'gears' ? (model.root.userData.gearPhases as Map<string, number>) : null
  for (const object of model.scene.objects) {
    const group = model.objects.get(object.id)
    if (!group) continue
    group.position.fromArray(snapshot.positions[object.id] || object.position)
    if (object.kind === 'gear')
      group.rotation.z = (snapshot.rotations[object.id] || 0) + (phases?.get(object.id) || 0)
    const p = Math.min(1, (group.userData.progress ?? 1) + dt / 0.45)
    group.userData.progress = p
    const ease = 1 - Math.pow(1 - p, 3)
    group.scale.setScalar(0.82 + 0.18 * ease)
    opacity(group, ease)
  }
  for (const group of [...model.root.children])
    if (group instanceof THREE.Group && group.userData.retiring) {
      const p = Math.max(0, (group.userData.progress ?? 1) - dt / 0.22)
      group.userData.progress = p
      group.scale.setScalar(0.82 + 0.18 * p)
      opacity(group, p)
      if (p === 0) {
        model.root.remove(group)
        disposeTree(group)
      }
    }
  for (const connection of model.scene.connections) {
    const group = model.connections.get(connection.id)
    if (!group) continue
    const a =
      snapshot.positions[connection.from] ||
      model.scene.objects.find((o) => o.id === connection.from)!.position
    const b =
      snapshot.positions[connection.to] ||
      model.scene.objects.find((o) => o.id === connection.to)!.position
    from.fromArray(a)
    to.fromArray(b)
    direction.copy(to).sub(from)
    const length = direction.length()
    if (length < 1e-5) {
      group.visible = false
      continue
    }
    group.visible = true
    if (connection.kind === 'spring') {
      group.position.copy(from)
      group.quaternion.setFromUnitVectors(UP, direction.normalize())
      group.scale.set(1, length, 1)
    } else {
      group.position.copy(from).add(to).multiplyScalar(0.5)
      group.quaternion.setFromUnitVectors(UP, direction.normalize())
      group.scale.set(1, length, 1)
    }
  }
}
export function disposeModelGraph(model: ModelGraph) {
  disposeTree(model.root)
  model.root.clear()
  model.objects.clear()
  model.connections.clear()
}

export interface ModelBounds {
  center: Vector3
  min: Vector3
  max: Vector3
  size: Vector3
  radius: number
}
export function modelBounds(scene: ScientificScene, motionEnvelope = false): ModelBounds {
  const box = new THREE.Box3()
  for (const o of scene.objects) {
    const p = new THREE.Vector3(...o.position),
      half =
        o.kind === 'bob'
          ? new THREE.Vector3(o.radius, o.radius, o.radius)
          : o.kind === 'gear'
            ? new THREE.Vector3(
                o.radius + (2 * o.radius) / o.teeth,
                o.radius + (2 * o.radius) / o.teeth,
                o.thickness / 2
              )
            : o.kind === 'block'
              ? new THREE.Vector3(...o.size).multiplyScalar(0.5)
              : new THREE.Vector3(0.325, 0.06, 0.08)
    box.expandByPoint(p.clone().sub(half))
    box.expandByPoint(p.clone().add(half))
  }
  if (motionEnvelope && scene.family === 'pendulum') {
    const a = scene.objects.find((o) => o.kind === 'anchor')!
    const reach = scene.connections.reduce((n, c) => n + ('length' in c ? c.length : 0), 0)
    box.expandByPoint(
      new THREE.Vector3(
        a.position[0] - reach * 0.78,
        a.position[1] - reach - 0.12,
        a.position[2] - 0.15
      )
    )
    box.expandByPoint(
      new THREE.Vector3(a.position[0] + reach * 0.78, a.position[1] + 0.15, a.position[2] + 0.15)
    )
  }
  if (motionEnvelope && scene.family === 'spring') {
    const c = scene.connections.find((c) => c.kind === 'spring')!,
      a = scene.objects.find((o) => o.id === c.from)!,
      b = scene.objects.find((o) => o.id === c.to)!
    if (c.kind === 'spring' && b.kind === 'block') {
      const equilibrium = c.restLength + (b.mass * scene.gravity) / c.stiffness,
        amplitude = Math.abs(a.position[1] - b.position[1] - equilibrium)
      box.expandByPoint(
        new THREE.Vector3(
          a.position[0] - b.size[0] / 2,
          a.position[1] - equilibrium - amplitude - b.size[1] / 2,
          a.position[2] - b.size[2] / 2
        )
      )
    }
  }
  const center = box.getCenter(new THREE.Vector3()),
    size = box.getSize(new THREE.Vector3())
  return {
    center: center.toArray(),
    min: box.min.toArray(),
    max: box.max.toArray(),
    size: size.toArray(),
    radius: Math.max(size.length() / 2, 0.35),
  }
}
