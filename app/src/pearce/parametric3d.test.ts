import test from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'
import {
  buildParametricAssembly,
  validateParametricSpec,
  type ParametricAssemblySpec,
} from './parametric3d'
import { liftToSpec, shouldUseRaster, type InkRecord } from './vectorLift'
import { analyzeDiagram, DEFAULT_DIAGRAM_PARAMS } from './diagram2d'

function lineRec(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color = 'black',
  dash = 'draw'
): InkRecord {
  const minX = Math.min(x1, x2)
  const minY = Math.min(y1, y2)
  return {
    id,
    kind: 'line',
    pts: [
      [x1, y1],
      [x2, y2],
    ],
    bounds: { x: minX, y: minY, w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) },
    closed: false,
    filled: false,
    color,
    dash,
    size: 's',
  }
}

function ellipseRec(
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
  color = 'black',
  filled = false
): InkRecord {
  return {
    id,
    kind: 'ellipse',
    pts: [],
    bounds: { x, y, w, h },
    closed: true,
    filled,
    color,
    dash: 'draw',
    size: 's',
  }
}

function textRec(id: string, x: number, y: number, text: string, color = 'blue'): InkRecord {
  return {
    id,
    kind: 'text',
    pts: [],
    bounds: { x, y, w: Math.max(16, text.length * 10), h: 24 },
    closed: false,
    filled: false,
    color,
    dash: 'draw',
    size: 'm',
    text,
  }
}

test('validateParametricSpec accepts all 11 part kinds and sanitizes ids/names', () => {
  const raw = {
    version: 1,
    title: 'All primitives\u0007 demo',
    parts: [
      { id: 'dup', name: 'Sphere\nOne', kind: 'sphere', appearance: 'red', position: [0, 0, 0], radius: 0.3 },
      { id: 'dup', name: 'Rod', kind: 'cylinder', appearance: 'steel', from: [0, 0, 0], to: [1, 0, 0], radius: 0.05 },
      { id: 'cap', name: 'Capsule', kind: 'capsule', appearance: 'copper', from: [0, 1, 0], to: [0.5, 1, 0], radius: 0.05 },
      { id: 'bx', name: 'Block', kind: 'box', appearance: 'ink', position: [0, -1, 0], size: [0.6, 0.2, 0.4] },
      { id: 'cn', name: 'Tip', kind: 'cone', appearance: 'brass', from: [1, 0, 0], to: [1.4, 0, 0], radius: 0.12 },
      { id: 'tr', name: 'Ring', kind: 'torus', appearance: 'blue', position: [-1, 0, 0], radius: 0.3, radius2: 0.05, axis: 'z' },
      {
        id: 'tb',
        name: 'Pipe',
        kind: 'tube',
        appearance: 'green',
        points: [
          [0, 0, 0],
          [0.4, 0.3, 0],
          [0.8, 0, 0],
        ],
        radius: 0.04,
      },
      { id: 'gr', name: 'Gear', kind: 'gear', appearance: 'steel', position: [0, 0, -0.5], teeth: 20, radius: 0.5, depth: 0.14 },
      { id: 'sp', name: 'Coil', kind: 'spring', appearance: 'amber', from: [0, 2, 0], to: [0, 1, 0], radius: 0.12, radius2: 0.02, coils: 8 },
      {
        id: 'lt',
        name: 'Nozzle',
        kind: 'lathe',
        appearance: 'glass',
        position: [2, 0, 0],
        profile: [
          [0.05, -0.3],
          [0.25, 0],
          [0.12, 0.3],
        ],
      },
      {
        id: 'ex',
        name: 'Plate',
        kind: 'extrude',
        appearance: 'paper',
        position: [-2, 0, 0],
        polygon: [
          [-0.4, -0.3],
          [0.4, -0.3],
          [0.4, 0.3],
          [-0.4, 0.3],
        ],
        holes: [{ x: 0, y: 0, radius: 0.1 }],
        depth: 0.12,
      },
    ],
  }

  const spec = validateParametricSpec(raw)
  assert.equal(spec.title, 'All primitives demo')
  assert.equal(spec.parts.length, 11)
  assert.notEqual(spec.parts[0].id, spec.parts[1].id)
  assert.equal(spec.parts[0].name, 'Sphere One')

  const group = buildParametricAssembly(spec)
  assert.equal(group.children.length, 11)
  for (let i = 0; i < 11; i++) {
    const child = group.children[i]
    assert.equal(child.name, spec.parts[i].name)
    let meshCount = 0
    child.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        meshCount++
        assert.equal(o.userData.chalkAppearance, spec.parts[i].appearance)
      }
    })
    assert.ok(meshCount >= 1, `Expected at least 1 mesh for ${spec.parts[i].kind}`)
  }

  const box = new THREE.Box3().setFromObject(group)
  assert.ok(Number.isFinite(box.min.x) && Number.isFinite(box.max.x))
  assert.ok(box.getSize(new THREE.Vector3()).length() > 1)
})

test('validateParametricSpec rejects hostile, malformed, and out-of-budget inputs', () => {
  const validPart = { id: 'p1', name: 'Ball', kind: 'sphere', appearance: 'red', position: [0, 0, 0], radius: 0.4 }

  // Wrong version
  assert.throws(() => validateParametricSpec({ version: 2, title: 'x', parts: [validPart] }))
  // NaN coordinate
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [{ ...validPart, position: [Number.NaN, 0, 0] }],
    })
  )
  // Coordinate out of bounds
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [{ ...validPart, position: [500, 0, 0] }],
    })
  )
  // Huge gear teeth count
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [{ id: 'g', name: 'G', kind: 'gear', appearance: 'steel', position: [0, 0, 0], teeth: 1e9, radius: 0.5, thickness: 0.1 }],
    })
  )
  // Too few gear teeth
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [{ id: 'g', name: 'G', kind: 'gear', appearance: 'steel', position: [0, 0, 0], teeth: 3, radius: 0.5, thickness: 0.1 }],
    })
  )
  // Too many parts (>40)
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: Array.from({ length: 45 }, (_, i) => ({ ...validPart, id: `p${i}` })),
    })
  )
  // Huge tube point list (>64)
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [
        {
          id: 't',
          name: 'T',
          kind: 'tube',
          appearance: 'ink',
          points: Array.from({ length: 200 }, (_, i) => [i * 0.01, 0, 0]),
          radius: 0.03,
        },
      ],
    })
  )
  // Unknown kind / appearance
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [{ ...validPart, kind: 'csg_hack' }],
    })
  )
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [{ ...validPart, appearance: '#ff00ff' }],
    })
  )
  // Unknown keys / prototype pollution attempt
  const hostile = JSON.parse(
    '{"version":1,"title":"x","__proto__":{"polluted":true},"parts":[{"id":"p1","name":"Ball","kind":"sphere","appearance":"red","position":[0,0,0],"radius":0.4}]}'
  )
  assert.throws(() => validateParametricSpec(hostile))
  // Coincident cylinder endpoints
  assert.throws(() =>
    validateParametricSpec({
      version: 1,
      title: 'x',
      parts: [{ id: 'c', name: 'C', kind: 'cylinder', appearance: 'steel', from: [1, 1, 1], to: [1, 1, 1], radius: 0.05 }],
    })
  )
})

test('vectorLift recognizes Page 1 sample pendulum cleanly without text or hatch-comb artifacts', () => {
  const records: InkRecord[] = [
    lineRec('ceiling', 112, 475, 366, 475, 'black'),
    ...Array.from({ length: 14 }, (_, i) => {
      const x = 120 + i * 18
      return lineRec(`hatch-${i}`, x, 475, x + 12, 461, 'grey')
    }),
    lineRec('rod', 236, 478, 344, 696, 'black'),
    lineRec('plumb', 236, 484, 236, 715, 'grey'),
    ellipseRec('bob', 320, 672, 48, 48, 'red', true),
    textRec('t-theta', 264, 518, 'θ', 'blue'),
    textRec('t-L', 314, 568, 'L', 'blue'),
    textRec('t-m', 379, 678, 'm', 'blue'),
  ]

  assert.equal(shouldUseRaster(records), false)
  const lifted = liftToSpec(records)
  assert.ok(lifted)
  assert.equal(lifted.recognized, 'pendulum')

  const spec: ParametricAssemblySpec = lifted.spec
  assert.equal(spec.parts.length, 4)
  assert.ok(spec.parts.some((p) => p.kind === 'box' && /support/i.test(p.name)))
  const rod = spec.parts.find((p) => p.kind === 'cylinder' && /rod/i.test(p.name))
  const bob = spec.parts.find((p) => p.kind === 'sphere' && /bob/i.test(p.name))
  assert.ok(rod && rod.from && rod.to)
  assert.ok(bob && bob.position)
  assert.equal(bob.appearance, 'red')
  // Rod bottom connects directly to bob center
  assert.ok(Math.hypot(rod.to[0] - bob.position[0], rod.to[1] - bob.position[1]) < 0.01)
  // No text-label parts leaked
  assert.ok(!spec.parts.some((p) => p.name === 'θ' || p.name === 'm' || p.name === 'L'))

  const group = buildParametricAssembly(spec)
  assert.equal(group.children.length, 4)
})

test('vectorLift recognizes Page 2 sample 20T/40T spur gear pair with exact tooth counts', () => {
  const records: InkRecord[] = [
    ellipseRec('g1', 151, 460, 128, 128, 'black', false),
    ellipseRec('g2', 279, 397, 256, 256, 'black', false),
    ellipseRec('b1', 196, 505, 38, 38, 'black', false),
    ellipseRec('b2', 385, 503, 44, 44, 'black', false),
    ...Array.from({ length: 20 }, (_, i) => {
      const a = (i * Math.PI) / 10
      return lineRec(
        `t1-${i}`,
        215 + 64 * Math.cos(a),
        524 + 64 * Math.sin(a),
        215 + 72 * Math.cos(a),
        524 + 72 * Math.sin(a)
      )
    }),
    ...Array.from({ length: 40 }, (_, i) => {
      const a = (i * Math.PI) / 20
      return lineRec(
        `t2-${i}`,
        407 + 128 * Math.cos(a),
        525 + 128 * Math.sin(a),
        407 + 136 * Math.cos(a),
        525 + 136 * Math.sin(a)
      )
    }),
    textRec('l1', 103, 688, 'Driver: 20 teeth', 'blue'),
    textRec('l2', 333, 688, 'Driven: 40 teeth', 'blue'),
  ]

  assert.equal(shouldUseRaster(records), false)
  const lifted = liftToSpec(records)
  assert.ok(lifted)
  assert.equal(lifted.recognized, 'gear')

  const gears = lifted.spec.parts.filter((p) => p.kind === 'gear')
  assert.equal(gears.length, 2)
  const toothCounts = gears.map((g) => g.teeth).sort((a, b) => (a ?? 0) - (b ?? 0))
  assert.deepEqual(toothCounts, [20, 40])

  const group = buildParametricAssembly(lifted.spec)
  assert.equal(group.children.length, lifted.spec.parts.length)
})

test('vectorLift recognizes Page 3 sample H2O molecule with tetrahedral glass lone pairs', () => {
  const records: InkRecord[] = [
    ellipseRec('o-atom', 227, 444, 68, 68, 'red', false),
    textRec('t-o', 241, 449, 'O', 'red'),
    lineRec('bond-1', 237, 498, 145, 569, 'black'),
    lineRec('bond-2', 285, 498, 377, 569, 'black'),
    textRec('t-h1', 116, 555, 'H', 'blue'),
    textRec('t-h2', 374, 555, 'H', 'blue'),
    textRec('t-lp', 240, 401, '••   ••', 'blue'),
    textRec('t-ang', 219, 553, '104.5°', 'blue'),
  ]

  assert.equal(shouldUseRaster(records), false)
  const lifted = liftToSpec(records)
  assert.ok(lifted)
  assert.equal(lifted.recognized, 'molecule')

  const parts = lifted.spec.parts
  assert.ok(parts.some((p) => p.kind === 'sphere' && p.appearance === 'red' && /oxygen/i.test(p.name)))
  assert.equal(parts.filter((p) => p.kind === 'sphere' && /hydrogen/i.test(p.name)).length, 2)
  assert.equal(parts.filter((p) => p.kind === 'cylinder' && /bond/i.test(p.name)).length, 2)
  assert.equal(parts.filter((p) => p.appearance === 'glass' && /lone pair/i.test(p.name)).length, 2)

  const group = buildParametricAssembly(lifted.spec)
  assert.equal(group.children.length, parts.length)
})

test('vectorLift recognizes spring-mass oscillator and lifts generic strokes cleanly', () => {
  const zigzagPts: Array<[number, number]> = [
    [200, 100],
    [180, 120],
    [220, 140],
    [180, 160],
    [220, 180],
    [180, 200],
    [220, 220],
    [200, 240],
  ]
  const springRecords: InkRecord[] = [
    lineRec('top', 140, 100, 260, 100, 'black'),
    {
      id: 'coil',
      kind: 'draw',
      pts: zigzagPts,
      bounds: { x: 180, y: 100, w: 40, h: 140 },
      closed: false,
      filled: false,
      color: 'black',
      dash: 'draw',
      size: 'm',
    },
    {
      id: 'mass',
      kind: 'rectangle',
      pts: [],
      bounds: { x: 170, y: 240, w: 60, h: 50 },
      closed: true,
      filled: true,
      color: 'blue',
      dash: 'draw',
      size: 'm',
    },
    textRec('lbl', 240, 260, 'm = 2 kg', 'blue'),
  ]

  const springLift = liftToSpec(springRecords)
  assert.ok(springLift)
  assert.equal(springLift.recognized, 'spring')
  assert.ok(springLift.spec.parts.some((p) => p.kind === 'spring'))

  // Generic vector lift excludes text/note/arrow and grey dashed construction lines
  const genericRecords: InkRecord[] = [
    lineRec('beam', 100, 200, 260, 200, 'black'),
    lineRec('guide', 100, 220, 260, 220, 'grey', 'dashed'),
    ellipseRec('ring', 240, 180, 40, 40, 'blue', false),
    textRec('note', 120, 150, 'ignore me', 'blue'),
  ]
  const genericLift = liftToSpec(genericRecords)
  assert.ok(genericLift)
  assert.equal(genericLift.recognized, null)
  assert.equal(genericLift.spec.parts.length, 2)
})

test('shouldUseRaster routes pasted images and nested closed freehand outlines to 2D→3D', () => {
  const imageRecord: InkRecord = {
    id: 'img-1',
    kind: 'image',
    pts: [],
    bounds: { x: 0, y: 0, w: 300, h: 200 },
    closed: true,
    filled: true,
    color: 'black',
    dash: 'solid',
    size: 'm',
    imageSrc: 'data:image/png;base64,AAAA',
  }
  assert.equal(shouldUseRaster([imageRecord]), true)

  const outerFreehand: InkRecord = {
    id: 'outer',
    kind: 'draw',
    pts: [
      [0, 0],
      [200, 0],
      [200, 200],
      [0, 200],
      [0, 0],
    ],
    bounds: { x: 0, y: 0, w: 200, h: 200 },
    closed: true,
    filled: false,
    color: 'black',
    dash: 'draw',
    size: 'm',
  }
  const innerHole: InkRecord = {
    id: 'hole',
    kind: 'draw',
    pts: [
      [70, 70],
      [130, 70],
      [130, 130],
      [70, 130],
      [70, 70],
    ],
    bounds: { x: 70, y: 70, w: 60, h: 60 },
    closed: true,
    filled: false,
    color: 'black',
    dash: 'draw',
    size: 'm',
  }
  assert.equal(shouldUseRaster([outerFreehand, innerHole]), true)
})

test('diagram2d preserveStrokes keeps thin 1px strokes alongside filled shapes', () => {
  const w = 120
  const h = 120
  const gray = new Uint8Array(w * h).fill(250)

  // Draw a closed circular bob around (84, 84) with radius 14
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - 84, y - 84)
      if (Math.abs(d - 14) <= 1.2) gray[y * w + x] = 30
    }
  }
  // Draw a thin 1px diagonal rod from (40, 20) to (74, 74)
  for (let t = 0; t <= 120; t++) {
    const x = Math.round(40 + (34 * t) / 120)
    const y = Math.round(20 + (54 * t) / 120)
    gray[y * w + x] = 35
  }

  const preserved = analyzeDiagram(gray, w, h, {
    ...DEFAULT_DIAGRAM_PARAMS,
    denoise: true,
    preserveStrokes: true,
  })
  // Check that the rod midpoint (57, 47) survived into solidMask
  let rodMidSolid = 0
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      if (preserved.solidMask[(47 + dy) * w + (57 + dx)]) rodMidSolid++
    }
  }
  assert.ok(rodMidSolid > 0, 'Expected thin 1px rod midpoint to remain solid with preserveStrokes: true')
  // And the bob interior should still be solid
  assert.equal(preserved.solidMask[84 * w + 84], 1)

  // Legacy default (preserveStrokes: false) still produces a valid closed contour for the bob
  const legacy = analyzeDiagram(gray, w, h, {
    ...DEFAULT_DIAGRAM_PARAMS,
    denoise: true,
    preserveStrokes: false,
  })
  assert.equal(legacy.solidMask[84 * w + 84], 1)
})

test('vectorLift recognizes 2D Piston & Crankshaft CAD drawing as 6-part disassemblable assembly', () => {
  const records: InkRecord[] = [
    {
      id: 'sleeve',
      kind: 'rectangle',
      pts: [],
      bounds: { x: 144, y: 348, w: 164, h: 174 },
      closed: true,
      filled: false,
      color: 'light-blue',
      dash: 'draw',
      size: 's',
    },
    {
      id: 'piston',
      kind: 'rectangle',
      pts: [],
      bounds: { x: 164, y: 374, w: 124, h: 102 },
      closed: true,
      filled: false,
      color: 'black',
      dash: 'draw',
      size: 's',
    },
    ellipseRec('wrist-pin', 211, 424, 30, 30, 'orange', true),
    lineRec('con-rod', 226, 452, 261, 594, 'red'),
    ellipseRec('flywheel', 134, 566, 184, 184, 'grey', false),
    textRec('lbl-1', 370, 342, 'Cylinder sleeve', 'blue'),
    textRec('lbl-2', 370, 386, 'Piston crown', 'black'),
    textRec('lbl-3', 370, 432, 'Wrist pin', 'orange'),
    textRec('lbl-4', 370, 508, 'Connecting rod', 'red'),
    textRec('lbl-5', 370, 594, 'Crankshaft', 'black'),
    textRec('lbl-6', 370, 674, 'Flywheel', 'grey'),
  ]

  assert.equal(shouldUseRaster(records), false)
  const lifted = liftToSpec(records)
  assert.ok(lifted)
  assert.equal(lifted.recognized, 'piston')
  assert.equal(lifted.spec.parts.length, 6)
  for (const part of lifted.spec.parts) {
    assert.ok(part.disassembleOffset, `Part ${part.name} should have engineered disassembleOffset`)
  }
  const group = buildParametricAssembly(lifted.spec)
  assert.equal(group.children.length, 6)
  for (const child of group.children) {
    assert.ok(Array.isArray(child.userData.disassembleOffset))
  }
})
