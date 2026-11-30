import { useMemo, useState } from 'react'
import { LoaderCircle, Plus, Radio, Search, Trash2, Zap } from 'lucide-react'
import { PROVIDER_PRESETS, type ModelOption, type ProviderKind, type ProviderRecord } from '@shared/contracts'
import { POPULAR_PROVIDER_KINDS, PROVIDER_SUMMARIES, ProviderBrandIcon } from './ProviderBrandIcon'

type ProviderFilter = 'all' | 'active' | 'cloud' | 'local' | 'custom'

export interface ProvidersPageProps {
  providers: ProviderRecord[]
  models: ModelOption[]
  providerSearch: string
  providerNotice: string
  scanningProviders: boolean
  canDetectLocal: boolean
  onSearchChange: (value: string) => void
  onAddCustom: () => void
  onDetectLocal: () => void
  onEdit: (provider: ProviderRecord) => void
  onRemove: (provider: ProviderRecord) => void
}

function getProviderLabel(provider: ProviderRecord): string {
  const sameKindCount = PROVIDER_PRESETS.some(p => p.kind === provider.kind) ? 1 : 0
  if (sameKindCount && provider.name) return provider.name
  return provider.name || provider.kind
}

function getProviderDescription(provider: ProviderRecord): string {
  if (provider.enabled) {
    const modelPart = provider.modelId ? `Default: ${provider.modelId}` : 'No default model'
    const hostPart = provider.baseUrl || 'Configured endpoint'
    return `${modelPart} · ${hostPart}`
  }
  const summary = PROVIDER_SUMMARIES[provider.kind]
  if (summary) return summary
  return provider.baseUrl || 'OpenAI-compatible endpoint'
}

export function ProvidersPage({
  providers,
  models,
  providerSearch,
  providerNotice,
  scanningProviders,
  canDetectLocal,
  onSearchChange,
  onAddCustom,
  onDetectLocal,
  onEdit,
  onRemove,
}: ProvidersPageProps) {
  const [filter, setFilter] = useState<ProviderFilter>('all')

  const modelCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const model of models) {
      counts.set(model.providerId, (counts.get(model.providerId) ?? 0) + 1)
    }
    return counts
  }, [models])

  const presetCategoryByKind = useMemo(() => {
    const map = new Map<ProviderKind, string>()
    for (const preset of PROVIDER_PRESETS) {
      map.set(preset.kind, preset.category)
    }
    return map
  }, [])

  const visibleProviders = useMemo(() => {
    const q = providerSearch.trim().toLowerCase()
    return providers.filter((provider) => {
      if (filter === 'active' && !provider.enabled) return false
      if (filter !== 'all' && filter !== 'active') {
        const cat = presetCategoryByKind.get(provider.kind) ?? 'custom'
        if (filter === 'custom') {
          if (cat !== 'custom' && provider.id.startsWith('preset-')) return false
        } else if (cat !== filter) {
          return false
        }
      }
      if (!q) return true
      const desc = PROVIDER_SUMMARIES[provider.kind] ?? ''
      return [provider.name, provider.kind, provider.baseUrl, provider.modelId, desc]
        .join(' ')
        .toLowerCase()
        .includes(q)
    })
  }, [providers, providerSearch, filter, presetCategoryByKind])

  const { connectedList, popularList, cloudList, localList } = useMemo(() => {
    const popularOrder = new Map<ProviderKind, number>(POPULAR_PROVIDER_KINDS.map((k, idx) => [k, idx]))
    const connected: ProviderRecord[] = []
    const popular: ProviderRecord[] = []
    const cloud: ProviderRecord[] = []
    const local: ProviderRecord[] = []

    for (const provider of visibleProviders) {
      const cat = presetCategoryByKind.get(provider.kind) ?? 'custom'
      const isCustomAdded = !provider.id.startsWith('preset-') && provider.id !== 'antigravity-local'
      if (provider.enabled || provider.hasApiKey || provider.hasCustomHeaders || isCustomAdded) {
        connected.push(provider)
      } else if (popularOrder.has(provider.kind)) {
        popular.push(provider)
      } else if (cat === 'local') {
        local.push(provider)
      } else {
        cloud.push(provider)
      }
    }

    popular.sort((a, b) => (popularOrder.get(a.kind) ?? 99) - (popularOrder.get(b.kind) ?? 99))
    return { connectedList: connected, popularList: popular, cloudList: cloud, localList: local }
  }, [visibleProviders, presetCategoryByKind])

  function renderProviderRow(provider: ProviderRecord) {
    const count = modelCounts.get(provider.id) ?? 0
    const isConfigured = provider.enabled || provider.hasApiKey || provider.hasCustomHeaders || !provider.id.startsWith('preset-')
    return (
      <article className="provider-card provider-row" key={provider.id}>
        <div className="provider-row-main">
          <ProviderBrandIcon kind={provider.kind} name={provider.name} size={36} />
          <div className="provider-row-copy">
            <h3>{getProviderLabel(provider)}</h3>
            <p className="provider-row-desc">{getProviderDescription(provider)}</p>
          </div>
        </div>
        <div className="provider-row-side">
          {provider.enabled ? (
            <span className="provider-status-pill active">
              Active · {count} {count === 1 ? 'model' : 'models'}
            </span>
          ) : (
            <span className="provider-status-pill">
              {count > 0 ? `${count} models` : 'Not connected'}
            </span>
          )}
          <div className="provider-card-actions">
            <button type="button" onClick={() => onEdit(provider)}>
              {isConfigured ? 'Configure' : 'Connect'}
            </button>
            <button
              type="button"
              className="provider-icon-action"
              title="Remove provider"
              aria-label={`Remove ${provider.name}`}
              onClick={() => onRemove(provider)}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      </article>
    )
  }

  function renderSection(title: string, items: ProviderRecord[]) {
    if (items.length === 0) return null
    return (
      <section className="provider-section">
        <div className="provider-section-head">
          <h2>{title}</h2>
          <span>{items.length}</span>
        </div>
        <div className="provider-list-group">{items.map(renderProviderRow)}</div>
      </section>
    )
  }

  const activeCount = providers.filter(p => p.enabled).length

  return (
    <section className="settings-page providers-page">
      <div className="providers-shell">
        <div className="settings-heading providers-heading">
          <div>
            <p className="eyebrow">MODEL CONNECTIONS</p>
            <h1>Providers</h1>
            <p>Bring your own keys — stored encrypted locally on Windows DPAPI, never sent anywhere except your chosen provider.</p>
          </div>
          <div className="providers-head-actions">
            {canDetectLocal && (
              <button type="button" className="button-secondary" disabled={scanningProviders} onClick={onDetectLocal}>
                {scanningProviders ? <LoaderCircle size={14} className="spin" /> : <Radio size={14} />}
                {scanningProviders ? 'Scanning…' : 'Detect local'}
              </button>
            )}
            <button type="button" className="button-primary" onClick={onAddCustom}>
              <Plus size={15} />
              Add custom OpenAI-compatible provider
            </button>
          </div>
        </div>

        <div className="provider-toolbar providers-toolbar-wide">
          <label className="search-box providers-search-box">
            <Search size={15} />
            <input
              type="search"
              aria-label="Search providers"
              placeholder="Search providers, endpoints, or models…"
              value={providerSearch}
              onChange={(event) => onSearchChange(event.target.value)}
            />
          </label>
          <div className="provider-filter-tabs" role="tablist" aria-label="Filter providers">
            {([
              ['all', `All (${providers.length})`],
              ['active', `Active (${activeCount})`],
              ['cloud', 'Cloud'],
              ['local', 'Local'],
              ['custom', 'Custom'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filter === id}
                className={filter === id ? 'active' : undefined}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {providerNotice && <p className="provider-notice provider-page-notice" role="status">{providerNotice}</p>}

        {visibleProviders.length > 0 ? (
          <div className="provider-sections">
            {renderSection('Connected & Active', connectedList)}
            {renderSection('Popular', popularList)}
            {renderSection('Local & Bridges', localList)}
            {renderSection('Cloud & AI Gateways', cloudList)}
          </div>
        ) : !providers.length ? (
          <div className="provider-empty">
            <div className="empty-spark"><Zap size={20} /></div>
            <h3>Connect your first model</h3>
            <p>Use a provider API key or connect to a local Antigravity bridge.</p>
            <button type="button" className="button-primary" onClick={onAddCustom}>
              <Plus size={15} />Add provider
            </button>
          </div>
        ) : (
          <p className="provider-empty" role="status">No matching providers.</p>
        )}

        <div className="antigravity-info providers-bridge-note">
          <div className="antigravity-info-icon"><Zap size={15} /></div>
          <div>
            <strong>Use your Antigravity subscription</strong>
            <p>Install AG Local Bridge in Antigravity, then use <code>http://127.0.0.1:11435/v1</code> with Antigravity Local Bridge to discover and run its models.</p>
          </div>
        </div>
      </div>
    </section>
  )
}
