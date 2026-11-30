const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')

// The installed SQLite module uses Electron's ABI. Run the production DB and service
// classes there while replacing network responses and the interactive browser.
if (!process.versions.electron) {
  test('Plugin account integration under Electron', () => {
    const { spawnSync } = require('node:child_process')
    const run = spawnSync(require('electron'), [__filename], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000, windowsHide: true,
    })
    assert.equal(run.status, 0, [run.error, run.stdout, run.stderr].filter(Boolean).join('\n'))
  })
} else {
  const ts = require('typescript')
  const { createHash } = require('node:crypto')
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  }).outputText, filename)
  const { PluginAccounts } = require('../electron/main/plugin-accounts.ts')
  const { LumasDatabase } = require('../electron/main/db.ts')
  const { SecretVault } = require('../electron/main/vault.ts')
  const { McpManager } = require('../electron/main/mcp-manager.ts')

  test('MCP migration, masked editing, real runtime requests and credential removal', async t => {
    const path = require('node:path')
    const os = require('node:os')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumas-mcp-credentials-'))
    const dbPath = path.join(dir, 'test.db')
    let available = false
    const vault = new SecretVault({
      isAvailable: () => available,
      encrypt: text => { assert.ok(available); return Buffer.from(text).toString('base64') },
      decrypt: text => { assert.ok(available); return Buffer.from(text, 'base64').toString() },
    })
    let db = new LumasDatabase(dbPath, vault)
    const http = { id: 'remote', enabled: true, name: 'Remote', transport: 'http', url: 'https://fixture.test/mcp', headers: { Authorization: 'Bearer legacy-header-secret' } }
    const local = { id: 'local', enabled: false, name: 'Local', transport: 'stdio', command: 'example', env: { KEY: 'legacy-env-secret' } }
    const stored = () => db.getSettingValue('app_settings')
    // Produce a profile from before migration, then reopen it exactly as startup does.
    db.setSettingValue('app_settings', { ...stored(), mcpServers: [http, local] })
    db.close()
    db = new LumasDatabase(dbPath, vault)
    t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }) })
    assert.equal(db.getSettings().mcpServers[0].headers.Authorization, '[stored value]')
    db.saveSettings({ theme: 'light' })
    assert.equal(stored().mcpServers[0].headers.Authorization, http.headers.Authorization)
    db.close()
    available = true
    db = new LumasDatabase(dbPath, vault)
    assert.doesNotMatch(JSON.stringify(stored()), /legacy-header-secret|legacy-env-secret/)
    const catalog = db.getSettings().mcpServers
    assert.deepEqual(db.resolveMcpCredentials(catalog[1]).env, local.env)
    assert.equal(catalog[0].credentialsEnc, undefined)
    assert.ok(stored().mcpServers.every(cfg => cfg.credentialsEnc))
    const original = stored().mcpServers[0].credentialsEnc
    db.saveSettings({ fontSize: 'large' })
    assert.equal(stored().mcpServers[0].credentialsEnc, original)
    assert.throws(() => db.saveSettings({ mcpServers: [{ ...catalog[0], url: 'https://changed.test/mcp' }] }), /new MCP value/)
    assert.throws(() => db.resolveMcpCredentials({ ...catalog[1], args: ['--other-command'] }), /new MCP value/)
    const manager = new McpManager(cfg => db.resolveMcpCredentials(cfg))
    t.after(() => manager.disposeAll())
    const auth = []
    t.mock.method(global, 'fetch', async (url, init) => {
      auth.push(new Headers(init.headers).get('Authorization'))
      const { id, method } = JSON.parse(init.body)
      return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/list' ? { tools: [] } : { protocolVersion: '2025-03-26' } })
    })
    assert.equal((await manager.testTransient(catalog[0])).status, 'connected')
    assert.deepEqual(new Set(auth), new Set(['Bearer legacy-header-secret']))
    const saved = db.saveSettings({ mcpServers: [{ ...catalog[0], name: 'Renamed', headers: {
      ...catalog[0].headers, 'X-New': 'second-value',
    } }, { ...catalog[1], env: {} }] })
    assert.doesNotMatch(JSON.stringify(saved), /second-value|legacy-header-secret|legacy-env-secret|credentialsEnc/)
    assert.deepEqual(db.resolveMcpCredentials(saved.mcpServers[0]).headers, { ...http.headers, 'X-New': 'second-value' })
    assert.equal(stored().mcpServers[1].credentialsEnc, undefined)
    const cleared = db.saveSettings({ mcpServers: [{ ...saved.mcpServers[0], headers: {} }] })
    assert.deepEqual(db.resolveMcpCredentials(cleared.mcpServers[0]).headers, {})
    assert.equal(stored().mcpServers.length, 1)
    assert.equal(stored().mcpServers[0].credentialsEnc, undefined)
  })

  test('MCP desktop OAuth registers, validates the callback, discovers paged SSE tools and refreshes the correct account', async t => {
    const { McpOAuth } = require('../electron/main/mcp-oauth.ts')
    const db = new LumasDatabase(':memory:', new SecretVault({
      isAvailable: () => true, encrypt: s => Buffer.from(s).toString('base64'), decrypt: s => Buffer.from(s, 'base64').toString(),
    }))
    t.after(() => db.close())
    const url = 'https://mcp.fixture.test/mcp'
    const issuer = 'https://id.fixture.test'
    const metadata = 'https://mcp.fixture.test/.well-known/oauth-protected-resource'
    const config = { id: 'first', name: 'First', url, auth: 'browser', transport: 'http', enabled: true }
    const second = { ...config, id: 'second', name: 'Second' }
    db.saveSettings({ mcpServers: [config, second] })
    let requests = 0, opens = 0, refreshes = 0, accepts = 'issued', challenge, redirect
    const network = async (input, init) => {
      const requestUrl = new URL(input)
      if (requestUrl.href === url) {
        requests++
        if (new Headers(init.headers).get('Authorization') !== 'Bearer ' + accepts) {
          return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer resource_metadata="' + metadata + '"' } })
        }
        const { id, method, params } = JSON.parse(init.body)
        if (method === 'initialize') return Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-03-26' } }, { headers: { 'mcp-session-id': 'test-session' } })
        assert.equal(new Headers(init.headers).get('MCP-Protocol-Version'), '2025-03-26')
        assert.equal(new Headers(init.headers).get('Mcp-Session-Id'), 'test-session')
        if (method === 'notifications/initialized') return new Response(null, { status: 202 })
        if (method === 'tools/list') {
          const result = params.cursor ? { tools: [{ name: 'two' }] } : { tools: [{ name: 'one' }], nextCursor: 'next' }
          const line = 'data: ' + JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n\n'
          return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(line)) } }), { headers: { 'Content-Type': 'text/event-stream' } })
        }
        assert.equal(method, 'tools/call')
        return Response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: params.name }] } })
      }
      if (requestUrl.href === metadata) return Response.json({ resource: url, authorization_servers: [issuer] })
      if (requestUrl.pathname.startsWith('/.well-known/oauth-authorization-server')) return Response.json({
        issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
        registration_endpoint: issuer + '/register', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
      })
      if (requestUrl.href === issuer + '/register') {
        const data = JSON.parse(init.body)
        redirect = data.redirect_uris[0]
        return Response.json({ ...data, client_id: 'lumas-client' }, { status: 201 })
      }
      if (requestUrl.href === issuer + '/token') {
        if (init.body.get('grant_type') === 'refresh_token') {
          assert.equal(init.body.get('refresh_token'), 'renew')
          refreshes++
          return Response.json({ access_token: 'rotated', token_type: 'Bearer', refresh_token: 'next' })
        }
        assert.equal(init.body.get('code'), 'callback-code')
        assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'), challenge)
        return Response.json({ access_token: 'issued', token_type: 'Bearer', refresh_token: 'renew' })
      }
      return new Response(null, { status: 404 })
    }
    const oauth = new McpOAuth({
      read: (id, endpoint) => db.readMcpOAuth(id, endpoint),
      write: (id, endpoint, value) => db.writeMcpOAuth(id, endpoint, value),
      fetch: network,
      openBrowser: async target => {
        opens++
        const auth = new URL(target)
        challenge = auth.searchParams.get('code_challenge')
        assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
        assert.equal(auth.searchParams.get('redirect_uri'), redirect)
        const callback = new URL(redirect)
        callback.searchParams.set('code', 'callback-code')
        callback.searchParams.set('state', 'incorrect')
        assert.equal((await fetch(callback)).status, 400)
        callback.searchParams.set('state', auth.searchParams.get('state'))
        assert.equal((await fetch(callback)).status, 200)
      },
    })
    const manager = new McpManager(cfg => cfg, oauth)
    t.after(() => manager.disposeAll())
    assert.match((await manager.testTransient(config)).error, /Sign in/)
    assert.equal(requests, 0)
    const connected = await manager.signIn(config)
    assert.deepEqual(connected.tools.map(x => x.name), ['one', 'two'])
    accepts = 'rotated'
    assert.equal((await manager.callTool(connected.tools[0].namespacedName, {})).text, 'one')
    assert.equal(refreshes, 1)
    assert.equal(opens, 1)
    assert.match((await manager.testTransient(second)).error, /Sign in/)
    assert.equal(db.readMcpOAuth(config.id, issuer), undefined)
    assert.doesNotMatch(JSON.stringify(db.getSettings()), /oauthEnc|rotated|renew/)
    db.saveSettings({ mcpServers: [{ ...config, name: 'Renamed' }, second] })
    assert.equal(JSON.parse(db.readMcpOAuth(config.id, url)).tokens.access_token, 'rotated')
    db.saveSettings({ mcpServers: [{ ...config, url: url + '2' }, second] })
    assert.equal(db.readMcpOAuth(config.id, url + '2'), undefined)
    assert.throws(() => db.writeMcpOAuth(config.id, url, 'stale'), /changed/)
  })

  test('Microsoft delegated sign-in, refresh, and four scoped Graph readers', async t => {
    const vault = new SecretVault({
      isAvailable: () => true, encrypt: text => Buffer.from(text).toString('base64'),
      decrypt: text => Buffer.from(text, 'base64').toString(),
    })
    const db = new LumasDatabase(':memory:', vault)
    t.after(() => db.close())
    const fetchLocal = global.fetch
    const tenant = '54f07ad7-bfbf-44be-ad46-e66a06cbb172'
    const clientId = '1008cb1b-3dfc-4b90-bcb5-fe6dde8f321f'
    const fixtures = [
      ['outlook-email', 'Mail.ReadBasic', '/v1.0/me/mailFolders/inbox/messages', { id: 'mail', subject: 'Status' }],
      ['outlook-calendar', 'Calendars.ReadBasic', '/v1.0/me/events', { id: 'event', subject: 'Review', start: { dateTime: '2026-11-26T12:00:00', timeZone: 'UTC' }, end: { dateTime: '2026-11-26T13:00:00', timeZone: 'UTC' } }],
      ['sharepoint', 'Sites.Read.All', '/v1.0/sites', { id: 'site', displayName: 'Design' }],
      ['teams', 'Team.ReadBasic.All', '/v1.0/me/joinedTeams', { id: 'team', displayName: 'Design' }],
    ]
    let scope, endpoint, resource, authorization, renewed = 0
    t.mock.method(global, 'fetch', async (input, init) => {
      const url = new URL(input)
      if (url.origin === 'https://login.microsoftonline.com') {
        assert.equal(url.pathname, '/' + tenant + '/oauth2/v2.0/token')
        assert.equal(init.body.has('client_secret'), false)
        assert.equal(init.body.get('client_id'), clientId)
        if (init.body.get('grant_type') === 'refresh_token') {
          renewed++
          assert.equal(init.body.get('refresh_token'), 'fixture-refresh')
          return Response.json({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 })
        }
        assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'), authorization.searchParams.get('code_challenge'))
        assert.equal(init.body.get('redirect_uri'), authorization.searchParams.get('redirect_uri'))
        return Response.json({ access_token: 'initial', refresh_token: 'fixture-refresh', expires_in: 30 })
      }
      assert.equal(url.origin, 'https://graph.microsoft.com')
      assert.equal(url.pathname, endpoint)
      if (endpoint.endsWith('joinedTeams')) assert.equal(url.search, '')
      if (endpoint.endsWith('/sites')) assert.ok(url.searchParams.get('search'))
      return Response.json({ value: [{ ...resource, unrequestedProperty: 'omit' }, { ...resource, id: 'second' }],
        '@odata.nextLink': url.href + '&$skip=2' })
    })
    const api = new PluginAccounts(db, async text => {
      authorization = new URL(text)
      assert.equal(authorization.origin, 'https://login.microsoftonline.com')
      assert.equal(authorization.pathname, '/' + tenant + '/oauth2/v2.0/authorize')
      assert.equal(authorization.searchParams.get('scope'), 'https://graph.microsoft.com/' + scope + ' offline_access')
      const callback = new URL(authorization.searchParams.get('redirect_uri'))
      assert.equal(callback.hostname, 'localhost')
      callback.searchParams.set('code', 'fixture-code')
      callback.searchParams.set('state', authorization.searchParams.get('state'))
      assert.equal((await fetchLocal(callback)).status, 200)
    })
    const signal = new AbortController().signal
    for (const [service, permission, path, record] of fixtures) {
      scope = permission
      endpoint = path
      resource = record
      const account = await api.connect({ service, label: service, clientId, tenantId: tenant })
      const input = { action: 'list', service, accountId: account.id, limit: 1 }
      const page = JSON.parse(await api.run(input, signal))
      assert.deepEqual(page.items, [record])
      assert.ok(page.cursor)
      const next = JSON.parse(await api.run({ ...input, cursor: page.cursor }, signal))
      if (service === 'teams') assert.equal(next.items[0].id, 'second')
      else await assert.rejects(() => api.run({ ...input, cursor: 'https://example.com/other' }, signal), /Invalid Microsoft Graph page cursor/)
      assert.equal(JSON.parse(db.readPluginCredentials(account.id)).refreshToken, 'rotated')
    }
    assert.equal(renewed, 4)
  })

  test('Account lifecycle, Google consent and service reads', async t => {
    const vault = new SecretVault({
      isAvailable: () => true,
      encrypt: text => Buffer.from(text).toString('base64'),
      decrypt: text => Buffer.from(text, 'base64').toString(),
    })
    const db = new LumasDatabase(':memory:', vault)
    t.after(() => db.close())
    const fetchLocal = global.fetch
    let authURL, cancelled = false, refreshes = 0, denied = false, rejectNextGoogleRead = false
    const calls = []
    t.mock.method(global, 'fetch', async (input, init) => {
      const url = new URL(input)
      calls.push({ url, auth: init.headers?.Authorization })
      if (denied) return new Response('credential-fixture', { status: 403 })
      if (url.hostname === 'oauth2.googleapis.com') {
        if (init.body.get('grant_type') === 'refresh_token') {
          refreshes++
          assert.equal(init.body.get('refresh_token'), 'fixture-refresh')
          return Response.json({ access_token: 'renewed', expires_in: 3600 })
        }
        const expected = createHash('sha256').update(init.body.get('code_verifier')).digest('base64url')
        assert.equal(authURL.searchParams.get('code_challenge'), expected)
        assert.equal(init.body.get('redirect_uri'), authURL.searchParams.get('redirect_uri'))
        assert.equal(init.body.get('code'), 'fixture-code')
        return Response.json({ access_token: 'first-google-token', refresh_token: 'fixture-refresh', expires_in: 1 })
      }
      if (url.hostname === 'gmail.googleapis.com') {
        if (rejectNextGoogleRead) {
          rejectNextGoogleRead = false
          return new Response(null, { status: 401 })
        }
        if (url.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'm1' }], nextPageToken: 'page2' })
        assert.equal(url.searchParams.get('format'), 'metadata')
        return Response.json({ snippet: 'hello', payload: { headers: [{ name: 'Subject', value: 'A message' }] } })
      }
      if (url.hostname === 'meet.googleapis.com') return Response.json({ conferenceRecords: [{ name: 'conferenceRecords/c1', space: 'spaces/s', startTime: '2026-01-01T00:00:00Z' }] })
      if (url.hostname === 'api.cloudflare.com') return Response.json({ success: true, result: [{ id: 'z1', name: 'example.com', status: 'active' }], result_info: { total_pages: 3 } })
      assert.equal(url.hostname, 'api.vercel.com')
      assert.equal(url.searchParams.get('teamId'), 'team_example')
      return Response.json({ projects: [{ id: 'p1', name: 'Example', framework: null, env: ['hidden'] }], pagination: { next: 10 } })
    })
    const api = new PluginAccounts(db, async url => {
      authURL = new URL(url)
      assert.equal(authURL.origin, 'https://accounts.google.com')
      if (cancelled) { api.cancelConnect(); return }
      const callback = new URL(authURL.searchParams.get('redirect_uri'))
      assert.equal(callback.hostname, '127.0.0.1')
      callback.searchParams.set('code', 'fixture-code')
      callback.searchParams.set('state', 'wrong')
      assert.equal((await fetchLocal(callback)).status, 400)
      callback.searchParams.set('state', authURL.searchParams.get('state'))
      assert.equal((await fetchLocal(callback)).status, 200)
    })
    const signal = new AbortController().signal
    const read = (a, query) => api.run({ action: 'list', accountId: a.id, service: a.service, query }, signal).then(JSON.parse)
    const credentials = { label: 'One', clientId: 'fixture-id', clientSecret: 'fixture-secret' }
    const gmail = await api.connect({ ...credentials, service: 'gmail' })
    assert.equal(authURL.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.readonly')
    const [mail] = await Promise.all([read(gmail, 'subject:message'), read(gmail, 'from:example.com')])
    assert.equal(refreshes, 1)
    assert.equal(mail.cursor, 'page2')
    assert.equal(mail.items[0].headers[0].value, 'A message')
    assert.ok(calls.some(c => c.url.searchParams.get('q') === 'subject:message' && c.auth === 'Bearer renewed'))
    rejectNextGoogleRead = true
    await api.test(gmail.id)
    assert.equal(refreshes, 2)
    const meet = await api.connect({ ...credentials, service: 'meet' })
    assert.equal(authURL.searchParams.get('scope'), 'https://www.googleapis.com/auth/meetings.space.readonly')
    assert.equal((await read(meet)).items[0].space, 'spaces/s')

    const cf = await api.connect({ service: 'cloudflare', label: 'Cloud', token: 'fixture-cf' })
    const vercel = await api.connect({ service: 'vercel', label: 'Deploy', token: 'fixture-v', teamId: 'team_example' })
    assert.equal((await read(cf)).cursor, '2')
    assert.deepEqual((await read(vercel)).items, [{ id: 'p1', name: 'Example', framework: null }])
    const listed = db.listPluginAccounts()
    assert.equal(listed.length, 4)
    for (const a of listed) assert.deepEqual(Object.keys(a).sort(), ['enabled', 'id', 'label', 'service'])
    await assert.rejects(() => read({ ...cf, service: 'vercel' }), /unavailable/)
    db.setPluginAccountEnabled(cf.id, false)
    assert.deepEqual(JSON.parse(await api.run({ service: 'cloudflare', action: 'accounts' }, signal)), [])
    await assert.rejects(() => read(cf), /unavailable/)
    await api.test(cf.id)
    db.deletePluginAccount(cf.id)
    await assert.rejects(() => api.test(cf.id), /disconnected/)
    denied = true
    await assert.rejects(() => api.connect({ service: 'cloudflare', label: 'Invalid', token: 'fixture' }), /HTTP 403/)
    denied = false
    cancelled = true
    await assert.rejects(() => api.connect({ ...credentials, service: 'gmail' }), /cancelled/)
    assert.equal(db.listPluginAccounts().length, 3)
  })
}
