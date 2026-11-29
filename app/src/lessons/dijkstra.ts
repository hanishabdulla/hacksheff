export const GRAPH_NODES = ['A', 'B', 'C', 'D', 'E'] as const
export type GraphNode = typeof GRAPH_NODES[number]
export const GRAPH_EDGES = [
  { id: 'a-b', from: 'A', to: 'B' },
  { id: 'a-c', from: 'A', to: 'C' },
  { id: 'c-b', from: 'C', to: 'B' },
  { id: 'b-d', from: 'B', to: 'D' },
  { id: 'c-d', from: 'C', to: 'D' },
  { id: 'c-e', from: 'C', to: 'E' },
  { id: 'd-e', from: 'D', to: 'E' },
] as const satisfies ReadonlyArray<{ id: string; from: GraphNode; to: GraphNode }>
export type GraphEdge = typeof GRAPH_EDGES[number]['id']
export type GraphWeights = Record<GraphEdge, number>
export const INITIAL_WEIGHTS: Readonly<GraphWeights> = Object.freeze({ 'a-b': 4, 'a-c': 2, 'c-b': 1, 'b-d': 5, 'c-d': 8, 'c-e': 10, 'd-e': 2 })
export interface DijkstraStep {
  phase: 'initialise' | 'select' | 'relax' | 'settle' | 'complete'
  current: GraphNode | null
  edge?: GraphEdge
  candidate?: number
  changed?: boolean
  distances: Record<GraphNode, number>
  predecessors: Record<GraphNode, GraphNode | null>
  visited: GraphNode[]
  frontier: GraphNode[]
  message: string
}
export function validateWeights(weights: GraphWeights): GraphWeights {
  if (!weights || typeof weights !== 'object' || Object.keys(weights).length !== GRAPH_EDGES.length) throw new Error('Supply one non-negative weight for each graph edge.')
  const result = {} as GraphWeights
  for (const edge of GRAPH_EDGES) {
    const value = weights[edge.id]
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1000000) throw new Error('Edge weights must be finite non-negative numbers no greater than 1,000,000.')
    result[edge.id] = value
  }
  return result
}
/** Actual greedy relaxation on this undirected graph; snapshots are immutable copies. */
export function dijkstraSteps(raw: GraphWeights = { ...INITIAL_WEIGHTS }): DijkstraStep[] {
  const weights = validateWeights(raw)
  const distances: Record<GraphNode, number> = { A: 0, B: Infinity, C: Infinity, D: Infinity, E: Infinity }
  const predecessors: Record<GraphNode, GraphNode | null> = { A: null, B: null, C: null, D: null, E: null }
  const visited = new Set<GraphNode>()
  const steps: DijkstraStep[] = []
  const save = (phase: DijkstraStep['phase'], current: GraphNode | null, message: string, detail: Pick<DijkstraStep, 'edge' | 'candidate' | 'changed'> = {}) => {
    steps.push({ phase, current, message, ...detail, distances: { ...distances }, predecessors: { ...predecessors }, visited: [...visited], frontier: GRAPH_NODES.filter(n => !visited.has(n) && Number.isFinite(distances[n])).sort((a, b) => distances[a] - distances[b] || a.localeCompare(b)) })
  }
  save('initialise', null, 'Set d(A) = 0 and every other tentative distance to infinity.')
  while (visited.size < GRAPH_NODES.length) {
    const current = GRAPH_NODES.filter(n => !visited.has(n)).sort((a, b) => distances[a] - distances[b] || a.localeCompare(b))[0]
    if (!current || !Number.isFinite(distances[current])) break
    save('select', current, `Choose ${current}, the unvisited vertex with smallest tentative distance ${distances[current]}.`)
    for (const edge of GRAPH_EDGES.filter(e => e.from === current || e.to === current)) {
      const next = edge.from === current ? edge.to : edge.from
      if (visited.has(next)) continue
      const candidate = distances[current] + weights[edge.id]
      const previous = distances[next]
      const changed = candidate < previous
      if (changed) { distances[next] = candidate; predecessors[next] = current }
      save('relax', current, `Relax ${current}–${next}: ${distances[current]} + ${weights[edge.id]} = ${candidate}. ${changed ? `Update d(${next}) from ${Number.isFinite(previous) ? previous : '∞'} to ${candidate}.` : `Keep d(${next}) = ${previous}; the candidate is not smaller.`}`, { edge: edge.id, candidate, changed })
    }
    visited.add(current)
    save('settle', current, `Settle ${current}; its distance ${distances[current]} is final because all weights are non-negative.`)
  }
  save('complete', null, `All reachable vertices settled. Reconstruct A to E by following predecessor links backwards from E.`)
  return steps
}
export function solveDijkstra(weights: GraphWeights = { ...INITIAL_WEIGHTS }) {
  const steps = dijkstraSteps(weights)
  const final = steps[steps.length - 1]
  const path: GraphNode[] = []
  let node: GraphNode | null = 'E'
  const seen = new Set<GraphNode>()
  while (node && !seen.has(node)) { path.unshift(node); seen.add(node); node = final.predecessors[node] }
  const reachable = path[0] === 'A' && Number.isFinite(final.distances.E)
  return { distances: { ...final.distances }, predecessors: { ...final.predecessors }, path: reachable ? path : [], cost: final.distances.E, steps }
}
