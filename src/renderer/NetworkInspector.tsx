import { useEffect, useMemo, useState } from 'react'
import {
  Ban,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Crosshair,
  Download,
  Filter,
  LoaderCircle,
  Network,
  Play,
  RotateCw,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react'
import type { InspectedElementInfo, NetworkRequest } from '@shared/contracts'
import './network-inspector.css'

type TopTab = 'elements' | 'console' | 'sources' | 'network' | 'performance' | 'application'
type TypeFilter = 'all' | 'api' | 'document' | 'script' | 'stylesheet' | 'image' | 'media' | 'font' | 'manifest' | 'ws' | 'wasm' | 'other'
type DetailTab = 'headers' | 'payload' | 'response' | 'replay'

interface ReplayResult {
  status: number
  statusText: string
  headers: Record<string, string>
  body: string
  durationMs: number
  error?: string
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function tryPrettyJson(raw?: string): string {
  if (!raw) return ''
  const trimmed = raw.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2)
    } catch {
      return raw
    }
  }
  return raw
}

function shortUrlLabel(rawUrl: string): { name: string; host: string } {
  try {
    const u = new URL(rawUrl)
    const parts = u.pathname.split('/').filter(Boolean)
    const last = parts[parts.length - 1] || '/'
    const name = `${last}${u.search ? u.search : ''}`
    return { name: name.slice(0, 120), host: u.host }
  } catch {
    return { name: rawUrl, host: '' }
  }
}

function getInitiatorLabel(req: NetworkRequest): string {
  if (req.pageUrl) {
    try {
      const u = new URL(req.pageUrl)
      const parts = u.pathname.split('/').filter(Boolean)
      const last = parts[parts.length - 1] || u.host
      return last.slice(0, 24)
    } catch {
      return req.pageUrl.slice(0, 24)
    }
  }
  return req.resourceType === 'fetch' || req.resourceType === 'xhr' ? 'fetch' : req.resourceType || 'other'
}

function getResourceIcon(type: string): string {
  switch (type.toLowerCase()) {
    case 'xhr':
    case 'fetch':
      return '{ }'
    case 'script':
    case 'js':
      return '[ ]'
    case 'stylesheet':
    case 'css':
      return '🎨'
    case 'image':
    case 'img':
      return '🖼'
    case 'document':
    case 'doc':
      return '📄'
    case 'websocket':
    case 'ws':
      return '⇄'
    default:
      return '•'
  }
}

function buildCurlCommand(req: NetworkRequest): string {
  const lines = [`curl -X ${req.method} '${req.url.replace(/'/g, `'\\''`)}'`]
  for (const [k, v] of Object.entries(req.requestHeaders || {})) {
    if (k.startsWith(':')) continue
    lines.push(`  -H '${k}: ${v.replace(/'/g, `'\\''`)}'`)
  }
  if (req.requestBody) {
    lines.push(`  --data-raw '${req.requestBody.replace(/'/g, `'\\''`)}'`)
  }
  return lines.join(' \\\n')
}

export function NetworkInspector({
  onClose,
  autoSavePath,
}: {
  onClose: () => void
  autoSavePath?: string
}) {
  const [topTab, setTopTab] = useState<TopTab>('network')
  const [requests, setRequests] = useState<NetworkRequest[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<DetailTab>('headers')
  const [search, setSearch] = useState('')
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [responseBody, setResponseBody] = useState<string>('')
  const [loadingBody, setLoadingBody] = useState(false)
  const [replaying, setReplaying] = useState(false)
  const [replayResult, setReplayResult] = useState<ReplayResult | null>(null)
  const [saveFeedback, setSaveFeedback] = useState<string>('')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [recording, setRecording] = useState(true)
  const [keepLog, setKeepLog] = useState(true)
  const [disableCache, setDisableCache] = useState(false)
  const [showFilterBar, setShowFilterBar] = useState(true)

  const [picking, setPicking] = useState(false)
  const [pickedElement, setPickedElement] = useState<InspectedElementInfo | null>(null)

  useEffect(() => {
    let active = true
    void window.lumas.browserNetGetRequests?.().then((list) => {
      if (active) setRequests(list)
    }).catch(() => undefined)

    const unsubNet = window.lumas.onBrowserNetRequest?.((req) => {
      if (req.id === '__clear__') {
        setRequests([])
        setSelectedId(null)
        setResponseBody('')
        setReplayResult(null)
        return
      }
      setRequests((prev) => {
        const idx = prev.findIndex((r) => r.id === req.id)
        if (idx >= 0) {
          const next = [...prev]
          next[idx] = req
          return next
        }
        const appended = [...prev, req]
        return appended.length > 500 ? appended.slice(appended.length - 500) : appended
      })
    })

    const unsubPick = window.lumas.onBrowserElementPicked?.((el) => {
      setPicking(false)
      setPickedElement(el)
      setTopTab('elements')
    })

    return () => {
      active = false
      unsubNet?.()
      unsubPick?.()
      void window.lumas.browserSetElementPicker?.(false).catch(() => undefined)
    }
  }, [])

  const selected = useMemo(
    () => requests.find((r) => r.id === selectedId) ?? null,
    [requests, selectedId],
  )

  useEffect(() => {
    if (!selected) {
      setResponseBody('')
      setReplayResult(null)
      return
    }
    setReplayResult(null)
    if (selected.responseBody !== undefined) {
      setResponseBody(selected.responseBody)
      return
    }
    if (selected.pending) {
      setResponseBody('')
      return
    }
    let active = true
    setLoadingBody(true)
    void window.lumas.browserNetGetBody?.(selected.id, 'response').then((body) => {
      if (active) setResponseBody(body || '')
    }).catch(() => {
      if (active) setResponseBody('')
    }).finally(() => {
      if (active) setLoadingBody(false)
    })
    return () => { active = false }
  }, [selected?.id, selected?.pending, selected?.responseBody])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return requests.filter((r) => {
      if (typeFilter === 'api' && r.resourceType !== 'xhr' && r.resourceType !== 'fetch') return false
      if (typeFilter === 'document' && r.resourceType !== 'document') return false
      if (typeFilter === 'script' && r.resourceType !== 'script') return false
      if (typeFilter === 'stylesheet' && r.resourceType !== 'stylesheet') return false
      if (typeFilter === 'image' && r.resourceType !== 'image') return false
      if (typeFilter === 'media' && r.resourceType !== 'media') return false
      if (typeFilter === 'font' && r.resourceType !== 'font') return false
      if (typeFilter === 'manifest' && (r.resourceType as string) !== 'manifest') return false
      if (typeFilter === 'ws' && r.resourceType !== 'websocket') return false
      if (typeFilter === 'wasm' && (r.resourceType as string) !== 'wasm') return false
      if (typeFilter === 'other' && ['xhr', 'fetch', 'document', 'script', 'stylesheet', 'image', 'media', 'font', 'manifest', 'websocket', 'wasm'].includes(r.resourceType)) return false
      if (!q) return true
      return (
        r.url.toLowerCase().includes(q) ||
        r.method.toLowerCase().includes(q) ||
        String(r.status || '').includes(q) ||
        r.resourceType.toLowerCase().includes(q)
      )
    })
  }, [requests, search, typeFilter])

  const totalTransferred = useMemo(
    () => requests.reduce((acc, r) => acc + (r.encodedDataLength || 0), 0),
    [requests],
  )

  const maxDuration = useMemo(
    () => Math.max(0, ...requests.map((r) => r.durationMs || 0)),
    [requests],
  )

  async function handleSave(format: 'json' | 'har') {
    setSaveFeedback('')
    try {
      const res = await window.lumas.browserNetSave?.(format)
      if (res?.saved) {
        setSaveFeedback(`Saved ${res.count ?? requests.length} reqs`)
        setTimeout(() => setSaveFeedback(''), 3000)
      }
    } catch {
      setSaveFeedback('Save failed')
      setTimeout(() => setSaveFeedback(''), 3000)
    }
  }

  async function handleReplay() {
    if (!selected || replaying) return
    setReplaying(true)
    setDetailTab('replay')
    try {
      const res = await window.lumas.browserNetReplay?.(selected.id)
      if (res) setReplayResult(res)
    } catch (err) {
      setReplayResult({
        status: 0,
        statusText: 'Error',
        headers: {},
        body: '',
        durationMs: 0,
        error: err instanceof Error ? err.message : 'Backend check failed',
      })
    } finally {
      setReplaying(false)
    }
  }

  async function togglePicker() {
    const next = !picking
    setPicking(next)
    setTopTab('elements')
    try {
      await window.lumas.browserSetElementPicker?.(next)
    } catch {
      setPicking(false)
    }
  }

  function copyText(text: string, id: string) {
    void navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500)
  }

  const statusClass = (req: NetworkRequest) => {
    if (req.error || (req.status && req.status >= 400)) return 'err'
    if (req.status && req.status >= 300) return 'warn'
    if (req.status && req.status >= 200) return 'ok'
    return ''
  }

  return (
    <div className="net-inspector" aria-label="Chrome DevTools Network Inspector">
      {/* ── Level 1: DevTools Primary Header Tabs ────────────────────────────── */}
      <div className="net-top-tabs">
        <div className="net-main-tabs" role="tablist">
          <button
            type="button"
            className={`net-main-tab${topTab === 'elements' ? ' active' : ''}`}
            onClick={() => setTopTab('elements')}
          >
            Elements
          </button>
          <button
            type="button"
            className={`net-main-tab${topTab === 'console' ? ' active' : ''}`}
            onClick={() => setTopTab('console')}
          >
            Console
          </button>
          <button
            type="button"
            className={`net-main-tab${topTab === 'sources' ? ' active' : ''}`}
            onClick={() => setTopTab('sources')}
          >
            Sources
          </button>
          <button
            type="button"
            className={`net-main-tab${topTab === 'network' ? ' active' : ''}`}
            onClick={() => setTopTab('network')}
          >
            Network
            {requests.length > 0 && <span className="net-count-bubble">{requests.length}</span>}
          </button>
          <button
            type="button"
            className={`net-main-tab${topTab === 'performance' ? ' active' : ''}`}
            onClick={() => setTopTab('performance')}
          >
            Performance
          </button>
          <button
            type="button"
            className={`net-main-tab${topTab === 'application' ? ' active' : ''}`}
            onClick={() => setTopTab('application')}
          >
            Application
          </button>
        </div>

        <div className="net-top-controls">
          <button
            type="button"
            className="net-icon-btn"
            title="DevTools Settings"
            aria-label="DevTools Settings"
          >
            <Settings size={13} />
          </button>
          <button
            type="button"
            className="net-icon-btn"
            title="Close DevTools"
            aria-label="Close DevTools"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {topTab === 'network' ? (
        <>
          {/* ── Level 2: DevTools Action Bar (Record, Clear, Filter, Throttling) ── */}
          <div className="net-actions-bar">
            <button
              type="button"
              className={`net-record-btn${recording ? ' recording' : ''}`}
              title={recording ? 'Stop recording network log' : 'Record network log'}
              onClick={() => setRecording(!recording)}
            >
              <span className="net-rec-dot" />
            </button>

            <button
              type="button"
              className="net-action-icon"
              title="Clear network log"
              onClick={() => void window.lumas.browserNetClear?.()}
            >
              <Ban size={13} />
            </button>

            <button
              type="button"
              className={`net-action-icon${showFilterBar ? ' active' : ''}`}
              title="Toggle filter bar"
              onClick={() => setShowFilterBar(!showFilterBar)}
            >
              <Filter size={13} />
            </button>

            <div className="net-divider" />

            <div className="net-search-box">
              <Search size={12} className="net-search-icon" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter"
                spellCheck={false}
              />
              {search && (
                <button
                  type="button"
                  className="net-icon-xs"
                  onClick={() => setSearch('')}
                  aria-label="Clear filter"
                >
                  <X size={11} />
                </button>
              )}
            </div>

            <div className="net-divider" />

            <label className="net-checkbox-label" title="Preserve log between page navigations">
              <input
                type="checkbox"
                checked={keepLog}
                onChange={(e) => setKeepLog(e.target.checked)}
              />
              <span>Keep log</span>
            </label>

            <label className="net-checkbox-label" title="Disable browser cache while DevTools is open">
              <input
                type="checkbox"
                checked={disableCache}
                onChange={(e) => setDisableCache(e.target.checked)}
              />
              <span>Disable cache</span>
            </label>

            <div className="net-divider" />

            <div className="net-throttling-select" title="Network throttling">
              <span>No throttling</span>
              <ChevronDown size={11} />
            </div>

            <div className="net-export-actions">
              {saveFeedback && <span className="net-save-msg">{saveFeedback}</span>}
              <button
                type="button"
                className="net-btn-sm"
                title="Export captured requests as JSON"
                disabled={requests.length === 0}
                onClick={() => void handleSave('json')}
              >
                <Download size={11} />
                <span>JSON</span>
              </button>
              <button
                type="button"
                className="net-btn-sm"
                title="Export as HTTP Archive (HAR 1.2)"
                disabled={requests.length === 0}
                onClick={() => void handleSave('har')}
              >
                <span>HAR</span>
              </button>
            </div>
          </div>

          {/* ── Level 3: Resource Types Bar ──────────────────────────────────── */}
          {showFilterBar && (
            <div className="net-type-filter-bar">
              {([
                ['all', 'All'],
                ['api', 'Fetch/XHR'],
                ['document', 'Doc'],
                ['stylesheet', 'CSS'],
                ['script', 'JS'],
                ['font', 'Font'],
                ['image', 'Img'],
                ['media', 'Media'],
                ['manifest', 'Manifest'],
                ['ws', 'WS'],
                ['wasm', 'Wasm'],
                ['other', 'Other'],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`net-filter-tab${typeFilter === key ? ' active' : ''}`}
                  onClick={() => setTypeFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {/* ── Level 4: DevTools Waterfall Timeline Ruler ───────────────────── */}
          <div className="net-timeline-ruler">
            <span>0 ms</span>
            <span>2,000 ms</span>
            <span>4,000 ms</span>
            <span>6,000 ms</span>
            <span>8,000 ms</span>
          </div>

          {/* ── Level 5: Table and Details Pane ──────────────────────────────── */}
          <div className="net-content-area">
            <div className={`net-table-container${selected ? ' with-details' : ''}`}>
              {filtered.length === 0 ? (
                <div className="net-empty">
                  {requests.length === 0
                    ? 'Recording network activity... Navigate or perform actions to capture traffic.'
                    : 'No requests match the current filter.'}
                </div>
              ) : (
                <table className="net-table">
                  <thead>
                    <tr>
                      <th className="th-name">Name</th>
                      <th className="th-status">Status</th>
                      <th className="th-type">Type</th>
                      <th className="th-init">Initiator</th>
                      <th className="th-size">Size</th>
                      <th className="th-time">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((req) => {
                      const { name, host } = shortUrlLabel(req.url)
                      const isSelected = selectedId === req.id
                      return (
                        <tr
                          key={req.id}
                          className={`${isSelected ? 'selected ' : ''}${statusClass(req)}`}
                          onClick={() => setSelectedId(isSelected ? null : req.id)}
                          title={req.url}
                        >
                          <td className="td-name">
                            <span className="net-res-icon" title={req.resourceType}>
                              {getResourceIcon(req.resourceType)}
                            </span>
                            <span className="net-res-name">{name}</span>
                            {host && <span className="net-res-host">{host}</span>}
                          </td>
                          <td className={`td-status ${statusClass(req)}`}>
                            {req.pending ? (
                              <LoaderCircle size={10} className="spin" />
                            ) : req.error ? (
                              'ERR'
                            ) : (
                              req.status ?? '—'
                            )}
                          </td>
                          <td className="td-type">{req.resourceType}</td>
                          <td className="td-init" title={req.pageUrl || req.method}>{getInitiatorLabel(req)}</td>
                          <td className="td-size">{formatBytes(req.encodedDataLength)}</td>
                          <td className="td-time">
                            {req.durationMs != null ? `${req.durationMs} ms` : '…'}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* ── Request Details Panel (Tabs matching DevTools) ──────────────── */}
            {selected && (
              <div className="net-details-pane">
                <div className="net-details-header">
                  <div className="net-details-tabs">
                    {(['headers', 'payload', 'response', 'replay'] as const).map((tabKey) => (
                      <button
                        key={tabKey}
                        type="button"
                        className={`net-details-tab${detailTab === tabKey ? ' active' : ''}`}
                        onClick={() => setDetailTab(tabKey)}
                      >
                        {tabKey === 'headers'
                          ? 'Headers'
                          : tabKey === 'payload'
                          ? 'Payload'
                          : tabKey === 'response'
                          ? 'Response'
                          : 'Backend Check'}
                      </button>
                    ))}
                  </div>

                  <div className="net-details-actions">
                    <button
                      type="button"
                      className="net-btn-xs"
                      title="Test/replay this endpoint directly from Lumas backend"
                      disabled={replaying}
                      onClick={() => void handleReplay()}
                    >
                      {replaying ? <LoaderCircle size={10} className="spin" /> : <Play size={10} />}
                      <span>Check Backend</span>
                    </button>
                    <button
                      type="button"
                      className="net-btn-xs"
                      title="Copy request as cURL"
                      onClick={() => copyText(buildCurlCommand(selected), 'curl')}
                    >
                      {copiedId === 'curl' ? <Check size={10} /> : <Copy size={10} />}
                      <span>{copiedId === 'curl' ? 'Copied' : 'cURL'}</span>
                    </button>
                    <button
                      type="button"
                      className="net-icon-xs"
                      onClick={() => setSelectedId(null)}
                      aria-label="Close request details"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>

                <div className="net-details-body">
                  {detailTab === 'headers' && (
                    <div className="net-headers-view">
                      <div className="net-section">
                        <h4>General</h4>
                        <div className="net-row"><span>Request URL:</span><code>{selected.url}</code></div>
                        <div className="net-row"><span>Request Method:</span><code>{selected.method}</code></div>
                        <div className="net-row"><span>Status Code:</span><code className={statusClass(selected)}>{selected.status ?? '—'} {selected.statusText || ''}</code></div>
                        {selected.mimeType && <div className="net-row"><span>Content-Type:</span><code>{selected.mimeType}</code></div>}
                      </div>

                      <div className="net-section">
                        <h4>Response Headers</h4>
                        {Object.entries(selected.responseHeaders || {}).length === 0 ? (
                          <div className="net-dim">None</div>
                        ) : (
                          Object.entries(selected.responseHeaders || {}).map(([k, v]) => (
                            <div key={k} className="net-row"><span>{k}:</span><code>{v}</code></div>
                          ))
                        )}
                      </div>

                      <div className="net-section">
                        <h4>Request Headers</h4>
                        {Object.entries(selected.requestHeaders || {}).length === 0 ? (
                          <div className="net-dim">None</div>
                        ) : (
                          Object.entries(selected.requestHeaders || {}).map(([k, v]) => (
                            <div key={k} className="net-row"><span>{k}:</span><code>{v}</code></div>
                          ))
                        )}
                      </div>
                    </div>
                  )}

                  {detailTab === 'payload' && (
                    <div className="net-payload-view">
                      {selected.requestBody ? (
                        <pre className="net-pre-code">{tryPrettyJson(selected.requestBody)}</pre>
                      ) : (
                        <div className="net-empty">No request payload for this request.</div>
                      )}
                    </div>
                  )}

                  {detailTab === 'response' && (
                    <div className="net-response-view">
                      {loadingBody ? (
                        <div className="net-empty">
                          <LoaderCircle size={14} className="spin" /> Loading response body...
                        </div>
                      ) : responseBody ? (
                        <pre className="net-pre-code">{tryPrettyJson(responseBody)}</pre>
                      ) : (
                        <div className="net-empty">
                          {selected.error ? `Request failed: ${selected.error}` : 'No response body captured.'}
                        </div>
                      )}
                    </div>
                  )}

                  {detailTab === 'replay' && (
                    <div className="net-replay-view">
                      {replaying ? (
                        <div className="net-empty">
                          <LoaderCircle size={14} className="spin" /> Checking endpoint from Lumas backend...
                        </div>
                      ) : replayResult ? (
                        <div className="net-replay-results">
                          <div className="net-replay-header">
                            <span className={`net-status-badge ${replayResult.error || replayResult.status >= 400 ? 'err' : 'ok'}`}>
                              {replayResult.status || 'ERR'} {replayResult.statusText}
                            </span>
                            <span className="net-dim">{replayResult.durationMs} ms</span>
                            {replayResult.error && <span className="net-err-msg">{replayResult.error}</span>}
                          </div>
                          {replayResult.body ? (
                            <pre className="net-pre-code">{tryPrettyJson(replayResult.body)}</pre>
                          ) : (
                            <div className="net-empty">Empty response.</div>
                          )}
                        </div>
                      ) : (
                        <div className="net-empty">
                          Click <strong>Check Backend</strong> to replay this request directly from the Lumas backend.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* ── Level 6: DevTools Bottom Summary Bar ─────────────────────────── */}
          <div className="net-bottom-status-bar">
            <span className="net-stat-item">
              <strong>{requests.length}</strong> requests
            </span>
            <span className="net-stat-sep">|</span>
            <span className="net-stat-item">
              <strong>{formatBytes(totalTransferred)}</strong> transferred
            </span>
            <span className="net-stat-sep">|</span>
            <span className="net-stat-item">
              Finish: <strong>{(maxDuration / 1000).toFixed(2)} s</strong>
            </span>
            {autoSavePath && (
              <>
                <span className="net-stat-sep">|</span>
                <span className="net-auto-saved" title={`Full traffic auto-saved to: ${autoSavePath}`}>
                  <span className="net-auto-saved-dot" />
                  Auto-saved to: <code>{autoSavePath.split(/[\\/]/).pop()}</code>
                </span>
              </>
            )}
          </div>
        </>
      ) : topTab === 'elements' ? (
        <div className="net-elements-view">
          <div className="net-elements-toolbar">
            <button
              type="button"
              className={`net-btn-sm${picking ? ' active' : ''}`}
              onClick={() => void togglePicker()}
            >
              <Crosshair size={12} />
              <span>{picking ? 'Click element on page (Esc to cancel)' : 'Pick element'}</span>
            </button>
          </div>

          {!pickedElement ? (
            <div className="net-empty">
              Click <strong>Pick element</strong>, then click any element on the page to inspect its HTML and styles.
            </div>
          ) : (
            <div className="net-el-inspect-card">
              <div className="net-section">
                <div className="net-el-title-row">
                  <h4>&lt;{pickedElement.tagName}&gt; ({pickedElement.rect.width}×{pickedElement.rect.height})</h4>
                  <button
                    type="button"
                    className="net-btn-xs"
                    onClick={() => copyText(pickedElement.selector, 'sel')}
                  >
                    {copiedId === 'sel' ? <Check size={10} /> : <Copy size={10} />}
                    <span>{copiedId === 'sel' ? 'Copied' : 'Copy selector'}</span>
                  </button>
                </div>
                <div className="net-row"><span>Selector:</span><code>{pickedElement.selector}</code></div>
                {pickedElement.id && <div className="net-row"><span>ID:</span><code>#{pickedElement.id}</code></div>}
                {pickedElement.classes.length > 0 && (
                  <div className="net-row"><span>Classes:</span><code>.{pickedElement.classes.join('.')}</code></div>
                )}
                {pickedElement.text && <div className="net-row"><span>Text:</span><code>{pickedElement.text}</code></div>}
              </div>

              {pickedElement.styles && (
                <div className="net-section">
                  <h4>Computed Styles</h4>
                  {Object.entries(pickedElement.styles).map(([k, v]) => (
                    <div key={k} className="net-row"><span>{k}:</span><code>{v}</code></div>
                  ))}
                </div>
              )}

              <div className="net-section">
                <div className="net-el-title-row">
                  <h4>Outer HTML</h4>
                  <button
                    type="button"
                    className="net-btn-xs"
                    onClick={() => copyText(pickedElement.outerHTML, 'html')}
                  >
                    {copiedId === 'html' ? <Check size={10} /> : <Copy size={10} />}
                    <span>{copiedId === 'html' ? 'Copied' : 'Copy HTML'}</span>
                  </button>
                </div>
                <pre className="net-pre-code">{pickedElement.outerHTML}</pre>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="net-empty">
          <p>{topTab.charAt(0).toUpperCase() + topTab.slice(1)} panel is ready.</p>
        </div>
      )}
    </div>
  )
}
