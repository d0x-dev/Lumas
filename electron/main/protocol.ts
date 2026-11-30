import { net, protocol } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const APP_PROTOCOL = 'lumas'
export const APP_ORIGIN = `${APP_PROTOCOL}://app`

/**
 * Registers the privileged custom scheme used to serve the bundled renderer
 * safely without file:// CORS/module restrictions. Must be called before app.whenReady().
 */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_PROTOCOL,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ])
}

/**
 * Handles lumas://app/* requests strictly within the bundled renderer directory.
 */
export function registerAppProtocolHandler(rendererDir: string): void {
  const root = resolve(rendererDir)
  protocol.handle(APP_PROTOCOL, async (request) => {
    const parsed = new URL(request.url)
    if (parsed.hostname !== 'app') {
      return new Response('Forbidden host', { status: 403 })
    }

    let reqPath = decodeURIComponent(parsed.pathname || '/index.html')
    if (reqPath === '/' || !reqPath) reqPath = '/index.html'
    const relativePath = reqPath.replace(/^\/+/, '')
    const candidate = resolve(root, relativePath)
    const rel = relative(root, candidate)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return new Response('Forbidden path', { status: 403 })
    }

    const finalPath =
      existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : join(root, 'index.html')

    const upstream = await net.fetch(pathToFileURL(finalPath).toString())
    const headers = new Headers(upstream.headers)
    if (finalPath.endsWith('.html')) {
      headers.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self';",
      )
    }
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    })
  })
}
