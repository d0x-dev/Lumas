import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'

export type ShellKind = 'powershell' | 'cmd'

export interface SensitivityCheck {
  sensitive: boolean
  reasons: string[]
}

export interface RunCommandOptions {
  command: string
  shell: ShellKind
  cwd: string
  timeoutMs?: number
  background?: boolean
  signal?: AbortSignal
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void
  onBackgroundExit?: (exitCode: number | null) => void
}

export interface RunCommandResult {
  exitCode: number | null
  timedOut: boolean
  cancelled: boolean
  background: boolean
  pid?: number
  detectedUrls: string[]
  durationMs: number
  stdout: string
  stderr: string
  truncated: boolean
}

const activeBackgroundProcesses = new Map<number, { pid: number; kill: () => void }>()

export function stopBackgroundCommand(pid: number): boolean {
  const entry = activeBackgroundProcesses.get(pid)
  if (!entry) return false
  activeBackgroundProcesses.delete(pid)
  entry.kill()
  return true
}

export function stopAllBackgroundCommands(): void {
  for (const [pid, entry] of activeBackgroundProcesses.entries()) {
    activeBackgroundProcesses.delete(pid)
    entry.kill()
  }
}

export function extractDetectedUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::\]|::1)(?::\d+)?(?:\/[^\s"'<>)]*)?/gi) || []
  const urls = new Set<string>()
  for (const raw of matches) {
    const clean = raw.replace(/[),.;]+$/, '')
    urls.add(clean)
    const normalized = clean
      .replace('://0.0.0.0', '://localhost')
      .replace('://[::]', '://localhost')
      .replace('://::1', '://localhost')
    if (normalized !== clean) urls.add(normalized)
  }
  return Array.from(urls)
}

function looksLikeServerCommand(command: string): boolean {
  return (
    /\b(python(?:\d+(?:\.\d+)?)?(?:\.exe)?\s+-m\s+http\.server|http-server|live-server|vite\b|next\s+dev|nuxt\s+dev|uvicorn\b|flask\s+run|webpack(?:-dev-server|\s+serve)|browser-sync|php\s+-S)\b/i.test(
      command,
    ) || /\b(npm|pnpm|yarn|bun)\s+(?:run\s+)?(dev|serve|preview)\b/i.test(command)
  )
}

function looksLikeLongTaskCommand(command: string): boolean {
  return (
    /\b(gradlew(?:\.bat)?|gradle|flutter\s+build|eas\s+build|xcodebuild|cargo\s+build|mvn|ant\b|cmake\s+--build|ninja|msbuild|electron-builder|pyinstaller|docker\s+build)\b/i.test(
      command,
    ) ||
    /\b(npm|pnpm|yarn|bun)\s+(?:run\s+)?(package(?::[a-z0-9_-]+)?|build(?::[a-z0-9_-]+)?|install|ci)\b/i.test(command) ||
    /\b(pip|winget|choco|scoop)\s+install\b/i.test(command)
  )
}

function outputIndicatesListening(text: string): boolean {
  return /\b(Serving HTTP on|Uvicorn running on|Development server|Listening on\b.*(?:\d+|http)|Server\s+(?:started|running|listening)\s+(?:at|on)\s+https?:\/\/|Local:\s*https?:\/\/)/i.test(
    text,
  )
}

const MAX_OUTPUT_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 300_000

const SENSITIVE_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(Remove-Item|ri|rm|rmdir|rd|del|erase)\b/i, reason: 'File or directory deletion command' },
  { pattern: /\b(format|diskpart|cipher\s+\/w|bcdedit|sfc)\b/i, reason: 'Disk or boot configuration command' },
  { pattern: /\b(reg|regedit)\b|HKLM:|HKCU:|HKEY_/i, reason: 'Windows Registry inspection or modification' },
  { pattern: /-Verb\s+RunAs|\brunas\b|\bgsudo\b/i, reason: 'Elevated / administrator execution' },
  { pattern: /\b(net\s+user|net\s+localgroup|icacls|takeown|Set-ExecutionPolicy)\b/i, reason: 'Account, permission, or policy change' },
  { pattern: /\b(shutdown|Restart-Computer|Stop-Computer|Stop-Service|sc\.exe\s+(stop|delete|config)|taskkill\s+\/f)\b/i, reason: 'System service, power, or forced process termination' },
  { pattern: /\bgit\s+(reset\s+--hard|push\s+(--force|-f)|clean\s+-[a-z]*f|checkout\s+--|branch\s+-D)\b/i, reason: 'Destructive Git operation' },
  { pattern: /\b(Invoke-Expression|iex\b|EncodedCommand)\b|\|\s*(iex|sh|bash|powershell)\b/i, reason: 'Dynamic or piped script execution' },
]

function isWithinWorkspace(workspaceRoot: string | undefined, cwd: string): boolean {
  if (!workspaceRoot || !workspaceRoot.trim()) return false
  const root = resolve(workspaceRoot)
  const resolvedCwd = resolve(cwd)
  const rel = relative(
    process.platform === 'win32' ? root.toLowerCase() : root,
    process.platform === 'win32' ? resolvedCwd.toLowerCase() : resolvedCwd,
  )
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Classifies whether a proposed shell command or working directory is destructive,
 * privileged, or security-sensitive.
 */
export function classifyCommandSensitivity(
  command: string,
  cwd: string,
  workspaceRoot?: string,
): SensitivityCheck {
  const reasons: string[] = []
  if (workspaceRoot && !isWithinWorkspace(workspaceRoot, cwd)) {
    reasons.push('Working directory is outside configured workspace')
  }
  for (const entry of SENSITIVE_PATTERNS) {
    if (entry.pattern.test(command)) {
      reasons.push(entry.reason)
    }
  }
  return {
    sensitive: reasons.length > 0,
    reasons,
  }
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {
      // Best-effort process tree termination
    })
  } else {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // Already exited
      }
    }
  }
}

export function runShellCommand(options: RunCommandOptions): Promise<RunCommandResult> {
  const startedAt = Date.now()
  const cwd = options.cwd && existsSync(options.cwd) ? options.cwd : process.cwd()
  const timeoutMs = Math.max(1_000, Math.min(MAX_TIMEOUT_MS, options.timeoutMs ?? DEFAULT_TIMEOUT_MS))

  const executable =
    options.shell === 'cmd'
      ? process.env.COMSPEC || 'cmd.exe'
      : 'powershell.exe'

  const args =
    options.shell === 'cmd'
      ? ['/d', '/s', '/c', options.command]
      : ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', options.command]

  return new Promise((resolvePromise, rejectPromise) => {
    if (options.signal?.aborted) {
      resolvePromise({
        exitCode: null,
        timedOut: false,
        cancelled: true,
        background: false,
        detectedUrls: [],
        durationMs: 0,
        stdout: '',
        stderr: 'Command cancelled before start.',
        truncated: false,
      })
      return
    }

    const child = spawn(executable, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        NO_COLOR: '1',
      },
    })

    let stdoutBytes = 0
    let stderrBytes = 0
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let truncated = false
    let timedOut = false
    let cancelled = false
    let backgroundPromoted = false
    let settled = false
    let exited = false
    let exitCode: number | null = null
    let exitSettled = false
    let closeGraceTimer: ReturnType<typeof setTimeout> | undefined
    let lastOutputAt = startedAt
    const isServer = looksLikeServerCommand(options.command)
    const isLongTask = !isServer && looksLikeLongTaskCommand(options.command)
    const shouldWatchStartup = Boolean(options.background) || isServer || isLongTask
    let idlePromoteTimer: ReturnType<typeof setTimeout> | undefined

    const combinedText = () =>
      `${Buffer.concat(stdoutChunks).toString('utf8')}\n${Buffer.concat(stderrChunks).toString('utf8')}`

    const promoteToBackground = () => {
      if (settled || exited || exitSettled) return
      settled = true
      backgroundPromoted = true
      clearTimeout(timeoutTimer)
      clearTimeout(startupCapTimer)
      if (idlePromoteTimer) clearTimeout(idlePromoteTimer)
      options.signal?.removeEventListener('abort', onAbort)

      const pid = child.pid
      if (pid) {
        activeBackgroundProcesses.set(pid, {
          pid,
          kill: () => killProcessTree(pid),
        })
      }

      const suffix = truncated ? '\n[output truncated at 256KB]' : ''
      const stdout = Buffer.concat(stdoutChunks).toString('utf8') + (stdoutBytes > 0 && truncated ? suffix : '')
      const stderr = Buffer.concat(stderrChunks).toString('utf8') + (stderrBytes > 0 && truncated ? suffix : '')
      resolvePromise({
        exitCode: null,
        timedOut: false,
        cancelled: false,
        background: true,
        pid,
        detectedUrls: extractDetectedUrls(`${stdout}\n${stderr}`),
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        truncated,
      })
    }

    const scheduleIdlePromote = (delayMs: number) => {
      if (settled) return
      if (idlePromoteTimer) clearTimeout(idlePromoteTimer)
      idlePromoteTimer = setTimeout(() => {
        if (!settled) promoteToBackground()
      }, delayMs)
    }

    const appendChunk = (
      chunk: Buffer,
      target: Buffer[],
      currentBytes: number,
      stream: 'stdout' | 'stderr',
    ): number => {
      lastOutputAt = Date.now()
      const text = chunk.toString('utf8')
      options.onOutput?.(stream, text)

      if (backgroundPromoted) {
        return currentBytes
      }

      if (currentBytes >= MAX_OUTPUT_BYTES) {
        truncated = true
      } else {
        const remaining = MAX_OUTPUT_BYTES - currentBytes
        const sliced = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        if (chunk.length > remaining) truncated = true
        target.push(sliced)
        currentBytes += sliced.length
      }

      if (outputIndicatesListening(combinedText()) || (shouldWatchStartup && !isLongTask && !options.background)) {
        scheduleIdlePromote(outputIndicatesListening(text) ? 900 : 1400)
      } else if (isServer && shouldWatchStartup) {
        scheduleIdlePromote(outputIndicatesListening(text) ? 900 : 1400)
      }
      return currentBytes
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes = appendChunk(chunk, stdoutChunks, stdoutBytes, 'stdout')
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes = appendChunk(chunk, stderrChunks, stderrBytes, 'stderr')
    })

    const startupCapMs = outputIndicatesListening(combinedText()) ? 3500 : options.background ? 4500 : isServer ? 3500 : 6000
    const startupCapTimer = setTimeout(() => {
      if (!settled && shouldWatchStartup) {
        promoteToBackground()
      }
    }, startupCapMs)
    if (!shouldWatchStartup) {
      clearTimeout(startupCapTimer)
    }

    const timeoutTimer = setTimeout(() => {
      if (settled) return
      timedOut = true
      killProcessTree(child.pid)
    }, timeoutMs)

    const onAbort = () => {
      if (settled) return
      cancelled = true
      killProcessTree(child.pid)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })

    const cleanup = () => {
      clearTimeout(timeoutTimer)
      clearTimeout(startupCapTimer)
      if (idlePromoteTimer) clearTimeout(idlePromoteTimer)
      options.signal?.removeEventListener('abort', onAbort)
    }

    const finalizeExit = (code: number | null) => {
      if (exitSettled) return
      exitSettled = true
      if (closeGraceTimer) {
        clearTimeout(closeGraceTimer)
        closeGraceTimer = undefined
      }
      if (child.pid) {
        activeBackgroundProcesses.delete(child.pid)
      }
      if (backgroundPromoted) {
        options.onBackgroundExit?.(code)
        return
      }
      if (settled) return
      settled = true
      cleanup()
      const suffix = truncated ? '\n[output truncated at 256KB]' : ''
      const stdout = Buffer.concat(stdoutChunks).toString('utf8') + (stdoutBytes > 0 && truncated ? suffix : '')
      const stderr = Buffer.concat(stderrChunks).toString('utf8') + (stderrBytes > 0 && truncated ? suffix : '')
      resolvePromise({
        exitCode: code,
        timedOut,
        cancelled,
        background: false,
        pid: child.pid,
        detectedUrls: extractDetectedUrls(`${stdout}\n${stderr}`),
        durationMs: Date.now() - startedAt,
        stdout,
        stderr,
        truncated,
      })
    }

    child.on('error', (error) => {
      if (closeGraceTimer) {
        clearTimeout(closeGraceTimer)
        closeGraceTimer = undefined
      }
      if (settled) return
      settled = true
      cleanup()
      rejectPromise(error)
    })

    // On Windows, daemonized child descendants (e.g. Gradle daemon) can inherit stdout/stderr pipes
    // and hold 'close' open indefinitely after the parent shell process exits.
    child.on('exit', (code) => {
      exited = true
      exitCode = code
      if (idlePromoteTimer) {
        clearTimeout(idlePromoteTimer)
        idlePromoteTimer = undefined
      }
      clearTimeout(startupCapTimer)
      if (!exitSettled && !closeGraceTimer) {
        closeGraceTimer = setTimeout(() => {
          try {
            child.stdout?.destroy()
            child.stderr?.destroy()
          } catch {
            // Stream teardown best-effort
          }
          finalizeExit(exitCode)
        }, 300)
        closeGraceTimer.unref?.()
      }
    })

    child.on('close', (code) => {
      finalizeExit(code ?? exitCode)
    })
    void lastOutputAt
  })
}
