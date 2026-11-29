import type { Diagram2DParams } from './diagram2d'
import type { ParametricAssemblySpec } from './parametric3d'
import type { SpatialWidgetPreset } from './spatialPresets'

export type PoseKind = 'open' | 'pinch' | 'fist' | 'point'

export type InteractionMode = 'VIEW' | 'SECTION' | 'INSPECT' | 'EXPLODE'

export type RadialMenuItem = 'VIEW' | 'SECTION' | 'INSPECT' | 'EXPLODE' | 'RESET'

/** Chalk-native render styles: Paper (default) matches Chalk's warm ivory sheet */
export type RenderMode = 'paper' | 'machined' | 'blueprint' | 'xray' | 'graphite'

export type ModelFormat =
  | 'STEP'
  | 'IGES'
  | 'BREP'
  | 'GLB'
  | 'GLTF'
  | 'STL'
  | 'OBJ'
  | '2D→3D'
  | 'PARAMETRIC'

export interface Vec2 {
  x: number
  y: number
}

export interface EdgeProximity {
  left: number
  right: number
  top: number
  bottom: number
}

export interface RawHandSample {
  id: number
  x: number
  y: number
  palmX: number
  palmY: number
  pinchRatio: number
  rawPose: PoseKind
  palmFacing: boolean
  edges: EdgeProximity
}

export interface TrackedHand {
  /** Palm position stays stable when thumb and index meet to select a menu option. */
  palmX?: number
  palmY?: number
  id: number
  x: number
  y: number
  vx: number
  vy: number
  pinchRatio: number
  pose: PoseKind
  pinching: boolean
  palmFacing: boolean
  alpha: number
  present: boolean
  side: 'left' | 'right'
}

export interface TrackingSnapshot {
  timestamp: number
  hands: TrackedHand[]
  activeCount: number
  edges: EdgeProximity
}

export type ActiveAction =
  | 'idle'
  | 'rotate'
  | 'scale'
  | 'explode'
  | 'section'
  | 'inspect_hover'
  | 'inspect_grab'
  | 'dwell'
  | 'radial_menu'

export interface GestureFrame {
  action: ActiveAction
  rotateDelta: Vec2 | null
  rotateSpeed: number
  clutchStarted: boolean
  clutchReleased: boolean
  settling: boolean
  twoHand: {
    scaleFactor: number
    panDelta: Vec2
    rollDelta: number
    totalScaleRatio: number
  } | null
  explodeDelta: number | null
  sectionDragDeltaY: number | null
  pointer: Vec2 | null
  inspectGrabbing: boolean
  inspectGrabDelta: Vec2 | null
  dwell: {
    kind: 'mode' | 'reset'
    progress: number
    anchor: Vec2
  } | null
  radialDwell: {
    progress: number
    anchor: Vec2
  } | null
  radialMenu: {
    anchor: Vec2
    pointer: Vec2
    hovered: RadialMenuItem | null
  } | null
  radialSelected: RadialMenuItem | null
  cycleModeTriggered: boolean
  resetTriggered: boolean
  connector: {
    a: Vec2
    b: Vec2
    label: string
  } | null
}

export interface ModelCatalogItem {
  id: string
  name: string
  format: ModelFormat
  url: string
  credit: string
}

export interface PartCallout {
  name: string
  dimensions: string
  anchorScreen: Vec2
  grabbed: boolean
}

export interface PartSummary {
  manifestPartId?: string
  id: number
  name: string
  visible: boolean
  dimensions: string
}

/** Unified persisted asset payload shared between notebook attachments and PearcePanel. */
export interface PearceSavedAsset {
  version: 1
  kind?: 'diagram2d' | 'catalog' | 'cad' | 'parametric'
  destination: string
  catalogId?: string
  spatialPreset?: SpatialWidgetPreset
  parametricSpec?: ParametricAssemblySpec
  specSource?: 'vector' | 'recognizer' | 'gemini'
  assetsRevision?: number
  diagramParams?: Partial<Diagram2DParams>
  assets: Array<{ id?: string; name: string; mimeType: string; dataUrl: string }>
  status?: 'ready' | 'pending_integration'
}
