import type { IntelligenceLevel, ModelOption } from '../../../src/shared/contracts'
import type { DecryptedProvider } from '../db'
import { getProviderPreset, type ProviderPreset } from './catalog'
import {
  choosePreferredChatModelId,
  detectAndSyncLocalProviders,
  discoverModelsByStrategy,
  shouldUseResponsesApi,
} from './discovery'
import {
  buildAnthropicEndpoint,
  buildGeminiBaseUrl,
  buildOpenAiEndpoint,
  buildProviderHeaders,
  combineSignals,
  consumeSse,
  isPayloadTooLargeError,
  isReasoningParamError,
  isResponsesEndpointHint,
  resolveProviderBaseUrl,
  sanitizeSchemaForGemini,
  sanitizeToolSchema,
  toHttpStatusError,
  validateHttpUrl,
} from './http'
import { executeWithProviderResilience, getProviderApiKeys, HttpStatusError } from './resilience'
import { streamOpenAiResponses } from './responses'

export { composeProviderBaseUrl, validateHttpUrl } from './http'
export { choosePreferredChatModelId, detectAndSyncLocalProviders } from './discovery'

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export interface AdapterToolCall {
  id: string
  name: string
  argumentsJson: string
}

export interface AdapterImagePart {
  mimeType: string
  base64Data: string
}

export type AdapterMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: AdapterImagePart[] }
  | { role: 'assistant'; content: string; toolCalls?: AdapterToolCall[] }
  | { role: 'tool'; toolCallId: string; toolName: string; content: string }

export interface StreamChatRequest {
  provider: DecryptedProvider
  modelId: string
  messages: AdapterMessage[]
  tools: ToolDefinition[]
  intelligence: IntelligenceLevel
  signal: AbortSignal
  timeoutMs?: number
  maxTokens?: number
}

export interface AdapterCompletion {
  content: string
  thinking?: string
  toolCalls: AdapterToolCall[]
  finishReason?: string
  toolsDisabled?: boolean
  usage?: {
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
  }
}

export interface StreamChatCallbacks {
  onDelta: (delta: string) => void
  onThinkingDelta?: (delta: string) => void
}

export type StreamChatListener = ((delta: string) => void) | StreamChatCallbacks

function resolveStreamCallbacks(listener: StreamChatListener): Required<StreamChatCallbacks> {
  if (typeof listener === 'function') {
    return { onDelta: listener, onThinkingDelta: () => undefined }
  }
  return {
    onDelta: listener.onDelta,
    onThinkingDelta: listener.onThinkingDelta ?? (() => undefined),
  }
}

function findPartialTagStart(text: string, tag: string): number {
  const maxOverlap = Math.min(text.length, tag.length - 1)
  for (let len = maxOverlap; len > 0; len--) {
    if (text.endsWith(tag.slice(0, len))) {
      return text.length - len
    }
  }
  return -1
}

function createThinkTagSplitter(
  onText: (delta: string) => void,
  onThinking: (delta: string) => void,
): { push: (chunk: string) => void; flush: () => void } {
  const OPEN_TAG = '<think>'
  const CLOSE_TAG = '</think>'
  let buffer = ''
  let insideThink = false
  let emittedText = false
  let trimLeadingNewlinesAfterThink = false

  const emitText = (chunk: string) => {
    let out = chunk
    if (trimLeadingNewlinesAfterThink) {
      out = out.replace(/^\s+/, '')
      if (!out) return
      trimLeadingNewlinesAfterThink = false
    }
    if (out) {
      emittedText = true
      onText(out)
    }
  }

  const drain = (final: boolean) => {
    while (buffer.length > 0) {
      const targetTag = insideThink ? CLOSE_TAG : OPEN_TAG
      const idx = buffer.indexOf(targetTag)
      if (idx >= 0) {
        const before = buffer.slice(0, idx)
        if (before) {
          if (insideThink) onThinking(before)
          else emitText(before)
        }
        buffer = buffer.slice(idx + targetTag.length)
        if (insideThink && !emittedText) {
          trimLeadingNewlinesAfterThink = true
        }
        insideThink = !insideThink
        continue
      }

      if (!final) {
        const partialIdx = findPartialTagStart(buffer, targetTag)
        const safeLen = partialIdx >= 0 ? partialIdx : buffer.length
        if (safeLen > 0) {
          const safe = buffer.slice(0, safeLen)
          buffer = buffer.slice(safeLen)
          if (insideThink) onThinking(safe)
          else emitText(safe)
        }
        break
      }

      const rest = buffer
      buffer = ''
      if (insideThink) onThinking(rest)
      else emitText(rest)
    }
  }

  return {
    push(chunk: string) {
      if (!chunk) return
      buffer += chunk
      drain(false)
    },
    flush() {
      drain(true)
    },
  }
}

const MAX_OPENAI_TOOLS = 96
const MAX_OPENAI_TOOLS_BYTES = 100_000

function sanitizeToolList(
  tools: ToolDefinition[],
  compact: boolean,
  maxTools: number,
  maxTotalBytes: number,
): ToolDefinition[] {
  if (tools.length === 0) return tools
  const builtins = tools.filter((tool) => !tool.name.startsWith('mcp__'))
  const mcps = tools.filter((tool) => tool.name.startsWith('mcp__'))
  const ordered = [...builtins, ...mcps].slice(0, Math.max(1, maxTools))

  const mapped = ordered.map((tool) => ({
    ...tool,
    description:
      compact && tool.description.length > 140 ? `${tool.description.slice(0, 137)}...` : tool.description,
    parameters: (sanitizeToolSchema(tool.parameters, compact) as Record<string, unknown>) || {
      type: 'object',
      properties: {},
    },
  }))

  let kept = mapped
  while (kept.length > builtins.length && JSON.stringify(kept).length > maxTotalBytes) {
    kept = kept.slice(0, kept.length - 1)
  }
  return kept
}

function sanitizeToolsForProvider(
  _provider: DecryptedProvider,
  tools: ToolDefinition[],
  options?: { compact?: boolean; maxTools?: number; maxTotalBytes?: number },
): ToolDefinition[] {
  if (tools.length === 0) return tools
  const maxTools = options?.maxTools ?? MAX_OPENAI_TOOLS
  const maxTotalBytes = options?.maxTotalBytes ?? MAX_OPENAI_TOOLS_BYTES
  const compact = options?.compact ?? false

  const initial = sanitizeToolList(tools, compact, maxTools, maxTotalBytes)
  if (!compact && (tools.length > maxTools || JSON.stringify(initial).length > maxTotalBytes)) {
    return sanitizeToolList(tools, true, maxTools, maxTotalBytes)
  }
  return initial
}

function trimOversizedUserSkillsBlock(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const marker = '\n\nMy request\n\n'
  const idx = text.lastIndexOf(marker)
  if (idx >= 0 && text.startsWith('My enabled skills\n\n')) {
    const requestPart = text.slice(idx)
    const remaining = Math.max(400, maxChars - requestPart.length - 64)
    return `${text.slice(0, remaining)}\n… [skills truncated for size limit]${requestPart}`
  }
  return `${text.slice(0, Math.max(500, maxChars - 32))}\n… [truncated]`
}

function compactMessagesForBudget(messages: AdapterMessage[], maxTotalChars = 48_000): AdapterMessage[] {
  if (messages.length <= 2) {
    return messages.map((msg) =>
      msg.role === 'user' ? { ...msg, content: trimOversizedUserSkillsBlock(msg.content, maxTotalChars) } : msg,
    )
  }
  const result: AdapterMessage[] = []
  const first = messages[0]
  let budget = maxTotalChars
  if (first.role === 'system') {
    const sysText = first.content.length > 16_000 ? `${first.content.slice(0, 15_960)}\n…` : first.content
    result.push({ role: 'system', content: sysText })
    budget -= sysText.length
  }

  const startIndex = first.role === 'system' ? 1 : 0
  const tailRaw = messages.slice(startIndex)
  const keptReversed: AdapterMessage[] = []
  for (let i = tailRaw.length - 1; i >= 0; i--) {
    const msg = tailRaw[i]
    const isLatest = i === tailRaw.length - 1
    if (msg.role === 'user') {
      const content = isLatest
        ? trimOversizedUserSkillsBlock(msg.content, Math.min(20_000, Math.max(4_000, budget)))
        : trimOversizedUserSkillsBlock(msg.content, 4_000)
      if (isLatest || budget - content.length >= 0) {
        keptReversed.push({ ...msg, content })
        budget -= content.length
      } else {
        break
      }
    } else if (msg.role === 'assistant') {
      const content = msg.content.length > 4_000 ? `${msg.content.slice(0, 3_960)}\n…` : msg.content
      if (budget - content.length < 0 && keptReversed.length > 0) break
      keptReversed.push({ ...msg, content })
      budget -= content.length
    } else if (msg.role === 'tool') {
      const content = msg.content.length > 3_000 ? `${msg.content.slice(0, 2_960)}\n…` : msg.content
      if (budget - content.length < 0 && keptReversed.length > 0) break
      keptReversed.push({ ...msg, content })
      budget -= content.length
    }
  }
  const chronological = keptReversed.reverse()
  while (chronological.length > 1 && chronological[0].role !== 'user') {
    chronological.shift()
  }
  return [...result, ...chronological]
}

function mapOpenAiReasoningEffort(intelligence: IntelligenceLevel, maxEffort?: 'high'): string | undefined {
  if (intelligence === 'medium') return 'medium'
  if (intelligence === 'high' || intelligence === 'ultra') {
    return maxEffort ?? 'high'
  }
  return undefined
}

function applyOpenAiReasoningOptions(
  body: Record<string, unknown>,
  preset: ProviderPreset,
  modelId: string,
  intelligence: IntelligenceLevel,
): void {
  const style = preset.reasoningStyle
  if (style.mode === 'none') return

  const isOfficialOpenAi =
    preset.kind === 'openai' || preset.kind === 'openai_api' || preset.kind === 'openai_codex'
  if (isOfficialOpenAi && !/^(o1|o3|o4|gpt-5|codex)/i.test(modelId)) {
    return
  }

  const enabled = intelligence !== 'low'

  switch (style.mode) {
    case 'effort': {
      const field = style.field ?? 'reasoning_effort'
      if (!enabled) {
        if (style.disabledValue !== undefined) {
          body[field] = style.disabledValue
        }
        return
      }
      const mapped = mapOpenAiReasoningEffort(intelligence, style.maxEffort)
      body[field] = mapped ?? style.enabledValue ?? 'medium'
      return
    }
    case 'reasoning_object': {
      if (!enabled) return
      const effort = mapOpenAiReasoningEffort(intelligence)
      if (effort) {
        body.reasoning = { effort }
      }
      return
    }
    case 'thinking_object': {
      if (enabled) {
        body.thinking = { type: 'enabled' }
      } else if (style.clearThinkingFalse) {
        body.thinking = { type: 'disabled' }
      }
      return
    }
    case 'chat_template': {
      if (!enabled) return
      const existing =
        body.chat_template_kwargs && typeof body.chat_template_kwargs === 'object'
          ? (body.chat_template_kwargs as Record<string, unknown>)
          : {}
      body.chat_template_kwargs = {
        ...existing,
        [style.field]: true,
      }
      return
    }
    case 'enable_thinking_body': {
      if (enabled) {
        body.enable_thinking = true
      }
      return
    }
    case 'reasoning_split': {
      if (enabled) {
        body.reasoning_split = true
      }
      return
    }
    case 'llamacpp_budget': {
      if (enabled) {
        body.reasoning_budget = -1
      }
      return
    }
  }
}

function toOpenAiMessages(messages: AdapterMessage[]): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: msg.content,
      }
    }
    if (msg.role === 'assistant') {
      const item: Record<string, unknown> = {
        role: 'assistant',
        content: msg.content || null,
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        item.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: tc.argumentsJson || '{}',
          },
        }))
      }
      return item
    }
    if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      return {
        role: 'user',
        content: [
          { type: 'text', text: msg.content },
          ...msg.images.map((img) => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.base64Data}` },
          })),
        ],
      }
    }
    return {
      role: msg.role,
      content: msg.content,
    }
  })
}

interface OpenAiDeltaPayload {
  content?: string | null
  reasoning_content?: string | null
  reasoning?: string | null
  thinking?: string | null
  reasoning_details?: Array<{ text?: string | null }> | null
  tool_calls?: Array<{
    index?: number
    id?: string
    function?: { name?: string; arguments?: string }
  }>
}

function extractOpenAiReasoningText(
  delta: OpenAiDeltaPayload | undefined,
  primary?: 'reasoning' | 'reasoning_content',
): string | undefined {
  if (!delta) return undefined
  const direct =
    primary === 'reasoning'
      ? (delta.reasoning ?? delta.reasoning_content ?? delta.thinking)
      : (delta.reasoning_content ?? delta.reasoning ?? delta.thinking)
  if (direct) return direct
  if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length > 0) {
    const joined = delta.reasoning_details
      .map((entry) => entry?.text ?? '')
      .filter(Boolean)
      .join('')
    if (joined) return joined
  }
  return undefined
}

async function streamOpenAiChat(
  req: StreamChatRequest,
  callbacks: Required<StreamChatCallbacks>,
): Promise<AdapterCompletion> {
  const preset = getProviderPreset(req.provider.record.kind)
  const baseUrl = resolveProviderBaseUrl(req.provider)
  const headers = buildProviderHeaders(req.provider, {
    'Content-Type': 'application/json',
    ...(req.provider.apiKey ? { Authorization: `Bearer ${req.provider.apiKey}` } : {}),
  })

  if (shouldUseResponsesApi(req.provider, req.modelId)) {
    return streamOpenAiResponses(req, callbacks, {
      endpointUrl: buildOpenAiEndpoint(baseUrl, '/responses', req.provider.record.kind),
      headers,
      consumeSse,
      parseErrorBody: (res, chatReq) =>
        parseErrorBodyAdapter(res, chatReq),
      isReasoningParamError,
      sanitizeTools: (tools) => sanitizeToolsForProvider(req.provider, tools),
      effort: mapOpenAiReasoningEffort(req.intelligence),
    })
  }

  const url = buildOpenAiEndpoint(baseUrl, '/chat/completions', req.provider.record.kind)
  const tools = sanitizeToolsForProvider(req.provider, req.tools)

  const buildPayload = (options: {
    includeReasoning: boolean
    includeStreamOptions?: boolean
    toolsList?: ToolDefinition[]
    omitToolChoice?: boolean
    messagesOverride?: AdapterMessage[]
  }): Record<string, unknown> => {
    const activeTools = options.toolsList ?? tools
    const body: Record<string, unknown> = {
      model: req.modelId,
      messages: toOpenAiMessages(options.messagesOverride ?? req.messages),
      stream: true,
    }
    if (options.includeStreamOptions !== false && req.provider.record.kind !== 'mistral' && req.provider.record.kind !== 'mistral_codestral') {
      body.stream_options = { include_usage: true }
    }
    if (req.maxTokens) {
      if (req.provider.record.kind === 'openai' || req.provider.record.kind === 'openai_api') {
        body.max_completion_tokens = req.maxTokens
      } else {
        body.max_tokens = req.maxTokens
      }
    }
    if (activeTools.length > 0) {
      body.tools = activeTools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }))
      if (!options.omitToolChoice) {
        body.tool_choice = 'auto'
      }
    }
    if (options.includeReasoning) {
      applyOpenAiReasoningOptions(body, preset, req.modelId, req.intelligence)
    }
    return body
  }

  const sendPayload = (payload: Record<string, unknown>) =>
    fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: req.signal,
    })

  let toolsDisabled = false
  let response = await sendPayload(buildPayload({ includeReasoning: true }))

  if (!response.ok && (response.status === 400 || response.status === 404 || response.status === 413)) {
    let currentErr = await toHttpStatusError(response, {
      kind: req.provider.record.kind,
      baseUrl,
      modelId: req.modelId,
    })

    if (isResponsesEndpointHint(currentErr.status, currentErr.message)) {
      return streamOpenAiResponses(req, callbacks, {
        endpointUrl: buildOpenAiEndpoint(baseUrl, '/responses', req.provider.record.kind),
        headers,
        consumeSse,
        parseErrorBody: (res, chatReq) => parseErrorBodyAdapter(res, chatReq),
        isReasoningParamError,
        sanitizeTools: (list) => sanitizeToolsForProvider(req.provider, list),
        effort: mapOpenAiReasoningEffort(req.intelligence),
      })
    }

    let reasoningIncluded = true
    if (currentErr.status === 400 && isReasoningParamError(currentErr.message)) {
      reasoningIncluded = false
      const rejectStreamOpts = /stream_options|include_usage/i.test(currentErr.message)
      response = await sendPayload(
        buildPayload({
          includeReasoning: false,
          includeStreamOptions: !rejectStreamOpts,
        }),
      )
      if (!response.ok) {
        currentErr = await toHttpStatusError(response, {
          kind: req.provider.record.kind,
          baseUrl,
          modelId: req.modelId,
        })
        if (currentErr.status === 400 && /stream_options|include_usage/i.test(currentErr.message)) {
          response = await sendPayload(buildPayload({ includeReasoning: false, includeStreamOptions: false }))
          if (!response.ok) {
            currentErr = await toHttpStatusError(response, {
              kind: req.provider.record.kind,
              baseUrl,
              modelId: req.modelId,
            })
          }
        }
      }
    }

    const compactCoreTools = sanitizeToolsForProvider(
      req.provider,
      req.tools.filter((tool) => !tool.name.startsWith('mcp__')),
      { compact: true, maxTools: 24, maxTotalBytes: 24_000 },
    )

    if (!response.ok && isPayloadTooLargeError(currentErr.status, currentErr.message)) {
      const compactedMessages = compactMessagesForBudget(req.messages, 36_000)
      response = await sendPayload(
        buildPayload({
          includeReasoning: false,
          includeStreamOptions: false,
          toolsList: compactCoreTools,
          omitToolChoice: true,
          messagesOverride: compactedMessages,
        }),
      )
      if (!response.ok) {
        currentErr = await toHttpStatusError(response, {
          kind: req.provider.record.kind,
          baseUrl,
          modelId: req.modelId,
        })
      }
      if (!response.ok && !req.messages.some((m) => m.role === 'tool')) {
        const compactedNoTools = compactMessagesForBudget(req.messages, 20_000)
        const withNote: AdapterMessage[] = compactedNoTools[0]?.role === 'system'
          ? [
              {
                role: 'system',
                content: `${compactedNoTools[0].content}\n\nNote: This request exceeded payload limits with native tool schemas attached, so all workspace, shell, and browser tools are DISABLED for this response. Do NOT output fake JSON/XML tool calls or claim you accessed files, commands, or web pages; answer directly or ask to retry.`,
              },
              ...compactedNoTools.slice(1),
            ]
          : compactedNoTools
        toolsDisabled = true
        response = await sendPayload(
          buildPayload({
            includeReasoning: false,
            includeStreamOptions: false,
            toolsList: [],
            messagesOverride: withNote,
          }),
        )
      }
    } else if (!response.ok && currentErr.status === 400 && tools.length > 0) {
      response = await sendPayload(
        buildPayload({
          includeReasoning: false,
          includeStreamOptions: false,
          toolsList: compactCoreTools,
          omitToolChoice: true,
          messagesOverride: compactMessagesForBudget(req.messages, 48_000),
        }),
      )
      if (!response.ok) {
        currentErr = await toHttpStatusError(response, {
          kind: req.provider.record.kind,
          baseUrl,
          modelId: req.modelId,
        })
      }
      if (!response.ok && response.status === 400 && !req.messages.some((m) => m.role === 'tool')) {
        const compacted = compactMessagesForBudget(req.messages, 48_000)
        const withNote: AdapterMessage[] = compacted[0]?.role === 'system'
          ? [
              {
                role: 'system',
                content: `${compacted[0].content}\n\nNote: This model rejected native function-calling schemas (HTTP 400), so all workspace, shell, and browser tools are DISABLED for this response. Respond directly in plain text; do NOT output JSON/XML tool call objects or claim you ran tools, inspected web pages, or read network responses.`,
              },
              ...compacted.slice(1),
            ]
          : compacted
        toolsDisabled = true
        response = await sendPayload(
          buildPayload({
            includeReasoning: reasoningIncluded && !isReasoningParamError(currentErr.message),
            includeStreamOptions: false,
            toolsList: [],
            messagesOverride: withNote,
          }),
        )
      }
    } else if (!response.ok) {
      throw currentErr
    }
  }

  if (!response.ok) {
    throw await toHttpStatusError(response, {
      kind: req.provider.record.kind,
      baseUrl,
      modelId: req.modelId,
    })
  }

  const contentType = response.headers.get('content-type') || ''
  if (!contentType.includes('text/event-stream') && !response.body) {
    throw new Error('Provider returned an empty response stream')
  }

  if (contentType.includes('application/json')) {
    const json = (await response.json()) as {
      choices?: Array<{
        finish_reason?: string
        message?: OpenAiDeltaPayload
      }>
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
    }
    const choice = json.choices?.[0]
    let thinking = ''
    let content = ''
    const emitThink = (chunk: string) => {
      thinking += chunk
      callbacks.onThinkingDelta(chunk)
    }
    const rawReasoning = extractOpenAiReasoningText(choice?.message, preset.reasoningDeltaPrimary)
    if (rawReasoning) emitThink(rawReasoning)
    const splitter = createThinkTagSplitter(
      (chunk) => {
        content += chunk
        callbacks.onDelta(chunk)
      },
      emitThink,
    )
    if (choice?.message?.content) {
      splitter.push(choice.message.content)
      splitter.flush()
    }
    const toolCalls: AdapterToolCall[] = (choice?.message?.tool_calls || []).map((tc, index) => ({
      id: tc.id || `call_${index}`,
      name: tc.function?.name || '',
      argumentsJson: tc.function?.arguments || '{}',
    }))
    return {
      content,
      thinking: thinking || undefined,
      toolCalls,
      finishReason: choice?.finish_reason,
      usage: json.usage
        ? {
            promptTokens: json.usage.prompt_tokens,
            completionTokens: json.usage.completion_tokens,
            totalTokens: json.usage.total_tokens,
          }
        : undefined,
    }
  }

  if (!response.body) {
    throw new Error('Provider response did not include a readable stream')
  }

  let content = ''
  let thinking = ''
  let finishReason: string | undefined
  let usage: AdapterCompletion['usage']
  const toolMap = new Map<number, AdapterToolCall>()
  const emitThink = (chunk: string) => {
    thinking += chunk
    callbacks.onThinkingDelta(chunk)
  }
  const thinkSplitter = createThinkTagSplitter(
    (chunk) => {
      content += chunk
      callbacks.onDelta(chunk)
    },
    emitThink,
  )

  await consumeSse(
    response.body,
    (_eventName, data) => {
      if (data === '[DONE]') return
      let chunk: {
        choices?: Array<{
          finish_reason?: string | null
          delta?: OpenAiDeltaPayload
        }>
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      }
      try {
        chunk = JSON.parse(data)
      } catch {
        return
      }
      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens,
          completionTokens: chunk.usage.completion_tokens,
          totalTokens: chunk.usage.total_tokens,
        }
      }
      const choice = chunk.choices?.[0]
      if (!choice) return
      if (choice.finish_reason) finishReason = choice.finish_reason
      const rawReasoning = extractOpenAiReasoningText(choice.delta, preset.reasoningDeltaPrimary)
      if (rawReasoning) {
        emitThink(rawReasoning)
      }
      const deltaText = choice.delta?.content
      if (deltaText) {
        thinkSplitter.push(deltaText)
      }
      if (Array.isArray(choice.delta?.tool_calls)) {
        for (const tc of choice.delta.tool_calls) {
          const idx = tc.index ?? 0
          const existing = toolMap.get(idx) ?? {
            id: tc.id || `call_${idx}`,
            name: '',
            argumentsJson: '',
          }
          if (tc.id) existing.id = tc.id
          if (tc.function?.name) existing.name += tc.function.name
          if (tc.function?.arguments) existing.argumentsJson += tc.function.arguments
          toolMap.set(idx, existing)
        }
      }
    },
    req.signal,
  )

  thinkSplitter.flush()

  const toolCalls = Array.from(toolMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => call)
    .filter((call) => call.name.length > 0)

  return {
    content,
    thinking: thinking || undefined,
    toolCalls,
    finishReason,
    ...(toolsDisabled ? { toolsDisabled: true } : {}),
    usage,
  }
}

async function parseErrorBodyAdapter(response: Response, chatRequest?: StreamChatRequest): Promise<string> {
  const err = await toHttpStatusError(
    response,
    chatRequest
      ? {
          kind: chatRequest.provider.record.kind,
          baseUrl: chatRequest.provider.record.baseUrl,
          modelId: chatRequest.modelId,
        }
      : undefined,
  )
  return err.message
}

function toAnthropicMessages(messages: AdapterMessage[]): {
  system?: string
  anthropicMessages: Array<{ role: 'user' | 'assistant'; content: unknown }>
} {
  const systemParts: string[] = []
  const out: Array<{ role: 'user' | 'assistant'; content: unknown }> = []

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content)
      continue
    }
    if (msg.role === 'user') {
      if (msg.images && msg.images.length > 0) {
        out.push({
          role: 'user',
          content: [
            { type: 'text', text: msg.content },
            ...msg.images.map((img) => ({
              type: 'image',
              source: { type: 'base64', media_type: img.mimeType, data: img.base64Data },
            })),
          ],
        })
      } else {
        out.push({ role: 'user', content: msg.content })
      }
      continue
    }
    if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = []
      if (msg.content) blocks.push({ type: 'text', text: msg.content })
      for (const tc of msg.toolCalls || []) {
        let input: Record<string, unknown> = {}
        try {
          input = tc.argumentsJson ? (JSON.parse(tc.argumentsJson) as Record<string, unknown>) : {}
        } catch {
          input = {}
        }
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input })
      }
      if (blocks.length > 0) {
        out.push({ role: 'assistant', content: blocks })
      }
      continue
    }
    if (msg.role === 'tool') {
      const resultBlock = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId,
        content: msg.content,
      }
      const prev = out[out.length - 1]
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        ;(prev.content as unknown[]).push(resultBlock)
      } else {
        out.push({ role: 'user', content: [resultBlock] })
      }
    }
  }

  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    anthropicMessages: out,
  }
}

async function streamAnthropicChat(
  req: StreamChatRequest,
  callbacks: Required<StreamChatCallbacks>,
): Promise<AdapterCompletion> {
  if (!req.provider.apiKey) {
    throw new HttpStatusError(401, 'Anthropic API key is required')
  }
  const url = buildAnthropicEndpoint(resolveProviderBaseUrl(req.provider), '/messages')
  const headers = buildProviderHeaders(req.provider, {
    'Content-Type': 'application/json',
    'x-api-key': req.provider.apiKey,
    'anthropic-version': '2023-06-01',
  })

  const { system, anthropicMessages } = toAnthropicMessages(req.messages)
  const buildBody = (enableThinking: boolean): Record<string, unknown> => {
    const budget = req.intelligence === 'ultra' ? 8192 : req.intelligence === 'high' ? 4096 : 0
    const useThinking = enableThinking && budget > 0 && /claude-(3-7|sonnet-4|opus-4|haiku-4|4)/.test(req.modelId)
    const body: Record<string, unknown> = {
      model: req.modelId,
      messages: anthropicMessages,
      max_tokens: req.maxTokens ?? (useThinking ? budget + 4096 : 4096),
      stream: true,
    }
    if (system) body.system = system
    if (req.tools.length > 0) {
      const cleanAnthropicTools = sanitizeToolsForProvider(req.provider, req.tools)
      body.tools = cleanAnthropicTools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }))
    }
    if (useThinking) {
      body.thinking = { type: 'enabled', budget_tokens: budget }
    }
    return body
  }

  let response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(buildBody(true)),
    signal: req.signal,
  })
  if (!response.ok && response.status === 400) {
    const firstErr = await toHttpStatusError(response)
    if (isReasoningParamError(firstErr.message)) {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(false)),
        signal: req.signal,
      })
    } else {
      throw firstErr
    }
  }
  if (!response.ok) {
    throw await toHttpStatusError(response)
  }
  if (!response.body) {
    throw new Error('Anthropic response did not include a readable stream')
  }

  let content = ''
  let thinking = ''
  let finishReason: string | undefined
  const toolBlocks = new Map<number, AdapterToolCall>()
  let promptTokens: number | undefined
  let completionTokens: number | undefined

  await consumeSse(
    response.body,
    (eventName, data) => {
      if (data === '[DONE]') return
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(data) as Record<string, unknown>
      } catch {
        return
      }
      const evType = (parsed.type as string | undefined) || eventName
      if (evType === 'message_start') {
        const msg = parsed.message as { usage?: { input_tokens?: number } } | undefined
        if (typeof msg?.usage?.input_tokens === 'number') promptTokens = msg.usage.input_tokens
      } else if (evType === 'content_block_start') {
        const idx = typeof parsed.index === 'number' ? parsed.index : 0
        const block = parsed.content_block as { type?: string; id?: string; name?: string } | undefined
        if (block?.type === 'tool_use') {
          toolBlocks.set(idx, {
            id: block.id || `tool_${idx}`,
            name: block.name || '',
            argumentsJson: '',
          })
        }
      } else if (evType === 'content_block_delta') {
        const idx = typeof parsed.index === 'number' ? parsed.index : 0
        const delta = parsed.delta as {
          type?: string
          text?: string
          thinking?: string
          partial_json?: string
        } | undefined
        if (delta?.type === 'thinking_delta' && delta.thinking) {
          thinking += delta.thinking
          callbacks.onThinkingDelta(delta.thinking)
        } else if (delta?.type === 'text_delta' && delta.text) {
          content += delta.text
          callbacks.onDelta(delta.text)
        } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
          const existing = toolBlocks.get(idx)
          if (existing) existing.argumentsJson += delta.partial_json
        }
      } else if (evType === 'message_delta') {
        const delta = parsed.delta as { stop_reason?: string } | undefined
        if (delta?.stop_reason) finishReason = delta.stop_reason
        const u = parsed.usage as { output_tokens?: number } | undefined
        if (typeof u?.output_tokens === 'number') completionTokens = u.output_tokens
      } else if (evType === 'error') {
        const err = parsed.error as { message?: string } | undefined
        throw new Error(err?.message || 'Anthropic stream error')
      }
    },
    req.signal,
  )

  const toolCalls = Array.from(toolBlocks.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, tc]) => ({ ...tc, argumentsJson: tc.argumentsJson || '{}' }))
    .filter((tc) => tc.name.length > 0)

  return {
    content,
    thinking: thinking || undefined,
    toolCalls,
    finishReason,
    usage:
      promptTokens !== undefined || completionTokens !== undefined
        ? {
            promptTokens,
            completionTokens,
            totalTokens: (promptTokens ?? 0) + (completionTokens ?? 0),
          }
        : undefined,
  }
}

function toGeminiPayload(req: StreamChatRequest, includeThinking: boolean, includeTools = true): Record<string, unknown> {
  const systemParts: string[] = []
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = []

  for (const msg of req.messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content)
      continue
    }
    if (msg.role === 'user') {
      const parts: Array<Record<string, unknown>> = [{ text: msg.content }]
      for (const img of msg.images || []) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64Data } })
      }
      contents.push({ role: 'user', parts })
      continue
    }
    if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = []
      if (msg.content) parts.push({ text: msg.content })
      for (const tc of msg.toolCalls || []) {
        let args: Record<string, unknown> = {}
        try {
          args = tc.argumentsJson ? (JSON.parse(tc.argumentsJson) as Record<string, unknown>) : {}
        } catch {
          args = {}
        }
        parts.push({ functionCall: { name: tc.name, args } })
      }
      if (parts.length > 0) contents.push({ role: 'model', parts })
      continue
    }
    if (msg.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [
          {
            functionResponse: {
              name: msg.toolName,
              response: { output: msg.content },
            },
          },
        ],
      })
    }
  }

  const body: Record<string, unknown> = { contents }
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] }
  }
  if (includeTools && req.tools.length > 0) {
    const budgetedTools = sanitizeToolsForProvider(req.provider, req.tools, {
      compact: true,
      maxTools: 72,
      maxTotalBytes: 85_000,
    })
    body.tools = [
      {
        functionDeclarations: budgetedTools.map((tool) => {
          const cleanParams = sanitizeSchemaForGemini(tool.parameters) as Record<string, unknown> | undefined
          const hasProps =
            cleanParams &&
            cleanParams.properties &&
            typeof cleanParams.properties === 'object' &&
            Object.keys(cleanParams.properties as Record<string, unknown>).length > 0
          return {
            name: tool.name,
            description: tool.description,
            ...(hasProps ? { parameters: cleanParams } : {}),
          }
        }),
      },
    ]
  }
  const generationConfig: Record<string, unknown> = {}
  if (includeThinking && (req.intelligence === 'high' || req.intelligence === 'ultra')) {
    if (/gemini-(2\.5|3|4)/.test(req.modelId)) {
      generationConfig.thinkingConfig = {
        thinkingBudget: req.intelligence === 'ultra' ? 8192 : 2048,
        includeThoughts: true,
      }
    }
  }
  if (req.maxTokens) generationConfig.maxOutputTokens = req.maxTokens
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig
  return body
}

async function streamGeminiChat(
  req: StreamChatRequest,
  callbacks: Required<StreamChatCallbacks>,
): Promise<AdapterCompletion> {
  if (!req.provider.apiKey) {
    throw new HttpStatusError(401, 'Google Gemini API key is required')
  }
  const baseUrl = buildGeminiBaseUrl(resolveProviderBaseUrl(req.provider))
  const cleanModel = req.modelId.replace(/^models\//, '')
  const url = `${baseUrl}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`
  const headers = buildProviderHeaders(req.provider, {
    'Content-Type': 'application/json',
    'x-goog-api-key': req.provider.apiKey,
  })

  let toolsDisabled = false
  let response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(toGeminiPayload(req, true, true)),
    signal: req.signal,
  })
  if (!response.ok && response.status === 400) {
    let firstErr = await toHttpStatusError(response)
    if (isReasoningParamError(firstErr.message)) {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(toGeminiPayload(req, false, true)),
        signal: req.signal,
      })
      if (!response.ok) firstErr = await toHttpStatusError(response)
    }
    if (
      !response.ok &&
      response.status === 400 &&
      req.tools.length > 0 &&
      !req.messages.some((m) => m.role === 'tool') &&
      /function_declarations|tools|additionalProperties|invalid json payload/i.test(firstErr.message)
    ) {
      toolsDisabled = true
      const noToolReq: StreamChatRequest = {
        ...req,
        messages: req.messages[0]?.role === 'system'
          ? [
              {
                role: 'system',
                content: `${req.messages[0].content}\n\nNote: This model rejected native function-calling schemas (HTTP 400), so all workspace, shell, and browser tools are DISABLED for this response. Respond directly in plain text; do NOT output JSON/XML tool call objects or claim you ran tools, inspected web pages, or read network responses.`,
              },
              ...req.messages.slice(1),
            ]
          : req.messages,
      }
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(toGeminiPayload(noToolReq, false, false)),
        signal: req.signal,
      })
    } else if (!response.ok) {
      throw firstErr
    }
  }
  if (!response.ok) {
    throw await toHttpStatusError(response)
  }
  if (!response.body) {
    throw new Error('Gemini response did not include a readable stream')
  }

  let content = ''
  let thinking = ''
  let finishReason: string | undefined
  let usage: AdapterCompletion['usage']
  const toolCalls: AdapterToolCall[] = []
  let callCounter = 0

  await consumeSse(
    response.body,
    (_eventName, data) => {
      if (data === '[DONE]') return
      let chunk: {
        candidates?: Array<{
          finishReason?: string
          content?: {
            parts?: Array<{
              text?: string
              thought?: boolean
              functionCall?: { name?: string; args?: Record<string, unknown> }
            }>
          }
        }>
        usageMetadata?: {
          promptTokenCount?: number
          candidatesTokenCount?: number
          totalTokenCount?: number
        }
      }
      try {
        chunk = JSON.parse(data)
      } catch {
        return
      }
      if (chunk.usageMetadata) {
        usage = {
          promptTokens: chunk.usageMetadata.promptTokenCount,
          completionTokens: chunk.usageMetadata.candidatesTokenCount,
          totalTokens: chunk.usageMetadata.totalTokenCount,
        }
      }
      const candidate = chunk.candidates?.[0]
      if (!candidate) return
      if (candidate.finishReason) finishReason = candidate.finishReason
      for (const part of candidate.content?.parts || []) {
        if (part.text) {
          if (part.thought) {
            thinking += part.text
            callbacks.onThinkingDelta(part.text)
          } else {
            content += part.text
            callbacks.onDelta(part.text)
          }
        }
        if (part.functionCall?.name) {
          toolCalls.push({
            id: `gemini_call_${callCounter++}`,
            name: part.functionCall.name,
            argumentsJson: JSON.stringify(part.functionCall.args || {}),
          })
        }
      }
    },
    req.signal,
  )

  return { content, thinking: thinking || undefined, toolCalls, finishReason, usage }
}

export async function discoverModelsForProvider(
  provider: DecryptedProvider,
  parentSignal?: AbortSignal,
): Promise<ModelOption[]> {
  const { signal, cleanup } = combineSignals(parentSignal ?? new AbortController().signal, 20_000)
  try {
    return await executeWithProviderResilience(
      {
        provider,
        maxRetries: 1,
        maxConcurrency: 4,
        signal,
        hasEmittedOutput: () => false,
      },
      async (attemptProvider) => discoverModelsByStrategy(attemptProvider, signal),
    )
  } finally {
    cleanup()
  }
}

export async function testProviderConnectionWithModels(
  provider: DecryptedProvider,
): Promise<{ ok: boolean; message: string; models?: ModelOption[] }> {
  const preset = getProviderPreset(provider.record.kind)
  const keys = getProviderApiKeys(provider)
  if (preset.requiresApiKey && keys.length === 0) {
    return { ok: false, message: `${preset.label} requires an API key.` }
  }

  let resolvedBaseUrl: string
  try {
    resolvedBaseUrl = resolveProviderBaseUrl(provider)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Invalid provider configuration.' }
  }

  const probeOpenAiChat = async (fallbackMessage?: string) => {
    const { signal, cleanup } = combineSignals(new AbortController().signal, 15_000)
    try {
      return await executeWithProviderResilience(
        {
          provider,
          maxRetries: 1,
          maxConcurrency: 4,
          signal,
          hasEmittedOutput: () => false,
        },
        async (attemptProvider) => {
          if (shouldUseResponsesApi(attemptProvider, attemptProvider.record.modelId || 'default')) {
            const url = buildOpenAiEndpoint(resolvedBaseUrl, '/responses', attemptProvider.record.kind)
            const headers = buildProviderHeaders(attemptProvider, {
              'Content-Type': 'application/json',
              ...(attemptProvider.apiKey ? { Authorization: `Bearer ${attemptProvider.apiKey}` } : {}),
            })
            const res = await fetch(url, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                model: attemptProvider.record.modelId || 'default',
                input: [{ type: 'message', role: 'user', content: 'ping' }],
                max_output_tokens: 16,
                stream: false,
                store: false,
              }),
              signal,
            })
            if (res.ok) {
              return { ok: true, message: `Connected to ${provider.record.name} via /responses.` }
            }
            throw await toHttpStatusError(res, {
              kind: attemptProvider.record.kind,
              baseUrl: resolvedBaseUrl,
              modelId: attemptProvider.record.modelId,
            })
          }

          const url = buildOpenAiEndpoint(resolvedBaseUrl, '/chat/completions', attemptProvider.record.kind)
          const headers = buildProviderHeaders(attemptProvider, {
            'Content-Type': 'application/json',
            ...(attemptProvider.apiKey ? { Authorization: `Bearer ${attemptProvider.apiKey}` } : {}),
          })
          const res = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: attemptProvider.record.modelId || 'default',
              messages: [{ role: 'user', content: 'ping' }],
              max_tokens: 1,
              stream: false,
            }),
            signal,
          })
          if (res.ok) {
            return { ok: true, message: `Connected to ${provider.record.name} via /chat/completions.` }
          }
          throw await toHttpStatusError(res, {
            kind: attemptProvider.record.kind,
            baseUrl: resolvedBaseUrl,
            modelId: attemptProvider.record.modelId,
          })
        },
      )
    } catch (probeErr) {
      return { ok: false, message: probeErr instanceof Error ? probeErr.message : fallbackMessage || 'Connection failed' }
    } finally {
      cleanup()
    }
  }

  if (preset.listing.mode === 'none' && preset.protocol === 'openai') {
    return probeOpenAiChat()
  }

  try {
    const models = await discoverModelsForProvider(provider)
    return {
      ok: true,
      models,
      message:
        models.length > 0
          ? `Connected to ${provider.record.name} (${models.length} model${models.length === 1 ? '' : 's'} discovered and added).`
          : `Connected to ${provider.record.name} (endpoint responded cleanly).`,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Connection failed'
    // Some OpenAI-compatible endpoints only expose /chat/completions and return 404/405 for /models.
    if (preset.protocol === 'openai' && (message.includes('HTTP 404') || message.includes('HTTP 405'))) {
      return probeOpenAiChat(message)
    }
    return { ok: false, message }
  }
}

export async function testProviderChatEndpoint(
  provider: DecryptedProvider,
  modelId: string,
): Promise<{ ok: boolean; message: string }> {
  const preset = getProviderPreset(provider.record.kind)
  if (preset.requiresApiKey && getProviderApiKeys(provider).length === 0) {
    return { ok: false, message: `${preset.label} requires an API key.` }
  }
  const targetModel = modelId.trim() || provider.record.modelId.trim() || 'default'
  const { signal, cleanup } = combineSignals(new AbortController().signal, 20_000)
  try {
    let emitted = false
    const completion = await executeWithProviderResilience(
      {
        provider,
        maxRetries: 1,
        maxConcurrency: 4,
        signal,
        hasEmittedOutput: () => emitted,
      },
      async (attemptProvider) =>
        streamProviderChat(
          {
            provider: attemptProvider,
            modelId: targetModel,
            messages: [{ role: 'user', content: 'hi' }],
            tools: [],
            intelligence: 'low',
            signal,
            timeoutMs: 20_000,
            maxTokens: 16,
          },
          () => {
            emitted = true
          },
        ),
    )
    if (!completion.content.trim() && !completion.finishReason) {
      return { ok: false, message: `Chat test for ${targetModel} returned no completion.` }
    }
    return { ok: true, message: `Chat request succeeded with ${targetModel}.` }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'Unknown error'
    return { ok: false, message: `Chat test for ${targetModel} failed. ${detail}` }
  } finally {
    cleanup()
  }
}

export async function testProviderConnection(
  provider: DecryptedProvider,
): Promise<{ ok: boolean; message: string }> {
  const { ok, message } = await testProviderConnectionWithModels(provider)
  return { ok, message }
}

export async function streamProviderChat(
  req: StreamChatRequest,
  listener: StreamChatListener,
): Promise<AdapterCompletion> {
  const callbacks = resolveStreamCallbacks(listener)
  const { signal, cleanup } = combineSignals(req.signal, req.timeoutMs ?? 120_000)
  const boundedReq: StreamChatRequest = { ...req, signal }
  try {
    const preset = getProviderPreset(req.provider.record.kind)
    if (preset.protocol === 'anthropic') {
      return await streamAnthropicChat(boundedReq, callbacks)
    }
    if (preset.protocol === 'gemini') {
      return await streamGeminiChat(boundedReq, callbacks)
    }
    return await streamOpenAiChat(boundedReq, callbacks)
  } finally {
    cleanup()
  }
}
