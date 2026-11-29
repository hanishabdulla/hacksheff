import type { ScientificScene, ScientificObject } from './contracts'
import { validateScientificScene } from './validation'

function chain(scene: ScientificScene) {
  const anchor = scene.objects.find((o) => o.kind === 'anchor')
  if (!anchor) return []
  const result: ScientificObject[] = [anchor]
  const edges = new Map(scene.connections.map((c) => [c.from, c]))
  let edge = edges.get(anchor.id)
  while (edge) {
    const next = scene.objects.find((o) => o.id === edge!.to)
    if (!next) break
    result.push(next)
    edge = edges.get(next.id)
  }
  return result
}
/** Match identities, never infer new physical relationships. All topology still comes from the crop. */
export function reconcileScientificIds(
  next: ScientificScene,
  previous: ScientificScene,
): ScientificScene {
  if (next.family !== previous.family) return next
  const ids = new Map<string, string>([[next.id, previous.id]]),
    used = new Set<string>(),
    reserved = new Set(
      [...previous.objects, ...previous.connections].map((item) => item.id),
    )
  const oldChain =
    previous.family === 'pendulum' || previous.family === 'spring'
      ? chain(previous)
      : []
  const newChain = oldChain.length ? chain(next) : []
  for (const [i, item] of newChain.entries())
    if (oldChain[i]?.kind === item.kind) {
      ids.set(item.id, oldChain[i].id)
      used.add(oldChain[i].id)
    }
  for (const item of next.objects) {
    if (ids.has(item.id)) continue
    const same = previous.objects.find(
      (o) => o.id === item.id && o.kind === item.kind && !used.has(o.id),
    )
    const reach =
      item.kind === 'gear'
        ? Math.max(0.2, item.radius)
        : item.kind === 'bob'
          ? Math.max(0.2, item.radius * 3)
          : 0.5
    const nearest = previous.objects
      .filter(
        (o) =>
          o.kind === item.kind &&
          !used.has(o.id) &&
          Math.hypot(...o.position.map((v, i) => v - item.position[i])) <=
            reach,
      )
      .sort(
        (a, b) =>
          Math.hypot(...a.position.map((v, i) => v - item.position[i])) -
          Math.hypot(...b.position.map((v, i) => v - item.position[i])),
      )[0]
    const match = same || nearest
    let id = match?.id || item.id
    while (used.has(id) || (!match && reserved.has(id))) id += '-new'
    ids.set(item.id, id)
    used.add(id)
  }
  const objects = next.objects.map((o) => ({ ...o, id: ids.get(o.id)! }))
  const connections = next.connections.map((c) => {
    const from = ids.get(c.from)!,
      to = ids.get(c.to)!
    const old = previous.connections.find(
      (p) =>
        (p.kind === c.kind && p.from === from && p.to === to) ||
        (p.kind === 'mesh' &&
          c.kind === 'mesh' &&
          p.from === to &&
          p.to === from),
    )
    let id = old?.id || c.id
    while (used.has(id) || (!old && reserved.has(id))) id += '-new'
    used.add(id)
    ids.set(c.id, id)
    return { ...c, id, from, to }
  })
  const parameterIds = new Map<string, string>()
  const parameters = next.parameters.map((p) => {
    const targetId = p.targetId ? ids.get(p.targetId) || p.targetId : undefined
    const old = previous.parameters.find(
      (a) =>
        a.property === p.property && (a.targetId || '') === (targetId || ''),
    )
    const id = old?.id || p.id
    parameterIds.set(p.id, id)
    return { ...p, id, ...(targetId ? { targetId } : {}) }
  })
  const measurementIds = new Map<string, string>()
  const measurements = next.measurements.map((m) => {
    const targetId = m.targetId ? ids.get(m.targetId) || m.targetId : undefined
    const old = previous.measurements.find(
      (a) =>
        a.property === m.property && (a.targetId || '') === (targetId || ''),
    )
    const id = old?.id || m.id
    measurementIds.set(m.id, id)
    return { ...m, id, ...(targetId ? { targetId } : {}) }
  })
  const annotations = next.annotations.map((a) => {
    const targetId = a.targetId ? ids.get(a.targetId) || a.targetId : undefined
    const old = previous.annotations.find(
      (p) => p.targetId === targetId && p.title === a.title,
    )
    return {
      ...a,
      id: old?.id || a.id,
      text: a.text.replace(/\{(parameter|measurement):([^{}]+)\}/g, (token, kind: string, id: string) => {
        const mapped = (kind === 'parameter' ? parameterIds : measurementIds).get(id)
        return mapped ? `{${kind}:${mapped}}` : token
      }),
      ...(targetId ? { targetId } : {}),
      ...(a.measurementId
        ? {
            measurementId:
              measurementIds.get(a.measurementId) || a.measurementId,
          }
        : {}),
    }
  })
  return validateScientificScene({
    ...next,
    id: previous.id,
    objects,
    connections,
    parameters,
    measurements,
    annotations,
  })
}

/** Scene-level bindings travel with an attachment's stable identity. */
export function identifyScene(
  scene: ScientificScene,
  id: string,
): ScientificScene {
  const previous = scene.id
  return validateScientificScene({
    ...scene,
    id,
    parameters: scene.parameters.map((p) =>
      p.targetId === previous ? { ...p, targetId: id } : p,
    ),
    measurements: scene.measurements.map((m) =>
      m.targetId === previous ? { ...m, targetId: id } : m,
    ),
  })
}
