/** Bounded timings/counts only. Never retain prompts, images, audio, responses or credentials. */
export interface StageEvent { stage: string; ms: number; outcome: 'ok' | 'error' | 'recovered'; attempt?: number; count?: number }
const events: StageEvent[] = []
export function recordStage(event: StageEvent) {
  const safe = { ...event, ms: Math.round(event.ms) }
  events.push(safe)
  if (events.length > 200) events.shift()
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('chalk-diagnostic', { detail: safe }))
}
export const diagnosticSnapshot = () => events.map(event => ({ ...event }))
