import type {
  BobObject,
  GearObject,
  ParameterValue,
  RuntimeCapabilities,
  ScientificScene,
  ScientificObject,
  SimulationMeasurement,
  SimulationParameter,
} from './contracts'

export const RUNTIME_CAPABILITIES: RuntimeCapabilities[] = [
  {
    family: 'pendulum',
    description:
      'One fixed pivot and one/two point masses in a planar chain; massless rigid or taut inextensible links. Accurate fixed-step RK4.',
    parameters: [
      {
        property: 'gravity',
        target: 'scene',
        unit: 'm/s²',
        controls: ['slider', 'number'],
        min: 0,
        max: 100,
      },
      {
        property: 'mass',
        target: 'bob',
        unit: 'kg',
        controls: ['slider', 'number'],
        min: 0.05,
        max: 20,
      },
      {
        property: 'length',
        target: 'rod/rope connection',
        unit: 'm',
        controls: ['slider', 'number'],
        min: 0.1,
        max: 5,
      },
      {
        property: 'initialAngle',
        target: 'bob',
        unit: '°',
        controls: ['slider', 'number'],
        min: -170,
        max: 170,
      },
    ],
    measurements: [
      { property: 'time', target: 'scene', unit: 's' },
      { property: 'kinetic', target: 'scene', unit: 'J' },
      { property: 'potential', target: 'scene', unit: 'J' },
      { property: 'totalEnergy', target: 'scene', unit: 'J' },
      {
        property: 'period',
        target: 'single-pendulum scene only; small-angle approximation',
        unit: 's',
      },
      { property: 'angle', target: 'bob', unit: '°' },
      { property: 'angularVelocity', target: 'bob', unit: 'rad/s' },
    ],
  },
  {
    family: 'gears',
    description:
      'Coplanar external spur-gear trees with one prescribed-speed driver per connected train. Ideal no-slip kinematics, no inertia/contact dynamics. Ratio equals tooth-count ratio.',
    parameters: [
      {
        property: 'rpm',
        target: 'driver gear only',
        unit: 'rpm',
        controls: ['slider', 'number'],
        min: -3000,
        max: 3000,
      },
      {
        property: 'direction',
        target: 'driver gear only',
        unit: '',
        controls: ['select'],
        options: ['clockwise', 'counterclockwise'],
      },
      { property: 'driveEnabled', target: 'driver gear only', unit: '', controls: ['toggle'] },
      {
        property: 'teeth',
        target: 'gear',
        unit: 'teeth',
        controls: ['slider', 'number'],
        min: 6,
        max: 160,
      },
    ],
    measurements: [
      { property: 'time', target: 'scene', unit: 's' },
      { property: 'rpm', target: 'gear', unit: 'rpm' },
      { property: 'ratio', target: 'gear; driver RPM divided by this gear RPM (signed)', unit: '' },
      { property: 'angularVelocity', target: 'gear', unit: 'rad/s' },
    ],
  },
  {
    family: 'spring',
    description:
      'One vertical linear spring connecting a fixed anchor to one block. Hooke law, linear viscous damping and gravity; local fixed-step RK4; no collisions.',
    parameters: [
      {
        property: 'gravity',
        target: 'scene',
        unit: 'm/s²',
        controls: ['slider', 'number'],
        min: 0,
        max: 100,
      },
      {
        property: 'mass',
        target: 'block',
        unit: 'kg',
        controls: ['slider', 'number'],
        min: 0.05,
        max: 20,
      },
      {
        property: 'stiffness',
        target: 'spring connection',
        unit: 'N/m',
        controls: ['slider', 'number'],
        min: 0.1,
        max: 1000,
      },
      {
        property: 'damping',
        target: 'spring connection',
        unit: 'N·s/m',
        controls: ['slider', 'number'],
        min: 0,
        max: 100,
      },
      {
        property: 'restLength',
        target: 'spring connection',
        unit: 'm',
        controls: ['slider', 'number'],
        min: 0.1,
        max: 5,
      },
      {
        property: 'initialDisplacement',
        target: 'block; downward displacement from static equilibrium',
        unit: 'm',
        controls: ['slider', 'number'],
        min: -1,
        max: 1,
      },
    ],
    measurements: [
      { property: 'time', target: 'scene', unit: 's' },
      { property: 'kinetic', target: 'scene', unit: 'J' },
      { property: 'potential', target: 'scene', unit: 'J' },
      { property: 'totalEnergy', target: 'scene', unit: 'J' },
      { property: 'displacement', target: 'block', unit: 'm' },
      { property: 'velocity', target: 'block', unit: 'm/s' },
      { property: 'period', target: 'scene; undamped natural period', unit: 's' },
    ],
  },
]
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
const unitAliases: Record<string, string> = {
  'm/s^2': 'm/s²',
  'm/s2': 'm/s²',
  deg: '°',
  degrees: '°',
  'N*s/m': 'N·s/m',
  'N s/m': 'N·s/m',
  'N.s/m': 'N·s/m',
  RPM: 'rpm',
}
const canonicalUnit = (unit: string | undefined) => unitAliases[unit || ''] || unit || ''
function error(message: string): never {
  throw new Error(`Invalid simulation parameter: ${message}`)
}
export function parameterBindingKey(parameter: Pick<SimulationParameter, 'targetId' | 'property'>) {
  return `${parameter.targetId || 'scene'}.${parameter.property}`
}
function targetFor(scene: ScientificScene, p: Pick<SimulationParameter, 'targetId' | 'property'>) {
  return (
    scene.objects.find((o) => o.id === p.targetId) ||
    scene.connections.find((c) => c.id === p.targetId)
  )
}
function capability(scene: ScientificScene, p: Pick<SimulationParameter, 'targetId' | 'property'>) {
  const cap = RUNTIME_CAPABILITIES.find((c) => c.family === scene.family)!.parameters.find(
    (c) => c.property === p.property
  )
  if (!cap) error(`unsupported ${scene.family} property ${p.property}`)
  const target = targetFor(scene, p)
  if (p.property === 'gravity') {
    if (p.targetId && p.targetId !== 'scene' && p.targetId !== scene.id)
      error('gravity must target the scene')
  } else if (!target) error(`unknown target ${p.targetId || '(missing)'}`)
  if (p.property === 'mass' && target?.kind !== 'bob' && target?.kind !== 'block')
    error('mass must target a bob or block')
  if (p.property === 'initialAngle' && target?.kind !== 'bob')
    error('initialAngle must target a bob')
  if (p.property === 'length' && target?.kind !== 'rod' && target?.kind !== 'rope')
    error('length must target a pendulum link')
  if (
    ['rpm', 'direction', 'driveEnabled'].includes(p.property) &&
    (target?.kind !== 'gear' || !target.driver)
  )
    error(`${p.property} must target a driver gear`)
  if (p.property === 'teeth' && target?.kind !== 'gear') error('teeth must target a gear')
  if (['stiffness', 'damping', 'restLength'].includes(p.property) && target?.kind !== 'spring')
    error(`${p.property} must target a spring connection`)
  if (p.property === 'initialDisplacement' && target?.kind !== 'block')
    error('initialDisplacement must target a block')
  return cap
}
export function readParameterValue(
  scene: ScientificScene,
  p: Pick<SimulationParameter, 'targetId' | 'property'>
): ParameterValue {
  const target = targetFor(scene, p)
  if (p.property === 'gravity') return scene.gravity
  if (p.property === 'direction') {
    const rpm = (target as GearObject).rpm
    if (rpm === 0) {
      const value = scene.parameters.find(
        (q) => q.property === 'direction' && q.targetId === p.targetId
      )?.value
      return value === 'clockwise' ? 'clockwise' : 'counterclockwise'
    }
    return rpm < 0 ? 'clockwise' : 'counterclockwise'
  }
  if (p.property === 'driveEnabled') return (target as GearObject).driveEnabled !== false
  if (p.property === 'initialAngle') {
    const connection = scene.connections.find((c) => c.to === p.targetId)!
    const parent = scene.objects.find((o) => o.id === connection.from)!
    return (
      (Math.atan2(
        (target as BobObject).position[0] - parent.position[0],
        -((target as BobObject).position[1] - parent.position[1])
      ) *
        180) /
      Math.PI
    )
  }
  if (p.property === 'initialDisplacement') {
    const spring = scene.connections.find((c) => c.kind === 'spring')!
    if (spring.kind !== 'spring') return 0
    const anchor = scene.objects.find((o) => o.id === spring.from)!
    const block = scene.objects.find((o) => o.id === spring.to)!
    return (
      anchor.position[1] -
      block.position[1] -
      spring.restLength -
      ((block.kind === 'block' ? block.mass : 1) * scene.gravity) / spring.stiffness
    )
  }
  return (target as unknown as Record<string, ParameterValue>)[p.property]
}
export function validateParameters(scene: ScientificScene): SimulationParameter[] {
  const ids = new Set<string>(),
    bindings = new Set<string>()
  return scene.parameters.map((p) => {
    if (
      !p ||
      typeof p !== 'object' ||
      typeof p.id !== 'string' ||
      !p.id ||
      forbidden.has(p.id) ||
      ids.has(p.id)
    )
      error('parameter IDs must be unique and safe')
    ids.add(p.id)
    const allowed = [
      'id',
      'label',
      'description',
      'targetId',
      'property',
      'control',
      'unit',
      'value',
      'min',
      'max',
      'step',
      'options',
    ]
    if (Object.keys(p).some((k) => !allowed.includes(k))) error('unknown descriptor field')
    if (typeof p.label !== 'string' || !p.label.trim() || p.label.length > 80)
      error('invalid label')
    if (
      p.description !== undefined &&
      (typeof p.description !== 'string' || p.description.length > 240)
    )
      error('invalid description')
    if (typeof p.property !== 'string' || forbidden.has(p.property)) error('invalid property')
    const binding = parameterBindingKey(p)
    if (bindings.has(binding)) error('duplicate property binding')
    bindings.add(binding)
    const cap = capability(scene, p)
    if (!cap.controls.includes(p.control))
      error(`unsupported ${p.control} control for ${p.property}`)
    if (canonicalUnit(p.unit) !== cap.unit)
      error(`incorrect unit for ${p.property}; expected ${cap.unit || 'unitless'}`)
    if (p.control === 'toggle') {
      if (typeof p.value !== 'boolean') error('toggle value must be boolean')
    } else if (p.control === 'select') {
      if (typeof p.value !== 'string' || !cap.options?.includes(p.value))
        error('unsupported select value')
      if (
        !Array.isArray(p.options) ||
        p.options.length < 1 ||
        p.options.length > 8 ||
        p.options.some(
          (o) =>
            !o ||
            typeof o.label !== 'string' ||
            !o.label ||
            o.label.length > 80 ||
            !cap.options?.includes(o.value) ||
            Object.keys(o).some((k) => !['label', 'value'].includes(k))
        )
      )
        error('invalid select options')
      if (
        new Set(p.options.map((o) => o.value)).size !== p.options.length ||
        !p.options.some((o) => o.value === p.value)
      )
        error('duplicate options or selected option missing')
    } else {
      if (typeof p.value !== 'number' || !Number.isFinite(p.value))
        error('numeric control requires a finite value')
      const min = p.min ?? cap.min!,
        max = p.max ?? cap.max!
      if (
        !Number.isFinite(min) ||
        !Number.isFinite(max) ||
        min >= max ||
        min < cap.min! ||
        max > cap.max! ||
        p.value < min ||
        p.value > max
      )
        error('range is outside runtime capability or value')
      if (
        p.control === 'slider' &&
        (p.min === undefined || p.max === undefined || p.step === undefined)
      )
        error('slider needs min, max and step')
      if (p.step !== undefined && (!Number.isFinite(p.step) || p.step <= 0 || p.step > max - min))
        error('invalid step')
      if (
        p.property === 'teeth' &&
        (!Number.isInteger(p.value) ||
          min < 6 ||
          !Number.isInteger(min) ||
          !Number.isInteger(max) ||
          (p.step !== undefined && !Number.isInteger(p.step)))
      )
        error('gear teeth must be integers')
    }
    const actual = readParameterValue(scene, p)
    if (typeof actual === 'number' && typeof p.value === 'number') {
      // Rounded diagram coordinates can differ slightly from an explicitly labelled angle.
      // Keep the authored geometry authoritative and canonicalize only this derived binding.
      const tolerance =
        p.property === 'initialAngle' ? 0.1 : 1e-5 * Math.max(1, Math.abs(actual))
      if (Math.abs(actual - p.value) > tolerance)
        error(`descriptor ${p.id} value does not match its physical binding`)
      if (
        p.property === 'initialAngle' &&
        (actual < (p.min ?? cap.min!) || actual > (p.max ?? cap.max!))
      )
        error('range is outside runtime capability or value')
    } else if (actual !== p.value) error(`descriptor ${p.id} value does not match its binding`)
    return {
      ...p,
      value: p.property === 'initialAngle' ? actual : p.value,
      unit: cap.unit,
      options: p.options?.map((o) => ({ ...o })),
    }
  })
}
export function validateMeasurements(scene: ScientificScene): SimulationMeasurement[] {
  const ids = new Set<string>()
  return scene.measurements.map((m) => {
    if (
      !m ||
      typeof m !== 'object' ||
      typeof m.id !== 'string' ||
      !m.id ||
      forbidden.has(m.id) ||
      ids.has(m.id)
    )
      error('invalid measurement identifier')
    ids.add(m.id)
    if (Object.keys(m).some((k) => !['id', 'label', 'property', 'targetId', 'unit'].includes(k)))
      error('unknown measurement descriptor field')
    if (typeof m.label !== 'string' || !m.label.trim() || m.label.length > 80)
      error('invalid measurement label')
    const cap = RUNTIME_CAPABILITIES.find((c) => c.family === scene.family)!.measurements.find(
      (c) => c.property === m.property
    )
    if (!cap || canonicalUnit(m.unit) !== cap.unit)
      error('unsupported measurement property or units')
    const target = scene.objects.find((o) => o.id === m.targetId)
    if (
      ['angle', 'angularVelocity'].includes(m.property) &&
      scene.family === 'pendulum' &&
      target?.kind !== 'bob'
    )
      error('pendulum angular measurement needs a bob target')
    if (
      ['rpm', 'ratio', 'angularVelocity'].includes(m.property) &&
      scene.family === 'gears' &&
      target?.kind !== 'gear'
    )
      error('gear measurement needs a gear target')
    if (
      ['displacement', 'velocity'].includes(m.property) &&
      scene.family === 'spring' &&
      target?.kind !== 'block'
    )
      error('spring measurement needs a block target')
    if (
      m.property === 'period' &&
      scene.family === 'pendulum' &&
      scene.objects.filter((o) => o.kind === 'bob').length !== 1
    )
      error('the simple period formula does not describe a double pendulum')
    if (
      ['time', 'kinetic', 'potential', 'totalEnergy', 'period'].includes(m.property) &&
      m.targetId &&
      m.targetId !== 'scene' &&
      m.targetId !== scene.id
    )
      error('global measurement must target the scene')
    if (m.targetId && !target && m.targetId !== 'scene' && m.targetId !== scene.id)
      error('unknown measurement target')
    return { ...m, unit: cap.unit }
  })
}
function repositionPendulum(scene: ScientificScene, previous: ScientificScene) {
  const anchor = scene.objects.find((o) => o.kind === 'anchor')!
  let parent: ScientificObject = anchor
  for (let i = 0; i < scene.connections.length; i++) {
    const c = scene.connections.find((c) => c.from === parent.id)!
    if (c.kind !== 'rod' && c.kind !== 'rope') break
    const child = scene.objects.find((o) => o.id === c.to)!
    const oldChild = previous.objects.find((o) => o.id === child.id)!,
      oldParent = previous.objects.find((o) => o.id === parent.id)!
    const angle = Math.atan2(
      oldChild.position[0] - oldParent.position[0],
      -(oldChild.position[1] - oldParent.position[1])
    )
    child.position = [
      parent.position[0] + c.length * Math.sin(angle),
      parent.position[1] - c.length * Math.cos(angle),
      parent.position[2],
    ]
    parent = child
  }
}
/** Apply one capability-bound property; caller validates the returned scene before committing. */
export function applyParameter(
  scene: ScientificScene,
  parameter: SimulationParameter,
  value: ParameterValue
): ScientificScene {
  const next = structuredClone(scene)
  const cap = capability(next, parameter)
  if (parameter.control === 'toggle') {
    if (typeof value !== 'boolean') error('expected boolean')
  } else if (parameter.control === 'select') {
    if (typeof value !== 'string' || !cap.options?.includes(value)) error('unsupported selection')
  } else if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < (parameter.min ?? cap.min!) ||
    value > (parameter.max ?? cap.max!) ||
    (parameter.property === 'teeth' && !Number.isInteger(value))
  )
    error('value outside supported range')
  next.parameters = next.parameters.map((p) => (p.id === parameter.id ? { ...p, value } : p))
  const target = targetFor(next, parameter)
  if (parameter.property === 'gravity') next.gravity = value as number
  else if (parameter.property === 'direction') {
    const g = target as GearObject
    g.rpm = Math.abs(g.rpm) * (value === 'clockwise' ? -1 : 1)
  } else if (parameter.property === 'initialAngle') {
    const c = next.connections.find((c) => c.to === target!.id)!
    if (c.kind !== 'rod' && c.kind !== 'rope') error('missing pendulum link')
    const parent = next.objects.find((o) => o.id === c.from)!,
      child = target as BobObject,
      a = ((value as number) * Math.PI) / 180
    // Shift the whole distal chain by the parent's displacement; keep each downstream angle.
    const delta: [number, number, number] = [
      parent.position[0] + c.length * Math.sin(a) - child.position[0],
      parent.position[1] - c.length * Math.cos(a) - child.position[1],
      0,
    ]
    let id: string | undefined = child.id
    while (id) {
      const o = next.objects.find((o) => o.id === id)!
      o.position = o.position.map((p, i) => p + delta[i]) as [number, number, number]
      id = next.connections.find((c) => c.from === id)?.to
    }
  } else if (parameter.property === 'initialDisplacement') {
    const spring = next.connections.find((c) => c.kind === 'spring')!
    if (spring.kind !== 'spring' || target?.kind !== 'block') error('missing spring block')
    const anchor = next.objects.find((o) => o.id === spring.from)!
    target.position[1] =
      anchor.position[1] -
      spring.restLength -
      (target.mass * next.gravity) / spring.stiffness -
      (value as number)
  } else if (parameter.property === 'teeth') {
    const gear = target as GearObject
    const module = gear.radius / gear.teeth
    gear.teeth = value as number
    gear.radius = module * gear.teeth
    // Acyclic graph: retain each mesh direction, and move connected centres to the new pitch distance.
    const root =
      next.objects.find((o) => o.kind === 'gear' && o.driver && connected(next, o.id, gear.id)) ||
      gear
    const visited = new Set([root.id]),
      queue = [root]
    while (queue.length) {
      const parent = queue.shift()! as GearObject
      for (const c of next.connections) {
        if (c.kind !== 'mesh') continue
        const other = c.from === parent.id ? c.to : c.to === parent.id ? c.from : null
        if (!other || visited.has(other)) continue
        const child = next.objects.find((o) => o.id === other) as GearObject
        const oldParent = scene.objects.find((o) => o.id === parent.id)!,
          oldChild = scene.objects.find((o) => o.id === child.id)!
        const dx = oldChild.position[0] - oldParent.position[0],
          dy = oldChild.position[1] - oldParent.position[1],
          d = Math.hypot(dx, dy)
        const reach = parent.radius + child.radius
        child.position = [
          parent.position[0] + (dx / d) * reach,
          parent.position[1] + (dy / d) * reach,
          parent.position[2],
        ]
        visited.add(child.id)
        queue.push(child)
      }
    }
  } else {
    ;(target as unknown as Record<string, ParameterValue>)[parameter.property] = value
    if (parameter.property === 'length') repositionPendulum(next, scene)
  }
  next.parameters = next.parameters.map((p) => ({ ...p, value: readParameterValue(next, p) }))
  return next
}
function connected(scene: ScientificScene, a: string, b: string) {
  const seen = new Set([a]),
    queue = [a]
  while (queue.length) {
    const id = queue.shift()!
    if (id === b) return true
    for (const c of scene.connections) {
      const other = c.from === id ? c.to : c.to === id ? c.from : null
      if (other && !seen.has(other)) {
        seen.add(other)
        queue.push(other)
      }
    }
  }
  return false
}
/** Source-labelled edits win; unchanged source bindings retain manual controls, even after parameter-ID changes. */
export function mergeUserParameters(
  updatedScene: ScientificScene,
  previousSourceScene: ScientificScene,
  overrides: Record<string, ParameterValue>
): ScientificScene {
  let result = structuredClone(updatedScene)
  for (const [id, value] of Object.entries(overrides)) {
    const old = previousSourceScene.parameters.find((p) => p.id === id)
    if (!old) continue
    const next = result.parameters.find((p) => parameterBindingKey(p) === parameterBindingKey(old))
    if (!next) continue
    const before = readParameterValue(previousSourceScene, old),
      incoming = readParameterValue(updatedScene, next)
    if (
      typeof before === 'number' && typeof incoming === 'number'
        ? Math.abs(before - incoming) > 1e-5 * Math.max(1, Math.abs(before))
        : before !== incoming
    )
      continue
    try {
      result = applyParameter(result, next, value)
    } catch {
      /* Removed/range-constrained controls intentionally discard the override. */
    }
  }
  return result
}
