import {
  Box,
  PageRecordType,
  createShapeId,
  toRichText,
  type Editor,
  type IndexKey,
  type TLDefaultColorStyle,
} from 'tldraw'
export const PAGE_BOUNDS = new Box(0, 0, 960, 1320)
const BLUE = 'blue' as const
/** Explicit sample creation adds pages and never clears or modifies an existing page. */
export function createSampleNotebook(editor: Editor) {
  function page(name: string) {
    const id = PageRecordType.createId()
    editor.createPage({ id, name })
    editor.setCurrentPage(id)
    return id
  }
  function text(
    x: number,
    y: number,
    content: string,
    color: TLDefaultColorStyle = 'black',
    size: 's' | 'm' | 'l' | 'xl' = 'm',
    scale = 0.82
  ) {
    editor.createShape({
      id: createShapeId(),
      type: 'text',
      x,
      y,
      props: { richText: toRichText(content), font: 'draw', color, size, scale, autoSize: true },
    })
  }
  function line(
    x: number,
    y: number,
    x2: number,
    y2: number,
    color: TLDefaultColorStyle = 'black',
    size: 's' | 'm' | 'l' | 'xl' = 's'
  ) {
    editor.createShape({
      id: createShapeId(),
      type: 'line',
      x,
      y,
      props: {
        color,
        size,
        dash: 'draw',
        points: {
          a: { id: 'a', index: 'a1' as IndexKey, x: 0, y: 0 },
          b: { id: 'b', index: 'a2' as IndexKey, x: x2 - x, y: y2 - y },
        },
      },
    })
  }
  function ellipse(
    x: number,
    y: number,
    w: number,
    h: number,
    color: TLDefaultColorStyle = 'black',
    fill: 'none' | 'solid' = 'none'
  ) {
    editor.createShape({
      type: 'geo',
      x,
      y,
      props: { geo: 'ellipse', w, h, color, fill, size: 's', dash: 'draw' },
    })
  }
  function heading(subject: string, title: string, n: string) {
    text(66, 42, subject, 'grey', 's', 0.68)
    text(810, 42, n, 'grey', 's', 0.68)
    text(64, 91, title, BLUE, 'xl', 0.94)
    line(65, 155, 875, 155, 'light-blue')
  }
  let first = editor.getCurrentPageId()
  editor.run(() => {
    if (editor.getCurrentPageShapes().length === 0 && editor.getPages().length === 1) {
      editor.updatePage({ id: first, name: 'Physics · Oscillations' })
    } else {
      first = page('Physics · Oscillations')
    }
    heading('PHYSICS  /  MECHANICS', 'Simple harmonic motion', '01 / 03')
    text(67, 189, 'A restoring force brings a system back to equilibrium.')
    text(67, 224, 'For SHM, acceleration is proportional to displacement,')
    text(67, 258, 'but acts in the opposite direction.')
    text(82, 319, 'F = −kx       a = −ω²x', BLUE, 'l', 0.9)
    text(67, 393, 'The simple pendulum', BLUE, 'l', 0.86)
    line(112, 475, 366, 475)
    for (let x = 120; x < 365; x += 18) line(x, 475, x + 12, 461, 'grey')
    line(236, 478, 344, 696)
    line(236, 484, 236, 715, 'grey')
    ellipse(320, 672, 48, 48, 'red', 'solid')
    text(264, 518, 'θ', BLUE)
    text(314, 568, 'L', BLUE)
    text(379, 678, 'm', BLUE)
    text(83, 750, 'Small angle: sin θ ≈ θ', BLUE)
    text(83, 785, 'Restoring torque = −mgL sin θ')
    text(501, 460, 'One complete oscillation:', 'black')
    text(523, 515, 'T = 2π √(L/g)', BLUE, 'l', 1)
    text(503, 584, 'L = length of the pendulum')
    text(503, 620, 'g = 9.81 m s⁻² on Earth')
    text(503, 681, 'The period does not depend', 'black')
    text(503, 714, 'on the mass of the bob!', BLUE)
    line(66, 857, 875, 857, 'light-blue')
    text(68, 889, 'Energy keeps changing form', BLUE, 'l', 0.86)
    text(82, 947, 'At the ends: all potential, no motion.')
    text(82, 986, 'At the bottom: maximum kinetic energy.')
    text(82, 1046, '½mv² + mgh = constant', BLUE, 'l', 0.9)
    text(80, 1120, 'Small angles. No air resistance.', 'grey')
    text(80, 1154, 'Assume a massless, rigid link.', 'grey')

    page('Engineering · Spur gears')
    heading('MECHANICAL ENGINEERING', 'Motion through gears', '02 / 03')
    text(67, 191, 'Spur gears transfer rotation between parallel shafts.')
    text(67, 228, 'Their teeth mesh, so neighbouring gears rotate oppositely.')
    text(67, 301, 'A simple reduction gear pair', BLUE, 'l', 0.85)
    ellipse(151, 460, 128, 128)
    ellipse(279, 397, 256, 256)
    ellipse(196, 505, 38, 38)
    ellipse(385, 503, 44, 44)
    for (let i = 0; i < 20; i++) {
      const a = (i * Math.PI) / 10
      line(
        215 + 64 * Math.cos(a),
        524 + 64 * Math.sin(a),
        215 + 72 * Math.cos(a),
        524 + 72 * Math.sin(a)
      )
    }
    for (let i = 0; i < 40; i++) {
      const a = (i * Math.PI) / 20
      line(
        407 + 128 * Math.cos(a),
        525 + 128 * Math.sin(a),
        407 + 136 * Math.cos(a),
        525 + 136 * Math.sin(a)
      )
    }
    text(103, 688, 'Driver: 20 teeth', BLUE)
    text(333, 688, 'Driven: 40 teeth', BLUE)
    text(625, 431, 'Shaft → bearing', BLUE)
    text(625, 475, '→ gear → shaft', BLUE)
    text(625, 554, 'Bearings support')
    text(625, 590, 'the rotating shafts.')
    line(67, 778, 875, 778, 'light-blue')
    text(67, 813, 'Speed ratio', BLUE, 'l', 0.85)
    text(90, 877, 'ω₁ / ω₂ = N₂ / N₁ = 2', BLUE, 'l', 0.9)
    text(83, 953, 'The output turns at half the input speed.')
    text(83, 997, 'Ideal torque doubles; power is conserved.')
    text(83, 1060, 'P = τω       (neglecting losses)', BLUE)
    text(83, 1150, 'Exploded views show how gears, shafts and bearings fit.', 'grey')

    page('Chemistry · Molecular geometry')
    heading('CHEMISTRY  /  BONDING', 'Molecules in three dimensions', '03 / 03')
    text(67, 193, 'Electron pairs repel each other and arrange themselves')
    text(67, 229, 'as far apart as possible. This is the VSEPR model.')
    text(68, 307, 'Water · H₂O', BLUE, 'l', 0.85)
    ellipse(227, 444, 68, 68, 'red')
    text(241, 449, 'O', 'red', 'l')
    line(237, 498, 145, 569)
    line(285, 498, 377, 569)
    text(116, 555, 'H', BLUE, 'l')
    text(374, 555, 'H', BLUE, 'l')
    text(240, 401, '••   ••', BLUE)
    text(219, 553, '104.5°', BLUE)
    text(86, 707, '2 bonding pairs + 2 lone pairs')
    text(86, 749, 'Bent molecular geometry', BLUE)
    text(568, 413, 'Four electron domains give')
    text(568, 453, 'a tetrahedral electron-pair')
    text(568, 493, 'arrangement.')
    text(568, 576, 'Lone pairs repel more strongly')
    text(568, 616, 'and compress the H–O–H angle.')
    line(67, 834, 875, 834, 'light-blue')
    text(68, 873, 'Shape determines properties', BLUE, 'l', 0.85)
    text(84, 939, 'Oxygen attracts shared electrons more strongly than H.')
    text(84, 981, 'The bond dipoles do not cancel → water is polar.')
    text(84, 1053, 'δ− on O       δ+ on each H', BLUE, 'l', 0.85)
    text(84, 1141, 'A 3D model makes bond angles easier to understand.', 'grey')
  })
  editor.setCurrentPage(first)
  fitPage(editor)
  return first
}
export function fitPage(editor: Editor) {
  if (editor.getContainer().dataset.notebookScroll) {
    editor.getContainer().dispatchEvent(new Event('chalk-fit-page'))
    return
  }
  editor.updateViewportScreenBounds(editor.getContainer())
  editor.zoomToBounds(PAGE_BOUNDS, { inset: 30, animation: { duration: 240 } })
}

/** Adds a dedicated editable Computer Science note page for Dijkstra's shortest-path algorithm. */
export function addDijkstraNotePage(editor: Editor) {
  function text(
    x: number,
    y: number,
    content: string,
    color: TLDefaultColorStyle = 'black',
    size: 's' | 'm' | 'l' | 'xl' = 'm',
    scale = 0.82
  ) {
    editor.createShape({
      id: createShapeId(),
      type: 'text',
      x,
      y,
      props: { richText: toRichText(content), font: 'draw', color, size, scale, autoSize: true },
    })
  }
  function line(
    x: number,
    y: number,
    x2: number,
    y2: number,
    color: TLDefaultColorStyle = 'black',
    size: 's' | 'm' | 'l' | 'xl' = 's'
  ) {
    editor.createShape({
      id: createShapeId(),
      type: 'line',
      x,
      y,
      props: {
        color,
        size,
        dash: 'draw',
        points: {
          a: { id: 'a', index: 'a1' as IndexKey, x: 0, y: 0 },
          b: { id: 'b', index: 'a2' as IndexKey, x: x2 - x, y: y2 - y },
        },
      },
    })
  }
  function node(
    cx: number,
    cy: number,
    label: string,
    color: TLDefaultColorStyle = 'black',
    fill: 'none' | 'solid' = 'none'
  ) {
    const r = 28
    editor.createShape({
      type: 'geo',
      x: cx - r,
      y: cy - r,
      props: { geo: 'ellipse', w: r * 2, h: r * 2, color, fill, size: 's', dash: 'draw' },
    })
    text(cx - 10, cy - 16, label, color === 'black' ? 'black' : color, 'm', 0.92)
  }
  function edge(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    weight: string,
    lx: number,
    ly: number,
    highlight = false
  ) {
    const dx = bx - ax
    const dy = by - ay
    const len = Math.hypot(dx, dy) || 1
    const pad = 29
    const sx = ax + (dx / len) * pad
    const sy = ay + (dy / len) * pad
    const ex = bx - (dx / len) * pad
    const ey = by - (dy / len) * pad
    line(sx, sy, ex, ey, highlight ? BLUE : 'black', highlight ? 'm' : 's')
    text(lx, ly, weight, highlight ? BLUE : 'black', 's', 0.82)
  }

  let pageId = editor.getCurrentPageId()
  editor.run(() => {
    if (editor.getCurrentPageShapes().length === 0 && editor.getPages().length === 1) {
      editor.updatePage({ id: pageId, name: "CS · Dijkstra's algorithm" })
    } else {
      pageId = PageRecordType.createId()
      editor.createPage({ id: pageId, name: "CS · Dijkstra's algorithm" })
      editor.setCurrentPage(pageId)
    }

    // Header
    text(66, 42, 'COMPUTER SCIENCE  /  GRAPHS', 'grey', 's', 0.68)
    text(810, 42, 'CS · 01', 'grey', 's', 0.68)
    text(64, 91, "Dijkstra's shortest path", BLUE, 'xl', 0.94)
    line(65, 155, 875, 155, 'light-blue')

    // Intro
    text(67, 189, 'Finds the shortest path from a source node to every reachable')
    text(67, 224, 'vertex in a weighted graph with non-negative edge weights.')

    // Weighted graph diagram (classic relaxation where A->C->B->D->E beats direct edges)
    text(67, 294, 'Weighted graph example (source = A)', BLUE, 'l', 0.85)
    const A: [number, number] = [118, 495]
    const B: [number, number] = [262, 395]
    const C: [number, number] = [262, 595]
    const D: [number, number] = [408, 445]
    const E: [number, number] = [486, 585]

    edge(A[0], A[1], B[0], B[1], '4', 166, 418, false)
    edge(A[0], A[1], C[0], C[1], '2', 166, 556, true)
    edge(C[0], C[1], B[0], B[1], '1', 274, 484, true)
    edge(B[0], B[1], D[0], D[1], '5', 332, 392, true)
    edge(C[0], C[1], D[0], D[1], '8', 324, 528, false)
    edge(C[0], C[1], E[0], E[1], '10', 362, 602, false)
    edge(D[0], D[1], E[0], E[1], '2', 458, 495, true)

    node(A[0], A[1], 'A', 'red', 'none')
    node(B[0], B[1], 'B', BLUE, 'none')
    node(C[0], C[1], 'C', BLUE, 'none')
    node(D[0], D[1], 'D', BLUE, 'none')
    node(E[0], E[1], 'E', 'green', 'none')

    text(84, 658, 'Shortest path A → E:  A → C → B → D → E  (cost = 10)', BLUE, 'm', 0.8)

    // Right column: relaxation rule & distance table
    text(552, 355, 'Edge relaxation rule:', 'black')
    text(552, 398, 'if dist[u] + w(u, v) < dist[v]:', BLUE, 'm', 0.78)
    text(572, 434, 'dist[v] = dist[u] + w(u, v)', BLUE, 'm', 0.78)
    text(552, 496, 'Settled distances from A:', 'black')
    text(552, 536, 'dist[A] = 0    dist[C] = 2', 'black', 'm', 0.78)
    text(552, 572, 'dist[B] = 3    dist[D] = 8', 'black', 'm', 0.78)
    text(552, 608, 'dist[E] = 10  (relaxed via D)', 'green', 'm', 0.78)

    // Bottom section: steps & complexity
    line(66, 738, 875, 738, 'light-blue')
    text(68, 774, 'Greedy min-heap procedure', BLUE, 'l', 0.86)
    text(82, 834, '1. Initialize dist[source] = 0 and all other vertices to ∞.')
    text(82, 874, '2. Pop the unvisited vertex u with the smallest dist[u].')
    text(82, 914, '3. Relax every neighbor v of u and push improved distances.')
    text(82, 954, '4. Once popped, dist[u] is final (greedy choice holds).')
    text(82, 1022, 'Time: O((V + E) log V)       Space: O(V)', BLUE, 'l', 0.88)
    text(82, 1094, 'Requires all edge weights w(u, v) ≥ 0.', 'grey')
    text(82, 1128, 'With negative edges, use Bellman–Ford instead.', 'grey')
  })
  fitPage(editor)
  return pageId
}
