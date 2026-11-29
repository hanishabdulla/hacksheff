/** Model-authored data only. No URLs, expressions, HTML, scripts or dynamic event handlers. */
export type WidgetDescriptor =
  | {
      version: 1
      kind: 'graph'
      title: string
      coefficients: number[]
      domain: [number, number]
      tangent: boolean
      x?: number
    }
  | {
      version: 1
      kind: 'wave'
      title: string
      amplitude: number
      frequency: number
      wavelength: number
      phase: number
    }
  | { version: 1; kind: 'probability'; title: string; trials: number; probability: number }
  | {
      version: 1
      kind: 'geometry'
      title: string
      points: [number, number][]
      angle: number
      scale: number
    }
  | { version: 1; kind: 'sorting'; title: string; values: number[] }
  | {
      version: 1
      kind: 'rc-circuit'
      title: string
      resistance: number
      capacitance: number
      voltage: number
    }
  | {
      version: 1
      kind: 'gear-ratio'
      title: string
      driverTeeth: number
      drivenTeeth: number
      rpm: number
    }
  | { version: 1; kind: 'illustration'; title: string; elements: IllustrationElement[] }

export type IllustrationElement =
  | { kind: 'line' | 'arrow'; x: number; y: number; x2: number; y2: number; color: string }
  | { kind: 'circle'; x: number; y: number; radius: number; color: string }
  | { kind: 'rect'; x: number; y: number; width: number; height: number; color: string }
  | { kind: 'text'; x: number; y: number; text: string; color: string }

const fail = (message: string): never => {
  throw new Error(`Invalid educational visual: ${message}`)
}
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return fail('expected an object')
  return v as Record<string, unknown>
}
function keys(v: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(v).some((k) => !allowed.includes(k))) fail('unsupported field')
}
function number(v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
    return fail('number outside supported range')
  return v
}
function text(v: unknown, max = 120): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max) return fail('invalid text')
  return v
}
function numbers(v: unknown, minCount: number, maxCount: number, min: number, max: number) {
  if (!Array.isArray(v) || v.length < minCount || v.length > maxCount)
    return fail('invalid numeric array')
  return v.map((n) => number(n, min, max))
}
export function validateWidgetDescriptor(input: unknown): WidgetDescriptor {
  const o = record(input)
  if (o.version !== 1) fail('unsupported version')
  const base = { version: 1 as const, title: text(o.title, 80) }
  const allowed = (...extra: string[]) => keys(o, ['version', 'kind', 'title', ...extra])
  switch (o.kind) {
    case 'graph': {
      allowed('coefficients', 'domain', 'tangent', 'x')
      const domain = numbers(o.domain, 2, 2, -100, 100) as [number, number]
      if (domain[1] - domain[0] < 0.1 || typeof o.tangent !== 'boolean')
        fail('invalid graph domain/tangent')
      return {
        ...base,
        kind: 'graph',
        coefficients: numbers(o.coefficients, 1, 7, -1000, 1000),
        domain,
        tangent: o.tangent as boolean,
        ...(o.x === undefined ? {} : { x: number(o.x, domain[0], domain[1]) }),
      }
    }
    case 'wave':
      allowed('amplitude', 'frequency', 'wavelength', 'phase')
      return {
        ...base,
        kind: 'wave',
        amplitude: number(o.amplitude, 0, 10),
        frequency: number(o.frequency, 0.05, 10),
        wavelength: number(o.wavelength, 0.1, 20),
        phase: number(o.phase, -Math.PI * 2, Math.PI * 2),
      }
    case 'probability': {
      allowed('trials', 'probability')
      const trials = number(o.trials, 1, 30)
      if (!Number.isInteger(trials)) fail('trials must be an integer')
      return { ...base, kind: 'probability', trials, probability: number(o.probability, 0, 1) }
    }
    case 'geometry': {
      allowed('points', 'angle', 'scale')
      if (!Array.isArray(o.points) || o.points.length < 3 || o.points.length > 12)
        fail('polygon needs 3–12 vertices')
      const points = (o.points as unknown[]).map((p) => numbers(p, 2, 2, -5, 5) as [number, number])
      return {
        ...base,
        kind: 'geometry',
        points,
        angle: number(o.angle, -180, 180),
        scale: number(o.scale, 0.1, 3),
      }
    }
    case 'sorting':
      allowed('values')
      return { ...base, kind: 'sorting', values: numbers(o.values, 2, 20, 0, 100) }
    case 'rc-circuit':
      allowed('resistance', 'capacitance', 'voltage')
      return {
        ...base,
        kind: 'rc-circuit',
        resistance: number(o.resistance, 1, 1e7),
        capacitance: number(o.capacitance, 1e-9, 1),
        voltage: number(o.voltage, 0.1, 100),
      }
    case 'gear-ratio': {
      allowed('driverTeeth', 'drivenTeeth', 'rpm')
      const driverTeeth = number(o.driverTeeth, 6, 80),
        drivenTeeth = number(o.drivenTeeth, 6, 80)
      if (!Number.isInteger(driverTeeth) || !Number.isInteger(drivenTeeth))
        fail('gear teeth must be integers')
      return {
        ...base,
        kind: 'gear-ratio',
        driverTeeth,
        drivenTeeth,
        rpm: number(o.rpm, -120, 120),
      }
    }
    case 'illustration': {
      allowed('elements')
      if (!Array.isArray(o.elements) || !o.elements.length || o.elements.length > 60)
        fail('illustration needs 1–60 primitives')
      const elements = (o.elements as unknown[]).map((input): IllustrationElement => {
        const e = record(input),
          kind = e.kind
        if (!['line', 'arrow', 'circle', 'rect', 'text'].includes(kind as string))
          return fail('unsupported primitive')
        const color = text(e.color, 7)
        if (!/^#[a-f0-9]{6}$/i.test(color)) fail('colour must be a hex value')
        const p = { x: number(e.x, 0, 600), y: number(e.y, 0, 400), color }
        const k = (...extra: string[]) => keys(e, ['kind', 'x', 'y', 'color', ...extra])
        if (kind === 'line' || kind === 'arrow') {
          k('x2', 'y2')
          return { ...p, kind, x2: number(e.x2, 0, 600), y2: number(e.y2, 0, 400) }
        }
        if (kind === 'circle') {
          k('radius')
          return { ...p, kind, radius: number(e.radius, 1, 180) }
        }
        if (kind === 'rect') {
          k('width', 'height')
          return { ...p, kind, width: number(e.width, 1, 600), height: number(e.height, 1, 400) }
        }
        k('text')
        return { ...p, kind: 'text' as const, text: text(e.text, 100) }
      })
      return { ...base, kind: 'illustration', elements }
    }
    default:
      return fail('unsupported kind; ask for a supported visual instead')
  }
}

export function parseWidgetDescriptor(serialized: string): WidgetDescriptor | null {
  if (!serialized || serialized.length > 40_000) return null
  try {
    return validateWidgetDescriptor(JSON.parse(serialized))
  } catch {
    return null
  }
}

/** Ordinary least-degree-first coefficients; never an evaluated expression. */
export function polynomialValue(coefficients: number[], x: number) {
  return coefficients.reduceRight((value, c) => value * x + c, 0)
}
export function polynomialDerivative(coefficients: number[], x: number) {
  return polynomialValue(
    coefficients.slice(1).map((c, i) => c * (i + 1)),
    x
  )
}
export function binomialProbability(n: number, p: number, k: number) {
  if (p === 0) return k === 0 ? 1 : 0
  if (p === 1) return k === n ? 1 : 0
  let choose = 1
  for (let i = 1; i <= k; i++) choose *= (n - i + 1) / i
  return choose * p ** k * (1 - p) ** (n - k)
}

/** Exact small schema; optional fields appear only for the selected kind and are checked locally. */
export const WIDGET_DESCRIPTOR_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    version: { type: 'integer', enum: [1] },
    kind: {
      type: 'string',
      enum: [
        'graph',
        'wave',
        'probability',
        'geometry',
        'sorting',
        'rc-circuit',
        'gear-ratio',
        'illustration',
      ],
    },
    title: { type: 'string' },
    coefficients: { type: 'array', items: { type: 'number' } },
    domain: { type: 'array', items: { type: 'number' } },
    tangent: { type: 'boolean' },
    amplitude: { type: 'number' },
    frequency: { type: 'number' },
    wavelength: { type: 'number' },
    phase: { type: 'number' },
    trials: { type: 'integer' },
    probability: { type: 'number' },
    points: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
    angle: { type: 'number' },
    scale: { type: 'number' },
    values: { type: 'array', items: { type: 'number' } },
    resistance: { type: 'number' },
    capacitance: { type: 'number' },
    voltage: { type: 'number' },
    driverTeeth: { type: 'integer' },
    drivenTeeth: { type: 'integer' },
    rpm: { type: 'number' },
    x: { type: 'number' },
    elements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['line', 'arrow', 'circle', 'rect', 'text'] },
          x: { type: 'number' },
          y: { type: 'number' },
          x2: { type: 'number' },
          y2: { type: 'number' },
          radius: { type: 'number' },
          width: { type: 'number' },
          height: { type: 'number' },
          text: { type: 'string' },
          color: { type: 'string' },
        },
        required: ['kind', 'x', 'y', 'color'],
      },
    },
  },
  required: ['version', 'kind', 'title'],
} as const

export const WIDGET_CAPABILITIES = `Return data only, version:1, title (<=80 chars), one kind:
graph: coefficients [constant,x,x²,...] 1–7 finite values in ±1000, domain:[min,max] within ±100, tangent:boolean. Use the student's exact polynomial; tangent is the exact derivative.
wave: amplitude 0..10, frequency .05..10 Hz, wavelength .1..20 m, phase ±2π radians; y=A sin(2πx/λ−2πft+phase).
probability: trials integer1..30, probability0..1; exact binomial distribution, not random trial evidence.
geometry: points 3–12 [x,y] vertices in ±5, angle -180..180 degrees, scale .1..3; rotation/scaling about origin.
sorting: values2..20 finite numbers0..100; deterministic bubble-sort step explorer, conceptual algorithm only.
rc-circuit: resistance1..10000000 ohm, capacitance1e-9..1 farad, voltage.1..100 V; ideal charging capacitor Vc=V(1-exp(-t/RC)), not general circuit physics.
gear-ratio: driverTeeth and drivenTeeth integers6..80, rpm -120..120; conceptual two-gear ratio explorer, no torque/contact dynamics. Actual diagram-derived gear scenes should use the scientific runtime.
illustration: elements1..60; each kind line/arrow/circle/rect/text, x0..600,y0..400,color#rrggbb. line/arrow x2,y2; circle radius1..180; rect width,height; text text<=100 chars. Coordinates use a600×400 drawing area. No raw SVG.
Include ONLY fields for that kind. Never include HTML, JavaScript, expression strings, URLs, imports, tools, CSS, handlers or code. Unsupported requests must fail clearly rather than inventing a supported substitute. Use paper/graphite/slate styling. Model output is data; runtime is trusted locally bundled code. These are conceptual educational visuals, not validated general physical simulations.`
