export interface PartManifestEntry {
  id: string
  nodeNames: string[]
  displayName: string
  function: string
  connectsTo: string[]
  group: string
  synonyms: string[]
  verified: boolean
  notes?: string
}

export interface PartManifest {
  modelId: string
  displayName: string
  version: 1
  units: 'mm'
  parts: PartManifestEntry[]
}

export type SectionAxis = 'x' | 'y' | 'z'

export interface CommandResult<T = unknown> {
  ok: boolean
  command: string
  result?: T
  error?: string
  suggestions?: string[]
  caption?: string
}

export interface CopilotViewState {
  modelId: string
  modelTitle: string
  interactionMode: string
  renderMode: string
  explodeFactor: number
  section: {
    active: boolean
    axis: SectionAxis
    offset: number
  }
  selectedPartId: string | null
  highlightedPartId: string | null
  isolatedPartIds: string[]
  hiddenPartIds: string[]
  visiblePartIds: string[]
  partCount: number
}

export interface PartBoundsMm {
  partId: string
  centerMm: [number, number, number]
  minMm: [number, number, number]
  maxMm: [number, number, number]
  sizeMm: [number, number, number]
}

export interface PartScreenAnchor {
  partId: string
  x: number
  y: number
  visible: boolean
  depth: number
}

export interface TourCommandCall {
  name: string
  args: Record<string, unknown>
}

export interface TourStep {
  id: string
  title: string
  say: string
  partId?: string
  commands: TourCommandCall[]
}

export interface TourScript {
  modelId: string
  title: string
  version: 1
  steps: TourStep[]
}

export interface CopilotEventMap {
  commandExecuted: {
    command: string
    args: Record<string, unknown>
    result: CommandResult
  }
  partHighlighted: {
    partId: string | null
  }
  narration: {
    text: string
    partId?: string
    startMs: number
    endMs?: number
  }
  tourStep: {
    index: number
    step: TourStep
  }
}

export interface CopilotSceneAdapter {
  explode(factor: number, partIds?: string[]): void
  isolate(partIds: string[]): void
  show(partIds: string[]): void
  hide(partIds: string[]): void
  highlight(partId: string | null): void
  focus(partId: string): void
  section(axis: SectionAxis, offset: number): void
  reset(): void
  select(partId: string | null): void
  getPartBoundsMm(partId: string): PartBoundsMm | null
  getState(): CopilotViewState
}

export type CopilotProviderConfig =
  | {
      kind: 'cloud-gemini'
      baseUrl?: string
      model?: string
    }
  | {
      kind: 'openai-compatible'
      endpoint: string
      model: string
      apiKeyProxyPath?: string
    }

export interface CopilotProvider {
  readonly kind: CopilotProviderConfig['kind']
  isAvailable(): boolean
  generateReply(req: {
    systemPrompt: string
    userText: string
    signal?: AbortSignal
  }): Promise<{ text: string }>
}
