import type { MarkKind } from '../notebook/layers/annotations'
import type { LessonRect } from './targets'
import { storyboard } from './storyboards'
export type LessonId = 'pendulum' | 'dijkstra' | 'gears' | 'piston' | 'engine'
export interface LessonBeat { text: string; at: number; end: number }
export interface LessonAction {
  id: string; at: number; beat?: number; target: string; kind: MarkKind; text?: string; toTarget?: string
  points?: [number, number][]; strokes?: [number, number][][]
  geometry: { bounds: LessonRect; noteBox?: LessonRect; paths?: [number, number][][]; fontSize?: number }
}
export interface LessonSegment { id: string; text: string; actions: LessonAction[]; beats?: LessonBeat[] }
export interface GuidedLesson { version: 1; id: LessonId; title: string; segments: LessonSegment[]; result: string }
/** Exact prepared English narration: existing genuine Gemini WAV assets remain current. */
const NARRATION = {
  "pendulum": {
    "version": 1,
    "id": "pendulum",
    "title": "Pendulum notes",
    "segments": [
      {
        "id": "restoring",
        "text": "A restoring force points towards equilibrium. In F equals minus k x, F is force, k is stiffness and x is displacement. Newton’s second law gives acceleration equals minus omega squared x, where omega is angular frequency. Both minus signs mean the acceleration opposes displacement. This is simple harmonic motion for a linear restoring force."
      },
      {
        "id": "diagram",
        "text": "Here the fixed pivot supports a massless rigid link of length L and a bob of mass m. Theta is its angle from the downward vertical. Gravity acts downwards with acceleration g, which is 9.81 metres per second squared on Earth. The rod constrains the motion to a circular arc; it is not a spring."
      },
      {
        "id": "torque",
        "text": "The restoring torque is minus m g L sine theta. Torque is the turning effect of gravity about the pivot. At small angles measured in radians, sine theta is approximately theta. This makes the angular acceleration proportional to minus theta, connecting the pendulum to simple harmonic motion. For large angles the approximation and its simple period formula become less accurate."
      },
      {
        "id": "period",
        "text": "The theoretical small-angle period is T equals two pi times the square root of L divided by g. T measures one complete oscillation in seconds. Longer links swing more slowly; stronger gravity makes them faster. Bob mass cancels between inertia and gravity, so ideal period is independent of mass. Our local solver integrates the actual nonlinear equation rather than animating a decorative swing."
      },
      {
        "id": "energy",
        "text": "One half m v squared plus m g h is constant when friction and air resistance are absent. The first term is kinetic energy; the second is gravitational potential energy relative to a chosen height. At each turning point speed is zero. At the lowest point speed is greatest. Energy changes form while its total stays constant in this ideal model."
      },
      {
        "id": "launch",
        "text": "Now I will use Explore to select the diagram and open its prepared simulation. We will increase length from one metre to four metres. The small-angle prediction doubles, from about 2.01 to 4.01 seconds. Those are theoretical values; a finite-angle oscillation can take slightly longer. Watch the real local solver respond to the longer link."
      }
    ],
    "result": "Length is now 4 m. Small-angle T = 2π√(4/9.81) ≈ 4.01 s, twice the 1 m prediction ≈ 2.01 s. The RK4 solver evolves the nonlinear motion; the displayed period formula is a theoretical approximation, not a measured crossing interval."
  },
  "dijkstra": {
    "version": 1,
    "id": "dijkstra",
    "title": "Dijkstra’s algorithm",
    "segments": [
      {
        "id": "graph",
        "text": "This weighted graph has vertices A through E, with A as the source. Each edge carries a non-negative cost. Dijkstra finds the least total cost to every reachable vertex, not the path with the fewest edges. We start with distance of A equal to zero and all other distances equal to infinity, meaning no route has been discovered yet."
      },
      {
        "id": "relax",
        "text": "The relaxation inequality asks whether distance of u plus the weight from u to v is less than distance of v. If it is, replace distance of v with that sum and remember u as its predecessor. A to C costs two. Adding the C to B edge of one gives distance of B equal to three, which improves on the direct edge costing four."
      },
      {
        "id": "greedy",
        "text": "Repeatedly select the unsettled vertex with the smallest tentative distance. A priority queue implements this efficiently. Non-negative weights make a popped minimum final: no later detour can lower it. Store predecessors when improving a distance, then follow them backwards from the destination to reconstruct the shortest path. Negative edges invalidate this greedy guarantee; use another appropriate algorithm such as Bellman–Ford."
      },
      {
        "id": "costs",
        "text": "For this graph the settled distances from A are zero to A, two to C, three to B, eight to D and ten to E. The route to E is A, C, B, D, E, costing two plus one plus five plus two. With adjacency lists and a binary heap, time is order of V plus E times log V. Auxiliary distance and predecessor storage is order V; graph storage is order V plus E."
      },
      {
        "id": "launch",
        "text": "I will launch a local step-by-step Dijkstra visualisation and change the B to D weight from five to twenty. The calculation will then retain A, C, E, with cost twelve. A, C, D, E is an equally cheap alternative, also costing twelve. The old route now costs twenty-five. The choice comes from total cost, not edge count. You can edit any non-negative weight and recompute."
      }
    ],
    "result": "B–D is now 20. Dijkstra recomputes A→C→E with cost 2+10=12, replacing A→C→B→D→E (now cost25). A→C→D→E also costs12; strict relaxation retains the earlier equal-cost route. Distances, visited vertices and highlighted predecessor edges come from the algorithm."
  },
  "gears": {
    "version": 1,
    "id": "gears",
    "title": "Gear train",
    "segments": [
      {
        "id": "mesh",
        "text": "The smaller driver has twenty teeth and the larger driven gear has forty. Their meshing teeth transfer rotation between parallel shafts. Each pair of externally meshing gears turns in opposite directions. The shafts carry rotation; bearings support those shafts and allow them to turn. The drawing’s shaft and bearing labels describe those roles; we do not add extra components to the physical scene."
      },
      {
        "id": "ratio",
        "text": "Omega one divided by omega two equals N two divided by N one in magnitude. Omega is angular speed and N is tooth count. Forty divided by twenty equals two, so this pair reduces output speed to half the input magnitude. A signed description also includes a minus sign because external gears counter-rotate. Matching tooth pitch is necessary for a real mesh."
      },
      {
        "id": "power",
        "text": "Power P equals torque tau times angular speed omega. In an ideal lossless transmission, input and output power agree, so halving speed would double torque. Real bearings and tooth contact cause losses. Our local gear runtime computes prescribed-speed kinematics and tooth-count ratios; it does not solve contact forces, inertia or torque. The power relationship is an ideal engineering explanation, not a torque measurement from this model."
      },
      {
        "id": "launch",
        "text": "I will select the gear diagram and launch the prepared twenty-to-forty pair. At a driver speed of one hundred and twenty revolutions per minute, the output magnitude is sixty. Then I will change the driven gear to sixty teeth. Its pitch radius and mesh position must change consistently. The output magnitude becomes forty revolutions per minute, still turning oppositely."
      }
    ],
    "result": "Driver120 RPM; driven60 teeth; output −40 RPM. Initially20:40 gave −60 RPM. Geometry preserves tooth module and moves the driven centre to keep the pitch circles meshing. This is ideal no-slip kinematics, not a torque/contact simulation."
  },
  "piston": {
    "version": 1,
    "id": "piston",
    "title": "Piston & crankshaft assembly",
    "segments": [
      {
        "id": "parts",
        "text": "This six-part assembly contains a flywheel, crankshaft, connecting rod, wrist pin, piston crown and cylinder sleeve. The sleeve guides the piston. The wrist pin joins piston and rod; the rod transfers force to the offset crankpin. The crankshaft turns that force into a turning effect, while the flywheel stores rotational kinetic energy. This CAD reference demonstrates component arrangement rather than running engine physics."
      },
      {
        "id": "assembly",
        "text": "Mount the flywheel and crankshaft on the main axis, fit the connecting rod to the crankpin, then join the piston using the wrist pin. Slide the cylinder sleeve on last in this teaching assembly. Enclosing the piston too early obstructs access for inserting the wrist pin. This is a model-specific assembly exercise; actual engine manufacturing procedures depend on the detailed design."
      },
      {
        "id": "force",
        "text": "Force F equals pressure P times piston area A for uniform effective pressure. Torque tau equals force F times crank radius r times sine phi, where phi is the angle between force direction and crank radius. The same pressure produces more force with a larger area. A longer lever arm can produce more torque. Real gas force, rod angle, friction and changing pressure require additional analysis."
      },
      {
        "id": "launch",
        "text": "I will now open the prepared six-part CAD assembly and increase its exploded-view separation. The wrist pin and connecting interfaces become easier to inspect. This changes component display positions, not pressure or torque. After the explanation, use Rebuild quiz to practise teardown and reassembly; inspect each component and decide why its position and access matter."
      }
    ],
    "result": "Exploded view separates the six CAD parts to expose the wrist pin and joining surfaces. This is geometry inspection, not simulated combustion or a numerical torque experiment. Rebuild quiz uses the existing interactive assembly challenge."
  },
  "engine": {
    "version": 1,
    "id": "engine",
    "title": "Two-cylinder engine",
    "segments": [
      {
        "id": "structure",
        "text": "Two cylinders contain reciprocating pistons. Connecting rods transfer force to a common crankshaft. Timing gears coordinate valve actuation, while valves control gas exchange. This notebook sketch is a schematic of the bundled two-cylinder engine. Several detailed mesh-to-part mappings in its manifest are explicitly unverified; I will not present those guesses as confirmed identifications."
      },
      {
        "id": "pressure",
        "text": "For a piston with uniform effective pressure, force equals pressure times piston area. The turning effect is torque equals force times crank radius times sine phi. Phi is the angle between the effective force direction and crank radius. More cylinders can contribute work at different crank positions, smoothing power delivery depending on firing order and design. This CAD viewer does not calculate those combustion or timing dynamics."
      },
      {
        "id": "work",
        "text": "Rotational power is torque times angular speed. Gas expansion work W is the integral of pressure with respect to volume during expansion. Over a complete closed cycle, the net enclosed pressure-volume area gives ideal indicated cycle work. Not all combustion energy becomes shaft work: heat transfer, exhaust and friction cause losses. These equations explain energy transmission, but this display has no thermodynamic solver or measured pressure trace."
      },
      {
        "id": "launch",
        "text": "I will open the bundled two-cylinder engine in Pearce and move the section plane through the assembly. A section cut reveals internal surfaces that the outer housing would obscure. This is a display operation on the CAD geometry. You can inspect verified components, explore the existing guided engine tour, or continue with the touch and mouse controls; no webcam gesture is required."
      }
    ],
    "result": "The section plane now reveals internal CAD surfaces. Use the existing engine tour for component context, observing its verification caveats. Section depth is a real viewer clipping parameter; it is not an engine operating condition."
  }
} as const
export const LESSONS: Record<LessonId, GuidedLesson> = Object.fromEntries(Object.values(NARRATION).map(lesson => [lesson.id, {
  ...lesson,
  segments: lesson.segments.map(segment => ({ ...segment, ...storyboard(lesson.id, segment.id, segment.text) })),
}])) as Record<LessonId, GuidedLesson>
export function normaliseUtterance(text: string) { return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ') }
export function isLessonActivation(text: string) {
  return /^(?:(?:please|can you|could you|would you)(?: please)? )?explain this page to me(?: please)?$/.test(normaliseUtterance(text))
}
/** Exact built-in sample wording, never a keyword classification of an arbitrary student page. */
export function identifyBuiltInLesson(texts: string[]): LessonId | null {
  const lines = new Set(texts.map(normaliseUtterance))
  const signatures: Record<LessonId, string[][]> = {
    pendulum: [['Simple harmonic motion', 'The simple pendulum', 'Assume a massless, rigid link.'], ['Pendulum · restoring motion', 'A restoring force points towards equilibrium.', 'L: length   m: bob mass']],
    dijkstra: [["Dijkstra's shortest path", 'Weighted graph example (source = A)', 'Edge relaxation rule:'], ['Dijkstra · least total cost', 'Find the least total cost from source A.', 'This graph is undirected; all weights are non-negative.']],
    gears: [['Motion through gears', 'Driver: 20 teeth', 'Driven: 40 teeth'], ['Gears · speed and direction', 'Externally meshing gears turn in opposite directions.', 'The driver has 20 teeth; the driven gear has 40.']],
    piston: [['Piston & crankshaft assembly', 'Six interlocking parts — mechanical assembly order matters!', '2D CAD cross-section (circle & tap 3D)'], ['Piston · force to rotation', 'Six components connect linear force to crank rotation.', 'The wrist pin joins the piston crown and connecting rod.']],
    engine: [['Two-cylinder engine', 'Opposed cylinders · conceptual section', 'Rods → crankshaft'], ['Two-cylinder engine', 'Pressure pushes pistons; rods transmit force to a shared crank.', 'Verified CAD groups: pistons, rods, lifters and springs.']],
  }
  const matches = (Object.keys(signatures) as LessonId[]).filter(id => signatures[id].some(signature => signature.every(text => lines.has(normaliseUtterance(text)))))
  return matches.length === 1 ? matches[0] : null
}
