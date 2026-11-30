import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { McpServerConfig } from '../../src/shared/contracts'

interface OAuthSession {
  redirectUri: string
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  expiresAt?: number
}

interface Options {
  read: (id: string, url: string) => string | undefined
  write: (id: string, url: string, value: string) => void
  openBrowser: (url: string) => Promise<void>
  fetch?: typeof fetch
}

const signInRequired = 'Sign in to this MCP account to use its tools.'
class ConsentDeclined extends Error {}

function requireHttps(value: string | URL) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Browser sign-in requires an HTTPS endpoint.')
  return url
}

export class McpOAuth {
  private readonly pending = new Map<string, Promise<string>>()
  private readonly controllers = new Map<AbortController, string>()
  constructor(private readonly options: Options) {}

  private session(config: McpServerConfig): OAuthSession | undefined {
    const raw = this.options.read(config.id, config.url!)
    return raw ? JSON.parse(raw) as OAuthSession : undefined
  }

  private run(config: McpServerConfig, interactive: boolean, challenge?: Response): Promise<string> {
    const key = JSON.stringify([config.id, config.url])
    const active = this.pending.get(key)
    if (active) return active
    const pending = this.authorize(config, interactive, challenge).finally(() => this.pending.delete(key))
    this.pending.set(key, pending)
    return pending
  }

  signIn(config: McpServerConfig) { return this.run(config, true) }

  async fetch(config: McpServerConfig, init: RequestInit): Promise<Response> {
    const send = (token: string) => {
      const headers = new Headers(init.headers)
      headers.set('Authorization', 'Bearer ' + token)
      return (this.options.fetch ?? fetch)(requireHttps(config.url!), { ...init, headers, redirect: 'error' })
    }
    const session = this.session(config)
    if (!session?.tokens) throw new Error(signInRequired)
    const token = session.expiresAt && Date.now() + 15_000 >= session.expiresAt
      ? await this.run(config, false) : session.tokens.access_token
    const response = await send(token)
    if (response.status !== 401) return response
    await response.body?.cancel()
    const current = this.session(config)?.tokens?.access_token
    return send(current && current !== token ? current : await this.run(config, false, response))
  }

  cancel(id?: string) {
    for (const [controller, account] of this.controllers) if (!id || account === id) controller.abort()
  }

  private async authorize(config: McpServerConfig, interactive: boolean, challenge?: Response): Promise<string> {
    const url = requireHttps(config.url!)
    const session = interactive ? { redirectUri: '' } as OAuthSession : this.session(config)
    if (!session || (!interactive && !session.tokens?.refresh_token)) throw new Error(signInRequired)
    const state = randomBytes(32).toString('hex')
    const controller = new AbortController()
    this.controllers.set(controller, config.id)
    const timeout = setTimeout(() => controller.abort(), interactive ? 180_000 : 20_000)
    const server = interactive ? createServer() : undefined
    let verifier = ''
    const fetchFn: typeof fetch = (input, init) => (this.options.fetch ?? fetch)(
      requireHttps(input instanceof Request ? input.url : input), { ...init, redirect: 'error', signal: controller.signal },
    )
    try {
      let codePromise: Promise<string> | undefined
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(0, '127.0.0.1', resolve)
        })
        session.redirectUri = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/oauth/callback'
        codePromise = new Promise<string>((resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error('Sign-in timed out.')), { once: true })
          server.on('request', (req, res) => {
            const callback = URL.canParse(req.url || '/', session.redirectUri) ? new URL(req.url || '/', session.redirectUri) : undefined
            if (req.method !== 'GET' || !callback || callback.origin !== new URL(session.redirectUri).origin || callback.pathname !== '/oauth/callback' || callback.searchParams.get('state') !== state) {
              res.writeHead(400).end('Invalid sign-in callback.')
              return
            }
            const code = callback.searchParams.get('code')
            res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Return to Lumas to view your connection.')
            if (!code || callback.searchParams.has('error')) reject(new ConsentDeclined('The provider declined this sign-in.'))
            else resolve(code)
          })
        })
        // The timeout may occur while metadata is still being fetched.
        void codePromise.catch(() => undefined)
        challenge = await fetchFn(url, {
          method: 'POST',
          headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'Lumas', version: '1' } } }),
        })
        await challenge.body?.cancel()
      }
      const provider: OAuthClientProvider = {
        redirectUrl: session.redirectUri,
        clientMetadata: {
          client_name: 'Lumas', redirect_uris: [session.redirectUri], grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'], token_endpoint_auth_method: 'none',
        },
        state: () => state,
        clientInformation: () => session.client,
        saveClientInformation: info => { session.client = info },
        tokens: () => session.tokens,
        saveTokens: tokens => {
          session.tokens = tokens
          session.expiresAt = tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000
        },
        saveCodeVerifier: value => { verifier = value },
        codeVerifier: () => verifier,
        redirectToAuthorization: async target => {
          if (!interactive) throw new Error(signInRequired)
          await this.options.openBrowser(requireHttps(target).href)
        },
      }
      const hints = challenge && extractWWWAuthenticateParams(challenge)
      const params = { serverUrl: url, scope: hints?.scope, resourceMetadataUrl: hints?.resourceMetadataUrl, fetchFn }
      const result = await auth(provider, params)
      if (result === 'REDIRECT' && codePromise) {
        await auth(provider, { ...params, authorizationCode: await codePromise })
      }
      if (!session.tokens?.access_token) throw new Error(signInRequired)
      this.options.write(config.id, config.url!, JSON.stringify(session))
      return session.tokens.access_token
    } catch (reason) {
      if (!interactive) throw new Error(signInRequired)
      if (controller.signal.aborted) throw new Error('Sign-in timed out or was canceled. Try again.')
      if (reason instanceof ConsentDeclined) throw reason
      throw new Error('Browser sign-in could not finish. This endpoint must support desktop OAuth client registration. You can also connect using a provider-issued bearer token.')
    } finally {
      clearTimeout(timeout)
      controller.abort()
      this.controllers.delete(controller)
      server?.close()
      server?.closeAllConnections()
    }
  }
}
