import type { ProviderKind } from '../../../src/shared/contracts'
import type { DecryptedProvider } from '../db'
import { getProviderPreset } from './catalog'
import { HttpStatusError, parseRetryAfterMs } from './resilience'

export function composeProviderBaseUrl(
  kind: ProviderKind,
  rawUrl: string,
  accountId?: string,
  region?: string,
): string {
  let trimmed = rawUrl.trim().replace(/\/+$/, '')
  const acct = accountId?.trim()
  const loc = region?.trim().toLowerCase()

  if (kind === 'cloudflare' && acct) {
    if (trimmed.includes('{ACCOUNT_ID}')) {
      trimmed = trimmed.replaceAll('{ACCOUNT_ID}', encodeURIComponent(acct))
    } else if (/cloudflare\.com\/client\/v4\/?$/i.test(trimmed)) {
      trimmed = `${trimmed}/accounts/${encodeURIComponent(acct)}/ai/v1`
    }
  }

  if (kind === 'vertex') {
    const vertex = /^https:\/\/(?:(\{LOCATION\}|[a-z0-9-]+)-)?aiplatform\.googleapis\.com(?:\/(v1|v1beta1)(?:\/projects\/([^/?#]+)\/locations\/([^/?#]+)\/endpoints\/openapi)?)?$/i.exec(trimmed)
    if (vertex) {
      const [, hostRegion, version = 'v1', savedProject, savedLocation] = vertex
      const project = acct ? encodeURIComponent(acct) : savedProject
      if (!project || project === '{PROJECT_ID}') throw new Error('Enter a Google Cloud Project ID for Vertex AI.')
      const savedRegion = savedLocation || hostRegion
      const location = loc || (savedRegion && savedRegion !== '{LOCATION}' ? savedRegion : 'global')
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(location)) throw new Error('Enter a valid Vertex AI region or global.')
      const prefix = location === 'global' ? '' : `${location}-`
      return `https://${prefix}aiplatform.googleapis.com/${version}/projects/${project}/locations/${location}/endpoints/openapi`
    }
    if (acct) trimmed = trimmed.replaceAll('{PROJECT_ID}', encodeURIComponent(acct))
    trimmed = trimmed.replaceAll('{LOCATION}', encodeURIComponent(loc || 'global'))
  }

  if (kind === 'bedrock' && loc && /^https:\/\/bedrock-mantle\.[a-z0-9-]+\.api\.aws(?:\/v1)?$/i.test(trimmed)) {
    if (!/^[a-z]{2}(?:-[a-z0-9]+)+-\d+$/.test(loc)) {
      throw new Error('Enter a valid AWS region for Amazon Bedrock.')
    }
    return `https://bedrock-mantle.${loc}.api.aws/v1`
  }

  return trimmed.replace(/\/+$/, '')
}

export function validateHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '')
  if (trimmed.includes('{ACCOUNT_ID}')) {
    throw new Error('Enter your Cloudflare Account ID or replace {ACCOUNT_ID} in the base URL.')
  }
  if (trimmed.includes('{PROJECT_ID}') || trimmed.includes('{LOCATION}')) {
    throw new Error('Enter your Vertex GCP Project ID and Region or replace {PROJECT_ID}/{LOCATION} in the base URL.')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error(`Invalid provider base URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported provider protocol "${parsed.protocol}" (expected http or https)`)
  }
  return trimmed
}

export function resolveProviderBaseUrl(provider: DecryptedProvider): string {
  return validateHttpUrl(
    composeProviderBaseUrl(
      provider.record.kind,
      provider.record.baseUrl,
      provider.record.accountId,
      provider.record.region,
    ),
  )
}

export function buildOpenAiEndpoint(baseUrl: string, suffix: string, kind: ProviderKind = 'custom'): string {
  const clean = validateHttpUrl(baseUrl)
  if (clean.endsWith(suffix)) return clean
  if (kind === 'cloudflare' && clean.endsWith('/ai')) {
    return `${clean}/v1${suffix}`
  }
  const preset = getProviderPreset(kind)
  if (preset.normalizeV1 && !clean.endsWith('/v1') && !/\/v\d+$/.test(clean)) {
    return `${clean}/v1${suffix}`
  }
  return `${clean}${suffix}`
}

export function buildAnthropicEndpoint(baseUrl: string, resource: '/messages' | '/models'): string {
  const clean = validateHttpUrl(baseUrl)
  if (clean.endsWith(`/v1${resource}`) || clean.endsWith(resource)) return clean
  if (clean.endsWith('/v1')) return `${clean}${resource}`
  return `${clean}/v1${resource}`
}

export function buildGeminiBaseUrl(rawUrl: string): string {
  const clean = validateHttpUrl(rawUrl)
  const parsed = new URL(clean)
  if (!parsed.pathname || parsed.pathname === '/') {
    return `${clean}/v1beta`
  }
  return clean
}

export function buildProviderHeaders(
  provider: DecryptedProvider,
  extra: Record<string, string>,
): Record<string, string> {
  const preset = getProviderPreset(provider.record.kind)
  const out: Record<string, string> = { ...extra }
  if (preset.userAgent) {
    out['User-Agent'] = preset.userAgent
  }
  if (provider.record.kind === 'azure_openai' && provider.apiKey && !out['api-key']) {
    out['api-key'] = provider.apiKey
  }
  for (const [key, value] of Object.entries(provider.customHeaders)) {
    if (key.trim()) {
      out[key] = value
    }
  }
  return out
}

export function combineSignals(parent: AbortSignal, timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController()
  const onParentAbort = () => controller.abort(parent.reason)
  if (parent.aborted) {
    controller.abort(parent.reason)
  } else {
    parent.addEventListener('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => {
    controller.abort(new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`))
  }, timeoutMs)

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parent.removeEventListener('abort', onParentAbort)
    },
  }
}

export async function parseErrorBody(
  response: Response,
  context?: { kind?: ProviderKind; baseUrl?: string; modelId?: string },
): Promise<string> {
  const raw = await response.text().catch(() => '')
  if (!raw) return `HTTP ${response.status} ${response.statusText}`
  let message = raw.slice(0, 400)
  try {
    const json = JSON.parse(raw) as { error?: { message?: string } | string; message?: string; detail?: string }
    if (typeof json.error === 'string') message = json.error
    else if (json.error?.message) message = json.error.message
    else if (json.detail) message = json.detail
    else if (json.message) message = json.message
  } catch {
    // Plain-text error payload
  }
  if (message.length > 600) {
    message = `${message.slice(0, 597)}...`
  }

  let isNvidia = context?.kind === 'nvidia'
  if (!isNvidia && context?.baseUrl) {
    try {
      isNvidia = new URL(context.baseUrl).hostname === 'integrate.api.nvidia.com'
    } catch {
      isNvidia = false
    }
  }

  if (isNvidia && response.status === 404 && /not found for account/i.test(message)) {
    return `HTTP 404: NVIDIA could not find a chat deployment for ${context?.modelId ?? 'this model'} on this account. Choose another model and test its chat connection.`
  }
  if (isNvidia && response.status === 422 && /invalid extraction request/i.test(message)) {
    return `HTTP 422: ${context?.modelId ?? 'This model'} rejected the chat request as an extraction request. Choose a chat model.`
  }
  return `HTTP ${response.status}: ${message}`
}

export async function toHttpStatusError(
  response: Response,
  context?: { kind?: ProviderKind; baseUrl?: string; modelId?: string },
): Promise<HttpStatusError> {
  const message = await parseErrorBody(response, context)
  const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
  return new HttpStatusError(response.status, message, retryAfterMs)
}

export function isReasoningParamError(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes('reasoning') ||
    lower.includes('thinking') ||
    lower.includes('chat_template') ||
    lower.includes('enable_thinking') ||
    lower.includes('extra_body') ||
    lower.includes('stream_options') ||
    lower.includes('include_usage') ||
    lower.includes('unknown parameter') ||
    lower.includes('unrecognized') ||
    lower.includes('not supported')
  )
}

export function isPayloadTooLargeError(status: number, message: string): boolean {
  if (status === 413) return true
  if (status !== 400 && status !== 422) return false
  return /byte limit|request.*too large|payload.*too large|exceeds.*size|maximum context length/i.test(message)
}

export function isResponsesEndpointHint(status: number, message: string): boolean {
  if (status !== 400 && status !== 404) return false
  const lower = message.toLowerCase()
  return lower.includes('v1/responses') || lower.includes('responses endpoint') || lower.includes('only supported in responses')
}

export async function consumeSse(
  body: ReadableStream<Uint8Array>,
  onEvent: (eventName: string | undefined, data: string) => void,
  signal: AbortSignal,
  idleTimeoutMs = 45_000,
): Promise<void> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let currentEvent: string | undefined
  let dataLines: string[] = []

  const onAbort = () => {
    void reader.cancel().catch(() => undefined)
  }
  if (signal.aborted) {
    onAbort()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
  }

  const readChunkWithWatchdog = async () => {
    if (idleTimeoutMs <= 0) {
      return reader.read()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(
              new HttpStatusError(
                408,
                `HTTP 408: Provider stream stalled with no data for ${Math.round(idleTimeoutMs / 1000)}s`,
              ),
            )
            void reader.cancel().catch(() => undefined)
          }, idleTimeoutMs)
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  const flushEvent = () => {
    if (dataLines.length > 0) {
      onEvent(currentEvent, dataLines.join('\n'))
    }
    currentEvent = undefined
    dataLines = []
  }

  try {
    while (true) {
      if (signal.aborted) break
      const { value, done } = await readChunkWithWatchdog()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex >= 0) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, '')
        buffer = buffer.slice(newlineIndex + 1)

        if (line === '') {
          flushEvent()
        } else if (line.startsWith(':')) {
          // SSE keep-alive comment
        } else if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart())
        }

        newlineIndex = buffer.indexOf('\n')
      }
    }
    if (buffer.trim().startsWith('data:')) {
      dataLines.push(buffer.trim().slice(5).trimStart())
    }
    flushEvent()
  } finally {
    signal.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}

export async function readModelPages<Page, Item>(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  cursorParameter: string,
  readPage: (page: Page) => { items?: Item[]; next?: string },
): Promise<Item[]> {
  const endpoint = new URL(url)
  const items: Item[] = []
  const seen = new Set<string>()
  for (let pageIndex = 0; pageIndex < 25; pageIndex++) {
    const response = await fetch(endpoint, { headers, signal, redirect: 'error' })
    if (!response.ok) throw await toHttpStatusError(response)
    const page = readPage((await response.json()) as Page)
    if (!Array.isArray(page.items)) throw new Error('Provider returned an invalid model catalog.')
    for (const item of page.items) items.push(item)
    if (page.next === undefined) return items
    if (!page.next || seen.has(page.next)) throw new Error('Provider returned an invalid model catalog cursor.')
    seen.add(page.next)
    endpoint.searchParams.set(cursorParameter, page.next)
  }
  return items
}

const COMPACT_SCHEMA_DROP_KEYS = new Set([
  '$schema',
  '$id',
  '$comment',
  'title',
  'examples',
  'default',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'minItems',
  'maxItems',
  'pattern',
  'format',
])

/**
 * Normalizes JSON schemas for OpenAI-compatible gateways, NVIDIA NIM, Gemini, and vLLM:
 * strips boolean `additionalProperties` and `$schema` metadata, ensures object schemas include
 * `properties`, and optionally compacts verbose constraints/descriptions for byte-limited routes.
 */
export function sanitizeToolSchema(value: unknown, compact = false): unknown {
  if (typeof value === 'boolean') {
    return {}
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeToolSchema(item, compact))
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(obj)) {
      if (key === '$schema' || key === '$id' || key === '$comment') {
        continue
      }
      if (compact && COMPACT_SCHEMA_DROP_KEYS.has(key)) {
        continue
      }
      if (key === 'additionalProperties' && typeof entry === 'boolean') {
        continue
      }
      if (compact && key === 'description' && typeof entry === 'string') {
        out[key] = entry.length > 120 ? `${entry.slice(0, 117)}...` : entry
        continue
      }
      out[key] = sanitizeToolSchema(entry, compact)
    }
    if (out.type === 'object' && (!out.properties || typeof out.properties !== 'object' || Array.isArray(out.properties))) {
      out.properties = {}
    }
    return out
  }
  return value
}

/**
 * Strips boolean JSON schema subschemas (such as `additionalProperties: false`) that
 * NVIDIA NIM and strict vLLM endpoints reject during tool-calling validation.
 */
export function sanitizeSchemaForNim(value: unknown): unknown {
  return sanitizeToolSchema(value, false)
}

const GEMINI_ALLOWED_TYPES = new Set(['STRING', 'NUMBER', 'INTEGER', 'BOOLEAN', 'ARRAY', 'OBJECT', 'string', 'number', 'integer', 'boolean', 'array', 'object'])

/**
 * Normalizes a JSON schema into the strict protobuf subset accepted by Google Gemini
 * `functionDeclarations` (strips `additionalProperties`, `$schema`, validators, converts
 * `oneOf` -> `anyOf` and empty nested `object` maps -> `string` JSON map fields).
 */
export function sanitizeSchemaForGemini(value: unknown): unknown {
  if (!value || typeof value !== 'object') {
    return typeof value === 'boolean' ? { type: 'object' } : value
  }
  if (Array.isArray(value)) {
    return value.map(sanitizeSchemaForGemini)
  }

  const obj = value as Record<string, unknown>
  const out: Record<string, unknown> = {}

  let rawType = obj.type
  if (Array.isArray(rawType)) {
    const nonNull = rawType.filter((t): t is string => typeof t === 'string' && t !== 'null')
    rawType = nonNull[0] ?? 'string'
    if (rawType !== obj.type && (obj.type as unknown[]).includes('null')) {
      out.nullable = true
    }
  }
  if (typeof rawType === 'string' && GEMINI_ALLOWED_TYPES.has(rawType)) {
    out.type = rawType.toLowerCase()
  }
  if (typeof obj.description === 'string' && obj.description.trim()) {
    out.description = obj.description.length > 240 ? `${obj.description.slice(0, 237)}...` : obj.description
  }
  if (typeof obj.nullable === 'boolean') {
    out.nullable = obj.nullable
  }
  if (obj.format === 'enum' || obj.format === 'date-time') {
    out.format = obj.format
  }
  if (Array.isArray(obj.enum) && obj.enum.length > 0) {
    out.enum = obj.enum.filter((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean').map(String)
    if (!out.type) out.type = 'string'
  } else if (obj.const !== undefined) {
    out.enum = [String(obj.const)]
    if (!out.type) out.type = 'string'
  }
  if (obj.items !== undefined) {
    out.items = sanitizeSchemaForGemini(obj.items)
  }
  const branches = Array.isArray(obj.anyOf) ? obj.anyOf : Array.isArray(obj.oneOf) ? obj.oneOf : undefined
  if (branches && branches.length > 0) {
    const cleanBranches = branches
      .filter((b) => !(b && typeof b === 'object' && (b as { type?: unknown }).type === 'null'))
      .map(sanitizeSchemaForGemini)
    if (cleanBranches.length === 1 && cleanBranches[0] && typeof cleanBranches[0] === 'object') {
      Object.assign(out, cleanBranches[0] as Record<string, unknown>)
      if (cleanBranches.length < branches.length) out.nullable = true
    } else if (cleanBranches.length > 1) {
      out.anyOf = cleanBranches
    }
  }
  if (obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)) {
    const propsOut: Record<string, unknown> = {}
    for (const [propKey, propVal] of Object.entries(obj.properties as Record<string, unknown>)) {
      const cleanedProp = sanitizeSchemaForGemini(propVal) as Record<string, unknown> | undefined
      if (cleanedProp && typeof cleanedProp === 'object') {
        // Gemini rejects nested OBJECT fields without declared non-empty properties (e.g. free-form env/headers maps)
        if (
          cleanedProp.type === 'object' &&
          (!cleanedProp.properties ||
            typeof cleanedProp.properties !== 'object' ||
            Object.keys(cleanedProp.properties as Record<string, unknown>).length === 0)
        ) {
          propsOut[propKey] = {
            type: 'string',
            description: `${typeof cleanedProp.description === 'string' ? cleanedProp.description : propKey} (JSON key/value object string)`,
          }
        } else {
          propsOut[propKey] = cleanedProp
        }
      }
    }
    if (Object.keys(propsOut).length > 0) {
      out.properties = propsOut
      if (!out.type) out.type = 'object'
    }
  }
  if (Array.isArray(obj.required) && out.properties) {
    const propKeys = new Set(Object.keys(out.properties as Record<string, unknown>))
    const validReq = obj.required.filter((k): k is string => typeof k === 'string' && propKeys.has(k))
    if (validReq.length > 0) out.required = validReq
  }
  return out
}
