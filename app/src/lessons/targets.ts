import type { LessonId } from './definitions'
export interface LessonRect { x: number; y: number; w: number; h: number }
const r = (x: number, y: number, w: number, h: number): LessonRect => ({ x, y, w, h })
/** Revision2 authored source geometry. All units are960×1320 notebook page coordinates. */
export const LESSON_TARGETS: Record<LessonId, Record<string, LessonRect>> = {
  pendulum: {
    intro:r(60,130,650,76), diagram:r(110,245,420,395), formula:r(570,270,340,86), details:r(570,390,340,109), energy:r(570,564,340,38),
    pivot:r(248,273,24,24), pivotLabel:r(185,244,150,28), rod:r(273,320,82,180), length:r(312,389,44,32), L:r(312,389,44,32),
    bob:r(342,522,46,46), mass:r(395,532,60,30), angle:r(286,315,50,34), theta:r(286,315,50,34),
    gravity:r(387,583,130,28), gravityTip:r(359,605,12,12), equilibrium:r(252,552,16,16), turning:r(342,522,46,46),
    restoringForce:r(570,270,340,38), acceleration:r(570,320,340,38), torque:r(570,390,340,38), smallAngle:r(570,450,340,34),
    period:r(570,510,340,40), energyFormula:r(570,564,340,38), variables:r(570,614,340,27), assumptions:r(570,650,340,27),
    kinetic:r(60,744,390,34), potential:r(510,744,390,34),
  },
  dijkstra: {
    intro:r(60,130,650,76), diagram:r(85,245,455,390), formula:r(570,320,340,85), details:r(570,455,340,145), energy:r(60,735,840,55),
    source:r(106,376,48,48), nodeA:r(106,376,48,48), nodeB:r(256,276,48,48), nodeC:r(256,516,48,48), nodeD:r(406,326,48,48), nodeE:r(476,516,48,48),
    distanceA:r(76,346,108,29), distanceB:r(230,243,110,28), distanceC:r(232,576,112,29), distanceD:r(380,287,115,28), distanceE:r(444,576,108,29),
    edgeAB:r(150,324,112,68), edgeAC:r(152,425,111,93), edgeCB:r(270,329,20,182), edgeBD:r(310,309,90,37), edgeCD:r(298,373,116,142), edgeCE:r(310,529,160,22), edgeDE:r(442,379,46,130),
    weightAB:r(194,328,32,28), weightAC:r(174,462,32,28), weightCB:r(291,407,32,28), weightBD:r(342,296,32,28), weightCD:r(359,438,32,28), weightCE:r(374,552,43,28), weightDE:r(478,430,32,28),
    initial:r(570,267,340,33), relaxTest:r(570,320,340,33), relaxUpdate:r(570,365,340,33), predecessor:r(570,410,340,33),
    queue:r(570,465,340,33), distances:r(570,520,340,33), nonnegative:r(570,575,340,33), path:r(80,620,450,28),
    complexity:r(60,744,400,34), storage:r(510,744,390,34), assumptions:r(570,620,340,52),
  },
  gears: {
    intro:r(60,130,650,76), diagram:r(90,285,435,330), formula:r(570,270,340,90), details:r(570,605,340,70), energy:r(570,450,340,100),
    driver:r(112,362,136,136), driven:r(232,302,256,256), driverShaft:r(164,414,32,32), drivenShaft:r(344,414,32,32),
    driverTeeth:r(96,521,178,31), drivenTeeth:r(310,575,200,31), teeth:r(96,521,414,85), driverRotation:r(110,359,140,142), drivenRotation:r(230,298,260,262),
    ratio:r(570,270,340,37), signedRatio:r(570,325,340,37), power:r(570,450,340,37), torque:r(570,510,340,37),
    shafts:r(570,605,340,28), bearings:r(570,641,340,28), inputSpeed:r(60,744,390,34), outputSpeed:r(510,744,390,34),
    assumptions:r(570,380,340,48), mesh:r(238,419,14,25),
  },
  piston: {
    intro:r(60,130,650,76), diagram:r(112,272,425,395), formula:r(570,270,340,34), details:r(570,500,340,126), energy:r(510,741,390,54),
    sleeve:r(156,286,168,158), piston:r(179,314,122,88), pin:r(225,360,30,30), rod:r(232,386,58,133), crankshaft:r(217,503,81,115), flywheel:r(154,489,172,172),
    sleeveLabel:r(335,292,185,28), pistonLabel:r(335,337,185,28), pinLabel:r(335,381,185,28), rodLabel:r(335,448,185,28), crankshaftLabel:r(335,513,185,28), flywheelLabel:r(335,585,185,28),
    pressure:r(570,270,340,34), area:r(570,340,340,28), force:r(570,270,340,34), torque:r(570,395,340,35), crankRadius:r(570,443,340,28),
    phi:r(253,548,36,32), assembly:r(570,500,340,126), accessibility:r(570,597,340,28), lever:r(60,744,390,34), forcePath:r(510,741,390,54),
  },
  engine: {
    intro:r(60,130,650,76), diagram:r(80,245,465,390), formula:r(570,270,340,34), details:r(570,510,340,100), energy:r(570,450,340,36),
    cylinders:r(96,335,414,155), leftCylinder:r(96,335,148,120), rightCylinder:r(361,370,148,120),
    pistons:r(175,351,254,123), leftPiston:r(175,351,45,88), rightPiston:r(385,386,45,88),
    rods:r(208,390,189,70), leftRod:r(208,388,88,51), rightRod:r(315,424,83,43), crankshaft:r(263,398,84,84),
    lifters:r(229,292,33,42), springs:r(137,299,35,36), valveLifters:r(229,292,33,42), valveSprings:r(137,299,35,36),
    valves:r(138,295,30,54), timing:r(268,516,127,74), verified:r(60,159,650,25), assumptions:r(60,188,650,25),
    pressure:r(570,270,340,34), torque:r(570,330,340,34), power:r(570,390,340,34), work:r(570,450,340,36),
    pressureArea:r(570,510,340,28), crankVariables:r(570,548,340,28), angularSpeed:r(570,586,340,28),
    workPath:r(60,744,390,34), losses:r(510,744,390,34), cadCaveat:r(570,628,340,52),
  },
}
const slots = () => [865,963,1061,1159].flatMap(y => [r(60,y,390,86),r(510,y,390,86)])
/** Eight spacious authored writing boxes, with two optional compact one-line diagram notes. */
export const LESSON_NOTE_SLOTS: Record<LessonId, LessonRect[]> = Object.fromEntries(
  (['pendulum','dijkstra','gears','piston','engine'] as const).map(id=>[id,[...slots(),r(80,679,205,44),r(308,679,205,44)]])
) as Record<LessonId,LessonRect[]>
/** Reserved before any handwriting: never competes with source text or teaching ink. */
export const LESSON_MODEL_POSITIONS: Record<LessonId, LessonRect> = Object.fromEntries(
  (['pendulum','dijkstra','gears','piston','engine'] as const).map(id=>[id,r(744,92,174,126)])
) as Record<LessonId,LessonRect>
