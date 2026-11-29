import type { ScientificScene, SimulationAnnotation, SimulationSnapshot } from './contracts'
import { readParameterValue } from './parameters'

const display = (value: unknown, unit = '') => typeof value === 'number'
  ? `${Number(value.toFixed(3))}${unit ? ' ' + unit : ''}` : String(value ?? '—')

/** Model text is plain text. Dynamic values reference allowlisted runtime IDs, never expressions. */
export function annotationText(a: SimulationAnnotation, scene: ScientificScene, snapshot: SimulationSnapshot): string {
  let resolved = a.text.replace(/\{(parameter|measurement):([^{}]+)\}/g, (_token, kind: string, id: string) => {
    if (kind === 'parameter') {
      const p = scene.parameters.find(p => p.id === id)
      return p ? display(readParameterValue(scene, p), p.unit) : '—'
    }
    const m = scene.measurements.find(m => m.id === id)
    return m ? display(snapshot.measurements[id], m.unit) : '—'
  })
  if (!/\{(?:parameter|measurement):/.test(a.text) && /\d/.test(a.text)) {
    // Legacy AI prose froze values at generation. Display current authored facts instead of
    // guessing replacements inside arbitrary sentences (which could change their meaning).
    const target = scene.objects.find(o => o.id === a.targetId) || scene.connections.find(c => c.id === a.targetId)
    if (target?.kind === 'spring') resolved = `Stiffness ${display(target.stiffness, 'N/m')}; damping ${display(target.damping, 'N·s/m')}; rest length ${display(target.restLength, 'm')}.`
    else if (target?.kind === 'gear') resolved = `${target.teeth} teeth. Meshing gears rotate in opposite directions; speed follows their tooth-count ratio.`
    else if (target?.kind === 'bob' || target?.kind === 'block') resolved = `Mass ${display(target.mass, 'kg')}. Current motion is calculated locally.`
    else if (target?.kind === 'rod' || target?.kind === 'rope') resolved = `Link length ${display(target.length, 'm')}. Its endpoints obey this constraint.`
    else resolved = 'Explore the current parameters and live measurements for this model.'
  }
  return resolved
}
