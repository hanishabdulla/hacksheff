import {
  authenticate,
  boundedEnv,
  failure,
  HttpError,
  json,
  readJson,
  requestDeadline,
  sameOrigin,
  withSignal,
} from './security.mjs'
import { reservePaidUsage } from './limits.mjs'
const UPSTREAM = 'https://generativelanguage.googleapis.com/v1beta/models'
export const DEFAULT_MODELS = [
  'gemini-flash-latest',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-image',
]
const TOOLS = new Set([
  'highlight',
  'draw_arrow',
  'add_note',
  'clear_my_marks',
  'spawn_widget',
  'spawn_spatial_widget',
  'spawn_diagram',
])
const object = (v) => v && typeof v === 'object' && !Array.isArray(v)
const fail = (message) => {
  throw new HttpError(400, message)
}
function keys(value, allowed) {
  if (!object(value) || Object.keys(value).some((k) => !allowed.includes(k)))
    fail('Unsupported request options.')
}
function safeTree(value, depth = 0) {
  if (depth > 24) fail('The response schema is too complex.')
  if (typeof value === 'number' && !Number.isFinite(value)) fail('Invalid numeric schema value.')
  if (Array.isArray(value)) {
    if (value.length > 1000) fail('The response schema is too complex.')
    value.forEach((v) => safeTree(v, depth + 1))
  } else if (object(value))
    for (const [k, v] of Object.entries(value)) {
      if (
        ['__proto__', 'constructor', 'prototype'].includes(k) ||
        (k === '$ref' && (typeof v !== 'string' || !v.startsWith('#')))
      )
        fail('Unsupported response schema reference.')
      safeTree(v, depth + 1)
    }
}
function schema(value) {
  if (!object(value) || JSON.stringify(value).length > 128000) fail('Invalid response schema.')
  safeTree(value)
  return value
}
function part(input) {
  if (!object(input)) fail('Request contents are invalid.')
  if (typeof input.text === 'string' && input.text.length <= 200000) {
    keys(input, ['text', 'thought', 'thoughtSignature'])
    if (input.thought) fail('Client thought content is not accepted.')
    return { text: input.text }
  }
  if (object(input.inlineData)) {
    keys(input, ['inlineData'])
    keys(input.inlineData, ['mimeType', 'data'])
    const { mimeType, data } = input.inlineData
    if (
      ![
        'image/png',
        'image/jpeg',
        'image/webp',
        'audio/wav',
        'audio/x-wav',
        'audio/mp3',
        'audio/mpeg',
      ].includes(mimeType) ||
      typeof data !== 'string' ||
      !data.length ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data)
    )
      fail('Unsupported inline media.')
    return { inlineData: { mimeType, data } }
  }
  for (const kind of ['functionCall', 'functionResponse'])
    if (object(input[kind])) {
      keys(input, [kind])
      keys(input[kind], ['name', kind === 'functionCall' ? 'args' : 'response', 'id'])
      const value = input[kind],
        payload = kind === 'functionCall' ? 'args' : 'response'
      if (
        !TOOLS.has(value.name) ||
        !object(value[payload]) ||
        JSON.stringify(value[payload]).length > 64000
      )
        fail('Unsupported function content.')
      safeTree(value[payload])
      return { [kind]: value }
    }
  fail('Request contents are invalid.')
}
function content(value) {
  keys(value, ['role', 'parts'])
  if (value.role !== undefined && !['user', 'model'].includes(value.role))
    fail('Request role is invalid.')
  if (!Array.isArray(value.parts) || !value.parts.length || value.parts.length > 32)
    fail('Request contents are invalid.')
  return { ...(value.role ? { role: value.role } : {}), parts: value.parts.map(part) }
}
function generation(config, image) {
  keys(config, [
    'temperature',
    'topP',
    'topK',
    'maxOutputTokens',
    'responseMimeType',
    'responseSchema',
    'responseJsonSchema',
    'thinkingConfig',
    'responseModalities',
    'candidateCount',
    'stopSequences',
  ])
  const output = { maxOutputTokens: 8192, candidateCount: 1 }
  for (const [name, min, max, integer] of [
    ['temperature', 0, 2, false],
    ['topP', 0, 1, false],
    ['topK', 1, 64, true],
    ['maxOutputTokens', 1, 16384, true],
    ['candidateCount', 1, 1, true],
  ]) {
    if (config[name] === undefined) continue
    if (
      typeof config[name] !== 'number' ||
      !Number.isFinite(config[name]) ||
      config[name] < min ||
      config[name] > max ||
      (integer && !Number.isInteger(config[name]))
    )
      fail('Generation settings are outside supported limits.')
    output[name] = config[name]
  }
  if (config.responseMimeType !== undefined) {
    if (!['text/plain', 'application/json'].includes(config.responseMimeType))
      fail('Unsupported response format.')
    output.responseMimeType = config.responseMimeType
  }
  if (config.responseSchema && config.responseJsonSchema) fail('Choose one response schema.')
  for (const field of ['responseSchema', 'responseJsonSchema'])
    if (config[field] !== undefined) {
      if (config.responseMimeType !== 'application/json')
        fail('A response schema requires application/json.')
      output[field] = schema(config[field])
    }
  if (config.thinkingConfig !== undefined) {
    keys(config.thinkingConfig, ['thinkingBudget', 'includeThoughts'])
    const budget = config.thinkingConfig.thinkingBudget
    if (budget !== undefined && (!Number.isInteger(budget) || budget < 0 || budget > 2048))
      fail('Unsupported thinking budget.')
    if (config.thinkingConfig.includeThoughts) fail('Internal model thoughts are not returned.')
    output.thinkingConfig = { thinkingBudget: budget ?? 0 }
  }
  if (config.responseModalities !== undefined) {
    if (
      !Array.isArray(config.responseModalities) ||
      !config.responseModalities.length ||
      config.responseModalities.length > 2 ||
      config.responseModalities.some((v) => !['TEXT', 'IMAGE'].includes(v)) ||
      (!image && config.responseModalities.includes('IMAGE'))
    )
      fail('Unsupported output modality for this model.')
    output.responseModalities = [...new Set(config.responseModalities)]
  }
  if (config.stopSequences !== undefined) {
    if (
      !Array.isArray(config.stopSequences) ||
      config.stopSequences.length > 5 ||
      config.stopSequences.some((v) => typeof v !== 'string' || v.length > 100)
    )
      fail('Invalid stop sequences.')
    output.stopSequences = config.stopSequences
  }
  return output
}
function tools(input, toolConfig) {
  if (!Array.isArray(input) || input.length !== 1) fail('Only markr function tools are supported.')
  keys(input[0], ['functionDeclarations'])
  const declarations = input[0].functionDeclarations
  if (!Array.isArray(declarations) || !declarations.length || declarations.length > 8)
    fail('Invalid tool declarations.')
  for (const declaration of declarations) {
    keys(declaration, ['name', 'description', 'parameters', 'parametersJsonSchema'])
    if (
      !TOOLS.has(declaration.name) ||
      (declaration.description !== undefined &&
        (typeof declaration.description !== 'string' || declaration.description.length > 8000))
    )
      fail('Unsupported function tool.')
    for (const name of ['parameters', 'parametersJsonSchema'])
      if (declaration[name]) schema(declaration[name])
  }
  const result = { tools: input }
  if (toolConfig !== undefined) {
    keys(toolConfig, ['functionCallingConfig'])
    keys(toolConfig.functionCallingConfig, ['mode', 'allowedFunctionNames'])
    const config = toolConfig.functionCallingConfig
    if (!['AUTO', 'ANY', 'NONE', 'VALIDATED'].includes(config.mode))
      fail('Invalid function calling mode.')
    if (
      config.allowedFunctionNames !== undefined &&
      (!Array.isArray(config.allowedFunctionNames) ||
        config.allowedFunctionNames.some((name) => !declarations.some((d) => d.name === name)))
    )
      fail('Invalid allowed functions.')
    result.toolConfig = toolConfig
  }
  return result
}
export function validateGeminiRequest(input, env) {
  keys(input, ['model', 'contents', 'systemInstruction', 'generationConfig', 'tools', 'toolConfig'])
  const allowed = (env.CHALK_GEMINI_MODELS || DEFAULT_MODELS.join(','))
    .split(',')
    .map((v) => v.trim())
    .filter((v) => /^gemini-[a-z0-9][a-z0-9.-]{0,63}$/i.test(v) && !v.includes('..'))
  if (!allowed.includes(input.model)) fail('Unsupported Gemini model.')
  if (!Array.isArray(input.contents) || !input.contents.length || input.contents.length > 16)
    fail('Request contents are invalid.')
  const image = input.model.includes('image')
  const payload = {
    contents: input.contents.map(content),
    generationConfig: generation(input.generationConfig || {}, image),
  }
  if (input.systemInstruction !== undefined) {
    keys(input.systemInstruction, ['parts'])
    if (
      !Array.isArray(input.systemInstruction.parts) ||
      input.systemInstruction.parts.length > 4 ||
      input.systemInstruction.parts.some(
        (p) =>
          !object(p) ||
          typeof p.text !== 'string' ||
          p.text.length > 64000 ||
          Object.keys(p).length !== 1
      )
    )
      fail('Invalid system instruction.')
    payload.systemInstruction = input.systemInstruction
  }
  if (input.tools !== undefined) Object.assign(payload, tools(input.tools, input.toolConfig))
  else if (input.toolConfig !== undefined) fail('Tool settings require tools.')
  return { model: input.model, payload, image, allowed }
}
async function readProvider(response, signal) {
  if (Number(response.headers.get('content-length')) > 16 * 1024 * 1024)
    throw new HttpError(502, 'Gemini returned too much data.')
  if (!response.body) throw new HttpError(502, 'Gemini returned no response.')
  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  try {
    while (true) {
      signal.throwIfAborted()
      const { done, value } = await withSignal(reader.read(), signal)
      if (done) break
      size += value.byteLength
      if (size > 16 * 1024 * 1024) throw new HttpError(502, 'Gemini returned too much data.')
      chunks.push(Buffer.from(value))
    }
    return JSON.parse(Buffer.concat(chunks).toString())
  } catch (error) {
    if (error instanceof HttpError || signal.aborted) throw error
    throw new HttpError(502, 'Gemini returned an unreadable response.')
  } finally {
    void reader.cancel().catch(() => {})
  }
}
/** The pinned fallback follows the provider's current 3.5 migration contract. */
export function payloadForModel(payload, model) {
  if (!/^gemini-[3-9]\./.test(model)) return payload
  const { temperature, topP, topK, candidateCount, thinkingConfig, ...generationConfig } =
    payload.generationConfig
  if (thinkingConfig) generationConfig.thinkingConfig = { thinkingLevel: 'minimal' }
  return { ...payload, generationConfig }
}
export async function handleGemini(req, res, env = process.env) {
  res.setHeader('Cache-Control', 'no-store')
  let deadline, release
  try {
    sameOrigin(req, env)
    if (req.method === 'GET') return json(res, 200, { configured: Boolean(env.GEMINI_API_KEY) })
    if (req.method !== 'POST') throw new HttpError(405, 'Use GET or POST.')
    const session = authenticate(req, env)
    if (!env.GEMINI_API_KEY)
      throw new HttpError(503, 'Server-side Gemini is not configured. Local tools still work.')
    deadline = requestDeadline(req, res, boundedEnv(env, 'CHALK_AI_TIMEOUT_MS', 55000, 60000))
    const { model, payload, image, allowed } = validateGeminiRequest(
      await readJson(req, 8 * 1024 * 1024, deadline.signal),
      env
    )
    const cost =
      Math.max(
        64,
        Math.ceil(JSON.stringify(payload).length / 4096) +
          Math.ceil(payload.generationConfig.maxOutputTokens / 16)
      ) + (image ? 1500 : 0)
    const configuredFallback = env.CHALK_GEMINI_FALLBACK || 'gemini-3.5-flash-lite'
    const fallback =
      !image &&
      model === 'gemini-flash-latest' &&
      !configuredFallback.includes('image') &&
      allowed.includes(configuredFallback)
        ? configuredFallback
        : null
    let selected = model,
      upstream
    for (let attempt = 0; attempt < 2; attempt++) {
      deadline.signal.throwIfAborted()
      release = await reservePaidUsage(req, env, session.id, cost)
      deadline.signal.throwIfAborted()
      upstream = await withSignal(
        fetch(`${UPSTREAM}/${encodeURIComponent(selected)}:generateContent`, {
          method: 'POST',
          signal: deadline.signal,
          headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify(payloadForModel(payload, selected)),
        }),
        deadline.signal
      )
      if (upstream.ok) break
      if (attempt === 0 && upstream.status === 404 && fallback && fallback !== selected) {
        void upstream.body?.cancel().catch(() => {})
        await release()
        release = null
        selected = fallback
        continue
      }
      if (attempt === 0 && [500, 502, 503].includes(upstream.status)) {
        void upstream.body?.cancel().catch(() => {})
        await release()
        release = null
        continue
      }
      const status = upstream.status
      void upstream.body?.cancel().catch(() => {})
      if (status === 429)
        throw new HttpError(429, 'Gemini reached a rate or quota limit. Please retry later.', 60)
      if (status === 404)
        throw new HttpError(404, 'No configured Gemini model is currently available.')
      if (status === 400)
        throw new HttpError(
          400,
          'Gemini could not accept this request. Try a smaller selection or simpler request.'
        )
      throw new HttpError(502, 'Server-side Gemini is unavailable. Try again shortly.')
    }
    const result = await readProvider(upstream, deadline.signal)
    json(res, 200, {
      candidates: Array.isArray(result?.candidates) ? result.candidates : [],
      ...(result?.promptFeedback ? { promptFeedback: result.promptFeedback } : {}),
      ...(result?.usageMetadata ? { usageMetadata: result.usageMetadata } : {}),
      modelVersion: selected,
    })
  } catch (error) {
    failure(
      res,
      deadline?.signal.aborted
        ? new HttpError(504, 'Gemini took too long to respond. Try again.')
        : error
    )
  } finally {
    deadline?.dispose()
    if (release) await release().catch(() => {})
  }
}
