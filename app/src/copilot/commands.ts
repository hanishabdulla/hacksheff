import { Type, type FunctionDeclaration } from '@google/genai'
import type { CopilotEventBus } from './events'
import type {
  CommandResult,
  CopilotSceneAdapter,
  CopilotViewState,
  PartBoundsMm,
  PartManifest,
  PartManifestEntry,
  SectionAxis,
} from './types'

export type PartResolution =
  | { status: 'matched'; part: PartManifestEntry }
  | { status: 'ambiguous'; query: string; matches: PartManifestEntry[]; suggestions: string[] }
  | { status: 'not_found'; query: string; suggestions: string[] }

export type PartsResolution =
  | { status: 'matched'; parts: PartManifestEntry[] }
  | { status: 'not_found'; query: string; suggestions: string[] }

export interface CountCommandResult {
  query: string | null
  count: number
  partIds: string[]
  parts: string[]
}

export interface MeasurePartSummary {
  partId: string
  displayName: string
  centerMm: [number, number, number]
  sizeMm: [number, number, number]
}

export interface MeasureCommandResult {
  units: 'mm'
  partA: MeasurePartSummary
  partB: MeasurePartSummary
  centerDistanceMm: number
  surfaceClearanceMm: number
  deltaMm: [number, number, number]
}

const VALID_AXES = new Set<SectionAxis>(['x', 'y', 'z'])

const IRREGULAR_SINGULARS: Record<string, string> = {
  teeth: 'tooth',
  halves: 'half',
  axes: 'axis',
}

function clamp(value: number, min: number, max: number): number {
  const clamped = Math.min(max, Math.max(min, value))
  return Object.is(clamped, -0) ? 0 : clamped
}

function roundTenth(value: number): number {
  const rounded = Math.round(value * 10) / 10
  return Object.is(rounded, -0) ? 0 : rounded
}

function roundVec3(vec: [number, number, number]): [number, number, number] {
  return [roundTenth(vec[0]), roundTenth(vec[1]), roundTenth(vec[2])]
}

function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function singularizeToken(token: string): string {
  const irregular = IRREGULAR_SINGULARS[token]
  if (irregular) return irregular
  if (token.length <= 2 || /(ss|us|is)$/.test(token)) return token
  if (token.length > 4 && token.endsWith('ies')) {
    return `${token.slice(0, -3)}y`
  }
  if (/(ch|sh|x|z|ss)es$/.test(token)) {
    return token.slice(0, -2)
  }
  if (token.endsWith('s')) {
    return token.slice(0, -1)
  }
  return token
}

function tokenize(raw: string): string[] {
  const normalized = normalizeText(raw)
  return normalized ? normalized.split(' ').map(singularizeToken) : []
}

function normalizeKey(raw: string): string {
  return tokenize(raw).join(' ')
}

function compactKey(raw: string): string {
  return normalizeKey(raw).replace(/\s+/g, '')
}

function sortedTokenKey(tokens: string[]): string {
  return [...tokens].sort().join(' ')
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length

  let prev = new Array<number>(b.length + 1)
  let curr = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j += 1) {
    prev[j] = j
  }

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i
    const ca = a.charCodeAt(i - 1)
    for (let j = 1; j <= b.length; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    const swap = prev
    prev = curr
    curr = swap
  }

  return prev[b.length]
}

function levSimilarity(a: string, b: string): number {
  if (a === b) return 1
  const maxLen = Math.max(a.length, b.length)
  return maxLen === 0 ? 0 : 1 - levenshtein(a, b) / maxLen
}

function tokenOverlapScore(queryTokens: string[], candidateTokens: string[]): number {
  if (queryTokens.length === 0 || candidateTokens.length === 0) return 0

  const candidateSet = new Set(candidateTokens)
  let exactHits = 0
  let fuzzySum = 0

  for (const qt of queryTokens) {
    if (candidateSet.has(qt)) {
      exactHits += 1
      fuzzySum += 1
      continue
    }
    let best = 0
    for (const ct of candidateTokens) {
      const sim = levSimilarity(qt, ct)
      if (sim > best) best = sim
    }
    fuzzySum += best
  }

  const diceExact = (2 * exactHits) / (queryTokens.length + candidateSet.size)
  const fuzzyAvg = fuzzySum / queryTokens.length
  return 0.5 * diceExact + 0.5 * fuzzyAvg
}

function scoreFieldMatch(queryTokens: string[], queryNorm: string, candidateText: string): number {
  const candNorm = normalizeKey(candidateText)
  if (!candNorm) return 0
  const candTokens = tokenize(candidateText)
  const overlap = tokenOverlapScore(queryTokens, candTokens)
  const lev = levSimilarity(queryNorm, candNorm)
  return 0.55 * overlap + 0.45 * lev
}

function suggestParts(query: string, parts: PartManifestEntry[], limit = 4): string[] {
  if (parts.length === 0 || limit <= 0) return []

  const queryTokens = tokenize(query)
  const queryNorm = queryTokens.join(' ')
  if (!queryNorm) {
    const out: string[] = []
    for (const part of parts) {
      if (!out.includes(part.displayName)) {
        out.push(part.displayName)
        if (out.length >= limit) break
      }
    }
    return out
  }

  const ranked = parts.map((part, index) => {
    let bestScore = scoreFieldMatch(queryTokens, queryNorm, part.displayName)
    const secondaryFields = [part.id, part.group, ...part.synonyms]
    for (const field of secondaryFields) {
      const score = scoreFieldMatch(queryTokens, queryNorm, field) * 0.95
      if (score > bestScore) bestScore = score
    }
    return { part, index, score: bestScore }
  })

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.index - b.index
  })

  const suggestions: string[] = []
  for (const item of ranked) {
    if (!suggestions.includes(item.part.displayName)) {
      suggestions.push(item.part.displayName)
      if (suggestions.length >= limit) break
    }
  }
  return suggestions
}

function dedupeParts(parts: PartManifestEntry[]): PartManifestEntry[] {
  const seen = new Set<string>()
  const out: PartManifestEntry[] = []
  for (const part of parts) {
    if (!seen.has(part.id)) {
      seen.add(part.id)
      out.push(part)
    }
  }
  return out
}

function partTextFields(part: PartManifestEntry): string[] {
  return [part.id, part.displayName, ...part.synonyms]
}

function findMatchingParts(query: string, parts: PartManifestEntry[]): PartManifestEntry[] {
  const trimmed = query.trim()
  if (!trimmed || parts.length === 0) return []

  const lower = trimmed.toLowerCase()

  // 1. Exact ID (case-insensitive; prefer exact-case matches if present)
  const exactIdMatches = parts.filter((p) => p.id.toLowerCase() === lower)
  if (exactIdMatches.length > 0) {
    const strictCase = exactIdMatches.filter((p) => p.id === trimmed)
    return strictCase.length > 0 ? strictCase : exactIdMatches
  }

  // 2. Exact displayName (case-insensitive)
  const exactDisplayMatches = parts.filter((p) => p.displayName.trim().toLowerCase() === lower)
  if (exactDisplayMatches.length > 0) return exactDisplayMatches

  // 3. Exact synonym (case-insensitive)
  const exactSynonymMatches = parts.filter((p) =>
    p.synonyms.some((syn) => syn.trim().toLowerCase() === lower)
  )
  if (exactSynonymMatches.length > 0) return exactSynonymMatches

  const norm = normalizeText(trimmed)
  const queryTokens = tokenize(trimmed)
  if (queryTokens.length === 0 || norm.length === 0) return []

  const normKey = queryTokens.join(' ')
  const compactQuery = compactKey(trimmed)
  const sortedQuery = sortedTokenKey(queryTokens)

  // 4. Exact normalized / singularized / token-reordered / compact match
  const normalizedMatches = parts.filter((part) =>
    partTextFields(part).some((field) => {
      const tokens = tokenize(field)
      if (tokens.length === 0) return false
      const key = tokens.join(' ')
      if (key === normKey) return true
      if (compactQuery.length > 0 && compactKey(field) === compactQuery) return true
      return queryTokens.length > 1 && sortedTokenKey(tokens) === sortedQuery
    })
  )
  if (normalizedMatches.length > 0) return normalizedMatches

  // 5. Exact group match (case-insensitive, normalized, or compact)
  const groupMatches = parts.filter((part) => {
    const groupLower = part.group.trim().toLowerCase()
    if (!groupLower) return false
    if (groupLower === lower) return true
    if (normalizeKey(part.group) === normKey) return true
    return compactQuery.length > 0 && compactKey(part.group) === compactQuery
  })
  if (groupMatches.length > 0) return groupMatches

  // 6. Token-subset match (all singularized query tokens appear in a field)
  const tokenSubsetMatches = parts.filter((part) =>
    partTextFields(part).some((field) => {
      const fieldTokens = new Set(tokenize(field))
      return queryTokens.every((qt) => fieldTokens.has(qt))
    })
  )
  if (tokenSubsetMatches.length > 0) return tokenSubsetMatches

  // 7. Substring match (guarded against single-character noise)
  if (norm.length >= 2) {
    const substringMatches = parts.filter((part) =>
      partTextFields(part).some((field) => {
        const fieldNorm = normalizeText(field)
        const fieldKey = normalizeKey(field)
        return (
          fieldNorm.includes(norm) ||
          fieldKey.includes(normKey) ||
          (compactQuery.length >= 2 && compactKey(field).includes(compactQuery))
        )
      })
    )
    if (substringMatches.length > 0) return substringMatches
  }

  return []
}

function formatPartList(parts: PartManifestEntry[]): string {
  return parts.map((p) => p.displayName).join(', ')
}

/**
 * Deterministic CAD scene command executor grounded in a PartManifest.
 * Resolves part/group references, enforces geometric/parameter bounds, computes
 * exact AABB measurements in millimeters, and emits typed copilot bus events.
 */
export class CopilotCommandExecutor {
  private manifest: PartManifest
  private readonly adapter: CopilotSceneAdapter
  private readonly events?: CopilotEventBus
  private lastHighlightedPartId: string | null

  constructor(manifest: PartManifest, adapter: CopilotSceneAdapter, events?: CopilotEventBus) {
    this.manifest = manifest
    this.adapter = adapter
    this.events = events
    this.lastHighlightedPartId = adapter.getState().highlightedPartId ?? null
  }

  /** Updates the active PartManifest when switching CAD models. */
  setManifest(manifest: PartManifest): void {
    this.manifest = manifest
    this.lastHighlightedPartId = this.adapter.getState().highlightedPartId ?? null
  }

  /** Returns the currently active PartManifest. */
  getManifest(): PartManifest {
    return this.manifest
  }

  /** Resolves a query that must identify a single CAD part. */
  resolvePart(query: string): PartResolution {
    const trimmed = query.trim()
    if (!trimmed) {
      return {
        status: 'not_found',
        query: '',
        suggestions: suggestParts('', this.manifest.parts),
      }
    }

    const matches = findMatchingParts(trimmed, this.manifest.parts)
    if (matches.length === 0) {
      return {
        status: 'not_found',
        query: trimmed,
        suggestions: suggestParts(trimmed, this.manifest.parts),
      }
    }
    if (matches.length === 1) {
      return { status: 'matched', part: matches[0] }
    }
    return {
      status: 'ambiguous',
      query: trimmed,
      matches,
      suggestions: matches.map((m) => m.displayName),
    }
  }

  /** Resolves one or more part/group queries into deduplicated manifest entries. */
  resolveParts(queries: string | string[]): PartsResolution {
    const list = typeof queries === 'string' ? [queries] : queries
    if (list.length === 0) {
      return {
        status: 'not_found',
        query: '',
        suggestions: suggestParts('', this.manifest.parts),
      }
    }

    const collected: PartManifestEntry[] = []
    for (const rawQuery of list) {
      const trimmed = rawQuery.trim()
      if (!trimmed) {
        return {
          status: 'not_found',
          query: '',
          suggestions: suggestParts('', this.manifest.parts),
        }
      }
      const matches = findMatchingParts(trimmed, this.manifest.parts)
      if (matches.length === 0) {
        return {
          status: 'not_found',
          query: trimmed,
          suggestions: suggestParts(trimmed, this.manifest.parts),
        }
      }
      collected.push(...matches)
    }

    return { status: 'matched', parts: dedupeParts(collected) }
  }

  explode(factor: number, parts?: string | string[]): CommandResult<{ factor: number; partIds?: string[] }> {
    const args: Record<string, unknown> = { factor }
    if (parts !== undefined) args.parts = parts

    if (typeof factor !== 'number' || !Number.isFinite(factor)) {
      return this.emit('explode', args, {
        ok: false,
        command: 'explode',
        error: 'Invalid explode factor: expected a finite number in [0, 1].',
      })
    }

    const clamped = clamp(factor, 0, 1)
    const pct = Math.round(clamped * 100)
    const targetParts =
      typeof parts === 'string'
        ? parts.trim().length > 0
          ? parts
          : undefined
        : Array.isArray(parts) && parts.length > 0
          ? parts
          : undefined

    if (targetParts === undefined) {
      this.adapter.explode(clamped)
      return this.emit('explode', args, {
        ok: true,
        command: 'explode',
        result: { factor: clamped },
        caption: `explode: ${pct}%`,
      })
    }

    const resolved = this.resolveParts(targetParts)
    if (resolved.status === 'not_found') {
      return this.emit('explode', args, {
        ok: false,
        command: 'explode',
        error: `Unknown part "${resolved.query}"`,
        suggestions: resolved.suggestions,
      })
    }

    const partIds = resolved.parts.map((p) => p.id)
    this.adapter.explode(clamped, partIds)
    return this.emit('explode', args, {
      ok: true,
      command: 'explode',
      result: { factor: clamped, partIds },
      caption: `explode: ${pct}% (${formatPartList(resolved.parts)})`,
    })
  }

  isolate(parts: string | string[]): CommandResult<{ partIds: string[]; parts: string[] }> {
    return this.applyPartsCommand('isolate', parts, (partIds) => this.adapter.isolate(partIds))
  }

  show(parts: string | string[]): CommandResult<{ partIds: string[]; parts: string[] }> {
    return this.applyPartsCommand('show', parts, (partIds) => this.adapter.show(partIds))
  }

  hide(parts: string | string[]): CommandResult<{ partIds: string[]; parts: string[] }> {
    return this.applyPartsCommand('hide', parts, (partIds) => this.adapter.hide(partIds))
  }

  private applyPartsCommand(
    command: 'isolate' | 'show' | 'hide',
    parts: string | string[],
    apply: (partIds: string[]) => void
  ): CommandResult<{ partIds: string[]; parts: string[] }> {
    const args: Record<string, unknown> = { parts }
    const resolved = this.resolveParts(parts)
    if (resolved.status === 'not_found') {
      return this.emit(command, args, {
        ok: false,
        command,
        error: `Unknown part "${resolved.query}"`,
        suggestions: resolved.suggestions,
      })
    }

    const partIds = resolved.parts.map((p) => p.id)
    const names = resolved.parts.map((p) => p.displayName)
    apply(partIds)
    return this.emit(command, args, {
      ok: true,
      command,
      result: { partIds, parts: names },
      caption: `${command}: ${names.join(', ')}`,
    })
  }

  highlight(part: string | null): CommandResult<{ partId: string | null; displayName: string | null }> {
    const args: Record<string, unknown> = { part }
    if (part === null) {
      this.adapter.highlight(null)
      this.syncHighlight(null)
      return this.emit('highlight', args, {
        ok: true,
        command: 'highlight',
        result: { partId: null, displayName: null },
        caption: 'highlight: none',
      })
    }

    const resolved = this.resolveSingular('highlight', part)
    if (!resolved.ok) {
      return this.emit('highlight', args, resolved.errorResult)
    }

    this.adapter.highlight(resolved.part.id)
    this.syncHighlight(resolved.part.id)
    return this.emit('highlight', args, {
      ok: true,
      command: 'highlight',
      result: { partId: resolved.part.id, displayName: resolved.part.displayName },
      caption: `highlight: ${resolved.part.displayName}`,
    })
  }

  focus(part: string): CommandResult<{ partId: string; displayName: string }> {
    const args: Record<string, unknown> = { part }
    const resolved = this.resolveSingular('focus', part)
    if (!resolved.ok) {
      return this.emit('focus', args, resolved.errorResult)
    }

    this.adapter.focus(resolved.part.id)
    this.syncHighlightFromState()
    return this.emit('focus', args, {
      ok: true,
      command: 'focus',
      result: { partId: resolved.part.id, displayName: resolved.part.displayName },
      caption: `focus: ${resolved.part.displayName}`,
    })
  }

  section(axis: SectionAxis, offset: number): CommandResult<{ axis: SectionAxis; offset: number }> {
    const args: Record<string, unknown> = { axis, offset }
    if (!VALID_AXES.has(axis)) {
      return this.emit('section', args, {
        ok: false,
        command: 'section',
        error: `Invalid section axis "${String(axis)}". Expected 'x', 'y', or 'z'.`,
        suggestions: ['x', 'y', 'z'],
      })
    }

    if (typeof offset !== 'number' || !Number.isFinite(offset)) {
      return this.emit('section', args, {
        ok: false,
        command: 'section',
        error: 'Invalid section offset: expected a finite number in [-1, 1].',
      })
    }

    const clamped = clamp(offset, -1, 1)
    this.adapter.section(axis, clamped)
    return this.emit('section', args, {
      ok: true,
      command: 'section',
      result: { axis, offset: clamped },
      caption: `section: ${axis.toUpperCase()} @ ${Number(clamped.toFixed(2))}`,
    })
  }

  reset(): CommandResult<{ state: CopilotViewState }> {
    this.adapter.reset()
    const state = this.adapter.getState()
    this.syncHighlight(state.highlightedPartId ?? null)
    return this.emit('reset', {}, {
      ok: true,
      command: 'reset',
      result: { state },
      caption: 'reset: full assembly',
    })
  }

  select(part: string | null): CommandResult<{ partId: string | null; displayName: string | null }> {
    const args: Record<string, unknown> = { part }
    if (part === null) {
      this.adapter.select(null)
      this.syncHighlightFromState()
      return this.emit('select', args, {
        ok: true,
        command: 'select',
        result: { partId: null, displayName: null },
        caption: 'select: none',
      })
    }

    const resolved = this.resolveSingular('select', part)
    if (!resolved.ok) {
      return this.emit('select', args, resolved.errorResult)
    }

    this.adapter.select(resolved.part.id)
    this.syncHighlightFromState()
    return this.emit('select', args, {
      ok: true,
      command: 'select',
      result: { partId: resolved.part.id, displayName: resolved.part.displayName },
      caption: `select: ${resolved.part.displayName}`,
    })
  }

  count(groupOrQuery?: string): CommandResult<CountCommandResult> {
    const trimmed = groupOrQuery?.trim() ?? ''
    const args: Record<string, unknown> = trimmed ? { groupOrQuery: trimmed } : {}

    if (!trimmed) {
      const partIds = this.manifest.parts.map((p) => p.id)
      const parts = this.manifest.parts.map((p) => p.displayName)
      return this.emit('count', args, {
        ok: true,
        command: 'count',
        result: {
          query: null,
          count: parts.length,
          partIds,
          parts,
        },
        caption: `count: ${parts.length} parts`,
      })
    }

    const resolved = this.resolveParts(trimmed)
    if (resolved.status === 'not_found') {
      return this.emit('count', args, {
        ok: false,
        command: 'count',
        error: `Unknown part "${resolved.query}"`,
        suggestions: resolved.suggestions,
        result: {
          query: resolved.query,
          count: 0,
          partIds: [],
          parts: [],
        },
      })
    }

    const partIds = resolved.parts.map((p) => p.id)
    const parts = resolved.parts.map((p) => p.displayName)
    return this.emit('count', args, {
      ok: true,
      command: 'count',
      result: {
        query: trimmed,
        count: parts.length,
        partIds,
        parts,
      },
      caption: `count: ${parts.length} (${trimmed})`,
    })
  }

  measure(partA: string, partB: string): CommandResult<MeasureCommandResult> {
    const args: Record<string, unknown> = { partA, partB }
    const resA = this.resolveSingular('measure', partA)
    if (!resA.ok) {
      return this.emit('measure', args, resA.errorResult)
    }

    const resB = this.resolveSingular('measure', partB)
    if (!resB.ok) {
      return this.emit('measure', args, resB.errorResult)
    }

    const boundsA = this.adapter.getPartBoundsMm(resA.part.id)
    if (!boundsA) {
      return this.emit('measure', args, {
        ok: false,
        command: 'measure',
        error: `Bounds unavailable for "${resA.part.displayName}"`,
      })
    }

    const boundsB = this.adapter.getPartBoundsMm(resB.part.id)
    if (!boundsB) {
      return this.emit('measure', args, {
        ok: false,
        command: 'measure',
        error: `Bounds unavailable for "${resB.part.displayName}"`,
      })
    }

    const measurement = computeMeasurement(resA.part, boundsA, resB.part, boundsB)
    return this.emit('measure', args, {
      ok: true,
      command: 'measure',
      result: measurement,
      caption: `measure: ${resA.part.displayName} ↔ ${resB.part.displayName} (${measurement.centerDistanceMm.toFixed(1)} mm)`,
    })
  }

  getState(): CommandResult<CopilotViewState> {
    const state = this.adapter.getState()
    return this.emit('get_state', {}, {
      ok: true,
      command: 'get_state',
      result: state,
      caption: `state: ${state.modelTitle} (${state.visiblePartIds.length}/${state.partCount} visible)`,
    })
  }

  private resolveSingular(
    command: string,
    query: string
  ): { ok: true; part: PartManifestEntry } | { ok: false; errorResult: CommandResult<never> } {
    const resolution = this.resolvePart(query)
    if (resolution.status === 'matched') {
      return { ok: true, part: resolution.part }
    }
    if (resolution.status === 'ambiguous') {
      return {
        ok: false,
        errorResult: {
          ok: false,
          command,
          error: `Multiple parts match "${resolution.query}"`,
          suggestions: resolution.suggestions,
        },
      }
    }
    return {
      ok: false,
      errorResult: {
        ok: false,
        command,
        error: `Unknown part "${resolution.query}"`,
        suggestions: resolution.suggestions,
      },
    }
  }

  private syncHighlight(authoritativePartId: string | null): void {
    if (authoritativePartId !== this.lastHighlightedPartId) {
      this.lastHighlightedPartId = authoritativePartId
      this.events?.emit('partHighlighted', { partId: authoritativePartId })
    }
  }

  private syncHighlightFromState(): void {
    const current = this.adapter.getState().highlightedPartId ?? null
    this.syncHighlight(current)
  }

  private emit<T>(
    command: string,
    args: Record<string, unknown>,
    result: CommandResult<T>
  ): CommandResult<T> {
    this.events?.emit('commandExecuted', { command, args, result })
    return result
  }
}

function computeMeasurement(
  entryA: PartManifestEntry,
  boundsA: PartBoundsMm,
  entryB: PartManifestEntry,
  boundsB: PartBoundsMm
): MeasureCommandResult {
  const dx = boundsB.centerMm[0] - boundsA.centerMm[0]
  const dy = boundsB.centerMm[1] - boundsA.centerMm[1]
  const dz = boundsB.centerMm[2] - boundsA.centerMm[2]

  const gapX = Math.max(0, boundsB.minMm[0] - boundsA.maxMm[0], boundsA.minMm[0] - boundsB.maxMm[0])
  const gapY = Math.max(0, boundsB.minMm[1] - boundsA.maxMm[1], boundsA.minMm[1] - boundsB.maxMm[1])
  const gapZ = Math.max(0, boundsB.minMm[2] - boundsA.maxMm[2], boundsA.minMm[2] - boundsB.maxMm[2])

  return {
    units: 'mm',
    partA: {
      partId: entryA.id,
      displayName: entryA.displayName,
      centerMm: roundVec3(boundsA.centerMm),
      sizeMm: roundVec3(boundsA.sizeMm),
    },
    partB: {
      partId: entryB.id,
      displayName: entryB.displayName,
      centerMm: roundVec3(boundsB.centerMm),
      sizeMm: roundVec3(boundsB.sizeMm),
    },
    centerDistanceMm: roundTenth(Math.hypot(dx, dy, dz)),
    surfaceClearanceMm: roundTenth(Math.hypot(gapX, gapY, gapZ)),
    deltaMm: [roundTenth(dx), roundTenth(dy), roundTenth(dz)],
  }
}

export const COPILOT_LIVE_TOOLS: FunctionDeclaration[] = [
  {
    name: 'explode',
    description:
      'Explode or reassemble the 3D CAD assembly (or specific parts/groups) along radial/assembly axes.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        factor: {
          type: Type.NUMBER,
          description: 'Explosion factor in [0, 1], where 0 is assembled and 1 is maximum spread.',
        },
        parts: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Optional list of part names, IDs, or group names to explode.',
        },
      },
      required: ['factor'],
    },
  },
  {
    name: 'isolate',
    description: 'Show only the specified parts or group and hide all other parts in the 3D scene.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        parts: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Part names, IDs, synonyms, or group names (e.g. "gears", "pistons").',
        },
      },
      required: ['parts'],
    },
  },
  {
    name: 'show',
    description: 'Make one or more hidden parts or groups visible again without resetting others.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        parts: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Part names, IDs, synonyms, or group names to reveal.',
        },
      },
      required: ['parts'],
    },
  },
  {
    name: 'hide',
    description: 'Hide one or more parts or groups so underlying internal components can be inspected.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        parts: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Part names, IDs, synonyms, or group names to conceal.',
        },
      },
      required: ['parts'],
    },
  },
  {
    name: 'highlight',
    description: 'Highlight a single specific part in the 3D viewport, or pass null to clear highlight.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        part: {
          type: Type.STRING,
          nullable: true,
          description: 'Single part name, ID, or synonym to highlight, or null to clear.',
        },
      },
    },
  },
  {
    name: 'focus',
    description: 'Smoothly frame and focus the camera on a single part.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        part: {
          type: Type.STRING,
          description: 'Single part name, ID, or synonym to focus the camera on.',
        },
      },
      required: ['part'],
    },
  },
  {
    name: 'section',
    description: 'Activate a cross-section cut plane along x, y, or z at a normalized offset in [-1, 1].',
    parameters: {
      type: Type.OBJECT,
      properties: {
        axis: {
          type: Type.STRING,
          enum: ['x', 'y', 'z'],
          description: 'Cutting plane normal axis: x, y, or z.',
        },
        offset: {
          type: Type.NUMBER,
          description: 'Normalized slice position clamped to [-1, 1] (0 is center).',
        },
      },
      required: ['axis', 'offset'],
    },
  },
  {
    name: 'reset',
    description: 'Reset explode, section plane, visibility, highlights, and camera to the default view.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'select',
    description: 'Select a single part in the 3D scene and inspector, or pass null to clear selection.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        part: {
          type: Type.STRING,
          nullable: true,
          description: 'Single part name, ID, or synonym to select, or null to deselect.',
        },
      },
    },
  },
  {
    name: 'count',
    description:
      'Return the exact count and display names of assembly parts from the manifest (optionally filtered by group or query).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        groupOrQuery: {
          type: Type.STRING,
          description: 'Optional group name (e.g. "gears", "valvetrain") or part query; omit for total count.',
        },
      },
    },
  },
  {
    name: 'measure',
    description:
      'Measure exact millimeter center distance, AABB surface clearance, delta vector, and bounding sizes between two parts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        partA: {
          type: Type.STRING,
          description: 'First part name, ID, or synonym.',
        },
        partB: {
          type: Type.STRING,
          description: 'Second part name, ID, or synonym.',
        },
      },
      required: ['partA', 'partB'],
    },
  },
  {
    name: 'get_state',
    description: 'Read current 3D viewer state (visibility, explode, section plane, selection, part count).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
]

function normalizePartsArg(raw: unknown): string | string[] {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string')
  }
  return ''
}

function normalizeNullablePartArg(raw: unknown): { valid: true; value: string | null } | { valid: false } {
  if (raw === null || raw === undefined) return { valid: true, value: null }
  if (typeof raw === 'string') return { valid: true, value: raw }
  return { valid: false }
}

/**
 * Dispatches a Gemini/live tool call payload to a CopilotCommandExecutor instance.
 */
export function executeCopilotToolCall(
  executor: CopilotCommandExecutor,
  name: string,
  args: Record<string, unknown>
): CommandResult {
  const safeArgs = args && typeof args === 'object' ? args : {}

  switch (name) {
    case 'explode': {
      const factor = typeof safeArgs.factor === 'number' ? safeArgs.factor : Number.NaN
      const rawParts = safeArgs.parts ?? safeArgs.part
      const parts = rawParts === undefined || rawParts === null ? undefined : normalizePartsArg(rawParts)
      return executor.explode(factor, parts)
    }
    case 'isolate':
      return executor.isolate(normalizePartsArg(safeArgs.parts ?? safeArgs.part))
    case 'show':
      return executor.show(normalizePartsArg(safeArgs.parts ?? safeArgs.part))
    case 'hide':
      return executor.hide(normalizePartsArg(safeArgs.parts ?? safeArgs.part))
    case 'highlight': {
      const parsed = normalizeNullablePartArg(safeArgs.part)
      if (!parsed.valid) {
        return {
          ok: false,
          command: 'highlight',
          error: 'Invalid "part" argument: expected a string or null.',
        }
      }
      return executor.highlight(parsed.value)
    }
    case 'focus':
      return executor.focus(typeof safeArgs.part === 'string' ? safeArgs.part : '')
    case 'section': {
      const axis = (typeof safeArgs.axis === 'string' ? safeArgs.axis : '') as SectionAxis
      const offset = typeof safeArgs.offset === 'number' ? safeArgs.offset : Number.NaN
      return executor.section(axis, offset)
    }
    case 'reset':
      return executor.reset()
    case 'select': {
      const parsed = normalizeNullablePartArg(safeArgs.part)
      if (!parsed.valid) {
        return {
          ok: false,
          command: 'select',
          error: 'Invalid "part" argument: expected a string or null.',
        }
      }
      return executor.select(parsed.value)
    }
    case 'count': {
      const rawQuery = safeArgs.groupOrQuery ?? safeArgs.query ?? safeArgs.group
      return executor.count(typeof rawQuery === 'string' ? rawQuery : undefined)
    }
    case 'measure': {
      const partA = safeArgs.partA ?? safeArgs.part_a
      const partB = safeArgs.partB ?? safeArgs.part_b
      return executor.measure(
        typeof partA === 'string' ? partA : '',
        typeof partB === 'string' ? partB : ''
      )
    }
    case 'get_state':
    case 'getState':
      return executor.getState()
    default:
      return {
        ok: false,
        command: name,
        error: `Unknown copilot command "${name}"`,
        suggestions: COPILOT_LIVE_TOOLS.map((tool) => tool.name).filter(
          (toolName): toolName is string => Boolean(toolName)
        ),
      }
  }
}
