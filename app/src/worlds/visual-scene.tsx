import { useEffect, useLayoutEffect, useMemo, useRef, type ComponentRef } from 'react'
import * as THREE from 'three'
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import type { WorldScene } from './contracts'
import type { PendulumRuntime } from './physics'
import {
  MUSEUM_PALETTE,
  createMuseumEnvironmentMap,
  normalizeCeramicColor,
} from './visual-materials'

export type PendulumSnapshot = ReturnType<PendulumRuntime['snapshot']>
type SceneObject = WorldScene['objects'][number]
type AnchorObject = Extract<SceneObject, { kind: 'anchor' }>
type BobObject = Extract<SceneObject, { kind: 'bob' }>
type SceneConnection = WorldScene['connections'][number]

const MAX_TRAIL_POINTS = 150
const TRAIL_MIN_STEP_SQ = 0.012 * 0.012
const MATERIALIZE_DURATION = 0.45
const UP_AXIS = new THREE.Vector3(0, 1, 0)

interface TrailBufferEntry {
  line: THREE.Line
  geometry: THREE.BufferGeometry
  material: THREE.LineBasicMaterial
  positions: Float32Array
  colors: Float32Array
  points: Array<[number, number, number]>
  baseColor: THREE.Color
  bgColor: THREE.Color
}

interface DragState {
  bobId: string
  pointerId: number
  plane: THREE.Plane
  offsetX: number
  offsetY: number
  z: number
}

interface PendulumStageProps {
  runtime: PendulumRuntime
  scene: WorldScene
  selectedBobId: string | null
  onSelectBob: (id: string) => void
  showTrails: boolean
  resetCounter: number
  cameraResetCounter: number
  onFrameSnapshot: (snapshot: PendulumSnapshot) => void
  onCanvasReady?: () => void
}

function computeStageGeometry(scene: WorldScene) {
  const anchors: AnchorObject[] = []
  const bobs: BobObject[] = []
  const posById = new Map<string, [number, number, number]>()

  for (const obj of scene.objects) {
    posById.set(obj.id, obj.position)
    if (obj.kind === 'anchor') {
      anchors.push(obj)
    } else if (obj.kind === 'bob') {
      bobs.push(obj)
    }
  }

  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxAnchorY = Number.NEGATIVE_INFINITY
  let minReachY = Number.POSITIVE_INFINITY
  let avgZ = 0
  let zCount = 0

  for (const a of anchors) {
    minX = Math.min(minX, a.position[0])
    maxX = Math.max(maxX, a.position[0])
    maxAnchorY = Math.max(maxAnchorY, a.position[1])
    minReachY = Math.min(minReachY, a.position[1])
    avgZ += a.position[2]
    zCount += 1
  }

  // Estimate lowest pendulum reach from anchor heights and connection lengths
  const maxTotalLength = scene.connections.reduce((sum, c) => sum + Math.max(0, c.length), 0)
  for (const b of bobs) {
    minX = Math.min(minX, b.position[0] - b.radius)
    maxX = Math.max(maxX, b.position[0] + b.radius)
    minReachY = Math.min(minReachY, b.position[1] - b.radius)
    avgZ += b.position[2]
    zCount += 1
  }

  if (anchors.length > 0) {
    minReachY = Math.min(minReachY, maxAnchorY - Math.max(1.2, maxTotalLength) - 0.25)
  }

  if (!Number.isFinite(minX)) minX = -1.2
  if (!Number.isFinite(maxX)) maxX = 1.2
  if (!Number.isFinite(maxAnchorY)) maxAnchorY = 2.0
  if (!Number.isFinite(minReachY)) minReachY = -0.6

  const centerX = (minX + maxX) * 0.5
  const spanHalf = Math.max(0.95, (maxX - minX) * 0.5 + 0.85)
  const frameMinX = centerX - spanHalf
  const frameMaxX = centerX + spanHalf
  const beamY = maxAnchorY + 0.18
  const floorY = Math.min(minReachY - 0.52, -0.75)
  const centerZ = zCount > 0 ? avgZ / zCount : 0
  const centerY = (beamY + floorY) * 0.5 + 0.15
  const apparatusHeight = Math.max(2.2, beamY - floorY)

  return {
    anchors,
    bobs,
    posById,
    centerX,
    centerY,
    centerZ,
    frameMinX,
    frameMaxX,
    beamY,
    floorY,
    apparatusHeight,
  }
}

export function PendulumStage({
  runtime,
  scene,
  selectedBobId,
  onSelectBob,
  showTrails,
  resetCounter,
  cameraResetCounter,
  onFrameSnapshot,
  onCanvasReady,
}: PendulumStageProps) {
  const { camera, gl, scene: threeScene } = useThree()
  const orbitRef = useRef<ComponentRef<typeof OrbitControls> | null>(null)
  const fitGoal = useRef<{ position: THREE.Vector3; target: THREE.Vector3 } | null>(null)
  const previousReach = useRef(scene.connections.reduce((sum, link) => sum + link.length, 0))

  // Refs driven at 60fps in useFrame without touching React state
  const anchorGroupRefs = useRef<Map<string, THREE.Group>>(new Map())
  const bobGroupRefs = useRef<Map<string, THREE.Group>>(new Map())
  const bobMatRefs = useRef<Map<string, THREE.MeshPhysicalMaterial>>(new Map())
  const bobHaloRefs = useRef<Map<string, THREE.Mesh>>(new Map())
  const connGroupRefs = useRef<Map<string, THREE.Group>>(new Map())
  const trailEntriesRef = useRef<Map<string, TrailBufferEntry>>(new Map())

  // Track newly added bobs for scale/opacity materialization
  const bobSpawnProgressRef = useRef<Map<string, number>>(new Map())
  const hasInitializedBobsRef = useRef(false)
  const lastSceneIdRef = useRef<string>(scene.id)

  // Dragging state & reusable math objects (zero allocations during move/frame)
  const dragRef = useRef<DragState | null>(null)
  const raycasterRef = useRef(new THREE.Raycaster())
  const ndcRef = useRef(new THREE.Vector2())
  const intersectPointRef = useRef(new THREE.Vector3())
  const dirVecRef = useRef(new THREE.Vector3())

  // Latest props in refs for imperative handlers & useFrame
  const onFrameSnapshotRef = useRef(onFrameSnapshot)
  onFrameSnapshotRef.current = onFrameSnapshot
  const selectedBobIdRef = useRef(selectedBobId)
  selectedBobIdRef.current = selectedBobId
  const showTrailsRef = useRef(showTrails)
  showTrailsRef.current = showTrails

  const stage = useMemo(() => computeStageGeometry(scene), [scene])

  // Notify parent that WebGL canvas is ready
  useEffect(() => {
    onCanvasReady?.()
  }, [onCanvasReady])

  // Procedural museum gallery environment reflections (no network HDRI)
  useEffect(() => {
    const environment = createMuseumEnvironmentMap(gl)
    if (environment) {
      threeScene.environment = environment.texture
    }
    return () => {
      if (threeScene.environment === environment?.texture) {
        threeScene.environment = null
      }
      environment?.dispose()
    }
  }, [gl, threeScene])

  // Camera framing on first mount or explicit View Reset
  useEffect(() => {
    fitGoal.current = null
    previousReach.current = scene.connections.reduce((sum, link) => sum + link.length, 0)
    const distance = Math.max(4.4, stage.apparatusHeight * 1.48)
    camera.position.set(
      stage.centerX + distance * 0.14,
      stage.centerY + distance * 0.14,
      stage.centerZ + distance
    )
    if (orbitRef.current) {
      orbitRef.current.target.set(stage.centerX, stage.centerY, stage.centerZ)
      orbitRef.current.update()
    } else {
      camera.lookAt(stage.centerX, stage.centerY, stage.centerZ)
    }
    // Only re-frame automatically when scene.id changes or user clicks Reset View
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene.id, cameraResetCounter])

  useEffect(() => {
    const reach = scene.connections.reduce((sum, link) => sum + link.length, 0)
    if (reach > previousReach.current + .02 && orbitRef.current) {
      const target = new THREE.Vector3(stage.centerX, stage.centerY, stage.centerZ)
      const direction = camera.position.clone().sub(orbitRef.current.target).normalize()
      const aspect = 'aspect' in camera ? Number(camera.aspect) : 1
      const distance = Math.max(camera.position.distanceTo(orbitRef.current.target), stage.apparatusHeight * 1.65, (stage.frameMaxX - stage.frameMinX) * 1.65 / Math.max(.5, aspect))
      fitGoal.current = { target, position: target.clone().addScaledVector(direction, distance) }
    }
    previousReach.current = reach
  }, [scene, stage, camera])

  // Track bob materialization progress across reconciliations before paint (no 1-frame flash)
  useLayoutEffect(() => {
    const currentIds = new Set(stage.bobs.map((b) => b.id))
    const map = bobSpawnProgressRef.current

    if (!hasInitializedBobsRef.current) {
      for (const id of currentIds) {
        map.set(id, 1)
      }
      hasInitializedBobsRef.current = true
    } else if (lastSceneIdRef.current !== scene.id) {
      map.clear()
      for (const id of currentIds) {
        map.set(id, 1)
      }
    } else {
      for (const existingId of Array.from(map.keys())) {
        if (!currentIds.has(existingId)) {
          map.delete(existingId)
        }
      }
      for (const id of currentIds) {
        if (!map.has(id)) {
          map.set(id, 0)
          const group = bobGroupRefs.current.get(id)
          if (group) group.scale.setScalar(0.25)
          const mat = bobMatRefs.current.get(id)
          if (mat) {
            mat.opacity = 0
            mat.transparent = true
            mat.needsUpdate = true
          }
        }
      }
    }
    lastSceneIdRef.current = scene.id
  }, [scene.id, stage.bobs])

  // Clear trails on reset or scene switch
  useEffect(() => {
    for (const entry of trailEntriesRef.current.values()) {
      entry.points.length = 0
      entry.geometry.setDrawRange(0, 0)
    }
  }, [resetCounter, scene.id])

  // Create/update trail entries per bob and dispose removed ones
  const trailEntries = useMemo(() => {
    const nextMap = new Map<string, TrailBufferEntry>()
    const bgColor = new THREE.Color(MUSEUM_PALETTE.ivoryBackdrop)

    stage.bobs.forEach((bob, idx) => {
      const hex = normalizeCeramicColor(bob.color, idx)
      const existing = trailEntriesRef.current.get(bob.id)
      if (existing) {
        existing.baseColor.set(hex)
        nextMap.set(bob.id, existing)
        return
      }

      const positions = new Float32Array(MAX_TRAIL_POINTS * 3)
      const colors = new Float32Array(MAX_TRAIL_POINTS * 3)
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      geometry.setDrawRange(0, 0)

      const material = new THREE.LineBasicMaterial({
        vertexColors: true,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
      })

      const line = new THREE.Line(geometry, material)
      line.frustumCulled = false
      line.renderOrder = 1

      nextMap.set(bob.id, {
        line,
        geometry,
        material,
        positions,
        colors,
        points: [],
        baseColor: new THREE.Color(hex),
        bgColor: bgColor.clone(),
      })
    })

    for (const [id, entry] of trailEntriesRef.current.entries()) {
      if (!nextMap.has(id)) {
        entry.geometry.dispose()
        entry.material.dispose()
      }
    }

    trailEntriesRef.current = nextMap
    return Array.from(nextMap.entries())
  }, [stage.bobs])

  // Dispose all trail geometries/materials on unmount
  useEffect(() => {
    return () => {
      for (const entry of trailEntriesRef.current.values()) {
        entry.geometry.dispose()
        entry.material.dispose()
      }
      trailEntriesRef.current.clear()
    }
  }, [])

  // Robust pointer capture / move / release / cancel on world XY plane
  useEffect(() => {
    const dom = gl.domElement

    const updateFromClient = (clientX: number, clientY: number) => {
      const drag = dragRef.current
      if (!drag) return
      const rect = dom.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return

      const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1
      const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1
      ndcRef.current.set(ndcX, ndcY)
      raycasterRef.current.setFromCamera(ndcRef.current, camera)

      if (raycasterRef.current.ray.intersectPlane(drag.plane, intersectPointRef.current)) {
        const hit = intersectPointRef.current
        const clampedX = Math.max(-24, Math.min(24, hit.x + drag.offsetX))
        const clampedY = Math.max(-24, Math.min(24, hit.y + drag.offsetY))
        runtime.dragBob(drag.bobId, [clampedX, clampedY, drag.z])
      }
    }

    const handlePointerMove = (ev: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || ev.pointerId !== drag.pointerId) return
      ev.preventDefault()
      updateFromClient(ev.clientX, ev.clientY)
    }

    const finishDrag = (ev?: PointerEvent) => {
      const drag = dragRef.current
      if (!drag) return
      if (ev && ev.pointerId !== undefined && ev.pointerId !== drag.pointerId) {
        return
      }
      dragRef.current = null
      try {
        if (dom.hasPointerCapture?.(drag.pointerId)) {
          dom.releasePointerCapture(drag.pointerId)
        }
      } catch {
        // Ignore if pointer capture already ended
      }
      runtime.releaseBob(drag.bobId)
      document.body.style.cursor = 'auto'
      if (orbitRef.current) {
        orbitRef.current.enabled = true
      }
    }

    const handleBlur = () => finishDrag()

    dom.addEventListener('pointermove', handlePointerMove, { passive: false })
    dom.addEventListener('pointerup', finishDrag)
    dom.addEventListener('pointercancel', finishDrag)
    dom.addEventListener('lostpointercapture', finishDrag)
    window.addEventListener('pointerup', finishDrag)
    window.addEventListener('pointercancel', finishDrag)
    window.addEventListener('blur', handleBlur)

    return () => {
      dom.removeEventListener('pointermove', handlePointerMove)
      dom.removeEventListener('pointerup', finishDrag)
      dom.removeEventListener('pointercancel', finishDrag)
      dom.removeEventListener('lostpointercapture', finishDrag)
      window.removeEventListener('pointerup', finishDrag)
      window.removeEventListener('pointercancel', finishDrag)
      window.removeEventListener('blur', handleBlur)
      finishDrag()
    }
  }, [camera, gl, runtime])

  const handleBobPointerDown = (bob: BobObject, e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation()
    onSelectBob(bob.id)

    const snap = runtime.snapshot()
    const currentPos = snap.positions[bob.id] ?? bob.position
    const bobZ = currentPos[2]
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -bobZ)

    const rect = gl.domElement.getBoundingClientRect()
    let offsetX = 0
    let offsetY = 0
    if (rect.width > 0 && rect.height > 0) {
      const ndcX = ((e.nativeEvent.clientX - rect.left) / rect.width) * 2 - 1
      const ndcY = -((e.nativeEvent.clientY - rect.top) / rect.height) * 2 + 1
      ndcRef.current.set(ndcX, ndcY)
      raycasterRef.current.setFromCamera(ndcRef.current, camera)
      if (raycasterRef.current.ray.intersectPlane(plane, intersectPointRef.current)) {
        offsetX = currentPos[0] - intersectPointRef.current.x
        offsetY = currentPos[1] - intersectPointRef.current.y
      }
    }

    if (orbitRef.current) {
      orbitRef.current.enabled = false
    }

    const pointerId = e.nativeEvent.pointerId
    dragRef.current = {
      bobId: bob.id,
      pointerId,
      plane,
      offsetX,
      offsetY,
      z: bobZ,
    }

    try {
      gl.domElement.setPointerCapture?.(pointerId)
    } catch {
      // Synthetic pointer events may not support capture
    }

    document.body.style.cursor = 'grabbing'
    runtime.dragBob(bob.id, [currentPos[0], currentPos[1], bobZ])
  }

  // Advance physics & update all 3D transforms, materializations, and trails via refs
  useFrame((_, rawDelta) => {
    const dt = Math.min(Math.max(rawDelta, 0), 0.05)
    if (fitGoal.current && orbitRef.current && !dragRef.current) {
      const goal = fitGoal.current
      const alpha = 1 - Math.exp(-dt * 7)
      camera.position.lerp(goal.position, alpha)
      orbitRef.current.target.lerp(goal.target, alpha)
      orbitRef.current.update()
      if (camera.position.distanceToSquared(goal.position) < .0001) fitGoal.current = null
    }
    runtime.step(dt)
    const snap = runtime.snapshot()
    const activeScene = runtime.scene

    // Build position lookup (snapshot positions take priority, fallback to scene object)
    const livePos = new Map<string, [number, number, number]>()
    for (const obj of activeScene.objects) {
      livePos.set(obj.id, snap.positions[obj.id] ?? obj.position)
    }

    // Update anchors & bobs
    for (const obj of activeScene.objects) {
      if (obj.kind === 'anchor') {
        const pos = livePos.get(obj.id) ?? obj.position
        const aGroup = anchorGroupRefs.current.get(obj.id)
        if (aGroup) {
          aGroup.position.set(pos[0], pos[1], pos[2])
        }
        continue
      }
      if (obj.kind !== 'bob') continue
      const pos = livePos.get(obj.id) ?? obj.position
      const group = bobGroupRefs.current.get(obj.id)
      if (group) {
        group.position.set(pos[0], pos[1], pos[2])

        // Materialization scale & opacity animation while physics remains accurate
        let p = bobSpawnProgressRef.current.get(obj.id) ?? 1
        if (p < 1) {
          p = Math.min(1, p + dt / MATERIALIZE_DURATION)
          bobSpawnProgressRef.current.set(obj.id, p)
        }
        const eased = p >= 1 ? 1 : 1 - Math.pow(1 - p, 3)
        group.scale.setScalar(0.25 + 0.75 * eased)

        const mat = bobMatRefs.current.get(obj.id)
        if (mat) {
          mat.opacity = eased
          const shouldBeTransparent = p < 1
          if (mat.transparent !== shouldBeTransparent) {
            mat.transparent = shouldBeTransparent
            mat.needsUpdate = true
          }
        }
      }

      const halo = bobHaloRefs.current.get(obj.id)
      if (halo) {
        const isDragging = dragRef.current?.bobId === obj.id
        const isSelected = selectedBobIdRef.current === obj.id
        halo.visible = isDragging || isSelected
      }

      // Path trail update
      const trail = trailEntriesRef.current.get(obj.id)
      if (trail) {
        trail.line.visible = showTrailsRef.current
        if (showTrailsRef.current) {
          const pts = trail.points
          const last = pts.length > 0 ? pts[pts.length - 1] : null
          const distSq = last
            ? (pos[0] - last[0]) ** 2 + (pos[1] - last[1]) ** 2 + (pos[2] - last[2]) ** 2
            : Infinity

          if (distSq > TRAIL_MIN_STEP_SQ) {
            // If huge discontinuity (e.g. reset), start fresh
            if (last && distSq > 1.8) {
              pts.length = 0
            }
            pts.push([pos[0], pos[1], pos[2]])
            if (pts.length > MAX_TRAIL_POINTS) {
              pts.shift()
            }

            const count = pts.length
            const posAttr = trail.geometry.getAttribute('position') as THREE.BufferAttribute
            const colAttr = trail.geometry.getAttribute('color') as THREE.BufferAttribute
            for (let i = 0; i < count; i++) {
              const pt = pts[i]
              const i3 = i * 3
              trail.positions[i3] = pt[0]
              trail.positions[i3 + 1] = pt[1]
              trail.positions[i3 + 2] = pt[2]

              const t = count <= 1 ? 1 : i / (count - 1)
              const fade = t * t
              trail.colors[i3] = THREE.MathUtils.lerp(trail.bgColor.r, trail.baseColor.r, fade)
              trail.colors[i3 + 1] = THREE.MathUtils.lerp(trail.bgColor.g, trail.baseColor.g, fade)
              trail.colors[i3 + 2] = THREE.MathUtils.lerp(trail.bgColor.b, trail.baseColor.b, fade)
            }
            trail.geometry.setDrawRange(0, count)
            posAttr.needsUpdate = true
            colAttr.needsUpdate = true
          }
        }
      }
    }

    // Update connections (rods & ropes)
    for (const conn of activeScene.connections) {
      const fromPos = livePos.get(conn.from)
      const toPos = livePos.get(conn.to)
      const group = connGroupRefs.current.get(conn.id)
      if (!group) continue

      if (!fromPos || !toPos) {
        group.visible = false
        continue
      }

      const dx = toPos[0] - fromPos[0]
      const dy = toPos[1] - fromPos[1]
      const dz = toPos[2] - fromPos[2]
      const len = Math.hypot(dx, dy, dz)

      if (len < 1e-4) {
        group.visible = false
        continue
      }

      group.visible = true
      group.position.set(
        (fromPos[0] + toPos[0]) * 0.5,
        (fromPos[1] + toPos[1]) * 0.5,
        (fromPos[2] + toPos[2]) * 0.5
      )
      dirVecRef.current.set(dx / len, dy / len, dz / len)
      group.quaternion.setFromUnitVectors(UP_AXIS, dirVecRef.current)
      const progress = bobSpawnProgressRef.current.get(conn.to) ?? 1
      const grown = 1 - Math.pow(1 - progress, 3)
      group.scale.set(1, len * Math.max(0.01, grown), 1)
      // Extend a new link from its supporting joint; never animate the solver constraint.
      if (progress < 1) {
        group.position.set(fromPos[0] + dx * grown * .5, fromPos[1] + dy * grown * .5, fromPos[2] + dz * grown * .5)
      }
    }

    onFrameSnapshotRef.current(snap)
  })

  const beamWidth = stage.frameMaxX - stage.frameMinX
  const pillarHeight = Math.max(0.4, stage.beamY - stage.floorY)
  const pillarCenterY = (stage.beamY + stage.floorY) * 0.5

  return (
    <>
      <color attach="background" args={[MUSEUM_PALETTE.ivoryBackdrop]} />
      <fog attach="fog" args={[MUSEUM_PALETTE.ivoryBackdrop, 11, 28]} />

      {/* Museum gallery lighting */}
      <hemisphereLight args={['#fffaf0', '#d8cebe', 0.85]} />
      <directionalLight
        position={[3.6, 6.4, 4.4]}
        intensity={1.55}
        color="#fff8ec"
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={0.5}
        shadow-camera-far={22}
        shadow-camera-left={-4.8}
        shadow-camera-right={4.8}
        shadow-camera-top={4.8}
        shadow-camera-bottom={-4.8}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />
      <directionalLight position={[-4.5, 2.8, -2.5]} intensity={0.45} color="#dce9ec" />

      <OrbitControls
        ref={orbitRef}
        makeDefault
        onStart={() => { fitGoal.current = null }}
        enableDamping
        dampingFactor={0.08}
        enablePan={false}
        minDistance={2.2}
        maxDistance={40}
        minPolarAngle={0.25}
        maxPolarAngle={Math.PI * 0.62}
      />

      {/* Grounded limestone gallery floor & walnut/stone exhibit plinth */}
      <group>
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[stage.centerX, stage.floorY, stage.centerZ]}
          receiveShadow
        >
          <circleGeometry args={[18, 64]} />
          <meshStandardMaterial
            color={MUSEUM_PALETTE.limestoneFloor}
            roughness={0.94}
            metalness={0.0}
          />
        </mesh>

        {/* Museum exhibit plinth beneath the brass frame */}
        <mesh
          position={[stage.centerX, stage.floorY + 0.035, stage.centerZ]}
          receiveShadow
          castShadow
        >
          <boxGeometry args={[beamWidth + 0.72, 0.07, 1.05]} />
          <meshStandardMaterial
            color={MUSEUM_PALETTE.plinthStone}
            roughness={0.78}
            metalness={0.05}
          />
        </mesh>
        <mesh
          position={[stage.centerX, stage.floorY + 0.08, stage.centerZ]}
          receiveShadow
          castShadow
        >
          <boxGeometry args={[beamWidth + 0.54, 0.035, 0.88]} />
          <meshStandardMaterial
            color={MUSEUM_PALETTE.plinthWalnut}
            roughness={0.58}
            metalness={0.06}
          />
        </mesh>
      </group>

      {/* Burnished brass museum frame */}
      <group>
        {/* Top horizontal brass gantry beam */}
        <mesh
          position={[stage.centerX, stage.beamY, stage.centerZ]}
          rotation={[0, 0, Math.PI / 2]}
          castShadow
        >
          <cylinderGeometry args={[0.036, 0.036, beamWidth + 0.16, 20]} />
          <meshStandardMaterial
            color={MUSEUM_PALETTE.brassMid}
            metalness={0.88}
            roughness={0.24}
          />
        </mesh>

        {/* Left & right vertical brass pillars + corner finials + base collars */}
        {[stage.frameMinX, stage.frameMaxX].map((px, i) => (
          <group key={`pillar-${i}`} position={[px, 0, stage.centerZ]}>
            <mesh position={[0, pillarCenterY, 0]} castShadow>
              <cylinderGeometry args={[0.032, 0.036, pillarHeight, 20]} />
              <meshStandardMaterial
                color={MUSEUM_PALETTE.brassMid}
                metalness={0.88}
                roughness={0.26}
              />
            </mesh>
            {/* Top corner joint sphere */}
            <mesh position={[0, stage.beamY, 0]} castShadow>
              <sphereGeometry args={[0.052, 20, 16]} />
              <meshStandardMaterial
                color={MUSEUM_PALETTE.brassBright}
                metalness={0.9}
                roughness={0.2}
              />
            </mesh>
            {/* Base brass foot collar */}
            <mesh position={[0, stage.floorY + 0.115, 0]} castShadow receiveShadow>
              <cylinderGeometry args={[0.065, 0.08, 0.045, 24]} />
              <meshStandardMaterial
                color={MUSEUM_PALETTE.brassDark}
                metalness={0.85}
                roughness={0.3}
              />
            </mesh>
          </group>
        ))}

        {/* Anchors: vertical drop stems from gantry + machined brass pivot gimbals + faint degree arc */}
        {stage.anchors.map((anchor, idx) => {
          const [ax, ay, az] = anchor.position
          const dropLen = Math.max(0.04, stage.beamY - ay)
          const dropY = dropLen * 0.5
          return (
            <group
              key={anchor.id}
              position={[ax, ay, az]}
              ref={(el) => {
                if (el) anchorGroupRefs.current.set(anchor.id, el)
                else anchorGroupRefs.current.delete(anchor.id)
              }}
            >
              {/* Stem from gantry beam to anchor pivot */}
              <mesh position={[0, dropY, 0]} castShadow>
                <cylinderGeometry args={[0.018, 0.018, dropLen, 14]} />
                <meshStandardMaterial
                  color={MUSEUM_PALETTE.brassDark}
                  metalness={0.85}
                  roughness={0.28}
                />
              </mesh>
              {/* Gantry clamp collar */}
              <mesh position={[0, dropLen, 0]}>
                <cylinderGeometry args={[0.048, 0.048, 0.065, 20]} />
                <meshStandardMaterial
                  color={MUSEUM_PALETTE.brassBright}
                  metalness={0.9}
                  roughness={0.22}
                />
              </mesh>
              {/* Pivot gimbal housing */}
              <mesh rotation={[Math.PI / 2, 0, 0]} castShadow>
                <cylinderGeometry args={[0.056, 0.056, 0.075, 24]} />
                <meshStandardMaterial
                  color={MUSEUM_PALETTE.brassBright}
                  metalness={0.9}
                  roughness={0.2}
                />
              </mesh>
              <mesh rotation={[Math.PI / 2, 0, 0]}>
                <cylinderGeometry args={[0.024, 0.024, 0.095, 16]} />
                <meshStandardMaterial
                  color={MUSEUM_PALETTE.ink}
                  metalness={0.5}
                  roughness={0.4}
                />
              </mesh>
              {/* Discreet museum protractor arc behind primary anchor */}
              {idx < 2 && (
                <group position={[0, 0, -0.045]}>
                  <mesh rotation={[0, 0, -Math.PI * 0.85]}>
                    <ringGeometry args={[0.34, 0.355, 48, 1, 0, Math.PI * 0.7]} />
                    <meshBasicMaterial
                      color={MUSEUM_PALETTE.brassDark}
                      transparent
                      opacity={0.32}
                      side={THREE.DoubleSide}
                    />
                  </mesh>
                  {/* Vertical equilibrium plumb line reference */}
                  <mesh position={[0, -0.22, 0]}>
                    <planeGeometry args={[0.006, 0.44]} />
                    <meshBasicMaterial
                      color={MUSEUM_PALETTE.brassDark}
                      transparent
                      opacity={0.22}
                      side={THREE.DoubleSide}
                    />
                  </mesh>
                </group>
              )}
            </group>
          )
        })}
      </group>

      {/* Connections: rigid rods and braided ropes (poses driven by useFrame refs) */}
      {scene.connections.map((conn: SceneConnection) => {
        const isRope = conn.kind === 'rope'
        const radius = isRope ? 0.011 : 0.016
        return (
          <group
            key={conn.id}
            ref={(el) => {
              if (el) connGroupRefs.current.set(conn.id, el)
              else connGroupRefs.current.delete(conn.id)
            }}
          >
            <mesh castShadow>
              <cylinderGeometry args={[radius, radius, 1, 14]} />
              <meshStandardMaterial
                color={isRope ? MUSEUM_PALETTE.ropeLinen : MUSEUM_PALETTE.rodBronze}
                metalness={isRope ? 0.05 : 0.78}
                roughness={isRope ? 0.85 : 0.32}
              />
            </mesh>
          </group>
        )
      })}

      {/* Path trails (geometry buffers updated in-place in useFrame) */}
      {trailEntries.map(([id, entry]) => (
        <primitive key={`trail-${id}`} object={entry.line} />
      ))}

      {/* Polished ceramic bobs (poses & materialization driven by useFrame refs) */}
      {stage.bobs.map((bob, idx) => {
        const ceramicHex = normalizeCeramicColor(bob.color, idx)
        const hitRadius = Math.max(bob.radius * 1.65, 0.28)
        return (
          <group
            key={bob.id}
            name={`world-bob-${bob.id}`}
            position={bob.position}
            ref={(el) => {
              if (el) bobGroupRefs.current.set(bob.id, el)
              else bobGroupRefs.current.delete(bob.id)
            }}
          >
            {/* Glazed ceramic sphere */}
            <mesh castShadow receiveShadow>
              <sphereGeometry args={[bob.radius, 36, 28]} />
              <meshPhysicalMaterial
                ref={(mat) => {
                  if (mat) bobMatRefs.current.set(bob.id, mat)
                  else bobMatRefs.current.delete(bob.id)
                }}
                color={ceramicHex}
                roughness={0.18}
                metalness={0.04}
                clearcoat={0.75}
                clearcoatRoughness={0.1}
                reflectivity={0.85}
                envMapIntensity={0.65}
              />
            </mesh>

            {/* Brass top mounting collar on bob */}
            <mesh position={[0, bob.radius * 0.96, 0]} castShadow>
              <cylinderGeometry
                args={[bob.radius * 0.16, bob.radius * 0.22, bob.radius * 0.18, 18]}
              />
              <meshStandardMaterial
                color={MUSEUM_PALETTE.brassBright}
                metalness={0.9}
                roughness={0.22}
              />
            </mesh>

            {/* Subtle museum selection / drag halo (finite, zero neon) */}
            <mesh
              ref={(el) => {
                if (el) bobHaloRefs.current.set(bob.id, el)
                else bobHaloRefs.current.delete(bob.id)
              }}
              visible={false}
            >
              <torusGeometry args={[bob.radius * 1.24, 0.011, 12, 48]} />
              <meshBasicMaterial
                color={MUSEUM_PALETTE.brassBright}
                transparent
                opacity={0.78}
              />
            </mesh>

            {/* Generous touch / Apple Pencil hit-target */}
            <mesh
              onPointerDown={(e) => handleBobPointerDown(bob, e)}
              onPointerOver={(e) => {
                e.stopPropagation()
                document.body.style.cursor = 'grab'
              }}
              onPointerOut={() => {
                if (!dragRef.current) {
                  document.body.style.cursor = 'auto'
                }
              }}
            >
              <sphereGeometry args={[hitRadius, 14, 12]} />
              <meshBasicMaterial transparent opacity={0} depthWrite={false} />
            </mesh>
          </group>
        )
      })}
    </>
  )
}
