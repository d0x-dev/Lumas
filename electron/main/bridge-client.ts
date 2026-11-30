import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BridgeMessage, BridgeStatus } from '../../src/shared/contracts'

const defaultBridgeUrl = 'http://127.0.0.1:11436'
const tokenPath = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Lumas', 'bridge.token')

export function validateBridgeUrl(value: string) {
  const url = new URL(value)
  const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]', '::1']
  if (url.protocol !== 'http:' || !loopbackHosts.includes(url.hostname)) {
    throw new Error('The collaboration bridge must use a local loopback URL over HTTP.')
  }
  return `${url.origin}`
}

async function readToken() {
  try {
    return (await readFile(tokenPath, 'utf8')).trim()
  } catch {
    throw new Error('The local collaboration bridge token was not found. Start the relay with npm run bridge.')
  }
}

async function request<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const base = validateBridgeUrl(baseUrl || defaultBridgeUrl)
  const token = await readToken()
  const response = await fetch(new URL(path, base), {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init?.headers,
    },
    signal: AbortSignal.timeout(4_000),
    redirect: 'error',
  })
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500)
    throw new Error(`Bridge returned ${response.status}${detail ? ` · ${detail}` : ''}`)
  }
  return response.json() as Promise<T>
}

export async function getBridgeStatus(baseUrl = defaultBridgeUrl): Promise<BridgeStatus> {
  try {
    const base = validateBridgeUrl(baseUrl)
    const [health, inbox] = await Promise.all([
      request<{ status: string; service: string; port: number }>(base, '/health'),
      request<{ messages: BridgeMessage[] }>(base, '/v1/messages?to=codex'),
    ])
    return { ok: health.status === 'ok', url: base, waitingForCodex: inbox.messages.length }
  } catch {
    return { ok: false, url: defaultBridgeUrl, waitingForCodex: 0 }
  }
}

export async function getBridgeMessages(baseUrl = defaultBridgeUrl, after?: string): Promise<BridgeMessage[]> {
  const base = validateBridgeUrl(baseUrl)
  const inboxes = await Promise.all(['codex', 'antigravity'].map(async recipient => {
    const url = new URL('/v1/messages', base)
    url.searchParams.set('to', recipient)
    if (after) url.searchParams.set('after', after)
    const result = await request<{ messages: BridgeMessage[] }>(baseUrl, `${url.pathname}${url.search}`)
    return result.messages
  }))
  const uniqueMessages = new Map(inboxes.flat().map(message => [message.id, message]))
  return [...uniqueMessages.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

export async function sendBridgeMessage(
  input: { to: 'antigravity' | 'codex'; type: BridgeMessage['type']; content: string; conversationId?: string },
  baseUrl = defaultBridgeUrl,
): Promise<BridgeMessage> {
  const content = input.content.trim()
  if (!content || content.length > 50_000) throw new Error('Bridge messages must contain 1 to 50000 characters.')
  const result = await request<{ message: BridgeMessage }>(baseUrl, '/v1/messages', {
    method: 'POST',
    body: JSON.stringify({
      from: 'codex',
      to: input.to,
      type: input.type,
      content,
      conversationId: input.conversationId || 'lumas',
    }),
  })
  return result.message
}

