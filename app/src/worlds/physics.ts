import type { WorldConnection, WorldObject, WorldScene } from './contracts'
import { validateGravity, validateScene } from './validation'

type Position = [number, number, number]
type Bob = Extract<WorldObject, { kind: 'bob' }>
type Link = { bob: Bob; connection: WorldConnection; initialAngle: number }
// Absolute angles from downward, followed by their angular velocities.
type State = [number, number, number, number]
const TICK = 1 / 240

function diffItems<T extends { id: string }>(before: T[], after: T[], sameWorld: boolean) {
  const old = new Map(before.map(item => [item.id, item]))
  const next = new Set(after.map(item => item.id))
  const retained = after.filter(item => sameWorld && old.has(item.id))
  return {
    added: after.filter(item => !sameWorld || !old.has(item.id)).map(item => item.id),
    removed: before.filter(item => !sameWorld || !next.has(item.id)).map(item => item.id),
    retained: retained.map(item => item.id),
    updated: retained.filter(item => JSON.stringify(item) !== JSON.stringify(old.get(item.id))).map(item => item.id),
  }
}

/** Groups stable IDs by membership and reports changes to retained definitions. */
export function reconcileScenes(previous: WorldScene, next: WorldScene) {
  const a = validateScene(previous)
  const b = validateScene(next)
  return {
    objects: diffItems(a.objects, b.objects, a.id === b.id),
    connections: diffItems(a.connections, b.connections, a.id === b.id),
  }
}

function getChain(scene: WorldScene) {
  const anchor = scene.objects.find(obj => obj.kind === 'anchor')!
  const links: Link[] = []
  let parent: WorldObject = anchor
  for (let i = 0; i < scene.connections.length; i++) {
    const connection = scene.connections.find(c => c.from === parent.id)!
    const bob = scene.objects.find((obj): obj is Bob => obj.kind === 'bob' && obj.id === connection.to)!
    const dx = bob.position[0] - parent.position[0]
    const dy = bob.position[1] - parent.position[1]
    const initialAngle = dx === 0 && dy === 0 ? 0 : Math.atan2(dx, -dy)
    links.push({ bob, connection, initialAngle })
    parent = bob
  }
  return { anchor, links }
}

function advance(state: State, slope: State, h: number): State {
  return [state[0] + h * slope[0], state[1] + h * slope[1], state[2] + h * slope[2], state[3] + h * slope[3]]
}

function wrap(angle: number) {
  return Math.abs(angle) <= Math.PI ? angle : Math.atan2(Math.sin(angle), Math.cos(angle))
}

export class PendulumRuntime {
  private definition: WorldScene
  private chain: ReturnType<typeof getChain>
  private state: State
  private elapsed = 0
  private remainder = 0
  private speed = 1
  private paused = false
  private sampleTick = 0
  onSample?: (state: ReturnType<PendulumRuntime['snapshot']>) => void
  private heldBob: string | null = null

  constructor(scene: WorldScene) {
    this.definition = validateScene(scene)
    this.chain = getChain(this.definition)
    this.state = this.initialState()
  }

  /** Current validated definition. Treat this reference as immutable. */
  get scene(): WorldScene {
    return this.definition
  }

  private initialState(): State {
    const [first, second] = this.chain.links
    return [first.initialAngle, second?.initialAngle ?? 0, 0, 0]
  }

  reconcile(scene: WorldScene): void {
    const next = validateScene(scene)
    const chain = getChain(next)
    const prior = this.chain
    const priorState = this.state
    const sameWorld = this.definition.id === next.id
    this.definition = next
    this.chain = chain
    if (!sameWorld) {
      this.reset()
      return
    }
    this.state = this.initialState()
    let holdStillValid = false
    chain.links.forEach((link, i) => {
      const old = prior.links.findIndex(candidate =>
        candidate.bob.id === link.bob.id && candidate.connection.id === link.connection.id
        && candidate.connection.from === link.connection.from,
      )
      if (old < 0) return
      this.state[i] = priorState[old]
      this.state[i + 2] = priorState[old + 2]
      if (this.heldBob === link.bob.id) holdStillValid = true
    })
    if (!holdStillValid) this.heldBob = null
  }

  reset(): void {
    this.state = this.initialState()
    this.elapsed = 0
    this.sampleTick = 0
    this.remainder = 0
    this.heldBob = null
  }

  setPaused(paused: boolean): void { this.paused = paused }

  setSpeed(speed: number): void {
    if (!Number.isFinite(speed) || speed < 0 || speed > 8) throw new Error('Speed must be between 0 and 8')
    this.speed = speed
  }

  setGravity(g: number): void {
    this.definition = { ...this.definition, gravity: validateGravity(g) }
  }

  private derivative([a, b, u, v]: State): State {
    const [first, second] = this.chain.links
    const g = this.definition.gravity
    const l1 = first.connection.length
    if (!second) return [u, 0, -g / l1 * Math.sin(a), 0]
    const l2 = second.connection.length
    const m1 = first.bob.mass
    const m2 = second.bob.mass
    const s = Math.sin(a - b)
    const c = Math.cos(a - b)
    // Solve the coupled mass matrix. This determinant form stays positive at alignment.
    const d = m1 + m2 * s * s
    const du = (-m1 * g * Math.sin(a) - m2 * s * (g * Math.cos(b) + l2 * v * v + l1 * u * u * c)) / (l1 * d)
    const dv = s * ((m1 + m2) * (l1 * u * u + g * Math.cos(a)) + m2 * l2 * v * v * c) / (l2 * d)
    return [u, v, du, dv]
  }

  private rk4(start: State, h: number): State {
    const k1 = this.derivative(start)
    const k2 = this.derivative(advance(start, k1, h / 2))
    const k3 = this.derivative(advance(start, k2, h / 2))
    const k4 = this.derivative(advance(start, k3, h))
    const result: State = [...start]
    for (let i = 0; i < 4; i++) result[i] += h / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i])
    result[0] = wrap(result[0])
    result[1] = wrap(result[1])
    return result
  }

  private energy([a, b, u, v]: State) {
    const [first, second] = this.chain.links
    const l1 = first.connection.length
    const l2 = second?.connection.length ?? 0
    const m1 = first.bob.mass
    const m2 = second?.bob.mass ?? 0
    const v1 = l1 * u
    const v2 = l2 * v
    const vx = v1 * Math.cos(a) + v2 * Math.cos(b)
    const vy = v1 * Math.sin(a) + v2 * Math.sin(b)
    const kinetic = 0.5 * (m1 * v1 * v1 + m2 * (vx * vx + vy * vy))
    // PE is zero for both links hanging vertically. Half angles avoid cancellation near zero.
    const potential = 2 * this.definition.gravity * (
      (m1 + m2) * l1 * Math.sin(a / 2) ** 2 + m2 * l2 * Math.sin(b / 2) ** 2
    )
    return { kinetic, potential, totalEnergy: kinetic + potential }
  }

  private integrate(start: State, h: number, depth = 0): State {
    const next = this.rk4(start, h)
    const e0 = this.energy(start).totalEnergy
    const e1 = this.energy(next).totalEnergy
    const budget = 1e-12 + 1e-8 * e0
    if (Math.abs(e1 - e0) <= budget) return next
    // Disparate masses or short links can make a double pendulum stiff near alignment.
    if (depth === 30) throw new Error('Pendulum exceeded numerical resolution at this mass/length ratio')
    const middle = this.integrate(start, h / 2, depth + 1)
    return this.integrate(middle, h / 2, depth + 1)
  }

  /** dt is elapsed wall time in seconds. Discard long background-tab catch-up intervals. */
  step(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0 || this.paused || this.heldBob !== null || this.speed === 0) return
    this.remainder += Math.min(dt, 0.25) * this.speed
    const ticks = Math.floor(this.remainder / TICK + 1e-10)
    for (let i = 0; i < ticks; i++) {
      this.state = this.integrate(this.state, TICK)
      this.elapsed += TICK
      this.remainder -= TICK
      if (this.onSample && ++this.sampleTick === 8) {
        this.sampleTick = 0
        this.onSample(this.snapshot())
      }
    }
    this.remainder = Math.max(0, this.remainder)
  }

  dragBob(id: string, position: Position): void {
    if (!Array.isArray(position) || position.length !== 3) return
    const [x, y, z] = position
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
    const i = this.chain.links.findIndex(link => link.bob.id === id)
    if (i < 0) return
    const parent = this.positions()[this.chain.links[i].connection.from]
    const dx = x - parent[0]
    const dy = y - parent[1]
    if (dx !== 0 || dy !== 0) this.state[i] = Math.atan2(dx, -dy)
    this.heldBob = id
    this.state[2] = this.state[3] = 0
    this.remainder = 0
  }

  releaseBob(id: string): void {
    if (this.heldBob === id) this.heldBob = null
  }

  private positions(): Record<string, Position> {
    const { anchor, links } = this.chain
    let p: Position = [...anchor.position]
    const positions: Record<string, Position> = { [anchor.id]: p }
    links.forEach(({ connection, bob }, i) => {
      const a = this.state[i]
      p = [p[0] + connection.length * Math.sin(a), p[1] - connection.length * Math.cos(a), p[2]]
      positions[bob.id] = p
    })
    return positions
  }

  snapshot() {
    const angles: Record<string, number> = {}
    const velocities: Record<string, number> = {}
    this.chain.links.forEach(({ bob }, i) => {
      angles[bob.id] = this.state[i]
      velocities[bob.id] = this.state[i + 2]
    })
    return { positions: this.positions(), angles, velocities, ...this.energy(this.state), time: this.elapsed }
  }
}
