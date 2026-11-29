import type { WorldScene } from '../worlds/contracts'
import { validateScene as validateLegacy } from '../worlds/validation'
import type {
  ScientificScene,
  ScientificObject,
  ScientificConnection,
  SimulationAnnotation,
  SimulationParameter,
  SimulationMeasurement,
  Vector3,
} from './contracts'
import { validateParameters, validateMeasurements } from './parameters'

function fail(path: string, message: string): never {
  throw new Error(`Invalid simulation scene at ${path}: ${message}`)
}
function record(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'expected an object')
  return value as Record<string, unknown>
}
function keys(value: Record<string, unknown>, allowed: string[], path: string) {
  if (Object.keys(value).some((k) => !allowed.includes(k))) fail(path, 'unsupported fields')
}
function num(value: unknown, path: string, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    fail(path, `expected a finite value in [${min}, ${max}]`)
  return value
}
function text(value: unknown, path: string, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) fail(path, 'invalid text')
  return value
}
function id(value: unknown, path: string) {
  const s = text(value, path, 128)
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/.test(s) ||
    ['constructor', 'prototype', '__proto__'].includes(s)
  )
    fail(path, 'unsafe identifier')
  return s
}
function list(value: unknown, path: string, max = 32): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail(path, 'expected a bounded array')
  return value
}
function vector(value: unknown, path: string, min = -20, max = 20): Vector3 {
  const a = list(value, path, 3)
  if (a.length !== 3) fail(path, 'expected three coordinates')
  return a.map((v, i) => num(v, `${path}[${i}]`, min, max)) as Vector3
}
const named: Record<string, string> = {
  black: '#30343b',
  white: '#eeeeee',
  gray: '#777777',
  grey: '#777777',
  red: '#d93030',
  blue: '#3265b0',
  green: '#2d784a',
  yellow: '#d4ae3b',
  terracotta: '#c2593f',
  teal: '#1f6f78',
  cobalt: '#2e5b84',
}
function color(value: unknown, path: string) {
  const s = text(value, path, 40)
  if (/^#[\da-f]{6}$/i.test(s)) return s
  if (/^#[\da-f]{3}$/i.test(s))
    return (
      '#' +
      s
        .slice(1)
        .split('')
        .map((c) => c + c)
        .join('')
    )
  if (named[s.toLowerCase()]) return named[s.toLowerCase()]
  fail(path, 'expected a hex colour')
}
function unique(items: Array<{ id: string }>, path: string) {
  if (new Set(items.map((v) => v.id)).size !== items.length) fail(path, 'duplicate identifiers')
}
function object(input: unknown, i: number): ScientificObject {
  const p = `objects[${i}]`,
    o = record(input, p),
    base = { id: id(o.id, p + '.id'), position: vector(o.position, p + '.position') }
  const label = o.label === undefined ? {} : { label: text(o.label, p + '.label', 96) }
  if (o.kind === 'anchor') {
    keys(o, ['id', 'kind', 'position', 'color', 'label'], p)
    return {
      ...base,
      ...label,
      kind: 'anchor',
      ...(o.color === undefined ? {} : { color: color(o.color, p + '.color') }),
    }
  }
  if (o.kind === 'bob') {
    keys(o, ['id', 'kind', 'position', 'mass', 'radius', 'color', 'label'], p)
    return {
      ...base,
      ...label,
      kind: 'bob',
      mass: num(o.mass, p + '.mass', 0.05, 20),
      radius: num(o.radius, p + '.radius', 0.02, 0.5),
      color: color(o.color, p + '.color'),
    }
  }
  if (o.kind === 'gear') {
    keys(
      o,
      [
        'id',
        'kind',
        'position',
        'radius',
        'teeth',
        'thickness',
        'color',
        'driver',
        'rpm',
        'label',
        'driveEnabled',
      ],
      p
    )
    if (
      typeof o.driver !== 'boolean' ||
      (o.driveEnabled !== undefined && typeof o.driveEnabled !== 'boolean')
    )
      fail(p, 'invalid driver flags')
    const teeth = num(o.teeth, p + '.teeth', 6, 160)
    if (!Number.isInteger(teeth)) fail(p + '.teeth', 'expected an integer')
    return {
      ...base,
      ...label,
      kind: 'gear',
      radius: num(o.radius, p + '.radius', 0.05, 5),
      teeth,
      thickness: num(o.thickness, p + '.thickness', 0.01, 1),
      color: color(o.color, p + '.color'),
      driver: o.driver,
      rpm: num(o.rpm, p + '.rpm', -3000, 3000),
      driveEnabled: o.driveEnabled !== false,
    }
  }
  if (o.kind === 'block') {
    keys(o, ['id', 'kind', 'position', 'mass', 'size', 'color', 'label'], p)
    return {
      ...base,
      ...label,
      kind: 'block',
      mass: num(o.mass, p + '.mass', 0.05, 20),
      size: vector(o.size, p + '.size', 0.03, 2),
      color: color(o.color, p + '.color'),
    }
  }
  fail(p + '.kind', 'unsupported object kind')
}
function connection(input: unknown, i: number): ScientificConnection {
  const p = `connections[${i}]`,
    c = record(input, p),
    base = { id: id(c.id, p + '.id'), from: id(c.from, p + '.from'), to: id(c.to, p + '.to') }
  if (c.kind === 'rod' || c.kind === 'rope') {
    keys(c, ['id', 'kind', 'from', 'to', 'length'], p)
    return { ...base, kind: c.kind, length: num(c.length, p + '.length', 0.1, 5) }
  }
  if (c.kind === 'mesh') {
    keys(c, ['id', 'kind', 'from', 'to'], p)
    return { ...base, kind: 'mesh' }
  }
  if (c.kind === 'spring') {
    keys(c, ['id', 'kind', 'from', 'to', 'stiffness', 'damping', 'restLength'], p)
    return {
      ...base,
      kind: 'spring',
      stiffness: num(c.stiffness, p + '.stiffness', 0.1, 1000),
      damping: num(c.damping, p + '.damping', 0, 100),
      restLength: num(c.restLength, p + '.restLength', 0.1, 5),
    }
  }
  fail(p + '.kind', 'unsupported connection')
}
export function toLegacyPendulum(scene: ScientificScene): WorldScene {
  if (scene.family !== 'pendulum') fail('family', 'expected a pendulum')
  return validateLegacy({
    version: 1,
    id: scene.id,
    title: scene.title,
    gravity: scene.gravity,
    objects: scene.objects,
    connections: scene.connections,
    assumptions: scene.assumptions,
  })
}
function validateTopology(scene: ScientificScene) {
  const objects = new Map(scene.objects.map((o) => [o.id, o]))
  for (const c of scene.connections)
    if (!objects.has(c.from) || !objects.has(c.to) || c.from === c.to)
      fail(c.id, 'invalid endpoint reference')
  if (scene.family === 'pendulum') {
    if (
      scene.objects.some((o) => o.kind !== 'anchor' && o.kind !== 'bob') ||
      scene.connections.some((c) => c.kind !== 'rod' && c.kind !== 'rope')
    )
      fail('family', 'pendulum objects/links only')
    toLegacyPendulum(scene)
    for (const c of scene.connections) {
      if (c.kind !== 'rod' && c.kind !== 'rope') continue
      const a = objects.get(c.from)!,
        b = objects.get(c.to)!
      if (Math.abs(a.position[2] - b.position[2]) > 1e-5)
        fail(c.id, 'pendulum links must lie in one XY plane')
      const d = Math.hypot(...b.position.map((v, i) => v - a.position[i]))
      if (Math.abs(d - c.length) > Math.max(0.005, c.length * 0.025))
        fail(c.id, 'link length disagrees with source geometry')
    }
  } else if (scene.family === 'gears') {
    if (
      scene.objects.length > 8 ||
      scene.objects.some((o) => o.kind !== 'gear') ||
      scene.connections.some((c) => c.kind !== 'mesh')
    )
      fail('family', 'up to eight external spur gears only')
    const adjacency = new Map(scene.objects.map((o) => [o.id, [] as string[]]))
    for (const c of scene.connections) {
      const a = objects.get(c.from)!,
        b = objects.get(c.to)!
      if (a.kind !== 'gear' || b.kind !== 'gear') continue
      if (adjacency.get(a.id)!.includes(b.id)) fail(c.id, 'duplicate mesh')
      adjacency.get(a.id)!.push(b.id)
      adjacency.get(b.id)!.push(a.id)
      if (Math.abs(a.position[2] - b.position[2]) > 1e-5)
        fail(c.id, 'only coplanar external gears are supported')
      const ma = a.radius / a.teeth,
        mb = b.radius / b.teeth
      if (Math.abs(ma - mb) > Math.max(ma, mb) * 0.02)
        fail(c.id, 'meshing gears need the same tooth module')
      const distance = Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]),
        r = a.radius + b.radius
      if (Math.abs(distance - r) > Math.max(0.002, r * 0.025))
        fail(
          c.id,
          'pitch circles must meet at their declared mesh; unrelated gears cannot be linked'
        )
    }
    const visited = new Set<string>()
    for (const seed of scene.objects) {
      if (visited.has(seed.id)) continue
      const queue = [{ id: seed.id, parent: '' }],
        component: string[] = []
      while (queue.length) {
        const { id: current, parent } = queue.shift()!
        if (visited.has(current)) fail('connections', 'closed gear loops are unsupported')
        visited.add(current)
        component.push(current)
        for (const other of adjacency.get(current)!) {
          if (other !== parent) queue.push({ id: other, parent: current })
        }
      }
      if (
        component.filter((id) => {
          const o = objects.get(id)!
          return o.kind === 'gear' && o.driver
        }).length !== 1
      )
        fail('objects', 'each connected train needs exactly one driver')
    }
    for (const o of scene.objects)
      if (o.kind === 'gear' && !o.driver && o.rpm !== 0)
        fail(o.id, 'driven speed is computed from the mesh, not independently prescribed')
  } else {
    if (
      scene.objects.length !== 2 ||
      scene.objects.filter((o) => o.kind === 'anchor').length !== 1 ||
      scene.objects.filter((o) => o.kind === 'block').length !== 1 ||
      scene.connections.length !== 1 ||
      scene.connections[0].kind !== 'spring'
    )
      fail('family', 'one vertical spring, fixed anchor and block are supported')
    const c = scene.connections[0],
      a = objects.get(c.from)!,
      b = objects.get(c.to)!
    if (
      a.kind !== 'anchor' ||
      b.kind !== 'block' ||
      Math.abs(a.position[0] - b.position[0]) > 1e-5 ||
      Math.abs(a.position[2] - b.position[2]) > 1e-5 ||
      a.position[1] <= b.position[1]
    )
      fail(c.id, 'spring must hang vertically from the fixed anchor to its block')
    if (c.kind === 'spring' && c.stiffness / b.mass > 20000)
      fail(c.id, 'stiffness/mass exceeds supported numerical resolution')
  }
}
export function validateScientificScene(input: unknown): ScientificScene {
  const s = record(input, 'scene')
  keys(
    s,
    [
      'version',
      'family',
      'id',
      'title',
      'gravity',
      'objects',
      'connections',
      'parameters',
      'measurements',
      'annotations',
      'assumptions',
    ],
    'scene'
  )
  if (s.version !== 2) fail('version', 'expected version 2')
  if (!['pendulum', 'gears', 'spring'].includes(String(s.family)))
    fail('family', 'unsupported simulation family')
  const objects = list(s.objects, 'objects', 12).map(object),
    connections = list(s.connections, 'connections', 12).map(connection)
  if (objects.length < 1) fail('objects', 'at least one authored object is required')
  unique([...objects, ...connections], 'objects/connections')
  const scene: ScientificScene = {
    version: 2,
    family: s.family as ScientificScene['family'],
    id: id(s.id, 'id'),
    title: text(s.title, 'title'),
    gravity: num(s.gravity, 'gravity', 0, 100),
    objects,
    connections,
    parameters: structuredClone(list(s.parameters, 'parameters', 12)) as SimulationParameter[],
    measurements: structuredClone(
      list(s.measurements, 'measurements', 12)
    ) as SimulationMeasurement[],
    annotations: [],
    assumptions: list(s.assumptions, 'assumptions', 24).map((v, i) =>
      text(v, `assumptions[${i}]`, 500)
    ),
  }
  validateTopology(scene)
  scene.parameters = validateParameters(scene)
  scene.measurements = validateMeasurements(scene)
  const allTargets = new Set([...objects, ...connections].map((o) => o.id)),
    measureIds = new Set(scene.measurements.map((m) => m.id))
  scene.annotations = list(s.annotations, 'annotations', 8).map((value, i) => {
    const p = `annotations[${i}]`,
      a = record(value, p)
    keys(
      a,
      ['id', 'targetId', 'position', 'title', 'text', 'offset', 'priority', 'measurementId'],
      p
    )
    const targetId =
      a.targetId === undefined || a.targetId === '' ? undefined : id(a.targetId, p + '.targetId')
    if (targetId && !allTargets.has(targetId)) fail(p + '.targetId', 'unknown physical target')
    if (!targetId && a.position === undefined)
      fail(p, 'a real object/connection or world position is required')
    const measurementId =
      a.measurementId === undefined || a.measurementId === ''
        ? undefined
        : id(a.measurementId, p + '.measurementId')
    if (measurementId && !measureIds.has(measurementId))
      fail(p + '.measurementId', 'unknown runtime measurement')
    for (const token of String(a.text).matchAll(/\{(parameter|measurement):([^{}]+)\}/g)) {
      const supported = token[1] === 'parameter' ? scene.parameters.some(value => value.id === token[2]) : measureIds.has(token[2])
      if (!supported) fail(p + '.text', 'unknown runtime value reference')
    }
    const annotation: SimulationAnnotation = {
      id: id(a.id, p + '.id'),
      title: text(a.title, p + '.title', 80),
      text: text(a.text, p + '.text', 300),
      offset: vector(a.offset, p + '.offset', -5, 5),
      priority: num(a.priority, p + '.priority', 0, 10),
      ...(targetId ? { targetId } : {}),
      ...(a.position === undefined ? {} : { position: vector(a.position, p + '.position') }),
      ...(measurementId ? { measurementId } : {}),
    }
    return annotation
  })
  unique(scene.annotations, 'annotations')
  return scene
}
function migrateLegacy(input: unknown): ScientificScene {
  const old = validateLegacy(input),
    objects = structuredClone(old.objects)
  // Older length sliders changed only the numerical link; project the saved pose onto those lengths.
  let parent: (typeof objects)[number] = objects.find((o) => o.kind === 'anchor')!
  for (let i = 0; i < old.connections.length; i++) {
    const c = old.connections.find((c) => c.from === parent.id)!,
      child = objects.find((o) => o.id === c.to)!
    const a = Math.atan2(
      child.position[0] - parent.position[0],
      -(child.position[1] - parent.position[1])
    )
    child.position = [
      parent.position[0] + c.length * Math.sin(a),
      parent.position[1] - c.length * Math.cos(a),
      parent.position[2],
    ]
    if (child.kind === 'bob') child.color = color(child.color, child.id + '.color')
    parent = child
  }
  const first = objects.find(
      (o): o is Extract<ScientificObject, { kind: 'bob' }> => o.kind === 'bob'
    )!,
    link = old.connections.find((c) => c.to === first.id)!
  const scene: ScientificScene = {
    ...old,
    version: 2,
    family: 'pendulum',
    objects,
    parameters: [
      {
        id: 'gravity',
        label: 'Gravity',
        property: 'gravity',
        control: 'slider',
        unit: 'm/s²',
        value: old.gravity,
        min: 0,
        max: 100,
        step: 0.1,
      },
      {
        id: `mass-${first.id}`,
        label: 'Bob mass',
        targetId: first.id,
        property: 'mass',
        control: 'slider',
        unit: 'kg',
        value: first.mass,
        min: 0.05,
        max: 20,
        step: 0.05,
      },
      {
        id: `length-${link.id}`,
        label: 'Link length',
        targetId: link.id,
        property: 'length',
        control: 'slider',
        unit: 'm',
        value: link.length,
        min: 0.1,
        max: 5,
        step: 0.01,
      },
    ],
    measurements: [
      { id: 'energy', label: 'Mechanical energy', property: 'totalEnergy', unit: 'J' },
      { id: 'angle', label: 'Angle', targetId: first.id, property: 'angle', unit: '°' },
    ],
    annotations: [
      {
        id: 'fixed-pivot',
        targetId: objects.find((o) => o.kind === 'anchor')!.id,
        title: 'Fixed pivot',
        text: 'The pivot fixes one end of the link.',
        offset: [-0.65, 0.2, 0],
        priority: 3,
      },
      {
        id: 'restoring-gravity',
        targetId: first.id,
        title: 'Restoring motion',
        text: 'Gravity accelerates the bob toward its lowest position.',
        offset: [0.6, 0.1, 0],
        priority: 3,
      },
      {
        id: 'energy-exchange',
        targetId: first.id,
        title: 'Energy exchange',
        text: 'Kinetic and potential energy trade places as the pendulum swings.',
        offset: [-0.9, -0.6, 0],
        priority: 2,
        measurementId: 'energy',
      },
    ],
  }
  if (objects.length === 2)
    scene.measurements.push({
      id: 'period',
      label: 'Small-angle period',
      property: 'period',
      unit: 's',
    })
  return validateScientificScene(scene)
}
/** Compatibility reader: old notebook records remain readable without destructive migration. */
export function normalizeScene(input: unknown): ScientificScene {
  const s = record(input, 'scene')
  return s.version === 1 ? migrateLegacy(input) : validateScientificScene(input)
}
