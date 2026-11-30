import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { McpOAuth } from './mcp-oauth'
import type { McpServerConfig, McpServerStatus, McpToolInfo } from '../../src/shared/contracts'

interface JsonRpcResponse {
  jsonrpc?: string
  id?: number | string | null
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface McpToolCallOutput {
  text: string
  images: Array<{ mimeType: string; base64Data: string }>
  isError: boolean
}

function slugPart(value: string, fallback = 'tool'): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned || fallback
}

export function buildMcpToolName(serverName: string, rawToolName: string, used: Set<string>): string {
  const base = `mcp__${slugPart(serverName, 'srv').slice(0, 18)}__${slugPart(rawToolName, 'fn').slice(0, 36)}`.slice(0, 62)
  let candidate = base
  let counter = 2
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 58)}_${counter++}`
  }
  used.add(candidate)
  return candidate
}

function extractToolCallResult(raw: unknown): McpToolCallOutput {
  const res = (raw ?? {}) as {
    isError?: boolean
    content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string; uri?: string; resource?: { text?: string; uri?: string } }>
  }
  const texts: string[] = []
  const images: Array<{ mimeType: string; base64Data: string }> = []
  if (Array.isArray(res.content)) {
    for (const part of res.content) {
      if (!part || typeof part !== 'object') continue
      if (part.type === 'text' && typeof part.text === 'string') {
        texts.push(part.text)
      } else if (part.type === 'image' && typeof part.data === 'string' && typeof part.mimeType === 'string') {
        images.push({ mimeType: part.mimeType, base64Data: part.data })
      } else if (part.type === 'resource' && part.resource) {
        if (typeof part.resource.text === 'string') texts.push(part.resource.text)
        else if (typeof part.resource.uri === 'string') texts.push(part.resource.uri)
      } else {
        texts.push(JSON.stringify(part))
      }
    }
  }
  if (!texts.length && !images.length) {
    texts.push(typeof raw === 'string' ? raw : JSON.stringify(raw ?? {}, null, 2))
  }
  return {
    text: texts.join('\n\n'),
    images,
    isError: Boolean(res.isError),
  }
}

class StdioMcpConnection {
  private proc: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private readonly pending = new Map<number, PendingRpc>()
  private buffer = Buffer.alloc(0)
  private stderrLog: string[] = []
  private closed = false

  constructor(private readonly config: McpServerConfig) {}

  async connectAndListTools(usedNames: Set<string>, timeoutMs = 20_000): Promise<McpToolInfo[]> {
    const command = this.config.command?.trim()
    if (!command) throw new Error('MCP stdio server requires a command.')
    const args = this.config.args ?? []
    const isBareCommand = process.platform === 'win32' && !/[\\/]|\\.exe$/i.test(command)
    this.proc = spawn(command, args, {
      cwd: this.config.cwd || undefined,
      env: { ...process.env, ...(this.config.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: isBareCommand,
    })

    this.proc.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk))
    this.proc.stdin.on('error', () => {}) // Suppress EPIPE when child process disconnects or terminates
    this.proc.stderr.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf8').trim()
      if (line) {
        this.stderrLog.push(line)
        if (this.stderrLog.length > 20) this.stderrLog.shift()
      }
    })
    this.proc.on('exit', (code) => {
      this.closed = true
      const detail = this.stderrLog.slice(-3).join(' | ')
      const reason = new Error(`MCP process "${this.config.name}" exited (code ${code ?? 'null'})${detail ? `: ${detail}` : ''}`)
      for (const [, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(reason)
      }
      this.pending.clear()
    })
    this.proc.on('error', (err) => {
      this.closed = true
      for (const [, p] of this.pending) {
        clearTimeout(p.timer)
        p.reject(err)
      }
      this.pending.clear()
    })

    await this.request(
      'initialize',
      {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'lumas', version: '1.0.0' },
      },
      timeoutMs,
    )
    this.notify('notifications/initialized', {})
    const listed = (await this.request('tools/list', {}, timeoutMs)) as {
      tools?: Array<{ name?: string; description?: string; inputSchema?: Record<string, unknown> }>
    }
    const rawTools = Array.isArray(listed?.tools) ? listed.tools : []
    return rawTools
      .filter((t): t is { name: string; description?: string; inputSchema?: Record<string, unknown> } =>
        Boolean(t && typeof t.name === 'string' && t.name.trim()),
      )
      .map((t) => ({
        serverId: this.config.id,
        serverName: this.config.name,
        name: t.name,
        namespacedName: buildMcpToolName(this.config.name, t.name, usedNames),
        description: (t.description || `MCP tool ${t.name} from ${this.config.name}`).trim(),
        inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
      }))
  }

  isAlive(): boolean {
    return Boolean(this.proc && !this.closed && !this.proc.killed)
  }

  async callTool(name: string, args: Record<string, unknown>, timeoutMs = 60_000): Promise<McpToolCallOutput> {
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs)
    return extractToolCallResult(result)
  }

  dispose(): void {
    this.closed = true
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error('MCP server disconnected'))
    }
    this.pending.clear()
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill()
      } catch {
        // Ignore termination race.
      }
    }
    this.proc = null
  }

  private notify(method: string, params: unknown): void {
    if (!this.proc || this.closed || !this.proc.stdin?.writable) return
    try {
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
    } catch {
      // Ignore write race on terminated pipe
    }
  }

  private request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    if (!this.proc || this.closed || !this.proc.stdin?.writable) {
      return Promise.reject(new Error(`MCP server "${this.config.name}" is not running`))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        const detail = this.stderrLog.slice(-2).join(' | ')
        reject(new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s${detail ? ` (${detail})` : ''}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.proc!.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  private handleStdout(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length > 0) {
      // Support Content-Length framed LSP/MCP messages as well as standard NDJSON lines.
      const textStart = this.buffer.toString('utf8', 0, Math.min(32, this.buffer.length))
      if (/^Content-Length:/i.test(textStart)) {
        const headerEnd = this.buffer.indexOf('\r\n\r\n')
        if (headerEnd < 0) return
        const headerText = this.buffer.subarray(0, headerEnd).toString('utf8')
        const lenMatch = headerText.match(/Content-Length:\s*(\d+)/i)
        if (!lenMatch) {
          this.buffer = this.buffer.subarray(headerEnd + 4)
          continue
        }
        const byteLen = Number(lenMatch[1])
        const totalEnd = headerEnd + 4 + byteLen
        if (this.buffer.length < totalEnd) return
        const body = this.buffer.subarray(headerEnd + 4, totalEnd).toString('utf8')
        this.buffer = this.buffer.subarray(totalEnd)
        this.dispatchJsonLine(body)
        continue
      }

      const nl = this.buffer.indexOf('\n')
      if (nl < 0) return
      const line = this.buffer.subarray(0, nl).toString('utf8').trim()
      this.buffer = this.buffer.subarray(nl + 1)
      if (line) this.dispatchJsonLine(line)
    }
  }

  private dispatchJsonLine(raw: string): void {
    let msg: JsonRpcResponse
    try {
      msg = JSON.parse(raw) as JsonRpcResponse
    } catch {
      return
    }
    if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const pending = this.pending.get(msg.id)!
      this.pending.delete(msg.id)
      clearTimeout(pending.timer)
      if (msg.error) {
        pending.reject(new Error(msg.error.message || `MCP error ${msg.error.code ?? ''}`))
      } else {
        pending.resolve(msg.result)
      }
    }
  }
}

async function httpJsonRpc(
  config: McpServerConfig,
  payload: unknown,
  sessionId?: string,
  timeoutMs = 20_000,
  oauth?: McpOAuth,
  protocolVersion?: string,
): Promise<{ result?: unknown; sessionId?: string }> {
  const url = config.url?.trim()
  if (!url) throw new Error('MCP HTTP server requires a URL.')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const init: RequestInit = {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        ...(protocolVersion ? { 'MCP-Protocol-Version': protocolVersion } : {}),
        ...(config.headers ?? {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    }
    if (config.auth === 'browser' && !oauth) throw new Error('Browser sign-in is unavailable.')
    const res = config.auth === 'browser' ? await oauth!.fetch(config, init) : await fetch(url, init)
    const nextSessionId = res.headers.get('mcp-session-id') ?? sessionId
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error(`MCP endpoint returned HTTP ${res.status}.`)
    }
    if (res.status === 202 || res.status === 204) {
      return { sessionId: nextSessionId }
    }
    const contentType = res.headers.get('content-type') || ''
    let parsed: JsonRpcResponse | undefined
    if (contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const id = (payload as JsonRpcResponse).id
      try {
        while (!parsed) {
          const { done, value } = await reader.read()
          buffer += decoder.decode(value, { stream: !done })
          if (buffer.length > 16 * 1024 * 1024) throw new Error('MCP response is too large.')
          if (done) buffer += '\n\n'
          let delimiter: RegExpExecArray | null
          while ((delimiter = /\r?\n\r?\n/.exec(buffer))) {
            const data = buffer.slice(0, delimiter.index).split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
            buffer = buffer.slice(delimiter.index + delimiter[0].length)
            if (!data) continue
            const event = JSON.parse(data) as JsonRpcResponse
            if (event.id === id && (event.result !== undefined || event.error)) { parsed = event; break }
          }
          if (done) break
        }
      } finally {
        await reader.cancel().catch(() => undefined)
      }
    } else {
      const raw = await res.text()
      if (raw.trim()) parsed = JSON.parse(raw) as JsonRpcResponse
    }
    if (parsed?.error) {
      throw new Error(parsed.error.message || `MCP HTTP error ${parsed.error.code ?? ''}`)
    }
    return { result: parsed?.result, sessionId: nextSessionId }
  } finally {
    clearTimeout(timer)
  }
}

interface ManagedEntry {
  signature: string
  config: McpServerConfig
  status: McpServerStatus
  stdio?: StdioMcpConnection
  httpSessionId?: string
  httpProtocol?: string
}

/**
 * Manages live connections and tool discovery/execution for configured stdio and HTTP MCP servers.
 */
export class McpManager {
  private readonly entries = new Map<string, ManagedEntry>()
  private readonly toolMap = new Map<string, { serverId: string; rawToolName: string }>()

  constructor(private readonly resolveCredentials: (config: McpServerConfig) => McpServerConfig = config => config, private readonly oauth?: McpOAuth) {}

  async signIn(config: McpServerConfig): Promise<McpServerStatus> {
    if (!this.oauth) throw new Error('Browser sign-in is unavailable.')
    await this.oauth.signIn(config)
    return this.refreshServer(config)
  }

  cancelSignIn(id: string): void { this.oauth?.cancel(id) }

  private errorStatus(config: McpServerConfig, error: unknown): McpServerStatus {
    let message = error instanceof Error ? error.message : String(error)
    for (const secret of [...Object.values(config.env ?? {}), ...Object.values(config.headers ?? {})]) {
      if (secret) message = message.replaceAll(secret, '[redacted]')
      const bearer = /^Bearer (.+)$/i.exec(secret)?.[1]
      if (bearer) message = message.replaceAll(bearer, '[redacted]')
    }
    return { id: config.id, name: config.name, enabled: config.enabled, status: 'error', error: message, tools: [] }
  }

  private configSignature(config: McpServerConfig): string {
    return JSON.stringify({
      name: config.name,
      transport: config.transport,
      command: config.command,
      args: config.args,
      env: config.env,
      cwd: config.cwd,
      url: config.url,
      headers: config.headers,
      auth: config.auth,
      enabled: config.enabled,
    })
  }

  private rebuildToolIndex(): void {
    this.toolMap.clear()
    for (const entry of this.entries.values()) {
      if (!entry.config.enabled || entry.status.status !== 'connected') continue
      for (const tool of entry.status.tools) {
        this.toolMap.set(tool.namespacedName, { serverId: entry.config.id, rawToolName: tool.name })
      }
    }
  }

  async ensureSynced(configs: McpServerConfig[]): Promise<McpServerStatus[]> {
    const activeIds = new Set(configs.map((c) => c.id))
    for (const [id, entry] of this.entries) {
      if (!activeIds.has(id)) {
        entry.stdio?.dispose()
        this.entries.delete(id)
      }
    }

    const usedNames = new Set<string>()
    for (let cfg of configs) {
      const existing = this.entries.get(cfg.id)
      try {
        if (cfg.enabled) cfg = this.resolveCredentials(cfg)
      } catch (error) {
        existing?.stdio?.dispose()
        this.entries.set(cfg.id, { signature: '', config: cfg, status: this.errorStatus(cfg, error) })
        continue
      }
      const sig = this.configSignature(cfg)
      if (!cfg.enabled) {
        existing?.stdio?.dispose()
        this.entries.set(cfg.id, {
          signature: sig,
          config: cfg,
          status: { id: cfg.id, name: cfg.name, enabled: false, status: 'disconnected', tools: [] },
        })
        continue
      }
      if (
        existing &&
        existing.signature === sig &&
        existing.status.status === 'connected' &&
        (cfg.transport !== 'stdio' || existing.stdio?.isAlive())
      ) {
        for (const t of existing.status.tools) usedNames.add(t.namespacedName)
        continue
      }
      await this.connectEntry(cfg, usedNames)
    }

    this.rebuildToolIndex()
    return configs.map((cfg) => this.entries.get(cfg.id)!.status)
  }

  async refreshServer(config: McpServerConfig): Promise<McpServerStatus> {
    const existing = this.entries.get(config.id)
    existing?.stdio?.dispose()
    try {
      if (config.enabled) config = this.resolveCredentials(config)
    } catch (error) {
      const status = this.errorStatus(config, error)
      this.entries.set(config.id, { signature: '', config, status })
      this.rebuildToolIndex()
      return status
    }
    const usedNames = new Set<string>()
    for (const [id, entry] of this.entries) {
      if (id !== config.id) {
        for (const t of entry.status.tools) usedNames.add(t.namespacedName)
      }
    }
    const status = await this.connectEntry(config, usedNames)
    this.rebuildToolIndex()
    return status
  }

  async testTransient(config: McpServerConfig): Promise<McpServerStatus> {
    try {
      config = this.resolveCredentials(config)
    } catch (error) {
      return this.errorStatus(config, error)
    }
    const testId = config.id || `test-${randomUUID()}`
    const tempCfg: McpServerConfig = { ...config, id: testId, enabled: true }
    const used = new Set<string>()
    if (tempCfg.transport === 'stdio') {
      const conn = new StdioMcpConnection(tempCfg)
      try {
        const tools = await conn.connectAndListTools(used)
        return { id: testId, name: tempCfg.name, enabled: true, status: 'connected', tools }
      } catch (error) {
        return this.errorStatus(tempCfg, error)
      } finally {
        conn.dispose()
      }
    }
    try {
      const { tools } = await this.connectHttp(tempCfg, used)
      return { id: testId, name: tempCfg.name, enabled: true, status: 'connected', tools }
    } catch (error) {
      return this.errorStatus(tempCfg, error)
    }
  }

  private async connectHttp(config: McpServerConfig, usedNames: Set<string>): Promise<{ tools: McpToolInfo[]; sessionId?: string; protocol: string }> {
    const init = await httpJsonRpc(config, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'lumas', version: '1.0.0' },
      },
    }, undefined, undefined, this.oauth)
    const protocol = (init.result as { protocolVersion?: string })?.protocolVersion
    if (!protocol) throw new Error('The endpoint returned an invalid MCP initialization response.')
    await httpJsonRpc(
      config,
      { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
      init.sessionId,
      undefined, this.oauth, protocol,
    )
    type Tool = { name?: string; description?: string; inputSchema?: Record<string, unknown> }
    const rawTools: Tool[] = []
    let cursor: string | undefined
    let sessionId = init.sessionId
    const seen = new Set<string>()
    do {
      const listed = await httpJsonRpc(config, { jsonrpc: '2.0', id: 2 + seen.size, method: 'tools/list', params: cursor ? { cursor } : {} }, sessionId, undefined, this.oauth, protocol)
      sessionId = listed.sessionId
      const page = listed.result as { tools?: Tool[]; nextCursor?: string } | undefined
      if (!Array.isArray(page?.tools)) throw new Error('The endpoint returned an invalid MCP tool list.')
      rawTools.push(...page.tools)
      cursor = page.nextCursor
      if (cursor) {
        if (seen.has(cursor) || seen.size >= 100) throw new Error('MCP tool pagination did not finish.')
        seen.add(cursor)
      }
    } while (cursor)
    const tools = rawTools
      .filter((t) => Boolean(t && typeof t.name === 'string' && t.name.trim()))
      .map((t) => ({
        serverId: config.id,
        serverName: config.name,
        name: t.name!,
        namespacedName: buildMcpToolName(config.name, t.name!, usedNames),
        description: (t.description || `MCP tool ${t.name} from ${config.name}`).trim(),
        inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
      }))
    return { tools, sessionId, protocol }
  }

  private async connectEntry(config: McpServerConfig, usedNames: Set<string>): Promise<McpServerStatus> {
    const prev = this.entries.get(config.id)
    prev?.stdio?.dispose()
    const sig = this.configSignature(config)

    if (!config.enabled) {
      const status: McpServerStatus = { id: config.id, name: config.name, enabled: false, status: 'disconnected', tools: [] }
      this.entries.set(config.id, { signature: sig, config, status })
      return status
    }

    try {
      if (config.transport === 'stdio') {
        const stdio = new StdioMcpConnection(config)
        const tools = await stdio.connectAndListTools(usedNames)
        const status: McpServerStatus = { id: config.id, name: config.name, enabled: true, status: 'connected', tools }
        this.entries.set(config.id, { signature: sig, config, status, stdio })
        return status
      }
      const { tools, sessionId, protocol } = await this.connectHttp(config, usedNames)
      const status: McpServerStatus = { id: config.id, name: config.name, enabled: true, status: 'connected', tools }
      this.entries.set(config.id, { signature: sig, config, status, httpSessionId: sessionId, httpProtocol: protocol })
      return status
    } catch (error) {
      const status = this.errorStatus(config, error)
      this.entries.set(config.id, { signature: sig, config, status })
      return status
    }
  }

  listStatuses(configs: McpServerConfig[]): McpServerStatus[] {
    return configs.map(
      (cfg) =>
        this.entries.get(cfg.id)?.status ?? {
          id: cfg.id,
          name: cfg.name,
          enabled: cfg.enabled,
          status: cfg.enabled ? 'disconnected' : 'disconnected',
          tools: [],
        },
    )
  }

  getActiveTools(): McpToolInfo[] {
    const list: McpToolInfo[] = []
    for (const entry of this.entries.values()) {
      if (entry.config.enabled && entry.status.status === 'connected') {
        list.push(...entry.status.tools)
      }
    }
    return list
  }

  resolveTool(namespacedName: string): { serverId: string; rawToolName: string } | undefined {
    return this.toolMap.get(namespacedName)
  }

  async callTool(namespacedName: string, args: Record<string, unknown>): Promise<McpToolCallOutput> {
    const ref = this.toolMap.get(namespacedName)
    if (!ref) {
      throw new Error(`Unknown or disconnected MCP tool: ${namespacedName}`)
    }
    const entry = this.entries.get(ref.serverId)
    if (!entry || !entry.config.enabled) {
      throw new Error(`MCP server is disabled or unavailable for ${namespacedName}`)
    }
    if (entry.config.transport === 'stdio') {
      if (!entry.stdio?.isAlive()) {
        await this.refreshServer(entry.config)
      }
      const refreshed = this.entries.get(ref.serverId)
      if (!refreshed?.stdio?.isAlive()) {
        throw new Error(refreshed?.status.error || `MCP stdio server "${entry.config.name}" is not running`)
      }
      return refreshed.stdio.callTool(ref.rawToolName, args)
    }
    const res = await httpJsonRpc(
      entry.config,
      {
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/call',
        params: { name: ref.rawToolName, arguments: args },
      },
      entry.httpSessionId,
      60_000,
      this.oauth, entry.httpProtocol,
    )
    return extractToolCallResult(res.result)
  }

  disposeAll(): void {
    this.oauth?.cancel()
    for (const entry of this.entries.values()) {
      entry.stdio?.dispose()
    }
    this.entries.clear()
    this.toolMap.clear()
  }
}
