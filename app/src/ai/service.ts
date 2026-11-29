import { ENGLISH_ONLY, clearlyNonEnglish } from './language'
import { recordStage } from './diagnostics'
import {
  GenerateContentResponse,
  type Content,
  type GenerateContentParameters,
  type Part,
} from '@google/genai'

export const AI_MODELS = Object.freeze({
  flash: 'gemini-flash-latest',
  flashFallback: 'gemini-3.5-flash-lite',
  image: 'gemini-2.5-flash-image',
})
export interface AIClient {
  models: { generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse> }
}
export interface DemoSession {
  authenticated: boolean
  configured: boolean
  requiresCode: boolean
  auth0?: boolean
  csrfToken?: string
  gemini: boolean
  live: boolean
}
export class AIServiceError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
    this.name = 'AIServiceError'
  }
}
interface ClientOptions {
  timeoutMs?: number
  fetch?: typeof fetch
  /** Exact Gemini endpoint, defaults to /api/gemini. */ baseUrl?: string
}
let session: DemoSession | null = null
let pendingSession: Promise<DemoSession> | null = null
const sessionListeners = new Set<(value: DemoSession | null) => void>()
function publishSession(value: DemoSession | null) {
  const changed = JSON.stringify(session) !== JSON.stringify(value)
  session = value
  if (!changed) return
  for (const listener of sessionListeners) {
    try {
      listener(value)
    } catch {
      /* A UI observer cannot break an authenticated request. */
    }
  }
}
export function subscribeDemoSession(listener: (value: DemoSession | null) => void): () => void {
  sessionListeners.add(listener)
  return () => {
    sessionListeners.delete(listener)
  }
}
const safeError = (status: number) => {
  if (status === 401) return 'Unlock demo access before using cloud AI.'
  if (status === 403) return 'Refresh demo access and try again.'
  if (status === 413) return 'This selection is too large. Select a smaller part of the page.'
  if (status === 429)
    return 'The demo reached its request or daily budget limit. Please retry later.'
  if (status === 404) return 'The configured AI model is unavailable. Please try again later.'
  if (status === 503)
    return 'Cloud AI is not configured or is temporarily unavailable. Local tools still work.'
  if (status === 504) return 'Cloud AI took too long to respond. Please try again.'
  return 'Cloud AI could not complete this request. Please try again.'
}
/** Race even a broken/mocked fetch against cancellation; callers never wait indefinitely. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {})
    return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'))
  }
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', abort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
function endpoint(path: string) {
  // Credentials and CSRF tokens must never be forwarded to a supplied external endpoint.
  if (!/^\/api\/[a-zA-Z0-9/_-]+$/.test(path))
    throw new AIServiceError(400, 'Cloud AI must use the same-origin API endpoint.')
  return path
}
async function sessionRequest(
  method: 'GET' | 'POST',
  payload?: { code?: string; idToken?: string },
  transport: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<DemoSession> {
  const local = new AbortController()
  const timer = setTimeout(() => local.abort(new AIServiceError(504, safeError(504))), 8000)
  const abort = () => local.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  try {
    const response = await abortable(
      transport('/api/session', {
        method,
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify(payload ?? {}) } : {}),
        signal: local.signal,
      }),
      local.signal
    )
    if (!response.ok)
      throw new AIServiceError(
        response.status,
        response.status === 401
          ? payload?.idToken
            ? 'Your Auth0 session could not be verified. Please sign in again.'
            : 'The demo access code is incorrect.'
          : safeError(response.status)
      )
    const data = (await abortable(response.json(), local.signal)) as DemoSession
    if (
      typeof data.authenticated !== 'boolean' ||
      typeof data.configured !== 'boolean' ||
      typeof data.requiresCode !== 'boolean' ||
      (data.authenticated && typeof data.csrfToken !== 'string')
    )
      throw new AIServiceError(502, safeError(502))
    publishSession(data)
    return data
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}
export const getDemoSession = () => sessionRequest('GET')
export async function exchangeAuth0Session(idToken: string): Promise<DemoSession> {
  return sessionRequest('POST', { idToken })
}
export async function ensureDemoSession(code?: string): Promise<DemoSession> {
  if (code !== undefined) return sessionRequest('POST', { code })
  if (session?.authenticated) return session
  if (!pendingSession)
    pendingSession = (async () => {
      const current = await sessionRequest('GET')
      return current.authenticated || current.requiresCode || current.auth0 || !current.configured
        ? current
        : sessionRequest('POST')
    })().finally(() => {
      pendingSession = null
    })
  return pendingSession
}
async function authorized(
  path: string,
  init: RequestInit,
  transport: typeof fetch,
  signal: AbortSignal
) {
  endpoint(path)
  let current = session
  if (!current?.authenticated) {
    current = await sessionRequest('GET', undefined, transport, signal)
    if (!current.authenticated && current.configured && !current.requiresCode && !current.auth0)
      current = await sessionRequest('POST', undefined, transport, signal)
  }
  if (!current.authenticated || !current.csrfToken) throw new AIServiceError(401, safeError(401))
  const headers = new Headers(init.headers)
  headers.set('X-Chalk-CSRF', current.csrfToken)
  const response = await abortable(
    transport(path, {
      ...init,
      headers,
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      signal,
    }),
    signal
  )
  if (
    (response.status === 401 || response.status === 403) &&
    session?.csrfToken === current.csrfToken
  )
    publishSession(session ? { ...session, authenticated: false, csrfToken: undefined } : null)
  return response
}
/** Shared by Gemini generation and Live token requests. No API key or shared demo secret is stored in the browser. */
export async function authenticatedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController(),
    signal = init.signal
  const abort = () => controller.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(new AIServiceError(504, safeError(504))), 60000)
  const cleanup = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
  try {
    const response = await authorized(path, init, fetch, controller.signal)
    if (!response.body) {
      cleanup()
      return response
    }
    const reader = response.body.getReader()
    let finished = false
    let streamController: ReadableStreamDefaultController<Uint8Array>
    const finish = () => {
      if (finished) return false
      finished = true
      controller.signal.removeEventListener('abort', interrupted)
      cleanup()
      return true
    }
    const interrupted = () => {
      if (!finish()) return
      streamController.error(controller.signal.reason || new DOMException('Aborted', 'AbortError'))
      void reader.cancel().catch(() => {})
    }
    // Keep cancellation/deadline alive through json()/arrayBuffer(), not only until headers.
    const body = new ReadableStream<Uint8Array>({
      start(destination) {
        streamController = destination
        controller.signal.addEventListener('abort', interrupted, { once: true })
        if (controller.signal.aborted) interrupted()
      },
      async pull(destination) {
        if (finished) return
        try {
          const chunk = await abortable(reader.read(), controller.signal)
          if (finished) return
          if (chunk.done) {
            finish()
            destination.close()
          } else destination.enqueue(chunk.value)
        } catch (error) {
          if (finish()) destination.error(error)
        }
      },
      cancel(reason) {
        finish()
        controller.abort(reason)
        void reader.cancel(reason).catch(() => {})
      },
    })
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    })
  } catch (error) {
    cleanup()
    throw error
  }
}
function contents(input: GenerateContentParameters['contents']): Content[] {
  if (typeof input === 'string') return [{ role: 'user', parts: [{ text: input }] }]
  const values = Array.isArray(input) ? input : [input]
  if (values.every((v) => typeof v === 'string' || (v && typeof v === 'object' && !('parts' in v))))
    return [
      {
        role: 'user',
        parts: values.map((v) => (typeof v === 'string' ? { text: v } : (v as Part))),
      },
    ]
  return values.map((value) => {
    if (typeof value === 'string') return { role: 'user', parts: [{ text: value }] }
    if ('parts' in value) return value as Content
    return { role: 'user', parts: [value as Part] }
  })
}
export function createAIClient(options: ClientOptions = {}): AIClient {
  const transport = options.fetch || ((...args: Parameters<typeof fetch>) => fetch(...args))
  const path = endpoint(options.baseUrl || '/api/gemini')
  return {
    models: {
      async generateContent(params) {
        const started = performance.now()
        const controller = new AbortController(),
          parent = params.config?.abortSignal
        const abort = () => controller.abort(parent?.reason)
        if (parent?.aborted) abort()
        else parent?.addEventListener('abort', abort, { once: true })
        const timer = setTimeout(
          () => controller.abort(new AIServiceError(504, safeError(504))),
          Math.max(1, Math.min(options.timeoutMs ?? 60000, 120000))
        )
        try {
          controller.signal.throwIfAborted()
          const config = params.config || {}
          const {
            abortSignal: _abort,
            systemInstruction,
            tools,
            toolConfig,
            ...generationConfig
          } = config
          const body = {
            model: params.model,
            contents: contents(params.contents),
            generationConfig,
            systemInstruction: { parts: [...(systemInstruction !== undefined ? contents(systemInstruction)[0].parts || [] : []), { text: ENGLISH_ONLY }] },
            ...(tools !== undefined ? { tools } : {}),
            ...(toolConfig !== undefined ? { toolConfig } : {}),
          }
          let response = await authorized(
            path,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
            transport,
            controller.signal
          )
          if (!response.ok) throw new AIServiceError(response.status, safeError(response.status))
          let data = await abortable(response.json(), controller.signal)
          const generatedText = (data?.candidates || []).flatMap((c: any) => c.content?.parts || []).map((p: any) => p.text || '').join(' ')
          if (clearlyNonEnglish(generatedText)) {
            body.systemInstruction.parts.push({ text: 'Retry: your response contained non-English prose. Translate all generated educational content into English, preserving the required schema.' })
            response = await authorized(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal }, transport, controller.signal)
            if (!response.ok) throw new AIServiceError(response.status, safeError(response.status))
            data = await abortable(response.json(), controller.signal)
            if (clearlyNonEnglish((data?.candidates || []).flatMap((c: any) => c.content?.parts || []).map((p: any) => p.text || '').join(' '))) throw new AIServiceError(502, 'Please try again. The tutor could not produce an English response.')
          }
          if (!data || typeof data !== 'object' || !Array.isArray(data.candidates))
            throw new AIServiceError(502, safeError(502))
          recordStage({ stage: 'cloud-request', ms: performance.now() - started, outcome: 'ok' })
          return Object.assign(new GenerateContentResponse(), data)
        } catch (error) {
          recordStage({ stage: 'cloud-request', ms: performance.now() - started, outcome: 'error' })
          if (controller.signal.aborted)
            throw controller.signal.reason || new DOMException('Aborted', 'AbortError')
          if (error instanceof AIServiceError) throw error
          throw new AIServiceError(502, safeError(502))
        } finally {
          clearTimeout(timer)
          parent?.removeEventListener('abort', abort)
        }
      },
    },
  }
}

export interface LiveTokenResponse {
  token: string
  model: string
  apiVersion: 'v1alpha' | 'v1beta'
}

/**
 * Requests a single-use, short-lived Gemini Live ephemeral token from the same-origin
 * server endpoint so the browser never needs direct access to GEMINI_API_KEY.
 */
export async function requestLiveToken(
  signal?: AbortSignal,
  transport: typeof fetch = fetch
): Promise<LiveTokenResponse> {
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(new AIServiceError(504, safeError(504))), 15_000)
  try {
    const response = await authorized(
      '/api/live-token',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      transport,
      controller.signal
    )
    if (!response.ok) throw new AIServiceError(response.status, safeError(response.status))
    const data = (await abortable(response.json(), controller.signal)) as Partial<LiveTokenResponse>
    if (typeof data?.token !== 'string' || !data.token || typeof data?.model !== 'string') {
      throw new AIServiceError(502, safeError(502))
    }
    return {
      token: data.token,
      model: data.model,
      apiVersion: data.apiVersion === 'v1beta' ? 'v1beta' : 'v1alpha',
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}
