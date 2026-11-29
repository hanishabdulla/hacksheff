import { withAbort } from '../ai/cancellation'
import { AI_MODELS, createAIClient, type AIClient } from '../ai/service'
import { isNetworkBlocked } from '../notebook/offGrid'
import type { CopilotProvider, CopilotProviderConfig } from './types'

/**
 * Cloud Gemini provider routed strictly through the existing same-origin `/api/gemini` proxy.
 * Never reads provider keys in client code and respects Hanish's Off-Grid guard.
 */
export class CloudGeminiCopilotProvider implements CopilotProvider {
  readonly kind = 'cloud-gemini' as const
  private readonly model: string
  private readonly baseUrl?: string
  private client: AIClient | null = null

  constructor(config?: Extract<CopilotProviderConfig, { kind: 'cloud-gemini' }>) {
    this.model = config?.model || AI_MODELS.flash
    this.baseUrl = config?.baseUrl
  }

  isAvailable(): boolean {
    return !isNetworkBlocked()
  }

  async generateReply(req: {
    systemPrompt: string
    userText: string
    signal?: AbortSignal
  }): Promise<{ text: string }> {
    if (!this.isAvailable()) {
      throw new Error('Cloud AI is unavailable while Off-Grid mode is active or offline.')
    }
    this.client ??= createAIClient({ baseUrl: this.baseUrl })
    const res = await withAbort(
      this.client.models.generateContent({
        model: this.model,
        contents: req.userText,
        config: {
          systemInstruction: req.systemPrompt,
          abortSignal: req.signal,
          temperature: 0.3,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
      req.signal
    )
    return { text: (res.text || '').trim() }
  }
}

/**
 * Factory for Pearce Copilot AI providers. Supports swapping in a local OpenAI-compatible
 * endpoint by configuration without changing downstream copilot tools or UI.
 */
export function createCopilotProvider(config?: CopilotProviderConfig): CopilotProvider {
  if (!config || config.kind === 'cloud-gemini') {
    return new CloudGeminiCopilotProvider(config)
  }
  return {
    kind: 'openai-compatible',
    isAvailable: () => false,
    async generateReply() {
      throw new Error(
        `Local OpenAI-compatible provider (${config.model} @ ${config.endpoint}) is not yet enabled; configure a server proxy to activate.`
      )
    },
  }
}
