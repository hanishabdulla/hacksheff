import { renderPlaintextFromRichText, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import {
  validateParametricSpec,
  type AppearanceToken,
  type ParametricAssemblySpec,
  type ParametricPart,
  type Vec2Tuple,
  type Vec3Tuple,
} from './parametric3d'

export interface InkBounds {
  x: number
  y: number
  w: number
  h: number
}

export interface InkRecord {
  id: string
  kind: 'line' | 'draw' | 'ellipse' | 'rectangle' | 'geo' | 'text' | 'note' | 'arrow' | 'image' | 'other'
  pts: Vec2Tuple[]
  bounds: InkBounds
  closed: boolean
  filled: boolean
  color: string
  dash: string
  size: 's' | 'm' | 'l' | 'xl'
  text?: string
  imageSrc?: string
}

export interface VectorLiftResult {
  spec: ParametricAssemblySpec
  confidence: number
  recognized: 'pendulum' | 'gear' | 'molecule' | 'spring' | 'piston' | null
}

const SCALE = 100 // 100 page px = 1.0 world unit

function mapTldrawColor(color: string): AppearanceToken {
  switch (color) {
    case 'red':
    case 'light-red':
      return 'red'
    case 'blue':
    case 'light-blue':
    case 'violet':
    case 'light-violet':
      return 'blue'
    case 'green':
    case 'light-green':
      return 'green'
    case 'orange':
    case 'yellow':
      return 'amber'
    case 'grey':
      return 'steel'
    case 'white':
      return 'paper'
    default:
      return 'ink'
  }
}

function strokeRadius(size: InkRecord['size']): number {
  switch (size) {
    case 'xl':
      return 0.065
    case 'l':
      return 0.045
    case 'm':
      return 0.032
    default:
      return 0.022
  }
}

function dist2(a: Vec2Tuple, b: Vec2Tuple): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1])
}

function centerOf(b: InkBounds): Vec2Tuple {
  return [b.x + b.w / 2, b.y + b.h / 2]
}

function isNearCircle(r: InkRecord): boolean {
  if (r.kind === 'ellipse') {
    const ratio = Math.min(r.bounds.w, r.bounds.h) / Math.max(r.bounds.w, r.bounds.h, 1)
    return ratio >= 0.72
  }
  if (!r.closed || r.pts.length < 8) return false
  const ratio = Math.min(r.bounds.w, r.bounds.h) / Math.max(r.bounds.w, r.bounds.h, 1)
  if (ratio < 0.72) return false
  const [cx, cy] = centerOf(r.bounds)
  const expected = (r.bounds.w + r.bounds.h) / 4
  let err = 0
  for (const p of r.pts) err += Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - expected)
  return err / (r.pts.length * Math.max(expected, 1)) < 0.22
}

/** Extracts plain page-space vector records from selected tldraw shapes (testable without Editor). */
export function extractInk(editor: Editor, shapeIds: string[]): InkRecord[] {
  const records: InkRecord[] = []
  for (const rawId of shapeIds) {
    const shape = editor.getShape(rawId as TLShapeId)
    if (!shape) continue
    const bounds = editor.getShapePageBounds(shape)
    if (!bounds) continue
    const b: InkBounds = { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
    const props = shape.props as Record<string, unknown>
    const color = typeof props.color === 'string' ? props.color : 'black'
    const dash = typeof props.dash === 'string' ? props.dash : 'draw'
    const size =
      props.size === 's' || props.size === 'm' || props.size === 'l' || props.size === 'xl'
        ? props.size
        : 'm'
    const fill = typeof props.fill === 'string' ? props.fill : 'none'
    const filled = fill !== 'none'

    if (shape.type === 'text' || shape.type === 'note') {
      const text = renderPlaintextFromRichText(editor, (shape as Extract<TLShape, { type: 'text' | 'note' }>).props.richText).trim()
      records.push({
        id: shape.id,
        kind: shape.type,
        pts: [],
        bounds: b,
        closed: false,
        filled: false,
        color,
        dash,
        size,
        text,
      })
      continue
    }

    if (shape.type === 'arrow') {
      records.push({
        id: shape.id,
        kind: 'arrow',
        pts: [],
        bounds: b,
        closed: false,
        filled: false,
        color,
        dash,
        size,
      })
      continue
    }

    if (shape.type === 'image') {
      let imageSrc: string | undefined
      const assetId = props.assetId as string | undefined
      if (assetId) {
        const asset = editor.getAsset(assetId as never) as { props?: { src?: string } } | undefined
        if (typeof asset?.props?.src === 'string') imageSrc = asset.props.src
      }
      records.push({
        id: shape.id,
        kind: 'image',
        pts: [],
        bounds: b,
        closed: true,
        filled: true,
        color,
        dash,
        size,
        imageSrc,
      })
      continue
    }

    const transform = editor.getShapePageTransform(shape)
    const pts: Vec2Tuple[] = []
    let closed = false

    try {
      const geom = editor.getShapeGeometry(shape)
      const verts = geom.vertices
      closed = geom.isClosed
      const step = Math.max(1, Math.ceil(verts.length / 48))
      for (let i = 0; i < verts.length; i += step) {
        const p = transform.applyToPoint(verts[i])
        pts.push([p.x, p.y])
      }
      if (verts.length > 1) {
        const last = transform.applyToPoint(verts[verts.length - 1])
        const prev = pts[pts.length - 1]
        if (!prev || Math.hypot(last.x - prev[0], last.y - prev[1]) > 0.5) {
          pts.push([last.x, last.y])
        }
      }
    } catch {
      /* Fallback to bounding box corners below. */
    }

    if (shape.type === 'geo') {
      const geo = String(props.geo || 'rectangle')
      const kind: InkRecord['kind'] =
        geo === 'ellipse' || geo === 'oval'
          ? 'ellipse'
          : geo === 'rectangle'
            ? 'rectangle'
            : 'geo'
      records.push({
        id: shape.id,
        kind,
        pts,
        bounds: b,
        closed: true,
        filled,
        color,
        dash,
        size,
      })
      continue
    }

    if (shape.type === 'line' || shape.type === 'draw') {
      const isClosedDraw =
        closed ||
        (pts.length >= 6 &&
          dist2(pts[0], pts[pts.length - 1]) < Math.max(18, Math.hypot(b.w, b.h) * 0.14))
      records.push({
        id: shape.id,
        kind: shape.type,
        pts,
        bounds: b,
        closed: isClosedDraw,
        filled,
        color,
        dash,
        size,
      })
      continue
    }

    records.push({
      id: shape.id,
      kind: 'other',
      pts,
      bounds: b,
      closed,
      filled,
      color,
      dash,
      size,
    })
  }
  return records
}

function overallBounds(records: InkRecord[]): InkBounds {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity
  for (const r of records) {
    if (r.bounds.x < minX) minX = r.bounds.x
    if (r.bounds.y < minY) minY = r.bounds.y
    if (r.bounds.x + r.bounds.w > maxX) maxX = r.bounds.x + r.bounds.w
    if (r.bounds.y + r.bounds.h > maxY) maxY = r.bounds.y + r.bounds.h
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 100, h: 100 }
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
}

function toWorld(pt: Vec2Tuple, origin: Vec2Tuple, z = 0): Vec3Tuple {
  return [
    Number(((pt[0] - origin[0]) / SCALE).toFixed(4)),
    Number((-(pt[1] - origin[1]) / SCALE).toFixed(4)),
    Number(z.toFixed(4)),
  ]
}

function nearbyLabel(
  pt: Vec2Tuple,
  texts: InkRecord[],
  maxDist: number,
  pattern?: RegExp
): string | null {
  let best: { text: string; d: number } | null = null
  for (const t of texts) {
    if (!t.text || t.text.length > 18) continue
    if (pattern && !pattern.test(t.text)) continue
    const d = dist2(pt, centerOf(t.bounds))
    if (d <= maxDist && (!best || d < best.d)) {
      best = { text: t.text, d }
    }
  }
  return best?.text ?? null
}

function segmentEndpoints(r: InkRecord): [Vec2Tuple, Vec2Tuple] | null {
  if (r.pts.length >= 2) return [r.pts[0], r.pts[r.pts.length - 1]]
  return [
    [r.bounds.x, r.bounds.y],
    [r.bounds.x + r.bounds.w, r.bounds.y + r.bounds.h],
  ]
}

/** Recognizes a hatched support bar (long horizontal line + >=4 short parallel hatch ticks). */
function detectHatchSupport(lines: InkRecord[]): {
  bar: InkRecord
  ticks: InkRecord[]
  barEndpoints: [Vec2Tuple, Vec2Tuple]
} | null {
  const candidates = lines
    .map((r) => ({ r, seg: segmentEndpoints(r) }))
    .filter((x): x is { r: InkRecord; seg: [Vec2Tuple, Vec2Tuple] } => Boolean(x.seg))

  for (const { r: bar, seg } of candidates) {
    const dx = Math.abs(seg[1][0] - seg[0][0])
    const dy = Math.abs(seg[1][1] - seg[0][1])
    if (dx < 80 || dy > dx * 0.16) continue

    const minX = Math.min(seg[0][0], seg[1][0]) - 14
    const maxX = Math.max(seg[0][0], seg[1][0]) + 14
    const barY = (seg[0][1] + seg[1][1]) / 2

    const ticks: InkRecord[] = []
    for (const { r: other, seg: oSeg } of candidates) {
      if (other.id === bar.id) continue
      const oLen = dist2(oSeg[0], oSeg[1])
      if (oLen < 4 || oLen > 45) continue
      const oc = centerOf(other.bounds)
      if (oc[0] >= minX && oc[0] <= maxX && Math.abs(oc[1] - barY) <= 32) {
        ticks.push(other)
      }
    }
    if (ticks.length >= 4) {
      return { bar, ticks, barEndpoints: seg }
    }
  }
  return null
}

/** Semantic recognizer 1: Simple or double pendulum (support bar + rod(s) + circular bob(s)). */
function tryRecognizePendulum(
  geom: InkRecord[],
  texts: InkRecord[],
  origin: Vec2Tuple
): VectorLiftResult | null {
  const lines = geom.filter((r) => (r.kind === 'line' || r.kind === 'draw') && !r.closed)
  const circles = geom.filter((r) => isNearCircle(r) && r.bounds.w >= 16 && r.bounds.w <= 140)
  if (circles.length === 0 || circles.length > 2) return null

  const hatch = detectHatchSupport(lines)
  const tickIds = new Set(hatch?.ticks.map((t) => t.id) ?? [])
  const barId = hatch?.bar.id

  // Find rod(s): non-grey, non-dashed line with one end near a bob circle.
  const bobs = circles.filter((c) => c.filled || c.color !== 'grey')
  if (bobs.length === 0) return null

  const rods: Array<{ line: InkRecord; pivot: Vec2Tuple; bob: InkRecord }> = []
  for (const line of lines) {
    if (line.id === barId || tickIds.has(line.id)) continue
    if (line.color === 'grey' || line.dash === 'dashed' || line.dash === 'dotted') continue
    const seg = segmentEndpoints(line)
    if (!seg || dist2(seg[0], seg[1]) < 45) continue
    for (const bob of bobs) {
      const bc = centerOf(bob.bounds)
      const br = (bob.bounds.w + bob.bounds.h) / 4
      const d0 = dist2(seg[0], bc)
      const d1 = dist2(seg[1], bc)
      if (d1 <= br + 24 && d0 > br + 20) {
        rods.push({ line, pivot: seg[0], bob })
        break
      } else if (d0 <= br + 24 && d1 > br + 20) {
        rods.push({ line, pivot: seg[1], bob })
        break
      }
    }
  }

  if (rods.length === 0) return null
  // Verify top pivot is near the support bar if one exists (or above the bob).
  const primary = rods[0]
  const barY = hatch ? (hatch.barEndpoints[0][1] + hatch.barEndpoints[1][1]) / 2 : primary.pivot[1]
  if (hatch && Math.abs(primary.pivot[1] - barY) > 40) return null
  if (!hatch && primary.pivot[1] > centerOf(primary.bob.bounds)[1] - 30) return null

  const parts: ParametricPart[] = []
  const barWidth = hatch
    ? Math.max(1.2, Math.abs(hatch.barEndpoints[1][0] - hatch.barEndpoints[0][0]) / SCALE)
    : 1.8
  const barCenter: Vec2Tuple = hatch
    ? [(hatch.barEndpoints[0][0] + hatch.barEndpoints[1][0]) / 2, barY]
    : primary.pivot

  const supportPos = toWorld(barCenter, origin, 0)
  supportPos[1] += 0.06
  parts.push({
    id: 'ceiling-support',
    name: 'Ceiling support',
    kind: 'box',
    appearance: 'steel',
    position: supportPos,
    size: [Number(barWidth.toFixed(3)), 0.12, 0.34],
    description: 'Fixed overhead mounting beam anchoring the pendulum pivot.',
  })

  const pivotPos = toWorld(primary.pivot, origin, 0)
  parts.push({
    id: 'pivot-pin',
    name: 'Pivot pin',
    kind: 'cylinder',
    appearance: 'brass',
    from: [pivotPos[0], pivotPos[1], -0.14],
    to: [pivotPos[0], pivotPos[1], 0.14],
    radius: 0.055,
    description: 'Low-friction cylindrical pivot bearing connecting the support and rod.',
  })

  rods.forEach((entry, idx) => {
    const bc = centerOf(entry.bob.bounds)
    const br = Math.max(0.14, (entry.bob.bounds.w + entry.bob.bounds.h) / (4 * SCALE))
    const rodMid: Vec2Tuple = [(entry.pivot[0] + bc[0]) / 2, (entry.pivot[1] + bc[1]) / 2]
    const rodLbl = nearbyLabel(rodMid, texts, 75, /^[A-Za-z][0-9₀-₉]?$/)
    const bobLbl = nearbyLabel(bc, texts, br * SCALE + 65, /^[A-Za-z][0-9₀-₉]?$/)
    const suffix = rods.length > 1 ? ` ${idx + 1}` : ''

    parts.push({
      id: `rod-${idx + 1}`,
      name: rodLbl ? `Rod (${rodLbl})` : `Pendulum rod${suffix}`,
      kind: 'cylinder',
      appearance: 'steel',
      from: toWorld(entry.pivot, origin, 0),
      to: toWorld(bc, origin, 0),
      radius: 0.028,
      description: 'Rigid slender rod maintaining constant distance from pivot to bob.',
    })

    parts.push({
      id: `bob-${idx + 1}`,
      name: bobLbl ? `Bob (${bobLbl})` : `Pendulum bob${suffix}`,
      kind: 'sphere',
      appearance: entry.bob.color === 'black' ? 'red' : mapTldrawColor(entry.bob.color),
      position: toWorld(bc, origin, 0),
      radius: Number(br.toFixed(3)),
      description: 'Suspended pendulum mass oscillating under gravity.',
    })
  })

  return {
    spec: validateParametricSpec({
      version: 1,
      title: rods.length > 1 ? 'Double pendulum' : 'Simple pendulum',
      parts,
    }),
    confidence: 0.96,
    recognized: 'pendulum',
  }
}

/** Semantic recognizer 2: Spur gear train (circles + radial tooth ticks + optional bore circles). */
function tryRecognizeGears(
  geom: InkRecord[],
  _texts: InkRecord[],
  origin: Vec2Tuple
): VectorLiftResult | null {
  const circles = geom.filter((r) => isNearCircle(r) && r.bounds.w >= 64)
  const lines = geom.filter((r) => (r.kind === 'line' || r.kind === 'draw') && !r.closed)
  if (circles.length === 0 || lines.length < 8) return null

  const candidates = circles.map((c) => ({
    circle: c,
    center: centerOf(c.bounds),
    radiusPx: (c.bounds.w + c.bounds.h) / 4,
    ticks: 0,
  }))

  // Assign each radial tooth tick exclusively to the single best-matching gear rim so
  // ticks near a meshing tangent point are never double-counted by adjacent gears.
  for (const line of lines) {
    const seg = segmentEndpoints(line)
    if (!seg) continue
    const len = dist2(seg[0], seg[1])
    if (len < 3) continue
    const ux = (seg[1][0] - seg[0][0]) / len
    const uy = (seg[1][1] - seg[0][1]) / len

    let bestIdx = -1
    let bestErr = Infinity
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      if (len > c.radiusPx * 0.45) continue
      const d0 = dist2(seg[0], c.center)
      const d1 = dist2(seg[1], c.center)
      const innerD = Math.min(d0, d1)
      const outerD = Math.max(d0, d1)
      const rimErr = Math.abs(innerD - c.radiusPx)
      if (rimErr > 16 || outerD < c.radiusPx - 4) continue
      const midX = (seg[0][0] + seg[1][0]) * 0.5 - c.center[0]
      const midY = (seg[0][1] + seg[1][1]) * 0.5 - c.center[1]
      const midLen = Math.hypot(midX, midY) || 1
      const radialAlign = Math.abs((ux * midX + uy * midY) / midLen)
      if (radialAlign < 0.72) continue
      if (rimErr < bestErr) {
        bestErr = rimErr
        bestIdx = i
      }
    }
    if (bestIdx >= 0) candidates[bestIdx].ticks++
  }

  const gears = candidates
    .filter((c) => c.ticks >= 6)
    .map((c) => ({ ...c, ticks: Math.min(96, Math.max(6, c.ticks)) }))

  if (gears.length === 0) return null
  gears.sort((a, b) => a.center[0] - b.center[0])

  const parts: ParametricPart[] = []
  const appearances: AppearanceToken[] = ['brass', 'steel', 'copper', 'blue']
  gears.forEach((g, idx) => {
    const radius = Number((g.radiusPx / SCALE).toFixed(3))
    const depth = Number(Math.max(0.18, Math.min(0.42, radius * 0.34)).toFixed(3))
    const pos = toWorld(g.center, origin, 0)
    const role = gears.length >= 2 ? (idx === 0 ? 'Driver gear' : idx === gears.length - 1 ? 'Driven gear' : `Idler gear ${idx}`) : 'Spur gear'
    parts.push({
      id: `gear-${idx + 1}`,
      name: `${role} (${g.ticks}T)`,
      kind: 'gear',
      appearance: appearances[idx % appearances.length],
      position: pos,
      axis: 'z',
      radius,
      teeth: g.ticks,
      depth,
      description: `Involute external spur gear with ${g.ticks} teeth.`,
    })
    parts.push({
      id: `shaft-${idx + 1}`,
      name: `Shaft ${idx + 1}`,
      kind: 'cylinder',
      appearance: 'ink',
      from: [pos[0], pos[1], -depth * 1.15],
      to: [pos[0], pos[1], depth * 1.15],
      radius: Number(Math.max(0.06, radius * 0.17).toFixed(3)),
      description: 'Rotating shaft passing through the gear bore.',
    })
  })

  return {
    spec: validateParametricSpec({
      version: 1,
      title: gears.length > 1 ? 'Spur gear train' : 'Spur gear',
      parts,
    }),
    confidence: 0.95,
    recognized: 'gear',
  }
}

const ELEMENT_TOKENS: Record<string, { name: string; appearance: AppearanceToken; radius: number }> = {
  O: { name: 'Oxygen (O)', appearance: 'red', radius: 0.34 },
  H: { name: 'Hydrogen (H)', appearance: 'blue', radius: 0.22 },
  C: { name: 'Carbon (C)', appearance: 'ink', radius: 0.36 },
  N: { name: 'Nitrogen (N)', appearance: 'blue', radius: 0.34 },
  S: { name: 'Sulfur (S)', appearance: 'amber', radius: 0.4 },
  Cl: { name: 'Chlorine (Cl)', appearance: 'green', radius: 0.38 },
}

/** Semantic recognizer 3: Ball-and-stick molecule (element labels O/H/C/N + bond lines). */
function tryRecognizeMolecule(
  geom: InkRecord[],
  texts: InkRecord[],
  origin: Vec2Tuple
): VectorLiftResult | null {
  const atomTexts = texts.filter((t) => t.text && Object.hasOwn(ELEMENT_TOKENS, t.text))
  const lines = geom.filter((r) => (r.kind === 'line' || r.kind === 'draw') && !r.closed)
  if (atomTexts.length < 2 || lines.length < 1) return null

  const circles = geom.filter((r) => isNearCircle(r))
  const atoms = atomTexts.map((t, idx) => {
    const tc = centerOf(t.bounds)
    const hostCircle = circles.find((c) => dist2(tc, centerOf(c.bounds)) < c.bounds.w * 0.7)
    const pt = hostCircle ? centerOf(hostCircle.bounds) : tc
    const info = ELEMENT_TOKENS[t.text!]
    return { id: `atom-${idx + 1}`, symbol: t.text!, info, pt }
  })

  const bonds: Array<{ a: (typeof atoms)[number]; b: (typeof atoms)[number] }> = []
  for (const line of lines) {
    const seg = segmentEndpoints(line)
    if (!seg || dist2(seg[0], seg[1]) < 25) continue
    const nearest = (p: Vec2Tuple) => {
      let best: { atom: (typeof atoms)[number]; d: number } | null = null
      for (const atom of atoms) {
        const d = dist2(p, atom.pt)
        if (d < 85 && (!best || d < best.d)) best = { atom, d }
      }
      return best?.atom ?? null
    }
    const a = nearest(seg[0])
    const b = nearest(seg[1])
    if (a && b && a.id !== b.id && !bonds.some((x) => (x.a.id === a.id && x.b.id === b.id) || (x.a.id === b.id && x.b.id === a.id))) {
      bonds.push({ a, b })
    }
  }

  if (bonds.length === 0) return null

  const parts: ParametricPart[] = []
  for (const atom of atoms) {
    parts.push({
      id: atom.id,
      name: atom.info.name,
      kind: 'sphere',
      appearance: atom.info.appearance,
      position: toWorld(atom.pt, origin, 0),
      radius: atom.info.radius,
      description: `${atom.info.name} atom in 3D molecular geometry.`,
    })
  }
  bonds.forEach((bond, idx) => {
    parts.push({
      id: `bond-${idx + 1}`,
      name: `Covalent bond ${bond.a.symbol}–${bond.b.symbol}`,
      kind: 'cylinder',
      appearance: 'paper',
      from: toWorld(bond.a.pt, origin, 0),
      to: toWorld(bond.b.pt, origin, 0),
      radius: 0.065,
      description: `Shared electron pair bond between ${bond.a.symbol} and ${bond.b.symbol}.`,
    })
  })

  // If lone pairs (••) are drawn above Oxygen (e.g. H2O VSEPR), add two 3D tetrahedral lobes!
  const hasLonePairs = texts.some((t) => t.text && /•{2}|:{1,2}/.test(t.text))
  const oxygen = atoms.find((a) => a.symbol === 'O')
  if (hasLonePairs && oxygen) {
    const op = toWorld(oxygen.pt, origin, 0)
    parts.push(
      {
        id: 'lone-pair-1',
        name: 'Lone pair lobe 1',
        kind: 'capsule',
        appearance: 'glass',
        from: [op[0], op[1] + 0.16, 0.04],
        to: [op[0], op[1] + 0.62, 0.42],
        radius: 0.16,
        description: 'Non-bonding electron pair domain repelling the O–H bonds.',
      },
      {
        id: 'lone-pair-2',
        name: 'Lone pair lobe 2',
        kind: 'capsule',
        appearance: 'glass',
        from: [op[0], op[1] + 0.16, -0.04],
        to: [op[0], op[1] + 0.62, -0.42],
        radius: 0.16,
        description: 'Non-bonding electron pair domain repelling the O–H bonds.',
      }
    )
  }

  const isWater =
    atoms.length === 3 &&
    atoms.filter((a) => a.symbol === 'O').length === 1 &&
    atoms.filter((a) => a.symbol === 'H').length === 2

  return {
    spec: validateParametricSpec({
      version: 1,
      title: isWater ? 'Water molecule · H₂O' : '3D Molecule',
      parts,
    }),
    confidence: 0.94,
    recognized: 'molecule',
  }
}

/** Semantic recognizer 4: Zig-zag coil spring stroke (with optional support & mass block). */
function tryRecognizeSpring(
  geom: InkRecord[],
  _texts: InkRecord[],
  origin: Vec2Tuple
): VectorLiftResult | null {
  const strokes = geom.filter((r) => (r.kind === 'draw' || r.kind === 'line') && !r.closed && r.pts.length >= 8)
  for (const s of strokes) {
    let reversals = 0
    let prevSign = 0
    for (let i = 1; i < s.pts.length; i++) {
      const dx = s.pts[i][0] - s.pts[i - 1][0]
      if (Math.abs(dx) < 3) continue
      const sign = Math.sign(dx)
      if (prevSign !== 0 && sign !== prevSign) reversals++
      prevSign = sign
    }
    if (reversals >= 4 && s.bounds.h > s.bounds.w * 1.1) {
      const topPt: Vec2Tuple = [s.bounds.x + s.bounds.w / 2, s.bounds.y]
      const botPt: Vec2Tuple = [s.bounds.x + s.bounds.w / 2, s.bounds.y + s.bounds.h]
      const coilR = Number(Math.max(0.14, Math.min(0.45, s.bounds.w / (2 * SCALE))).toFixed(3))
      const parts: ParametricPart[] = [
        {
          id: 'spring-coil',
          name: 'Helical spring',
          kind: 'spring',
          appearance: 'steel',
          from: toWorld(topPt, origin, 0),
          to: toWorld(botPt, origin, 0),
          radius: coilR,
          radius2: Number((coilR * 0.15).toFixed(3)),
          coils: Math.min(18, Math.max(5, Math.round(reversals * 0.75))),
          description: 'Helical extension/compression coil spring.',
        },
      ]
      const block = geom.find(
        (r) =>
          (r.kind === 'rectangle' || r.kind === 'geo') &&
          r.id !== s.id &&
          r.bounds.y >= s.bounds.y + s.bounds.h - 24
      )
      if (block) {
        parts.push({
          id: 'mass-block',
          name: 'Suspended mass',
          kind: 'box',
          appearance: mapTldrawColor(block.color === 'black' ? 'blue' : block.color),
          position: toWorld(centerOf(block.bounds), origin, 0),
          size: [
            Number(Math.max(0.25, block.bounds.w / SCALE).toFixed(3)),
            Number(Math.max(0.25, block.bounds.h / SCALE).toFixed(3)),
            Number(Math.max(0.25, Math.min(block.bounds.w, block.bounds.h) / SCALE).toFixed(3)),
          ],
        })
      }
      return {
        spec: validateParametricSpec({
          version: 1,
          title: block ? 'Spring-mass system' : 'Helical spring',
          parts,
        }),
        confidence: 0.9,
        recognized: 'spring',
      }
    }
  }
  return null
}

/**
 * Semantic recognizer 5: Single-cylinder Piston & Crankshaft CAD assembly.
 * Triggered when the circled 2D engineering drawing contains piston/crankshaft/connecting-rod/
 * cylinder-sleeve/flywheel components, producing a precision 6-part mechanical CAD assembly
 * with engineered disassembly axes for piece-by-piece teardown and reassembly challenges.
 */
function tryRecognizePistonAssembly(
  geom: InkRecord[],
  texts: InkRecord[]
): VectorLiftResult | null {
  if (geom.length < 4) return null
  const combinedText = texts
    .map((t) => t.text || '')
    .join(' ')
    .toLowerCase()
  const keywordHits = [
    /\bpiston\b/,
    /\bcrank(?:shaft|pin)?\b/,
    /\b(?:connecting\s*rod|con-?rod)\b/,
    /\b(?:wrist\s*pin|gudgeon)\b/,
    /\bflywheel\b/,
    /\bcylinder\s*(?:sleeve|barrel|liner|wall)\b/,
  ].filter((re) => re.test(combinedText)).length

  if (keywordHits < 2) return null

  return { spec: createPistonAssemblySpec(), confidence: 0.98, recognized: 'piston' }
}

/** Authored six-part reference, also used by versioned guided lessons; no AI generation. */
export function createPistonAssemblySpec(): ParametricAssemblySpec {
  const parts: ParametricPart[] = [
    {
      id: 'flywheel',
      name: 'Flywheel',
      kind: 'gear',
      appearance: 'ink',
      position: [0, -0.78, -0.34],
      axis: 'z',
      teeth: 40,
      radius: 0.72,
      depth: 0.16,
      disassembleOffset: [0, -0.1, -0.82],
      description: 'Heavy rotational inertia disk with starter ring teeth that smooths power pulses.',
    },
    {
      id: 'crankshaft',
      name: 'Crankshaft',
      kind: 'extrude',
      appearance: 'steel',
      position: [0, -0.78, -0.02],
      axis: 'z',
      depth: 0.24,
      polygon: [
        [-0.32, -0.36],
        [0.0, -0.44],
        [0.32, -0.36],
        [0.4, -0.06],
        [0.39, 0.28],
        [0.24, 0.44],
        [0.04, 0.38],
        [-0.18, 0.12],
        [-0.36, -0.08],
      ],
      holes: [
        { x: 0, y: 0, radius: 0.1 },
        { x: 0.22, y: 0.26, radius: 0.07 },
      ],
      disassembleOffset: [0, -0.62, 0.42],
      description: 'Counterweighted crank web and main journal converting connecting-rod thrust into rotary torque.',
    },
    {
      id: 'connecting-rod',
      name: 'Connecting rod',
      kind: 'extrude',
      appearance: 'copper',
      position: [0.11, 0.01, 0],
      axis: 'z',
      rotationDeg: 11.7,
      depth: 0.16,
      polygon: [
        [-0.16, 0.56],
        [-0.1, 0.7],
        [0.1, 0.7],
        [0.16, 0.56],
        [0.1, 0.4],
        [0.14, -0.34],
        [0.25, -0.48],
        [0.24, -0.66],
        [0.1, -0.76],
        [-0.1, -0.76],
        [-0.24, -0.66],
        [-0.25, -0.48],
        [-0.14, -0.34],
        [-0.1, 0.4],
      ],
      holes: [
        { x: 0, y: 0.54, radius: 0.095 },
        { x: 0, y: -0.54, radius: 0.145 },
      ],
      disassembleOffset: [0.85, 0.04, 0.18],
      description: 'Tapered rigid link connecting the reciprocating wrist pin to the rotating crankpin.',
    },
    {
      id: 'wrist-pin',
      name: 'Wrist pin',
      kind: 'cylinder',
      appearance: 'brass',
      from: [0, 0.54, -0.42],
      to: [0, 0.54, 0.42],
      radius: 0.092,
      disassembleOffset: [-0.72, 0.08, 0.72],
      description: 'Hardened gudgeon pin forming the pivot joint between the piston and connecting rod small end.',
    },
    {
      id: 'piston-crown',
      name: 'Piston crown',
      kind: 'lathe',
      appearance: 'steel',
      position: [0, 0.68, 0],
      axis: 'y',
      profile: [
        [0.0, -0.32],
        [0.37, -0.32],
        [0.45, -0.32],
        [0.45, 0.1],
        [0.39, 0.1],
        [0.39, 0.15],
        [0.45, 0.15],
        [0.45, 0.21],
        [0.39, 0.21],
        [0.39, 0.26],
        [0.45, 0.26],
        [0.45, 0.34],
        [0.38, 0.36],
        [0.22, 0.31],
        [0.0, 0.31],
      ],
      disassembleOffset: [-0.75, 0.46, 0.1],
      description: 'Reciprocating machined piston head with dual compression ring grooves that capture gas pressure.',
    },
    {
      id: 'cylinder-sleeve',
      name: 'Cylinder sleeve',
      kind: 'lathe',
      appearance: 'glass',
      position: [0, 0.68, 0],
      axis: 'y',
      profile: [
        [0.5, -0.52],
        [0.62, -0.52],
        [0.62, -0.42],
        [0.56, -0.42],
        [0.56, -0.26],
        [0.67, -0.26],
        [0.67, -0.18],
        [0.56, -0.18],
        [0.56, -0.02],
        [0.67, -0.02],
        [0.67, 0.06],
        [0.56, 0.06],
        [0.56, 0.22],
        [0.67, 0.22],
        [0.67, 0.3],
        [0.56, 0.3],
        [0.56, 0.44],
        [0.68, 0.44],
        [0.68, 0.56],
        [0.5, 0.56],
        [0.5, -0.52],
      ],
      disassembleOffset: [0, 0.82, 0],
      description: 'Finned outer cylinder barrel that guides linear piston travel and dissipates heat.',
    },
  ]

  return validateParametricSpec({ version: 1, title: 'Piston & crankshaft assembly', parts })
}

/**
 * Decides whether a selection is better served by hardened raster contour extrusion (`diagram2d.ts`)
 * rather than vector lift — specifically when it contains an uploaded `image` shape OR a large
 * nested silhouette blueprint (like a freehand flange with bolt holes).
 */
export function shouldUseRaster(records: InkRecord[]): boolean {
  if (records.some((r) => r.kind === 'image')) return true
  const geom = records.filter(
    (r) => r.kind !== 'text' && r.kind !== 'note' && r.kind !== 'arrow'
  )
  if (geom.length === 0) return false
  const closed = geom.filter((r) => r.closed && r.kind === 'draw')
  if (closed.length < 2) return false
  const box = overallBounds(geom)
  const boxArea = box.w * box.h
  const outer = closed.find((c) => c.bounds.w * c.bounds.h >= boxArea * 0.3)
  if (!outer) return false
  const hasInnerLoop = closed.some(
    (c) =>
      c.id !== outer.id &&
      c.bounds.x >= outer.bounds.x &&
      c.bounds.y >= outer.bounds.y &&
      c.bounds.x + c.bounds.w <= outer.bounds.x + outer.bounds.w &&
      c.bounds.y + c.bounds.h <= outer.bounds.y + outer.bounds.h
  )
  return hasInnerLoop
}

/**
 * Converts tldraw vector records into a clean, multi-part 3D parametric assembly completely offline.
 * Runs high-precision semantic recognizers first (pendulum, spur gears, molecule, spring), then
 * falls back to a clean generic vector lift that excludes text/note/arrow annotations.
 */
export function liftToSpec(records: InkRecord[]): VectorLiftResult | null {
  const texts = records.filter((r) => r.kind === 'text' || r.kind === 'note')
  const geom = records.filter(
    (r) => r.kind !== 'text' && r.kind !== 'note' && r.kind !== 'arrow' && r.kind !== 'image'
  )
  if (geom.length === 0) return null

  const bounds = overallBounds(geom)
  const origin = centerOf(bounds)

  // Semantic recognizers (high precision, textbook-grade multi-part CAD)
  const piston = tryRecognizePistonAssembly(geom, texts)
  if (piston) return piston
  const pendulum = tryRecognizePendulum(geom, texts, origin)
  if (pendulum) return pendulum
  const gears = tryRecognizeGears(geom, texts, origin)
  if (gears) return gears
  const molecule = tryRecognizeMolecule(geom, texts, origin)
  if (molecule) return molecule
  const spring = tryRecognizeSpring(geom, texts, origin)
  if (spring) return spring

  // Generic vector lift: drop hatch ticks into a beam, skip faint grey construction lines, lift ink cleanly.
  const lines = geom.filter((r) => (r.kind === 'line' || r.kind === 'draw') && !r.closed)
  const hatch = detectHatchSupport(lines)
  const skipIds = new Set<string>(hatch ? [hatch.bar.id, ...hatch.ticks.map((t) => t.id)] : [])

  const parts: ParametricPart[] = []
  if (hatch) {
    const barW = Math.max(0.8, Math.abs(hatch.barEndpoints[1][0] - hatch.barEndpoints[0][0]) / SCALE)
    const barCenter: Vec2Tuple = [
      (hatch.barEndpoints[0][0] + hatch.barEndpoints[1][0]) / 2,
      (hatch.barEndpoints[0][1] + hatch.barEndpoints[1][1]) / 2,
    ]
    parts.push({
      id: 'support-beam',
      name: 'Support beam',
      kind: 'box',
      appearance: 'steel',
      position: toWorld(barCenter, origin, 0),
      size: [Number(barW.toFixed(3)), 0.12, 0.3],
    })
  }

  let idx = 0
  for (const r of geom) {
    if (skipIds.has(r.id) || parts.length >= 36) continue
    // Drop grey/dashed construction lines in generic lift.
    if (!r.closed && (r.color === 'grey' || r.dash === 'dashed' || r.dash === 'dotted')) continue

    idx++
    const rc = centerOf(r.bounds)
    const lbl = nearbyLabel(rc, texts, Math.max(r.bounds.w, r.bounds.h) * 0.7 + 42, /^[A-Za-z0-9_+-]{1,12}$/)
    const appearance = mapTldrawColor(r.color)

    if (isNearCircle(r)) {
      const rad = Number(Math.max(0.08, (r.bounds.w + r.bounds.h) / (4 * SCALE)).toFixed(3))
      parts.push(
        r.filled
          ? {
              id: `sphere-${idx}`,
              name: lbl ? `Sphere (${lbl})` : `Sphere ${idx}`,
              kind: 'sphere',
              appearance,
              position: toWorld(rc, origin, 0),
              radius: rad,
            }
          : {
              id: `ring-${idx}`,
              name: lbl ? `Ring (${lbl})` : `Ring ${idx}`,
              kind: 'torus',
              appearance,
              position: toWorld(rc, origin, 0),
              axis: 'z',
              radius: rad,
              radius2: Number(Math.max(0.025, Math.min(0.08, rad * 0.14)).toFixed(3)),
            }
      )
      continue
    }

    if (r.kind === 'rectangle') {
      const w = Number(Math.max(0.12, r.bounds.w / SCALE).toFixed(3))
      const h = Number(Math.max(0.12, r.bounds.h / SCALE).toFixed(3))
      const d = Number(Math.max(0.16, Math.min(w, h) * 0.45).toFixed(3))
      parts.push({
        id: `block-${idx}`,
        name: lbl ? `Block (${lbl})` : `Block ${idx}`,
        kind: 'box',
        appearance,
        position: toWorld(rc, origin, 0),
        size: [w, h, d],
      })
      continue
    }

    if (r.closed && r.pts.length >= 3) {
      const poly: Vec2Tuple[] = r.pts.slice(0, 48).map((p) => [
        Number(((p[0] - rc[0]) / SCALE).toFixed(4)),
        Number((-(p[1] - rc[1]) / SCALE).toFixed(4)),
      ])
      parts.push({
        id: `plate-${idx}`,
        name: lbl ? `Solid (${lbl})` : `Solid ${idx}`,
        kind: 'extrude',
        appearance,
        position: toWorld(rc, origin, 0),
        axis: 'z',
        polygon: poly,
        depth: 0.24,
      })
      continue
    }

    if (r.pts.length >= 2) {
      const worldPts = r.pts.slice(0, 48).map((p) => toWorld(p, origin, 0))
      const first = worldPts[0]
      const last = worldPts[worldPts.length - 1]
      const rad = strokeRadius(r.size)
      if (worldPts.length === 2) {
        if (Math.hypot(last[0] - first[0], last[1] - first[1], last[2] - first[2]) < 0.02) continue
        parts.push({
          id: `rod-${idx}`,
          name: lbl ? `Member (${lbl})` : `Member ${idx}`,
          kind: 'cylinder',
          appearance,
          from: first,
          to: last,
          radius: rad,
        })
      } else {
        parts.push({
          id: `tube-${idx}`,
          name: lbl ? `Path (${lbl})` : `Path ${idx}`,
          kind: 'tube',
          appearance,
          points: worldPts,
          radius: rad,
        })
      }
    }
  }

  if (parts.length === 0) return null

  return {
    spec: validateParametricSpec({
      version: 1,
      title: '3D Sketch model',
      parts,
    }),
    confidence: 0.65,
    recognized: null,
  }
}
