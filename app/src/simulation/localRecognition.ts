import type { Editor } from 'tldraw'
import { extractInk, type InkBounds, type InkRecord } from '../pearce/vectorLift'
import type { ScientificScene } from './contracts'
import { validateScientificScene } from './validation'

export interface LocalSimulationRecognition {
  family: 'pendulum' | 'gears' | 'spring'
  scene: ScientificScene
  confidence: number
  summary: string
}

const COLOR_MAP: Record<string, string> = {
  red: '#c84b31',
  'light-red': '#d46a55',
  blue: '#3265b0',
  'light-blue': '#5282c8',
  violet: '#6d54a3',
  'light-violet': '#8c72c4',
  green: '#2d784a',
  'light-green': '#4f996c',
  orange: '#c97434',
  yellow: '#c7a02c',
  grey: '#66707c',
  black: '#2e5b84',
}

function hexColor(tldrawColor: string, fallback: string): string {
  return COLOR_MAP[tldrawColor] || fallback
}

function centerOf(b: InkBounds): [number, number] {
  return [b.x + b.w / 2, b.y + b.h / 2]
}

function isNearCircle(r: InkRecord): boolean {
  if (r.kind === 'ellipse') {
    const ratio = Math.min(r.bounds.w, r.bounds.h) / Math.max(r.bounds.w, r.bounds.h, 1)
    return ratio >= 0.7
  }
  if (!r.closed || r.pts.length < 8) return false
  const ratio = Math.min(r.bounds.w, r.bounds.h) / Math.max(r.bounds.w, r.bounds.h, 1)
  if (ratio < 0.7) return false
  const [cx, cy] = centerOf(r.bounds)
  const expected = (r.bounds.w + r.bounds.h) / 4
  let err = 0
  for (const p of r.pts) err += Math.abs(Math.hypot(p[0] - cx, p[1] - cy) - expected)
  return err / (r.pts.length * Math.max(expected, 1)) < 0.24
}

function isStraightish(r: InkRecord): boolean {
  if (r.kind === 'line') return true
  if (r.kind !== 'draw' || r.closed || r.pts.length < 2) return false
  const a = r.pts[0]
  const b = r.pts[r.pts.length - 1]
  const chord = Math.hypot(b[0] - a[0], b[1] - a[1])
  if (chord < 24) return false
  let path = 0
  for (let i = 1; i < r.pts.length; i++) {
    path += Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1])
  }
  return path / chord < 1.2
}

function isZigzagCoil(r: InkRecord): boolean {
  if (r.kind !== 'draw' || r.closed || r.pts.length < 7) return false
  if (r.bounds.h < 40 || r.bounds.w < 10) return false
  let turns = 0
  let prevDx = 0
  for (let i = 1; i < r.pts.length; i++) {
    const dx = r.pts[i][0] - r.pts[i - 1][0]
    if (Math.abs(dx) < 3) continue
    if (prevDx !== 0 && Math.sign(dx) !== Math.sign(prevDx)) turns++
    prevDx = dx
  }
  return turns >= 4
}

function parseNumberHint(text: string, pattern: RegExp, min: number, max: number): number | null {
  const match = text.match(pattern)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value) || value < min || value > max) return null
  return value
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

function buildPendulumScene(
  pivot: [number, number],
  bobs: Array<{ center: [number, number]; radiusPx: number; color: string }>,
  allText: string
): LocalSimulationRecognition | null {
  if (bobs.length < 1 || bobs.length > 2) return null

  // Scale drawn length into realistic SI metres [0.4, 2.8] (or honour explicit L = ... m note).
  const drawnLength1Px = Math.hypot(bobs[0].center[0] - pivot[0], bobs[0].center[1] - pivot[1])
  if (drawnLength1Px < 35) return null

  const notedLength = parseNumberHint(allText, /\bL\s*=\s*(\d+(?:\.\d+)?)\s*m?\b/i, 0.2, 4.5)
  const notedGravity = parseNumberHint(allText, /\bg\s*=\s*(\d+(?:\.\d+)?)/i, 0.5, 40)
  const notedMass = parseNumberHint(allText, /\bm\s*=\s*(\d+(?:\.\d+)?)\s*(?:kg)?\b/i, 0.1, 15)
  const notedAngleDeg = parseNumberHint(allText, /(?:θ|theta|angle)\s*=\s*(-?\d+(?:\.\d+)?)\s*°?/i, -160, 160)

  const gravity = round3(notedGravity ?? 9.81)
  const mass1 = round3(notedMass ?? 1)
  const length1 = round3(
    notedLength ?? Math.max(0.55, Math.min(2.4, drawnLength1Px / 165))
  )

  // Page coordinates have +Y downward; world coordinates have +Y upward.
  const dx1 = bobs[0].center[0] - pivot[0]
  const dy1 = bobs[0].center[1] - pivot[1] // positive downwards
  let angle1 = Math.atan2(dx1, Math.max(1e-3, dy1))
  if (notedAngleDeg !== null) {
    angle1 = (notedAngleDeg * Math.PI) / 180
  } else if (Math.abs(angle1) < 0.08) {
    // Give a small initial release angle if drawn almost dead vertical so the pendulum visibly swings.
    angle1 = (24 * Math.PI) / 180
  }
  angle1 = Math.max(-2.6, Math.min(2.6, angle1))

  const angle1Deg = Math.round((angle1 * 180) / Math.PI)
  const snappedAngle1 = (angle1Deg * Math.PI) / 180

  const anchorY = 1.6
  const bob1X = round3(length1 * Math.sin(snappedAngle1))
  const bob1Y = round3(anchorY - length1 * Math.cos(snappedAngle1))
  const bob1Radius = round3(Math.max(0.08, Math.min(0.22, (bobs[0].radiusPx / drawnLength1Px) * length1)))
  const bob1Color = hexColor(bobs[0].color, '#c84b31')

  const isDouble = bobs.length === 2
  const objects: ScientificScene['objects'] = [
    { id: 'anchor', kind: 'anchor', position: [0, anchorY, 0], label: 'Pivot' },
    {
      id: 'bob-1',
      kind: 'bob',
      position: [bob1X, bob1Y, 0],
      mass: mass1,
      radius: bob1Radius,
      color: bob1Color,
      label: isDouble ? 'Upper bob' : 'Bob',
    },
  ]
  const connections: ScientificScene['connections'] = [
    { id: 'rod-1', kind: 'rod', from: 'anchor', to: 'bob-1', length: length1 },
  ]

  if (isDouble) {
    const drawnLength2Px = Math.hypot(
      bobs[1].center[0] - bobs[0].center[0],
      bobs[1].center[1] - bobs[0].center[1]
    )
    const length2 = round3(Math.max(0.45, Math.min(2.2, (drawnLength2Px / drawnLength1Px) * length1)))
    const angle2 = Math.atan2(
      bobs[1].center[0] - bobs[0].center[0],
      Math.max(1e-3, bobs[1].center[1] - bobs[0].center[1])
    )
    const bob2X = round3(bob1X + length2 * Math.sin(angle2))
    const bob2Y = round3(bob1Y - length2 * Math.cos(angle2))
    objects.push({
      id: 'bob-2',
      kind: 'bob',
      position: [bob2X, bob2Y, 0],
      mass: round3(mass1 * 0.85),
      radius: round3(Math.max(0.07, Math.min(0.2, bob1Radius * 0.92))),
      color: hexColor(bobs[1].color, '#3265b0'),
      label: 'Lower bob',
    })
    connections.push({ id: 'rod-2', kind: 'rod', from: 'bob-1', to: 'bob-2', length: length2 })
  }

  const scene = validateScientificScene({
    version: 2,
    family: 'pendulum',
    id: `local-pendulum-${crypto.randomUUID().slice(0, 8)}`,
    title: isDouble ? 'Double pendulum · local recognition' : 'Simple pendulum · local recognition',
    gravity,
    objects,
    connections,
    parameters: [
      {
        id: 'param-length',
        label: 'Rod length',
        targetId: 'rod-1',
        property: 'length',
        control: 'slider',
        unit: 'm',
        value: length1,
        min: 0.25,
        max: 3.0,
        step: 0.05,
      },
      {
        id: 'param-gravity',
        label: 'Gravity',
        property: 'gravity',
        control: 'slider',
        unit: 'm/s²',
        value: gravity,
        min: 0.5,
        max: 25,
        step: 0.1,
      },
      {
        id: 'param-mass',
        label: 'Bob mass',
        targetId: 'bob-1',
        property: 'mass',
        control: 'slider',
        unit: 'kg',
        value: mass1,
        min: 0.2,
        max: 10,
        step: 0.1,
      },
      {
        id: 'param-angle',
        label: 'Release angle',
        targetId: 'bob-1',
        property: 'initialAngle',
        control: 'slider',
        unit: '°',
        value: angle1Deg,
        min: -150,
        max: 150,
        step: 1,
      },
    ],
    measurements: [
      { id: 'm-angle', label: 'Angle', property: 'angle', targetId: 'bob-1', unit: '°' },
      ...(!isDouble
        ? [{ id: 'm-period', label: 'Period (T)', property: 'period', unit: 's' }]
        : []),
      { id: 'm-ke', label: 'Kinetic energy', property: 'kinetic', unit: 'J' },
      { id: 'm-pe', label: 'Potential energy', property: 'potential', unit: 'J' },
      { id: 'm-total', label: 'Total energy', property: 'totalEnergy', unit: 'J' },
    ],
    annotations: [
      {
        id: 'ann-bob',
        targetId: 'bob-1',
        title: isDouble ? 'Coupled swing' : 'Restoring torque',
        text: isDouble
          ? 'Recognized locally from your sketch — double pendulum exhibits sensitive nonlinear motion.'
          : `Recognized locally from your sketch (L = ${length1} m, θ₀ = ${angle1Deg}°).`,
        offset: [0.32, 0.12, 0],
        priority: 1,
        measurementId: isDouble ? 'm-angle' : 'm-period',
      },
    ],
    assumptions: [
      'Recognized locally on-device from drawn ink geometry (no cloud call).',
      'Motion is confined to a vertical XY plane with a fixed frictionless pivot and rigid massless link.',
    ],
  })

  return {
    family: 'pendulum',
    scene,
    confidence: 0.9,
    summary: isDouble
      ? `Recognized a double pendulum locally from your sketch (${length1} m upper rod, ${angle1Deg}° release angle).`
      : `Recognized a simple pendulum locally from your sketch (L = ${length1} m, θ₀ = ${angle1Deg}°, g = ${gravity} m/s²).`,
  }
}

function tryRecognizePendulum(records: InkRecord[], allText: string): LocalSimulationRecognition | null {
  const circles = records.filter(
    (r) => isNearCircle(r) && r.bounds.w >= 14 && r.bounds.w <= 150
  )
  const lines = records.filter((r) => isStraightish(r))
  if (!circles.length || !lines.length) return null

  const sortedCircles = [...circles].sort((a, b) => a.bounds.y - b.bounds.y)
  const candidateBob = sortedCircles[sortedCircles.length - 1]
  const bobCenter = centerOf(candidateBob.bounds)
  const bobRadius = (candidateBob.bounds.w + candidateBob.bounds.h) / 4

  // Find a rod whose lower end meets the bob and whose upper end is clearly above it.
  let bestRod: { top: [number, number]; bottom: [number, number]; length: number } | null = null
  for (const line of lines) {
    if (line.pts.length < 2) continue
    const a = line.pts[0]
    const b = line.pts[line.pts.length - 1]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len < 42) continue
    const [top, bottom] = a[1] < b[1] ? [a, b] : [b, a]
    // Reject nearly horizontal lines (those are ceilings/supports).
    if (bottom[1] - top[1] < len * 0.35) continue
    const distToBob = Math.hypot(bottom[0] - bobCenter[0], bottom[1] - bobCenter[1])
    if (distToBob <= bobRadius * 2.2 + 26) {
      if (!bestRod || len > bestRod.length) {
        bestRod = { top, bottom, length: len }
      }
    }
  }

  // Check for double pendulum: two bobs stacked vertically with two connecting rods.
  if (sortedCircles.length >= 2) {
    const upper = sortedCircles[sortedCircles.length - 2]
    const lower = sortedCircles[sortedCircles.length - 1]
    const upperC = centerOf(upper.bounds)
    const lowerC = centerOf(lower.bounds)
    if (lowerC[1] - upperC[1] > 35 && Math.abs(upper.bounds.w - lower.bounds.w) < 40) {
      let upperRodTop: [number, number] | null = null
      let hasLowerRod = false
      for (const line of lines) {
        if (line.pts.length < 2) continue
        const a = line.pts[0]
        const b = line.pts[line.pts.length - 1]
        const [top, bottom] = a[1] < b[1] ? [a, b] : [b, a]
        if (bottom[1] - top[1] < 24) continue
        const rUpper = (upper.bounds.w + upper.bounds.h) / 4
        const rLower = (lower.bounds.w + lower.bounds.h) / 4
        if (
          Math.hypot(top[0] - upperC[0], top[1] - upperC[1]) <= rUpper * 2.2 + 22 &&
          Math.hypot(bottom[0] - lowerC[0], bottom[1] - lowerC[1]) <= rLower * 2.2 + 22
        ) {
          hasLowerRod = true
        } else if (Math.hypot(bottom[0] - upperC[0], bottom[1] - upperC[1]) <= rUpper * 2.2 + 22) {
          upperRodTop = top
        }
      }
      if (upperRodTop && hasLowerRod) {
        return buildPendulumScene(
          upperRodTop,
          [
            { center: upperC, radiusPx: (upper.bounds.w + upper.bounds.h) / 4, color: upper.color },
            { center: lowerC, radiusPx: (lower.bounds.w + lower.bounds.h) / 4, color: lower.color },
          ],
          allText
        )
      }
    }
  }

  if (!bestRod) return null
  return buildPendulumScene(
    bestRod.top,
    [{ center: bobCenter, radiusPx: bobRadius, color: candidateBob.color }],
    allText
  )
}

function tryRecognizeGears(records: InkRecord[], allText: string): LocalSimulationRecognition | null {
  const circles = records.filter(
    (r) => isNearCircle(r) && r.bounds.w >= 34 && r.bounds.h >= 34
  )
  if (circles.length < 2) return null

  // Deduplicate concentric hub circles: keep the outer pitch circle for each distinct center.
  const sorted = [...circles].sort((a, b) => b.bounds.w - a.bounds.w)
  const bodies: InkRecord[] = []
  for (const c of sorted) {
    const cc = centerOf(c.bounds)
    const r = (c.bounds.w + c.bounds.h) / 4
    const nested = bodies.some((parent) => {
      const pc = centerOf(parent.bounds)
      const pr = (parent.bounds.w + parent.bounds.h) / 4
      return Math.hypot(cc[0] - pc[0], cc[1] - pc[1]) < pr * 0.65 && r < pr * 0.72
    })
    if (!nested) bodies.push(c)
  }
  if (bodies.length < 2) return null

  // Sort left-to-right so Gear 1 is the leftmost driver.
  bodies.sort((a, b) => centerOf(a.bounds)[0] - centerOf(b.bounds)[0])
  const selected = bodies.slice(0, 4)

  // Check if at least one adjacent pair is close enough to mesh (or text explicitly mentions gears/teeth).
  const mentionsGears = /\b(gear|teeth|tooth|rpm|ratio|meshing|\d+\s*t\b)/i.test(allText)
  let closePairs = 0
  for (let i = 0; i < selected.length - 1; i++) {
    const c1 = centerOf(selected[i].bounds)
    const c2 = centerOf(selected[i + 1].bounds)
    const r1 = (selected[i].bounds.w + selected[i].bounds.h) / 4
    const r2 = (selected[i + 1].bounds.w + selected[i + 1].bounds.h) / 4
    const d = Math.hypot(c2[0] - c1[0], c2[1] - c1[1])
    if (d <= (r1 + r2) * 1.55 && d >= (r1 + r2) * 0.6) closePairs++
  }

  // Count radial tick marks around each gear circle.
  const shortTicks = records.filter((r) => {
    if (!isStraightish(r)) return false
    const len = Math.hypot(r.bounds.w, r.bounds.h)
    return len >= 6 && len <= 40
  })

  if (closePairs === 0 && !mentionsGears && shortTicks.length < 6) return null

  // Extract explicit tooth counts from notes if written (e.g. "20T", "40 teeth")
  const textTeeth = [...allText.matchAll(/\b(\d{1,3})\s*(?:T\b|teeth\b)/gi)]
    .map((m) => Number(m[1]))
    .filter((n) => n >= 8 && n <= 120)

  const notedRpm = parseNumberHint(allText, /\b(\d+(?:\.\d+)?)\s*rpm\b/i, 5, 1200) ?? 60

  const radiiPx = selected.map((b) => (b.bounds.w + b.bounds.h) / 4)
  const baseRadiusPx = Math.min(...radiiPx)

  // Determine consistent integer tooth counts matching pitch radii (constant module!).
  const baseTeeth = textTeeth[0] ?? 20
  const teethList = selected.map((_, idx) => {
    if (idx < textTeeth.length) return Math.round(textTeeth[idx])
    const scaled = Math.round((radiiPx[idx] / baseRadiusPx) * baseTeeth)
    return Math.max(8, Math.min(120, scaled))
  })

  // Shared tooth module in metres so pitch circles meet with mathematical exactness.
  const maxTeeth = Math.max(...teethList)
  const moduleM = Math.min(0.032, 0.85 / maxTeeth)
  const pitchRadii = teethList.map((z) => round3(z * moduleM))

  // Place gears along the drawn chain directions while guaranteeing exact center distance r_i + r_{i+1}.
  const positions: Array<[number, number, number]> = [[0, 0, 0]]
  for (let i = 1; i < selected.length; i++) {
    const prevDrawn = centerOf(selected[i - 1].bounds)
    const currDrawn = centerOf(selected[i].bounds)
    const dx = currDrawn[0] - prevDrawn[0]
    const dy = -(currDrawn[1] - prevDrawn[1]) // flip Y to world-up
    const dist = Math.hypot(dx, dy) || 1
    const ux = dx / dist
    const uy = dy / dist
    const reqDist = pitchRadii[i - 1] + pitchRadii[i]
    const prevPos = positions[i - 1]
    positions.push([
      round3(prevPos[0] + ux * reqDist),
      round3(prevPos[1] + uy * reqDist),
      0,
    ])
  }

  // Recenter the gear train horizontally around x = 0.
  const meanX = positions.reduce((sum, p) => sum + p[0], 0) / positions.length
  const meanY = positions.reduce((sum, p) => sum + p[1], 0) / positions.length
  const centered = positions.map(
    (p): [number, number, number] => [round3(p[0] - meanX), round3(p[1] - meanY), 0]
  )

  const palette = ['#2e5b84', '#c2593f', '#2d784a', '#b5862e']
  const objects: ScientificScene['objects'] = selected.map((body, idx) => ({
    id: `gear-${idx + 1}`,
    kind: 'gear',
    position: centered[idx],
    radius: pitchRadii[idx],
    teeth: teethList[idx],
    thickness: 0.14,
    color: hexColor(body.color, palette[idx % palette.length]),
    driver: idx === 0,
    rpm: idx === 0 ? notedRpm : 0,
    driveEnabled: true,
    label: idx === 0 ? `Driver (${teethList[idx]}T)` : `Driven ${idx} (${teethList[idx]}T)`,
  }))

  const connections: ScientificScene['connections'] = []
  for (let i = 0; i < selected.length - 1; i++) {
    connections.push({
      id: `mesh-${i + 1}`,
      kind: 'mesh',
      from: `gear-${i + 1}`,
      to: `gear-${i + 2}`,
    })
  }

  const lastId = `gear-${selected.length}`
  const ratioText = `${teethList[selected.length - 1]}:${teethList[0]}`
  const scene = validateScientificScene({
    version: 2,
    family: 'gears',
    id: `local-gears-${crypto.randomUUID().slice(0, 8)}`,
    title: `Spur gear train (${teethList.join('T / ')}T) · local recognition`,
    gravity: 9.81,
    objects,
    connections,
    parameters: [
      {
        id: 'param-driver-rpm',
        label: 'Driver speed',
        targetId: 'gear-1',
        property: 'rpm',
        control: 'slider',
        unit: 'rpm',
        value: notedRpm,
        min: -240,
        max: 240,
        step: 5,
      },
      {
        id: 'param-driver-teeth',
        label: 'Driver teeth',
        targetId: 'gear-1',
        property: 'teeth',
        control: 'slider',
        unit: 'teeth',
        value: teethList[0],
        min: 8,
        max: 64,
        step: 1,
      },
      {
        id: 'param-driven-teeth',
        label: 'Driven teeth',
        targetId: lastId,
        property: 'teeth',
        control: 'slider',
        unit: 'teeth',
        value: teethList[selected.length - 1],
        min: 8,
        max: 80,
        step: 1,
      },
      {
        id: 'param-drive-enabled',
        label: 'Motor drive',
        targetId: 'gear-1',
        property: 'driveEnabled',
        control: 'toggle',
        value: true,
      },
    ],
    measurements: [
      { id: 'm-driver-rpm', label: 'Driver speed', property: 'rpm', targetId: 'gear-1', unit: 'rpm' },
      { id: 'm-output-rpm', label: 'Output speed', property: 'rpm', targetId: lastId, unit: 'rpm' },
      { id: 'm-ratio', label: 'Gear ratio', property: 'ratio', targetId: lastId, unit: '' },
    ],
    annotations: [
      {
        id: 'ann-mesh',
        targetId: lastId,
        title: `Ratio ${ratioText}`,
        text: `Recognized ${selected.length} meshing spur gears locally from your sketch (${teethList.join('T → ')}T).`,
        offset: [0.35, 0.35, 0],
        priority: 1,
        measurementId: 'm-output-rpm',
      },
    ],
    assumptions: [
      'Recognized locally on-device from drawn gear geometry and labels (no cloud call).',
      'Coplanar external involute spur gears with ideal no-slip pitch-circle meshing.',
    ],
  })

  return {
    family: 'gears',
    scene,
    confidence: 0.88,
    summary: `Recognized a ${teethList.join('T / ')}T spur gear train locally from your sketch (driver ${notedRpm} rpm).`,
  }
}

function tryRecognizeSpring(records: InkRecord[], allText: string): LocalSimulationRecognition | null {
  const coil = records.find(isZigzagCoil)
  const block = records.find(
    (r) =>
      (r.kind === 'rectangle' || (r.kind === 'geo' && !isNearCircle(r))) &&
      r.bounds.w >= 20 &&
      r.bounds.h >= 16
  )
  const mentionsSpring = /\b(spring|hooke|stiffness|oscillator|k\s*=)/i.test(allText)
  if (!coil && !(mentionsSpring && block)) return null

  const stiffness = round3(parseNumberHint(allText, /\bk\s*=\s*(\d+(?:\.\d+)?)/i, 1, 400) ?? 28)
  const mass = round3(parseNumberHint(allText, /\bm\s*=\s*(\d+(?:\.\d+)?)/i, 0.1, 15) ?? 1.2)
  const damping = round3(parseNumberHint(allText, /\b(?:c|damping)\s*=\s*(\d+(?:\.\d+)?)/i, 0, 30) ?? 0.35)
  const restLength = 0.85
  const gravity = 9.81
  const anchorY = 1.65
  const initialStretch = 0.32
  const blockY = round3(anchorY - restLength - (mass * gravity) / stiffness - initialStretch)

  const scene = validateScientificScene({
    version: 2,
    family: 'spring',
    id: `local-spring-${crypto.randomUUID().slice(0, 8)}`,
    title: 'Spring–mass oscillator · local recognition',
    gravity,
    objects: [
      { id: 'anchor', kind: 'anchor', position: [0, anchorY, 0], label: 'Fixed support' },
      {
        id: 'block-1',
        kind: 'block',
        position: [0, Math.min(anchorY - 0.3, Math.max(-2.5, blockY)), 0],
        mass,
        size: [0.34, 0.28, 0.34],
        color: block ? hexColor(block.color, '#2e5b84') : '#2e5b84',
        label: 'Mass block',
      },
    ],
    connections: [
      {
        id: 'spring-1',
        kind: 'spring',
        from: 'anchor',
        to: 'block-1',
        stiffness,
        damping,
        restLength,
      },
    ],
    parameters: [
      {
        id: 'param-k',
        label: 'Spring stiffness (k)',
        targetId: 'spring-1',
        property: 'stiffness',
        control: 'slider',
        unit: 'N/m',
        value: stiffness,
        min: 2,
        max: 150,
        step: 1,
      },
      {
        id: 'param-mass',
        label: 'Block mass (m)',
        targetId: 'block-1',
        property: 'mass',
        control: 'slider',
        unit: 'kg',
        value: mass,
        min: 0.2,
        max: 10,
        step: 0.1,
      },
      {
        id: 'param-damping',
        label: 'Damping',
        targetId: 'spring-1',
        property: 'damping',
        control: 'slider',
        unit: 'N·s/m',
        value: damping,
        min: 0,
        max: 10,
        step: 0.05,
      },
    ],
    measurements: [
      { id: 'm-period', label: 'Natural period', property: 'period', unit: 's' },
      { id: 'm-disp', label: 'Displacement', property: 'displacement', targetId: 'block-1', unit: 'm' },
      { id: 'm-ke', label: 'Kinetic energy', property: 'kinetic', unit: 'J' },
      { id: 'm-pe', label: 'Potential energy', property: 'potential', unit: 'J' },
    ],
    annotations: [
      {
        id: 'ann-spring',
        targetId: 'block-1',
        title: 'Hooke’s law',
        text: `Recognized locally from your sketch (k = ${stiffness} N/m, m = ${mass} kg).`,
        offset: [0.36, 0.1, 0],
        priority: 1,
        measurementId: 'm-period',
      },
    ],
    assumptions: [
      'Recognized locally on-device from drawn spring–mass sketch (no cloud call).',
      'Linear Hooke spring with vertical 1-DOF motion and viscous damping.',
    ],
  })

  return {
    family: 'spring',
    scene,
    confidence: 0.86,
    summary: `Recognized a spring–mass oscillator locally from your sketch (k = ${stiffness} N/m, m = ${mass} kg).`,
  }
}

/** Pure, testable local diagram recognizer for offline Physics Workshop simulations. */
export function recognizeSimulationFromInk(
  records: InkRecord[],
  prompt = ''
): LocalSimulationRecognition | null {
  if (!records.length) return null
  const textParts = records
    .filter((r) => (r.kind === 'text' || r.kind === 'note') && r.text)
    .map((r) => r.text!)
  const allText = `${prompt}\n${textParts.join('\n')}`

  // Priority order: explicit spring coil -> gear train -> pendulum.
  const spring = tryRecognizeSpring(records, allText)
  if (spring) return spring

  const gears = tryRecognizeGears(records, allText)
  if (gears) return gears

  const pendulum = tryRecognizePendulum(records, allText)
  if (pendulum) return pendulum

  return null
}

/** Extracts ink from tldraw and recognizes supported diagram families locally with zero cloud calls. */
export function recognizeLocalSimulationScene(
  editor: Editor,
  shapeIds: string[],
  prompt = ''
): LocalSimulationRecognition | null {
  const records = extractInk(editor, shapeIds)
  return recognizeSimulationFromInk(records, prompt)
}
