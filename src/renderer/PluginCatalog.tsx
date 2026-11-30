import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, ExternalLink, Plus, Search, X } from 'lucide-react'
import type { InstructionSkill, McpServerConfig, PluginService } from '@shared/contracts'
import { catalogPlugins } from './catalog/catalog'
import type { CatalogPlugin, CatalogServer } from './catalog/types'

export interface CatalogActions {
  onConfigureServer: (preset: { name: string; url?: string; command?: string; args?: string[]; sourceUrl?: string }) => void
  onInstallSkill?: (url: string) => Promise<unknown>
  skills: InstructionSkill[]
  mcpServers: McpServerConfig[]
}

const categories = [...new Set(catalogPlugins.map(plugin => plugin.category))].sort()

export function PluginIcon({ plugin }: { plugin: CatalogPlugin }) {
  return <img src={plugin.icon} className="plugin-brand" alt="" width="36" height="36" loading="lazy" />
}

function PluginDetails({ plugin, native, onConnect, onClose, onConfigureServer, onInstallSkill, skills, mcpServers }:
  CatalogActions & {
    plugin: CatalogPlugin; native?: PluginService; onConnect: (service: PluginService) => void; onClose: () => void
  }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [pending, setPending] = useState('')
  const [market, setMarket] = useState(plugin.marketplace)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const el = dialog.current
    el?.showModal()
    return () => el?.close()
  }, [])

  async function installSkill(name: string, url: string) {
    if (!onInstallSkill || pending) return
    setPending(url)
    setError('')
    setNotice('')
    try {
      await onInstallSkill(url)
      setNotice(name + ' added to Skills.')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not import skill instructions.')
    } finally { setPending('') }
  }

  function configure(server: CatalogServer) {
    onClose()
    onConfigureServer({ ...server, name: server.name, sourceUrl: plugin.source })
  }

  return <dialog ref={dialog} className="sk-editor plugin-detail" onCancel={event => { event.preventDefault(); onClose() }}
    aria-labelledby="plugin-detail-title">
    <header className="sk-editor-head">
      <div className="plugin-card-title"><PluginIcon plugin={plugin}/><div><small>{plugin.category}</small><h2 id="plugin-detail-title">{plugin.name}</h2></div></div>
      <button className="sk-icon" aria-label="Close plugin details" onClick={onClose}><X size={18}/></button>
    </header>
    <p className="plugin-help">{plugin.description}</p>
    {native && <button className="sk-button sk-primary" onClick={() => { onClose(); onConnect(native) }}><Plus size={14}/>Connect account</button>}
    {plugin.servers.length > 0 && <section><h3>Agent tools</h3>
      {plugin.servers.map(server => {
        const configured = mcpServers.some(saved => saved.sourceUrl === plugin.source && (saved.name === server.name || saved.url === server.url && !!server.url))
        return <div className="plugin-detail-row" key={server.name}>
          <div><strong>{server.name}</strong><small>{server.url || [server.command, ...(server.args ?? [])].join(' ')}</small></div>
          <button className="sk-button" onClick={() => configure(server)}>{configured ? 'Add another connection' : 'Set up connection'}</button>
        </div>
      })}
    </section>}
    {plugin.skills.length > 0 && <section><h3>Skill instructions</h3>
      <p className="sk-note">Import individual instructions into Lumas. Some skills also require files, tools, or services from the publisher.</p>
      {plugin.skills.map(skill => {
        const installed = skills.some(saved => saved.sourceUrl === skill.url)
        return <div className="plugin-detail-row" key={skill.url}><a href={skill.url} target="_blank" rel="noreferrer">{skill.name}</a>
          <button className="sk-button" disabled={!onInstallSkill || installed || !!pending} onClick={() => void installSkill(skill.name, skill.url)}>
            {installed && <Check size={14}/>}{installed ? 'Added' : pending === skill.url ? 'Importing…' : 'Import'}</button>
        </div>
      })}
    </section>}
    {error && <p role="alert" className="sk-error">{error}</p>}
    {notice && <p role="status" className="sk-notice">{notice}</p>}
    <footer className="plugin-detail-footer">
      <a className="plugin-external" href={plugin.source} target="_blank" rel="noreferrer">Plugin source <ExternalLink size={13}/></a>
      {market && <div className="plugin-open-codex">
        {plugin.apiMarketplace && plugin.apiMarketplace !== plugin.marketplace && <select aria-label="Codex marketplace" value={market} onChange={e => setMarket(e.target.value)}>
          <option value={plugin.marketplace}>ChatGPT sign-in</option><option value={plugin.apiMarketplace}>API key sign-in</option>
        </select>}
        <button className="sk-button" onClick={async () => {
        try { await window.lumas.openCodexPlugin(plugin.id, market) }
        catch { setError('Install the Codex desktop app to open this plugin there.') }
      }}>Open in Codex <ArrowUpRight size={14}/></button></div>}
    </footer>
  </dialog>
}

export function PluginCatalog({ nativeServices, onConnect, ...actions }: CatalogActions & {
  nativeServices: PluginService[]; onConnect: (service: PluginService) => void
}) {
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [selected, setSelected] = useState<CatalogPlugin>()
  const nativeService = (id: string) => nativeServices.find(service => service === id)
  const query = search.trim().toLowerCase()
  const filtered = catalogPlugins.filter(plugin => (!category || plugin.category === category) &&
    (!query || [plugin.id, plugin.name, plugin.description, plugin.category, ...plugin.skills.map(skill => skill.name)].join(' ').toLowerCase().includes(query)))
  return <section className="sk-section" aria-labelledby="plugin-catalog">
    <div className="sk-section-head"><h2 id="plugin-catalog">Plugin catalog</h2><small aria-live="polite">{filtered.length} plugins</small></div>
    <div className="plugin-filters">
      <label className="sk-search"><Search size={15}/><input type="search" aria-label="Search plugins" placeholder="Search plugins and skills" value={search} onChange={e => setSearch(e.target.value)}/></label>
      <select aria-label="Plugin category" value={category} onChange={e => setCategory(e.target.value)}>
        <option value="">All categories</option>{categories.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    {!filtered.length && <p className="plugin-empty">No matching plugins. Try another search or category.</p>}
    <div className="plugin-grid">{filtered.map(plugin => {
      const native = nativeService(plugin.id)
      const available = native || plugin.skills.length || plugin.servers.length
      return <article key={plugin.id} className="plugin-card"><div className="plugin-card-title"><PluginIcon plugin={plugin}/><h3>{plugin.name}</h3></div>
        <p>{plugin.description}</p>
        <div className="plugin-card-actions">
          {native && <button className="sk-button" aria-label={'Connect ' + plugin.name} onClick={() => onConnect(native)}>Connect account</button>}
          <button className={native ? 'sk-link' : 'sk-button'} onClick={() => setSelected(plugin)}>
            {native ? 'Details' : available ? 'Set up plugin' : 'View Codex plugin'}
          </button>
        </div>
      </article>
    })}</div>
    {selected && <PluginDetails key={selected.id} {...actions} plugin={selected} native={nativeService(selected.id)} onConnect={onConnect} onClose={() => setSelected(undefined)}/>}
  </section>
}
