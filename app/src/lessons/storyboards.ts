import type { LessonAction, LessonBeat, LessonId } from './definitions'
import { LESSON_TARGETS, LESSON_NOTE_SLOTS, type LessonRect } from './targets'
import { handwriting, type PenPath } from '../notebook/layers/handwriting'

interface AuthoredAction extends Omit<LessonAction, 'id' | 'at'> { key: string; offset?: number }
const rect = (x: number, y: number, w: number, h: number): LessonRect => ({ x, y, w, h })
const centre = (b: LessonRect): [number, number] => [b.x + b.w / 2, b.y + b.h / 2]
const bounds = (paths: PenPath[]): LessonRect => {
  const points = paths.flat(), xs = points.map(p => p[0]), ys = points.map(p => p[1])
  return rect(Math.min(...xs) - 3, Math.min(...ys) - 3, Math.max(6, Math.max(...xs) - Math.min(...xs) + 6), Math.max(6, Math.max(...ys) - Math.min(...ys) + 6))
}
const arrowPaths = (from: [number, number], to: [number, number], head = 10): PenPath[] => {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0])
  return [[from, to], [[to[0] - head * Math.cos(angle - .5), to[1] - head * Math.sin(angle - .5)], to], [[to[0] - head * Math.cos(angle + .5), to[1] - head * Math.sin(angle + .5)], to]]
}
const arc = (x: number, y: number, radius: number, from: number, to: number, withHead = true): PenPath[] => {
  const path: PenPath = Array.from({ length: 37 }, (_, i) => [x + Math.cos(from + (to - from) * i / 36) * radius, y + Math.sin(from + (to - from) * i / 36) * radius])
  return withHead ? [path, ...arrowPaths(path[path.length - 2], path[path.length - 1], 9).slice(1)] : [path]
}
/** Pure, authored page-space storyboards. No capture, grounding, layout search or cloud work. */
function author(id: LessonId): Record<string, AuthoredAction[]> {
  const target = (key: string) => {
    const b = LESSON_TARGETS[id][key]
    if (!b) throw new Error(`Unknown authored ${id} target: ${key}`)
    return { ...b }
  }
  const draw = (kind: LessonAction['kind'], name: string, key: string, beat: number, custom?: LessonRect, offset = .08): AuthoredAction => ({ key, kind, target: name, beat, offset, geometry: { bounds: custom || target(name) } })
  const hi = (name: string, beat: number, key = name, custom?: LessonRect, offset = .08) => draw('highlight', name, key, beat, custom, offset)
  const under = (name: string, beat: number, key = name, custom?: LessonRect, offset = .08) => draw('underline', name, key, beat, custom, offset)
  const circle = (name: string, beat: number, key = name) => draw('circle', name, key, beat)
  const note = (name: string, index: number, text: string, beat: number, key = `note-${index + 1}`, offset = .2): AuthoredAction => {
    const slot = { ...LESSON_NOTE_SLOTS[id][index] }
    return { key, kind: 'note', target: name, beat, text, offset, geometry: { bounds: slot, noteBox: slot, fontSize: index < 8 ? 21 : 18 } }
  }
  const stroke = (name: string, paths: PenPath[], beat: number, key: string, kind: 'sketch' | 'freehand' | 'arrow' = 'sketch', offset = .08): AuthoredAction => ({ key, kind, target: name, beat, offset, geometry: { bounds: bounds(paths), paths } })
  const edge = (name: string, to: string): PenPath[] => {
    const a = target(name), b = target(to), from = centre(a), end = centre(b)
    const dx = end[0] - from[0], dy = end[1] - from[1], distance = Math.hypot(dx, dy)
    const r1 = Math.min(a.w, a.h) / 2 + 3, r2 = Math.min(b.w, b.h) / 2 + 3
    return arrowPaths([from[0] + dx / distance * r1, from[1] + dy / distance * r1], [end[0] - dx / distance * r2, end[1] - dy / distance * r2])
  }
  const arrow = (name: string, to: string, beat: number, key: string, offset = .08): AuthoredAction => ({ ...stroke(name, edge(name, to), beat, key, 'arrow', offset), toTarget: to })
  const digit = (name: string, text: string, beat: number, key: string, dx = 0): AuthoredAction => {
    const b = target(name), x = b.x + b.w / 2 - 7 + dx
    return { ...stroke(name, handwriting(text, x, b.y + 2, b.w, 20), beat, key), text }
  }
  if (id === 'pendulum') {
    const pivot = centre(target('pivot')), bob = centre(target('bob'))
    const radius = Math.hypot(bob[0] - pivot[0], bob[1] - pivot[1]), angle = Math.atan2(bob[1] - pivot[1], bob[0] - pivot[0])
    return {
      restoring: [
        hi('restoringForce', 1, 'force-law'), note('restoringForce', 0, 'F = −kx ⇒ a = −(k/m)x', 1),
        hi('acceleration', 2, 'acceleration-law'), note('acceleration', 1, 'ω² = k/m; acceleration opposes x.', 2),
        under('restoringForce', 3, 'negative-restoring-law'), under('acceleration', 4, 'linear-shm'),
      ],
      diagram: [
        circle('pivot', 0), hi('length', 0, 'length-label', undefined, .4), circle('bob', 0), circle('mass', 0, 'mass-label'),
        stroke('angle', arc(pivot[0], pivot[1], 48, angle, Math.PI / 2, false), 1, 'angle-arc'),
        stroke('bob', arrowPaths([bob[0], bob[1] + 4], [bob[0], 611]), 2, 'gravity-arrow', 'arrow'),
        note('length', 2, 'L sets the scale; m is the bob mass.', 2),
      ],
      torque: [
        hi('torque', 0), stroke('bob', arrowPaths(bob, [bob[0] - 56, bob[1] + 23]), 1, 'restoring-force', 'arrow'),
        under('smallAngle', 2), note('torque', 3, 'τ = −mgL sinθ; sinθ ≈ θ in radians.', 2),
      ],
      period: [
        hi('period', 0), draw('circle', 'period', 'period-is-one-cycle', 1, rect(570, 510, 30, 40)),
        note('period', 4, 'T² = (4π²/g)L; bob mass cancels.', 3),
        note('period', 5, 'L: 1 → 4 m gives T: 2.01 → 4.01 s.', 2), under('assumptions', 4, 'small-angle-caveat'),
      ],
      energy: [
        hi('energyFormula', 0), hi('kinetic', 1), hi('potential', 1),
        stroke('turning', arc(pivot[0], pivot[1], radius + 10, angle, Math.PI - angle, false), 2, 'turning-to-turning'),
        note('turning', 6, 'At turns: v = 0 and PE is maximum.', 2), note('equilibrium', 7, 'At bottom: KE max; KE + PE = constant.', 3),
      ],
      launch: [under('period', 2, 'experiment-period-prediction')],
    }
  }
  if (id === 'dijkstra') {
    const b = target('distanceB'), digitX = b.x + b.w / 2 - 7
    return {
      graph: [circle('source', 0), under('weightAB', 1, 'example-edge-weight'), hi('initial', 3),
        note('initial', 0, 'Start d(A)=0; all other distances = ∞.', 3), note('diagram', 1, 'Minimise total cost, not the edge count.', 2)],
      relax: [hi('relaxTest', 0), under('relaxUpdate', 1), arrow('source', 'nodeB', 1, 'tentative-direct-route'), digit('distanceB', '4', 1, 'tentative-b-four'),
        arrow('source', 'nodeC', 2, 'relax-a-c'), digit('distanceC', '2', 2, 'tentative-c-two'), arrow('nodeC', 'nodeB', 3, 'relax-c-b'),
        stroke('distanceB', [[[digitX - 3, b.y + 22], [digitX + 18, b.y + 1]], ...handwriting('3', digitX + 31, b.y + 2, 50, 20)], 3, 'replace-b-four-with-three'),
        note('relaxTest', 2, 'd(B) = min(4, 2+1) = 3; prev(B)=C.', 3, 'relax-calculation', .42),
        note('predecessor', 3, 'Improve d(v) only if d(u)+w(u,v)<d(v).', 1, 'strict-relaxation', .58)],
      greedy: [hi('queue', 0), arrow('nodeB', 'nodeD', 2, 'settle-toward-d'), arrow('nodeD', 'nodeE', 3, 'predecessor-to-e'),
        note('queue', 4, 'Settle in order: A → C → B → D → E.', 0), note('queue', 5, 'A min-heap picks the cheapest frontier.', 1)],
      costs: [stroke('path', [edge('source', 'nodeC')[0], edge('nodeC', 'nodeB')[0], edge('nodeB', 'nodeD')[0], edge('nodeD', 'nodeE')[0]], 1, 'optimal-predecessor-path'),
        digit('distanceD', '8', 0, 'final-d-eight'), digit('distanceE', '10', 0, 'final-e-ten'), hi('distances', 0), under('complexity', 2),
        note('distances', 6, 'A0, C2, B3, D8, E10; cost = 2+1+5+2.', 1)],
      launch: [circle('weightBD', 0, 'edge-to-edit'),
        note('edgeBD', 7, 'Experiment B–D=20: A→C→E, cost12 (tie).', 1),
        stroke('edgeCE', [edge('source', 'nodeC')[0], edge('nodeC', 'nodeE')[0]], 2, 'new-cost-twelve-route')],
    }
  }
  if (id === 'gears') {
    const driver = centre(target('driver')), driven = centre(target('driven'))
    return {
      mesh: [circle('driver', 0), circle('driven', 0), under('driverTeeth', 0), under('drivenTeeth', 0),
        stroke('driverRotation', arc(driver[0], driver[1], 79, -2.5, .5), 2, 'driver-clockwise'),
        stroke('drivenRotation', arc(driven[0], driven[1], 139, -.2, -3.1), 2, 'driven-counterclockwise'),
        circle('mesh', 1), under('shafts', 3), under('bearings', 3),
        note('mesh', 0, 'External meshing gears counter-rotate.', 2), note('assumptions', 1, 'Equal tooth pitch; no slip in this model.', 1)],
      ratio: [hi('ratio', 0), circle('driverShaft', 1), circle('drivenShaft', 1),
        note('ratio', 2, 'ω2 = −(20/40)ω1 = −0.5ω1.', 2), under('signedRatio', 3),
        note('ratio', 3, 'More output teeth ⇒ lower output speed.', 2, 'teeth-speed-rule', .6), hi('assumptions', 4)],
      power: [hi('power', 0), under('torque', 1), note('power', 4, 'Lossless: τin ωin = τout ωout.', 1),
        note('torque', 5, 'Half speed ⇒ double torque (ideal only).', 1, 'ideal-torque-rule', .55),
        note('power', 6, 'Runtime = kinematics, not contact forces.', 3)],
      launch: [hi('inputSpeed', 1), note('drivenTeeth', 8, '40 → 60 teeth', 2, 'output-tooth-edit'),
        under('outputSpeed', 1, 'baseline-output'), note('outputSpeed', 7, '120 × 20/60 = 40 RPM; opposite direction.', 4)],
    }
  }
  if (id === 'piston') {
    const flow: PenPath[] = [...arrowPaths([240, 333], [240, 375]), ...arrowPaths([240, 389], [280, 520]), ...arrowPaths([280, 520], [240, 575])]
    const crank: PenPath[] = [[[240, 575], [280, 520]], ...arc(240, 575, 38, -Math.PI / 2, Math.atan2(-55, 40), false)]
    const assembly = target('assembly'), row = (n: number) => rect(assembly.x, assembly.y + n * 24.3, assembly.w, 26)
    const exploded: PenPath[] = Array.from({ length: 6 }, (_, i) => { const x = 318 + i * 32; return [[x, 690], [x + 21, 690], [x + 21, 709], [x, 709], [x, 690]] })
    return {
      parts: [circle('flywheel', 0), circle('crankshaft', 0), circle('rod', 0), circle('pin', 0), circle('piston', 0), circle('sleeve', 1),
        note('sleeve', 0, 'Sleeve guides; pin joins; rod transfers.', 1), note('forcePath', 1, 'Piston → wrist pin → rod → crankshaft.', 2), stroke('forcePath', flow, 2, 'component-force-path')],
      assembly: [hi('assembly', 0, 'mount-main-axis', row(0)), hi('assembly', 0, 'fit-rod', row(1), .35), hi('assembly', 0, 'insert-wrist-pin', row(2), .65), hi('assembly', 1, 'sleeve-last', row(3)),
        note('assembly', 2, 'Order: crank → rod → wrist pin → sleeve.', 0), note('accessibility', 3, 'Fit the sleeve last: keep pin access clear.', 2), under('accessibility', 2, 'pin-access-reason', row(3))],
      force: [hi('pressure', 0), circle('area', 0), stroke('piston', arrowPaths([240, 314], [240, 367]), 0, 'piston-pressure-force', 'arrow'), hi('torque', 1),
        stroke('crankshaft', crank, 1, 'crank-radius-and-angle'), note('pressure', 4, 'F = P A; a larger area gives more force.', 2),
        note('torque', 5, 'τ = F r sinφ; r is the lever arm.', 3), note('torque', 6, 'Gas force varies; this CAD has no solver.', 4)],
      launch: [under('pinLabel', 1, 'inspect-wrist-pin'), note('diagram', 7, 'Explode exposes joints; it changes no force.', 2),
        stroke('diagram', exploded, 0, 'six-separated-components'), note('pin', 8, 'Access the wrist pin', 3, 'rebuild-interface')],
    }
  }
  const leftPiston = centre(target('leftPiston')), rightPiston = centre(target('rightPiston')), crank = centre(target('crankshaft'))
  const forceFlow = [...arrowPaths(leftPiston, centre(target('leftRod'))), ...arrowPaths(centre(target('leftRod')), crank), ...arrowPaths(rightPiston, centre(target('rightRod'))), ...arrowPaths(centre(target('rightRod')), crank)]
  const pv: PenPath[] = [[[90, 716], [90, 684]], [[90, 716], [278, 716]], [[111, 708], [143, 693], [242, 689], [222, 706], [111, 708]], ...handwriting('p', 78, 679, 20, 13), ...handwriting('V', 273, 701, 20, 13)]
  return {
    structure: [circle('leftPiston', 0), circle('rightPiston', 0), circle('leftRod', 1), circle('rightRod', 1), circle('valveLifters', 2), circle('valveSprings', 2),
      stroke('rods', forceFlow, 1, 'opposed-force-transmission'), circle('timing', 2, 'schematic-timing-only'),
      note('verified', 0, 'Verified: both pistons + connecting rods.', 0), note('valveLifters', 1, 'Verified: valve lifters + valve springs.', 2),
      note('assumptions', 2, 'Crank/timing/housing IDs are hypotheses.', 4), hi('verified', 4), under('assumptions', 4)],
    pressure: [hi('pressure', 0), circle('pressureArea', 0), hi('torque', 1), under('crankVariables', 2),
      note('pressure', 3, 'Uniform effective pressure: F = P A.', 0), note('torque', 4, 'τ = F r sinφ; force direction matters.', 2),
      note('pistons', 5, 'Multiple cylinders can smooth delivery.', 3)],
    work: [hi('power', 0), under('angularSpeed', 0), hi('work', 1), note('power', 6, 'P = τ ω; expansion work W = ∫p dV.', 1),
      note('work', 7, 'Cycle work = p–V loop area; losses remain.', 2), stroke('workPath', pv, 2, 'illustrative-p-v-cycle')],
    launch: [stroke('diagram', [[[96, 456], [510, 456]], [[96, 446], [96, 466]], [[510, 446], [510, 466]]], 1, 'schematic-section-plane', 'freehand'),
      note('cadCaveat', 9, 'Section = visibility', 2, 'section-is-inspection'), under('cadCaveat', 3, 'not-an-operating-engine')],
  }
}

/** Sentence beats retain the exact original WAV text; fractions are authored fallback cues. */
export function storyboard(id: LessonId, segmentId: string, text: string): { actions: LessonAction[]; beats: LessonBeat[] } {
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z])/u), counts = sentences.map(sentence => sentence.split(/\s+/).length), total = counts.reduce((a, b) => a + b, 0)
  let consumed = 0
  const beats = sentences.map((sentence, index) => { const at = consumed / total; consumed += counts[index]; return { text: sentence, at, end: consumed / total } })
  const specs = author(id)[segmentId] || []
  const actions = specs.map(({ key, offset = .08, beat = 0, ...action }) => {
    const index = Math.max(0, Math.min(beats.length - 1, beat)), cue = beats[index]
    return { ...action, id: `${id}-${segmentId}-${key}`, beat: index, at: Math.min(.99, cue.at + (cue.end - cue.at) * offset) }
  })
  return { actions, beats }
}
