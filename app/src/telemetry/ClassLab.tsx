import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { getDeviceId, labStatus, subscribeLab } from './outbox'
import './lab.css'

type Run = { run_id: string; length_m: number; period_s: number; is_simulated_class: boolean; device_id: string }
type Law = { exponent: number | null; r2: number | null; g_ratio: number | null; runs: string }
type Question = { topic: string | null; n: string }
type Stats = { sample_rows: string; compressed_bytes: string; compression_ratio: number | null }
type Results = { law: Law; runs: Run[]; questions: Question[]; stats: Stats }

export function LabStatus() {
  const status = useSyncExternalStore(subscribeLab, labStatus)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!status.syncedAt) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [status.syncedAt])
  const seconds = Math.max(0, Math.floor((now - (status.syncedAt ?? now)) / 1000))
  const label = !status.enabled ? 'Lab sharing off'
    : status.unavailable ? `Offline · ${status.queued} samples queued`
    : status.syncedAt ? `Synced ${seconds}s ago` : 'Lab sharing on'
  return <span className="lab-status">{label}</span>
}

const labels: Record<string, string> = {
  'pendulum-period': 'Pendulum period', pendulum: 'Pendulum', gears: 'Gears', springs: 'Springs',
}
const format = (value: number | null | undefined, digits = 2) => value?.toFixed(digits) ?? '—'

function PeriodPlot({ runs, device }: { runs: Run[]; device: string }) {
  const maxLength = runs.reduce((max, run) => Math.max(max, run.length_m * 1.04), 2.1)
  const sumLength = runs.reduce((sum, run) => sum + run.length_m, 0)
  const coefficient = sumLength > 0
    ? runs.reduce((sum, run) => sum + Math.sqrt(run.length_m) * run.period_s, 0) / sumLength
    : 2 * Math.PI / Math.sqrt(9.81)
  const effectiveGravity = (2 * Math.PI / coefficient) ** 2
  const maxPeriod = runs.reduce((max, run) => Math.max(max, run.period_s * 1.08), coefficient * Math.sqrt(maxLength) * 1.08)
  const x = (length: number) => 58 + length / maxLength * 496
  const y = (period: number) => 209 - period / maxPeriod * 176
  const curve = Array.from({ length: 81 }, (_, i) => {
    const length = maxLength * (i / 80) ** 2
    return `${i ? 'L' : 'M'}${x(length)},${y(2 * Math.PI * Math.sqrt(length / effectiveGravity))}`
  }).join(' ')
  const plotted = [...runs].sort((a, b) => Number(a.device_id === device) - Number(b.device_id === device))
  return <>
    <svg className="lab-plot" viewBox="0 0 580 255" role="img" aria-label="Pendulum period in seconds plotted against length in meters">
      {[0, 1, 2, 3, 4].map(i => {
        const length = maxLength * i / 4
        const period = maxPeriod * i / 4
        return <g key={i} className="lab-grid">
          <path d={`M58 ${y(period)} H554 M${x(length)} 33 V209`} />
          <text x={x(length)} y={226} textAnchor="middle">{format(length, 1)}</text>
          <text x={47} y={y(period) + 4} textAnchor="end">{format(period, 1)}</text>
        </g>
      })}
      <text x={306} y={246} textAnchor="middle">Length (m)</text>
      <text transform="translate(15 128) rotate(-90)" textAnchor="middle">Period (s)</text>
      <path className="lab-fit" d={curve} />
      {plotted.map(run => {
        const group = run.is_simulated_class ? 'simulated class' : run.device_id === device ? 'this device' : 'class run'
        return <circle key={run.run_id} className={`lab-point ${group.replaceAll(' ', '-')}`}
          cx={x(run.length_m)} cy={y(run.period_s)} r={group === 'this device' ? 5 : 3.5}
          data-run-source={group}>
          <title>{`${group} · ${format(run.length_m)} m · ${format(run.period_s)} s`}</title>
        </circle>
      })}
    </svg>
    <div className="lab-legend">
      <span className="lab-key simulated-class">Simulated class</span>
      <span className="lab-key class-run">Class run</span>
      <span className="lab-key this-device">This device</span>
      <span>{runs.length ? `Fit T = 2π√(L/g), g = ${format(effectiveGravity)} m/s²` : 'Reference curve · Earth gravity'}</span>
    </div>
  </>
}

export function ClassLab({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [device, setDevice] = useState('')
  const [results, setResults] = useState<Results | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => {
    try { setDevice(getDeviceId()) } catch { /* No highlight when storage is disabled. */ }
    const panel = dialog.current
    panel?.showModal()
    const controller = new AbortController()
    const get = async (path: string) => {
      const response = await fetch(path, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) })
      if (!response.ok) throw new Error('Class Lab unavailable.')
      return response.json()
    }
    let pending = false
    const poll = async () => {
      if (pending) return
      pending = true
      try {
        const [law, runs, questions, stats] = await Promise.all([
          get('/api/class/law'), get('/api/class/runs'), get('/api/class/questions?minutes=60'), get('/api/db/stats'),
        ])
        if (!controller.signal.aborted) {
          setResults({ law, runs, questions, stats })
          setUnavailable(false)
        }
      } catch {
        if (!controller.signal.aborted) setUnavailable(true)
      } finally { pending = false }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 3000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      panel?.close()
    }
  }, [])
  const topics = new Map<string, number>()
  for (const question of results?.questions ?? []) {
    const label = question.topic ? labels[question.topic] ?? 'Other questions' : 'Other questions'
    topics.set(label, (topics.get(label) ?? 0) + Number(question.n))
  }
  const questions = [...topics].sort((a, b) => b[1] - a[1])
  const max = questions[0]?.[1] || 1
  const law = results?.law
  const stats = results?.stats
  return <dialog ref={dialog} className="notebook-dialog lab-dialog" aria-labelledby="class-lab-title"
    onCancel={e => { e.preventDefault(); onClose() }}>
    <header>
      <h2 id="class-lab-title">Class Lab</h2>
      <button aria-label="Close Class Lab" onClick={onClose} autoFocus><X size={20} /></button>
    </header>
    {unavailable && <p role="status">{results ? 'Connection lost. Showing the last update.' : 'Class Lab is unavailable. The notebook still works locally.'}</p>}
    {!results && !unavailable && <p role="status">Loading class data…</p>}
    {results && <>
      <dl className="lab-metrics">
        <div><dt>Length exponent</dt><dd>{format(law?.exponent, 3)}</dd></div>
        <div><dt>R²</dt><dd>{format(law?.r2, 4)}</dd></div>
        <div><dt>Gravity ratio</dt><dd>{format(law?.g_ratio, 3)}</dd></div>
        <div><dt>Runs in fit</dt><dd>{law?.runs ?? '—'}</dd></div>
      </dl>
      <h3>Period vs. length</h3>
      <PeriodPlot runs={results.runs} device={device} />
      <h3>Asked about in the last hour</h3>
      {questions.length ? <ul className="lab-questions">
        {questions.map(([label, total]) => <li key={label}>
          <span>{label}</span><meter value={total} max={max} aria-label={label} /><strong>{total}</strong>
        </li>)}
      </ul> : <p>No questions recorded yet.</p>}
      {stats && <p className="lab-storage">
        {Number(stats.sample_rows).toLocaleString()} samples · {(Number(stats.compressed_bytes) / 1024).toFixed(0)} KiB compressed · {stats.compression_ratio === null ? 'compression pending' : `${format(stats.compression_ratio)}× compression`}
      </p>}
    </>}
  </dialog>
}
