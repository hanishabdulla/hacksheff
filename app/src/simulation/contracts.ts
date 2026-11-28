import type { WorldScene } from '../worlds/contracts'

export type Vector3 = [number, number, number]
export type SimulationFamily = 'pendulum' | 'gears' | 'spring'
export interface AnchorObject {
  id: string
  kind: 'anchor'
  position: Vector3
  color?: string
  label?: string
}
export interface BobObject {
  id: string
  kind: 'bob'
  position: Vector3
  mass: number
  radius: number
  color: string
  label?: string
}
export interface GearObject {
  id: string
  kind: 'gear'
  position: Vector3
  radius: number
  teeth: number
  thickness: number
  color: string
  driver: boolean
  rpm: number
  label?: string
  driveEnabled?: boolean
}
export interface BlockObject {
  id: string
  kind: 'block'
  position: Vector3
  mass: number
  size: Vector3
  color: string
  label?: string
}
export type ScientificObject = AnchorObject | BobObject | GearObject | BlockObject
export interface RodConnection {
  id: string
  kind: 'rod' | 'rope'
  from: string
  to: string
  length: number
}
export interface GearConnection {
  id: string
  kind: 'mesh'
  from: string
  to: string
}
export interface SpringConnection {
  id: string
  kind: 'spring'
  from: string
  to: string
  stiffness: number
  damping: number
  restLength: number
}
export type ScientificConnection = RodConnection | GearConnection | SpringConnection
export interface SimulationParameter {
  id: string
  label: string
  description?: string
  targetId?: string
  property: string
  control: 'slider' | 'number' | 'toggle' | 'select'
  unit?: string
  value: number | boolean | string
  min?: number
  max?: number
  step?: number
  options?: Array<{ label: string; value: string }>
}
export interface SimulationMeasurement {
  id: string
  label: string
  property: string
  targetId?: string
  unit: string
}
export interface SimulationAnnotation {
  id: string
  targetId?: string
  position?: Vector3
  title: string
  text: string
  offset: Vector3
  priority: number
  measurementId?: string
}
/** All dimensions/positions use SI metres; rotations use radians and gear input uses RPM. */
export interface ScientificScene {
  version: 2
  family: SimulationFamily
  id: string
  title: string
  gravity: number
  objects: ScientificObject[]
  connections: ScientificConnection[]
  parameters: SimulationParameter[]
  measurements: SimulationMeasurement[]
  annotations: SimulationAnnotation[]
  assumptions: string[]
}
export type SceneInput = ScientificScene | WorldScene
export type ParameterValue = SimulationParameter['value']
export interface SimulationSnapshot {
  /** Gear rotations are integrated offsets from the shared renderer’s authored meshing phase (zero at t=0). */
  time: number
  positions: Record<string, Vector3>
  rotations: Record<string, number>
  measurements: Record<string, number>
  angles?: Record<string, number>
  velocities?: Record<string, number>
}
export interface SimulationRuntime {
  readonly scene: ScientificScene
  step(dt: number): void
  snapshot(): SimulationSnapshot
  setPaused(paused: boolean): void
  setSpeed(speed: number): void
  reset(): void
  reconcile(scene: SceneInput): void
  setParameter(id: string, value: ParameterValue): ScientificScene
  dragObject(id: string, position: Vector3): void
  releaseObject(id: string): void
}
export interface RuntimeCapabilities {
  family: SimulationFamily
  description: string
  parameters: Array<{
    property: string
    target: string
    unit: string
    controls: SimulationParameter['control'][]
    min?: number
    max?: number
    options?: string[]
  }>
  measurements: Array<{ property: string; target: string; unit: string }>
}
