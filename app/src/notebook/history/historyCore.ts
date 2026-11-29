import type { TLRecord } from 'tldraw'

/* ------------------------------------------------------------------------------------------------
 * Note history ("checkpoints"): Entire-style version control for notebooks, entirely on-device.
 * Pure logic lives here so it can be unit-tested without IndexedDB or a tldraw editor.
 * ---------------------------------------------------------------------------------------------- */

export type CheckpointKind = 'auto' | 'manual' | 'ai' | 'restore' | 'collab'

export interface ChangeSummary {
  added: number
  removed: number
  edited: number
  /** Ink strokes (draw + highlighter) among added shapes. */
  strokesAdded: number
  /** Shapes created or edited by markr's AI (meta.ai === true). */
  aiShapes: number
  pagesAdded: number
  pagesRemoved: number
}

export interface CheckpointMeta {
  id: string
  noteKey: string
  createdAt: number
  kind: CheckpointKind
  /** User-written message (manual saves) or generated label. */
  message: string
  summary: ChangeSummary
  /** The student's request that produced AI changes in this checkpoint (Entire-style attribution). */
  prompt?: string
  promptSource?: 'voice' | 'explore' | 'typed'
  shapeCount: number
  pageCount: number
  thumbnail?: string
}

export const EMPTY_SUMMARY: ChangeSummary = {
  added: 0,
  removed: 0,
  edited: 0,
  strokesAdded: 0,
  aiShapes: 0,
  pagesAdded: 0,
  pagesRemoved: 0,
}

const INK_TYPES = new Set(['draw', 'highlight'])

function isAi(record: TLRecord | undefined): boolean {
  return !!record && (record as { meta?: { ai?: unknown } }).meta?.ai === true
}

/** Compares two document states (synced records) and counts what changed. */
export function diffRecords(previous: TLRecord[], next: TLRecord[]): ChangeSummary {
  const before = new Map(previous.map((r) => [String(r.id), r]))
  const summary: ChangeSummary = { ...EMPTY_SUMMARY }
  const seen = new Set<string>()
  for (const record of next) {
    const id = String(record.id)
    seen.add(id)
    const old = before.get(id)
    if (record.typeName === 'page') {
      if (!old) summary.pagesAdded++
      continue
    }
    if (record.typeName !== 'shape') continue
    if (!old) {
      summary.added++
      if (INK_TYPES.has((record as { type?: string }).type || '')) summary.strokesAdded++
      if (isAi(record)) summary.aiShapes++
    } else if (JSON.stringify(old) !== JSON.stringify(record)) {
      summary.edited++
      if (isAi(record)) summary.aiShapes++
    }
  }
  for (const [id, old] of before) {
    if (seen.has(id)) continue
    if (old.typeName === 'page') summary.pagesRemoved++
    else if (old.typeName === 'shape') summary.removed++
  }
  return summary
}

export function hasChanges(summary: ChangeSummary): boolean {
  return (
    summary.added + summary.removed + summary.edited + summary.pagesAdded + summary.pagesRemoved > 0
  )
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Human summary like "+12 strokes · 3 erased · 2 edited". */
export function describeSummary(summary: ChangeSummary): string {
  const parts: string[] = []
  const otherAdded = summary.added - summary.strokesAdded
  if (summary.strokesAdded) parts.push(`+${plural(summary.strokesAdded, 'stroke')}`)
  if (otherAdded) parts.push(`+${plural(otherAdded, 'item')}`)
  if (summary.removed) parts.push(`${summary.removed} erased`)
  if (summary.edited) parts.push(`${summary.edited} edited`)
  if (summary.pagesAdded) parts.push(`+${plural(summary.pagesAdded, 'page')}`)
  if (summary.pagesRemoved) parts.push(`−${plural(summary.pagesRemoved, 'page')}`)
  return parts.join(' · ') || 'No changes'
}

/* ----- AI prompt attribution ----- */

interface PromptEntry {
  text: string
  source: 'voice' | 'explore' | 'typed'
  at: number
}

const PROMPT_WINDOW_MS = 4 * 60_000
let prompts: PromptEntry[] = []

/**
 * Records what the student asked markr. Streaming voice transcripts call this repeatedly while the
 * sentence grows; consecutive updates of the same utterance replace each other.
 */
export function noteAiPrompt(text: string, source: PromptEntry['source'], now = Date.now()) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400)
  if (!clean) return
  const last = prompts[prompts.length - 1]
  if (last && last.source === source && now - last.at < 20_000 && (clean.startsWith(last.text) || last.text.startsWith(clean))) {
    last.text = clean.length >= last.text.length ? clean : last.text
    last.at = now
  } else {
    prompts.push({ text: clean, source, at: now })
  }
  prompts = prompts.filter((p) => now - p.at < PROMPT_WINDOW_MS * 2).slice(-20)
}

/** The prompt most likely responsible for AI changes happening now. */
export function recentAiPrompt(now = Date.now()): PromptEntry | null {
  for (let i = prompts.length - 1; i >= 0; i--) {
    if (now - prompts[i].at <= PROMPT_WINDOW_MS) return prompts[i]
  }
  return null
}

export function __resetPromptsForTests() {
  prompts = []
}

/* ----- Auto-checkpoint timing & retention ----- */

/** Quiet time after the last edit before an automatic checkpoint is taken. */
export const AUTO_IDLE_MS = 4000
/** Minimum spacing between plain automatic checkpoints (AI/collab/manual are never throttled). */
export const AUTO_MIN_GAP_MS = 30_000
export const MAX_AUTO_CHECKPOINTS = 80
export const MAX_CHECKPOINTS = 200

/** Returns ids to delete: oldest automatic checkpoints first, never manual/AI/restore ones. */
export function checkpointsToPrune(list: Pick<CheckpointMeta, 'id' | 'createdAt' | 'kind'>[]): string[] {
  const sorted = [...list].sort((a, b) => b.createdAt - a.createdAt)
  const doomed: string[] = []
  let autos = 0
  let kept = 0
  for (const cp of sorted) {
    const isAuto = cp.kind === 'auto' || cp.kind === 'collab'
    if (isAuto) autos++
    if ((isAuto && autos > MAX_AUTO_CHECKPOINTS) || kept >= MAX_CHECKPOINTS) {
      doomed.push(cp.id)
      continue
    }
    kept++
  }
  return doomed
}

export function checkpointTitle(cp: Pick<CheckpointMeta, 'kind' | 'message' | 'summary'>): string {
  if (cp.message) return cp.message
  if (cp.kind === 'ai') return 'markr annotated'
  if (cp.kind === 'collab') return 'Collaborator changes'
  if (cp.kind === 'restore') return 'Restored an earlier version'
  return describeSummary(cp.summary)
}
