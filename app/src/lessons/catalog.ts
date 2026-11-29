export const LESSON_IDS = ['pendulum', 'dijkstra', 'gears', 'piston', 'engine'] as const
export type LessonId = typeof LESSON_IDS[number]
export const LESSON_PAGE_NAMES: Record<LessonId, string> = {
  pendulum: 'Pendulum notes', dijkstra: "Dijkstra's algorithm", gears: 'Gear train',
  piston: 'Piston & crankshaft assembly', engine: 'Two-cylinder engine',
}
