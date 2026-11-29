import { useLive3DVoice } from '../ai/useLive3DVoice'
import { HoldToTalk } from '../ai/HoldToTalk'
import { isNetworkBlocked } from '../notebook/offGrid'
import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { GRAPH_EDGES, GRAPH_NODES, INITIAL_WEIGHTS, solveDijkstra, type GraphNode, type GraphWeights } from './dijkstra'
const positions: Record<GraphNode, [number, number]> = { A: [60, 175], B: [240, 65], C: [225, 285], D: [440, 105], E: [530, 285] }
const labelOffsets: Record<string, [number, number]> = { 'a-b': [0, -13], 'a-c': [-10, 15], 'c-b': [-15, 0], 'b-d': [0, -13], 'c-d': [0, -12], 'c-e': [0, 19], 'd-e': [16, 0] }
const panel: CSSProperties = { background: '#191919', border: '1px solid #ffffff17', borderRadius: 10, padding: 14 }
const control: CSSProperties = { color: '#eee', background: '#252525', border: '1px solid #ffffff24', borderRadius: 6, minHeight: 42, padding: '8px 14px', cursor: 'pointer' }
const number = (n: number) => Number.isFinite(n) ? String(Number(n.toFixed(3))) : '∞'
export function GraphWorkshop({ onClose }: { onClose: () => void }) {
  const [weights, setWeights] = useState<GraphWeights>({ ...INITIAL_WEIGHTS })
  const [drafts, setDrafts] = useState<Record<string, string>>(Object.fromEntries(Object.entries(INITIAL_WEIGHTS).map(([k, v]) => [k, String(v)])))
  const [index, setIndex] = useState(0), [playing, setPlaying] = useState(false), [error, setError] = useState('')
  const solution = useMemo(() => solveDijkstra(weights), [weights])
  const voice = useLive3DVoice({
    workspaceKind:'workshop', tools:[],
    systemInstruction:'You are markr, explaining the student’s local weighted graph and Dijkstra algorithm. Respond in concise English using only the supplied current graph state. Explain actual computed costs and equal-cost ties; do not claim a physics simulation or invent graph edges. User-edited weights are non-negative.',
    getContextSummary:()=>JSON.stringify({weights,step:solution.steps[index],shortest:solution.path,cost:solution.cost}),
    captureFrameJpeg:()=>null,onToolCall:()=>({response:{ok:false}}),
  })
  const step = solution.steps[Math.min(index, solution.steps.length - 1)]
  const complete = index >= solution.steps.length - 1
  useEffect(() => {
    if (!playing || complete) { if (complete) setPlaying(false); return }
    const timer = setTimeout(() => setIndex(i => Math.min(solution.steps.length - 1, i + 1)), 700)
    return () => clearTimeout(timer)
  }, [playing, complete, index, solution.steps.length])
  useEffect(() => {
    const hidden = () => { if (document.hidden) setPlaying(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    document.addEventListener('visibilitychange', hidden); window.addEventListener('keydown', escape)
    return () => { document.removeEventListener('visibilitychange', hidden); window.removeEventListener('keydown', escape) }
  }, [onClose])
  const pathEdges = new Set(complete ? solution.path.slice(1).map((node, i) => GRAPH_EDGES.find(e => (e.from === node && e.to === solution.path[i]) || (e.to === node && e.from === solution.path[i]))?.id) : [])
  return <section data-lesson-workspace="dijkstra" data-ready="true" role="dialog" aria-modal="true" aria-label="Dijkstra graph workshop" style={{ position: 'absolute', inset: 0, background: '#101010', color: '#e7e7e7', display: 'flex', flexDirection: 'column', fontFamily: 'system-ui, sans-serif', overflow: 'hidden' }}>
    <header style={{ height: 58, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 20px', borderBottom: '1px solid #ffffff15' }}><span>Dijkstra · weighted graph</span><button style={control} onClick={onClose} aria-label="Close graph workshop">Close</button></header>
    <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '16px clamp(12px,3vw,36px)', display: 'flex', flexWrap: 'wrap', alignContent: 'start', gap: 20 }}>
      <div style={{ flex: '2 1 380px', minWidth: 0 }}>
        <svg viewBox="0 0 600 350" role="img" aria-label="Interactive weighted graph with vertices A to E" style={{ display: 'block', width: '100%', maxHeight: '52vh' }}>
          <defs><pattern id="lesson-graph-grid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#ffffff" strokeOpacity=".045" strokeWidth=".5" /></pattern></defs>
          <rect width="600" height="350" fill="url(#lesson-graph-grid)" />
          {GRAPH_EDGES.map(edge => {
            const a = positions[edge.from], b = positions[edge.to], active = step.edge === edge.id, shortest = pathEdges.has(edge.id), offset = labelOffsets[edge.id]
            return <g key={edge.id} data-edge={edge.id}><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={shortest ? '#e9e9e9' : active ? '#c87838' : '#5f6268'} strokeWidth={shortest || active ? 4 : 2} /><rect x={(a[0] + b[0]) / 2 + offset[0] - 15} y={(a[1] + b[1]) / 2 + offset[1] - 12} width="30" height="24" rx="4" fill="#101010" /><text x={(a[0] + b[0]) / 2 + offset[0]} y={(a[1] + b[1]) / 2 + offset[1] + 5} fill={active ? '#e3aa7d' : '#d0d1d3'} fontSize="17" textAnchor="middle">{number(weights[edge.id])}</text></g>
          })}
          {GRAPH_NODES.map(node => <g key={node} data-node={node}><circle cx={positions[node][0]} cy={positions[node][1]} r="24" fill={step.current === node ? '#59412e' : step.visited.includes(node) ? '#30363b' : '#181818'} stroke={solution.path.includes(node) && complete ? '#eee' : step.current === node ? '#d9a275' : '#81858c'} strokeWidth="2" /><text x={positions[node][0]} y={positions[node][1] + 6} textAnchor="middle" fontSize="20" fill="#eee">{node}</text><text x={positions[node][0]} y={positions[node][1] - 34} textAnchor="middle" fontSize="14" fill="#b4b8c0">d = {number(step.distances[node])}</text></g>)}
        </svg>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, padding: '10px 0' }} aria-label="Algorithm playback">
          <HoldToTalk className="graph-talk" label="Tap to ask about the graph" disabled={isNetworkBlocked()} recording={voice.recording} onPress={voice.pressToTalk} onRelease={voice.releaseToTalk} onCancel={voice.cancelTalk}>{voice.recording ? 'Tap to send' : 'Tap to talk'}</HoldToTalk>
          <button style={control} onClick={() => { if (complete) setIndex(0); setPlaying(v => !v) }}>{playing ? 'Pause' : 'Play'}</button>
          <button style={control} disabled={complete} onClick={() => { setPlaying(false); setIndex(i => Math.min(solution.steps.length - 1, i + 1)) }}>Step</button>
          <button data-lesson-control="graph-run" style={control} onClick={() => { setPlaying(false); setIndex(solution.steps.length - 1) }}>Solve</button>
          <button style={control} onClick={() => { setPlaying(false); setIndex(0) }}>Reset</button>
        </div>
        <p role="status" style={{ minHeight: 48, lineHeight: 1.6, color: '#b8bec6', fontSize: 14 }}>{step.message}</p>
        <output data-lesson-result="true" style={{ display: 'block', ...panel, fontSize: 15, lineHeight: 1.6 }}>{complete ? `One shortest path A → E: ${solution.path.join(' → ')} · total cost ${number(solution.cost)}` : `Step ${index + 1} / ${solution.steps.length} · frontier: ${step.frontier.map(n => `${n} (${number(step.distances[n])})`).join(', ') || 'empty'}`}</output>
      </div>
      {voice.isActive&&<p role="status" style={{position:'absolute',bottom:70,left:'10%',width:'80%',background:'#101010',padding:12,borderRadius:10,color:'#eee'}}>{voice.recording?'Recording · tap again to send':voice.caption?.text||voice.detail}</p>}
      <aside aria-label="Graph parameters and distances" style={{ flex: '1 1 230px', maxWidth: 350, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={panel}><h2 style={{ margin: '0 0 12px', fontSize: 14, fontWeight: 500 }}>Non-negative edge weights</h2><div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px 14px' }}>{GRAPH_EDGES.map(edge => <label key={edge.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 13 }}>{edge.from}–{edge.to}<input data-lesson-control={`edge-${edge.id}`} aria-label={`Weight ${edge.from} to ${edge.to}`} type="number" min="0" max="1000000" step="1" value={drafts[edge.id]} style={{ width: 65, minHeight: 40, background: '#101010', color: '#eee', border: '1px solid #ffffff25', borderRadius: 5, padding: 6 }} onChange={event => {
          const value = event.target.value; setDrafts(d => ({ ...d, [edge.id]: value }))
          const numeric = Number(value)
          if (!value.trim() || !Number.isFinite(numeric) || numeric < 0 || numeric > 1000000) { setError('Use a finite non-negative weight, up to 1,000,000.'); return }
          setError(''); setPlaying(false); setIndex(0); setWeights(w => ({ ...w, [edge.id]: numeric }))
        }} /></label>)}</div>{error && <p role="alert" style={{ color: '#e3aa7d', fontSize: 12 }}>{error}</p>}</div>
        <div style={panel}><h2 style={{ margin: '0 0 10px', fontSize: 14, fontWeight: 500 }}>Distances from A</h2><table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, lineHeight: 1.9 }}><thead><tr style={{ color: '#9199a3', textAlign: 'left' }}><th>Vertex</th><th>Distance</th><th>Via</th><th>Settled</th></tr></thead><tbody>{GRAPH_NODES.map(node => <tr key={node}><td>{node}</td><td>{number(step.distances[node])}</td><td>{step.predecessors[node] || '—'}</td><td>{step.visited.includes(node) ? 'Yes' : 'No'}</td></tr>)}</tbody></table></div>
        <p style={{ color: '#929aa5', fontSize: 12, lineHeight: 1.7, margin: 0 }}>Each step executes the minimum-distance choice and edge relaxation locally. Shortest means minimum total weight, not fewest edges. Change a weight to reset and recompute. This graph is undirected. Equal-cost alternatives retain the first discovered predecessor.</p>
      </aside>
    </div>
  </section>
}
