import { executeCopilotToolCall, type CopilotCommandExecutor } from './commands'
import type { CopilotEventBus } from './events'
import type {
  CommandResult,
  PartManifest,
  SectionAxis,
  TourCommandCall,
  TourScript,
  TourStep,
} from './types'

export const TOUR_ALLOWED_COMMANDS = new Set<string>([
  'explode',
  'isolate',
  'show',
  'hide',
  'highlight',
  'focus',
  'section',
  'reset',
  'select',
])

export const TOUR_INTERRUPT_PROMPT = 'Shall I carry on?'

const VALID_SECTION_AXES = new Set<SectionAxis>(['x', 'y', 'z'])

export type TourStatus = 'idle' | 'playing' | 'paused' | 'interrupted' | 'completed'

export interface TourPlayerState {
  modelId: string
  title: string
  status: TourStatus
  stepIndex: number
  totalSteps: number
  currentStep: TourStep | null
  interruptedStepIndex: number | null
  prompt: string | null
  lastCommandResults: CommandResult[]
}

export interface TourPlayerOptions {
  script: TourScript
  executor: CopilotCommandExecutor
  events?: CopilotEventBus
  speak?: (text: string, onEnd?: () => void) => void
  stopSpeech?: () => void
  autoAdvance?: boolean
  now?: () => number
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireNonEmptyString(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Invalid tour script: ${fieldPath} must be a non-empty string.`)
  }
  return value.trim()
}

function assertManifestPartId(
  partId: string,
  fieldPath: string,
  manifestPartIds: Set<string> | null
): void {
  if (manifestPartIds && !manifestPartIds.has(partId)) {
    throw new Error(`Invalid tour script: ${fieldPath} references unknown part id "${partId}".`)
  }
}

function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(cloneJsonValue)
  }
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      out[key] = cloneJsonValue(item)
    }
    return out
  }
  return value
}

function cloneCommandArgs(args: Record<string, unknown>): Record<string, unknown> {
  return cloneJsonValue(args) as Record<string, unknown>
}

function cloneTourStep(step: TourStep): TourStep {
  return {
    id: step.id,
    title: step.title,
    say: step.say,
    ...(step.partId !== undefined ? { partId: step.partId } : {}),
    commands: step.commands.map((cmd) => ({
      name: cmd.name,
      args: cloneCommandArgs(cmd.args),
    })),
  }
}

function validatePartsReference(
  rawParts: unknown,
  fieldPath: string,
  manifestPartIds: Set<string> | null
): string | string[] {
  if (typeof rawParts === 'string') {
    const partId = requireNonEmptyString(rawParts, fieldPath)
    assertManifestPartId(partId, fieldPath, manifestPartIds)
    return partId
  }

  if (Array.isArray(rawParts) && rawParts.length > 0) {
    return rawParts.map((item, idx) => {
      const partId = requireNonEmptyString(item, `${fieldPath}[${idx}]`)
      assertManifestPartId(partId, `${fieldPath}[${idx}]`, manifestPartIds)
      return partId
    })
  }

  throw new Error(
    `Invalid tour script: ${fieldPath} must be a non-empty string or non-empty array of strings.`
  )
}

function validateNullablePartArg(
  rawPart: unknown,
  fieldPath: string,
  manifestPartIds: Set<string> | null
): string | null | undefined {
  if (rawPart === undefined || rawPart === null) {
    return rawPart
  }
  const partId = requireNonEmptyString(rawPart, fieldPath)
  assertManifestPartId(partId, fieldPath, manifestPartIds)
  return partId
}

function validateTourCommandCall(
  cmdRaw: unknown,
  fieldPath: string,
  manifestPartIds: Set<string> | null
): TourCommandCall {
  if (!isPlainRecord(cmdRaw)) {
    throw new Error(`Invalid tour script: ${fieldPath} must be an object.`)
  }

  const name = requireNonEmptyString(cmdRaw.name, `${fieldPath}.name`)
  if (!TOUR_ALLOWED_COMMANDS.has(name)) {
    throw new Error(`Invalid tour script: ${fieldPath}.name "${name}" is not an allowed command.`)
  }

  if (!isPlainRecord(cmdRaw.args)) {
    throw new Error(`Invalid tour script: ${fieldPath}.args must be an object.`)
  }

  const args = cloneCommandArgs(cmdRaw.args)

  switch (name) {
    case 'reset':
      break
    case 'explode': {
      const factor = args.factor
      if (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 0 || factor > 1) {
        throw new Error(
          `Invalid tour script: ${fieldPath}.args.factor must be a finite number in [0, 1].`
        )
      }
      if (args.parts !== undefined && args.parts !== null) {
        args.parts = validatePartsReference(args.parts, `${fieldPath}.args.parts`, manifestPartIds)
      }
      if (args.part !== undefined && args.part !== null) {
        args.part = validatePartsReference(args.part, `${fieldPath}.args.part`, manifestPartIds)
      }
      break
    }
    case 'isolate':
    case 'show':
    case 'hide': {
      if (args.parts !== undefined) {
        args.parts = validatePartsReference(args.parts, `${fieldPath}.args.parts`, manifestPartIds)
      } else {
        args.part = validatePartsReference(args.part, `${fieldPath}.args.part`, manifestPartIds)
      }
      break
    }
    case 'highlight':
    case 'select': {
      if ('part' in args) {
        args.part = validateNullablePartArg(args.part, `${fieldPath}.args.part`, manifestPartIds)
      }
      break
    }
    case 'focus': {
      const partId = requireNonEmptyString(args.part, `${fieldPath}.args.part`)
      assertManifestPartId(partId, `${fieldPath}.args.part`, manifestPartIds)
      args.part = partId
      break
    }
    case 'section': {
      const axis = args.axis
      if (typeof axis !== 'string' || !VALID_SECTION_AXES.has(axis as SectionAxis)) {
        throw new Error(
          `Invalid tour script: ${fieldPath}.args.axis must be "x", "y", or "z".`
        )
      }
      const offset = args.offset
      if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < -1 || offset > 1) {
        throw new Error(
          `Invalid tour script: ${fieldPath}.args.offset must be a finite number in [-1, 1].`
        )
      }
      break
    }
  }

  return { name, args }
}

/**
 * Validates and normalizes an untrusted JSON payload against the `TourScript` contract.
 * Enforces unique step IDs, allowed deterministic CAD commands, argument shapes,
 * and exact part ID membership when a `PartManifest` is provided.
 */
export function validateTourScript(raw: unknown, manifest?: PartManifest | null): TourScript {
  if (!isPlainRecord(raw)) {
    throw new Error('Invalid tour script: root value must be an object.')
  }

  const modelId = requireNonEmptyString(raw.modelId, 'modelId')
  const title = requireNonEmptyString(raw.title, 'title')

  if (raw.version !== 1) {
    throw new Error(`Invalid tour script: version must be 1 (received ${String(raw.version)}).`)
  }

  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    throw new Error('Invalid tour script: steps must be a non-empty array.')
  }

  const manifestPartIds = manifest ? new Set(manifest.parts.map((part) => part.id)) : null
  const seenStepIds = new Set<string>()
  const steps: TourStep[] = []

  for (let i = 0; i < raw.steps.length; i += 1) {
    const stepRaw = raw.steps[i]
    const prefix = `steps[${i}]`
    if (!isPlainRecord(stepRaw)) {
      throw new Error(`Invalid tour script: ${prefix} must be an object.`)
    }

    const id = requireNonEmptyString(stepRaw.id, `${prefix}.id`)
    if (seenStepIds.has(id)) {
      throw new Error(`Invalid tour script: duplicate step id "${id}".`)
    }
    seenStepIds.add(id)

    const stepTitle = requireNonEmptyString(stepRaw.title, `${prefix}.title`)
    const say = requireNonEmptyString(stepRaw.say, `${prefix}.say`)

    let partId: string | undefined
    if (stepRaw.partId !== undefined) {
      partId = requireNonEmptyString(stepRaw.partId, `${prefix}.partId`)
      assertManifestPartId(partId, `${prefix}.partId`, manifestPartIds)
    }

    if (!Array.isArray(stepRaw.commands)) {
      throw new Error(`Invalid tour script: ${prefix}.commands must be an array.`)
    }

    const commands = stepRaw.commands.map((cmdRaw, cmdIdx) =>
      validateTourCommandCall(cmdRaw, `${prefix}.commands[${cmdIdx}]`, manifestPartIds)
    )

    steps.push({
      id,
      title: stepTitle,
      say,
      ...(partId !== undefined ? { partId } : {}),
      commands,
    })
  }

  return {
    modelId,
    title,
    version: 1,
    steps,
  }
}

/**
 * Fetches `/models/${modelId}.tour.json` and validates it against the tour schema
 * (and optional `PartManifest`). Returns `null` on missing tours, network errors,
 * or invalid payloads without throwing.
 */
export async function loadTourScript(
  modelId: string,
  fetcher?: typeof fetch,
  manifest?: PartManifest | null
): Promise<TourScript | null> {
  if (typeof modelId !== 'string') return null
  const trimmed = modelId.trim()
  if (!trimmed || /[/\\?#]/.test(trimmed) || trimmed.includes('..')) {
    return null
  }

  const fetchImpl = fetcher ?? globalThis.fetch
  if (typeof fetchImpl !== 'function') return null

  try {
    const response = await fetchImpl(`/models/${encodeURIComponent(trimmed)}.tour.json`)
    if (!response.ok) return null
    const json: unknown = await response.json()
    return validateTourScript(json, manifest)
  } catch {
    return null
  }
}

/**
 * Stateful guided tour player that executes scripted CAD viewport commands,
 * emits typed `tourStep` and `narration` bus events, and supports synchronous
 * speech barge-in (`interrupt`) and seamless continuation (`resume`).
 */
export class TourPlayer {
  private readonly script: TourScript
  private readonly executor: CopilotCommandExecutor
  private readonly events?: CopilotEventBus
  private readonly speak?: (text: string, onEnd?: () => void) => void
  private readonly stopSpeech?: () => void
  private readonly autoAdvance: boolean
  private readonly now: () => number
  private readonly listeners = new Set<(state: TourPlayerState) => void>()

  private status: TourStatus = 'idle'
  private stepIndex = -1
  private interruptedStepIndex: number | null = null
  private prompt: string | null = null
  private lastCommandResults: CommandResult[] = []
  private speechToken = 0
  private isSpeaking = false

  constructor(options: TourPlayerOptions) {
    this.script = validateTourScript(options.script)
    this.executor = options.executor
    this.events = options.events
    this.speak = options.speak
    this.stopSpeech = options.stopSpeech
    this.autoAdvance = options.autoAdvance ?? false
    this.now = options.now ?? (() => Date.now())
  }

  /** Starts the guided tour at `startIndex` (defaults to step 0). */
  start(startIndex = 0): TourPlayerState {
    return this.goTo(startIndex)
  }

  /** Jumps directly to `index`, executes its CAD commands, emits events, and speaks narration. */
  goTo(index: number): TourPlayerState {
    if (!Number.isInteger(index) || index < 0 || index >= this.script.steps.length) {
      throw new RangeError(
        `Tour step index ${String(index)} out of bounds [0, ${this.script.steps.length - 1}].`
      )
    }

    if (this.isSpeaking) {
      this.cancelSpeech()
    }

    const step = this.script.steps[index]
    const results = this.runStepCommands(step)

    this.status = 'playing'
    this.stepIndex = index
    this.interruptedStepIndex = null
    this.prompt = null
    this.lastCommandResults = results

    this.notifyListeners()
    this.events?.emit('tourStep', { index, step: cloneTourStep(step) })
    this.emitNarration(step)
    this.beginSpeech(step.say)

    return this.getState()
  }

  /** Advances to the next tour step, or transitions to `'completed'` after the final step. */
  next(): TourPlayerState {
    if (this.status === 'idle') {
      return this.start(0)
    }
    if (this.status === 'completed') {
      return this.getState()
    }

    if (this.stepIndex + 1 >= this.script.steps.length) {
      this.cancelSpeech()
      this.status = 'completed'
      this.interruptedStepIndex = null
      this.prompt = null
      this.notifyListeners()
      return this.getState()
    }

    return this.goTo(this.stepIndex + 1)
  }

  /** Moves back one step (clamping at step 0), or returns to the final step from `'completed'`. */
  back(): TourPlayerState {
    if (this.status === 'idle') {
      return this.getState()
    }
    if (this.status === 'completed') {
      return this.goTo(this.script.steps.length - 1)
    }

    return this.goTo(Math.max(0, this.stepIndex - 1))
  }

  /** Pauses tour playback and stops speech immediately. */
  pause(): TourPlayerState {
    this.cancelSpeech()
    if (this.status === 'playing') {
      this.status = 'paused'
      this.prompt = null
      this.notifyListeners()
    }
    return this.getState()
  }

  /**
   * Stops speech synchronously for user barge-in, preserves the interrupted step index,
   * and sets the continuation prompt `"Shall I carry on?"`.
   */
  interrupt(): TourPlayerState {
    this.cancelSpeech()
    if (this.status === 'idle' || this.status === 'completed' || this.stepIndex < 0) {
      return this.getState()
    }

    this.status = 'interrupted'
    this.interruptedStepIndex = this.stepIndex
    this.prompt = TOUR_INTERRUPT_PROMPT
    this.notifyListeners()
    return this.getState()
  }

  /** Resumes from a `'paused'` or `'interrupted'` state at the exact saved step. */
  resume(options?: { rerunCommands?: boolean }): TourPlayerState {
    if (this.status !== 'interrupted' && this.status !== 'paused') {
      return this.getState()
    }

    const targetIndex =
      this.status === 'interrupted' && this.interruptedStepIndex !== null
        ? this.interruptedStepIndex
        : this.stepIndex

    if (targetIndex < 0 || targetIndex >= this.script.steps.length) {
      return this.getState()
    }

    const step = this.script.steps[targetIndex]
    if (options?.rerunCommands !== false) {
      this.lastCommandResults = this.runStepCommands(step)
    }

    this.status = 'playing'
    this.stepIndex = targetIndex
    this.interruptedStepIndex = null
    this.prompt = null

    this.notifyListeners()
    this.emitNarration(step)
    this.beginSpeech(step.say)

    return this.getState()
  }

  /** Stops speech and resets the tour back to `'idle'`. */
  stop(): TourPlayerState {
    this.cancelSpeech()
    this.status = 'idle'
    this.stepIndex = -1
    this.interruptedStepIndex = null
    this.prompt = null
    this.lastCommandResults = []
    this.notifyListeners()
    return this.getState()
  }

  /** Returns a fresh snapshot of the current tour player state. */
  getState(): TourPlayerState {
    const currentStep =
      this.stepIndex >= 0 && this.stepIndex < this.script.steps.length
        ? cloneTourStep(this.script.steps[this.stepIndex])
        : null

    return {
      modelId: this.script.modelId,
      title: this.script.title,
      status: this.status,
      stepIndex: this.stepIndex,
      totalSteps: this.script.steps.length,
      currentStep,
      interruptedStepIndex: this.interruptedStepIndex,
      prompt: this.prompt,
      lastCommandResults: this.lastCommandResults.map((result) => ({
        ...result,
        ...(result.suggestions ? { suggestions: [...result.suggestions] } : {}),
      })),
    }
  }

  /** Subscribes to tour state transitions; returns an unsubscribe callback. */
  subscribe(listener: (state: TourPlayerState) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private runStepCommands(step: TourStep): CommandResult[] {
    return step.commands.map((cmd) =>
      executeCopilotToolCall(this.executor, cmd.name, cloneCommandArgs(cmd.args))
    )
  }

  private emitNarration(step: TourStep): void {
    this.events?.emit('narration', {
      text: step.say,
      ...(step.partId !== undefined ? { partId: step.partId } : {}),
      startMs: this.now(),
    })
  }

  private beginSpeech(text: string): void {
    if (!this.speak) return
    const token = ++this.speechToken
    this.isSpeaking = true
    this.speak(text, () => {
      if (token !== this.speechToken) return
      this.isSpeaking = false
      if (this.autoAdvance && this.status === 'playing') {
        this.next()
      }
    })
  }

  private cancelSpeech(): void {
    this.speechToken += 1
    this.isSpeaking = false
    this.stopSpeech?.()
  }

  private notifyListeners(): void {
    if (this.listeners.size === 0) return
    const snapshot = this.getState()
    for (const listener of [...this.listeners]) {
      try {
        listener(snapshot)
      } catch {
        /* Downstream UI listeners must never disrupt tour playback state transitions. */
      }
    }
  }
}
