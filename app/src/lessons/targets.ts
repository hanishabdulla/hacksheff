import type { LessonId } from './definitions'
export interface LessonRect { x: number; y: number; w: number; h: number }
const rect = (x: number, y: number, w: number, h: number): LessonRect => ({ x, y, w, h })
/** Authored page-space targets: independent of page names and ephemeral shape IDs. */
export const LESSON_TARGETS: Record<LessonId, Record<string, LessonRect>> = {
  pendulum: {
    intro: rect(65, 185, 810, 105), formula: rect(77, 311, 700, 65), diagram: rect(99, 449, 330, 280),
    details: rect(496, 449, 380, 305), energy: rect(70, 879, 810, 235), energyFormula: rect(78, 1039, 700, 56),
    pivot: rect(216, 460, 40, 35), rod: rect(250, 518, 100, 170), bob: rect(317, 669, 54, 54),
    gravity: rect(338, 735, 12, 12), equilibrium: rect(230, 700, 12, 15),
    angle: rect(260, 515, 35, 42), period: rect(515, 510, 355, 62), torque: rect(78, 744, 405, 79),
    assumptions: rect(77, 1112, 650, 82), mass: rect(370, 669, 56, 50),
  },
  dijkstra: {
    relaxTest: rect(548, 392, 370, 35), relaxUpdate: rect(568, 428, 350, 35),
    intro: rect(65, 184, 815, 80), formula: rect(548, 392, 380, 81), diagram: rect(82, 351, 445, 330),
    details: rect(76, 828, 810, 149), energy: rect(77, 1014, 815, 141),
    nodeC: rect(234, 567, 56, 56), nodeB: rect(234, 367, 56, 56), nodeD: rect(380, 417, 56, 56), nodeE: rect(458, 557, 56, 56),
    source: rect(88, 465, 60, 60), distances: rect(548, 489, 360, 152),
    path: rect(79, 652, 805, 55), initial: rect(78, 828, 800, 44), complexity: rect(78, 1016, 810, 139),
  },
  gears: {
    intro: rect(65, 187, 810, 82), formula: rect(80, 868, 770, 65), diagram: rect(136, 379, 415, 295),
    details: rect(618, 420, 275, 218), energy: rect(78, 946, 800, 150),
    driver: rect(141, 450, 148, 148), driven: rect(268, 386, 278, 278),
    teeth: rect(98, 682, 720, 57), ratio: rect(80, 868, 770, 65), power: rect(78, 1054, 730, 51),
  },
  piston: {
    intro: rect(65, 184, 830, 82), formula: rect(74, 1054, 810, 65), diagram: rect(105, 333, 435, 440),
    details: rect(550, 337, 380, 375), energy: rect(73, 1054, 810, 115),
    sleeve: rect(118, 344, 216, 184), piston: rect(160, 370, 132, 110),
    pin: rect(207, 420, 38, 38), rod: rect(212, 450, 67, 150),
    crankshaft: rect(187, 582, 94, 119), flywheel: rect(130, 562, 192, 192),
    assembly: rect(550, 337, 380, 220), accessibility: rect(550, 584, 380, 124),
  },
  engine: {
    intro: rect(65, 183, 830, 87), formula: rect(78, 809, 800, 63), diagram: rect(98, 344, 647, 284),
    details: rect(93, 624, 807, 84), energy: rect(78, 943, 810, 132),
    cylinders: rect(104, 391, 635, 195), pistons: rect(225, 411, 389, 155),
    crankshaft: rect(377, 487, 104, 103), rods: rect(259, 455, 321, 124),
    valves: rect(94, 625, 800, 43), power: rect(78, 944, 800, 61), assumptions: rect(78, 1094, 813, 90),
  },
}
