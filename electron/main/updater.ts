import { app } from 'electron'
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { AppUpdateState } from '../../src/shared/contracts'

export const DEFAULT_UPDATE_REPO = 'd0x-dev/lumas'
const STARTUP_COOLDOWN_MS = 30 * 60 * 1000 // 30 min cooldown across quick app restarts
const PERIODIC_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000 // 4 hours mid-session periodic check (low GitHub API usage)
const MANUAL_CHECK_COOLDOWN_MS = 10 * 1000

interface GitHubReleaseAsset {
  name?: string
  size?: number
  browser_download_url?: string
  content_type?: string
}

interface GitHubReleasePayload {
  tag_name?: string
  name?: string
  html_url?: string
  body?: string
  draft?: boolean
  prerelease?: boolean
  assets?: GitHubReleaseAsset[]
}

interface UpdaterPersistedMeta {
  etag?: string
  lastCheckedAt?: string
  rateLimitResetAt?: number
  lastTag?: string
  lastVersion?: string
  lastReleaseName?: string
  lastReleaseUrl?: string
  lastReleaseNotes?: string
  lastAssetName?: string
  lastAssetUrl?: string
  lastAssetSize?: number
  downloadedPath?: string
}

interface ParsedSemver {
  major: number
  minor: number
  patch: number
  pre: string
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^v/i, '')
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] || '',
  }
}

export function compareSemver(aRaw: string, bRaw: string): number {
  const a = parseSemver(aRaw)
  const b = parseSemver(bRaw)
  if (!a || !b) {
    return aRaw.trim().replace(/^v/i, '').localeCompare(bRaw.trim().replace(/^v/i, ''), undefined, { numeric: true })
  }
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (!a.pre && b.pre) return 1
  if (a.pre && !b.pre) return -1
  return a.pre.localeCompare(b.pre, undefined, { numeric: true })
}

function hasNewerCachedRelease(version: string | undefined, currentVersion: string): boolean {
  return Boolean(version && compareSemver(version, currentVersion) > 0)
}

export function findSetupExeAsset(assets: GitHubReleaseAsset[] | undefined): { name: string; url: string; size?: number } | undefined {
  if (!Array.isArray(assets)) return undefined
  const candidates = assets.filter((asset): asset is Required<Pick<GitHubReleaseAsset, 'name' | 'browser_download_url'>> & GitHubReleaseAsset => {
    if (!asset?.name || !asset.browser_download_url) return false
    const lower = asset.name.toLowerCase()
    if (!lower.endsWith('.exe') || lower.endsWith('.blockmap')) return false
    return lower.includes('setup')
  })
  if (candidates.length === 0) return undefined
  const preferred =
    candidates.find((a) => /x64|win64/i.test(a.name)) ??
    candidates.find((a) => !/arm64|ia32/i.test(a.name)) ??
    candidates[0]
  return {
    name: preferred.name,
    url: preferred.browser_download_url,
    size: typeof preferred.size === 'number' && preferred.size > 0 ? preferred.size : undefined,
  }
}

function isAllowedDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol === 'https:') return true
    return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
  } catch {
    return false
  }
}

export interface AppUpdaterOptions {
  repo?: string
  currentVersion?: string
  updatesDir?: string
  apiBaseUrl?: string
  manualCooldownMs?: number
  onStateChange: (state: AppUpdateState) => void
  isAutoEnabled?: () => boolean
  onBeforeQuit?: () => void
  launchInstaller?: (exePath: string) => void
  quitApp?: () => void
}

export class AppUpdater {
  private readonly repo: string
  private readonly currentVersion: string
  private readonly updatesDir: string
  private readonly apiBaseUrl: string
  private readonly manualCooldownMs: number
  private readonly metaPath: string
  private readonly onStateChange: (state: AppUpdateState) => void
  private readonly isAutoEnabled: () => boolean
  private readonly onBeforeQuit?: () => void
  private readonly launchInstallerFn: (exePath: string) => void
  private readonly quitAppFn: () => void

  private state: AppUpdateState
  private meta: UpdaterPersistedMeta = {}
  private inFlightCheck: Promise<AppUpdateState> | null = null
  private inFlightDownload: Promise<AppUpdateState> | null = null
  private startupTimer?: ReturnType<typeof setTimeout>
  private periodicTimer?: ReturnType<typeof setInterval>
  private disposed = false

  constructor(options: AppUpdaterOptions) {
    this.repo = options.repo || DEFAULT_UPDATE_REPO
    this.currentVersion = options.currentVersion || app.getVersion()
    this.updatesDir = options.updatesDir || join(app.getPath('userData'), 'updates')
    this.apiBaseUrl = (options.apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '')
    this.manualCooldownMs = options.manualCooldownMs ?? MANUAL_CHECK_COOLDOWN_MS
    this.metaPath = join(this.updatesDir, 'updater-meta.json')
    this.onStateChange = options.onStateChange
    this.isAutoEnabled = options.isAutoEnabled ?? (() => true)
    this.onBeforeQuit = options.onBeforeQuit
    this.launchInstallerFn =
      options.launchInstaller ??
      ((exePath) => {
        const child = spawn(exePath, [], {
          detached: true,
          stdio: 'ignore',
        })
        child.unref()
      })
    this.quitAppFn =
      options.quitApp ??
      (() => {
        setTimeout(() => {
          app.exit(0)
        }, 250)
        app.quit()
      })

    mkdirSync(this.updatesDir, { recursive: true })
    this.loadMeta()
    this.state = this.buildInitialState()
  }

  private loadMeta(): void {
    try {
      if (existsSync(this.metaPath)) {
        this.meta = JSON.parse(readFileSync(this.metaPath, 'utf8')) as UpdaterPersistedMeta
      }
    } catch {
      this.meta = {}
    }
  }

  private saveMeta(): void {
    try {
      mkdirSync(this.updatesDir, { recursive: true })
      writeFileSync(this.metaPath, JSON.stringify(this.meta, null, 2), 'utf8')
    } catch {
      // Ignore non-fatal cache persistence failure
    }
  }

  private verifyCachedInstaller(path: string | undefined, expectedSize?: number): boolean {
    if (!path || !existsSync(path)) return false
    try {
      const size = statSync(path).size
      if (size <= 0) return false
      if (expectedSize && expectedSize > 0 && size !== expectedSize) return false
      return true
    } catch {
      return false
    }
  }

  private buildInitialState(): AppUpdateState {
    const readyCached =
      this.meta.lastVersion &&
      compareSemver(this.meta.lastVersion, this.currentVersion) > 0 &&
      this.verifyCachedInstaller(this.meta.downloadedPath, this.meta.lastAssetSize)

    return {
      repo: this.repo,
      currentVersion: this.currentVersion,
      status: readyCached ? 'ready' : 'idle',
      latestVersion: this.meta.lastVersion,
      tagName: this.meta.lastTag,
      releaseName: this.meta.lastReleaseName,
      releaseUrl: this.meta.lastReleaseUrl,
      releaseNotes: this.meta.lastReleaseNotes,
      assetName: this.meta.lastAssetName,
      assetSize: this.meta.lastAssetSize,
      downloadedPath: readyCached ? this.meta.downloadedPath : undefined,
      downloadedBytes: readyCached ? this.meta.lastAssetSize : undefined,
      progressPercent: readyCached ? 100 : undefined,
      lastCheckedAt: this.meta.lastCheckedAt,
      nextCheckAt: this.meta.rateLimitResetAt ? new Date(this.meta.rateLimitResetAt).toISOString() : undefined,
    }
  }

  private emit(patch: Partial<AppUpdateState>): AppUpdateState {
    this.state = { ...this.state, ...patch }
    if (!this.disposed) {
      this.onStateChange({ ...this.state })
    }
    return this.getState()
  }

  getState(): AppUpdateState {
    return { ...this.state }
  }

  start(): void {
    if (this.disposed) return
    if (this.startupTimer) clearTimeout(this.startupTimer)
    if (this.periodicTimer) clearInterval(this.periodicTimer)

    // Startup check shortly after launch (respects rate-limit & cooldown so rapid restarts don't spam GitHub)
    this.startupTimer = setTimeout(() => {
      if (!this.disposed && this.isAutoEnabled()) {
        void this.checkForUpdates(false)
      }
    }, 5_000)
    this.startupTimer.unref?.()

    // Mid-session periodic check every 4 hours
    this.periodicTimer = setInterval(() => {
      if (!this.disposed && this.isAutoEnabled()) {
        void this.checkForUpdates(false)
      }
    }, PERIODIC_CHECK_INTERVAL_MS)
    this.periodicTimer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    if (this.startupTimer) clearTimeout(this.startupTimer)
    if (this.periodicTimer) clearInterval(this.periodicTimer)
    this.startupTimer = undefined
    this.periodicTimer = undefined
  }

  async checkForUpdates(manual = false): Promise<AppUpdateState> {
    if (this.inFlightCheck) return this.inFlightCheck
    if (this.inFlightDownload) return this.inFlightDownload

    const now = Date.now()
    if (this.meta.rateLimitResetAt && now < this.meta.rateLimitResetAt) {
      return this.emit({
        status: 'rate_limited',
        nextCheckAt: new Date(this.meta.rateLimitResetAt).toISOString(),
        error: `GitHub API rate limit active. Next check after ${new Date(this.meta.rateLimitResetAt).toLocaleTimeString()}.`,
      })
    }

    const lastMs = this.meta.lastCheckedAt ? new Date(this.meta.lastCheckedAt).getTime() : 0
    if (!manual && lastMs > 0 && now - lastMs < STARTUP_COOLDOWN_MS) {
      if (this.state.status === 'ready') return this.getState()
      return this.emit({
        status: hasNewerCachedRelease(this.meta.lastVersion, this.currentVersion)
          ? 'available'
          : this.meta.lastVersion
            ? 'up_to_date'
            : this.state.status === 'idle' ? 'idle' : this.state.status,
      })
    }

    if (manual && lastMs > 0 && now - lastMs < this.manualCooldownMs && this.state.status !== 'idle' &&
        !(hasNewerCachedRelease(this.meta.lastVersion, this.currentVersion) && !this.meta.lastAssetUrl)) {
      return this.getState()
    }

    const run = async (): Promise<AppUpdateState> => {
      this.emit({ status: 'checking', error: undefined })
      try {
        const latestUrl = `${this.apiBaseUrl}/repos/${this.repo}/releases/latest`
        const headers: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Lumas/${this.currentVersion} (+https://github.com/${this.repo})`,
        }
        if (this.meta.etag) {
          headers['If-None-Match'] = this.meta.etag
        }

        let res = await fetch(latestUrl, { headers, signal: AbortSignal.timeout(15_000) })

        // Handle GitHub API rate limit cleanly without spamming
        if (res.status === 403 || res.status === 429) {
          const resetSec = Number(res.headers.get('x-ratelimit-reset'))
          const retryAfter = Number(res.headers.get('retry-after'))
          const resetAt =
            Number.isFinite(resetSec) && resetSec > 0
              ? resetSec * 1000
              : Date.now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 15 * 60 * 1000)
          this.meta.rateLimitResetAt = resetAt
          this.saveMeta()
          return this.emit({
            status: 'rate_limited',
            nextCheckAt: new Date(resetAt).toISOString(),
            error: `GitHub rate limit reached. Paused until ${new Date(resetAt).toLocaleTimeString()}.`,
          })
        }

        const checkedAt = new Date().toISOString()
        this.meta.lastCheckedAt = checkedAt
        this.meta.rateLimitResetAt = undefined

        // Old builds could persist the release tag and notes without the asset URL.
        // Refresh once without ETag so the known newer release remains installable.
        if (res.status === 304 && hasNewerCachedRelease(this.meta.lastVersion, this.currentVersion) && !this.meta.lastAssetUrl) {
          delete headers['If-None-Match']
          this.meta.etag = undefined
          res = await fetch(latestUrl, { headers, signal: AbortSignal.timeout(15_000) })
        }

        // 304 Not Modified -> ETag matched! Zero GitHub API rate-limit quota consumed.
        if (res.status === 304) {
          this.saveMeta()
          if (
            this.meta.lastVersion &&
            compareSemver(this.meta.lastVersion, this.currentVersion) > 0 &&
            this.meta.lastAssetUrl
          ) {
            if (this.verifyCachedInstaller(this.meta.downloadedPath, this.meta.lastAssetSize)) {
              return this.emit({ status: 'ready', lastCheckedAt: checkedAt })
            }
            return await this.downloadUpdateInternal(
              this.meta.lastVersion,
              this.meta.lastAssetUrl,
              this.meta.lastAssetName || 'Lumas-Setup.exe',
              this.meta.lastAssetSize,
            )
          }
          return this.emit({
            status: hasNewerCachedRelease(this.meta.lastVersion, this.currentVersion)
              ? 'available'
              : this.meta.lastTag ? 'up_to_date' : 'not_published',
            lastCheckedAt: checkedAt,
          })
        }

        // Fallback to /releases list if /releases/latest returns 404 (e.g., only prerelease or repo not created yet)
        if (res.status === 404) {
          const listRes = await fetch(`${this.apiBaseUrl}/repos/${this.repo}/releases?per_page=3`, {
            headers: {
              Accept: 'application/vnd.github+json',
              'User-Agent': `Lumas/${this.currentVersion} (+https://github.com/${this.repo})`,
            },
            signal: AbortSignal.timeout(15_000),
          })
          if (listRes.status === 404) {
            this.saveMeta()
            return this.emit({
              status: 'not_published',
              lastCheckedAt: checkedAt,
              latestVersion: undefined,
              error: undefined,
            })
          }
          if (listRes.ok) {
            const list = (await listRes.json()) as GitHubReleasePayload[]
            const firstPublished = list.find((r) => !r.draft && Boolean(r.tag_name))
            if (!firstPublished) {
              this.saveMeta()
              return this.emit({ status: 'not_published', lastCheckedAt: checkedAt, error: undefined })
            }
            return await this.handleReleasePayload(firstPublished, undefined, checkedAt)
          }
          res = listRes
        }

        if (!res.ok) {
          this.saveMeta()
          return this.emit({
            status: 'error',
            lastCheckedAt: checkedAt,
            error: `Update check failed (HTTP ${res.status}).`,
          })
        }

        const etag = res.headers.get('etag') ?? undefined
        const release = (await res.json()) as GitHubReleasePayload
        if (!release?.tag_name) {
          this.meta.etag = etag
          this.saveMeta()
          return this.emit({ status: 'not_published', lastCheckedAt: checkedAt, error: undefined })
        }

        return await this.handleReleasePayload(release, etag, checkedAt)
      } catch (err) {
        return this.emit({
          status: this.state.downloadedPath ? 'ready' : 'error',
          error: err instanceof Error ? err.message : 'Update check failed.',
        })
      } finally {
        this.inFlightCheck = null
      }
    }

    this.inFlightCheck = run()
    return this.inFlightCheck
  }

  private async handleReleasePayload(
    release: GitHubReleasePayload,
    etag: string | undefined,
    checkedAt: string,
  ): Promise<AppUpdateState> {
    const tag = (release.tag_name || '').trim()
    const cleanVersion = tag.replace(/^v/i, '')
    const setupAsset = findSetupExeAsset(release.assets)

    this.meta.etag = etag ?? this.meta.etag
    this.meta.lastTag = tag
    this.meta.lastVersion = cleanVersion
    this.meta.lastReleaseName = release.name || tag
    this.meta.lastReleaseUrl = release.html_url
    this.meta.lastReleaseNotes = (release.body || '').slice(0, 1500)
    this.meta.lastAssetName = setupAsset?.name
    this.meta.lastAssetUrl = setupAsset?.url
    this.meta.lastAssetSize = setupAsset?.size
    this.saveMeta()

    this.emit({
      latestVersion: cleanVersion,
      tagName: tag,
      releaseName: this.meta.lastReleaseName,
      releaseUrl: this.meta.lastReleaseUrl,
      releaseNotes: this.meta.lastReleaseNotes,
      assetName: setupAsset?.name,
      assetSize: setupAsset?.size,
      lastCheckedAt: checkedAt,
    })

    if (compareSemver(cleanVersion, this.currentVersion) <= 0) {
      return this.emit({
        status: 'up_to_date',
        downloadedPath: undefined,
        progressPercent: undefined,
        error: undefined,
      })
    }

    if (!setupAsset) {
      return this.emit({
        status: 'available',
        error: `New release ${tag} found, but no Windows setup .exe asset was attached.`,
      })
    }

    // Automatically download the setup .exe in the background!
    return await this.downloadUpdateInternal(cleanVersion, setupAsset.url, setupAsset.name, setupAsset.size)
  }

  async downloadUpdate(): Promise<AppUpdateState> {
    if (this.inFlightDownload) return this.inFlightDownload
    if (this.state.status === 'ready' && this.verifyCachedInstaller(this.state.downloadedPath, this.meta.lastAssetSize)) {
      return this.getState()
    }
    if (!this.meta.lastAssetUrl || !this.meta.lastVersion) {
      return await this.checkForUpdates(true)
    }
    return await this.downloadUpdateInternal(
      this.meta.lastVersion,
      this.meta.lastAssetUrl,
      this.meta.lastAssetName || 'Lumas-Setup.exe',
      this.meta.lastAssetSize,
    )
  }

  private async downloadUpdateInternal(
    version: string,
    downloadUrl: string,
    assetName: string,
    expectedSize?: number,
  ): Promise<AppUpdateState> {
    if (this.inFlightDownload) return this.inFlightDownload
    if (!isAllowedDownloadUrl(downloadUrl)) {
      return this.emit({ status: 'error', error: 'Blocked insecure update download URL.' })
    }

    const safeTag = version.replace(/[^a-zA-Z0-9._-]/g, '_')
    const safeAsset = basename(assetName).replace(/[^a-zA-Z0-9._-]/g, '_')
    const versionDir = join(this.updatesDir, safeTag)
    const destPath = join(versionDir, safeAsset)
    const partPath = `${destPath}.part`

    if (this.verifyCachedInstaller(destPath, expectedSize)) {
      this.meta.downloadedPath = destPath
      this.saveMeta()
      return this.emit({
        status: 'ready',
        downloadedPath: destPath,
        downloadedBytes: statSync(destPath).size,
        progressPercent: 100,
        error: undefined,
      })
    }

    const job = async (): Promise<AppUpdateState> => {
      mkdirSync(versionDir, { recursive: true })
      this.emit({
        status: 'downloading',
        assetName: safeAsset,
        assetSize: expectedSize,
        downloadedBytes: 0,
        progressPercent: 0,
        error: undefined,
      })

      try {
        const res = await fetch(downloadUrl, {
          headers: { 'User-Agent': `Lumas/${this.currentVersion}` },
          signal: AbortSignal.timeout(10 * 60 * 1000),
        })
        if (!res.ok || !res.body) {
          throw new Error(`Failed to download update (HTTP ${res.status}).`)
        }
        const total = expectedSize || Number(res.headers.get('content-length')) || 0
        const reader = res.body.getReader()
        const fileStream = createWriteStream(partPath)
        let received = 0
        let lastPct = -1

        try {
          while (true) {
            const { value, done } = await reader.read()
            if (done) break
            if (!value) continue
            received += value.byteLength
            await new Promise<void>((resolve, reject) => {
              fileStream.write(value, (err) => (err ? reject(err) : resolve()))
            })
            if (total > 0) {
              const pct = Math.min(99, Math.floor((received / total) * 100))
              if (pct >= lastPct + 3 || pct === 99) {
                lastPct = pct
                this.emit({
                  status: 'downloading',
                  assetSize: total,
                  downloadedBytes: received,
                  progressPercent: pct,
                })
              }
            }
          }
          await new Promise<void>((resolve, reject) => {
            fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()))
          })
        } catch (streamErr) {
          fileStream.destroy()
          rmSync(partPath, { force: true })
          throw streamErr
        }

        const finalSize = statSync(partPath).size
        if (finalSize <= 0 || (expectedSize && expectedSize > 0 && finalSize !== expectedSize)) {
          rmSync(partPath, { force: true })
          throw new Error('Downloaded update file failed size verification.')
        }

        if (existsSync(destPath)) rmSync(destPath, { force: true })
        renameSync(partPath, destPath)

        this.meta.downloadedPath = destPath
        this.meta.lastAssetSize = finalSize
        this.saveMeta()

        return this.emit({
          status: 'ready',
          downloadedPath: destPath,
          downloadedBytes: finalSize,
          assetSize: finalSize,
          progressPercent: 100,
          error: undefined,
        })
      } catch (err) {
        return this.emit({
          status: 'error',
          error: err instanceof Error ? err.message : 'Update download failed.',
        })
      } finally {
        this.inFlightDownload = null
      }
    }

    this.inFlightDownload = job()
    return this.inFlightDownload
  }

  installDownloadedUpdate(): void {
    const exePath = this.state.downloadedPath || this.meta.downloadedPath
    if (!exePath || !existsSync(exePath)) {
      throw new Error('Downloaded update setup file is not available.')
    }
    this.onBeforeQuit?.()
    this.launchInstallerFn(exePath)
    this.quitAppFn()
  }
}
