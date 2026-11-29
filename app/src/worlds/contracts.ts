import type { SpatialWidgetPreset } from '../pearce/spatialPresets'
import type { SceneInput } from '../simulation/contracts'

/** Initial world coordinates in metres. +x points right and +y points up. */
export type WorldPosition = [number, number, number]

export type WorldObject =
  | { id: string; kind: 'anchor'; position: WorldPosition }
  | { id: string; kind: 'bob'; position: WorldPosition; mass: number; radius: number; color: string }

export interface WorldConnection {
  id: string
  kind: 'rod' | 'rope'
  /** Object IDs ordered from the supporting object to the suspended bob. */
  from: string
  to: string
  /** Metres between object centres. */
  length: number
}

/** JSON initial conditions. Mass is in kilograms, radius in metres and time in seconds. */
export interface WorldScene {
  version: 1
  id: string
  title: string
  /** Magnitude of acceleration along the negative y axis in m/s². */
  gravity: number
  objects: WorldObject[]
  connections: WorldConnection[]
  assumptions: string[]
}

export interface SceneInterpretationResult {
  intent: 'explain' | 'simulate' | 'both' | 'clarify' | 'inspect' | 'advise' | 'annotate' | 'modify_attachment' | 'visualize' | 'illustrate'
  /** Interpreter confidence from 0 to 1. */
  confidence: number
  message: string
  scene: SceneInput | null
  /** Optional Pearce 3D spatial configuration when intent is `inspect`. */
  spatial?: SpatialWidgetPreset
}

/** A single selection capture. Bounds are in tldraw page coordinates. */
export interface SelectedDiagram {
  shapeIds: string[]
  bounds: { x: number; y: number; w: number; h: number }
  imageDataUrl: string
}

/** Short integration names retained across notebook and interpreter modules. */
export type DiagramSelection = SelectedDiagram
export type InterpretationResult = SceneInterpretationResult
