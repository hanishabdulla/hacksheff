import { PendulumRuntime } from '../worlds/physics'
import { labSharingEnabled, recordRunEnd, recordRunStart, recordSample, subscribeLab } from '../telemetry/outbox'
import type {
  GearObject,
  ParameterValue,
  SceneInput,
  ScientificScene,
  SimulationRuntime,
  SimulationSnapshot,
  Vector3,
} from './contracts'
import {
  applyParameter,
  mergeUserParameters,
  parameterBindingKey,
  readParameterValue,
} from './parameters'
import { normalizeScene, toLegacyPendulum } from './validation'

const clone = <T>(v: T): T => structuredClone(v)
const TAU = Math.PI * 2
const wrap = (v: number) => Math.atan2(Math.sin(v), Math.cos(v))
const different = (a: ParameterValue, b: ParameterValue) =>
  typeof a === 'number' && typeof b === 'number'
    ? Math.abs(a - b) > 1e-8 * Math.max(1, Math.abs(a))
    : a !== b
abstract class RuntimeBase implements SimulationRuntime {
  protected definition: ScientificScene
  protected source: ScientificScene
  protected overrides: Record<string, ParameterValue> = {}
  protected paused = false
  protected speed = 1
  constructor(scene: SceneInput) {
    this.definition = normalizeScene(scene)
    this.source = clone(this.definition)
  }
  get scene() {
    return this.definition
  }
  protected accept(scene: SceneInput) {
    const incoming = normalizeScene(scene)
    if (incoming.family !== this.definition.family)
      throw new Error('A simulation family cannot change inside an existing runtime')
    const same = incoming.id === this.definition.id
    const merged = same
      ? normalizeScene(mergeUserParameters(incoming, this.source, this.overrides))
      : incoming
    this.overrides = {}
    if (same)
      for (const p of merged.parameters) {
        const base = incoming.parameters.find(
          (q) => parameterBindingKey(q) === parameterBindingKey(p)
        )
        if (base && different(readParameterValue(merged, p), readParameterValue(incoming, base)))
          this.overrides[p.id] = readParameterValue(merged, p)
      }
    this.source = clone(incoming)
    this.definition = merged
    return same
  }
  setPaused(paused: boolean) {
    this.paused = paused
  }
  setSpeed(speed: number) {
    if (!Number.isFinite(speed) || speed < 0 || speed > 8)
      throw new Error('Playback speed must be between 0 and 8')
    this.speed = speed
  }
  protected change(id: string, value: ParameterValue) {
    const p = this.definition.parameters.find((p) => p.id === id)
    if (!p) throw new Error('Unknown simulation parameter')
    const next = normalizeScene(applyParameter(this.definition, p, value))
    delete this.overrides[id]
    this.overrides[id] = value
    this.definition = next
    return p
  }
  protected values(
    raw: Record<string, number>,
    perObject: Record<string, Record<string, number>> = {}
  ) {
    const values: Record<string, number> = {}
    for (const m of this.definition.measurements) {
      const n =
        m.targetId && perObject[m.targetId] ? perObject[m.targetId][m.property] : raw[m.property]
      if (Number.isFinite(n)) values[m.id] = n
    }
    return values
  }
  abstract step(dt: number): void
  abstract snapshot(): SimulationSnapshot
  abstract reset(): void
  abstract reconcile(scene: SceneInput): void
  abstract setParameter(id: string, value: ParameterValue): ScientificScene
  abstract dragObject(id: string, position: Vector3): void
  abstract releaseObject(id: string): void
}
export class PendulumSimulationRuntime extends RuntimeBase {
  private solver: PendulumRuntime
  private labRun: ReturnType<typeof recordRunStart> = null
  private labStart = 0

  private endLabRun() {
    if (this.labRun) recordRunEnd(this.labRun)
    this.labRun = null
  }

  observeLab() {
    const configure = () => {
      const enabled = labSharingEnabled()
      if (!enabled) {
        this.labRun = null
        this.solver.onSample = undefined
      } else if (!this.solver.onSample) {
        this.solver.onSample = snapshot => {
          const { gravity, objects, connections } = this.solver.scene
          const first = connections.find(link => objects.find(obj => obj.id === link.from)?.kind === 'anchor')!
          const second = connections.find(link => link.from === first.to)
          const bob = objects.find(obj => obj.id === first.to)
          if (bob?.kind !== 'bob') return
          const theta1 = snapshot.angles[first.to]
          if (!this.labRun) {
            this.labStart = snapshot.time
            // For a resumed single pendulum, use the equivalent release angle.
            // A trial opened mid-swing should not enter the small-angle fit just for passing vertical.
            const energyScale = bob.mass * gravity * first.length
            const releaseAngle = !second && energyScale > 0
              ? Math.acos(Math.max(-1, Math.min(1, 1 - snapshot.totalEnergy / energyScale)))
              : Math.abs(theta1)
            this.labRun = recordRunStart({
              model: second ? 'pendulum2' : 'pendulum1', gravity,
              length_m: first.length, length2_m: second?.length, mass_kg: bob.mass,
              initial_angle_deg: releaseAngle * 180 / Math.PI,
            })
          }
          if (this.labRun) recordSample(this.labRun, {
            t_sim: snapshot.time - this.labStart, theta1, omega1: snapshot.velocities[first.to],
            theta2: second && snapshot.angles[second.to],
            omega2: second && snapshot.velocities[second.to],
            energy: snapshot.totalEnergy,
          })
        }
      }
    }
    configure()
    const unsubscribe = subscribeLab(configure)
    return () => {
      unsubscribe()
      this.solver.onSample = undefined
      this.endLabRun()
    }
  }
  constructor(scene: SceneInput) {
    super(scene)
    if (this.definition.family !== 'pendulum') throw new Error('Expected a pendulum')
    this.solver = new PendulumRuntime(toLegacyPendulum(this.definition))
  }
  step(dt: number) {
    this.solver.step(dt)
  }
  reset() {
    this.endLabRun()
    this.solver.reset()
  }
  setPaused(paused: boolean) {
    super.setPaused(paused)
    this.solver.setPaused(paused)
  }
  setSpeed(speed: number) {
    super.setSpeed(speed)
    this.solver.setSpeed(speed)
  }
  reconcile(scene: SceneInput) {
    const previous = this.solver.scene
    this.accept(scene)
    const next = toLegacyPendulum(this.definition)
    const physicalParameters = (definition: typeof previous) => JSON.stringify([
      definition.id, definition.gravity,
      definition.objects.map(object => [object.kind, object.id, object.kind === 'bob' ? object.mass : null]),
      definition.connections.map(link => [link.id, link.from, link.to, link.length]),
    ])
    if (this.labRun && physicalParameters(previous) !== physicalParameters(next))
      this.endLabRun()
    this.solver.reconcile(next)
  }
  setParameter(id: string, value: ParameterValue) {
    const p = this.change(id, value)
    this.endLabRun()
    this.solver.reconcile(toLegacyPendulum(this.definition))
    if (p.property === 'initialAngle') this.solver.reset()
    return this.scene
  }
  dragObject(id: string, position: Vector3) {
    this.endLabRun()
    this.solver.dragBob(id, position)
  }
  releaseObject(id: string) {
    this.solver.releaseBob(id)
  }
  snapshot(): SimulationSnapshot {
    const snap = this.solver.snapshot(),
      perObject: Record<string, Record<string, number>> = {}
    for (const [id, angle] of Object.entries(snap.angles))
      perObject[id] = { angle: (angle * 180) / Math.PI, angularVelocity: snap.velocities[id] }
    const first = this.definition.connections[0],
      period =
        this.definition.objects.length === 2 &&
        this.definition.gravity > 0 &&
        first &&
        (first.kind === 'rod' || first.kind === 'rope')
          ? TAU * Math.sqrt(first.length / this.definition.gravity)
          : NaN
    return {
      time: snap.time,
      positions: snap.positions,
      rotations: { ...snap.angles },
      angles: snap.angles,
      velocities: snap.velocities,
      measurements: this.values(
        {
          time: snap.time,
          kinetic: snap.kinetic,
          potential: snap.potential,
          totalEnergy: snap.totalEnergy,
          period,
        },
        perObject
      ),
    }
  }
}
interface GearTransform {
  driverId: string
  factor: number
  offset: number
}
export class GearSimulationRuntime extends RuntimeBase {
  private time = 0
  private driverAngles = new Map<string, number>()
  private transforms = new Map<string, GearTransform>()
  private held: { id: string; pointerAngle: number; angle: number } | null = null
  constructor(scene: SceneInput) {
    super(scene)
    if (this.definition.family !== 'gears') throw new Error('Expected gears')
    this.build()
  }
  private build(previous: Record<string, number> = {}) {
    const gears = this.definition.objects as GearObject[],
      old = this.driverAngles
    this.driverAngles = new Map()
    this.transforms = new Map()
    for (const driver of gears.filter((g) => g.driver)) {
      this.driverAngles.set(driver.id, old.get(driver.id) ?? previous[driver.id] ?? 0)
      this.transforms.set(driver.id, { driverId: driver.id, factor: 1, offset: 0 })
      const queue = [driver]
      while (queue.length) {
        const parent = queue.shift()!,
          t = this.transforms.get(parent.id)!
        for (const c of this.definition.connections) {
          if (c.kind !== 'mesh') continue
          const other = c.from === parent.id ? c.to : c.to === parent.id ? c.from : null
          if (!other || this.transforms.has(other)) continue
          const child = gears.find((g) => g.id === other)!,
            ratio = parent.teeth / child.teeth,
            phi = Math.atan2(
              child.position[1] - parent.position[1],
              child.position[0] - parent.position[0]
            )
          const offset = phi * (1 + ratio) + Math.PI - Math.PI / child.teeth
          this.transforms.set(child.id, {
            driverId: driver.id,
            factor: -ratio * t.factor,
            offset: -ratio * t.offset + offset,
          })
          queue.push(child)
        }
      }
    }
  }
  private rotations() {
    const values: Record<string, number> = {}
    for (const [id, t] of this.transforms)
      values[id] = t.factor * this.driverAngles.get(t.driverId)!
    return values
  }
  step(dt: number) {
    if (!Number.isFinite(dt) || dt <= 0 || this.paused || this.held || this.speed === 0) return
    const elapsed = Math.min(dt, 0.25) * this.speed
    this.time += elapsed
    for (const g of this.definition.objects) {
      if (g.kind === 'gear' && g.driver && g.driveEnabled !== false)
        this.driverAngles.set(g.id, this.driverAngles.get(g.id)! + ((g.rpm * TAU) / 60) * elapsed)
    }
  }
  reset() {
    this.time = 0
    this.held = null
    this.driverAngles.clear()
    this.build()
  }
  reconcile(scene: SceneInput) {
    const old = this.rotations(),
      same = this.accept(scene)
    if (!same) {
      this.driverAngles.clear()
      this.time = 0
    }
    this.held = null
    this.build(same ? old : {})
  }
  setParameter(id: string, value: ParameterValue) {
    const old = this.rotations()
    this.change(id, value)
    this.build(old)
    return this.scene
  }
  dragObject(id: string, position: Vector3) {
    const g = this.definition.objects.find(
        (g): g is GearObject => g.kind === 'gear' && g.id === id
      ),
      t = this.transforms.get(id)
    if (!g || !t || position.some((v) => !Number.isFinite(v))) return
    const a = Math.atan2(position[1] - g.position[1], position[0] - g.position[0])
    if (!this.held || this.held.id !== id) {
      this.held = { id, pointerAngle: a, angle: this.rotations()[id] }
      return
    }
    this.held.angle += wrap(a - this.held.pointerAngle)
    this.held.pointerAngle = a
    this.driverAngles.set(t.driverId, this.held.angle / t.factor)
  }
  releaseObject(id: string) {
    if (this.held?.id === id) this.held = null
  }
  snapshot(): SimulationSnapshot {
    const perObject: Record<string, Record<string, number>> = {}
    for (const g of this.definition.objects) {
      if (g.kind !== 'gear') continue
      const t = this.transforms.get(g.id)!,
        driver = this.definition.objects.find(
          (o): o is GearObject => o.kind === 'gear' && o.id === t.driverId
        )!,
        input = driver.driveEnabled === false ? 0 : driver.rpm
      perObject[g.id] = {
        rpm: input * t.factor,
        angularVelocity: (input * t.factor * TAU) / 60,
        ratio: 1 / t.factor,
      }
    }
    return {
      time: this.time,
      positions: Object.fromEntries(
        this.definition.objects.map((o) => [o.id, [...o.position] as Vector3])
      ),
      rotations: this.rotations(),
      measurements: this.values({ time: this.time }, perObject),
    }
  }
}
export class SpringSimulationRuntime extends RuntimeBase {
  private q = 0
  private v = 0
  private time = 0
  private remainder = 0
  private held: string | null = null
  constructor(scene: SceneInput) {
    super(scene)
    if (this.definition.family !== 'spring') throw new Error('Expected a spring')
    this.reset()
  }
  private parts() {
    const spring = this.definition.connections.find((c) => c.kind === 'spring')!
    if (spring.kind !== 'spring') throw new Error('Missing spring')
    const anchor = this.definition.objects.find((o) => o.id === spring.from)!,
      block = this.definition.objects.find((o) => o.id === spring.to)!
    if (block.kind !== 'block') throw new Error('Missing block')
    return { spring, anchor, block }
  }
  reset() {
    const { spring, anchor, block } = this.parts()
    this.q =
      anchor.position[1] -
      block.position[1] -
      spring.restLength -
      (block.mass * this.definition.gravity) / spring.stiffness
    this.v = 0
    this.time = 0
    this.remainder = 0
    this.held = null
  }
  step(dt: number) {
    if (!Number.isFinite(dt) || dt <= 0 || this.paused || this.held || this.speed === 0) return
    const { spring, block } = this.parts()
    const k = spring.stiffness / block.mass,
      c = spring.damping / block.mass,
      h = Math.min(1 / 240, 0.5 / (Math.sqrt(k) + c))
    this.remainder += Math.min(dt, 0.25) * this.speed
    const derivative = (q: number, v: number): [number, number] => [v, -k * q - c * v]
    while (this.remainder >= h) {
      const a = derivative(this.q, this.v),
        b = derivative(this.q + (a[0] * h) / 2, this.v + (a[1] * h) / 2),
        d = derivative(this.q + (b[0] * h) / 2, this.v + (b[1] * h) / 2),
        e = derivative(this.q + d[0] * h, this.v + d[1] * h)
      this.q += (h / 6) * (a[0] + 2 * b[0] + 2 * d[0] + e[0])
      this.v += (h / 6) * (a[1] + 2 * b[1] + 2 * d[1] + e[1])
      this.time += h
      this.remainder -= h
    }
  }
  reconcile(scene: SceneInput) {
    const old = this.parts(),
      same = this.accept(scene),
      next = this.parts()
    if (
      !same ||
      old.block.id !== next.block.id ||
      old.spring.id !== next.spring.id ||
      old.anchor.id !== next.anchor.id
    )
      this.reset()
  }
  setParameter(id: string, value: ParameterValue) {
    const p = this.change(id, value)
    if (p.property === 'initialDisplacement') this.reset()
    return this.scene
  }
  dragObject(id: string, position: Vector3) {
    const { spring, anchor, block } = this.parts()
    if (block.id !== id || position.some((v) => !Number.isFinite(v))) return
    const minLength = block.size[1] / 2 + 0.03,
      length = Math.max(minLength, Math.min(10, anchor.position[1] - position[1]))
    this.q = length - spring.restLength - (block.mass * this.definition.gravity) / spring.stiffness
    this.v = 0
    this.remainder = 0
    this.held = id
  }
  releaseObject(id: string) {
    if (this.held === id) this.held = null
  }
  snapshot(): SimulationSnapshot {
    const { spring, anchor, block } = this.parts(),
      length =
        spring.restLength + (block.mass * this.definition.gravity) / spring.stiffness + this.q,
      kinetic = 0.5 * block.mass * this.v * this.v,
      potential = 0.5 * spring.stiffness * this.q * this.q
    return {
      time: this.time,
      positions: {
        [anchor.id]: [...anchor.position],
        [block.id]: [anchor.position[0], anchor.position[1] - length, anchor.position[2]],
      },
      rotations: {},
      measurements: this.values(
        {
          time: this.time,
          kinetic,
          potential,
          totalEnergy: kinetic + potential,
          period: TAU * Math.sqrt(block.mass / spring.stiffness),
        },
        { [block.id]: { displacement: this.q, velocity: this.v } }
      ),
    }
  }
}
export const RUNTIME_REGISTRY = {
  pendulum: PendulumSimulationRuntime,
  gears: GearSimulationRuntime,
  spring: SpringSimulationRuntime,
} as const
export function createSimulationRuntime(input: SceneInput): SimulationRuntime {
  const scene = normalizeScene(input)
  return new RUNTIME_REGISTRY[scene.family](scene)
}
