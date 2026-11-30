import type { ProviderKind } from '../../../src/shared/contracts'
import type { DecryptedProvider } from '../db'

export type ProviderErrorKind =
  | 'abort'
  | 'auth'
  | 'rate_limit'
  | 'transient'
  | 'model_unavailable'
  | 'fatal'

export class HttpStatusError extends Error {
  readonly status: number
  readonly retryAfterMs?: number
  readonly providerMessage: string

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message)
    this.name = 'HttpStatusError'
    this.status = status
    this.retryAfterMs = retryAfterMs
    this.providerMessage = message
  }
}

export function parseRetryAfterMs(headerValue: string | null | undefined, nowMs = Date.now()): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  if (!trimmed) return undefined

  const numericSeconds = Number(trimmed)
  if (Number.isFinite(numericSeconds) && numericSeconds >= 0) {
    return Math.min(Math.round(numericSeconds * 1000), 120_000)
  }

  const parsedDateMs = Date.parse(trimmed)
  if (Number.isFinite(parsedDateMs)) {
    const delta = parsedDateMs - nowMs
    if (delta <= 0) return 0
    return Math.min(delta, 120_000)
  }

  return undefined
}

export function extractHttpStatus(error: unknown): number | undefined {
  if (error instanceof HttpStatusError) {
    return error.status
  }
  if (error instanceof Error) {
    const match = /\bHTTP\s+(\d{3})\b/i.exec(error.message)
    if (match) {
      return Number(match[1])
    }
  }
  return undefined
}

export function classifyProviderError(error: unknown, signal?: AbortSignal): ProviderErrorKind {
  if (signal?.aborted) return 'abort'
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    const causeMsg = error.cause instanceof Error ? error.cause.message : String(error.cause || '')
    const fullMsg = `${error.message} ${causeMsg}`
    if (/timed out|timeout/i.test(fullMsg)) return 'transient'
    // If parent signal was provided and NOT aborted, this was an internal timeout/stalled stream abort
    if (signal && !signal.aborted) return 'transient'
    return 'abort'
  }

  const status = extractHttpStatus(error)
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()

  if (
    status === 401 ||
    status === 403 ||
    message.includes('invalid api key') ||
    message.includes('invalid_api_key') ||
    message.includes('unauthorized') ||
    message.includes('authentication failed') ||
    message.includes('api key is required')
  ) {
    return 'auth'
  }

  if (
    status === 429 ||
    message.includes('rate limit') ||
    message.includes('too many requests') ||
    message.includes('quota exceeded') ||
    message.includes('resource_exhausted') ||
    message.includes('insufficient_quota')
  ) {
    return 'rate_limit'
  }

  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 529 ||
    message.includes('timed out') ||
    message.includes('timeout') ||
    message.includes('econnreset') ||
    message.includes('econnrefused') ||
    message.includes('etimedout') ||
    message.includes('epipe') ||
    message.includes('fetch failed') ||
    message.includes('network') ||
    message.includes('socket') ||
    message.includes('terminated')
  ) {
    return 'transient'
  }

  if (
    status === 404 ||
    status === 410 ||
    status === 422 ||
    message.includes('model not found') ||
    message.includes('not found for account') ||
    message.includes('does not exist') ||
    message.includes('unknown model') ||
    message.includes('model_not_found') ||
    message.includes('unsupported model')
  ) {
    return 'model_unavailable'
  }

  return 'fatal'
}

export async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const PROVIDER_RPM_LIMITS: Partial<Record<ProviderKind, number>> = {
  nvidia: 38,
  openrouter: 60,
  groq: 50,
  cerebras: 50,
  gemini: 60,
}

class ProviderAdmissionController {
  private readonly inFlight = new Map<string, number>()
  private readonly timestamps = new Map<string, number[]>()
  private readonly cooldownUntil = new Map<string, number>()

  noteRateLimit(providerKey: string, retryAfterMs?: number): void {
    const waitMs = Math.min(Math.max(retryAfterMs ?? 1500, 250), 20_000)
    const until = Date.now() + waitMs
    const current = this.cooldownUntil.get(providerKey) ?? 0
    if (until > current) {
      this.cooldownUntil.set(providerKey, until)
    }
  }

  async acquire(
    providerKey: string,
    kind: ProviderKind,
    maxConcurrency: number,
    signal?: AbortSignal,
  ): Promise<() => void> {
    const concurrencyLimit = Math.max(1, Math.min(maxConcurrency, 16))
    const rpmLimit = PROVIDER_RPM_LIMITS[kind]

    while (true) {
      if (signal?.aborted) {
        throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
      }

      const now = Date.now()
      const cooldown = this.cooldownUntil.get(providerKey) ?? 0
      if (cooldown > now) {
        await sleepWithSignal(Math.min(cooldown - now, 500), signal)
        continue
      }

      const active = this.inFlight.get(providerKey) ?? 0
      if (active >= concurrencyLimit) {
        await sleepWithSignal(50, signal)
        continue
      }

      if (rpmLimit) {
        const windowStart = now - 60_000
        const recent = (this.timestamps.get(providerKey) ?? []).filter((ts) => ts > windowStart)
        if (recent.length >= rpmLimit) {
          const oldest = recent[0] ?? now
          const waitMs = Math.max(25, Math.min(oldest + 60_000 - now + 10, 500))
          this.timestamps.set(providerKey, recent)
          await sleepWithSignal(waitMs, signal)
          continue
        }
        recent.push(now)
        this.timestamps.set(providerKey, recent)
      }

      this.inFlight.set(providerKey, active + 1)
      let released = false
      return () => {
        if (released) return
        released = true
        const current = this.inFlight.get(providerKey) ?? 1
        if (current <= 1) {
          this.inFlight.delete(providerKey)
        } else {
          this.inFlight.set(providerKey, current - 1)
        }
      }
    }
  }
}

export const providerAdmission = new ProviderAdmissionController()

export function getProviderApiKeys(provider: DecryptedProvider): string[] {
  const fromArray = Array.isArray(provider.apiKeys)
    ? provider.apiKeys.map((k) => k.trim()).filter((k) => k.length > 0)
    : []
  if (fromArray.length > 0) {
    return Array.from(new Set(fromArray))
  }
  const single = provider.apiKey?.trim()
  return single ? [single] : []
}

export function withProviderApiKey(provider: DecryptedProvider, apiKey: string): DecryptedProvider {
  return {
    ...provider,
    apiKey,
  }
}

export interface ResilientAttemptMeta {
  attempt: number
  keyIndex: number
  keyCount: number
}

export interface ExecuteResilientOptions {
  provider: DecryptedProvider
  startKeyIndex?: number
  maxRetries?: number
  maxConcurrency?: number
  signal: AbortSignal
  hasEmittedOutput: () => boolean
  onStatus?: (message: string) => void
}

function computeBackoffMs(attempt: number, error: unknown): number {
  if (error instanceof HttpStatusError && error.retryAfterMs !== undefined) {
    return Math.min(Math.max(error.retryAfterMs, 250), 15_000)
  }
  const base = Math.min(800 * Math.pow(2, attempt), 10_000)
  const jitter = Math.round(base * (0.15 * Math.random()))
  return base + jitter
}

/**
 * Executes a single provider request step with sliding-window admission control,
 * bounded exponential retries on transient/rate-limit errors, and multi-API-key
 * failover whenever no user-visible output has been streamed yet.
 */
export async function executeWithProviderResilience<T>(
  options: ExecuteResilientOptions,
  execute: (attemptProvider: DecryptedProvider, meta: ResilientAttemptMeta) => Promise<T>,
): Promise<T> {
  const allKeys = getProviderApiKeys(options.provider)
  const keySequence: Array<{ keyIndex: number; apiKey: string }> =
    allKeys.length === 0
      ? [{ keyIndex: 0, apiKey: '' }]
      : Array.from({ length: allKeys.length }, (_, offset) => {
          const idx = ((options.startKeyIndex ?? 0) + offset) % allKeys.length
          return { keyIndex: idx, apiKey: allKeys[idx] }
        })

  const maxRetries = Math.max(0, Math.min(options.maxRetries ?? 9, 9))
  const maxConcurrency = Math.max(1, Math.min(options.maxConcurrency ?? 4, 16))
  let lastError: unknown

  for (let keyPos = 0; keyPos < keySequence.length; keyPos++) {
    const { keyIndex, apiKey } = keySequence[keyPos]
    const hasNextKey = keyPos + 1 < keySequence.length
    const attemptProvider = apiKey ? withProviderApiKey(options.provider, apiKey) : options.provider
    const admissionKey = `${options.provider.record.id}:${keyIndex}`

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (options.signal.aborted) {
        throw options.signal.reason instanceof Error ? options.signal.reason : new Error('Aborted')
      }

      const release = await providerAdmission.acquire(
        admissionKey,
        options.provider.record.kind,
        maxConcurrency,
        options.signal,
      )

      try {
        return await execute(attemptProvider, {
          attempt,
          keyIndex,
          keyCount: keySequence.length,
        })
      } catch (error) {
        lastError = error
        const kind = classifyProviderError(error, options.signal)
        const isTimeout = /timed out|timeout|stalled|etimedout/i.test(
          error instanceof Error ? error.message : String(error),
        )

        if (options.signal.aborted) {
          throw error
        }

        if (kind === 'abort' || (options.hasEmittedOutput() && !isTimeout && kind !== 'transient')) {
          throw error
        }

        if (kind === 'rate_limit') {
          const retryAfterMs = error instanceof HttpStatusError ? error.retryAfterMs : undefined
          providerAdmission.noteRateLimit(admissionKey, retryAfterMs)
          if (hasNextKey) {
            options.onStatus?.(
              `${options.provider.record.name}: rate limited on key #${keyIndex + 1}, switching to backup key #${keySequence[keyPos + 1].keyIndex + 1}...`,
            )
            break
          }
        }

        if (kind === 'auth') {
          if (hasNextKey) {
            options.onStatus?.(
              `${options.provider.record.name}: authentication failed on key #${keyIndex + 1}, trying backup key #${keySequence[keyPos + 1].keyIndex + 1}...`,
            )
            break
          }
          throw error
        }

        const retryable = kind === 'transient' || kind === 'rate_limit' || isTimeout
        if (!retryable || attempt >= maxRetries) {
          if (hasNextKey && (kind === 'transient' || isTimeout)) {
            options.onStatus?.(
              `${options.provider.record.name}: key #${keyIndex + 1} hit transient/timeout errors, trying key #${keySequence[keyPos + 1].keyIndex + 1}...`,
            )
            break
          }
          throw error
        }

        const delayMs = computeBackoffMs(attempt, error)
        options.onStatus?.(
          `${options.provider.record.name}: request ${isTimeout ? 'timed out' : 'transient error'} (${error instanceof Error ? error.message.slice(0, 80) : 'retryable'}), retrying attempt ${attempt + 1}/${maxRetries} in ${(delayMs / 1000).toFixed(1)}s...`,
        )
        await sleepWithSignal(delayMs, options.signal)
      } finally {
        release()
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Provider execution failed')
}
