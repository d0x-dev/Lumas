import { createServer } from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { appendFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

const host = '127.0.0.1'
const defaultPort = 11436
const messageLimit = 1000
const bodyLimit = 100_000

let activeServer

async function loadToken(tokenPath) {
  try {
    const existing = (await readFile(tokenPath, 'utf8')).trim()
    if (existing.length >= 16) return existing
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }

  const token = randomBytes(32).toString('base64url')
  try {
    await writeFile(tokenPath, `${token}\n`, { mode: 0o600, flag: 'wx' })
    return token
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const current = (await readFile(tokenPath, 'utf8')).trim()
    if (current.length >= 16) return current
    await writeFile(tokenPath, `${token}\n`, { mode: 0o600 })
    return token
  }
}

export async function startBridgeServer() {
  if (activeServer?.listening) return activeServer

  const port = Number(process.env.LUMAS_BRIDGE_PORT || defaultPort)
  const dataDirectory = process.env.LUMAS_BRIDGE_DATA_DIR || join(
    process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'Lumas',
  )
  const tokenPath = join(dataDirectory, 'bridge.token')
  const journalPath = join(dataDirectory, 'bridge-messages.jsonl')
  const clients = new Set()
  const token = await (async () => {
    await mkdir(dataDirectory, { recursive: true })
    return loadToken(tokenPath)
  })()
  let messages = []

  let writeQueue = Promise.resolve()

  try {
    const currentSize = (await stat(journalPath)).size
    if (currentSize <= 10_000_000) {
      const journal = await readFile(journalPath, 'utf8')
      for (const line of journal.split('\n')) {
        if (!line.trim()) continue
        try {
          messages.push(JSON.parse(line))
        } catch {
          // Skip malformed/truncated journal lines on recovery.
        }
      }
      messages = messages.slice(-messageLimit)
    }
  } catch {
    messages = []
  }

  function sendJson(response, status, value) {
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    response.end(JSON.stringify(value))
  }

  function isAuthorized(request) {
    const header = request.headers.authorization || ''
    if (!token || !header.startsWith('Bearer ')) return false
    const supplied = header.slice(7)
    const expected = Buffer.from(token)
    const actual = Buffer.from(supplied)
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }

  async function readBody(request) {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > bodyLimit) throw new Error('Request body is too large')
      chunks.push(chunk)
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Request body must be a JSON object')
    }
    return parsed
  }

  function broadcast(message) {
    const payload = `data: ${JSON.stringify(message)}\n\n`
    for (const client of clients) {
      if (client.to === message.to && !client.response.writableEnded) {
        try {
          client.response.write(payload)
        } catch {
          clients.delete(client)
        }
      }
    }
  }

  function getMessages(url) {
    const to = url.searchParams.get('to')
    const after = url.searchParams.get('after') || ''
    const index = after ? messages.findIndex(message => message.id === after) : -1
    const next = index >= 0 ? messages.slice(index + 1) : messages
    return next.filter(message => !to || message.to === to).slice(-100)
  }

  async function persistMessage(message) {
    const job = writeQueue.then(async () => {
      try {
        const info = await stat(journalPath).catch(() => null)
        if (info && info.size > 10_000_000) {
          const compacted = messages.map(item => JSON.stringify(item)).join('\n')
          await writeFile(journalPath, compacted ? `${compacted}\n` : '', 'utf8')
          return
        }
      } catch {
        // Fall through to append
      }
      await appendFile(journalPath, `${JSON.stringify(message)}\n`, 'utf8')
    })
    writeQueue = job.catch(() => undefined)
    await job
  }

  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://${host}:${port}`)

    if (!isAuthorized(request)) {
      sendJson(response, 401, { error: 'Unauthorized' })
      return
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      sendJson(response, 200, { status: 'ok', service: 'lumas-local-bridge', port })
      return
    }

    if (request.method === 'GET' && url.pathname === '/v1/messages') {
      sendJson(response, 200, { messages: getMessages(url) })
      return
    }

    if (request.method === 'GET' && url.pathname === '/v1/events') {
      const to = url.searchParams.get('to') || 'codex'
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      const client = { response, to }
      clients.add(client)
      for (const message of getMessages(url)) response.write(`data: ${JSON.stringify(message)}\n\n`)
      const heartbeat = setInterval(() => response.write(': keep-alive\n\n'), 20_000)
      request.on('close', () => {
        clearInterval(heartbeat)
        clients.delete(client)
      })
      return
    }

    if (request.method === 'POST' && url.pathname === '/v1/messages') {
      let body
      try {
        body = await readBody(request)
      } catch (error) {
        sendJson(response, 400, { error: error instanceof Error ? error.message : 'Invalid JSON' })
        return
      }

      const roles = ['antigravity', 'codex', 'user']
      const types = ['message', 'task', 'result', 'status']
      if (!roles.includes(body.from) || !roles.includes(body.to) || body.from === body.to || !types.includes(body.type)) {
        sendJson(response, 400, { error: 'Message requires distinct valid from/to roles and a supported type' })
        return
      }
      if (typeof body.content !== 'string' || !body.content.trim() || body.content.length > 50_000) {
        sendJson(response, 400, { error: 'Message content must be between 1 and 50000 characters' })
        return
      }

      const message = {
        id: randomUUID(),
        conversationId: typeof body.conversationId === 'string' ? body.conversationId.slice(0, 100) : 'shared',
        from: body.from,
        to: body.to,
        type: body.type,
        content: body.content.trim(),
        createdAt: new Date().toISOString(),
      }
      messages.push(message)
      messages = messages.slice(-messageLimit)
      await persistMessage(message)
      broadcast(message)
      sendJson(response, 201, { message })
      return
    }

    sendJson(response, 404, { error: 'Not found' })
  })

  await new Promise((resolve, reject) => {
    const handleError = async error => {
      if (error.code === 'EADDRINUSE') {
        try {
          const response = await fetch(`http://${host}:${port}/health`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(1_000),
          })
          if (response.status === 401) {
            reject(new Error(`Port ${port} is already in use by a relay with a mismatched token`))
            return
          }
          const health = response.ok ? await response.json() : undefined
          if (health?.service === 'lumas-local-bridge') {
            server.close()
            resolve(undefined)
            return
          }
        } catch {
          // The listener on this port is unrelated or unavailable.
        }
      }
      reject(error)
    }

    server.once('error', handleError)
    server.on('close', () => {
      if (activeServer === server) activeServer = undefined
    })
    server.listen(port, host, () => {
      server.off('error', handleError)
      server.on('error', error => {
        console.error(`Lumas local bridge failed: ${error.message}`)
      })
      activeServer = server
      console.log(`Lumas local bridge listening on http://${host}:${port}`)
      console.log(`Token file: ${tokenPath}`)
      resolve(server)
    })
  })

  return activeServer
}
