import * as THREE from 'three'
import { gearGeometry } from '../simulation/model-geometry'

export const APPEARANCE_TOKENS = [
  'ink',
  'paper',
  'steel',
  'brass',
  'copper',
  'red',
  'blue',
  'green',
  'amber',
  'glass',
  'rubber',
] as const

export type AppearanceToken = (typeof APPEARANCE_TOKENS)[number]

export interface AppearanceStyle {
  hex: number
  paperRoughness: number
  paperMetalness: number
  machinedRoughness: number
  machinedMetalness: number
  opacity?: number
  transparent?: boolean
  depthWrite?: boolean
}

/** Chalk-harmonized palette so parametric 3D assemblies match the calm warm-paper notebook. */
export const APPEARANCE_PALETTE: Record<AppearanceToken, AppearanceStyle> = {
  ink: { hex: 0x353b45, paperRoughness: 0.72, paperMetalness: 0.06, machinedRoughness: 0.38, machinedMetalness: 0.42 },
  paper: { hex: 0xf7f4ec, paperRoughness: 0.76, paperMetalness: 0.04, machinedRoughness: 0.36, machinedMetalness: 0.25 },
  steel: { hex: 0x9aa4b4, paperRoughness: 0.52, paperMetalness: 0.28, machinedRoughness: 0.28, machinedMetalness: 0.72 },
  brass: { hex: 0xc8a45c, paperRoughness: 0.5, paperMetalness: 0.28, machinedRoughness: 0.28, machinedMetalness: 0.72 },
  copper: { hex: 0xc27a56, paperRoughness: 0.52, paperMetalness: 0.26, machinedRoughness: 0.3, machinedMetalness: 0.68 },
  red: { hex: 0xc94a42, paperRoughness: 0.56, paperMetalness: 0.1, machinedRoughness: 0.32, machinedMetalness: 0.35 },
  blue: { hex: 0x4c74a8, paperRoughness: 0.58, paperMetalness: 0.1, machinedRoughness: 0.32, machinedMetalness: 0.35 },
  green: { hex: 0x4b8a64, paperRoughness: 0.6, paperMetalness: 0.08, machinedRoughness: 0.34, machinedMetalness: 0.32 },
  amber: { hex: 0xd4963a, paperRoughness: 0.58, paperMetalness: 0.1, machinedRoughness: 0.32, machinedMetalness: 0.35 },
  glass: {
    hex: 0xa6c4e0,
    paperRoughness: 0.2,
    paperMetalness: 0.05,
    machinedRoughness: 0.15,
    machinedMetalness: 0.1,
    opacity: 0.36,
    transparent: true,
    depthWrite: false,
  },
  rubber: { hex: 0x2a2e35, paperRoughness: 0.88, paperMetalness: 0.02, machinedRoughness: 0.78, machinedMetalness: 0.05 },
}

export const PARAMETRIC_PART_KINDS = [
  'sphere',
  'cylinder',
  'capsule',
  'box',
  'cone',
  'torus',
  'tube',
  'gear',
  'spring',
  'lathe',
  'extrude',
] as const

export type ParametricPartKind = (typeof PARAMETRIC_PART_KINDS)[number]
export type AxisName = 'x' | 'y' | 'z'
export type Vec3Tuple = [number, number, number]
export type Vec2Tuple = [number, number]

export interface ParametricHole {
  x: number
  y: number
  radius: number
}

export interface ParametricPart {
  id: string
  name: string
  kind: ParametricPartKind
  appearance: AppearanceToken
  description?: string
  /** Center position for sphere/box/torus/gear/lathe/extrude (and fallback for cone/cylinder). */
  position?: Vec3Tuple
  /** Endpoints for cylinder/capsule/cone/spring — builder derives exact orientation automatically. */
  from?: Vec3Tuple
  to?: Vec3Tuple
  /** Primary axis for box/extrude/gear/lathe/torus. Defaults to 'z' for gear/extrude/torus, 'y' for lathe/box. */
  axis?: AxisName
  /** Optional rotation in degrees around `axis` (or Z for box). */
  rotationDeg?: number
  /** Primary radius (sphere, cylinder, capsule, cone base, torus major, tube, gear pitch, spring coil). */
  radius?: number
  /** Secondary radius (cylinder top, torus tube, cone top, spring wire). */
  radius2?: number
  /** Dimensions [w, h, d] for box. */
  size?: Vec3Tuple
  /** Thickness/depth for gear or extrude. */
  depth?: number
  /** Tooth count (6..96) for involute gear. */
  teeth?: number
  /** Coil count (1..30) for helical spring. */
  coils?: number
  /** 3D polyline points for tube. */
  points?: Vec3Tuple[]
  /** 2D [radius, y] profile points for 360° lathe revolution. */
  profile?: Vec2Tuple[]
  /** 2D [x, y] closed polygon vertices for extrude. */
  polygon?: Vec2Tuple[]
  /** Optional circular holes inside extrude polygon. */
  holes?: ParametricHole[]
  /** Optional engineered disassembly vector [dx, dy, dz] for smooth piece-by-piece teardown. */
  disassembleOffset?: Vec3Tuple
}

export interface ParametricAssemblySpec {
  version: 1
  title: string
  parts: ParametricPart[]
}

const MAX_PARTS = 40
const MAX_POINTS = 64
const MAX_POLYGON = 128
const MAX_HOLES = 16
const MAX_COORD = 100
const MIN_DIM = 1e-3
const MAX_TRIANGLES = 250_000

const ALLOWED_TOP_KEYS = new Set(['version', 'title', 'parts'])
const ALLOWED_PART_KEYS = new Set([
  'id',
  'name',
  'kind',
  'appearance',
  'description',
  'position',
  'from',
  'to',
  'axis',
  'rotationDeg',
  'radius',
  'radius2',
  'size',
  'depth',
  'teeth',
  'coils',
  'points',
  'profile',
  'polygon',
  'holes',
  'disassembleOffset',
])

export function isAppearanceToken(value: unknown): value is AppearanceToken {
  return typeof value === 'string' && (APPEARANCE_TOKENS as readonly string[]).includes(value)
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function cleanLabel(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== 'string') return fallback
  // Strip ASCII control characters and collapse whitespace.
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return (cleaned || fallback).slice(0, maxLen)
}

function readCoord(value: unknown, label: string): number {
  if (!isFiniteNum(value) || Math.abs(value) > MAX_COORD) {
    throw new Error(`Invalid coordinate for ${label}`)
  }
  return value
}

function readDim(value: unknown, label: string, min = MIN_DIM, max = MAX_COORD): number {
  if (!isFiniteNum(value) || value < min || value > max) {
    throw new Error(`Invalid dimension for ${label}`)
  }
  return value
}

function readVec3(value: unknown, label: string): Vec3Tuple {
  if (!Array.isArray(value) || value.length !== 3) {
    throw new Error(`${label} must be a 3-number tuple`)
  }
  return [
    readCoord(value[0], `${label}[0]`),
    readCoord(value[1], `${label}[1]`),
    readCoord(value[2], `${label}[2]`),
  ]
}

function readVec2(value: unknown, label: string): Vec2Tuple {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new Error(`${label} must be a 2-number tuple`)
  }
  return [readCoord(value[0], `${label}[0]`), readCoord(value[1], `${label}[1]`)]
}

function checkAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype' || !allowed.has(key)) {
      throw new Error(`Unexpected field "${key}" in ${label}`)
    }
  }
}

function estimatePartTriangles(part: ParametricPart): number {
  switch (part.kind) {
    case 'sphere':
      return 32 * 20 * 2
    case 'cylinder':
    case 'cone':
      return 28 * 4
    case 'capsule':
      return 24 * 16 * 2
    case 'box':
      return 12
    case 'torus':
      return 18 * 36 * 2
    case 'tube':
      return Math.max(1, (part.points?.length ?? 2) * 8) * 14 * 2
    case 'gear':
      return (part.teeth ?? 20) * 60 + 400
    case 'spring':
      return (part.coils ?? 6) * 24 * 10 * 2
    case 'lathe':
      return Math.max(2, part.profile?.length ?? 4) * 32 * 2
    case 'extrude':
      return Math.max(3, (part.polygon?.length ?? 4) + (part.holes?.length ?? 0) * 16) * 16
  }
}

/**
 * Strictly validates an untrusted parametric 3D assembly (from Gemini, localStorage, or JSON).
 * Throws a descriptive error on invalid structure, out-of-range dimensions, or excessive geometry.
 */
export function validateParametricSpec(raw: unknown): ParametricAssemblySpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Parametric 3D spec must be an object')
  }
  const obj = raw as Record<string, unknown>
  checkAllowedKeys(obj, ALLOWED_TOP_KEYS, 'spec')
  if (obj.version !== 1) {
    throw new Error('Unsupported parametric 3D spec version')
  }
  const title = cleanLabel(obj.title, '3D Assembly', 64)
  if (!Array.isArray(obj.parts) || obj.parts.length === 0) {
    throw new Error('Parametric 3D spec must contain at least one part')
  }
  if (obj.parts.length > MAX_PARTS) {
    throw new Error(`Parametric 3D spec exceeds maximum of ${MAX_PARTS} parts`)
  }

  const usedIds = new Set<string>()
  const parts: ParametricPart[] = []
  let estimatedTris = 0

  for (let i = 0; i < obj.parts.length; i++) {
    const item = obj.parts[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`Part ${i} must be an object`)
    }
    const p = item as Record<string, unknown>
    checkAllowedKeys(p, ALLOWED_PART_KEYS, `part[${i}]`)

    const kind = p.kind
    if (typeof kind !== 'string' || !(PARAMETRIC_PART_KINDS as readonly string[]).includes(kind)) {
      throw new Error(`Part ${i} has unsupported kind "${String(kind)}"`)
    }
    const appearance: AppearanceToken = isAppearanceToken(p.appearance)
      ? p.appearance
      : p.appearance === undefined || p.appearance === null
        ? 'paper'
        : (() => {
            throw new Error(`Part ${i} has unknown appearance "${String(p.appearance)}"`)
          })()

    const name = cleanLabel(p.name, `Part ${i + 1}`, 48)
    let id = cleanLabel(p.id, `part-${i + 1}`, 40).replace(/[^a-zA-Z0-9_-]/g, '-') || `part-${i + 1}`
    if (usedIds.has(id)) {
      let suffix = 2
      while (usedIds.has(`${id}-${suffix}`)) suffix++
      id = `${id}-${suffix}`
    }
    usedIds.add(id)

    const out: ParametricPart = {
      id,
      name,
      kind: kind as ParametricPartKind,
      appearance,
    }
    if (typeof p.description === 'string' && p.description.trim()) {
      out.description = cleanLabel(p.description, '', 160)
    }

    if (p.axis !== undefined && p.axis !== null) {
      if (p.axis !== 'x' && p.axis !== 'y' && p.axis !== 'z') {
        throw new Error(`Part ${i} has invalid axis`)
      }
      out.axis = p.axis
    }
    if (p.rotationDeg !== undefined && p.rotationDeg !== null) {
      if (!isFiniteNum(p.rotationDeg) || Math.abs(p.rotationDeg) > 3600) {
        throw new Error(`Part ${i} has invalid rotationDeg`)
      }
      out.rotationDeg = p.rotationDeg
    }
    if (p.disassembleOffset !== undefined && p.disassembleOffset !== null) {
      out.disassembleOffset = readVec3(p.disassembleOffset, `part[${i}].disassembleOffset`)
    }

    switch (out.kind) {
      case 'sphere': {
        out.position = readVec3(p.position, `part[${i}].position`)
        out.radius = readDim(p.radius, `part[${i}].radius`)
        break
      }
      case 'box': {
        out.position = readVec3(p.position, `part[${i}].position`)
        const sz = readVec3(p.size, `part[${i}].size`)
        out.size = [
          readDim(sz[0], `part[${i}].size[0]`),
          readDim(sz[1], `part[${i}].size[1]`),
          readDim(sz[2], `part[${i}].size[2]`),
        ]
        break
      }
      case 'cylinder':
      case 'capsule':
      case 'cone': {
        out.from = readVec3(p.from, `part[${i}].from`)
        out.to = readVec3(p.to, `part[${i}].to`)
        const len = Math.hypot(
          out.to[0] - out.from[0],
          out.to[1] - out.from[1],
          out.to[2] - out.from[2]
        )
        if (len < MIN_DIM) throw new Error(`Part ${i} (${out.kind}) endpoints are coincident`)
        out.radius = readDim(p.radius, `part[${i}].radius`)
        if (p.radius2 !== undefined && p.radius2 !== null) {
          out.radius2 = readDim(p.radius2, `part[${i}].radius2`, 0)
        }
        break
      }
      case 'torus': {
        out.position = readVec3(p.position, `part[${i}].position`)
        out.radius = readDim(p.radius, `part[${i}].radius`)
        out.radius2 = readDim(p.radius2 ?? out.radius * 0.16, `part[${i}].radius2`)
        break
      }
      case 'tube': {
        if (!Array.isArray(p.points) || p.points.length < 2 || p.points.length > MAX_POINTS) {
          throw new Error(`Part ${i} (tube) requires 2..${MAX_POINTS} points`)
        }
        out.points = p.points.map((pt, idx) => readVec3(pt, `part[${i}].points[${idx}]`))
        out.radius = readDim(p.radius, `part[${i}].radius`)
        break
      }
      case 'gear': {
        out.position = readVec3(p.position, `part[${i}].position`)
        out.radius = readDim(p.radius, `part[${i}].radius`)
        if (!isFiniteNum(p.teeth) || !Number.isInteger(p.teeth) || p.teeth < 6 || p.teeth > 96) {
          throw new Error(`Part ${i} (gear) teeth must be an integer in 6..96`)
        }
        out.teeth = p.teeth
        out.depth = readDim(p.depth ?? out.radius * 0.28, `part[${i}].depth`)
        break
      }
      case 'spring': {
        out.from = readVec3(p.from, `part[${i}].from`)
        out.to = readVec3(p.to, `part[${i}].to`)
        const len = Math.hypot(
          out.to[0] - out.from[0],
          out.to[1] - out.from[1],
          out.to[2] - out.from[2]
        )
        if (len < MIN_DIM) throw new Error(`Part ${i} (spring) endpoints are coincident`)
        out.radius = readDim(p.radius, `part[${i}].radius`)
        out.radius2 = readDim(p.radius2 ?? out.radius * 0.14, `part[${i}].radius2`)
        const coils = p.coils ?? 7
        if (!isFiniteNum(coils) || !Number.isInteger(coils) || coils < 1 || coils > 30) {
          throw new Error(`Part ${i} (spring) coils must be an integer in 1..30`)
        }
        out.coils = coils
        break
      }
      case 'lathe': {
        out.position = readVec3(p.position ?? [0, 0, 0], `part[${i}].position`)
        if (!Array.isArray(p.profile) || p.profile.length < 2 || p.profile.length > MAX_POINTS) {
          throw new Error(`Part ${i} (lathe) requires 2..${MAX_POINTS} profile points`)
        }
        out.profile = p.profile.map((pt, idx) => {
          const v = readVec2(pt, `part[${i}].profile[${idx}]`)
          if (v[0] < 0) throw new Error(`Part ${i} (lathe) profile radius must be non-negative`)
          return v
        })
        break
      }
      case 'extrude': {
        out.position = readVec3(p.position ?? [0, 0, 0], `part[${i}].position`)
        if (!Array.isArray(p.polygon) || p.polygon.length < 3 || p.polygon.length > MAX_POLYGON) {
          throw new Error(`Part ${i} (extrude) requires 3..${MAX_POLYGON} polygon vertices`)
        }
        out.polygon = p.polygon.map((pt, idx) => readVec2(pt, `part[${i}].polygon[${idx}]`))
        out.depth = readDim(p.depth ?? 0.2, `part[${i}].depth`)
        if (p.holes !== undefined && p.holes !== null) {
          if (!Array.isArray(p.holes) || p.holes.length > MAX_HOLES) {
            throw new Error(`Part ${i} (extrude) exceeds max ${MAX_HOLES} holes`)
          }
          out.holes = p.holes.map((h, idx) => {
            if (!h || typeof h !== 'object' || Array.isArray(h)) {
              throw new Error(`Part ${i} hole[${idx}] must be an object`)
            }
            const hr = h as Record<string, unknown>
            return {
              x: readCoord(hr.x, `part[${i}].holes[${idx}].x`),
              y: readCoord(hr.y, `part[${i}].holes[${idx}].y`),
              radius: readDim(hr.radius, `part[${i}].holes[${idx}].radius`),
            }
          })
        }
        break
      }
    }

    estimatedTris += estimatePartTriangles(out)
    if (estimatedTris > MAX_TRIANGLES) {
      throw new Error(`Parametric 3D spec exceeds triangle budget (${MAX_TRIANGLES})`)
    }
    parts.push(out)
  }

  return { version: 1, title, parts }
}

const UP = new THREE.Vector3(0, 1, 0)

function orientMeshBetween(mesh: THREE.Object3D, from: Vec3Tuple, to: Vec3Tuple): number {
  const a = new THREE.Vector3(...from)
  const b = new THREE.Vector3(...to)
  const delta = b.clone().sub(a)
  const len = delta.length()
  mesh.position.copy(a).add(b).multiplyScalar(0.5)
  if (len > 1e-6) {
    const dir = delta.clone().divideScalar(len)
    if (dir.y < -0.9999) {
      mesh.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)
    } else {
      mesh.quaternion.setFromUnitVectors(UP, dir)
    }
  }
  return len
}

function applyAxisOrientation(
  obj: THREE.Object3D,
  defaultAxis: AxisName,
  axis?: AxisName,
  rotationDeg?: number
): void {
  const target = axis ?? defaultAxis
  if (defaultAxis === 'z') {
    if (target === 'x') obj.rotation.y = Math.PI / 2
    else if (target === 'y') obj.rotation.x = -Math.PI / 2
  } else if (defaultAxis === 'y') {
    if (target === 'x') obj.rotation.z = -Math.PI / 2
    else if (target === 'z') obj.rotation.x = Math.PI / 2
  }
  if (rotationDeg) {
    const rad = (rotationDeg * Math.PI) / 180
    if (target === 'x') obj.rotateX(rad)
    else if (target === 'y') obj.rotateY(rad)
    else obj.rotateZ(rad)
  }
}

function buildSpringGeometry(
  from: Vec3Tuple,
  to: Vec3Tuple,
  coilRadius: number,
  wireRadius: number,
  coils: number
): THREE.BufferGeometry {
  const a = new THREE.Vector3(...from)
  const b = new THREE.Vector3(...to)
  const delta = b.clone().sub(a)
  const len = delta.length()
  const dir = delta.clone().divideScalar(Math.max(len, 1e-5))
  const ref = Math.abs(dir.y) > 0.92 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)
  const u = new THREE.Vector3().crossVectors(dir, ref).normalize()
  const v = new THREE.Vector3().crossVectors(dir, u).normalize()

  const steps = Math.max(32, coils * 18)
  const pts: THREE.Vector3[] = []
  const lead = Math.min(0.12, 0.35 / Math.max(coils, 1))

  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const p = a.clone().addScaledVector(delta, t)
    if (t > lead && t < 1 - lead) {
      const innerT = (t - lead) / (1 - 2 * lead)
      const env = Math.sin(Math.min(1, innerT * 8) * (Math.PI / 2)) *
        Math.sin(Math.min(1, (1 - innerT) * 8) * (Math.PI / 2))
      const angle = innerT * coils * Math.PI * 2
      const r = coilRadius * env
      p.addScaledVector(u, Math.cos(angle) * r)
      p.addScaledVector(v, Math.sin(angle) * r)
    }
    pts.push(p)
  }

  const curve = new THREE.CatmullRomCurve3(pts)
  return new THREE.TubeGeometry(curve, steps, wireRadius, 10, false)
}

function buildPartMesh(part: ParametricPart): THREE.Mesh {
  const style = APPEARANCE_PALETTE[part.appearance]
  const mat = new THREE.MeshStandardMaterial({
    color: style.hex,
    roughness: style.paperRoughness,
    metalness: style.paperMetalness,
    transparent: Boolean(style.transparent),
    opacity: style.opacity ?? 1,
    depthWrite: style.depthWrite ?? true,
  })

  let geom: THREE.BufferGeometry
  const mesh = new THREE.Mesh(undefined, mat)
  mesh.name = part.name
  mesh.userData.chalkAppearance = part.appearance
  mesh.userData.parametricPartId = part.id

  switch (part.kind) {
    case 'sphere': {
      geom = new THREE.SphereGeometry(part.radius!, 32, 20)
      mesh.position.set(...part.position!)
      break
    }
    case 'box': {
      const [w, h, d] = part.size!
      geom = new THREE.BoxGeometry(w, h, d)
      mesh.position.set(...part.position!)
      applyAxisOrientation(mesh, 'y', part.axis, part.rotationDeg)
      break
    }
    case 'cylinder': {
      const len = orientMeshBetween(mesh, part.from!, part.to!)
      geom = new THREE.CylinderGeometry(part.radius2 ?? part.radius!, part.radius!, len, 28)
      break
    }
    case 'cone': {
      const len = orientMeshBetween(mesh, part.from!, part.to!)
      geom = new THREE.CylinderGeometry(part.radius2 ?? 0, part.radius!, len, 28)
      break
    }
    case 'capsule': {
      const len = orientMeshBetween(mesh, part.from!, part.to!)
      const r = part.radius!
      const bodyLen = Math.max(0.001, len - 2 * r)
      geom = new THREE.CapsuleGeometry(r, bodyLen, 10, 20)
      break
    }
    case 'torus': {
      geom = new THREE.TorusGeometry(part.radius!, part.radius2 ?? part.radius! * 0.16, 16, 36)
      mesh.position.set(...part.position!)
      applyAxisOrientation(mesh, 'z', part.axis, part.rotationDeg)
      break
    }
    case 'tube': {
      const vecs = part.points!.map((p) => new THREE.Vector3(...p))
      // Deduplicate consecutive coincident points so CatmullRomCurve3 never emits NaN tangents.
      const clean: THREE.Vector3[] = [vecs[0]]
      for (let i = 1; i < vecs.length; i++) {
        if (vecs[i].distanceTo(clean[clean.length - 1]) > 1e-4) clean.push(vecs[i])
      }
      if (clean.length < 2) throw new Error('Tube has fewer than 2 distinct points')
      const curve =
        clean.length === 2
          ? new THREE.LineCurve3(clean[0], clean[1])
          : new THREE.CatmullRomCurve3(clean)
      const segs = Math.min(96, Math.max(8, clean.length * 8))
      geom = new THREE.TubeGeometry(curve, segs, part.radius!, 12, false)
      break
    }
    case 'gear': {
      geom = gearGeometry(part.radius!, part.teeth!, part.depth ?? part.radius! * 0.28)
      mesh.position.set(...part.position!)
      applyAxisOrientation(mesh, 'z', part.axis, part.rotationDeg)
      break
    }
    case 'spring': {
      geom = buildSpringGeometry(
        part.from!,
        part.to!,
        part.radius!,
        part.radius2 ?? part.radius! * 0.14,
        part.coils ?? 7
      )
      break
    }
    case 'lathe': {
      const pts = part.profile!.map(([r, y]) => new THREE.Vector2(Math.max(0, r), y))
      geom = new THREE.LatheGeometry(pts, 36)
      mesh.position.set(...part.position!)
      applyAxisOrientation(mesh, 'y', part.axis, part.rotationDeg)
      break
    }
    case 'extrude': {
      const shape = new THREE.Shape()
      part.polygon!.forEach(([x, y], idx) => {
        if (idx === 0) shape.moveTo(x, y)
        else shape.lineTo(x, y)
      })
      shape.closePath()
      if (part.holes) {
        for (const h of part.holes) {
          const hole = new THREE.Path()
          hole.absarc(h.x, h.y, h.radius, 0, Math.PI * 2, true)
          shape.holes.push(hole)
        }
      }
      const depth = part.depth ?? 0.2
      const bevel = Math.min(depth * 0.1, 0.03)
      geom = new THREE.ExtrudeGeometry(shape, {
        depth,
        bevelEnabled: bevel > 0.002,
        bevelSize: bevel,
        bevelThickness: bevel,
        bevelSegments: 2,
        curveSegments: 20,
      })
      geom.translate(0, 0, -depth / 2)
      mesh.position.set(...part.position!)
      applyAxisOrientation(mesh, 'z', part.axis, part.rotationDeg)
      break
    }
  }

  geom.computeVertexNormals()
  mesh.geometry = geom
  return mesh
}

/**
 * Builds a flat multi-part Three.js Group (one direct named child Group per part)
 * so Pearce's AssemblyExploder explodes, isolates, and inspects every part cleanly.
 */
export function buildParametricAssembly(rawSpec: ParametricAssemblySpec): THREE.Group {
  const spec = validateParametricSpec(rawSpec)
  const root = new THREE.Group()
  root.name = spec.title

  let builtCount = 0
  for (const part of spec.parts) {
    try {
      const partGroup = new THREE.Group()
      partGroup.name = part.name
      partGroup.userData.parametricPartId = part.id
      if (part.disassembleOffset) {
        partGroup.userData.disassembleOffset = [...part.disassembleOffset]
      }
      const mesh = buildPartMesh(part)
      partGroup.add(mesh)
      root.add(partGroup)
      builtCount++
    } catch {
      // Drop a degenerate individual part (e.g. self-intersecting polygon) rather than failing the assembly.
    }
  }

  if (builtCount === 0) {
    throw new Error('No valid 3D parts could be constructed from the parametric assembly.')
  }

  return root
}

/**
 * Compact flat JSON schema for Gemini `responseJsonSchema`.
 * Intentionally omits `minItems`/`maxItems`/`minimum`/`maximum` (which blow up Gemini's
 * constrained-decoding FSM state count on nested arrays); `validateParametricSpec` enforces
 * every numeric, length, and triangle cap strictly on the client.
 */
export const PARAMETRIC_JSON_SCHEMA = {
  type: 'object',
  properties: {
    version: { type: 'integer' },
    title: { type: 'string' },
    parts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          kind: { type: 'string', enum: [...PARAMETRIC_PART_KINDS] },
          appearance: { type: 'string', enum: [...APPEARANCE_TOKENS] },
          description: { type: 'string' },
          position: { type: 'array', items: { type: 'number' } },
          from: { type: 'array', items: { type: 'number' } },
          to: { type: 'array', items: { type: 'number' } },
          axis: { type: 'string', enum: ['x', 'y', 'z'] },
          rotationDeg: { type: 'number' },
          radius: { type: 'number' },
          radius2: { type: 'number' },
          size: { type: 'array', items: { type: 'number' } },
          depth: { type: 'number' },
          teeth: { type: 'integer' },
          coils: { type: 'integer' },
          points: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' } },
          },
          profile: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' } },
          },
          polygon: {
            type: 'array',
            items: { type: 'array', items: { type: 'number' } },
          },
          holes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                x: { type: 'number' },
                y: { type: 'number' },
                radius: { type: 'number' },
              },
              required: ['x', 'y', 'radius'],
              additionalProperties: false,
            },
          },
        },
        required: ['id', 'name', 'kind', 'appearance'],
        additionalProperties: false,
      },
    },
  },
  required: ['version', 'title', 'parts'],
  additionalProperties: false,
}
