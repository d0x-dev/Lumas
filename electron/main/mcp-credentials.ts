import type { McpServerConfig } from '../../src/shared/contracts'
import type { SecretVault } from './vault'

const STORED = '[stored value]'
type Fields = Pick<McpServerConfig, 'env' | 'headers'>
export type StoredMcpServer = McpServerConfig & { credentialsEnc?: string; oauthEnc?: string }

function mask(map?: Record<string, string>) {
  return map && Object.fromEntries(Object.keys(map).map(key => [key, STORED]))
}

export function publicMcpConfig(stored: StoredMcpServer): McpServerConfig {
  const { credentialsEnc, oauthEnc, ...config } = stored
  return { ...config, env: mask(config.env), headers: mask(config.headers) }
}

export function hasMcpValues(config: McpServerConfig): boolean {
  return Boolean(Object.keys(config.env ?? {}).length || Object.keys(config.headers ?? {}).length)
}

function sameDestination(a: McpServerConfig, b: McpServerConfig): boolean {
  if (a.transport !== b.transport) return false
  if (a.transport === 'http') return a.url === b.url
  return a.command === b.command && (a.cwd ?? '') === (b.cwd ?? '') && JSON.stringify(a.args ?? []) === JSON.stringify(b.args ?? [])
}

export function resolveMcpConfig(input: McpServerConfig, stored: StoredMcpServer | undefined, vault: SecretVault): McpServerConfig {
  let prior: Fields | undefined
  const resolveMap = (field: keyof Fields) => input[field] && Object.fromEntries(
    Object.entries(input[field]!).map(([key, value]) => {
      if (value !== STORED) return [key, value]
      if (!stored || !sameDestination(input, stored) || !Object.hasOwn(stored[field] ?? {}, key)) {
        throw new Error('Enter a new MCP value for ' + key + ' after changing the destination or key.')
      }
      prior ??= stored.credentialsEnc ? JSON.parse(vault.decryptSecret(stored.credentialsEnc)!) as Fields : stored
      if (!Object.hasOwn(prior[field] ?? {}, key)) throw new Error('The stored MCP credential is unavailable. Enter it again.')
      return [key, prior[field]![key]]
    }),
  )
  return { ...input, env: resolveMap('env'), headers: resolveMap('headers') }
}

export function protectMcpConfig(input: McpServerConfig, stored: StoredMcpServer | undefined, vault: SecretVault): StoredMcpServer {
  const masked = publicMcpConfig(input)
  if (!hasMcpValues(input)) return masked
  if (stored && sameDestination(input, stored)) {
    const old = publicMcpConfig(stored)
    const unchanged = (['env', 'headers'] as const).every(field => {
      const entries = Object.entries(input[field] ?? {})
      return entries.length === Object.keys(old[field] ?? {}).length && entries.every(([key, val]) => val === STORED && Object.hasOwn(old[field] ?? {}, key))
    })
    if (unchanged && (stored.credentialsEnc || !vault.isAvailable())) {
      return { ...input, credentialsEnc: stored.credentialsEnc, env: stored.env, headers: stored.headers }
    }
  }
  const { env, headers } = resolveMcpConfig(input, stored, vault)
  return { ...masked, credentialsEnc: vault.encryptSecret(JSON.stringify({ env, headers })) }
}
