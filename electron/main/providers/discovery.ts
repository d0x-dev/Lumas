import type { ModelOption, ProviderRecord } from '../../../src/shared/contracts'
import type { DecryptedProvider, LumasDatabase } from '../db'
import { getProviderPreset, type ListingStrategy } from './catalog'
import {
  buildAnthropicEndpoint,
  buildGeminiBaseUrl,
  buildOpenAiEndpoint,
  buildProviderHeaders,
  readModelPages,
  resolveProviderBaseUrl,
  toHttpStatusError,
} from './http'

const NON_CHAT_MODEL_PATTERN = /(embed|rerank|nvclip|gliner|detector|guard|safety|translate|calibration)/i

/**
 * Remembers SDK routing discovered from OpenCode Zen / Go catalogs
 * (`@ai-sdk/openai` models use OpenAI `/responses`, whereas compatible ones use `/chat/completions`).
 */
const opencodeSdkByModel = new Map<string, string>()

export function shouldUseResponsesApi(provider: DecryptedProvider, modelId: string): boolean {
  const kind = provider.record.kind
  if (kind === 'openai_codex') return true

  const cachedSdk = opencodeSdkByModel.get(`${kind}:${modelId}`)
  if (cachedSdk === '@ai-sdk/openai') return true
  if (cachedSdk === '@ai-sdk/openai-compatible') return false

  if (kind === 'opencode_zen' || kind === 'opencode_go') {
    return /^(gpt-5|o1|o3|o4|codex)/i.test(modelId)
  }
  if (kind === 'openai' || kind === 'openai_api') {
    return /\bcodex\b/i.test(modelId)
  }
  return false
}

export function choosePreferredChatModelId(models: ModelOption[]): string | undefined {
  if (models.length === 0) return undefined
  const freeCandidate = models.find(
    (model) => /:free\b|\(free\)/i.test(model.id) && !NON_CHAT_MODEL_PATTERN.test(model.id),
  )
  if (freeCandidate) return freeCandidate.id
  const chatCandidate = models.find((model) => !NON_CHAT_MODEL_PATTERN.test(model.id))
  return (chatCandidate ?? models[0]).id
}

function finalizeDiscoveredModels(provider: DecryptedProvider, models: ModelOption[]): ModelOption[] {
  const preset = getProviderPreset(provider.record.kind)
  const excluded = preset.excludedModelIds
  const seen = new Set<string>()
  const result: ModelOption[] = []

  for (const model of models) {
    const id = model.id.trim()
    if (!id || seen.has(id)) continue
    if (excluded?.has(id)) continue
    seen.add(id)
    result.push({ ...model, id, name: model.name?.trim() || id, providerId: provider.record.id })
  }
  return result
}

async function discoverAnthropicModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  if (!provider.apiKey) {
    throw new Error('Anthropic API key is required')
  }
  const url = buildAnthropicEndpoint(resolveProviderBaseUrl(provider), '/models')
  const headers = buildProviderHeaders(provider, {
    'x-api-key': provider.apiKey,
    'anthropic-version': '2023-06-01',
  })
  interface AnthropicModelItem {
    id?: string
    display_name?: string
  }
  interface AnthropicModelPage {
    data?: AnthropicModelItem[]
    has_more?: boolean
    last_id?: string
  }
  const items = await readModelPages<AnthropicModelPage, AnthropicModelItem>(
    url,
    headers,
    signal,
    'after_id',
    (page) => ({
      items: page.data,
      next: page.has_more ? page.last_id || page.data?.at(-1)?.id || '' : undefined,
    }),
  )
  return items
    .filter((m): m is AnthropicModelItem & { id: string } => Boolean(m?.id))
    .map((m) => ({
      id: m.id,
      name: m.display_name || m.id,
      providerId: provider.record.id,
      capabilities: {
        streaming: true,
        tools: true,
      },
    }))
}

async function discoverGeminiModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  if (!provider.apiKey) {
    throw new Error('Google Gemini API key is required')
  }
  const baseUrl = buildGeminiBaseUrl(resolveProviderBaseUrl(provider))
  const headers = buildProviderHeaders(provider, { 'x-goog-api-key': provider.apiKey })
  interface GeminiModelItem {
    name?: string
    displayName?: string
    inputTokenLimit?: number
    supportedGenerationMethods?: string[]
  }
  const items = await readModelPages<{ models?: GeminiModelItem[]; nextPageToken?: string }, GeminiModelItem>(
    `${baseUrl}/models`,
    headers,
    signal,
    'pageToken',
    (page) => ({
      items: page.models ?? [],
      next: page.nextPageToken || undefined,
    }),
  )
  return items
    .filter((m) => Boolean(m?.name))
    .map((m) => {
      const cleanId = (m.name || '').replace(/^models\//, '')
      const methods = m.supportedGenerationMethods || []
      const capabilities: ModelOption['capabilities'] = {}
      if (methods.includes('streamGenerateContent')) capabilities.streaming = true
      return {
        id: cleanId,
        name: m.displayName || cleanId,
        providerId: provider.record.id,
        contextWindow: typeof m.inputTokenLimit === 'number' ? m.inputTokenLimit : undefined,
        capabilities,
      }
    })
}

interface RawOpenAiModelItem {
  id?: string
  model_id?: string
  model?: string
  name?: string
  display_name?: string
  context_length?: number
  context_window?: number
  max_context_length?: number
  supported_parameters?: string[]
  top_provider?: { context_length?: number }
  architecture?: { input_modalities?: string[]; output_modalities?: string[] }
}

function mapOpenAiModelItem(
  item: RawOpenAiModelItem,
  providerId: string,
  idField = 'id',
): ModelOption | null {
  const rec = item as Record<string, unknown>
  const rawId =
    (typeof rec[idField] === 'string' ? (rec[idField] as string) : undefined) ??
    item.id ??
    item.model_id ??
    item.model
  if (!rawId || !rawId.trim()) return null

  const capabilities: ModelOption['capabilities'] = {}
  if (Array.isArray(item.supported_parameters)) {
    if (item.supported_parameters.includes('tools')) capabilities.tools = true
    if (item.supported_parameters.includes('reasoning')) capabilities.reasoning = true
  }
  if (item.architecture) {
    if (Array.isArray(item.architecture.input_modalities)) {
      capabilities.input = item.architecture.input_modalities
    }
    if (Array.isArray(item.architecture.output_modalities)) {
      capabilities.output = item.architecture.output_modalities
    }
  }
  const contextWindow =
    item.context_length ?? item.context_window ?? item.max_context_length ?? item.top_provider?.context_length

  return {
    id: rawId.trim(),
    name: item.display_name || item.name || rawId.trim(),
    providerId,
    contextWindow: typeof contextWindow === 'number' ? contextWindow : undefined,
    capabilities,
  }
}

async function discoverStandardOpenAiModels(
  provider: DecryptedProvider,
  signal: AbortSignal,
  strategy: Extract<ListingStrategy, { mode: 'openai_models' }>,
): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const endpointUrl = new URL(buildOpenAiEndpoint(baseUrl, strategy.path ?? '/models', provider.record.kind))
  if (strategy.queryParams) {
    for (const [k, v] of Object.entries(strategy.queryParams)) {
      endpointUrl.searchParams.set(k, v)
    }
  }

  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })

  const items: RawOpenAiModelItem[] = []
  let nextUrl: string | undefined = endpointUrl.toString()
  const seenUrls = new Set<string>()
  let pageCount = 0

  while (nextUrl && !seenUrls.has(nextUrl) && pageCount < 15) {
    seenUrls.add(nextUrl)
    pageCount++

    const response = await fetch(nextUrl, { headers, signal, redirect: 'error' })
    if (!response.ok) throw await toHttpStatusError(response)
    const payload = (await response.json()) as
      | RawOpenAiModelItem[]
      | {
          data?: RawOpenAiModelItem[]
          models?: RawOpenAiModelItem[]
          result?: RawOpenAiModelItem[]
          has_more?: boolean
          last_id?: string
          next_page?: number | string | null
          next?: string | null
          [key: string]: unknown
        }

    let pageItems: RawOpenAiModelItem[] | undefined
    if (Array.isArray(payload)) {
      pageItems = payload
      nextUrl = undefined
    } else {
      const explicitField = strategy.collectionField
      if (explicitField && Array.isArray(payload[explicitField])) {
        pageItems = payload[explicitField] as RawOpenAiModelItem[]
      } else {
        pageItems = payload.data ?? payload.models ?? payload.result
      }
      if (!Array.isArray(pageItems)) {
        throw new Error('Provider returned an invalid model catalog.')
      }

      if (strategy.paginate) {
        const currentPageUrl: string = nextUrl
        const withParam = (key: string, val: string) => {
          const parsedPage = new URL(currentPageUrl)
          parsedPage.searchParams.set(key, val)
          return parsedPage.toString()
        }
        if (typeof payload.next === 'string' && payload.next) {
          const nextPage = new URL(payload.next, currentPageUrl)
          if (nextPage.origin !== endpointUrl.origin) throw new Error('Model catalog returned a pagination URL on another origin.')
          nextUrl = nextPage.toString()
        } else if (payload.next_page) {
          nextUrl = withParam('page', String(payload.next_page))
        } else if (payload.has_more && pageItems.length > 0) {
          const cursor = payload.last_id || pageItems.at(-1)?.id
          nextUrl = cursor ? withParam('after', cursor) : undefined
        } else if (strategy.queryParams?.per_page) {
          const perPage = Number(strategy.queryParams.per_page)
          if (Number.isFinite(perPage) && perPage > 0 && pageItems.length >= perPage) {
            const currentPage = Number(new URL(currentPageUrl).searchParams.get('page') || '1')
            nextUrl = withParam('page', String(currentPage + 1))
          } else {
            nextUrl = undefined
          }
        } else {
          nextUrl = undefined
        }
      } else {
        nextUrl = undefined
      }
    }

    items.push(...pageItems)
  }

  const mapped: ModelOption[] = []
  for (const item of items) {
    const model = mapOpenAiModelItem(item, provider.record.id, strategy.idField ?? 'id')
    if (model) mapped.push(model)
  }

  if (strategy.includeAdditional && strategy.includeAdditional.length > 0) {
    const existingIds = new Set(mapped.map((m) => m.id))
    const extras: ModelOption[] = strategy.includeAdditional
      .filter((extraId) => !existingIds.has(extraId))
      .map((extraId) => ({
        id: extraId,
        name: extraId,
        providerId: provider.record.id,
        capabilities: {},
      }))
    return [...extras, ...mapped]
  }

  return mapped
}

async function discoverDeepInfraModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const parsed = new URL(baseUrl)
  const listUrl =
    parsed.hostname === 'api.deepinfra.com'
      ? 'https://api.deepinfra.com/models/list'
      : `${parsed.origin}/models/list`

  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })
  const response = await fetch(listUrl, { headers, signal, redirect: 'error' })
  if (!response.ok) throw await toHttpStatusError(response)
  const payload = (await response.json()) as Array<{
    model_name?: string
    id?: string
    reported_type?: string
    type?: string
    deprecated?: unknown
    max_tokens?: number
  }>
  if (!Array.isArray(payload)) {
    throw new Error('DeepInfra returned an invalid model catalog.')
  }

  return payload
    .filter((item) => {
      const modelType = item.reported_type ?? item.type
      return (!modelType || modelType === 'text-generation') && item.deprecated == null && Boolean(item.model_name || item.id)
    })
    .map((item) => {
      const id = String(item.model_name || item.id)
      return {
        id,
        name: id,
        providerId: provider.record.id,
        contextWindow: typeof item.max_tokens === 'number' ? item.max_tokens : undefined,
        capabilities: {},
      }
    })
}

async function discoverTogetherModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const url = buildOpenAiEndpoint(baseUrl, '/models', provider.record.kind)
  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })
  const response = await fetch(url, { headers, signal, redirect: 'error' })
  if (!response.ok) throw await toHttpStatusError(response)
  const payload = (await response.json()) as
    | Array<{ id?: string; display_name?: string; type?: string; context_length?: number }>
    | { data?: Array<{ id?: string; display_name?: string; type?: string; context_length?: number }> }

  const list = Array.isArray(payload) ? payload : payload.data ?? []
  return list
    .filter((item) => Boolean(item.id) && (!item.type || item.type === 'chat'))
    .map((item) => ({
      id: String(item.id),
      name: item.display_name || String(item.id),
      providerId: provider.record.id,
      contextWindow: typeof item.context_length === 'number' ? item.context_length : undefined,
      capabilities: {},
    }))
}

async function discoverXaiModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const url = buildOpenAiEndpoint(baseUrl, '/language-models', provider.record.kind)
  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })
  const response = await fetch(url, { headers, signal, redirect: 'error' })
  if (!response.ok) throw await toHttpStatusError(response)
  const payload = (await response.json()) as {
    models?: Array<{ id?: string; aliases?: string[]; max_prompt_length?: number }>
    data?: RawOpenAiModelItem[]
  }
  const models: ModelOption[] = []
  for (const m of payload.models ?? []) {
    if (m.id) {
      models.push({
        id: m.id,
        name: m.id,
        providerId: provider.record.id,
        contextWindow: typeof m.max_prompt_length === 'number' ? m.max_prompt_length : undefined,
        capabilities: {},
      })
    }
    for (const alias of m.aliases ?? []) {
      if (alias) {
        models.push({
          id: alias,
          name: `${alias} (alias -> ${m.id ?? alias})`,
          providerId: provider.record.id,
          capabilities: {},
        })
      }
    }
  }
  if (models.length === 0 && Array.isArray(payload.data)) {
    for (const item of payload.data) {
      const mapped = mapOpenAiModelItem(item, provider.record.id)
      if (mapped) models.push(mapped)
    }
  }
  return models
}

async function discoverClinePassModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const url = buildOpenAiEndpoint(baseUrl, '/ai/cline/recommended-models', provider.record.kind)
  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })
  const response = await fetch(url, { headers, signal, redirect: 'error' })
  if (!response.ok) throw await toHttpStatusError(response)
  const payload = (await response.json()) as Record<string, unknown>

  const out: ModelOption[] = []
  const appendItems = (raw: unknown) => {
    if (!Array.isArray(raw)) return
    for (const entry of raw) {
      if (typeof entry === 'string') {
        out.push({ id: entry, name: entry, providerId: provider.record.id, capabilities: {} })
      } else if (entry && typeof entry === 'object') {
        const mapped = mapOpenAiModelItem(entry as RawOpenAiModelItem, provider.record.id)
        if (mapped) out.push(mapped)
      }
    }
  }

  if (Array.isArray(payload)) {
    appendItems(payload)
  } else {
    appendItems(payload.recommendedModels)
    appendItems(payload.models)
    appendItems(payload.data)
    appendItems(payload.free)
    for (const val of Object.values(payload)) {
      if (Array.isArray(val)) appendItems(val)
    }
  }
  return out
}

async function discoverOpenCodeModels(
  provider: DecryptedProvider,
  signal: AbortSignal,
  section: 'opencode' | 'opencode-go',
): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const parsed = new URL(baseUrl)
  const catalogUrl =
    parsed.hostname === 'opencode.ai' ? 'https://models.opencode.ai/api.json' : `${parsed.origin}/api.json`

  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })
  const response = await fetch(catalogUrl, { headers, signal, redirect: 'error' })
  if (!response.ok) throw await toHttpStatusError(response)
  const payload = (await response.json()) as Record<
    string,
    {
      npm?: string
      models?: Record<
        string,
        {
          id?: string
          name?: string
          status?: string
          tool_call?: boolean
          reasoning?: boolean
          limit?: { context?: number }
          provider?: { npm?: string }
        }
      >
    }
  >

  const sectionData = payload[section] ?? payload.opencode ?? payload['opencode-go']
  const sectionModels = sectionData?.models ?? {}
  const defaultNpm = sectionData?.npm
  const models: ModelOption[] = []

  for (const [key, item] of Object.entries(sectionModels)) {
    if (item.status === 'alpha' || item.status === 'deprecated') continue
    const id = (item.id || key).trim()
    if (!id) continue
    const sdk = item.provider?.npm || defaultNpm
    if (sdk) {
      opencodeSdkByModel.set(`${provider.record.kind}:${id}`, sdk)
    }
    const capabilities: ModelOption['capabilities'] = {}
    if (item.tool_call === true) capabilities.tools = true
    if (item.reasoning === true) capabilities.reasoning = true

    models.push({
      id,
      name: item.name || id,
      providerId: provider.record.id,
      contextWindow: typeof item.limit?.context === 'number' ? item.limit.context : undefined,
      capabilities,
    })
  }
  return models
}

async function discoverCloudflareModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const aiRoot = baseUrl.endsWith('/v1') ? baseUrl.slice(0, -3) : baseUrl
  const searchUrl = `${aiRoot}/models/search?format=openrouter`
  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })
  const response = await fetch(searchUrl, { headers, signal, redirect: 'error' })
  if (!response.ok) throw await toHttpStatusError(response)
  const payload = (await response.json()) as {
    result?: RawOpenAiModelItem[]
    data?: RawOpenAiModelItem[]
  }
  const items = payload.result ?? payload.data ?? []
  const models: ModelOption[] = []
  for (const item of items) {
    const mapped = mapOpenAiModelItem(item, provider.record.id)
    if (mapped) models.push(mapped)
  }
  return models
}

async function discoverAlibabaModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const origin = new URL(resolveProviderBaseUrl(provider)).origin
  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })

  const out: ModelOption[] = []
  for (let pageNo = 1; pageNo <= 5; pageNo++) {
    const url = `${origin}/api/v1/models?page_no=${pageNo}&page_size=100&features=function-calling&supports=inference`
    const response = await fetch(url, { headers, signal, redirect: 'error' })
    if (!response.ok) throw await toHttpStatusError(response)
    const payload = (await response.json()) as {
      output?: { models?: RawOpenAiModelItem[] }
      data?: RawOpenAiModelItem[]
    }
    const pageModels = payload.output?.models ?? payload.data ?? []
    for (const item of pageModels) {
      const mapped = mapOpenAiModelItem(item, provider.record.id, 'model_id')
      if (mapped) out.push(mapped)
    }
    if (pageModels.length < 100) break
  }
  return out
}

async function discoverOllamaModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const clean = resolveProviderBaseUrl(provider)
  const root = clean.endsWith('/v1') ? clean.slice(0, -3) : clean
  const headers = buildProviderHeaders(provider, {
    ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
  })
  const response = await fetch(`${root}/api/tags`, { headers, signal, redirect: 'error' })
  if (!response.ok) throw await toHttpStatusError(response)
  const payload = (await response.json()) as {
    models?: Array<{ name?: string; model?: string }>
  }
  return (payload.models ?? [])
    .map((m) => (m.name || m.model || '').trim())
    .filter(Boolean)
    .map((id) => ({
      id,
      name: id,
      providerId: provider.record.id,
      capabilities: {},
    }))
}

async function discoverVertexModels(provider: DecryptedProvider, signal: AbortSignal): Promise<ModelOption[]> {
  const baseUrl = resolveProviderBaseUrl(provider)
  const host = new URL(baseUrl).hostname
  if (host === '127.0.0.1' || host === 'localhost') {
    return discoverStandardOpenAiModels(provider, signal, { mode: 'openai_models' })
  }
  const knownModels = ['google/gemini-2.5-pro', 'google/gemini-2.5-flash', 'google/gemini-2.5-flash-lite']
  return knownModels.map((id) => ({
    id,
    name: id,
    providerId: provider.record.id,
    capabilities: {},
  }))
}

export async function discoverModelsByStrategy(
  provider: DecryptedProvider,
  signal: AbortSignal,
): Promise<ModelOption[]> {
  const preset = getProviderPreset(provider.record.kind)
  const strategy = preset.listing

  let raw: ModelOption[]
  switch (strategy.mode) {
    case 'anthropic':
      raw = await discoverAnthropicModels(provider, signal)
      break
    case 'gemini':
      raw = await discoverGeminiModels(provider, signal)
      break
    case 'deepinfra':
      raw = await discoverDeepInfraModels(provider, signal)
      break
    case 'together':
      raw = await discoverTogetherModels(provider, signal)
      break
    case 'xai':
      raw = await discoverXaiModels(provider, signal)
      break
    case 'cline_pass':
      raw = await discoverClinePassModels(provider, signal)
      break
    case 'opencode':
      raw = await discoverOpenCodeModels(provider, signal, strategy.section)
      break
    case 'cloudflare':
      raw = await discoverCloudflareModels(provider, signal)
      break
    case 'alibaba':
      raw = await discoverAlibabaModels(provider, signal)
      break
    case 'ollama':
      raw = await discoverOllamaModels(provider, signal)
      break
    case 'vertex':
      raw = await discoverVertexModels(provider, signal)
      break
    case 'none':
      return []
    case 'openai_models':
    default:
      raw = await discoverStandardOpenAiModels(provider, signal, strategy)
      break
  }

  return finalizeDiscoveredModels(provider, raw)
}

interface LocalProbeTarget {
  kind: 'ollama' | 'lmstudio' | 'llamacpp'
  baseUrl: string
  probeUrl: string
}

const LOCAL_PROBES: readonly LocalProbeTarget[] = [
  { kind: 'ollama', baseUrl: 'http://127.0.0.1:11434', probeUrl: 'http://127.0.0.1:11434/api/tags' },
  { kind: 'lmstudio', baseUrl: 'http://127.0.0.1:1234', probeUrl: 'http://127.0.0.1:1234/v1/models' },
  { kind: 'llamacpp', baseUrl: 'http://127.0.0.1:8080', probeUrl: 'http://127.0.0.1:8080/v1/models' },
]

/**
 * Probes local inference servers (Ollama, LM Studio, llama.cpp) and automatically
 * enables matching local presets + caches their installed models without overwriting
 * user-customized endpoints.
 */
export async function detectAndSyncLocalProviders(db: LumasDatabase): Promise<ProviderRecord[]> {
  await Promise.all(
    LOCAL_PROBES.map(async (target) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 1500)
      try {
        const res = await fetch(target.probeUrl, { signal: controller.signal, redirect: 'error' })
        if (!res.ok) return

        const providers = db.listProviders()
        const existing =
          providers.find((p) => p.id === `preset-${target.kind}`) ??
          providers.find((p) => p.kind === target.kind)
        if (!existing) return

        const parsedHost = URL.canParse(existing.baseUrl) ? new URL(existing.baseUrl).hostname : ''
        if (parsedHost && parsedHost !== '127.0.0.1' && parsedHost !== 'localhost') {
          return
        }

        const decrypted = db.getDecryptedProvider(existing.id)
        if (!decrypted) return

        const discovered = await discoverModelsByStrategy(
          { ...decrypted, record: { ...decrypted.record, baseUrl: existing.baseUrl || target.baseUrl } },
          controller.signal,
        ).catch(() => [])

        if (discovered.length > 0) {
          db.replaceDiscoveredModels(existing.id, discovered)
        }

        const nextModelId = existing.modelId.trim() || choosePreferredChatModelId(discovered) || existing.modelId
        if (!existing.enabled || nextModelId !== existing.modelId) {
          db.saveProvider({
            id: existing.id,
            name: existing.name,
            kind: existing.kind,
            baseUrl: existing.baseUrl || target.baseUrl,
            modelId: nextModelId,
            enabled: true,
            accountId: existing.accountId,
            region: existing.region,
            customHeaders: decrypted.customHeaders,
          })
        }
      } catch {
        // Local runtime is offline; silently leave preset disabled until needed
      } finally {
        clearTimeout(timer)
      }
    }),
  )

  return db.listProviders()
}
