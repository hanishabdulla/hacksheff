import { isNetworkBlocked } from '../notebook/offGrid'
import type { CopilotCommandExecutor } from './commands'
import type { CommandResult, PartManifest, PartManifestEntry, SectionAxis } from './types'

export { isNetworkBlocked }

export interface SpeechUtteranceLike {
  text: string
  lang: string
  rate: number
  pitch: number
  volume: number
  onstart: ((event?: unknown) => void) | null
  onend: ((event?: unknown) => void) | null
  onerror: ((event?: unknown) => void) | null
}

export interface SpeechSynthesisLike {
  speaking?: boolean
  pending?: boolean
  speak(utterance: SpeechUtteranceLike): void
  cancel(): void
}

export interface OfflineVoiceFallbackOptions {
  synthesis?: SpeechSynthesisLike | null
  createUtterance?: (text: string) => SpeechUtteranceLike
  onCaption?: (text: string) => void
  rate?: number
  lang?: string
}

export type OfflineQuickChipId =
  | 'tour'
  | 'explode'
  | 'assemble'
  | 'section'
  | 'crankshaft'
  | 'pistons'
  | 'camshaft'
  | 'reset'

export interface OfflineQuickChip {
  id: OfflineQuickChipId
  label: string
  partIds?: readonly string[]
  primary?: boolean
  description: string
}

export interface OfflineActionOutcome {
  commandResult: CommandResult
  narration: string
  partId?: string
}

export const OFFLINE_QUICK_CHIPS: OfflineQuickChip[] = [
  {
    id: 'tour',
    label: 'Break it down',
    primary: true,
    description: 'Start the guided step-by-step engine breakdown tour',
  },
  {
    id: 'explode',
    label: 'Explode 65%',
    description: 'Spread all parts to 65% along assembly axes',
  },
  {
    id: 'assemble',
    label: 'Reassemble',
    description: 'Return exploded parts to 0%',
  },
  {
    id: 'section',
    label: 'Section cut',
    description: 'Slice along the center Y cross-section plane',
  },
  {
    id: 'crankshaft',
    label: 'Crankshaft',
    partIds: ['crankshaft'],
    description: 'Focus on the crankshaft and explain its role',
  },
  {
    id: 'pistons',
    label: 'Pistons',
    partIds: ['left-piston', 'right-piston'],
    description: 'Isolate both opposed pistons',
  },
  {
    id: 'camshaft',
    label: 'Camshaft & Timing',
    partIds: ['camshaft', 'camshaft-timing-gear', 'crankshaft-timing-gear'],
    description: 'Isolate the timing train and focus on the camshaft',
  },
  {
    id: 'reset',
    label: 'Reset',
    description: 'Restore full assembly and default camera view',
  },
]

function isSpeechSynthesisLike(value: unknown): value is SpeechSynthesisLike {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.speak === 'function' && typeof record.cancel === 'function'
}

function resolveBrowserSpeechSynthesis(): SpeechSynthesisLike | null {
  try {
    if (typeof window === 'undefined') return null
    const synth = (window as unknown as { speechSynthesis?: unknown }).speechSynthesis
    return isSpeechSynthesisLike(synth) ? synth : null
  } catch {
    return null
  }
}

function createFallbackUtterance(text: string, lang: string, rate: number): SpeechUtteranceLike {
  return {
    text,
    lang,
    rate,
    pitch: 1,
    volume: 1,
    onstart: null,
    onend: null,
    onerror: null,
  }
}

/**
 * Local speech fallback using browser Web Speech synthesis when available,
 * and degrading cleanly to caption-only mode in Node or restricted environments.
 */
export class OfflineVoiceFallback {
  private readonly synthesis: SpeechSynthesisLike | null
  private readonly utteranceFactory: ((text: string) => SpeechUtteranceLike) | null
  private readonly onCaption?: (text: string) => void
  private readonly rate: number
  private readonly lang: string

  private speaking = false
  private revision = 0
  private activeUtterance: SpeechUtteranceLike | null = null
  private captionText = ''

  constructor(optionsOrSynthesis?: OfflineVoiceFallbackOptions | SpeechSynthesisLike | null) {
    let options: OfflineVoiceFallbackOptions
    if (optionsOrSynthesis === null) {
      options = { synthesis: null }
    } else if (isSpeechSynthesisLike(optionsOrSynthesis)) {
      options = { synthesis: optionsOrSynthesis }
    } else {
      options = optionsOrSynthesis ?? {}
    }

    this.onCaption = options.onCaption
    this.rate = typeof options.rate === 'number' && Number.isFinite(options.rate) ? options.rate : 1
    this.lang = options.lang ?? 'en-US'

    const hasExplicitSynthesis = 'synthesis' in options
    if (hasExplicitSynthesis) {
      this.synthesis = isSpeechSynthesisLike(options.synthesis) ? options.synthesis : null
      if (this.synthesis) {
        this.utteranceFactory =
          options.createUtterance ??
          ((text: string) => {
            if (typeof SpeechSynthesisUtterance === 'function') {
              return new SpeechSynthesisUtterance(text) as unknown as SpeechUtteranceLike
            }
            return createFallbackUtterance(text, this.lang, this.rate)
          })
      } else {
        this.utteranceFactory = null
      }
      return
    }

    const browserSynth = resolveBrowserSpeechSynthesis()
    const canConstructUtterance =
      typeof options.createUtterance === 'function' || typeof SpeechSynthesisUtterance === 'function'

    if (browserSynth && canConstructUtterance) {
      this.synthesis = browserSynth
      this.utteranceFactory =
        options.createUtterance ??
        ((text: string) => new SpeechSynthesisUtterance(text) as unknown as SpeechUtteranceLike)
    } else {
      this.synthesis = null
      this.utteranceFactory = null
    }
  }

  get isSpeechSupported(): boolean {
    return this.synthesis !== null && this.utteranceFactory !== null
  }

  get isSpeaking(): boolean {
    return this.speaking
  }

  get lastCaption(): string {
    return this.captionText
  }

  speak(text: string, onEnd?: () => void): void {
    this.stop()
    const cleaned = text.trim()
    if (!cleaned) {
      this.captionText = ''
      this.onCaption?.('')
      onEnd?.()
      return
    }

    this.captionText = cleaned
    this.onCaption?.(cleaned)

    if (!this.synthesis || !this.utteranceFactory) {
      this.speaking = false
      onEnd?.()
      return
    }

    const rev = this.revision
    try {
      const utterance = this.utteranceFactory(cleaned)
      utterance.lang = this.lang
      utterance.rate = this.rate
      utterance.onstart = () => {
        if (rev === this.revision) {
          this.speaking = true
        }
      }
      utterance.onend = () => {
        if (rev !== this.revision) return
        this.speaking = false
        this.activeUtterance = null
        onEnd?.()
      }
      utterance.onerror = () => {
        if (rev !== this.revision) return
        this.speaking = false
        this.activeUtterance = null
        onEnd?.()
      }

      this.activeUtterance = utterance
      this.speaking = true
      this.synthesis.speak(utterance)
    } catch {
      if (rev === this.revision) {
        this.speaking = false
        this.activeUtterance = null
        onEnd?.()
      }
    }
  }

  stop(): void {
    this.revision += 1
    this.speaking = false
    if (this.activeUtterance) {
      this.activeUtterance.onstart = null
      this.activeUtterance.onend = null
      this.activeUtterance.onerror = null
      this.activeUtterance = null
    }
    try {
      this.synthesis?.cancel()
    } catch {
      /* Ignore synthesis cancel failures in restricted browser sandboxes. */
    }
  }
}

function firstSentence(text: string): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  const match = cleaned.match(/^[^.!?]+[.!?]/)
  if (match) return match[0].trim()
  return /[.!?]$/.test(cleaned) ? cleaned : `${cleaned}.`
}

function formatNameList(names: readonly string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

function findManifestPart(manifest: PartManifest | null, partId: string | null | undefined): PartManifestEntry | null {
  if (!manifest || !partId) return null
  return manifest.parts.find((part) => part.id === partId) ?? null
}

function resolveConnectedNames(
  entries: readonly PartManifestEntry[],
  manifest: PartManifest,
  excludeSelfIds = false
): string[] {
  const selfIds = new Set(entries.map((entry) => entry.id))
  const byId = new Map(manifest.parts.map((part) => [part.id, part]))
  const seen = new Set<string>()
  const names: string[] = []

  for (const entry of entries) {
    for (const targetId of entry.connectsTo) {
      if (excludeSelfIds && selfIds.has(targetId)) continue
      if (seen.has(targetId)) continue
      seen.add(targetId)
      const target = byId.get(targetId)
      if (target) names.push(target.displayName)
    }
  }
  return names
}

function describePartFromManifest(entry: PartManifestEntry, manifest: PartManifest): string {
  const summary = firstSentence(entry.function)
  const connections = resolveConnectedNames([entry], manifest)
  if (connections.length === 0) {
    return `${entry.displayName}: ${summary}`
  }
  return `${entry.displayName}: ${summary} Connects to ${formatNameList(connections)}.`
}

function describePartsFromManifest(entries: readonly PartManifestEntry[], manifest: PartManifest): string {
  if (entries.length === 0) return ''
  if (entries.length === 1) return describePartFromManifest(entries[0], manifest)

  const displayNames = formatNameList(entries.map((entry) => entry.displayName))
  const summary = firstSentence(entries[0].function)
  const connections = resolveConnectedNames(entries, manifest, true)
  if (connections.length === 0) {
    return `${displayNames}: ${summary}`
  }
  return `${displayNames}: ${summary} Connects to ${formatNameList(connections)}.`
}

function formatNotFoundOutcome(
  commandResult: CommandResult,
  queryLabel: string,
  manifest: PartManifest | null
): OfflineActionOutcome {
  const suggestions = commandResult.suggestions ?? []
  const modelLabel = manifest?.displayName ?? 'this model'
  const suggestionText =
    suggestions.length > 0 ? ` Try asking about ${formatNameList(suggestions)}.` : ''
  return {
    commandResult,
    narration: `I couldn't find "${queryLabel}" in ${modelLabel} while offline.${suggestionText}`,
  }
}

/**
 * Executes a deterministic offline quick-action chip on the CAD command executor
 * and generates concise manifest-grounded narration with zero network calls.
 */
export function runOfflineChipAction(
  actionId: string,
  executor: CopilotCommandExecutor,
  manifest: PartManifest | null
): OfflineActionOutcome {
  const normalizedId = actionId.trim().toLowerCase()

  switch (normalizedId) {
    case 'tour': {
      const commandResult = executor.explode(0.65)
      const narration = manifest
        ? `Starting the offline breakdown of ${manifest.displayName} (${manifest.parts.length} parts), exploded to 65%.`
        : 'Starting the offline breakdown at 65% explode.'
      return { commandResult, narration }
    }

    case 'explode': {
      const commandResult = executor.explode(0.65)
      const narration = manifest
        ? `Exploded ${manifest.displayName} to 65% so internal components are visible.`
        : 'Exploded the assembly to 65%.'
      return { commandResult, narration }
    }

    case 'assemble': {
      const commandResult = executor.explode(0)
      const narration = manifest
        ? `Reassembled ${manifest.displayName} back to its closed position.`
        : 'Reassembled the model to 0% explode.'
      return { commandResult, narration }
    }

    case 'section': {
      const commandResult = executor.section('y', 0)
      const narration = manifest
        ? `Applied a center Y cross-section cut through ${manifest.displayName}.`
        : 'Applied a center Y cross-section cut.'
      return { commandResult, narration }
    }

    case 'crankshaft': {
      const commandResult = executor.focus('crankshaft')
      if (!commandResult.ok) {
        return formatNotFoundOutcome(commandResult, 'crankshaft', manifest)
      }
      const partId = commandResult.result?.partId
      const entry = findManifestPart(manifest, partId)
      const narration =
        entry && manifest
          ? describePartFromManifest(entry, manifest)
          : `Focused on ${commandResult.result?.displayName ?? 'Crankshaft'}.`
      return { commandResult, narration, partId }
    }

    case 'pistons': {
      const exactPistonIds = ['left-piston', 'right-piston']
      const availableIds = manifest
        ? exactPistonIds.filter((id) => manifest.parts.some((p) => p.id === id))
        : exactPistonIds

      let commandResult =
        availableIds.length > 0 ? executor.isolate(availableIds) : executor.isolate('pistons')
      if (!commandResult.ok && availableIds.length > 0 && !manifest) {
        commandResult = executor.isolate('pistons')
      }

      if (!commandResult.ok) {
        return formatNotFoundOutcome(commandResult, 'pistons', manifest)
      }

      const partIds = commandResult.result?.partIds ?? []
      const entries = manifest
        ? partIds.map((id) => findManifestPart(manifest, id)).filter((p): p is PartManifestEntry => p !== null)
        : []
      const narration =
        entries.length > 0 && manifest
          ? describePartsFromManifest(entries, manifest)
          : `Isolated ${formatNameList(commandResult.result?.parts ?? ['Pistons'])}.`

      return {
        commandResult,
        narration,
        ...(partIds.length === 1 ? { partId: partIds[0] } : {}),
      }
    }

    case 'camshaft': {
      const timingIds = ['camshaft', 'camshaft-timing-gear', 'crankshaft-timing-gear']
      const availableTimingIds = manifest
        ? timingIds.filter((id) => manifest.parts.some((p) => p.id === id))
        : timingIds

      if (availableTimingIds.length > 0) {
        const isolateRes = executor.isolate(availableTimingIds)
        if (!isolateRes.ok && !manifest) {
          executor.isolate('camshaft')
        }
      }

      const commandResult = executor.focus('camshaft')
      if (!commandResult.ok) {
        return formatNotFoundOutcome(commandResult, 'camshaft', manifest)
      }

      const partId = commandResult.result?.partId
      const entry = findManifestPart(manifest, partId)
      const narration =
        entry && manifest
          ? describePartFromManifest(entry, manifest)
          : `Isolated the timing train and focused on ${commandResult.result?.displayName ?? 'Camshaft'}.`
      return { commandResult, narration, partId }
    }

    case 'reset': {
      const commandResult = executor.reset()
      const narration = manifest
        ? `Reset ${manifest.displayName} (${manifest.parts.length} parts) to the full assembled view.`
        : 'Reset the assembly to its full default view.'
      return { commandResult, narration }
    }

    default: {
      const suggestions = OFFLINE_QUICK_CHIPS.map((chip) => chip.id)
      const commandResult: CommandResult = {
        ok: false,
        command: 'offline_chip',
        error: `Unknown offline quick action "${actionId}".`,
        suggestions,
      }
      return {
        commandResult,
        narration: `Unknown quick action "${actionId}". Available actions: ${formatNameList(suggestions)}.`,
      }
    }
  }
}

function normalizePhrase(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseExplodeFactor(query: string): number {
  const pctMatch = query.match(/(\d+(?:\.\d+)?)\s*%/)
  if (pctMatch) {
    return Math.min(1, Math.max(0, Number.parseFloat(pctMatch[1]) / 100))
  }
  const decimalMatch = query.match(/\b(0(?:\.\d+)?|1(?:\.0+)?)\b/)
  if (decimalMatch) {
    return Math.min(1, Math.max(0, Number.parseFloat(decimalMatch[1])))
  }
  const bareIntMatch = query.match(/\b(\d{1,3})\b/)
  if (bareIntMatch) {
    const val = Number.parseInt(bareIntMatch[1], 10)
    if (val > 1 && val <= 100) return val / 100
    if (val === 0 || val === 1) return val
  }
  return 0.65
}

function parseSectionArgs(query: string): { axis: SectionAxis; offset: number } {
  const axisMatch = query.match(/\b(?:axis\s*)?([xyz])\b/i)
  const axis = (axisMatch ? axisMatch[1].toLowerCase() : 'y') as SectionAxis
  const offsetMatch = query.match(/(-?\d+(?:\.\d+)?)/)
  const parsedOffset = offsetMatch ? Number.parseFloat(offsetMatch[1]) : 0
  const offset = Number.isFinite(parsedOffset) ? Math.min(1, Math.max(-1, parsedOffset)) : 0
  return { axis, offset }
}

function extractCountSubject(query: string): string | undefined {
  let cleaned = query
    .replace(/\b(?:how many|count|number of|total)\b/gi, ' ')
    .replace(/\b(?:are|is|there|in|on|of|the|this|that|does|do|it|have|model|assembly|engine)\b/gi, ' ')
    .replace(/[?.!,;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (!cleaned || /^(?:parts?|components?|pieces?)$/i.test(cleaned)) {
    return undefined
  }
  cleaned = cleaned.replace(/\s+(?:parts?|components?|pieces?)$/i, '').trim()
  return cleaned || undefined
}

function extractPartCandidate(query: string): string {
  let candidate = query.trim()
  let previous = ''
  while (candidate !== previous) {
    previous = candidate
    candidate = candidate
      .replace(
        /^(?:can you |could you |please )?(?:tell me about|what is|what are|what does|where is|where are|how does|how do|show me|focus on|focus|highlight|zoom to|zoom on|select|find|explain|describe|inspect|look at|check)\s+/i,
        ''
      )
      .replace(/^(?:the|a|an)\s+/i, '')
      .replace(/\s+(?:do|does|work|works|connect to|connects to|for|mean|look like)\?*$/i, '')
      .replace(/[?.!,;:]+$/g, '')
      .trim()
  }
  return candidate
}

function findManifestMatchesInSentence(query: string, manifest: PartManifest): PartManifestEntry[] {
  const queryNorm = normalizePhrase(query)
  if (!queryNorm) return []
  const paddedQuery = ` ${queryNorm} `

  const hits: Array<{ part: PartManifestEntry; phraseLen: number }> = []
  for (const part of manifest.parts) {
    const candidates = [part.id.replace(/-/g, ' '), part.displayName, ...part.synonyms]
    let bestLen = 0
    for (const rawPhrase of candidates) {
      const phrase = normalizePhrase(rawPhrase)
      if (phrase.length < 3) continue
      if (paddedQuery.includes(` ${phrase} `) && phrase.length > bestLen) {
        bestLen = phrase.length
      }
    }
    if (bestLen > 0) {
      hits.push({ part, phraseLen: bestLen })
    }
  }

  if (hits.length === 0) return []
  const maxLen = Math.max(...hits.map((h) => h.phraseLen))
  return hits.filter((h) => h.phraseLen === maxLen).map((h) => h.part)
}

function executeMatchedPartFocus(
  lookupQuery: string,
  executor: CopilotCommandExecutor,
  manifest: PartManifest | null
): OfflineActionOutcome {
  const commandResult = executor.focus(lookupQuery)
  if (!commandResult.ok) {
    return formatNotFoundOutcome(commandResult, lookupQuery, manifest)
  }
  const partId = commandResult.result?.partId
  const entry = findManifestPart(manifest, partId)
  const narration =
    entry && manifest
      ? describePartFromManifest(entry, manifest)
      : `Focused on ${commandResult.result?.displayName ?? lookupQuery}.`
  return { commandResult, narration, partId }
}

function executeMatchedPartsIsolate(
  partIds: string[],
  fallbackLabel: string,
  executor: CopilotCommandExecutor,
  manifest: PartManifest | null
): OfflineActionOutcome {
  const commandResult = executor.isolate(partIds)
  if (!commandResult.ok) {
    return formatNotFoundOutcome(commandResult, fallbackLabel, manifest)
  }
  const resolvedIds = commandResult.result?.partIds ?? []
  const entries = manifest
    ? resolvedIds
        .map((id) => findManifestPart(manifest, id))
        .filter((p): p is PartManifestEntry => p !== null)
    : []
  const narration =
    entries.length > 0 && manifest
      ? describePartsFromManifest(entries, manifest)
      : `Isolated ${formatNameList(commandResult.result?.parts ?? [fallbackLabel])}.`
  return {
    commandResult,
    narration,
    ...(resolvedIds.length === 1 ? { partId: resolvedIds[0] } : {}),
  }
}

/**
 * Answers a natural-language CAD query strictly offline using deterministic
 * intent matching, `CopilotCommandExecutor`, and the local `PartManifest`.
 */
export function answerOfflinePartQuery(
  query: string,
  manifest: PartManifest | null,
  executor: CopilotCommandExecutor
): OfflineActionOutcome {
  const trimmed = query.trim()
  if (!trimmed) {
    const emptyResolution = executor.resolvePart('')
    const suggestions = manifest
      ? manifest.parts.slice(0, 4).map((p) => p.displayName)
      : emptyResolution.status === 'matched'
        ? [emptyResolution.part.displayName]
        : emptyResolution.suggestions
    const suggestionText =
      suggestions.length > 0 ? ` Try ${formatNameList(suggestions)}.` : ''
    return {
      commandResult: {
        ok: false,
        command: 'focus',
        error: 'Empty offline part query.',
        suggestions,
      },
      narration: `Ask about a part or command while offline.${suggestionText}`,
    }
  }

  if (/\b(reset|restore|default view|show all|full assembly|start over)\b/i.test(trimmed)) {
    return runOfflineChipAction('reset', executor, manifest)
  }

  if (
    /\b(reassemble|unexplode|collapse|put (?:it )?back together)\b/i.test(trimmed) ||
    /^\s*assemble\b/i.test(trimmed)
  ) {
    return runOfflineChipAction('assemble', executor, manifest)
  }

  if (/\b(explode|pull apart|spread apart|separate|blow apart|disassemble)\b/i.test(trimmed)) {
    const factor = parseExplodeFactor(trimmed)
    const commandResult = executor.explode(factor)
    const pct = Math.round(factor * 100)
    const narration = manifest
      ? `Exploded ${manifest.displayName} to ${pct}%.`
      : `Exploded the assembly to ${pct}%.`
    return { commandResult, narration }
  }

  if (/\b(section|cross[- ]?section|cut ?away|slice|cut plane)\b/i.test(trimmed)) {
    const { axis, offset } = parseSectionArgs(trimmed)
    const commandResult = executor.section(axis, offset)
    const narration = manifest
      ? `Applied a ${axis.toUpperCase()} cross-section cut at ${offset} through ${manifest.displayName}.`
      : `Applied a ${axis.toUpperCase()} cross-section cut at ${offset}.`
    return { commandResult, narration }
  }

  if (/\b(how many|count|number of|total parts)\b/i.test(trimmed)) {
    const subject = extractCountSubject(trimmed)
    const commandResult = executor.count(subject)
    if (!commandResult.ok || !commandResult.result) {
      return formatNotFoundOutcome(commandResult, subject ?? trimmed, manifest)
    }
    const { count, parts } = commandResult.result
    const modelName = manifest?.displayName ?? 'this assembly'
    const narration = subject
      ? `${modelName} has ${count} matching ${count === 1 ? 'part' : 'parts'}: ${formatNameList(parts)}.`
      : `${modelName} has ${count} parts in total.`
    return { commandResult, narration }
  }

  const isolateMatch = trimmed.match(/^(?:please\s+)?(?:isolate|show only|only show)\s+(.+)$/i)
  if (isolateMatch) {
    const target = isolateMatch[1].replace(/[?.!,;:]+$/g, '').trim()
    const commandResult = executor.isolate(target)
    if (!commandResult.ok) {
      return formatNotFoundOutcome(commandResult, target, manifest)
    }
    const partIds = commandResult.result?.partIds ?? []
    const entries = manifest
      ? partIds
          .map((id) => findManifestPart(manifest, id))
          .filter((p): p is PartManifestEntry => p !== null)
      : []
    const narration =
      entries.length > 0 && manifest
        ? describePartsFromManifest(entries, manifest)
        : `Isolated ${formatNameList(commandResult.result?.parts ?? [target])}.`
    return {
      commandResult,
      narration,
      ...(partIds.length === 1 ? { partId: partIds[0] } : {}),
    }
  }

  const direct = executor.resolvePart(trimmed)
  if (direct.status === 'matched') {
    return executeMatchedPartFocus(trimmed, executor, manifest)
  }
  if (direct.status === 'ambiguous') {
    return executeMatchedPartsIsolate(
      direct.matches.map((m) => m.id),
      trimmed,
      executor,
      manifest
    )
  }

  const candidate = extractPartCandidate(trimmed)
  if (candidate && candidate.toLowerCase() !== trimmed.toLowerCase()) {
    const refined = executor.resolvePart(candidate)
    if (refined.status === 'matched') {
      return executeMatchedPartFocus(candidate, executor, manifest)
    }
    if (refined.status === 'ambiguous') {
      return executeMatchedPartsIsolate(
        refined.matches.map((m) => m.id),
        candidate,
        executor,
        manifest
      )
    }
  }

  if (manifest) {
    const sentenceMatches = findManifestMatchesInSentence(trimmed, manifest)
    if (sentenceMatches.length === 1) {
      return executeMatchedPartFocus(sentenceMatches[0].id, executor, manifest)
    }
    if (sentenceMatches.length > 1) {
      return executeMatchedPartsIsolate(
        sentenceMatches.map((p) => p.id),
        trimmed,
        executor,
        manifest
      )
    }
  }

  const notFoundResult = executor.focus(trimmed)
  return formatNotFoundOutcome(notFoundResult, trimmed, manifest)
}
