import { safeStorage } from 'electron'

export interface SecretCipher {
  isAvailable(): boolean
  encrypt(plaintext: string): string
  decrypt(ciphertext: string): string
}

/**
 * Default Windows DPAPI-backed cipher via Electron's safeStorage API.
 */
export const electronSafeStorageCipher: SecretCipher = {
  isAvailable(): boolean {
    try {
      return safeStorage.isEncryptionAvailable()
    } catch {
      return false
    }
  },
  encrypt(plaintext: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows secure credential encryption (DPAPI safeStorage) is unavailable')
    }
    return safeStorage.encryptString(plaintext).toString('base64')
  },
  decrypt(ciphertext: string): string {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Windows secure credential encryption (DPAPI safeStorage) is unavailable')
    }
    return safeStorage.decryptString(Buffer.from(ciphertext, 'base64'))
  },
}

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

/**
 * Validates HTTP header names and values to block CRLF injection and malformed headers.
 */
export function sanitizeCustomHeaders(headers: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = rawKey.trim()
    const value = rawValue.trim()
    if (!key) continue
    if (!HEADER_NAME_RE.test(key)) {
      throw new Error(`Invalid HTTP header name: ${key}`)
    }
    if (/[\r\n\0]/.test(value)) {
      throw new Error(`Invalid control characters in header "${key}"`)
    }
    clean[key] = value
  }
  return clean
}

/**
 * Normalizes a single API key string, JSON array string, or newline/comma-separated list into unique ordered keys.
 */
export function normalizeApiKeyList(rawKey?: string, explicitKeys?: string[]): string[] {
  const candidates: string[] = []
  if (Array.isArray(explicitKeys) && explicitKeys.length > 0) {
    candidates.push(...explicitKeys)
  } else if (rawKey !== undefined) {
    const trimmed = rawKey.trim()
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string') candidates.push(item)
          }
        } else {
          candidates.push(trimmed)
        }
      } catch {
        candidates.push(trimmed)
      }
    } else if (trimmed.includes('\n')) {
      candidates.push(...trimmed.split(/\r?\n/))
    } else if (trimmed.includes(',') && !trimmed.startsWith('{')) {
      candidates.push(...trimmed.split(','))
    } else if (trimmed) {
      candidates.push(trimmed)
    }
  }

  const seen = new Set<string>()
  const unique: string[] = []
  for (const entry of candidates) {
    const clean = entry.trim()
    if (!clean || seen.has(clean)) continue
    seen.add(clean)
    unique.push(clean)
  }
  return unique
}

export class SecretVault {
  constructor(private readonly cipher: SecretCipher = electronSafeStorageCipher) {}

  isAvailable(): boolean {
    return this.cipher.isAvailable()
  }

  encryptSecret(secret: string): string {
    if (!secret) return ''
    return this.cipher.encrypt(secret)
  }

  decryptSecret(blob: string | null | undefined): string | undefined {
    if (!blob) return undefined
    return this.cipher.decrypt(blob)
  }

  encryptApiKeys(keys: string[]): string {
    if (keys.length === 0) return ''
    if (keys.length === 1) return this.encryptSecret(keys[0])
    return this.encryptSecret(JSON.stringify(keys))
  }

  decryptApiKeys(blob: string | null | undefined): { primary?: string; keys: string[] } {
    if (!blob) return { keys: [] }
    const plaintext = this.cipher.decrypt(blob).trim()
    if (!plaintext) return { keys: [] }
    if (plaintext.startsWith('[')) {
      try {
        const parsed = JSON.parse(plaintext)
        if (Array.isArray(parsed)) {
          const keys = normalizeApiKeyList(undefined, parsed.filter((x): x is string => typeof x === 'string'))
          return { primary: keys[0], keys }
        }
      } catch {
        // Treat as literal single key
      }
    }
    return { primary: plaintext, keys: [plaintext] }
  }

  encryptHeaders(headers: Record<string, string> | undefined): string {
    if (!headers) return ''
    const clean = sanitizeCustomHeaders(headers)
    if (Object.keys(clean).length === 0) return ''
    return this.cipher.encrypt(JSON.stringify(clean))
  }

  decryptHeaders(blob: string | null | undefined): Record<string, string> {
    if (!blob) return {}
    const parsed = JSON.parse(this.cipher.decrypt(blob)) as Record<string, string>
    return sanitizeCustomHeaders(parsed)
  }
}
