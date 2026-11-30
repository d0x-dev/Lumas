import { useEffect, useId, useMemo, useState } from 'react'
import { Check, Copy, Download, ExternalLink, Pencil, RefreshCw, RotateCcw, Trash2, Zap } from 'lucide-react'
import type {
  AboutDiagnosticsInfo,
  AppSettings,
  AppUpdateState,
  UsageAndStatsSummary,
  UsageTimeRange,
} from '@shared/contracts'

const PROFILE_SWATCHES = ['#c1185a', '#7c3aed', '#2563eb', '#059669', '#d97706', '#4f46e5']

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return value.toLocaleString()
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms'
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`
  const mins = Math.floor(ms / 60_000)
  const secs = Math.round((ms % 60_000) / 1000)
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`
}

export function ProfilePanel({
  settings,
  onSaveProfile,
}: {
  settings: AppSettings
  onSaveProfile: (patch: Partial<AppSettings>) => Promise<void>
}) {
  const [usage, setUsage] = useState<UsageAndStatsSummary | null>(null)
  const [editing, setEditing] = useState(false)
  const [nameDraft, setNameDraft] = useState(settings.profileName ?? '')
  const [handleDraft, setHandleDraft] = useState(settings.profileHandle ?? '')
  const [bioDraft, setBioDraft] = useState(settings.profileBio ?? '')
  const [colorDraft, setColorDraft] = useState(settings.profileColor || PROFILE_SWATCHES[0])
  const [activityView, setActivityView] = useState<'daily' | 'weekly' | 'cumulative'>('daily')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setNameDraft(settings.profileName ?? '')
    setHandleDraft(settings.profileHandle ?? '')
    setBioDraft(settings.profileBio ?? '')
    setColorDraft(settings.profileColor || PROFILE_SWATCHES[0])
  }, [settings.profileName, settings.profileHandle, settings.profileBio, settings.profileColor])

  useEffect(() => {
    let active = true
    window.lumas.getUsageStats('all').then(res => {
      if (active) setUsage(res)
    }).catch(() => undefined)
    return () => { active = false }
  }, [])

  const displayName = settings.profileName?.trim() || 'Dark'
  const initial = displayName.charAt(0).toUpperCase()
  const activeSkillsCount = (settings.enabledSkills?.length ?? 5) + (settings.customSkills?.filter(s => s.enabled).length ?? 0)
  const activeMcpCount = settings.mcpServers?.filter(m => m.enabled).length ?? 0

  const { cells, maxCellValue } = useMemo(() => {
    const raw = usage?.dailyActivity ?? []
    if (activityView === 'daily') {
      const mx = Math.max(1, ...raw.map(d => d.tokens))
      return {
        cells: raw.map(d => ({ label: `${d.date}: ${d.tokens.toLocaleString()} tokens (${d.requests} reqs)`, value: d.tokens })),
        maxCellValue: mx,
      }
    }
    if (activityView === 'weekly') {
      const weeks: Array<{ label: string; value: number }> = []
      for (let i = 0; i < raw.length; i += 7) {
        const chunk = raw.slice(i, i + 7)
        const total = chunk.reduce((s, d) => s + d.tokens, 0)
        const reqs = chunk.reduce((s, d) => s + d.requests, 0)
        weeks.push({
          label: `${chunk[0]?.date ?? ''} – ${chunk[chunk.length - 1]?.date ?? ''}: ${total.toLocaleString()} tokens (${reqs} reqs)`,
          value: total,
        })
      }
      const mx = Math.max(1, ...weeks.map(w => w.value))
      return { cells: weeks, maxCellValue: mx }
    }
    let running = 0
    const cum = raw.map(d => {
      running += d.tokens
      return { label: `${d.date}: ${running.toLocaleString()} cumulative tokens`, value: running }
    })
    return { cells: cum, maxCellValue: Math.max(1, running) }
  }, [usage, activityView])

  async function submitProfile(event: React.FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    try {
      await onSaveProfile({
        profileName: nameDraft.trim(),
        profileHandle: handleDraft.trim(),
        profileBio: bioDraft.trim(),
        profileColor: colorDraft,
      })
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="sd-profile-wrap">
      <div className="sd-profile-hero">
        <div className="sd-profile-avatar" style={{ background: colorDraft }}>{initial}</div>
        <h3>{displayName}</h3>
        {settings.profileHandle && <p className="sd-profile-handle">{settings.profileHandle}</p>}
        <p className="sd-profile-meta">
          {settings.profileBio?.trim() || 'Local-First Workspace · Own API Keys'}
        </p>
        <button type="button" className="sd-profile-edit-btn" onClick={() => setEditing(v => !v)}>
          <Pencil size={13} />
          {editing ? 'Cancel editing' : 'Edit profile'}
        </button>
      </div>

      {editing && (
        <form className="sd-profile-editor" onSubmit={event => void submitProfile(event)}>
          <div className="sd-profile-grid">
            <label>
              Display name
              <input className="sd-field" value={nameDraft} maxLength={80} placeholder="Your name" onChange={e => setNameDraft(e.target.value)} />
            </label>
            <label>
              Handle or email
              <input className="sd-field" value={handleDraft} maxLength={60} placeholder="@d0x-dev" onChange={e => setHandleDraft(e.target.value)} />
            </label>
          </div>
          <label>
            Bio / Tagline
            <input className="sd-field" value={bioDraft} maxLength={240} placeholder="Always learning, always building." onChange={e => setBioDraft(e.target.value)} />
          </label>
          <div className="sd-profile-colors">
            <span>Avatar accent</span>
            <div>
              {PROFILE_SWATCHES.map(hex => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Color ${hex}`}
                  className={colorDraft === hex ? 'active' : undefined}
                  style={{ background: hex }}
                  onClick={() => setColorDraft(hex)}
                />
              ))}
            </div>
          </div>
          <div className="sd-actions">
            <button type="submit" className="sd-button" disabled={saving}>
              <Check size={14} />{saving ? 'Saving…' : 'Save profile'}
            </button>
          </div>
        </form>
      )}

      <div className="sd-hero-stats">
        <div>
          <strong>{formatCompactNumber(usage?.lifetimeTokens ?? 0)}</strong>
          <span>Lifetime tokens</span>
        </div>
        <div>
          <strong>{formatCompactNumber(usage?.peakDayTokens ?? 0)}</strong>
          <span>Peak day tokens</span>
        </div>
        <div>
          <strong>{formatCompactNumber(usage?.peakSessionTokens ?? 0)}</strong>
          <span>Peak session</span>
        </div>
        <div>
          <strong>{usage?.currentStreakDays ?? 0}d</strong>
          <span>Current streak</span>
        </div>
        <div>
          <strong>{usage?.longestStreakDays ?? 0}d</strong>
          <span>Longest streak</span>
        </div>
      </div>

      <div className="sd-activity-card">
        <div className="sd-activity-head">
          <h4>Token activity</h4>
          <div className="sd-seg-tabs" role="tablist" aria-label="Token activity view">
            {(['daily', 'weekly', 'cumulative'] as const).map(mode => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={activityView === mode}
                className={activityView === mode ? 'active' : undefined}
                onClick={() => setActivityView(mode)}
              >
                {mode[0].toUpperCase() + mode.slice(1)}
              </button>
            ))}
          </div>
        </div>
        <div className={`sd-heatmap${activityView === 'weekly' ? ' weekly' : ''}`} role="img" aria-label="12-week token activity heatmap">
          {cells.map((cell, idx) => {
            const level = cell.value <= 0
              ? 0
              : Math.min(4, Math.max(1, Math.ceil((cell.value / maxCellValue) * 4)))
            return <span key={idx} className={`sd-heat-cell lv-${level}`} title={cell.label} />
          })}
        </div>
        <div className="sd-heatmap-foot">
          <span>12 weeks of activity</span>
          <span className="sd-heat-legend">
            Less <i className="sd-heat-cell lv-0" /><i className="sd-heat-cell lv-1" /><i className="sd-heat-cell lv-2" /><i className="sd-heat-cell lv-3" /><i className="sd-heat-cell lv-4" /> More
          </span>
        </div>
      </div>

      <div className="sd-summary-rows">
        <div><span>Total chats</span><strong>{usage?.totalChats ?? 0}</strong></div>
        <div><span>Total requests</span><strong>{(usage?.lifetimeRequests ?? 0).toLocaleString()}</strong></div>
        <div><span>Most used model</span><strong>{usage?.mostUsedModel || 'None yet'}</strong></div>
        <div><span>Skills & MCPs</span><strong>{activeSkillsCount} skills · {activeMcpCount} MCP</strong></div>
      </div>
    </div>
  )
}

export function UsageStatsPanel({
  activeRunsCount,
}: {
  activeRunsCount: number
}) {
  const [range, setRange] = useState<UsageTimeRange>('rolling_24h')
  const [stats, setStats] = useState<UsageAndStatsSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [confirmReset, setConfirmReset] = useState(false)

  async function loadStats(targetRange: UsageTimeRange) {
    setLoading(true)
    try {
      const res = await window.lumas.getUsageStats(targetRange)
      setStats(res)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadStats(range)
  }, [range])

  async function resetStats() {
    await window.lumas.clearUsageStats()
    setConfirmReset(false)
    await loadStats(range)
  }

  return (
    <div className="sd-usage-wrap">
      <div className="sd-section-toolbar">
        <div>
          <h4>Live Token & Request Intelligence</h4>
          <p>Recorded across every provider request (authoritative usage where returned, estimated otherwise).</p>
        </div>
        <div className="sd-actions">
          <button type="button" className="sd-button" disabled={loading} onClick={() => void loadStats(range)}>
            <RefreshCw size={14} />Refresh
          </button>
          {confirmReset ? (
            <>
              <button type="button" className="sd-button" onClick={() => setConfirmReset(false)}>Cancel</button>
              <button type="button" className="sd-button sd-danger" onClick={() => void resetStats()}>Confirm reset</button>
            </>
          ) : (
            <button type="button" className="sd-button sd-danger" onClick={() => setConfirmReset(true)}>
              <Trash2 size={14} />Reset stats
            </button>
          )}
        </div>
      </div>

      <div className="sd-stat-grid cols-5">
        <div className="sd-stat-card">
          <label>Current Turn</label>
          <strong>{activeRunsCount > 0 ? 'Active' : 'Idle'}</strong>
          <small>{activeRunsCount > 0 ? `${activeRunsCount} running` : 'No active turn'}</small>
        </div>
        <div className="sd-stat-card">
          <label>Current Hour</label>
          <strong>{(stats?.currentHourTokens ?? 0).toLocaleString()}</strong>
          <small>{stats?.currentHourRequests ?? 0} reqs</small>
        </div>
        <div className="sd-stat-card accent">
          <label>Rolling 24h</label>
          <strong>{(stats?.rolling24hTokens ?? 0).toLocaleString()}</strong>
          <small>NOW − 24h · {stats?.rolling24hRequests ?? 0} reqs</small>
        </div>
        <div className="sd-stat-card">
          <label>7-Day Total</label>
          <strong>{(stats?.last7dTokens ?? 0).toLocaleString()}</strong>
          <small>{stats?.last7dRequests ?? 0} requests</small>
        </div>
        <div className="sd-stat-card">
          <label>Data Quality</label>
          <span className="sd-pill">{formatCompactNumber(stats?.authoritativeTokens ?? 0)} Auth</span>
          <small>{formatCompactNumber(stats?.estimatedTokens ?? 0)} estimated</small>
        </div>
      </div>

      <div className="sd-range-pills" role="tablist" aria-label="Usage period">
        {([
          ['rolling_24h', 'Rolling 24h'],
          ['today', 'Calendar Today'],
          ['7d', 'Last 7 Days'],
          ['30d', 'Last 30 Days'],
          ['all', 'All Time'],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={range === id}
            className={range === id ? 'active' : undefined}
            onClick={() => setRange(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="sd-stat-grid cols-3">
        <div className="sd-stat-card big">
          <label>Total Tokens</label>
          <strong className="sd-accent-num">{(stats?.periodTokens ?? 0).toLocaleString()}</strong>
          <small>Across {stats?.periodRequests ?? 0} requests ({stats?.periodErrors ?? 0} failed)</small>
        </div>
        <div className="sd-stat-card big">
          <label>Input / Output Split</label>
          <strong>{formatCompactNumber(stats?.periodPromptTokens ?? 0)} / {formatCompactNumber(stats?.periodCompletionTokens ?? 0)}</strong>
          <small>{(stats?.periodPromptTokens ?? 0).toLocaleString()} prompt · {(stats?.periodCompletionTokens ?? 0).toLocaleString()} completion</small>
        </div>
        <div className="sd-stat-card big">
          <label>Latency</label>
          <strong>{stats?.avgLatencyMs ? formatDurationMs(stats.avgLatencyMs) : '—'}</strong>
          <small>p95 {stats?.p95LatencyMs ? formatDurationMs(stats.p95LatencyMs) : '—'} · 1st token {stats?.avgFirstTokenMs ? formatDurationMs(stats.avgFirstTokenMs) : '—'}</small>
        </div>
      </div>

      <div className="sd-usage-block">
        <h4>Usage by Model ({stats?.byModel.length ?? 0})</h4>
        {stats && stats.byModel.length > 0 ? (
          <div className="sd-usage-table">
            {stats.byModel.map(row => (
              <div className="sd-usage-row" key={`${row.providerName}-${row.modelId}`}>
                <div>
                  <strong>{row.modelId}</strong>
                  <small>{row.providerName} · {row.requests} reqs · avg {row.avgLatencyMs ? formatDurationMs(row.avgLatencyMs) : '—'}</small>
                </div>
                <div className="sd-usage-nums">
                  <strong>{row.totalTokens.toLocaleString()} tok</strong>
                  <small>{formatCompactNumber(row.promptTokens)} in / {formatCompactNumber(row.completionTokens)} out</small>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="sd-note">No requests recorded for this period yet. Send a message to see live token tracking.</p>
        )}
      </div>

      <div className="sd-usage-block">
        <h4>Recent Usage Records ({stats?.recentRecords.length ?? 0})</h4>
        {stats && stats.recentRecords.length > 0 ? (
          <div className="sd-usage-records">
            {stats.recentRecords.slice(0, 25).map(rec => (
              <div className="sd-usage-record-item" key={rec.id}>
                <div>
                  <strong>{rec.modelId || 'unknown'}</strong>
                  <small>{rec.providerName || 'Provider'} · {new Date(rec.createdAt).toLocaleString()}</small>
                </div>
                <div className="sd-usage-rec-right">
                  <span className={`sd-mini-badge ${rec.source}`}>{rec.source === 'authoritative' ? 'Auth' : 'Est'}</span>
                  <span className={`sd-mini-badge ${rec.status}`}>{rec.status}</span>
                  <strong>{rec.totalTokens.toLocaleString()} tok</strong>
                  <small>{rec.latencyMs ? formatDurationMs(rec.latencyMs) : '—'}</small>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="sd-note">Individual API requests and token counts will be logged here automatically.</p>
        )}
      </div>
    </div>
  )
}

const KEYBOARD_SHORTCUTS: Array<{ action: string; keys: string[] }> = [
  { action: 'New Session', keys: ['Ctrl', 'N'] },
  { action: 'Search Sessions', keys: ['Ctrl', 'K'] },
  { action: 'Open Settings', keys: ['Ctrl', ','] },
  { action: 'Toggle Sidebar', keys: ['Ctrl', 'B'] },
  { action: 'Toggle Tools & Activity Panel', keys: ['Ctrl', 'J'] },
  { action: 'Open Model Selector', keys: ['Ctrl', 'M'] },
  { action: 'Toggle Light / Dark Theme', keys: ['Ctrl', 'Shift', 'T'] },
  { action: 'Send Message', keys: ['Enter'] },
  { action: 'New Line in Composer', keys: ['Shift', 'Enter'] },
  { action: 'Stop Generation / Close Dialog', keys: ['Esc'] },
]

export function KeyboardShortcutsPanel() {
  return (
    <div className="sd-shortcuts-list">
      {KEYBOARD_SHORTCUTS.map(item => (
        <div className="sd-shortcut-row" key={item.action}>
          <span>{item.action}</span>
          <div className="sd-keys">
            {item.keys.map(k => <kbd key={k}>{k}</kbd>)}
          </div>
        </div>
      ))}
    </div>
  )
}

export function AboutDiagnosticsPanel({
  onOpenActivity,
}: {
  onOpenActivity?: () => void
}) {
  const [info, setInfo] = useState<AboutDiagnosticsInfo | null>(null)
  const [copied, setCopied] = useState(false)
  const [online, setOnline] = useState(() => navigator.onLine)

  async function refresh() {
    setOnline(navigator.onLine)
    const data = await window.lumas.getAboutDiagnostics()
    setInfo(data)
  }

  useEffect(() => {
    void refresh()
  }, [])

  async function copyDiagnostics() {
    if (!info) return
    await navigator.clipboard.writeText(JSON.stringify(info, null, 2))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  async function resetStats() {
    await window.lumas.clearUsageStats()
    await refresh()
  }

  return (
    <div className="sd-about-wrap">
      <div className="sd-about-brand">
        <div className="sd-about-mark"><Zap size={20} /></div>
        <div>
          <h4>Lumas Desktop Agent</h4>
          <p>Local-first Windows AI agent by Dark (@d0x-dev) · DxV Studio</p>
        </div>
      </div>

      <div className="sd-summary-rows">
        <div>
          <span>Version<small>Electron {info?.electronVersion ?? '—'} · Node {info?.nodeVersion ?? '—'} · Chrome {info?.chromeVersion ?? '—'} · {info?.platform ?? 'win32'}</small></span>
          {info?.appVersion && <span className="sd-chip">v{info.appVersion}</span>}
        </div>
        <div>
          <span>Runtime<small>Process started {info?.startedAt ? new Date(info.startedAt).toLocaleString() : '—'} · arch {info?.arch ?? 'x64'}</small></span>
          <span className="sd-chip">Local Build</span>
        </div>
        <div>
          <span>Connectivity<small>{online ? 'Connected to the internet.' : 'Offline — local providers only.'}</small></span>
          <span className={`sd-chip ${online ? 'good' : 'warn'}`}>{online ? 'Online' : 'Offline'}</span>
        </div>
        <div>
          <span>Providers<small>Connected enabled model providers on this device ({info?.modelsCount ?? 0} models synced).</small></span>
          <span className="sd-chip">{info?.enabledProvidersCount ?? 0} / {info?.providersCount ?? 0}</span>
        </div>
        <div>
          <span>Sessions<small>Chats stored locally on this device.</small></span>
          <span className="sd-chip">{info?.conversationsCount ?? 0}</span>
        </div>
        <div>
          <span>Data Storage<small>Sessions, settings, usage, and DPAPI-encrypted keys in {info?.dataDir ?? '%APPDATA%\\lumas-desktop'}.</small></span>
          <span className="sd-chip good">Local</span>
        </div>
      </div>

      <div className="sd-diag-box">
        <div className="sd-diag-head">
          <h4>Local diagnostics</h4>
          <p>
            Counts and timings {info?.sinceIso ? `since ${new Date(info.sinceIso).toLocaleString()}` : 'recorded on this device'}. Kept locally; no secrets or chat content are exported.
          </p>
        </div>
        <div className="sd-stat-grid cols-3">
          <div className="sd-stat-card">
            <label>API requests</label>
            <strong>{info?.totalRequests ?? 0}</strong>
            <small>{info?.failedRequests ?? 0} failed</small>
          </div>
          <div className="sd-stat-card">
            <label>Run latency</label>
            <strong>{info?.avgLatencyMs ? `${formatDurationMs(info.avgLatencyMs)} · p95 ${formatDurationMs(info.p95LatencyMs)}` : '—'}</strong>
            <small>{info?.totalRequests ?? 0} requests</small>
          </div>
          <div className="sd-stat-card">
            <label>First token</label>
            <strong>{info?.avgFirstTokenMs ? `${formatDurationMs(info.avgFirstTokenMs)} · p95 ${formatDurationMs(info.p95FirstTokenMs)}` : '—'}</strong>
            <small>after request</small>
          </div>
          <div className="sd-stat-card">
            <label>Tool calls</label>
            <strong>{info?.totalToolCalls ?? 0}</strong>
            <small>{info?.failedToolCalls ?? 0} failed · avg {info?.avgToolDurationMs ? formatDurationMs(info.avgToolDurationMs) : '—'}</small>
          </div>
          <div className="sd-stat-card">
            <label>Saved models</label>
            <strong>{info?.modelsCount ?? 0}</strong>
            <small>across {info?.enabledProvidersCount ?? 0} active providers</small>
          </div>
          <div className="sd-stat-card">
            <label>Errors</label>
            <strong>{(info?.failedRequests ?? 0) + (info?.failedToolCalls ?? 0)}</strong>
            <small>{info?.failedRequests ?? 0} model · {info?.failedToolCalls ?? 0} tool</small>
          </div>
        </div>
        <div className="sd-actions sd-diag-actions">
          <button type="button" className="sd-button" onClick={() => void copyDiagnostics()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy diagnostics'}
          </button>
          {onOpenActivity && (
            <button type="button" className="sd-button" onClick={onOpenActivity}>Open activity panel</button>
          )}
          <button type="button" className="sd-button" onClick={() => void resetStats()}>Reset</button>
        </div>
      </div>
    </div>
  )
}

function formatByteCount(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function updateStatusBadge(state: AppUpdateState): { label: string; tone: '' | 'good' | 'warn' } {
  if (state.latestVersion && isNewerUpdateVersion(state.latestVersion, state.currentVersion)) {
    if (state.status !== 'downloading' && state.status !== 'ready' && state.status !== 'checking') {
      return { label: 'Update available', tone: 'warn' }
    }
  }
  switch (state.status) {
    case 'checking':
      return { label: 'Checking GitHub…', tone: '' }
    case 'available':
      return { label: 'Update available', tone: 'warn' }
    case 'up_to_date':
      return { label: 'Up to date', tone: 'good' }
    case 'not_published':
      return { label: 'No releases published yet', tone: '' }
    case 'downloading':
      return { label: `Downloading ${state.progressPercent ?? 0}%`, tone: '' }
    case 'ready':
      return { label: 'Ready to install', tone: 'good' }
    case 'rate_limited':
      return { label: 'GitHub rate limit paused', tone: 'warn' }
    case 'error':
      return { label: 'Check failed', tone: 'warn' }
    default:
      return { label: 'Idle', tone: '' }
  }
}

function isNewerUpdateVersion(latest: string, current: string): boolean {
  const parse = (value: string) => {
    const match = value.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
    return match ? { parts: match.slice(1, 4).map(Number), pre: match[4] || '' } : undefined
  }
  const a = parse(latest)
  const b = parse(current)
  if (!a || !b) return false
  for (let index = 0; index < 3; index++) {
    if (a.parts[index] !== b.parts[index]) return a.parts[index] > b.parts[index]
  }
  return !a.pre && Boolean(b.pre)
}

export function UpdatesPanel({
  settings,
  updateState,
  onToggleAuto,
  onCheck,
  onDownload,
  onInstall,
}: {
  settings: AppSettings
  updateState: AppUpdateState | null
  onToggleAuto: (enabled: boolean) => Promise<void>
  onCheck: () => Promise<void>
  onDownload: () => Promise<void>
  onInstall: () => void
}) {
  const autoToggleId = useId()
  const [localError, setLocalError] = useState('')
  const state: AppUpdateState = updateState ?? {
    repo: 'd0x-dev/lumas',
    currentVersion: '…',
    status: 'idle',
  }
  const autoEnabled = settings.autoCheckUpdates !== false
  const checking = state.status === 'checking'
  const downloading = state.status === 'downloading'
  const badge = updateStatusBadge(state)
  const hasNewerVersion =
    Boolean(state.latestVersion && isNewerUpdateVersion(state.latestVersion, state.currentVersion))

  async function runAction(fn: () => Promise<void>) {
    setLocalError('')
    try {
      await fn()
    } catch (reason) {
      setLocalError(reason instanceof Error ? reason.message : 'Update request failed.')
    }
  }

  return (
    <div className="sd-about-wrap">
      <div className="sd-about-brand">
        <div className="sd-about-mark"><RefreshCw size={20} className={checking ? 'sd-spinner' : undefined} /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h4>Lumas Updates · v{state.currentVersion}</h4>
          <p>
            Source repository:{' '}
            <a href={`https://github.com/${state.repo}/releases`} target="_blank" rel="noreferrer">
              github.com/{state.repo} <ExternalLink size={12} style={{ verticalAlign: 'middle' }} />
            </a>
          </p>
        </div>
        <span className={`sd-chip ${badge.tone}`}>{badge.label}</span>
      </div>

      <div className="sd-row" data-setting="Automatic updates">
        <div className="sd-row-copy">
          <h4><label htmlFor={autoToggleId}>Automatic background updates</label></h4>
          <p id={`${autoToggleId}-help`}>
            Checks GitHub Releases on startup and every 4 hours with ETag caching so GitHub never blocks your IP, and automatically downloads any matching setup .exe installer.
          </p>
        </div>
        <button
          type="button"
          id={autoToggleId}
          role="switch"
          aria-checked={autoEnabled}
          aria-label="Automatic background updates"
          aria-describedby={`${autoToggleId}-help`}
          className="sd-toggle"
          onClick={() => void runAction(() => onToggleAuto(!autoEnabled))}
        >
          <span />
        </button>
      </div>

      <div className="sd-summary-rows">
        <div>
          <span>
            Latest GitHub release
            <small>
              {state.assetName
                ? `${state.assetName} · ${formatByteCount(state.assetSize)}`
                : 'Scans GitHub Release assets for a setup .exe installer'}
            </small>
          </span>
          <span className="sd-chip">{state.tagName || 'None detected'}</span>
        </div>
        <div>
          <span>
            Last check
            <small>
              {state.nextCheckAt && state.status === 'rate_limited'
                ? `Cooldown active until ${new Date(state.nextCheckAt).toLocaleTimeString()}`
                : 'Startup check + every 4 hours while running'}
            </small>
          </span>
          <span className="sd-chip">{state.lastCheckedAt ? new Date(state.lastCheckedAt).toLocaleString() : 'Not checked yet'}</span>
        </div>
      </div>

      {(downloading || state.status === 'ready') && (
        <div className="sd-diag-box">
          <div className="sd-diag-head">
            <h4>{state.status === 'ready' ? 'Installer ready on this device' : 'Downloading Windows setup installer'}</h4>
            <p>
              {state.status === 'ready'
                ? `${state.assetName || 'Setup installer'} (${formatByteCount(state.downloadedBytes || state.assetSize)}) verified and ready.`
                : `${formatByteCount(state.downloadedBytes)} / ${formatByteCount(state.assetSize)} (${state.progressPercent ?? 0}%)`}
            </p>
          </div>
          <div className="sd-progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.progressPercent ?? (state.status === 'ready' ? 100 : 0)}>
            <div className="sd-progress-fill" style={{ width: `${state.progressPercent ?? (state.status === 'ready' ? 100 : 0)}%` }} />
          </div>
        </div>
      )}

      {(localError || state.error) && (
        <p className="sd-update-error" role="alert">{localError || state.error}</p>
      )}

      {state.releaseNotes && (
        <div className="sd-diag-box">
          <div className="sd-diag-head">
            <h4>Release notes ({state.releaseName || state.tagName})</h4>
          </div>
          <pre className="sd-release-notes">{state.releaseNotes}</pre>
        </div>
      )}

      <div className="sd-actions">
        <button
          type="button"
          className="sd-button"
          disabled={checking || downloading}
          onClick={() => void runAction(onCheck)}
        >
          <RefreshCw size={14} className={checking ? 'sd-spinner' : undefined} />
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
        {hasNewerVersion && state.status !== 'ready' && (
          <button
            type="button"
            className="sd-button"
            disabled={downloading || checking}
            onClick={() => void runAction(onDownload)}
          >
            <Download size={14} />
            {downloading ? `Downloading ${state.progressPercent ?? 0}%` : 'Download setup'}
          </button>
        )}
        {state.status === 'ready' && (
          <button
            type="button"
            className="sd-button sd-update-install"
            onClick={onInstall}
          >
            <RotateCcw size={14} />
            Click here to update (Restart &amp; install)
          </button>
        )}
      </div>
    </div>
  )
}
