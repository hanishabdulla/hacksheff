/** Small single-line stroke alphabet. These are pen trajectories, not font outlines or typed text. */
export type Point = [number, number]
export type PenPath = Point[]
const glyphs: Record<string, string> = {
 A:'0,7 2.5,0 5,7|1,4 4,4', B:'0,7 0,0 3,0 5,1 4,3 0,3|3,3 5,4 5,6 3,7 0,7',
 C:'5,1 4,0 1,0 0,2 0,5 1,7 4,7 5,6', D:'0,7 0,0 3,0 5,2 5,5 3,7 0,7', E:'5,0 0,0 0,7 5,7|0,3 4,3', F:'0,7 0,0 5,0|0,3 4,3',
 G:'5,1 4,0 1,0 0,2 0,5 1,7 5,7 5,4 3,4', H:'0,0 0,7|5,0 5,7|0,3 5,3', I:'0,0 4,0|2,0 2,7|0,7 4,7', J:'0,0 5,0 5,5 4,7 1,7 0,6',
 K:'0,0 0,7|5,0 0,4 5,7', L:'0,0 0,7 5,7', M:'0,7 0,0 2.5,4 5,0 5,7', N:'0,7 0,0 5,7 5,0', O:'2,0 4,0 5,2 5,5 3,7 1,7 0,5 0,2 2,0',
 P:'0,7 0,0 4,0 5,1 5,3 3,4 0,4', Q:'2,0 4,0 5,2 5,5 3,7 1,7 0,5 0,2 2,0|3,5 6,8', R:'0,7 0,0 4,0 5,1 5,3 0,4|2,4 5,7',
 S:'5,1 4,0 1,0 0,1 0,3 5,4 5,6 4,7 1,7 0,6', T:'0,0 6,0|3,0 3,7', U:'0,0 0,5 1,7 4,7 5,5 5,0', V:'0,0 2.5,7 5,0', W:'0,0 1,7 3,3 5,7 6,0', X:'0,0 5,7|5,0 0,7', Y:'0,0 3,4 6,0|3,4 3,7', Z:'0,0 5,0 0,7 5,7',
 a:'4,3 2,2 0,3 0,6 2,7 4,6 4,2 4,7 5,6', b:'0,0 0,7 0,4 2,2 4,3 5,5 4,7 2,7 0,6', c:'5,3 3,2 1,3 0,5 1,7 4,7 5,6', d:'4,0 4,7 4,3 2,2 0,3 0,6 2,7 4,6 5,7', e:'0,5 5,4 4,2 2,2 0,4 0,6 2,7 5,6', f:'1,9 2,1 3,0 5,1|0,3 4,3', g:'4,3 2,2 0,3 0,6 2,7 4,6 4,3 4,9 2,10 0,9', h:'0,0 0,7 0,4 2,2 4,3 4,7', i:'1,3 1,7 3,6|1,0 1,0.3', j:'3,3 3,9 1,10 0,9|3,0 3,0.3', k:'0,0 0,7|4,2 0,5 5,7', l:'1,0 1,6 2,7 3,6', m:'0,3 0,7 0,4 2,2 3,3 3,7 3,4 5,2 6,3 6,7', n:'0,3 0,7 0,4 2,2 4,3 4,7', o:'2,2 4,3 5,5 4,7 1,7 0,5 1,3 2,2', p:'0,3 0,10 0,4 2,2 4,3 5,5 4,7 2,7 0,6', q:'4,3 2,2 0,3 0,6 2,7 4,6 4,10 5,9', r:'0,3 0,7 0,4 2,2 4,3', s:'4,3 2,2 0,3 1,4 4,5 4,6 2,7 0,6', t:'2,0 2,6 3,7 5,6|0,3 4,3', u:'0,3 0,6 1,7 3,7 4,5 4,3 4,7 5,6', v:'0,3 2,7 5,2', w:'0,3 1,7 3,4 4,7 6,2', x:'0,3 5,7|4,2 0,7', y:'0,3 2,7 4,3 3,9 1,10', z:'0,3 5,3 0,7 5,7',
 '0':'2,0 4,0 5,2 5,5 3,7 1,7 0,5 0,2 2,0', '1':'0,2 2,0 2,7|0,7 4,7', '2':'0,1 2,0 4,0 5,2 0,7 5,7', '3':'0,0 5,0 2,3 5,4 5,6 3,7 0,6', '4':'4,7 4,0 0,5 5,5', '5':'5,0 0,0 0,3 3,3 5,4 5,6 3,7 0,6', '6':'5,0 2,0 0,3 0,6 2,7 4,7 5,5 4,3 0,3', '7':'0,0 5,0 1,7', '8':'2,0 4,0 5,2 0,5 0,6 2,7 4,7 5,5 0,2 0,1 2,0', '9':'5,4 1,4 0,2 1,0 4,0 5,2 5,6 3,7 0,7',
 '+':'0,4 5,4|2.5,1 2.5,7', '-':'0,4 5,4', '=':'0,2 5,2|0,5 5,5', '/':'0,8 5,0', '*':'0,2 5,6|0,6 5,2|2.5,0 2.5,8', '^':'0,3 2.5,0 5,3', '.':'2,7 2.2,7', ',':'2,7 1,9', ':':'2,2 2.2,2|2,6 2.2,6', ';':'2,2 2.2,2|2,6 1,8', '?':'0,1 2,0 4,1 4,3 2,4 2,5|2,7 2.2,7', '!':'2,0 2,5|2,7 2.2,7', '(':'4,0 2,2 1,5 2,8 4,10', ')':'1,0 3,2 4,5 3,8 1,10', '[':'4,0 1,0 1,9 4,9', ']':'1,0 4,0 4,9 1,9', '<':'5,1 0,4 5,7', '>':'0,1 5,4 0,7', 'θ':'2,0 4,0 5,2 4,6 2,7 0,6 0,2 2,0|0,3 5,3', 'π':'0,2 6,2|2,2 1,7|5,2 4,7', '→':'0,4 7,4|4,1 7,4 4,7', '√':'0,4 2,7 4,0 8,0', '∞':'0,4 1,2 3,2 5,6 7,6 8,4 7,2 5,2 3,6 1,6 0,4', 'Δ':'0,7 3,0 6,7 0,7', '×':'0,1 5,6|5,1 0,6', '²':'0,1 1,0 3,0 3,1 0,3 3,3', '³':'0,0 3,0 1,1 3,2 2,3 0,3', '−':'0,4 5,4', '·':'2,4 2.2,4', '—':'0,4 7,4', "'":'2,0 1,2', '"':'1,0 1,2|3,0 3,2', '_':'0,8 5,8',
}
export function handwriting(text: string, x: number, y: number, width: number, size = 17): PenPath[] {
  const paths: PenPath[] = []
  const scale = size / 8, advance = 7 * scale, line = size * 1.65
  let cx = x, cy = y
  for (const word of text.slice(0, 180).split(/(\s+)/)) {
    if (cx > x && cx + word.length * advance > x + width) { cx = x; cy += line }
    for (const ch of word) {
      if (ch === '\n') { cx = x; cy += line; continue }
      if (/\s/.test(ch)) { cx += advance * .65; continue }
      // Unsupported Unicode is explicit; never emit an invisible equation symbol.
      const glyph = glyphs[ch] || glyphs['?']
      const wobble = Math.sin(paths.length * 1.7) * .35
      for (const stroke of glyph.split('|')) paths.push(stroke.split(' ').map(pair => {
        const [px, py] = pair.split(',').map(Number)
        return [cx + (px + (7 - py) * .10) * scale, cy + py * scale + wobble]
      }))
      cx += advance
    }
  }
  return paths
}
export function pathLength(path: PenPath) { return path.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0) }
export function pathData(path: PenPath) { return path.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(' ') }

/** Gentle, repeatable pen drift. Endpoints stay fixed, so arrow tips keep their exact targets. */
export function humanizePaths(paths: PenPath[], seed: string): PenPath[] {
  let hash = 2166136261
  for (const character of seed) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619)
  const phase = (hash >>> 0) / 4294967295 * Math.PI * 2
  return paths.map((path, stroke) => {
    const sampled: PenPath = []
    path.forEach((point, index) => {
      if (!index) { sampled.push(point); return }
      const start = path[index - 1], length = Math.hypot(point[0] - start[0], point[1] - start[1])
      const steps = Math.min(8, Math.max(1, Math.ceil(length / 9)))
      for (let step = 1; step <= steps; step++) {
        const t = step / steps, pen = sampled.length
        const endpoint = index === path.length - 1 && step === steps
        const amplitude = endpoint ? 0 : Math.min(.95, length * .045)
        sampled.push([
          start[0] + (point[0] - start[0]) * t + Math.sin(pen * .8 + stroke * 1.3 + phase) * amplitude,
          start[1] + (point[1] - start[1]) * t + Math.sin(pen * .63 + stroke * 1.7 + phase + 1) * amplitude,
        ])
      }
    })
    return sampled
  })
}
