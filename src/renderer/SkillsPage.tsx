import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  BookOpen,
  Check,
  ClipboardCheck,
  FilePlus2,
  FileText,
  Globe,
  LoaderCircle,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  Wrench,
  X,
} from 'lucide-react'
import {
  MCP_LIMITS,
  SKILL_LIMITS,
  type AppSettings,
  type InstructionSkill,
  type McpServerConfig,
  type McpServerStatus,
} from '@shared/contracts'
import { readSkillMarkdown } from './skill-markdown'
import { PluginAccounts } from './PluginAccounts'
import './skills.css'

const starters = [
  { name: 'Project walkthrough', icon: BookOpen, description: 'Trace the entry point and explain how the main pieces fit together.',
    instructions: 'When I ask about a project, identify its entry point, important directories and how to run it. Trace one representative request or interaction through the source. Use concrete file references, and label anything you could not verify.' },
  { name: 'Change review', icon: ClipboardCheck, description: 'Review a change for correctness, compatibility, and missing tests.',
    instructions: 'When reviewing a change, identify the intended behavior first. Follow each changed path and check edge cases, error handling, compatibility with existing callers, and test coverage. Report actionable findings with file references and explain how the problem affects a user.' },
  { name: 'Release notes', icon: FileText, description: 'Turn completed changes into concise notes for people who use the app.',
    instructions: 'When I ask for release notes, group verified changes by user-visible feature or fix. Describe what people can now do, explain any migration steps, and call out known limitations. Leave internal refactors out unless they affect the release.' },
] as const

interface SkillsPageProps {
  plugins?: boolean
  skills: InstructionSkill[]
  mcpServers?: McpServerConfig[]
  onSave: (skills: InstructionSkill[]) => Promise<void>
  onSaveMcpServers?: (servers: McpServerConfig[]) => Promise<void>
  onInstallFromUrl?: (url: string) => Promise<{ skill: InstructionSkill; mcpServer?: McpServerConfig; settings: AppSettings }>
}

export function SkillsPage({ plugins = false, skills, mcpServers = [], onSave, onSaveMcpServers, onInstallFromUrl }: SkillsPageProps) {
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<InstructionSkill>()
  const [remove, setRemove] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [urlBarOpen, setUrlBarOpen] = useState(false)
  const [installUrl, setInstallUrl] = useState('')
  const [mcpStatuses, setMcpStatuses] = useState<McpServerStatus[]>([])
  const [mcpDraft, setMcpDraft] = useState<{
    id: string
    name: string
    transport: 'stdio' | 'http'
    command: string
    argsText: string
    url: string
    sourceUrl?: string
    authentication: 'browser' | 'token' | 'headers'
    token: string
    envText: string
    headersText: string
    cwd: string
    enabled: boolean
  }>()
  const [mcpJsonPaste, setMcpJsonPaste] = useState('')
  const [mcpTesting, setMcpTesting] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [mcpTestResult, setMcpTestResult] = useState<McpServerStatus>()
  const busy = useRef(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const editor = useRef<HTMLDialogElement>(null)
  const mcpDialog = useRef<HTMLDialogElement>(null)
  const editingMcpId = mcpDraft?.id
  const savedMcp = mcpServers.find(server => server.id === editingMcpId)
  const browserSignIn = mcpDraft?.transport === 'http' && mcpDraft.authentication === 'browser'
  const savedBrowserAccount = browserSignIn && savedMcp?.auth === 'browser' && savedMcp.url === mcpDraft?.url
  const editingId = draft?.id
  const existing = skills.some(skill => skill.id === editingId)
  const atLimit = skills.length >= SKILL_LIMITS.count
  const term = query.trim().toLowerCase()
  const results = skills.filter(skill => (skill.name + ' ' + skill.description).toLowerCase().includes(term))

  const refreshMcpStatuses = useCallback(async () => {
    if (!window.lumas?.mcpListStatus) return
    try {
      const list = await window.lumas.mcpListStatus()
      setMcpStatuses(list)
    } catch {
      // Ignore transient MCP polling error.
    }
  }, [])

  useEffect(() => {
    void refreshMcpStatuses()
  }, [mcpServers, refreshMcpStatuses])

  useEffect(() => {
    if (!editingId || !editor.current) return
    const dialog = editor.current
    const previous = document.activeElement
    dialog.showModal()
    dialog.querySelector<HTMLInputElement>('input[name="skill-name"]')?.focus()
    return () => {
      dialog.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [editingId])

  useEffect(() => {
    if (!editingMcpId || !mcpDialog.current) return
    const dialog = mcpDialog.current
    dialog.showModal()
    return () => {
      dialog.close()
    }
  }, [editingMcpId])

  function edit(skill?: InstructionSkill) {
    setRemove(false)
    setError('')
    setNotice('')
    setDraft(skill ?? { id: crypto.randomUUID(), name: '', description: '', instructions: '', enabled: true })
  }

  async function save(next: InstructionSkill[], message: string) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    setNotice('')
    try {
      if (next.reduce((sum, skill) => sum + (skill.enabled ? skill.instructions.length : 0), 0) > SKILL_LIMITS.activeText) {
        throw new Error('Enabled skill instructions exceed the 64,000 characters. Disable a skill or shorten its instructions.')
      }
      await onSave(next)
      setDraft(undefined)
      setNotice(message)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the skill. Try again.')
    } finally {
      setPending(false)
      busy.current = false
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!draft) return
    const updated = { ...draft, name: draft.name.trim(), description: draft.description.trim(), instructions: draft.instructions.trim() }
    if (!updated.name || !updated.instructions) { setError('Enter a name and instructions for this skill.'); return }
    void save(existing ? skills.map(item => item.id === draft.id ? updated : item) : [...skills, updated], updated.name + ' saved.')
  }

  async function importFile(file?: File) {
    if (!file) return
    setError('')
    setNotice('')
    try { edit(await readSkillMarkdown(file)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not read that file.') }
  }

  async function handleInstallFromUrl(event: FormEvent) {
    event.preventDefault()
    if (!installUrl.trim() || !onInstallFromUrl || busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    setNotice('')
    try {
      const res = await onInstallFromUrl(installUrl.trim())
      setInstallUrl('')
      setUrlBarOpen(false)
      setNotice(
        res.mcpServer
          ? `Installed skill "${res.skill.name}" and configured MCP server "${res.mcpServer.name}".`
          : `Installed skill "${res.skill.name}".`,
      )
      await refreshMcpStatuses()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to install skill from URL.')
    } finally {
      setPending(false)
      busy.current = false
    }
  }

  function openMcpEditor(srv?: McpServerConfig) {
    setError('')
    setMcpTestResult(undefined)
    setMcpJsonPaste('')
    setMcpDraft(
      srv
        ? {
            id: srv.id,
            name: srv.name,
            transport: srv.transport,
            command: srv.command || '',
            argsText: srv.args?.length ? JSON.stringify(srv.args) : '',
            url: srv.url || '',
            sourceUrl: srv.sourceUrl,
            authentication: srv.auth === 'browser' ? 'browser' : srv.auth === 'bearer' ? 'token' : 'headers',
            token: srv.auth === 'bearer' ? srv.headers?.Authorization ?? '' : '',
            envText: srv.env ? Object.entries(srv.env).map(([k, v]) => `${k}=${v}`).join('\n') : '',
            headersText: Object.entries(srv.headers ?? {}).filter(([key]) => srv.auth !== 'bearer' || key.toLowerCase() !== 'authorization').map(([k, v]) => `${k}=${v}`).join('\n'),
            cwd: srv.cwd ?? '',
            enabled: srv.enabled,
          }
        : {
            id: crypto.randomUUID(),
            name: '',
            transport: 'stdio',
            command: 'npx',
            argsText: '-y ',
            url: '',
            authentication: 'headers',
            token: '',
            envText: '',
            headersText: '',
            cwd: '',
            enabled: true,
          },
    )
  }

  function configurePreset(preset: { name: string; url?: string; command?: string; args?: string[]; sourceUrl?: string }) {
    const names = new Set(mcpServers.map(server => server.name.toLowerCase()))
    let name = preset.name
    let index = 2
    while (names.has(name.toLowerCase())) name = preset.name + ' ' + index++
    openMcpEditor({
      ...preset, name, id: crypto.randomUUID(), enabled: true,
      transport: preset.url ? 'http' : 'stdio', auth: preset.url ? 'browser' : undefined,
    })
  }

  async function signIn(id: string) {
    setSigningIn(true)
    try { return await window.lumas.mcpSignIn(id) }
    finally { setSigningIn(false) }
  }

  function buildMcpFromDraft(): McpServerConfig {
    if (!mcpDraft) throw new Error('Missing MCP server draft')
    const argsText = mcpDraft.argsText.trim()
    let args = argsText.match(/(?:[^\s"]+|"[^"]*")+/g)?.map(t => t.replace(/^"|"$/g, '')) ?? []
    if (mcpDraft.transport === 'stdio' && argsText.startsWith('[')) {
      const parsed: unknown = JSON.parse(argsText)
      if (!Array.isArray(parsed) || !parsed.every(arg => typeof arg === 'string')) {
        throw new Error('Enter arguments as a JSON array of strings or as space-separated values.')
      }
      args = parsed
    }
    const readPairs = (text: string) => Object.fromEntries(text.split(/\r?\n/).filter(line => line.trim()).map(line => {
      const eq = line.indexOf('=')
      if (eq < 1 || !line.slice(0, eq).trim()) throw new Error('Enter one name=value pair per line.')
      return [line.slice(0, eq).trim(), line.slice(eq + 1).trim()]
    }))
    const previous = mcpServers.find(server => server.id === mcpDraft.id)
    const headers = mcpDraft.transport === 'http' ? readPairs(mcpDraft.headersText) : {}
    if (mcpDraft.transport === 'http' && mcpDraft.authentication !== 'headers') {
      for (const key of Object.keys(headers)) if (key.toLowerCase() === 'authorization') delete headers[key]
      if (mcpDraft.authentication === 'token') {
        if (!mcpDraft.token.trim()) throw new Error('Enter a bearer token from the provider.')
        headers.Authorization = mcpDraft.token.trim() === '[stored value]' ? '[stored value]' : 'Bearer ' + mcpDraft.token.trim()
      }
    }
    return {
      ...previous,
      id: mcpDraft.id,
      name: mcpDraft.name.trim(),
      sourceUrl: mcpDraft.sourceUrl,
      auth: mcpDraft.transport !== 'http' || mcpDraft.authentication === 'headers' ? undefined : mcpDraft.authentication === 'token' ? 'bearer' : 'browser',
      transport: mcpDraft.transport,
      command: mcpDraft.transport === 'stdio' ? mcpDraft.command.trim() : undefined,
      args: mcpDraft.transport === 'stdio' ? args : undefined,
      cwd: mcpDraft.transport === 'stdio' ? mcpDraft.cwd.trim() || undefined : undefined,
      env: mcpDraft.transport === 'stdio' && mcpDraft.envText.trim() ? readPairs(mcpDraft.envText) : undefined,
      headers: Object.keys(headers).length ? headers : undefined,
      url: mcpDraft.transport === 'http' ? mcpDraft.url.trim() : undefined,
      enabled: mcpDraft.enabled,
    }
  }

  function applyMcpJsonPaste(raw: string) {
    setMcpJsonPaste(raw)
    try {
      const parsed = JSON.parse(raw) as {
        mcpServers?: Record<string, { command?: string; args?: string[]; cwd?: string; env?: Record<string, string>; url?: string; headers?: Record<string, string> }>
      }
      const entry = parsed.mcpServers ? Object.entries(parsed.mcpServers)[0] : undefined
      if (!entry) return
      const [name, cfg] = entry
      setMcpDraft(curr => curr && ({
        ...curr,
        name: name || curr.name,
        transport: cfg.url ? 'http' : 'stdio',
        authentication: 'headers',
        sourceUrl: undefined,
        command: cfg.command || curr.command,
        argsText: Array.isArray(cfg.args) ? JSON.stringify(cfg.args) : '',
        url: cfg.url || curr.url,
        envText: Object.entries(cfg.env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'),
        cwd: cfg.cwd ?? '',
        headersText: Object.entries(cfg.headers ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'),
      }))
    } catch {
      // Wait until JSON is valid.
    }
  }

  async function saveMcpDraft(event: FormEvent) {
    event.preventDefault()
    if (!onSaveMcpServers || !mcpDraft || busy.current) return
    busy.current = true
    setPending(true)
    setError('')
    try {
      const built = buildMcpFromDraft()
      if (!built.name) throw new Error('Enter an MCP server name.')
      if (built.transport === 'stdio' && !built.command) throw new Error('Enter a command for stdio MCP server.')
      if (built.transport === 'http' && !built.url) throw new Error('Enter a URL for HTTP MCP server.')
      const previous = mcpServers.find(s => s.id === built.id)
      const next = previous ? mcpServers.map(s => s.id === built.id ? built : s) : [...mcpServers, built]
      await onSaveMcpServers(next)
      if (built.enabled && built.auth === 'browser' && (previous?.auth !== 'browser' || previous.url !== built.url)) {
        const status = await signIn(built.id)
        if (status.status !== 'connected') throw new Error(status.error || 'Sign-in finished, but tool discovery failed.')
      }
      setMcpDraft(undefined)
      setNotice(`MCP server "${built.name}" saved.`)
      await refreshMcpStatuses()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save MCP server.')
    } finally {
      setPending(false)
      busy.current = false
    }
  }

  return <section className="sk-page" aria-label={plugins ? 'Plugins' : 'Skills library'}><div className="sk-content">
    {plugins ? <PluginAccounts onConfigureServer={configurePreset} onInstallSkill={onInstallFromUrl} skills={skills} mcpServers={mcpServers}/> : <header className="sk-heading"><div><h1>Skills &amp; MCP</h1><p>Installed skills and MCP servers extend Lumas across every workspace.</p></div>
      <div className="sk-actions">
        <input type="file" ref={fileInput} aria-label="Choose skill Markdown file" accept=".md,text/markdown" hidden onChange={event => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          void importFile(file)
        }}/>
        {onInstallFromUrl && (
          <button className="sk-button" disabled={pending || atLimit} onClick={() => setUrlBarOpen(v => !v)}>
            <Globe size={15}/>Install from URL
          </button>
        )}
        <button className="sk-button" disabled={pending || atLimit} onClick={() => fileInput.current?.click()}><Upload size={15}/>Import Markdown</button>
        <button className="sk-button sk-primary" disabled={pending || atLimit} onClick={() => edit()}><Plus size={15}/>New skill</button>
      </div>
    </header>}
    {urlBarOpen && onInstallFromUrl && (
      <form className="sk-url-bar" onSubmit={e => void handleInstallFromUrl(e)}>
        <input
          type="url"
          required
          value={installUrl}
          onChange={e => setInstallUrl(e.target.value)}
          placeholder="Paste GitHub repo or SKILL.md URL (e.g. https://github.com/morluto/rea)"
          aria-label="Skill or MCP repository URL"
        />
        <button type="submit" className="sk-button sk-primary" disabled={pending || !installUrl.trim()}>
          {pending ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}
          Install
        </button>
      </form>
    )}
    {!plugins && atLimit && <p className="sk-note">All {SKILL_LIMITS.count} skill slots are in use.</p>}
    {error && !draft && !mcpDraft && <p className="sk-error" role="alert">{error}</p>}
    {notice && <p className="sk-notice" role="status"><Check size={14}/>{notice}</p>}
    {!plugins && <section className="sk-section" aria-labelledby="sk-saved"><div className="sk-section-head"><h2 id="sk-saved">Your skills</h2>
      {(skills.length > 0 || query) && <label className="sk-search"><Search size={14}/><input type="search" aria-label="Search skills" placeholder="Search skills" value={query} onChange={event => setQuery(event.target.value)}/></label>}
    </div>
      {results.length ? <ul className="sk-list">{results.map(skill => <li key={skill.id}>
        <button className="sk-skill" aria-label={'Edit ' + skill.name} onClick={() => edit(skill)} disabled={pending}>
          <span className="sk-symbol"><FileText size={17}/></span><span className="sk-copy"><strong>{skill.name}</strong><small>{skill.description || skill.instructions.split('\n')[0]}</small></span>
        </button>
        <button type="button" role="switch" aria-checked={skill.enabled} aria-label={'Enable ' + skill.name} title={skill.enabled ? 'Disable skill' : 'Enable skill'} disabled={pending} className="sk-switch"
          onClick={() => void save(skills.map(item => item.id === skill.id ? { ...item, enabled: !item.enabled } : item), skill.name + (skill.enabled ? ' disabled.' : ' enabled.'))}><span/></button>
      </li>)}</ul> : <div className="sk-empty"><FilePlus2 size={23}/><strong>{skills.length ? 'No matching skills' : 'No saved skills yet'}</strong>
        {skills.length ? <button className="sk-link" onClick={() => setQuery('')}>Clear search</button> : <p>Install from a GitHub URL, import a SKILL.md file, or create your own below.</p>}
      </div>}
    </section>}

    <section className="sk-section" aria-labelledby="sk-mcp">
      <div className="sk-section-head">
        <h2 id="sk-mcp">{plugins ? 'Custom plugins · MCP servers' : 'MCP servers'}</h2>
        {onSaveMcpServers && (
          <div className="sk-actions">
            <button type="button" className="sk-button" onClick={() => void refreshMcpStatuses()} disabled={pending}>
              <RefreshCw size={13}/>Refresh
            </button>
            <button type="button" className="sk-button" onClick={() => openMcpEditor()} disabled={pending || mcpServers.length >= MCP_LIMITS.count}>
              <Plus size={14}/>Add MCP server
            </button>
          </div>
        )}
      </div>
      {mcpServers.length ? (
        <ul className="sk-list sk-mcp-list">
          {mcpServers.map(srv => {
            const st = mcpStatuses.find(item => item.id === srv.id)
            const statusKind = !srv.enabled ? 'disconnected' : (st?.status ?? 'disconnected')
            const targetSummary = srv.transport === 'stdio'
              ? [srv.command, ...(srv.args ?? [])].filter(Boolean).join(' ')
              : (srv.url || '')
            return (
              <li key={srv.id} className="sk-mcp-item">
                <div className="sk-mcp-row">
                  <button type="button" className="sk-skill" onClick={() => openMcpEditor(srv)} disabled={pending}>
                    <span className="sk-symbol"><Plug size={16}/></span>
                    <span className="sk-copy">
                      <strong>{srv.name}</strong>
                      <small>{targetSummary}</small>
                    </span>
                  </button>
                  <span className={`sk-mcp-badge ${statusKind}`}>
                    {statusKind === 'connected' ? `Connected · ${st?.tools.length ?? 0} tools` : statusKind === 'error' ? 'Error' : srv.enabled ? 'Disconnected' : 'Disabled'}
                  </span>
                  {onSaveMcpServers && (
                    <>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={srv.enabled}
                        aria-label={`Enable ${srv.name} MCP server`}
                        disabled={pending}
                        className="sk-switch"
                        onClick={() => void onSaveMcpServers(mcpServers.map(item => item.id === srv.id ? { ...item, enabled: !item.enabled } : item))}
                      ><span/></button>
                      <button
                        type="button"
                        className="sk-icon"
                        title={`Remove ${srv.name}`}
                        aria-label={`Remove ${srv.name}`}
                        disabled={pending}
                        onClick={() => void onSaveMcpServers(mcpServers.filter(item => item.id !== srv.id))}
                      ><Trash2 size={14}/></button>
                    </>
                  )}
                </div>
                {st?.error && <p className="sk-mcp-err">{st.error}</p>}
                {st && st.tools.length > 0 && (
                  <div className="sk-mcp-tools">
                    {st.tools.map(t => (
                      <span className="sk-mcp-tool-pill" key={t.namespacedName} title={t.description}>
                        <Wrench size={10}/>{t.name}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="sk-empty">
          <Plug size={22}/>
          <strong>No MCP servers configured yet</strong>
          <p>Add a local command or HTTP MCP endpoint to use tools from another service.</p>
        </div>
      )}
    </section>

    {!plugins && <section className="sk-section" aria-labelledby="sk-starters"><div className="sk-section-head"><h2 id="sk-starters">Starter skills</h2></div>
      <div className="sk-starters">{starters.map(({ icon: Icon, ...skill }) => <button className="sk-starter" key={skill.name} disabled={pending || atLimit}
        aria-label={'Use ' + skill.name + ' template'} onClick={() => edit({ ...skill, id: crypto.randomUUID(), enabled: true })}>
        <span className="sk-symbol"><Icon size={17}/></span><strong>{skill.name}</strong><small>{skill.description}</small><span className="sk-use"><Plus size={12}/>Use template</span>
      </button>)}</div>
    </section>}
    {draft && <dialog className="sk-editor" ref={editor} aria-labelledby="sk-editor-title" onCancel={event => { event.preventDefault(); if (!busy.current) setDraft(undefined) }}>
      <form onSubmit={submit}>
        <header className="sk-editor-head"><h2 id="sk-editor-title">{existing ? 'Edit skill' : 'New skill'}</h2><button className="sk-icon" type="button" aria-label="Close skill editor" disabled={pending} onClick={() => setDraft(undefined)}><X size={17}/></button></header>
        <fieldset disabled={pending}><div className="sk-fields">
          <label>Name<input name="skill-name" required value={draft.name} maxLength={SKILL_LIMITS.name} onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
          <label>Description<input value={draft.description} maxLength={SKILL_LIMITS.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
          <label>Instructions<textarea required value={draft.instructions} rows={7} maxLength={SKILL_LIMITS.instructions} onChange={event => setDraft({ ...draft, instructions: event.target.value })} /></label>
          <label className="sk-check"><input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })}/>Enable for new messages</label>
        </div></fieldset>
        {error && <p className="sk-error" role="alert">{error}</p>}
        {remove && <p className="sk-note" role="status">Delete “{skills.find(skill => skill.id === draft.id)?.name}” from your library?</p>}
        <footer className="sk-editor-foot">
          {existing && <button type="button" className="sk-button sk-delete" disabled={pending} onClick={() => {
            if (remove) void save(skills.filter(item => item.id !== draft.id), 'Skill deleted.')
            else setRemove(true)
          }}><Trash2 size={14}/>{remove ? 'Confirm deletion' : 'Delete'}</button>}
          <div className="sk-actions"><button type="button" className="sk-button" disabled={pending} onClick={() => remove ? setRemove(false) : setDraft(undefined)}>Cancel</button>
            {!remove && <button type="submit" className="sk-button sk-primary" disabled={pending}>{pending ? 'Saving…' : 'Save skill'}</button>}
          </div>
        </footer>
      </form>
    </dialog>}

    {mcpDraft && <dialog className="sk-editor" ref={mcpDialog} aria-labelledby="mcp-editor-title" onCancel={event => { event.preventDefault(); if (!busy.current && !mcpTesting) setMcpDraft(undefined) }}>
      <form onSubmit={e => void saveMcpDraft(e)}>
        <header className="sk-editor-head">
          <h2 id="mcp-editor-title">{mcpServers.some(s => s.id === mcpDraft.id) ? 'Edit MCP server' : 'Add MCP server'}</h2>
          <button className="sk-icon" type="button" aria-label="Close MCP editor" disabled={pending || mcpTesting} onClick={() => setMcpDraft(undefined)}><X size={17}/></button>
        </header>
        <fieldset disabled={pending || mcpTesting}><div className="sk-fields">
          <label>Quick paste mcpServers JSON (optional)
            <textarea rows={2} value={mcpJsonPaste} placeholder='{"mcpServers":{"rea":{"command":"npx","args":["-y","rea-agents"]}}}' onChange={e => applyMcpJsonPaste(e.target.value)} />
          </label>
          <label>Name<input required value={mcpDraft.name} onChange={e => setMcpDraft({ ...mcpDraft, name: e.target.value })} placeholder="e.g. rea-agents"/></label>
          <label>Transport
            <select value={mcpDraft.transport} onChange={e => setMcpDraft({ ...mcpDraft, transport: e.target.value === 'http' ? 'http' : 'stdio' })}>
              <option value="stdio">stdio (npx / node / uvx / python)</option>
              <option value="http">HTTP / Streamable MCP endpoint</option>
            </select>
          </label>
          {mcpDraft.transport === 'stdio' ? (
            <>
              <label>Command<input required value={mcpDraft.command} onChange={e => setMcpDraft({ ...mcpDraft, command: e.target.value })} placeholder="npx"/></label>
              <label>Arguments (space-separated or JSON array)<input value={mcpDraft.argsText} onChange={e => setMcpDraft({ ...mcpDraft, argsText: e.target.value })} placeholder="-y rea-agents"/></label>
            </>
          ) : (
            <><label>Endpoint URL<input required type="url" value={mcpDraft.url} onChange={e => setMcpDraft({ ...mcpDraft, url: e.target.value })} placeholder="https://example.com/mcp"/></label>
            <label>Authentication<select value={mcpDraft.authentication} onChange={e => setMcpDraft({ ...mcpDraft, authentication: e.target.value as typeof mcpDraft.authentication })}>
              <option value="browser">Sign in with browser</option>
              <option value="token">Bearer token</option>
              <option value="headers">Custom headers or no authentication</option>
            </select></label>
            {mcpDraft.authentication === 'token' && <label>Bearer token<input required type="password" autoComplete="off" value={mcpDraft.token} onChange={e => setMcpDraft({ ...mcpDraft, token: e.target.value })}/></label>}</>
          )}
          {mcpDraft.transport === 'stdio' ? <><label>Working directory (optional)<input value={mcpDraft.cwd} onChange={e => setMcpDraft({ ...mcpDraft, cwd: e.target.value })}/></label>
          <label>Environment variables (KEY=VALUE per line, optional)
            <textarea rows={2} value={mcpDraft.envText} onChange={e => setMcpDraft({ ...mcpDraft, envText: e.target.value })} placeholder="API_KEY=..." />
          </label></> : <label>HTTP headers (name=value per line, optional)
            <textarea rows={2} value={mcpDraft.headersText} onChange={e => setMcpDraft({ ...mcpDraft, headersText: e.target.value })} placeholder="Accept-Language=en" />
          </label>}
          <small className="sk-note">Lumas encrypts environment variables and HTTP header values on this computer. Keep [stored value] to reuse an existing value, or replace it to update the credential.</small>
          <label className="sk-check"><input type="checkbox" checked={mcpDraft.enabled} onChange={e => setMcpDraft({ ...mcpDraft, enabled: e.target.checked })}/>Enable MCP server</label>
        </div></fieldset>
        {mcpTestResult && (
          <p className={mcpTestResult.status === 'connected' ? 'sk-notice' : 'sk-error'} role="status">
            {mcpTestResult.status === 'connected'
              ? `Connected! Discovered ${mcpTestResult.tools.length} tool(s): ${mcpTestResult.tools.map(t => t.name).join(', ') || 'none'}`
              : (mcpTestResult.error || 'MCP connection test failed')}
          </p>
        )}
        {error && <p className="sk-error" role="alert">{error}</p>}
        <footer className="sk-editor-foot">
          {savedBrowserAccount && savedMcp.enabled &&
            <button className="sk-button" type="button" disabled={pending || mcpTesting} onClick={async () => {
              setMcpTesting(true)
              setError('')
              try { setMcpTestResult(await signIn(mcpDraft.id)); await refreshMcpStatuses() }
              catch (reason) { setError(reason instanceof Error ? reason.message : 'Sign-in failed.') }
              finally { setMcpTesting(false) }
            }}>Sign in</button>}
          <button
            type="button"
            className="sk-button"
            disabled={pending || mcpTesting || (browserSignIn && !savedBrowserAccount)}
            onClick={() => {
              if (!window.lumas?.mcpTestServer) return
              setMcpTesting(true)
              setError('')
              void Promise.resolve().then(() => window.lumas.mcpTestServer(buildMcpFromDraft()))
                .then(res => setMcpTestResult(res))
                .catch(err => setError(err instanceof Error ? err.message : 'Test failed'))
                .finally(() => setMcpTesting(false))
            }}
          >
            {mcpTesting ? <LoaderCircle size={13} className="spin" /> : <Plug size={13} />}Test connection
          </button>
          <div className="sk-actions">
            <button type="button" className="sk-button" disabled={!signingIn && (pending || mcpTesting)} onClick={() => {
              if (signingIn) void window.lumas.mcpCancelSignIn(mcpDraft.id)
              else setMcpDraft(undefined)
            }}>{signingIn ? 'Cancel sign-in' : 'Cancel'}</button>
            <button type="submit" className="sk-button sk-primary" disabled={pending || mcpTesting}>{pending ? 'Saving…' : mcpDraft.enabled && browserSignIn && !savedBrowserAccount ? 'Save and sign in' : 'Save MCP server'}</button>
          </div>
        </footer>
      </form>
    </dialog>}
  </div></section>
}
