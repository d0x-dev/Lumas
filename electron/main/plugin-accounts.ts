import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { shell } from 'electron'
import { z } from 'zod'
import type { PluginAccount, PluginConnectInput, PluginService } from '../../src/shared/contracts'
import { MICROSOFT_PLUGINS, isMicrosoftPlugin, type MicrosoftPlugin } from '../../src/shared/contracts'
import type { LumasDatabase } from './db'
import type { ToolDefinition } from './providers/adapters'

const services = z.enum(['gmail', 'meet', 'cloudflare', 'vercel', ...MICROSOFT_PLUGINS])
const credentialsInput = z.string().trim().min(1).max(8192).regex(/^[^\s\x00-\x1f\x7f]+$/, 'Invalid credential format.')
export const pluginConnectSchema = z.object({
  service: services,
  label: z.string().trim().min(1).max(100),
  clientId: credentialsInput.optional(),
  clientSecret: credentialsInput.optional(),
  token: credentialsInput.optional(),
  teamId: z.string().trim().min(1).max(128).optional(),
  tenantId: z.string().uuid().optional(),
}).strict()

interface Credentials {
  token: string
  clientId?: string
  clientSecret?: string
  refreshToken?: string
  expiresAt?: number
  teamId?: string
  tenantId?: string
}

const scopes = {
  gmail: 'https://www.googleapis.com/auth/gmail.readonly',
  meet: 'https://www.googleapis.com/auth/meetings.space.readonly',
  'outlook-email': 'https://graph.microsoft.com/Mail.ReadBasic offline_access',
  'outlook-calendar': 'https://graph.microsoft.com/Calendars.ReadBasic offline_access',
  sharepoint: 'https://graph.microsoft.com/Sites.Read.All offline_access',
  teams: 'https://graph.microsoft.com/Team.ReadBasic.All offline_access',
}
function oauthEndpoints(service: keyof typeof scopes, tenantId?: string) {
  if (isMicrosoftPlugin(service)) {
    const base = 'https://login.microsoftonline.com/' + (tenantId ? z.string().uuid().parse(tenantId) : 'common') + '/oauth2/v2.0/'
    return { provider: 'Microsoft', authorize: base + 'authorize', token: base + 'token' }
  }
  return { provider: 'Google', authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token' }
}
const oauthTokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  expires_in: z.number().positive(),
})

class ServiceError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

async function requestJson(url: URL | string, init: RequestInit, service: string, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(20000)
  const response = await fetch(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (!response.ok) {
    const hint = response.status === 401 ? ' Reconnect the account to renew its credentials.'
      : response.status === 403 ? ' Check the API is enabled and the account has the required read permission.' : ''
    throw new ServiceError(response.status, `${service} returned HTTP ${response.status}.${hint}`)
  }
  try {
    return await response.json()
  } catch {
    throw new Error(service + ' returned an unreadable response.')
  }
}

async function exchangeToken(endpoint: ReturnType<typeof oauthEndpoints>, fields: Record<string, string>, signal?: AbortSignal) {
  return oauthTokenSchema.parse(await requestJson(endpoint.token, { method: 'POST', body: new URLSearchParams(fields) }, endpoint.provider + ' OAuth', signal))
}

// A loopback callback supports installed Desktop clients without hosting a redirect service.
async function desktopCredentials(
  service: keyof typeof scopes, clientId: string, clientSecret: string | undefined, tenantId: string | undefined,
  signal: AbortSignal, openBrowser: (url: string) => Promise<void>,
): Promise<Credentials> {
  const endpoint = oauthEndpoints(service, tenantId)
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(64).toString('base64url')
  const server = createServer()
  let redirectUri = ''
  const code = await new Promise<string>((resolve, reject) => {
    const onAbort = () => reject(new Error(endpoint.provider + ' sign-in cancelled or timed out. Connect again to retry.'))
    signal.addEventListener('abort', onAbort, { once: true })
    server.once('close', () => signal.removeEventListener('abort', onAbort))
    server.on('error', reject)
    server.on('request', (req, res) => {
      const url = URL.parse(req.url || '/', 'http://127.0.0.1')
      if (req.method !== 'GET' || url?.pathname !== '/oauth/callback' || url.searchParams.get('state') !== state) {
        res.writeHead(400).end('Invalid sign-in callback.')
        return
      }
      const code = url.searchParams.get('code')
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store', 'Connection': 'close' })
        .end(code ? 'Sign-in received. Return to Lumas to finish connecting.' : 'Sign-in cancelled. Return to Lumas.')
      if (code) resolve(code)
      else reject(new Error(endpoint.provider + ' sign-in was declined. Connect again to grant access.'))
    })
    server.listen({ port: 0, host: '127.0.0.1', signal }, () => {
      const callbackHost = isMicrosoftPlugin(service) ? 'localhost' : '127.0.0.1'
      redirectUri = `http://${callbackHost}:${(server.address() as AddressInfo).port}/oauth/callback`
      const authorize = new URL(endpoint.authorize)
      authorize.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopes[service],
        state, ...(isMicrosoftPlugin(service) ? { prompt: 'select_account' } : { access_type: 'offline', prompt: 'select_account consent' }),
        code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }).toString()
      void openBrowser(authorize.href).catch(reject)
    })
    if (signal.aborted) onAbort()
  }).finally(() => { server.close() })

  const tokens = await exchangeToken(endpoint, {
    grant_type: 'authorization_code', client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}),
    redirect_uri: redirectUri, code, code_verifier: verifier,
  }, signal)
  if (!tokens.refresh_token) throw new Error(endpoint.provider + ' did not grant offline access. Connect again and grant the requested permission.')
  return { clientId, clientSecret, tenantId, token: tokens.access_token, refreshToken: tokens.refresh_token, expiresAt: Date.now() + tokens.expires_in * 1000 }
}

const querySchema = z.object({
  action: z.enum(['accounts', 'list']),
  service: services,
  accountId: z.string().uuid().optional(),
  query: z.string().max(512).optional(),
  cursor: z.string().min(1).max(8192).optional(),
  limit: z.number().int().min(1).max(10).default(5),
}).strict()

export const pluginTool: ToolDefinition = {
  name: 'read_plugin',
  description: 'Read connected accounts. Use accounts to find enabled IDs for the requested service and ask which account if ambiguous. Use list for Gmail summaries, Outlook inbox headers, Outlook calendar events, SharePoint site search, joined Teams, Meet records, Cloudflare zones or Vercel projects. Continue with the returned cursor.',
  parameters: { type: 'object', properties: {
    action: { type: 'string', enum: ['accounts', 'list'] }, service: { type: 'string', enum: services.options },
    accountId: { type: 'string' }, query: { type: 'string', description: 'Gmail search query or SharePoint site search term.' },
    cursor: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 10 },
  }, required: ['action', 'service'], additionalProperties: false },
}

interface ListOptions { limit: number; cursor?: string; query?: string }

const graphPaths: Record<MicrosoftPlugin, string> = {
  'outlook-email': '/v1.0/me/mailFolders/inbox/messages',
  'outlook-calendar': '/v1.0/me/events',
  sharepoint: '/v1.0/sites',
  teams: '/v1.0/me/joinedTeams',
}
const dateTime = z.object({ dateTime: z.string(), timeZone: z.string() })
const graphSchemas = {
  'outlook-email': z.object({ id: z.string(), subject: z.string().nullable().optional(), receivedDateTime: z.string().optional(),
    from: z.object({ emailAddress: z.object({ name: z.string().optional(), address: z.string().optional() }) }).nullable().optional() }),
  'outlook-calendar': z.object({ id: z.string(), subject: z.string().nullable().optional(), start: dateTime, end: dateTime, isAllDay: z.boolean().optional() }),
  sharepoint: z.object({ id: z.string(), displayName: z.string().nullable().optional(), webUrl: z.string().optional() }),
  teams: z.object({ id: z.string(), displayName: z.string().nullable().optional(), description: z.string().nullable().optional() }),
}

async function listGraph(service: MicrosoftPlugin, options: ListOptions, read: (url: URL) => Promise<unknown>) {
  const url = new URL(graphPaths[service], 'https://graph.microsoft.com')
  // joinedTeams has no OData parameters. Page its projected result locally.
  if (service === 'teams') {
    const offset = z.coerce.number().int().min(0).safe().parse(options.cursor ?? 0)
    const { value } = z.object({ value: z.array(graphSchemas.teams) }).parse(await read(url))
    return { items: value.slice(offset, offset + options.limit), cursor: offset + options.limit < value.length ? String(offset + options.limit) : undefined }
  }
  if (options.cursor) {
    // Reuse only query parameters from the service's next link. Credentials
    // always go to the fixed Graph origin and fixed service route above.
    const next = new URL(options.cursor)
    if (url.origin !== next.origin || url.pathname.toLowerCase() !== next.pathname.toLowerCase() ||
        next.username || next.password || next.hash) throw new Error('Invalid Microsoft Graph page cursor.')
    url.search = next.search
  } else {
    url.searchParams.set('$top', String(options.limit))
    url.searchParams.set('$select', Object.keys(graphSchemas[service].shape).join(','))
    if (service === 'outlook-email') url.searchParams.set('$orderby', 'receivedDateTime desc')
    if (service === 'sharepoint') url.searchParams.set('search', options.query || '*')
  }
  const page = z.object({ value: z.array(z.unknown()), '@odata.nextLink': z.string().optional() }).parse(await read(url))
  return { items: page.value.slice(0, options.limit).map(item => graphSchemas[service].parse(item)), cursor: page['@odata.nextLink'] }
}

async function listResources(service: PluginService, credentials: Credentials, options: ListOptions, signal?: AbortSignal, test = false) {
  const read = (url: URL) => requestJson(url, { headers: { Authorization: 'Bearer ' + credentials.token } }, service, signal)
  if (isMicrosoftPlugin(service)) return listGraph(service, options, read)
  const { limit, cursor } = options
  switch (service) {
    case 'gmail': {
      const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages')
      url.searchParams.set('maxResults', String(limit))
      if (cursor) url.searchParams.set('pageToken', cursor)
      if (options.query) url.searchParams.set('q', options.query)
      const list = z.object({ messages: z.array(z.object({ id: z.string() })).optional(), nextPageToken: z.string().optional() }).parse(await read(url))
      if (test) return
      const items = await Promise.all((list.messages || []).slice(0, limit).map(async ({ id }) => {
        const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages/' + encodeURIComponent(id))
        url.searchParams.set('format', 'metadata')
        for (const header of ['From', 'Subject', 'Date']) url.searchParams.append('metadataHeaders', header)
        const message = z.object({ snippet: z.string().optional(), payload: z.object({
          headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
        }).optional() }).parse(await read(url))
        return { id, snippet: message.snippet, headers: message.payload?.headers }
      }))
      return { items, cursor: list.nextPageToken }
    }
    case 'meet': {
      const url = new URL('https://meet.googleapis.com/v2/conferenceRecords')
      url.searchParams.set('pageSize', String(limit))
      if (cursor) url.searchParams.set('pageToken', cursor)
      const list = z.object({ conferenceRecords: z.array(z.object({
        name: z.string(), space: z.string(), startTime: z.string(), endTime: z.string().optional(),
      })).optional(), nextPageToken: z.string().optional() }).parse(await read(url))
      return { items: list.conferenceRecords || [], cursor: list.nextPageToken }
    }
    case 'cloudflare': {
      const url = new URL('https://api.cloudflare.com/client/v4/zones')
      const page = z.coerce.number().int().positive().parse(cursor ?? '1')
      url.searchParams.set('page', String(page))
      url.searchParams.set('per_page', String(limit))
      const list = z.object({
        success: z.literal(true), result: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })),
        result_info: z.object({ total_pages: z.number() }).optional(),
      }).parse(await read(url))
      return { items: list.result, cursor: page < (list.result_info?.total_pages ?? page) ? String(page + 1) : undefined }
    }
    case 'vercel': {
      const url = new URL('https://api.vercel.com/v9/projects')
      url.searchParams.set('limit', String(limit))
      if (credentials.teamId) url.searchParams.set('teamId', credentials.teamId)
      if (cursor) url.searchParams.set('until', cursor)
      const list = z.object({ projects: z.array(z.object({
        id: z.string(), name: z.string(), framework: z.string().nullable().optional(),
      })), pagination: z.object({ next: z.number().nullable().optional() }).optional() }).parse(await read(url))
      return { items: list.projects, cursor: list.pagination?.next ? String(list.pagination.next) : undefined }
    }
  }
}

export class PluginAccounts {
  private pending?: AbortController
  private readonly refreshing = new Map<string, Promise<Credentials>>()
  constructor(private readonly db: LumasDatabase, private readonly openBrowser = (url: string) => shell.openExternal(url)) {}

  cancelConnect(): void { this.pending?.abort() }

  async connect(input: PluginConnectInput): Promise<PluginAccount> {
    const parsed = pluginConnectSchema.parse(input)
    const { service, clientId, clientSecret, token, teamId, tenantId } = parsed
    const account = { id: randomUUID(), service, label: parsed.label, enabled: true }
    let controller: AbortController | undefined
    try {
      let credentials: Credentials
      if (service === 'gmail' || service === 'meet' || isMicrosoftPlugin(service)) {
        const microsoft = isMicrosoftPlugin(service)
        if (!clientId || (!microsoft && !clientSecret)) throw new Error(microsoft ? 'Enter your Microsoft application client ID.' : 'Enter the Google Desktop OAuth client ID and client secret.')
        if (microsoft) z.string().uuid('Enter a valid Microsoft application client ID.').parse(clientId)
        if (this.pending) throw new Error('Finish or cancel the open sign-in first.')
        this.pending = controller = new AbortController()
        credentials = await desktopCredentials(service, clientId, microsoft ? undefined : clientSecret, microsoft ? tenantId : undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]), this.openBrowser)
      } else {
        if (!token) throw new Error('Enter the service API token.')
        credentials = { token, teamId: service === 'vercel' ? teamId : undefined }
      }
      await listResources(service, credentials, { limit: 1 }, controller?.signal, true)
      controller?.signal.throwIfAborted()
      this.db.insertPluginAccount(account, JSON.stringify(credentials))
      return account
    } finally {
      if (controller) this.pending = undefined
    }
  }

  private async renew(id: string, service: PluginService, credentials: Credentials): Promise<Credentials> {
    const active = this.refreshing.get(id)
    if (active) return active
    if (!(service === 'gmail' || service === 'meet' || isMicrosoftPlugin(service)) || !credentials.refreshToken || !credentials.clientId) throw new Error('Reconnect this account.')
    const refresh = exchangeToken(oauthEndpoints(service, credentials.tenantId), {
      grant_type: 'refresh_token', client_id: credentials.clientId,
      ...(credentials.clientSecret ? { client_secret: credentials.clientSecret } : {}),
      refresh_token: credentials.refreshToken,
    }).then(tokens => {
      const updated = { ...credentials, token: tokens.access_token, refreshToken: tokens.refresh_token ?? credentials.refreshToken,
        expiresAt: Date.now() + tokens.expires_in * 1000 }
      this.db.updatePluginCredentials(id, JSON.stringify(updated))
      return updated
    }).finally(() => this.refreshing.delete(id))
    this.refreshing.set(id, refresh)
    return refresh
  }

  private async read(id: string, service: PluginService, options: ListOptions, test: boolean, signal?: AbortSignal) {
    const requireAccount = () => {
      const account = this.db.listPluginAccounts().find(a => a.id === id && a.service === service)
      if (!account || (!test && !account.enabled)) throw new Error('This account is unavailable for the selected plugin.')
    }
    requireAccount()
    let credentials = JSON.parse(this.db.readPluginCredentials(id)) as Credentials
    if (credentials.expiresAt && Date.now() + 60000 >= credentials.expiresAt) credentials = await this.renew(id, service, credentials)
    requireAccount()
    let result
    try {
      result = await listResources(service, credentials, options, signal, test)
    } catch (error) {
      if (!(error instanceof ServiceError) || error.status !== 401 || !credentials.refreshToken) throw error
      requireAccount()
      const stored = JSON.parse(this.db.readPluginCredentials(id)) as Credentials
      credentials = stored.token === credentials.token ? await this.renew(id, service, stored) : stored
      requireAccount()
      result = await listResources(service, credentials, options, signal, test)
    }
    requireAccount()
    return result
  }

  async test(id: string): Promise<void> {
    const account = this.db.listPluginAccounts().find(a => a.id === id)
    if (!account) throw new Error('Account is disconnected.')
    await this.read(id, account.service, { limit: 1 }, true)
  }

  async run(args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    const { action, service, accountId, ...options } = querySchema.parse(args)
    if (action === 'accounts') {
      return JSON.stringify(this.db.listPluginAccounts().filter(a => a.enabled && a.service === service))
    }
    if (!accountId) throw new Error('Choose a connected account ID first.')
    return JSON.stringify(await this.read(accountId, service, options, false, signal))
  }
}
