import type {
  AdapterCompletion,
  AdapterMessage,
  AdapterToolCall,
  StreamChatCallbacks,
  StreamChatRequest,
} from './adapters'
import { HttpStatusError, parseRetryAfterMs } from './resilience'

export interface ResponsesTransportHelpers {
  endpointUrl: string
  headers: Record<string, string>
  consumeSse: (
    body: ReadableStream<Uint8Array>,
    onEvent: (eventName: string | undefined, data: string) => void,
    signal: AbortSignal,
  ) => Promise<void>
  parseErrorBody: (response: Response, chatRequest?: StreamChatRequest) => Promise<string>
  isReasoningParamError: (message: string) => boolean
  sanitizeTools?: (tools: StreamChatRequest['tools']) => StreamChatRequest['tools']
  effort?: string
}

function toResponsesInput(messages: AdapterMessage[]): {
  instructions?: string
  input: Array<Record<string, unknown>>
} {
  const systemParts: string[] = []
  const input: Array<Record<string, unknown>> = []

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content.trim())
      continue
    }

    if (msg.role === 'user') {
      if (msg.images && msg.images.length > 0) {
        input.push({
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: msg.content },
            ...msg.images.map((img) => ({
              type: 'input_image',
              image_url: `data:${img.mimeType};base64,${img.base64Data}`,
            })),
          ],
        })
      } else {
        input.push({
          type: 'message',
          role: 'user',
          content: msg.content,
        })
      }
      continue
    }

    if (msg.role === 'assistant') {
      if (msg.content) {
        input.push({
          type: 'message',
          role: 'assistant',
          content: msg.content,
        })
      }
      for (const tc of msg.toolCalls || []) {
        input.push({
          type: 'function_call',
          call_id: tc.id,
          name: tc.name,
          arguments: tc.argumentsJson || '{}',
        })
      }
      continue
    }

    if (msg.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: msg.toolCallId,
        output: msg.content,
      })
    }
  }

  return {
    instructions: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    input,
  }
}

export async function streamOpenAiResponses(
  req: StreamChatRequest,
  callbacks: Required<StreamChatCallbacks>,
  helpers: ResponsesTransportHelpers,
): Promise<AdapterCompletion> {
  const { instructions, input } = toResponsesInput(req.messages)
  const normalizedTools = helpers.sanitizeTools ? helpers.sanitizeTools(req.tools) : req.tools

  const buildPayload = (includeReasoning: boolean): Record<string, unknown> => {
    const body: Record<string, unknown> = {
      model: req.modelId,
      input,
      stream: true,
      store: false,
    }
    if (instructions) {
      body.instructions = instructions
    }
    if (req.maxTokens) {
      body.max_output_tokens = req.maxTokens
    }
    if (normalizedTools.length > 0) {
      body.tools = normalizedTools.map((tool) => ({
        type: 'function',
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      }))
      body.tool_choice = 'auto'
    }
    if (includeReasoning && helpers.effort && helpers.effort !== 'none') {
      body.reasoning = {
        effort: helpers.effort,
        summary: 'auto',
      }
    }
    return body
  }

  let response = await fetch(helpers.endpointUrl, {
    method: 'POST',
    headers: helpers.headers,
    body: JSON.stringify(buildPayload(true)),
    signal: req.signal,
  })

  if (!response.ok && response.status === 400) {
    const errText = await helpers.parseErrorBody(response, req)
    if (helpers.isReasoningParamError(errText)) {
      response = await fetch(helpers.endpointUrl, {
        method: 'POST',
        headers: helpers.headers,
        body: JSON.stringify(buildPayload(false)),
        signal: req.signal,
      })
    } else {
      throw new HttpStatusError(400, errText)
    }
  }

  if (!response.ok) {
    throw new HttpStatusError(
      response.status,
      await helpers.parseErrorBody(response, req),
      parseRetryAfterMs(response.headers.get('retry-after')),
    )
  }

  const contentType = response.headers.get('content-type') || ''
  if (contentType.includes('application/json')) {
    const json = (await response.json()) as {
      status?: string
      output_text?: string
      output?: Array<{
        type?: string
        id?: string
        call_id?: string
        name?: string
        arguments?: string
        content?: Array<{ type?: string; text?: string }>
        summary?: Array<{ type?: string; text?: string }>
      }>
      usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number }
    }
    let content = ''
    let thinking = ''
    const toolCalls: AdapterToolCall[] = []

    for (const item of json.output || []) {
      if (item.type === 'reasoning') {
        for (const s of item.summary || []) {
          if (s.text) thinking += s.text
        }
      } else if (item.type === 'message') {
        for (const part of item.content || []) {
          if (part.text) content += part.text
        }
      } else if (item.type === 'function_call' && item.name) {
        toolCalls.push({
          id: item.call_id || item.id || `call_${toolCalls.length}`,
          name: item.name,
          argumentsJson: item.arguments || '{}',
        })
      }
    }

    if (!content && json.output_text) {
      content = json.output_text
    }
    if (thinking) callbacks.onThinkingDelta(thinking)
    if (content) callbacks.onDelta(content)

    return {
      content,
      thinking: thinking || undefined,
      toolCalls,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : json.status || 'stop',
      usage: json.usage
        ? {
            promptTokens: json.usage.input_tokens,
            completionTokens: json.usage.output_tokens,
            totalTokens: json.usage.total_tokens,
          }
        : undefined,
    }
  }

  if (!response.body) {
    throw new Error('Provider response did not include a readable Responses API stream')
  }

  let content = ''
  let thinking = ''
  let finishReason: string | undefined
  let usage: AdapterCompletion['usage']
  const itemCalls = new Map<string, AdapterToolCall & { order: number }>()
  let callOrder = 0

  await helpers.consumeSse(
    response.body,
    (eventName, data) => {
      if (!data || data === '[DONE]') return
      let payload: Record<string, unknown>
      try {
        payload = JSON.parse(data) as Record<string, unknown>
      } catch {
        return
      }

      const type = (typeof payload.type === 'string' ? payload.type : eventName) || ''

      if (type === 'response.output_text.delta' && typeof payload.delta === 'string') {
        content += payload.delta
        callbacks.onDelta(payload.delta)
        return
      }

      if (
        (type === 'response.reasoning_summary_text.delta' ||
          type === 'response.reasoning_text.delta' ||
          type === 'response.reasoning.delta') &&
        typeof payload.delta === 'string'
      ) {
        thinking += payload.delta
        callbacks.onThinkingDelta(payload.delta)
        return
      }

      if (type === 'response.output_item.added' && payload.item && typeof payload.item === 'object') {
        const item = payload.item as Record<string, unknown>
        if (item.type === 'function_call') {
          const itemKey = String(item.id || item.call_id || payload.output_index || callOrder)
          itemCalls.set(itemKey, {
            id: String(item.call_id || item.id || `call_${callOrder}`),
            name: String(item.name || ''),
            argumentsJson: typeof item.arguments === 'string' ? item.arguments : '',
            order: typeof payload.output_index === 'number' ? payload.output_index : callOrder++,
          })
        }
        return
      }

      if (type === 'response.function_call_arguments.delta' && typeof payload.delta === 'string') {
        const itemKey = String(payload.item_id || payload.output_index || '')
        const existing = itemCalls.get(itemKey)
        if (existing) {
          existing.argumentsJson += payload.delta
        }
        return
      }

      if (type === 'response.function_call_arguments.done') {
        const itemKey = String(payload.item_id || payload.output_index || '')
        const existing = itemCalls.get(itemKey)
        if (existing && typeof payload.arguments === 'string') {
          existing.argumentsJson = payload.arguments
        }
        return
      }

      if (type === 'response.completed' || type === 'response.done') {
        const resp = (payload.response && typeof payload.response === 'object'
          ? payload.response
          : payload) as Record<string, unknown>
        if (typeof resp.status === 'string') {
          finishReason = resp.status === 'completed' ? 'stop' : resp.status
        }
        if (resp.usage && typeof resp.usage === 'object') {
          const u = resp.usage as Record<string, unknown>
          usage = {
            promptTokens: typeof u.input_tokens === 'number' ? u.input_tokens : undefined,
            completionTokens: typeof u.output_tokens === 'number' ? u.output_tokens : undefined,
            totalTokens: typeof u.total_tokens === 'number' ? u.total_tokens : undefined,
          }
        }
      }
    },
    req.signal,
  )

  const toolCalls: AdapterToolCall[] = Array.from(itemCalls.values())
    .sort((a, b) => a.order - b.order)
    .filter((tc) => tc.name.length > 0)
    .map(({ id, name, argumentsJson }) => ({
      id,
      name,
      argumentsJson: argumentsJson || '{}',
    }))

  return {
    content,
    thinking: thinking || undefined,
    toolCalls,
    finishReason: toolCalls.length > 0 ? 'tool_calls' : finishReason,
    usage,
  }
}
